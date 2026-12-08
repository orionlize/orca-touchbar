#!/usr/bin/env bash
# Uninstalls the Orca Touch Bar plugin and tb-slotsd system service (restoring tiny-dfr).
#
# usage: scripts/uninstall.sh [--purge]
set -euo pipefail

if [[ $EUID -eq 0 ]]; then
    echo "uninstall: run this script as your normal user (it calls sudo for tb-slotsd)" >&2
    exit 1
fi

repo_root=$(cd "$(dirname "$0")/.." && pwd)

orca_bin=
if [[ -n ${ORCA_BIN:-} && -x $ORCA_BIN ]]; then
    orca_bin=$ORCA_BIN
elif command -v orca >/dev/null 2>&1; then
    orca_bin=$(command -v orca)
elif [[ -x $HOME/.config/orca/linux-orca-cli-shim/orca ]]; then
    orca_bin="$HOME/.config/orca/linux-orca-cli-shim/orca"
fi

echo "==> [1/2] Removing Orca Touch Bar plugin..."
if [[ -n $orca_bin ]]; then
    "$orca_bin" plugin uninstall local.pixel-touchbar 2>/dev/null || true
else
    echo "uninstall: orca CLI not found, skipping plugin removal"
fi

echo
echo "==> [2/2] Removing tb-slotsd system service (requires sudo)..."
"$repo_root/daemon/scripts/uninstall.sh" "$@"
