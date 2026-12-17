#!/usr/bin/env node
/**
 * Pre-push security gate over a Trivy image JSON report (`--scanners vuln,secret`).
 *
 * Enforces (exit 1 blocks GHCR push):
 *   1. ZERO secrets anywhere in the image (secrets can never be waived).
 *   2. ZERO unwaived fixable CRITICAL or HIGH vulnerabilities.
 *      Time-bounded, path-scoped waivers live in `.trivyignore.yaml`; expired
 *      waivers do not suppress findings.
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
}

function parseTrivyIgnoreYaml(filePath: string): WaiverEntry[] {
  if (!fs.existsSync(filePath)) return [];
  const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
  const entries: WaiverEntry[] = [];
  let inVulns = false;
  let current: WaiverEntry | null = null;
  let inPaths = false;

  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    if (/^vulnerabilities:\s*$/.test(trimmed)) {
      inVulns = true;
      continue;
    }
    if (!inVulns) continue;
    if (/^[a-zA-Z0-9_-]+:\s*$/.test(raw)) {
      break;
    }

    const idMatch = trimmed.match(/^-\s+id:\s*["']?([^"'\s]+)["']?\s*$/);
    if (idMatch) {
      if (current) entries.push(current);
      current = { id: idMatch[1], paths: [] };
      inPaths = false;
      continue;
    }
    if (!current) continue;

    if (/^paths:\s*$/.test(trimmed)) {
      inPaths = true;
      continue;
    }
    if (inPaths) {
      const pathMatch = trimmed.match(/^-\s+["']?(.+?)["']?\s*$/);
      if (pathMatch) {
        current.paths.push(pathMatch[1]);
        continue;
      }
      inPaths = false;
    }

    const expMatch = trimmed.match(/^expired_at:\s*["']?([^"'\s]+)["']?\s*$/);
    if (expMatch) {
      current.expiredAt = expMatch[1];
      continue;
    }
    const stmtMatch = trimmed.match(/^statement:\s*["']?(.+?)["']?\s*$/);
    if (stmtMatch) {
      current.statement = stmtMatch[1];
    }
  }
  if (current) entries.push(current);
  return entries;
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
    if (w.expiredAt) {
      const expMs = Date.parse(w.expiredAt);
      if (!Number.isNaN(expMs) && nowMs > expMs) {
        continue;
      }
    }
    if (w.paths.length === 0) return true;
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

  const report = JSON.parse(fs.readFileSync(reportPath, "utf8")) as TrivyReport;
  const waivers = parseTrivyIgnoreYaml(ignorePath);
  const nowMs = Date.now();
  const isGh = process.env.GITHUB_ACTIONS === "true";
  const errPrefix = isGh ? "::error::" : "ERROR: ";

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
