// Chấm điểm câu trả lời từ SIMI cho Chrome: POST /v1/feedback lưu nối dòng theo tháng, che key, kiểm tra dữ liệu vào
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, writeFile, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const hash = (k) => createHash("sha256").update(k).digest("hex");
const listen = (server) => new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));

test("feedback: lưu 👍 / 👎 kèm kế hoạch + sổ, che key, từ chối dữ liệu sai và người lạ", async () => {
  const root = await mkdtemp(join(tmpdir(), "ltn-feedback-"));
  await writeFile(join(root, "teams.json"), JSON.stringify({ teams: [{ code: "SALES", displayName: "Sales", keyHash: hash("x"), enabled: true, memoryFile: "SALES.md" }] }));
  await writeFile(join(root, "users.json"), JSON.stringify({ version: 1, users: {
    "s-ngoc": { displayName: "Ngọc", teamId: "SALES", keyHash: hash("key-ngoc"), enabled: true }
  } }));
  Object.assign(process.env, {
    TEAMS_FILE: join(root, "teams.json"), LTN_USERS_CONFIG_FILE: join(root, "users.json"), MEMORY_DIR: join(root, "memory"),
    LOBBY_DATA_DIR: join(root, "lobby"), FEEDBACK_DIR: join(root, "feedback"), UPSTREAM_BASE_URL: "http://127.0.0.1:9"
  });
  const { createGatewayServer } = await import(`../src/server.mjs?feedback=${Date.now()}`);
  const server = createGatewayServer();
  const base = `http://127.0.0.1:${await listen(server)}/v1/feedback`;
  const post = (body, key = "key-ngoc") => fetch(base, { method: "POST", headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), "content-type": "application/json", "x-ltn-client-id": "11111111-2222-4333-8444-555555555555" }, body: typeof body === "string" ? body : JSON.stringify(body) });
  try {
    const ok = await post({ vote: "down", model: "cx/gpt-6-luna", steps: 7, version: "2.2.0", ask: "Tìm máy sữa hạt mini",
      answer: "Bảng 3 mẫu… key sk-abcdefghijklmnopqrstuvwx", plan: [{ text: "Đọc Shopee", done: true }], notes: ["OSTMARS 496.899đ – shopee.vn/x"] });
    assert.equal(ok.status, 200);
    const files = await readdir(join(root, "feedback"));
    assert.equal(files.length, 1);
    assert.match(files[0], /^\d{4}-\d{2}\.jsonl$/);
    const rec = JSON.parse((await readFile(join(root, "feedback", files[0]), "utf8")).trim().split("\n").pop());
    assert.equal(rec.vote, "down");
    assert.equal(rec.userId, "s-ngoc");
    assert.equal(rec.steps, 7);
    assert.equal(rec.plan[0].text, "Đọc Shopee");
    assert.equal(rec.notes[0], "OSTMARS 496.899đ – shopee.vn/x");
    assert.doesNotMatch(rec.answer, /sk-abcdefghijklmnopqrstuvwx/, "chuỗi giống key phải được che");
    assert.equal((await post({ vote: "maybe" })).status, 400);
    assert.equal((await post("không phải json")).status, 400);
    assert.equal((await post({ vote: "up" }, null)).status, 401);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
