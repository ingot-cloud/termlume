export LC_ALL=C

format='{"id":{{json .ID}},"name":{{json .Names}},"image":{{json .Image}},"state":{{json .State}},"status":{{json .Status}},"ports":{{json .Ports}}}'
set -- "$1" ps --all --no-trunc --format "$format"
mode=$1
shift

case "$mode" in
  direct)
    if ! command -v docker >/dev/null 2>&1; then
      exit 127
    fi
    if [ -n "${DOCKER_HOST:-}" ] && [ -z "${DOCKER_CONTEXT:-}" ]; then
      printf 'host:%s\n' "$DOCKER_HOST"
    else
      context=$(docker context show 2>/dev/null) || context=
      printf 'context:%s\n' "$context"
    fi
    exec docker "$@"
    ;;
  sudo|password)
    if ! command -v sudo >/dev/null 2>&1; then
      exit 126
    fi
    printf 'sudo:\n'
    if [ "$mode" = password ]; then
      exec sudo -S -p '[Termlume sudo] ' -- docker "$@"
    fi
    exec sudo -n -- docker "$@"
    ;;
esac
exit 2
