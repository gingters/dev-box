#!/usr/bin/env node
/**
 * Render a concise Markdown vulnerability & SBOM summary from cdxgen + Trivy JSON outputs.
 * Runs natively on Node.js 22.18+ / 24+ (erasable TypeScript, zero external dependencies).
 */

import fs from "node:fs";
import path from "node:path";

interface TrivyVulnerability {
  Severity?: string;
  VulnerabilityID?: string;
  PkgName?: string;
  InstalledVersion?: string;
  FixedVersion?: string;
}

interface TrivyResult {
  Target?: string;
  Vulnerabilities?: TrivyVulnerability[];
  Secrets?: unknown[];
}

interface TrivyReport {
  Results?: TrivyResult[];
}

interface CdxBom {
  components?: unknown[];
}

interface Finding {
  severity: string;
  id: string;
  pkg: string;
  installed: string;
  fixed: string;
  target: string;
}

type SeverityCounts = Record<string, number>;

function loadJson<T>(filePath: string): T {
  return JSON.parse(fs.readFileSync(filePath, "utf8")) as T;
}

function countCdxComponents(filePath: string): number {
  if (!fs.existsSync(filePath)) return 0;
  const data = loadJson<CdxBom>(filePath);
  return Array.isArray(data.components) ? data.components.length : 0;
}

function summarizeTrivy(filePath: string): {
  counts: SeverityCounts;
  secrets: number;
  highCrit: Finding[];
} {
  const counts: SeverityCounts = { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0, UNKNOWN: 0 };
  let secrets = 0;
  const highCrit: Finding[] = [];

  if (!fs.existsSync(filePath)) {
    return { counts, secrets, highCrit };
  }

  const data = loadJson<TrivyReport>(filePath);
  for (const result of data.Results ?? []) {
    const target = result.Target ?? "";
    for (const v of result.Vulnerabilities ?? []) {
      const sev = (v.Severity ?? "UNKNOWN").toUpperCase();
      counts[sev] = (counts[sev] ?? 0) + 1;
      if (sev === "CRITICAL" || sev === "HIGH") {
        highCrit.push({
          severity: sev,
          id: v.VulnerabilityID ?? "",
          pkg: v.PkgName ?? "",
          installed: v.InstalledVersion ?? "",
          fixed: v.FixedVersion ?? "",
          target,
        });
      }
    }
    secrets += (result.Secrets ?? []).length;
  }

  const sevRank: Record<string, number> = { CRITICAL: 0, HIGH: 1 };
  highCrit.sort((a, b) => {
    const fixCmp = (a.fixed ? 0 : 1) - (b.fixed ? 0 : 1);
    if (fixCmp !== 0) return fixCmp;
    const sevCmp = (sevRank[a.severity] ?? 9) - (sevRank[b.severity] ?? 9);
    if (sevCmp !== 0) return sevCmp;
    const pkgCmp = a.pkg.localeCompare(b.pkg);
    return pkgCmp !== 0 ? pkgCmp : a.id.localeCompare(b.id);
  });

  return { counts, secrets, highCrit };
}

function fmtCounts(c: SeverityCounts): string {
  const total = Object.values(c).reduce((acc, n) => acc + n, 0);
  return `${c.CRITICAL ?? 0} / ${c.HIGH ?? 0} / ${c.MEDIUM ?? 0} / ${c.LOW ?? 0} (total ${total})`;
}

function dedupe(items: Finding[]): Finding[] {
  const seen = new Set<string>();
  const out: Finding[] = [];
  for (const item of items) {
    const key = `${item.severity}\0${item.id}\0${item.pkg}\0${item.installed}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(item);
    }
  }
  return out;
}

function main(): number {
  const artDir = process.argv[2];
  if (!artDir) {
    console.error("Usage: trivy-summary.ts <artifacts-dir>");
    return 2;
  }

  const cdxFiles = fs
    .readdirSync(artDir)
    .filter((name) => /-linux-.+\.cdx\.json$/.test(name))
    .sort()
    .map((name) => path.join(artDir, name));

  const lines: string[] = [
    "# SBOM & Trivy Vulnerability Summary",
    "",
    "| Arch | SBOM Components (`cdxgen`) | Trivy SBOM (`C / H / M / L`) | Trivy Image (`C / H / M / L`) | Fixable `C / H` | Secrets |",
    "|---|---:|---|---|---|---:|",
  ];

  const detailsBlocks: string[] = [];

  for (const cdxPath of cdxFiles) {
    const base = path.basename(cdxPath);
    const prefix = base.slice(0, -".cdx.json".length);
    const archIdx = prefix.lastIndexOf("-linux-");
    const arch = archIdx >= 0 ? prefix.slice(archIdx + "-linux-".length) : prefix;

    const sbomJson = path.join(artDir, `${prefix}-trivy-sbom.json`);
    const imgJson = path.join(artDir, `${prefix}-trivy-image.json`);

    const compCount = countCdxComponents(cdxPath);
    const { counts: sbomCounts } = summarizeTrivy(sbomJson);
    const { counts: imgCounts, secrets: imgSecrets, highCrit: imgHc } = summarizeTrivy(imgJson);

    const uniqueHc = dedupe(imgHc);
    const fixableHc = uniqueHc.filter((x) => Boolean(x.fixed));
    const fixC = fixableHc.filter((x) => x.severity === "CRITICAL").length;
    const fixH = fixableHc.filter((x) => x.severity === "HIGH").length;

    lines.push(
      `| \`linux/${arch}\` | ${compCount} | ${fmtCounts(sbomCounts)} | ${fmtCounts(imgCounts)} | ${fixC} / ${fixH} | ${imgSecrets} |`,
    );

    if (fixableHc.length > 0) {
      const shown = fixableHc.slice(0, 40);
      const block: string[] = [
        "",
        `## Fixable CRITICAL & HIGH Vulnerabilities (\`linux/${arch}\` — ${shown.length} of ${fixableHc.length})`,
        "",
        "| Severity | CVE | Package | Installed | Fixed |",
        "|---|---|---|---|---|",
      ];
      for (const item of shown) {
        block.push(
          `| **${item.severity}** | \`${item.id}\` | \`${item.pkg}\` | \`${item.installed}\` | \`${item.fixed}\` |`,
        );
      }
      if (fixableHc.length > shown.length) {
        block.push(
          "",
          `_… and ${fixableHc.length - shown.length} more — see full \`trivy-image.txt\` / \`.json\` / \`.sarif\` artifacts._`,
        );
      }
      detailsBlocks.push(...block);
    } else {
      detailsBlocks.push("", `## Fixable CRITICAL & HIGH Vulnerabilities (\`linux/${arch}\`)`, "", "None detected.");
    }

    const unfixedC = uniqueHc.filter((x) => !x.fixed && x.severity === "CRITICAL");
    if (unfixedC.length > 0) {
      const block: string[] = [
        "",
        `### Unfixed CRITICAL Entries (\`linux/${arch}\` — ${unfixedC.length}, upstream/DHI base)`,
        "",
        "| CVE | Package | Installed |",
        "|---|---|---|",
      ];
      for (const item of unfixedC.slice(0, 20)) {
        block.push(`| \`${item.id}\` | \`${item.pkg}\` | \`${item.installed}\` |`);
      }
      detailsBlocks.push(...block);
    }
  }

  lines.push(...detailsBlocks);
  console.log(lines.join("\n"));
  return 0;
}

process.exitCode = main();
