#!/usr/bin/env bash
# Setup LLVM/Clang 18 + build deps inside WSL Ubuntu 24.04 (run as root)
# 使用清华镜像源（archive.ubuntu.com 在国内不可达）
set -euo pipefail
MIRROR="${UBUNTU_MIRROR:-https://mirrors.tuna.tsinghua.edu.cn/ubuntu}"
echo "[setup-llvm] start $(date -u +%T) mirror=$MIRROR"
export DEBIAN_FRONTEND=noninteractive

# 替换 sources 为镜像
cat > /etc/apt/sources.list.d/ubuntu.sources <<EOF
Types: deb
URIs: $MIRROR
Suites: noble noble-updates noble-backports
Components: main universe restricted multiverse
Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg

Types: deb
URIs: $MIRROR
Suites: noble-security
Components: main universe restricted multiverse
Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg
EOF
rm -f /etc/apt/sources.list.d/*.list
rm -f /etc/apt/sources.list

apt-get update -y
apt-get install -y --no-install-recommends \
  clang-18 \
  llvm-18-dev \
  libclang-18-dev \
  lld-18 \
  ninja-build \
  zlib1g-dev \
  libzstd-dev \
  build-essential \
  python3 \
  python3-pip \
  git \
  ca-certificates \
  curl

# 版本中性符号链接
for t in clang clang++ llvm-config llvm-link opt llvm-dis llvm-as llvm-ar; do
  if [ ! -e "/usr/local/bin/$t" ] && command -v "${t}-18" >/dev/null 2>&1; then
    ln -sf "$(command -v ${t}-18)" "/usr/local/bin/$t"
  fi
done

echo "[setup-llvm] versions:"
clang-18 --version | head -1
llvm-config-18 --version
echo "[setup-llvm] done $(date -u +%T)"
