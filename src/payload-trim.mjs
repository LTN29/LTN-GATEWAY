// Gọn payload /v1/responses trước khi gửi 9Router (Đợt 1 tối ưu tốc độ, 12/2026).
//
// 1) Nhóm công cụ theo việc (GATEWAY_TOOL_GROUPS=on|off): Codex gửi kèm MỌI công cụ MCP (~150–190 cái, ~200 KB ≈ 50–60 nghìn token)
//    ở mọi bước, kể cả câu "alo". Chỉ gửi:
//      - công cụ gốc của Codex (shell, apply_patch, update_plan, view_image…), web_search và nhóm mcp__simi_browser (tìm web,
//        đọc trang, tài liệu, ảnh – việc văn phòng hằng ngày), các nhóm nhỏ (≤ 4 công cụ);
//      - nhóm chuyên sâu (điều khiển trình duyệt, điều khiển máy, GitHub, ứng dụng kết nối) khi: đoạn chat đã từng gọi nhóm đó,
//        tin nhắn mới nhất của người dùng hoặc câu trả lời gần nhất của AI nhắc tới việc của nhóm, hoặc tool_choice chỉ đích danh.
//    Nhóm bị ẩn vẫn dùng được NGAY TRONG LƯỢT (12/2026): Gateway thêm 1 công cụ nhỏ simi_enable_tools liệt kê các nhóm đang
//    ẩn; model gọi nó → Codex không biết công cụ này nên trả "unsupported call" rồi gửi tiếp bước sau của CÙNG lượt → Gateway
//    thấy lời gọi trong lịch sử, bật nhóm đó (giữ tới hết hội thoại) và thay kết quả bằng "đã bật nhóm …" → model gọi công cụ
//    thật luôn, người dùng không phải nhắn lại. Vài công cụ không phải trình duyệt nằm trong nhóm lớn (document_create,
//    design_render của vp_browser) luôn được gửi (GATEWAY_CORE_TOOLS). Chỉ dẫn hệ thống có 1 câu cố định (TOOL_GROUPS_HINT),
//    không chèn ghi chú vào tin nhắn (chèn vào tin nhắn thì sang lượt sau tin đó đổi → mất bộ nhớ đệm của cả lượt trước).
//    Bộ nhớ đệm ngữ cảnh của nhà cung cấp tính từ danh sách công cụ trở đi, nên bộ công cụ phải ít đổi:
//      - trong 1 lượt không đổi (chỉ dựa vào tin người dùng mới nhất + lịch sử);
//      - nhóm đã bật trong 1 hội thoại (prompt_cache_key) thì giữ bật tới hết hội thoại (sticky) – không bật / tắt qua lại.
//
// 2) Gọn lịch sử (GATEWAY_TRIM_HISTORY=on|off) – mọi quy tắc chỉ dựa vào nội dung của chính mục đó và ranh giới "lượt hiện tại"
//    (từ tin nhắn người dùng mới nhất), nên trong 1 lượt các mục cũ giữ nguyên từng byte → nhà cung cấp dùng lại bộ nhớ đệm:
//      - kết quả công cụ dài: cắt đầu + đuôi, giữ các dòng báo lỗi ở giữa, có dấu cắt rõ ràng (lượt cũ ≤ 4.000 ký tự;
//        lượt hiện tại: 2 kết quả mới nhất ≤ 40.000, kết quả model đã đọc ở bước trước ≤ 12.000 – chỉ đổi đúng mục vừa
//        nằm cuối request trước, nên phần đầu vẫn dùng lại bộ nhớ đệm);
//      - ảnh chụp từ công cụ ở lượt cũ → 1 dòng chữ; ở lượt hiện tại giữ ảnh chụp mới nhất (mặc định 1);
//      - ảnh người dùng gửi ở lượt cũ: giữ 3 ảnh gần nhất; ảnh của lượt hiện tại giữ nguyên;
//      - suy luận (reasoning) của lượt cũ: bỏ – nhà cung cấp chỉ dùng suy luận trong lượt đang làm.
const on = (name, fallback = "on") => String(process.env[name] ?? fallback).toLowerCase() !== "off";
const num = (name, fallback) => { const n = Number(process.env[name]); return Number.isFinite(n) && n >= 0 ? n : fallback; };

export const trimConfig = () => ({
  toolGroups: on("GATEWAY_TOOL_GROUPS"),
  // bật nhóm ẩn ngay trong lượt bằng công cụ simi_enable_tools (off → như cũ: chỉ bật theo từ khoá)
  enableInTurn: on("GATEWAY_ENABLE_TOOLS_IN_TURN"),
  trimHistory: on("GATEWAY_TRIM_HISTORY"),
  oldToolChars: Math.max(1000, num("GATEWAY_OLD_TOOL_OUTPUT_CHARS", 4000)),
  currentToolChars: Math.max(4000, num("GATEWAY_CURRENT_TOOL_OUTPUT_CHARS", 40000)),
  // kết quả công cụ của lượt hiện tại nhưng không còn là 2 kết quả mới nhất (model đã đọc ở bước trước)
  seenToolChars: Math.max(2000, num("GATEWAY_SEEN_TOOL_OUTPUT_CHARS", 12000)),
  currentToolImages: num("GATEWAY_CURRENT_TOOL_IMAGES", 1),
  oldUserImages: num("GATEWAY_OLD_USER_IMAGES", 3)
});

// ---------- nhận diện ----------
const isImagePart = (p) => p && typeof p === "object" && (p.type === "input_image" || p.type === "image" || p.type === "image_url");
const isToolOutput = (item) => item && (item.type === "function_call_output" || item.type === "custom_tool_call_output");
const CALL_TYPES = new Set(["function_call", "custom_tool_call"]);
// tin Codex tự chèn dưới vai người dùng (bối cảnh máy, AGENTS.md, chỉ dẫn người dùng) – không phải tin người dùng gõ
// (mọi tin bắt đầu bằng 1 thẻ kiểu <tên_thẻ> – Codex bọc nội dung tự chèn như <environment_context>, <skill>, <turn_aborted>…;
// người dùng gõ tay gần như không bao giờ mở đầu bằng thẻ như vậy)
const SYNTHETIC_USER = /^\s*(<[a-z_][\w:-]*(\s[^>]*)?>|<permissions instructions>|# AGENTS\.md instructions)/i;

function partText(part) {
  if (typeof part === "string") return part;
  if (!part || typeof part !== "object") return "";
  return typeof part.text === "string" ? part.text : typeof part.input_text === "string" ? part.input_text : typeof part.output_text === "string" ? part.output_text : "";
}
function messageText(item) {
  if (!item) return "";
  if (typeof item.content === "string") return item.content;
  return Array.isArray(item.content) ? item.content.map(partText).filter(Boolean).join("\n") : "";
}
function isRealUserMessage(item) {
  if (!item || item.role !== "user" || (item.type && item.type !== "message")) return false;
  const t = messageText(item);
  if (!t.trim()) return Array.isArray(item.content) && item.content.some(isImagePart);
  return !SYNTHETIC_USER.test(t);
}

// vị trí tin nhắn người dùng mới nhất (đầu "lượt hiện tại"); -1 nếu không có
export function currentTurnStart(input) {
  if (!Array.isArray(input)) return -1;
  for (let i = input.length - 1; i >= 0; i -= 1) if (isRealUserMessage(input[i])) return i;
  return -1;
}

// chữ của tin nhắn người dùng mới nhất (để chọn Ghi nhớ liên quan, đoán nhóm công cụ)
export function currentUserText(input) {
  if (typeof input === "string") return input;
  const i = currentTurnStart(input);
  return i >= 0 ? messageText(input[i]) : "";
}

// ---------- 1) nhóm công cụ ----------
const BROWSER_WORDS = /(trình duyệt|browser|chrome|website|trang web|\bweb\b|\blink\b|https?:\/\/|www\.|\.vn\b|\.com\b|đăng nhập|login|đăng bài|đăng tin|\bclick\b|\bbấm\b|\bnhấn\b|điền|biểu mẫu|\bform\b|mở trang|vào trang|lướt|cuộn trang|shopee|lazada|tiki|taobao|1688|tmall|sapo|haravan|facebook|fanpage|zalo|tiktok|youtube|chụp (màn hình|trang)|screenshot|playwright|camofox|vp_browser)/i;
const COMPUTER_WORDS = /(màn hình|con chuột|chuột|bàn phím|máy tính|ứng dụng|phần mềm|\bapp\b|desktop|computer use|điều khiển máy|cửa sổ|zalo pc|vp_computer)/i;
const GITHUB_WORDS = /(github|\brepo\b|repository|pull request|\bPR\b|\bissue\b|\bcommit\b|\bbranch\b|nhánh code)/i;
const APPS_WORDS = /(gmail|e-?mail|\bmail\b|hộp thư|google drive|\bdrive\b|lịch (họp|hẹn|làm việc|công tác|tuần|tháng)|calendar|notion|slack|figma|canva|sharepoint|onedrive|outlook|\bteams\b|jira|asana|linear|dropbox|hubspot|connector|kết nối ứng dụng)/i;

const GROUPS = [
  { id: "browser", label: "điều khiển trình duyệt", match: /^mcp__(playwright|camofox|vp_browser|chrome|browser|puppeteer)/i, words: BROWSER_WORDS },
  { id: "computer", label: "điều khiển máy tính", match: /^mcp__(vp_computer|computer|cua(?!_repl)|desktop)/i, words: COMPUTER_WORDS },
  { id: "github", label: "GitHub", match: /^mcp__github/i, words: GITHUB_WORDS },
  { id: "apps", label: "ứng dụng kết nối (Gmail, Drive, Lịch…)", match: /^mcp__codex_apps/i, words: APPS_WORDS }
];
const CORE_NAMESPACE = /^mcp__simi_browser$/i;
const SMALL_NAMESPACE = 4;

function groupOf(ns) {
  if (CORE_NAMESPACE.test(ns.name)) return null;
  const g = GROUPS.find((x) => x.match.test(ns.name));
  if (g) return g;
  if ((ns.tools || []).length <= SMALL_NAMESPACE) return null;
  // nhóm lạ (MCP người dùng tự thêm) nhiều công cụ: cần khi người dùng nhắc tên nó
  // tên do người dùng đặt: chỉ lấy chữ / số (tên có "(" "." … không làm hỏng request), giữa các từ cho phép dấu cách / gạch
  const bare = String(ns.name).replace(/^mcp__/i, "").split(/[^a-z0-9]+/i).filter(Boolean).join("[\\W_]*") || "\\b\\B";
  return { id: `ns:${ns.name}`, label: String(ns.name).replace(/^mcp__/i, ""), match: null, words: new RegExp(bare, "i") };
}

export const ENABLE_TOOL = "simi_enable_tools";
export const TOOL_GROUPS_HINT = `Một số nhóm công cụ chuyên sâu (điều khiển trình duyệt, điều khiển máy tính, GitHub, ứng dụng kết nối…) đang ẩn để gọn. Việc cần nhóm nào mà chưa thấy công cụ thì gọi ${ENABLE_TOOL} với nhóm đó rồi dùng công cụ ngay trong lượt này – không bảo người dùng nhắn lại, không kết luận là không làm được.`;
// phiên bản cũ của câu trên (tắt GATEWAY_ENABLE_TOOLS_IN_TURN)
export const TOOL_GROUPS_HINT_LEGACY = "Một số nhóm công cụ chuyên sâu (điều khiển trình duyệt, điều khiển máy tính, GitHub, ứng dụng kết nối) chỉ được bật khi yêu cầu cần tới. Nếu việc cần nhóm đó mà chưa thấy công cụ, hãy nói rõ với người dùng sẽ dùng nhóm nào – lượt sau sẽ có; không kết luận là không làm được.";

// công cụ không thuộc việc của nhóm nhưng nằm chung namespace: luôn gửi kể cả khi nhóm ẩn (namespace:công_cụ,công_cụ;…)
function coreTools() {
  const map = new Map();
  for (const part of String(process.env.GATEWAY_CORE_TOOLS ?? "vp_browser:document_create,design_render").split(";")) {
    const [ns, list] = part.split(":");
    if (!ns || !list) continue;
    map.set(`mcp__${ns.trim().replace(/^mcp__/i, "")}`.toLowerCase(), new Set(list.split(",").map((x) => x.trim()).filter(Boolean)));
  }
  return map;
}
const firstSentence = (text) => {
  const t = String(text || "").replace(/\s+/g, " ").trim();
  const cut = t.search(/[.!?](\s|$)/);
  const first = cut > 20 ? t.slice(0, cut + 1) : t;
  return first.length > 160 ? `${first.slice(0, 159).trimEnd()}…` : first;
};
const groupKey = (g) => (g.id.startsWith("ns:") ? g.label : g.id);

// nhóm model xin bật bằng simi_enable_tools trong lịch sử (mọi lượt – Gateway khởi động lại vẫn nhớ)
function requestedGroups(input) {
  const want = new Set(); const calls = new Map();
  for (const item of input) {
    if (!item || !CALL_TYPES.has(item.type) || item.name !== ENABLE_TOOL || item.namespace) continue;
    let args = {};
    try { args = JSON.parse(item.arguments || item.input || "{}"); } catch { args = {}; }
    const list = Array.isArray(args.groups) ? args.groups : args.group ? [args.group] : [];
    for (const g of list) want.add(String(g).toLowerCase());
    if (item.call_id) calls.set(item.call_id, list.map(String));
  }
  return { want, calls };
}

// nhóm đã bật theo hội thoại (prompt_cache_key) → giữ bật tới hết hội thoại
const stickyGroups = new Map();
const STICKY_TTL_MS = 6 * 60 * 60 * 1000;
const STICKY_LIMIT = 5000;
function stickyFor(key) {
  if (!key) return null;
  const now = Date.now();
  let hit = stickyGroups.get(key);
  if (!hit || now - hit.at > STICKY_TTL_MS) { hit = { at: now, ids: new Set() }; }
  stickyGroups.delete(key); stickyGroups.set(key, hit); hit.at = now;
  if (stickyGroups.size > STICKY_LIMIT) for (const k of stickyGroups.keys()) { if (stickyGroups.size <= STICKY_LIMIT * 0.8) break; stickyGroups.delete(k); }
  return hit.ids;
}

export function selectToolGroups(payload, { conversation = "", enableInTurn = trimConfig().enableInTurn } = {}) {
  const tools = Array.isArray(payload?.tools) ? payload.tools : null;
  const stats = { toolsBefore: 0, toolsAfter: 0, hidden: [], enabledInTurn: [] };
  const count = (list) => list.reduce((n, t) => n + (t?.type === "namespace" && Array.isArray(t.tools) ? t.tools.length : 1), 0);
  if (!tools || !tools.some((t) => t?.type === "namespace")) {
    stats.toolsBefore = stats.toolsAfter = tools ? count(tools) : 0;
    return { payload, stats };
  }
  const input = Array.isArray(payload.input) ? payload.input : [];
  const used = new Set();
  for (const item of input) if (item && CALL_TYPES.has(item.type) && item.namespace) used.add(item.namespace);
  if (payload.tool_choice && typeof payload.tool_choice === "object" && payload.tool_choice.namespace) used.add(payload.tool_choice.namespace);
  // chữ để đoán việc: tin người dùng mới nhất + câu AI nói gần nhất (vd "em cần mở trình duyệt…" → người dùng "ok")
  const start = currentTurnStart(input);
  let lastAssistant = "";
  for (let i = input.length - 1; i >= 0; i -= 1) {
    if (input[i]?.role === "assistant" && (!input[i].type || input[i].type === "message")) { lastAssistant = messageText(input[i]); if (lastAssistant) break; }
  }
  const said = `${start >= 0 ? messageText(input[start]) : typeof payload.input === "string" ? payload.input : ""}\n${lastAssistant}`;

  // nhóm đã dùng trong đoạn chat (vd đang làm bằng Playwright) → chỉ giữ đúng công cụ đã dùng, không kèm công cụ thay thế cùng nhóm
  const usedGroups = new Set();
  for (const tool of tools) if (tool?.type === "namespace" && used.has(tool.name)) { const g = groupOf(tool); if (g) usedGroups.add(g.id); }
  const asked = enableInTurn ? requestedGroups(input) : { want: new Set(), calls: new Map() };
  const sticky = stickyFor(conversation);
  const core = coreTools();
  const kept = [];
  const hidden = new Map(); // khoá nhóm → { label, tools: [tên công cụ] }
  const enabled = new Map(); // nhóm vừa bật theo simi_enable_tools → tên công cụ
  for (const tool of tools) {
    if (tool?.type !== "namespace" || !Array.isArray(tool.tools)) { kept.push(tool); continue; }
    const g = groupOf(tool);
    const key = `${g?.id}|${tool.name}`;
    const askedFor = g && (asked.want.has(groupKey(g).toLowerCase()) || asked.want.has(String(tool.name).toLowerCase()));
    if (!g || used.has(tool.name) || sticky?.has(key) || askedFor || (!usedGroups.has(g.id) && g.words.test(said))) {
      kept.push(tool);
      if (g && sticky) sticky.add(key);
      if (askedFor) enabled.set(groupKey(g), [...(enabled.get(groupKey(g)) || []), ...tool.tools.map((t) => `${tool.name}__${t.name}`)]);
      continue;
    }
    if (usedGroups.has(g.id)) continue;
    const keep = core.get(String(tool.name).toLowerCase());
    const coreList = keep ? tool.tools.filter((t) => keep.has(t?.name)) : [];
    // chỉ còn vài công cụ lõi: bỏ hướng dẫn dài về trình duyệt của cả nhóm, giữ câu đầu để biết công cụ thuộc app nào
    if (coreList.length) kept.push({ ...tool, description: firstSentence(tool.description), tools: coreList });
    const h = hidden.get(groupKey(g)) || { label: g.label, tools: [] };
    h.tools.push(...tool.tools.filter((t) => !coreList.includes(t)).map((t) => t?.name).filter(Boolean));
    hidden.set(groupKey(g), h);
  }
  if (enableInTurn && hidden.size) kept.push(enableToolDef(hidden));
  stats.toolsBefore = count(tools);
  stats.toolsAfter = count(kept);
  stats.hidden = [...hidden.values()].map((h) => h.label);
  stats.enabledInTurn = [...enabled.keys()];
  let next = kept.length === tools.length && kept.every((t, i) => t === tools[i]) ? payload : { ...payload, tools: kept };
  // kết quả "unsupported call" Codex trả cho simi_enable_tools → nói rõ đã bật nhóm nào, gọi công cụ ngay
  if (asked.calls.size) {
    const rewritten = input.map((item) => {
      if (!isToolOutput(item) || !asked.calls.has(item.call_id)) return item;
      const want = asked.calls.get(item.call_id).map((x) => String(x).toLowerCase());
      const on = [...enabled.entries()].filter(([k]) => want.includes(k.toLowerCase()));
      const missing = want.filter((w) => !on.some(([k]) => k.toLowerCase() === w));
      const text = [
        on.length ? `Đã bật nhóm công cụ: ${on.map(([k, names]) => `${k} (${names.slice(0, 12).map((n) => n.replace(/^mcp__/, "")).join(", ")}${names.length > 12 ? "…" : ""})`).join("; ")}. Gọi ngay công cụ cần dùng trong lượt này.` : "",
        missing.length ? `Không có nhóm: ${missing.join(", ")}.${hidden.size ? ` Nhóm đang ẩn: ${[...hidden.keys()].join(", ")}.` : ""} Nhóm đã có sẵn thì dùng luôn công cụ của nhóm đó.` : ""
      ].filter(Boolean).join(" ");
      return { ...item, output: text || "Đã bật." };
    });
    next = { ...next, input: rewritten };
  }
  return { payload: next, stats };
}

// công cụ nhỏ để model tự bật nhóm đang ẩn ngay trong lượt (Codex không biết công cụ này → trả "unsupported call",
// Gateway thay kết quả ở bước sau). Mô tả liệt kê vài công cụ tiêu biểu của từng nhóm để model biết nhóm nào có gì.
function enableToolDef(hidden) {
  const lines = [...hidden.entries()].map(([k, h]) => `- ${k}: ${h.label}${h.tools.length ? ` – ${h.tools.slice(0, 8).join(", ")}${h.tools.length > 8 ? "…" : ""}` : ""}`);
  return {
    type: "function",
    name: ENABLE_TOOL,
    description: `Bật ngay trong lượt này nhóm công cụ đang ẩn để gọn ngữ cảnh. Gọi khi việc cần nhóm đó (vd mở / thao tác trang web, đọc trang cần đăng nhập, điều khiển ứng dụng trên máy), rồi gọi tiếp công cụ thật của nhóm – không bảo người dùng chờ lượt sau.\nNhóm đang ẩn:\n${lines.join("\n")}`,
    strict: false,
    parameters: {
      type: "object",
      properties: { groups: { type: "array", minItems: 1, items: { type: "string", enum: [...hidden.keys()] }, description: "Nhóm cần bật." } },
      required: ["groups"],
      additionalProperties: false
    }
  };
}

// ---------- 2) gọn lịch sử ----------
const ERROR_LINE = /(error|lỗi|exception|traceback|failed|thất bại|denied|not found|không tìm thấy|timeout|timed out|exit code [1-9]|errno)/i;
const OLD_TOOL_IMAGE = "[Ảnh chụp ở lượt trước – đã bỏ bớt để gọn ngữ cảnh.]";
const CUR_TOOL_IMAGE = "[Ảnh chụp ở bước trước – đã bỏ bớt, ảnh mới nhất vẫn được gửi.]";
const OLD_USER_IMAGE = "[Ảnh người dùng gửi ở lượt trước – đã bỏ bớt để gọn ngữ cảnh; nếu cần xem lại, hỏi người dùng gửi lại.]";

// dòng cần giữ khi lược phần giữa: đường dẫn file, link, mã đơn / mã phiếu – câu sau "mở lại file đó", "link kia" cần tới
const KEEP_LINE = /([A-Za-z]:[\\/][^\s"'<>|]{2,}|(?:^|[\s"'(=:])\/(?:Users|home|mnt|tmp|var|opt)\/[^\s"'<>|]{2,}|https?:\/\/\S{4,}|(?:mã|id|order|đơn|phiếu|hóa đơn|invoice)(?:\s+[^\s:#]+)?\s*(?:#|số|:)\s*[A-Z0-9-]{4,})/i;

// cắt đầu + đuôi, giữ dòng báo lỗi + dòng có đường dẫn / link / mã ở giữa, có dấu cắt rõ ràng
export function clipText(text, limit) {
  if (typeof text !== "string" || text.length <= limit) return text;
  const errors = []; const keeps = [];
  const headLen = Math.floor(limit * 0.6);
  const tailLen = Math.floor(limit * 0.3);
  const middle = text.slice(headLen, text.length - tailLen);
  let errChars = 0; let keepChars = 0;
  for (const line of middle.split("\n")) {
    if (errors.length < 15 && errChars <= limit * 0.1 && ERROR_LINE.test(line)) { const l = line.slice(0, 300); errors.push(l); errChars += l.length; continue; }
    if (keeps.length < 15 && keepChars <= limit * 0.08 && KEEP_LINE.test(line)) { const l = line.slice(0, 300); keeps.push(l); keepChars += l.length; }
  }
  const notes = [
    errors.length ? `Các dòng báo lỗi trong phần lược bỏ:\n${errors.join("\n")}` : "",
    keeps.length ? `Đường dẫn / link / mã trong phần lược bỏ:\n${keeps.join("\n")}` : ""
  ].filter(Boolean).join("\n");
  return `${text.slice(0, headLen)}\n\n[… Gateway đã lược bỏ ${text.length - headLen - tailLen} ký tự ở giữa kết quả công cụ để gọn ngữ cảnh – cần chi tiết phần này thì gọi lại công cụ để đọc lại …${notes ? `\n${notes}` : ""}]\n\n${text.slice(-tailLen)}`;
}

function clipOutput(output, limit, stats) {
  if (typeof output === "string") {
    const c = clipText(output, limit);
    if (c !== output) stats.clippedOutputs += 1;
    return c;
  }
  if (!Array.isArray(output)) return output;
  let changed = false;
  const next = output.map((part) => {
    if (!part || typeof part !== "object" || isImagePart(part)) return part;
    for (const key of ["text", "input_text", "output_text"]) {
      if (typeof part[key] === "string" && part[key].length > limit) { changed = true; return { ...part, [key]: clipText(part[key], limit) }; }
    }
    return part;
  });
  if (changed) stats.clippedOutputs += 1;
  return changed ? next : output;
}

export function trimHistory(payload, cfg = trimConfig()) {
  const stats = { clippedOutputs: 0, droppedOldToolImages: 0, droppedCurrentToolImages: 0, droppedOldUserImages: 0, droppedReasoning: 0 };
  const input = payload?.input;
  if (!Array.isArray(input)) return { payload, stats };
  const start = currentTurnStart(input);

  // ảnh chụp của công cụ trong lượt hiện tại: giữ N ảnh mới nhất
  let keepCurTool = cfg.currentToolImages;
  const keepCur = new Set();
  for (let i = input.length - 1; i > start; i -= 1) {
    const item = input[i];
    if (!isToolOutput(item) || !Array.isArray(item.output)) continue;
    for (let j = item.output.length - 1; j >= 0; j -= 1) if (isImagePart(item.output[j]) && keepCurTool > 0) { keepCurTool -= 1; keepCur.add(`${i}:${j}`); }
  }
  // 2 kết quả công cụ mới nhất của lượt hiện tại được giữ dài nhất
  const freshOutputs = new Set();
  for (let i = input.length - 1; i > start && freshOutputs.size < 2; i -= 1) if (isToolOutput(input[i])) freshOutputs.add(i);
  // ảnh người dùng gửi ở lượt cũ: giữ M ảnh gần nhất
  let keepOldUser = cfg.oldUserImages;
  const keepOld = new Set();
  for (let i = start - 1; i >= 0; i -= 1) {
    const item = input[i];
    if (!isRealUserMessage(item) || !Array.isArray(item.content)) continue;
    for (let j = item.content.length - 1; j >= 0; j -= 1) if (isImagePart(item.content[j]) && keepOldUser > 0) { keepOldUser -= 1; keepOld.add(`${i}:${j}`); }
  }

  const out = [];
  for (let i = 0; i < input.length; i += 1) {
    const item = input[i];
    const old = start >= 0 && i < start;
    if (!item || typeof item !== "object") { out.push(item); continue; }
    if (old && item.type === "reasoning") { stats.droppedReasoning += 1; continue; }
    if (isToolOutput(item)) {
      let output = clipOutput(item.output, old ? cfg.oldToolChars : freshOutputs.has(i) ? cfg.currentToolChars : cfg.seenToolChars, stats);
      if (Array.isArray(output) && output.some(isImagePart)) {
        output = output.map((part, j) => {
          if (!isImagePart(part)) return part;
          if (old) { stats.droppedOldToolImages += 1; return { type: "input_text", text: OLD_TOOL_IMAGE }; }
          if (keepCur.has(`${i}:${j}`)) return part;
          stats.droppedCurrentToolImages += 1; return { type: "input_text", text: CUR_TOOL_IMAGE };
        });
      }
      out.push(output === item.output ? item : { ...item, output });
      continue;
    }
    if (old && isRealUserMessage(item) && Array.isArray(item.content) && item.content.some(isImagePart)) {
      const content = item.content.map((part, j) => {
        if (!isImagePart(part) || keepOld.has(`${i}:${j}`)) return part;
        stats.droppedOldUserImages += 1; return { type: "input_text", text: OLD_USER_IMAGE };
      });
      out.push({ ...item, content });
      continue;
    }
    out.push(item);
  }
  return { payload: { ...payload, input: out }, stats };
}

export function trimChanged(stats) {
  return Object.values(stats).some((v) => (Array.isArray(v) ? v.length : Boolean(v)));
}

// ---------- 3) trần byte cứng cho bước công cụ (mặc định 500 KB phần CHỮ, GATEWAY_PAYLOAD_BUDGET_BYTES) ----------
// Sau khi gọn lịch sử + chọn nhóm công cụ, phần chữ vẫn có thể vượt trần (kết quả công cụ dài). Đo phần CHỮ (không tính dữ liệu
// ảnh): token của ảnh tính theo kích thước điểm ảnh (~1,5 nghìn token / ảnh) chứ không theo số byte base64, và số ảnh đã có
// quy tắc riêng (gọn lịch sử + RESPONSES_MAX_IMAGES) – không bỏ thêm ảnh ở đây.
// Cắt leo thang theo thứ tự ít hại nhất, dừng ở mức đầu tiên dưới trần:
//   1) kết quả công cụ đã đọc (lượt cũ ≤ 2.000, lượt hiện tại không còn mới nhất ≤ 4.000 ký tự);
//   2) kết quả mới thứ 2 ≤ 6.000 ký tự;
//   3) kết quả mới nhất ≤ 12.000 ký tự – KHÔNG BAO GIỜ thấp hơn: đó là thứ model vừa xin để làm bước tiếp (vd cây trang để
//      bấm nút), cắt cụt thì model đọc lại mãi, vừa chậm vừa tốn. Hết mức mà vẫn vượt thì chịu vượt.
// Bộ nhớ đệm: mức cắt chỉ TĂNG trong 1 hội thoại (prompt_cache_key) – không bật / tắt qua lại khi payload dao động quanh
// trần (mỗi lần đổi mức là các mục cũ đổi nội dung → mất bộ nhớ đệm). Request nhỏ dưới trần và chưa từng vượt: giữ nguyên.
// Lưu ý: trần này giảm token gửi 9Router; KHÔNG giảm thời gian máy người dùng tải body lên Gateway (Codex vẫn gửi đủ lịch sử).
const NEWEST_OUTPUT_FLOOR = 12000;

export function payloadBudgetBytes() {
  return num("GATEWAY_PAYLOAD_BUDGET_BYTES", 500_000);
}

const DATA_URL = /data:[\w.+-]+\/[\w.+-]+;base64,[A-Za-z0-9+/=]+/g;
const byteLen = (v) => Buffer.byteLength((JSON.stringify(v) ?? "").replace(DATA_URL, ""), "utf8"); // phần chữ (bỏ dữ liệu ảnh)
const budgetLevels = new Map(); // hội thoại → mức cắt cao nhất đã dùng

export function enforceByteBudget(payload, budget = payloadBudgetBytes(), { conversation = "" } = {}) {
  const stats = { budgetBytes: budget, bytesBefore: 0, bytesAfter: 0, level: 0, budgetClippedOutputs: 0, overBudget: false };
  const input = payload?.input;
  if (!Array.isArray(input) || !(budget > 0)) return { payload, stats };
  stats.bytesBefore = byteLen(payload);
  const now = Date.now();
  const known = conversation ? budgetLevels.get(conversation) : null;
  const sticky = known && now - known.at < STICKY_TTL_MS ? known.level : 0;
  if (stats.bytesBefore <= budget && !sticky) { stats.bytesAfter = stats.bytesBefore; return { payload, stats }; }

  const start = currentTurnStart(input);
  const fresh = [];
  for (let i = input.length - 1; i > start && fresh.length < 2; i -= 1) if (isToolOutput(input[i])) fresh.push(i);
  const [newest, second] = fresh;
  let items = input.slice();
  const size = () => byteLen({ ...payload, input: items });
  const clipStage = (limitFor) => {
    items = items.map((item, i) => {
      if (!isToolOutput(item)) return item;
      const limit = limitFor(i);
      if (!limit) return item;
      const counter = { clippedOutputs: 0 };
      const output = clipOutput(item.output, limit, counter);
      stats.budgetClippedOutputs += counter.clippedOutputs;
      return output === item.output ? item : { ...item, output };
    });
  };
  const stages = [
    // 1) kết quả công cụ đã đọc
    () => clipStage((i) => (i === newest || i === second ? 0 : start >= 0 && i < start ? 2000 : 4000)),
    // 2) kết quả mới thứ 2
    () => clipStage((i) => (i === second ? 6000 : 0)),
    // 3) kết quả mới nhất – không thấp hơn ngưỡng sàn
    () => clipStage((i) => (i === newest ? NEWEST_OUTPUT_FLOOR : 0))
  ];
  let level = 0;
  while (level < stages.length && (level < sticky || size() > budget)) { stages[level](); level += 1; }
  stats.level = level;
  if (conversation && level > sticky) {
    budgetLevels.delete(conversation);
    budgetLevels.set(conversation, { level, at: now });
    if (budgetLevels.size > STICKY_LIMIT) for (const k of budgetLevels.keys()) { if (budgetLevels.size <= STICKY_LIMIT * 0.8) break; budgetLevels.delete(k); }
  } else if (known) known.at = now;
  stats.bytesAfter = size();
  stats.overBudget = stats.bytesAfter > budget;
  return { payload: { ...payload, input: items }, stats };
}
