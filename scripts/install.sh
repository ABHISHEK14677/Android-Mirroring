#!/usr/bin/env bash
set -euo pipefail

# Android Mirroring CLI installer for Linux & macOS
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if ! command -v node >/dev/null 2>&1; then
  echo "Error: Node.js (>= 18) is required. Install it from https://nodejs.org/" >&2
  exit 1
fi

echo "Installing dependencies in ${REPO_DIR}..."
(cd "${REPO_DIR}/server" && npm install --omit=dev)

chmod +x "${REPO_DIR}/server/bin/android-mirroring.js"
(cd "${REPO_DIR}" && npm link)

echo ""
echo "Installed! Run from any terminal:"
echo "  android-mirroring"
echo "  android-mirroring --host 0.0.0.0 --port 8000"
