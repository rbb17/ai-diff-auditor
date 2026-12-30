import type { AuditConfig, DiffFile, Finding, RuleId } from "./types.js";

const IGNORE_COMMENT_RE =
  /(?:\/\/|#)\s*ai-audit-ignore:\s*([a-z0-9_-]+(?:\s*,\s*[a-z0-9_-]+)*)/i;

function normalizeRelPath(raw: string): string {
  return raw.trim().replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
}

function globToRegExp(glob: string): RegExp {
  let regex = "^";
  let i = 0;
  while (i < glob.length) {
    const ch = glob[i];
    if (ch === "*") {
      if (glob[i + 1] === "*") {
        if (glob[i + 2] === "/") {
          regex += "(?:.*/)?";
          i += 3;
          continue;
        }
        regex += ".*";
        i += 2;
        continue;
      }
      regex += "[^/]*";
    } else if (ch === "?") {
      regex += "[^/]";
    } else if ("\\^$.|+()[]{}".includes(ch)) {
      regex += `\\${ch}`;
    } else {
      regex += ch;
    }
    i += 1;
  }
  regex += "$";
  return new RegExp(regex);
}

export function isPathIgnored(filePath: string, ignorePaths: string[] = []): boolean {
  if (!Array.isArray(ignorePaths)) return false;
  const cleanFile = normalizeRelPath(filePath);

  for (const pattern of ignorePaths) {
    if (typeof pattern !== "string") continue;
    const normalized = normalizeRelPath(pattern);
    if (!normalized) continue;

    if (normalized.includes("*") || normalized.includes("?")) {
      if (globToRegExp(normalized).test(cleanFile)) return true;
    } else if (normalized.endsWith("/")) {
      if (cleanFile.startsWith(normalized)) return true;
    } else if (cleanFile === normalized || cleanFile.startsWith(`${normalized}/`)) {
      return true;
    }
  }
  return false;
}

function isStandaloneComment(lineContent: string): boolean {
  const trimmed = lineContent.trim();
  return trimmed.startsWith("//") || trimmed.startsWith("#");
}

function buildLineSuppressionMap(files: DiffFile[]): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>();

  for (const file of files) {
    for (const hunk of file.hunks) {
      for (const entry of hunk.lines) {
        if ((entry.type !== "add" && entry.type !== "context") || entry.newLineNumber === null) {
          continue;
        }
        const match = IGNORE_COMMENT_RE.exec(entry.content);
        if (!match) continue;

        const rules = match[1]
          .split(",")
          .map((r) => r.trim().toLowerCase())
          .filter(Boolean);

        // Standalone comment lines suppress the next line; inline trailing comments suppress only the current line.
        const targetLine = isStandaloneComment(entry.content)
          ? entry.newLineNumber + 1
          : entry.newLineNumber;
        const key = `${file.path}:${targetLine}`;
        const existing = map.get(key) ?? new Set<string>();
        for (const rule of rules) existing.add(rule);
        map.set(key, existing);
      }
    }
  }

  return map;
}

export function applyConfigAndSuppressions(
  findings: Finding[],
  files: DiffFile[],
  config: AuditConfig
): Finding[] {
  const disabled = new Set<RuleId>(Array.isArray(config.disabledRules) ? config.disabledRules : []);
  const overrides = config.severityOverrides ?? {};
  const suppressions = buildLineSuppressionMap(files);

  return findings
    .filter((f) => {
      if (disabled.has(f.ruleId)) return false;
      const lineSuppressions = suppressions.get(`${f.filePath}:${f.line}`);
      if (lineSuppressions && (lineSuppressions.has(f.ruleId) || lineSuppressions.has("all"))) {
        return false;
      }
      return true;
    })
    .map((f) => ({
      ...f,
      severity: overrides[f.ruleId] ?? f.severity,
    }));
}
