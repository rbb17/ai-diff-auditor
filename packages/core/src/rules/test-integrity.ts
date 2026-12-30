import type { DiffFile, Finding } from "../types.js";

const TEST_FILE_RE =
  /(?:^|\/)(?:tests?|__tests__|specs?|fixtures)\/|\.(?:test|spec)\.(?:[cm]?[jt]sx?|py)$|(?:_tests?|Test|Tests)\.(?:py|go|java|php|cs)$|test_[^/]+\.py$|conftest\.py$/i;

const SKIP_PATTERNS: Array<{ re: RegExp; label: string }> = [
  { re: /\b(?:it|test|describe|context|suite)\.(?:skip|only|fixme)(?:\.each|\.if)?\s*\(/, label: "JS/TS skip/only marker" },
  { re: /\b(?:xit|xtest|xdescribe|fit|fdescribe)\s*\(/, label: "JS/TS x/f test marker" },
  { re: /@pytest\.mark\.skip(?:if)?\b|\bpytest\.skip\s*\(/, label: "pytest skip marker" },
  { re: /@unittest\.skip(?:If|Unless)?\b|\bself\.skipTest\s*\(/, label: "unittest skip marker" },
  { re: /\bt\.Skip(?:f|Now)?\s*\(/, label: "Go t.Skip()" },
];

const ASSERTION_RE =
  /\b(?:expect|assert|assertEqual|assertNotEqual|assertTrue|assertFalse|assertRaises|assertIn|assertIsNone|self\.assert\w*|pytest\.raises|require\.\w+|assert\.\w+)\s*\(|\bassert\s+[^=]/;

const EMPTY_CATCH_SINGLE_LINE_RE =
  /\bcatch\s*(?:\([^)]*\))?\s*\{\s*(?:\/\/[^\n]*)?\s*\}|\.catch\(\s*\(\s*\)\s*=>\s*(?:\{\s*\}|null|undefined)\s*\)|\bexcept(?:\s+[^:\n]+)?:\s*(?:pass|\.\.\.)\s*(?:#.*)?$/;

function isCommentLine(trimmed: string): boolean {
  return trimmed.startsWith("//") || trimmed.startsWith("#") || trimmed.startsWith("/*") || trimmed.startsWith("* ");
}

const DOC_FILE_RE = /\.(?:md|mdx|txt)$/i;

export function checkTestIntegrity(file: DiffFile): Finding[] {
  const findings: Finding[] = [];
  if (DOC_FILE_RE.test(file.path)) {
    return findings;
  }
  const isTestFile = TEST_FILE_RE.test(file.path);

  for (const hunk of file.hunks) {
    let addedAssertions = 0;
    const deletedAssertions: Array<{ line: number; content: string }> = [];
    let currentNewLine = Math.max(1, hunk.newStart);

    for (let i = 0; i < hunk.lines.length; i += 1) {
      const entry = hunk.lines[i];

      if (entry.type === "context" && entry.newLineNumber !== null) {
        currentNewLine = entry.newLineNumber;
      }

      if (entry.type === "add") {
        const lineNum = Math.max(1, entry.newLineNumber ?? currentNewLine);
        currentNewLine = lineNum;
        const trimmed = entry.content.trim();
        const commented = isCommentLine(trimmed);

        if (isTestFile && !commented) {
          for (const pattern of SKIP_PATTERNS) {
            if (pattern.re.test(entry.content)) {
              findings.push({
                ruleId: "test-skip-added",
                category: "test-integrity",
                severity: "blocker",
                filePath: file.path,
                line: lineNum,
                message: `Added ${pattern.label} in diff`,
                snippet: trimmed,
                suggestion: "Fix the underlying failing assertion or test setup instead of skipping/isolating tests.",
              });
              break;
            }
          }
          if (ASSERTION_RE.test(entry.content)) {
            addedAssertions += 1;
          }
        }

        if (!commented) {
          if (EMPTY_CATCH_SINGLE_LINE_RE.test(trimmed)) {
            findings.push({
              ruleId: "empty-error-swallow",
              category: "test-integrity",
              severity: "warning",
              filePath: file.path,
              line: lineNum,
              message: "Added empty error handler that silently swallows failures",
              snippet: trimmed,
              suggestion: "Log, rethrow, or explicitly handle the expected error.",
            });
          } else if (/\bcatch\s*(?:\([^)]*\))?\s*\{\s*$/.test(trimmed)) {
            // Check multiline empty catch { // optional comment \n }
            let j = i + 1;
            while (
              j < hunk.lines.length &&
              hunk.lines[j].type === "add" &&
              (hunk.lines[j].content.trim() === "" || hunk.lines[j].content.trim().startsWith("//"))
            ) {
              j += 1;
            }
            if (j < hunk.lines.length && hunk.lines[j].type === "add" && hunk.lines[j].content.trim() === "}") {
              findings.push({
                ruleId: "empty-error-swallow",
                category: "test-integrity",
                severity: "warning",
                filePath: file.path,
                line: lineNum,
                message: "Added multiline empty catch block that silently swallows failures",
                snippet: trimmed,
                suggestion: "Log, rethrow, or explicitly handle the expected error.",
              });
            }
          } else if (/\bexcept\b[^:]*:\s*$/.test(trimmed) || (trimmed === "):" && i > 0)) {
            const next = hunk.lines[i + 1];
            if (next?.type === "add" && /^(?:pass|\.\.\.)(?:\s*#.*)?$/.test(next.content.trim())) {
              findings.push({
                ruleId: "empty-error-swallow",
                category: "test-integrity",
                severity: "warning",
                filePath: file.path,
                line: lineNum,
                message: "Added Python except block that immediately executes pass/...",
                snippet: `${trimmed} ${next.content.trim()}`,
                suggestion: "Handle or re-raise the exception explicitly.",
              });
            }
          }
        }
      } else if (entry.type === "del" && isTestFile && file.status !== "deleted") {
        if (!isCommentLine(entry.content.trim()) && ASSERTION_RE.test(entry.content)) {
          deletedAssertions.push({
            line: Math.max(1, currentNewLine),
            content: entry.content.trim(),
          });
        }
      }
    }

    if (isTestFile && deletedAssertions.length > addedAssertions) {
      findings.push({
        ruleId: "test-assertions-deleted",
        category: "test-integrity",
        severity: "blocker",
        filePath: file.path,
        line: deletedAssertions[0].line,
        message: `Net removal of ${deletedAssertions.length - addedAssertions} test assertion(s) (${deletedAssertions.length} removed, ${addedAssertions} added) in this hunk`,
        snippet: deletedAssertions[0].content,
        suggestion: "Verify test coverage was not silently weakened to make checks pass.",
      });
    }
  }

  return findings;
}
