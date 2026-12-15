// Chấm điểm câu trả lời từ SIMI cho Chrome (nút 👍 / 👎) – nguyên liệu để rà soát hằng tuần:
// việc nào bị chê nhiều thì xem kế hoạch, sổ ghi chép, câu trả lời để biết sai ở lớp nào (nhìn trang / lời dặn / công cụ / model).
// Lưu nối dòng JSON theo tháng: <FEEDBACK_DIR>/YYYY-MM.jsonl (mặc định ./data/feedback). Chuỗi giống key được che trước khi lưu.
import { appendFile, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { redactSecrets } from "./utils.mjs";

const feedbackDir = () => resolve(process.env.FEEDBACK_DIR || "./data/feedback");
const text = (value, max) => redactSecrets(String(value ?? "")).slice(0, max);
let writeQueue = Promise.resolve();

export function normalizeFeedback(body) {
  const fail = (message) => Object.assign(new Error(message), { statusCode: 400, type: "invalid_request_error" });
  if (!body || typeof body !== "object" || Array.isArray(body)) throw fail("Chấm điểm phải là JSON object.");
  const vote = String(body.vote || "");
  if (vote !== "up" && vote !== "down") throw fail('vote phải là "up" hoặc "down".');
  const steps = Number.isInteger(body.steps) && body.steps >= 0 ? Math.min(body.steps, 10_000) : null;
  return {
    vote,
    model: text(body.model, 80),
    steps,
    version: text(body.version, 20).replace(/[^\w.+-]/g, ""),
    ask: text(body.ask, 2_000),
    answer: text(body.answer, 8_000),
    comment: text(body.comment, 1_000),
    plan: (Array.isArray(body.plan) ? body.plan : []).slice(0, 20)
      .map((p) => ({ text: text(p && p.text, 200), done: Boolean(p && p.done) })),
    notes: (Array.isArray(body.notes) ? body.notes : []).slice(-120).map((n) => text(n, 1_200))
  };
}

// minimal = tài khoản ngoài công ty: chỉ lưu điểm + model + phiên bản, không lưu nội dung câu hỏi / câu trả lời
export function recordFeedback(principal, clientIdHash, fb, { minimal = false, now = new Date() } = {}) {
  const record = {
    at: now.toISOString(),
    userId: principal.userId || null,
    teamId: principal.team?.code || principal.teamId || null,
    clientIdHashPrefix: clientIdHash ? clientIdHash.slice(0, 12) : null,
    vote: fb.vote, model: fb.model, steps: fb.steps, version: fb.version, minimal,
    ...(minimal ? {} : { ask: fb.ask, answer: fb.answer, comment: fb.comment, plan: fb.plan, notes: fb.notes })
  };
  const file = join(feedbackDir(), `${now.toISOString().slice(0, 7)}.jsonl`);
  const run = writeQueue.then(async () => {
    await mkdir(feedbackDir(), { recursive: true });
    await appendFile(file, JSON.stringify(record) + "\n", { mode: 0o600 });
  });
  writeQueue = run.catch(() => {});
  return run.then(() => record);
}
