// Skill ngắn + tài liệu đọc khi cần (skills/<tên>/references/*.md): Gateway phục vụ + đưa vào bộ tự cập nhật,
// máy người dùng nhận file theo thư mục skill đã có, không nhận đường dẫn lạ.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const sha = (text) => createHash("sha256").update(text).digest("hex");

test("Gateway: phục vụ references của skill và đưa vào manifest tự cập nhật", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ltn-skill-ref-"));
  const memoryDir = join(dir, "memory"); await mkdir(memoryDir, { recursive: true });
  await writeFile(join(memoryDir, "COMPANY.md"), "# COMPANY\n");
  await writeFile(join(dir, "teams.json"), JSON.stringify({ teams: [{ code: "IT", displayName: "IT", keyHash: sha("k"), memoryFile: "IT.md", enabled: true }] }));
  await writeFile(join(dir, "users.json"), JSON.stringify({ version: 1, users: {} }));
  Object.assign(process.env, {
    TEAMS_FILE: join(dir, "teams.json"), LTN_USERS_CONFIG_FILE: join(dir, "users.json"), MEMORY_DIR: memoryDir, MEMORY_UPDATE_ENABLED: "false",
    DEVICE_UPDATES_FILE: join(dir, "devices.json"), UPSTREAM_BASE_URL: "http://127.0.0.1:9"
  });
  delete process.env.SIMI_AUTO_UPDATE_ENABLED;
  const server = await import(`../src/server.mjs?ref=${Date.now()}`);
  const gateway = server.createGatewayServer();
  const port = await new Promise((r) => gateway.listen(0, "127.0.0.1", () => r(gateway.address().port)));
  const base = `http://127.0.0.1:${port}`;
  try {
    const ref = await fetch(`${base}/install/skills/simi-tao-anh/references/khoi-lenh.md`);
    assert.equal(ref.status, 200);
    assert.match(ref.headers.get("content-type"), /^text\/markdown/);
    const body = await ref.text();
    assert.equal(body, readFileSync(new URL("../vendor/9router-skills/simi-tao-anh/references/khoi-lenh.md", import.meta.url), "utf8"));
    assert.match(body, /ltn-codex-token/);
    assert.equal((await fetch(`${base}/install/skills/simi-tao-anh/references/khong-co.md`)).status, 404);
    const manifest = await (await fetch(`${base}/install/manifest.json`)).json();
    const entry = manifest.files.find((f) => f.target === "skills/simi-tao-anh/references/khoi-lenh.md");
    assert.ok(entry, "có trong manifest");
    assert.equal(entry.sha256, sha(body));
  } finally { gateway.close(); }
});

test("tự cập nhật: nhận references của skill đã cài (tự tạo thư mục), bỏ qua skill chưa cài, chặn đường dẫn lạ", async () => {
  const home = await mkdtemp(join(tmpdir(), "simi-ref-home-"));
  await mkdir(join(home, "skills", "simi-tao-anh"), { recursive: true });
  await writeFile(join(home, "skills", "simi-tao-anh", "SKILL.md"), "old");
  await writeFile(join(home, "ltn-installer-version"), "3");
  const files = [
    { url: "/install/skills/simi-tao-anh/SKILL.md", target: "skills/simi-tao-anh/SKILL.md", sha256: sha("new skill") },
    { url: "/install/skills/simi-tao-anh/references/khoi-lenh.md", target: "skills/simi-tao-anh/references/khoi-lenh.md", sha256: sha("khoi lenh") },
    { url: "/install/skills/chua-cai/references/x.md", target: "skills/chua-cai/references/x.md", sha256: sha("x") }
  ];
  const routes = {
    "/install/manifest.json": JSON.stringify({ object: "simi.auto_update.manifest", installerVersion: 3, bundleVersion: "0123456789abcdef", files }),
    "/install/skills/simi-tao-anh/SKILL.md": "new skill", "/install/skills/simi-tao-anh/references/khoi-lenh.md": "khoi lenh", "/install/skills/chua-cai/references/x.md": "x"
  };
  const srv = http.createServer((req, res) => { const b = routes[req.url]; if (b === undefined) { res.writeHead(404).end(); return; } res.writeHead(200); res.end(b); });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  try {
    process.env.CODEX_HOME = home;
    process.env.LTN_GATEWAY_BASE_URL = `http://127.0.0.1:${srv.address().port}/v1`;
    const mod = await import(`../scripts/auto-update.mjs?ref=${Date.now()}`);
    assert.ok(mod.safeTarget(home, "skills/simi-tao-anh/references/khoi-lenh.md"));
    assert.equal(mod.safeTarget(home, "skills/simi-tao-anh/references/../../../x.md"), null);
    assert.equal(mod.safeTarget(home, "skills/simi-tao-anh/references/run.ps1"), null);
    assert.equal(mod.safeTarget(home, "skills/simi-tao-anh/other/x.md"), null);
    const status = await mod.runAutoUpdate();
    assert.equal(status.error, undefined, JSON.stringify(status));
    assert.deepEqual(status.updated.sort(), ["skills/simi-tao-anh/SKILL.md", "skills/simi-tao-anh/references/khoi-lenh.md"]);
    assert.equal(await readFile(join(home, "skills", "simi-tao-anh", "references", "khoi-lenh.md"), "utf8"), "khoi lenh");
    assert.equal(existsSync(join(home, "skills", "chua-cai")), false, "skill chưa cài không bị thêm");
  } finally {
    srv.close();
    delete process.env.CODEX_HOME; delete process.env.LTN_GATEWAY_BASE_URL;
  }
});
