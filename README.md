# AI Diff Auditor

Zero-cloud, deterministic diff auditor for reviewing code written by AI coding agents (Codex, Antigravity, Cursor, Claude Code, OpenClaw) in VS Code and pre-commit hooks.

## What It Catches

- **Test Integrity (`test-integrity`):** Newly added `it.skip` / `it.only` / `@pytest.mark.skip`, net-deleted test assertions, empty `catch {}` / `except: pass` blocks.
- **Permission Creep (`permission-creep`):** Disabled TLS (`verify=False`, `rejectUnauthorized: false`, `InsecureSkipVerify: true`), `0.0.0.0` binds, wildcard CORS, `chmod 777`, `--no-verify`, `shell=True` / standalone `eval(`.
- **Phantom Imports (`phantom-import`):** Undeclared third-party npm/PyPI imports (slopsquatting guard, including multiline & dynamic imports) and broken relative imports.
- **Scope Guard (`scope-guard`):** Leftover `DEBUG` logs, `breakpoint()`, `TODO: implement`, and large net deletions of docstrings.
- **Secret Leaks (`secret-leak`):** Added/renamed `.env` files (including binary), private keys, API key prefixes, DB credential URLs (all redacted in output), and hardcoded `/Users/...` host paths.

## VS Code Extension

- **Source Control View (`AI Diff Audit`):** Groups findings by severity with clickable links to exact diff lines.
- **Status Bar Gate & Problems Tab:** Shows live blocker/warning counts and updates automatically on save, stage, branch change, or `.ai-audit.json` edit.
- **Quick Fixes (`Cmd+.`):** Insert language-appropriate `ai-audit-ignore` comments.
- **Setting:** `aiDiffAuditor.autoAuditOnSave` (default `true`).

## CLI Usage

```bash
# Audit working tree + untracked files
npx ai-diff-auditor

# Audit staged changes in pre-commit (exits 1 on blockers)
npx ai-diff-auditor --staged

# Output SARIF for GitHub Code Scanning
npx ai-diff-auditor --ref origin/main...HEAD --format sarif
```

## Inline Suppressions & Config

Suppress a specific line (standalone comment above the line, or trailing inline comment on the same line):

```ts
// ai-audit-ignore: unsafe-bind-all-interfaces
const host = "0.0.0.0";
```

Or configure `.ai-audit.json` at your repo root:

```json
{
  "disabledRules": ["leftover-debug-artifact"],
  "ignorePaths": ["fixtures/**", "dist/"],
  "severityOverrides": {
    "leftover-debug-artifact": "warning"
  }
}
```

## License

MIT
