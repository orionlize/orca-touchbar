#!/usr/bin/env bash
# Installs tb-slotsd in place of tiny-dfr. scripts/uninstall.sh undoes it.
#
# usage: scripts/install.sh
#
# Run it as your normal user: it builds first, then asks sudo for the rest.
# tiny-dfr stays installed but is masked, so it no longer starts; its
# configuration is not used. An existing /etc/tb-slots/config.toml is kept.
set -euo pipefail

here=$(cd "$(dirname "$0")/.." && pwd)

if [[ $EUID -ne 0 ]]; then
    cargo build --release --manifest-path "$here/Cargo.toml"
    exec sudo -- "$0" "$@"
fi

user=${SUDO_USER:-}
cd "$here"

install -Dm755 target/release/tb-slotsd /usr/local/bin/tb-slotsd
install -Dm755 target/release/tb-slots /usr/local/bin/tb-slots
install -Dm644 dist/tb-slotsd.service /etc/systemd/system/tb-slotsd.service
install -Dm644 dist/72-tb-slots.rules /etc/udev/rules.d/72-tb-slots.rules
install -Dm644 docs/protocol.md /usr/local/share/doc/tb-slots/protocol.md
install -Dm644 README.md /usr/local/share/doc/tb-slots/README.md
if [[ -e /etc/tb-slots/config.toml ]]; then
    echo "install: keeping /etc/tb-slots/config.toml"
    install -Dm644 dist/config.toml /etc/tb-slots/config.toml.default
else
    install -Dm644 dist/config.toml /etc/tb-slots/config.toml
fi

# Members of tb-slots may use the socket.
getent group tb-slots >/dev/null || groupadd --system tb-slots
relogin=
if [[ -n $user ]] && ! id -nG "$user" | tr ' ' '\n' | grep -qx tb-slots; then
    usermod -aG tb-slots "$user"
    relogin=1
fi

systemctl daemon-reload
if systemctl cat tiny-dfr.service >/dev/null 2>&1; then
    systemctl stop tiny-dfr.service || true
    systemctl mask tiny-dfr.service
fi
udevadm control --reload
udevadm trigger --action=change --subsystem-match=drm --subsystem-match=input
systemctl enable tb-slotsd.service
systemctl restart tb-slotsd.service

echo
echo "install: tb-slotsd is running; logs: journalctl -u tb-slotsd -f"
echo "install: edit /etc/tb-slots/config.toml to change the buttons (reloaded on save)"
if [[ -n $relogin ]]; then
    echo "install: $user was added to the tb-slots group; log out and back in before"
    echo "         programs in your session can use the socket"
fi
