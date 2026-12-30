export type Severity = "blocker" | "warning" | "info";

export type RuleCategory =
  | "test-integrity"
  | "permission-creep"
  | "phantom-import"
  | "scope-guard"
  | "secret-leak";

export type RuleId =
  | "test-skip-added"
  | "test-assertions-deleted"
  | "empty-error-swallow"
  | "unsafe-bind-all-interfaces"
  | "tls-verification-disabled"
  | "wildcard-cors"
  | "dangerous-permission-flag"
  | "unsafe-shell-or-eval"
  | "phantom-dependency-import"
  | "broken-relative-import"
  | "leftover-debug-artifact"
  | "silent-doc-or-code-deletion"
  | "hardcoded-secret"
  | "hardcoded-local-path"
  | "env-file-added";

export interface DiffLine {
  type: "context" | "add" | "del";
  content: string;
  oldLineNumber: number | null;
  newLineNumber: number | null;
}

export interface DiffHunk {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  header: string;
  lines: DiffLine[];
}

export interface DiffFile {
  oldPath: string | null;
  newPath: string | null;
  path: string;
  status: "added" | "modified" | "deleted" | "renamed";
  isBinary: boolean;
  hunks: DiffHunk[];
}

export interface Finding {
  ruleId: RuleId;
  category: RuleCategory;
  severity: Severity;
  filePath: string;
  line: number;
  message: string;
  snippet: string;
  suggestion?: string;
}

export interface AuditConfig {
  disabledRules?: RuleId[];
  ignorePaths?: string[];
  severityOverrides?: Partial<Record<RuleId, Severity>>;
}

export interface AuditContext {
  repoRoot: string;
  config: AuditConfig;
  fileExists?: (relPath: string) => boolean;
  readFile?: (relPath: string) => string | null;
  addedFiles?: Set<string>;
  deletedFiles?: Set<string>;
}

export interface AuditSummary {
  filesScanned: number;
  totalFindings: number;
  blockers: number;
  warnings: number;
  infos: number;
}

export interface AuditResult {
  findings: Finding[];
  summary: AuditSummary;
  durationMs: number;
}
