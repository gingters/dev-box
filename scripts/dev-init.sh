#!/usr/bin/env bash
set -euo pipefail

# Idempotent container bootstrap & service manager for all devbox modes:
#   dev-init sbx          -> env/symlinks/Herdr integrations + sshd + herdr server (dockerd owned by sbx)
#   dev-init ssh-stdio    -> sbx ProxyCommand entrypoint (logs to stderr, connects stdin/stdout to sshd)
#   dev-init devcontainer -> env/symlinks/Herdr integrations + dockerd + sshd + herdr server
#   dev-init env|docker|ssh|herdr -> individual steps

RUNTIME_ENV="/run/devbox/runtime.env"
AUTH_KEYS_SRC="${DEVBOX_AUTHORIZED_KEYS_SRC:-/run/devbox/authorized_keys}"
AGY_AUTH_DIR="${AGY_AUTH_DIR:-/run/devbox/agy-auth}"

setup_env() {
  sudo mkdir -p /run/devbox
  sudo chown "$(id -u):$(id -g)" /run/devbox

  export SHELL="${SHELL:-/usr/bin/zsh}"
  if [ "$SHELL" = "/bin/sh" ] || [ "$SHELL" = "/bin/bash" ]; then
    export SHELL="/usr/bin/zsh"
  fi

  # Optional local LLM proxy routing (e.g. local host proxy or via SSH RemoteForward).
  # Opt-in: if LLM_PROXY_URL is unset, Claude Code & Codex use standard direct authentication.
  local proxy_url="${LLM_PROXY_URL:-}"
  local proxy_api_key="${LLM_PROXY_API_KEY:-via-proxy}"
  local codex_model="${CODEX_PROXY_MODEL:-}"
  if [ -n "$proxy_url" ]; then
    export LLM_PROXY_URL="$proxy_url"
    export ANTHROPIC_BASE_URL="${ANTHROPIC_BASE_URL:-$proxy_url}"
    export ANTHROPIC_API_KEY="${ANTHROPIC_API_KEY:-$proxy_api_key}"
  fi

  # Persist non-secret runtime & sbx proxy variables so SSH/Herdr sessions inherit them.
  # Never write real user API keys or OAuth tokens to this file.
  {
    for var in \
      SHELL \
      DEVBOX_MODE \
      DEVBOX_HOST \
      LLM_PROXY_URL \
      CODEX_PROXY_MODEL \
      ANTHROPIC_BASE_URL \
      AGY_CLI_DISABLE_AUTO_UPDATE \
      HTTP_PROXY HTTPS_PROXY NO_PROXY \
      http_proxy https_proxy no_proxy \
      NODE_USE_ENV_PROXY \
      NODE_EXTRA_CA_CERTS \
      SSL_CERT_FILE \
      REQUESTS_CA_BUNDLE \
      JAVA_TOOL_OPTIONS \
      MCP_GATEWAY_URL \
      MCP_SENTINEL_TOKEN_NAME \
      SSH_AUTH_SOCK_GATEWAY \
      SANDBOX_ID SANDBOX_NAME SANDBOX_VM_ID IS_SANDBOX; do
      val="${!var-}"
      if [ -n "$val" ]; then
        printf 'export %s=%q\n' "$var" "$val"
      fi
    done
    # Only persist sentinel placeholder keys (never real secrets)
    if [ -n "$proxy_url" ] && [ "${ANTHROPIC_API_KEY:-}" = "$proxy_api_key" ]; then
      printf 'export ANTHROPIC_API_KEY=%q\n' "$ANTHROPIC_API_KEY"
    fi
    if [[ "${GH_TOKEN:-}" == gho_sbxproxymanaged* ]]; then
      printf 'export GH_TOKEN=%q\n' "$GH_TOKEN"
    fi
  } > "$RUNTIME_ENV"
  chmod 600 "$RUNTIME_ENV"

  # If an optional LLM proxy is configured, wire Codex CLI to use it while keeping Herdr hooks intact.
  if [ -n "$proxy_url" ]; then
    mkdir -p "$HOME/.codex"
    node - "$HOME/.codex/config.toml" "${proxy_url%/}/backend-api/codex" "$codex_model" <<'NODEEOF'
const fs = require("node:fs");
const [cfgPath, baseUrl, model] = process.argv.slice(2);
const existing = fs.existsSync(cfgPath) ? fs.readFileSync(cfgPath, "utf8") : "";

const topLines = [];
const sectionLines = [];
let inSection = false;
let skippingProxy = false;

for (const ln of existing.split(/\r?\n/)) {
  if (/^\s*\[/.test(ln)) {
    inSection = true;
    skippingProxy = /^\s*\[model_providers\.proxy\]\s*$/.test(ln);
    if (!skippingProxy) sectionLines.push(ln);
    continue;
  }
  if (skippingProxy) continue;
  if (!inSection) {
    if (!/^\s*(model_provider|model)\s*=/.test(ln)) topLines.push(ln);
  } else {
    sectionLines.push(ln);
  }
}
while (topLines.length > 0 && !topLines[topLines.length - 1].trim()) {
  topLines.pop();
}

const out = ['model_provider = "proxy"'];
if (model) out.push(`model = "${model}"`);
if (topLines.length > 0) out.push(...topLines);
out.push(
  "",
  "[model_providers.proxy]",
  'name = "llm-proxy"',
  `base_url = "${baseUrl}"`,
  'wire_api = "responses"',
  "requires_openai_auth = false",
  "",
);
if (sectionLines.length > 0) {
  out.push(...sectionLines);
  if (sectionLines[sectionLines.length - 1].trim()) out.push("");
}
fs.writeFileSync(cfgPath, out.join("\n"), "utf8");
NODEEOF
  fi

  # Optional Antigravity OAuth token symlinks (read-only auth mount; keeps SQLite/state per container)
  if [ -d "$AGY_AUTH_DIR" ]; then
    mkdir -p "$HOME/.gemini/antigravity-cli"
    for f in antigravity-oauth-token-unified antigravity-oauth-token-unified-session; do
      if [ -e "$AGY_AUTH_DIR/$f" ]; then
        ln -sf "$AGY_AUTH_DIR/$f" "$HOME/.gemini/antigravity-cli/$f"
      fi
    done
  fi

  # Ensure all 4 Herdr agent integrations remain installed (idempotent)
  if command -v herdr >/dev/null 2>&1; then
    mkdir -p "$HOME/.claude" "$HOME/.codex" "$HOME/.copilot" "$HOME/.gemini/config"
    for target in claude codex copilot antigravity-cli; do
      herdr integration install "$target" >/dev/null 2>&1 || true
    done
  fi
}

start_docker() {
  if docker info >/dev/null 2>&1; then
    echo "[dev-init] dockerd already running."
    return 0
  fi
  echo "[dev-init] starting dockerd in background..."
  sudo mkdir -p /var/log/devbox
  sudo sh -c 'nohup dockerd >/var/log/devbox/dockerd.log 2>&1 &'
  for _ in $(seq 1 30); do
    if docker info >/dev/null 2>&1; then
      echo "[dev-init] dockerd ready."
      return 0
    fi
    sleep 0.5
  done
  echo "[dev-init] WARNING: dockerd not ready yet (check /var/log/devbox/dockerd.log)" >&2
}

start_ssh() {
  mkdir -p "$HOME/.ssh"
  chmod 700 "$HOME/.ssh"

  if [ -r "$AUTH_KEYS_SRC" ]; then
    cp "$AUTH_KEYS_SRC" "$HOME/.ssh/authorized_keys"
    chmod 600 "$HOME/.ssh/authorized_keys"
  elif [ -n "${DEVBOX_SSH_PUBKEY:-}" ]; then
    printf '%s\n' "$DEVBOX_SSH_PUBKEY" > "$HOME/.ssh/authorized_keys"
    chmod 600 "$HOME/.ssh/authorized_keys"
  fi

  sudo mkdir -p /run/sshd
  if ! ls /etc/ssh/ssh_host_*_key >/dev/null 2>&1; then
    sudo ssh-keygen -A >/dev/null 2>&1
  fi

  if pgrep -x sshd >/dev/null 2>&1; then
    echo "[dev-init] sshd already running."
    return 0
  fi

  echo "[dev-init] starting sshd on port 22..."
  sudo /usr/sbin/sshd
}

start_herdr() {
  if ! command -v herdr >/dev/null 2>&1; then
    echo "[dev-init] herdr not installed." >&2
    return 1
  fi
  if grep -q 'status: running' < <(herdr status server 2>/dev/null); then
    echo "[dev-init] herdr server already running."
    return 0
  fi
  echo "[dev-init] starting herdr server in background..."
  export SHELL="/usr/bin/zsh"
  mkdir -p "$HOME/.config/herdr"
  if [ ! -f "$HOME/.config/herdr/config.toml" ]; then
    cat > "$HOME/.config/herdr/config.toml" <<'EOF'
[terminal]
default_shell = "/usr/bin/zsh"
EOF
  fi
  nohup herdr server >"$HOME/.config/herdr/dev-init-server.log" 2>&1 </dev/null &
  for _ in $(seq 1 20); do
    if grep -q 'status: running' < <(herdr status server 2>/dev/null); then
      echo "[dev-init] herdr server ready."
      return 0
    fi
    sleep 0.25
  done
  echo "[dev-init] note: herdr server launched."
}

cmd="${1:-devcontainer}"
case "$cmd" in
  env)
    setup_env
    ;;
  docker)
    start_docker
    ;;
  ssh)
    start_ssh
    ;;
  herdr)
    start_herdr
    ;;
  sbx)
    export DEVBOX_MODE="${DEVBOX_MODE:-sbx}"
    export DEVBOX_HOST="${DEVBOX_HOST:-${SANDBOX_NAME:-}}"
    setup_env
    start_ssh
    start_herdr
    ;;
  ssh-stdio)
    # For SSH ProxyCommand (`ProxyCommand sbx exec -i --no-progress <name> -- /usr/local/bin/dev-init ssh-stdio`):
    # Send all status output to stderr so stdout stays a clean binary SSH stream.
    export DEVBOX_MODE="${DEVBOX_MODE:-sbx}"
    export DEVBOX_HOST="${DEVBOX_HOST:-${SANDBOX_NAME:-}}"
    {
      setup_env
      start_ssh
      start_herdr
    } >&2
    exec socat STDIO TCP:127.0.0.1:22
    ;;
  devcontainer)
    export DEVBOX_MODE="${DEVBOX_MODE:-devcontainer}"
    setup_env
    start_docker
    start_ssh
    start_herdr
    ;;
  *)
    echo "Usage: dev-init <sbx|ssh-stdio|devcontainer|env|docker|ssh|herdr>" >&2
    exit 2
    ;;
esac
