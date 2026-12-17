// Kho ảnh Gateway: lưu ảnh công cụ tạo, link ký có thời hạn, quyền theo team, bản gốc giữ nguyên hash,
// bản xem trước / bản nhẹ nhẹ hơn bản gốc, dọn ảnh cũ, log không có key / đường dẫn / chữ ký.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodePng, encodePng, imageDimensions } from "../src/media-image.mjs";
import { createMediaStore, mediaConfigFromEnv } from "../src/media-store.mjs";

const sha = (b) => createHash("sha256").update(b).digest("hex");
const listen = (server) => new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));

// ảnh "model vẽ": PNG 1200×800 có nhiễu (như ảnh chụp) – bản gốc nặng, bản xem trước JPEG nhẹ hơn nhiều
function photoPng(width = 1200, height = 800, alpha = false) {
  const channels = alpha ? 4 : 3; const data = new Uint8Array(width * height * channels);
  let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * channels;
    data[i] = (x * 255) / width + rnd() * 40; data[i + 1] = (y * 255) / height + rnd() * 40; data[i + 2] = 120 + rnd() * 60;
    if (alpha) data[i + 3] = (x - width / 2) ** 2 + (y - height / 2) ** 2 < (height / 2.2) ** 2 ? 255 : 0;
  }
  return encodePng({ width, height, channels, data });
}

// 1 upstream + 1 bộ teams / users cho cả file (config.mjs chỉ đọc biến môi trường 1 lần); mỗi Gateway đọc lại MEDIA_*
const png = photoPng();
const shared = (async () => {
  const root = await mkdtemp(join(tmpdir(), "ltn-media-"));
  const up = http.createServer(async (req, res) => {
    for await (const c of req) void c;
    if (req.url === "/v1/images/generations") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ created: 1, data: [{ b64_json: png.toString("base64") }] }));
    }
    res.writeHead(404); res.end("{}");
  });
  const upPort = await listen(up);
  const hash = (k) => sha(Buffer.from(k));
  await writeFile(join(root, "teams.json"), JSON.stringify({ teams: [
    { code: "IT", displayName: "IT", keyHash: hash("team-it-key"), enabled: true, memoryFile: "IT.md" },
    { code: "SALES", displayName: "Sales", keyHash: hash("team-sales-key"), enabled: true, memoryFile: "SALES.md" }] }));
  await writeFile(join(root, "users.json"), JSON.stringify({ version: 1, users: {
    "it-a": { displayName: "A", teamId: "IT", keyHash: hash("key-it-a"), enabled: true, memoryMode: "none" },
    "it-b": { displayName: "B", teamId: "IT", keyHash: hash("key-it-b"), enabled: true, memoryMode: "none" },
    "sale-c": { displayName: "C", teamId: "SALES", keyHash: hash("key-sale-c"), enabled: true, memoryMode: "none" } } }));
  Object.assign(process.env, {
    TEAMS_FILE: join(root, "teams.json"), LTN_USERS_CONFIG_FILE: join(root, "users.json"), MEMORY_DIR: join(root, "memory"),
    LOBBY_DATA_DIR: join(root, "lobby"), LOBBY_CINEMA_LOOKUP: "false", UPSTREAM_BASE_URL: `http://127.0.0.1:${upPort}`,
    CODEX_COMBO_PREMIUM: "SIMI-GPT", CODEX_COMBO_FREE: "SIMI-GPT", CODEX_DEFAULT_POLICY: "premium_always",
    CODEX_USAGE_FILE: join(root, "usage.json"), CODEX_USAGE_TIMEZONE: "Asia/Ho_Chi_Minh", CAPABILITY_KEEPALIVE_MS: "200", LTN_LEGACY_TEAM_KEYS_ENABLED: "true"
  });
  return { root, up };
})();
test.after(async () => { const { up } = await shared; up.closeAllConnections?.(); up.close(); });

async function gatewayWith(env = {}) {
  const { root } = await shared;
  Object.assign(process.env, { MEDIA_DIR: join(root, `media-${Math.random().toString(36).slice(2)}`), MEDIA_STORE_ENABLED: "true", MEDIA_SIGNED_LINKS: "true", MEDIA_LINK_TTL_SECONDS: "600", ...env });
  const mod = await import(`../src/server.mjs?media=${Date.now()}-${Math.random()}`);
  const server = mod.createGatewayServer();
  const port = await listen(server);
  const base = `http://127.0.0.1:${port}`;
  const generate = (key, extra = {}) => fetch(`${base}/v1/images/generations`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json", "x-ltn-keepalive": "1", "x-ltn-media-store": "1", ...extra },
    body: JSON.stringify({ model: "cx/gpt-image-2.6-flare", prompt: "secret prompt ZETA", n: 1 })
  }).then(async (r) => JSON.parse(await r.text()));
  const logs = [];
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = (chunk, ...rest) => { logs.push(String(chunk)); return write(chunk, ...rest); };
  return { root, png, base, generate, logs, mod, close: async () => { process.stdout.write = write; server.closeAllConnections?.(); await new Promise((r) => server.close(r)); } };
}

test("tạo ảnh qua Gateway: lưu kho, trả ID + link ký, bỏ base64; bản gốc khớp hash, bản xem trước / bản nhẹ nhẹ hơn", async () => {
  const g = await gatewayWith();
  try {
    const out = await g.generate("key-it-a");
    assert.equal(out.data[0].b64_json, undefined, "không gửi base64 về client");
    assert.ok(JSON.stringify(out).length < 3000, "kết quả nhỏ");
    const m = out.simi_media[0];
    assert.match(m.id, /^[A-Za-z0-9_-]{24}$/);
    assert.equal(m.sha256, sha(g.png));
    assert.equal(m.bytes, g.png.length);
    assert.deepEqual([m.width, m.height], [1200, 800]);
    assert.equal(m.preview.type, "image/jpeg");
    assert.ok(m.preview.bytes < m.bytes / 3, `bản xem trước ${m.preview.bytes} B nhẹ hơn nhiều so với gốc ${m.bytes} B`);
    assert.ok(m.light.bytes < m.bytes, "bản nhẹ nhẹ hơn bản gốc");
    assert.equal(Math.max(m.preview.width, m.preview.height), 768);
    for (const variant of ["original", "preview", "light"]) assert.match(m.links[variant], new RegExp(`^/v1/media/i/${m.id}/${variant}\\?e=\\d+&s=[A-Za-z0-9_-]{43}$`));
    const raw = JSON.stringify(out);
    assert.ok(!/team-it-key|key-it-a/.test(raw) && !raw.includes(g.root) && !raw.includes(g.root.replace(/\\/g, "\\\\")), "không có key / đường dẫn server trong kết quả");

    const original = await fetch(g.base + m.links.original);
    assert.equal(original.status, 200);
    const originalBytes = Buffer.from(await original.arrayBuffer());
    assert.equal(sha(originalBytes), sha(g.png), "bản gốc tải về giữ nguyên hash");
    assert.equal(original.headers.get("x-simi-media-sha256"), sha(g.png));
    const preview = await fetch(g.base + m.links.preview);
    assert.equal(preview.headers.get("content-type"), "image/jpeg");
    const previewBytes = Buffer.from(await preview.arrayBuffer());
    assert.equal(previewBytes.length, m.preview.bytes);
    assert.deepEqual(imageDimensions(previewBytes), { type: "jpeg", width: 768, height: 512 });
    const dl = await fetch(g.base + m.links.light + "&dl=1");
    assert.match(dl.headers.get("content-disposition"), /^attachment; filename="simi-.+-nhe\.jpg"$/);
  } finally { await g.close(); }
});

test("link ký: sai chữ ký, sai loại bản, hết hạn, ảnh không tồn tại đều bị từ chối rõ ràng", async () => {
  const g = await gatewayWith();
  try {
    const m = (await g.generate("key-it-a")).simi_media[0];
    const bad = m.links.preview.replace(/s=(.)/, (all, c) => `s=${c === "A" ? "B" : "A"}`);
    const r1 = await fetch(g.base + bad);
    assert.equal(r1.status, 403);
    assert.match((await r1.json()).error.message, /Sai chữ ký/);
    const swapped = m.links.preview.replace("/preview?", "/original?");
    assert.equal((await fetch(g.base + swapped)).status, 403, "chữ ký bản xem trước không mở được bản gốc");
    const later = m.links.original.replace(/e=(\d+)/, (all, e) => `e=${Number(e) + 1000}`);
    assert.equal((await fetch(g.base + later)).status, 403, "sửa hạn dùng → sai chữ ký");
    const realNow = Date.now;
    Date.now = () => realNow() + 3600_000;
    try {
      const r2 = await fetch(g.base + m.links.original);
      assert.equal(r2.status, 410);
      assert.match((await r2.json()).error.message, /hết hạn/);
    } finally { Date.now = realNow; }
    const ghost = m.links.preview.replace(m.id, "A".repeat(24));
    const r3 = await fetch(g.base + ghost);
    assert.equal(r3.status, 404);
    assert.match((await r3.json()).error.message, /không tồn tại/);
    assert.equal((await fetch(`${g.base}/v1/media/i/../../etc/passwd/original?e=1&s=x`)).status, 404);
  } finally { await g.close(); }
});

test("xem / tải bằng key: người cùng team mở được (máy khác), team khác bị chặn, chưa đăng nhập bị chặn", async () => {
  const g = await gatewayWith();
  try {
    const m = (await g.generate("key-it-a")).simi_media[0];
    const get = (key, path) => fetch(g.base + path, { headers: key ? { authorization: `Bearer ${key}` } : {} });
    const mine = await get("key-it-b", `/v1/media/images/${m.id}/original?download=1`);
    assert.equal(mine.status, 200, "đồng nghiệp cùng team IT tải được bản gốc");
    assert.equal(sha(Buffer.from(await mine.arrayBuffer())), m.sha256);
    assert.equal((await get("team-it-key", `/v1/media/images/${m.id}/preview`)).status, 200, "key team IT xem được");
    const info = await (await get("key-it-b", `/v1/media/images/${m.id}`)).json();
    assert.equal(info.sha256, m.sha256);
    assert.ok(info.links.preview.startsWith(`/v1/media/i/${m.id}/preview?`), "xin được link ký mới");
    const other = await get("key-sale-c", `/v1/media/images/${m.id}/preview`);
    assert.equal(other.status, 403);
    assert.match((await other.json()).error.message, /team khác/);
    assert.equal((await get("team-sales-key", `/v1/media/images/${m.id}`)).status, 403);
    assert.equal((await get("", `/v1/media/images/${m.id}/preview`)).status, 401);
    assert.equal((await get("key-it-a", `/v1/media/images/${"B".repeat(24)}/preview`)).status, 404);

    // tải ảnh lên (đường model chat tự vẽ / Gateway cũ chưa lưu): chỉ nhận ảnh
    const up = await fetch(`${g.base}/v1/media/images`, { method: "POST", headers: { authorization: "Bearer key-it-a", "content-type": "image/png", "x-ltn-media-model": "cx/gpt-6.1-sol" }, body: g.png });
    assert.equal(up.status, 201);
    const upInfo = await up.json();
    assert.equal(upInfo.sha256, m.sha256);
    assert.notEqual(upInfo.id, m.id);
    const notImage = await fetch(`${g.base}/v1/media/images`, { method: "POST", headers: { authorization: "Bearer key-it-a", "content-type": "image/png" }, body: "hello" });
    assert.equal(notImage.status, 415);

    const logText = g.logs.join("");
    assert.match(logText, /"event":"media_stored"/);
    assert.match(logText, /"event":"media_access"/);
    assert.ok(!/key-it-a|team-it-key|ZETA|s=[A-Za-z0-9_-]{43}/.test(logText), "log không có key / prompt / chữ ký");
    assert.ok(!logText.includes(join(g.root, "media")), "log không có đường dẫn kho trên server");
  } finally { await g.close(); }
});

test("tắt kho ảnh (MEDIA_STORE_ENABLED=false): kết quả tạo ảnh giữ base64 như cũ để client lưu tại máy", async () => {
  const g = await gatewayWith({ MEDIA_STORE_ENABLED: "false" });
  try {
    const out = await g.generate("key-it-a");
    assert.equal(out.data[0].b64_json, g.png.toString("base64"));
    assert.equal(out.simi_media, undefined);
    assert.equal((await fetch(`${g.base}/v1/media/images`, { method: "POST", headers: { authorization: "Bearer key-it-a", "content-type": "image/png" }, body: g.png })).status, 404);
  } finally { await g.close(); }
});

test("kho ảnh: ảnh trong suốt giữ PNG, dọn theo thời gian (tính từ lần mở) và theo dung lượng, không xoá ảnh vừa mở", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ltn-media-store-"));
  const store = createMediaStore({ ...mediaConfigFromEnv({}), dir, retentionDays: 30, maxTotalBytes: 0, minKeepHours: 24 });
  const alpha = await store.save(photoPng(600, 600, true), { team: "IT" });
  assert.equal(alpha.preview.type, "image/png", "ảnh trong suốt: bản xem trước giữ PNG");
  const prev = decodePng(await readFile(store.fileOf(alpha, "preview").path));
  assert.equal(prev.channels, 4);
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200)]);
  const asJpeg = await store.save(jpeg, { team: "IT" });
  assert.equal(asJpeg.preview, null, "bản gốc JPEG: chưa tạo bản xem trước, dùng bản gốc");
  assert.equal(store.fileOf(asJpeg, "preview").fallback, true);

  const old = await store.save(photoPng(300, 200), { team: "IT" });
  const day = 86_400_000;
  const metaFile = join(store.fileOf(old, "original").path, "..", "meta.json");
  await writeFile(metaFile, JSON.stringify({ ...old, createdAt: Date.now() - 40 * day, lastAccessAt: Date.now() - 31 * day }));
  const opened = await store.save(photoPng(300, 200), { team: "IT" });
  const openedFile = join(store.fileOf(opened, "original").path, "..", "meta.json");
  await writeFile(openedFile, JSON.stringify({ ...opened, createdAt: Date.now() - 40 * day, lastAccessAt: Date.now() - 2 * day }));
  const r1 = await store.cleanup();
  assert.deepEqual(r1.removedIds, [old.id], "chỉ dọn ảnh 31 ngày không ai mở; ảnh tạo 40 ngày trước nhưng mới mở 2 ngày thì giữ");
  assert.equal(existsSync(join(metaFile, "..")), false);

  const small = createMediaStore({ ...store.config, retentionDays: 0, maxTotalBytes: 1, minKeepHours: 24 });
  const r2 = await small.cleanup();
  assert.deepEqual(r2.removedIds, [opened.id], "vượt dung lượng: dọn ảnh lâu không mở nhất, không đụng ảnh mở trong 24 giờ");
  assert.ok(existsSync(join(store.fileOf(alpha, "original").path, "..")));
});
