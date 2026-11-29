#!/bin/sh
# Pulls new commits from GitHub and rebuilds the site. Run on the server by the
# carrot-update timer (see install-auto-update.sh), every 2 minutes.
# If the build fails, docker compose keeps the running version, so the site stays up.
# Log:  journalctl -u carrot-update -n 50
set -eu
cd "$(dirname "$0")/.."

git fetch -q origin main
[ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] && exit 0

echo "$(date -Is) updating $(git rev-parse --short HEAD) -> $(git rev-parse --short origin/main)"
git log --oneline HEAD..origin/main
# only fast-forward: never overwrites changes made by hand on the server
git merge --ff-only -q origin/main
docker compose up -d --build --remove-orphans
docker image prune -f >/dev/null
echo "$(date -Is) done, now on $(git rev-parse --short HEAD)"
