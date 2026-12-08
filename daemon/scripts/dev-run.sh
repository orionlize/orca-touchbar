#!/usr/bin/env bash
# Runs tb-slotsd from this checkout on the real Touch Bar, in the foreground.
# tiny-dfr (or an installed tb-slotsd) is stopped while it runs and started
# again when it exits (Ctrl-C).
#
# usage: scripts/dev-run.sh [--debug] [CONFIG]
#
# Run it as your normal user: it builds first, then asks sudo for the rest.
# CONFIG defaults to scripts/dev-config.toml. The socket is the usual
# /run/tb-slots/slots.sock, given to your own group so that your programs (and
# the tb-slots command) can use it without being in the tb-slots group.
set -euo pipefail

here=$(cd "$(dirname "$0")/.." && pwd)
profile=release
if [[ ${1:-} == --debug ]]; then
    profile=debug
    shift
fi
config=$(realpath "${1:-$here/scripts/dev-config.toml}")

if [[ $EUID -ne 0 ]]; then
    if [[ $profile == release ]]; then
        cargo build --release --manifest-path "$here/Cargo.toml"
    else
        cargo build --manifest-path "$here/Cargo.toml"
    fi
    args=()
    [[ $profile == debug ]] && args+=(--debug)
    exec sudo -- "$0" "${args[@]}" "$config"
fi

user=${SUDO_USER:?run this as your normal user; it calls sudo itself}
group=$(id -gn "$user")
bin=$here/target/$profile/tb-slotsd
[[ -x $bin ]] || { echo "dev-run: $bin is missing; build it first" >&2; exit 1; }

stopped=()
restore() {
    for unit in "${stopped[@]}"; do
        echo "dev-run: starting $unit again" >&2
        systemctl start "$unit" || true
    done
}
trap restore EXIT
trap 'exit 130' INT TERM

for unit in tiny-dfr.service tb-slotsd.service; do
    if systemctl is-active --quiet "$unit"; then
        echo "dev-run: stopping $unit" >&2
        systemctl stop "$unit"
        stopped+=("$unit")
    fi
done

echo "dev-run: running $bin (config $config, socket group $group); Ctrl-C to quit" >&2
"$bin" --config "$config" --socket-group "$group" || true
