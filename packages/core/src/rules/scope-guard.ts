import type { DiffFile, Finding } from "../types.js";

const DEBUG_ARTIFACT_RE =
  /\bconsole\.(?:log|debug)\s*\(\s*['"`](?:DEBUG|HERE|TRACE|FIXME)\b|\bprint\s*\(\s*f?['"`](?:DEBUG|HERE|TRACE|FIXME)\b|^\s*debugger\s*;?\s*$|\b(?:pdb\.set_trace|breakpoint)\s*\(\s*\)|\bTODO:\s*implement\b/i;

const DOC_FILE_RE = /\.(?:md|mdx|txt)$/i;

export function checkScopeGuard(file: DiffFile): Finding[] {
  const findings: Finding[] = [];
  if (file.status === "deleted") {
    return findings;
  }

  const isDocFile = DOC_FILE_RE.test(file.path);
  let deletedDocLines = 0;
  let addedDocLines = 0;
  let firstDeletedDocLine = 1;
  let currentNewLine = 1;

  for (const hunk of file.hunks) {
    currentNewLine = Math.max(1, hunk.newStart);

    for (const entry of hunk.lines) {
      if (entry.type === "context" && entry.newLineNumber !== null) {
        currentNewLine = entry.newLineNumber;
        continue;
      }

      if (entry.type === "add") {
        const lineNum = Math.max(1, entry.newLineNumber ?? currentNewLine);
        currentNewLine = lineNum;
        const trimmed = entry.content.trim();

        if (!isDocFile && DEBUG_ARTIFACT_RE.test(entry.content)) {
          findings.push({
            ruleId: "leftover-debug-artifact",
            category: "scope-guard",
            severity: "info",
            filePath: file.path,
            line: lineNum,
            message: "Leftover AI debug statement or unimplemented TODO placeholder",
            snippet: trimmed,
            suggestion: "Remove temporary debug output or complete the TODO before committing.",
          });
        }

        if (
          !isDocFile &&
          (trimmed.startsWith("/**") ||
            trimmed.startsWith("* ") ||
            trimmed.startsWith('"""') ||
            trimmed.startsWith("///"))
        ) {
          addedDocLines += 1;
        }
      } else if (entry.type === "del" && !isDocFile) {
        const trimmed = entry.content.trim();
        if (
          trimmed.startsWith("/**") ||
          trimmed.startsWith("* ") ||
          trimmed.startsWith('"""') ||
          trimmed.startsWith("///")
        ) {
          if (deletedDocLines === 0) {
            firstDeletedDocLine = Math.max(1, currentNewLine);
          }
          deletedDocLines += 1;
        }
      }
    }
  }

  const netDeletedDocLines = deletedDocLines - addedDocLines;
  if (netDeletedDocLines >= 8) {
    findings.push({
      ruleId: "silent-doc-or-code-deletion",
      category: "scope-guard",
      severity: "warning",
      filePath: file.path,
      line: firstDeletedDocLine,
      message: `Net deletion of ${netDeletedDocLines} documentation/comment lines — verify unrelated docstrings weren't dropped`,
      snippet: `${deletedDocLines} doc lines removed, ${addedDocLines} added`,
      suggestion: "Preserve existing docstrings and comments unrelated to your change.",
    });
  }

  return findings;
}
