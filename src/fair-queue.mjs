// Hàng đợi công bằng cho việc nặng (Đợt 3, 12/2026): mỗi người dùng chỉ chạy tối đa GATEWAY_HEAVY_PER_USER request nặng
// cùng lúc tới 9Router (mặc định 4; request nặng = body > GATEWAY_HEAVY_BYTES, mặc định 1 MB – đoạn dài nhiều bước, ảnh).
// Request vượt mức thì chờ lượt của CHÍNH người đó; câu chào / câu hỏi ngắn (nhẹ) và request của người khác không bao giờ
// phải chờ. Chỉ giữ chỗ tới lúc 9Router bắt đầu trả lời (không giữ suốt lúc stream) để không làm chậm việc đang chạy.
const limit = () => Math.max(1, Number(process.env.GATEWAY_HEAVY_PER_USER || 4));
export const heavyBytes = () => Math.max(100_000, Number(process.env.GATEWAY_HEAVY_BYTES || 1_000_000));

const lanes = new Map(); // người dùng → { active, waiting: [] }

export function acquireHeavy(owner) {
  if (!owner) return Promise.resolve(() => {});
  let lane = lanes.get(owner);
  if (!lane) { lane = { active: 0, waiting: [] }; lanes.set(owner, lane); }
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    lane.active -= 1;
    const next = lane.waiting.shift();
    if (next) { lane.active += 1; next(); }
    else if (lane.active === 0) lanes.delete(owner);
  };
  if (lane.active < limit()) { lane.active += 1; return Promise.resolve(release); }
  return new Promise((resolve) => lane.waiting.push(() => resolve(release)));
}

export function heavyStats(owner) {
  const lane = lanes.get(owner);
  return lane ? { active: lane.active, waiting: lane.waiting.length } : { active: 0, waiting: 0 };
}
