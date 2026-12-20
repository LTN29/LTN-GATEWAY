import http from "node:http";
import { performance } from "node:perf_hooks";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { resolve } from "node:path";
import { readFile } from "node:fs/promises";
import { createReadStream, readdirSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { config, loadTeams } from "./config.mjs";
import { authenticatePrincipal } from "./auth.mjs";
import {
  loadMemoryContext,
  memoryForConversation,
  recallForTurn,
  conversationKey,
  injectMemory
} from "./memory.mjs";
import { upstreamFetch } from "./upstream.mjs";
import { memberSelectionEnabled, comboModelList, assertComboModelAllowed, preferredDefaultModel, allowedComboModels, comboIdsForPolicy } from "./combo-model-access.mjs";
import { recordModelSpeed, withModelSpeed } from "./model-speed.mjs";
import { scheduleMemoryExtraction } from "./extractor.mjs";
import {
  parseModelRequest,
  injectResponsesMemory,
  responseInputMessages
} from "./model-routing.mjs";
import {
  assistantTextFromJson,
  assistantTextFromSse,
  responsesJsonSucceeded,
  responsesSseCompleted
} from "./response-parser.mjs";
import {
  codexConfigForPrincipal,
  resolvePrincipalCodexPolicy,
  selectCodexRoute,
  validateClientId
} from "./codex-routing.mjs";
import { recordUserAnalytics } from "./user-analytics-store.mjs";
import { isOutsideControlPrincipal } from "./principal-control.mjs";
import { applyReasoningPolicy } from "./reasoning-policy.mjs";
import { budgetChanged, budgetResponsesPayload } from "./request-budget.mjs";
import { createStageTimer } from "./stage-timer.mjs";
import { mediaTimings } from "./media-timings.mjs";
import { MEDIA_VARIANTS, createMediaStore, mediaConfigFromEnv } from "./media-store.mjs";
import { acquireHeavy, heavyBytes } from "./fair-queue.mjs";
import { TOOL_GROUPS_HINT, TOOL_GROUPS_HINT_LEGACY, currentTurnStart, currentUserText, enforceByteBudget, selectToolGroups, trimChanged, trimConfig, trimHistory } from "./payload-trim.mjs";
import { createSseNamespaceRestorer, flattenNamespaceTools, restoreNamespaceCalls } from "./tool-namespaces.mjs";
import { sanitizeToolSchemas } from "./tool-schema-policy.mjs";
import { modelListSummary, requestToolSummary, responseToolCalls, trailingToolResults } from "./tool-telemetry.mjs";
import { normalizeUpdateReport, recordUpdateReport } from "./device-update-store.mjs";
import { normalizeFeedback, recordFeedback } from "./feedback-store.mjs";
import {
  browserPageScope,
  getBrowserPage,
  storeBrowserPage
} from "./browser-page-store.mjs";
import { handleAdminApi, handleAdminStatic } from "./admin/admin-router.mjs";
import { handleLobby, isLobbyPath, setLobbyToolsSource } from "./lobby.mjs";
import { handleRelease, isReleasePath } from "./app-release.mjs";
import { mobileSessions, isMobileToken, isMobileApiPath, isMobileAiPath, isMobileSitePath, handleMobileClaim, handleMobileApi, serveMobileSite } from "./mobile.mjs";
import { startReleaseSync } from "./app-release-sync.mjs";
import {
  sendJson,
  openAiError,
  readBody,
  setCors,
  handleOptions
} from "./http.mjs";
import {
  getBearerToken,
  jsonLog,
  requestId as makeRequestId,
  redactSecrets
} from "./utils.mjs";

const codexBootstrapPath = fileURLToPath(
  new URL("../scripts/install-codex-bootstrap.ps1", import.meta.url)
);
const codexFullInstallerPath = fileURLToPath(
  new URL("../scripts/install-codex-windows.ps1", import.meta.url)
);
const codexUnixBootstrapPath = fileURLToPath(
  new URL("../scripts/install-codex-unix-bootstrap.sh", import.meta.url)
);
const codexUnixFullInstallerPath = fileURLToPath(
  new URL("../scripts/install-codex-unix.sh", import.meta.url)
);
const browserBridgeScriptPath = fileURLToPath(
  new URL("../scripts/browser-bridge.mjs", import.meta.url)
);
const browserExtensionRoot = fileURLToPath(
  new URL("../browser-extension/", import.meta.url)
);
const localToolPaths = new Map([
  [
    "/install/tools/document-tool.py",
    fileURLToPath(new URL("../scripts/document-tool.py", import.meta.url))
  ],
  [
    // trợ thủ Excel / Word / PowerPoint cho script của AI (inspect, check, tính lại công thức) – skill simi-tai-lieu
    "/install/tools/simi_office.py",
    fileURLToPath(new URL("../scripts/simi_office.py", import.meta.url))
  ],
  [
    "/install/tools/browser-page.mjs",
    fileURLToPath(new URL("../scripts/browser-page.mjs", import.meta.url))
  ],
  [
    "/install/tools/browser-cdp.mjs",
    fileURLToPath(new URL("../scripts/browser-cdp.mjs", import.meta.url))
  ],
  [
    "/install/tools/chrome-debug.mjs",
    fileURLToPath(new URL("../scripts/chrome-debug.mjs", import.meta.url))
  ],
  [
    "/install/tools/browser-mcp.mjs",
    fileURLToPath(new URL("../scripts/browser-mcp.mjs", import.meta.url))
  ],
  [
    "/install/tools/9router-client.mjs",
    fileURLToPath(new URL("../scripts/9router-client.mjs", import.meta.url))
  ],
  [
    "/install/tools/pdf-extract.py",
    fileURLToPath(new URL("../scripts/pdf-extract.py", import.meta.url))
  ],
  [
    "/install/tools/muse-image.py",
    fileURLToPath(new URL("../scripts/muse-image.py", import.meta.url))
  ],
  [
    "/install/tools/spreadsheet-audit.py",
    fileURLToPath(new URL("../scripts/spreadsheet-audit.py", import.meta.url))
  ],
  [
    "/install/tools/image-retouch.py",
    fileURLToPath(new URL("../scripts/image-retouch.py", import.meta.url))
  ]
]);

function upstreamErrorDetail(captured, requestId, endpoint, status) {
  let code = "UPSTREAM_ERROR";
  let message = `Yêu cầu thất bại với HTTP ${status}.`;
  try {
    const payload = JSON.parse(captured.toString("utf8"));
    const error = payload?.error;
    if (typeof error === "string") message = error;
    else if (error && typeof error === "object") {
      code = error.code || error.type || code;
      message = error.message || message;
    } else if (payload?.message) {
      message = payload.message;
    }
  } catch {
    // Do not persist raw non-JSON upstream bodies because they may contain user data.
  }
  return {
    code: redactSecrets(String(code)),
    message: redactSecrets(String(message)),
    requestId,
    endpoint
  };
}
const managedSkillNames = [
  "simi",
  "simi-tro-chuyen",
  "simi-tao-anh",
  "simi-tao-video",
  "simi-doc-van-ban",
  "simi-chep-loi",
  "simi-vector",
  "simi-tim-kiem-web",
  "simi-doc-trang-web",
  "simi-trinh-duyet",
  "simi-doc-pdf",
  "simi-tai-lieu",
  "simi-cai-dat",
  "muse-tao-anh",
  "updatesimi"
];
const autoUpdateScriptPath = fileURLToPath(new URL("../scripts/auto-update.mjs", import.meta.url));
// Bump when a change needs the full installer (config.toml, runtimes, MCP registration).
const AUTO_UPDATE_INSTALLER_VERSION = 3;
const managedSkillPaths = new Map(managedSkillNames.map((name) => [
  `/install/skills/${name}/SKILL.md`,
  fileURLToPath(new URL(`../vendor/9router-skills/${name}/SKILL.md`, import.meta.url))
]));
// tài liệu đọc khi cần của skill (vd khối lệnh dự phòng dài): skills/<tên>/references/*.md – SKILL.md giữ ngắn
for (const name of managedSkillNames) {
  const dir = fileURLToPath(new URL(`../vendor/9router-skills/${name}/references/`, import.meta.url));
  let files = [];
  try { files = readdirSync(dir).filter((file) => /^[\w.-]+\.md$/.test(file)).sort(); } catch { files = []; }
  for (const file of files) managedSkillPaths.set(`/install/skills/${name}/references/${file}`, resolve(dir, file));
}

// SIMI cho Chrome (thư mục browser-extension): file bộ cài tải về và bộ tự cập nhật giữ mới trên máy nhân viên.
// simi-config.js / bridge-config.js do bộ cài ghi riêng cho từng máy (key, token) nên không nằm trong danh sách.
export const browserExtensionFiles = [
  "manifest.json", "service-worker.js", "sidepanel.html", "sidepanel.css", "sidepanel.js", "tools.js", "page.js",
  "options.html", "options.js", "welcome.html", "huong-dan.html", "icon16.png", "icon32.png", "icon48.png", "icon128.png"
];
// tên tiếng Việt của skill cho nút "/" trong SIMI cho Chrome
const managedSkillLabels = {
  simi: "SIMI", "simi-tro-chuyen": "Trò chuyện", "simi-tao-anh": "Tạo ảnh", "simi-tao-video": "Tạo video", "simi-chep-loi": "Chép lời ghi âm",
  "simi-doc-van-ban": "Đọc văn bản thành giọng", "simi-vector": "Tìm theo ý nghĩa", "simi-tim-kiem-web": "Tìm trên web", "simi-doc-trang-web": "Đọc trang web",
  "simi-trinh-duyet": "Dùng trình duyệt", "simi-doc-pdf": "Đọc PDF", "simi-tai-lieu": "Soạn tài liệu", "simi-cai-dat": "Cài đặt SIMI",
  "muse-tao-anh": "Tạo ảnh Muse", updatesimi: "Cập nhật SIMI"
};
export async function managedSkillIndex() {
  const list = [];
  for (const name of managedSkillNames) {
    let description = "";
    try {
      const text = await readFile(managedSkillPaths.get(`/install/skills/${name}/SKILL.md`), "utf8");
      const front = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
      const line = front && front[1].match(/^description:\s*(.+)$/m);
      description = line ? line[1].trim().replace(/^["']|["']$/g, "").slice(0, 160) : "";
    } catch {
      continue; // skill chưa có trên máy chủ
    }
    list.push({ name, label: managedSkillLabels[name] || name, description });
  }
  return list;
}

// Files that installed clients refresh automatically (see scripts/auto-update.mjs).
// "target" is relative to the client's CODEX_HOME.
const browserRootTools = new Set(["browser-page.mjs", "browser-cdp.mjs", "chrome-debug.mjs", "browser-mcp.mjs"]);
function autoUpdateEntries() {
  const entries = [];
  for (const [url, path] of localToolPaths) {
    const name = url.slice("/install/tools/".length);
    entries.push({ url, path, target: browserRootTools.has(name) ? name : `tools/${name}` });
  }
  entries.push({ url: "/install/tools/auto-update.mjs", path: autoUpdateScriptPath, target: "auto-update.mjs" });
  for (const [url, path] of managedSkillPaths) {
    entries.push({ url, path, target: url.slice("/install/".length) });
  }
  for (const name of browserExtensionFiles) {
    entries.push({ url: `/install/browser-extension/${name}`, path: resolve(browserExtensionRoot, name), target: `browser-extension/${name}` });
  }
  return entries;
}

setLobbyToolsSource(() => buildAutoUpdateManifest());

export function autoUpdatePaused() {
  return /^(0|false|no|off)$/i.test(String(process.env.SIMI_AUTO_UPDATE_ENABLED || "").trim());
}

export async function buildAutoUpdateManifest() {
  const files = [];
  for (const entry of autoUpdateEntries()) {
    try {
      const body = await readFile(entry.path);
      files.push({
        url: entry.url,
        target: entry.target,
        sha256: createHash("sha256").update(body).digest("hex"),
        size: body.length
      });
    } catch {
      // A file missing on the server is skipped instead of breaking every client.
    }
  }
  files.sort((a, b) => a.target.localeCompare(b.target));
  // One short ID for "everything the Gateway currently ships"; clients report it back.
  const bundleVersion = createHash("sha256")
    .update(files.map((file) => `${file.target}:${file.sha256}`).join("\n"))
    .digest("hex").slice(0, 16);
  const releaseNote = String(process.env.SIMI_RELEASE_NOTE || "").trim().slice(0, 200);
  const manifest = {
    object: "simi.auto_update.manifest",
    installerVersion: AUTO_UPDATE_INSTALLER_VERSION,
    bundleVersion,
    ...(releaseNote ? { releaseNote } : {}),
    files
  };
  // Kill switch: SIMI_AUTO_UPDATE_ENABLED=false stops all client updates at once.
  if (autoUpdatePaused()) return { ...manifest, paused: true, files: [] };
  return manifest;
}

const capabilityPostPaths = new Set([
  "/v1/messages",
  "/v1/images/generations",
  "/v1/images/edits",
  "/v1/audio/speech",
  "/v1/audio/transcriptions",
  "/v1/embeddings",
  "/v1/search",
  "/v1/web/fetch",
  "/v1/videos/generations",
  "/v1/videos/edits",
  "/v1/videos/extensions"
]);

function isCapabilityGetPath(pathname) {
  return /^\/v1\/models\/(?:image|tts|embedding|web|stt|image-to-text)$/.test(pathname) ||
    pathname === "/v1/models/info" ||
    pathname === "/v1/audio/voices" ||
    /^\/v1\/videos\/[^/]+$/.test(pathname);
}

// Camofox qua Gateway: moi duong dan duoi /camofox/* duoc proxy toi container Camofox noi bo.
function isCamofoxPath(pathname) {
  return pathname === "/camofox" || pathname.startsWith("/camofox/");
}

function browserClientId(req) {
  const value = String(req.headers["x-ltn-client-id"] || "").trim();
  if (!/^[A-Za-z0-9._:-]{8,100}$/.test(value)) {
    const error = new Error("X-LTN-Client-ID không hợp lệ.");
    error.statusCode = 400;
    throw error;
  }
  return value;
}

function parseBrowserPage(raw) {
  let payload;
  try {
    payload = JSON.parse(raw.toString("utf8"));
  } catch {
    const error = new Error("Browser page payload không phải JSON hợp lệ.");
    error.statusCode = 400;
    throw error;
  }

  const url = String(payload?.url || "").trim();
  let parsedUrl;
  try {
    parsedUrl = new URL(url);
  } catch {
    const error = new Error("Browser page URL không hợp lệ.");
    error.statusCode = 400;
    throw error;
  }
  if (!["http:", "https:"].includes(parsedUrl.protocol)) {
    const error = new Error("Browser page chỉ chấp nhận HTTP/HTTPS.");
    error.statusCode = 400;
    throw error;
  }

  const text = String(payload?.text || "").trim();
  if (!text) {
    const error = new Error("Browser page không có nội dung hiển thị.");
    error.statusCode = 400;
    throw error;
  }
  if (text.length > config.browserPageMaxChars) {
    const error = new Error(
      `Browser page vượt quá giới hạn ${config.browserPageMaxChars} ký tự.`
    );
    error.statusCode = 413;
    throw error;
  }

  return {
    url,
    title: String(payload?.title || "").trim().slice(0, 500),
    text,
    selectedText: String(payload?.selectedText || "").trim().slice(0, 20_000),
    capturedAt: String(payload?.capturedAt || new Date().toISOString()).slice(0, 64),
    source: "chrome-extension"
  };
}

// Camofox qua Gateway: proxy /camofox/* -> container Camofox noi bo (127.0.0.1:9377).
// Client xac thuc bang API key team (nhu moi route /v1 khac); Gateway tu gan key Camofox that
// khi chuyen tiep, nen key that chi nam tren server. Stream ca 2 chieu: anh chup man hinh co the
// nang (JSON base64), upload file co the lon – khong dem body vao RAM.
async function handleCamofoxProxy(req, res, principal, id) {
  if (!config.camofoxEnabled) {
    sendJson(res, 503, openAiError("Camofox chưa được cấu hình trên Gateway (thiếu CAMOFOX_ACCESS_KEY).", "gateway_error"));
    return;
  }
  const parsed = new URL(req.url || "/", "http://gateway.local");
  const upstreamPath = parsed.pathname.slice("/camofox".length) || "/";
  const upstreamUrl = config.camofoxBaseUrl + upstreamPath + parsed.search;
  const headers = {};
  for (const [name, value] of Object.entries(req.headers)) {
    const lower = name.toLowerCase();
    if (["host", "connection", "content-length", "authorization", "x-api-key", "x-access-key", "x-admin-key"].includes(lower)) continue;
    headers[name] = Array.isArray(value) ? value.join(", ") : value;
  }
  headers.authorization = `Bearer ${config.camofoxAccessKey}`;
  headers["x-request-id"] = id;
  const hasBody = req.method !== "GET" && req.method !== "HEAD" &&
    (Number(req.headers["content-length"] || 0) > 0 || /chunked/i.test(String(req.headers["transfer-encoding"] || "")));
  const signal = AbortSignal.any([clientAbortSignal(req, res), AbortSignal.timeout(120000)]);
  let upstream;
  try {
    upstream = await fetch(upstreamUrl, {
      method: req.method,
      headers,
      body: hasBody ? req : undefined,
      duplex: hasBody ? "half" : undefined,
      signal
    });
  } catch (error) {
    if (req.aborted || res.destroyed) { try { res.destroy(); } catch { /* bo qua */ } return; }
    jsonLog("camofox_proxy_failed", { requestId: id, method: req.method, path: upstreamPath, error: error?.message || String(error) });
    if (res.headersSent) { try { res.destroy(); } catch { /* bo qua */ } return; }
    if (error?.name === "AbortError") sendJson(res, 504, openAiError("Server Camofox phản hồi quá chậm (quá 120 giây).", "gateway_error"));
    else sendJson(res, 502, openAiError("Không kết nối được tới server Camofox trên Gateway.", "gateway_error"));
    return;
  }
  try {
    copyHeaders(upstream, res);
    res.statusCode = upstream.status;
    await pipeAndCapture(upstream, res);
  } catch (error) {
    jsonLog("camofox_proxy_failed", { requestId: id, method: req.method, path: upstreamPath, error: error?.message || String(error) });
    if (!res.headersSent) sendJson(res, 502, openAiError("Lỗi khi nhận phản hồi từ server Camofox.", "gateway_error"));
    else { try { res.destroy(); } catch { /* bo qua */ } }
  }
}

async function handleBrowserPage(req, res, principal, id) {
  const clientId = browserClientId(req);
  const scope = browserPageScope(principal, clientId);

  if (req.method === "GET") {
    const page = getBrowserPage(scope);
    if (!page) {
      sendJson(
        res,
        404,
        openAiError("Chưa có snapshot tab Chrome mới.", "not_found_error")
      );
      return;
    }
    sendJson(res, 200, { object: "browser.page", data: page });
    return;
  }

  const page = parseBrowserPage(await readBody(req, config.browserPageMaxChars * 4));
  const { expiresAt } = storeBrowserPage(scope, page, config.browserPageTtlMs);
  jsonLog("browser_page_received", {
    requestId: id,
    principalType: principal.principalType,
    principalId: principal.principalId,
    clientId,
    source: page.source,
    textChars: page.text.length,
    expiresAt
  });
  sendJson(res, 202, {
    object: "browser.page.received",
    data: { url: page.url, title: page.title, textChars: page.text.length, expiresAt }
  });
}

function copyHeaders(upstream, res) {
  const blocked = new Set([
    "content-length",
    "connection",
    "keep-alive",
    "transfer-encoding",
    "content-encoding"
  ]);

  for (const [name, value] of upstream.headers.entries()) {
    if (!blocked.has(name.toLowerCase())) {
      res.setHeader(name, value);
    }
  }

  setCors(res);
}

function clientAbortSignal(req, res) {
  const controller = new AbortController();
  req.once("aborted", () => controller.abort());
  res.once("close", () => {
    if (!res.writableFinished) controller.abort();
  });
  return controller.signal;
}

function localDate() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: config.codexUsageTimezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date());
}

function usageFromResponsePayload(payload) {
  return payload?.usage || payload?.response?.usage || null;
}

// Model suy nghĩ lâu (ngữ cảnh lớn, đọc file / trang web dài) có thể im lặng hàng chục giây giữa các sự kiện SSE →
// Cloudflare / proxy cắt kết nối im lặng ~100 giây → Codex báo "stream disconnected before completion".
// Im lặng quá SSE_HEARTBEAT_MS thì gửi dòng chú thích SSE (": keepalive") – client bỏ qua, kết nối được giữ.
const SSE_HEARTBEAT_MS = Math.max(200, Number(process.env.SSE_HEARTBEAT_MS || 15000));
function heartbeatReader(reader, res, isSse) {
  let pending = null;
  let atBoundary = true; // chỉ chèn chú thích giữa 2 sự kiện, không chèn giữa 1 sự kiện đang gửi dở
  return {
    async read() {
      pending ||= reader.read();
      while (true) {
        let timer;
        const tick = new Promise((resolve) => { timer = setTimeout(() => resolve("tick"), SSE_HEARTBEAT_MS); });
        const r = await Promise.race([pending, tick]);
        clearTimeout(timer);
        if (r === "tick") {
          if (isSse && atBoundary && !res.writableEnded) res.write(": keepalive\n\n");
          continue;
        }
        pending = null;
        return r;
      }
    },
    sent(text) { if (text.length) atBoundary = /\n\r?\n$/.test(text); }
  };
}

async function pipeAndCapture(upstream, res, toolMap = null, onChunk = null) {
  if (!upstream.body) {
    res.end();
    return Buffer.alloc(0);
  }

  const isSse = /text\/event-stream/i.test(String(upstream.headers.get("content-type") || ""));
  const reader = heartbeatReader(upstream.body.getReader(), res, isSse);
  const captured = [];
  let capturedBytes = 0;
  const contentType = String(upstream.headers.get("content-type") || "");
  const restoreStream = toolMap && /text\/event-stream/i.test(contentType);
  const restoreJson = toolMap && !restoreStream && /json/i.test(contentType);
  const sse = restoreStream ? createSseNamespaceRestorer(toolMap) : null;
  const decoder = restoreStream ? new TextDecoder() : null;
  const jsonParts = [];

  const capture = (chunk) => {
    if (capturedBytes < config.maxCaptureBytes) {
      const remaining = config.maxCaptureBytes - capturedBytes;
      const part = chunk.length <= remaining ? chunk : chunk.subarray(0, remaining);
      captured.push(part);
      capturedBytes += part.length;
    }
  };

  if (toolMap && (restoreStream || restoreJson)) {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (restoreJson) {
        jsonParts.push(Buffer.from(value));
        continue;
      }
      const text = sse.push(decoder.decode(value, { stream: true }));
      if (text) {
        const chunk = Buffer.from(text);
        res.write(chunk);
        reader.sent(text);
        if (onChunk) onChunk(chunk);
        capture(chunk);
      }
    }
    let tail;
    if (restoreJson) {
      const raw = Buffer.concat(jsonParts);
      try {
        tail = Buffer.from(JSON.stringify(restoreNamespaceCalls(JSON.parse(raw.toString("utf8")), toolMap)));
      } catch {
        tail = raw;
      }
    } else {
      tail = Buffer.from(sse.push(decoder.decode()) + sse.flush());
    }
    if (tail.length) {
      res.write(tail);
      capture(tail);
    }
    res.end();
    return Buffer.concat(captured);
  }

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;

    const chunk = Buffer.from(value);
    res.write(chunk);
    if (isSse) reader.sent(chunk.subarray(-4).toString("latin1"));
    if (onChunk) onChunk(chunk);

    if (capturedBytes < config.maxCaptureBytes) {
      const remaining = config.maxCaptureBytes - capturedBytes;
      const part = chunk.length <= remaining ? chunk : chunk.subarray(0, remaining);
      captured.push(part);
      capturedBytes += part.length;
    }
  }

  res.end();
  return Buffer.concat(captured);
}

async function proxyModels(req, res, rawKey, principal, id) {
  if (memberSelectionEnabled(principal)) {
    res.setHeader("Cache-Control", "no-store");
    const list = await comboModelList(principal, rawKey, id);
    sendJson(res, 200, { ...list, data: withModelSpeed(list.data) });
    return;
  }
  const team = principal.team;
  const upstream = await upstreamFetch("/v1/models", {
    rawKey,
    requestId: id
  });

  copyHeaders(upstream, res);
  res.statusCode = upstream.status;

  if (!upstream.body) {
    res.end();
  } else {
    Readable.fromWeb(upstream.body).pipe(res);
  }

  jsonLog("models_completed", {
    requestId: id,
    team: team.code,
    status: upstream.status
  });
}

const CAPABILITY_KEEPALIVE_MS = Math.max(200, Number(process.env.CAPABILITY_KEEPALIVE_MS) || 15000);

// ---------- kho ảnh Gateway (ảnh công cụ tạo / sửa) ----------
const mediaStore = createMediaStore(mediaConfigFromEnv(), { log: jsonLog });
export function gatewayMediaStore() { return mediaStore; }

function sendMediaFile(res, meta, variant, { download = false, cacheSeconds = 0 } = {}) {
  const file = mediaStore.fileOf(meta, variant);
  const name = `simi-${meta.id.slice(0, 8)}-${variant === "original" ? "goc" : variant === "light" ? "nhe" : "xem-truoc"}.${file.ext}`;
  res.writeHead(200, {
    "content-type": file.type,
    "content-length": file.bytes,
    "cache-control": cacheSeconds > 0 ? `private, max-age=${cacheSeconds}` : "private, no-store",
    "x-content-type-options": "nosniff",
    "content-disposition": `${download ? "attachment" : "inline"}; filename="${name}"`,
    ...(variant === "original" ? { "x-simi-media-sha256": meta.sha256 } : {}),
    ...(file.fallback ? { "x-simi-media-fallback": "original" } : {})
  });
  createReadStream(file.path).on("error", () => res.destroy()).pipe(res);
}

// GET /v1/media/i/<id>/<loại>?e=<hạn>&s=<chữ ký> – link ký cho thẻ <img> / trình duyệt (không cần header xác thực)
async function handleSignedMedia(req, res, parsedUrl, id) {
  const [, , , , mediaId, variant] = parsedUrl.pathname.split("/");
  try {
    const meta = await mediaStore.verify(mediaId, variant, parsedUrl.searchParams.get("e"), parsedUrl.searchParams.get("s"));
    const left = Number(parsedUrl.searchParams.get("e")) - Math.floor(Date.now() / 1000);
    sendMediaFile(res, meta, variant, { download: parsedUrl.searchParams.get("dl") === "1", cacheSeconds: Math.max(0, Math.min(left, 86400)) });
    void mediaStore.touch(meta);
    jsonLog("media_access", { requestId: id, mediaId: meta.id, variant, auth: "signed", status: 200 });
  } catch (error) {
    const status = error.statusCode || 500;
    jsonLog("media_access", { requestId: id, mediaId: /^[A-Za-z0-9_-]{24}$/.test(mediaId || "") ? mediaId : "", variant: MEDIA_VARIANTS.includes(variant) ? variant : "", auth: "signed", status });
    sendJson(res, status, openAiError(status >= 500 ? "Lỗi kho ảnh" : error.message, status === 404 ? "not_found_error" : "permission_error"));
  }
}

// /v1/media/images (POST tải ảnh lên) · /v1/media/images/<id> (thông tin + link mới) · /<id>/<loại> (tải ảnh) · /<id>/links (POST link mới)
// – chỉ người cùng team với người tạo ảnh
async function handleMediaApi(req, res, principal, parsedUrl, id) {
  if (!mediaStore.enabled) {
    sendJson(res, 404, openAiError("Kho ảnh Gateway đang tắt (MEDIA_STORE_ENABLED=false).", "not_found_error"));
    return;
  }
  const parts = parsedUrl.pathname.split("/").filter(Boolean);
  const team = principal.team?.code;
  if (req.method === "POST" && parts.length === 3) {
    const contentType = String(req.headers["content-type"] || "");
    if (!/^image\/|application\/octet-stream/i.test(contentType)) {
      sendJson(res, 415, openAiError("Gửi ảnh dạng nhị phân (Content-Type image/png, image/jpeg…).", "invalid_request_error"));
      return;
    }
    const startedAt = Date.now();
    const bytes = await readBody(req, mediaStore.config.maxImageBytes + 1);
    const meta = await mediaStore.save(bytes, { team, userId: principal.userId, principalType: principal.principalType, source: "upload", model: req.headers["x-ltn-media-model"] });
    jsonLog("media_stored", { requestId: id, mediaId: meta.id, team, userId: principal.userId, source: "upload", bytes: meta.bytes, previewBytes: meta.preview?.bytes || 0, lightBytes: meta.light?.bytes || 0, variantMs: meta.variantMs, storeMs: Date.now() - startedAt, ...(meta.variantError ? { variantError: meta.variantError } : {}) });
    sendJson(res, 201, await mediaStore.describe(meta));
    return;
  }
  const mediaId = parts[3]; const tail = parts[4] || "";
  const meta = await mediaStore.read(mediaId);
  const deny = (status, message) => {
    jsonLog("media_access", { requestId: id, mediaId: /^[A-Za-z0-9_-]{24}$/.test(mediaId || "") ? mediaId : "", variant: tail, auth: "key", team, status });
    sendJson(res, status, openAiError(message, status === 404 ? "not_found_error" : "permission_error"));
  };
  if (!meta) return deny(404, "Ảnh không tồn tại hoặc đã bị dọn.");
  if (meta.team !== team) return deny(403, "Ảnh thuộc team khác – tài khoản này không có quyền xem.");
  if (req.method === "GET" && parts.length === 4) { sendJson(res, 200, await mediaStore.describe(meta)); return; }
  if (req.method === "POST" && parts.length === 5 && tail === "links") { sendJson(res, 200, await mediaStore.describe(meta)); return; }
  if (req.method === "GET" && parts.length === 5 && MEDIA_VARIANTS.includes(tail)) {
    sendMediaFile(res, meta, tail, { download: parsedUrl.searchParams.get("download") === "1" });
    void mediaStore.touch(meta);
    jsonLog("media_access", { requestId: id, mediaId: meta.id, variant: tail, auth: "key", team, status: 200 });
    return;
  }
  sendJson(res, 404, openAiError("Không tìm thấy route", "not_found_error"));
}

// Kết quả tạo / sửa ảnh (client gửi X-LTN-Media-Store: 1): lưu từng ảnh vào kho, thêm simi_media (ID + link) và bỏ
// b64_json (client không phải tải vài MB về). Lưu lỗi → giữ nguyên kết quả gốc + simi_media_error để client lưu tại máy.
async function storeGeneratedImages(captured, { req, principal, id, upstreamPath }) {
  const startedAt = Date.now();
  let payload;
  try { payload = JSON.parse(captured.toString("utf8")); } catch { return captured; }
  if (!Array.isArray(payload?.data) || !payload.data.some((item) => item?.b64_json)) return captured;
  const model = req._ltnMediaModel || "";
  try {
    const media = [];
    for (const [index, item] of payload.data.entries()) {
      if (!item?.b64_json) continue;
      const bytes = Buffer.from(String(item.b64_json).replace(/^data:[^,]+,/, ""), "base64");
      const meta = await mediaStore.save(bytes, { team: principal.team?.code, userId: principal.userId, principalType: principal.principalType, source: upstreamPath.includes("/edits") ? "edit" : "generate", model });
      media.push({ index, ...(await mediaStore.describe(meta)) });
      jsonLog("media_stored", { requestId: id, mediaId: meta.id, team: principal.team?.code, userId: principal.userId, source: "generate", model: meta.model, bytes: meta.bytes, previewBytes: meta.preview?.bytes || 0, lightBytes: meta.light?.bytes || 0, variantMs: meta.variantMs, ...(meta.variantError ? { variantError: meta.variantError } : {}) });
      if (req.headers["x-ltn-media-keep-b64"] !== "1") delete item.b64_json;
    }
    payload.simi_media = media;
    payload.simi_media_ms = Date.now() - startedAt;
  } catch (error) {
    jsonLog("media_store_failed", { requestId: id, team: principal.team?.code, reason: String(error.message || error).slice(0, 200) });
    payload.simi_media_error = String(error.message || error).slice(0, 200);
  }
  return Buffer.from(JSON.stringify(payload));
}

async function proxyCapability(req, res, rawKey, principal, id, upstreamPath) {
  // Combo membership only restricts conversational APIs. Other capability APIs
  // (media, web, embeddings, model lists) are forwarded unchanged to 9Router.
  const comboChecked = memberSelectionEnabled(principal) &&
    req.method === "POST" && upstreamPath.split("?")[0] === "/v1/messages";
  if (comboChecked) {
    if (!String(req.headers["content-type"] || "").includes("application/json")) {
      sendJson(res, 400, openAiError("API hội thoại yêu cầu application/json.", "invalid_request_error"));
      return;
    }
  }
  const startedAt = Date.now();
  const signal = clientAbortSignal(req, res);
  let body = req.method === "GET"
    ? undefined
    : await readBody(req, config.maxCapabilityBodyBytes);
  const bodyReadMs = Date.now() - startedAt;
  const connectionId = String(req.headers["x-connection-id"] || "").trim();
  if (comboChecked) {
    // Messages does not participate in Codex quota reservations. Keep limited_daily
    // accounts on /responses rather than providing an alternative quota bypass.
    const policy = codexConfigForPrincipal(principal);
    if (policy.routing.mode === "limited_daily") {
      sendJson(res, 403, openAiError("Tài khoản giới hạn hằng ngày cần dùng /v1/responses.", "permission_error"));
      return;
    }
    await assertComboModelAllowed(principal, parseModelRequest(body).model, id);
  }
  if (req.method === "POST" && upstreamPath.split("?")[0] === "/v1/messages" &&
      String(req.headers["content-type"] || "").includes("application/json")) {
    const schemaFixed = sanitizeToolSchemas(
      applyReasoningPolicy(parseModelRequest(body), principal, "messages"), "messages");
    if (schemaFixed.changed.length) {
      jsonLog("tool_schema_normalized", { requestId: id, format: "messages", tools: schemaFixed.changed });
    }
    body = JSON.stringify(schemaFixed.payload);
  }
  if (connectionId.length > 256 || /[\r\n]/.test(connectionId)) {
    const error = new Error("X-Connection-ID không hợp lệ.");
    error.statusCode = 400;
    throw error;
  }

  // Ảnh / video chất lượng cao thường mất hơn 100 giây mà không trả byte nào → Cloudflare cắt kết nối (lỗi 524)
  // dù model vẫn đang vẽ. Client gửi "X-LTN-Keepalive: 1" thì Gateway trả 200 ngay, cứ vài giây gửi 1 dấu cách
  // (JSON cho phép khoảng trắng ở đầu) để giữ kết nối, xong mới gửi JSON kết quả; lỗi upstream gói trong __ltn_status.
  const keepAlive = req.method === "POST" && req.headers["x-ltn-keepalive"] === "1" &&
    /^\/v1\/(images|videos)\//.test(upstreamPath.split("?")[0]);
  let beat = null;
  if (keepAlive) {
    res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no", "x-ltn-keepalive": "1" });
    res.write(" ");
    beat = setInterval(() => { if (!res.writableEnded && !res.destroyed) res.write(" "); }, CAPABILITY_KEEPALIVE_MS);
  }
  const endKeepAlive = (status, payload) => {
    clearInterval(beat);
    if (!res.writableEnded && !res.destroyed) res.end(typeof payload === "string" || Buffer.isBuffer(payload) ? payload : JSON.stringify({ __ltn_status: status, ...payload }));
  };

  let upstream;
  const upstreamAt = Date.now();
  try {
    upstream = await upstreamFetch(upstreamPath, {
      method: req.method,
      rawKey,
      requestId: id,
      accept: req.headers.accept || "*/*",
      contentType: req.method === "GET"
        ? null
        : String(req.headers["content-type"] || "application/json"),
      extraHeaders: connectionId ? { "x-connection-id": connectionId } : {},
      signal,
      body
    });
  } catch (error) {
    if (!keepAlive) throw error;
    endKeepAlive(error.statusCode || (error.code === "UPSTREAM_TIMEOUT" ? 504 : 502), { error: { message: String(error.message || error).slice(0, 500) } });
    return;
  }

  const upstreamHeadersMs = Date.now() - upstreamAt;
  let captured;
  if (keepAlive) {
    try { captured = Buffer.from(await upstream.arrayBuffer()); } catch (error) {
      endKeepAlive(502, { error: { message: "Mất kết nối tới dịch vụ ảnh khi đang nhận kết quả: " + String(error.message || error).slice(0, 300) } });
      return;
    }
    if (upstream.ok && mediaStore.enabled && req.headers["x-ltn-media-store"] === "1" &&
        /^\/v1\/images\/(generations|edits)$/.test(upstreamPath.split("?")[0])) {
      req._ltnMediaModel = (String(body || "").slice(0, 4000).match(/"model"\s*:\s*"([^"\\]{1,160})"/) || [])[1] || "";
      captured = await storeGeneratedImages(captured, { req, principal, id, upstreamPath });
    }
    if (upstream.ok) endKeepAlive(200, captured);
    else endKeepAlive(upstream.status, { __ltn_body: captured.toString("utf8").slice(0, 4000) });
  } else {
    copyHeaders(upstream, res);
    res.statusCode = upstream.status;
    captured = await pipeAndCapture(upstream, res);
  }
  let responseUsage = null;
  if ((upstream.headers.get("content-type") || "").includes("application/json") && captured.length) {
    try {
      responseUsage = usageFromResponsePayload(JSON.parse(captured.toString("utf8")));
    } catch {
      responseUsage = null;
    }
  }

  if (!isOutsideControlPrincipal(principal)) {
    const latencyMs = Date.now() - startedAt;
    await recordUserAnalytics({
      date: localDate(),
      principal,
      routeTier: "capability",
      selectedCombo: "",
      status: upstream.status,
      latencyMs,
      usage: responseUsage,
      clientIdHashPrefix: "",
      errorDetail: upstream.ok ? null : upstreamErrorDetail(captured, id, upstreamPath.split("?")[0], upstream.status)
    });
  }

  const listing = upstream.ok && /^\/v1\/models\/(?!info)/.test(upstreamPath) ? modelListSummary(captured) : null;
  jsonLog("capability_completed", {
    requestId: id,
    team: principal.team.code,
    principalType: principal.principalType,
    userId: principal.userId,
    path: upstreamPath.split("?")[0],
    status: upstream.status,
    latencyMs: Date.now() - startedAt,
    ...(listing ? listing : {}),
    ...mediaTimings(upstreamPath, body, captured, { bodyReadMs, upstreamHeadersMs, keepAlive })
  });
}

function assertInstallerComboId(value, name) {
  if (typeof value !== "string" || value.length === 0) {
    const error = new Error(`Thiếu Combo ID ${name}.`);
    error.statusCode = 503;
    throw error;
  }
  if (value.length > 200 || /[\r\n]/.test(value)) {
    const error = new Error(`Combo ID ${name} không hợp lệ.`);
    error.statusCode = 503;
    throw error;
  }
}

async function installerConfigForPrincipal(rawKey, principal, id) {
  // Camofox (dong 6): "1" neu server da bat proxy Camofox, rong neu chua. Dong 7 giu cho (khong dung).
  // Base URL cong khai bo cai tu tinh tu origin cua Gateway; key that khong bao gio gui cho client.
  const camofoxFlag = config.camofoxEnabled ? "1" : "";
  const codexConfig = codexConfigForPrincipal(principal);
  if (memberSelectionEnabled(principal)) {
    const catalog = await comboModelList(principal, rawKey, id);
    return ["LTN_CODEX_INSTALLER_V2", "combo_members", preferredDefaultModel(catalog.data), "", "", camofoxFlag, ""].join("\n");
  }
  const mode = codexConfig.routing?.mode || "";
  const premium = codexConfig.combos?.premium || "";
  const free = codexConfig.combos?.free || "";
  const test = codexConfig.combos?.test || "";
  const required = mode === "premium_always"
    ? [["combos.premium", premium]]
    : mode === "free_only"
      ? [["combos.free", free]]
      : mode === "test_only"
        ? [["combos.test", test]]
        : [["combos.premium", premium], ["combos.free", free]];

  for (const [name, comboId] of required) {
    assertInstallerComboId(comboId, name);
  }

  const upstream = await upstreamFetch("/v1/models", {
    rawKey,
    requestId: id
  });
  if (!upstream.ok) {
    const error = new Error(`Không xác minh được Combo qua /v1/models: HTTP ${upstream.status}.`);
    error.statusCode = 502;
    throw error;
  }

  const payload = await upstream.json();
  const models = Array.isArray(payload?.data) ? payload.data : [];
  for (const [, comboId] of required) {
    const matches = models.filter((item) => item?.id === comboId);
    if (matches.length === 0) {
      const error = new Error(`Thiếu Combo trên 9Router: ${comboId}`);
      error.statusCode = 503;
      throw error;
    }
    if (matches.some((item) => item.owned_by != null && item.owned_by !== "combo")) {
      const error = new Error(`Model '${comboId}' tồn tại nhưng owned_by không phải combo.`);
      error.statusCode = 503;
      throw error;
    }
  }

  return ["LTN_CODEX_INSTALLER_V2", mode, premium, free, test, camofoxFlag, ""].join("\n");
}

async function serveInstallerFile(res, path, contentType = "text/plain; charset=utf-8") {
  let body = await readFile(path);
  // Gateway chạy trên Windows: git / trình soạn thảo có thể đổi .sh sang CRLF → bash trên Ubuntu / macOS báo lỗi "\r".
  if (/shellscript/.test(contentType) && body.includes(13)) body = Buffer.from(body.toString("utf8").replace(/\r\n?/g, "\n"), "utf8");
  res.writeHead(200, {
    "content-type": contentType,
    "content-length": body.length,
    "cache-control": "public, max-age=60, must-revalidate",
    "x-content-type-options": "nosniff"
  });
  res.end(body);
}

async function proxyResponses(req, res, rawKey, principal, id) {
  const timer = createStageTimer({ requestId: id, kind: "responses", req, res, startedAt: req._ltnAcceptedAt });
  try {
    return await proxyResponsesTimed(req, res, rawKey, principal, id, timer);
  } catch (error) {
    if (error && typeof error === "object" && !error.ltnStage) error.ltnStage = timer.stage;
    throw error;
  } finally {
    timer.finish();
  }
}

// Mã truy vết 1 lượt chat (12/2026) – cùng 1 mã ở log app Văn Phòng AI (_turns.log) và log Gateway:
// lượt chạy bằng Codex: Codex tự gửi x-codex-turn-metadata {thread_id, turn_id} → "<thread_id>.<turn_id>";
// đường trả lời nhanh của app: app gửi x-ltn-trace-id. Chỉ là mã phiên / lượt (không phải bí mật).
export function traceFromHeaders(headers = {}) {
  const own = String(headers["x-ltn-trace-id"] || "").trim();
  if (/^[\w.:-]{4,120}$/.test(own)) return own;
  try {
    const meta = JSON.parse(String(headers["x-codex-turn-metadata"] || "").slice(0, 4000) || "null");
    if (meta && meta.thread_id && meta.turn_id) return `${meta.thread_id}.${meta.turn_id}`.replace(/[^\w.:-]/g, "").slice(0, 120);
  } catch { /* header lạ */ }
  return "";
}

async function proxyResponsesTimed(req, res, rawKey, principal, id, timer) {
  const receivedAt = Date.now();
  const trace = traceFromHeaders(req.headers);
  const authMs = Number.isFinite(req._ltnAcceptedAt) ? Math.round(performance.now() - req._ltnAcceptedAt) : null;
  const team = principal.team;
  const signal = clientAbortSignal(req, res);
  const raw = await timer.run("readBody", () => readBody(req, config.responsesMaxBodyBytes, (n) => { timer.bodyBytes = n; }));
  let payload;
  let route = null;
  let shouldReleaseRoute = false;

  try {
    payload = timer.runSync("parse", () => parseModelRequest(raw));
  } catch (error) {
    sendJson(
      res,
      error.statusCode || 400,
      openAiError(error.message, error.type || "invalid_request_error")
    );
    return;
  }

  const { originalMessages, toolResults, toolSummary } = timer.runSync("inspect", () => ({
    originalMessages: responseInputMessages(payload.input),
    // lượt "tiếp sau công cụ" (input kết thúc bằng kết quả công cụ) + số liệu công cụ để đo skill nào chậm
    toolResults: trailingToolResults(payload.input),
    toolSummary: requestToolSummary(payload.tools)
  }));
  // gọn payload (Đợt 1): bỏ bớt công cụ không thuộc việc hiện tại, cắt kết quả công cụ dài, bỏ ảnh / suy luận lượt cũ
  const trimCfg = trimConfig();
  let working = payload;
  let trimStats = null;
  let toolGroupStats = null;
  if (trimCfg.trimHistory) {
    const trimmed = timer.runSync("trim", () => trimHistory(working, trimCfg));
    working = trimmed.payload;
    if (trimChanged(trimmed.stats)) trimStats = trimmed.stats;
  }
  if (trimCfg.toolGroups) {
    const grouped = timer.runSync("toolGroups", () => selectToolGroups(working, { conversation: conversationKey(payload, req.headers) }));
    working = grouped.payload;
    if (grouped.stats.toolsAfter < grouped.stats.toolsBefore || grouped.stats.enabledInTurn.length) toolGroupStats = grouped.stats;
  }
  // trần byte cứng 500 KB cho bước công cụ: cắt leo thang khi payload còn vượt (ảnh cũ, kết quả đã đọc,
  // kết quả mới nhất), luôn giữ ảnh chụp mới nhất. Tắt bằng GATEWAY_PAYLOAD_BUDGET_BYTES=0.
  if (trimCfg.trimHistory) {
    const budgetedBytes = timer.runSync("byteBudget", () => enforceByteBudget(working, undefined, { conversation: conversationKey(payload, req.headers) }));
    working = budgetedBytes.payload;
    if (budgetedBytes.stats.bytesAfter < budgetedBytes.stats.bytesBefore) {
      jsonLog("responses_byte_budget", { requestId: id, ...(trace ? { trace } : {}), ...budgetedBytes.stats });
    }
  }
  const outsideControl = isOutsideControlPrincipal(principal);
  const memoryDisabled = outsideControl || principal.memoryMode === "none";
  const focusText = currentUserText(payload.input);
  const { systemContent } = memoryDisabled
    ? { systemContent: "" }
    : await timer.run("memory", () => memoryForConversation(team, principal, conversationKey(payload, req.headers), { focus: focusText }));
  let withMemory = memoryDisabled ? working : timer.runSync("injectMemory", () => injectResponsesMemory(working, systemContent));
  // đổi chủ đề giữa đoạn chat: mục bộ nhớ khớp rõ với tin nhắn hiện tại mà bản đã chọn chưa có → 1 tin developer ngay trước tin đó
  if (!memoryDisabled && Array.isArray(withMemory.input)) {
    const recall = await timer.run("memoryRecall", () => recallForTurn(team, principal, focusText, systemContent));
    const at = recall ? currentTurnStart(withMemory.input) : -1;
    if (at >= 0) {
      const input = withMemory.input.slice();
      input.splice(at, 0, { type: "message", role: "developer", content: [{ type: "input_text", text: recall }] });
      withMemory = { ...withMemory, input };
      jsonLog("memory_recall", { requestId: id, ...(trace ? { trace } : {}), chars: recall.length });
    }
  }
  // Codex (có nhóm công cụ MCP): 1 câu cố định báo nhóm chuyên sâu chỉ bật khi cần – cố định theo loại client nên không phá bộ nhớ đệm
  if (trimCfg.toolGroups && Array.isArray(payload.tools) && payload.tools.some((t) => t?.type === "namespace")) {
    const hint = trimCfg.enableInTurn ? TOOL_GROUPS_HINT : TOOL_GROUPS_HINT_LEGACY;
    withMemory = { ...withMemory, instructions: withMemory.instructions ? `${withMemory.instructions}\n\n${hint}` : hint };
  }
  const budgeted = timer.runSync("budget", () => budgetResponsesPayload(withMemory));
  if (budgetChanged(budgeted.stats)) {
    jsonLog("responses_context_budgeted", { requestId: id, ...(trace ? { trace } : {}), ...budgeted.stats });
  }
  const schemaFixed = timer.runSync("schema", () => sanitizeToolSchemas(applyReasoningPolicy(budgeted.payload, principal, "responses", { toolStep: toolResults.length > 0 }), "responses"));
  if (schemaFixed.changed.length) {
    jsonLog("tool_schema_normalized", { requestId: id, ...(trace ? { trace } : {}), format: "responses", tools: schemaFixed.changed });
  }
  const { payload: upstreamPayload, toolMap } = timer.runSync("flatten", () => flattenNamespaceTools(schemaFixed.payload));
  route = await timer.run("route", () => selectCodexRoute({
    team,
    principal,
    headers: req.headers
  }));
  shouldReleaseRoute = true;
  if (memberSelectionEnabled(principal)) {
    // Người dùng chọn model trong Combo. Model không thuộc Combo đang tới lượt (chọn model Premium khi đã hết lượt Premium,
    // config cũ ghi tên Combo / "auto", model vừa bị bỏ khỏi Combo) hoặc tạm không đọc được Combo từ 9Router
    // → tự chạy bằng chính Combo đó (9Router tự chọn model còn dùng được) thay vì báo lỗi 403 / 503 cho người dùng.
    // Model ngoài mọi Combo được cấp vẫn bị từ chối (403) như trước.
    let allowed = null; let reason = "";
    timer.enter("combo");
    try { allowed = await allowedComboModels(principal, id, [route.selectedCombo]); } catch (error) { reason = error.message; }
    if (allowed && !allowed.includes(payload.model)) {
      const requested = String(payload.model || "");
      const policyCombos = comboIdsForPolicy(resolvePrincipalCodexPolicy(principal));
      let entitled = !requested || requested === "auto" || policyCombos.includes(requested);
      if (!entitled) {
        try { entitled = (await allowedComboModels(principal, id, policyCombos)).includes(requested); } catch { entitled = false; }
      }
      if (!entitled) {
        await route.release();
        await assertComboModelAllowed(principal, payload.model, id, [route.selectedCombo]); // ném lỗi 403 kèm danh sách model được dùng
      }
      reason = "not_in_current_combo";
    }
    if (!allowed || reason) {
      upstreamPayload.model = route.selectedCombo;
      res.setHeader("x-ltn-model-routed", route.selectedCombo);
      jsonLog("codex_model_auto_combo", { requestId: id, ...(trace ? { trace } : {}), userId: principal.userId, requested: String(payload.model || "").slice(0, 120), combo: route.selectedCombo, reason: reason || "not_in_combo" });
    }
    timer.enter("gateway");
  } else {
    upstreamPayload.model = route.selectedCombo;
  }

  jsonLog("codex_route_selected", {
    requestId: id, ...(trace ? { trace } : {}),
    team: team.code,
    principalType: principal.principalType,
    userId: principal.userId,
    routeTier: route.routeTier,
    requestNumber: route.requestNumber,
    limit: route.limit,
    selectedCombo: route.selectedCombo,
    selectedModel: upstreamPayload.model,
    clientIdHashPrefix: route.clientIdHashPrefix
  });

  jsonLog("responses_started", {
    requestId: id,
    ...(trace ? { trace } : {}),
    team: team.code,
    model: upstreamPayload.model
  });

  const upstreamBody = timer.runSync("serialize", () => JSON.stringify(upstreamPayload));
  // việc nặng (đoạn dài nhiều bước, ảnh): mỗi người tối đa vài request cùng lúc – câu chào của người khác không phải chờ
  const heavy = raw.length > heavyBytes();
  // xếp hàng theo người (tài khoản cá nhân) hoặc theo máy (key team dùng chung + mã máy); không biết là ai thì không xếp hàng
  // (không gộp cả team chung 1 hàng – như thế việc của người này lại chặn người khác)
  const clientHeader = String(req.headers["x-ltn-client-id"] || "").trim();
  const heavyOwner = principal.userId || route.clientIdHashPrefix || (clientHeader ? createHash("sha256").update(clientHeader).digest("hex").slice(0, 12) : "");
  const releaseHeavy = heavy && heavyOwner
    ? await timer.run("queue", () => acquireHeavy(heavyOwner))
    : () => {};
  const stagesMs = timer.snapshot();
  timer.enter("upstream");
  const startedAt = Date.now();
  try {
    let upstream;
    try {
      upstream = await upstreamFetch("/v1/responses", {
        method: "POST",
        rawKey,
        requestId: id, ...(trace ? { trace } : {}),
        accept: req.headers.accept || "*/*",
        signal,
        body: upstreamBody,
        retry: true,
        onRetry: (r) => jsonLog("upstream_retry", { requestId: id, ...(trace ? { trace } : {}), path: "/v1/responses", model: upstreamPayload.model, ...r })
      });
    } finally {
      releaseHeavy();
    }
    // thời gian 9Router / nhà cung cấp bắt đầu trả lời (chưa tính lúc stream) – để biết chậm nằm ở đâu
    const upstreamFirstByteMs = Date.now() - startedAt;
    timer.enter("stream");

    copyHeaders(upstream, res);
    res.setHeader("X-LTN-Route-Tier", route.routeTier);
    res.setHeader("X-LTN-Selected-Model", upstreamPayload.model);
    if (route.premiumRemaining !== null) {
      res.setHeader("X-LTN-Premium-Remaining", String(route.premiumRemaining));
    }
    res.statusCode = upstream.status;
    // lúc model bắt đầu ra chữ / suy nghĩ / gọi công cụ (sự kiện *.delta đầu tiên) – user thấy "bắt đầu trả lời" từ đây
    let firstTokenMs = null;
    const captured = await pipeAndCapture(upstream, res, upstream.ok ? toolMap : null, (chunk) => {
      if (firstTokenMs === null && chunk.includes('delta"')) firstTokenMs = Date.now() - startedAt;
    });
    let responseUsage = null;
    let succeeded = false;

    if (upstream.ok) {
      let assistantText = "";
      let completed = false;
      try {
        if (payload.stream) {
          const rawSse = captured.toString("utf8");
          completed = responsesSseCompleted(rawSse);
          assistantText = assistantTextFromSse(rawSse);
        } else {
          const responsePayload = JSON.parse(captured.toString("utf8"));
          responseUsage = usageFromResponsePayload(responsePayload);
          completed = responsesJsonSucceeded(responsePayload);
          assistantText = assistantTextFromJson(responsePayload);
        }
      } catch {
        assistantText = "";
      }

      succeeded = completed;
      if (completed) {
        await route.confirm();
        shouldReleaseRoute = false;
        if (!outsideControl && principal.memoryMode === "full") scheduleMemoryExtraction({
          team,
          principal,
          rawKey,
          originalMessages,
          assistantText,
          requestId: id, ...(trace ? { trace } : {})
        });
      }
    }

    if (!outsideControl) {
      const latencyMs = Date.now() - startedAt;
      await recordUserAnalytics({
        date: localDate(),
        principal,
        routeTier: route.routeTier,
        selectedCombo: route.selectedCombo,
        status: upstream.status,
        latencyMs,
        usage: responseUsage,
        clientIdHashPrefix: route.clientIdHashPrefix,
        errorDetail: upstream.ok ? null : upstreamErrorDetail(captured, id, "/v1/responses", upstream.status)
      });
    }

    // người dùng bấm Dừng (đóng kết nối) thì không tính là model lỗi
    if (!signal.aborted) recordModelSpeed(upstreamPayload.model, { ok: succeeded, firstTokenMs: firstTokenMs ?? (succeeded ? Date.now() - startedAt : null) });

    jsonLog("responses_completed", {
      requestId: id,
      ...(trace ? { trace } : {}),
      team: team.code,
      principalType: principal.principalType,
      userId: principal.userId,
      model: upstreamPayload.model,
      status: upstream.status,
      latencyMs: Date.now() - startedAt,
      gatewayMs: startedAt - receivedAt,
      ...(authMs !== null ? { authMs } : {}),
      stagesMs,
      ...(heavy ? { heavy: true } : {}),
      upstreamFirstByteMs,
      firstTokenMs,
      requestBytes: raw.length,
      upstreamBytes: upstreamBody.length,
      images: (upstreamBody.match(/"input_image"/g) || []).length,
      toolStep: toolResults.length > 0,
      ...(toolResults.length ? { toolResults } : {}),
      toolCalls: upstream.ok ? responseToolCalls(captured, payload.stream === true) : [],
      toolsDefined: toolSummary.toolsDefined,
      toolsSent: Array.isArray(upstreamPayload.tools) ? upstreamPayload.tools.length : 0,
      ...(toolGroupStats?.hidden.length ? { hiddenToolGroups: toolGroupStats.hidden } : {}),
      ...(toolGroupStats?.enabledInTurn?.length ? { toolGroupsEnabledInTurn: toolGroupStats.enabledInTurn } : {}),
      ...(trimStats ? { trimmed: trimStats } : {}),
      ...(toolSummary.hostedTools.length ? { hostedTools: toolSummary.hostedTools } : {})
    });
  } catch (error) {
    // 9Router không phản hồi / đứt giữa chừng cũng tính là lỗi của model đó
    if (!signal.aborted) recordModelSpeed(upstreamPayload.model, { ok: false });
    throw error;
  } finally {
    if (shouldReleaseRoute) {
      await route.release();
    }
  }
}

async function handleChat(req, res, rawKey, principal, id) {
  const timer = createStageTimer({ requestId: id, kind: "chat", req, res, startedAt: req._ltnAcceptedAt });
  try {
    return await handleChatTimed(req, res, rawKey, principal, id, timer);
  } catch (error) {
    if (error && typeof error === "object" && !error.ltnStage) error.ltnStage = timer.stage;
    throw error;
  } finally {
    timer.finish();
  }
}

async function handleChatTimed(req, res, rawKey, principal, id, timer) {
  const receivedAt = Date.now();
  const authMs = Number.isFinite(req._ltnAcceptedAt) ? Math.round(performance.now() - req._ltnAcceptedAt) : null;
  const team = principal.team;
  const outsideControl = isOutsideControlPrincipal(principal);
  const signal = clientAbortSignal(req, res);
  const raw = await timer.run("readBody", () => readBody(req, undefined, (n) => { timer.bodyBytes = n; }));
  let payload;

  try {
    payload = timer.runSync("parse", () => JSON.parse(raw.toString("utf8")));
  } catch {
    sendJson(res, 400, openAiError("JSON không hợp lệ", "invalid_request_error"));
    return;
  }

  if (!Array.isArray(payload.messages)) {
    sendJson(
      res,
      400,
      openAiError("messages phải là một mảng", "invalid_request_error")
    );
    return;
  }

  const toolsDefined = Array.isArray(payload.tools) ? payload.tools.length : 0;
  timer.enter("schema");
  payload = applyReasoningPolicy(payload, principal, "chat");
  {
    const schemaFixed = sanitizeToolSchemas(payload, "chat");
    if (schemaFixed.changed.length) {
      jsonLog("tool_schema_normalized", { requestId: id, format: "chat", tools: schemaFixed.changed });
    }
    payload = schemaFixed.payload;
  }
  timer.enter("gateway");

  if (memberSelectionEnabled(principal)) {
    if (codexConfigForPrincipal(principal).routing.mode === "limited_daily") {
      sendJson(res, 403, openAiError("Tài khoản giới hạn hằng ngày cần dùng /v1/responses.", "permission_error"));
      return;
    }
    await timer.run("combo", () => assertComboModelAllowed(principal, parseModelRequest(raw).model, id));
  }

  // injectMemory creates a new array and does not mutate the original messages.
  // Keep the original reference instead of cloning potentially large prompts.
  const originalMessages = payload.messages;
  if (!outsideControl && principal.memoryMode !== "none") {
    const lastUser = [...payload.messages].reverse().find((m) => m?.role === "user");
    const focus = typeof lastUser?.content === "string" ? lastUser.content : Array.isArray(lastUser?.content) ? lastUser.content.map((p) => p?.text || "").join("\n") : "";
    const { companyMemory, teamMemory, userMemory } = await timer.run("memory", () => loadMemoryContext(team, principal, { focus }));
    timer.enter("injectMemory");
    payload.messages = injectMemory(
      payload.messages,
      team,
      companyMemory,
      teamMemory,
      userMemory,
      principal
    );
  }

  timer.enter("gateway");
  jsonLog("chat_started", {
    requestId: id,
    team: team.code,
    principalType: principal.principalType,
    userId: principal.userId,
    model: payload.model || null,
    stream: Boolean(payload.stream)
  });

  const upstreamBody = timer.runSync("serialize", () => JSON.stringify(payload));
  const stagesMs = timer.snapshot();
  timer.enter("upstream");
  const startedAt = Date.now();
  const upstream = await upstreamFetch("/v1/chat/completions", {
    method: "POST",
    rawKey,
    requestId: id,
    accept: req.headers.accept || "*/*",
    signal,
    body: upstreamBody,
    retry: true,
    onRetry: (r) => jsonLog("upstream_retry", { requestId: id, path: "/v1/chat/completions", ...r })
  });
  const upstreamFirstByteMs = Date.now() - startedAt;
  timer.enter("stream");

  copyHeaders(upstream, res);
  res.statusCode = upstream.status;

  let firstTokenMs = null;
  const captured = await pipeAndCapture(upstream, res, null, (chunk) => {
    if (firstTokenMs === null && (chunk.includes('"content"') || chunk.includes('"tool_calls"') || chunk.includes('delta"'))) firstTokenMs = Date.now() - startedAt;
  });

  let assistantText = "";
  if (upstream.ok) {
    try {
      if (payload.stream) {
        assistantText = assistantTextFromSse(captured.toString("utf8"));
      } else {
        assistantText = assistantTextFromJson(
          JSON.parse(captured.toString("utf8"))
        );
      }
    } catch {
      assistantText = "";
    }

    if (!outsideControl && principal.memoryMode === "full") scheduleMemoryExtraction({
      team,
      principal,
      rawKey,
      originalMessages,
      assistantText,
      requestId: id
    });
  }

  jsonLog("chat_completed", {
    requestId: id,
    team: team.code,
    principalType: principal.principalType,
    userId: principal.userId,
    status: upstream.status,
    latencyMs: Date.now() - startedAt,
    gatewayMs: startedAt - receivedAt,
    ...(authMs !== null ? { authMs } : {}),
    stagesMs,
    upstreamFirstByteMs,
    firstTokenMs,
    requestBytes: raw.length,
    upstreamBytes: upstreamBody.length,
    toolsDefined
  });
}

function isAdmin(req) {
  if (!config.adminToken) return false;
  return getBearerToken(req.headers) === config.adminToken;
}

function isConfiguredAdminHost(req) {
  const host = String(req.headers.host || "").split(":")[0].toLowerCase();
  return config.adminAllowedHosts.includes(host);
}

export function createGatewayServer() {
  return http.createServer(async (req, res) => {
  req._ltnAcceptedAt = performance.now();
  const id = makeRequestId(req.headers["x-request-id"]);
  const parsedUrl = new URL(req.url || "/", "http://gateway.local");
  const pathname = parsedUrl.pathname;
  const hasQuery = Boolean(parsedUrl.search);
  res.setHeader("x-request-id", id);

  if (req.url?.startsWith("/admin/api/v1/")) {
    await handleAdminApi(req, res);
    return;
  }

  if (config.adminUiEnabled && pathname === "/" && isConfiguredAdminHost(req)) {
    res.writeHead(302, {
      location: `/admin${parsedUrl.search}`,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff"
    });
    res.end();
    return;
  }

  if (config.adminUiEnabled && pathname === "/admin/" && isConfiguredAdminHost(req)) {
    res.writeHead(308, {
      location: `/admin${parsedUrl.search}`,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff"
    });
    res.end();
    return;
  }

  if (await handleAdminStatic(req, res)) {
    return;
  }

  if (req.method === "OPTIONS") {
    handleOptions(res);
    return;
  }

  // Sảnh trên điện thoại (PWA): trang tĩnh /m + đổi mã QR lấy phiên (không cần key)
  if ((req.method === "GET" || req.method === "HEAD") && isMobileSitePath(pathname)) {
    await serveMobileSite(req, res, pathname);
    return;
  }
  if (req.method === "POST" && pathname === "/v1/mobile/claim") {
    try { await handleMobileClaim(req, res); } catch (error) {
      if (!res.headersSent) sendJson(res, error?.statusCode || 500, openAiError(error?.message || "Không đăng nhập được", error?.type || "gateway_error"));
    }
    return;
  }

  // bản phát hành app Văn Phòng AI (trang tải + latest.json cho tự cập nhật)
  if (isReleasePath(pathname)) {
    try {
      await handleRelease(req, res, pathname);
    } catch (error) {
      jsonLog("app_release_failed", { error: error?.message || String(error) });
      if (!res.headersSent) sendJson(res, 500, openAiError("Không đọc được bản phát hành", "gateway_error"));
      else res.destroy();
    }
    return;
  }

  if (req.method === "GET" && pathname === "/install/codex.ps1" && !hasQuery) {
    try {
      await serveInstallerFile(res, codexBootstrapPath);
    } catch (error) {
      jsonLog("installer_download_failed", {
        route: "bootstrap",
        error: error?.message || String(error)
      });
      sendJson(
        res,
        500,
        openAiError("Không thể tải Codex installer", "gateway_error")
      );
    }
    return;
  }

  if (req.method === "GET" && pathname === "/install/codex-full.ps1" && !hasQuery) {
    try {
      await serveInstallerFile(res, codexFullInstallerPath);
    } catch (error) {
      jsonLog("installer_download_failed", {
        route: "full",
        error: error?.message || String(error)
      });
      sendJson(
        res,
        500,
        openAiError("Không thể tải Codex installer", "gateway_error")
      );
    }
    return;
  }

  if (req.method === "GET" && pathname === "/install/codex.sh" && !hasQuery) {
    try {
      await serveInstallerFile(
        res,
        codexUnixBootstrapPath,
        "text/x-shellscript; charset=utf-8"
      );
    } catch (error) {
      jsonLog("installer_download_failed", {
        route: "unix-bootstrap",
        error: error?.message || String(error)
      });
      sendJson(
        res,
        500,
        openAiError("Không thể tải Codex installer", "gateway_error")
      );
    }
    return;
  }

  if (req.method === "GET" && pathname === "/install/codex-full.sh" && !hasQuery) {
    try {
      await serveInstallerFile(
        res,
        codexUnixFullInstallerPath,
        "text/x-shellscript; charset=utf-8"
      );
    } catch (error) {
      jsonLog("installer_download_failed", {
        route: "unix-full",
        error: error?.message || String(error)
      });
      sendJson(
        res,
        500,
        openAiError("Không thể tải Codex installer", "gateway_error")
      );
    }
    return;
  }

  if (req.method === "GET" && pathname === "/install/browser-bridge.mjs" && !hasQuery) {
    try {
      await serveInstallerFile(
        res,
        browserBridgeScriptPath,
        "text/javascript; charset=utf-8"
      );
    } catch (error) {
      jsonLog("browser_bridge_download_failed", {
        error: error?.message || String(error)
      });
      sendJson(res, 500, openAiError("Không thể tải browser bridge", "gateway_error"));
    }
    return;
  }

  if (req.method === "GET" && !hasQuery && pathname === "/install/manifest.json") {
    try {
      const manifest = await buildAutoUpdateManifest();
      res.writeHead(200, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff"
      });
      res.end(JSON.stringify(manifest));
    } catch (error) {
      jsonLog("auto_update_manifest_failed", { error: error?.message || String(error) });
      sendJson(res, 500, openAiError("Không tạo được manifest cập nhật", "gateway_error"));
    }
    return;
  }

  if (req.method === "GET" && !hasQuery && pathname === "/install/tools/auto-update.mjs") {
    try {
      await serveInstallerFile(res, autoUpdateScriptPath, "text/javascript; charset=utf-8");
    } catch {
      sendJson(res, 404, openAiError("Không tìm thấy local tool", "not_found_error"));
    }
    return;
  }

  if (req.method === "GET" && !hasQuery && localToolPaths.has(pathname)) {
    const toolPath = localToolPaths.get(pathname);
    const contentType = pathname.endsWith(".py")
      ? "text/x-python; charset=utf-8"
      : "text/javascript; charset=utf-8";
    try {
      await serveInstallerFile(res, toolPath, contentType);
    } catch (error) {
      jsonLog("local_tool_download_failed", {
        path: pathname,
        error: error?.message || String(error)
      });
      sendJson(res, 404, openAiError("Không tìm thấy local tool", "not_found_error"));
    }
    return;
  }

  if (req.method === "GET" && (pathname === "/chrome" || pathname === "/chrome/")) {
    // link ngắn gửi nhân viên: trang hướng dẫn cài SIMI cho Chrome (có hình minh hoạ)
    res.writeHead(302, { location: "/install/browser-extension/huong-dan.html", "cache-control": "no-store" });
    res.end();
    return;
  }

  if (
    req.method === "GET" &&
    pathname.startsWith("/install/browser-extension/") &&
    !hasQuery
  ) {
    const assetName = pathname.slice("/install/browser-extension/".length);
    if (assetName === "files.txt") {
      // danh sách file để bộ cài tải đủ (thêm file mới vào extension không phải sửa bộ cài)
      const body = Buffer.from(browserExtensionFiles.join("\n") + "\n", "utf8");
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8", "content-length": body.length, "cache-control": "no-store" });
      res.end(body);
      return;
    }
    if (!/^[A-Za-z0-9._-]+$/.test(assetName)) {
      sendJson(res, 404, openAiError("Không tìm thấy browser extension asset", "not_found_error"));
      return;
    }
    try {
      const assetPath = resolve(browserExtensionRoot, assetName);
      const normalizedRoot = browserExtensionRoot.endsWith("\\") || browserExtensionRoot.endsWith("/")
        ? browserExtensionRoot
        : `${browserExtensionRoot}${process.platform === "win32" ? "\\" : "/"}`;
      if (!assetPath.startsWith(normalizedRoot)) {
        sendJson(res, 404, openAiError("Không tìm thấy browser extension asset", "not_found_error"));
        return;
      }
      const contentType = assetName.endsWith(".json")
        ? "application/json; charset=utf-8"
        : assetName.endsWith(".html")
          ? "text/html; charset=utf-8"
          : assetName.endsWith(".css")
            ? "text/css; charset=utf-8"
            : assetName.endsWith(".png")
              ? "image/png"
              : "text/javascript; charset=utf-8";
      await serveInstallerFile(res, assetPath, contentType);
    } catch (error) {
      jsonLog("browser_extension_download_failed", {
        assetName,
        error: error?.message || String(error)
      });
      sendJson(res, 404, openAiError("Không tìm thấy browser extension asset", "not_found_error"));
    }
    return;
  }

  if (req.method === "GET" && !hasQuery && pathname === "/install/skills/index.json") {
    // danh sách skill cho nút "/" của SIMI cho Chrome (công khai như chính các SKILL.md)
    const body = Buffer.from(JSON.stringify(await managedSkillIndex()), "utf8");
    res.writeHead(200, { "content-type": "application/json; charset=utf-8", "content-length": body.length, "cache-control": "public, max-age=300" });
    res.end(body);
    return;
  }

  if (req.method === "GET" && !hasQuery && managedSkillPaths.has(pathname)) {
    try {
      await serveInstallerFile(
        res,
        managedSkillPaths.get(pathname),
        "text/markdown; charset=utf-8"
      );
    } catch (error) {
      jsonLog("installer_skill_download_failed", {
        path: pathname,
        error: error?.message || String(error)
      });
      sendJson(
        res,
        500,
        openAiError("Không thể tải Codex skill", "gateway_error")
      );
    }
    return;
  }

  if (req.method === "GET" && pathname === "/health") {
    let teams = 0;
    try {
      teams = (await loadTeams()).byCode.size;
    } catch {
      teams = 0;
    }

    sendJson(res, 200, {
      status: "ok",
      service: "ltn-gateway",
      version: "1.0.0",
      teams,
      memoryUpdateEnabled: config.memoryUpdateEnabled,
      oneDriveMode: config.oneDrive.mode,
      upstream: config.upstreamBaseUrl
    });
    return;
  }

  if (req.method === "GET" && pathname === "/internal/teams") {
    if (!isAdmin(req)) {
      sendJson(res, 401, openAiError("Không có quyền", "authentication_error"));
      return;
    }

    const teams = await loadTeams({ force: true });
    sendJson(res, 200, {
      data: [...teams.byCode.values()].map((team) => ({
        code: team.code,
        displayName: team.displayName,
        memoryFile: team.memoryFile,
        enabled: team.enabled
      }))
    });
    return;
  }

  if (req.method === "GET" && pathname.startsWith("/v1/media/i/")) {
    await handleSignedMedia(req, res, parsedUrl, id);
    return;
  }

  const supported =
    ((req.method === "GET" || req.method === "POST") && (pathname === "/v1/media/images" || pathname.startsWith("/v1/media/images/"))) ||
    (req.method === "GET" && pathname === "/v1/models") ||
    (req.method === "GET" && isCapabilityGetPath(pathname)) ||
    (req.method === "GET" && pathname === "/v1/codex/config") ||
    (req.method === "GET" && pathname === "/v1/codex/model-catalog") ||
    (req.method === "GET" && pathname === "/v1/codex/installer-config") ||
    (req.method === "GET" && pathname === "/v1/browser/page") ||
    (req.method === "POST" && pathname === "/v1/chat/completions") ||
    (req.method === "POST" && pathname === "/v1/responses") ||
    (req.method === "POST" && pathname === "/v1/browser/page") ||
    (req.method === "POST" && pathname === "/v1/simi/update-report") ||
    (req.method === "POST" && pathname === "/v1/feedback") ||
    ((req.method === "GET" || req.method === "POST") && isLobbyPath(pathname)) ||
    ((req.method === "GET" || req.method === "POST") && isMobileApiPath(pathname)) ||
    (req.method === "POST" && capabilityPostPaths.has(pathname)) ||
    ((req.method === "GET" || req.method === "POST" || req.method === "PUT" || req.method === "PATCH" || req.method === "DELETE") && isCamofoxPath(pathname));

  if (!supported) {
    sendJson(res, 404, openAiError("Không tìm thấy route", "not_found_error"));
    return;
  }

  try {
    let rawKey = getBearerToken(req.headers);

    if (!rawKey) {
      sendJson(
        res,
        401,
        openAiError("Thiếu Bearer API key", "authentication_error")
      );
      return;
    }

    // token phiên điện thoại (vpm_…) → đúng người đã ghép từ máy tính; chỉ dùng cho Sảnh
    const principal = isMobileToken(rawKey) ? await mobileSessions().authenticate(rawKey) : await authenticatePrincipal(rawKey);

    if (!principal) {
      sendJson(
        res,
        401,
        openAiError(
          "API key chưa được đăng ký",
          "authentication_error"
        )
      );
      return;
    }

    if (!principal.enabled) {
      sendJson(
        res,
        403,
        openAiError("Principal đã bị vô hiệu hóa", "permission_error")
      );
      return;
    }

    if (!principal.team?.enabled) {
      sendJson(
        res,
        403,
        openAiError("Team đã bị vô hiệu hóa", "permission_error")
      );
      return;
    }

    if (principal.mobile && isMobileAiPath(req.method, pathname)) {
      // Chat AI trên điện thoại: dùng key (đã mã hoá lúc ghép) của chính người đó, như đang ở máy tính
      const real = mobileSessions().rawKeyFor(principal);
      if (!real) {
        sendJson(res, 403, openAiError("Điện thoại này chưa bật Chat AI – trên máy tính mở Sảnh, bấm 📱 rồi ghép lại điện thoại (1 lần).", "permission_error"));
        return;
      }
      rawKey = real;
      if (principal.principalType === "team" && principal.mobile.clientId) req.headers["x-ltn-client-id"] = principal.mobile.clientId;
    } else if (principal.mobile && !isLobbyPath(pathname) && pathname !== "/v1/mobile/logout") {
      sendJson(res, 403, openAiError("Phiên điện thoại chỉ dùng cho Sảnh và Chat AI", "permission_error"));
      return;
    }
    if (isMobileApiPath(pathname)) {
      await handleMobileApi(req, res, principal, pathname, rawKey);
      return;
    }

    // Sảnh online (app Văn Phòng AI): cập nhật vị trí/trạng thái rất thường xuyên → không ghi log xác thực mỗi lần
    if (isLobbyPath(pathname)) {
      await handleLobby(req, res, principal, parsedUrl);
      return;
    }

    jsonLog("auth_principal_resolved", {
      requestId: id,
      method: req.method,
      path: pathname,
      authMs: Math.round(performance.now() - req._ltnAcceptedAt),
      principalType: principal.principalType,
      principalId: principal.principalId,
      userId: principal.userId,
      teamId: principal.teamId
    });

    if (pathname === "/v1/media/images" || pathname.startsWith("/v1/media/images/")) {
      await handleMediaApi(req, res, principal, parsedUrl, id);
      return;
    }

    if (req.method === "GET" && pathname === "/v1/codex/config") {
      const clientConfig = codexConfigForPrincipal(principal);
      if (memberSelectionEnabled(principal)) {
        const catalog = await comboModelList(principal, rawKey, id);
        clientConfig.defaultModel = preferredDefaultModel(catalog.data);
        clientConfig.modelCatalog = { models: catalog.models };
      }
      res.setHeader("Cache-Control", "no-store");
      sendJson(res, 200, clientConfig);
      return;
    }

    if (req.method === "GET" && pathname === "/v1/codex/model-catalog") {
      if (!memberSelectionEnabled(principal)) {
        sendJson(res, 409, openAiError("Tài khoản chưa bật chọn model trong Combo.", "invalid_request_error"));
        return;
      }
      const catalog = await comboModelList(principal, rawKey, id);
      res.setHeader("Cache-Control", "no-store");
      sendJson(res, 200, { models: catalog.models });
      return;
    }

    if (req.method === "GET" && pathname === "/v1/codex/installer-config") {
      const body = await installerConfigForPrincipal(rawKey, principal, id);
      res.writeHead(200, {
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff"
      });
      res.end(body);
      return;
    }

    if (isCamofoxPath(pathname)) {
      await handleCamofoxProxy(req, res, principal, id);
      return;
    }

    if (req.method === "POST" && pathname === "/v1/simi/update-report") {
      let clientId;
      try {
        clientId = validateClientId(req.headers["x-ltn-client-id"]);
      } catch (error) {
        sendJson(res, 400, openAiError(error.message, "invalid_request_error"));
        return;
      }
      let report;
      try {
        report = normalizeUpdateReport(JSON.parse((await readBody(req, 16_384)).toString("utf8")));
      } catch (error) {
        sendJson(res, error.statusCode || 400, openAiError(
          error instanceof SyntaxError ? "Báo cáo cập nhật phải là JSON." : error.message, "invalid_request_error"));
        return;
      }
      const clientIdHash = createHash("sha256").update(clientId).digest("hex");
      await recordUpdateReport(principal, clientIdHash, report, { minimal: isOutsideControlPrincipal(principal) });
      jsonLog("auto_update_reported", {
        requestId: id,
        userId: principal.userId,
        team: principal.team?.code,
        clientIdHashPrefix: clientIdHash.slice(0, 12),
        bundleVersion: report.bundleVersion,
        failed: report.failed.length
      });
      sendJson(res, 200, { ok: true });
      return;
    }

    // chấm điểm câu trả lời từ SIMI cho Chrome (👍 / 👎) – lưu để rà soát hằng tuần
    if (req.method === "POST" && pathname === "/v1/feedback") {
      let fb;
      try {
        fb = normalizeFeedback(JSON.parse((await readBody(req, 65_536)).toString("utf8")));
      } catch (error) {
        sendJson(res, error.statusCode || 400, openAiError(
          error instanceof SyntaxError ? "Chấm điểm phải là JSON." : error.message, "invalid_request_error"));
        return;
      }
      const cid = String(req.headers["x-ltn-client-id"] || "").trim();
      const clientIdHash = cid ? createHash("sha256").update(cid).digest("hex") : "";
      await recordFeedback(principal, clientIdHash, fb, { minimal: isOutsideControlPrincipal(principal) });
      jsonLog("feedback_recorded", { requestId: id, userId: principal.userId, team: principal.team?.code, vote: fb.vote, model: fb.model, steps: fb.steps, version: fb.version });
      sendJson(res, 200, { ok: true });
      return;
    }

    if (pathname === "/v1/browser/page") {
      await handleBrowserPage(req, res, principal, id);
      return;
    }

    if (req.method === "GET" && pathname === "/v1/models") {
      await proxyModels(req, res, rawKey, principal, id);
      return;
    }

    if ((req.method === "GET" && isCapabilityGetPath(pathname)) ||
        (req.method === "POST" && capabilityPostPaths.has(pathname))) {
      await proxyCapability(
        req,
        res,
        rawKey,
        principal,
        id,
        `${pathname}${parsedUrl.search}`
      );
      return;
    }

    if (pathname === "/v1/responses") {
      await proxyResponses(req, res, rawKey, principal, id);
      return;
    }

    await handleChat(req, res, rawKey, principal, id);
  } catch (error) {
    jsonLog("request_failed", {
      requestId: id,
      path: pathname,
      error: redactSecrets(error?.message || String(error)),
      code: error?.code || null,
      ...(error?.ltnStage ? { stage: error.ltnStage } : {})
    });

    if (!res.headersSent) {
      sendJson(
        res,
        error?.statusCode || 502,
        openAiError(error?.message || "Gateway xử lý thất bại", error?.type || "gateway_error")
      );
    } else {
      res.destroy(error);
    }
  }
  });
}

function isMainModule() {
  return Boolean(
    process.argv[1] &&
    import.meta.url === pathToFileURL(resolve(process.argv[1])).href
  );
}

if (isMainModule()) {
  const server = createGatewayServer();
  server.listen(config.port, config.host, () => {
    jsonLog("server_started", {
      host: config.host,
      port: config.port,
      upstream: config.upstreamBaseUrl,
      teamsFile: config.teamsFile,
      memoryDir: config.memoryDir,
      oneDriveMode: config.oneDrive.mode
    });
    // tự lấy bản app Văn Phòng AI mới từ GitHub Release (khi đặt VANPHONG_GITHUB_REPO)
    startReleaseSync();
    // dọn kho ảnh: MEDIA_RETENTION_DAYS (tính từ lần mở gần nhất) + MEDIA_MAX_TOTAL_MB; MEDIA_CLEANUP_INTERVAL_MINUTES=0 tắt
    if (mediaStore.enabled && mediaStore.config.cleanupMinutes > 0) {
      const run = () => mediaStore.cleanup().catch((error) => jsonLog("media_cleanup_failed", { reason: String(error.message || error).slice(0, 200) }));
      setTimeout(run, 60_000).unref();
      setInterval(run, mediaStore.config.cleanupMinutes * 60_000).unref();
    }
  });
}
