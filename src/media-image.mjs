// Xử lý ảnh thuần JavaScript (không thêm thư viện / dịch vụ ngoài): đọc kích thước PNG / JPEG / WebP / GIF,
// giải mã PNG (zlib có sẵn của Node), thu nhỏ trung bình vùng, mã hoá JPEG baseline 4:2:0 và PNG.
// Dùng để tạo bản xem trước / bản nhẹ cho ảnh do công cụ tạo. Chạy trong worker_threads (media-worker.mjs)
// để không chặn Gateway. Ảnh gốc JPEG / WebP / GIF: chỉ đọc kích thước, không tạo bản nhẹ (giải mã các định dạng này
// bằng JS thuần quá nặng – xem báo cáo).
import { deflateSync, inflateSync } from "node:zlib";

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export function imageType(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf.subarray(0, 8).equals(PNG_SIG)) return "png";
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpeg";
  if (buf.toString("latin1", 0, 4) === "RIFF" && buf.toString("latin1", 8, 12) === "WEBP") return "webp";
  if (buf.toString("latin1", 0, 4) === "GIF8") return "gif";
  return null;
}

export const MIME = { png: "image/png", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" };
export const EXT = { png: "png", jpeg: "jpg", webp: "webp", gif: "gif" };

// kích thước ảnh từ phần đầu file (không giải mã)
export function imageDimensions(buf) {
  const type = imageType(buf);
  try {
    if (type === "png") return { type, width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    if (type === "gif") return { type, width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
    if (type === "webp") {
      const chunk = buf.toString("latin1", 12, 16);
      if (chunk === "VP8X") return { type, width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
      if (chunk === "VP8L") { const b = buf.readUInt32LE(21); return { type, width: 1 + (b & 0x3fff), height: 1 + ((b >> 14) & 0x3fff) }; }
      if (chunk === "VP8 ") return { type, width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
    }
    if (type === "jpeg") {
      let pos = 2;
      while (pos + 9 < buf.length) {
        if (buf[pos] !== 0xff) { pos += 1; continue; }
        const marker = buf[pos + 1];
        if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { pos += 2; continue; }
        const len = buf.readUInt16BE(pos + 2);
        if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
          return { type, width: buf.readUInt16BE(pos + 7), height: buf.readUInt16BE(pos + 5) };
        }
        pos += 2 + len;
      }
    }
  } catch { /* hỏng phần đầu */ }
  return type ? { type, width: 0, height: 0 } : null;
}

// ---------- PNG ----------
export function decodePng(buf) {
  if (imageType(buf) !== "png") throw new Error("không phải PNG");
  let pos = 8; let width = 0; let height = 0; let depth = 0; let ctype = 0; let interlace = 0;
  let palette = null; let trns = null; const idat = [];
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString("latin1", pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === "IHDR") { width = data.readUInt32BE(0); height = data.readUInt32BE(4); depth = data[8]; ctype = data[9]; interlace = data[12]; }
    else if (type === "PLTE") palette = data;
    else if (type === "tRNS") trns = data;
    else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
    pos += 12 + len;
  }
  if (!width || !height || width * height > 64_000_000) throw new Error("PNG không hợp lệ hoặc quá lớn");
  if (interlace) throw new Error("PNG xen kẽ (interlace) chưa hỗ trợ");
  const samples = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ctype];
  if (!samples || ![1, 2, 4, 8, 16].includes(depth)) throw new Error("kiểu PNG chưa hỗ trợ");
  const raw = inflateSync(Buffer.concat(idat));
  const bits = samples * depth;
  const bpp = Math.max(1, bits >> 3);
  const stride = Math.ceil((width * bits) / 8);
  if (raw.length < (stride + 1) * height) throw new Error("PNG thiếu dữ liệu");
  const lines = Buffer.alloc(stride * height);
  let prev = Buffer.alloc(stride);
  for (let y = 0, p = 0; y < height; y++) {
    const filter = raw[p++];
    const cur = lines.subarray(y * stride, (y + 1) * stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? cur[x - bpp] : 0; const b = prev[x]; const c = x >= bpp ? prev[x - bpp] : 0;
      let v = raw[p + x];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) { const pp = a + b - c; const pa = Math.abs(pp - a); const pb = Math.abs(pp - b); const pc = Math.abs(pp - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      else if (filter !== 0) throw new Error("bộ lọc PNG lạ");
      cur[x] = v & 255;
    }
    p += stride; prev = cur;
  }
  const alpha = ctype === 4 || ctype === 6 || !!trns;
  const channels = alpha ? 4 : 3;
  const out = new Uint8Array(width * height * channels);
  const sample = (row, i) => {
    if (depth === 8) return row[i];
    if (depth === 16) return row[i * 2];
    const perByte = 8 / depth; const byte = row[Math.floor(i / perByte)];
    const shift = 8 - depth * ((i % perByte) + 1);
    return (byte >> shift) & ((1 << depth) - 1);
  };
  const scale = depth < 8 && ctype !== 3 ? 255 / ((1 << depth) - 1) : 1;
  const trnsGray = trns && ctype === 0 ? trns.readUInt16BE(0) : -1;
  const trnsRgb = trns && ctype === 2 ? [trns.readUInt16BE(0), trns.readUInt16BE(2), trns.readUInt16BE(4)] : null;
  for (let y = 0; y < height; y++) {
    const row = lines.subarray(y * stride, (y + 1) * stride);
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * channels;
      let r; let g; let b; let a = 255;
      if (ctype === 0) { const v = sample(row, x); r = g = b = Math.round(v * scale); if (v === trnsGray) a = 0; }
      else if (ctype === 2) { r = sample(row, x * 3); g = sample(row, x * 3 + 1); b = sample(row, x * 3 + 2);
        if (trnsRgb && depth === 8 && r === trnsRgb[0] && g === trnsRgb[1] && b === trnsRgb[2]) a = 0; }
      else if (ctype === 3) { const i = sample(row, x); r = palette?.[i * 3] ?? 0; g = palette?.[i * 3 + 1] ?? 0; b = palette?.[i * 3 + 2] ?? 0; if (trns && i < trns.length) a = trns[i]; }
      else if (ctype === 4) { r = g = b = sample(row, x * 2); a = sample(row, x * 2 + 1); }
      else { r = sample(row, x * 4); g = sample(row, x * 4 + 1); b = sample(row, x * 4 + 2); a = sample(row, x * 4 + 3); }
      out[o] = r; out[o + 1] = g; out[o + 2] = b; if (alpha) out[o + 3] = a;
    }
  }
  return { width, height, channels, data: out };
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(buf) { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function pngChunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0); out.write(type, 4, "latin1"); data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

export function encodePng({ width, height, channels, data }) {
  const stride = width * channels;
  const filtered = Buffer.alloc((stride + 1) * height);
  const cand = [0, 1, 2, 3, 4].map(() => Buffer.alloc(stride));
  for (let y = 0; y < height; y++) {
    const cur = data.subarray(y * stride, (y + 1) * stride);
    const prev = y ? data.subarray((y - 1) * stride, y * stride) : null;
    let best = 0; let bestSum = Infinity;
    for (let f = 0; f < 5; f++) {
      const out = cand[f]; let sum = 0;
      for (let x = 0; x < stride; x++) {
        const a = x >= channels ? cur[x - channels] : 0; const b = prev ? prev[x] : 0; const c = prev && x >= channels ? prev[x - channels] : 0;
        let pred = 0;
        if (f === 1) pred = a; else if (f === 2) pred = b; else if (f === 3) pred = (a + b) >> 1;
        else if (f === 4) { const pp = a + b - c; const pa = Math.abs(pp - a); const pb = Math.abs(pp - b); const pc = Math.abs(pp - c); pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
        const v = (cur[x] - pred) & 255; out[x] = v; sum += v < 128 ? v : 256 - v;
      }
      if (sum < bestSum) { bestSum = sum; best = f; }
    }
    filtered[y * (stride + 1)] = best;
    cand[best].copy(filtered, y * (stride + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = channels === 4 ? 6 : 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([PNG_SIG, pngChunk("IHDR", ihdr), pngChunk("IDAT", deflateSync(filtered, { level: 9 })), pngChunk("IEND", Buffer.alloc(0))]);
}

// ---------- thu nhỏ: trung bình theo vùng (box), có xét kênh trong suốt ----------
function weights(src, dst) {
  const scale = src / dst; const list = [];
  for (let i = 0; i < dst; i++) {
    const s0 = i * scale; const s1 = (i + 1) * scale; const w = [];
    for (let j = Math.floor(s0); j < Math.min(src, Math.ceil(s1)); j++) {
      const part = Math.min(s1, j + 1) - Math.max(s0, j);
      if (part > 0) w.push(j, part / scale);
    }
    list.push(w);
  }
  return list;
}
export function resizeToFit(img, maxSide) {
  const { width, height, channels, data } = img;
  const factor = Math.max(width, height) / maxSide;
  if (factor <= 1) return img;
  const ow = Math.max(1, Math.round(width / factor)); const oh = Math.max(1, Math.round(height / factor));
  const wx = weights(width, ow); const wy = weights(height, oh);
  const alpha = channels === 4;
  // nhân trước với alpha để viền vùng trong suốt không bị lem màu
  const mid = new Float32Array(ow * height * channels);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < ow; x++) {
      const w = wx[x]; let r = 0; let g = 0; let b = 0; let a = 0;
      for (let k = 0; k < w.length; k += 2) {
        const i = (y * width + w[k]) * channels; const f = w[k + 1];
        if (alpha) { const av = data[i + 3] * f; r += data[i] * av; g += data[i + 1] * av; b += data[i + 2] * av; a += av; }
        else { r += data[i] * f; g += data[i + 1] * f; b += data[i + 2] * f; }
      }
      const o = (y * ow + x) * channels;
      mid[o] = r; mid[o + 1] = g; mid[o + 2] = b; if (alpha) mid[o + 3] = a;
    }
  }
  const out = new Uint8Array(ow * oh * channels);
  for (let y = 0; y < oh; y++) {
    const w = wy[y];
    for (let x = 0; x < ow; x++) {
      let r = 0; let g = 0; let b = 0; let a = 0;
      for (let k = 0; k < w.length; k += 2) {
        const i = (w[k] * ow + x) * channels; const f = w[k + 1];
        r += mid[i] * f; g += mid[i + 1] * f; b += mid[i + 2] * f; if (alpha) a += mid[i + 3] * f;
      }
      const o = (y * ow + x) * channels;
      if (alpha) {
        if (a > 0) { out[o] = Math.min(255, Math.round(r / a)); out[o + 1] = Math.min(255, Math.round(g / a)); out[o + 2] = Math.min(255, Math.round(b / a)); }
        out[o + 3] = Math.min(255, Math.round(a));
      } else { out[o] = Math.round(r); out[o + 1] = Math.round(g); out[o + 2] = Math.round(b); }
    }
  }
  return { width: ow, height: oh, channels, data: out };
}

export function hasTransparency(img) {
  if (img.channels !== 4) return false;
  for (let i = 3; i < img.data.length; i += 4) if (img.data[i] < 250) return true;
  return false;
}
export function dropAlpha(img) {
  if (img.channels === 3) return img;
  const out = new Uint8Array(img.width * img.height * 3);
  for (let i = 0, j = 0; i < img.data.length; i += 4, j += 3) {
    const a = img.data[i + 3] / 255;
    out[j] = Math.round(img.data[i] * a + 255 * (1 - a)); out[j + 1] = Math.round(img.data[i + 1] * a + 255 * (1 - a)); out[j + 2] = Math.round(img.data[i + 2] * a + 255 * (1 - a));
  }
  return { width: img.width, height: img.height, channels: 3, data: out };
}

// ---------- JPEG baseline (YCbCr 4:2:0, bảng lượng tử / Huffman chuẩn Annex K) ----------
const ZIGZAG = [0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63];
const Q_LUMA = [16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62,
  18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99];
const Q_CHROMA = [17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99, 47, 66, 99, 99, 99, 99, 99, 99,
  ...new Array(32).fill(99)];
const DC_LUMA_BITS = [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0];
const DC_CHROMA_BITS = [0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0];
const DC_VALS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const AC_LUMA_BITS = [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d];
const AC_LUMA_VALS = [0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07, 0x22, 0x71, 0x14, 0x32,
  0x81, 0x91, 0xa1, 0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0, 0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a,
  0x25, 0x26, 0x27, 0x28, 0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55,
  0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85,
  0x86, 0x87, 0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2,
  0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8,
  0xd9, 0xda, 0xe1, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa];
const AC_CHROMA_BITS = [0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 0x77];
const AC_CHROMA_VALS = [0x00, 0x01, 0x02, 0x03, 0x11, 0x04, 0x05, 0x21, 0x31, 0x06, 0x12, 0x41, 0x51, 0x07, 0x61, 0x71, 0x13, 0x22, 0x32, 0x81,
  0x08, 0x14, 0x42, 0x91, 0xa1, 0xb1, 0xc1, 0x09, 0x23, 0x33, 0x52, 0xf0, 0x15, 0x62, 0x72, 0xd1, 0x0a, 0x16, 0x24, 0x34, 0xe1, 0x25, 0xf1, 0x17,
  0x18, 0x19, 0x1a, 0x26, 0x27, 0x28, 0x29, 0x2a, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54,
  0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x82, 0x83,
  0x84, 0x85, 0x86, 0x87, 0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9,
  0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6,
  0xd7, 0xd8, 0xd9, 0xda, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa];

function huffTable(bits, vals) {
  if (bits.reduce((a, b) => a + b, 0) !== vals.length) throw new Error("bảng Huffman sai");
  const table = new Map(); let code = 0; let k = 0;
  for (let len = 1; len <= 16; len++) {
    for (let i = 0; i < bits[len - 1]; i++) table.set(vals[k++], [code++, len]);
    code <<= 1;
  }
  return table;
}
const HUFF = { dcY: huffTable(DC_LUMA_BITS, DC_VALS), acY: huffTable(AC_LUMA_BITS, AC_LUMA_VALS), dcC: huffTable(DC_CHROMA_BITS, DC_VALS), acC: huffTable(AC_CHROMA_BITS, AC_CHROMA_VALS) };
const COS = (() => { const t = new Float64Array(64); for (let x = 0; x < 8; x++) for (let u = 0; u < 8; u++) t[x * 8 + u] = Math.cos(((2 * x + 1) * u * Math.PI) / 16); return t; })();
const C0 = 1 / Math.SQRT2;

function scaledQuant(base, quality) {
  const q = Math.max(1, Math.min(100, Math.round(quality)));
  const s = q < 50 ? 5000 / q : 200 - q * 2;
  return base.map((v) => Math.max(1, Math.min(255, Math.floor((v * s + 50) / 100))));
}

class BitWriter {
  constructor() { this.bytes = []; this.acc = 0; this.n = 0; }
  write(code, len) {
    for (let i = len - 1; i >= 0; i--) {
      this.acc = (this.acc << 1) | ((code >> i) & 1); this.n++;
      if (this.n === 8) { this.bytes.push(this.acc); if (this.acc === 0xff) this.bytes.push(0); this.acc = 0; this.n = 0; }
    }
  }
  flush() { if (this.n) this.write((1 << (8 - this.n)) - 1, 8 - this.n); }
}

function bitLength(v) { let a = Math.abs(v); let n = 0; while (a) { n++; a >>= 1; } return n; }

export function encodeJpeg({ width, height, channels, data }, quality = 82) {
  const qY = scaledQuant(Q_LUMA, quality); const qC = scaledQuant(Q_CHROMA, quality);
  const out = new BitWriter();
  const block = new Float64Array(64); const tmp = new Float64Array(64); const coef = new Int32Array(64);
  const pred = { Y: 0, Cb: 0, Cr: 0 };
  const px = (x, y) => { const xx = Math.min(width - 1, x); const yy = Math.min(height - 1, y); return (yy * width + xx) * channels; };
  const encodeBlock = (q, dc, ac, comp) => {
    // DCT 2 chiều tách hàng / cột
    for (let y = 0; y < 8; y++) for (let u = 0; u < 8; u++) { let s = 0; for (let x = 0; x < 8; x++) s += block[y * 8 + x] * COS[x * 8 + u]; tmp[y * 8 + u] = s * (u === 0 ? C0 : 1); }
    for (let u = 0; u < 8; u++) for (let v = 0; v < 8; v++) { let s = 0; for (let y = 0; y < 8; y++) s += tmp[y * 8 + u] * COS[y * 8 + v]; const f = (s * (v === 0 ? C0 : 1)) / 4; coef[v * 8 + u] = Math.round(f / q[v * 8 + u]); }
    const diff = coef[0] - pred[comp]; pred[comp] = coef[0];
    const cat = bitLength(diff); const [dcode, dlen] = dc.get(cat); out.write(dcode, dlen);
    if (cat) out.write(diff < 0 ? diff + (1 << cat) - 1 : diff, cat);
    let run = 0;
    for (let k = 1; k < 64; k++) {
      const v = coef[ZIGZAG[k]];
      if (!v) { run++; continue; }
      while (run > 15) { const [c, l] = ac.get(0xf0); out.write(c, l); run -= 16; }
      const size = bitLength(v); const [c, l] = ac.get((run << 4) | size); out.write(c, l);
      out.write(v < 0 ? v + (1 << size) - 1 : v, size); run = 0;
    }
    if (run) { const [c, l] = ac.get(0x00); out.write(c, l); }
  };
  const Y = (i) => 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2] - 128;
  const Cb = (i) => -0.168736 * data[i] - 0.331264 * data[i + 1] + 0.5 * data[i + 2];
  const Cr = (i) => 0.5 * data[i] - 0.418688 * data[i + 1] - 0.081312 * data[i + 2];
  for (let my = 0; my < height; my += 16) {
    for (let mx = 0; mx < width; mx += 16) {
      for (const [ox, oy] of [[0, 0], [8, 0], [0, 8], [8, 8]]) {
        for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) block[y * 8 + x] = Y(px(mx + ox + x, my + oy + y));
        encodeBlock(qY, HUFF.dcY, HUFF.acY, "Y");
      }
      for (const [fn, comp] of [[Cb, "Cb"], [Cr, "Cr"]]) {
        for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
          const sx = mx + x * 2; const sy = my + y * 2;
          block[y * 8 + x] = (fn(px(sx, sy)) + fn(px(sx + 1, sy)) + fn(px(sx, sy + 1)) + fn(px(sx + 1, sy + 1))) / 4;
        }
        encodeBlock(qC, HUFF.dcC, HUFF.acC, comp);
      }
    }
  }
  out.flush();
  const seg = (marker, body) => { const b = Buffer.alloc(4 + body.length); b[0] = 0xff; b[1] = marker; b.writeUInt16BE(body.length + 2, 2); Buffer.from(body).copy(b, 4); return b; };
  const dqt = [0, ...ZIGZAG.map((i) => qY[i]), 1, ...ZIGZAG.map((i) => qC[i])];
  const sof = [8, height >> 8, height & 255, width >> 8, width & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1];
  const dht = [0x00, ...DC_LUMA_BITS, ...DC_VALS, 0x10, ...AC_LUMA_BITS, ...AC_LUMA_VALS, 0x01, ...DC_CHROMA_BITS, ...DC_VALS, 0x11, ...AC_CHROMA_BITS, ...AC_CHROMA_VALS];
  const sos = [3, 1, 0x00, 2, 0x11, 3, 0x11, 0, 63, 0];
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    seg(0xe0, [0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]),
    seg(0xdb, dqt), seg(0xc0, sof), seg(0xc4, dht), seg(0xda, sos),
    Buffer.from(out.bytes), Buffer.from([0xff, 0xd9])
  ]);
}

// Bản xem trước (hiện trong chat) + bản nhẹ (tải về gửi Zalo / Facebook): ảnh có vùng trong suốt giữ PNG, còn lại JPEG.
export function makeVariants(buf, { previewPx = 768, lightPx = 2048, previewQuality = 78, lightQuality = 86 } = {}) {
  if (imageType(buf) !== "png") return null;
  const img = decodePng(buf);
  const alpha = hasTransparency(img);
  // ảnh trong suốt giữ PNG (JPEG không có kênh trong suốt) → bản nhẹ thu về 1280 px mới thật sự nhẹ hơn bản gốc
  const make = (maxSide, quality) => {
    const small = resizeToFit(alpha ? img : dropAlpha(img), alpha ? Math.min(maxSide, 1280) : maxSide);
    const bytes = alpha ? encodePng(small) : encodeJpeg(small, quality);
    return { bytes, type: alpha ? "png" : "jpeg", width: small.width, height: small.height };
  };
  return { preview: make(previewPx, previewQuality), light: make(lightPx, lightQuality) };
}
