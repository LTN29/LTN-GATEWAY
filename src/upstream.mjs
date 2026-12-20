import { config } from "./config.mjs";

// Thử lại có giới hạn khi 9Router lỗi tạm thời TRƯỚC KHI có dữ liệu trả về (12/2026):
//  - 502 / 503, mất kết nối / bị đóng kết nối, 429 có Retry-After ngắn (≤ 5 giây) → chờ ngắn rồi gửi lại đúng request đó
//    (cùng model người dùng chọn, không đổi Combo). Gọi model chưa có tác dụng phụ nào nên gửi lại an toàn.
//  - KHÔNG thử lại: lỗi do yêu cầu (4xx khác), 500 / 504, Gateway tự hết giờ chờ (đã chờ rất lâu), người dùng bấm Dừng,
//    và mọi lỗi sau khi stream đã bắt đầu (lúc đó Gateway đã chuyển dữ liệu cho client – client tự xử lý).
//  - GATEWAY_UPSTREAM_RETRIES (mặc định 2, 0 = tắt), GATEWAY_UPSTREAM_RETRY_MS (mặc định 400: chờ 400 ms rồi 800 ms).
const RETRY_STATUS = new Set([502, 503]);
const NETWORK_CODES = new Set(["ECONNRESET", "ECONNREFUSED", "EPIPE", "ETIMEDOUT", "EAI_AGAIN", "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_CLOSED"]);
const MAX_RETRY_AFTER_MS = 5000;

const num = (name, fallback) => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
};
export const upstreamRetryConfig = () => ({ retries: Math.min(5, num("GATEWAY_UPSTREAM_RETRIES", 2)), baseMs: num("GATEWAY_UPSTREAM_RETRY_MS", 400) });

export function isNetworkError(error) {
  if (!error || error.code === "UPSTREAM_TIMEOUT") return false;
  const code = error.code || error.cause?.code;
  if (code && NETWORK_CODES.has(code)) return true;
  return error.name === "TypeError" && /fetch failed|terminated|other side closed|socket/i.test(`${error.message} ${error.cause?.message || ""}`);
}

function retryAfterMs(value) {
  if (value === null || value === undefined || value === "") return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : null;
}

const wait = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) { reject(signal.reason || new Error("aborted")); return; }
  const timer = setTimeout(() => { signal?.removeEventListener?.("abort", onAbort); resolve(); }, ms);
  const onAbort = () => { clearTimeout(timer); reject(signal.reason || new Error("aborted")); };
  signal?.addEventListener?.("abort", onAbort, { once: true });
});

async function fetchOnce(path, { method, rawKey, body, accept, contentType, extraHeaders, requestId, signal }) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), config.upstreamTimeoutMs);
  const combinedSignal = signal
    ? AbortSignal.any([controller.signal, signal])
    : controller.signal;

  try {
    return await fetch(`${config.upstreamBaseUrl}${path}`, {
      method,
      headers: {
        ...extraHeaders,
        authorization: `Bearer ${rawKey}`,
        ...(contentType ? { "content-type": contentType } : {}),
        accept,
        "x-request-id": requestId
      },
      body,
      signal: combinedSignal,
      redirect: "manual"
    });
  } catch (error) {
    if (controller.signal.aborted && !signal?.aborted) {
      const timeoutError = new Error("9Router khong phan hoi trong thoi gian cho phep.");
      timeoutError.statusCode = 504;
      timeoutError.code = "UPSTREAM_TIMEOUT";
      throw timeoutError;
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

export async function upstreamFetch(path, {
  method = "GET",
  rawKey,
  body,
  accept = "*/*",
  contentType = "application/json",
  extraHeaders = {},
  requestId,
  signal,
  retry = false,
  onRetry = null
} = {}) {
  const opts = { method, rawKey, body, accept, contentType, extraHeaders, requestId, signal };
  const { retries, baseMs } = upstreamRetryConfig();
  const attempts = retry && typeof body !== "object" ? retries + 1 : 1; // body dạng stream không gửi lại được
  for (let attempt = 1; ; attempt += 1) {
    let response = null; let failure = null;
    try { response = await fetchOnce(path, opts); } catch (error) { failure = error; }
    const last = attempt >= attempts || signal?.aborted;
    let delay = baseMs * 2 ** (attempt - 1);
    if (failure) {
      if (last || !isNetworkError(failure)) throw failure;
    } else {
      if (last) return response;
      if (response.status === 429) {
        const ms = retryAfterMs(response.headers.get("retry-after"));
        if (ms === null || ms > MAX_RETRY_AFTER_MS) return response;
        delay = Math.max(ms, baseMs);
      } else if (!RETRY_STATUS.has(response.status)) {
        return response;
      }
      try { await response.body?.cancel(); } catch { /* bỏ qua */ }
    }
    try { onRetry?.({ attempt, status: response?.status ?? null, error: failure ? (failure.cause?.code || failure.code || failure.message) : null, waitMs: delay }); } catch { /* log phụ */ }
    await wait(delay, signal);
  }
}
