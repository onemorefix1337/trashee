#!/bin/bash
# Zapret / DPI bypass helper script for trashee (macOS)

DIR="$(cd "$(dirname "$0")" && pwd)"
TPWS="$DIR/tpws"
PIDFILE="/tmp/trashee_tpws.pid"
DEFAULT_PORT=23819

case "$1" in
  start-socks)
    PORT="${2:-$DEFAULT_PORT}"
    if [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then
      echo "RUNNING $(cat "$PIDFILE")"
      exit 0
    fi
    "$TPWS" --bind-addr=127.0.0.1 --port="$PORT" --socks --split-pos=1,midsld --oob --daemon --pidfile="$PIDFILE"
    sleep 0.3
    if [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then
      echo "STARTED $(cat "$PIDFILE")"
    else
      echo "FAILED"
      exit 1
    fi
    ;;
  stop-socks)
    if [ -f "$PIDFILE" ]; then
      PID=$(cat "$PIDFILE")
      kill "$PID" 2>/dev/null
      rm -f "$PIDFILE"
      echo "STOPPED $PID"
    else
      killall tpws 2>/dev/null || true
      echo "STOPPED"
    fi
    ;;
  enable-system)
    PORT="${2:-$DEFAULT_PORT}"
    networksetup -listallnetworkservices | grep -v '^\*' | grep -v 'An asterisk' | while read -r service; do
      [ -n "$service" ] || continue
      networksetup -setsocksfirewallproxy "$service" 127.0.0.1 "$PORT" 2>/dev/null
      networksetup -setsocksfirewallproxystate "$service" on 2>/dev/null
      networksetup -setproxybypassdomains "$service" "*.yandex.ru" "*.yandex.net" "*.yandex.com" "ya.ru" "127.0.0.1" "localhost" "*.local" 2>/dev/null
    done
    echo "SYSTEM_PROXY_ENABLED"
    ;;
  disable-system)
    networksetup -listallnetworkservices | grep -v '^\*' | grep -v 'An asterisk' | while read -r service; do
      [ -n "$service" ] || continue
      networksetup -setsocksfirewallproxystate "$service" off 2>/dev/null
    done
    echo "SYSTEM_PROXY_DISABLED"
    ;;
  status)
    if [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then
      echo "RUNNING $(cat "$PIDFILE")"
    else
      echo "STOPPED"
    fi
    ;;
  *)
    echo "Usage: $0 {start-socks [port]|stop-socks|enable-system [port]|disable-system|status}"
    exit 1
    ;;
esac
