import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const installerUrl = new URL(
  "../scripts/install-codex-windows.ps1",
  import.meta.url
);
const bootstrapUrl = new URL(
  "../scripts/install-codex-bootstrap.ps1",
  import.meta.url
);
const browserBridgeUrl = new URL(
  "../scripts/browser-bridge.mjs",
  import.meta.url
);

test("Windows installer remains Combo-first and does not embed model IDs or API keys", async () => {
  const script = await readFile(installerUrl, "utf8");

  assert.match(script, /\/codex\/config/);
  assert.match(script, /\/models/);
  assert.match(script, /owned_by/);
  assert.match(script, /env_key = "LTN_TEAM_API_KEY"/);
  assert.match(script, /env_http_headers = \{ "X-LTN-Client-ID" = "LTN_CLIENT_ID" \}/);
  assert.match(script, /function Install-Managed9RouterSkills/);
  assert.match(script, /install\/skills\/\$skillName\/SKILL\.md/);
  assert.match(script, /NINEROUTER_URL/);
  assert.match(script, /NINEROUTER_KEY/);
  assert.doesNotMatch(script, /combo\/ltn-code-(?:auto|fast|default|power)/);
  assert.doesNotMatch(script, /\^combo\//);
  assert.doesNotMatch(script, /combo\/\$|combo\/\$\{|combo\/\$comboId/);
  const managedRootBlock = script.match(
    /\$managedRootContent = @"([\s\S]*?)"@/
  )?.[1];
  const managedTableBlock = script.match(
    /\$managedTableContent = @"([\s\S]*?)"@/
  )?.[1];
  assert.ok(managedRootBlock);
  assert.ok(managedTableBlock);
  assert.doesNotMatch(managedRootBlock + managedTableBlock, /TeamApiKey/);
  assert.doesNotMatch(managedRootBlock + managedTableBlock, /clientId|\$clientId/);
});

test("Windows installer rejects the Microsoft Store Python alias and installs Python automatically", async () => {
  const script = await readFile(installerUrl, "utf8");

  assert.ok(script.includes("WindowsApps[\\\\/]python"));
  assert.match(script, /Install-WingetPackage -PackageId "Python\.Python\.3\.12"/);
  assert.match(script, /import sys; print\(sys\.executable\)/);
});

test("Windows installer receives a structured JSON result from the TOML validator", async () => {
  const script = await readFile(installerUrl, "utf8");

  assert.match(script, /\$previousErrorActionPreference = \$ErrorActionPreference/);
  assert.match(script, /\$ErrorActionPreference = "Continue"/);
  assert.match(script, /json\.dumps\(result/);
  assert.match(script, /ConvertFrom-Json/);
  assert.match(script, /2>&1/);
  assert.match(script, /\$exitCode = \$LASTEXITCODE/);
  assert.match(script, /type\(exc\)\.__name__/);
  assert.match(script, /config\.toml sau khi ghép không hợp lệ/);
  assert.match(script, /LTN_TOML_VALIDATE_PATH/);
  assert.match(script, /\$validatorPath = "\$tempPath\.py"/);
  assert.doesNotMatch(script, /\$venvPython -c/);
});

test("Windows PowerShell 5 validates TOML inside a Codex path containing spaces", async (t) => {
  const python = resolve(dirname(process.execPath), "..", "..", "python", "python.exe");
  if (!existsSync(python)) {
    t.skip("Bundled Python runtime is unavailable");
    return;
  }
  const installer = await readFile(installerUrl, "utf8");
  const functionSource = installer.match(
    /function Test-TomlConfigContent \{[\s\S]*?\r?\n\}\r?\n\r?\nfunction Install-LocalTools/
  )?.[0].replace(/\r?\nfunction Install-LocalTools$/, "");
  assert.ok(functionSource, "Test-TomlConfigContent function was not found");

  const root = await mkdtemp(join(tmpdir(), "simi validator "));
  const codexHome = join(root, "TUF DASH FX516P", ".codex");
  await mkdir(codexHome, { recursive: true });
  const probePath = join(root, "validate.ps1");
  await writeFile(probePath, [
    '$ErrorActionPreference = "Stop"',
    "Set-StrictMode -Version Latest",
    functionSource,
    `$result = Test-TomlConfigContent -Content 'model = "SIMI-GPT"' -CodexHome '${codexHome.replaceAll("'", "''")}'`,
    "$result | ConvertTo-Json -Compress"
  ].join("\r\n"), "utf8");

  const output = spawnSync("powershell.exe", [
    "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", probePath
  ], {
    encoding: "utf8",
    env: { ...process.env, LTN_PYTHON_PATH: python }
  });
  assert.equal(output.status, 0, output.stderr || output.stdout);
  const result = JSON.parse(output.stdout.trim());
  assert.equal(result.Supported, true);
  assert.equal(result.Valid, true, result.Detail);
});

test("Windows installer supports idempotent repair, key rotation and uninstall cleanup", async () => {
  const script = await readFile(installerUrl, "utf8");

  assert.match(script, /Update-CodexConfig/);
  assert.match(script, /\[switch\]\$Uninstall/);
  assert.match(script, /function Read-InstallerMode/);
  assert.match(script, /Chọn chế độ:/);
  assert.match(script, /1\. Install/);
  assert.match(script, /5\. Update/);
  assert.match(script, /2\. Repair/);
  assert.match(script, /3\. Status/);
  assert.match(script, /4\. Uninstall/);
  assert.match(script, /Nhập 1-5/);
  assert.match(script, /function Show-InstallerStatus/);
  assert.match(script, /function Invoke-LtnUninstall/);
  assert.match(script, /\$Mode -eq "status"/);
  assert.match(script, /\$Mode -eq "uninstall"/);
  assert.match(
    script,
    /SetEnvironmentVariable\("LTN_TEAM_API_KEY", \$null, "User"\)/
  );
  assert.match(
    script,
    /SetEnvironmentVariable\("LTN_CLIENT_ID", \$null, "User"\)/
  );
  assert.match(script, /Get-OrCreateClientId/);
  assert.match(script, /name = "SIMI Gateway"/);
  assert.match(script, /NewGuid\(\)/);
  assert.match(script, /codex-fast\.cmd/);
  assert.match(script, /codex-power\.cmd/);
  assert.match(script, /simi-doc-trang-web/);
  assert.match(script, /simi-trinh-duyet/);
  assert.match(script, /simi-doc-pdf/);
  assert.match(script, /simi-cai-dat/);
  assert.match(script, /muse-tao-anh/);
  assert.match(script, /updatesimi/);
  assert.match(script, /muse-image\.py/);
  assert.match(script, /ltn-muse\.cmd/);
  assert.match(script, /Install-BrowserBridge/);
  assert.match(script, /Install-LocalTools/);
  assert.match(script, /install\/tools\/\$asset/);
  assert.match(script, /browser-bridge\.mjs/);
  assert.match(script, /browser-page\.mjs/);
  assert.match(script, /install\/tools\/browser-page\.mjs/);
  assert.match(script, /browser-cdp\.mjs/);
  assert.match(script, /chrome-debug\.mjs/);
  assert.match(script, /browser-mcp\.mjs/);
  assert.match(script, /spreadsheet-audit\.py/);
  assert.match(script, /openpyxl/);
  assert.match(script, /Browser và các chức năng khác vẫn dùng được/);
  assert.match(script, /\[mcp_servers\.simi_browser\]/);
  assert.match(script, /tool_timeout_sec = 600/);
  assert.match(script, /Browser MCP config:/);
  assert.match(script, /Browser MCP runtime:/);
  assert.match(script, /Remove-Item -LiteralPath \$skillDir -Recurse -Force/);
  assert.match(script, /MCP-only/);
  assert.match(script, /Test-CodexManagedRuntimeConfig/);
  assert.match(script, /mcp get simi_browser --json/);
  assert.match(script, /mcp get simi_browser 2>\$stderrPath/);
  assert.match(script, /model_providers\\\.ltn_gateway\(\?:\\\.auth\)\?/);
  assert.match(script, /Codex config parser:/);
  assert.match(script, /Codex configured provider:/);
  assert.match(script, /\$configChanged/);
  assert.match(script, /Cấu hình không đổi/);
  assert.match(script, /ltn-chrome-debug\.cmd/);
  assert.match(script, /Simi skills:/);
});

test("Windows installer status and uninstall modes do not prompt for API key", async () => {
  const script = await readFile(installerUrl, "utf8");
  const promptIndex = script.indexOf("$TeamApiKey = Read-TeamApiKey");
  const statusIndex = script.indexOf('$Mode -eq "status"');
  const uninstallIndex = script.indexOf('$Mode -eq "uninstall"');

  assert.ok(statusIndex > 0);
  assert.ok(uninstallIndex > 0);
  assert.ok(promptIndex > 0);
  assert.ok(statusIndex < promptIndex);
  assert.ok(uninstallIndex < promptIndex);
  assert.match(script, /Get-Clipboard -Raw -ErrorAction Stop/);
  assert.match(script, /\$Mode -in @\("auto", "profiles"\)/);
});

test("Windows installer validates Combo ID syntax without assuming a combo prefix", async () => {
  const script = await readFile(installerUrl, "utf8");

  assert.match(script, /function Confirm-ComboIdSyntax/);
  assert.match(script, /\$ComboId\.Trim\(\)/);
  assert.match(script, /Length -gt 200/);
  assert.match(script, /\[\\r\\n\]/);
  assert.match(script, /\\x00-\\x08\\x0B\\x0C\\x0E-\\x1F\\x7F/);
  assert.doesNotMatch(script, /notmatch '\^combo\//);

  for (const validId of [
    "SIMI-AI",
    "simi-ai",
    "combo/simi-ai",
    "company.default",
    "LTN_CODE_POWER"
  ]) {
    assert.equal(validId.trim(), validId);
  }
});

test("public bootstrap is pipeline-safe and cleans its fixed HTTPS download", async () => {
  const script = await readFile(bootstrapUrl, "utf8");

  assert.doesNotMatch(script, /\[CmdletBinding\(\)\]/);
  assert.doesNotMatch(script, /^\s*param\s*\(/m);
  assert.match(
    script,
    /\[Uri\]"https:\/\/ai\.simi\.vn\/install\/codex-full\.ps1"/
  );
  assert.match(script, /Scheme -ne "https"/);
  assert.match(script, /Host -ne "ai\.simi\.vn"/);
  assert.match(script, /MaximumRedirection 0/);
  assert.match(script, /Join-Path \$env:TEMP/);
  assert.match(script, /& \$powerShellExecutable/);
  assert.match(script, /-ExecutionPolicy Bypass/);
  assert.match(script, /-File \$tempInstaller/);
  assert.doesNotMatch(script, /^\s*& \$tempInstaller\s*$/m);
  assert.match(script, /finally/);
  assert.match(script, /Remove-Item -LiteralPath \$tempInstaller/);
  assert.doesNotMatch(script, /TeamApiKey|LTN_TEAM_API_KEY/);
});

test("browser bridge reuses the installer-managed client ID without logging page text", async () => {
  const script = await readFile(browserBridgeUrl, "utf8");

  assert.match(script, /LTN_CLIENT_ID_PATH/);
  assert.match(script, /ltn-client-id/);
  assert.doesNotMatch(script, /console\.log\(.*page/);
});

test("installers disable OpenAI Work browser plugins for Gateway API-key logins", async () => {
  const windows = await readFile(installerUrl, "utf8");
  const unix = await readFile(new URL("../scripts/install-codex-unix.sh", import.meta.url), "utf8");

  for (const script of [windows, unix]) {
    assert.match(script, /OpenAI Work browser requires a ChatGPT login/);
    assert.match(script, /plugins\."browser@openai-bundled"/);
    assert.match(script, /plugins\."chrome@openai-bundled"/);
    assert.match(script, /enabled = false/);
  }
  // Must not depend on a ChatGPT auth.json: stale logins still break Work browser.
  assert.doesNotMatch(windows, /if \(-not \(Test-ChatGptCodexAuth/);
  assert.doesNotMatch(unix, /if ! has_chatgpt_codex_auth; then/);
  assert.match(windows, /tool_timeout_sec = 600\$playwrightTable\$workBrowserConfig\r?\n# END LTN CODEX MANAGED TABLES/);
  assert.match(unix, /tool_timeout_sec = 600\$\{PLAYWRIGHT_TOML\}\$\{work_browser_config\}\r?\n# END LTN CODEX MANAGED TABLES/);
});

test("Windows installer: lỗi ensurepip / pip không làm dừng cả bộ cài SIMI", async () => {
  const windows = await readFile(installerUrl, "utf8");
  const fn = windows.slice(windows.indexOf("function Ensure-PdfRuntime"), windows.indexOf("function Test-TomlConfigContent"));
  // venv tạo không kèm pip, pip cài riêng (ensurepip → get-pip.py) để lỗi ensurepip không hỏng cả venv
  assert.match(fn, /'venv', '--without-pip'/);
  assert.match(fn, /Install-VenvPip/);
  assert.match(windows, /bootstrap\.pypa\.io\/get-pip\.py/);
  // stderr của python/pip không được thành lỗi dừng (PowerShell 5.1 + Stop + chạy ẩn trong app)
  assert.doesNotMatch(fn, /& \$venvPython -m pip install[^\n]*\| Out-Host/);
  assert.doesNotMatch(fn, /-m venv \$runtimeDir \| Out-Host/);
  assert.match(windows, /function Invoke-NativeQuiet[\s\S]*?\$ErrorActionPreference = "Continue"/);
  // gọi trong try: runtime Word/Excel/PDF là phần phụ
  assert.match(windows, /try \{ \$pdfRuntimeReady = \[bool\]\(Ensure-PdfRuntime -CodexHome \$codexHome/);
});

test("Bộ cài: chạy từ Văn Phòng AI in mốc từng bước và cài plugin Codex Desktop chạy nền", async () => {
  const windows = await readFile(installerUrl, "utf8");
  const order = ["get", "codex", "tools", "skills", "config"].map((id) => windows.indexOf(`Write-SimiStep "${id}"`));
  assert.ok(order.every((i) => i > 0), "đủ 5 mốc");
  assert.deepEqual([...order].sort((a, b) => a - b), order, "mốc đúng thứ tự chạy");
  assert.match(windows, /if \(\$env:LTN_FROM_APP -eq "1"\) \{ Write-Host "\[SIMI-STEP\] \$Id" \}/, "chạy bằng lệnh thì không in mốc");
  assert.match(windows, /if \(\$env:LTN_FROM_APP -eq "1"\) \{ Start-CommonCodexPluginsInBackground \} else \{ Install-CommonCodexPlugins \}/);
  const unix = await readFile(new URL("../scripts/install-codex-unix.sh", import.meta.url), "utf8");
  assert.match(unix, /simi_step codex[\s\S]*simi_step tools[\s\S]*simi_step skills[\s\S]*simi_step config/);
  assert.match(unix, /\(install_common_codex_plugins <\/dev\/null >\/dev\/null 2>&1 &\)/, "plugin nền không giữ luồng ra của bộ cài");
});

test("Bộ cài: Playwright MCP cho mọi máy – ghim phiên bản, cài cục bộ, lỗi chỉ bỏ qua, có thể tắt", async () => {
  const windows = await readFile(installerUrl, "utf8");
  const unix = await readFile(new URL("../scripts/install-codex-unix.sh", import.meta.url), "utf8");
  const winVer = windows.match(/\$PlaywrightMcpVersion = "(\d+\.\d+\.\d+)"/);
  const unixVer = unix.match(/PLAYWRIGHT_MCP_VERSION="(\d+\.\d+\.\d+)"/);
  assert.ok(winVer && unixVer, "ghim phiên bản cụ thể, không @latest");
  assert.equal(winVer[1], unixVer[1], "Windows và Mac/Linux cùng một phiên bản");
  for (const s of [windows, unix]) {
    assert.match(s, /\[mcp_servers\.playwright\]/);
    assert.match(s, /node_modules[\\/]+@playwright[\\/]+mcp[\\/]+cli\.js/);
    assert.match(s, /SIMI_NO_PLAYWRIGHT/);
    assert.doesNotMatch(s, /@playwright\/mcp@latest/);
  }
  // bảng cũ phải được gỡ trước khi ghi lại để không bị trùng [mcp_servers.playwright]
  assert.match(windows, /mcp_servers\\\.simi_browser\|mcp_servers\\\.playwright\)/);
  assert.equal((unix.match(/mcp_servers\\\.simi_browser\|mcp_servers\\\.playwright\)/g) || []).length, 2);
  assert.match(windows, /tool_timeout_sec = 600\$playwrightTable\$workBrowserConfig/);
  assert.match(unix, /tool_timeout_sec = 600\$\{PLAYWRIGHT_TOML\}\$\{work_browser_config\}/);
  assert.match(windows, /\$playwrightTable = Install-PlaywrightMcp -CodexHome \$codexHome\r?\nWrite-SimiStep "config"/);
  assert.match(unix, /install_playwright_mcp\n  merge_config/);
  assert.match(windows, /Write-Warning "Playwright: \$\(\$_\.Exception\.Message\) – bỏ qua\."/, "lỗi không làm dừng bộ cài");
});
