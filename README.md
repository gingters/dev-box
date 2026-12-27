# devbox

A **dual-use container image** (`linux/arm64` & `linux/amd64`) built on `docker.io/sbx/claude:latest` (Debian 13 Trixie) that runs unmodified in three environments:

1. **Docker Sandboxes (`sbx`) on macOS** — MicroVM isolation, inner Docker Engine, deny-all network policy, and direct **[Herdr](https://herdr.dev)** attachment over SSH `ProxyCommand` with zero exposed host ports.
2. **Raspberry Pi (64-bit `arm64`) / Linux Headless Host** — persistent Docker Compose Devcontainer with Docker-in-Docker, `sshd`, `herdr server`, and Zsh + Powerlevel10k + dynamic `DEVBOX <HOSTNAME>` banner.
3. **Standard Devcontainer** — works out of the box in VS Code Dev Containers or `@devcontainers/cli` with Docker-in-Docker.

---

## Included Stack

All pinned versions live in one `ARG` block at the top of [`Dockerfile`](Dockerfile):

| Layer | Tools |
|---|---|
| **Base (`docker.io/sbx/claude:latest`)** | Debian 13 (Trixie), user `agent` (UID 1000, `sudo`, `docker`), **Docker Engine 29.x** (`dockerd`, `containerd`, `buildx`, `compose`), **Claude Code**, `git`, **GitHub CLI (`gh`)**, **Python 3.14** (`pip`, `uv`), `tmux`, `socat`, `jq`, `ripgrep` |
| **Coding Agents** | **Claude Code**, **Codex CLI** (`@openai/codex`), **GitHub Copilot CLI** (`@github/copilot`), **Antigravity CLI** (`agy` / `antigravity`) |
| **Multiplexer & Hooks** | **Herdr** (`herdr`) + pre-installed agent integrations for all 4 agents (`claude`, `codex`, `copilot`, `antigravity-cli`) |
| **Toolchains** | **.NET SDK** (LTS), **Node.js 24** (official tarball, no `nvm`), **Go**, **Rust** (`rustup`, `cargo`, `rustfmt`, `clippy`), **Playwright + Chromium + FFmpeg** |
| **Shell & Remote Access** | **Zsh** (Oh My Zsh, Powerlevel10k, `git` & `dotnet` plugins, `zsh-autosuggestions`, `zsh-syntax-highlighting`, `fzf`, cached completions for `docker`/`herdr`/`gh`), dynamic **`DEVBOX <HOSTNAME>`** startup banner (+ Ghostty resize support), key-only **OpenSSH Server** |

> **Image size (`linux/arm64`):** ~7.2 GB uncompressed / ~1.9 GB compressed transfer. For headless-only usage, pass `--build-arg PLAYWRIGHT_BROWSERS="chromium --only-shell ffmpeg"` to save ~350 MB.

---

## Quick Start

### Option 1: Pull a Digest-Pinned Release Image (GHCR)

Multi-arch images (`linux/amd64` + `linux/arm64`) are published automatically on every Release Please release. Always pull by **tag + SHA-256 manifest digest** (never floating `:latest`); the exact digest is published in each [GitHub Release](https://github.com/gingters/dev-box/releases) and updated here automatically via `scripts/pin-release-digest.sh`:

```bash
docker pull ghcr.io/gingters/dev-box:v0.1.2@sha256:7adebe4a859affa5a7e21d6af2739d4f9bfaea3c8ab556bfbfd46f1520125354
```

You can also inspect the current multi-arch digest for any release tag at any time:

```bash
docker buildx imagetools inspect ghcr.io/gingters/dev-box:<tag>
```

### Option 2: Build Locally

```bash
git clone https://github.com/gingters/dev-box.git
cd dev-box

./devbox build dev-box:local
```

Override any pinned version at build time without editing the `Dockerfile`:

```bash
./devbox build dev-box:local \
  --build-arg NODE_VERSION=24.24.0 \
  --build-arg PLAYWRIGHT_BROWSERS="chromium --only-shell ffmpeg"
```

---

## Mode 1: Docker Sandboxes (`sbx`) on macOS + Herdr

Load the image into `sbx` and spin up a sandbox wired for SSH + Herdr:

```bash
./devbox sbx-load dev-box:local

PUBKEY_FILE=~/.ssh/id_ed25519.pub \
  ./devbox sbx-up dev-box ~/dev/my-project dev-box:local
```

Add the printed block to `~/.ssh/config`:

```sshconfig
Host dev-box
  User agent
  ProxyCommand sbx exec -i --no-progress dev-box -- /usr/local/bin/dev-init ssh-stdio
  StrictHostKeyChecking accept-new
  UserKnownHostsFile /dev/null
  ForwardAgent yes
```

Attach directly in Herdr (or plain `ssh dev-box`):

```bash
herdr machine add dev-box
# or attach directly:
herdr --remote dev-box
```

**Why `ProxyCommand` instead of publishing `-p 2222:22`?**

- **Zero port conflicts** across sandboxes and **no exposed host ports**.
- **Auto-start on connect:** `sbx exec -i` wakes a stopped MicroVM in ~2 seconds when SSH or Herdr connects.
- **No 30s auto-stop while working:** `sbx` normally auto-stops sandboxes 30 s after the last `sbx` CLI session exits; keeping `sbx exec -i` as the SSH transport keeps the sandbox alive for the entire session and lets it stop cleanly 30 s after you disconnect.
- **Full `sbx` proxy environment inside SSH:** `dev-init` forwards `HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY`, `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`, and optional `LLM_PROXY_URL` into `/run/devbox/runtime.env` (sourced by `~/.zshenv`).

---

## Mode 2: Raspberry Pi (64-bit `arm64`) / Headless Linux Host

### Prerequisites

- **64-bit Linux** (`aarch64` on Raspberry Pi 4/5, or `x86_64`). 32-bit Raspberry Pi OS is not supported.
- **Storage & RAM:** SSD/NVMe recommended over SD card; 4 GB RAM minimum (8 GB recommended when running Chromium + Testcontainers concurrently).
- Docker Engine + Docker Compose plugin (`docker compose version`).

### Setup on the Pi

```bash
git clone https://github.com/gingters/dev-box.git ~/devbox
cd ~/devbox

cp .env.pi.example .env
# Edit .env: set WORKSPACE_DIR, AUTHORIZED_KEYS_FILE, CONTAINER_HOSTNAME, SSH_BIND_IP/SSH_PORT
nano .env

# Ensure host directories exist
mkdir -p /home/pi/dev /home/pi/.local/share/devbox-auth/antigravity

# Pull from GHCR and start
./devbox pi-pull
./devbox pi-up

# Verify dockerd, sshd, and herdr server came up cleanly
docker logs dev-box-pi
```

> **No registry needed (optional):** Since Apple Silicon macOS and 64-bit Raspberry Pi are both `linux/arm64`, you can also build on your Mac and stream the image straight to your Pi over SSH:
>
> ```bash
> ./devbox pi-send pi dev-box:local
> ```
>
> Then set `DEVBOX_IMAGE=dev-box:local` in `.env` and run `./devbox pi-up`.

### Connect from Your Mac (`~/.ssh/config` + Herdr)

```sshconfig
# Option A: SSH ProxyJump when SSH_BIND_IP=127.0.0.1 on the Pi (safest)
Host dev-box-pi
  HostName 127.0.0.1
  Port 2222
  User agent
  ProxyJump pi
  ForwardAgent yes
  StrictHostKeyChecking accept-new
  UserKnownHostsFile ~/.ssh/known_hosts_devbox

# Option B: Direct over Tailscale when SSH_BIND_IP=<pi-tailscale-ip>
# Host dev-box-pi
#   HostName <pi-tailscale-ip>
#   Port 2222
#   User agent
#   ForwardAgent yes
```

```bash
ssh dev-box-pi
herdr machine add dev-box-pi
```

### Running Multiple Projects on One Pi

Launch separate Compose projects (`-p`) with distinct container names, hostnames, and SSH ports:

```bash
CONTAINER_NAME=dev-box-pi-1 CONTAINER_HOSTNAME=pi-box1 SSH_PORT=2222 WORKSPACE_DIR=~/dev/app1 \
  docker compose -p dev-box-pi-1 -f docker-compose.pi.yml up -d

CONTAINER_NAME=dev-box-pi-2 CONTAINER_HOSTNAME=pi-box2 SSH_PORT=2223 WORKSPACE_DIR=~/dev/app2 \
  docker compose -p dev-box-pi-2 -f docker-compose.pi.yml up -d
```

---

## Mode 3: Standard Devcontainer (VS Code / `@devcontainers/cli`)

Open the repository in VS Code (*Dev Containers: Reopen in Container*) or run:

```bash
npx @devcontainers/cli up --workspace-folder .
```

[`.devcontainer/devcontainer.json`](.devcontainer/devcontainer.json) sets `"overrideCommand": true` (overriding `ENTRYPOINT ["claude"]`), `"privileged": true` with `--add-host=host.docker.internal:host-gateway`, and runs `/usr/local/bin/dev-init devcontainer` on start to bring up the bundled `dockerd 29.x`, `sshd`, and `herdr server`.

---

## Authentication, Optional LLM Proxy & Multi-Container Volumes

### Direct Auth (Default)

By default, every agent uses its standard login or API key (`claude`, `codex`, `copilot`, `antigravity`).

### Optional Local LLM Proxy (Claude Code & Codex)

If you route Claude Code and Codex through a local host proxy (for example on port `3456`), opt in via environment variables — no container login needed:

```bash
# In sbx:
LLM_PROXY_URL=http://host.docker.internal:3456 \
LLM_PROXY_API_KEY=via-proxy \
LLM_PROXY_HOST_PORT=localhost:3456 \
CODEX_PROXY_MODEL=gpt-6.2-sol \
  ./devbox sbx-up dev-box ~/dev/my-project dev-box:local
```

On a Raspberry Pi, either run the proxy on the Pi host (`LLM_PROXY_URL=http://host.docker.internal:3456`) **or** tunnel your Mac's proxy into the Pi container by adding `RemoteForward 3456 127.0.0.1:3456` to `~/.ssh/config` and setting `LLM_PROXY_URL=http://127.0.0.1:3456` in `.env`.

`dev-init` automatically exports `ANTHROPIC_BASE_URL` / `ANTHROPIC_API_KEY` for Claude Code and merges `[model_providers.proxy]` into `~/.codex/config.toml` while preserving Herdr's `notify` hook.

### Sharing Auth Across Multiple Containers (Important!)

- **Do NOT share the entire `/home/agent/.gemini` volume across concurrent containers.** `~/.gemini/antigravity-cli/` stores a WAL-mode SQLite database (`conversation_summaries.db`), conversation history, and `brain/` state. Concurrent writes from multiple containers mix history and risk SQLite corruption.
  - **Safe pattern:** Place **only** the two OAuth token files (`antigravity-oauth-token-unified` and `antigravity-oauth-token-unified-session`) in a read-only host directory (`AGY_AUTH_DIR`, permissions `0700`/`0600`). `dev-init` symlinks only those two files into each container's isolated `~/.gemini/antigravity-cli/`.
- **Copilot CLI (`~/.copilot`):** Avoid sharing `~/.copilot` across concurrent containers. Pass `GH_TOKEN` / `GITHUB_TOKEN` (or `sbx secret`), or keep one isolated volume per Compose project (`docker compose -p <name>`).

---

## Shell Customization

- **Banner heading:** Displays `DEVBOX <HOSTNAME>` (controlled by `DEVBOX_HOST`, falling back to `hostname`).
- **Personal Zsh overrides:** Mount your own file read-only to `/home/agent/.zshrc.local` — it is sourced automatically at the end of [`config/zshrc`](config/zshrc).
- **Check Herdr hooks:** Run `herdr integration status` inside the container; `claude`, `codex`, `copilot`, and `antigravity-cli` should all report `current`.

---

## Local Linting & Git Hooks

The same lint and security checks that run in CI can be run locally and enforced via a pre-commit hook:

```bash
# Enable the repository's pre-commit hook (after `git init` or `git clone`)
./devbox install-hooks

# Run the full local check suite on demand
./devbox lint

# Run the end-to-end @devcontainers/cli integration test against a built image
./devbox test-devcontainer dev-box:local
```

What `./devbox lint` (and `.githooks/pre-commit`) checks:

- **Shell & TypeScript:** `bash -n`, `shellcheck -S warning`, `zsh -n`, `node --check` (native TypeScript scripts)
- **Dockerfile:** Hadolint (`.hadolint.yaml`, local binary or digest-pinned Docker fallback)
- **Markdown:** `markdownlint-cli2` (`.markdownlint-cli2.jsonc`, installed via SHA-512 lockfile in `.github/markdownlint`)
- **YAML / JSON / Compose:** `yamllint` (`.yamllint.yml`), Node `JSON.parse`, `docker compose config --quiet`
- **Security:** Gitleaks secret scanning (`.gitleaks.toml`, `--staged` in pre-commit, local or digest-pinned Docker image), **zizmor** GitHub Actions & Dependabot security audit, and Trivy misconfiguration + secret scan (`HIGH,CRITICAL`)
- **Commit messages & PR titles:** `.githooks/commit-msg` enforces [Conventional Commits](https://www.conventionalcommits.org/) locally using `@conventional-commits/parser` (same parser as Release Please); CI's `pr-title` check rejects Conventional Commit syntax in PR titles so Release Please does not produce duplicate `CHANGELOG.md` entries.

---

## Releases, SBOM, Security Scanning & Dependency Pinning

- **Immutable cryptographic pinning (direct and transitive):**
  - `Dockerfile` syntax frontend and `FROM docker.io/sbx/claude:latest` base image are pinned by **SHA-256 OCI digest**.
  - Every binary/tarball download (Node.js, .NET SDK, Go, `rustup-init` + `channel-rust-*.toml` release manifest chaining all Rust components, Antigravity CLI, Herdr, and Powerlevel10k `gitstatusd`) is verified against explicit **SHA-256 / SHA-512 checksums** for both `arm64` and `amd64` (zero unverified `curl | sh` bootstrap scripts and zero runtime binary downloads on shell start).
  - All npm installs (Codex, Copilot CLI, Playwright, `cdxgen`, `markdownlint-cli2`, `@devcontainers/cli`, `@conventional-commits/parser`) pin **every direct and transitive package** via committed **SHA-512 `package-lock.json`** files and install with `npm ci --ignore-scripts`.
  - Oh My Zsh and Powerlevel10k are fetched by **40-character git commit SHA**.
  - All GitHub Actions are pinned by **40-character commit SHA** (audited by **zizmor** with 0 findings, `persist-credentials: false`, least-privilege job permissions, and 7-day Dependabot cooldown). Transitive runner/CI images (`moby/buildkit`, `tonistiigi/binfmt`, `ghcr.io/hadolint/hadolint`, `ghcr.io/gitleaks/gitleaks`, `ghcr.io/zizmorcore/zizmor`, `ghcr.io/aquasecurity/trivy`) are all pinned by **SHA-256 OCI digest**.
  - *Transparent scope note:* Debian OS packages (`apt-get`) rely on GPG-signed Debian/DHI `InRelease` repositories with SHA-256 package hashes, and Playwright downloads Chromium/FFmpeg zips by exact revision from `playwright-core`'s SHA-512-locked `browsers.json`.
- **CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)):** Runs fast validation on every PR and push to `main` (`bash -n`, ShellCheck, `zsh -n`, JSON, `yamllint`, Docker Compose, Hadolint, `markdownlint-cli2`, Gitleaks, `zizmor`, Trivy `fs` misconfig/secret scan) — no heavy Docker build on PRs.
- **Release Please + Image Build + SBOM/Trivy ([`.github/workflows/release-please.yml`](.github/workflows/release-please.yml)):**
  - Uses [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `chore:`) on `main` to maintain `CHANGELOG.md` and open release PRs.
  - **Only when a Release Please release is created (as a Draft for Immutable Releases):**
    1. Builds `linux/amd64` (`ubuntu-24.04`) and `linux/arm64` (native `ubuntu-24.04-arm`), runs the end-to-end `@devcontainers/cli` integration test, generates per-architecture CycloneDX SBOMs (`cdxgen`) and Trivy SBOM/image scans, and enforces **pre-push hard gates** (`0` secrets and `0` unwaived fixable `CRITICAL`/`HIGH` CVEs via `scripts/trivy-gate.ts` + `.trivyignore.yaml`) — nothing is pushed to GHCR if any gate fails.
    2. Pushes verified digests and publishes the multi-arch manifest (`vX.Y.Z`, `X.Y.Z`, `X.Y`, `X`, `latest`) to GHCR.
    3. Attaches all SBOMs, Trivy reports, `SHA256SUMS.txt`, and the exact digest-pinned pull command (`ghcr.io/gingters/dev-box:<tag>@sha256:...`) to the Draft release, then publishes it (`--draft=false`, locking it as an Immutable Release) and uploads SARIF to GitHub Code Scanning.
    4. Pins the published manifest digest in `README.md`, `.env.pi.example`, and `docker-compose.pi.yml` via a GitHub-signed commit (`createCommitOnBranch`) directly on `main` (or via an auto-merge PR fallback).
- **Dependabot ([`.github/dependabot.yml`](.github/dependabot.yml)):** Checks weekly (with a 7-day cooldown on all ecosystems) for updates to:
  - `docker` (`FROM` digest in `Dockerfile`, using `fix(deps)` so base-image bumps trigger Release Please),
  - `github-actions` (SHA-pinned actions, grouped weekly PR, `chore(ci)`),
  - `npm` lockfiles (`/config/npm-agents`, `/config/playwright`, `/.github/cdxgen`, `/.github/markdownlint`, `/.github/devcontainer-cli`, `/.github/conventional-commits`),
  - `devcontainers` (`.devcontainer/devcontainer.json`, `chore(devcontainer)`).
  - *Note:* Dependabot's `docker` ecosystem tracks `FROM` statements, not custom `ARG` version pins (`NODE_VERSION`, `DOTNET_VERSION`, etc.). Update those `ARG`s at the top of `Dockerfile` with a `feat:` / `fix:` commit whenever you want Release Please to cut a new image release.

---

## Troubleshooting

- **Claude fails over SSH in `sbx` with `403 request refused: the Host header does not name this proxy`:** Ensure `dev-init sbx` or `dev-init ssh-stdio` ran so `/run/devbox/runtime.env` exports `sbx`'s `HTTP_PROXY`/`HTTPS_PROXY` and CA bundle to SSH sessions.
- **`codex exec` hangs in non-interactive scripts on `Reading additional input from stdin...`:** Close stdin explicitly (`codex exec ... < /dev/null`).
- **Inner `docker pull` fails in `sbx` with `403 Forbidden`:** Under `default-deny-all`, Docker Hub pulls require all three hosts: `registry-1.docker.io`, `auth.docker.io`, and `production.cloudfront.docker.com` (`scripts/sbx-up.sh` adds all three per sandbox).

---

## License

[MIT](LICENSE)
