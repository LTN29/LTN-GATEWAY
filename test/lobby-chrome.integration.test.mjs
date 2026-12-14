import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, writeFile, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const hash = (k) => createHash("sha256").update(k).digest("hex");
const listen = (server) => new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));

// đọc sự kiện SSE từ fetch stream
function sse(url, headers) {
  const ctrl = new AbortController();
  const events = [];
  const waiters = [];
  const ready = fetch(url, { headers, signal: ctrl.signal }).then(async (res) => {
    if (res.status !== 200) { events.push({ event: "http", data: { status: res.status, body: await res.text() } }); flush(); return res; }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let i;
          while ((i = buf.indexOf("\n\n")) >= 0) {
            const block = buf.slice(0, i); buf = buf.slice(i + 2);
            const ev = /^event: (.+)$/m.exec(block); const data = /^data: (.+)$/m.exec(block);
            if (ev && data) { events.push({ event: ev[1], data: JSON.parse(data[1]) }); flush(); }
          }
        }
      } catch { /* đóng */ }
    })();
    return res;
  });
  function flush() {
    for (const w of [...waiters]) {
      const hit = events.find((e) => e.event === w.event && w.pred(e.data) && !w.seen.has(e));
      if (hit) { w.seen.add(hit); waiters.splice(waiters.indexOf(w), 1); clearTimeout(w.timer); w.resolve(hit.data); }
    }
  }
  return {
    ready, events,
    next(event, pred = () => true, ms = 3000) {
      return new Promise((resolve, reject) => {
        const w = { event, pred, resolve, seen: new Set() };
        w.timer = setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); reject(new Error(`Không nhận được sự kiện ${event}`)); }, ms);
        waiters.push(w); flush();
      });
    },
    close() { ctrl.abort(); }
  };
}

// SIMI cho Chrome mở khung bên phải → hiện online trong Sảnh; trạng thái riêng của Chrome không đè trạng thái của Văn Phòng AI
test("Sảnh: người dùng SIMI cho Chrome hiện online, trạng thái Chrome tách riêng", async () => {
  const root = await mkdtemp(join(tmpdir(), "ltn-lobby-chrome-"));
  const keys = { ngoc: "key-ngoc", an: "key-an" };
  await writeFile(join(root, "teams.json"), JSON.stringify({ teams: [{ code: "SALES", displayName: "Sales", keyHash: hash("x"), enabled: true, memoryFile: "SALES.md" }] }));
  await writeFile(join(root, "users.json"), JSON.stringify({ version: 1, users: {
    "s-ngoc": { displayName: "Ngọc", teamId: "SALES", keyHash: hash(keys.ngoc), enabled: true },
    "s-an": { displayName: "An", teamId: "SALES", keyHash: hash(keys.an), enabled: true }
  } }));
  Object.assign(process.env, {
    TEAMS_FILE: join(root, "teams.json"), LTN_USERS_CONFIG_FILE: join(root, "users.json"), MEMORY_DIR: join(root, "memory"),
    LOBBY_DATA_DIR: join(root, "lobby"), LOBBY_CINEMA_LOOKUP: "false", UPSTREAM_BASE_URL: "http://127.0.0.1:9", LOBBY_MSG_PER_10S: "100"
  });
  const { createGatewayServer } = await import(`../src/server.mjs?lobbychrome=${Date.now()}`);
  const server = createGatewayServer();
  const base = `http://127.0.0.1:${await listen(server)}/v1/lobby`;
  const auth = (k) => ({ authorization: `Bearer ${keys[k]}` });
  const post = (k, path, body) => fetch(`${base}/${path}`, { method: "POST", headers: { ...auth(k), "content-type": "application/json" }, body: JSON.stringify(body) });
  const streams = [];
  try {
    const ngoc = sse(`${base}/stream`, auth("ngoc")); streams.push(ngoc);
    await ngoc.next("hello");
    // An chỉ mở khung SIMI trên Chrome (không mở app) → Ngọc thấy An online, ghi rõ trên Chrome
    const anChrome = sse(`${base}/stream`, { ...auth("an"), "x-simi-client": "chrome" }); streams.push(anChrome);
    await anChrome.next("hello");
    const joined = await ngoc.next("member", (m) => m.name === "An" && m.online);
    assert.match(joined.status.text, /online trên Chrome/);
    // SIMI trên Chrome đang làm việc → hiện trạng thái của Chrome
    assert.equal((await post("an", "state", { client: "chrome", status: { activity: "web", text: "🌐 Đang dùng SIMI trên Chrome", task: "Đang làm trên shopee.vn" } })).status, 200);
    const busy = await ngoc.next("member", (m) => m.name === "An" && m.status && m.status.activity === "web");
    assert.equal(busy.status.task, "Đang làm trên shopee.vn");
    // An mở thêm app, đặt trạng thái riêng; Chrome làm xong (idle) → hiện lại trạng thái của app, không bị Chrome xoá
    const anApp = sse(`${base}/stream`, auth("an")); streams.push(anApp);
    await anApp.next("hello");
    await post("an", "state", { status: { activity: "idle", text: "🎯 Đang tập trung" } });
    await post("an", "state", { client: "chrome", status: { activity: "idle", text: "" } });
    const back = await ngoc.next("member", (m) => m.name === "An" && m.status && m.status.text === "🎯 Đang tập trung");
    assert.equal(back.status.activity, "idle");
    // đóng khung Chrome giữa lúc đang làm → trạng thái Chrome bỏ ngay, An vẫn online nhờ app
    await post("an", "state", { client: "chrome", status: { activity: "web", text: "🌐 Đang dùng SIMI trên Chrome" } });
    await ngoc.next("member", (m) => m.name === "An" && m.status && m.status.activity === "web");
    anChrome.close();
    const after = await ngoc.next("member", (m) => m.name === "An" && m.status && m.status.text === "🎯 Đang tập trung");
    assert.equal(after.online, true);
  } finally {
    for (const s of streams) s.close();
    await new Promise((r) => server.close(r));
  }
});
