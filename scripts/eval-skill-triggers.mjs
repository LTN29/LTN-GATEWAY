#!/usr/bin/env node
// Thử câu kích hoạt của skill SIMI: với mỗi câu yêu cầu mẫu, hỏi model (qua Gateway) "dùng skill nào" chỉ dựa trên
// name + description – đúng cách Codex chọn skill – rồi so với skill mong đợi. Mỗi skill ≥ 3 câu + vài câu không cần skill.
//   LTN_TEAM_API_KEY=… node scripts/eval-skill-triggers.mjs [--dir vendor/9router-skills] [--model cc/claude-opus-5-5] [--json out.json]
// Key chỉ đọc từ biến môi trường, không in ra.
import { readFileSync, readdirSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const SAMPLES = [
  ["simi-tao-anh", "Đổi màu thân máy hút bụi trong ảnh này sang đỏ, giữ nguyên chữ"],
  ["simi-tao-anh", "vẽ giúp em ảnh góc học tập gọn gàng, ánh sáng ấm"],
  ["simi-tao-anh", "làm poster khai trương có chữ GIẢM 30%"],
  ["simi-tao-anh", "xoá chữ trên ảnh sản phẩm này giúp anh"],
  ["muse-tao-anh", "dùng Muse vẽ chú mèo phi hành gia"],
  ["muse-tao-anh", "Muse ơi sửa tiếp ảnh vừa rồi, đổi nền sang bãi biển"],
  ["muse-tao-anh", "tạo ảnh bằng Muse cho banner Tết"],
  ["simi-tao-video", "tạo video 5 giây cảnh pháo hoa trên sông Hàn"],
  ["simi-tao-video", "biến ảnh sản phẩm này thành clip xoay 360 độ"],
  ["simi-tao-video", "làm clip ngắn quảng cáo nồi chiên không dầu"],
  ["simi-chep-loi", "gỡ băng file hop-thang-12.m4a thành biên bản"],
  ["simi-chep-loi", "làm phụ đề cho video.mp4"],
  ["simi-chep-loi", "chép lời đoạn ghi âm phỏng vấn này"],
  ["simi-doc-van-ban", "đọc đoạn giới thiệu này thành file mp3 giọng nữ"],
  ["simi-doc-van-ban", "làm voice-over cho kịch bản quảng cáo 3 câu"],
  ["simi-doc-van-ban", "chuyển văn bản này thành giọng nói"],
  ["simi-doc-van-ban", "chuyển file Tong_hop_Ky_nang_ban_hang.docx thành MP3 giọng nữ, đọc nguyên văn toàn bộ"],
  ["simi-tim-kiem-web", "giá vàng SJC hôm nay bao nhiêu"],
  ["simi-tim-kiem-web", "tìm tin mới nhất về thuế thu nhập cá nhân"],
  ["simi-tim-kiem-web", "tìm trang tải chính thức Python 3.13"],
  ["simi-doc-trang-web", "đọc giúp bài https://vnexpress.net/kinh-te-abc.html rồi tóm tắt 5 ý"],
  ["simi-doc-trang-web", "tóm tắt tài liệu ở https://docs.python.org/3/tutorial/"],
  ["simi-doc-trang-web", "trích các bước cài đặt trong bài blog https://example.com/huong-dan-cai-dat"],
  ["simi-trinh-duyet", "đọc giá và số đã bán của link https://shopee.vn/may-hut-bui-i.123.456"],
  ["simi-trinh-duyet", "vào fanpage Facebook sửa tiêu đề bài đăng hôm qua"],
  ["simi-trinh-duyet", "mở file Excel trên SharePoint này đọc giúp anh https://uniq.sharepoint.com/:x:/r/ke-hoach.xlsx"],
  ["simi-doc-pdf", "tóm tắt file hop-dong.pdf, chú ý điều khoản thanh toán"],
  ["simi-doc-pdf", "file PDF này bao nhiêu trang, nói về gì"],
  ["simi-doc-pdf", "lấy bảng số liệu trang 5 trong bao-cao.pdf"],
  ["simi-tai-lieu", "tính tổng cột Doanh thu trong bao-cao.xlsx"],
  ["simi-tai-lieu", "soạn công văn xin nghỉ phép thành file Word"],
  ["simi-tai-lieu", "sửa lỗi chính tả trong hop-dong.docx, giữ nguyên định dạng"],
  ["simi-tai-lieu", "đổi tên sheet thành Dashboard tổng quan, làm dashboard có bộ lọc liên kết KPI, biểu đồ từ sheet GMV MAX"],
  ["simi-tai-lieu", "làm 5 slide PowerPoint báo cáo quý từ file Excel này"],
  ["simi-cai-dat", "máy báo thiếu module openpyxl, cài giúp em"],
  ["simi-cai-dat", "cài ffmpeg cho máy Windows"],
  ["simi-cai-dat", "lỗi 'node' is not recognized, setup giúp em"],
  ["simi-tro-chuyen", "hỏi thử Gemini xem nó viết slogan khác gì"],
  ["simi-tro-chuyen", "chạy prompt này qua API bằng model khác rồi so sánh"],
  ["simi-tro-chuyen", "lấy ý kiến thứ hai từ model GPT về kế hoạch này"],
  ["simi-vector", "xây RAG cho thư mục quy trình nội bộ"],
  ["simi-vector", "đánh chỉ mục vector 50 hợp đồng để tìm theo ý nghĩa"],
  ["simi-vector", "tạo embedding cho danh sách câu hỏi FAQ"],
  ["simi", "Simi có những năng lực gì?"],
  ["simi", "NINEROUTER_URL là gì, dùng SIMI Gateway thế nào"],
  ["simi", "liệt kê các skill Simi đang có"],
  ["updatesimi", "UPDATESIMI"],
  ["updatesimi", "cập nhật Simi giúp anh"],
  ["updatesimi", "skill báo cần Update/Repair, chạy cập nhật đi"],
  ["none", "dịch câu này sang tiếng Anh: Cảm ơn quý khách đã mua hàng"],
  ["none", "viết email cảm ơn khách hàng đã đặt hàng"],
  ["none", "giải thích công thức VLOOKUP trong Excel"]
];

export function readSkills(dir) {
  return readdirSync(dir).filter((name) => existsSync(join(dir, name, "SKILL.md"))).sort().map((name) => {
    const text = readFileSync(join(dir, name, "SKILL.md"), "utf8").replace(/\r\n/g, "\n");
    const desc = (text.match(/^description: (.+)$/m) || [])[1] || "";
    return { name, description: desc.trim() };
  });
}

export function askFor(skills, request) {
  return [
    "You are the skill router of a coding/office agent. Available skills (name: description):",
    ...skills.map((s) => `- ${s.name}: ${s.description}`),
    "",
    `User request: """${request}"""`,
    "Which ONE skill should the agent open for this request? If no skill is needed (the agent can just answer in chat), answer none.",
    "Reply with the skill name only."
  ].join("\n");
}

async function main() {
  const args = process.argv.slice(2);
  const opt = (name, dflt) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : dflt; };
  const dir = opt("dir", fileURLToPath(new URL("../vendor/9router-skills/", import.meta.url)));
  const model = opt("model", "cc/claude-opus-5-5");
  const base = (process.env.LTN_GATEWAY_BASE_URL || "https://ai.simi.vn/v1").replace(/\/+$/, "");
  const key = process.env.LTN_TEAM_API_KEY || "";
  if (!key) { console.error("Thiếu LTN_TEAM_API_KEY"); process.exit(2); }
  const skills = readSkills(dir);
  const names = new Set(skills.map((s) => s.name));
  const headers = { authorization: `Bearer ${key}`, "content-type": "application/json", ...(process.env.LTN_CLIENT_ID ? { "x-ltn-client-id": process.env.LTN_CLIENT_ID } : {}) };
  const results = [];
  let next = 0;
  const worker = async () => {
    while (next < SAMPLES.length) {
      const [want, request] = SAMPLES[next++];
      const t0 = Date.now();
      let got = "?";
      try {
        const r = await fetch(`${base}/chat/completions`, { method: "POST", headers, signal: AbortSignal.timeout(60_000), body: JSON.stringify({
          model, stream: false, reasoning_effort: "low", messages: [{ role: "user", content: askFor(skills, request) }]
        }) });
        const j = await r.json().catch(() => ({}));
        const text = String(j?.choices?.[0]?.message?.content || "").trim().toLowerCase();
        got = [...names].sort((a, b) => b.length - a.length).find((n) => new RegExp(`(^|[^\\w-])${n}([^\\w-]|$)`).test(text)) || (/\bnone\b/.test(text) ? "none" : `?${text.slice(0, 30)}`);
      } catch (error) { got = `?${error.message.slice(0, 30)}`; }
      results.push({ want, got, ok: want === got, request, ms: Date.now() - t0 });
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  const by = new Map();
  for (const r of results) { if (!by.has(r.want)) by.set(r.want, []); by.get(r.want).push(r); }
  console.log(`| skill | đúng | sai (chọn nhầm) |\n|---|---:|---|`);
  for (const [want, rows] of [...by].sort()) console.log(`| ${want} | ${rows.filter((r) => r.ok).length}/${rows.length} | ${rows.filter((r) => !r.ok).map((r) => `"${r.request.slice(0, 40)}" → ${r.got}`).join("; ")} |`);
  const ok = results.filter((r) => r.ok).length;
  console.log(`\nTổng: ${ok}/${results.length} đúng (model ${model})`);
  const out = opt("json", "");
  if (out) writeFileSync(out, JSON.stringify({ model, ok, total: results.length, results }, null, 2));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
