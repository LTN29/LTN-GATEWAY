// SIMI cho Chrome (browser-extension/): khung chat bên cạnh Chrome thật, biết tab đang xem, tự thao tác theo lệnh.
// Kiểm tra: đủ file + manifest MV3 đúng, không có key trong repo, Gateway phục vụ file / danh sách skill,
// bộ tự cập nhật giữ extension mới (không báo người dùng), bộ cài ghi cấu hình riêng từng máy.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";

const root = new URL("../browser-extension/", import.meta.url);
const read = (name) => readFileSync(new URL(name, root), "utf8");
const FILES = ["manifest.json", "service-worker.js", "sidepanel.html", "sidepanel.css", "sidepanel.js", "tools.js", "page.js",
  "options.html", "options.js", "welcome.html", "huong-dan.html", "icon16.png", "icon32.png", "icon48.png", "icon128.png"];

test("extension: manifest MV3 có khung bên cạnh, đủ file, JS hợp lệ, không chứa key", () => {
  const m = JSON.parse(read("manifest.json"));
  assert.equal(m.manifest_version, 3);
  assert.equal(m.side_panel.default_path, "sidepanel.html");
  for (const p of ["sidePanel", "tabs", "scripting", "debugger", "storage"]) assert.ok(m.permissions.includes(p), p);
  assert.match(m.version, /^\d+\.\d+\.\d+$/);
  assert.match(m.key, /^[A-Za-z0-9+/=]{300,}$/, "khoá công khai cố định → ID extension giống nhau trên mọi máy");
  for (const f of FILES) assert.ok(existsSync(new URL(f, root)), f);
  for (const f of FILES.filter((x) => x.endsWith(".js"))) assert.doesNotThrow(() => new vm.Script(read(f), { filename: f }), f);
  assert.ok(!existsSync(new URL("simi-config.js", root)), "simi-config.js (key) chỉ do bộ cài ghi trên từng máy");
  for (const f of FILES.filter((x) => /\.(js|html|json)$/.test(x))) assert.doesNotMatch(read(f), /sk-[A-Za-z0-9]{16,}|LTN_TEAM_API_KEY\s*=\s*["'][^"']+/, f);
});

test("extension: an toàn khi thao tác – không gõ mật khẩu / OTP / số thẻ, dừng ở captcha, duyệt như người", () => {
  const page = read("page.js"); const tools = read("tools.js"); const panel = read("sidepanel.js");
  assert.match(page, /type === 'password'/);
  assert.match(page, /one-time-code/);
  assert.match(page, /captcha/i);
  assert.match(tools, /MIN_NAV_GAP = 1500/);
  assert.match(panel, /captcha[^\n]*DỪNG/);
  assert.match(panel, /Không gõ mật khẩu, mã OTP, số thẻ/);
});

test("Gateway: phục vụ file extension, danh sách file, danh sách skill; bộ tự cập nhật có extension", async () => {
  const hash = (v) => createHash("sha256").update(v).digest("hex");
  const dir = await mkdtemp(join(tmpdir(), "ltn-simi-chrome-"));
  const memoryDir = join(dir, "memory"); await mkdir(memoryDir, { recursive: true });
  await writeFile(join(memoryDir, "COMPANY.md"), "# COMPANY\n");
  await writeFile(join(dir, "teams.json"), JSON.stringify({ teams: [{ code: "IT", displayName: "IT", keyHash: hash("k"), memoryFile: "IT.md", enabled: true }] }));
  await writeFile(join(dir, "users.json"), JSON.stringify({ version: 1, users: {} }));
  Object.assign(process.env, {
    TEAMS_FILE: join(dir, "teams.json"), LTN_USERS_CONFIG_FILE: join(dir, "users.json"), MEMORY_DIR: memoryDir, MEMORY_UPDATE_ENABLED: "false",
    DEVICE_UPDATES_FILE: join(dir, "devices.json"), UPSTREAM_BASE_URL: "http://127.0.0.1:9", LTN_LEGACY_TEAM_KEYS_ENABLED: "true"
  });
  delete process.env.SIMI_AUTO_UPDATE_ENABLED;
  const server = await import(`../src/server.mjs?ext=${Date.now()}`);
  assert.deepEqual(server.browserExtensionFiles, FILES);
  const gateway = server.createGatewayServer();
  const port = await new Promise((r) => gateway.listen(0, "127.0.0.1", () => r(gateway.address().port)));
  const base = `http://127.0.0.1:${port}`;
  try {
    const list = await (await fetch(`${base}/install/browser-extension/files.txt`)).text();
    assert.deepEqual(list.trim().split("\n"), FILES);
    const icon = await fetch(`${base}/install/browser-extension/icon48.png`);
    assert.equal(icon.status, 200); assert.equal(icon.headers.get("content-type"), "image/png");
    assert.deepEqual([...new Uint8Array(await icon.arrayBuffer()).slice(1, 4)], [0x50, 0x4e, 0x47], "ảnh PNG gửi nguyên byte");
    assert.equal((await fetch(`${base}/install/browser-extension/sidepanel.css`)).headers.get("content-type"), "text/css; charset=utf-8");
    assert.equal((await fetch(`${base}/install/browser-extension/simi-config.js`)).status, 404);
    const skills = await (await fetch(`${base}/install/skills/index.json`)).json();
    const web = skills.find((s) => s.name === "simi-tim-kiem-web");
    assert.ok(web && web.label === "Tìm trên web" && web.description.length > 0);
    const manifest = await (await fetch(`${base}/install/manifest.json`)).json();
    const targets = manifest.files.map((f) => f.target);
    for (const f of FILES) assert.ok(targets.includes(`browser-extension/${f}`), f);
    assert.ok(!targets.includes("browser-extension/simi-config.js"));
  } finally {
    gateway.close();
  }
});

test("tự cập nhật: nhận file extension, chặn đường dẫn lạ, không làm phiền người dùng", async () => {
  const { safeTarget, notificationFor } = await import(`../scripts/auto-update.mjs?ext=${Date.now()}`);
  const home = await mkdtemp(join(tmpdir(), "ltn-simi-home-"));
  assert.ok(safeTarget(home, "browser-extension/sidepanel.js"));
  assert.ok(safeTarget(home, "browser-extension/icon128.png"));
  assert.equal(safeTarget(home, "browser-extension/../evil.js"), null);
  assert.equal(safeTarget(home, "browser-extension/simi.exe"), null);
  assert.equal(notificationFor({ updated: ["browser-extension/sidepanel.js", "browser-extension/page.js"] }), null);
  assert.equal(notificationFor({ updated: ["browser-extension/page.js", "skills/simi/SKILL.md"] }).needsRestart, false);
});

test("bộ cài: tải theo files.txt, lỗi tải extension không làm dừng cài, ghi simi-config.js riêng từng máy", () => {
  const ps = readFileSync(new URL("../scripts/install-codex-windows.ps1", import.meta.url), "utf8");
  const sh = readFileSync(new URL("../scripts/install-codex-unix.sh", import.meta.url), "utf8");
  for (const s of [ps, sh]) {
    assert.match(s, /install\/browser-extension\/files\.txt/);
    assert.match(s, /simi-config\.js/);
    assert.match(s, /SIMI cho Chrome/);
    assert.doesNotMatch(s, /popup\.html/);
  }
  assert.match(ps, /Write-SimiChromeConfig -CodexHome \$codexHome -GatewayBaseUrl \$GatewayBaseUrl -TeamApiKey \$TeamApiKey -ClientId \$clientId/);
  assert.match(ps, /Write-Warning "SIMI cho Chrome: chưa tải được \$asset/);
  assert.doesNotMatch(sh, /die_code 32 "Khong the tai browser extension asset/);
});
