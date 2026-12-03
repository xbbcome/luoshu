#!/usr/bin/env bash
# Install Node.js 22 (Linux x64) into /opt/node22 and symlink into /usr/local/bin (run as root)
set -euo pipefail
NODE_VERSION="${NODE_VERSION:-22.17.0}"
echo "[setup-node] start $(date -u +%T)"
if [ -x /opt/node22/bin/node ]; then
  echo "[setup-node] node already present: $(/opt/node22/bin/node --version)"
  exit 0
fi
TMP="$(mktemp -d)"
cd "$TMP"
curl -fsSL "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.xz" -o node.tar.xz
tar -xf node.tar.xz
rm -rf /opt/node22
mv "node-v${NODE_VERSION}-linux-x64" /opt/node22
for b in node npm npx; do
  ln -sf "/opt/node22/bin/$b" "/usr/local/bin/$b"
done
# pnpm
npm install -g pnpm@10
ln -sf /opt/node22/bin/pnpm /usr/local/bin/pnpm 2>/dev/null || true
rm -rf "$TMP"
echo "[setup-node] node $(/opt/node22/bin/node --version) / pnpm $(/opt/node22/bin/pnpm --version)  done $(date -u +%T)"
