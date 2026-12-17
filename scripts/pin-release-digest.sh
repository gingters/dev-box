#!/usr/bin/env bash
set -euo pipefail

# Updates published GHCR image references across docs and config files to an
# immutable tag + SHA-256 manifest-list digest (e.g. after a Release Please publish).
#
# Usage:
#   ./scripts/pin-release-digest.sh v0.1.1 sha256:<64-hex>

TAG="${1:?Usage: pin-release-digest.sh <tag> <sha256:digest>}"
DIGEST="${2:?Usage: pin-release-digest.sh <tag> <sha256:digest>}"

if [[ ! "$TAG" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "Error: tag must match vX.Y.Z (got: $TAG)" >&2
  exit 1
fi

if [[ ! "$DIGEST" =~ ^sha256:[0-9a-f]{64}$ ]]; then
  echo "Error: digest must match sha256:<64-hex> (got: $DIGEST)" >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
PINNED_REF="ghcr.io/gingters/dev-box:${TAG}@${DIGEST}"

node - "$ROOT_DIR" "$PINNED_REF" <<'NODEEOF'
const fs = require("node:fs");
const path = require("node:path");
const [root, pinnedRef] = process.argv.slice(2);

const pattern =
  /ghcr\.io\/gingters\/dev-box:(?:latest|v[0-9]+\.[0-9]+\.[0-9]+(?:@sha256:(?:[0-9a-f]{64}|<manifest-digest>))?)/g;

for (const rel of ["README.md", ".env.pi.example", "docker-compose.pi.yml"]) {
  const full = path.join(root, rel);
  const original = fs.readFileSync(full, "utf8");
  let count = 0;
  const updated = original.replace(pattern, () => {
    count += 1;
    return pinnedRef;
  });
  if (count > 0 && updated !== original) {
    fs.writeFileSync(full, updated, "utf8");
    console.log(`Updated ${rel} (${count} reference(s)) -> ${pinnedRef}`);
  } else {
    console.log(`Unchanged ${rel} (${count} match(es))`);
  }
}
NODEEOF
