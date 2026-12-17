#!/usr/bin/env node
/**
 * Validates commit messages and PR titles using `@conventional-commits/parser`
 * (the same parser used by `googleapis/release-please`).
 *
 * Modes:
 *   --require-commit <msg-file>   Exit 0 only if the commit message IS a Conventional Commit
 *                                 (used by `.githooks/commit-msg`).
 *   --forbid-pr-title <title>     Exit 0 only if the PR title is NOT a Conventional Commit
 *                                 (used by CI to prevent duplicate Release Please changelog entries).
 */

import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

interface ConventionalCommit {
  type: string;
  scope: string | null;
  subject: string;
}

interface ParserModule {
  parser: (input: string) => unknown;
  toConventionalChangelogFormat: (ast: unknown) => ConventionalCommit;
}

const ALLOWED_TYPES = new Set([
  "feat",
  "fix",
  "docs",
  "style",
  "refactor",
  "perf",
  "test",
  "build",
  "ci",
  "chore",
  "revert",
]);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const parserPkg = path.resolve(
  __dirname,
  "../.github/conventional-commits/node_modules/@conventional-commits/parser",
);

const { parser, toConventionalChangelogFormat } = require(parserPkg) as ParserModule;

function parseConventional(input: string): {
  parsed: boolean;
  type?: string;
  subject?: string;
  error?: string;
} {
  try {
    const result = toConventionalChangelogFormat(parser(input));
    const commitType = result.type ?? "";
    const subject = (result.subject ?? "").trim();
    if (!subject) {
      return { parsed: false, type: commitType, error: "description must not be empty" };
    }
    return { parsed: true, type: commitType, subject };
  } catch (err) {
    const msg = err instanceof Error ? err.message.split("\n")[0] : String(err);
    return { parsed: false, error: msg };
  }
}

function stripGitComments(raw: string): string {
  const lines: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (line.startsWith("# ------------------------ >8 ------------------------")) {
      break;
    }
    if (line.startsWith("#")) {
      continue;
    }
    lines.push(line);
  }
  return lines.join("\n").trim();
}

function checkCommitFile(filePath: string): number {
  const raw = fs.readFileSync(filePath, "utf8");
  const message = stripGitComments(raw);
  const firstLine = message.split(/\r?\n/, 1)[0] ?? "";

  if (!firstLine) {
    console.error("ERROR: Commit message must not be empty.");
    return 1;
  }

  // Allow Git-generated merge, revert, and autosquash commits
  if (/^(Merge |Revert "|(?:fixup|squash|amend)! )/.test(firstLine)) {
    return 0;
  }

  const res = parseConventional(message);
  if (!res.parsed || !ALLOWED_TYPES.has(res.type ?? "")) {
    const reason = !res.parsed
      ? res.error
      : `type "${res.type}" is not in allowed types (${[...ALLOWED_TYPES].join(", ")})`;
    console.error("ERROR: Commit message does not follow Conventional Commits.");
    console.error(`  Header: ${firstLine}`);
    console.error(`  Reason: ${reason}`);
    console.error(`  Allowed types: ${[...ALLOWED_TYPES].join(", ")}`);
    console.error("  Example: feat(ci): add devcontainer integration test");
    return 1;
  }

  return 0;
}

function checkPrTitle(title: string): number {
  const trimmed = title.trim();
  if (!trimmed) {
    console.error("ERROR: Pull request title must not be empty.");
    return 1;
  }

  const res = parseConventional(trimmed);
  if (res.parsed) {
    const prefix = process.env.GITHUB_ACTIONS === "true" ? "::error::" : "ERROR: ";
    console.error(
      `${prefix}PR title "${trimmed}" would be picked up by release-please as a "${res.type}" commit, which would create a duplicate changelog entry.`,
    );
    console.error(
      `${prefix}Please rename this PR to a plain descriptive title without Conventional Commit format (put Conventional Commits in the commit messages instead).`,
    );
    return 1;
  }

  console.log(`PR title would not be picked up by release-please. OK (${trimmed}).`);
  return 0;
}

function main(): number {
  const [mode, target] = process.argv.slice(2);
  if (mode === "--require-commit" && target) {
    return checkCommitFile(target);
  }
  if (mode === "--forbid-pr-title" && target !== undefined) {
    return checkPrTitle(target);
  }
  console.error("Usage:");
  console.error("  check-conventional-commit.ts --require-commit <commit-msg-file>");
  console.error("  check-conventional-commit.ts --forbid-pr-title <pr-title>");
  return 2;
}

process.exitCode = main();
