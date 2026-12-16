// Đợt 1.1: mốc thời gian từng khâu trong Gateway + log khi request đứng quá lâu ở 1 khâu / người dùng đóng kết nối giữa chừng.
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createStageTimer } from "../src/stage-timer.mjs";

function captureLogs() {
  const logs = [];
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = (chunk, ...rest) => {
    const s = String(chunk);
    if (s.startsWith("{\"timestamp\"")) { for (const line of s.split("\n")) if (line) logs.push(JSON.parse(line)); return true; }
    return write(chunk, ...rest);
  };
  return { logs, restore: () => { process.stdout.write = write; } };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("ghi số mili giây từng khâu, không lẫn nội dung", async () => {
  const t = createStageTimer({ requestId: "r1", kind: "responses", watchMs: 0 });
  await t.run("readBody", () => sleep(30));
  t.runSync("parse", () => JSON.parse("{\"a\":1}"));
  await t.run("route", () => sleep(10));
  const snap = t.snapshot();
  assert.ok(snap.readBody >= 25, JSON.stringify(snap));
  assert.ok(snap.route >= 8);
  t.enter("upstream"); await sleep(5);
  const all = t.finish();
  assert.ok(all.upstream >= 4);
});

test("đứng lâu ở 1 khâu → log request_slow_stage kèm tên khâu và số byte đã đọc; đóng kết nối giữa chừng → request_client_closed", async () => {
  const cap = captureLogs();
  try {
    const res = Object.assign(new EventEmitter(), { writableFinished: false });
    const t = createStageTimer({ requestId: "r2", kind: "responses", res, watchMs: 40 });
    t.enter("readBody"); t.bodyBytes = 123456;
    await sleep(220);
    res.emit("close");
    const slow = cap.logs.filter((l) => l.event === "request_slow_stage");
    assert.equal(slow.length, 2, "báo ở mốc 1× và 4× (lần 20× chưa tới), không báo dồn dập");
    // model đang trả chữ (stream) vài phút là bình thường → không báo
    t.enter("stream"); const before = cap.logs.length; await sleep(200);
    assert.equal(cap.logs.filter((l) => l.event === "request_slow_stage").length - slow.length, 0);
    t.finish();
    assert.equal(slow[0].stage, "readBody"); assert.equal(slow[0].bodyBytes, 123456); assert.equal(slow[0].requestId, "r2");
    const closed = cap.logs.find((l) => l.event === "request_client_closed");
    assert.equal(closed.stage, "readBody");
    const n = cap.logs.length; await sleep(100);
    assert.equal(cap.logs.length, n, "xong rồi thì thôi theo dõi");
  } finally { cap.restore(); }
});
