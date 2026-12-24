// Mọi skill SIMI phát cho máy người dùng có đủ: câu "dùng khi" trong description (để chọn đúng skill), phần Xong khi,
// Tự kiểm tra, Ví dụ; SKILL.md gọn (phần dài, ít dùng → references/ đọc khi cần) và file references được nhắc tới đều có thật.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";

const root = new URL("../vendor/9router-skills/", import.meta.url);
const names = readdirSync(root).filter((name) => existsSync(new URL(`${name}/SKILL.md`, root))).sort();

test("đủ 15 skill SIMI", () => {
  assert.deepEqual(names, ["muse-tao-anh", "simi", "simi-cai-dat", "simi-chep-loi", "simi-doc-pdf", "simi-doc-trang-web", "simi-doc-van-ban",
    "simi-tai-lieu", "simi-tao-anh", "simi-tao-video", "simi-tim-kiem-web", "simi-trinh-duyet", "simi-tro-chuyen", "simi-vector", "updatesimi"]);
});

for (const name of names) {
  test(`skill ${name}: câu kích hoạt, các bước, xong khi, tự kiểm tra, ví dụ`, () => {
    const text = readFileSync(new URL(`${name}/SKILL.md`, root), "utf8").replace(/\r\n/g, "\n");
    const front = text.match(/^---\nname: ([\w-]+)\ndescription: (.+)\n---\n/);
    assert.ok(front, "frontmatter name + description");
    assert.equal(front[1], name);
    assert.ok(front[2].length >= 60 && front[2].length <= 1024, "description 60–1024 ký tự");
    assert.match(front[2], /dùng\s+(khi|trước tiên|cho)/i, "description nói rõ khi nào dùng");
    for (const heading of ["## Xong khi", "## Tự kiểm tra", "## Ví dụ"]) assert.ok(text.includes(`\n${heading}\n`), heading);
    const examples = text.slice(text.indexOf("\n## Ví dụ\n")).split(/\n## /)[1];
    assert.ok((examples.match(/^\d+\. /gm) || []).length >= 2, "ít nhất 2 ví dụ");
    assert.ok(Buffer.byteLength(text) <= 20_000, `SKILL.md ${Buffer.byteLength(text)} byte – phần dài chuyển sang references/`);
    for (const ref of text.matchAll(/`(references\/[\w.-]+\.md)`/g)) assert.ok(existsSync(new URL(`${name}/${ref[1]}`, root)), ref[1]);
    assert.doesNotMatch(text, /\bsk-[A-Za-z0-9_-]{16,}/, "không có key");
  });
}

// skill dùng hằng ngày trong Chat: có mục lỗi thường gặp + đường dự phòng; skill dễ chọn nhầm nói rõ khi nào KHÔNG dùng
test("skill cơ bản có mục Lỗi (đường dự phòng); skill chồng lấn phân vai rõ trong description", () => {
  const basic = ["simi-doc-trang-web", "simi-tim-kiem-web", "simi-trinh-duyet", "simi-tao-anh", "muse-tao-anh", "simi-tai-lieu", "simi-doc-van-ban", "simi-doc-pdf"];
  for (const name of basic) {
    const text = readFileSync(new URL(`${name}/SKILL.md`, root), "utf8").replace(/\r\n/g, "\n");
    assert.match(text, /\n## Lỗi/, `${name}: thiếu mục Lỗi`);
  }
  const desc = (name) => readFileSync(new URL(`${name}/SKILL.md`, root), "utf8").match(/^description: (.+)$/m)[1];
  assert.match(desc("simi-tim-kiem-web"), /Không dùng khi đã có link/);
  assert.match(desc("simi-doc-trang-web"), /KHÔNG dùng cho Shopee/);
  assert.match(desc("simi-doc-van-ban"), /KHÔNG dùng để tóm tắt \/ trả lời câu hỏi về nội dung file/);
  assert.match(desc("simi-doc-van-ban"), /text_to_speech/);
  assert.match(desc("simi-doc-pdf"), /simi-tai-lieu/);
  assert.match(desc("muse-tao-anh"), /CHỈ dùng khi/);
  assert.match(readFileSync(new URL("simi-trinh-duyet/SKILL.md", root), "utf8"), /simi_enable_tools/);
});

test("simi-tao-anh gọn: khối lệnh dự phòng nằm ở references, phần chính dùng công cụ image_generate mới", () => {
  const skill = readFileSync(new URL("simi-tao-anh/SKILL.md", root), "utf8");
  const ref = readFileSync(new URL("simi-tao-anh/references/khoi-lenh.md", root), "utf8");
  assert.ok(Buffer.byteLength(skill) < 11_000, `SKILL.md ${Buffer.byteLength(skill)} byte`);
  assert.ok(statSync(new URL("simi-tao-anh/references/khoi-lenh.md", root)).size > 9_000);
  assert.match(ref, /```powershell/);
  assert.match(ref, /ltn-codex-token/);
  assert.doesNotMatch(skill, /```powershell/, "không còn khối lệnh dài trong SKILL.md");
  for (const word of ["task", "keep_text", "tier", "variants", "check"]) assert.match(skill, new RegExp(`\`${word}`), word);
  assert.match(skill, /Không mở lại ảnh để xem/i);
});

test("bộ câu thử kích hoạt: mỗi skill ≥ 3 câu mẫu + câu không cần skill; lời hỏi chứa đủ skill", async () => {
  const { SAMPLES, readSkills, askFor } = await import("../scripts/eval-skill-triggers.mjs");
  for (const name of names) assert.ok(SAMPLES.filter(([want]) => want === name).length >= 3, name);
  assert.ok(SAMPLES.filter(([want]) => want === "none").length >= 3);
  const skills = readSkills(new URL("../vendor/9router-skills/", import.meta.url).pathname);
  assert.equal(skills.length, names.length);
  const ask = askFor(skills, "vẽ ảnh");
  for (const name of names) assert.match(ask, new RegExp(`^- ${name}: `, "m"));
});
