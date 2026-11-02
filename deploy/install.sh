#!/usr/bin/env bash
# Install BeanLab HQ inside a fresh Debian 13 LXC and publish it over HTTPS on the tailnet.
# Run as root inside the container:  bash install.sh
# Re-running is safe: it updates the code and restarts the service.
set -euo pipefail

REPO="${REPO:-https://github.com/chad-fiaschetti/BeanLab-AI-HQ.git}"
BRANCH="${BRANCH:-main}"
APP=/opt/beanlab-hq
VAULT="${HQ_VAULT:-/srv/vault}"
ENV_FILE=/etc/beanlab-hq.env
SERVE_PORT="${HQ_SERVE_PORT:-443}"   # use another port (e.g. 8443) if 443 is already served on this host
SEED_SAMPLE="${SEED_SAMPLE:-1}"     # 0 when the vault is mirrored from Obsidian/LiveSync

apt-get update -qq
apt-get install -y -qq git nodejs npm curl ca-certificates >/dev/null
node -e 'process.exit(+process.versions.node.split(".")[0] >= 20 ? 0 : 1)' || { echo "Node 20+ required"; exit 1; }

id hq >/dev/null 2>&1 || useradd --system --home "$APP" --shell /usr/sbin/nologin hq
if [ -n "${SRC:-}" ]; then
  # Install from a local copy (e.g. a tarball sent over SSH) instead of cloning; the repo may be private.
  mkdir -p "$APP"
  tar -C "$SRC" --exclude=node_modules --exclude=.git -cf - . | tar -C "$APP" -xf -
elif [ -d "$APP/.git" ]; then git -C "$APP" fetch -q origin "$BRANCH" && git -C "$APP" reset -q --hard "origin/$BRANCH"
else git clone -q --branch "$BRANCH" "$REPO" "$APP"; fi
(cd "$APP" && npm ci --omit=dev --no-audit --no-fund --silent)
chown -R hq:hq "$APP"

# Vault: seed with the sample notes only if empty and asked to. A mirrored vault fills itself.
mkdir -p "$VAULT"
if [ "$SEED_SAMPLE" = 1 ] && [ -z "$(ls -A "$VAULT" 2>/dev/null)" ]; then cp -r "$APP/vault/." "$VAULT/"; fi
chown -R hq:hq "$VAULT"

if [ ! -f "$ENV_FILE" ]; then
  install -m 600 -o root -g root "$APP/.env.example" "$ENV_FILE"
  sed -i "s|^HQ_VAULT_DIR=.*|HQ_VAULT=$VAULT|" "$ENV_FILE"
  echo ">> Created $ENV_FILE - add provider keys/URLs there, then: systemctl restart beanlab-hq"
fi

install -m 644 "$APP/deploy/beanlab-hq.service" /etc/systemd/system/beanlab-hq.service
systemctl daemon-reload
systemctl enable --now beanlab-hq >/dev/null
systemctl restart beanlab-hq

# Tailscale: HQ listens on 127.0.0.1:8787 only; `tailscale serve` terminates HTTPS with a
# tailnet certificate. Nothing is exposed on the LAN.
if ! command -v tailscale >/dev/null; then curl -fsSL https://tailscale.com/install.sh | sh; fi
if ! tailscale status >/dev/null 2>&1; then
  echo ">> Join the tailnet first, e.g.: tailscale up --advertise-tags=tag:server   (or --auth-key=<key>)"
  echo ">> then re-run this script."
  exit 0
fi
tailscale serve --bg --https="$SERVE_PORT" http://127.0.0.1:8787 >/dev/null
echo ">> BeanLab HQ: https://$(tailscale status --self --json | python3 -c 'import json,sys; print(json.load(sys.stdin)["Self"]["DNSName"].rstrip("."))')$([ "$SERVE_PORT" = 443 ] || echo ":$SERVE_PORT")"
