#!/usr/bin/env bash
set -euo pipefail

# Runs the full local lint & security check suite (mirrors .github/workflows/ci.yml).
# Usage:
#   ./scripts/lint.sh            # full repository check
#   ./scripts/lint.sh --staged   # pre-commit hook mode (staged secret scan + linters)

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
STAGED_ONLY=0
if [ "${1:-}" = "--staged" ]; then
  STAGED_ONLY=1
fi

HADOLINT_IMAGE="ghcr.io/hadolint/hadolint:v2.15.1-debian@sha256:9a3944b7fddcb947d1ffd90829ac1a6e5c30479223358f249d8b96c7d0019e27"
GITLEAKS_IMAGE="ghcr.io/gitleaks/gitleaks:latest@sha256:c00b6bd0aeb3071cbcb79009cb16a60dd9e0a7c60e2be9ab65d25e6bc8abbb7f"
TRIVY_IMAGE="ghcr.io/aquasecurity/trivy:latest@sha256:6c905f47039ccead7e05e9c452b9a880e02d5a410d7eb6b70fa71fd9f7f54a36"
ZIZMOR_IMAGE="ghcr.io/zizmorcore/zizmor:latest@sha256:ecd3ffe6158de1322e05a044ed43749bee12b1dccb7e1a7859bc6ac4b2a1c516"

cd "$ROOT_DIR"

step() {
  printf '\n==> %s\n' "$1"
}

BASH_FILES=(devbox scripts/dev-init.sh scripts/sbx-up.sh scripts/lint.sh scripts/pin-release-digest.sh scripts/test-devcontainer.sh .githooks/pre-commit .githooks/commit-msg)
TS_FILES=(scripts/trivy-summary.ts scripts/trivy-fs-summary.ts scripts/trivy-gate.ts scripts/check-conventional-commit.ts scripts/open-signed-digest-pr.ts scripts/update-dockerfile-deps.ts)
ZSH_FILES=(config/devbox-banner.sh config/zshrc config/devbox-ghostty.zsh)
JSON_FILES=(.devcontainer/devcontainer.json release-please-config.json .release-please-manifest.json .markdownlint-cli2.jsonc config/npm-agents/package.json config/playwright/package.json .github/cdxgen/package.json .github/markdownlint/package.json .github/devcontainer-cli/package.json .github/conventional-commits/package.json scripts/tsconfig.json)
YAML_FILES=(docker-compose.pi.yml sbxenv.yaml .hadolint.yaml .yamllint.yml .trivyignore.yaml .github/dependabot.yml .github/zizmor.yml .github/workflows/*.yml)

step "Bash syntax check (bash -n)"
for f in "${BASH_FILES[@]}"; do
  bash -n "$f"
done

step "ShellCheck"
if command -v shellcheck >/dev/null 2>&1; then
  shellcheck -S warning "${BASH_FILES[@]}"
else
  echo "ERROR: shellcheck not installed (brew install shellcheck)" >&2
  exit 1
fi

step "Zsh syntax check (zsh -n)"
if command -v zsh >/dev/null 2>&1; then
  for f in "${ZSH_FILES[@]}"; do
    zsh -n "$f"
  done
else
  echo "SKIP: zsh not installed"
fi

step "TypeScript syntax check (Node stripTypeScriptTypes + --check)"
if command -v node >/dev/null 2>&1; then
  for f in "${TS_FILES[@]}"; do
    node --no-warnings -e 'const fs = require("node:fs"), { stripTypeScriptTypes } = require("node:module"); process.stdout.write(stripTypeScriptTypes(fs.readFileSync(process.argv[1], "utf8")));' "$f" \
      | node --input-type=module --check
  done
else
  echo "ERROR: node not installed" >&2
  exit 1
fi

step "JSON validation"
for f in "${JSON_FILES[@]}"; do
  node -e 'JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"))' "$f"
done

step "YAML validation"
if command -v yamllint >/dev/null 2>&1; then
  yamllint -c .yamllint.yml "${YAML_FILES[@]}"
else
  echo "WARN: yamllint not installed; install via \`brew install yamllint\`" >&2
fi

step "Docker Compose validation"
if command -v docker >/dev/null 2>&1; then
  docker compose -f docker-compose.pi.yml config --quiet
else
  echo "SKIP: docker not installed"
fi

step "Dockerfile lint (Hadolint)"
if command -v hadolint >/dev/null 2>&1; then
  hadolint --config .hadolint.yaml Dockerfile
elif command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
  docker run --rm -i \
    -v "${ROOT_DIR}/.hadolint.yaml:/.hadolint.yaml:ro" \
    "$HADOLINT_IMAGE" hadolint --config /.hadolint.yaml - < Dockerfile
else
  echo "WARN: hadolint not installed and Docker daemon unavailable (brew install hadolint)" >&2
fi

step "Markdownlint"
if [ -x ".github/markdownlint/node_modules/.bin/markdownlint-cli2" ] \
  && [ ".github/markdownlint/node_modules/.bin/markdownlint-cli2" -nt ".github/markdownlint/package-lock.json" ]; then
  .github/markdownlint/node_modules/.bin/markdownlint-cli2 "**/*.md"
elif command -v npm >/dev/null 2>&1; then
  npm --prefix .github/markdownlint ci --ignore-scripts --silent
  .github/markdownlint/node_modules/.bin/markdownlint-cli2 "**/*.md"
elif command -v markdownlint-cli2 >/dev/null 2>&1; then
  markdownlint-cli2 "**/*.md"
else
  echo "WARN: npm / markdownlint-cli2 not available" >&2
fi

step "Secret scan (Gitleaks)"
if command -v gitleaks >/dev/null 2>&1; then
  if [ "$STAGED_ONLY" -eq 1 ] && git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    gitleaks protect --staged --redact --config .gitleaks.toml
  else
    gitleaks dir --redact --config .gitleaks.toml .
  fi
elif command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
  if [ "$STAGED_ONLY" -eq 1 ] && git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    docker run --rm -v "${ROOT_DIR}:/repo:ro" "$GITLEAKS_IMAGE" protect --staged --redact --config /repo/.gitleaks.toml /repo
  else
    docker run --rm -v "${ROOT_DIR}:/repo:ro" "$GITLEAKS_IMAGE" dir --redact --config /repo/.gitleaks.toml /repo
  fi
else
  echo "ERROR: gitleaks not installed and Docker daemon unavailable (brew install gitleaks)" >&2
  exit 1
fi

step "GitHub Actions security audit (zizmor)"
if command -v zizmor >/dev/null 2>&1; then
  zizmor --offline .github/workflows .github/dependabot.yml
elif command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
  docker run --rm \
    -v "${ROOT_DIR}:/work:ro" \
    -w /work \
    "$ZIZMOR_IMAGE" --offline .github/workflows .github/dependabot.yml
else
  echo "WARN: zizmor not installed and Docker daemon unavailable (brew install zizmor)" >&2
fi

step "Misconfiguration & secret scan (Trivy)"
TRIVY_SKIP_DIRS=".github/markdownlint/node_modules,.github/cdxgen/node_modules,.github/devcontainer-cli/node_modules,.github/conventional-commits/node_modules"
if command -v trivy >/dev/null 2>&1; then
  trivy fs --scanners misconfig,secret --severity HIGH,CRITICAL --skip-dirs "$TRIVY_SKIP_DIRS" --exit-code 1 .
elif command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
  docker run --rm \
    -v "${ROOT_DIR}:/src:ro" \
    "$TRIVY_IMAGE" fs --scanners misconfig,secret --severity HIGH,CRITICAL --skip-dirs "$TRIVY_SKIP_DIRS" --exit-code 1 /src
else
  echo "WARN: trivy not installed and Docker daemon unavailable (brew install trivy)" >&2
fi

printf '\nAll checks passed.\n'
