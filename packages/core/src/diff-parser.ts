import type { DiffFile, DiffHunk, DiffLine } from "./types.js";

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;

/**
 * Unquotes a git C-escaped path (e.g. `"a/my \"file\"\303\251.ts"` -> `a/my "file"é.ts`).
 */
export function unquoteGitPath(raw: string): string {
  const trimmed = raw.trim();
  if (!(trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2)) {
    return trimmed;
  }

  const inner = trimmed.slice(1, -1);
  const bytes: number[] = [];
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (ch !== "\\") {
      bytes.push(...Buffer.from(ch, "utf8"));
      continue;
    }
    const next = inner[i + 1];
    if (next === undefined) {
      bytes.push(0x5c);
      break;
    }
    if (/[0-7]/.test(next)) {
      const oct = inner.slice(i + 1, i + 4).match(/^[0-7]{1,3}/)?.[0];
      if (oct) {
        bytes.push(Number.parseInt(oct, 8));
        i += oct.length;
        continue;
      }
    }
    i += 1;
    switch (next) {
      case "n":
        bytes.push(0x0a);
        break;
      case "r":
        bytes.push(0x0d);
        break;
      case "t":
        bytes.push(0x09);
        break;
      case "b":
        bytes.push(0x08);
        break;
      case "f":
        bytes.push(0x0c);
        break;
      case "a":
        bytes.push(0x07);
        break;
      case "v":
        bytes.push(0x0b);
        break;
      case "\\":
        bytes.push(0x5c);
        break;
      case '"':
        bytes.push(0x22);
        break;
      default:
        bytes.push(...Buffer.from(next, "utf8"));
    }
  }
  return Buffer.from(bytes).toString("utf8");
}

function stripDiffPrefix(rawPath: string): string | null {
  const trimmed = rawPath.trim();
  if (trimmed === "/dev/null") {
    return null;
  }
  const unquoted = unquoteGitPath(trimmed);
  if (/^[abiwco]\//.test(unquoted)) {
    return unquoted.slice(2);
  }
  return unquoted;
}

function parseDiffGitHeader(line: string): { oldPath: string | null; newPath: string | null } {
  const rest = line.slice("diff --git ".length);
  const tokens: string[] = [];
  let i = 0;

  while (i < rest.length && tokens.length < 2) {
    while (i < rest.length && rest[i] === " ") i += 1;
    if (i >= rest.length) break;

    if (rest[i] === '"') {
      let end = i + 1;
      while (end < rest.length) {
        if (rest[end] === "\\") {
          end += 2;
        } else if (rest[end] === '"') {
          end += 1;
          break;
        } else {
          end += 1;
        }
      }
      tokens.push(rest.slice(i, end));
      i = end;
    } else {
      // Unquoted: if this is the first token, look for ` b/` boundary only if no quotes follow
      if (tokens.length === 0) {
        const quotedSecond = rest.indexOf(' "b/', i);
        if (quotedSecond !== -1) {
          tokens.push(rest.slice(i, quotedSecond));
          i = quotedSecond + 1;
          continue;
        }
        // Try symmetric split when filenames match (common case)
        const parts = rest.slice(i);
        const mid = Math.floor(parts.length / 2);
        if (parts.length >= 5 && parts[mid] === " " && parts.slice(0, mid).slice(2) === parts.slice(mid + 1).slice(2)) {
          tokens.push(parts.slice(0, mid), parts.slice(mid + 1));
          break;
        }
        const splitIdx = rest.indexOf(" b/", i);
        if (splitIdx !== -1) {
          tokens.push(rest.slice(i, splitIdx));
          i = splitIdx + 1;
          continue;
        }
      }
      tokens.push(rest.slice(i));
      break;
    }
  }

  return {
    oldPath: tokens[0] ? stripDiffPrefix(tokens[0]) : null,
    newPath: tokens[1] ? stripDiffPrefix(tokens[1]) : null,
  };
}

/**
 * Parses a standard unified `git diff` string into structured file, hunk, and line records.
 */
export function parseUnifiedDiff(diffText: string): DiffFile[] {
  if (!diffText.trim()) {
    return [];
  }

  const lines = diffText.split(/\r?\n/);
  const files: DiffFile[] = [];
  let currentFile: DiffFile | null = null;
  let currentHunk: DiffHunk | null = null;
  let oldLine = 0;
  let newLine = 0;

  const flushFile = () => {
    if (currentFile) {
      files.push(currentFile);
      currentFile = null;
      currentHunk = null;
    }
  };

  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx];

    if (line.startsWith("diff --git ")) {
      flushFile();
      const { oldPath, newPath } = parseDiffGitHeader(line);
      currentFile = {
        oldPath,
        newPath,
        path: newPath ?? oldPath ?? "",
        status: "modified",
        isBinary: false,
        hunks: [],
      };
      continue;
    }

    if (!currentFile) {
      continue;
    }

    // Only parse file-level headers before the first hunk (or between hunks) so
    // hunk lines like `--- sql comment` or `+++ counter` are never misread as paths.
    if (!currentHunk) {
      if (line.startsWith("new file mode ")) {
        currentFile.status = "added";
        continue;
      }
      if (line.startsWith("deleted file mode ")) {
        currentFile.status = "deleted";
        continue;
      }
      if (line.startsWith("rename from ")) {
        currentFile.status = "renamed";
        currentFile.oldPath = unquoteGitPath(line.slice("rename from ".length));
        continue;
      }
      if (line.startsWith("rename to ")) {
        currentFile.status = "renamed";
        currentFile.newPath = unquoteGitPath(line.slice("rename to ".length));
        currentFile.path = currentFile.newPath;
        continue;
      }
      if (line.startsWith("Binary files ") || line === "GIT binary patch") {
        currentFile.isBinary = true;
        continue;
      }
      if (line.startsWith("--- ")) {
        const parsed = stripDiffPrefix(line.slice(4));
        if (parsed === null) {
          currentFile.status = "added";
        }
        currentFile.oldPath = parsed;
        continue;
      }
      if (line.startsWith("+++ ")) {
        const parsed = stripDiffPrefix(line.slice(4));
        if (parsed === null) {
          currentFile.status = "deleted";
        } else {
          currentFile.path = parsed;
        }
        currentFile.newPath = parsed;
        continue;
      }
    }

    const hunkMatch = HUNK_HEADER_RE.exec(line);
    if (hunkMatch) {
      oldLine = Number.parseInt(hunkMatch[1], 10);
      const oldCount = hunkMatch[2] !== undefined ? Number.parseInt(hunkMatch[2], 10) : 1;
      newLine = Number.parseInt(hunkMatch[3], 10);
      const newCount = hunkMatch[4] !== undefined ? Number.parseInt(hunkMatch[4], 10) : 1;
      currentHunk = {
        oldStart: oldLine,
        oldCount,
        newStart: newLine,
        newCount,
        header: line,
        lines: [],
      };
      currentFile.hunks.push(currentHunk);
      continue;
    }

    if (!currentHunk) {
      continue;
    }

    if (line.startsWith("\\ No newline at end of file")) {
      continue;
    }

    if (line.startsWith("+")) {
      const diffLine: DiffLine = {
        type: "add",
        content: line.slice(1),
        oldLineNumber: null,
        newLineNumber: newLine,
      };
      currentHunk.lines.push(diffLine);
      newLine += 1;
    } else if (line.startsWith("-")) {
      const diffLine: DiffLine = {
        type: "del",
        content: line.slice(1),
        oldLineNumber: oldLine,
        newLineNumber: null,
      };
      currentHunk.lines.push(diffLine);
      oldLine += 1;
    } else if (line.startsWith(" ")) {
      const diffLine: DiffLine = {
        type: "context",
        content: line.slice(1),
        oldLineNumber: oldLine,
        newLineNumber: newLine,
      };
      currentHunk.lines.push(diffLine);
      oldLine += 1;
      newLine += 1;
    } else if (line === "" && idx < lines.length - 1 && !lines[idx + 1].startsWith("diff --git ")) {
      // Blank context line whose single leading space was stripped
      const diffLine: DiffLine = {
        type: "context",
        content: "",
        oldLineNumber: oldLine,
        newLineNumber: newLine,
      };
      currentHunk.lines.push(diffLine);
      oldLine += 1;
      newLine += 1;
    }
  }

  flushFile();
  return files;
}
