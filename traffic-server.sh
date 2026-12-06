#!/usr/bin/env bash
set -u

_TRF_BASE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TRF_DIR="${TRF_DIR:-$_TRF_BASE/traffic}"
TRF_PORT="${TRF_PORT:-26201}"
TRF_VENV="${TRF_VENV:-$TRF_DIR/.venv}"
TRF_LOG_DIR="${TRF_LOG_DIR:-$_TRF_BASE/logs}"
TRF_PID_FILE="$TRF_LOG_DIR/traffic.pid"
TRF_LOG_FILE="$TRF_LOG_DIR/traffic.log"
TRF_WD_LOG="$TRF_LOG_DIR/traffic-watchdog.log"
TRF_UV_BIN="${TRF_UV_BIN:-$_TRF_BASE/uv}"

traffic_python() {
    if [[ -x "$TRF_VENV/bin/python" ]]; then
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

traffic_bootstrap_env() {
    traffic_python >/dev/null 2>&1 && return 0
    echo "[traffic] 建立獨立 Python 環境（僅安裝 numpy、pandas）..." >> "$TRF_LOG_FILE"
    if [[ ! -x "$TRF_UV_BIN" ]]; then
        curl -fsSL https://github.com/astral-sh/uv/releases/latest/download/uv-x86_64-unknown-linux-musl.tar.gz \
          | tar -xz --strip-components=1 -C "$_TRF_BASE" --wildcards '*/uv' >> "$TRF_LOG_FILE" 2>&1 || return 1
        chmod +x "$TRF_UV_BIN" 2>/dev/null || true
    fi
    UV_PYTHON_INSTALL_DIR="$_TRF_BASE/.uv-python" \
    UV_CACHE_DIR="$_TRF_BASE/.cache/uv" \
      "$TRF_UV_BIN" venv --python 3.12 "$TRF_VENV" >> "$TRF_LOG_FILE" 2>&1 || return 1
    UV_CACHE_DIR="$_TRF_BASE/.cache/uv" \
      "$TRF_UV_BIN" pip install --python "$TRF_VENV/bin/python" "numpy>=1.24" "pandas>=2.0" >> "$TRF_LOG_FILE" 2>&1 || return 1
}

traffic_ready() {
    [[ -f "$TRF_PID_FILE" ]] || return 1
    local pid; pid="$(cat "$TRF_PID_FILE" 2>/dev/null || echo)"
    [[ "$pid" =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null
}

traffic_start() {
    mkdir -p "$TRF_LOG_DIR"
    [[ -f "$TRF_DIR/app.py" ]] || { echo "[traffic] 找不到 $TRF_DIR/app.py，略過"; return 1; }
    if traffic_ready; then
        echo "[traffic] 已在執行（pid $(cat "$TRF_PID_FILE")，port $TRF_PORT）"
        return 0
    fi
    if ! traffic_bootstrap_env; then
        echo "[traffic] Python / numpy / pandas 環境準備失敗，請查看 $TRF_LOG_FILE"
        return 1
    fi
    local py; py="$(traffic_python)"
    echo "[traffic] 啟動 $TRF_DIR/app.py → 127.0.0.1:$TRF_PORT"
    nohup "$py" "$TRF_DIR/app.py" --host 127.0.0.1 --port "$TRF_PORT" >> "$TRF_LOG_FILE" 2>&1 &
    echo $! > "$TRF_PID_FILE"
    disown || true
}

traffic_watchdog() {
    if traffic_ready; then
        # 選用：順便驗證 HTTP /api/health
        if command -v curl >/dev/null 2>&1; then
            local code
            code="$(curl -s --max-time 3 -o /dev/null -w '%{http_code}' "http://127.0.0.1:${TRF_PORT}/api/health" 2>/dev/null || echo 000)"
            [[ "$code" == "200" ]] && return 0
            # 剛啟動預計算中給寬限，不立即殺掉
            return 0
        fi
        return 0
    fi
    echo "[traffic-watchdog] $(date -Is) 服務不在，重新啟動" >> "$TRF_WD_LOG" 2>/dev/null || true
    traffic_start >/dev/null 2>&1 || true
}

traffic_stop() {
    if [[ -f "$TRF_PID_FILE" ]]; then
        local pid; pid="$(cat "$TRF_PID_FILE" 2>/dev/null || echo)"
        [[ "$pid" =~ ^[0-9]+$ ]] && kill "$pid" 2>/dev/null || true
        rm -f "$TRF_PID_FILE"
        echo "[traffic] 已停止"
    fi
}

traffic_selftest() {
    echo "[traffic] /api/health → $(curl -s "http://127.0.0.1:${TRF_PORT}/api/health" 2>/dev/null || echo FAIL)"
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
    case "${1:-}" in
        start)    traffic_start ;;
        stop)     traffic_stop ;;
        restart)  traffic_stop; sleep 1; traffic_start ;;
        selftest) traffic_selftest ;;
        *)        echo "用法：$0 [start|stop|restart|selftest]" ;;
    esac
fi