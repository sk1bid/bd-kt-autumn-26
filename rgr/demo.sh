#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
KT08_DIR="$REPO_ROOT/kt08"
WEB_DIR="${WEB_DIR:-$REPO_ROOT/../bd-kt-autumn-26-web/web}"
STATE_DIR="${RGR_STATE_DIR:-/tmp/rgr-demo}"

API_HOST="127.0.0.1"
API_PORT="${API_PORT:-8088}"
WEB_HOST="127.0.0.1"
WEB_PORT="${WEB_PORT:-5173}"
WEB_MODE="${WEB_MODE:-auto}"

UVICORN_PID_FILE="$STATE_DIR/uvicorn.pid"
UVICORN_LOG="$STATE_DIR/uvicorn.log"
VITE_PID_FILE="$STATE_DIR/vite.pid"
VITE_LOG="$STATE_DIR/vite.log"

USER_COMPOSE_PROJECT="${COMPOSE_PROJECT_NAME-}"

usage() {
  cat <<'EOF'
Единый запуск демонстрационного стенда РГР (КТ-08 API + веб-пульт).

Использование:
  rgr/demo.sh up              Поднять БД (pg/mongo/redis), освежить точки, запустить API и веб
  rgr/demo.sh refresh         Обновить координаты машин 1 и 2 (demo.sql + api.py, TTL 5 минут)
  rgr/demo.sh status          Показать состояние контейнеров, API и веб-пульта
  rgr/demo.sh down [--clean]  Остановить веб, API и контейнеры (--clean удаляет контейнеры и тома)

Переменные окружения:
  WEB_DIR               Каталог веб-пульта (по умолчанию: ../bd-kt-autumn-26-web/web)
  WEB_MODE              Режим Vite: auto (по умолчанию), dev или preview
  COMPOSE_PROJECT_NAME  Имя проекта Docker Compose (переопределяет kt08/.env)
  API_PORT              Порт FastAPI/uvicorn (по умолчанию: 8088)
  WEB_PORT              Порт Vite сервера (по умолчанию: 5173)
  RGR_STATE_DIR         Каталог PID-файлов и логов (по умолчанию: /tmp/rgr-demo)
EOF
}

ensure_env() {
  if [ ! -f "$KT08_DIR/.env" ]; then
    echo "[rgr] Создаю $KT08_DIR/.env с правами 0600..."
    (
      umask 077
      printf 'LAB_PASSWORD=%s\n' "$(openssl rand -hex 24)" > "$KT08_DIR/.env"
    )
  fi
}

load_env() {
  ensure_env
  set -a
  # shellcheck disable=SC1091
  . "$KT08_DIR/.env"
  set +a
  if [ -n "$USER_COMPOSE_PROJECT" ]; then
    export COMPOSE_PROJECT_NAME="$USER_COMPOSE_PROJECT"
  fi
}

ensure_venv() {
  if [ ! -x "$KT08_DIR/.venv/bin/python" ] || [ ! -x "$KT08_DIR/.venv/bin/uvicorn" ]; then
    echo "[rgr] Создаю виртуальное окружение в $KT08_DIR/.venv..."
    (
      cd "$KT08_DIR"
      uv venv --python 3.12
      uv pip sync requirements.txt
    )
  fi
}

dc() {
  (cd "$KT08_DIR" && docker compose "$@")
}

is_pid_alive() {
  local pid_file="$1"
  if [ -f "$pid_file" ]; then
    local pid
    pid="$(cat "$pid_file" 2>/dev/null || true)"
    if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
      return 0
    fi
  fi
  return 1
}

port_in_use() {
  local port="$1"
  lsof -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1
}

wait_http() {
  local label="$1"
  local url="$2"
  local attempts="$3"
  local log_file="$4"
  local quiet="${5:-0}"
  local i
  for i in $(seq 1 "$attempts"); do
    if curl -fsS --max-time 2 "$url" >/dev/null 2>&1; then
      return 0
    fi
    sleep 0.5
  done
  if [ "$quiet" -eq 0 ]; then
    echo "[rgr] Ошибка: $label не ответил по адресу $url" >&2
    if [ -f "$log_file" ]; then
      echo "--- Последние строки $log_file ---" >&2
      tail -n 25 "$log_file" >&2 || true
    fi
  fi
  return 1
}

stop_process() {
  local name="$1"
  local pid_file="$2"
  if [ ! -f "$pid_file" ]; then
    return 0
  fi
  local pid
  pid="$(cat "$pid_file" 2>/dev/null || true)"
  if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
    echo "[rgr] Останавливаю $name (PID $pid)..."
    pkill -TERM -P "$pid" 2>/dev/null || true
    kill -TERM "$pid" 2>/dev/null || true
    local i
    for i in $(seq 1 10); do
      if ! kill -0 "$pid" 2>/dev/null; then
        break
      fi
      sleep 0.3
    done
    if kill -0 "$pid" 2>/dev/null; then
      pkill -KILL -P "$pid" 2>/dev/null || true
      kill -KILL "$pid" 2>/dev/null || true
    fi
  fi
  rm -f "$pid_file"
}

spawn_detached() {
  local workdir="$1"
  local log_file="$2"
  local pid_file="$3"
  shift 3
  "$KT08_DIR/.venv/bin/python" - "$workdir" "$log_file" "$pid_file" "$@" <<'PY'
import subprocess, sys
workdir, log_file, pid_file, *cmd = sys.argv[1:]
with open(log_file, "wb") as out:
    p = subprocess.Popen(
        cmd,
        cwd=workdir,
        stdin=subprocess.DEVNULL,
        stdout=out,
        stderr=subprocess.STDOUT,
        start_new_session=True,
    )
with open(pid_file, "w") as f:
    f.write(f"{p.pid}\n")
PY
}

start_vite() {
  local mode="$1"
  local vite_bin="$WEB_DIR/node_modules/.bin/vite"
  local args=(--configLoader native --host "$WEB_HOST" --port "$WEB_PORT" --strictPort)
  if [ "$mode" = "preview" ]; then
    args=(preview "${args[@]}")
  fi
  if [ -x "$vite_bin" ]; then
    CI=1 API_URL="http://${API_HOST}:${API_PORT}" \
      spawn_detached "$WEB_DIR" "$VITE_LOG" "$VITE_PID_FILE" "$vite_bin" "${args[@]}"
  else
    CI=1 API_URL="http://${API_HOST}:${API_PORT}" \
      spawn_detached "$WEB_DIR" "$VITE_LOG" "$VITE_PID_FILE" npm run "$mode" -- "${args[@]}"
  fi
}

refresh_positions() {
  echo "[rgr] Обновляю координаты машин 1 и 2 (demo.sql -> api.py)..."
  (
    cd "$KT08_DIR"
    docker compose exec -T pg psql -U postgres -v ON_ERROR_STOP=1 < demo.sql >/dev/null
    .venv/bin/python api.py
  )
  echo "[rgr] Координаты обновлены в $(date '+%H:%M:%S') (свежие 5 минут для машин 1 и 2; машина 3 — устаревшая)."
}

cmd_refresh() {
  load_env
  ensure_venv
  refresh_positions
}

cmd_up() {
  mkdir -p "$STATE_DIR"
  load_env
  ensure_venv

  echo "[rgr] Поднимаю PostgreSQL, MongoDB и Redis..."
  dc up -d --wait

  refresh_positions

  if is_pid_alive "$UVICORN_PID_FILE"; then
    echo "[rgr] API уже запущен (PID $(cat "$UVICORN_PID_FILE"))."
  else
    if port_in_use "$API_PORT"; then
      echo "[rgr] Порт $API_PORT уже занят сторонним процессом. Освободите порт или задайте API_PORT." >&2
      exit 1
    fi
    echo "[rgr] Запускаю uvicorn на http://${API_HOST}:${API_PORT}..."
    spawn_detached "$KT08_DIR" "$UVICORN_LOG" "$UVICORN_PID_FILE" \
      "$KT08_DIR/.venv/bin/uvicorn" api:app --host "$API_HOST" --port "$API_PORT"
  fi
  wait_http "API" "http://${API_HOST}:${API_PORT}/openapi.json" 30 "$UVICORN_LOG"

  local web_started=0
  local active_web_mode=""
  if [ -d "$WEB_DIR" ] && [ -f "$WEB_DIR/package.json" ]; then
    if [ ! -d "$WEB_DIR/node_modules" ]; then
      echo "[rgr] Предупреждение: в $WEB_DIR нет node_modules — пропускаю веб-пульт (установите через 'cd \"$WEB_DIR\" && npm ci')." >&2
    elif is_pid_alive "$VITE_PID_FILE"; then
      echo "[rgr] Веб-пульт уже запущен (PID $(cat "$VITE_PID_FILE"))."
      web_started=1
    else
      if port_in_use "$WEB_PORT"; then
        echo "[rgr] Порт $WEB_PORT уже занят сторонним процессом. Освободите порт или задайте WEB_PORT." >&2
        exit 1
      fi
      case "$WEB_MODE" in
        dev)
          echo "[rgr] Запускаю Vite dev-сервер на http://${WEB_HOST}:${WEB_PORT} (прокси /api -> http://${API_HOST}:${API_PORT})..."
          start_vite dev
          wait_http "Vite dev" "http://${WEB_HOST}:${WEB_PORT}/" 20 "$VITE_LOG"
          active_web_mode="dev"
          web_started=1
          ;;
        preview)
          echo "[rgr] Запускаю Vite preview-сервер на http://${WEB_HOST}:${WEB_PORT} (прокси /api -> http://${API_HOST}:${API_PORT})..."
          start_vite preview
          wait_http "Vite preview" "http://${WEB_HOST}:${WEB_PORT}/" 20 "$VITE_LOG"
          active_web_mode="preview"
          web_started=1
          ;;
        auto)
          echo "[rgr] Запускаю Vite dev-сервер на http://${WEB_HOST}:${WEB_PORT} (прокси /api -> http://${API_HOST}:${API_PORT})..."
          start_vite dev
          if wait_http "Vite dev" "http://${WEB_HOST}:${WEB_PORT}/" 6 "$VITE_LOG" 1; then
            active_web_mode="dev"
            web_started=1
          elif [ -f "$WEB_DIR/dist/index.html" ]; then
            echo "[rgr] Vite dev не ответил за 3 с — переключаюсь на Vite preview (dist/ + прокси /api)..."
            stop_process "Vite dev" "$VITE_PID_FILE"
            start_vite preview
            wait_http "Vite preview" "http://${WEB_HOST}:${WEB_PORT}/" 20 "$VITE_LOG"
            active_web_mode="preview"
            web_started=1
          else
            wait_http "Vite dev" "http://${WEB_HOST}:${WEB_PORT}/" 20 "$VITE_LOG"
            active_web_mode="dev"
            web_started=1
          fi
          ;;
        *)
          echo "[rgr] Неизвестный WEB_MODE=$WEB_MODE (допустимы auto, dev, preview)." >&2
          exit 1
          ;;
      esac
    fi
  else
    echo "[rgr] Каталог веб-пульта не найден ($WEB_DIR) — запущен только API."
  fi

  echo ""
  echo "=== Стенд РГР готов ==="
  if [ "$web_started" -eq 1 ]; then
    echo "Веб-пульт:   http://${WEB_HOST}:${WEB_PORT}${active_web_mode:+ (режим: $active_web_mode)}"
    if curl -fsS --max-time 2 "http://${WEB_HOST}:${WEB_PORT}/api/openapi.json" >/dev/null 2>&1; then
      echo "Прокси /api: OK (http://${WEB_HOST}:${WEB_PORT}/api -> http://${API_HOST}:${API_PORT})"
    else
      echo "Прокси /api: не отвечает (проверьте vite.config.js в $WEB_DIR)"
    fi
  fi
  echo "Swagger UI:  http://${API_HOST}:${API_PORT}/docs"
  echo "OpenAPI:     http://${API_HOST}:${API_PORT}/openapi.json"
  echo "Логи и PID:  $STATE_DIR"
  echo ""
  echo "Перед показом карты на защите обновите TTL координат: rgr/demo.sh refresh"
}

cmd_status() {
  if [ -f "$KT08_DIR/.env" ]; then
    load_env
    echo "=== Контейнеры (проект: ${COMPOSE_PROJECT_NAME:-transport-kt08-api}) ==="
    dc ps || true
  else
    echo "=== Контейнеры ==="
    echo "Файл $KT08_DIR/.env не создан."
  fi

  echo ""
  echo "=== API (http://${API_HOST}:${API_PORT}) ==="
  if is_pid_alive "$UVICORN_PID_FILE"; then
    echo "Процесс: запущен (PID $(cat "$UVICORN_PID_FILE"))"
  else
    echo "Процесс: не запущен (по PID-файлу)"
  fi
  if curl -fsS --max-time 2 "http://${API_HOST}:${API_PORT}/openapi.json" >/dev/null 2>&1; then
    echo "HTTP:    OK (/openapi.json отвечает)"
  else
    echo "HTTP:    недоступен"
  fi

  echo ""
  echo "=== Веб-пульт (http://${WEB_HOST}:${WEB_PORT}) ==="
  if is_pid_alive "$VITE_PID_FILE"; then
    echo "Процесс: запущен (PID $(cat "$VITE_PID_FILE"))"
  else
    echo "Процесс: не запущен (по PID-файлу)"
  fi
  if curl -fsS --max-time 2 "http://${WEB_HOST}:${WEB_PORT}/" >/dev/null 2>&1; then
    if curl -fsS --max-time 2 "http://${WEB_HOST}:${WEB_PORT}/api/openapi.json" >/dev/null 2>&1; then
      echo "HTTP:    OK (интерфейс и прокси /api отвечают)"
    else
      echo "HTTP:    интерфейс отвечает, прокси /api недоступен"
    fi
  else
    echo "HTTP:    недоступен"
  fi
}

cmd_down() {
  local clean=0
  if [ "${1:-}" = "--clean" ]; then
    clean=1
  elif [ -n "${1:-}" ]; then
    echo "Неизвестный флаг для down: $1" >&2
    usage
    exit 1
  fi

  stop_process "Vite" "$VITE_PID_FILE"
  stop_process "uvicorn" "$UVICORN_PID_FILE"

  if [ -f "$KT08_DIR/.env" ]; then
    load_env
    if [ "$clean" -eq 1 ]; then
      echo "[rgr] Удаляю контейнеры и тома Docker Compose..."
      dc down -v
    else
      echo "[rgr] Останавливаю контейнеры Docker Compose (тома сохранены)..."
      dc stop
    fi
  fi
  echo "[rgr] Стенд остановлен."
}

main() {
  local cmd="${1:-}"
  shift || true
  case "$cmd" in
    up)      cmd_up "$@" ;;
    refresh) cmd_refresh "$@" ;;
    status)  cmd_status "$@" ;;
    down)    cmd_down "$@" ;;
    -h|--help|"") usage ;;
    *)
      echo "Неизвестная команда: $cmd" >&2
      usage
      exit 1
      ;;
  esac
}

main "$@"
