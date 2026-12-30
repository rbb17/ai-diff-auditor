import type { AuditResult, Severity } from "./types.js";

const SARIF_LEVEL: Record<Severity, "error" | "warning" | "note"> = {
  blocker: "error",
  warning: "warning",
  info: "note",
};

export function formatTextReport(result: AuditResult): string {
  const { summary, findings, durationMs } = result;
  if (findings.length === 0) {
    return `AI Diff Auditor: clean (${summary.filesScanned} file(s) scanned in ${durationMs}ms)`;
  }

  const lines: string[] = [
    `AI Diff Auditor: ${summary.totalFindings} finding(s) (${summary.blockers} blocker, ${summary.warnings} warning, ${summary.infos} info) across ${summary.filesScanned} file(s) in ${durationMs}ms`,
    "",
  ];

  for (const f of findings) {
    lines.push(
      `[${f.severity.toUpperCase()}] ${f.filePath}:${f.line} (${f.ruleId}) — ${f.message}`
    );
    lines.push(`  > ${f.snippet}`);
    if (f.suggestion) {
      lines.push(`  fix: ${f.suggestion}`);
    }
  }

  return lines.join("\n");
}

export function formatJsonReport(result: AuditResult): string {
  return JSON.stringify(result, null, 2);
}

export function formatSarifReport(result: AuditResult): string {
  const sarif = {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: "AI Diff Auditor",
            version: "0.1.0",
            informationUri: "https://github.com/rbb17/ai-diff-auditor",
          },
        },
        results: result.findings.map((f) => ({
          ruleId: f.ruleId,
          level: SARIF_LEVEL[f.severity],
          message: {
            text: f.suggestion ? `${f.message} (${f.suggestion})` : f.message,
          },
          locations: [
            {
              physicalLocation: {
                artifactLocation: { uri: f.filePath },
                region: { startLine: Math.max(1, f.line) },
              },
            },
          ],
        })),
      },
    ],
  };
  return JSON.stringify(sarif, null, 2);
}
