# ai-diff-auditor (CLI)

Zero-cloud CLI & pre-commit hook for auditing git diffs for AI-introduced regressions (weakened tests, permission creep, phantom/slopsquatted imports, scope creep, and secret leaks).

```bash
npx ai-diff-auditor --staged
npx ai-diff-auditor --ref origin/main...HEAD --format sarif
```

See the [repository README](https://github.com/rbb17/ai-diff-auditor#readme) for full rule documentation and `.ai-audit.json` configuration.

## License

MIT
