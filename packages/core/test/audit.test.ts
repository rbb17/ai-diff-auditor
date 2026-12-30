import { describe, expect, it } from "vitest";
import { auditDiff, formatJsonReport, formatSarifReport, formatTextReport, parseUnifiedDiff } from "../src/index.js";

function makeCtx(files: Record<string, string> = {}) {
  return {
    repoRoot: "/repo",
    config: {},
    fileExists: (rel: string) => Object.prototype.hasOwnProperty.call(files, rel),
    readFile: (rel: string) => files[rel] ?? null,
  };
}

describe("parseUnifiedDiff", () => {
  it("tracks multi-file hunks, binary files, and added line numbers", () => {
    const diff = [
      "diff --git a/src/app.ts b/src/app.ts",
      "index 1111111..2222222 100644",
      "--- a/src/app.ts",
      "+++ b/src/app.ts",
      "@@ -10,2 +10,3 @@ export function run() {",
      "   const ok = true;",
      "+  const added = 123;",
      " }",
      "diff --git a/logo.png b/logo.png",
      "Binary files a/logo.png and b/logo.png differ",
    ].join("\n");

    const files = parseUnifiedDiff(diff);
    expect(files).toHaveLength(2);
    expect(files[0].path).toBe("src/app.ts");
    expect(files[0].hunks[0].lines[1]).toEqual({
      type: "add",
      content: "  const added = 123;",
      oldLineNumber: null,
      newLineNumber: 11,
    });
    expect(files[1].isBinary).toBe(true);
  });

  it("handles quoted paths with spaces, renames, deletions, no-newline markers, and ---/+++ inside hunks", () => {
    const diff = [
      'diff --git "a/dir with spaces/my \\"file\\".ts" "b/dir with spaces/my \\"file\\".ts"',
      '--- "a/dir with spaces/my \\"file\\".ts"',
      '+++ "b/dir with spaces/my \\"file\\".ts"',
      "@@ -1,3 +1,4 @@",
      "--- old sql comment",
      "+++counter;",
      "\\ No newline at end of file",
      "+const x = 1;",
      "diff --git a/old.ts b/new.ts",
      "similarity index 100%",
      "rename from old.ts",
      "rename to new.ts",
      "diff --git a/tests/dead.test.ts b/tests/dead.test.ts",
      "deleted file mode 100644",
      "--- a/tests/dead.test.ts",
      "+++ /dev/null",
      "@@ -1,2 +0,0 @@",
      "-expect(1).toBe(1);",
    ].join("\n");

    const files = parseUnifiedDiff(diff);
    expect(files).toHaveLength(3);
    expect(files[0].path).toBe('dir with spaces/my "file".ts');
    expect(files[0].hunks[0].lines.map((l) => l.type)).toEqual(["del", "add", "add"]);
    expect(files[1].status).toBe("renamed");
    expect(files[1].path).toBe("new.ts");
    expect(files[2].status).toBe("deleted");
    expect(files[2].newPath).toBeNull();
  });
});

describe("test-integrity rules", () => {
  it("flags added test skips/only (JS, pytest, unittest, Go) only in test files", () => {
    const diff = [
      "diff --git a/tests/auth.test.ts b/tests/auth.test.ts",
      "--- a/tests/auth.test.ts",
      "+++ b/tests/auth.test.ts",
      "@@ -1,2 +1,4 @@",
      "+it.skip('verifies token', () => {",
      "+test.only('focuses', () => {",
      "diff --git a/tests/test_api.py b/tests/test_api.py",
      "--- a/tests/test_api.py",
      "+++ b/tests/test_api.py",
      "@@ -1,2 +1,3 @@",
      "+@pytest.mark.skip(reason='flaky')",
      "diff --git a/src/docs.ts b/src/docs.ts",
      "--- a/src/docs.ts",
      "+++ b/src/docs.ts",
      "@@ -1,1 +1,2 @@",
      "+// it.skip('comment in non-test file')",
    ].join("\n");

    const res = auditDiff(diff, makeCtx());
    expect(res.findings.filter((f) => f.ruleId === "test-skip-added")).toHaveLength(3);
  });

  it("flags net-deleted assertions in modified tests but allows deleted test files and 1-for-1 replacements", () => {
    const diff = [
      "diff --git a/src/policy.test.ts b/src/policy.test.ts",
      "--- a/src/policy.test.ts",
      "+++ b/src/policy.test.ts",
      "@@ -4,3 +4,2 @@",
      "-  expect(decision.localOnly).toBe(true);",
      "-  expect(decision.candidates).toEqual(['local']);",
      "+  expect(decision.ok).toBe(true);",
      "diff --git a/src/replaced.test.ts b/src/replaced.test.ts",
      "--- a/src/replaced.test.ts",
      "+++ b/src/replaced.test.ts",
      "@@ -4,2 +4,2 @@",
      "-  expect(oldVal).toBe(1);",
      "+  expect(newVal).toBe(2);",
      "diff --git a/tests/removed.test.ts b/tests/removed.test.ts",
      "deleted file mode 100644",
      "--- a/tests/removed.test.ts",
      "+++ /dev/null",
      "@@ -1,2 +0,0 @@",
      "-  expect(1).toBe(1);",
    ].join("\n");

    const res = auditDiff(diff, makeCtx());
    expect(res.findings).toHaveLength(1);
    expect(res.findings[0].filePath).toBe("src/policy.test.ts");
    expect(res.findings[0].ruleId).toBe("test-assertions-deleted");
  });

  it("flags single-line and multiline empty catch and Python except-pass handlers", () => {
    const diff = [
      "diff --git a/src/worker.ts b/src/worker.ts",
      "--- a/src/worker.ts",
      "+++ b/src/worker.ts",
      "@@ -1,1 +1,6 @@",
      "+try { run(); } catch (err) {}",
      "+try { run(); } catch (err) {",
      "+  // ignored",
      "+}",
      "+promise.catch(() => {});",
      "diff --git a/src/worker.py b/src/worker.py",
      "--- a/src/worker.py",
      "+++ b/src/worker.py",
      "@@ -1,1 +1,3 @@",
      "+except Exception:",
      "+    pass",
    ].join("\n");

    const res = auditDiff(diff, makeCtx());
    expect(res.findings.filter((f) => f.ruleId === "empty-error-swallow")).toHaveLength(4);
  });
});

describe("permission-creep rules", () => {
  it("catches TLS disable, 0.0.0.0, comma-separated wildcard CORS, chmod 777, shell=True; ignores model.eval() and || true", () => {
    const diff = [
      "diff --git a/src/client.py b/src/client.py",
      "--- a/src/client.py",
      "+++ b/src/client.py",
      "@@ -1,1 +1,5 @@",
      "+r = requests.get(url, verify=False)",
      "+subprocess.run(cmd, shell=True)",
      "+app.run(host='0.0.0.0')",
      "+model.eval()",
      "diff --git a/scripts/setup.sh b/scripts/setup.sh",
      "--- a/scripts/setup.sh",
      "+++ b/scripts/setup.sh",
      "@@ -1,1 +1,3 @@",
      "+chmod 777 /tmp/work",
      "+grep foo bar || true",
      "diff --git a/src/server.ts b/src/server.ts",
      "--- a/src/server.ts",
      "+++ b/src/server.ts",
      "@@ -1,1 +1,2 @@",
      "+res.setHeader('Access-Control-Allow-Origin', '*');",
    ].join("\n");

    const res = auditDiff(diff, makeCtx({ "pyproject.toml": '[project]\ndependencies = ["requests"]\n' }));
    const ids = res.findings.map((f) => f.ruleId);
    expect(ids).toContain("tls-verification-disabled");
    expect(ids).toContain("unsafe-shell-or-eval");
    expect(ids).toContain("unsafe-bind-all-interfaces");
    expect(ids).toContain("dangerous-permission-flag");
    expect(ids).toContain("wildcard-cors");
    expect(res.findings).toHaveLength(5);
  });
});

describe("phantom-import rules", () => {
  it("flags undeclared npm, multiline imports, import type, and broken relative imports; honors workspaces & aliases", () => {
    const diff = [
      "diff --git a/packages/app/src/handler.ts b/packages/app/src/handler.ts",
      "--- a/packages/app/src/handler.ts",
      "+++ b/packages/app/src/handler.ts",
      "@@ -1,1 +1,10 @@",
      "+import fs from 'node:fs';",
      "+import type { ZodType } from 'zod';",
      "+import { rootDep } from 'hoisted-root-pkg';",
      "+import { aliasMod } from '@app/shared';",
      "+import { magic } from 'hallucinated-ai-helper';",
      "+import {",
      "+  ghostFn,",
      "+} from 'multiline-phantom-pkg';",
      "+import { missing } from './does-not-exist.js';",
      "+import { existing } from './helper.js';",
    ].join("\n");

    const ctx = makeCtx({
      "package.json": JSON.stringify({ devDependencies: { "hoisted-root-pkg": "^1.0.0" } }),
      "tsconfig.json": JSON.stringify({ compilerOptions: { paths: { "@app/*": ["packages/app/src/*"] } } }),
      "packages/app/package.json": JSON.stringify({ dependencies: { zod: "^3.23.0" } }),
      "packages/app/src/helper.ts": "export const existing = 1;",
    });

    const res = auditDiff(diff, ctx);
    expect(res.findings.map((f) => f.ruleId)).toEqual([
      "phantom-dependency-import",
      "phantom-dependency-import",
      "broken-relative-import",
    ]);
  });

  it("handles Python stdlib, PyPI aliases (PyYAML->yaml), multi-module imports, and pyproject.toml metadata cleanly", () => {
    const diff = [
      "diff --git a/app.py b/app.py",
      "--- a/app.py",
      "+++ b/app.py",
      "@@ -1,1 +1,4 @@",
      "+import json, bisect",
      "+import yaml",
      "+import local_utils",
      "+import os, super_fake_llm_sdk",
    ].join("\n");

    const ctx = makeCtx({
      "pyproject.toml": '[project]\nlicense = "MIT"\ndependencies = ["PyYAML>=6.0"]\n',
      "local_utils.py": "def ok(): pass\n",
    });

    const res = auditDiff(diff, ctx);
    expect(res.findings).toHaveLength(1);
    expect(res.findings[0].ruleId).toBe("phantom-dependency-import");
    expect(res.findings[0].message).toContain("super_fake_llm_sdk");
  });
});

describe("scope-guard and secret-leak rules", () => {
  it("flags binary/text .env additions, redacts multiple tokens + PEM keys, and detects escaped Windows paths", () => {
    const fakeSk = ["sk", "proj", "abcdefghijklmnop1234567890"].join("-");
    const fakeGh = ["ghp", "1234567890abcdefghij123456"].join("_");
    const diff = [
      "diff --git a/.env.local b/.env.local",
      "new file mode 100644",
      "Binary files /dev/null and b/.env.local differ",
      "diff --git a/src/config.ts b/src/config.ts",
      "--- a/src/config.ts",
      "+++ b/src/config.ts",
      "@@ -1,9 +1,5 @@",
      "-/**",
      "- * Line 1",
      "- * Line 2",
      "- * Line 3",
      "- * Line 4",
      "- * Line 5",
      "- * Line 6",
      "- * Line 7",
      "- */",
      `+const creds = { a: "${fakeSk}", b: "${fakeGh}" };`,
      `+const pem = "-----BEGIN RSA PRIVATE KEY-----MIIEowIBAAKCAQEA";`,
      `+const win = "C:\\\\Users\\\\rohit\\\\secret.json";`,
      `+console.log("DEBUG here", win);`,
    ].join("\n");

    const res = auditDiff(diff, makeCtx({ "package.json": "{}" }));
    const ids = res.findings.map((f) => f.ruleId);
    expect(ids).toContain("env-file-added");
    expect(ids.filter((id) => id === "hardcoded-secret")).toHaveLength(2);
    expect(ids).toContain("hardcoded-local-path");
    expect(ids).toContain("leftover-debug-artifact");
    expect(ids).toContain("silent-doc-or-code-deletion");

    const secrets = res.findings.filter((f) => f.ruleId === "hardcoded-secret");
    expect(secrets[0].snippet).not.toContain("abcdefghijklmnop1234567890");
    expect(secrets[0].snippet).not.toContain("1234567890abcdefghij123456");
    expect(secrets[1].snippet).not.toContain("MIIEowIBAAKCAQEA");
  });
});

describe("suppressions, globs, and reporters", () => {
  it("handles inline same-line suppressions without bleeding to next line, plus glob ignorePaths and SARIF startLine >= 1", () => {
    const diff = [
      "diff --git a/dist/bundle.js b/dist/bundle.js",
      "--- a/dist/bundle.js",
      "+++ b/dist/bundle.js",
      "@@ -1,1 +1,2 @@",
      "+const host = '0.0.0.0';",
      "diff --git a/src/app.ts b/src/app.ts",
      "--- a/src/app.ts",
      "+++ b/src/app.ts",
      "@@ -1,1 +1,3 @@",
      "+const host = '0.0.0.0'; // ai-audit-ignore: unsafe-bind-all-interfaces trailing reason",
      "+const nextHost = '0.0.0.0';",
    ].join("\n");

    const res = auditDiff(diff, {
      repoRoot: "/repo",
      config: { ignorePaths: ["dist/**"] },
    });

    // Only line 2 (nextHost) should trigger; same-line suppression must not bleed to nextHost
    expect(res.findings).toHaveLength(1);
    expect(res.findings[0].line).toBe(2);

    const sarif = JSON.parse(formatSarifReport(res));
    expect(sarif.version).toBe("2.1.0");
    expect(sarif.runs[0].results[0].level).toBe("warning");
    expect(sarif.runs[0].results[0].locations[0].physicalLocation.region.startLine).toBeGreaterThanOrEqual(1);
    expect(formatTextReport(res)).toContain("1 finding(s)");
    expect(JSON.parse(formatJsonReport(res)).summary.warnings).toBe(1);
  });
});
