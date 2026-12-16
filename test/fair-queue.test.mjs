// Đợt 3.3: hàng đợi công bằng – việc nặng của 1 người không chặn câu chào / việc của người khác.
import test from "node:test";
import assert from "node:assert/strict";
import { acquireHeavy, heavyStats } from "../src/fair-queue.mjs";

test("mỗi người tối đa N việc nặng cùng lúc, người khác không phải chờ, nhả chỗ thì người chờ được chạy theo thứ tự", async () => {
  process.env.GATEWAY_HEAVY_PER_USER = "2";
  const a1 = await acquireHeavy("sale-a");
  const a2 = await acquireHeavy("sale-a");
  let a3done = false; let a4done = false;
  const a3 = acquireHeavy("sale-a").then((r) => { a3done = true; return r; });
  const a4 = acquireHeavy("sale-a").then((r) => { a4done = true; return r; });
  await new Promise((r) => setImmediate(r));
  assert.equal(a3done, false);
  assert.deepEqual(heavyStats("sale-a"), { active: 2, waiting: 2 });
  const b1 = await acquireHeavy("sale-b"); // người khác chạy ngay
  assert.deepEqual(heavyStats("sale-b"), { active: 1, waiting: 0 });
  a1();
  const r3 = await a3; assert.equal(a3done, true); assert.equal(a4done, false);
  a1(); // nhả 2 lần không làm sai số
  assert.deepEqual(heavyStats("sale-a"), { active: 2, waiting: 1 });
  a2(); const r4 = await a4; r3(); r4(); b1();
  assert.deepEqual(heavyStats("sale-a"), { active: 0, waiting: 0 });
  delete process.env.GATEWAY_HEAVY_PER_USER;
});

test("không rõ người gửi (key team dùng chung, không có mã máy) → không xếp hàng", async () => {
  const release = await acquireHeavy("");
  assert.equal(typeof release, "function");
  release();
});
