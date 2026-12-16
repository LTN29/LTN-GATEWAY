// Đợt 2.2: Ghi nhớ chọn lọc – chỉ chèn mục liên quan tới việc đang làm (≤ MEMORY_SELECT_CHARS), luôn giữ phần cốt lõi.
import test from "node:test";
import assert from "node:assert/strict";
import { selectMemory } from "../src/memory.mjs";

const entry = (key, text) => `<!-- ltn:key=${key} -->\n- ${text}`;
function memory() {
  const parts = ["# SALES", "## Quy tắc chung", entry("r1", "Báo giá luôn kèm VAT 8% và ghi rõ thời hạn 7 ngày.")];
  parts.push("## Khách hàng");
  for (let i = 0; i < 120; i++) parts.push(entry(`k${i}`, `Khách hàng số ${i} ở quận ${i % 12} thích mua nồi chiên loại ${i % 7}, liên hệ qua Zalo. ${"Ghi chú thêm. ".repeat(6)}`));
  parts.push(entry("dh", "Đơn hàng Minh Phát: giao 200 máy lọc nước Crenot ngày 20/12, chiết khấu 12%."));
  parts.push("## Ngữ cảnh gần đây", entry("recent", "Đang soạn báo giá máy lọc nước cho đại lý miền Trung."));
  return parts.join("\n");
}

test("chọn mục khớp yêu cầu + giữ quy tắc cốt lõi, nằm trong giới hạn", () => {
  const text = memory();
  assert.ok(text.length > 20000);
  const out = selectMemory(text, 8000, "Chiết khấu cho đơn Minh Phát máy lọc nước là bao nhiêu?");
  assert.ok(out.length <= 8000, `dài ${out.length}`);
  assert.match(out, /Minh Phát: giao 200 máy lọc nước Crenot/);
  assert.match(out, /Báo giá luôn kèm VAT 8%/, "quy tắc chung luôn giữ");
  assert.match(out, /## Khách hàng/, "giữ tiêu đề");
  assert.match(out, /Đã chọn \d+\/\d+ mục liên quan/);
});

test("trí nhớ ngắn giữ nguyên; không có câu hỏi thì cắt như cũ", () => {
  assert.equal(selectMemory("# A\n- ngắn", 8000, "gì đó"), "# A\n- ngắn");
  const out = selectMemory(memory(), 8000, "");
  assert.ok(out.length <= 8000);
});

test("cùng câu hỏi → cùng kết quả (ổn định cho bộ nhớ đệm)", () => {
  const q = "đơn Minh Phát";
  assert.equal(selectMemory(memory(), 8000, q), selectMemory(memory(), 8000, q));
});
