// image_generate + kho ảnh Gateway: kết quả là ID + link (không base64, không file trong outputs), tự kiểm tra lấy bản
// xem trước từ Gateway, nhiều phương án không chờ nhau / không ghi đè, Gateway lưu lỗi → tự lưu tại máy, sửa tiếp bằng ID.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

function pngOf(width, height, fill = 9) {
  const head = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head, 0);
  head.writeUInt32BE(13, 8); head.write("IHDR", 12, "latin1"); head.writeUInt32BE(width, 16); head.writeUInt32BE(height, 20);
  return Buffer.concat([head, Buffer.alloc(4000, fill)]);
}
const sha = (b) => createHash("sha256").update(b).digest("hex");
const OK_CHECK = { text_ok: true, text_issues: [], layout_ok: true, change_ok: true, notes: "Đạt." };

let mediaSeq = 0;
function mediaInfo(bytes) {
  const id = `M${String(++mediaSeq).padStart(23, "x")}`;
  const exp = Math.floor(Date.now() / 1000) + 600;
  const link = (v) => `/v1/media/i/${id}/${v}?e=${exp}&s=${"S".repeat(43)}`;
  return { object: "simi.media", id, type: "image/png", width: 1024, height: 1024, bytes: bytes.length, sha256: sha(bytes),
    preview: { type: "image/jpeg", width: 768, height: 768, bytes: 700 }, light: { type: "image/jpeg", width: 1024, height: 1024, bytes: 1500 },
    links: { original: link("original"), preview: link("preview"), light: link("light") }, links_expire_at: new Date(exp * 1000).toISOString() };
}

async function start(handler, chatModel, extraEnv = {}) {
  const seen = [];
  const gateway = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks);
    const json = /json/.test(req.headers["content-type"] || "") && raw.length ? JSON.parse(raw) : null;
    const entry = { url: req.url, method: req.method, headers: req.headers, body: json, raw, at: Date.now() }; seen.push(entry);
    const send = (status, payload, type = "application/json") => { res.writeHead(status, { "content-type": type }); res.end(Buffer.isBuffer(payload) ? payload : JSON.stringify(payload)); };
    handler(entry, send);
  });
  await new Promise((r) => gateway.listen(0, "127.0.0.1", r));
  const home = mkdtempSync(join(tmpdir(), "simi-media-link-"));
  writeFileSync(join(home, "config.toml"), `model = "${chatModel}"\n`);
  const mcp = spawn(process.execPath, [join(import.meta.dirname, "..", "scripts", "browser-mcp.mjs")], {
    env: { ...process.env, CODEX_HOME: home, LTN_GATEWAY_BASE_URL: `http://127.0.0.1:${gateway.address().port}/v1`, LTN_TEAM_API_KEY: "k-media-secret", LTN_CLIENT_ID: "client-media", TMPDIR: home, TEMP: home, TMP: home, LTN_IMAGE_SELF_CHECK: "0", ...extraEnv },
    stdio: ["pipe", "pipe", "inherit"]
  });
  let buf = ""; const waiting = new Map(); let seq = 0; const notes = [];
  mcp.stdout.on("data", (chunk) => {
    buf += chunk; let i;
    while ((i = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); try { const m = JSON.parse(line); if (m.id !== undefined) waiting.get(m.id)?.(m.result); else notes.push({ ...m, at: Date.now() }); } catch {} }
  });
  const call = (args, meta) => new Promise((r) => { const id = ++seq; waiting.set(id, r); mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "image_generate", arguments: args, ...(meta ? { _meta: meta } : {}) } }) + "\n"); });
  const text = (r) => r.content.map((p) => p.text || "").join("\n");
  const live = () => { try { return readFileSync(join(home, "logs", "simi-image-live.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
  return { seen, home, call, text, live, notes, port: gateway.address().port, stop: () => { mcp.kill(); gateway.close(); } };
}
const gens = (t) => t.seen.filter((s) => s.url === "/v1/images/generations");
const dirKey = (dir) => createHash("sha1").update((process.platform === "win32" ? resolve(dir).toLowerCase() : resolve(dir)).replace(/[\\/]+$/, "")).digest("hex").slice(0, 16);

test("ảnh lưu trên Gateway: kết quả chỉ là metadata nhỏ (ID, link xem trước / bản gốc / bản nhẹ, kích thước, dung lượng), không base64, không file trong outputs", async () => {
  const bytes = pngOf(1024, 1024);
  const t = await start(({ url, headers }, send) => {
    if (url === "/v1/models/image") return send(200, { data: [{ id: "cx/gpt-image-2" }] });
    if (url === "/v1/images/generations") {
      if (headers["x-ltn-media-store"] !== "1") return send(200, { data: [{ b64_json: bytes.toString("base64") }] });
      return send(200, { created: 1, data: [{}], simi_media: [{ index: 0, ...mediaInfo(bytes) }], simi_media_ms: 420 });
    }
    send(404, {});
  }, "cx/gpt-6.1-sol");
  try {
    const out = join(t.home, "chat-a", "outputs", "banner.png");
    const raw = t.text(await t.call({ prompt: "A tet banner", output_path: out }));
    const r = JSON.parse(raw);
    assert.equal(r.ok, true, raw);
    assert.equal(r.storage, "gateway");
    assert.match(r.id, /^M/);
    assert.equal(r.preview_url, `http://127.0.0.1:${t.port}/v1/media/i/${r.id}/preview?` + r.preview_url.split("?")[1]);
    assert.match(r.original_url, /\/v1\/media\/i\/.+\/original\?e=\d+&s=/);
    assert.match(r.light_url, /\/light\?/);
    assert.deepEqual([r.width, r.height, r.bytes, r.preview_bytes, r.light_bytes], [1024, 1024, bytes.length, 700, 1500]);
    assert.equal(r.sha256, sha(bytes));
    assert.equal(r.path, undefined, "không có đường dẫn file");
    assert.equal(r.show, `![](${r.preview_url})`);
    assert.match(r.reply, /không chép link tải/);
    assert.match(r.reply, /chỉ khi người dùng hỏi xin link/);
    assert.match(r.reply, /source_media_id/);
    assert.equal(r.timings.store_ms, 420, "thời gian lưu kho do Gateway báo");
    assert.ok(raw.length < 2500, `metadata kết quả ${raw.length} byte`);
    assert.ok(!/base64|iVBOR|k-media-secret/.test(raw), "không base64, không key");
    assert.equal(existsSync(dirname(out)), false, "thư mục outputs không có gì mới");
    assert.equal(gens(t)[0].headers["x-ltn-media-store"], "1");
    const live = t.live();
    assert.equal(live.length, 1);
    assert.equal(live[0].id, r.id);
    assert.ok(live[0].dirs.includes(dirKey(join(t.home, "chat-a"))), "sổ ghi mã thư mục đoạn chat (băm, không ghi đường dẫn)");
    assert.ok(!JSON.stringify(live).includes(t.home), "sổ không chứa đường dẫn");
    const log = readFileSync(join(t.home, "logs", "simi-image.jsonl"), "utf8");
    assert.match(log, /"storage":"gateway"/);
  } finally { t.stop(); }
});

test("nhiều phương án song song: mỗi phương án 1 ID riêng, phương án xong trước được ghi sổ ngay (không chờ phương án chậm), không ghi đè", async () => {
  const delays = [900, 150, 500]; let n = 0;
  const t = await start(({ url }, send) => {
    if (url === "/v1/models/image") return send(200, { data: [{ id: "cx/gpt-image-2" }] });
    if (url === "/v1/images/generations") { const bytes = pngOf(1024, 1024, 10 + n); const delay = delays[n++ % 3]; return setTimeout(() => send(200, { data: [{}], simi_media: [mediaInfo(bytes)] }), delay); }
    send(404, {});
  }, "cx/gpt-6.1-sol");
  try {
    const t0 = Date.now();
    const r = JSON.parse(t.text(await t.call({ prompt: "Poster", variants: 3, output_path: join(t.home, "c", "outputs", "p.png") })));
    const total = Date.now() - t0;
    assert.equal(r.ok, true);
    assert.equal(r.variants.length, 3);
    assert.equal(new Set(r.variants.map((v) => v.id)).size, 3, "3 ID khác nhau");
    assert.equal(new Set(r.variants.map((v) => v.preview_url)).size, 3);
    const live = t.live();
    assert.equal(live.length, 3);
    assert.equal(new Set(live.map((l) => l.call)).size, 1, "cùng 1 lần gọi công cụ");
    assert.deepEqual(live.map((l) => l.index).sort(), [0, 1, 2]);
    const firstAt = Date.parse(live[0].at) - t0;
    assert.ok(firstAt < total - 400, `phương án đầu ghi sổ ở ${firstAt} ms, trước khi công cụ trả kết quả (${total} ms)`);
  } finally { t.stop(); }
});

test("tự kiểm tra lấy bản xem trước từ Gateway (có key), không tải bản gốc", async () => {
  const bytes = pngOf(1024, 1024); const preview = Buffer.from("JPEGPREVIEWBYTES".repeat(10)); let info;
  const t = await start(({ url, headers, body }, send) => {
    if (url === "/v1/models/image") return send(200, { data: [{ id: "cx/gpt-image-2" }] });
    if (url === "/v1/images/generations") { info = mediaInfo(bytes); return send(200, { data: [{}], simi_media: [info] }); }
    if (info && url === `/v1/media/images/${info.id}/preview`) {
      assert.equal(headers.authorization, "Bearer k-media-secret");
      return send(200, preview, "image/jpeg");
    }
    if (url === "/v1/chat/completions") {
      const img = body.messages[0].content.find((p) => p.type === "image_url").image_url.url;
      assert.equal(img, `data:image/jpeg;base64,${preview.toString("base64")}`);
      return send(200, { choices: [{ message: { content: JSON.stringify(OK_CHECK) } }] });
    }
    send(404, {});
  }, "cx/gpt-6.1-sol", { LTN_IMAGE_SELF_CHECK: "1" });
  try {
    const r = JSON.parse(t.text(await t.call({ prompt: "Banner \"GIẢM 30%\"", keep_text: ["GIẢM 30%"], output_path: join(t.home, "o", "b.png") })));
    assert.equal(r.check.ok, true);
    assert.ok(!t.seen.some((s) => /\/original$/.test(s.url)), "không tải bản gốc về máy");
    assert.equal(typeof r.timings.check_ms, "number");
  } finally { t.stop(); }
});

test("ảnh từ đường model chat tự vẽ: tải lên kho; Gateway lưu lỗi → lưu tại máy, báo lý do, log không có prompt / key; Gateway bản cũ → lưu tại máy như trước", async () => {
  const bytes = pngOf(800, 600); let uploaded = null;
  const ok = await start(({ url, method, raw }, send) => {
    if (url === "/v1/models/image") return send(200, { data: [{ id: "gg/gemini-3-pro-image" }] });
    if (url === "/v1/responses") return send(200, { output: [{ type: "image_generation_call", result: bytes.toString("base64") }] });
    if (url === "/v1/media/images" && method === "POST") { uploaded = raw; return send(201, mediaInfo(raw)); }
    send(404, {});
  }, "cx/gpt-6.1-sol");
  try {
    const r = JSON.parse(ok.text(await ok.call({ prompt: "cat", output_path: join(ok.home, "o", "cat.png") })));
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.match(r.model, /model chat tự tạo ảnh/);
    assert.equal(r.storage, "gateway");
    assert.equal(sha(uploaded), sha(bytes), "tải lên đúng bản gốc");
    assert.equal(ok.seen.find((s) => s.url === "/v1/media/images").headers["content-type"], "image/png");
    assert.equal(existsSync(join(ok.home, "o")), false);
  } finally { ok.stop(); }

  const bad = await start(({ url }, send) => {
    if (url === "/v1/models/image") return send(200, { data: [{ id: "cx/gpt-image-2" }] });
    if (url === "/v1/images/generations") return send(200, { data: [{ b64_json: bytes.toString("base64") }], simi_media_error: "ENOSPC: hết dung lượng đĩa" });
    send(404, {});
  }, "cx/gpt-6.1-sol");
  try {
    const out = join(bad.home, "o", "secretname.png");
    const raw = bad.text(await bad.call({ prompt: "TOPSECRET prompt", output_path: out }));
    const r = JSON.parse(raw);
    assert.equal(r.ok, true);
    assert.equal(r.storage, "local");
    assert.ok(existsSync(r.path), "dự phòng: ảnh lưu tại máy, không mất");
    assert.equal(sha(readFileSync(r.path)), sha(bytes));
    assert.match(r.store_error, /Gateway lưu ảnh lỗi: ENOSPC/);
    assert.match(r.reply, /Không lưu được lên Gateway/);
    assert.ok(!bad.seen.some((s) => s.url === "/v1/media/images"), "Gateway đã báo lỗi lưu → không tải lên lại");
    const log = readFileSync(join(bad.home, "logs", "simi-image.jsonl"), "utf8");
    assert.match(log, /"storage":"local"/);
    assert.match(log, /"store_error":"Gateway lưu ảnh lỗi: ENOSPC/);
    assert.ok(!/TOPSECRET|k-media-secret|secretname/.test(log), "log không có prompt / key / tên file");
  } finally { bad.stop(); }

  const old = await start(({ url }, send) => {
    if (url === "/v1/models/image") return send(200, { data: [{ id: "cx/gpt-image-2" }] });
    if (url === "/v1/images/generations") return send(200, { data: [{ b64_json: bytes.toString("base64") }] });
    send(404, {});
  }, "cx/gpt-6.1-sol");
  try {
    const r = JSON.parse(old.text(await old.call({ prompt: "cat", output_path: join(old.home, "o", "cat.png") })));
    assert.equal(r.storage, "local");
    assert.ok(existsSync(r.path));
    assert.equal(r.store_error, undefined, "Gateway bản cũ không phải lỗi");
    assert.ok(!old.seen.some((s) => s.url === "/v1/media/images"), "không thử tải lên Gateway bản cũ");
    assert.match(readFileSync(join(old.home, "logs", "simi-image.jsonl"), "utf8"), /"store_note":"gateway_no_media"/);
  } finally { old.stop(); }
});

test("LTN_IMAGE_STORE=local: quay về lưu tại máy như cũ (không xin Gateway lưu)", async () => {
  const bytes = pngOf(640, 480);
  const t = await start(({ url }, send) => {
    if (url === "/v1/models/image") return send(200, { data: [{ id: "cx/gpt-image-2" }] });
    if (url === "/v1/images/generations") return send(200, { data: [{ b64_json: bytes.toString("base64") }] });
    send(404, {});
  }, "cx/gpt-6.1-sol", { LTN_IMAGE_STORE: "local" });
  try {
    const r = JSON.parse(t.text(await t.call({ prompt: "dog", output_path: join(t.home, "o", "dog.png") })));
    assert.equal(r.storage, "local");
    assert.ok(existsSync(r.path));
    assert.equal(gens(t)[0].headers["x-ltn-media-store"], undefined);
    assert.ok(!t.seen.some((s) => s.url.startsWith("/v1/media/")));
    assert.equal(r.store_error, undefined);
  } finally { t.stop(); }
});

test("sửa tiếp ảnh trên Gateway bằng source_media_id: tải bản gốc vào thư mục tạm (không phải outputs) rồi gửi làm ảnh gốc", async () => {
  const original = pngOf(1024, 768, 33); const id = "A".repeat(24);
  const t = await start(({ url, body }, send) => {
    if (url === "/v1/models/image") return send(200, { data: [{ id: "cx/gpt-image-2" }] });
    if (url.startsWith("/v1/models/info")) return send(200, { capabilities: ["generate", "edit"] });
    if (url === `/v1/media/images/${id}/original`) return send(200, original, "image/png");
    if (url === "/v1/images/generations") {
      assert.equal(body.image, `data:image/png;base64,${original.toString("base64")}`);
      return send(200, { data: [{}], simi_media: [mediaInfo(pngOf(1024, 768, 34))] });
    }
    send(404, {});
  }, "cx/gpt-6.1-sol");
  try {
    const out = join(t.home, "chat", "outputs", "v2.png");
    const r = JSON.parse(t.text(await t.call({ task: "background", source_media_id: id, prompt: "beach", output_path: out })));
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.storage, "gateway");
    assert.equal(existsSync(dirname(out)), false);
    assert.ok(readdirSync(join(t.home, "simi-media")).includes(`${id}.png`), "bản gốc tải vào thư mục tạm của hệ thống");
  } finally { t.stop(); }
});
