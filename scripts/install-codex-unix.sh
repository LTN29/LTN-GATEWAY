#!/usr/bin/env bash
set -Eeuo pipefail
# With set -e a failing command ends the installer; say where instead of exiting silently.
trap 'ltn_status=$?; if [ "${BASH_SUBSHELL}" -eq 0 ]; then echo "Loi: installer dung o dong ${LINENO} (ma ${ltn_status}): ${BASH_COMMAND}" >&2; echo "Chup man hinh nay gui IT." >&2; fi' ERR

GATEWAY_BASE_URL="${LTN_GATEWAY_BASE_URL:-https://ai.simi.vn/v1}"
CODEX_HOME="${CODEX_HOME:-${HOME}/.codex}"
CONFIG_PATH="${CODEX_HOME}/config.toml"
BIN_DIR="${CODEX_HOME}/bin"
LTN_RUNTIME_DIR="${CODEX_HOME}/runtime"
LTN_NODE_RUNTIME_DIR="${LTN_RUNTIME_DIR}/node"
LTN_UV_RUNTIME_DIR="${LTN_RUNTIME_DIR}/uv"
LTN_PYTHON_RUNTIME_DIR="${LTN_RUNTIME_DIR}/python"
LTN_PYTHON_MANAGED_DIR="${LTN_PYTHON_RUNTIME_DIR}/managed"
LTN_PYTHON_BIN_DIR="${LTN_PYTHON_RUNTIME_DIR}/bin"
CLIENT_ID_PATH="${CODEX_HOME}/ltn-client-id"
CREDENTIAL_DIR="${CODEX_HOME}/credentials"
LINUX_KEY_PATH="${CREDENTIAL_DIR}/ltn-team-key"
BRIDGE_TOKEN_PATH="${CREDENTIAL_DIR}/ltn-browser-bridge-token"
HELPER_PATH="${BIN_DIR}/ltn-codex-token"
KEYCHAIN_SERVICE="LTN Codex Team Key"
SECRET_SERVICE_LABEL="LTN Codex Team Key"
OS_NAME=""
AUTH_BACKEND=""
TEAM_API_KEY=""
REMOTE_CONFIG_FILE=""
MEMBER_SELECTION=0
CATALOG_CONFIG_LINE=""
MODE="${1:-}"
CODEX_CMD_PATH=""
CODEX_INSTALL_KIND="missing"
CODEX_VERSION=""
CODEX_HEALTH_STATUS="unknown"
CODEX_HEALTH_REASON=""
CODEX_HEALTH_OUTPUT=""
CONFIG_CHANGED=0
MANAGED_SKILL_NAMES="simi simi-tro-chuyen simi-tao-anh simi-tao-video simi-doc-van-ban simi-chep-loi simi-vector simi-tim-kiem-web simi-doc-trang-web simi-trinh-duyet simi-doc-pdf simi-tai-lieu simi-cai-dat muse-tao-anh updatesimi"

cleanup() {
  if [ -n "${REMOTE_CONFIG_FILE}" ] && [ -f "${REMOTE_CONFIG_FILE}" ]; then
    rm -f "${REMOTE_CONFIG_FILE}"
  fi
}
trap cleanup EXIT HUP INT TERM

die() {
  echo "$*" >&2
  exit 1
}

die_code() {
  local code="$1"
  shift
  echo "$*" >&2
  exit "${code}"
}

detect_os() {
  case "$(uname -s)" in
    Darwin) OS_NAME="macos" ;;
    Linux) OS_NAME="linux" ;;
    *) die_code 10 "Installer chi ho tro macOS hoac Linux." ;;
  esac
}

detect_arch() {
  case "$(uname -m)" in
    arm64|aarch64|x86_64|amd64) return 0 ;;
    *) die_code 10 "Kien truc CPU khong duoc ho tro: $(uname -m)" ;;
  esac
}

require_basic_dependencies() {
  local missing=""
  for cmd in curl mktemp grep sed awk chmod mv rm mkdir rmdir tr wc; do
    if ! command -v "${cmd}" >/dev/null 2>&1; then
      missing="${missing} ${cmd}"
    fi
  done
  [ -z "${missing}" ] || die_code 11 "Thieu dependency:${missing}"
}

ensure_dirs() {
  mkdir -p "${CODEX_HOME}" "${BIN_DIR}"
  chmod 700 "${CODEX_HOME}" "${BIN_DIR}" 2>/dev/null || true
}

is_uuid() {
  printf '%s' "$1" | grep -Eiq '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
}

new_uuid() {
  if command -v uuidgen >/dev/null 2>&1; then
    uuidgen | tr '[:upper:]' '[:lower:]'
    return
  fi
  if [ -r /proc/sys/kernel/random/uuid ]; then
    tr '[:upper:]' '[:lower:]' < /proc/sys/kernel/random/uuid
    return
  fi
  die "Không tạo được UUID an toàn trên hệ điều hành này."
}

get_or_create_client_id() {
  local client_id tmp
  if [ -f "${CONFIG_PATH}" ] && grep -q '^\[mcp_servers\.simi_browser\]$' "${CONFIG_PATH}"; then
    echo "Browser MCP config: co" >&2
  else
    echo "Browser MCP config: chua co - chay Repair" >&2
  fi
  if [ -f "${CLIENT_ID_PATH}" ]; then
    client_id="$(tr -d '\r\n' < "${CLIENT_ID_PATH}")"
    if is_uuid "${client_id}"; then
      printf '%s' "${client_id}"
      return
    fi
  fi

  client_id="$(new_uuid)"
  tmp="${CLIENT_ID_PATH}.$$.$(date +%s).tmp"
  printf '%s\n' "${client_id}" > "${tmp}"
  chmod 600 "${tmp}"
  mv "${tmp}" "${CLIENT_ID_PATH}"
  chmod 600 "${CLIENT_ID_PATH}"
  printf '%s' "${client_id}"
}

read_stored_team_key() {
  if [ -n "${TEAM_API_KEY}" ]; then
    return 0
  fi
  if [ -n "${LTN_TEAM_API_KEY:-}" ]; then
    TEAM_API_KEY="${LTN_TEAM_API_KEY}"
    return 0
  fi
  if [ -n "${NINEROUTER_KEY:-}" ]; then
    TEAM_API_KEY="${NINEROUTER_KEY}"
    return 0
  fi
  if [ -x "${HELPER_PATH}" ]; then
    TEAM_API_KEY="$("${HELPER_PATH}" 2>/dev/null || true)"
  fi
  if [ -z "${TEAM_API_KEY}" ] && [ -r "${LINUX_KEY_PATH}" ]; then
    TEAM_API_KEY="$(cat "${LINUX_KEY_PATH}")"
  fi
}

read_team_key() {
  if [ -z "${TEAM_API_KEY}" ] && { [ "${MODE}" = "--repair" ] || [ "${MODE}" = "--update" ]; }; then
    read_stored_team_key
    if [ -z "${TEAM_API_KEY}" ]; then
      die "${MODE#--} khong tim thay API key da luu. Hay chon Install de cai moi hoac khoi phuc key; khong can go cai dat."
    fi
    if [ "${MODE}" = "--update" ]; then
      echo "Update: dung API key da luu, khong yeu cau nhap lai."
    else
      echo "Repair: dung API key da luu, khong yeu cau nhap lai."
    fi
  fi
  if [ -z "${TEAM_API_KEY}" ]; then
    if [ ! -r /dev/tty ]; then
      die "Khong tim thay terminal de nhap API key. Hay chay lai trong terminal tuong tac."
    fi
    IFS= read -r -s -p 'API key cua team: ' TEAM_API_KEY < /dev/tty
    printf '\n'
  fi
  [ -n "${TEAM_API_KEY}" ] || die "API key cua team khong duoc de trong."
}

read_menu_choice() {
  local choice
  if [ ! -r /dev/tty ]; then
    die "Khong tim thay terminal de chon che do. Hay dung --install, --update, --repair, --status hoac --uninstall."
  fi

  {
    echo "Chon che do:"
    echo "  1. Install (cai moi hoac doi key)"
    echo "  2. Repair"
    echo "  3. Status"
    echo "  4. Uninstall"
    echo "  5. Update (cap nhat tinh nang, giu key da luu)"
    printf "Nhap 1-5: "
  } > /dev/tty

  IFS= read -r choice < /dev/tty
  case "${choice}" in
    1) MODE="--install" ;;
    2) MODE="--repair" ;;
    3) MODE="--status" ;;
    4) MODE="--uninstall" ;;
    5) MODE="--update" ;;
    *) die "Lua chon khong hop le." ;;
  esac
}

curl_with_auth() {
  local url="$1"
  local output="$2"
  local curl_config status
  curl_config="$(mktemp "${TMPDIR:-/tmp}/ltn-codex-curl.XXXXXX")"
  chmod 600 "${curl_config}"
  {
    printf 'header = "Authorization: Bearer %s"\n' "${TEAM_API_KEY}"
    printf 'fail\nsilent\nshow-error\n'
  } > "${curl_config}"
  if curl --config "${curl_config}" --output "${output}" "${url}"; then
    rm -f "${curl_config}"
    return 0
  fi
  status=$?
  rm -f "${curl_config}"
  return "${status}"
}

validate_combo_syntax() {
  local value="$1"
  local name="$2"
  [ -n "${value}" ] || die "Thiếu Combo ID ${name}."
  [ "${#value}" -le 200 ] || die "Combo ID ${name} quá dài."
  case "${value}" in
    *$'\r'*|*$'\n'*) die "Combo ID ${name} không được chứa CR/LF." ;;
  esac
}

redact_diagnostic() {
  printf '%s' "$1" | sed -E 's/(Bearer )[A-Za-z0-9._~+\/=-]+/\1[REDACTED]/g; s/sk-[A-Za-z0-9_-]{12,}/[REDACTED_API_KEY]/g'
}

resolve_codex_command() {
  local link_target=""
  CODEX_CMD_PATH="$(command -v codex 2>/dev/null || true)"
  if [ -z "${CODEX_CMD_PATH}" ]; then
    CODEX_INSTALL_KIND="missing"
    return 1
  fi
  if [ -L "${CODEX_CMD_PATH}" ]; then
    link_target="$(readlink "${CODEX_CMD_PATH}" 2>/dev/null || true)"
  fi

  case "${CODEX_CMD_PATH}" in
    "${HOME}/.local/bin/codex"|\
    "${CODEX_HOME}/bin/codex")
      CODEX_INSTALL_KIND="standalone"
      ;;
    *node_modules*|*/npm/*|*/.npm/*)
      CODEX_INSTALL_KIND="npm"
      ;;
    /opt/homebrew/*|/usr/local/*)
      if printf '%s' "${link_target}" | grep -q 'node_modules/@openai/codex'; then
        CODEX_INSTALL_KIND="npm"
      elif [ -L "${CODEX_CMD_PATH}" ]; then
        CODEX_INSTALL_KIND="standalone"
      else
        CODEX_INSTALL_KIND="unknown"
      fi
      ;;
    *)
      CODEX_INSTALL_KIND="unknown"
      ;;
  esac
  return 0
}

run_codex_version_check() {
  local command_path="$1"
  local output_file status
  output_file="$(mktemp "${TMPDIR:-/tmp}/ltn-codex-version.XXXXXX")"

  if command -v perl >/dev/null 2>&1; then
    perl -e 'alarm shift; exec @ARGV' 8 "${command_path}" --version > "${output_file}" 2>&1
    status=$?
  else
    "${command_path}" --version > "${output_file}" 2>&1
    status=$?
  fi

  CODEX_HEALTH_OUTPUT="$(redact_diagnostic "$(cat "${output_file}" 2>/dev/null || true)")"
  rm -f "${output_file}"
  return "${status}"
}

diagnose_codex_cli() {
  CODEX_VERSION=""
  CODEX_HEALTH_STATUS="unhealthy"
  CODEX_HEALTH_REASON=""
  CODEX_HEALTH_OUTPUT=""

  if ! resolve_codex_command; then
    CODEX_HEALTH_REASON="missing_command"
    return 1
  fi

  if [ -L "${CODEX_CMD_PATH}" ] && [ ! -e "${CODEX_CMD_PATH}" ]; then
    CODEX_HEALTH_REASON="broken_symlink"
    return 1
  fi

  if [ ! -e "${CODEX_CMD_PATH}" ]; then
    CODEX_HEALTH_REASON="missing_file"
    return 1
  fi

  if [ ! -x "${CODEX_CMD_PATH}" ]; then
    CODEX_HEALTH_REASON="not_executable"
    return 1
  fi

  if run_codex_version_check "${CODEX_CMD_PATH}"; then
    CODEX_VERSION="$(printf '%s' "${CODEX_HEALTH_OUTPUT}" | head -n 1 | tr -d '\r')"
    if [ -n "${CODEX_VERSION}" ]; then
      CODEX_HEALTH_STATUS="healthy"
      CODEX_HEALTH_REASON="ok"
      return 0
    fi
    CODEX_HEALTH_REASON="empty_version"
    return 1
  fi

  case "${CODEX_HEALTH_OUTPUT}" in
    *ENOENT*|*'no such file'*|*'No such file'*) CODEX_HEALTH_REASON="vendor_missing" ;;
    *Killed*|*'Killed: 9'*) CODEX_HEALTH_REASON="killed_9" ;;
    *) CODEX_HEALTH_REASON="version_failed" ;;
  esac
  return 1
}

cleanup_broken_npm_codex() {
  local npm_root npm_prefix
  [ "${CODEX_INSTALL_KIND}" = "npm" ] || return 0
  command -v npm >/dev/null 2>&1 || return 0

  npm_root="$(npm root -g 2>/dev/null || true)"
  npm_prefix="$(npm prefix -g 2>/dev/null || true)"
  if [ -n "${npm_root}" ] && [ -d "${npm_root}/@openai/codex" ]; then
    echo "[3/7] Go ban Codex npm bi hong..."
    npm uninstall -g @openai/codex >/dev/null
  fi

  if [ -n "${CODEX_CMD_PATH}" ] &&
     [ -L "${CODEX_CMD_PATH}" ] &&
     [ ! -e "${CODEX_CMD_PATH}" ] &&
     [ "$(basename "${CODEX_CMD_PATH}")" = "codex" ] &&
     [ -n "${npm_prefix}" ]; then
    case "${CODEX_CMD_PATH}" in
      "${npm_prefix}/bin/codex"|\
      "${npm_prefix}/codex"|\
      /opt/homebrew/bin/codex|\
      /usr/local/bin/codex)
        rm -f "${CODEX_CMD_PATH}"
        ;;
    esac
  fi
}

install_codex_cli_official() {
  echo "[4/7] Cai Codex CLI chinh thuc..."
  if ! command -v curl >/dev/null 2>&1; then
    die_code 11 "Thieu curl de cai Codex CLI."
  fi
  if ! curl -fsSL https://chatgpt.com/codex/install.sh | CODEX_NON_INTERACTIVE=1 sh; then
    die_code 20 "Khong the cai Codex CLI bang installer chinh thuc."
  fi
  if [ -x "${HOME}/.local/bin/codex" ]; then
    export PATH="${HOME}/.local/bin:${PATH}"
  fi
  if [ -x "${CODEX_HOME}/bin/codex" ]; then
    export PATH="${CODEX_HOME}/bin:${PATH}"
  fi
}

repair_codex_cli_once() {
  echo "[2/7] Phat hien Codex CLI bi loi: ${CODEX_HEALTH_REASON}"
  case "${CODEX_HEALTH_REASON}" in
    missing_command|broken_symlink|missing_file|not_executable|vendor_missing|killed_9|version_failed|empty_version)
      cleanup_broken_npm_codex
      install_codex_cli_official
      ;;
    *)
      install_codex_cli_official
      ;;
  esac
}

ensure_codex_cli_healthy() {
  echo "[1/7] Kiem tra Codex CLI..."
  if diagnose_codex_cli; then
    echo "Codex CLI: OK"
    echo "Codex version: ${CODEX_VERSION}"
    return 0
  fi

  repair_codex_cli_once

  echo "[5/7] Xac minh Codex CLI..."
  if diagnose_codex_cli; then
    echo "Codex CLI: OK"
    echo "Codex version: ${CODEX_VERSION}"
    return 0
  fi

  echo "Khong the khoi phuc Codex CLI." >&2
  echo "Ly do: ${CODEX_HEALTH_REASON}" >&2
  if [ -n "${CODEX_HEALTH_OUTPUT}" ]; then
    echo "Chan doan: ${CODEX_HEALTH_OUTPUT}" >&2
  fi
  echo "SIMI Gateway chua duoc cau hinh. Khong co API key nao duoc thay doi." >&2
  echo "Neu macOS van chan ban Codex chinh thuc, vui long lien he IT. Installer khong tat Gatekeeper va khong bo qua canh bao malware." >&2
  exit 21
}

fetch_and_validate_gateway() {
  local config_file protocol_version routing_mode premium_combo free_combo test_combo camofox_enabled
  config_file="$(mktemp "${TMPDIR:-/tmp}/ltn-codex-config.XXXXXX")"
  REMOTE_CONFIG_FILE="${config_file}"
  echo "Đang xác minh Combo SIMI AI qua Gateway..."
  curl_with_auth "${GATEWAY_BASE_URL%/}/codex/installer-config" "${config_file}" ||
    die_code 30 "Gateway không truy cập được, API key không hợp lệ hoặc Combo chưa được cấu hình."

  protocol_version="$(sed -n '1p' "${config_file}" | tr -d '\r')"
  routing_mode="$(sed -n '2p' "${config_file}" | tr -d '\r')"
  premium_combo="$(sed -n '3p' "${config_file}" | tr -d '\r')"
  free_combo="$(sed -n '4p' "${config_file}" | tr -d '\r')"
  test_combo="$(sed -n '5p' "${config_file}" | tr -d '\r')"
  [ "${protocol_version}" = "LTN_CODEX_INSTALLER_V2" ] ||
    die_code 30 "Phản hồi cấu hình installer từ Gateway không hợp lệ."
  # Camofox qua Gateway: dong 6 = "1" neu server da bat proxy Camofox; base URL cong khai = origin cua GATEWAY_BASE_URL + /camofox.
  camofox_enabled="$(sed -n '6p' "${config_file}" | tr -d '\r')"
  if [ "${camofox_enabled}" = "1" ] && [ -z "${CAMOFOX_BASE_URL:-}" ]; then
    CAMOFOX_BASE_URL="$(printf '%s' "${GATEWAY_BASE_URL%/}" | sed -E 's#^(https?://[^/]+).*#\1#')/camofox"
  fi

  case "${routing_mode}" in
    combo_members)
      validate_combo_syntax "${premium_combo}" "defaultModel"
      DEFAULT_MODEL="${premium_combo}"
      REQUIRED_COMBOS=""
      MEMBER_SELECTION=1
      ;;
    premium_always)
      validate_combo_syntax "${premium_combo}" "combos.premium"
      DEFAULT_MODEL="${premium_combo}"
      REQUIRED_COMBOS="${premium_combo}"
      ;;
    free_only)
      validate_combo_syntax "${free_combo}" "combos.free"
      DEFAULT_MODEL="${free_combo}"
      REQUIRED_COMBOS="${free_combo}"
      ;;
    test_only)
      validate_combo_syntax "${test_combo}" "combos.test"
      DEFAULT_MODEL="${test_combo}"
      REQUIRED_COMBOS="${test_combo}"
      ;;
    *)
      validate_combo_syntax "${premium_combo}" "combos.premium"
      validate_combo_syntax "${free_combo}" "combos.free"
      DEFAULT_MODEL="${premium_combo}"
      REQUIRED_COMBOS="${premium_combo}
${free_combo}"
      ;;
  esac

  rm -f "${config_file}"
  REMOTE_CONFIG_FILE=""
}

gateway_health_status() {
  local health_url
  health_url="${GATEWAY_BASE_URL%/}"
  case "${health_url}" in
    */v1) health_url="${health_url%/v1}/health" ;;
    *) health_url="${health_url}/health" ;;
  esac
  if curl --fail --silent --show-error --max-time 5 "${health_url}" >/dev/null 2>&1; then
    echo "Gateway reachable: yes"
  else
    echo "Gateway reachable: no"
  fi
}

write_macos_helper() {
  cat > "${HELPER_PATH}" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
if [ -n "${LTN_TEAM_API_KEY:-}" ]; then
  printf '%s' "${LTN_TEAM_API_KEY}"
  exit 0
fi
if [ -n "${NINEROUTER_KEY:-}" ]; then
  printf '%s' "${NINEROUTER_KEY}"
  exit 0
fi
security_command="${LTN_SECURITY_COMMAND:-/usr/bin/security}"
if token="$("${security_command}" find-generic-password -s "LTN Codex Team Key" -w 2>/dev/null)" && [ -n "${token}" ]; then
  printf '%s' "${token}"
  exit 0
fi
echo "Khong tim thay LTN team token." >&2
exit 1
EOF
  chmod 700 "${HELPER_PATH}"
}

write_linux_helper() {
  local account="$1"
  if command -v secret-tool >/dev/null 2>&1 && secret-tool lookup service ltn-codex account "${account}" >/dev/null 2>&1; then
    cat > "${HELPER_PATH}" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
if [ -n "${LTN_TEAM_API_KEY:-}" ]; then
  printf '%s' "${LTN_TEAM_API_KEY}"
  exit 0
fi
if [ -n "${NINEROUTER_KEY:-}" ]; then
  printf '%s' "${NINEROUTER_KEY}"
  exit 0
fi
if token="$(secret-tool lookup service ltn-codex 2>/dev/null)" && [ -n "${token}" ]; then
  printf '%s' "${token}"
  exit 0
fi
echo "Khong tim thay LTN team token." >&2
exit 1
EOF
  else
    cat > "${HELPER_PATH}" <<EOF
#!/usr/bin/env bash
set -euo pipefail
if [ -n "\${LTN_TEAM_API_KEY:-}" ]; then
  printf '%s' "\${LTN_TEAM_API_KEY}"
  exit 0
fi
if [ -n "\${NINEROUTER_KEY:-}" ]; then
  printf '%s' "\${NINEROUTER_KEY}"
  exit 0
fi
if [ -r "${LINUX_KEY_PATH}" ]; then
  cat "${LINUX_KEY_PATH}"
  exit 0
fi
echo "Khong tim thay LTN team token." >&2
exit 1
EOF
  fi
  chmod 700 "${HELPER_PATH}"
}

store_credential() {
  local account
  account="$(id -un)"
  if [ "${OS_NAME}" = "macos" ]; then
    /usr/bin/security add-generic-password -a "${account}" -s "${KEYCHAIN_SERVICE}" -w "${TEAM_API_KEY}" -U >/dev/null
    AUTH_BACKEND="macos_keychain"
    write_macos_helper "${account}"
    return
  fi

  if command -v secret-tool >/dev/null 2>&1; then
    if printf '%s' "${TEAM_API_KEY}" | secret-tool store --label="${SECRET_SERVICE_LABEL}" service ltn-codex account "${account}" >/dev/null 2>&1; then
      AUTH_BACKEND="secret_service"
      write_linux_helper "${account}"
      return
    fi
  fi

  mkdir -p "${CREDENTIAL_DIR}"
  chmod 700 "${CREDENTIAL_DIR}"
  local tmp="${LINUX_KEY_PATH}.$$.$(date +%s).tmp"
  printf '%s' "${TEAM_API_KEY}" > "${tmp}"
  chmod 600 "${tmp}"
  mv "${tmp}" "${LINUX_KEY_PATH}"
  chmod 600 "${LINUX_KEY_PATH}"
  AUTH_BACKEND="file"
  write_linux_helper "${account}"
}

escape_toml() {
  printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g'
}

has_chatgpt_codex_auth() {
  local auth_path="${CODEX_HOME}/auth.json"
  [ -f "${auth_path}" ] || return 1
  grep -Eq '"auth_mode"[[:space:]]*:[[:space:]]*"chatgpt"' "${auth_path}" &&
    grep -Eq '"tokens"[[:space:]]*:[[:space:]]*\{' "${auth_path}"
}

# Playwright MCP (github.com/microsoft/playwright-mcp) cho moi may: cai 1 lan vao ${CODEX_HOME}/playwright-mcp, ghim phien ban,
# dung Google Chrome da cai (Mac khong co Chrome thi Edge). Loi gi cung chi bo qua Playwright. Tat: SIMI_NO_PLAYWRIGHT=1.
PLAYWRIGHT_MCP_VERSION="0.0.86"
PLAYWRIGHT_TOML=""
install_playwright_mcp() {
  PLAYWRIGHT_TOML=""
  if [ "${SIMI_NO_PLAYWRIGHT:-}" = "1" ]; then echo "  Playwright: bo qua (SIMI_NO_PLAYWRIGHT=1)"; return 0; fi
  local node npm dir cli have browser_args=""
  node="${RUNTIME_NODE_CMD:-}"
  if [ -z "${node}" ] || [ ! -x "${node}" ]; then echo "  Playwright: chua co Node.js - bo qua" >&2; return 0; fi
  npm="$(dirname "${node}")/npm"
  if [ ! -x "${npm}" ]; then npm="$(command -v npm 2>/dev/null || true)"; fi
  if [ -z "${npm}" ]; then echo "  Playwright: khong thay npm - bo qua" >&2; return 0; fi
  if [ "$(uname -s)" = "Darwin" ]; then
    if [ -d "/Applications/Google Chrome.app" ] || [ -d "${HOME}/Applications/Google Chrome.app" ]; then
      browser_args=""
    elif [ -d "/Applications/Microsoft Edge.app" ]; then
      browser_args=', "--browser", "msedge"'
    else
      echo "  Playwright: may chua co Google Chrome / Edge - bo qua" >&2; return 0
    fi
  elif ! command -v google-chrome >/dev/null 2>&1 && ! command -v google-chrome-stable >/dev/null 2>&1; then
    echo "  Playwright: may chua co Google Chrome - bo qua" >&2; return 0
  fi
  dir="${CODEX_HOME}/playwright-mcp"
  cli="${dir}/node_modules/@playwright/mcp/cli.js"
  have="$("${node}" -e 'try{process.stdout.write(String(require(process.argv[1]).version))}catch(e){}' "${dir}/node_modules/@playwright/mcp/package.json" 2>/dev/null || true)"
  if [ "${have}" != "${PLAYWRIGHT_MCP_VERSION}" ]; then
    mkdir -p "${dir}"
    echo "  Playwright MCP ${PLAYWRIGHT_MCP_VERSION}: dang cai..."
    if ! PATH="$(dirname "${node}"):${PATH}" "${npm}" install --prefix "${dir}" --no-audit --no-fund --loglevel=error "@playwright/mcp@${PLAYWRIGHT_MCP_VERSION}" >/dev/null 2>&1 || [ ! -f "${cli}" ]; then
      echo "  Playwright: cai khong thanh cong - bo qua, chay Repair de thu lai" >&2; return 0
    fi
  fi
  PLAYWRIGHT_TOML=$'\n\n[mcp_servers.playwright]\ncommand = "'"$(escape_toml "${node}")"$'"\nargs = ["'"$(escape_toml "${cli}")"'"'"${browser_args}"$']\nenv_vars = ["DISPLAY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR", "XAUTHORITY", "DBUS_SESSION_BUS_ADDRESS", "XDG_SESSION_TYPE", "XDG_CURRENT_DESKTOP"]\nstartup_timeout_sec = 60\ntool_timeout_sec = 600'
  echo "  Playwright MCP: san sang"
}

# Camofox MCP (github.com/jo-inc/camofox-browser) cho ca cong ty - trinh duyet chong phat hien, dung khi Playwright bi chan:
# server Camofox chay tren may chu Gateway (Docker, cong 9377); adapter MCP chay bang npx tren may nguoi dung.
# Bat: dat bien moi truong CAMOFOX_BASE_URL (vd: http://<may-chu>:9377) + CAMOFOX_ACCESS_KEY (key cua server) truoc khi chay bo cai.
# Chua dat CAMOFOX_BASE_URL thi bo qua (khong ghi bang). Tat han: SIMI_NO_CAMOFOX=1.
CAMOFOX_TOML=""
install_camofox_mcp() {
  CAMOFOX_TOML=""
  if [ "${SIMI_NO_CAMOFOX:-}" = "1" ]; then echo "  Camofox: bo qua (SIMI_NO_CAMOFOX=1)"; return 0; fi
  # Camofox qua Gateway: key adapter gui kem la API key team (Gateway tu doi sang key Camofox that khi chuyen tiep).
  if [ -z "${CAMOFOX_BASE_URL:-}" ]; then echo "  Camofox: server chua bat (thieu CAMOFOX_ACCESS_KEY tren Gateway) - bo qua"; return 0; fi
  local access_key="${CAMOFOX_ACCESS_KEY:-${TEAM_API_KEY:-}}"
  local api_key="${CAMOFOX_API_KEY:-${TEAM_API_KEY:-}}"
  local env_part
  env_part="CAMOFOX_BASE_URL = \"$(escape_toml "${CAMOFOX_BASE_URL}")\""
  if [ -n "${access_key}" ]; then env_part="${env_part}, CAMOFOX_ACCESS_KEY = \"$(escape_toml "${access_key}")\""; fi
  if [ -n "${api_key}" ]; then env_part="${env_part}, CAMOFOX_API_KEY = \"$(escape_toml "${api_key}")\""; fi
  CAMOFOX_TOML=$'\n\n[mcp_servers.camofox]\ncommand = "npx"\nargs = ["-y", "@askjo/camofox-browser-mcp"]\nenv = { '"${env_part}"$' }\nstartup_timeout_sec = 120\ntool_timeout_sec = 120'
  echo "  Camofox MCP: san sang (${CAMOFOX_BASE_URL})"
}

merge_config() {
  local client_id="$1"
  local backup tmp escaped_base escaped_model escaped_helper escaped_node escaped_browser_mcp
  local preserved_root preserved_tables python_cmd validation_status
  escaped_base="$(escape_toml "${GATEWAY_BASE_URL%/}")"
  escaped_model="$(escape_toml "${DEFAULT_MODEL}")"
  escaped_helper="$(escape_toml "${HELPER_PATH}")"
  escaped_node="$(escape_toml "${RUNTIME_NODE_CMD:-node}")"
  escaped_browser_mcp="$(escape_toml "${CODEX_HOME}/browser-mcp.mjs")"
  # OpenAI Work browser requires a ChatGPT login; API-key users use simi_browser.
  # Always disable it while Codex routes through SIMI Gateway: a leftover or
  # expired ChatGPT auth.json still triggers "Work browser access requires an
  # authenticated account" when the active provider is ltn_gateway.
  local manage_work_browser=1
  local work_browser_config=$'\n[plugins."browser@openai-bundled"]\nenabled = false\n\n[plugins."chrome@openai-bundled"]\nenabled = false'
  mkdir -p "${CODEX_HOME}"

  if [ "${MEMBER_SELECTION}" = "1" ]; then
    local catalog_path catalog_tmp
    catalog_path="${CODEX_HOME}/ltn-model-catalog.json"
    catalog_tmp="$(mktemp "${CODEX_HOME}/ltn-model-catalog.XXXXXX")"
    curl_with_auth "${GATEWAY_BASE_URL%/}/codex/model-catalog" "${catalog_tmp}" ||
      die_code 30 "Không tải được model catalog từ Gateway."
    "${RUNTIME_NODE_CMD:-node}" -e 'const fs=require("fs"); const x=JSON.parse(fs.readFileSync(process.argv[1],"utf8")); if(!Array.isArray(x.models)||!x.models.length||x.models.some(m=>typeof m.slug!=="string")) process.exit(1)' "${catalog_tmp}" ||
      die_code 30 "Model catalog không hợp lệ."
    chmod 600 "${catalog_tmp}"
    if [ -f "${catalog_path}" ]; then
      cp "${catalog_path}" "${catalog_path}.backup-$(date +%Y%m%d-%H%M%S)"
    fi
    mv "${catalog_tmp}" "${catalog_path}"
    CATALOG_CONFIG_LINE="model_catalog_json = \"$(escape_toml "${catalog_path}")\""
    # Keep a model the user picked in Codex; apply the Gateway default only on first
    # install, when the previous default is still selected, or when the chosen
    # model is no longer in the user's Combo.
    local last_default_path current_model last_default
    last_default_path="${CODEX_HOME}/ltn-default-model"
    # Root-level model only (stop at the first [table]); a missing config.toml is a fresh install.
    current_model=""
    if [ -f "${CONFIG_PATH}" ]; then
      current_model="$(awk '/^[[:space:]]*\[/ { exit } /^[[:space:]]*model[[:space:]]*=[[:space:]]*"/ { v = $0; sub(/^[[:space:]]*model[[:space:]]*=[[:space:]]*"/, "", v); sub(/".*$/, "", v); print v; exit }' "${CONFIG_PATH}" 2>/dev/null || true)"
    fi
    last_default="$(cat "${last_default_path}" 2>/dev/null || true)"
    if [ -n "${current_model}" ] && [ -n "${last_default}" ] && [ "${current_model}" != "${last_default}" ] &&
       "${RUNTIME_NODE_CMD:-node}" -e 'const x=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); process.exit(x.models.some(m=>m.slug===process.argv[2])?0:1)' "${catalog_path}" "${current_model}"; then
      echo "Giu model nguoi dung da chon: ${current_model}"
      DEFAULT_MODEL="${current_model}"
      escaped_model="$(escape_toml "${DEFAULT_MODEL}")"
    else
      printf '%s' "${DEFAULT_MODEL}" > "${last_default_path}"
    fi
  fi

  preserved_root="$(mktemp "${TMPDIR:-/tmp}/ltn-codex-root.XXXXXX")"
  preserved_tables="$(mktemp "${TMPDIR:-/tmp}/ltn-codex-tables.XXXXXX")"

  if [ -f "${CONFIG_PATH}" ]; then
    backup="${CONFIG_PATH}.backup-$(date +%Y%m%d-%H%M%S)"
    cp "${CONFIG_PATH}" "${backup}"

    awk -v root_file="${preserved_root}" -v table_file="${preserved_tables}" -v member_selection="${MEMBER_SELECTION}" -v manage_work_browser="${manage_work_browser}" '
      BEGIN { managed=0; legacy=0; section="root" }
      /^# BEGIN LTN CODEX MANAGED$/ { managed=1; next }
      /^# END LTN CODEX MANAGED$/ { managed=0; next }
      /^# BEGIN LTN CODEX MANAGED ROOT$/ { managed=1; next }
      /^# END LTN CODEX MANAGED ROOT$/ { managed=0; next }
      /^# BEGIN LTN CODEX MANAGED TABLES$/ { managed=1; next }
      /^# END LTN CODEX MANAGED TABLES$/ { managed=0; next }
      managed { next }
      legacy {
        if ($0 ~ /^[[:space:]]*\[/) { legacy=0 }
        else { next }
      }
      /^[[:space:]]*\[(model_providers\.ltn_gateway(\.auth)?|mcp_servers\.simi_browser|mcp_servers\.playwright|mcp_servers\.camofox)\][[:space:]]*$/ {
        legacy=1
        section="tables"
        next
      }
      manage_work_browser == "1" && /^[[:space:]]*\[plugins\."(browser|chrome)@openai-bundled"\][[:space:]]*$/ {
        legacy=1
        section="tables"
        next
      }
      /^[[:space:]]*\[/ { section="tables" }
      section == "root" && /^[[:space:]]*model[[:space:]]*=/ { next }
      section == "root" && /^[[:space:]]*model_provider[[:space:]]*=/ { next }
      section == "root" && /^[[:space:]]*model_catalog_json[[:space:]]*=/ && member_selection == "1" { next }
      section == "root" { print > root_file; next }
      { print > table_file }
    ' "${CONFIG_PATH}"
  fi

  tmp="${CONFIG_PATH}.$$.$(date +%s).tmp"
  {
    cat <<EOF
# BEGIN LTN CODEX MANAGED ROOT
# Managed by LTN Codex installer.
model = "${escaped_model}"
model_provider = "ltn_gateway"
${CATALOG_CONFIG_LINE}
# END LTN CODEX MANAGED ROOT
EOF
    cat "${preserved_root}"
    cat <<EOF

# BEGIN LTN CODEX MANAGED TABLES
[model_providers.ltn_gateway]
name = "SIMI Gateway"
base_url = "${escaped_base}"
wire_api = "responses"
http_headers = { "X-LTN-Client-ID" = "${client_id}" }

[model_providers.ltn_gateway.auth]
command = "${escaped_helper}"
args = []
timeout_ms = 5000
refresh_interval_ms = 300000

[mcp_servers.simi_browser]
command = "${escaped_node}"
args = ["${escaped_browser_mcp}"]
env_vars = ["DISPLAY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR", "XAUTHORITY", "DBUS_SESSION_BUS_ADDRESS", "XDG_SESSION_TYPE", "XDG_CURRENT_DESKTOP"]
startup_timeout_sec = 20
tool_timeout_sec = 600${PLAYWRIGHT_TOML}${CAMOFOX_TOML}${work_browser_config}
# END LTN CODEX MANAGED TABLES
EOF
    cat "${preserved_tables}"
  } > "${tmp}"

  python_cmd="${CODEX_HOME}/pdf-runtime/bin/python"
  if [ ! -x "${python_cmd}" ]; then
    python_cmd="${RUNTIME_PYTHON_CMD:-$(command -v python3 2>/dev/null || true)}"
  fi
  if [ -n "${python_cmd}" ]; then
    set +e
    "${python_cmd}" - "${tmp}" <<'PYVALIDATE'
import sys
try:
    import tomllib
except ModuleNotFoundError:
    try:
        import tomli as tomllib
    except ModuleNotFoundError:
        raise SystemExit(2)
with open(sys.argv[1], "rb") as handle:
    tomllib.load(handle)
PYVALIDATE
    validation_status=$?
    set -e
    if [ "${validation_status}" -eq 2 ]; then
      echo "Canh bao: Python hien tai chua co tomllib/tomli; bo qua buoc validate TOML bo sung." >&2
    elif [ "${validation_status}" -ne 0 ]; then
      rm -f "${tmp}" "${preserved_root}" "${preserved_tables}"
      die_code 34 "config.toml moi khong hop le; da giu nguyen config cu."
    fi
  fi

  if [ ! -f "${CONFIG_PATH}" ] || ! cmp -s "${tmp}" "${CONFIG_PATH}"; then
    CONFIG_CHANGED=1
  fi
  chmod 600 "${tmp}"
  mv "${tmp}" "${CONFIG_PATH}"
  chmod 600 "${CONFIG_PATH}"
  rm -f "${preserved_root}" "${preserved_tables}"
}

remove_managed_config() {
  local tmp
  [ -f "${CONFIG_PATH}" ] || return
  tmp="${CONFIG_PATH}.$$.$(date +%s).tmp"
  awk '
    BEGIN { managed=0; legacy=0; section="root" }
    /^# BEGIN LTN CODEX MANAGED$/ { managed=1; next }
    /^# END LTN CODEX MANAGED$/ { managed=0; next }
    /^# BEGIN LTN CODEX MANAGED ROOT$/ { managed=1; next }
    /^# END LTN CODEX MANAGED ROOT$/ { managed=0; next }
    /^# BEGIN LTN CODEX MANAGED TABLES$/ { managed=1; next }
    /^# END LTN CODEX MANAGED TABLES$/ { managed=0; next }
    managed { next }
    legacy {
      if ($0 ~ /^[[:space:]]*\[/) { legacy=0 }
      else { next }
    }
    /^[[:space:]]*\[(model_providers\.ltn_gateway(\.auth)?|mcp_servers\.simi_browser|mcp_servers\.playwright|mcp_servers\.camofox)\][[:space:]]*$/ {
      legacy=1
      section="tables"
      next
    }
    /^[[:space:]]*\[/ { section="tables" }
    section == "root" && /^[[:space:]]*model[[:space:]]*=/ { next }
    section == "root" && /^[[:space:]]*model_provider[[:space:]]*=/ { next }
    { print }
  ' "${CONFIG_PATH}" > "${tmp}"
  chmod 600 "${tmp}"
  mv "${tmp}" "${CONFIG_PATH}"
}

install_managed_9router_skills() {
  local gateway_root skills_root skill_name skill_dir skill_path tmp skill_url
  gateway_root="${GATEWAY_BASE_URL%/}"
  gateway_root="${gateway_root%/v1}"
  skills_root="${CODEX_HOME}/skills"
  mkdir -p "${skills_root}"
  chmod 700 "${skills_root}" 2>/dev/null || true
  # Skill da doi ten: go ban cu de Codex khong nap trung.
  for skill_name in simi-cap-nhat; do
    if [ -f "${skills_root}/${skill_name}/SKILL.md" ]; then
      rm -rf -- "${skills_root:?}/${skill_name}"
      echo "Da go skill cu ${skill_name} (da doi ten)."
    fi
  done

  for skill_name in ${MANAGED_SKILL_NAMES}; do
    skill_dir="${skills_root}/${skill_name}"
    skill_path="${skill_dir}/SKILL.md"
    tmp="${skill_dir}/SKILL.md.$$.$(date +%s).tmp"
    skill_url="${gateway_root}/install/skills/${skill_name}/SKILL.md"
    if [ "${skill_name}" = "simi-trinh-duyet" ] && [ -d "${skill_dir}" ]; then
      rm -rf -- "${skill_dir}"
      echo "Da xoa skill trinh duyet Simi cu truoc khi cai ban MCP-only."
    fi
    mkdir -p "${skill_dir}"
    chmod 700 "${skill_dir}" 2>/dev/null || true
    if ! curl --fail --silent --show-error --max-redirs 0 \
      --output "${tmp}" "${skill_url}"; then
      rm -f "${tmp}"
      die_code 31 "Khong the tai skill ${skill_name} tu Gateway."
    fi
    if [ "$(wc -c < "${tmp}" | tr -d ' ')" -gt 262144 ] ||
       ! grep -Eq "^name:[[:space:]]*${skill_name}[[:space:]]*$" "${tmp}" ||
       ! grep -Eq '^---[[:space:]]*$' "${tmp}"; then
      rm -f "${tmp}"
      die_code 31 "Noi dung skill ${skill_name} tu Gateway khong hop le."
    fi
    chmod 600 "${tmp}"
    mv "${tmp}" "${skill_path}"
    chmod 600 "${skill_path}"
  done
  echo "Da cai/cap nhat 15 skill Simi. Khoi dong lai Codex Desktop de nap skill moi."
}

get_or_create_browser_bridge_token() {
  local existing_token="${LTN_BROWSER_BRIDGE_TOKEN:-}"
  if [ -n "${existing_token}" ] && [ "${#existing_token}" -ge 32 ]; then
    printf '%s' "${existing_token}"
    return
  fi
  if [ -r "${BRIDGE_TOKEN_PATH}" ]; then
    local stored_token
    stored_token="$(tr -d '\r\n' < "${BRIDGE_TOKEN_PATH}")"
    if [ "${#stored_token}" -ge 32 ]; then
      printf '%s' "${stored_token}"
      return
    fi
  fi
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex 32
    return
  fi
  od -An -N32 -tx1 /dev/urandom | tr -d ' \n'
}

install_browser_bridge() {
  local gateway_root bridge_path bridge_tmp page_client_path page_client_tmp cdp_client_path chrome_debug_path browser_mcp_path asset asset_path asset_tmp bridge_token
  gateway_root="${GATEWAY_BASE_URL%/}"
  gateway_root="${gateway_root%/v1}"
  bridge_path="${CODEX_HOME}/browser-bridge.mjs"
  page_client_path="${CODEX_HOME}/browser-page.mjs"
  cdp_client_path="${CODEX_HOME}/browser-cdp.mjs"
  chrome_debug_path="${CODEX_HOME}/chrome-debug.mjs"
  browser_mcp_path="${CODEX_HOME}/browser-mcp.mjs"
  bridge_tmp="${bridge_path}.$$.$(date +%s).tmp"
  if ! curl --fail --silent --show-error --max-redirs 0 \
    --output "${bridge_tmp}" "${gateway_root}/install/browser-bridge.mjs"; then
    rm -f "${bridge_tmp}"
    die_code 32 "Khong the tai browser bridge tu Gateway."
  fi
  chmod 600 "${bridge_tmp}"
  mv "${bridge_tmp}" "${bridge_path}"
  page_client_tmp="${page_client_path}.$$.$(date +%s).tmp"
  if ! curl --fail --silent --show-error --max-redirs 0 \
    --output "${page_client_tmp}" "${gateway_root}/install/tools/browser-page.mjs"; then
    rm -f "${page_client_tmp}"
    die_code 32 "Khong the tai browser page client tu Gateway."
  fi
  chmod 600 "${page_client_tmp}"
  mv "${page_client_tmp}" "${page_client_path}"
  for asset in browser-cdp.mjs chrome-debug.mjs browser-mcp.mjs; do
    case "${asset}" in
      browser-cdp.mjs) asset_path="${cdp_client_path}" ;;
      chrome-debug.mjs) asset_path="${chrome_debug_path}" ;;
      browser-mcp.mjs) asset_path="${browser_mcp_path}" ;;
    esac
    asset_tmp="${asset_path}.$$.$(date +%s).tmp"
    if ! curl --fail --silent --show-error --max-redirs 0 \
      --output "${asset_tmp}" "${gateway_root}/install/tools/${asset}"; then
      rm -f "${asset_tmp}"
      die_code 32 "Khong the tai browser asset ${asset}."
    fi
    chmod 600 "${asset_tmp}"
    mv "${asset_tmp}" "${asset_path}"
  done

  extension_root="${CODEX_HOME}/browser-extension"
  mkdir -p "${extension_root}"
  chmod 700 "${extension_root}"
  # SIMI cho Chrome: danh sach file lay tu Gateway (files.txt); loi tai chi canh bao, khong dung bo cai
  extension_files="$(curl --fail --silent --max-redirs 0 "${gateway_root}/install/browser-extension/files.txt" 2>/dev/null | tr -d '\r' | grep -E '^[A-Za-z0-9._-]+$' || true)"
  [ -n "${extension_files}" ] || extension_files="manifest.json service-worker.js sidepanel.html sidepanel.css sidepanel.js tools.js page.js options.html options.js welcome.html icon16.png icon32.png icon48.png icon128.png"
  for asset in ${extension_files}; do
    asset_path="${extension_root}/${asset}"
    asset_tmp="${asset_path}.$$.$(date +%s).tmp"
    if ! curl --fail --silent --show-error --max-redirs 0 \
      --output "${asset_tmp}" "${gateway_root}/install/browser-extension/${asset}"; then
      rm -f "${asset_tmp}"
      echo "  SIMI cho Chrome: chua tai duoc ${asset}" >&2
      continue
    fi
    chmod 600 "${asset_tmp}"
    mv "${asset_tmp}" "${asset_path}"
  done

  bridge_token="$(get_or_create_browser_bridge_token)"
  [ -n "${bridge_token}" ] || die_code 32 "Khong tao duoc browser bridge token."
  mkdir -p "${CREDENTIAL_DIR}"
  chmod 700 "${CREDENTIAL_DIR}"
  printf '%s' "${bridge_token}" > "${BRIDGE_TOKEN_PATH}"
  chmod 600 "${BRIDGE_TOKEN_PATH}"
  printf 'self.SIMI_BRIDGE_TOKEN = %s;\n' "$(printf '%s' "${bridge_token}" | sed "s/'/\\\\'/g; s/.*/'&'/")" > "${extension_root}/bridge-config.js"
  chmod 600 "${extension_root}/bridge-config.js"
  # SIMI cho Chrome: cau hinh rieng cua may (Gateway, key team, ma may) – khong nam trong bo tu cap nhat
  if [ -f "${extension_root}/sidepanel.html" ] && [ -n "${TEAM_API_KEY:-}" ]; then
    simi_chrome_first=0
    [ -f "${extension_root}/simi-config.js" ] || simi_chrome_first=1
    printf 'self.SIMI_CONFIG = { gateway: "%s", key: "%s", clientId: "%s" };\n' "$(escape_toml "${GATEWAY_BASE_URL}")" "$(escape_toml "${TEAM_API_KEY}")" "$(escape_toml "$(get_or_create_client_id 2>/dev/null || true)")" > "${extension_root}/simi-config.js"
    chmod 600 "${extension_root}/simi-config.js"
    echo "  SIMI cho Chrome: ${extension_root}"
    echo "    Nap 1 lan (da nap thi bo qua): Chrome -> chrome://extensions -> bat Developer mode -> Load unpacked -> chon thu muc tren."
    echo "    Huong dan co hinh: ${extension_root}/huong-dan.html"
    # lan dau may co SIMI cho Chrome: mo luon trang huong dan (Mac: open, Ubuntu: xdg-open khi co man hinh). Tat: SIMI_NO_OPEN_GUIDE=1
    if [ "${simi_chrome_first}" = "1" ] && [ "${SIMI_NO_OPEN_GUIDE:-}" != "1" ] && [ -f "${extension_root}/huong-dan.html" ]; then
      if [ "$(uname -s)" = "Darwin" ]; then
        open "${extension_root}/huong-dan.html" >/dev/null 2>&1 || true
      elif command -v xdg-open >/dev/null 2>&1 && [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then
        (xdg-open "${extension_root}/huong-dan.html" >/dev/null 2>&1 &) || true
      fi
    fi
  fi

cat > "${BIN_DIR}/ltn-browser-bridge" <<EOF
#!/usr/bin/env bash
set -euo pipefail
export LTN_BROWSER_BRIDGE_TOKEN="\${LTN_BROWSER_BRIDGE_TOKEN:-\$(cat "${BRIDGE_TOKEN_PATH}")}"
node_bin="\${LTN_BROWSER_NODE_PATH:-${RUNTIME_NODE_CMD:-node}}"
exec "\${node_bin}" "${bridge_path}"
EOF
  chmod 700 "${BIN_DIR}/ltn-browser-bridge"
cat > "${BIN_DIR}/ltn-browser-page" <<EOF
#!/usr/bin/env bash
set -euo pipefail
node_bin="\${LTN_BROWSER_NODE_PATH:-${RUNTIME_NODE_CMD:-node}}"
exec "\${node_bin}" "${page_client_path}" "\$@"
EOF
  chmod 700 "${BIN_DIR}/ltn-browser-page"
cat > "${BIN_DIR}/ltn-chrome-debug" <<EOF
#!/usr/bin/env bash
set -euo pipefail
node_bin="\${LTN_BROWSER_NODE_PATH:-${RUNTIME_NODE_CMD:-node}}"
exec "\${node_bin}" "${chrome_debug_path}" "\$@"
EOF
  chmod 700 "${BIN_DIR}/ltn-chrome-debug"
  echo "Da cai Chrome CDP client: ${chrome_debug_path}"
  echo "Da cai browser MCP tu dong: ${browser_mcp_path}"
  echo "  Tu dong mo profile Chrome khi skill simi-trinh-duyet duoc goi"
  echo "  User chi can dang nhap mot lan trong cua so Chrome moi"
}

install_simi_chrome_launcher() {
  # Give users a visible entry point to the exact profile that SIMI reads.
  local launcher_path app_dir desktop_dir entry_path entry_tmp escaped_exec
  launcher_path="${BIN_DIR}/ltn-chrome-debug"
  [ -x "${launcher_path}" ] || return 0

  case "${OS_NAME}" in
    macos)
      app_dir="${HOME}/Applications/SIMI Chrome.app"
      mkdir -p "${app_dir}/Contents/MacOS"
      cat > "${app_dir}/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>SIMI Chrome</string>
  <key>CFBundleDisplayName</key><string>SIMI Chrome</string>
  <key>CFBundleIdentifier</key><string>vn.simi.chrome-launcher</string>
  <key>CFBundleExecutable</key><string>simi-chrome</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSUIElement</key><true/>
</dict>
</plist>
PLIST
      cat > "${app_dir}/Contents/MacOS/simi-chrome" <<EOF
#!/usr/bin/env bash
exec "${launcher_path}" >/dev/null 2>&1
EOF
      chmod 755 "${app_dir}/Contents/MacOS/simi-chrome"
      echo "Da tao ung dung 'SIMI Chrome' trong ~/Applications (mo bang Launchpad/Spotlight)."
      ;;
    linux)
      escaped_exec="$(printf '%s' "${launcher_path}" | sed 's/\\/\\\\/g; s/"/\\"/g; s/%/%%/g')"
      for desktop_dir in "${XDG_DATA_HOME:-${HOME}/.local/share}/applications" \
        "$(command -v xdg-user-dir >/dev/null 2>&1 && xdg-user-dir DESKTOP 2>/dev/null || printf '%s' "${HOME}/Desktop")"; do
        [ -n "${desktop_dir}" ] || continue
        if [ "${desktop_dir}" = "${HOME}" ]; then continue; fi
        case "${desktop_dir}" in
          */applications) mkdir -p "${desktop_dir}" ;;
          *) [ -d "${desktop_dir}" ] || continue ;;
        esac
        entry_path="${desktop_dir}/simi-chrome.desktop"
        entry_tmp="${entry_path}.$.tmp"
        cat > "${entry_tmp}" <<EOF
[Desktop Entry]
Type=Application
Version=1.0
Name=SIMI Chrome
Comment=Chrome profile used by SIMI to read signed-in pages
Exec="${escaped_exec}"
Icon=google-chrome
Terminal=false
Categories=Network;WebBrowser;
EOF
        chmod 755 "${entry_tmp}"
        mv "${entry_tmp}" "${entry_path}"
        if command -v gio >/dev/null 2>&1; then
          gio set "${entry_path}" metadata::trusted true >/dev/null 2>&1 || true
        fi
      done
      echo "Da tao loi tat 'SIMI Chrome' trong menu ung dung va Desktop."
      ;;
  esac
}

install_linux_browser_autostart() {
  local autostart_dir desktop_path desktop_tmp escaped_exec
  [ "${OS_NAME}" = "linux" ] || return 0

  autostart_dir="${XDG_CONFIG_HOME:-${HOME}/.config}/autostart"
  desktop_path="${autostart_dir}/simi-browser.desktop"
  desktop_tmp="${desktop_path}.$$.$(date +%s).tmp"
  mkdir -p "${autostart_dir}"
  chmod 700 "${autostart_dir}" 2>/dev/null || true

  escaped_exec="$(printf '%s' "${BIN_DIR}/ltn-chrome-debug" | sed 's/\\/\\\\/g; s/"/\\"/g; s/%/%%/g')"
  cat > "${desktop_tmp}" <<EOF
[Desktop Entry]
Type=Application
Version=1.0
Name=SIMI Browser
Comment=Start the persistent SIMI Chrome profile for Codex
Exec="${escaped_exec}"
Terminal=false
Hidden=false
X-GNOME-Autostart-enabled=true
X-GNOME-Autostart-Delay=5
EOF
  chmod 600 "${desktop_tmp}"
  mv "${desktop_tmp}" "${desktop_path}"
  chmod 600 "${desktop_path}"
  echo "Da bat tu dong mo SIMI Browser khi dang nhap Linux: ${desktop_path}"

  # Make Repair effective immediately in an active desktop session. The
  # autostart entry remains the durable path for subsequent logins.
  if [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then
    "${BIN_DIR}/ltn-chrome-debug" >/dev/null 2>&1 &
  fi
}

runtime_node_major() {
  local node_command="$1" version
  version="$("${node_command}" --version 2>/dev/null || true)"
  printf '%s' "${version#v}" | cut -d. -f1
}

install_macos_node_runtime() {
  install_ltn_node_runtime
}

sha256_of() {
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print $1}'
  else
    sha256sum "$1" | awk '{print $1}'
  fi
}

# Per-user Node.js LTS from nodejs.org (checksum verified), used on macOS and on
# Linux when the distro package is older than Node 20 (Ubuntu 24.04 ships 18).
install_ltn_node_runtime() {
  local node_arch node_os node_line dist_base sums_file filename expected actual archive staging extracted
  node_line="${LTN_NODE_MAJOR:-22}"
  if [ "${OS_NAME}" = "macos" ]; then node_os="darwin"; else node_os="linux"; fi

  case "$(uname -m)" in
    arm64|aarch64) node_arch="arm64" ;;
    x86_64|amd64) node_arch="x64" ;;
    *) die_code 12 "Kien truc CPU khong ho tro Node runtime: $(uname -m)" ;;
  esac

  if [ -x "${LTN_NODE_RUNTIME_DIR}/bin/node" ] && \
     [ "$(runtime_node_major "${LTN_NODE_RUNTIME_DIR}/bin/node")" -ge 20 ]; then
    return 0
  fi

  command -v shasum >/dev/null 2>&1 || command -v sha256sum >/dev/null 2>&1 ||
    die_code 12 "Thieu shasum/sha256sum; khong the xac minh Node runtime."
  command -v tar >/dev/null 2>&1 || die_code 12 "Thieu tar; khong the giai nen Node runtime."

  dist_base="https://nodejs.org/dist/latest-v${node_line}.x"
  sums_file="$(mktemp "${TMPDIR:-/tmp}/ltn-node-shasums.XXXXXX")"
  archive="$(mktemp "${TMPDIR:-/tmp}/ltn-node.XXXXXX")"
  staging="${LTN_NODE_RUNTIME_DIR}.new.$$"

  echo "Dang cai Node.js ${node_line} LTS runtime rieng cho LTN vao ${LTN_NODE_RUNTIME_DIR}..."
  if ! curl --proto '=https' --proto-redir '=https' --tlsv1.2 --fail --silent --show-error --location \
    --output "${sums_file}" "${dist_base}/SHASUMS256.txt"; then
    rm -f "${sums_file}" "${archive}"
    die_code 12 "Khong tai duoc danh sach checksum Node.js. Kiem tra mang roi chay Repair."
  fi

  filename="$(awk -v os="${node_os}" -v arch="${node_arch}" '$2 ~ ("^node-v[0-9.]+-" os "-" arch "\\.tar\\.gz$") {print $2; exit}' "${sums_file}")"
  [ -n "${filename}" ] || {
    rm -f "${sums_file}" "${archive}"
    die_code 12 "Node.js ${node_line} khong co binary ${node_os} ${node_arch} phu hop."
  }
  expected="$(awk -v file="${filename}" '$2 == file {print $1; exit}' "${sums_file}")"

  if ! curl --proto '=https' --proto-redir '=https' --tlsv1.2 --fail --silent --show-error --location \
    --output "${archive}" "${dist_base}/${filename}"; then
    rm -f "${sums_file}" "${archive}"
    die_code 12 "Khong tai duoc Node.js runtime. Kiem tra mang roi chay Repair."
  fi
  actual="$(sha256_of "${archive}")"
  if [ -z "${expected}" ] || [ "${actual}" != "${expected}" ]; then
    rm -f "${sums_file}" "${archive}"
    die_code 12 "Checksum Node.js khong hop le; da huy cai dat runtime."
  fi

  rm -rf "${staging}"
  mkdir -p "${staging}"
  tar -xzf "${archive}" -C "${staging}"
  extracted="${staging}/${filename%.tar.gz}"
  [ -x "${extracted}/bin/node" ] || {
    rm -rf "${staging}"
    rm -f "${sums_file}" "${archive}"
    die_code 12 "Node.js runtime giai nen khong hop le."
  }

  mkdir -p "${LTN_RUNTIME_DIR}"
  rm -rf "${LTN_NODE_RUNTIME_DIR}"
  mv "${extracted}" "${LTN_NODE_RUNTIME_DIR}"
  rm -rf "${staging}"
  rm -f "${sums_file}" "${archive}"
  chmod -R u+rwX,go-rwx "${LTN_NODE_RUNTIME_DIR}" 2>/dev/null || true
  echo "Node.js LTN runtime: $("${LTN_NODE_RUNTIME_DIR}/bin/node" --version)"
}

install_macos_uv_runtime() {
  local installer_file
  if [ -x "${LTN_UV_RUNTIME_DIR}/uv" ] && "${LTN_UV_RUNTIME_DIR}/uv" --version >/dev/null 2>&1; then
    return 0
  fi
  if [ -x "${LTN_UV_RUNTIME_DIR}/bin/uv" ] && "${LTN_UV_RUNTIME_DIR}/bin/uv" --version >/dev/null 2>&1; then
    return 0
  fi

  mkdir -p "${LTN_UV_RUNTIME_DIR}"
  installer_file="$(mktemp "${TMPDIR:-/tmp}/ltn-uv-install.XXXXXX")"
  echo "Dang cai uv runtime rieng cho LTN..."
  if ! curl --proto '=https' --proto-redir '=https' --tlsv1.2 --fail --silent --show-error --location \
    --output "${installer_file}" "https://astral.sh/uv/install.sh"; then
    rm -f "${installer_file}"
    die_code 12 "Khong tai duoc uv installer. Kiem tra mang roi chay Repair."
  fi
  chmod 700 "${installer_file}"
  if ! env UV_UNMANAGED_INSTALL="${LTN_UV_RUNTIME_DIR}" UV_NO_MODIFY_PATH=1 sh "${installer_file}"; then
    rm -f "${installer_file}"
    die_code 12 "Khong cai duoc uv runtime cho LTN."
  fi
  rm -f "${installer_file}"

  if [ ! -x "${LTN_UV_RUNTIME_DIR}/uv" ] && [ ! -x "${LTN_UV_RUNTIME_DIR}/bin/uv" ]; then
    die_code 12 "uv installer hoan tat nhung khong tim thay uv binary."
  fi
}

resolve_ltn_uv_command() {
  if [ -x "${LTN_UV_RUNTIME_DIR}/uv" ]; then
    printf '%s' "${LTN_UV_RUNTIME_DIR}/uv"
    return 0
  fi
  if [ -x "${LTN_UV_RUNTIME_DIR}/bin/uv" ]; then
    printf '%s' "${LTN_UV_RUNTIME_DIR}/bin/uv"
    return 0
  fi
  return 1
}

install_macos_python_runtime() {
  local uv_bin managed_python python_link
  python_link="${LTN_PYTHON_BIN_DIR}/python3"
  if [ -x "${python_link}" ] && \
     "${python_link}" -c 'import sys; raise SystemExit(0 if sys.version_info >= (3, 12) else 1)' >/dev/null 2>&1; then
    return 0
  fi

  install_macos_uv_runtime
  uv_bin="$(resolve_ltn_uv_command)" || die_code 12 "Khong tim thay uv runtime sau khi cai."
  mkdir -p "${LTN_PYTHON_MANAGED_DIR}" "${LTN_PYTHON_BIN_DIR}"

  echo "Dang cai Python 3.12 managed runtime cho Skills (PDF/Excel)..."
  if ! UV_PYTHON_INSTALL_DIR="${LTN_PYTHON_MANAGED_DIR}" \
       "${uv_bin}" python install 3.12 --install-dir "${LTN_PYTHON_MANAGED_DIR}" --no-progress; then
    die_code 12 "Khong cai duoc Python 3.12 managed runtime cho LTN Skills."
  fi
  managed_python="$(UV_PYTHON_INSTALL_DIR="${LTN_PYTHON_MANAGED_DIR}" \
    "${uv_bin}" python find --managed-python --no-progress 3.12 2>/dev/null | head -n 1 || true)"
  [ -n "${managed_python}" ] && [ -x "${managed_python}" ] || \
    die_code 12 "Python managed runtime da tai nhung khong tim thay interpreter."

  rm -f "${python_link}" "${LTN_PYTHON_BIN_DIR}/python"
  ln -s "${managed_python}" "${python_link}"
  ln -s "${managed_python}" "${LTN_PYTHON_BIN_DIR}/python"
  chmod 700 "${LTN_PYTHON_BIN_DIR}" 2>/dev/null || true
  echo "Python LTN runtime: $("${python_link}" --version 2>&1)"
}

install_macos_managed_runtimes() {
  install_macos_node_runtime
  install_macos_python_runtime
}

run_privileged() {
  if [ "$(id -u)" -eq 0 ]; then
    "$@"
  elif command -v sudo >/dev/null 2>&1; then
    sudo "$@"
  else
    return 1
  fi
}

install_runtime_packages() {
  [ "${LTN_SKIP_RUNTIME_INSTALL:-0}" = "1" ] && return 1
  if [ "${OS_NAME}" = "macos" ]; then
    install_macos_managed_runtimes
    return $?
  fi

  if [ "${OS_NAME}" != "linux" ]; then
    return 1
  fi
  if command -v apt-get >/dev/null 2>&1; then
    run_privileged apt-get update &&
      run_privileged apt-get install -y python3 python3-venv python3-pip nodejs npm
    return $?
  fi
  if command -v dnf >/dev/null 2>&1; then
    run_privileged dnf install -y python3 python3-pip nodejs npm
    return $?
  fi
  if command -v yum >/dev/null 2>&1; then
    run_privileged yum install -y python3 python3-pip nodejs npm
    return $?
  fi
  if command -v pacman >/dev/null 2>&1; then
    run_privileged pacman -Sy --noconfirm python python-pip nodejs npm
    return $?
  fi
  if command -v zypper >/dev/null 2>&1; then
    run_privileged zypper --non-interactive install python3 python3-pip nodejs npm
    return $?
  fi
  return 1
}

resolve_runtime_commands() {
  local candidate python_candidate
  RUNTIME_NODE_CMD=""
  RUNTIME_PYTHON_CMD=""

  for candidate in \
    "${LTN_NODE_PATH:-}" \
    "${LTN_NODE_RUNTIME_DIR}/bin/node" \
    /opt/homebrew/bin/node \
    /usr/local/bin/node \
    "$(command -v node 2>/dev/null || true)"; do
    if [ -n "${candidate}" ] && [ -x "${candidate}" ] && "${candidate}" --version >/dev/null 2>&1; then
      RUNTIME_NODE_CMD="${candidate}"
      break
    fi
  done

  for python_candidate in \
    "${LTN_PYTHON_PATH:-}" \
    "${LTN_PYTHON_BIN_DIR}/python3" \
    /opt/homebrew/bin/python3 \
    /usr/local/bin/python3 \
    "$(command -v python3 2>/dev/null || true)" \
    "$(command -v python 2>/dev/null || true)"; do
    [ -n "${python_candidate}" ] && [ -x "${python_candidate}" ] || continue
    if [ "${OS_NAME}" = "macos" ] && [ "${python_candidate}" = "/usr/bin/python3" ] && \
       ! /usr/bin/xcode-select -p >/dev/null 2>&1; then
      continue
    fi
    if "${python_candidate}" -c 'import sys; raise SystemExit(0 if sys.version_info >= (3, 8) else 1)' >/dev/null 2>&1; then
      RUNTIME_PYTHON_CMD="${python_candidate}"
      break
    fi
  done
}

ensure_runtime_dependencies() {
  local node_major runtime_dir venv_python marker venv_base_prefix
  [ -f "${CODEX_HOME}/browser-mcp.mjs" ] && echo "Browser MCP runtime: da cai" || echo "Browser MCP runtime: chua co - chay Repair"
  resolve_runtime_commands
  if [ "${OS_NAME}" = "macos" ] && [ "${LTN_SKIP_RUNTIME_INSTALL:-0}" != "1" ]; then
    echo "Kiem tra LTN managed runtime cho macOS..."
    install_macos_managed_runtimes
    resolve_runtime_commands
  fi
  node_major=0
  if [ -n "${RUNTIME_NODE_CMD}" ]; then
    node_major="$(runtime_node_major "${RUNTIME_NODE_CMD}")"
  fi
  if [ -z "${RUNTIME_NODE_CMD}" ] || [ "${node_major}" -lt 20 ] || [ -z "${RUNTIME_PYTHON_CMD}" ]; then
    echo "Kiem tra Node.js 20+ va Python 3..."
    if [ "${LTN_SKIP_RUNTIME_INSTALL:-0}" != "1" ] && ! install_runtime_packages; then
      if [ "${OS_NAME}" = "macos" ]; then
        die_code 12 "Khong tu dong cai duoc Node.js/Python runtime rieng cho LTN tren macOS. Kiem tra mang roi chay Repair."
      fi
      echo "Canh bao: khong tu dong cai duoc Node.js/Python. Hay cai thu cong roi chay Repair." >&2
    fi
    resolve_runtime_commands
  fi

  if [ "${OS_NAME}" = "linux" ] && [ "${LTN_SKIP_RUNTIME_INSTALL:-0}" != "1" ]; then
    node_major=0
    if [ -n "${RUNTIME_NODE_CMD}" ]; then
      node_major="$(runtime_node_major "${RUNTIME_NODE_CMD}")"
    fi
    if [ -z "${RUNTIME_NODE_CMD}" ] || [ "${node_major}" -lt 20 ]; then
      # Distro Node is too old; install a private copy (no sudo, does not touch apt).
      if ( install_ltn_node_runtime ); then
        resolve_runtime_commands
      else
        echo "Canh bao: khong cai duoc Node.js 22 rieng cho LTN; tiep tuc voi Node hien co." >&2
      fi
    fi
  fi

  if [ "${OS_NAME}" = "macos" ]; then
    node_major=0
    if [ -n "${RUNTIME_NODE_CMD}" ]; then
      node_major="$(runtime_node_major "${RUNTIME_NODE_CMD}")"
    fi
    if [ -z "${RUNTIME_NODE_CMD}" ] || [ "${node_major}" -lt 20 ] || [ -z "${RUNTIME_PYTHON_CMD}" ]; then
      die_code 12 "Node.js 20+ hoac Python 3 chua san sang sau khi cai LTN runtime. Chay Repair hoac lien he IT."
    fi
  fi

  if [ -n "${RUNTIME_NODE_CMD}" ]; then
    node_major="$(runtime_node_major "${RUNTIME_NODE_CMD}")"
    echo "Node.js: $(${RUNTIME_NODE_CMD} --version 2>/dev/null || true)"
    if [ "${node_major}" -lt 20 ]; then
      echo "Canh bao: Node.js hien tai nho hon 20; ltn-9router va 9Router real co the khong chay du." >&2
    fi
  else
    echo "Canh bao: chua co Node.js; bridge va ltn-9router se chua dung duoc." >&2
  fi

  if [ -z "${RUNTIME_PYTHON_CMD}" ]; then
    if [ "${OS_NAME}" = "macos" ]; then
      die_code 12 "Khong co Python runtime cho LTN Skills sau khi cai dat."
    fi
    echo "Canh bao: chua co Python 3; phan tich PDF/Excel se bao loi cho den khi cai Python." >&2
    return 0
  fi

  runtime_dir="${CODEX_HOME}/pdf-runtime"
  venv_python="${runtime_dir}/bin/python"
  if [ "${OS_NAME}" = "macos" ] && [ -x "${venv_python}" ]; then
    venv_base_prefix="$("${venv_python}" -c 'import sys; print(sys.base_prefix)' 2>/dev/null || true)"
    case "${venv_base_prefix}" in
      "${LTN_PYTHON_MANAGED_DIR}"/*) ;;
      *)
        echo "Dang chuyen Python Skill runtime cu sang LTN managed runtime..."
        rm -rf "${runtime_dir}"
        ;;
    esac
  fi
  # A venv keeps pointing at the Python it was created from. If that Python was
  # removed or upgraded, bin/python still exists but cannot start: rebuild it.
  if [ -x "${venv_python}" ] && ! "${venv_python}" -c 'import sys' >/dev/null 2>&1; then
    echo "Python Skill runtime cu da hong (ban Python goc da bi go). Dang tao lai..."
    rm -rf "${runtime_dir}"
  fi
  mkdir -p "${runtime_dir}"
  if [ ! -x "${venv_python}" ]; then
    if [ "${OS_NAME}" = "macos" ]; then
      local uv_bin
      uv_bin="$(resolve_ltn_uv_command 2>/dev/null || true)"
      [ -n "${uv_bin}" ] || die_code 12 "Khong co uv runtime de tao moi truong Python cho Skills."
      if ! UV_PYTHON_INSTALL_DIR="${LTN_PYTHON_MANAGED_DIR}" \
           "${uv_bin}" venv --python "${RUNTIME_PYTHON_CMD}" --no-progress "${runtime_dir}"; then
        die_code 12 "Khong tao duoc Python venv cho LTN Skills."
      fi
    elif ! "${RUNTIME_PYTHON_CMD}" -m venv "${runtime_dir}" >/dev/null 2>&1; then
      echo "Canh bao: khong tao duoc Python venv cho PDF/Excel." >&2
      return 0
    fi
  fi
  marker="${runtime_dir}/.ltn-document-deps-v5"
  if { [ ! -f "${marker}" ] || ! "${venv_python}" -c 'import pypdf, pdfplumber, pymupdf, openpyxl, docx, tomli' >/dev/null 2>&1; } &&
     [ "${LTN_SKIP_RUNTIME_INSTALL:-0}" != "1" ]; then
    echo "Dang cai thu vien Word/Excel/PDF..."
    if [ "${OS_NAME}" = "macos" ]; then
      local uv_bin
      uv_bin="$(resolve_ltn_uv_command 2>/dev/null || true)"
      [ -n "${uv_bin}" ] || die_code 12 "Khong co uv runtime de cai dependency LTN Skills."
      if ! "${uv_bin}" pip install --python "${venv_python}" --upgrade pypdf pdfplumber 'pymupdf>=1.26,<2' openpyxl python-docx tomli; then
        die_code 12 "Khong tai duoc dependency PDF/Excel cho LTN Skills. Kiem tra mang roi chay Repair."
      fi
    elif ! "${venv_python}" -m pip install --disable-pip-version-check --upgrade pypdf pdfplumber 'pymupdf>=1.26,<2' openpyxl python-docx tomli; then
      echo "Canh bao: khong tai duoc thu vien PDF/Excel. Kiem tra mang roi chay Repair." >&2
      return 0
    fi
    printf 'pypdf\npdfplumber\npymupdf\nopenpyxl\npython-docx\ntomli\n' > "${marker}"
    chmod 600 "${marker}"
  fi

  if ! "${venv_python}" -c 'import pypdf, pdfplumber, pymupdf, openpyxl, docx, tomli' >/dev/null 2>&1; then
    if [ "${OS_NAME}" = "macos" ]; then
      die_code 12 "LTN Skill runtime chua day du dependency PDF/Excel sau khi cai."
    fi
    echo "Canh bao: Python runtime thieu dependency PDF/Excel." >&2
  fi
  echo "Python Skill runtime: ${venv_python}"
}

install_local_tools() {
  local gateway_root tools_dir asset asset_path asset_tmp
  gateway_root="${GATEWAY_BASE_URL%/}"
  gateway_root="${gateway_root%/v1}"
  tools_dir="${CODEX_HOME}/tools"
  mkdir -p "${tools_dir}"
  chmod 700 "${tools_dir}"
  for asset in 9router-client.mjs pdf-extract.py document-tool.py muse-image.py; do
    asset_path="${tools_dir}/${asset}"
    asset_tmp="${asset_path}.$$.$(date +%s).tmp"
    if ! curl --fail --silent --show-error --max-redirs 0 \
      --output "${asset_tmp}" "${gateway_root}/install/tools/${asset}"; then
      rm -f "${asset_tmp}"
      die_code 32 "Khong the tai local tool ${asset} tu Gateway."
    fi
    chmod 700 "${asset_tmp}"
    mv "${asset_tmp}" "${asset_path}"
  done

  asset="spreadsheet-audit.py"
  asset_path="${tools_dir}/${asset}"
  asset_tmp="${asset_path}.$$.$(date +%s).tmp"
  if curl --fail --silent --show-error --max-redirs 0 \
    --output "${asset_tmp}" "${gateway_root}/install/tools/${asset}"; then
    chmod 700 "${asset_tmp}"
    mv "${asset_tmp}" "${asset_path}"
  else
    rm -f "${asset_tmp}"
    echo "Canh bao: Chua tai duoc cong cu Excel co cau truc; Browser va cac chuc nang khac van dung duoc. Admin can trien khai spreadsheet-audit.py roi chay Repair." >&2
  fi

  cat > "${BIN_DIR}/ltn-9router" <<EOF
#!/usr/bin/env bash
set -euo pipefail
node_bin="\${LTN_NODE_PATH:-\${LTN_BROWSER_NODE_PATH:-${RUNTIME_NODE_CMD:-node}}}"
exec "\${node_bin}" "${tools_dir}/9router-client.mjs" "\$@"
EOF
  chmod 700 "${BIN_DIR}/ltn-9router"
  cat > "${BIN_DIR}/ltn-pdf" <<EOF
#!/usr/bin/env bash
set -euo pipefail
if [ -n "\${LTN_PYTHON_PATH:-}" ]; then
  python_bin="\${LTN_PYTHON_PATH}"
elif [ -x "${CODEX_HOME}/pdf-runtime/bin/python" ]; then
  python_bin="${CODEX_HOME}/pdf-runtime/bin/python"
else
  python_bin="\${PYTHON_BIN:-\${RUNTIME_PYTHON_CMD:-python3}}"
fi
exec "\${python_bin}" "${tools_dir}/pdf-extract.py" "\$@"
EOF
  chmod 700 "${BIN_DIR}/ltn-pdf"
  cat > "${BIN_DIR}/ltn-muse" <<EOF
#!/usr/bin/env bash
set -euo pipefail
if [ -n "\${LTN_PYTHON_PATH:-}" ]; then
  python_bin="\${LTN_PYTHON_PATH}"
elif [ -x "${CODEX_HOME}/pdf-runtime/bin/python" ]; then
  python_bin="${CODEX_HOME}/pdf-runtime/bin/python"
else
  python_bin="\${PYTHON_BIN:-\${RUNTIME_PYTHON_CMD:-python3}}"
fi
exec "\${python_bin}" "${tools_dir}/muse-image.py" "\$@"
EOF
  chmod 700 "${BIN_DIR}/ltn-muse"
  echo "Da cai lenh mang: ltn-9router"
  echo "Da cai lenh PDF: ltn-pdf"
  echo "Da cai lenh Muse: ltn-muse"
}

verify_codex_managed_runtime_config() {
  local mcp_json
  if ! grep -Eq '^[[:space:]]*model_provider[[:space:]]*=[[:space:]]*"ltn_gateway"[[:space:]]*$' "${CONFIG_PATH}"; then
    die_code 34 "Cau hinh model_provider=ltn_gateway chua duoc ghi dung vao config.toml."
  fi
  if ! mcp_json="$("${CODEX_CMD_PATH}" mcp get simi_browser --json 2>/dev/null)"; then
    if ! mcp_json="$("${CODEX_CMD_PATH}" mcp get simi_browser 2>/dev/null)"; then
      echo "Canh bao: Codex CLI hien tai chua xac minh duoc MCP simi_browser; hay chay Status sau khi mo Terminal moi." >&2
      return 0
    fi
  fi
  if ! printf '%s' "${mcp_json}" | grep -q 'browser-mcp.mjs'; then
    die_code 34 "Codex khong tim thay MCP simi_browser sau khi cai dat."
  fi
  echo "Codex runtime config: provider ltn_gateway + MCP simi_browser OK"
}

# Văn Phòng AI chạy bộ cài ẩn: in mốc "[SIMI-STEP] <bước>" để app hiện đúng bước (chạy bằng lệnh thì không in)
simi_step() {
  if [ "${LTN_FROM_APP:-}" = "1" ]; then echo "[SIMI-STEP] $1"; fi
}

install_common_codex_plugins() {
  # Only use marketplace entries exposed by this installation; do not invent sources.
  if ! "${RUNTIME_NODE_CMD:-node}" - "${CODEX_CMD_PATH}" <<'PLUGINJS'
const { spawnSync } = require("node:child_process");
const codex = process.argv[2];
const defaults = ["documents", "pdf", "spreadsheets", "presentations", "template-creator", "visualize", "computer-use"];
try {
  const result = spawnSync(codex, ["plugin", "list", "--available", "--json"], { encoding: "utf8", timeout: 60000 });
  if (result.status !== 0) throw new Error("Codex plugin list is unavailable");
  const catalog = JSON.parse(result.stdout);
  for (const name of defaults) {
    if ((catalog.installed || []).some(p => p.name === name)) continue;
    const entry = (catalog.available || []).find(p => p.name === name);
    if (!entry) {
      console.warn("Plugin '" + name + "' is not in the configured marketplace; open Codex Desktop and rerun the installer.");
      continue;
    }
    const added = spawnSync(codex, ["plugin", "add", entry.pluginId, "--json"], { encoding: "utf8", timeout: 120000 });
    if (added.status !== 0) console.warn("Could not install plugin '" + name + "': " + (added.error?.message || added.stderr || added.stdout));
    else console.log("  Plugin installed: " + name);
  }
} catch (error) {
  console.warn("Common plugins were not installed: " + error.message + ". Gateway setup will continue.");
}
PLUGINJS
  then
    echo "Common plugins were not installed; Gateway setup will continue." >&2
  fi
}

install_simi_auto_update() {
  # Per-user job: at login and every 6 hours, refresh skills/tools from the Gateway.
  local gateway_root script_path script_tmp node_bin plist_path unit_dir job
  gateway_root="${GATEWAY_BASE_URL%/}"
  gateway_root="${gateway_root%/v1}"
  script_path="${CODEX_HOME}/auto-update.mjs"
  script_tmp="${script_path}.$$.tmp"
  if ! curl --fail --silent --show-error --max-redirs 0 \
    --output "${script_tmp}" "${gateway_root}/install/tools/auto-update.mjs"; then
    rm -f "${script_tmp}"
    echo "Canh bao: chua cai duoc auto-update." >&2
    return 0
  fi
  chmod 700 "${script_tmp}"
  mv "${script_tmp}" "${script_path}"
  printf '3' > "${CODEX_HOME}/ltn-installer-version"
  node_bin="${RUNTIME_NODE_CMD:-$(command -v node 2>/dev/null || true)}"
  if [ -z "${node_bin}" ]; then
    echo "Canh bao: thieu Node.js, khong tao lich auto-update." >&2
    return 0
  fi
  mkdir -p "${CODEX_HOME}/logs"

  case "${OS_NAME}" in
    macos)
      plist_path="${HOME}/Library/LaunchAgents/vn.simi.auto-update.plist"
      mkdir -p "${HOME}/Library/LaunchAgents"
      cat > "${plist_path}" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>vn.simi.auto-update</string>
  <key>ProgramArguments</key>
  <array>
    <string>${node_bin}</string>
    <string>${script_path}</string>
    <string>--gateway</string><string>${gateway_root}</string>
    <string>--codex-home</string><string>${CODEX_HOME}</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>StartInterval</key><integer>21600</integer>
  <key>ProcessType</key><string>Background</string>
  <key>StandardErrorPath</key><string>${CODEX_HOME}/logs/auto-update.err</string>
</dict>
</plist>
EOF
      launchctl bootout "gui/$(id -u)/vn.simi.auto-update" >/dev/null 2>&1 || true
      launchctl bootstrap "gui/$(id -u)" "${plist_path}" >/dev/null 2>&1 || \
        launchctl load -w "${plist_path}" >/dev/null 2>&1 || true
      echo "Auto-update: skill/cong cu SIMI tu cap nhat khi dang nhap va moi 6 gio (launchd)."
      ;;
    linux)
      unit_dir="${XDG_CONFIG_HOME:-${HOME}/.config}/systemd/user"
      if command -v systemctl >/dev/null 2>&1 && systemctl --user show-environment >/dev/null 2>&1; then
        mkdir -p "${unit_dir}"
        cat > "${unit_dir}/simi-auto-update.service" <<EOF
[Unit]
Description=SIMI skill and tool auto-update

[Service]
Type=oneshot
ExecStart="${node_bin}" "${script_path}" --gateway "${gateway_root}" --codex-home "${CODEX_HOME}"
EOF
        cat > "${unit_dir}/simi-auto-update.timer" <<'EOF'
[Unit]
Description=Run SIMI auto-update at login and every 6 hours

[Timer]
OnStartupSec=2min
OnUnitActiveSec=6h
Persistent=true

[Install]
WantedBy=timers.target
EOF
        systemctl --user daemon-reload >/dev/null 2>&1 || true
        systemctl --user enable --now simi-auto-update.timer >/dev/null 2>&1 || true
        echo "Auto-update: skill/cong cu SIMI tu cap nhat khi dang nhap va moi 6 gio (systemd --user)."
      elif command -v crontab >/dev/null 2>&1; then
        job="\"${node_bin}\" \"${script_path}\" --gateway \"${gateway_root}\" --codex-home \"${CODEX_HOME}\" >/dev/null 2>&1 # simi-auto-update"
        { crontab -l 2>/dev/null | grep -v 'simi-auto-update'; printf '17 */6 * * * %s\n' "${job}"; printf '@reboot sleep 120; %s\n' "${job}"; } | crontab - || true
        echo "Auto-update: skill/cong cu SIMI tu cap nhat moi 6 gio (cron)."
      else
        echo "Canh bao: khong co systemd --user hoac cron; chi cap nhat khi dung updatesimi." >&2
      fi
      ;;
  esac
}

remove_simi_auto_update() {
  case "${OS_NAME}" in
    macos)
      launchctl bootout "gui/$(id -u)/vn.simi.auto-update" >/dev/null 2>&1 || true
      rm -f "${HOME}/Library/LaunchAgents/vn.simi.auto-update.plist"
      ;;
    linux)
      if command -v systemctl >/dev/null 2>&1; then
        systemctl --user disable --now simi-auto-update.timer >/dev/null 2>&1 || true
      fi
      rm -f "${XDG_CONFIG_HOME:-${HOME}/.config}/systemd/user/simi-auto-update.service" \
        "${XDG_CONFIG_HOME:-${HOME}/.config}/systemd/user/simi-auto-update.timer"
      if command -v crontab >/dev/null 2>&1 && crontab -l 2>/dev/null | grep -q 'simi-auto-update'; then
        crontab -l 2>/dev/null | grep -v 'simi-auto-update' | crontab - || true
      fi
      ;;
  esac
  rm -f "${CODEX_HOME}/auto-update.mjs" "${CODEX_HOME}/auto-update.lock" "${CODEX_HOME}/ltn-installer-version"
}
install_or_repair() {
  local client_id
  ensure_dirs
  detect_arch
  require_basic_dependencies
  simi_step codex
  ensure_codex_cli_healthy
  simi_step tools
  ensure_runtime_dependencies
  echo "[6/7] Cau hinh SIMI Gateway..."
  read_team_key
  fetch_and_validate_gateway
  client_id="$(get_or_create_client_id)"
  store_credential
  install_playwright_mcp
  install_camofox_mcp
  merge_config "${client_id}"
  simi_step skills
  echo "[7/7] Cai full skill 9Router..."
  install_managed_9router_skills
  install_browser_bridge
  install_simi_chrome_launcher
  install_linux_browser_autostart
  install_local_tools
  install_simi_auto_update
  simi_step config
  verify_codex_managed_runtime_config
  if [ "${LTN_FROM_APP:-}" = "1" ]; then
    # cài từ Văn Phòng AI: plugin Codex Desktop chạy nền (tách khỏi luồng ra của bộ cài), không bắt người dùng chờ
    (install_common_codex_plugins </dev/null >/dev/null 2>&1 &)
    echo "  Plugin Codex Desktop: dang cai nen."
  else
    install_common_codex_plugins
  fi
  diagnose_codex_cli >/dev/null 2>&1 || die_code 21 "Codex CLI bi loi sau khi cau hinh. Vui long lien he IT."
  echo ""
  echo "Cài đặt LTN Codex hoàn tất."
  case "${OS_NAME}" in
    macos) echo "Hệ điều hành: macOS" ;;
    linux) echo "Hệ điều hành: Linux" ;;
  esac
  echo "Codex CLI: ${CODEX_VERSION}"
  echo "Gateway: ${GATEWAY_BASE_URL%/}"
  echo "Model mặc định: ${DEFAULT_MODEL}"
  echo ""
  echo "Bước tiếp theo:"
  echo "  1. Mở cửa sổ Terminal mới."
  echo "  2. Kiểm tra: codex --version"
  echo "  3. Khởi động: codex"
  case "${OS_NAME}" in
    macos)
      if [ "${CONFIG_CHANGED}" = "0" ]; then
        echo "  4. Cau hinh khong doi: tao New chat. Neu Codex Desktop van bao loi cu, thoat han (Quit) roi mo lai mot lan."
      else
        echo "  4. Provider/MCP da thay doi: dong va mo lai Codex Desktop mot lan de giao dien nap cau hinh moi."
      fi
      ;;
    linux)
      echo "  4. Nếu lệnh codex chưa được nhận diện, đăng xuất rồi đăng nhập lại."
      ;;
  esac
}

status() {
  local client_id redacted skill_name skill_count mcp_json linux_autostart_path
  ensure_dirs
  echo "OS: ${OS_NAME}"
  detect_arch
  echo "Architecture: $(uname -m)"
  if diagnose_codex_cli; then
    echo "Codex command: ${CODEX_CMD_PATH}"
    echo "Codex install type: ${CODEX_INSTALL_KIND}"
    echo "Codex healthy: yes"
    echo "Codex version: ${CODEX_VERSION}"
  else
    echo "Codex command: ${CODEX_CMD_PATH:-not found}"
    echo "Codex install type: ${CODEX_INSTALL_KIND}"
    echo "Codex healthy: no"
    echo "Codex reason: ${CODEX_HEALTH_REASON}"
    if [ -n "${CODEX_HEALTH_OUTPUT}" ]; then
      echo "Codex diagnostic: ${CODEX_HEALTH_OUTPUT}"
    fi
  fi
  [ -f "${CONFIG_PATH}" ] && echo "config.toml: có" || echo "config.toml: chưa có"
  if [ -f "${CONFIG_PATH}" ] && grep -q 'model_providers.ltn_gateway' "${CONFIG_PATH}"; then
    echo "provider ltn_gateway: có"
  else
    echo "provider ltn_gateway: chưa có"
  fi
  if [ -f "${CLIENT_ID_PATH}" ]; then
    client_id="$(tr -d '\r\n' < "${CLIENT_ID_PATH}")"
    if is_uuid "${client_id}"; then
      redacted="$(printf '%s' "${client_id}" | cut -c1-8)"
      echo "Client ID: ${redacted}-..."
    else
      echo "Client ID: không hợp lệ"
    fi
  else
    echo "Client ID: chưa có"
  fi
  if [ -x "${HELPER_PATH}" ] && "${HELPER_PATH}" >/dev/null 2>&1; then
    echo "Credential: có"
  else
    echo "Credential: chưa có hoặc không đọc được"
  fi
  skill_count=0
  for skill_name in ${MANAGED_SKILL_NAMES}; do
    if [ -f "${CODEX_HOME}/skills/${skill_name}/SKILL.md" ]; then
      skill_count=$((skill_count + 1))
    fi
  done
  echo "Simi skills: ${skill_count}/15"
  if [ -r "${BRIDGE_TOKEN_PATH}" ]; then
    echo "Browser bridge token: da tao"
  else
    echo "Browser bridge token: chua tao"
  fi
  resolve_runtime_commands
  if [ -n "${RUNTIME_NODE_CMD}" ]; then
    echo "Node.js: $(${RUNTIME_NODE_CMD} --version 2>/dev/null || true)"
  else
    echo "Node.js: chua co"
  fi
  if [ -n "${RUNTIME_PYTHON_CMD}" ]; then
    echo "Python: ${RUNTIME_PYTHON_CMD}"
  else
    echo "Python: chua co"
  fi
  [ -x "${CODEX_HOME}/pdf-runtime/bin/python" ] && echo "PDF runtime: da tao" || echo "PDF runtime: chua tao"
  if [ "${OS_NAME}" = "linux" ]; then
    linux_autostart_path="${XDG_CONFIG_HOME:-${HOME}/.config}/autostart/simi-browser.desktop"
    [ -f "${linux_autostart_path}" ] && echo "SIMI Browser autostart: da bat" || echo "SIMI Browser autostart: chua bat - chay Repair"
  fi
  if [ -n "${CODEX_CMD_PATH}" ]; then
    if mcp_json="$("${CODEX_CMD_PATH}" mcp get simi_browser --json 2>/dev/null)" ||
       mcp_json="$("${CODEX_CMD_PATH}" mcp get simi_browser 2>/dev/null)"; then
      echo "Codex config parser: OK"
      if grep -Eq '^[[:space:]]*model_provider[[:space:]]*=[[:space:]]*"ltn_gateway"[[:space:]]*$' "${CONFIG_PATH}"; then
        echo "Codex configured provider: ltn_gateway"
      else
        echo "Codex configured provider: khong dung"
      fi
      if printf '%s' "${mcp_json}" | grep -q 'browser-mcp.mjs'; then
        echo "Codex MCP registry: simi_browser"
      else
        echo "Codex MCP registry: khong tim thay"
      fi
    else
      echo "Codex config parser: loi"
    fi
  fi
  gateway_health_status
}

uninstall_ltn() {
  local account skill_name skill_dir linux_autostart_path
  account="$(id -un)"
  remove_managed_config
  remove_simi_auto_update
  rm -f "${HELPER_PATH}" "${CLIENT_ID_PATH}" "${LINUX_KEY_PATH}" "${BRIDGE_TOKEN_PATH}" "${CODEX_HOME}/browser-bridge.mjs" "${CODEX_HOME}/browser-page.mjs" "${CODEX_HOME}/browser-cdp.mjs" "${CODEX_HOME}/chrome-debug.mjs" "${CODEX_HOME}/browser-mcp.mjs"
  rm -f "${BIN_DIR}/ltn-9router" "${BIN_DIR}/ltn-pdf" "${BIN_DIR}/ltn-muse"
  rm -rf "${CODEX_HOME}/tools" "${CODEX_HOME}/pdf-runtime" "${LTN_RUNTIME_DIR}"
  rm -rf "${CODEX_HOME}/browser-extension"
  rm -f "${BIN_DIR}/ltn-browser-bridge" "${BIN_DIR}/ltn-browser-page" "${BIN_DIR}/ltn-chrome-debug"
  if [ "${OS_NAME}" = "linux" ]; then
    linux_autostart_path="${XDG_CONFIG_HOME:-${HOME}/.config}/autostart/simi-browser.desktop"
    rm -f "${linux_autostart_path}"
  fi
  for skill_name in ${MANAGED_SKILL_NAMES}; do
    skill_dir="${CODEX_HOME}/skills/${skill_name}"
    rm -f "${skill_dir}/SKILL.md"
    rmdir "${skill_dir}" 2>/dev/null || true
  done
  if [ "${OS_NAME}" = "macos" ]; then
    /usr/bin/security delete-generic-password -a "${account}" -s "${KEYCHAIN_SERVICE}" >/dev/null 2>&1 || true
  elif command -v secret-tool >/dev/null 2>&1; then
    secret-tool clear service ltn-codex account "${account}" >/dev/null 2>&1 || true
  fi
  echo "Đã gỡ cấu hình LTN Codex. Không gỡ Codex CLI."
}

main() {
  detect_os
  if [ -z "${MODE}" ]; then
    read_menu_choice
  fi

  case "${MODE}" in
    --install|--repair|--status|--uninstall|--update) ;;
    *) die "Flag không hợp lệ. Dùng --install, --update, --repair, --status hoặc --uninstall." ;;
  esac

  case "${MODE}" in
    --install|--repair|--update) install_or_repair ;;
    --status) status ;;
    --uninstall) uninstall_ltn ;;
  esac
}

if [ "${LTN_CODEX_SOURCE_ONLY:-0}" != "1" ]; then
  main
fi
