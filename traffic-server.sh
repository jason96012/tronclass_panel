#!/usr/bin/env bash
# ── TRAFFIC_SIM_V1：SIKQU10 交通號誌模擬器 sidecar 啟動器 ──────────────────
# 對外網域：https://traffic.jasoncloudserver.me → Cloudflare Tunnel → http://127.0.0.1:26201
# 適用映像：ghcr.io/ptero-eggs/yolks:rust_latest（Debian glibc slim，無預裝 python3/g++，非 root）
#
# 容器埠號配置（避開所有既有服務）：
#   26000                          主 Rust 面板
#   26001/26011-26013/26021/26101+ Filebrowser + Caddy
#   8080                           LINE webhook
#   4097                           opencode sidecar
#   18765                          既有的 sidecar
#   26200                          shop-static-server.sh
#   26201                          本服務（traffic-server.sh，僅聽 127.0.0.1）
#
# 注意：本檔會被 ptero-start.sh（set -uo pipefail）source，請勿加上 set -e。

_TRF_BASE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TRAFFIC_ENABLE="${TRAFFIC_ENABLE:-1}"
TRF_DIR="${TRF_DIR:-$_TRF_BASE/traffic}"
TRF_PORT="${TRF_PORT:-26201}"
TRF_VENV="${TRF_VENV:-$TRF_DIR/.venv}"
TRF_PYTHON_VERSION="${TRF_PYTHON_VERSION:-3.12}"
TRF_UV_BIN="${TRF_UV_BIN:-$_TRF_BASE/uv}"
TRF_UV_PY_DIR="${TRF_UV_PY_DIR:-$_TRF_BASE/.uv-python}"
TRF_UV_CACHE="${TRF_UV_CACHE:-$_TRF_BASE/.cache/uv}"
TRF_LOG_DIR="${TRF_LOG_DIR:-$_TRF_BASE/logs}"
TRF_RUN_DIR="${TRF_RUN_DIR:-$_TRF_BASE/run}"
TRF_PID_FILE="$TRF_LOG_DIR/traffic.pid"
TRF_LOG_FILE="$TRF_LOG_DIR/traffic.log"
TRF_BOOT_LOG="$TRF_LOG_DIR/traffic-boot.log"
TRF_WD_LOG="$TRF_LOG_DIR/traffic-watchdog.log"
TRF_WD_LAST="$TRF_LOG_DIR/traffic-watchdog.last"
TRF_STARTED_FILE="$TRF_LOG_DIR/traffic-started.at"
TRF_HTTP_FAIL_FILE="$TRF_LOG_DIR/traffic-http-failures"
TRF_LOCK_DIR="$TRF_RUN_DIR/traffic-bootstrap.lock"

traffic_lock_active() {
  [[ -d "$TRF_LOCK_DIR" ]] || return 1
  local lpid=""
  lpid="$(cat "$TRF_LOCK_DIR/pid" 2>/dev/null || true)"
  if [[ "$lpid" =~ ^[0-9]+$ ]] && kill -0 "$lpid" 2>/dev/null; then
    return 0
  fi
  rm -rf "$TRF_LOCK_DIR" 2>/dev/null || true
  return 1
}

traffic_lock_acquire() {
  mkdir -p "$TRF_RUN_DIR"
  local self_pid="${BASHPID:-$$}"
  if mkdir "$TRF_LOCK_DIR" 2>/dev/null; then
    printf '%s\n' "$self_pid" > "$TRF_LOCK_DIR/pid"
    return 0
  fi
  if traffic_lock_active; then
    return 1
  fi
  if mkdir "$TRF_LOCK_DIR" 2>/dev/null; then
    printf '%s\n' "$self_pid" > "$TRF_LOCK_DIR/pid"
    return 0
  fi
  return 1
}

traffic_lock_release() {
  local self_pid="${BASHPID:-$$}"
  local lpid=""
  lpid="$(cat "$TRF_LOCK_DIR/pid" 2>/dev/null || true)"
  if [[ "$lpid" == "$self_pid" || -z "$lpid" ]]; then
    rm -rf "$TRF_LOCK_DIR" 2>/dev/null || true
  fi
}

traffic_python() {
  if [[ -x "$TRF_VENV/bin/python" ]] \
     && "$TRF_VENV/bin/python" -c "import numpy, pandas" >/dev/null 2>&1; then
    printf '%s' "$TRF_VENV/bin/python"
    return 0
  fi
  if command -v python3 >/dev/null 2>&1 \
     && python3 -c "import numpy, pandas" >/dev/null 2>&1; then
    command -v python3
    return 0
  fi
  return 1
}

traffic_uv_arch() {
  case "$(uname -m)" in
    x86_64|amd64)  printf 'x86_64' ;;
    aarch64|arm64) printf 'aarch64' ;;
    *)             return 1 ;;
  esac
}

traffic_bootstrap_env() {
  traffic_python >/dev/null 2>&1 && return 0

  # 檢查剩餘磁碟空間（至少預留 300 MB 供下載與解壓，裝完會清快取）
  local avail_kb=0
  avail_kb="$(df -k "$_TRF_BASE" 2>/dev/null | awk 'NR==2 {print $4}' || echo 0)"
  if [[ "$avail_kb" =~ ^[0-9]+$ ]] && (( avail_kb > 0 && avail_kb < 307200 )); then
    echo "[traffic] 磁碟剩餘空間不足（${avail_kb} KB < 300 MB），略過 Python 環境建立"
    return 1
  fi

  local arch=""
  if ! arch="$(traffic_uv_arch)"; then
    echo "[traffic] 不支援的 CPU 架構：$(uname -m)"
    return 1
  fi

  if [[ ! -x "$TRF_UV_BIN" ]]; then
    local url="https://github.com/astral-sh/uv/releases/latest/download/uv-${arch}-unknown-linux-musl.tar.gz"
    local tmp_dir="$_TRF_BASE/.uv-install-tmp"
    local tgz="$tmp_dir/uv.tar.gz"
    rm -rf "$tmp_dir"
    mkdir -p "$tmp_dir"
    echo "[traffic] 下載單檔 uv（${arch}）：${url}"
    if ! curl -fL --retry 3 --retry-delay 2 --max-time 180 -o "$tgz" "$url"; then
      echo "[traffic] uv 下載失敗"
      rm -rf "$tmp_dir"
      return 1
    fi
    if ! tar -xzf "$tgz" -C "$tmp_dir"; then
      echo "[traffic] uv 解壓失敗"
      rm -rf "$tmp_dir"
      return 1
    fi
    local found_uv=""
    found_uv="$(find "$tmp_dir" -type f -name 'uv' 2>/dev/null | head -1 || true)"
    if [[ -z "$found_uv" || ! -f "$found_uv" ]]; then
      echo "[traffic] 解壓後找不到 uv 執行檔"
      rm -rf "$tmp_dir"
      return 1
    fi
    mv -f "$found_uv" "$TRF_UV_BIN"
    chmod u+x "$TRF_UV_BIN" 2>/dev/null || true
    rm -rf "$tmp_dir"
    echo "[traffic] uv 下載完成：$("$TRF_UV_BIN" --version 2>/dev/null || echo ok)"
  fi

  mkdir -p "$TRF_UV_PY_DIR" "$TRF_UV_CACHE"
  if [[ ! -x "$TRF_VENV/bin/python" ]]; then
    echo "[traffic] 建立獨立 Python ${TRF_PYTHON_VERSION} 虛擬環境 → $TRF_VENV"
    if ! UV_PYTHON_INSTALL_DIR="$TRF_UV_PY_DIR" \
         UV_CACHE_DIR="$TRF_UV_CACHE" \
         UV_PYTHON_DOWNLOADS=automatic \
         "$TRF_UV_BIN" venv --clear --python "$TRF_PYTHON_VERSION" "$TRF_VENV"; then
      echo "[traffic] 建立 Python 虛擬環境失敗"
      return 1
    fi
  fi

  echo "[traffic] 安裝預編 wheel（numpy、pandas；強制 --only-binary=:all: 不觸發 g++）"
  if ! UV_PYTHON_INSTALL_DIR="$TRF_UV_PY_DIR" \
       UV_CACHE_DIR="$TRF_UV_CACHE" \
       "$TRF_UV_BIN" pip install \
         --python "$TRF_VENV/bin/python" \
         --only-binary=:all: \
         "numpy>=1.24,<3" "pandas>=2.0,<3"; then
    echo "[traffic] numpy / pandas 安裝失敗"
    return 1
  fi

  # 清除下載快取以節省容器硬碟空間
  rm -rf "$TRF_UV_CACHE" 2>/dev/null || true
  echo "[traffic] Python 環境準備完成（$("$TRF_VENV/bin/python" -c 'import numpy, pandas; print(f"numpy={numpy.__version__}, pandas={pandas.__version__}")' 2>/dev/null || echo ok)）"
  return 0
}

traffic_ready() {
  [[ -s "$TRF_PID_FILE" ]] || return 1
  local pid=""
  pid="$(cat "$TRF_PID_FILE" 2>/dev/null || true)"
  [[ "$pid" =~ ^[0-9]+$ ]] || return 1
  kill -0 "$pid" 2>/dev/null || return 1
  local cmdline=""
  cmdline="$(tr '\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null || true)"
  [[ "$cmdline" =~ app\.py ]]
}

traffic_start() {
  [[ "${TRAFFIC_ENABLE:-1}" == "1" ]] || return 0
  mkdir -p "$TRF_LOG_DIR" "$TRF_RUN_DIR"

  if [[ ! -f "$TRF_DIR/app.py" ]]; then
    echo "[traffic] 找不到 $TRF_DIR/app.py，略過啟動"
    return 1
  fi

  if traffic_ready; then
    echo "[traffic] 已在執行（PID $(cat "$TRF_PID_FILE")，127.0.0.1:${TRF_PORT}）"
    return 0
  fi

  if ! traffic_lock_acquire; then
    echo "[traffic] 環境初始化／啟動鎖定中，略過重複啟動"
    return 0
  fi

  echo "===== $(date -Iseconds) traffic_start ====="
  if ! traffic_bootstrap_env; then
    echo "[traffic] Python 環境準備失敗，請查看 $TRF_BOOT_LOG"
    traffic_lock_release
    return 1
  fi

  local py=""
  if ! py="$(traffic_python)"; then
    echo "[traffic] 驗證 import numpy, pandas 失敗"
    traffic_lock_release
    return 1
  fi

  rm -f "$TRF_HTTP_FAIL_FILE"
  local -a extra_args=()
  if [[ -n "${TRAFFIC_WORKERS:-}" ]]; then
    extra_args+=(--workers "$TRAFFIC_WORKERS")
  fi
  if [[ -n "${TRAFFIC_HTTP_THREADS:-}" ]]; then
    extra_args+=(--threads "$TRAFFIC_HTTP_THREADS")
  fi
  echo "[traffic] 啟動 $TRF_DIR/app.py → http://127.0.0.1:${TRF_PORT}（workers=${TRAFFIC_WORKERS:-auto}, threads=${TRAFFIC_HTTP_THREADS:-64}）"
  (
    cd "$TRF_DIR" || exit 1
    export OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 NUMEXPR_NUM_THREADS=1
    export TRAFFIC_PREWARM="${TRAFFIC_PREWARM:-1}"
    export TRAFFIC_LOG_HEALTH="${TRAFFIC_LOG_HEALTH:-0}"
    exec nohup "$py" "$TRF_DIR/app.py" --host 127.0.0.1 --port "$TRF_PORT" ${extra_args[@]+"${extra_args[@]}"} >> "$TRF_LOG_FILE" 2>&1
  ) &
  local new_pid=$!
  printf '%s\n' "$new_pid" > "$TRF_PID_FILE"
  date +%s > "$TRF_STARTED_FILE"
  disown "$new_pid" 2>/dev/null || true
  traffic_lock_release
  return 0
}

traffic_stop() {
  if [[ -s "$TRF_PID_FILE" ]]; then
    local pid=""
    pid="$(cat "$TRF_PID_FILE" 2>/dev/null || true)"
    if [[ "$pid" =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null; then
      kill "$pid" 2>/dev/null || true
      local _i
      for _i in $(seq 1 20); do
        kill -0 "$pid" 2>/dev/null || break
        sleep 0.25
      done
      if kill -0 "$pid" 2>/dev/null; then
        kill -9 "$pid" 2>/dev/null || true
      fi
    fi
    rm -f "$TRF_PID_FILE" "$TRF_HTTP_FAIL_FILE"
    echo "[traffic] 已停止"
  else
    echo "[traffic] 目前未執行"
  fi
}

traffic_watchdog() {
  [[ "${TRAFFIC_ENABLE:-1}" == "1" ]] || return 0
  [[ -f "$TRF_DIR/app.py" ]] || return 0
  # 首次安裝／啟動進行中時，不重複拉起
  traffic_lock_active && return 0

  local now last=0
  now="$(date +%s)"

  if traffic_ready; then
    # 啟動寬限期內先不探測 HTTP（預計算約 0.3~2 秒，寬限預設 45 秒）
    local started=0
    started="$(cat "$TRF_STARTED_FILE" 2>/dev/null || echo 0)"
    [[ "$started" =~ ^[0-9]+$ ]] || started=0
    if (( now - started < ${TRAFFIC_STARTUP_GRACE_SECS:-45} )); then
      return 0
    fi

    if command -v curl >/dev/null 2>&1; then
      local code=""
      code="$(curl -sS --max-time 4 -o /dev/null -w '%{http_code}' "http://127.0.0.1:${TRF_PORT}/api/health" 2>/dev/null || echo 000)"
      if [[ "$code" == "200" ]]; then
        rm -f "$TRF_HTTP_FAIL_FILE"
        return 0
      fi
      local fails=0
      fails="$(cat "$TRF_HTTP_FAIL_FILE" 2>/dev/null || echo 0)"
      [[ "$fails" =~ ^[0-9]+$ ]] || fails=0
      fails=$((fails + 1))
      printf '%s\n' "$fails" > "$TRF_HTTP_FAIL_FILE"
      echo "[traffic-watchdog] $(date -Iseconds) /api/health 異常（HTTP ${code}，連續 ${fails}/${TRAFFIC_HTTP_FAILURE_THRESHOLD:-3}）" >> "$TRF_WD_LOG" 2>/dev/null || true
      if (( fails < ${TRAFFIC_HTTP_FAILURE_THRESHOLD:-3} )); then
        return 0
      fi
      echo "[traffic-watchdog] $(date -Iseconds) 連續健康檢查失敗，停止並重啟" >> "$TRF_WD_LOG" 2>/dev/null || true
      traffic_stop >> "$TRF_WD_LOG" 2>&1 || true
    else
      return 0
    fi
  fi

  last="$(cat "$TRF_WD_LAST" 2>/dev/null || echo 0)"
  [[ "$last" =~ ^[0-9]+$ ]] || last=0
  if (( now - last < ${TRAFFIC_RESTART_BACKOFF_SECS:-30} )); then
    return 0
  fi
  printf '%s\n' "$now" > "$TRF_WD_LAST"
  echo "[traffic-watchdog] $(date -Iseconds) 服務未運行，背景重新啟動" >> "$TRF_WD_LOG" 2>/dev/null || true
  traffic_start >> "$TRF_BOOT_LOG" 2>&1 &
  disown || true
}

traffic_status() {
  if traffic_ready; then
    echo "[traffic] RUNNING (PID $(cat "$TRF_PID_FILE"), 127.0.0.1:${TRF_PORT})"
  elif traffic_lock_active; then
    echo "[traffic] BOOTSTRAPPING (lock PID $(cat "$TRF_LOCK_DIR/pid" 2>/dev/null || echo '?'))"
  else
    echo "[traffic] STOPPED"
  fi
}

traffic_selftest() {
  traffic_status
  local body=""
  body="$(curl -sS --max-time 5 "http://127.0.0.1:${TRF_PORT}/api/health" 2>/dev/null || true)"
  echo "[traffic] GET /api/health → ${body:-FAIL}"
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  set -uo pipefail
  case "${1:-}" in
    start)    traffic_start ;;
    stop)     traffic_stop ;;
    restart)  traffic_stop; sleep 1; traffic_start ;;
    status)   traffic_status ;;
    selftest) traffic_selftest ;;
    *)        echo "用法：bash $0 [start|stop|restart|status|selftest]" ;;
  esac
fi
