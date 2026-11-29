#!/bin/sh
# Turns on automatic updates on the server. Run once, as root:
#   bash /opt/carrot/deploy/install-auto-update.sh
# Turn off again:
#   systemctl disable --now carrot-update.timer
set -eu
DIR="$(cd "$(dirname "$0")/.." && pwd)"

cat > /etc/systemd/system/carrot-update.service <<EOF
[Unit]
Description=Carrot: pull new code from GitHub and rebuild
After=docker.service network-online.target
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=/bin/sh $DIR/deploy/auto-update.sh
EOF

cat > /etc/systemd/system/carrot-update.timer <<EOF
[Unit]
Description=Carrot: check GitHub for new code every 2 minutes

[Timer]
OnBootSec=2min
OnUnitActiveSec=2min

[Install]
WantedBy=timers.target
EOF

systemctl daemon-reload
systemctl enable --now carrot-update.timer
echo
echo "Automatic updates are ON (checks GitHub every 2 minutes)."
echo "See what it did:   journalctl -u carrot-update -n 50"
echo "Update right now:  systemctl start carrot-update"
