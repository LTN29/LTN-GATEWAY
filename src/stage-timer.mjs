import { performance } from "node:perf_hooks";
import { jsonLog } from "./utils.mjs";

// Mốc thời gian từng khâu của 1 request trong Gateway (đọc body, Ghi nhớ, cắt payload, Combo, …) để biết chậm nằm ở đâu.
// - stages(): số mili giây của từng khâu, ghi kèm dòng log hoàn thành.
// - Request đứng quá lâu ở một khâu (mặc định 15 giây) → ghi "request_slow_stage" kèm tên khâu, mỗi 15 giây 1 lần.
// - Người dùng đóng kết nối trước khi Gateway gọi model → ghi "request_client_closed" kèm khâu đang dở.
// Chỉ ghi tên khâu, số mili giây, số byte – không ghi nội dung tin nhắn hay key.
const round = (ms) => Math.round(ms * 10) / 10;

export function createStageTimer({ requestId, kind, req = null, res = null, startedAt = null, watchMs = Number(process.env.GATEWAY_SLOW_STAGE_MS || 15000) }) {
  const t0 = performance.now();
  const stages = {};
  let current = "start";
  let since = t0;
  let finished = false;
  let bodyBytes = 0;
  const info = () => ({
    requestId, kind, stage: current,
    stageMs: Math.round(performance.now() - since),
    elapsedMs: Math.round(performance.now() - t0),
    bodyBytes,
    ...(Number.isFinite(startedAt) ? { sinceAcceptMs: Math.round(performance.now() - startedAt) } : {})
  });
  // báo khi 1 khâu đứng quá watchMs, 4× và 20× (vd 15 giây, 1 phút, 5 phút) – mỗi khâu tối đa 3 lần; khâu "stream"
  // (model đang trả chữ, có thể vài phút là bình thường) không báo, tránh log dồn dập
  const marks = [1, 4, 20];
  let warned = 0; let warnedStage = "";
  const watch = watchMs > 0 ? setInterval(() => {
    if (finished || current === "stream") return;
    if (warnedStage !== current) { warnedStage = current; warned = 0; }
    if (warned < marks.length && performance.now() - since >= marks[warned] * watchMs) { warned += 1; jsonLog("request_slow_stage", info()); }
  }, Math.max(20, Math.floor(watchMs / 2))) : null;
  if (watch?.unref) watch.unref();
  const onClose = () => { if (!finished && res && !res.writableFinished) jsonLog("request_client_closed", info()); };
  if (res) res.once("close", onClose);

  const enter = (name) => {
    const now = performance.now();
    stages[current] = round((stages[current] || 0) + now - since);
    current = name;
    since = now;
  };

  return {
    get stage() { return current; },
    set bodyBytes(n) { bodyBytes = n; },
    get bodyBytes() { return bodyBytes; },
    enter,
    // chạy 1 khâu (đồng bộ hoặc bất đồng bộ) và cộng thời gian vào khâu đó
    async run(name, fn) { enter(name); try { return await fn(); } finally { enter("gateway"); } },
    runSync(name, fn) { enter(name); try { return fn(); } finally { enter("gateway"); } },
    // bảng mili giây các khâu đã xong (không dừng theo dõi – vd lúc bắt đầu gọi model, vẫn theo dõi tiếp lúc chờ model)
    snapshot() {
      const out = {};
      for (const [k, v] of Object.entries(stages)) if (k !== "start" && k !== "done" && v > 0) out[k] = v;
      return out;
    },
    // dừng theo dõi (đã xong hoặc đã trả lời lỗi); trả về bảng mili giây từng khâu
    finish() {
      if (!finished) { enter("done"); finished = true; if (watch) clearInterval(watch); if (res) res.off("close", onClose); }
      const out = {};
      for (const [k, v] of Object.entries(stages)) if (k !== "start" && k !== "done" && v > 0) out[k] = v;
      return out;
    },
    totalMs() { return Math.round(performance.now() - t0); }
  };
}
