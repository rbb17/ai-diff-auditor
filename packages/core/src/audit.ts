import { parseUnifiedDiff } from "./diff-parser.js";
import { checkPermissionCreep } from "./rules/permission-creep.js";
import { checkPhantomImports } from "./rules/phantom-import.js";
import { checkScopeGuard } from "./rules/scope-guard.js";
import { checkEnvFileAdded, checkSecretLeak } from "./rules/secret-leak.js";
import { checkTestIntegrity } from "./rules/test-integrity.js";
import { applyConfigAndSuppressions, isPathIgnored } from "./suppressions.js";
import type { AuditContext, AuditResult, Finding, Severity } from "./types.js";

const SEVERITY_ORDER: Record<Severity, number> = {
  blocker: 0,
  warning: 1,
  info: 2,
};

export function auditDiff(diffText: string, ctx: AuditContext): AuditResult {
  const start = performance.now();
  const parsed = parseUnifiedDiff(diffText);

  const addedFiles = new Set<string>(ctx.addedFiles ?? []);
  const deletedFiles = new Set<string>(ctx.deletedFiles ?? []);
  for (const file of parsed) {
    if ((file.status === "added" || file.status === "renamed") && file.path) {
      addedFiles.add(file.path);
    }
    if (file.status === "deleted" && file.oldPath) {
      deletedFiles.add(file.oldPath);
    } else if (file.status === "renamed" && file.oldPath) {
      deletedFiles.add(file.oldPath);
    }
  }
  const enrichedCtx: AuditContext = { ...ctx, addedFiles, deletedFiles };

  const activeFiles = parsed.filter(
    (f) => f.path && !isPathIgnored(f.path, ctx.config.ignorePaths)
  );

  const rawFindings: Finding[] = [];
  for (const file of activeFiles) {
    if (file.isBinary) {
      // Even binary .env files must be flagged as env-file-added
      rawFindings.push(...checkEnvFileAdded(file));
      continue;
    }
    rawFindings.push(
      ...checkTestIntegrity(file),
      ...checkPermissionCreep(file),
      ...checkPhantomImports(file, enrichedCtx),
      ...checkScopeGuard(file),
      ...checkSecretLeak(file)
    );
  }

  const findings = applyConfigAndSuppressions(rawFindings, activeFiles, ctx.config).sort((a, b) => {
    const sevDiff = SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity];
    if (sevDiff !== 0) return sevDiff;
    const fileDiff = a.filePath.localeCompare(b.filePath);
    if (fileDiff !== 0) return fileDiff;
    return a.line - b.line;
  });

  const blockers = findings.filter((f) => f.severity === "blocker").length;
  const warnings = findings.filter((f) => f.severity === "warning").length;
  const infos = findings.filter((f) => f.severity === "info").length;

  return {
    findings,
    summary: {
      filesScanned: activeFiles.length,
      totalFindings: findings.length,
      blockers,
      warnings,
      infos,
    },
    durationMs: Math.round((performance.now() - start) * 100) / 100,
  };
}
