#!/usr/bin/env node
/**
 * Pre-push security gate over a Trivy image JSON report (`--scanners vuln,secret`).
 *
 * Enforces (exit 1 blocks GHCR push):
 *   1. ZERO secrets anywhere in the image (secrets can never be waived).
 *   2. ZERO unwaived fixable CRITICAL or HIGH vulnerabilities.
 *      Time-bounded, path-scoped waivers live in `.trivyignore.yaml`.
 *      Fail-closed: every waiver MUST specify non-empty `paths` and a valid
 *      `YYYY-MM-DD` `expired_at` date; malformed waivers fail the gate, and
 *      expired waivers do not suppress findings.
 *
 * Usage:
 *   node scripts/trivy-gate.ts <trivy-image.json> [trivyignore.yaml]
 */

import fs from "node:fs";

interface TrivyVulnerability {
  Severity?: string;
  VulnerabilityID?: string;
  PkgName?: string;
  PkgPath?: string;
  InstalledVersion?: string;
  FixedVersion?: string;
}

interface TrivySecret {
  Severity?: string;
  RuleID?: string;
  Title?: string;
  StartLine?: number;
}

interface TrivyResult {
  Target?: string;
  Vulnerabilities?: TrivyVulnerability[];
  Secrets?: TrivySecret[];
}

interface TrivyReport {
  Results?: TrivyResult[];
}

interface WaiverEntry {
  id: string;
  paths: string[];
  expiredAt?: string;
  statement?: string;
  line: number;
}

function stripInlineComment(value: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
    } else if (ch === "#" && !inSingle && !inDouble && (i === 0 || /\s/.test(value[i - 1]))) {
      return value.slice(0, i).trim();
    }
  }
  return value.trim();
}

function unquote(value: string): string {
  const s = value.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1).trim();
  }
  return s;
}

function parseIsoDateUtcEnd(dateStr: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const d = new Date(Date.UTC(year, month - 1, day, 23, 59, 59, 999));
  if (
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() !== month - 1 ||
    d.getUTCDate() !== day
  ) {
    return null;
  }
  return d.getTime();
}

function parseTrivyIgnoreYaml(filePath: string): { entries: WaiverEntry[]; errors: string[] } {
  if (!fs.existsSync(filePath)) return { entries: [], errors: [] };
  const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
  const entries: WaiverEntry[] = [];
  const errors: string[] = [];
  let inVulns = false;
  let current: WaiverEntry | null = null;
  let inPaths = false;

  for (let idx = 0; idx < lines.length; idx += 1) {
    const raw = lines[idx];
    const lineNo = idx + 1;
    const cleaned = stripInlineComment(raw.trim());
    if (!cleaned) continue;

    if (/^vulnerabilities:\s*$/.test(cleaned)) {
      inVulns = true;
      continue;
    }
    if (!inVulns) continue;
    if (/^[a-zA-Z0-9_-]+:\s*/.test(raw)) {
      break;
    }

    const idMatch = cleaned.match(/^-\s+id:\s*(.+)$/);
    if (idMatch) {
      if (current) entries.push(current);
      current = { id: unquote(idMatch[1]), paths: [], line: lineNo };
      inPaths = false;
      continue;
    }
    if (!current) continue;

    const inlinePathsMatch = cleaned.match(/^paths:\s*\[(.*)\]\s*$/);
    if (inlinePathsMatch) {
      inPaths = false;
      const items = inlinePathsMatch[1]
        .split(",")
        .map((s) => unquote(s))
        .filter(Boolean);
      current.paths.push(...items);
      continue;
    }

    if (/^paths:\s*$/.test(cleaned)) {
      inPaths = true;
      continue;
    }

    if (inPaths) {
      const pathMatch = cleaned.match(/^-\s+(.+)$/);
      if (pathMatch) {
        const p = unquote(pathMatch[1]);
        if (p) current.paths.push(p);
        continue;
      }
      inPaths = false;
    }

    const expMatch = cleaned.match(/^expired_at:\s*(.+)$/);
    if (expMatch) {
      current.expiredAt = unquote(expMatch[1]);
      continue;
    }
    const stmtMatch = cleaned.match(/^statement:\s*(.+)$/);
    if (stmtMatch) {
      current.statement = unquote(stmtMatch[1]);
    }
  }
  if (current) entries.push(current);

  // Fail-closed validation: every waiver must have an id, non-empty paths, and a valid YYYY-MM-DD expiry
  for (const w of entries) {
    if (!w.id) {
      errors.push(`${filePath}:${w.line}: waiver is missing an 'id'`);
    }
    if (w.paths.length === 0) {
      errors.push(
        `${filePath}:${w.line}: waiver '${w.id}' must define at least one scoped path in 'paths' (global waivers are forbidden)`,
      );
    }
    if (!w.expiredAt) {
      errors.push(
        `${filePath}:${w.line}: waiver '${w.id}' is missing 'expired_at' (permanent waivers are forbidden)`,
      );
    } else if (parseIsoDateUtcEnd(w.expiredAt) === null) {
      errors.push(
        `${filePath}:${w.line}: waiver '${w.id}' has invalid 'expired_at' date '${w.expiredAt}' (expected YYYY-MM-DD)`,
      );
    }
  }

  return { entries, errors };
}

function globToRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`);
}

function isWaived(
  vulnId: string,
  targetPath: string,
  waivers: WaiverEntry[],
  nowMs: number,
): boolean {
  const normalizedPath = targetPath.replace(/^\/+/, "");
  for (const w of waivers) {
    if (w.id !== vulnId) continue;
    if (!w.expiredAt || w.paths.length === 0) continue;
    const expMs = parseIsoDateUtcEnd(w.expiredAt);
    if (expMs === null || nowMs > expMs) continue;
    if (w.paths.some((p) => globToRegExp(p.replace(/^\/+/, "")).test(normalizedPath))) {
      return true;
    }
  }
  return false;
}

function main(): number {
  const [reportPath, ignorePath = ".trivyignore.yaml"] = process.argv.slice(2);
  if (!reportPath) {
    console.error("Usage: trivy-gate.ts <trivy-image.json> [trivyignore.yaml]");
    return 2;
  }

  const isGh = process.env.GITHUB_ACTIONS === "true";
  const errPrefix = isGh ? "::error::" : "ERROR: ";

  const { entries: waivers, errors: waiverErrors } = parseTrivyIgnoreYaml(ignorePath);
  if (waiverErrors.length > 0) {
    for (const e of waiverErrors) {
      console.error(`${errPrefix}Invalid waiver config: ${e}`);
    }
    console.error(`Security gate FAILED due to ${waiverErrors.length} invalid waiver(s) in ${ignorePath}.`);
    return 1;
  }

  const report = JSON.parse(fs.readFileSync(reportPath, "utf8")) as TrivyReport;
  const nowMs = Date.now();

  let secretCount = 0;
  let waivedCount = 0;
  const blockedVulns: string[] = [];
  const blockedSecrets: string[] = [];

  for (const res of report.Results ?? []) {
    const resultTarget = res.Target ?? "";

    for (const sec of res.Secrets ?? []) {
      secretCount += 1;
      blockedSecrets.push(
        `${sec.Severity ?? "HIGH"} secret (${sec.RuleID ?? "unknown"}: ${sec.Title ?? ""}) in ${resultTarget}:${sec.StartLine ?? 0}`,
      );
    }

    for (const v of res.Vulnerabilities ?? []) {
      const sev = (v.Severity ?? "").toUpperCase();
      if (sev !== "CRITICAL" && sev !== "HIGH") continue;
      if (!v.FixedVersion) continue;

      const vulnId = v.VulnerabilityID ?? "UNKNOWN";
      const pkgPath = v.PkgPath ?? resultTarget;
      if (isWaived(vulnId, pkgPath, waivers, nowMs)) {
        waivedCount += 1;
        continue;
      }

      blockedVulns.push(
        `${sev} ${vulnId} in ${v.PkgName ?? "unknown"}@${v.InstalledVersion ?? "?"} (fixed: ${v.FixedVersion}) [${pkgPath}]`,
      );
    }
  }

  for (const s of blockedSecrets) {
    console.error(`${errPrefix}Blocked by Secret Gate: ${s}`);
  }
  for (const v of blockedVulns) {
    console.error(`${errPrefix}Blocked by Fixable CVE Gate: ${v}`);
  }

  if (secretCount > 0 || blockedVulns.length > 0) {
    console.error(
      `Security gate FAILED: ${secretCount} secret(s), ${blockedVulns.length} unwaived fixable CRITICAL/HIGH CVE(s) (${waivedCount} waived via ${ignorePath}). Image will NOT be pushed.`,
    );
    return 1;
  }

  console.log(
    `Security gate PASSED: 0 secrets, 0 unwaived fixable CRITICAL/HIGH CVEs (${waivedCount} path-scoped upstream SDK waiver(s) active in ${ignorePath}).`,
  );
  return 0;
}

process.exitCode = main();
