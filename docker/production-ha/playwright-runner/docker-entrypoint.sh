#!/usr/bin/env sh
set -eu

if [ "$#" -eq 0 ]; then
  exec node /opt/playwright-runner/dist/cli/run.js
fi

case "$1" in
  sh|/bin/sh|bash|/bin/bash|node|npx|npm|playwright|nb-playwright-runner|nb-playwright-selfcheck)
    exec "$@"
    ;;
  -*)
    exec node /opt/playwright-runner/dist/cli/run.js "$@"
    ;;
  *)
    exec "$@"
    ;;
esac
