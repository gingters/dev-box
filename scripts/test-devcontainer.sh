#!/usr/bin/env bash
set -euo pipefail

# End-to-end Dev Container integration test using the SHA-512-pinned @devcontainers/cli.
# Starts a real container from `.devcontainer/devcontainer.json` (swapping `build` for
# the already-built local image tag so there is no redundant Docker build), runs
# `postStartCommand` (`/usr/local/bin/dev-init devcontainer`), and verifies:
#   - UID remapping + `/run/devbox/runtime.env`
#   - Docker-in-Docker (`dockerd` + `docker info`)
#   - OpenSSH server (freshly generated host keys + `sshd` listening on port 22)
#   - Herdr server (`status: running`) + all 4 agent integrations
#   - All 4 coding agents + all dev toolchains + Playwright + gitstatusd + banner
#   - Workspace read/write permissions as `agent`
#
# Usage:
#   ./scripts/test-devcontainer.sh [image-tag]

IMAGE_TAG="${1:-dev-box:local}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
CLI_DIR="${ROOT_DIR}/.github/devcontainer-cli"
CLI_BIN="${CLI_DIR}/node_modules/.bin/devcontainer"
TEST_PREFIX="${DEVBOX_TEST_PREFIX:-devbox-dc-test}"
TEST_ID="$(date +%s)-$$"
CONTAINER_NAME="${TEST_PREFIX}-${TEST_ID}"

if ! docker image inspect "$IMAGE_TAG" >/dev/null 2>&1; then
  echo "Error: local Docker image '${IMAGE_TAG}' not found. Build it first (e.g. ./devbox build ${IMAGE_TAG})." >&2
  exit 1
fi

if [ ! -x "$CLI_BIN" ] || [ "${CLI_DIR}/package-lock.json" -nt "$CLI_BIN" ]; then
  echo "==> Installing integrity-pinned @devcontainers/cli (SHA-512 lockfile)..."
  npm --prefix "$CLI_DIR" ci --ignore-scripts --silent
fi

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/${TEST_PREFIX}.XXXXXX")"
TMP_WS="${TMP_DIR}/workspace"
TMP_CFG="${TMP_DIR}/devcontainer.json"
mkdir -p "$TMP_WS"

cleanup() {
  echo "==> Cleaning up Dev Container test resources (${CONTAINER_NAME})..."
  local container_img=""
  container_img="$(docker inspect --format '{{.Config.Image}}' "$CONTAINER_NAME" 2>/dev/null || true)"
  docker rm -f "$CONTAINER_NAME" >/dev/null 2>&1 || true
  if [[ "$container_img" == vsc-* ]]; then
    docker rmi "$container_img" >/dev/null 2>&1 || true
  fi
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

# Derive test config directly from `.devcontainer/devcontainer.json`, replacing `build`
# with the pre-built `image` and binding an ephemeral localhost port for SSH to avoid conflicts.
node - "${ROOT_DIR}/.devcontainer/devcontainer.json" "$TMP_CFG" "$IMAGE_TAG" "$CONTAINER_NAME" <<'NODEEOF'
const fs = require("node:fs");
const [src, dst, image, cname] = process.argv.slice(2);
const cfg = JSON.parse(fs.readFileSync(src, "utf8"));
delete cfg.build;
cfg.image = image;
cfg.appPort = ["127.0.0.1:0:22"];
cfg.runArgs = [...(cfg.runArgs ?? []), `--name=${cname}`];
fs.writeFileSync(dst, `${JSON.stringify(cfg, null, 2)}\n`, "utf8");
NODEEOF

echo "==> Starting Dev Container via @devcontainers/cli ($("$CLI_BIN" --version)) using image '${IMAGE_TAG}'..."
"$CLI_BIN" up \
  --workspace-folder "$TMP_WS" \
  --config "$TMP_CFG" \
  --id-label "devbox.test=${TEST_ID}"

echo "==> Verifying published SSH port on localhost..."
SSH_PORT_LINE="$(docker port "$CONTAINER_NAME" 22/tcp | head -n 1)"
echo "    SSH mapped: ${SSH_PORT_LINE}"
HOST_SSH_PORT="${SSH_PORT_LINE##*:}"
node - "$HOST_SSH_PORT" <<'NODEEOF'
const net = require("node:net");
const port = Number(process.argv[2]);
const sock = net.createConnection({ host: "127.0.0.1", port });
sock.setTimeout(10000);
sock.once("data", (chunk) => {
  const banner = chunk.toString("utf8").trim();
  console.log(`    SSH banner: ${banner}`);
  sock.destroy();
  if (!banner.startsWith("SSH-2.0-")) {
    console.error(`Unexpected SSH banner: ${JSON.stringify(banner)}`);
    process.exit(1);
  }
});
sock.once("timeout", () => {
  console.error("Timed out waiting for SSH banner");
  sock.destroy();
  process.exit(1);
});
sock.once("error", (err) => {
  console.error(`SSH connection failed: ${err.message}`);
  process.exit(1);
});
NODEEOF

echo "==> Running end-to-end checks inside Dev Container..."
"$CLI_BIN" exec \
  --workspace-folder "$TMP_WS" \
  --config "$TMP_CFG" \
  --id-label "devbox.test=${TEST_ID}" \
  -- /usr/bin/zsh -c '
    set -euo pipefail
    echo "user:        $(id)"
    test -r /run/devbox/runtime.env
    echo "runtime.env: OK"

    echo "claude:      $(claude --version)"
    echo "codex:       $(codex --version)"
    echo "copilot:     $(copilot --version | head -n 1)"
    echo "antigravity: $(antigravity --version)"
    echo "agy:         $(agy --version)"
    echo "dotnet:      $(dotnet --version)"
    echo "cargo:       $(cargo --version)"
    echo "go:          $(go version)"
    echo "node:        $(node --version)"
    echo "python3:     $(python3 --version)"
    echo "playwright:  $(playwright --version)"
    echo "gh:          $(gh --version | head -n 1)"
    echo "git:         $(git --version)"
    echo "docker cli:  $(docker --version)"
    echo "herdr:       $(herdr --version)"
    echo "gitstatusd:  $("${GITSTATUS_CACHE_DIR}/gitstatusd-linux-$(uname -m)" --version)"

    # Verify Docker-in-Docker daemon started via postStartCommand
    docker info --format "dockerd:     {{.ServerVersion}} ({{.OSType}}/{{.Architecture}})"

    # Verify sshd & freshly generated SSH host keys
    pgrep -x sshd >/dev/null
    ls /etc/ssh/ssh_host_*_key >/dev/null
    echo "sshd:        running + host keys generated"

    # Verify default shell is zsh and Herdr config explicitly pins zsh for new panes
    test "${SHELL:-}" = "/usr/bin/zsh"
    herdr config check >/dev/null
    grep -q "default_shell = \"/usr/bin/zsh\"" "$HOME/.config/herdr/config.toml"
    echo "shell/herdr: /usr/bin/zsh OK"

    # Verify herdr server & all 4 agent integrations (buffer output to avoid pipefail SIGPIPE)
    herdr_srv="$(herdr status server)"
    grep -q "status: running" <<< "$herdr_srv"
    echo "herdr srv:   running"
    herdr_int="$(herdr integration status)"
    for target in claude codex copilot antigravity-cli; do
      grep -q "^${target}: current" <<< "$herdr_int"
    done
    echo "herdr hooks: all 4 current"

    # Verify startup banner renders cleanly
    DEVBOX_HOST=dc-test DEVBOX_MODE=devcontainer zsh -f ~/.config/devbox-banner.sh 96 agent >/dev/null
    echo "banner:      OK"

    # Verify no root-owned directories exist under $HOME
    if find "$HOME" -maxdepth 2 -user root 2>/dev/null | grep -q .; then
      echo "ERROR: root-owned files/dirs found in $HOME" >&2
      find "$HOME" -maxdepth 2 -user root -ls >&2
      exit 1
    fi
    echo "home perms:  OK (no root-owned entries)"

    # Verify workspace read/write permissions
    touch .devbox-write-check && rm -f .devbox-write-check
    echo "workspace:   read/write OK ($(pwd))"
  '

echo "==> Dev Container integration test PASSED."
