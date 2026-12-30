import fs from "node:fs";
import path from "node:path";
import type { AuditConfig } from "./types.js";

/**
 * Resolves a repository-relative path while blocking `..` escapes and symlinks pointing outside `realRoot`.
 */
export function resolveSafeRepoFile(realRoot: string, relPath: string): string | null {
  if (!relPath || path.isAbsolute(relPath)) {
    return null;
  }
  const normalized = path.posix.normalize(relPath.replace(/\\/g, "/"));
  if (normalized === ".." || normalized.startsWith("../")) {
    return null;
  }
  const candidate = path.resolve(realRoot, normalized);
  if (candidate !== realRoot && !candidate.startsWith(`${realRoot}${path.sep}`)) {
    return null;
  }
  try {
    const resolved = fs.realpathSync(candidate);
    if (resolved !== realRoot && !resolved.startsWith(`${realRoot}${path.sep}`)) {
      return null;
    }
    const stat = fs.statSync(resolved);
    return stat.isFile() ? resolved : null;
  } catch {
    return null;
  }
}

export function createSafeRepoAccess(repoRoot: string): {
  fileExists: (rel: string) => boolean;
  readFile: (rel: string) => string | null;
} {
  let realRoot = repoRoot;
  try {
    realRoot = fs.realpathSync(repoRoot);
  // ai-audit-ignore: empty-error-swallow
  } catch {
    // Keep original if repoRoot doesn't exist yet
  }

  return {
    fileExists: (rel: string) => resolveSafeRepoFile(realRoot, rel) !== null,
    readFile: (rel: string) => {
      const safe = resolveSafeRepoFile(realRoot, rel);
      if (!safe) return null;
      try {
        return fs.readFileSync(safe, "utf8");
      } catch {
        return null;
      }
    },
  };
}

export function validateAuditConfig(raw: unknown, sourcePath: string): AuditConfig {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error(`Invalid config in ${sourcePath}: expected a JSON object`);
  }
  const obj = raw as Record<string, unknown>;
  if (obj.disabledRules !== undefined && (!Array.isArray(obj.disabledRules) || obj.disabledRules.some((x) => typeof x !== "string"))) {
    throw new Error(`Invalid config in ${sourcePath}: disabledRules must be an array of rule IDs`);
  }
  if (obj.ignorePaths !== undefined && (!Array.isArray(obj.ignorePaths) || obj.ignorePaths.some((x) => typeof x !== "string"))) {
    throw new Error(`Invalid config in ${sourcePath}: ignorePaths must be an array of strings`);
  }
  if (
    obj.severityOverrides !== undefined &&
    (typeof obj.severityOverrides !== "object" || obj.severityOverrides === null || Array.isArray(obj.severityOverrides))
  ) {
    throw new Error(`Invalid config in ${sourcePath}: severityOverrides must be an object`);
  }
  return obj as AuditConfig;
}

/**
 * Formats an untracked text file into a synthetic unified git diff hunk so working-tree
 * audits catch newly created `.env` files, secrets, skips, and phantom imports before `git add`.
 */
export function buildUntrackedFileDiff(repoRoot: string, relPath: string): string {
  let realRoot = repoRoot;
  try {
    realRoot = fs.realpathSync(repoRoot);
  } catch {
    return "";
  }
  const safePath = resolveSafeRepoFile(realRoot, relPath);
  if (!safePath) return "";

  let buf: Buffer;
  try {
    const stat = fs.statSync(safePath);
    if (stat.size > 1024 * 1024) return "";
    buf = fs.readFileSync(safePath);
  } catch {
    return "";
  }

  const quotePath = (p: string) => (/[\s"\\]/.test(p) ? `"${p.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"` : p);
  const oldTok = quotePath(`a/${relPath}`);
  const newTok = quotePath(`b/${relPath}`);

  if (buf.includes(0)) {
    return [
      `diff --git ${oldTok} ${newTok}`,
      "new file mode 100644",
      `Binary files /dev/null and ${newTok} differ`,
      "",
    ].join("\n");
  }

  const text = buf.toString("utf8");
  const lines = text.length === 0 ? [] : text.replace(/\r?\n$/, "").split(/\r?\n/);
  if (lines.length === 0) {
    return [
      `diff --git ${oldTok} ${newTok}`,
      "new file mode 100644",
      "--- /dev/null",
      `+++ ${newTok}`,
      "",
    ].join("\n");
  }

  return [
    `diff --git ${oldTok} ${newTok}`,
    "new file mode 100644",
    "--- /dev/null",
    `+++ ${newTok}`,
    `@@ -0,0 +1,${lines.length} @@`,
    ...lines.map((l) => `+${l}`),
    "",
  ].join("\n");
}
