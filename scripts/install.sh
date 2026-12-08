#!/usr/bin/env bash
# Installs:
#   1. tb-slotsd (resident systemd system service driving the Touch Bar)
#   2. local.pixel-touchbar (Orca trusted-worker plugin, auto-loaded by Orca)
#
# usage:
#   scripts/install.sh [--approve <fingerprint>] [--daemon-only | --plugin-only]
set -euo pipefail

if [[ $EUID -eq 0 ]]; then
    echo "install: run this script as your normal user (it calls sudo for tb-slotsd)" >&2
    exit 1
fi

repo_root=$(cd "$(dirname "$0")/.." && pwd)
plugin_dir="$repo_root/apps/orca-pixel-bar"

install_daemon=1
install_plugin=1
approve_args=()

while [[ $# -gt 0 ]]; do
    case "$1" in
        --daemon-only)
            install_plugin=0
            shift
            ;;
        --plugin-only)
            install_daemon=0
            shift
            ;;
        --approve)
            if [[ $# -lt 2 ]]; then
                echo "install: --approve requires a fingerprint" >&2
                exit 1
            fi
            approve_args=(--approve "$2")
            shift 2
            ;;
        -h|--help)
            echo "usage: scripts/install.sh [--approve <fingerprint>] [--daemon-only | --plugin-only]"
            exit 0
            ;;
        *)
            echo "install: unknown option: $1" >&2
            exit 1
            ;;
    esac
done

resolve_orca() {
    if [[ -n ${ORCA_BIN:-} && -x $ORCA_BIN ]]; then
        echo "$ORCA_BIN"
        return 0
    fi
    if command -v orca >/dev/null 2>&1; then
        command -v orca
        return 0
    fi
    if [[ -x $HOME/.config/orca/linux-orca-cli-shim/orca ]]; then
        echo "$HOME/.config/orca/linux-orca-cli-shim/orca"
        return 0
    fi
    if [[ -x /opt/stably-orca/resources/bin/orca-ide ]]; then
        echo "/opt/stably-orca/resources/bin/orca-ide"
        return 0
    fi
    return 1
}

if [[ $install_daemon -eq 1 ]]; then
    echo "==> [1/2] Installing tb-slotsd resident system service (requires sudo)..."
    "$repo_root/daemon/scripts/install.sh"
fi

if [[ $install_plugin -eq 1 ]]; then
    echo
    echo "==> [2/2] Installing Orca Touch Bar plugin ($plugin_dir)..."
    orca_bin=$(resolve_orca) || {
        echo "install: could not find 'orca' CLI (set ORCA_BIN=/path/to/orca)" >&2
        exit 1
    }
    "$orca_bin" plugin install "$plugin_dir" "${approve_args[@]}"
fi

if [[ $install_daemon -eq 1 ]] && ! id -nG | tr ' ' '\n' | grep -qx tb-slots; then
    echo
    echo "NOTE: Your current login session does not yet have the 'tb-slots' group."
    echo "      Log out and log back in once so Orca's plugin worker can connect to /run/tb-slots/slots.sock."
fi
