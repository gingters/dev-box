#!/usr/bin/env bash
set -euo pipefail

# Creates a Docker Sandboxes (sbx) instance from the devbox image, applies
# sandbox-scoped network allow rules, and prepares ProxyCommand SSH + Herdr:
#   - No host ports required (zero port collisions across sandboxes)
#   - Auto-starts stopped sandboxes when connecting via ssh or herdr
#   - Prevents the 30s sbx auto-stop while an SSH/Herdr session is attached
#   - Auto-stops the MicroVM 30s after disconnecting to save host resources
#
# Example:
#   PUBKEY_FILE=~/.ssh/id_ed25519.pub ./scripts/sbx-up.sh dev-box ~/dev/my-project dev-box:local
#
# Optional environment variables:
#   PUBKEY_FILE         SSH public key to authorize (default: ~/.ssh/id_ed25519.pub)
#   AGY_AUTH_HOST_DIR   Optional host dir with Antigravity OAuth tokens (mounted :ro)
#   LLM_PROXY_URL       Optional local proxy URL (e.g. http://host.docker.internal:3456)
#   LLM_PROXY_API_KEY   Optional placeholder API key for proxy (default: via-proxy)
#   LLM_PROXY_HOST_PORT Optional host:port allow rule for sbx policy (e.g. localhost:3456)
#   CODEX_PROXY_MODEL   Optional default Codex model when LLM_PROXY_URL is set

SANDBOX_NAME="${1:?Usage: sbx-up.sh <sandbox-name> <workspace-dir> [image-tag]}"
WORKSPACE_DIR="${2:?Usage: sbx-up.sh <sandbox-name> <workspace-dir> [image-tag]}"
IMAGE_TAG="${3:-dev-box:local}"
PUBKEY_FILE="${PUBKEY_FILE:-$HOME/.ssh/id_ed25519.pub}"
AGY_AUTH_HOST_DIR="${AGY_AUTH_HOST_DIR:-}"
LLM_PROXY_URL="${LLM_PROXY_URL:-}"
LLM_PROXY_API_KEY="${LLM_PROXY_API_KEY:-via-proxy}"
LLM_PROXY_HOST_PORT="${LLM_PROXY_HOST_PORT:-}"
CODEX_PROXY_MODEL="${CODEX_PROXY_MODEL:-}"

if [ ! -f "$PUBKEY_FILE" ]; then
  echo "Error: SSH public key not found at $PUBKEY_FILE (override via PUBKEY_FILE=...)." >&2
  exit 1
fi

CREATE_ARGS=(
  create
  --name "$SANDBOX_NAME"
  -t "$IMAGE_TAG"
  --pull never
  -e "AGY_CLI_DISABLE_AUTO_UPDATE=true"
  -e "DEVBOX_MODE=sbx"
  -e "DEVBOX_HOST=${SANDBOX_NAME}"
)

if [ -n "$LLM_PROXY_URL" ]; then
  CREATE_ARGS+=(
    -e "LLM_PROXY_URL=${LLM_PROXY_URL}"
    -e "LLM_PROXY_API_KEY=${LLM_PROXY_API_KEY}"
    -e "ANTHROPIC_BASE_URL=${LLM_PROXY_URL}"
    -e "ANTHROPIC_API_KEY=${LLM_PROXY_API_KEY}"
  )
  if [ -n "$CODEX_PROXY_MODEL" ]; then
    CREATE_ARGS+=(-e "CODEX_PROXY_MODEL=${CODEX_PROXY_MODEL}")
  fi
fi

if [ -n "$AGY_AUTH_HOST_DIR" ] && [ -d "$AGY_AUTH_HOST_DIR" ]; then
  CREATE_ARGS+=(-e "AGY_AUTH_DIR=/run/devbox/agy-auth")
fi

CREATE_ARGS+=(claude "$WORKSPACE_DIR")

if [ -n "$AGY_AUTH_HOST_DIR" ] && [ -d "$AGY_AUTH_HOST_DIR" ]; then
  CREATE_ARGS+=("${AGY_AUTH_HOST_DIR}:/run/devbox/agy-auth:ro")
fi

echo "==> Creating sandbox '${SANDBOX_NAME}' from ${IMAGE_TAG}..."
sbx "${CREATE_ARGS[@]}"

echo "==> Applying sandbox-scoped network allow rules for '${SANDBOX_NAME}'..."
if [ -n "$LLM_PROXY_HOST_PORT" ]; then
  sbx policy allow network --sandbox "$SANDBOX_NAME" "$LLM_PROXY_HOST_PORT"
fi
# Antigravity CLI
sbx policy allow network --sandbox "$SANDBOX_NAME" \
  "daily-cloudcode-pa.googleapis.com,cloudcode-pa.googleapis.com,oauth2.googleapis.com,accounts.google.com,www.googleapis.com"
# GitHub & Copilot CLI
sbx policy allow network --sandbox "$SANDBOX_NAME" \
  "github.com,api.github.com,copilot-proxy.githubusercontent.com,api.individual.githubcopilot.com"
# OpenAI (for direct Codex usage when LLM_PROXY_URL is unset)
if [ -z "$LLM_PROXY_URL" ]; then
  sbx policy allow network --sandbox "$SANDBOX_NAME" "api.openai.com,chatgpt.com,auth.openai.com"
fi
# Docker Hub (for inner Docker / Testcontainers)
sbx policy allow network --sandbox "$SANDBOX_NAME" \
  "registry-1.docker.io,auth.docker.io,production.cloudfront.docker.com"

echo "==> Installing SSH public key and verifying Herdr integrations in '${SANDBOX_NAME}'..."
PUBKEY_CONTENT="$(cat "$PUBKEY_FILE")"
sbx exec \
  -e "DEVBOX_SSH_PUBKEY=${PUBKEY_CONTENT}" \
  -e "DEVBOX_MODE=sbx" \
  -e "DEVBOX_HOST=${SANDBOX_NAME}" \
  "$SANDBOX_NAME" -- /usr/local/bin/dev-init sbx < /dev/null

cat <<EOF

Sandbox '${SANDBOX_NAME}' is ready for SSH & Herdr (no host ports required).

1) Add to ~/.ssh/config:
   Host ${SANDBOX_NAME}
     User agent
     ProxyCommand sbx exec -i --no-progress ${SANDBOX_NAME} -- /usr/local/bin/dev-init ssh-stdio
     StrictHostKeyChecking accept-new
     UserKnownHostsFile /dev/null
     ForwardAgent yes

2) Test SSH directly:
   ssh ${SANDBOX_NAME}

3) Attach in Herdr:
   herdr machine add ${SANDBOX_NAME}
   # or attach directly:
   herdr --remote ${SANDBOX_NAME}
EOF
