# AI Diff Auditor (VS Code Extension)

Zero-cloud pre-commit & git diff auditor catching AI-agent regressions directly inside VS Code's Source Control view, Problems tab, and Status Bar.

See the [repository README](https://github.com/rbb17/ai-diff-auditor#readme) for full rule documentation, `.ai-audit.json` configuration, and CLI usage.

## Features

- **Source Control (`AI Diff Audit`) Tree View:** Groups findings by Blocker / Warning / Info across multi-root workspaces.
- **Live Audits:** Audits working-tree + untracked files on save, `.git/index` / `.git/HEAD` changes, or `.ai-audit.json` edits.
- **Commands:** `AI Diff Auditor: Audit Working Tree` and `AI Diff Auditor: Audit Staged Changes`.
- **Quick Fixes (`Cmd+.`):** Inserts `// ai-audit-ignore: <ruleId>` or `# ai-audit-ignore: <ruleId>` cleanly.
- **100% Local & Private:** Zero cloud calls and zero telemetry.

## License

MIT
