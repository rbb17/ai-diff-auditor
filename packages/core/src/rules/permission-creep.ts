import type { DiffFile, Finding } from "../types.js";

const CHECKS: Array<{
  ruleId: Finding["ruleId"];
  severity: Finding["severity"];
  re: RegExp;
  message: string;
  suggestion: string;
  skipInTests?: boolean;
}> = [
  {
    ruleId: "tls-verification-disabled",
    severity: "blocker",
    re: /NODE_TLS_REJECT_UNAUTHORIZED\s*[:=]\s*['"]?0['"]?|rejectUnauthorized\s*:\s*false|\bverify\s*=\s*False\b|\bssl_verify\s*[:=]\s*false\b|InsecureSkipVerify\s*:\s*true|ssl\._create_unverified_context|ssl\.CERT_NONE|\bcurl\s+[^\n]*\s(?:-[a-zA-Z]*k|--insecure)\b|\bwget\s+[^\n]*--no-check-certificate\b/,
    message: "TLS certificate verification disabled in added code",
    suggestion: "Restore certificate validation or provide the proper CA bundle.",
  },
  {
    ruleId: "unsafe-bind-all-interfaces",
    severity: "warning",
    re: /(?:--host(?:=|\s+)0\.0\.0\.0\b|\bHOST\s*=\s*0\.0\.0\.0\b|\bhost\s*[:=]\s*['"]0\.0\.0\.0['"]|['"]0\.0\.0\.0['"](?!\/))/,
    message: "Service or socket bound to 0.0.0.0 (all network interfaces)",
    suggestion: "Bind to 127.0.0.1 for local-only services unless external network exposure is intended.",
    skipInTests: true,
  },
  {
    ruleId: "wildcard-cors",
    severity: "warning",
    re: /Access-Control-Allow-Origin[^;\n]*['"]\*['"]|Access-Control-Allow-Origin\s*:\s*\*|(?:allow_origins|allowedOrigins)\s*[:=]\s*\[[^\]]*['"]\*['"][^\]]*\]|\borigin\s*:\s*['"]\*['"]/,
    message: "Wildcard CORS origin ('*') introduced",
    suggestion: "Restrict CORS origins to explicit trusted origins.",
  },
  {
    ruleId: "dangerous-permission-flag",
    severity: "blocker",
    // ai-audit-ignore: dangerous-permission-flag
    re: /\bchmod\s+(?:-[a-zA-Z]+\s+)*(?:0?777|a\+rwx)\b|0[oO]?777|--dangerously-skip-permissions\b|--no-verify\b|--allow-all\b/,
    message: "Overly permissive file mode or safety-bypass flag added",
    suggestion: "Use least-privilege permissions (e.g. 0700/0600) and remove safety bypass flags.",
  },
  {
    ruleId: "unsafe-shell-or-eval",
    severity: "warning",
    re: /\bshell\s*[:=]\s*(?:True|true)\b|\bnew\s+Function\s*\(|(?<![.\w$])\beval\s*\(|\bos\.system\s*\(|\b(?:child_process\.)?execSync?\s*\(/,
    message: "Dynamic code evaluation or shell execution added",
    suggestion: "Use argument arrays (`execFile` / `subprocess.run([...], shell=False)`) instead of shell interpolation or eval.",
    skipInTests: true,
  },
];

const TEST_OR_DOC_RE =
  /\.(?:md|mdx|txt)$|(?:^|\/)(?:tests?|__tests__|specs?|fixtures)\/|\.(?:test|spec)\.(?:[cm]?[jt]sx?|py)$|_test\.(?:py|go)$|test_[^/]+\.py$/i;

const DOC_FILE_RE = /\.(?:md|mdx|txt)$/i;

function isCommentLine(trimmed: string): boolean {
  return (
    !trimmed ||
    trimmed.startsWith("//") ||
    trimmed.startsWith("#") ||
    trimmed.startsWith("/*") ||
    trimmed.startsWith("* ")
  );
}

export function checkPermissionCreep(file: DiffFile): Finding[] {
  const findings: Finding[] = [];
  if (DOC_FILE_RE.test(file.path)) {
    return findings;
  }
  const isTest = TEST_OR_DOC_RE.test(file.path);

  for (const hunk of file.hunks) {
    for (const entry of hunk.lines) {
      if (entry.type !== "add") continue;
      const trimmed = entry.content.trim();
      if (isCommentLine(trimmed)) continue;

      const lineNum = Math.max(1, entry.newLineNumber ?? hunk.newStart);
      for (const check of CHECKS) {
        if (check.skipInTests && isTest) continue;
        if (check.re.test(entry.content)) {
          findings.push({
            ruleId: check.ruleId,
            category: "permission-creep",
            severity: check.severity,
            filePath: file.path,
            line: lineNum,
            message: check.message,
            snippet: trimmed,
            suggestion: check.suggestion,
          });
        }
      }
    }
  }

  return findings;
}
