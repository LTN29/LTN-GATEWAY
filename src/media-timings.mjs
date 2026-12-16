// Ảnh / video: thời gian từng lớp ở Gateway (nhận ảnh gốc từ máy người dùng, chờ 9Router trả lời) + model + dung lượng –
// không ghi prompt hay ảnh. Đọc model từ đầu body (trường model đứng đầu), không parse cả body vài MB.
export function mediaTimings(upstreamPath, body, captured, { bodyReadMs, upstreamHeadersMs, keepAlive }) {
  if (!/^\/v1\/(images|videos)\//.test(String(upstreamPath).split("?")[0])) return {};
  const head = body ? (Buffer.isBuffer(body) ? body.subarray(0, 4000).toString("utf8") : String(body).slice(0, 4000)) : "";
  const model = (head.match(/"model"\s*:\s*"([^"\\]{1,160})"/) || [])[1] || "";
  return {
    ...(model ? { model } : {}),
    requestBytes: body ? (Buffer.isBuffer(body) ? body.length : Buffer.byteLength(String(body))) : 0,
    responseBytes: captured ? captured.length : 0,
    bodyReadMs,
    upstreamHeadersMs,
    keepAlive: !!keepAlive
  };
}
