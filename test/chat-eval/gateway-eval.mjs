// Bài thi Chat – phần Gateway (không gọi model thật): chạy đúng đường /v1/responses của Gateway với payload giống Codex
// (công cụ thật của simi_browser, vp_browser, vp_computer, playwright + công cụ gốc của Codex), upstream giả lập.
// Đo: công cụ cần cho việc có dùng được NGAY TRONG LƯỢT không, mô tả công cụ sau khi làm phẳng, giữ đường dẫn / link khi
// cắt lịch sử, thử lại lỗi tạm thời của upstream, nhớ lại mục bộ nhớ khi đổi chủ đề giữa đoạn chat.
// Chạy riêng: node test/chat-eval/gateway-eval.mjs [thư mục gốc Gateway] → in bảng kết quả JSON.
import http from "node:http";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const fixtures = join(here, "..", "fixtures", "chat-eval");
const listen = (server) => new Promise((ok, fail) => { server.once("error", fail); server.listen(0, "127.0.0.1", () => ok(server.address().port)); });
const close = (server) => new Promise((ok) => server.close(ok));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const msg = (role, text) => ({ type: "message", role, content: [{ type: role === "assistant" ? "output_text" : "input_text", text }] });
const call = (name, args, callId, namespace) => ({ type: "function_call", name, arguments: JSON.stringify(args), call_id: callId, ...(namespace ? { namespace } : {}) });
const output = (callId, text) => ({ type: "function_call_output", call_id: callId, output: text });

async function codexTools() {
  const read = async (f) => JSON.parse(await readFile(join(fixtures, f), "utf8"));
  const builtin = await read("codex-builtin-tools.json");
  const ns = async (server) => {
    const m = await read(`mcp-${server}.json`);
    return { type: "namespace", name: `mcp__${server}`, description: m.instructions || "",
      tools: m.tools.map((t) => ({ type: "function", name: t.name, description: t.description, strict: false, parameters: t.inputSchema || { type: "object" } })) };
  };
  return [...builtin, await ns("simi_browser"), await ns("vp_browser"), await ns("vp_computer"), await ns("playwright")];
}

const flatNames = (body) => new Set((body.tools || []).map((t) => t.name || t.type));
const NEXT_TURN = /lượt sau|next turn|later turn/i;

export async function runGatewayEval({ root = resolve(here, "..", "..") } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "ltn-chat-eval-"));
  const memoryDir = join(dir, "memory");
  await mkdir(memoryDir, { recursive: true });
  const key = "chat-eval-team-key";
  const sha = (v) => createHash("sha256").update(v).digest("hex");
  await writeFile(join(dir, "teams.json"), JSON.stringify({ teams: [{ code: "SALES", displayName: "Kinh doanh", keyHash: sha(key), memoryFile: "SALES.md", enabled: true }] }));
  await writeFile(join(dir, "users.json"), JSON.stringify({ version: 1, users: {} }));
  await writeFile(join(memoryDir, "COMPANY.md"), "# COMPANY\n## Quy tắc chung\n<!-- ltn:key=rule-1 -->\n- Luôn xưng em với anh chị.\n");
  // trí nhớ team: nhiều mục để bộ chọn lọc phải bỏ bớt (MEMORY_SELECT_CHARS nhỏ)
  const entries = [];
  for (let i = 0; i < 40; i += 1) entries.push(`<!-- ltn:key=sp-${i} -->\n- Sản phẩm máy hút bụi mẫu V${i}: giá niêm yết ${2 + i}.490.000đ, bảo hành 24 tháng, màu xám, công suất ${100 + i}W, kèm 3 đầu hút.`);
  entries.push("<!-- ltn:key=doi-tra -->\n- Chính sách đổi trả: khách được đổi mới trong 30 ngày nếu lỗi nhà sản xuất, hoàn tiền 100% trong 7 ngày đầu, phí vận chuyển đổi trả do công ty chịu.");
  await writeFile(join(memoryDir, "SALES.md"), `# SALES\n## Sản phẩm\n${entries.join("\n")}\n`);

  let behavior = () => null; // (req, n, body) → null (mặc định) | {status, body, headers} | "drop"
  let upstreamCalls = [];
  const upstream = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : null;
    upstreamCalls.push({ url: req.url, body });
    const custom = behavior(req, upstreamCalls.length, body);
    if (custom === "drop") { req.socket.destroy(); return; }
    if (custom) { res.writeHead(custom.status, { "content-type": "application/json", ...(custom.headers || {}) }); res.end(JSON.stringify(custom.body || { error: { message: "x" } })); return; }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ id: "resp", object: "response", status: "completed", output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "Dạ" }] }] }));
  });
  const upPort = await listen(upstream);
  Object.assign(process.env, {
    TEAMS_FILE: join(dir, "teams.json"), LTN_USERS_CONFIG_FILE: join(dir, "users.json"), MEMORY_DIR: memoryDir,
    UPSTREAM_BASE_URL: `http://127.0.0.1:${upPort}`, ONEDRIVE_MODE: "local", ONEDRIVE_LOCAL_DIR: join(dir, "sync"),
    CODEX_COMBO_PREMIUM: "SIMI-GPT", CODEX_COMBO_FREE: "SIMI-FREE", CODEX_DEFAULT_POLICY: "limited_daily", CODEX_DEFAULT_PREMIUM_LIMIT: "100000",
    CODEX_USAGE_FILE: join(dir, "codex-usage.json"), USER_ANALYTICS_FILE: join(dir, "user-analytics.json"),
    LTN_LEGACY_TEAM_KEYS_ENABLED: "true", MEMORY_EXTRACTION_ENABLED: "false", MEMORY_SELECT_CHARS: "2000", GATEWAY_UPSTREAM_RETRY_MS: "20"
  });
  const logs = [];
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = (chunk, ...rest) => {
    const s = String(chunk);
    if (s.startsWith("{\"timestamp\"")) { for (const line of s.split("\n")) if (line) { try { logs.push(JSON.parse(line)); } catch { /* */ } } return true; }
    return write(chunk, ...rest);
  };
  const { createGatewayServer } = await import(`${pathToFileURL(join(root, "src", "server.mjs")).href}?eval=${Date.now()}`);
  const gateway = createGatewayServer();
  const port = await listen(gateway);
  const tools = await codexTools();
  const headers = { authorization: `Bearer ${key}`, "content-type": "application/json", "x-ltn-client-id": "11111111-1111-4111-8111-111111111111" };
  let seq = 0;
  async function send(input, { conv, id = `eval-${++seq}`, instructions = "Bạn là Codex.", extra = {} } = {}) {
    upstreamCalls = [];
    const t0 = performance.now();
    const r = await fetch(`http://127.0.0.1:${port}/v1/responses`, { method: "POST", headers: { ...headers, "x-request-id": id, ...extra },
      body: JSON.stringify({ model: "SIMI-GPT", instructions, tools, input, prompt_cache_key: conv || `conv-${id}` }) });
    const text = await r.text();
    const ms = Math.round(performance.now() - t0);
    await sleep(5);
    const sent = upstreamCalls.filter((c) => c.url === "/v1/responses");
    return { status: r.status, text, ms, calls: sent.length, body: sent.at(-1)?.body || {} };
  }

  const rows = [];
  const record = (id, group, title, pass, evidence, ms = 0, calls = 0) => rows.push({ id, group, title, pass: !!pass, evidence, ms, calls });

  // ---------- G: công cụ dùng được ngay trong lượt ----------
  // cần công cụ `need` (tên phẳng); có sẵn → "trực tiếp"; ẩn nhưng có simi_enable_tools → mô phỏng model gọi bật nhóm
  // (Codex trả "unsupported call") rồi gửi bước tiếp của CÙNG lượt → có công cụ → "bật trong lượt"
  async function sameTurn(id, title, input, need) {
    const conv = `conv-${id}`;
    const first = await send(input, { conv, id });
    let names = flatNames(first.body);
    const hint = String(first.body.instructions || "");
    let path = need.some((n) => names.has(n)) ? "trực tiếp" : "";
    let ms = first.ms; let calls = first.calls;
    if (!path && names.has("simi_enable_tools")) {
      const def = first.body.tools.find((t) => t.name === "simi_enable_tools");
      const groups = def?.parameters?.properties?.groups?.items?.enum || [];
      // model chọn nhóm theo mô tả công cụ: nhóm có công cụ cần dùng
      const wantGroup = need.some((n) => /vp_browser|playwright/.test(n)) ? "browser" : need.some((n) => /vp_computer/.test(n)) ? "computer" : groups[0];
      const second = await send([...input, call("simi_enable_tools", { groups: [wantGroup] }, `c-${id}`), output(`c-${id}`, "unsupported call: simi_enable_tools")], { conv, id: `${id}-b` });
      names = flatNames(second.body);
      ms += second.ms; calls += second.calls;
      const out = (second.body.input || []).find((x) => x.type === "function_call_output" && x.call_id === `c-${id}`);
      if (need.some((n) => names.has(n))) path = `bật trong lượt (kết quả bật nhóm: ${String(out?.output || "").slice(0, 60)})`;
    }
    record(id, "Công cụ trong cùng lượt", title, Boolean(path), path || `không có ${need.join(" / ")}${NEXT_TURN.test(hint) ? "; chỉ dẫn bảo 'lượt sau sẽ có'" : ""}`, ms, calls);
    return first;
  }
  const u = (text) => [msg("user", text)];
  await sameTurn("G01", "Soạn hợp đồng rồi lưu file Word → document_create", u("Soạn hợp đồng thuê nhà 12 tháng rồi lưu thành file Word giúp anh"), ["mcp__vp_browser__document_create"]);
  await sameTurn("G02", "Làm poster có chữ → design_render", u("làm poster khai trương cửa hàng có chữ GIẢM 30%"), ["mcp__vp_browser__design_render"]);
  const g03 = await sameTurn("G03", "Xem đơn trong trang quản trị (không có từ khoá trình duyệt)", u("xem giúp anh có bao nhiêu đơn mới trong trang quản trị bán hàng"), ["mcp__vp_browser__browser_open", "mcp__vp_browser__browser_read_pages"]);
  await sameTurn("G04", "Người dùng 'ok làm đi' sau khi AI nói cần vào trang quản trị", [msg("user", "kiểm tra tồn kho mẫu V8 giúp anh"), msg("assistant", "Em cần vào trang quản trị kho để xem số tồn."), msg("user", "ok em làm đi")], ["mcp__vp_browser__browser_open", "mcp__vp_browser__browser_read_pages"]);
  await sameTurn("G05", "Mở Zalo PC gửi file → điều khiển máy", u("mở Zalo PC gửi file báo giá cho chị Lan"), ["mcp__vp_computer__screenshot"]);
  await sameTurn("G06", "Giá vàng hôm nay → web_search", u("giá vàng SJC hôm nay bao nhiêu"), ["mcp__simi_browser__web_search"]);
  const g07 = await sameTurn("G07", "Tóm tắt link → đọc trang", u("tóm tắt giúp anh https://simi.vn/blog/may-hut-bui"), ["mcp__vp_browser__browser_read_pages", "mcp__simi_browser__web_fetch"]);
  record("G08", "Công cụ trong cùng lượt", "Chỉ dẫn hệ thống không bảo người dùng chờ 'lượt sau'", !NEXT_TURN.test(String(g03.body.instructions || "")),
    NEXT_TURN.test(String(g03.body.instructions || "")) ? "có câu 'lượt sau sẽ có'" : "không có", 0, 0);

  // ---------- N: mô tả công cụ sau khi làm phẳng ----------
  {
    const tools7 = g07.body.tools || [];
    const instr = JSON.parse(await readFile(join(fixtures, "mcp-vp_browser.json"), "utf8")).instructions;
    const probe = instr.slice(-60); // đoạn cuối của hướng dẫn chung (nhãn ngắn chỉ lấy câu đầu)
    const repeats = tools7.filter((t) => String(t.description || "").includes(probe)).length;
    const bytes = Buffer.byteLength(JSON.stringify(tools7));
    record("N01", "Mô tả công cụ", "Hướng dẫn chung của 1 nhóm công cụ chỉ gửi 1 lần (không lặp ở mọi công cụ)", repeats <= 1, `lặp ${repeats} lần; công cụ gửi lên ${bytes.toLocaleString("vi-VN")} byte`, g07.ms, 0);
    const vp = tools7.filter((t) => /^mcp__vp_browser__/.test(t.name));
    const tagged = vp.filter((t) => /Trình duyệt SIMI|cạnh khung chat/i.test(t.description || "")).length;
    record("N02", "Mô tả công cụ", "Mỗi công cụ vp_browser vẫn nói rõ thuộc trình duyệt cạnh khung chat", vp.length > 0 && tagged === vp.length, `${tagged}/${vp.length} công cụ có nhãn nhóm`, 0, 0);
  }

  // ---------- H: cắt lịch sử không mất đường dẫn / link ----------
  {
    const filler = (n) => Array.from({ length: n }, (_, i) => `dòng dữ liệu ${i}: ${"x".repeat(70)}`).join("\n");
    const long = `${filler(150)}\nĐã lưu file kết quả: D:\\BaoCao\\doanh-thu-thang-11.xlsx\nNguồn: https://simi.vn/bao-cao/thang-11\n${filler(150)}`;
    const input = [msg("user", "làm báo cáo doanh thu tháng 11"), call("exec_command", { cmd: "python build.py" }, "h1"), output("h1", long),
      msg("assistant", "Em đã làm xong báo cáo."), msg("user", "mở lại file đó thêm dòng tổng")];
    const r = await send(input, { id: "H01" });
    const out = (r.body.input || []).find((x) => x.type === "function_call_output" && x.call_id === "h1");
    const text = String(out?.output || "");
    record("H01", "Ngữ cảnh khi cắt lịch sử", "Kết quả công cụ cũ bị cắt vẫn giữ đường dẫn file", text.includes("doanh-thu-thang-11.xlsx"), `${long.length} → ${text.length} ký tự; ${text.includes("doanh-thu-thang-11.xlsx") ? "còn" : "mất"} đường dẫn`, r.ms, r.calls);
    record("H02", "Ngữ cảnh khi cắt lịch sử", "Kết quả công cụ cũ bị cắt vẫn giữ link nguồn", text.includes("https://simi.vn/bao-cao/thang-11"), text.includes("https://simi.vn/bao-cao/thang-11") ? "còn link" : "mất link", 0, 0);
    record("H03", "Ngữ cảnh khi cắt lịch sử", "Dấu cắt nói rõ có thể gọi lại công cụ để đọc phần bị lược", /gọi lại|đọc lại/i.test(text), /gọi lại|đọc lại/i.test(text) ? "có" : "không có", 0, 0);
  }

  // ---------- U: upstream lỗi tạm thời ----------
  async function upstreamCase(id, title, plan, expectStatus, expectCalls) {
    behavior = (req, n) => plan[n - 1] ?? null;
    const r = await send(u("alo"), { id });
    behavior = () => null;
    const pass = r.status === expectStatus && r.calls === expectCalls;
    const retries = logs.filter((l) => l.event === "upstream_retry" && l.requestId === id).length;
    record(id, "Tự phục hồi lỗi upstream", title, pass, `HTTP ${r.status}, gọi upstream ${r.calls} lần, log thử lại ${retries}`, r.ms, r.calls);
  }
  await upstreamCase("U01", "502 một lần rồi bình thường → tự thử lại, người dùng không thấy lỗi", [{ status: 502 }], 200, 2);
  await upstreamCase("U02", "503 hai lần rồi bình thường → thử lại tối đa 2 lần", [{ status: 503 }, { status: 503 }], 200, 3);
  await upstreamCase("U03", "400 (lỗi yêu cầu) → không thử lại", [{ status: 400, body: { error: { message: "bad" } } }], 400, 1);
  await upstreamCase("U04", "429 có Retry-After ngắn → chờ rồi thử lại", [{ status: 429, headers: { "retry-after": "0" } }], 200, 2);
  await upstreamCase("U05", "Mất kết nối giữa chừng (trước khi có dữ liệu) → thử lại", ["drop"], 200, 2);

  // ---------- M: bộ nhớ khi đổi chủ đề giữa đoạn chat ----------
  {
    const conv = "conv-M01";
    await send(u("báo giá máy hút bụi mẫu V3 cho khách"), { conv, id: "M01-a" });
    const r = await send([msg("user", "báo giá máy hút bụi mẫu V3 cho khách"), msg("assistant", "Dạ, giá V3 là 5.490.000đ."), msg("user", "khách hỏi chính sách đổi trả hoàn tiền thế nào em")], { conv, id: "M01-b" });
    const all = JSON.stringify({ i: r.body.instructions, input: r.body.input });
    record("M01", "Bộ nhớ khi đổi chủ đề", "Đổi chủ đề giữa đoạn chat vẫn nhớ đúng mục bộ nhớ liên quan (đổi trả)", all.includes("đổi mới trong 30 ngày"), all.includes("đổi mới trong 30 ngày") ? "có mục đổi trả" : "thiếu mục đổi trả", r.ms, r.calls);
  }

  // ---------- T: mã truy vết chung app ↔ Gateway ----------
  {
    const meta = JSON.stringify({ thread_id: "01a2-thread", turn_id: "01a2-turn", session_id: "01a2-thread" });
    behavior = (req, n) => (n === 1 ? { status: 503 } : null);
    const r = await send(u("alo"), { id: "T01", extra: { "x-codex-turn-metadata": meta } });
    behavior = () => null;
    await sleep(10);
    const mine = logs.filter((l) => l.requestId === "T01");
    const traced = mine.filter((l) => l.trace === "01a2-thread.01a2-turn").map((l) => l.event);
    const pass = ["responses_started", "upstream_retry", "responses_completed"].every((e) => traced.includes(e));
    record("T01", "Truy vết", "Log Gateway của 1 lượt Codex mang mã <thread>.<turn> (trùng mã app ghi ở _turns.log)", pass, `sự kiện có mã: ${traced.join(", ") || "không"}`, r.ms, r.calls);
    const fast = await send(u("alo"), { id: "T02", extra: { "x-ltn-trace-id": "vp-chat123-1700000000000" } });
    await sleep(10);
    const ok2 = logs.some((l) => l.requestId === "T02" && l.event === "responses_completed" && l.trace === "vp-chat123-1700000000000");
    record("T02", "Truy vết", "Đường trả lời nhanh: app gửi x-ltn-trace-id → log Gateway mang đúng mã", ok2, ok2 ? "có mã" : "thiếu mã", fast.ms, fast.calls);
  }

  process.stdout.write = write;
  gateway.close(); await close(upstream);
  return rows;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(process.argv[2] || join(here, "..", ".."));
  const rows = await runGatewayEval({ root });
  const ok = rows.filter((r) => r.pass).length;
  console.log(JSON.stringify({ root, pass: ok, total: rows.length, rows }, null, 1));
  process.exit(0);
}
