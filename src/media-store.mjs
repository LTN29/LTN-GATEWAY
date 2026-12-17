// Kho ảnh trên Gateway cho ảnh công cụ tạo / sửa (image_generate): lưu bản gốc nguyên vẹn + bản xem trước + bản nhẹ,
// mỗi ảnh có ID ngẫu nhiên 144 bit, gắn team / người tạo, thời gian, kích thước, dung lượng, SHA-256 của bản gốc.
// Link: (1) có xác thực – Bearer key cùng team (app Văn Phòng AI dùng cách này); (2) link ký có thời hạn cho thẻ <img> /
// trình duyệt không gửi được header – chữ ký HMAC theo đúng ảnh + đúng loại bản + team + hạn dùng.
// Không có key, đường dẫn file trên server hay prompt trong link / log / kết quả.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Worker } from "node:worker_threads";
import { EXT, MIME, imageDimensions, imageType } from "./media-image.mjs";

export const MEDIA_VARIANTS = ["original", "preview", "light"];
export const MEDIA_ID = /^[A-Za-z0-9_-]{24}$/;
const off = (value) => /^(0|false|off|no)$/i.test(String(value ?? "").trim());

export function mediaConfigFromEnv(env = process.env) {
  const num = (name, dflt) => { const v = Number(env[name]); return env[name] !== undefined && env[name] !== "" && Number.isFinite(v) && v >= 0 ? v : dflt; };
  return {
    enabled: !off(env.MEDIA_STORE_ENABLED ?? "true"),
    dir: resolve(env.MEDIA_DIR || "./data/media"),
    secret: String(env.MEDIA_SIGNING_SECRET || ""),
    signedLinks: !off(env.MEDIA_SIGNED_LINKS ?? "true"),
    linkTtlSeconds: num("MEDIA_LINK_TTL_SECONDS", 7 * 24 * 3600),
    retentionDays: num("MEDIA_RETENTION_DAYS", 90),
    maxTotalBytes: num("MEDIA_MAX_TOTAL_MB", 20480) * 1024 * 1024,
    minKeepHours: num("MEDIA_MIN_KEEP_HOURS", 24),
    maxImageBytes: num("MEDIA_MAX_IMAGE_MB", 25) * 1024 * 1024,
    previewPx: num("MEDIA_PREVIEW_PX", 768),
    lightPx: num("MEDIA_LIGHT_PX", 2048),
    cleanupMinutes: num("MEDIA_CLEANUP_INTERVAL_MINUTES", 60),
    variantTimeoutMs: num("MEDIA_VARIANT_TIMEOUT_MS", 20_000)
  };
}

export function mediaError(status, message) { return Object.assign(new Error(message), { statusCode: status }); }

export function createMediaStore(cfg, { log = () => {} } = {}) {
  const dirOf = (id) => join(cfg.dir, id.slice(0, 2), id);
  let secretPromise = null;
  const secret = () => {
    if (cfg.secret) return Promise.resolve(cfg.secret);
    // chưa đặt MEDIA_SIGNING_SECRET → tự tạo 1 lần, lưu cạnh kho ảnh (chỉ máy chủ đọc được)
    secretPromise ||= (async () => {
      const file = join(cfg.dir, ".signing-secret");
      try { return (await readFile(file, "utf8")).trim(); } catch { /* tạo mới */ }
      await mkdir(cfg.dir, { recursive: true });
      const value = randomBytes(32).toString("hex");
      try { await writeFile(file, value, { flag: "wx", mode: 0o600 }); return value; } catch { return (await readFile(file, "utf8")).trim(); }
    })();
    return secretPromise;
  };
  const writeAtomic = async (file, data) => {
    const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    await writeFile(tmp, data); await rename(tmp, file);
  };

  // 1 worker tạo bản xem trước / bản nhẹ (JS thuần ~0,3–1 giây CPU mỗi ảnh) – không chặn luồng chính của Gateway
  let worker = null; let jobSeq = 0; let idleTimer = null; const jobs = new Map();
  const getWorker = () => {
    if (worker) return worker;
    const w = new Worker(new URL("./media-worker.mjs", import.meta.url));
    const failAll = (reason) => { for (const job of jobs.values()) { clearTimeout(job.timer); job.resolve({ ok: false, error: reason }); } jobs.clear(); if (worker === w) worker = null; };
    w.on("message", (m) => {
      const job = jobs.get(m.job); if (!job) return;
      jobs.delete(m.job); clearTimeout(job.timer); job.resolve(m);
      // rảnh 60 giây thì tắt worker (giải phóng bộ nhớ); ảnh sau tự bật lại
      clearTimeout(idleTimer);
      if (!jobs.size) { idleTimer = setTimeout(() => { if (!jobs.size && worker === w) { worker = null; void w.terminate(); } }, 60_000); idleTimer.unref?.(); }
    });
    w.on("error", (error) => failAll(String(error?.message || error)));
    w.on("exit", () => failAll("worker dừng"));
    w.unref(); // gọi sau khi gắn sự kiện: không giữ tiến trình Gateway / test sống vì worker
    worker = w;
    return w;
  };
  const makeVariants = (bytes) => new Promise((resolveJob) => {
    const job = ++jobSeq;
    const timer = setTimeout(() => { jobs.delete(job); resolveJob({ ok: false, error: "quá thời gian tạo bản xem trước" }); }, cfg.variantTimeoutMs);
    timer.unref?.();
    jobs.set(job, { resolve: resolveJob, timer });
    try { getWorker().postMessage({ job, bytes, options: { previewPx: cfg.previewPx, lightPx: cfg.lightPx } }); }
    catch (error) { clearTimeout(timer); jobs.delete(job); resolveJob({ ok: false, error: String(error.message || error) }); }
  });

  async function read(id) {
    if (!MEDIA_ID.test(String(id || ""))) return null;
    try { return JSON.parse(await readFile(join(dirOf(id), "meta.json"), "utf8")); } catch { return null; }
  }

  async function save(bytes, { team, userId = null, principalType = "", source = "generate", model = "" } = {}) {
    if (!cfg.enabled) throw mediaError(503, "Kho ảnh Gateway đang tắt.");
    const kind = imageType(bytes);
    if (!kind) throw mediaError(415, "Không phải ảnh PNG / JPEG / WebP / GIF.");
    if (bytes.length > cfg.maxImageBytes) throw mediaError(413, "Ảnh vượt giới hạn dung lượng của kho ảnh.");
    if (!team) throw mediaError(400, "Thiếu team của người tạo ảnh.");
    const id = randomBytes(18).toString("base64url");
    const dir = dirOf(id);
    await mkdir(dir, { recursive: true });
    const dim = imageDimensions(bytes) || {};
    const now = Date.now();
    const meta = {
      v: 1, id, team: String(team), userId: userId || null, principalType: String(principalType || ""), source,
      model: String(model || "").replace(/[^\w./:+-]/g, "").slice(0, 120) || null,
      createdAt: now, lastAccessAt: now, type: MIME[kind], ext: EXT[kind], width: dim.width || 0, height: dim.height || 0,
      bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), preview: null, light: null
    };
    await writeAtomic(join(dir, `original.${meta.ext}`), bytes);
    const startedAt = Date.now();
    const made = kind === "png" ? await makeVariants(bytes) : { ok: false, error: `bản gốc ${kind}: chưa tạo bản nhẹ (chỉ PNG)` };
    if (made.ok && made.preview) {
      for (const name of ["preview", "light"]) {
        const variant = made[name]; const buf = Buffer.from(variant.bytes);
        // bản nhẹ không nhẹ hơn bản gốc thì bỏ – tải "bản nhẹ" sẽ trả bản gốc
        if (name === "light" && buf.length >= bytes.length) continue;
        const ext = EXT[variant.type];
        await writeAtomic(join(dir, `${name}.${ext}`), buf);
        meta[name] = { type: MIME[variant.type], ext, width: variant.width, height: variant.height, bytes: buf.length };
      }
    } else meta.variantError = made.error;
    meta.variantMs = Date.now() - startedAt;
    await writeAtomic(join(dir, "meta.json"), JSON.stringify(meta));
    return meta;
  }

  // file của 1 loại bản; bản xem trước / bản nhẹ chưa có thì dùng bản gốc
  function fileOf(meta, variant) {
    const v = variant !== "original" && meta[variant] ? meta[variant] : null;
    return v
      ? { path: join(dirOf(meta.id), `${variant}.${v.ext}`), type: v.type, ext: v.ext, bytes: v.bytes, fallback: false }
      : { path: join(dirOf(meta.id), `original.${meta.ext}`), type: meta.type, ext: meta.ext, bytes: meta.bytes, fallback: variant !== "original" };
  }

  async function signature(id, variant, team, exp) {
    return createHmac("sha256", await secret()).update(`simi-media:v1:${id}:${variant}:${team}:${exp}`).digest("base64url");
  }

  async function links(meta, ttlSeconds = cfg.linkTtlSeconds) {
    if (!cfg.signedLinks) return { links: null, expiresAt: null };
    const exp = Math.floor(Date.now() / 1000) + Math.max(60, Math.round(ttlSeconds));
    const out = {};
    for (const variant of MEDIA_VARIANTS) out[variant] = `/v1/media/i/${meta.id}/${variant}?e=${exp}&s=${await signature(meta.id, variant, meta.team, exp)}`;
    return { links: out, expiresAt: new Date(exp * 1000).toISOString() };
  }

  // kết quả trả cho client: không có team, userId, đường dẫn trên server
  async function describe(meta, ttlSeconds) {
    const signed = await links(meta, ttlSeconds);
    const part = (v) => v && { type: v.type, width: v.width, height: v.height, bytes: v.bytes };
    return {
      object: "simi.media", id: meta.id, type: meta.type, width: meta.width, height: meta.height, bytes: meta.bytes, sha256: meta.sha256,
      created_at: new Date(meta.createdAt).toISOString(), model: meta.model, preview: part(meta.preview), light: part(meta.light),
      api: { info: `/v1/media/images/${meta.id}`, original: `/v1/media/images/${meta.id}/original`, preview: `/v1/media/images/${meta.id}/preview`, light: `/v1/media/images/${meta.id}/light` },
      links: signed.links, links_expire_at: signed.expiresAt
    };
  }

  // link ký: hết hạn → 410, ảnh không còn → 404, sai chữ ký → 403
  async function verify(id, variant, e, s) {
    if (!cfg.signedLinks) throw mediaError(404, "Link ký đã tắt trên Gateway (MEDIA_SIGNED_LINKS=0).");
    if (!MEDIA_ID.test(String(id || "")) || !MEDIA_VARIANTS.includes(variant)) throw mediaError(404, "Không có ảnh này.");
    const exp = Number(e);
    if (!Number.isInteger(exp) || !s) throw mediaError(403, "Link thiếu chữ ký hoặc hạn dùng.");
    if (exp < Math.floor(Date.now() / 1000)) throw mediaError(410, "Link đã hết hạn.");
    const meta = await read(id);
    if (!meta) throw mediaError(404, "Ảnh không tồn tại hoặc đã bị dọn.");
    const want = Buffer.from(await signature(id, variant, meta.team, exp));
    const got = Buffer.from(String(s));
    if (want.length !== got.length || !timingSafeEqual(want, got)) throw mediaError(403, "Sai chữ ký – link không hợp lệ cho ảnh / loại bản này.");
    return meta;
  }

  // lần mở gần nhất (ghi tối đa 1 lần / giờ) – dọn ảnh theo lần mở, ảnh còn được xem không bị dọn
  async function touch(meta) {
    if (Date.now() - (meta.lastAccessAt || 0) < 3600_000) return;
    try { await writeAtomic(join(dirOf(meta.id), "meta.json"), JSON.stringify({ ...meta, lastAccessAt: Date.now() })); } catch { /* phụ */ }
  }

  async function cleanup(now = Date.now()) {
    const items = []; let total = 0;
    for (const shard of await readdir(cfg.dir).catch(() => [])) {
      if (shard.length !== 2) continue;
      for (const id of await readdir(join(cfg.dir, shard)).catch(() => [])) {
        if (!MEDIA_ID.test(id)) continue;
        const meta = await read(id);
        if (!meta) {
          // ghi dở (không có meta) quá 1 ngày → bỏ
          const info = await stat(join(cfg.dir, shard, id)).catch(() => null);
          if (info && now - info.mtimeMs > 86_400_000) await rm(join(cfg.dir, shard, id), { recursive: true, force: true });
          continue;
        }
        const size = meta.bytes + (meta.preview?.bytes || 0) + (meta.light?.bytes || 0);
        items.push({ meta, size, last: Math.max(meta.createdAt || 0, meta.lastAccessAt || 0) });
        total += size;
      }
    }
    const keepAfter = now - cfg.minKeepHours * 3600_000;
    const removed = []; let freed = 0;
    const drop = async (item) => { await rm(dirOf(item.meta.id), { recursive: true, force: true }); removed.push(item.meta.id); freed += item.size; total -= item.size; item.gone = true; };
    if (cfg.retentionDays > 0) {
      const cutoff = now - cfg.retentionDays * 86_400_000;
      for (const item of items) if (item.last < cutoff && item.last < keepAfter) await drop(item);
    }
    if (cfg.maxTotalBytes > 0 && total > cfg.maxTotalBytes) {
      for (const item of items.filter((x) => !x.gone).sort((a, b) => a.last - b.last)) {
        if (total <= cfg.maxTotalBytes) break;
        if (item.last >= keepAfter) break;
        await drop(item);
      }
    }
    const result = { scanned: items.length, removed: removed.length, freedBytes: freed, totalBytes: total };
    log("media_cleanup", result);
    return { ...result, removedIds: removed };
  }

  return { config: cfg, get enabled() { return cfg.enabled; }, save, read, fileOf, links, describe, verify, touch, cleanup };
}
