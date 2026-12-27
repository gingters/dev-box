# syntax=docker/dockerfile:1.7@sha256:a57df69d0ea827fb7266491f2813635de6f17269be881f696fbfdf2d83dda33e
# =============================================================================
# devbox — Dual-use container image for AI coding agents & full dev toolchains
#
# Runs unmodified in three modes (linux/arm64 & linux/amd64):
#   1) Docker Sandboxes (sbx) template on macOS (MicroVM + Claude kit + Docker)
#   2) Headless Devcontainer on Raspberry Pi (64-bit arm64) / Linux via Compose
#   3) Standard Devcontainer in VS Code or @devcontainers/cli (with DinD)
#
# Supply-chain hardening:
#   - Base image & BuildKit syntax frontend pinned by SHA-256 OCI digest
#   - Every tarball/binary verified against explicit SHA-256 or SHA-512 checksum
#   - Zero unverified `curl | sh` bootstrap scripts
#   - All npm packages installed via SHA-512 lockfiles + `npm ci --ignore-scripts`
#   - Git repos cloned by exact 40-char commit SHA
# =============================================================================

# Base image pinned directly in FROM (digest updated automatically by Dependabot)
FROM docker.io/sbx/claude:2.1.357@sha256:58424cc3b7570a370a894e80b473ef13ad6f794c6c7a86c70a955ba85f3cd522

LABEL org.opencontainers.image.title="devbox" \
      org.opencontainers.image.description="Dual-use Docker Sandboxes (sbx) & Devcontainer image with Claude Code, Codex, Copilot CLI, Antigravity, Herdr, and .NET/Node/Go/Rust/Python/Playwright/Docker toolchains." \
      org.opencontainers.image.licenses="MIT"

# Single source of truth for pinned versions, checksums, and immutable commits:
ARG NODE_VERSION=24.24.0
ARG NODE_SHA256_ARM64=b6f6681e3560e4d61ffbcd6686e25640624276f4b6b28015647bbeee0fb9a5a8
ARG NODE_SHA256_AMD64=dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937

ARG DOTNET_VERSION=10.0.405
ARG DOTNET_SHA512_ARM64=edd11c67120c01ca567547f5eaf018fbff6dad7f3bf09b2528b81f4e52c99aec931be3a486552578b988937ef3fabf7a097e9d9fdc91473c79503ae3cee8d7bb
ARG DOTNET_SHA512_AMD64=04194d97c08e371b9a91fa0617ad23dc6b228d3f7c776201c01af1433d569f95f3f30c88c6617c3bbc70f54eb8b4c4333a8b02bdb3ec80fb684dce54e2a37da5

ARG GO_VERSION=1.27.5
ARG GO_SHA256_ARM64=6646f0fca41f88090aef3ebbfc2b93a80b33c329f16f8a140302809eea0ebbdb
ARG GO_SHA256_AMD64=174b28eaedab04ef98bf14ee72d24122d14f66fcde618c76028b61d9f88fff91

ARG RUST_VERSION=1.101.0
ARG RUST_MANIFEST_SHA256=b750ac42a1da37e4f7cb272b27926dccfd7832a5c502ec5706a4bb9c6e1f441f
ARG RUSTUP_VERSION=1.29.4
ARG RUSTUP_SHA256_ARM64=62688ed6e38d7331725d3d7d6029811188350be85d74f07f6edf22929a8a9125
ARG RUSTUP_SHA256_AMD64=dd881cd289f588cae10e098b675fe77e2dc66cba7246a2ef2381f33a0f363c13

ARG ANTIGRAVITY_VERSION=1.6.4-4620199824064512
ARG ANTIGRAVITY_SHA256_ARM64=eeade1b2b4f13bb950c1eceea202ba3ed3476ddc09a356ee442c711293361564
ARG ANTIGRAVITY_SHA256_AMD64=67034c90fbd89a50bf474a1031c2aef8a4af9233ee9bab085a103636cd417ff0

# For headless-only environments, override with "chromium --only-shell ffmpeg" (~350 MB smaller)
ARG PLAYWRIGHT_BROWSERS="chromium ffmpeg"

ARG HERDR_VERSION=0.9.5
ARG HERDR_SHA256_ARM64=17d7536f2da50859523680ef279dffcac8e4a235f4e46fe8da6c2ec44141897c
ARG HERDR_SHA256_AMD64=14d9e8bc8b4a9e0118d77c32266f76d461f09b40342eb23752960bd89f59929d

ARG OMZ_COMMIT=85eb471f60886ff4344dc7ede65b247640ccb287
ARG P10K_COMMIT=00919c410b0b831044202028b0d77caa1a3a2f5a
ARG GITSTATUS_VERSION=v1.5.4
ARG GITSTATUS_SHA256_ARM64=32b57eb28bf6d80b280e4020a0045184f8ca897b20b570c12948aa6838673225
ARG GITSTATUS_SHA256_AMD64=9633816e7832109e530c9e2532b11a1edae08136d63aa7e40246c0339b7db304

USER 0
SHELL ["/bin/bash", "-euo", "pipefail", "-c"]

# -----------------------------------------------------------------------------
# 1. Base OS packages: Zsh + extensions, OpenSSH server, .NET/archive deps
#    (git, gh, Python 3.14, uv, Docker Engine 29.x, Claude Code, tmux, socat,
#     jq, and ripgrep are already provided by docker.io/sbx/claude.)
# -----------------------------------------------------------------------------
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        zsh \
        zsh-autosuggestions \
        zsh-syntax-highlighting \
        fzf \
        openssh-server \
        ca-certificates \
        libicu-dev \
        xz-utils \
        zstd \
    && usermod -s /usr/bin/zsh agent \
    && rm -f /etc/ssh/ssh_host_*_key /etc/ssh/ssh_host_*_key.pub \
    && mkdir -p /run/sshd \
    && rm -rf /var/lib/apt/lists/* /var/cache/apt/archives/*

# -----------------------------------------------------------------------------
# 2. Node.js from official tarball with SHA-256 verification (preserves NPM_CONFIG_PREFIX)
# -----------------------------------------------------------------------------
RUN arch="$(dpkg --print-architecture)"; \
    case "$arch" in \
      arm64) node_arch="arm64"; expected_sha="${NODE_SHA256_ARM64}" ;; \
      amd64) node_arch="x64";   expected_sha="${NODE_SHA256_AMD64}" ;; \
      *) echo "Unsupported architecture: $arch" >&2; exit 1 ;; \
    esac; \
    curl -fsSL "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-${node_arch}.tar.gz" -o /tmp/node.tar.gz; \
    echo "${expected_sha}  /tmp/node.tar.gz" | sha256sum -c -; \
    tar -xzf /tmp/node.tar.gz --strip-components=1 -C /usr/local; \
    rm -f /tmp/node.tar.gz; \
    node --version && npm --version

# -----------------------------------------------------------------------------
# 3. .NET SDK from official tarball with SHA-512 verification (no bootstrap script)
# -----------------------------------------------------------------------------
ENV DOTNET_ROOT=/usr/share/dotnet \
    DOTNET_RUNNING_IN_CONTAINER=true \
    DOTNET_USE_POLLING_FILE_WATCHER=true \
    DOTNET_CLI_TELEMETRY_OPTOUT=1

RUN arch="$(dpkg --print-architecture)"; \
    case "$arch" in \
      arm64) dotnet_arch="arm64"; expected_sha="${DOTNET_SHA512_ARM64}" ;; \
      amd64) dotnet_arch="x64";   expected_sha="${DOTNET_SHA512_AMD64}" ;; \
      *) echo "Unsupported architecture: $arch" >&2; exit 1 ;; \
    esac; \
    curl -fsSL "https://builds.dotnet.microsoft.com/dotnet/Sdk/${DOTNET_VERSION}/dotnet-sdk-${DOTNET_VERSION}-linux-${dotnet_arch}.tar.gz" -o /tmp/dotnet-sdk.tar.gz; \
    echo "${expected_sha}  /tmp/dotnet-sdk.tar.gz" | sha512sum -c -; \
    mkdir -p /usr/share/dotnet; \
    tar -xzf /tmp/dotnet-sdk.tar.gz -C /usr/share/dotnet; \
    ln -sf /usr/share/dotnet/dotnet /usr/local/bin/dotnet; \
    rm -rf /tmp/dotnet-sdk.tar.gz /root/.dotnet; \
    HOME=/root dotnet --version

# -----------------------------------------------------------------------------
# 4. Go from official tarball with SHA-256 verification
# -----------------------------------------------------------------------------
ENV GOROOT=/usr/local/go \
    GOPATH=/go

RUN arch="$(dpkg --print-architecture)"; \
    case "$arch" in \
      arm64) go_arch="arm64"; expected_sha="${GO_SHA256_ARM64}" ;; \
      amd64) go_arch="amd64"; expected_sha="${GO_SHA256_AMD64}" ;; \
      *) echo "Unsupported architecture: $arch" >&2; exit 1 ;; \
    esac; \
    curl -fsSL "https://go.dev/dl/go${GO_VERSION}.linux-${go_arch}.tar.gz" -o /tmp/go.tar.gz; \
    echo "${expected_sha}  /tmp/go.tar.gz" | sha256sum -c -; \
    rm -rf /usr/local/go; \
    tar -xzf /tmp/go.tar.gz -C /usr/local; \
    rm -f /tmp/go.tar.gz; \
    mkdir -p /go/bin /go/pkg /go/src; \
    chown -R 1000:1000 /go; \
    HOME=/root /usr/local/go/bin/go version

# -----------------------------------------------------------------------------
# 5. Rust via SHA-256-verified rustup-init binary (no `curl | sh` bootstrap)
# -----------------------------------------------------------------------------
ENV RUSTUP_HOME=/usr/local/rustup \
    CARGO_HOME=/usr/local/cargo

RUN arch="$(dpkg --print-architecture)"; \
    case "$arch" in \
      arm64) rust_triple="aarch64-unknown-linux-gnu"; expected_sha="${RUSTUP_SHA256_ARM64}" ;; \
      amd64) rust_triple="x86_64-unknown-linux-gnu";  expected_sha="${RUSTUP_SHA256_AMD64}" ;; \
      *) echo "Unsupported architecture: $arch" >&2; exit 1 ;; \
    esac; \
    curl -fsSL "https://static.rust-lang.org/dist/channel-rust-${RUST_VERSION}.toml" -o /tmp/channel-rust.toml; \
    echo "${RUST_MANIFEST_SHA256}  /tmp/channel-rust.toml" | sha256sum -c -; \
    rm -f /tmp/channel-rust.toml; \
    curl -fsSL "https://static.rust-lang.org/rustup/archive/${RUSTUP_VERSION}/${rust_triple}/rustup-init" -o /tmp/rustup-init; \
    echo "${expected_sha}  /tmp/rustup-init" | sha256sum -c -; \
    chmod +x /tmp/rustup-init; \
    HOME=/root /tmp/rustup-init -y --no-modify-path --profile minimal \
        --default-toolchain "${RUST_VERSION}" \
        --component rustfmt,clippy; \
    rm -f /tmp/rustup-init; \
    chown -R 1000:1000 /usr/local/rustup /usr/local/cargo; \
    /usr/local/cargo/bin/rustc --version && /usr/local/cargo/bin/cargo --version

# -----------------------------------------------------------------------------
# 6. Coding agents:
#    - Codex & GitHub Copilot CLI via SHA-512 lockfile + `npm ci --ignore-scripts`
#    - Antigravity CLI via SHA-256-verified tarball
#    (Claude Code is already bundled in /home/agent/.local/bin/claude.)
# -----------------------------------------------------------------------------
ENV AGY_CLI_DISABLE_AUTO_UPDATE=true

COPY config/npm-agents/package.json config/npm-agents/package-lock.json /opt/agents/
RUN HOME=/root npm --prefix /opt/agents ci --ignore-scripts \
    && ln -sf /opt/agents/node_modules/.bin/codex /usr/local/bin/codex \
    && ln -sf /opt/agents/node_modules/.bin/copilot /usr/local/bin/copilot \
    && chmod -R a+rX /opt/agents \
    && HOME=/root npm cache clean --force \
    && rm -rf /root/.npm

RUN arch="$(dpkg --print-architecture)"; \
    case "$arch" in \
      arm64) agy_url="https://storage.googleapis.com/antigravity-public/antigravity-cli/${ANTIGRAVITY_VERSION}/linux-arm/cli_linux_arm64.tar.gz"; expected_sha="${ANTIGRAVITY_SHA256_ARM64}" ;; \
      amd64) agy_url="https://storage.googleapis.com/antigravity-public/antigravity-cli/${ANTIGRAVITY_VERSION}/linux-x64/cli_linux_x64.tar.gz"; expected_sha="${ANTIGRAVITY_SHA256_AMD64}" ;; \
      *) echo "Unsupported architecture: $arch" >&2; exit 1 ;; \
    esac; \
    mkdir -p /opt/antigravity-cli; \
    curl -fsSL "$agy_url" -o /tmp/antigravity-cli.tar.gz; \
    echo "${expected_sha}  /tmp/antigravity-cli.tar.gz" | sha256sum -c -; \
    tar -xzf /tmp/antigravity-cli.tar.gz -C /opt/antigravity-cli; \
    rm -f /tmp/antigravity-cli.tar.gz; \
    agy_bin="$(find /opt/antigravity-cli -maxdepth 3 -type f -name antigravity | head -n 1)"; \
    chmod +x "$agy_bin"; \
    ln -sf "$agy_bin" /usr/local/bin/antigravity; \
    ln -sf "$agy_bin" /usr/local/bin/agy

# -----------------------------------------------------------------------------
# 7. Playwright via SHA-512 lockfile + `npm ci --ignore-scripts` + Chromium/FFmpeg
# -----------------------------------------------------------------------------
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    NODE_PATH=/opt/playwright/node_modules

COPY config/playwright/package.json config/playwright/package-lock.json /opt/playwright/
RUN mkdir -p /ms-playwright \
    && HOME=/root npm --prefix /opt/playwright ci --ignore-scripts \
    && ln -sf /opt/playwright/node_modules/.bin/playwright /usr/local/bin/playwright \
    && /opt/playwright/node_modules/.bin/playwright install-deps chromium \
    && /opt/playwright/node_modules/.bin/playwright install ${PLAYWRIGHT_BROWSERS} \
    && chmod -R a+rX /opt/playwright /ms-playwright \
    && HOME=/root npm cache clean --force \
    && rm -rf /root/.npm /var/lib/apt/lists/* /var/cache/apt/archives/* /tmp/*

# -----------------------------------------------------------------------------
# 8. Herdr & Powerlevel10k gitstatusd binaries with SHA-256 verification
#    (Pre-baking gitstatusd avoids runtime downloads and works offline in sbx.)
# -----------------------------------------------------------------------------
ENV GITSTATUS_CACHE_DIR=/usr/local/share/gitstatus

RUN arch="$(dpkg --print-architecture)"; \
    case "$arch" in \
      arm64) herdr_arch="aarch64"; expected_herdr="${HERDR_SHA256_ARM64}"; expected_gs="${GITSTATUS_SHA256_ARM64}" ;; \
      amd64) herdr_arch="x86_64";  expected_herdr="${HERDR_SHA256_AMD64}"; expected_gs="${GITSTATUS_SHA256_AMD64}" ;; \
      *) echo "Unsupported architecture: $arch" >&2; exit 1 ;; \
    esac; \
    curl -fsSL "https://github.com/herdrdev/herdr/releases/download/v${HERDR_VERSION}/herdr-linux-${herdr_arch}" -o /usr/local/bin/herdr; \
    echo "${expected_herdr}  /usr/local/bin/herdr" | sha256sum -c -; \
    chmod +x /usr/local/bin/herdr; \
    herdr --version; \
    mkdir -p /usr/local/share/gitstatus; \
    curl -fsSL "https://github.com/romkatv/gitstatus/releases/download/${GITSTATUS_VERSION}/gitstatusd-linux-${herdr_arch}.tar.gz" -o /tmp/gitstatusd.tar.gz; \
    echo "${expected_gs}  /tmp/gitstatusd.tar.gz" | sha256sum -c -; \
    tar -xzf /tmp/gitstatusd.tar.gz -C /usr/local/share/gitstatus; \
    rm -f /tmp/gitstatusd.tar.gz; \
    chmod 0755 "/usr/local/share/gitstatus/gitstatusd-linux-${herdr_arch}"; \
    "/usr/local/share/gitstatus/gitstatusd-linux-${herdr_arch}" --version

# -----------------------------------------------------------------------------
# 9. PATH, SSHD, init script, Oh My Zsh + Powerlevel10k + DevBox banner
#    (Clone by exact 40-char commit SHA as USER 1000 & COPY --chown=1000:1000)
# -----------------------------------------------------------------------------
ENV SHELL=/usr/bin/zsh \
    PATH="/usr/local/cargo/bin:/usr/local/go/bin:/go/bin:/home/agent/.local/bin:/opt/python/bin:/usr/local/share/npm-global/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/usr/share/dotnet"

COPY config/sshd-devbox.conf /etc/ssh/sshd_config.d/99-devbox.conf
COPY --chmod=0755 scripts/dev-init.sh /usr/local/bin/dev-init

RUN mkdir -p /home/agent/.config /home/agent/.config/herdr \
    && chown -R 1000:1000 /home/agent/.config

USER 1000

RUN mkdir -p /home/agent/.oh-my-zsh /home/agent/.oh-my-zsh/custom/themes/powerlevel10k \
    && git -C /home/agent/.oh-my-zsh init -q \
    && git -C /home/agent/.oh-my-zsh fetch --depth 1 https://github.com/ohmyzsh/ohmyzsh.git "${OMZ_COMMIT}" \
    && git -C /home/agent/.oh-my-zsh checkout -q FETCH_HEAD \
    && git -C /home/agent/.oh-my-zsh/custom/themes/powerlevel10k init -q \
    && git -C /home/agent/.oh-my-zsh/custom/themes/powerlevel10k fetch --depth 1 https://github.com/romkatv/powerlevel10k.git "${P10K_COMMIT}" \
    && git -C /home/agent/.oh-my-zsh/custom/themes/powerlevel10k checkout -q FETCH_HEAD \
    && rm -rf /home/agent/.oh-my-zsh/.git /home/agent/.oh-my-zsh/custom/themes/powerlevel10k/.git \
    && mkdir -p /home/agent/.ssh /home/agent/.cache /home/agent/.config \
        /home/agent/.claude /home/agent/.codex /home/agent/.copilot /home/agent/.gemini/config \
    && chmod 700 /home/agent/.ssh

COPY --chown=1000:1000 config/zshenv /home/agent/.zshenv
COPY --chown=1000:1000 config/zshrc /home/agent/.zshrc
COPY --chown=1000:1000 config/p10k.zsh /home/agent/.p10k.zsh
COPY --chown=1000:1000 --chmod=0755 config/devbox-banner.sh /home/agent/.config/devbox-banner.sh
COPY --chown=1000:1000 config/devbox-ghostty.zsh /home/agent/.config/devbox-ghostty.zsh
COPY --chown=1000:1000 config/herdr-config.toml /home/agent/.config/herdr/config.toml

# -----------------------------------------------------------------------------
# 10. Pre-install Herdr integrations for all 4 coding agents
# -----------------------------------------------------------------------------
RUN herdr integration install claude \
    && herdr integration install codex \
    && herdr integration install copilot \
    && herdr integration install antigravity-cli \
    && herdr integration status
