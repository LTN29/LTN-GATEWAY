// Báo cáo tốc độ có phần ảnh: log Gateway (capability_completed) + log công cụ ảnh trên máy người dùng (simi-image.jsonl)
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("report-latency: bảng ảnh theo model + bảng từng lớp của công cụ ảnh; request ảnh xong không bị coi là treo", () => {
  const dir = mkdtempSync(join(tmpdir(), "rl-img-"));
  const gw = join(dir, "gateway.log"); const img = join(dir, "simi-image.jsonl");
  writeFileSync(gw, [
    { timestamp: "2026-12-17T01:00:00.000Z", event: "auth_principal_resolved", requestId: "a1", path: "/v1/images/generations" },
    { timestamp: "2026-12-17T01:00:24.000Z", event: "capability_completed", requestId: "a1", path: "/v1/images/generations", status: 200, latencyMs: 24000, model: "cx/gpt-image-2.6-flare", requestBytes: 70000, bodyReadMs: 120, upstreamHeadersMs: 23800 }
  ].map((e) => JSON.stringify(e)).join("\n") + "\n");
  writeFileSync(img, [26000, 22000, 33000].map((t) => JSON.stringify({ at: "2026-12-17T01:00:00.000Z", ok: true, tier: "balanced", task: "recolor", mode: "edit", timings: { draw_ms: t - 4000, check_ms: 3900, total_ms: t }, check: { ok: true } })).join("\n") + "\n");
  const out = execFileSync(process.execPath, [join(import.meta.dirname, "..", "scripts", "report-latency.mjs"), gw, img], { encoding: "utf8" });
  assert.match(out, /Ảnh \/ video qua Gateway – 1 request/);
  assert.match(out, /\/v1\/images\/generations · cx\/gpt-image-2\.6-flare \| 1 \| 0 \| 24\.000/);
  assert.match(out, /Công cụ ảnh \(simi-image\.jsonl\) – 3 lần/);
  assert.match(out, /balanced · edit · recolor \| 3 \| 0 \|.*26\.000 \/ 33\.000 \| 3\/3/);
  assert.doesNotMatch(out, /request treo/);
});
