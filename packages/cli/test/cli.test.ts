import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const CLI_BIN = path.resolve(import.meta.dirname, "../dist/index.js");
const tempDirs: string[] = [];

function makeTempRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-diff-auditor-cli-"));
  tempDirs.push(dir);
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ dependencies: { zod: "^3.0.0" } }));
  fs.writeFileSync(path.join(dir, "app.ts"), 'import { z } from "zod";\nexport const ok = z.string();\n');
  execFileSync("git", ["add", "."], { cwd: dir });
  execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir });
  return dir;
}

function runCli(args: string[], cwd: string) {
  return spawnSync("node", [CLI_BIN, ...args, "--cwd", cwd], { encoding: "utf8" });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("ai-diff-auditor CLI", () => {
  it("audits untracked files in --working mode and catches .env / blockers", () => {
    const repo = makeTempRepo();
    fs.writeFileSync(path.join(repo, ".env.local"), "SECRET=123\n");

    const res = runCli(["--working", "--format", "json"], repo);
    expect(res.status).toBe(1);
    const parsed = JSON.parse(res.stdout);
    expect(parsed.summary.blockers).toBe(1);
    expect(parsed.findings[0].ruleId).toBe("env-file-added");
  });

  it("separates --staged from unstaged changes and honors --fail-on levels", () => {
    const repo = makeTempRepo();
    fs.writeFileSync(path.join(repo, "server.ts"), 'export const host = "0.0.0.0";\n');
    execFileSync("git", ["add", "server.ts"], { cwd: repo });
    fs.writeFileSync(path.join(repo, "app.ts"), 'import { nope } from "fake-pkg";\n');

    const stagedWarnOnly = runCli(["--staged", "--fail-on", "blocker"], repo);
    expect(stagedWarnOnly.status).toBe(0);
    expect(stagedWarnOnly.stdout).toContain("unsafe-bind-all-interfaces");

    const stagedFailWarn = runCli(["--staged", "--fail-on", "warning"], repo);
    expect(stagedFailWarn.status).toBe(1);

    const workingBlocker = runCli(["--working", "--format", "sarif"], repo);
    expect(workingBlocker.status).toBe(1);
    expect(JSON.parse(workingBlocker.stdout).version).toBe("2.1.0");
  });

  it("loads .ai-audit.json from repoRoot even when invoked from a subdirectory", () => {
    const repo = makeTempRepo();
    const sub = path.join(repo, "packages", "sub");
    fs.mkdirSync(sub, { recursive: true });
    fs.writeFileSync(path.join(repo, ".ai-audit.json"), JSON.stringify({ disabledRules: ["unsafe-bind-all-interfaces"] }));
    fs.writeFileSync(path.join(sub, "srv.ts"), 'export const host = "0.0.0.0";\n');

    const res = runCli(["--working", "--fail-on", "warning"], sub);
    expect(res.status).toBe(0);
    expect(res.stdout).toContain("clean");
  });

  it("rejects git flag injection via --ref and missing arg values with exit 2", () => {
    const repo = makeTempRepo();
    const inject = runCli(["--ref", "--output=/tmp/pwn"], repo);
    expect(inject.status).toBe(2);

    const missing = spawnSync("node", [CLI_BIN, "--ref"], { cwd: repo, encoding: "utf8" });
    expect(missing.status).toBe(2);
  });

  it("blocks symlink traversal outside repoRoot when resolving imports", () => {
    const repo = makeTempRepo();
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "outside-secret-"));
    tempDirs.push(outsideDir);
    fs.writeFileSync(path.join(outsideDir, "secret.ts"), "export const x = 1;\n");
    fs.symlinkSync(path.join(outsideDir, "secret.ts"), path.join(repo, "linked.ts"));
    fs.writeFileSync(path.join(repo, "app.ts"), 'import { x } from "./linked.js";\nexport const y = x;\n');

    const res = runCli(["--working", "--format", "json"], repo);
    expect(res.status).toBe(1);
    const parsed = JSON.parse(res.stdout);
    expect(parsed.findings.some((f: { ruleId: string }) => f.ruleId === "broken-relative-import")).toBe(true);
  });
});
