// Bài thi Chat phần Gateway (test/chat-eval/gateway-eval.mjs): công cụ dùng được ngay trong lượt, mô tả công cụ gọn,
// giữ đường dẫn / link khi cắt lịch sử, tự thử lại lỗi tạm thời của upstream, nhớ lại bộ nhớ khi đổi chủ đề.
import test from "node:test";
import assert from "node:assert/strict";
import { runGatewayEval } from "./chat-eval/gateway-eval.mjs";

test("bài thi Chat – Gateway: mọi ca đạt", async () => {
  const rows = await runGatewayEval();
  const failed = rows.filter((r) => !r.pass).map((r) => `${r.id} ${r.title}: ${r.evidence}`);
  assert.deepEqual(failed, [], failed.join("\n"));
  assert.ok(rows.length >= 19);
});
