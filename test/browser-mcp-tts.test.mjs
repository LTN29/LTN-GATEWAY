// Đọc văn bản thành giọng nói: text_to_speech đọc file (.txt / .docx) hoặc đoạn chữ, chọn giọng tiếng Việt trên Gateway,
// cắt theo câu, đọc song song nhưng ghép đúng thứ tự thành 1 file mp3; lỗi quyền / chưa bật giọng đọc thì báo rõ.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// khung MP3 hợp lệ: MPEG-2 Layer III, 48 kbps, 24 kHz, mono → 144 byte, 576 mẫu (0,024 giây) – giống giọng Edge
function mp3Frames(count, marker) {
  const frames = [];
  for (let i = 0; i < count; i += 1) {
    const frame = Buffer.alloc(144, 0);
    frame[0] = 0xff; frame[1] = 0xf3; frame[2] = 0x64; frame[3] = 0xc4;
    if (i === 0 && marker) Buffer.from(marker, "latin1").copy(frame, 8);
    frames.push(frame);
  }
  const id3 = Buffer.from([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0]); // thẻ ID3 rỗng ở đầu mỗi đoạn
  return Buffer.concat([id3, ...frames]);
}

async function start(handler, extraEnv = {}) {
  const seen = [];
  const gateway = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks);
    const body = String(req.headers["content-type"] || "").includes("json") && raw.length ? JSON.parse(raw) : null;
    const entry = { url: req.url, body }; seen.push(entry);
    const send = (status, payload) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(payload)); };
    const sendRaw = (status, bytes, type) => { res.writeHead(status, { "content-type": type }); res.end(bytes); };
    handler(entry, send, sendRaw);
  });
  await new Promise((resolve) => gateway.listen(0, "127.0.0.1", resolve));
  const home = mkdtempSync(join(tmpdir(), "simi-tts-"));
  writeFileSync(join(home, "config.toml"), `model = "cx/gpt-6.1-sol"\n`);
  const mcp = spawn(process.execPath, [join(import.meta.dirname, "..", "scripts", "browser-mcp.mjs")], {
    env: { ...process.env, CODEX_HOME: home, LTN_GATEWAY_BASE_URL: `http://127.0.0.1:${gateway.address().port}/v1`, LTN_TEAM_API_KEY: "k-tts", LTN_CLIENT_ID: "client-tts-1", TMPDIR: home, TEMP: home, TMP: home, PATH: "/nonexistent", ...extraEnv },
    stdio: ["pipe", "pipe", "inherit"]
  });
  let buf = ""; const waiting = new Map(); let seq = 0;
  mcp.stdout.on("data", (chunk) => {
    buf += chunk; let i;
    while ((i = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); try { const m = JSON.parse(line); waiting.get(m.id)?.(m.result); } catch {} }
  });
  const rpc = (method, params) => new Promise((resolve) => { const id = ++seq; waiting.set(id, resolve); mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"); });
  const call = async (name, args) => { const r = await rpc("tools/call", { name, arguments: args }); return JSON.parse(r.content.map((p) => p.text || "").join("\n")); };
  return { seen, home, call, rpc, stop: () => { mcp.kill(); gateway.close(); } };
}

const VOICES = { object: "list", data: [
  { id: "vi-VN-HoaiMyNeural", name: "HoaiMy", lang: "vi-VN", gender: "Female", model: "edge-tts/vi-VN-HoaiMyNeural" },
  { id: "vi-VN-NamMinhNeural", name: "NamMinh", lang: "vi-VN", gender: "Male", model: "edge-tts/vi-VN-NamMinhNeural" }
] };

// Gateway giả: đoạn nào cũng trả mp3 dài tương ứng số chữ (~16 ký tự / giây), đánh dấu vị trí đoạn trong bài để kiểm thứ tự ghép
function speechGateway(fullText, { delayFor = () => 0 } = {}) {
  return ({ url, body }, send) => {
    if (url === "/v1/models/tts") return send(200, { object: "list", data: [{ id: "openai/tts-1" }] });
    if (url.startsWith("/v1/audio/voices?provider=edge-tts")) return send(200, VOICES);
    if (url.startsWith("/v1/audio/voices")) return send(400, { error: { message: "provider must be one of …" } });
    if (url === "/v1/audio/speech?response_format=json") {
      const at = fullText ? fullText.indexOf(body.input.slice(0, 20)) : 0;
      const frames = Math.max(1, Math.round(body.input.length / 16 / 0.024));
      const audio = mp3Frames(frames, `MK${String(at).padStart(6, "0")}`).toString("base64");
      return setTimeout(() => send(200, { audio, format: "mp3" }), delayFor(body.input));
    }
    send(404, {});
  };
}

test("text_to_speech: đọc nguyên văn file .txt, giọng nữ tiếng Việt, cắt theo câu, ghép đúng thứ tự thành 1 mp3", async () => {
  const sentences = Array.from({ length: 24 }, (_, i) => `Câu thứ ${i + 1} nói về kỹ năng bán hàng, giá 3.5 triệu & quà tặng kèm theo.`);
  const source = sentences.join(" ") + "\n\nPhần kết\nCảm ơn bạn đã lắng nghe.";
  // đoạn sau trả nhanh hơn đoạn trước → kiểm tra ghép theo thứ tự bài, không theo thứ tự xong
  const t = await start(speechGateway("", { delayFor: (input) => (input.includes("Câu thứ 1 ") ? 300 : 20) }), { LTN_TTS_CHUNK_CHARS: "250" });
  try {
    const file = join(t.home, "ky-nang.txt"); writeFileSync(file, "\uFEFF" + source);
    const out = join(t.home, "outputs", "ky-nang.mp3");
    const r = await t.call("text_to_speech", { source_path: file, output_path: out });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.voice, "edge-tts/vi-VN-HoaiMyNeural", "giọng tiếng Việt nữ trước giọng đa ngôn ngữ");
    assert.equal(r.vietnamese_voice, true);
    const calls = t.seen.filter((s) => s.url === "/v1/audio/speech?response_format=json");
    assert.equal(calls.length, r.chunks);
    assert.ok(r.chunks >= 5, "văn bản dài được cắt thành nhiều đoạn");
    for (const c of calls) assert.ok(c.body.input.length <= 250, "mỗi đoạn không quá giới hạn");
    const spoken = calls.map((c) => c.body.input).join(" ");
    assert.match(spoken, /giá 3\.5 triệu và quà tặng/, "không cắt số thập phân, & đọc là 'và'");
    assert.match(spoken, /Phần kết\. Cảm ơn bạn đã lắng nghe\./, "tiêu đề không dấu câu được thêm dấu chấm để ngắt nghỉ");
    assert.doesNotMatch(spoken, /\uFEFF/);
    // mỗi câu nằm trọn trong 1 đoạn (không cắt giữa câu)
    for (const sentence of sentences) assert.ok(calls.some((c) => c.body.input.includes(sentence.replace("&", "và").replace(/\s+/g, " "))), sentence);
    const bytes = readFileSync(out);
    assert.equal(bytes.toString("latin1").split("ID3").length - 1, 0, "bỏ thẻ ID3 của từng đoạn (file chỉ còn khung âm thanh)");
    // thứ tự ghép: đoạn chứa "Câu thứ 1 " (trả chậm nhất) vẫn đứng đầu file
    const order = calls.map((c) => c.body.input);
    const firstChunk = order.find((input) => input.includes("Câu thứ 1 "));
    assert.ok(firstChunk.startsWith("Câu thứ 1 "));
    const expected = Math.round(spoken.length / 16);
    assert.ok(Math.abs(r.duration_seconds - expected) <= Math.max(2, expected * 0.1), `thời lượng ${r.duration_seconds}s ~ ${expected}s`);
    assert.match(r.reply, /phút/);
  } finally { t.stop(); }
});

test("text_to_speech: ghép đúng thứ tự dù đoạn sau xong trước", async () => {
  const text = Array.from({ length: 12 }, (_, i) => `Đoạn số ${String(i + 1).padStart(2, "0")} của bài đọc thử nghiệm này.`).join(" ");
  const t = await start(speechGateway(text, { delayFor: (input) => 400 - Math.min(380, text.indexOf(input.slice(0, 20)) / 2) }), { LTN_TTS_CHUNK_CHARS: "120" });
  try {
    const out = join(t.home, "outputs", "thu.mp3");
    const r = await t.call("text_to_speech", { text, output_path: out });
    assert.equal(r.ok, true, JSON.stringify(r));
    const markers = [...readFileSync(out).toString("latin1").matchAll(/MK(\d{6})/g)].map((m) => Number(m[1]));
    assert.equal(markers.length, r.chunks);
    assert.deepEqual(markers, [...markers].sort((a, b) => a - b), "các đoạn ghép theo thứ tự trong bài");
  } finally { t.stop(); }
});

test("text_to_speech: chọn giọng nam khi người dùng muốn; giọng chỉ định đích danh được dùng ngay", async () => {
  const t = await start(speechGateway(""));
  try {
    const r = await t.call("text_to_speech", { text: "Xin chào anh chị.", voice: "nam", output_path: join(t.home, "a.mp3") });
    assert.equal(r.voice, "edge-tts/vi-VN-NamMinhNeural");
    const r2 = await t.call("text_to_speech", { text: "Hello.", voice: "openai/tts-1", output_path: join(t.home, "b.mp3") });
    assert.equal(r2.voice, "openai/tts-1");
    assert.equal(r2.vietnamese_voice, false);
    assert.match(r2.reply, /chưa có giọng tiếng Việt/);
  } finally { t.stop(); }
});

test("text_to_speech: Gateway trả thẳng file mp3 (không JSON) vẫn lưu đúng", async () => {
  const t = await start(({ url }, send, sendRaw) => {
    if (url === "/v1/models/tts") return send(200, { data: [{ id: "edge-tts/vi-VN-HoaiMyNeural" }] });
    if (url.startsWith("/v1/audio/voices")) return send(404, { error: { message: "not found" } });
    if (url.startsWith("/v1/audio/speech")) return sendRaw(200, mp3Frames(100), "audio/mpeg");
    send(404, {});
  });
  try {
    const out = join(t.home, "raw.mp3");
    const r = await t.call("text_to_speech", { text: "Một câu ngắn.", output_path: out });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(readFileSync(out).length, mp3Frames(100).length - 10, "chỉ bỏ thẻ ID3");
    assert.equal(r.duration_seconds, 2);
  } finally { t.stop(); }
});

test("text_to_speech: chưa bật giọng đọc / bị từ chối thì báo rõ, không ghi file", async () => {
  const none = await start(({ url }, send) => {
    if (url === "/v1/models/tts") return send(200, { data: [] });
    if (url.startsWith("/v1/audio/voices")) return send(400, { error: { message: "provider not enabled" } });
    send(404, {});
  });
  try {
    const r = await none.call("text_to_speech", { text: "Xin chào.", output_path: join(none.home, "x.mp3") });
    assert.equal(r.ok, false);
    assert.match(r.error, /chưa có giọng đọc/);
    assert.match(r.advice, /quản trị/);
    assert.equal(existsSync(join(none.home, "x.mp3")), false);
  } finally { none.stop(); }
  const denied = await start(({ url }, send) => {
    if (url === "/v1/models/tts") return send(200, { data: [{ id: "edge-tts/vi-VN-HoaiMyNeural" }, { id: "openai/tts-1" }] });
    if (url.startsWith("/v1/audio/voices")) return send(404, {});
    if (url.startsWith("/v1/audio/speech")) return send(403, { error: { message: "Provider account requires verification" } });
    send(404, {});
  });
  try {
    const r = await denied.call("text_to_speech", { text: "Xin chào.", output_path: join(denied.home, "y.mp3") });
    assert.equal(r.ok, false);
    assert.equal(r.status, 403);
    assert.match(r.error, /requires verification/);
    assert.equal(existsSync(join(denied.home, "y.mp3")), false);
  } finally { denied.stop(); }
});

test("text_to_speech: đọc file Word (.docx) – thân bài và bảng, bỏ đầu / chân trang; không có output_path thì lưu cạnh file gốc", async (t) => {
  // Windows thường chỉ có lệnh "python", macOS / Linux có "python3"
  const py = ["python3", "python"].find((c) => spawnSync(c, ["-c", "import docx, openpyxl, pypdf"], { encoding: "utf8" }).status === 0);
  if (!py) { t.skip("Thiếu thư viện Python tài liệu."); return; }
  const g = await start(speechGateway(""), { LTN_PYTHON_PATH: spawnSync(py, ["-c", "import sys; print(sys.executable)"], { encoding: "utf8" }).stdout.trim(), LTN_DOCUMENT_TOOL_PATH: join(import.meta.dirname, "..", "scripts", "document-tool.py") });
  try {
    const docx = join(g.home, "Tong_hop_Ky_nang.docx");
    const made = spawnSync(py, ["-c", `
import sys
from docx import Document
d = Document()
d.sections[0].header.paragraphs[0].text = "Đầu trang không đọc"
d.add_heading("Kỹ năng bán hàng", 1)
d.add_paragraph("Bước một là lắng nghe khách hàng.")
d.add_paragraph("Bước hai là đặt câu hỏi đúng.")
t = d.add_table(rows=1, cols=2); t.cell(0, 0).text = "Ô bảng một"; t.cell(0, 1).text = "Ô bảng hai"
d.save(sys.argv[1])
`, docx], { encoding: "utf8" });
    assert.equal(made.status, 0, made.stderr);
    const r = await g.call("text_to_speech", { source_path: docx });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.path, join(g.home, "Tong_hop_Ky_nang.mp3"));
    assert.ok(existsSync(r.path));
    const spoken = g.seen.filter((s) => s.url.startsWith("/v1/audio/speech")).map((s) => s.body.input).join(" ");
    assert.match(spoken, /Kỹ năng bán hàng\. Bước một là lắng nghe khách hàng\. Bước hai là đặt câu hỏi đúng\./);
    assert.match(spoken, /Ô bảng một\. Ô bảng hai\./);
    assert.doesNotMatch(spoken, /Đầu trang/);
    // chạy lần 2: không ghi đè file cũ
    const r2 = await g.call("text_to_speech", { source_path: docx });
    assert.equal(r2.path, join(g.home, "Tong_hop_Ky_nang-2.mp3"));
  } finally { g.stop(); }
});
