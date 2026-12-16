#!/usr/bin/env node
// Bảng tốc độ từ log JSON của Gateway (stdout của dịch vụ LTNGateway): trung vị / p90 từng khâu, trước – sau khi cập nhật.
//   node scripts/report-latency.mjs D:\LTN-GATEWAY\logs\gateway.log
//   node scripts/report-latency.mjs gateway.log --since 2026-12-16T00:00 --until 2026-12-17T00:00
//   node scripts/report-latency.mjs gateway.log --user sale-ngoc
//   node scripts/report-latency.mjs %USERPROFILE%\.codex\logs\simi-image.jsonl   (log công cụ ảnh trên máy người dùng)
// In thêm: request đứng lâu ở khâu nào (request_slow_stage), người dùng đóng kết nối giữa chừng (request_client_closed),
// và request qua bước xác thực rồi không có dòng kết thúc (như 22:51:58) – kèm khâu cuối cùng thấy được.
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : ""; };
const files = args.filter((a, i) => !a.startsWith("--") && !(i > 0 && args[i - 1].startsWith("--")));
if (!files.length) { console.log("Cách dùng: node scripts/report-latency.mjs <file log> [--since ISO] [--until ISO] [--user id]"); process.exit(0); }
const since = opt("since") ? Date.parse(opt("since")) : -Infinity;
const until = opt("until") ? Date.parse(opt("until")) : Infinity;
const user = opt("user");

const pct = (xs, p) => { const s = xs.filter(Number.isFinite).sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)] : null; };
const fmt = (v) => (v === null ? "–" : v >= 100 ? Math.round(v).toLocaleString("vi-VN") : String(Math.round(v * 10) / 10).replace(".", ","));

const done = [];
const seen = new Map(); // requestId → { at, path, last }
const slow = []; const closed = []; const failed = [];
const media = []; const imageTool = [];
for (const file of files) {
  const rl = createInterface({ input: createReadStream(file, "utf8"), crlfDelay: Infinity });
  for await (const line of rl) {
    // log công cụ ảnh trên máy người dùng (~/.codex/logs/simi-image.jsonl): {"at":…,"tier":…,"timings":{…}}
    if (line.startsWith("{\"at\"")) {
      let e; try { e = JSON.parse(line); } catch { continue; }
      const at = Date.parse(e.at);
      if (at >= since && at <= until && e.timings) imageTool.push(e);
      continue;
    }
    const i = line.indexOf("{\"timestamp\"");
    if (i < 0) continue;
    let e; try { e = JSON.parse(line.slice(i)); } catch { continue; }
    const at = Date.parse(e.timestamp);
    if (!(at >= since && at <= until)) continue;
    if (user && e.userId && e.userId !== user) continue;
    const id = e.requestId;
    if (id && e.event === "auth_principal_resolved") seen.set(id, { at: e.timestamp, path: e.path || "?", last: "auth" });
    else if (id && seen.has(id)) seen.get(id).last = e.event;
    if (e.event === "responses_completed" || e.event === "chat_completed") { done.push(e); seen.delete(id); }
    else if (e.event === "capability_completed") { seen.delete(id); if (/^\/v1\/(images|videos)\//.test(e.path || "")) media.push(e); }
    else if (e.event === "request_failed") { failed.push(e); seen.delete(id); }
    else if (e.event === "request_slow_stage") slow.push(e);
    else if (e.event === "request_client_closed") { closed.push(e); }
  }
}

function table(rows, title) {
  if (!rows.length) return;
  const stageNames = [...new Set(rows.flatMap((r) => Object.keys(r.stagesMs || {})))];
  const cols = [
    ["gatewayMs", (r) => r.gatewayMs], ...stageNames.map((s) => [`  ${s}`, (r) => r.stagesMs?.[s] ?? 0]),
    ["upstreamFirstByteMs", (r) => r.upstreamFirstByteMs], ["firstTokenMs", (r) => r.firstTokenMs], ["latencyMs", (r) => r.latencyMs],
    ["requestBytes", (r) => r.requestBytes], ["upstreamBytes", (r) => r.upstreamBytes], ["toolsDefined", (r) => r.toolsDefined], ["toolsSent", (r) => r.toolsSent]
  ];
  console.log(`\n## ${title} – ${rows.length} request`);
  console.log("| chỉ số | trung vị | p90 | lớn nhất |\n|---|---:|---:|---:|");
  for (const [name, f] of cols) {
    const xs = rows.map(f).filter(Number.isFinite);
    if (!xs.length) continue;
    console.log(`| ${name} | ${fmt(pct(xs, 50))} | ${fmt(pct(xs, 90))} | ${fmt(Math.max(...xs))} |`);
  }
}

const responses = done.filter((e) => e.event === "responses_completed");
table(responses.filter((e) => !e.toolStep && !(e.toolResults || []).length), "Responses – lượt mới (tin người dùng)");
table(responses.filter((e) => e.toolStep), "Responses – bước sau công cụ");
table(done.filter((e) => e.event === "chat_completed"), "Chat Completions");

// Ảnh / video qua Gateway: thời gian theo model, tách khâu nhận ảnh gốc (bodyReadMs) và chờ 9Router (upstreamHeadersMs)
if (media.length) {
  const groups = new Map();
  for (const e of media) { const k = `${e.path} · ${e.model || "?"}`; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(e); }
  console.log(`\n## Ảnh / video qua Gateway – ${media.length} request`);
  console.log("| đường · model | số lần | lỗi | latencyMs trung vị | p90 | bodyReadMs trung vị | upstreamHeadersMs trung vị | requestBytes trung vị |\n|---|---:|---:|---:|---:|---:|---:|---:|");
  for (const [k, rows] of [...groups].sort((a, b) => b[1].length - a[1].length)) {
    const ok = rows.filter((e) => e.status < 400);
    const col = (f) => fmt(pct(ok.map(f).filter(Number.isFinite), 50));
    console.log(`| ${k} | ${rows.length} | ${rows.length - ok.length} | ${col((e) => e.latencyMs)} | ${fmt(pct(ok.map((e) => e.latencyMs), 90))} | ${col((e) => e.bodyReadMs)} | ${col((e) => e.upstreamHeadersMs)} | ${col((e) => e.requestBytes)} |`);
  }
}
// Công cụ ảnh trên máy người dùng: từng lớp (đọc ảnh gốc, chọn model, vẽ, lưu, tự kiểm tra)
if (imageTool.length) {
  const groups = new Map();
  for (const e of imageTool) { const k = `${e.tier || "?"} · ${e.mode || "?"}${e.task ? ` · ${e.task}` : ""}`; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(e); }
  const layers = ["source_ms", "models_ms", "draw_ms", "save_ms", "check_ms", "total_ms"];
  console.log(`\n## Công cụ ảnh (simi-image.jsonl) – ${imageTool.length} lần`);
  console.log(`| mức · kiểu | số lần | lỗi | ${layers.map((l) => `${l} trung vị / p90`).join(" | ")} | tự kiểm tra đạt |\n|---|---:|---:|${layers.map(() => "---:").join("|")}|---:|`);
  for (const [k, rows] of groups) {
    const ok = rows.filter((e) => e.ok);
    const cells = layers.map((l) => { const xs = ok.map((e) => e.timings?.[l]).filter(Number.isFinite); return xs.length ? `${fmt(pct(xs, 50))} / ${fmt(pct(xs, 90))}` : "–"; });
    const checked = ok.filter((e) => e.check && e.check.ok !== null && e.check.ok !== undefined);
    console.log(`| ${k} | ${rows.length} | ${rows.length - ok.length} | ${cells.join(" | ")} | ${checked.length ? `${checked.filter((e) => e.check.ok).length}/${checked.length}` : "–"} |`);
  }
}

if (slow.length) {
  console.log("\n## Request đứng lâu ở 1 khâu (request_slow_stage)");
  const by = new Map(); for (const e of slow) by.set(e.stage, (by.get(e.stage) || 0) + 1);
  for (const [k, v] of by) console.log(`- ${k}: ${v} lần`);
}
if (closed.length) {
  console.log("\n## Người dùng đóng kết nối trước khi Gateway gọi model (request_client_closed)");
  const by = new Map(); for (const e of closed) by.set(e.stage, (by.get(e.stage) || 0) + 1);
  for (const [k, v] of by) console.log(`- khâu ${k}: ${v} lần`);
}
if (failed.length) {
  console.log("\n## request_failed theo khâu");
  const by = new Map(); for (const e of failed) { const k = `${e.path || "?"} · ${e.stage || "?"} · ${String(e.error || "").slice(0, 60)}`; by.set(k, (by.get(k) || 0) + 1); }
  for (const [k, v] of [...by].sort((a, b) => b[1] - a[1]).slice(0, 20)) console.log(`- ${k}: ${v}`);
}
const orphans = [...seen].filter(([, v]) => !/^\/v1\/lobby|\/v1\/models|\/v1\/codex\/|\/auto-update|\/v1\/browser/.test(v.path));
if (orphans.length) {
  console.log("\n## Qua xác thực rồi không có dòng kết thúc (request treo / mất)");
  for (const [id, v] of orphans.slice(0, 30)) console.log(`- ${v.at} · ${id} · ${v.path} · dòng cuối: ${v.last}`);
}
