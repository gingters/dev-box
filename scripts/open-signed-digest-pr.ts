#!/usr/bin/env node
/**
 * Updates published GHCR image digest references (`README.md`, `.env.pi.example`,
 * `docker-compose.pi.yml`) fetched directly from current `main` (`baseSha`) so newer
 * edits on `main` can never be overwritten, and creates a GitHub-signed commit via
 * GraphQL `createCommitOnBranch` (directly on `main` when the GitHub App is a bypass
 * actor, or via a signed PR with auto-merge fallback).
 *
 * Usage:
 *   GH_TOKEN=... GITHUB_REPOSITORY=owner/repo node scripts/open-signed-digest-pr.ts <tag> <sha256:digest>
 */

interface FileAddition {
  path: string;
  contents: string;
}

interface GitHubRefResponse {
  object?: { sha?: string };
}

interface GitHubContentResponse {
  content?: string;
  encoding?: string;
}

interface GitHubPrItem {
  number: number;
  node_id: string;
  html_url: string;
  auto_merge?: unknown;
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

interface GraphQlAutoMergeResponse {
  errors?: Array<{ message: string }>;
}

const API_BASE = "https://api.github.com";

const TARGET_FILES = [
  "README.md",
  ".env.pi.example",
  "docker-compose.pi.yml",
];

const DIGEST_PATTERN =
  /ghcr\.io\/gingters\/dev-box:(?:latest|v[0-9]+\.[0-9]+\.[0-9]+(?:@sha256:(?:[0-9a-f]{64}|<manifest-digest>))?)/g;

async function ghJson<T>(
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
      "User-Agent": "dev-box-release-bot",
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

async function main(): Promise<number> {
  const [tag, digest] = process.argv.slice(2);
  if (!tag || !digest) {
    console.error("Usage: open-signed-digest-pr.ts <tag> <sha256:digest>");
    return 2;
  }
  if (!/^v[0-9]+\.[0-9]+\.[0-9]+$/.test(tag)) {
    console.error(`Error: tag must match vX.Y.Z (got: ${tag})`);
    return 1;
  }
  if (!/^sha256:[0-9a-f]{64}$/.test(digest)) {
    console.error(`Error: digest must match sha256:<64-hex> (got: ${digest})`);
    return 1;
  }

  const token = process.env.GH_TOKEN;
  const repo = process.env.GITHUB_REPOSITORY;
  if (!token || !repo || !repo.includes("/")) {
    console.error("Error: GH_TOKEN and GITHUB_REPOSITORY (owner/repo) must be set.");
    return 1;
  }
  const [owner] = repo.split("/");
  const pinnedRef = `ghcr.io/gingters/dev-box:${tag}@${digest}`;
  const isGh = process.env.GITHUB_ACTIONS === "true";
  const warnPrefix = isGh ? "::warning::" : "WARN: ";

  // Resolve current HEAD of `main` first, then read target files at that exact `baseSha`
  // so edits merged to `main` during the build are never overwritten.
  const { data: mainRef } = await ghJson<GitHubRefResponse>(
    "GET",
    `/repos/${repo}/git/ref/heads/main`,
    token,
  );
  const baseSha = mainRef.object?.sha;
  if (!baseSha) {
    throw new Error("Could not resolve HEAD SHA of main.");
  }

  const additions: FileAddition[] = [];
  for (const rel of TARGET_FILES) {
    const encodedPath = rel.split("/").map(encodeURIComponent).join("/");
    const { data: fileObj } = await ghJson<GitHubContentResponse>(
      "GET",
      `/repos/${repo}/contents/${encodedPath}?ref=${encodeURIComponent(baseSha)}`,
      token,
    );
    if (!fileObj.content || fileObj.encoding !== "base64") {
      throw new Error(`Could not fetch base64 content for ${rel} at ${baseSha}.`);
    }
    const original = Buffer.from(fileObj.content.replace(/\s+/g, ""), "base64").toString("utf8");
    const updated = original.replace(DIGEST_PATTERN, pinnedRef);
    if (updated !== original) {
      additions.push({
        path: rel,
        contents: Buffer.from(updated, "utf8").toString("base64"),
      });
    }
  }

  if (additions.length === 0) {
    console.log("No digest updates needed at current main HEAD.");
    return 0;
  }

  const commitMutation = `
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
  `;

  // 1. Try committing the GitHub-signed digest pin directly onto `main`
  //    (succeeds immediately when the GitHub App is listed as a bypass actor on `main`).
  const { data: directRes } = await ghJson<GraphQlCommitResponse>(
    "POST",
    "/graphql",
    token,
    {
      query: commitMutation,
      variables: {
        input: {
          branch: {
            repositoryNameWithOwner: repo,
            branchName: "main",
          },
          expectedHeadOid: baseSha,
          message: {
            headline: `chore(docs): pin published image digest for ${tag}`,
          },
          fileChanges: { additions },
        },
      },
    },
  );

  if (!directRes.errors || directRes.errors.length === 0) {
    const commit = directRes.data?.createCommitOnBranch?.commit;
    console.log(
      `Committed signed digest pin directly to main: ${commit?.oid ?? "unknown"} (verified=${String(commit?.signature?.isValid)})`,
    );
    return 0;
  }

  console.log(
    `Direct commit to main blocked by branch ruleset (${directRes.errors[0].message}); falling back to signed PR with auto-merge.`,
  );

  // 2. Fallback: create/update branch at `baseSha`, push GitHub-signed commit, open PR, and enable Auto-Merge.
  const branch = `chore/pin-digest-${tag}`;

  const createRef = await ghJson<unknown>(
    "POST",
    `/repos/${repo}/git/refs`,
    token,
    { ref: `refs/heads/${branch}`, sha: baseSha },
    [422],
  );
  if (createRef.status === 422) {
    await ghJson<unknown>(
      "PATCH",
      `/repos/${repo}/git/refs/heads/${branch}`,
      token,
      { sha: baseSha, force: true },
    );
  }

  const { data: gqlRes } = await ghJson<GraphQlCommitResponse>(
    "POST",
    "/graphql",
    token,
    {
      query: commitMutation,
      variables: {
        input: {
          branch: {
            repositoryNameWithOwner: repo,
            branchName: branch,
          },
          expectedHeadOid: baseSha,
          message: {
            headline: `chore(docs): pin published image digest for ${tag}`,
          },
          fileChanges: { additions },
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

  const { data: existingPrs } = await ghJson<GitHubPrItem[]>(
    "GET",
    `/repos/${repo}/pulls?state=open&head=${encodeURIComponent(`${owner}:${branch}`)}`,
    token,
  );

  let pr: GitHubPrItem;
  if (existingPrs.length > 0) {
    pr = existingPrs[0];
    console.log(`Pull request already open: ${pr.html_url}`);
  } else {
    const { data: createdPr } = await ghJson<GitHubPrItem>(
      "POST",
      `/repos/${repo}/pulls`,
      token,
      {
        title: `Pin published image digest for ${tag}`,
        head: branch,
        base: "main",
        body: `Updates \`README.md\`, \`.env.pi.example\`, and \`docker-compose.pi.yml\` to the immutable multi-arch manifest digest published for \`${tag}\`: \`${digest}\`.`,
      },
    );
    pr = createdPr;
    console.log(`Opened pull request: ${pr.html_url}`);
  }

  if (pr.auto_merge) {
    console.log(`Auto-merge already enabled on PR #${pr.number}.`);
    return 0;
  }

  if (pr.node_id) {
    const { data: amRes } = await ghJson<GraphQlAutoMergeResponse>(
      "POST",
      "/graphql",
      token,
      {
        query: `
          mutation($pullRequestId: ID!) {
            enablePullRequestAutoMerge(input: { pullRequestId: $pullRequestId, mergeMethod: MERGE }) {
              pullRequest { number }
            }
          }
        `,
        variables: { pullRequestId: pr.node_id },
      },
    );
    if (amRes.errors && amRes.errors.length > 0) {
      const msg = amRes.errors[0].message;
      if (/already enabled|clean status/i.test(msg)) {
        console.log(`Auto-merge status on PR #${pr.number}: ${msg}`);
      } else {
        console.error(
          `${warnPrefix}Could not enable auto-merge on PR #${pr.number} (${pr.html_url}): ${msg}. Merge manually if needed.`,
        );
      }
    } else {
      console.log(`Auto-merge enabled on PR #${pr.number}.`);
    }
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
