import type { DiffFile, Finding } from "../types.js";

const SECRET_RE =
  /-----BEGIN (?:RSA |EC |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----|\b(?:sk-[A-Za-z0-9_-]{20,}|(?:sk|rk)_live_[A-Za-z0-9]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|xox[baprs]-[0-9A-Za-z-]{15,}|hf_[A-Za-z0-9]{20,}|npm_[A-Za-z0-9]{20,}|pypi-[A-Za-z0-9_-]{20,})\b|(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^:\s/]+:[^@\s/]{4,}@/i;

const LOCAL_HOST_PATH_RE =
  /(?:\/Users\/[A-Za-z0-9._-]+(?:\/|$)|\/home\/[A-Za-z0-9._-]+(?:\/|$)|C:(?:\\{1,2}|\/)Users(?:\\{1,2}|\/)[^\\\s/"']+)/;

const DOC_OR_TEST_RE = /\.(?:md|mdx|txt)$|(?:^|\/)(?:tests?|__tests__|specs?|fixtures)\//i;

function isCommentLine(trimmed: string): boolean {
  return trimmed.startsWith("//") || trimmed.startsWith("#") || trimmed.startsWith("/*") || trimmed.startsWith("* ");
}

export function checkEnvFileAdded(file: DiffFile): Finding[] {
  const baseName = file.path.split("/").pop() ?? "";
  if (
    (file.status === "added" || file.status === "renamed") &&
    /^\.env(?:\..+)?$/.test(baseName) &&
    ![".env.example", ".env.template", ".env.sample", ".env.dist"].includes(baseName)
  ) {
    return [
      {
        ruleId: "env-file-added",
        category: "secret-leak",
        severity: "blocker",
        filePath: file.path,
        line: 1,
        message: `Environment file "${file.path}" is staged/added in git diff`,
        snippet: file.path,
        suggestion: "Add it to .gitignore and never commit real .env files.",
      },
    ];
  }
  return [];
}

export function checkSecretLeak(file: DiffFile): Finding[] {
  const findings: Finding[] = checkEnvFileAdded(file);
  const isDocOrTest = DOC_OR_TEST_RE.test(file.path);

  for (const hunk of file.hunks) {
    for (const entry of hunk.lines) {
      if (entry.type !== "add") continue;
      const lineNum = Math.max(1, entry.newLineNumber ?? hunk.newStart);
      const trimmed = entry.content.trim();

      if (SECRET_RE.test(entry.content)) {
        findings.push({
          ruleId: "hardcoded-secret",
          category: "secret-leak",
          severity: "blocker",
          filePath: file.path,
          line: lineNum,
          message: "Potential hardcoded private key, credential URL, or API token detected",
          snippet: redactSnippet(trimmed),
          suggestion: "Move credentials to environment variables or a secret store.",
        });
      }

      if (!isDocOrTest && !isCommentLine(trimmed) && LOCAL_HOST_PATH_RE.test(entry.content)) {
        findings.push({
          ruleId: "hardcoded-local-path",
          category: "secret-leak",
          severity: "warning",
          filePath: file.path,
          line: lineNum,
          message: "Hardcoded developer machine home path added to source file",
          snippet: trimmed,
          suggestion: "Replace machine-specific paths with relative paths, env vars, or os.homedir().",
        });
      }
    }
  }

  return findings;
}

export function redactSnippet(line: string): string {
  return line
    .replace(/(-----BEGIN (?:RSA |EC |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----)[\s\S]*/g, "$1 ***REDACTED***")
    .replace(/((?:sk-|sk_live_|rk_live_|gh[pousr]_|github_pat_|AKIA|AIza|xox[baprs]-|hf_|npm_|pypi-))[A-Za-z0-9_-]{6,}/g, "$1***REDACTED***")
    .replace(/((?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^:\s/]+:)[^@\s/]+(@)/gi, "$1***REDACTED***$2");
}
