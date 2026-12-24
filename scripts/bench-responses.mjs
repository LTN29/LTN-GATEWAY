#!/usr/bin/env node
// Đo tốc độ đường /v1/responses của Gateway (không cần 9Router thật): Gateway chạy trong tiến trình này, 9Router giả trả lời ngay.
// Kịch bản giống log thật: "alo" (đoạn mới, ~155 tool) và "long" (đoạn dài nhiều bước, ~3 MB, ảnh chụp, 191 tool, bước sau công cụ).
//   node scripts/bench-responses.mjs                       → 30 lần mỗi kịch bản, in trung vị / p90 từng khâu
//   node scripts/bench-responses.mjs --runs 50 --combo-delay 400 --upload-kbps 300
// Bật / tắt từng tối ưu bằng biến môi trường (vd GATEWAY_TOOL_GROUPS=off GATEWAY_TRIM_HISTORY=off) để so trước / sau.
import http from "node:http";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
const RUNS = Number(opt("runs", 30));
const COMBO_DELAY = Number(opt("combo-delay", 0));
const UPLOAD_KBPS = Number(opt("upload-kbps", 0)); // >0: gửi body chậm như mạng người dùng (KB/giây)
const ONLY = opt("scenario", "all");
const JSON_OUT = opt("json", "");
const HEAVY_UPSTREAM_MS = Number(opt("heavy-upstream-ms", 0)); // 9Router giả trả lời chậm với request lớn (kịch bản nhiều người)

const listen = (server) => new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", () => resolve(server.address().port)); });
const close = (server) => new Promise((resolve) => server.close(resolve));
const pct = (xs, p) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]; };

// ---------- payload giống Codex gửi ----------
const words = "trang sản phẩm đơn hàng khách hàng giá số lượng tổng tiền kho báo cáo tháng doanh thu nhân viên lịch hẹn ghi chú".split(" ");
const text = (n, seed = 1) => { let out = ""; let i = seed; while (out.length < n) { out += words[i % words.length] + (i % 13 === 0 ? ".\n" : " "); i = (i * 31 + 7) % 9973; } return out.slice(0, n); };
const b64 = (n, seed) => { const abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"; let s = ""; let x = seed; for (let i = 0; i < n; i++) { x = (x * 1103515245 + 12345) & 0x7fffffff; s += abc[x % 64]; } return s; };
const image = (kb, seed) => ({ type: "input_image", image_url: `data:image/png;base64,${b64(kb * 1024, seed)}` });

const schema = (k) => ({ type: "object", properties: Object.fromEntries(Array.from({ length: 3 + (k % 5) }, (_, i) => [`field_${i}`, { type: i % 3 ? "string" : "number", description: text(60 + (k * 7 + i) % 90, k + i) }])), required: ["field_0"] });
const fn = (name, k, desc = 500) => ({ type: "function", name, description: text(desc + (k * 37) % 600, k), strict: false, parameters: schema(k) });
const ns = (name, names, desc = 500) => ({ type: "namespace", name, description: `Tools in the ${name} namespace.`, tools: names.map((n, i) => fn(n, i + name.length, desc)) });
const range = (prefix, n) => Array.from({ length: n }, (_, i) => `${prefix}_${i + 1}`);

const SIMI = ["web_search", "web_fetch", "image_generate", "audio_transcribe", "text_to_speech", "image_retouch", "browser_read_pages", "browser_open_window", "browser_status", "browser_read_workbook", "browser_read_local_workbook", "browser_read_candidate_cvs", "browser_snapshot", "browser_act", "browser_screenshot", "muse_image", "document_inspect", "document_read", "document_edit", "document_create"];
const PLAYWRIGHT = ["browser_close", "browser_resize", "browser_console_messages", "browser_handle_dialog", "browser_evaluate", "browser_file_upload", "browser_fill_form", "browser_install", "browser_press_key", "browser_type", "browser_navigate", "browser_navigate_back", "browser_network_requests", "browser_take_screenshot", "browser_snapshot", "browser_click", "browser_drag", "browser_hover", "browser_select_option", "browser_tabs", "browser_wait_for"];
function tools({ apps = true } = {}) {
  const core = [
    fn("shell_command", 1, 1400), fn("write_stdin", 2), fn("update_plan", 3, 900), fn("view_image", 4), fn("request_user_input", 5),
    fn("list_mcp_resources", 6), fn("list_mcp_resource_templates", 7), fn("read_mcp_resource", 8), fn("spawn_agent", 9),
    { type: "custom", name: "apply_patch", description: text(1600, 10), format: { type: "grammar", syntax: "lark", definition: text(900, 11) } },
    { type: "web_search", external_web_access: true }
  ];
  return [
    ...core,
    ns("mcp__simi_browser", SIMI, 700),
    ns("mcp__playwright", PLAYWRIGHT),
    ns("mcp__vp_browser", ["browser_snapshot", "browser_read", "browser_act", "browser_open", "browser_tabs", "browser_screenshot", "browser_scroll", "browser_back", "browser_wait", "browser_close"]),
    ns("mcp__vp_computer", ["screenshot", "click", "type", "key", "scroll", "open_app", "list_windows", "focus_window"]),
    ns("mcp__node_repl", ["js", "js_reset"]), ns("mcp__cua_repl", ["run", "reset"]),
    ns("mcp__camofox", range("camofox_tool", 18)),
    ns("mcp__github", range("github_tool", 60), 650),
    ...(apps ? [ns("mcp__codex_apps", range("connector_tool", 36), 600)] : [])
  ];
}
const INSTRUCTIONS = "You are Codex, based on GPT-5. " + text(22000, 3);
const envMsg = () => ({ type: "message", role: "user", content: [{ type: "input_text", text: "<environment_context>\n  <cwd>C:\\Users\\sale\\Documents</cwd>\n  <shell>powershell</shell>\n</environment_context>" }] });
const agentsMsg = () => ({ type: "message", role: "user", content: [{ type: "input_text", text: "# AGENTS.md instructions for C:\\Users\\sale\n\n<INSTRUCTIONS>\n" + text(3000, 4) + "\n</INSTRUCTIONS>" }] });
const user = (t, extra = []) => ({ type: "message", role: "user", content: [{ type: "input_text", text: t }, ...extra] });
const assistant = (t) => ({ type: "message", role: "assistant", content: [{ type: "output_text", text: t }] });
const reasoning = (k) => ({ type: "reasoning", summary: [], encrypted_content: b64(1800, k) });
let callN = 0;
const call = (namespace, name, args) => { callN += 1; return { type: "function_call", ...(namespace ? { namespace } : {}), name, arguments: JSON.stringify(args), call_id: `call_${callN}` }; };
const out = (c, body) => ({ type: "function_call_output", call_id: c.call_id, output: body });

function aloPayload() {
  return { model: "cc/claude-opus-5-5", instructions: INSTRUCTIONS, tools: tools({ apps: false }), tool_choice: "auto", parallel_tool_calls: true, stream: true, store: false,
    reasoning: { effort: "medium" }, include: ["reasoning.encrypted_content"], prompt_cache_key: "conv-alo-0001",
    input: [envMsg(), agentsMsg(), user("alo")] };
}

function longPayload() {
  callN = 0;
  const input = [envMsg(), agentsMsg()];
  // 12 lượt cũ: tra cứu web, đọc trang, chạy lệnh, chụp màn hình
  for (let turn = 0; turn < 12; turn++) {
    input.push(user(`Lượt ${turn}: ${text(220, turn)}`));
    for (let step = 0; step < 5; step++) {
      input.push(reasoning(turn * 10 + step));
      const kind = (turn + step) % 4;
      if (kind === 0) { const c = call("mcp__simi_browser", "browser_read_pages", { urls: [`https://shop.example.vn/p/${turn}-${step}`] }); input.push(c, out(c, text(9000 + (turn * 977 + step * 131) % 26000, turn + step))); }
      else if (kind === 1) { const c = call(null, "shell_command", { command: `Get-Content bao-cao-${turn}.csv` }); input.push(c, out(c, text(2500 + (step * 1777) % 7000, turn * 3 + step))); }
      else if (kind === 2) { const c = call("mcp__playwright", "browser_snapshot", {}); input.push(c, out(c, text(14000 + (turn * 3131) % 12000, turn * 5 + step))); }
      else { const c = call("mcp__simi_browser", "web_search", { query: text(40, step) }); input.push(c, out(c, text(4000, turn + 9 * step))); }
    }
    if (turn === 4 || turn === 9) { const c = call("mcp__playwright", "browser_take_screenshot", {}); input.push(c, { type: "function_call_output", call_id: c.call_id, output: [{ type: "input_text", text: "Screenshot" }, image(330, turn)] }); }
    input.push(assistant(`Kết quả lượt ${turn}: ${text(900, turn * 7)}`));
  }
  // lượt hiện tại: ảnh người dùng gửi + nhiều bước công cụ, 2 ảnh chụp, kết thúc bằng kết quả công cụ
  input.push(user("So sánh giá các sản phẩm trên trang này với Shopee rồi lập bảng giúp anh", [image(260, 77)]));
  for (let step = 0; step < 8; step++) {
    input.push(reasoning(500 + step));
    if (step === 3 || step === 6) { const c = call("mcp__playwright", "browser_take_screenshot", {}); input.push(c, { type: "function_call_output", call_id: c.call_id, output: [{ type: "input_text", text: "Screenshot" }, image(330, 90 + step)] }); }
    else { const c = call("mcp__playwright", "browser_snapshot", {}); input.push(c, out(c, text(16000 + step * 4000, 300 + step))); }
  }
  return { model: "cc/claude-opus-5-5", instructions: INSTRUCTIONS, tools: tools({ apps: true }), tool_choice: "auto", parallel_tool_calls: true, stream: true, store: false,
    reasoning: { effort: "medium" }, include: ["reasoning.encrypted_content"], prompt_cache_key: "conv-long-0001", input };
}

// đoạn dài SAU KHI app mở phiên gọn (Văn Phòng AI, ROLL_TOKENS): Ghi nhớ + ~16.000 ký tự tin gần nhất + 4 bước công cụ của lượt này
function rolledPayload() {
  callN = 1000;
  const carried = `GHI NHỚ CỦA ĐOẠN CHAT NÀY (tóm gọn 140 tin trước đó):\n${text(6000, 61)}\n\n(Lịch sử đoạn chat này – chỉ để hiểu bối cảnh:)\n${text(16000, 62)}\n\n---\n\nSo sánh giá các sản phẩm trên trang này với Shopee rồi lập bảng giúp anh`;
  const input = [envMsg(), agentsMsg(), user(carried)];
  for (let step = 0; step < 4; step++) {
    input.push(reasoning(700 + step));
    if (step === 2) { const c = call("mcp__playwright", "browser_take_screenshot", {}); input.push(c, { type: "function_call_output", call_id: c.call_id, output: [{ type: "input_text", text: "Screenshot" }, image(330, 120 + step)] }); }
    else { const c = call("mcp__playwright", "browser_snapshot", {}); input.push(c, out(c, text(16000 + step * 4000, 400 + step))); }
  }
  return { model: "cc/claude-opus-5-5", instructions: INSTRUCTIONS, tools: tools({ apps: true }), tool_choice: "auto", parallel_tool_calls: true, stream: true, store: false,
    reasoning: { effort: "medium" }, include: ["reasoning.encrypted_content"], prompt_cache_key: "conv-rolled-0001", input };
}

// ---------- Gateway + 9Router giả ----------
async function main() {
  const root = await mkdtemp(join(tmpdir(), "ltn-gw-bench-"));
  const memoryDir = join(root, "memory");
  await mkdir(memoryDir, { recursive: true });
  const key = "team-bench-key-0001";
  const hash = (v) => createHash("sha256").update(v).digest("hex");
  await writeFile(join(root, "teams.json"), JSON.stringify({ teams: [{ code: "SALES", displayName: "Sales", keyHash: hash(key), memoryFile: "SALES.md", enabled: true }] }));
  await writeFile(join(root, "users.json"), JSON.stringify({ version: 1, users: {} }));
  await writeFile(join(memoryDir, "COMPANY.md"), "# COMPANY\n" + text(6000, 41));
  await writeFile(join(memoryDir, "SALES.md"), "# SALES\n" + text(4000, 42));

  const seen = [];
  const upstream = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    if (req.url === "/api/combos") {
      setTimeout(() => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ combos: [{ name: "SIMI-GPT", models: ["cc/claude-opus-5-5", "gpt-6-sol"] }, { name: "SIMI-FREE", models: ["gemini-3-flash"] }] })); }, COMBO_DELAY);
      return;
    }
    if (req.url === "/v1/responses") {
      const raw = Buffer.concat(chunks).toString("utf8");
      const body = JSON.parse(raw);
      const images = (raw.match(/"input_image"/g) || []).length;
      const imageBytes = [...raw.matchAll(/data:image\/[a-z]+;base64,[A-Za-z0-9+/=]+/g)].reduce((n, m) => n + m[0].length, 0);
      seen.push({ bytes: raw.length, tools: (body.tools || []).length, images, textBytes: raw.length - imageBytes });
      if (raw.length > 500_000) await new Promise((r) => setTimeout(r, HEAVY_UPSTREAM_MS)); // model chậm với request lớn
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(`event: response.created\ndata: ${JSON.stringify({ type: "response.created", response: { id: "r" } })}\n\n`);
      setTimeout(() => {
        res.write(`event: response.output_text.delta\ndata: ${JSON.stringify({ type: "response.output_text.delta", delta: "Dạ" })}\n\n`);
        res.end(`event: response.completed\ndata: ${JSON.stringify({ type: "response.completed", response: { id: "r", status: "completed", output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "Dạ" }] }], usage: { input_tokens: 1, output_tokens: 1 } } })}\n\n`);
      }, 5);
      return;
    }
    res.writeHead(404); res.end("{}");
  });
  const upPort = await listen(upstream);
  Object.assign(process.env, {
    TEAMS_FILE: join(root, "teams.json"), LTN_USERS_CONFIG_FILE: join(root, "users.json"), MEMORY_DIR: memoryDir,
    UPSTREAM_BASE_URL: `http://127.0.0.1:${upPort}`, ONEDRIVE_MODE: "local", ONEDRIVE_LOCAL_DIR: join(root, "sync"),
    CODEX_COMBO_PREMIUM: "SIMI-GPT", CODEX_COMBO_FREE: "SIMI-FREE", CODEX_DEFAULT_POLICY: "limited_daily", CODEX_DEFAULT_PREMIUM_LIMIT: "100000",
    CODEX_USAGE_FILE: join(root, "codex-usage.json"), USER_ANALYTICS_FILE: join(root, "user-analytics.json"),
    LTN_LEGACY_TEAM_KEYS_ENABLED: "true", MEMORY_EXTRACTION_ENABLED: "false", CODEX_MODEL_SELECTION: "combo_members",
    NINEROUTER_DASHBOARD_COOKIE: "bench=1"
  });

  // gom log JSON của Gateway (không in ra màn hình)
  const logs = [];
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = (chunk, ...rest) => {
    const s = String(chunk);
    if (s.startsWith("{\"timestamp\"")) { for (const line of s.split("\n")) if (line) try { logs.push(JSON.parse(line)); } catch { /* bỏ */ } return true; }
    return write(chunk, ...rest);
  };
  const { createGatewayServer } = await import("../src/server.mjs");
  const gateway = createGatewayServer();
  const port = await listen(gateway);

  const send = (body, i, clientId = "11111111-1111-4111-8111-111111111111") => new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(body));
    const t0 = performance.now();
    const req = http.request({ host: "127.0.0.1", port, path: "/v1/responses", method: "POST", headers: {
      authorization: `Bearer ${key}`, "content-type": "application/json", "content-length": data.length,
      "x-ltn-client-id": clientId, "x-request-id": `bench-${i}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
    } }, (res) => {
      let first = null;
      res.on("data", (c) => { if (first === null && String(c).includes("delta")) first = performance.now() - t0; });
      res.on("end", () => resolve({ status: res.statusCode, firstMs: first, totalMs: performance.now() - t0 }));
    });
    req.on("error", reject);
    if (!UPLOAD_KBPS) { req.end(data); return; }
    // gửi chậm: mỗi 100 ms gửi UPLOAD_KBPS/10 KB
    const step = Math.max(1024, Math.round((UPLOAD_KBPS * 1024) / 10));
    let off = 0;
    const tick = () => { if (off >= data.length) { req.end(); return; } req.write(data.subarray(off, off + step)); off += step; setTimeout(tick, 100); };
    tick();
  });

  const scenarios = { alo: aloPayload, long: longPayload, rolled: rolledPayload };
  const report = {};
  for (const [name, make] of Object.entries(scenarios)) {
    if (ONLY !== "all" && ONLY !== name) continue;
    const body = make();
    const requestBytes = Buffer.byteLength(JSON.stringify(body));
    const runs = UPLOAD_KBPS ? Math.min(RUNS, 3) : RUNS;
    const rows = [];
    for (let i = 0; i < runs + 2; i++) {
      const before = logs.length; const seenBefore = seen.length;
      const r = await send(body, i);
      if (r.status !== 200) throw new Error(`${name}: HTTP ${r.status}`);
      if (i < 2) continue; // 2 lần đầu làm nóng (nạp module, đọc Ghi nhớ)
      const done = logs.slice(before).find((l) => l.event === "responses_completed");
      rows.push({ ...done, client: r, up: seen[seenBefore] });
    }
    const col = (f) => rows.map(f).filter((v) => Number.isFinite(v));
    const stageNames = [...new Set(rows.flatMap((r) => Object.keys(r.stagesMs || {})))];
    const stat = (xs) => ({ median: pct(xs, 50), p90: pct(xs, 90) });
    report[name] = {
      runs: rows.length,
      requestBytes,
      toolsDefined: rows[0].toolsDefined,
      toolsSent: rows[0].up.tools,
      upstreamBytes: rows[0].up.bytes,
      upstreamTextBytes: rows[0].up.textBytes,
      imagesSent: rows[0].up.images,
      gatewayMs: stat(col((r) => r.gatewayMs)),
      stagesMs: Object.fromEntries(stageNames.map((s) => [s, stat(col((r) => r.stagesMs?.[s] ?? 0))])),
      clientFirstByteMs: stat(col((r) => r.client.firstMs))
    };
  }
  // nhiều người cùng lúc: người A chạy 8 việc nặng song song (9Router trả lời chậm), người B gửi "alo" 10 lần
  if (ONLY === "all" || ONLY === "concurrent") {
    const heavyBody = longPayload(); const aloBody = aloPayload();
    const aJobs = Array.from({ length: 8 }, (_, i) => send(heavyBody, 900 + i, "aaaaaaaa-1111-4111-8111-111111111111"));
    const b = [];
    for (let i = 0; i < 10; i++) { await new Promise((r) => setTimeout(r, 150)); b.push(await send(aloBody, 950 + i, "bbbbbbbb-2222-4222-8222-222222222222")); }
    await Promise.all(aJobs);
    const queued = logs.filter((l) => l.event === "responses_completed" && l.heavy).map((l) => l.stagesMs?.queue || 0);
    report.concurrent = {
      heavyUpstreamMs: HEAVY_UPSTREAM_MS,
      aloClientFirstByteMs: { median: pct(b.map((x) => x.firstMs), 50), p90: pct(b.map((x) => x.firstMs), 90), max: Math.max(...b.map((x) => x.firstMs)) },
      heavyQueueMs: { median: pct(queued, 50), max: Math.max(0, ...queued) }
    };
  }
  process.stdout.write = write;
  console.log(JSON.stringify(report, null, 2));
  if (JSON_OUT) await writeFile(JSON_OUT, JSON.stringify(report, null, 2));
  if (opt("log-out", "")) await writeFile(opt("log-out", ""), logs.map((l) => JSON.stringify(l)).join("\n") + "\n");
  gateway.closeAllConnections?.(); await close(gateway); await close(upstream);
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
