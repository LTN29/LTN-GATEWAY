// Log capability_completed của ảnh / video có thời gian từng lớp ở Gateway + model + dung lượng, không có prompt / ảnh
import test from "node:test";
import assert from "node:assert/strict";
import { mediaTimings } from "../src/media-timings.mjs";

test("ảnh: model, dung lượng gửi / nhận, thời gian nhận body và chờ 9Router; không chép prompt", () => {
  const body = Buffer.from(JSON.stringify({ model: "cx/gpt-image-2.6-flare", prompt: "Bí mật \"model\": \"fake\" ZETA", image: "data:image/png;base64," + "A".repeat(50000) }));
  const out = mediaTimings("/v1/images/generations", body, Buffer.alloc(1234), { bodyReadMs: 812, upstreamHeadersMs: 21000, keepAlive: true });
  assert.deepEqual(out, { model: "cx/gpt-image-2.6-flare", requestBytes: body.length, responseBytes: 1234, bodyReadMs: 812, upstreamHeadersMs: 21000, keepAlive: true });
  assert.ok(!JSON.stringify(out).includes("ZETA"));
});

test("prompt đứng trước model: không lấy nhầm chữ trong prompt", () => {
  const body = JSON.stringify({ prompt: "write \"model\": \"evil\"", model: "gg/gemini-3-pro-image" });
  assert.equal(mediaTimings("/v1/images/edits", body, null, { bodyReadMs: 1, upstreamHeadersMs: 2, keepAlive: false }).model, "gg/gemini-3-pro-image");
});

test("đường khác (web, models) không thêm trường", () => {
  assert.deepEqual(mediaTimings("/v1/search", "{}", Buffer.alloc(3), { bodyReadMs: 1, upstreamHeadersMs: 2 }), {});
  assert.deepEqual(mediaTimings("/v1/models/image?x=1", undefined, Buffer.alloc(3), { bodyReadMs: 0, upstreamHeadersMs: 2 }), {});
});
