// Worker tạo bản xem trước / bản nhẹ cho kho ảnh (chạy ngoài luồng chính để không chặn Gateway).
import { parentPort } from "node:worker_threads";
import { makeVariants } from "./media-image.mjs";

parentPort.on("message", ({ job, bytes, options }) => {
  try {
    const result = makeVariants(Buffer.from(bytes), options);
    const pack = (v) => v && { bytes: v.bytes, type: v.type, width: v.width, height: v.height };
    parentPort.postMessage({ job, ok: true, preview: pack(result?.preview), light: pack(result?.light) });
  } catch (error) {
    parentPort.postMessage({ job, ok: false, error: String(error.message || error).slice(0, 200) });
  }
});
