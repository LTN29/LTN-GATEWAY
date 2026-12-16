// Công cụ ảnh image_generate: mức ảnh (preview / balanced / final), mẫu lệnh theo việc + giữ chữ, nhiều biến thể song song,
// tự kiểm tra bằng 1 lần gọi nhỏ (báo bằng chữ, không base64), tiến độ thật qua MCP progress, log thời gian từng lớp.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function pngOf(width, height) {
  const head = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head, 0);
  head.writeUInt32BE(13, 8); head.write("IHDR", 12, "latin1"); head.writeUInt32BE(width, 16); head.writeUInt32BE(height, 20);
  return Buffer.concat([head, Buffer.alloc(4000, 9)]);
}
const OK_CHECK = { text_ok: true, text_issues: [], layout_ok: true, change_ok: true, notes: "Đã đổi màu, chữ và logo giữ nguyên." };

async function start(handler, chatModel, extraEnv = {}, port = 0) {
  const seen = [];
  let inFlight = 0; const stats = { maxImages: 0 };
  const gateway = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks);
    const body = raw.length ? JSON.parse(raw) : null;
    const entry = { url: req.url, body, at: Date.now() }; seen.push(entry);
    const send = (status, payload) => {
      if (req.url === "/v1/images/generations") inFlight -= 1;
      res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(payload));
    };
    if (req.url === "/v1/images/generations") { inFlight += 1; stats.maxImages = Math.max(stats.maxImages, inFlight); }
    handler(entry, send);
  });
  await new Promise((resolve) => gateway.listen(port, "127.0.0.1", resolve));
  const home = mkdtempSync(join(tmpdir(), "simi-tiers-"));
  writeFileSync(join(home, "config.toml"), `model = "${chatModel}"\n`);
  const mcp = spawn(process.execPath, [join(import.meta.dirname, "..", "scripts", "browser-mcp.mjs")], {
    env: { ...process.env, CODEX_HOME: home, LTN_GATEWAY_BASE_URL: `http://127.0.0.1:${gateway.address().port}/v1`, LTN_TEAM_API_KEY: "k-tiers-secret", LTN_CLIENT_ID: "client-tiers", TMPDIR: home, TEMP: home, TMP: home, ...extraEnv },
    stdio: ["pipe", "pipe", "inherit"]
  });
  let buf = ""; const waiting = new Map(); let seq = 0; const notes = [];
  mcp.stdout.on("data", (chunk) => {
    buf += chunk; let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      try { const m = JSON.parse(line); if (m.id !== undefined) waiting.get(m.id)?.(m.result); else notes.push(m); } catch {}
    }
  });
  const rpc = (method, params) => new Promise((resolve) => { const id = ++seq; waiting.set(id, resolve); mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"); });
  const call = (name, args, meta) => rpc("tools/call", { name, arguments: args, ...(meta ? { _meta: meta } : {}) });
  const text = (r) => r.content.map((p) => p.text || "").join("\n");
  return { seen, home, call, text, notes, stats, port: gateway.address().port, stop: () => new Promise((resolve) => { mcp.kill(); gateway.close(resolve); gateway.closeAllConnections?.(); }) };
}
const images = (t) => t.seen.filter((s) => s.url === "/v1/images/generations");
const checks = (t) => t.seen.filter((s) => s.url === "/v1/chat/completions");

test("sửa ảnh đổi màu (mặc định balanced): mẫu lệnh giữ chữ / logo, tự kiểm tra bằng model chat với ảnh gốc + ảnh kết quả, kết quả chỉ là chữ", async () => {
  const t = await start(({ url }, send) => {
    if (url === "/v1/models/image") return send(200, { data: [{ id: "cx/gpt-image-2.6-flare" }] });
    if (url.startsWith("/v1/models/info")) return send(200, { capabilities: ["generate", "edit"] });
    if (url === "/v1/images/generations") return send(200, { data: [{ b64_json: pngOf(1024, 1024).toString("base64") }] });
    if (url === "/v1/chat/completions") return send(200, { choices: [{ message: { content: "```json\n" + JSON.stringify(OK_CHECK) + "\n```" } }] });
    send(404, {});
  }, "cc/claude-opus-5-5");
  try {
    const src = join(t.home, "may-hut-bui.png"); writeFileSync(src, pngOf(1024, 1024));
    const res = await t.call("image_generate", { task: "recolor", prompt: "yellow body to red, black handle and base to white", keep_text: ["MÁY HÚT BỤI UQ Q5", "UNIQ", "Giá: 2.490.000đ"], source_path: src, output_path: join(t.home, "out", "do.png") });
    const raw = t.text(res);
    const r = JSON.parse(raw);
    assert.equal(r.ok, true, raw);
    assert.equal(r.tier, "balanced");
    const gen = images(t)[0].body;
    assert.match(gen.prompt, /^Recolor only what is described below\. Keep everything else identical/);
    assert.match(gen.prompt, /every text and logo letter-for-letter/);
    assert.match(gen.prompt, /"MÁY HÚT BỤI UQ Q5", "UNIQ", "Giá: 2\.490\.000đ"/);
    assert.equal(gen.quality, "high", "balanced giữ chất lượng như trước (đo thật: hạ chất lượng không nhanh hơn)");
    assert.equal(gen.input_fidelity, "high");
    assert.ok(gen.image.startsWith("data:image/png;base64,"), "task recolor tự là sửa ảnh");
    const check = checks(t);
    assert.equal(check.length, 1);
    assert.equal(check[0].body.model, "cc/claude-opus-5-5", "kiểm tra bằng chính model chat đang dùng");
    assert.equal(check[0].body.messages[0].content.filter((p) => p.type === "image_url").length, 2, "ảnh gốc + ảnh kết quả");
    assert.match(check[0].body.messages[0].content.at(-1).text, /Giá: 2\.490\.000đ/);
    assert.deepEqual(r.check, { ok: true, text_ok: true, layout_ok: true, change_ok: true, notes: "Đã đổi màu, chữ và logo giữ nguyên." });
    for (const key of ["source_ms", "models_ms", "draw_ms", "save_ms", "check_ms", "total_ms"]) assert.equal(typeof r.timings[key], "number", key);
    assert.match(r.reply, /KHÔNG mở \/ xem lại ảnh/);
    assert.ok(raw.length < 3000 && !/base64|iVBOR/.test(raw), "kết quả không chứa ảnh base64");
    assert.ok(!raw.includes("k-tiers-secret"));
    assert.equal(r.show, `![](${r.path.replace(/\\/g, "/")})`);
  } finally { t.stop(); }
});

test("preview: chất lượng thấp, không tự kiểm tra; tạo ảnh có chữ ở balanced thì tự kiểm tra 1 ảnh (không có ảnh gốc)", async () => {
  const t = await start(({ url }, send) => {
    if (url === "/v1/models/image") return send(200, { data: [{ id: "cx/gpt-image-2" }] });
    if (url === "/v1/images/generations") return send(200, { data: [{ b64_json: pngOf(1024, 1024).toString("base64") }] });
    if (url === "/v1/chat/completions") return send(200, { choices: [{ message: { content: JSON.stringify(OK_CHECK) } }] });
    send(404, {});
  }, "cx/gpt-6.1-sol");
  try {
    const a = JSON.parse(t.text(await t.call("image_generate", { prompt: "A yellow vacuum cleaner in a living room", tier: "preview", output_path: join(t.home, "out", "nhap.png") })));
    assert.equal(a.ok, true);
    assert.equal(a.tier, "preview");
    assert.equal(images(t)[0].body.quality, "low");
    assert.equal(a.check, undefined);
    assert.equal(checks(t).length, 0, "preview không tốn thêm lượt kiểm tra");

    const b = JSON.parse(t.text(await t.call("image_generate", { task: "banner", prompt: "Tet sale banner with the text \"GIẢM 30%\"", keep_text: ["GIẢM 30%"], output_path: join(t.home, "out", "banner.png") })));
    assert.equal(b.ok, true);
    assert.match(images(t)[1].body.prompt, /^Design a professional marketing banner\./);
    assert.match(images(t)[1].body.prompt, /Print these texts exactly[^\n]*"GIẢM 30%"/);
    assert.equal(checks(t).length, 1);
    assert.equal(checks(t)[0].body.messages[0].content.filter((p) => p.type === "image_url").length, 1);
    assert.equal(b.check.ok, true);
  } finally { t.stop(); }
});

test("nhiều biến thể vẽ SONG SONG, lưu -v1..-v3, ảnh qua kiểm tra lên đầu", async () => {
  let n = 0;
  const t = await start(({ url }, send) => {
    if (url === "/v1/models/image") return send(200, { data: [{ id: "cx/gpt-image-2" }] });
    if (url === "/v1/images/generations") return setTimeout(() => send(200, { data: [{ b64_json: pngOf(1024, 1024).toString("base64") }] }), 600);
    if (url === "/v1/chat/completions") {
      n += 1;
      // biến thể đầu bị sai chữ, các biến thể sau đạt
      return send(200, { choices: [{ message: { content: JSON.stringify(n === 1 ? { ...OK_CHECK, text_ok: false, text_issues: ["sai dấu chữ Ổ"] } : OK_CHECK) } }] });
    }
    send(404, {});
  }, "cx/gpt-6.1-sol");
  try {
    const t0 = Date.now();
    const r = JSON.parse(t.text(await t.call("image_generate", { prompt: "Poster with \"Ổ CẮM UNIQ\"", keep_text: ["Ổ CẮM UNIQ"], variants: 3, output_path: join(t.home, "out", "poster.png") })));
    assert.equal(r.ok, true);
    assert.equal(images(t).length, 3);
    assert.equal(t.stats.maxImages, 3, "3 biến thể chạy cùng lúc");
    assert.ok(Date.now() - t0 < 1800, "không vẽ lần lượt");
    assert.equal(r.variants.length, 3);
    assert.deepEqual(r.variants.map((v) => v.path.match(/-v\d/)[0]).sort(), ["-v1", "-v2", "-v3"]);
    assert.ok(r.variants.every((v) => existsSync(v.path)));
    assert.equal(r.show.split("\n").length, 3);
    assert.equal(r.check.ok, true, "ảnh đạt được đưa lên đầu");
    assert.equal(r.variants.at(-1).check.ok, false);
    assert.deepEqual(r.variants.at(-1).check.text_issues, ["sai dấu chữ Ổ"]);
  } finally { t.stop(); }
});

test("final: tự kiểm tra thấy sai chữ → tự vẽ lại 1 lần, dặn rõ lỗi; lần 2 đạt thì chỉ đưa ảnh mới", async () => {
  let n = 0;
  const t = await start(({ url }, send) => {
    if (url === "/v1/models/image") return send(200, { data: [{ id: "cx/gpt-image-2.6-flare" }] });
    if (url.startsWith("/v1/models/info")) return send(200, { capabilities: ["generate", "edit"] });
    if (url === "/v1/images/generations") return send(200, { data: [{ b64_json: pngOf(1024, 1024).toString("base64") }] });
    if (url === "/v1/chat/completions") {
      n += 1;
      return send(200, { choices: [{ message: { content: JSON.stringify(n === 1 ? { ...OK_CHECK, text_ok: false, text_issues: ["mất dòng giá"], notes: "Mất dòng giá." } : OK_CHECK) } }] });
    }
    send(404, {});
  }, "cc/claude-opus-5-5");
  try {
    const src = join(t.home, "goc.png"); writeFileSync(src, pngOf(1024, 1024));
    const r = JSON.parse(t.text(await t.call("image_generate", { task: "recolor", tier: "final", prompt: "body to red", keep_text: ["Giá: 2.490.000đ"], source_path: src, output_path: join(t.home, "out", "final.png") })));
    assert.equal(r.ok, true);
    assert.equal(r.retried, true);
    assert.equal(images(t).length, 2);
    assert.match(images(t)[1].body.prompt, /IMPORTANT – the previous attempt had these problems, fix them: mất dòng giá; Mất dòng giá\./);
    assert.equal(images(t)[0].body.quality, "high");
    assert.equal(r.check.ok, true);
    assert.equal(r.variants, undefined, "lần 2 đạt → chỉ 1 ảnh");
    assert.notEqual(r.path, join(t.home, "out", "final.png"), "ảnh lần 2 là file mới, không ghi đè lần 1");
    assert.ok(existsSync(join(t.home, "out", "final.png")), "file lần 1 vẫn còn");
  } finally { t.stop(); }
});

test("tự kiểm tra lỗi / tắt bằng biến môi trường: ảnh vẫn giao bình thường", async () => {
  const handler = ({ url }, send) => {
    if (url === "/v1/models/image") return send(200, { data: [{ id: "cx/gpt-image-2" }] });
    if (url.startsWith("/v1/models/info")) return send(200, { capabilities: ["generate", "edit"] });
    if (url === "/v1/images/generations") return send(200, { data: [{ b64_json: pngOf(1024, 1024).toString("base64") }] });
    if (url === "/v1/chat/completions") return send(500, { error: { message: "upstream down" } });
    send(404, {});
  };
  const t = await start(handler, "cx/gpt-6.1-sol");
  try {
    const src = join(t.home, "goc.png"); writeFileSync(src, pngOf(1024, 1024));
    const r = JSON.parse(t.text(await t.call("image_generate", { mode: "edit", prompt: "Make the sky bluer", source_path: src, output_path: join(t.home, "out", "a.png") })));
    assert.equal(r.ok, true);
    assert.equal(r.check.ok, null);
    assert.match(r.check.skipped, /không tự kiểm tra được/);
  } finally { t.stop(); }
  const off = await start(handler, "cx/gpt-6.1-sol", { LTN_IMAGE_SELF_CHECK: "0", LTN_IMAGE_TIER: "final" });
  try {
    const src = join(off.home, "goc.png"); writeFileSync(src, pngOf(1024, 1024));
    const r = JSON.parse(off.text(await off.call("image_generate", { mode: "edit", prompt: "Make the sky bluer", source_path: src, output_path: join(off.home, "out", "a.png") })));
    assert.equal(r.ok, true);
    assert.equal(r.tier, "final", "mức mặc định đổi được bằng LTN_IMAGE_TIER");
    assert.equal(checks(off).length, 0, "LTN_IMAGE_SELF_CHECK=0 tắt hẳn");
  } finally { off.stop(); }
});

test("tiến độ thật qua MCP progress (tăng dần, có giây đang vẽ, kết thúc 100); log thời gian từng lớp không có prompt / key / đường dẫn", async () => {
  const t = await start(({ url }, send) => {
    if (url === "/v1/models/image") return send(200, { data: [{ id: "cx/gpt-image-2" }] });
    if (url === "/v1/images/generations") return setTimeout(() => send(200, { data: [{ b64_json: pngOf(1024, 1024).toString("base64") }] }), 3500);
    send(404, {});
  }, "cx/gpt-6.1-sol");
  try {
    const r = JSON.parse(t.text(await t.call("image_generate", { prompt: "A secret product called ZETA-PRIVATE", tier: "preview", output_path: join(t.home, "out", "zeta.png") }, { progressToken: "tok-1" })));
    assert.equal(r.ok, true);
    const progress = t.notes.filter((m) => m.method === "notifications/progress").map((m) => m.params);
    assert.ok(progress.length >= 4, JSON.stringify(progress));
    assert.ok(progress.every((p) => p.progressToken === "tok-1" && p.total === 100));
    assert.ok(progress.every((p, i) => i === 0 || p.progress > progress[i - 1].progress), "luôn tăng");
    assert.ok(progress.some((p) => /Đang vẽ ảnh… \d+ giây/.test(p.message)));
    assert.equal(progress.at(-1).progress, 100);
    const log = readFileSync(join(t.home, "logs", "simi-image.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(log.length, 1);
    assert.equal(log[0].ok, true);
    assert.equal(log[0].tier, "preview");
    assert.equal(log[0].model, "cx/gpt-image-2");
    assert.ok(log[0].timings.draw_ms >= 3000 && log[0].timings.total_ms >= log[0].timings.draw_ms);
    const raw = readFileSync(join(t.home, "logs", "simi-image.jsonl"), "utf8");
    assert.ok(!/ZETA|k-tiers-secret|zeta\.png|simi-tiers-/.test(raw), "log không có prompt, key, đường dẫn");
  } finally { t.stop(); }
  const quiet = await start(({ url }, send) => {
    if (url === "/v1/models/image") return send(200, { data: [{ id: "cx/gpt-image-2" }] });
    if (url === "/v1/images/generations") return send(200, { data: [{ b64_json: pngOf(1024, 1024).toString("base64") }] });
    send(404, {});
  }, "cx/gpt-6.1-sol", { LTN_IMAGE_LOG: "0" });
  try {
    const r = JSON.parse(quiet.text(await quiet.call("image_generate", { prompt: "cat", tier: "preview", output_path: join(quiet.home, "out", "cat.png") })));
    assert.equal(r.ok, true);
    assert.equal(quiet.notes.length, 0, "không có progressToken thì không gửi tiến độ");
    assert.ok(!existsSync(join(quiet.home, "logs", "simi-image.jsonl")), "LTN_IMAGE_LOG=0 không ghi log");
  } finally { quiet.stop(); }
});

test("task remove_background: tự xin nền trong suốt, lưu PNG", async () => {
  const t = await start(({ url }, send) => {
    if (url === "/v1/models/image") return send(200, { data: [{ id: "cx/gpt-image-2" }] });
    if (url.startsWith("/v1/models/info")) return send(200, { capabilities: ["generate", "edit"] });
    if (url === "/v1/images/generations") return send(200, { data: [{ b64_json: pngOf(800, 800).toString("base64") }] });
    if (url === "/v1/chat/completions") return send(200, { choices: [{ message: { content: JSON.stringify(OK_CHECK) } }] });
    send(404, {});
  }, "cx/gpt-6.1-sol");
  try {
    const src = join(t.home, "sp.jpg"); writeFileSync(src, pngOf(800, 800));
    const r = JSON.parse(t.text(await t.call("image_generate", { task: "remove_background", prompt: "", source_path: src, output_path: join(t.home, "out", "sp.jpg") })));
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(images(t)[0].body.background, "transparent");
    assert.match(images(t)[0].body.prompt, /fully transparent background/);
    assert.match(r.path, /\.png$/);
  } finally { t.stop(); }
});

test("phiên Codex mới (tiến trình MCP mới) dùng lại danh sách model ảnh + khả năng sửa ảnh đã hỏi trong 10 phút", async () => {
  const handler = ({ url }, send) => {
    if (url === "/v1/models/image") return send(200, { data: [{ id: "cx/gpt-image-2" }, { id: "gg/gemini-3-pro-image" }] });
    if (url.startsWith("/v1/models/info")) return send(200, { capabilities: ["generate", "edit"] });
    if (url === "/v1/images/generations") return send(200, { data: [{ b64_json: pngOf(1024, 1024).toString("base64") }] });
    send(404, {});
  };
  const first = await start(handler, "cx/gpt-6.1-sol", { LTN_IMAGE_SELF_CHECK: "0" });
  const tmp = first.home; const port = first.port;
  try {
    const src = join(tmp, "goc.png"); writeFileSync(src, pngOf(1024, 1024));
    assert.equal(JSON.parse(first.text(await first.call("image_generate", { mode: "edit", prompt: "x", source_path: src, output_path: join(tmp, "out", "a.png") }))).ok, true);
    assert.equal(first.seen.filter((s) => s.url === "/v1/models/image").length, 1);
  } finally { await first.stop(); }
  const second = await start(handler, "cx/gpt-6.1-sol", { LTN_IMAGE_SELF_CHECK: "0", TMPDIR: tmp, TEMP: tmp, TMP: tmp }, port);
  try {
    const src = join(second.home, "goc.png"); writeFileSync(src, pngOf(1024, 1024));
    const r = JSON.parse(second.text(await second.call("image_generate", { mode: "edit", prompt: "x", source_path: src, output_path: join(second.home, "out", "b.png") })));
    assert.equal(r.ok, true);
    assert.equal(second.seen.filter((s) => s.url === "/v1/models/image" || s.url.startsWith("/v1/models/info")).length, 0, "không hỏi lại Gateway");
  } finally { second.stop(); }
});

test("dự phòng khi model đầu chậm: chỉ chạy thêm model KHÁC tài khoản (model cùng tài khoản không nhanh hơn, chỉ tốn lượt)", async () => {
  const t = await start(({ url, body }, send) => {
    if (url === "/v1/models/image") return send(200, { data: [{ id: "cx/gpt-image-2.6-flare" }, { id: "cx/gpt-image-2.6-sunburst" }, { id: "gg/gemini-3-pro-image" }] });
    if (url === "/v1/images/generations") return setTimeout(() => send(200, { data: [{ b64_json: pngOf(1024, 1024).toString("base64") }] }), body.model.startsWith("cx/") ? 1500 : 200);
    send(404, {});
  }, "cx/gpt-6.1-sol", { LTN_IMAGE_HEDGE_MS: "300" });
  try {
    const r = JSON.parse(t.text(await t.call("image_generate", { prompt: "A lamp", tier: "preview", output_path: join(t.home, "out", "den.png") })));
    assert.equal(r.ok, true);
    const order = images(t).map((s) => s.body.model);
    assert.equal(order[0], "cx/gpt-image-2.6-flare");
    assert.ok(!order.includes("cx/gpt-image-2.6-sunburst"), `không chạy song song model cùng tài khoản: ${order}`);
    assert.equal(r.model, "gg/gemini-3-pro-image", "model khác tài khoản xong trước thì lấy");
  } finally { await t.stop(); }
});
