#!/usr/bin/env bash
# Removes what scripts/install.sh installed and gives the Touch Bar back to
# tiny-dfr.
#
# usage: scripts/uninstall.sh [--purge]
#   --purge  also delete /etc/tb-slots and the tb-slots group
set -euo pipefail

if [[ $EUID -ne 0 ]]; then
    exec sudo -- "$0" "$@"
fi
purge=
[[ ${1:-} == --purge ]] && purge=1

systemctl disable --now tb-slotsd.service 2>/dev/null || true
rm -f /etc/systemd/system/tb-slotsd.service \
      /etc/udev/rules.d/72-tb-slots.rules \
      /usr/local/bin/tb-slotsd \
      /usr/local/bin/tb-slots
rm -rf /usr/local/share/doc/tb-slots
systemctl daemon-reload

udevadm control --reload
udevadm trigger --action=change --subsystem-match=drm --subsystem-match=input

if [[ -n $purge ]]; then
    rm -rf /etc/tb-slots
    getent group tb-slots >/dev/null && groupdel tb-slots
fi

if [[ $(systemctl is-enabled tiny-dfr.service 2>/dev/null || true) == masked ]]; then
    systemctl unmask tiny-dfr.service
fi
if systemctl cat tiny-dfr.service >/dev/null 2>&1; then
    systemctl start tiny-dfr.service && echo "uninstall: tiny-dfr is running again"
fi
