#!/usr/bin/env node
/**
 * Updates pinned toolchain/binary versions and dual-arch SHA-256/SHA-512 checksums
 * in `Dockerfile`, strictly honoring a release age cooldown (default: 3 days).
 *
 * Covers the custom `ARG` pins that Dependabot cannot update automatically:
 *   - Node.js 24.x LTS (`nodejs.org/dist/index.json` + `SHASUMS256.txt`)
 *   - .NET SDK 10.0 (`builds.dotnet.microsoft.com` official SHA-512 metadata)
 *   - Go (`go.dev/dl/?mode=json` + official SHA-256 + tarball Last-Modified)
 *   - Rust (`channel-rust-stable.toml` + manifest SHA-256)
 *   - Rustup (`release-stable.toml` + official `.sha256` files)
 *   - Antigravity CLI (Homebrew cask metadata + GCS Linux ARM64/AMD64 tarballs)
 *   - Herdr (GitHub Releases + Linux aarch64/x86_64 binaries)
 *   - Oh My Zsh & Powerlevel10k (pinned 40-char commit SHAs)
 *   - gitstatusd (version & checksums derived from Powerlevel10k `gitstatus/install.info`)
 *
 * Usage:
 *   node scripts/update-dockerfile-deps.ts [--cooldown-days 3] [--check] [--open-pr]
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

interface UpdateRecord {
  component: string;
  from: string;
  to: string;
  publishedAt: string;
}

interface NodeRelease {
  version: string;
  date: string;
}

interface DotnetReleaseFile {
  name: string;
  rid: string;
  hash: string;
}

interface DotnetRelease {
  "release-date": string;
  sdk?: {
    version: string;
    files?: DotnetReleaseFile[];
  };
}

interface DotnetIndex {
  releases?: DotnetRelease[];
}

interface GoFile {
  filename: string;
  os: string;
  arch: string;
  kind: string;
  sha256: string;
}

interface GoRelease {
  version: string;
  stable: boolean;
  files: GoFile[];
}

interface GitHubRelease {
  tag_name: string;
  draft: boolean;
  prerelease: boolean;
  published_at: string;
}

interface GitHubCommit {
  sha: string;
  commit?: {
    committer?: { date?: string };
  };
}

interface BrewCaskInfo {
  version?: string;
}

interface GitHubRefResponse {
  object?: { sha?: string };
}

interface GitHubPrItem {
  number: number;
  html_url: string;
}

interface GraphQlCommitResponse {
  data?: {
    createCommitOnBranch?: {
      commit?: {
        oid?: string;
        signature?: { isValid?: boolean };
      };
    };
  };
  errors?: Array<{ message: string }>;
}

const API_BASE = "https://api.github.com";
const USER_AGENT = "dev-box-deps-updater";

function ghHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  return {
    "User-Agent": USER_AGENT,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...extra,
  };
}

async function fetchJson<T>(url: string, headers: Record<string, string> = {}): Promise<T> {
  const res = await fetch(url, {
    headers: { "User-Agent": USER_AGENT, ...headers },
  });
  if (!res.ok) {
    throw new Error(`GET ${url} failed (${res.status})`);
  }
  return JSON.parse(await res.text()) as T;
}

async function fetchText(url: string, headers: Record<string, string> = {}): Promise<string> {
  const res = await fetch(url, {
    headers: { "User-Agent": USER_AGENT, ...headers },
  });
  if (!res.ok) {
    throw new Error(`GET ${url} failed (${res.status})`);
  }
  return res.text();
}

async function fetchLastModified(url: string): Promise<number | null> {
  const res = await fetch(url, {
    method: "HEAD",
    headers: { "User-Agent": USER_AGENT },
  });
  if (!res.ok) return null;
  const lm = res.headers.get("last-modified");
  if (!lm) return null;
  const ms = Date.parse(lm);
  return Number.isNaN(ms) ? null : ms;
}

async function sha256OfUrl(url: string): Promise<string> {
  const res = await fetch(url, {
    headers: { "User-Agent": USER_AGENT },
  });
  if (!res.ok) {
    throw new Error(`Download failed (${res.status}): ${url}`);
  }
  const buf = new Uint8Array(await res.arrayBuffer());
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function compareSemver(a: string, b: string): number {
  const clean = (v: string): number[] =>
    v
      .replace(/^v/, "")
      .split("-")[0]
      .split(".")
      .map((n) => Number.parseInt(n, 10) || 0);
  const pa = clean(a);
  const pb = clean(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return a === b ? 0 : a > b ? 1 : -1;
}

function getArg(content: string, name: string): string {
  const m = content.match(new RegExp(`^ARG ${name}=([^\\s#]+)`, "m"));
  if (!m) {
    throw new Error(`ARG ${name} not found in Dockerfile`);
  }
  return m[1];
}

function setArg(content: string, name: string, value: string): string {
  const re = new RegExp(`^(ARG ${name}=)([^\\s#]+)`, "m");
  if (!re.test(content)) {
    throw new Error(`ARG ${name} not found in Dockerfile`);
  }
  return content.replace(re, `$1${value}`);
}

async function updateNode(
  content: string,
  cutoffMs: number,
  updates: UpdateRecord[],
): Promise<string> {
  const current = getArg(content, "NODE_VERSION");
  const majorPrefix = `v${current.split(".")[0]}.`;
  const index = await fetchJson<NodeRelease[]>("https://nodejs.org/dist/index.json");
  const eligible = index.find(
    (r) =>
      r.version.startsWith(majorPrefix) &&
      Date.parse(`${r.date}T23:59:59Z`) <= cutoffMs,
  );
  if (!eligible) return content;

  const candidate = eligible.version.replace(/^v/, "");
  if (compareSemver(candidate, current) <= 0) return content;

  const sums = await fetchText(`https://nodejs.org/dist/v${candidate}/SHASUMS256.txt`);
  const armTarget = `node-v${candidate}-linux-arm64.tar.gz`;
  const amdTarget = `node-v${candidate}-linux-x64.tar.gz`;
  let arm64: string | undefined;
  let amd64: string | undefined;
  for (const line of sums.split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/);
    if (parts.length !== 2 || !/^[0-9a-f]{64}$/.test(parts[0])) continue;
    if (parts[1] === armTarget) arm64 = parts[0];
    if (parts[1] === amdTarget) amd64 = parts[0];
  }
  if (!arm64 || !amd64) {
    throw new Error(`Missing Node.js ${candidate} checksums in SHASUMS256.txt`);
  }

  let next = setArg(content, "NODE_VERSION", candidate);
  next = setArg(next, "NODE_SHA256_ARM64", arm64);
  next = setArg(next, "NODE_SHA256_AMD64", amd64);
  updates.push({
    component: "Node.js",
    from: current,
    to: candidate,
    publishedAt: eligible.date,
  });
  return next;
}

async function updateDotnet(
  content: string,
  cutoffMs: number,
  updates: UpdateRecord[],
): Promise<string> {
  const current = getArg(content, "DOTNET_VERSION");
  const channel = current.split(".").slice(0, 2).join(".");
  const index = await fetchJson<DotnetIndex>(
    `https://builds.dotnet.microsoft.com/dotnet/release-metadata/${channel}/releases.json`,
  );
  const eligible = (index.releases ?? []).find(
    (r) =>
      Boolean(r.sdk?.version) &&
      Date.parse(`${r["release-date"]}T23:59:59Z`) <= cutoffMs,
  );
  if (!eligible?.sdk) return content;

  const candidate = eligible.sdk.version;
  if (compareSemver(candidate, current) <= 0) return content;

  const files = eligible.sdk.files ?? [];
  const arm64 = files.find(
    (f) => f.rid === "linux-arm64" && f.name.endsWith(".tar.gz"),
  )?.hash?.toLowerCase();
  const amd64 = files.find(
    (f) => f.rid === "linux-x64" && f.name.endsWith(".tar.gz"),
  )?.hash?.toLowerCase();
  if (!arm64 || !amd64 || !/^[0-9a-f]{128}$/.test(arm64) || !/^[0-9a-f]{128}$/.test(amd64)) {
    throw new Error(`Missing .NET SDK ${candidate} SHA-512 hashes in releases.json`);
  }

  let next = setArg(content, "DOTNET_VERSION", candidate);
  next = setArg(next, "DOTNET_SHA512_ARM64", arm64);
  next = setArg(next, "DOTNET_SHA512_AMD64", amd64);
  updates.push({
    component: ".NET SDK",
    from: current,
    to: candidate,
    publishedAt: eligible["release-date"],
  });
  return next;
}

async function updateGo(
  content: string,
  cutoffMs: number,
  updates: UpdateRecord[],
): Promise<string> {
  const current = getArg(content, "GO_VERSION");
  const releases = await fetchJson<GoRelease[]>("https://go.dev/dl/?mode=json&include=all");
  const stable = releases.filter((r) => r.stable && r.version.startsWith("go"));

  for (const rel of stable) {
    const candidate = rel.version.replace(/^go/, "");
    if (compareSemver(candidate, current) <= 0) break;

    const armFile = rel.files.find(
      (f) => f.os === "linux" && f.arch === "arm64" && f.kind === "archive",
    );
    const amdFile = rel.files.find(
      (f) => f.os === "linux" && f.arch === "amd64" && f.kind === "archive",
    );
    if (!armFile || !amdFile) continue;

    const lm = await fetchLastModified(`https://go.dev/dl/${armFile.filename}`);
    if (lm === null || lm > cutoffMs) continue;

    let next = setArg(content, "GO_VERSION", candidate);
    next = setArg(next, "GO_SHA256_ARM64", armFile.sha256.toLowerCase());
    next = setArg(next, "GO_SHA256_AMD64", amdFile.sha256.toLowerCase());
    updates.push({
      component: "Go",
      from: current,
      to: candidate,
      publishedAt: new Date(lm).toISOString().slice(0, 10),
    });
    return next;
  }
  return content;
}

async function updateRust(
  content: string,
  cutoffMs: number,
  updates: UpdateRecord[],
): Promise<string> {
  const current = getArg(content, "RUST_VERSION");
  const stableToml = await fetchText("https://static.rust-lang.org/dist/channel-rust-stable.toml");
  const candidate = stableToml.match(
    /\[pkg\.rustc\][\s\S]*?version\s*=\s*"([0-9]+\.[0-9]+\.[0-9]+)/,
  )?.[1];
  if (!candidate || compareSemver(candidate, current) <= 0) return content;

  const manifestUrl = `https://static.rust-lang.org/dist/channel-rust-${candidate}.toml`;
  const lm = await fetchLastModified(manifestUrl);
  if (lm === null || lm > cutoffMs) return content;

  const manifestSha = await sha256OfUrl(manifestUrl);
  let next = setArg(content, "RUST_VERSION", candidate);
  next = setArg(next, "RUST_MANIFEST_SHA256", manifestSha);
  updates.push({
    component: "Rust",
    from: current,
    to: candidate,
    publishedAt: new Date(lm).toISOString().slice(0, 10),
  });
  return next;
}

async function updateRustup(
  content: string,
  cutoffMs: number,
  updates: UpdateRecord[],
): Promise<string> {
  const current = getArg(content, "RUSTUP_VERSION");
  const stableToml = await fetchText("https://static.rust-lang.org/rustup/release-stable.toml");
  const candidate = stableToml.match(/version\s*=\s*['"]([0-9]+\.[0-9]+\.[0-9]+)['"]/)?.[1];
  if (!candidate || compareSemver(candidate, current) <= 0) return content;

  const armUrl = `https://static.rust-lang.org/rustup/archive/${candidate}/aarch64-unknown-linux-gnu/rustup-init`;
  const amdUrl = `https://static.rust-lang.org/rustup/archive/${candidate}/x86_64-unknown-linux-gnu/rustup-init`;
  const lm = await fetchLastModified(armUrl);
  if (lm === null || lm > cutoffMs) return content;

  const armSha = (await fetchText(`${armUrl}.sha256`)).trim().split(/\s+/)[0];
  const amdSha = (await fetchText(`${amdUrl}.sha256`)).trim().split(/\s+/)[0];
  if (!/^[0-9a-f]{64}$/.test(armSha) || !/^[0-9a-f]{64}$/.test(amdSha)) {
    throw new Error(`Invalid rustup-init ${candidate} .sha256 files`);
  }

  let next = setArg(content, "RUSTUP_VERSION", candidate);
  next = setArg(next, "RUSTUP_SHA256_ARM64", armSha);
  next = setArg(next, "RUSTUP_SHA256_AMD64", amdSha);
  updates.push({
    component: "rustup-init",
    from: current,
    to: candidate,
    publishedAt: new Date(lm).toISOString().slice(0, 10),
  });
  return next;
}

async function updateAntigravity(
  content: string,
  cutoffMs: number,
  updates: UpdateRecord[],
): Promise<string> {
  const current = getArg(content, "ANTIGRAVITY_VERSION");
  const cask = await fetchJson<BrewCaskInfo>(
    "https://formulae.brew.sh/api/cask/antigravity-cli.json",
  );
  if (!cask.version) return content;

  const candidate = cask.version.replace(",", "-");
  if (candidate === current || compareSemver(candidate, current) < 0) return content;

  const armUrl = `https://storage.googleapis.com/antigravity-public/antigravity-cli/${candidate}/linux-arm/cli_linux_arm64.tar.gz`;
  const amdUrl = `https://storage.googleapis.com/antigravity-public/antigravity-cli/${candidate}/linux-x64/cli_linux_x64.tar.gz`;
  const armLm = await fetchLastModified(armUrl);
  const amdLm = await fetchLastModified(amdUrl);
  if (armLm === null || amdLm === null || armLm > cutoffMs || amdLm > cutoffMs) {
    return content;
  }

  const [armSha, amdSha] = await Promise.all([sha256OfUrl(armUrl), sha256OfUrl(amdUrl)]);
  let next = setArg(content, "ANTIGRAVITY_VERSION", candidate);
  next = setArg(next, "ANTIGRAVITY_SHA256_ARM64", armSha);
  next = setArg(next, "ANTIGRAVITY_SHA256_AMD64", amdSha);
  updates.push({
    component: "Antigravity CLI",
    from: current,
    to: candidate,
    publishedAt: new Date(Math.max(armLm, amdLm)).toISOString().slice(0, 10),
  });
  return next;
}

async function updateHerdr(
  content: string,
  cutoffMs: number,
  updates: UpdateRecord[],
): Promise<string> {
  const current = getArg(content, "HERDR_VERSION");
  const releases = await fetchJson<GitHubRelease[]>(
    `${API_BASE}/repos/herdrdev/herdr/releases?per_page=10`,
    ghHeaders(),
  );
  const eligible = releases.find(
    (r) => !r.draft && !r.prerelease && Date.parse(r.published_at) <= cutoffMs,
  );
  if (!eligible) return content;

  const candidate = eligible.tag_name.replace(/^v/, "");
  if (compareSemver(candidate, current) <= 0) return content;

  const armUrl = `https://github.com/herdrdev/herdr/releases/download/v${candidate}/herdr-linux-aarch64`;
  const amdUrl = `https://github.com/herdrdev/herdr/releases/download/v${candidate}/herdr-linux-x86_64`;
  const [armSha, amdSha] = await Promise.all([sha256OfUrl(armUrl), sha256OfUrl(amdUrl)]);

  let next = setArg(content, "HERDR_VERSION", candidate);
  next = setArg(next, "HERDR_SHA256_ARM64", armSha);
  next = setArg(next, "HERDR_SHA256_AMD64", amdSha);
  updates.push({
    component: "Herdr",
    from: current,
    to: candidate,
    publishedAt: eligible.published_at.slice(0, 10),
  });
  return next;
}

async function updateGitPin(
  content: string,
  repo: string,
  branch: string,
  argName: string,
  component: string,
  cutoffIso: string,
  updates: UpdateRecord[],
): Promise<string> {
  const current = getArg(content, argName);
  const commits = await fetchJson<GitHubCommit[]>(
    `${API_BASE}/repos/${repo}/commits?sha=${encodeURIComponent(branch)}&until=${encodeURIComponent(cutoffIso)}&per_page=1`,
    ghHeaders(),
  );
  const candidate = commits[0]?.sha;
  if (!candidate || candidate === current || !/^[0-9a-f]{40}$/.test(candidate)) {
    return content;
  }

  updates.push({
    component,
    from: current.slice(0, 10),
    to: candidate.slice(0, 10),
    publishedAt: (commits[0]?.commit?.committer?.date ?? "").slice(0, 10),
  });
  return setArg(content, argName, candidate);
}

async function syncGitstatusWithP10k(
  content: string,
  updates: UpdateRecord[],
): Promise<string> {
  const p10kCommit = getArg(content, "P10K_COMMIT");
  const currentVer = getArg(content, "GITSTATUS_VERSION");
  const currentArm = getArg(content, "GITSTATUS_SHA256_ARM64");
  const currentAmd = getArg(content, "GITSTATUS_SHA256_AMD64");

  const installInfo = await fetchText(
    `https://raw.githubusercontent.com/romkatv/powerlevel10k/${p10kCommit}/gitstatus/install.info`,
  );
  const armMatch = installInfo.match(
    /uname_s_glob="linux";\s*uname_m_glob="aarch64";[^;\n]*;\s*version="([^"]+)";\s*sha256="([0-9a-f]{64})"/,
  );
  const amdMatch = installInfo.match(
    /uname_s_glob="linux";\s*uname_m_glob="x86_64";[^;\n]*;\s*version="([^"]+)";\s*sha256="([0-9a-f]{64})"/,
  );
  if (!armMatch || !amdMatch || armMatch[1] !== amdMatch[1]) {
    return content;
  }

  const [, ver, armSha] = armMatch;
  const amdSha = amdMatch[2];
  if (ver === currentVer && armSha === currentArm && amdSha === currentAmd) {
    return content;
  }

  let next = setArg(content, "GITSTATUS_VERSION", ver);
  next = setArg(next, "GITSTATUS_SHA256_ARM64", armSha);
  next = setArg(next, "GITSTATUS_SHA256_AMD64", amdSha);
  updates.push({
    component: "gitstatusd",
    from: currentVer,
    to: ver,
    publishedAt: "p10k-sync",
  });
  return next;
}

async function ghApiJson<T>(
  method: string,
  urlPath: string,
  token: string,
  body?: unknown,
  allowStatus: number[] = [],
): Promise<{ status: number; data: T }> {
  const res = await fetch(`${API_BASE}${urlPath}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": USER_AGENT,
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  const data = (text ? JSON.parse(text) : {}) as T;
  if (!res.ok && !allowStatus.includes(res.status)) {
    throw new Error(`GitHub API ${method} ${urlPath} failed (${res.status}): ${text}`);
  }
  return { status: res.status, data };
}

async function openSignedPr(
  dockerfileContent: string,
  updates: UpdateRecord[],
  cooldownDays: number,
): Promise<void> {
  const token = process.env.GH_TOKEN;
  const repo = process.env.GITHUB_REPOSITORY;
  if (!token || !repo || !repo.includes("/")) {
    throw new Error("GH_TOKEN and GITHUB_REPOSITORY must be set when using --open-pr.");
  }
  const [owner] = repo.split("/");
  const branch = "chore/update-dockerfile-deps";

  const { data: mainRef } = await ghApiJson<GitHubRefResponse>(
    "GET",
    `/repos/${repo}/git/ref/heads/main`,
    token,
  );
  const baseSha = mainRef.object?.sha;
  if (!baseSha) {
    throw new Error("Could not resolve HEAD SHA of main.");
  }

  const createRef = await ghApiJson<unknown>(
    "POST",
    `/repos/${repo}/git/refs`,
    token,
    { ref: `refs/heads/${branch}`, sha: baseSha },
    [422],
  );
  if (createRef.status === 422) {
    await ghApiJson<unknown>(
      "PATCH",
      `/repos/${repo}/git/refs/heads/${branch}`,
      token,
      { sha: baseSha, force: true },
    );
  }

  const summaryTable = [
    "| Component | From | To | Release Date |",
    "|---|---|---|---|",
    ...updates.map((u) => `| ${u.component} | \`${u.from}\` | \`${u.to}\` | ${u.publishedAt} |`),
  ].join("\n");

  const { data: gqlRes } = await ghApiJson<GraphQlCommitResponse>(
    "POST",
    "/graphql",
    token,
    {
      query: `
        mutation($input: CreateCommitOnBranchInput!) {
          createCommitOnBranch(input: $input) {
            commit {
              oid
              signature {
                isValid
              }
            }
          }
        }
      `,
      variables: {
        input: {
          branch: {
            repositoryNameWithOwner: repo,
            branchName: branch,
          },
          expectedHeadOid: baseSha,
          message: {
            headline: "fix(deps): update pinned Dockerfile toolchains and binaries",
            body: `Updated pinned Dockerfile dependencies (cooldown: ${cooldownDays} days):\n\n${updates
              .map((u) => `- ${u.component}: ${u.from} -> ${u.to} (${u.publishedAt})`)
              .join("\n")}`,
          },
          fileChanges: {
            additions: [
              {
                path: "Dockerfile",
                contents: Buffer.from(dockerfileContent, "utf8").toString("base64"),
              },
            ],
          },
        },
      },
    },
  );

  if (gqlRes.errors && gqlRes.errors.length > 0) {
    throw new Error(`GraphQL createCommitOnBranch failed: ${JSON.stringify(gqlRes.errors)}`);
  }

  const commit = gqlRes.data?.createCommitOnBranch?.commit;
  console.log(
    `Created signed commit ${commit?.oid ?? "unknown"} on ${branch} (verified=${String(commit?.signature?.isValid)})`,
  );

  const prBody = [
    `Automated update of pinned \`Dockerfile\` toolchains, binaries, and SHA-256/SHA-512 checksums (strictly honoring a **${cooldownDays}-day** release cooldown).`,
    "",
    summaryTable,
  ].join("\n");

  const { data: existingPrs } = await ghApiJson<GitHubPrItem[]>(
    "GET",
    `/repos/${repo}/pulls?state=open&head=${encodeURIComponent(`${owner}:${branch}`)}`,
    token,
  );

  if (existingPrs.length > 0) {
    const pr = existingPrs[0];
    await ghApiJson<unknown>("PATCH", `/repos/${repo}/pulls/${pr.number}`, token, {
      body: prBody,
    });
    console.log(`Updated existing pull request: ${pr.html_url}`);
  } else {
    const { data: created } = await ghApiJson<GitHubPrItem>(
      "POST",
      `/repos/${repo}/pulls`,
      token,
      {
        title: "Update pinned Dockerfile toolchains and binaries",
        head: branch,
        base: "main",
        body: prBody,
      },
    );
    console.log(`Opened pull request: ${created.html_url}`);
  }
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  let cooldownDays = Number.parseInt(process.env.COOLDOWN_DAYS ?? "3", 10);
  let checkOnly = false;
  let openPr = false;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--cooldown-days" && args[i + 1]) {
      cooldownDays = Number.parseInt(args[++i], 10);
    } else if (args[i] === "--check") {
      checkOnly = true;
    } else if (args[i] === "--open-pr") {
      openPr = true;
    } else {
      console.error(`Unknown argument: ${args[i]}`);
      console.error("Usage: update-dockerfile-deps.ts [--cooldown-days 3] [--check] [--open-pr]");
      return 2;
    }
  }

  if (Number.isNaN(cooldownDays) || cooldownDays < 0) {
    console.error(`Invalid --cooldown-days value: ${cooldownDays}`);
    return 2;
  }

  const cutoffMs = Date.now() - cooldownDays * 24 * 60 * 60 * 1000;
  const cutoffIso = new Date(cutoffMs).toISOString();
  console.log(`Checking Dockerfile pins (cooldown: ${cooldownDays}d, cutoff: ${cutoffIso})...`);

  const dockerfilePath = path.resolve("Dockerfile");
  const original = fs.readFileSync(dockerfilePath, "utf8");
  const updates: UpdateRecord[] = [];

  let updated = original;
  updated = await updateNode(updated, cutoffMs, updates);
  updated = await updateDotnet(updated, cutoffMs, updates);
  updated = await updateGo(updated, cutoffMs, updates);
  updated = await updateRust(updated, cutoffMs, updates);
  updated = await updateRustup(updated, cutoffMs, updates);
  updated = await updateAntigravity(updated, cutoffMs, updates);
  updated = await updateHerdr(updated, cutoffMs, updates);
  updated = await updateGitPin(
    updated,
    "ohmyzsh/ohmyzsh",
    "master",
    "OMZ_COMMIT",
    "Oh My Zsh",
    cutoffIso,
    updates,
  );
  updated = await updateGitPin(
    updated,
    "romkatv/powerlevel10k",
    "master",
    "P10K_COMMIT",
    "Powerlevel10k",
    cutoffIso,
    updates,
  );
  updated = await syncGitstatusWithP10k(updated, updates);

  if (updates.length === 0 || updated === original) {
    console.log("All pinned Dockerfile toolchains and binaries are up to date.");
    return 0;
  }

  console.log("\nEligible updates:");
  for (const u of updates) {
    console.log(`  - ${u.component}: ${u.from} -> ${u.to} (${u.publishedAt})`);
  }

  if (checkOnly) {
    console.log("\n(--check mode: Dockerfile not modified)");
    return 0;
  }

  if (openPr) {
    await openSignedPr(updated, updates, cooldownDays);
  } else {
    fs.writeFileSync(dockerfilePath, updated, "utf8");
    console.log(`\nUpdated ${dockerfilePath} (${updates.length} component(s)).`);
  }
  return 0;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
