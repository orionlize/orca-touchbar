#!/usr/bin/env bash
# Stops tiny-dfr, runs the Touch Bar colour test, then always restarts tiny-dfr.
# The on-screen Esc and F keys are gone while the test runs (45 s by default).
# Usage: sudo ./run-color-test.sh [tb-color-test options, e.g. --page 2 --seconds 20]
set -euo pipefail

if [[ $EUID -ne 0 ]]; then
  echo "需要 root：sudo $0 $*" >&2
  exit 1
fi

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
bin="$here/tb-color-test"
if [[ ! -x "$bin" ]]; then
  echo "找不到 $bin，先在该目录运行 make" >&2
  exit 1
fi

restore() {
  systemctl start tiny-dfr.service && echo "tiny-dfr 已恢复"
}
trap restore EXIT

echo "停止 tiny-dfr（测试期间 Touch Bar 上的 Esc/F 键不可用，Ctrl-C 可提前结束）"
systemctl stop tiny-dfr.service
"$bin" "$@"
