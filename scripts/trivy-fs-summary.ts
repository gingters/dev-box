#!/usr/bin/env node
/**
 * Render a Markdown table summary from a Trivy `fs` (`misconfig,secret`) JSON report.
 * Runs natively on Node.js 22.18+ / 24+ (erasable TypeScript, zero external dependencies).
 */

import fs from "node:fs";

interface TrivyMisconfiguration {
  Status?: string;
  Severity?: string;
  ID?: string;
  AVDID?: string;
  Title?: string;
  Message?: string;
}

interface TrivySecret {
  Severity?: string;
  RuleID?: string;
  Title?: string;
  Category?: string;
}

interface TrivyFsResult {
  Target?: string;
  Type?: string;
  Class?: string;
  Misconfigurations?: TrivyMisconfiguration[];
  Secrets?: TrivySecret[];
}

interface TrivyFsReport {
  Results?: TrivyFsResult[];
}

interface FsFinding {
  scanner: "misconfig" | "secret";
  severity: string;
  rule: string;
  target: string;
  title: string;
}

function escapeMd(value: string): string {
  return value.replaceAll("|", "\\|").replaceAll("\n", " ").trim();
}

function main(): number {
  const reportPath = process.argv[2];
  if (!reportPath) {
    console.error("Usage: trivy-fs-summary.ts <trivy-fs.json>");
    return 2;
  }

  if (!fs.existsSync(reportPath)) {
    return 0;
  }

  const data = JSON.parse(fs.readFileSync(reportPath, "utf8")) as TrivyFsReport;
  const results = data.Results ?? [];

  const lines: string[] = [
    "## Trivy Misconfiguration & Secret Scan",
    "",
    "| Target | Type | Misconfigurations (`HIGH+`) | Secrets (`HIGH+`) | Status |",
    "|---|---|---:|---:|---|",
  ];

  const findings: FsFinding[] = [];

  if (results.length === 0) {
    lines.push("| *(repository)* | - | 0 | 0 | PASS |");
  } else {
    for (const res of results) {
      const target = escapeMd(res.Target ?? "");
      const rtype = escapeMd(res.Type ?? "-");
      const rclass = res.Class ?? "";

      const misconfigs = (res.Misconfigurations ?? []).filter(
        (m) => (m.Status ?? "FAIL").toUpperCase() === "FAIL",
      );
      const secrets = res.Secrets ?? [];

      const misCell = rclass === "config" || misconfigs.length > 0 ? String(misconfigs.length) : "-";
      const secCell = String(secrets.length);
      const status = misconfigs.length > 0 || secrets.length > 0 ? "FAIL" : "PASS";
      lines.push(`| \`${target}\` | \`${rtype}\` | ${misCell} | ${secCell} | ${status} |`);

      for (const m of misconfigs) {
        findings.push({
          scanner: "misconfig",
          severity: (m.Severity ?? "UNKNOWN").toUpperCase(),
          rule: m.ID ?? m.AVDID ?? "-",
          target,
          title: m.Title ?? m.Message ?? "",
        });
      }
      for (const s of secrets) {
        findings.push({
          scanner: "secret",
          severity: (s.Severity ?? "UNKNOWN").toUpperCase(),
          rule: s.RuleID ?? "-",
          target,
          title: s.Title ?? s.Category ?? "",
        });
      }
    }
  }

  if (findings.length > 0) {
    const sevRank: Record<string, number> = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3 };
    findings.sort((a, b) => {
      const sevCmp = (sevRank[a.severity] ?? 9) - (sevRank[b.severity] ?? 9);
      if (sevCmp !== 0) return sevCmp;
      const scanCmp = a.scanner.localeCompare(b.scanner);
      if (scanCmp !== 0) return scanCmp;
      const targetCmp = a.target.localeCompare(b.target);
      return targetCmp !== 0 ? targetCmp : a.rule.localeCompare(b.rule);
    });
    lines.push(
      "",
      "### Findings",
      "",
      "| Scanner | Severity | Rule | Target | Details |",
      "|---|---|---|---|---|",
    );
    for (const f of findings) {
      lines.push(
        `| \`${f.scanner}\` | **${f.severity}** | \`${escapeMd(f.rule)}\` | \`${f.target}\` | ${escapeMd(f.title)} |`,
      );
    }
  }

  console.log(lines.join("\n"));
  return 0;
}

process.exitCode = main();
