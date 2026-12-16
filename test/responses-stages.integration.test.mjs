// Đợt 1 (tối ưu tốc độ): log hoàn thành của /v1/responses và /v1/chat/completions có mốc từng khâu; Codex gửi kèm
// ~150 công cụ cho câu "alo" thì Gateway chỉ chuyển các công cụ cần; body tải lên bị treo thì có log chỉ rõ khâu đọc body.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const listen = (server) => new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", () => resolve(server.address().port)); });
const close = (server) => new Promise((resolve) => server.close(resolve));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("mốc từng khâu, công cụ theo việc, log khi body tải lên bị treo", async () => {
  const root = await mkdtemp(join(tmpdir(), "ltn-gw-stages-"));
  const memoryDir = join(root, "memory");
  await mkdir(memoryDir, { recursive: true });
  const key = "team-stages-test-key";
  const hash = (v) => createHash("sha256").update(v).digest("hex");
  await writeFile(join(root, "teams.json"), JSON.stringify({ teams: [{ code: "SALES", displayName: "Sales", keyHash: hash(key), memoryFile: "SALES.md", enabled: true }] }));
  await writeFile(join(root, "users.json"), JSON.stringify({ version: 1, users: {} }));
  await writeFile(join(memoryDir, "COMPANY.md"), "# COMPANY\nfact");
  await writeFile(join(memoryDir, "SALES.md"), "# SALES\nfact");
  const seen = [];
  const upstream = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : null;
    seen.push({ url: req.url, body });
    if (req.url === "/v1/chat/completions") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "c", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "Dạ" }, finish_reason: "stop" }] }));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ id: "resp", object: "response", status: "completed", output: [] }));
  });
  const upPort = await listen(upstream);
  Object.assign(process.env, {
    TEAMS_FILE: join(root, "teams.json"), LTN_USERS_CONFIG_FILE: join(root, "users.json"), MEMORY_DIR: memoryDir,
    UPSTREAM_BASE_URL: `http://127.0.0.1:${upPort}`, ONEDRIVE_MODE: "local", ONEDRIVE_LOCAL_DIR: join(root, "sync"),
    CODEX_COMBO_PREMIUM: "SIMI-GPT", CODEX_COMBO_FREE: "SIMI-FREE", CODEX_DEFAULT_POLICY: "limited_daily", CODEX_DEFAULT_PREMIUM_LIMIT: "1000",
    CODEX_USAGE_FILE: join(root, "codex-usage.json"), USER_ANALYTICS_FILE: join(root, "user-analytics.json"),
    LTN_LEGACY_TEAM_KEYS_ENABLED: "true", MEMORY_EXTRACTION_ENABLED: "false", GATEWAY_SLOW_STAGE_MS: "60"
  });
  const logs = [];
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = (chunk, ...rest) => {
    const s = String(chunk);
    if (s.startsWith("{\"timestamp\"")) { for (const line of s.split("\n")) if (line) logs.push(JSON.parse(line)); return true; }
    return write(chunk, ...rest);
  };
  const { createGatewayServer } = await import(`../src/server.mjs?stages=${Date.now()}`);
  const gateway = createGatewayServer();
  const port = await listen(gateway);
  const headers = { authorization: `Bearer ${key}`, "content-type": "application/json", "x-ltn-client-id": "11111111-1111-4111-8111-111111111111" };
  const fn = (name) => ({ type: "function", name, description: "d", parameters: { type: "object" } });
  const ns = (name, n) => ({ type: "namespace", name, description: "x", tools: Array.from({ length: n }, (_, i) => fn(`t${i}`)) });
  try {
    // (1) "alo" kèm 151 công cụ → gửi lên < 40, log có mốc từng khâu
    const tools = [fn("shell_command"), ns("mcp__simi_browser", 19), ns("mcp__playwright", 21), ns("mcp__github", 60), ns("mcp__camofox", 18), ns("mcp__vp_computer", 8), ns("mcp__codex_apps", 24)];
    const r = await fetch(`http://127.0.0.1:${port}/v1/responses`, { method: "POST", headers: { ...headers, "x-request-id": "stage-alo" },
      body: JSON.stringify({ model: "SIMI-GPT", tools, input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "alo" }] }] }) });
    assert.equal(r.status, 200);
    await r.text();
    await sleep(30);
    const sent = seen.filter((s) => s.url === "/v1/responses").at(-1).body;
    assert.ok(sent.tools.length < 40, `gửi lên ${sent.tools.length} công cụ`);
    const done = logs.find((l) => l.event === "responses_completed" && l.requestId === "stage-alo");
    assert.equal(done.toolsDefined, 151);
    assert.equal(done.toolsSent, sent.tools.length);
    assert.ok(done.hiddenToolGroups.length >= 3);
    assert.ok(Object.keys(done.stagesMs).length >= 3, JSON.stringify(done.stagesMs));
    assert.ok(Number.isFinite(done.authMs));
    assert.ok(Object.values(done.stagesMs).every((v) => typeof v === "number"));
    assert.ok(!JSON.stringify(done).includes(key), "không ghi key");
    const auth = logs.find((l) => l.event === "auth_principal_resolved" && l.requestId === "stage-alo");
    assert.equal(auth.path, "/v1/responses");

    // (2) /v1/chat/completions cũng có mốc + số byte
    const c = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, { method: "POST", headers: { ...headers, "x-request-id": "stage-chat" },
      body: JSON.stringify({ model: "SIMI-GPT", messages: [{ role: "user", content: "alo" }] }) });
    assert.equal(c.status, 200);
    await c.text();
    await sleep(30);
    const chatDone = logs.find((l) => l.event === "chat_completed" && l.requestId === "stage-chat");
    for (const k of ["gatewayMs", "upstreamFirstByteMs", "requestBytes", "upstreamBytes", "toolsDefined", "stagesMs"]) assert.ok(k in chatDone, k);

    // (3) body tải lên rồi treo giữa chừng → log khâu readBody + số byte đã nhận, đóng kết nối → request_client_closed
    await new Promise((resolve) => {
      const req = http.request({ host: "127.0.0.1", port, path: "/v1/responses", method: "POST", headers: { ...headers, "content-length": 100000, "x-request-id": "stage-stuck" } });
      req.on("error", () => resolve());
      req.write("{\"model\":\"SIMI-GPT\",\"input\":\"" + "a".repeat(5000));
      setTimeout(() => { req.destroy(); setTimeout(resolve, 80); }, 200);
    });
    const slow = logs.filter((l) => l.event === "request_slow_stage" && l.requestId === "stage-stuck");
    assert.ok(slow.length >= 1, "có log request_slow_stage");
    assert.equal(slow[0].stage, "readBody");
    assert.ok(slow[0].bodyBytes >= 5000);
    const gone = logs.find((l) => (l.event === "request_client_closed" || l.event === "request_failed") && l.requestId === "stage-stuck");
    assert.ok(gone, "người dùng đóng kết nối được ghi lại");
    if (gone.event === "request_failed") assert.equal(gone.stage, "readBody");
  } finally {
    process.stdout.write = write;
    gateway.closeAllConnections?.();
    await close(gateway);
    await close(upstream);
  }
});
