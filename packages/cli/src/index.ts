#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  auditDiff,
  buildUntrackedFileDiff,
  createSafeRepoAccess,
  formatJsonReport,
  formatSarifReport,
  formatTextReport,
  validateAuditConfig,
  type AuditConfig,
} from "@ai-diff-auditor/core";

const VERSION = "0.1.0";

interface CliOptions {
  mode: "staged" | "working" | "ref";
  ref?: string;
  format: "text" | "json" | "sarif";
  failOn: "blocker" | "warning" | "none";
  cwd: string;
}

function requireArgValue(argv: string[], index: number, flag: string): string {
  const val = argv[index + 1];
  if (!val || val.startsWith("-")) {
    throw new Error(`Missing value for ${flag}`);
  }
  return val;
}

function parseArgs(argv: string[]): CliOptions {
  const opts: CliOptions = {
    mode: "working",
    format: "text",
    failOn: "blocker",
    cwd: process.cwd(),
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--staged") {
      opts.mode = "staged";
    } else if (arg === "--working") {
      opts.mode = "working";
    } else if (arg === "--ref") {
      const refVal = requireArgValue(argv, i, "--ref");
      i += 1;
      opts.mode = "ref";
      opts.ref = refVal;
    } else if (arg === "--format") {
      const fmt = requireArgValue(argv, i, "--format");
      i += 1;
      if (fmt === "text" || fmt === "json" || fmt === "sarif") {
        opts.format = fmt;
      } else {
        throw new Error(`Unsupported format: ${fmt}`);
      }
    } else if (arg === "--fail-on") {
      const level = requireArgValue(argv, i, "--fail-on");
      i += 1;
      if (level === "blocker" || level === "warning" || level === "none") {
        opts.failOn = level;
      } else {
        throw new Error(`Unsupported --fail-on value: ${level}`);
      }
    } else if (arg === "--cwd") {
      const dir = requireArgValue(argv, i, "--cwd");
      i += 1;
      opts.cwd = path.resolve(dir);
    } else if (arg === "-v" || arg === "--version") {
      console.log(VERSION);
      process.exit(0);
    } else if (arg === "-h" || arg === "--help") {
      printHelp();
      process.exit(0);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  return opts;
}

function printHelp(): void {
  console.log(`ai-diff-auditor v${VERSION} — zero-cloud diff auditor for AI-generated changes

Usage:
  ai-diff-auditor [options]

Options:
  --staged              Audit staged git changes (for pre-commit hooks)
  --working             Audit all working tree + untracked changes against HEAD (default)
  --ref <range>         Audit a git diff range (e.g. origin/main...HEAD)
  --format <fmt>        Output format: text | json | sarif (default: text)
  --fail-on <level>     Exit 1 on: blocker | warning | none (default: blocker)
  --cwd <dir>           Repository directory (default: current directory)
  -v, --version         Print version
  -h, --help            Show help`);
}

function git(args: string[], cwd: string): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 20 * 1024 * 1024,
  });
}

function loadConfig(repoRoot: string): AuditConfig {
  const configPath = path.join(repoRoot, ".ai-audit.json");
  if (!fs.existsSync(configPath)) {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(configPath, "utf8"));
  } catch (err) {
    throw new Error(`Failed to parse ${configPath}: ${String(err)}`);
  }
  return validateAuditConfig(parsed, configPath);
}

const HARDENED_DIFF_FLAGS = ["--no-color", "--no-ext-diff", "--no-textconv", "--src-prefix=a/", "--dst-prefix=b/", "-U3"];

function collectUntrackedDiffs(repoRoot: string): string {
  const raw = git(["ls-files", "--others", "--exclude-standard", "-z"], repoRoot);
  if (!raw) return "";
  const chunks: string[] = [];
  for (const relPath of raw.split("\0")) {
    if (!relPath) continue;
    const patch = buildUntrackedFileDiff(repoRoot, relPath);
    if (patch) chunks.push(patch);
  }
  return chunks.join("\n");
}

function main(): void {
  const opts = parseArgs(process.argv.slice(2));
  const repoRoot = git(["rev-parse", "--show-toplevel"], opts.cwd).trim();
  const config = loadConfig(repoRoot);

  let diffText = "";
  if (opts.mode === "staged") {
    diffText = git(["diff", "--cached", ...HARDENED_DIFF_FLAGS], repoRoot);
  } else if (opts.mode === "ref" && opts.ref) {
    diffText = git(["diff", ...HARDENED_DIFF_FLAGS, "--end-of-options", opts.ref], repoRoot);
  } else {
    try {
      git(["rev-parse", "--verify", "HEAD"], repoRoot);
      diffText = git(["diff", "HEAD", ...HARDENED_DIFF_FLAGS], repoRoot);
    } catch {
      diffText = git(["diff", "--cached", ...HARDENED_DIFF_FLAGS], repoRoot);
    }
    const untracked = collectUntrackedDiffs(repoRoot);
    if (untracked) {
      diffText = `${diffText}\n${untracked}`;
    }
  }

  const safeAccess = createSafeRepoAccess(repoRoot);
  const result = auditDiff(diffText, {
    repoRoot,
    config,
    ...safeAccess,
  });

  if (opts.format === "json") {
    console.log(formatJsonReport(result));
  } else if (opts.format === "sarif") {
    console.log(formatSarifReport(result));
  } else {
    console.log(formatTextReport(result));
  }

  if (opts.failOn === "blocker" && result.summary.blockers > 0) {
    process.exit(1);
  }
  if (opts.failOn === "warning" && (result.summary.blockers > 0 || result.summary.warnings > 0)) {
    process.exit(1);
  }
}

try {
  main();
} catch (err) {
  console.error(`ai-diff-auditor error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(2);
}
