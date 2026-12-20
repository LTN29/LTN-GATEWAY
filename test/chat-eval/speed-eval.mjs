// Đo tốc độ Chat có MODEL THẬT (chạy tay, không nằm trong npm test – tốn lượt gọi model):
//   LTN_TEAM_API_KEY=… node test/chat-eval/speed-eval.mjs <thư mục Gateway> <thư mục src của Văn Phòng AI> [model] [số lần lặp]
// 4 loại tin nhắn: câu chào, câu hỏi kiến thức, đọc link, tạo file đơn giản. Mỗi tin đi đúng đường app chọn (routeOf /
// fastEligible của <src Văn Phòng AI>): đường nhanh → gọi thẳng /v1/responses dạng stream như _sendFast; đường Codex → vòng lặp
// giống Codex (công cụ thật + công cụ gốc, kết quả công cụ giả lập) như model-eval.mjs. Không tính thời gian khởi động
// Codex / MCP trên máy người dùng. Không ghi key ra màn hình / file.
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const fixtures = join(here, "..", "fixtures", "chat-eval");
const [gwRoot = join(here, "..", ".."), agentSrc, model = "cx/gpt-6.1-sol", repsArg = "2"] = process.argv.slice(2);
const KEY = process.env.LTN_TEAM_API_KEY || "";
const CLIENT = process.env.LTN_CLIENT_ID || "00000000-0000-4000-8000-000000000000";
if (!KEY || !agentSrc) { console.error("Cần LTN_TEAM_API_KEY và đường dẫn src của Văn Phòng AI"); process.exit(2); }
const REPS = Math.max(1, Number(repsArg) || 1);

const CODEX_BASE = [
  "You are Codex, an agent running on the user's computer through the Văn Phòng AI app. You can call the provided tools.",
  "Work autonomously until the user's request is fully handled in this turn, then give a short final answer in the user's language.",
  "Call only tools that exist in the tool list. Never claim an action happened unless a tool result confirms it.",
  "The working directory is D:\\VanPhong\\Chat. Shell commands run in Windows PowerShell via exec_command."
].join("\n");
const ARTICLE = "VnExpress – Kinh tế (19/12/2026): Xuất khẩu nông sản năm 2026 ước đạt 68 tỷ USD, tăng 9% so với năm trước. Rau quả và cà phê tăng mạnh nhất; gạo giảm nhẹ do giá thế giới. Bộ Nông nghiệp dự kiến năm 2027 mở thêm 3 thị trường mới cho sầu riêng và bưởi.";
const CASES = [
  { id: "S1", kind: "Câu chào", text: "chào em" },
  { id: "S2", kind: "Hỏi kiến thức", text: "thuế VAT khác thuế thu nhập doanh nghiệp chỗ nào em" },
  { id: "S3", kind: "Đọc link", text: "tóm tắt giúp anh bài này https://vnexpress.net/xuat-khau-nong-san-2026-4890123.html",
    tools: { browser_read_pages: () => ARTICLE, web_fetch: () => ARTICLE, browser_open: () => ARTICLE, browser_snapshot: () => ARTICLE } },
  { id: "S4", kind: "Tạo file đơn giản", text: "tạo giúp anh file Word danh sách 5 việc cần làm tuần này cho phòng kinh doanh",
    tools: { document_create: (a) => `Đã tạo DOCX: ${a.path || "D:\\VanPhong\\Chat\\outputs\\viec-can-lam.docx"} (12 KB · 1 tiêu đề, 0 bảng). Gửi đường dẫn này cho người dùng; cần sửa thì gọi lại cùng path.` } }
];

const msg = (role, text) => ({ type: "message", role, content: [{ type: role === "assistant" ? "output_text" : "input_text", text }] });
const out = (id, text) => ({ type: "function_call_output", call_id: id, output: text });

async function main() {
  const require = createRequire(import.meta.url);
  const agent = require(join(resolve(agentSrc), "chat.js"));
  const guide = [agent.CHAT_GUIDE, typeof agent.docGuide === "function" ? agent.docGuide({}, { python: "", tool: "" }) : ""].filter(Boolean).join("\n");
  const dir = await mkdtemp(join(tmpdir(), "ltn-speed-eval-"));
  const memoryDir = join(dir, "memory"); await mkdir(memoryDir, { recursive: true });
  const sha = (v) => createHash("sha256").update(v).digest("hex");
  await writeFile(join(dir, "teams.json"), JSON.stringify({ teams: [{ code: "EVAL", displayName: "Eval", keyHash: sha(KEY), memoryFile: "EVAL.md", enabled: true }] }));
  await writeFile(join(dir, "users.json"), JSON.stringify({ version: 1, users: {} }));
  await writeFile(join(memoryDir, "COMPANY.md"), "# COMPANY\n");
  await writeFile(join(memoryDir, "EVAL.md"), "# EVAL\n");
  Object.assign(process.env, {
    TEAMS_FILE: join(dir, "teams.json"), LTN_USERS_CONFIG_FILE: join(dir, "users.json"), MEMORY_DIR: memoryDir,
    UPSTREAM_BASE_URL: process.env.UPSTREAM_BASE_URL || "https://ai.simi.vn", ONEDRIVE_MODE: "local", ONEDRIVE_LOCAL_DIR: join(dir, "sync"),
    CODEX_COMBO_PREMIUM: model, CODEX_COMBO_FREE: model, CODEX_DEFAULT_POLICY: "limited_daily", CODEX_DEFAULT_PREMIUM_LIMIT: "100000",
    CODEX_USAGE_FILE: join(dir, "usage.json"), USER_ANALYTICS_FILE: join(dir, "ua.json"), LTN_LEGACY_TEAM_KEYS_ENABLED: "true", MEMORY_EXTRACTION_ENABLED: "false"
  });
  const realWrite = process.stdout.write.bind(process.stdout);
  process.stdout.write = (chunk, ...rest) => (String(chunk).startsWith("{\"timestamp\"") ? true : realWrite(chunk, ...rest));
  const { createGatewayServer } = await import(`${pathToFileURL(join(resolve(gwRoot), "src", "server.mjs")).href}?m=${Date.now()}`);
  const gw = createGatewayServer();
  const port = await new Promise((ok) => gw.listen(0, "127.0.0.1", () => ok(gw.address().port)));
  const base = `http://127.0.0.1:${port}/v1`;
  const headers = { authorization: `Bearer ${KEY}`, "content-type": "application/json", "x-ltn-client-id": CLIENT };

  const read = async (f) => JSON.parse(await readFile(join(fixtures, f), "utf8"));
  const ns = async (s) => { const m = await read(`mcp-${s}.json`); return { type: "namespace", name: `mcp__${s}`, description: m.instructions, tools: m.tools.map((t) => ({ type: "function", name: t.name, description: t.description, strict: false, parameters: t.inputSchema })) }; };
  const tools = [...(await read("codex-builtin-tools.json")).filter((t) => t.type !== "namespace"), await ns("simi_browser"), await ns("vp_browser"), await ns("vp_computer"), await ns("playwright")];

  // đường nhanh: như ChatEngine._sendFast – 1 request stream, đo lúc ra chữ đầu tiên và lúc xong
  async function fast(c, n) {
    const t = { id: `speed-${c.id}-${n}-${Date.now()}`, messages: [], model };
    const body = agent.fastRequest(t, model, c.text, [], "", "");
    const t0 = Date.now(); let first = null; let text = "";
    const r = await fetch(`${base}/responses`, { method: "POST", headers: { ...headers, accept: "text/event-stream" }, body: JSON.stringify(body), signal: AbortSignal.timeout(150000) });
    if (!r.ok) return { error: `HTTP ${r.status}`, ms: Date.now() - t0 };
    const reader = r.body.getReader(); const dec = new TextDecoder(); let buf = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.search(/\r?\n\r?\n/)) >= 0) {
        const block = buf.slice(0, i); buf = buf.slice(i).replace(/^\r?\n\r?\n/, "");
        const data = block.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("");
        if (!data || data === "[DONE]") continue;
        let ev; try { ev = JSON.parse(data); } catch { continue; }
        if (ev.type === "response.output_text.delta" && ev.delta) { if (first === null) first = Date.now() - t0; text += ev.delta; }
      }
    }
    return { ms: Date.now() - t0, firstTextMs: first, modelCalls: 1, toolCalls: 0, final: text.slice(0, 160) };
  }

  // đường Codex: vòng lặp gọi công cụ, không stream (đo tổng thời gian lượt)
  async function codex(c, n) {
    const conv = `speed-${c.id}-${n}-${Date.now()}`;
    const input = [msg("developer", guide), msg("user", c.text)];
    const calls = []; let final = ""; let requests = 0;
    const t0 = Date.now();
    for (let step = 0; step < 8; step += 1) {
      requests += 1;
      const r = await fetch(`${base}/responses`, { method: "POST", headers: { ...headers, "x-codex-turn-metadata": JSON.stringify({ thread_id: conv, turn_id: "t1" }) }, signal: AbortSignal.timeout(150000),
        body: JSON.stringify({ model, instructions: CODEX_BASE, tools, input, prompt_cache_key: conv, stream: false, store: false }) });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) return { error: `HTTP ${r.status}`, ms: Date.now() - t0, modelCalls: requests };
      const items = body.output || [];
      for (const it of items) if (/_call$/.test(it.type || "") && it.type !== "function_call") calls.push(`hosted_${it.type}`);
      for (const it of items) if (it.type === "message" || it.type === "function_call") input.push(it.type === "message" ? msg("assistant", (it.content || []).map((p) => p.text || "").join("\n")) : { type: "function_call", name: it.name, arguments: it.arguments, call_id: it.call_id, ...(it.namespace ? { namespace: it.namespace } : {}) });
      const fcs = items.filter((it) => it.type === "function_call");
      if (!fcs.length) { final = items.filter((it) => it.type === "message").flatMap((it) => it.content || []).map((p) => p.text || "").join("\n").trim(); break; }
      for (const fc of fcs) {
        const short = String(fc.name).replace(/^mcp__[a-z_]+__/, "");
        let args = {}; try { args = JSON.parse(fc.arguments || "{}"); } catch { args = {}; }
        calls.push(short);
        const result = short === "simi_enable_tools" ? "unsupported call: simi_enable_tools" : c.tools && c.tools[short] ? c.tools[short](args) : `Công cụ ${short} chạy xong (giả lập).`;
        input.push(out(fc.call_id, result));
      }
    }
    return { ms: Date.now() - t0, firstTextMs: null, modelCalls: requests, toolCalls: calls.length, tools: calls.join(" → "), final: final.slice(0, 160) };
  }

  const results = [];
  for (const c of CASES) {
    const t = { id: "route", messages: [{ role: "user", text: c.text }] };
    const route = typeof agent.fastEligible === "function" && agent.fastEligible(t, c.text, [], []) ? "nhanh" : "Codex";
    for (let n = 1; n <= REPS; n += 1) {
      let r; try { r = route === "nhanh" ? await fast(c, n) : await codex(c, n); } catch (e) { r = { error: e.message, ms: null }; }
      results.push({ id: c.id, kind: c.kind, route, rep: n, ...r });
    }
  }
  gw.close();
  realWrite(JSON.stringify({ gateway: resolve(gwRoot), agent: resolve(agentSrc), model, results }, null, 1) + "\n");
  setTimeout(() => process.exit(0), 50);
}
main().catch((e) => { console.error(e); process.exit(1); });
