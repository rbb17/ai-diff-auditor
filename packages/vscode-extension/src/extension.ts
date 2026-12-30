import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import * as vscode from "vscode";
import {
  auditDiff,
  buildUntrackedFileDiff,
  createSafeRepoAccess,
  validateAuditConfig,
  type AuditConfig,
  type Finding,
} from "@ai-diff-auditor/core";
import { AuditIgnoreCodeActionProvider } from "./code-actions.js";
import { AuditTreeProvider } from "./scm-tree.js";

const execFileAsync = promisify(execFile);

const HARDENED_DIFF_FLAGS = [
  "--no-color",
  "--no-ext-diff",
  "--no-textconv",
  "--src-prefix=a/",
  "--dst-prefix=b/",
  "-U3",
];

async function runGit(args: string[], cwd: string, signal?: AbortSignal): Promise<string> {
  const { stdout } = await execFileAsync("git", args, {
    cwd,
    maxBuffer: 20 * 1024 * 1024,
    signal,
  });
  return stdout;
}

function loadConfig(repoRoot: string, output: vscode.OutputChannel): AuditConfig {
  const cfgPath = path.join(repoRoot, ".ai-audit.json");
  if (!fs.existsSync(cfgPath)) return {};
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
    return validateAuditConfig(parsed, cfgPath);
  } catch (err) {
    output.appendLine(`[config] Ignoring invalid ${cfgPath}: ${err instanceof Error ? err.message : String(err)}`);
    return {};
  }
}

function toVscodeSeverity(severity: Finding["severity"]): vscode.DiagnosticSeverity {
  if (severity === "blocker") return vscode.DiagnosticSeverity.Error;
  if (severity === "warning") return vscode.DiagnosticSeverity.Warning;
  return vscode.DiagnosticSeverity.Information;
}

async function computeDiagnosticRange(fullPath: string, oneBasedLine: number): Promise<vscode.Range> {
  const lineIdx = Math.max(0, oneBasedLine - 1);
  try {
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(fullPath));
    const clampedIdx = Math.min(lineIdx, Math.max(0, doc.lineCount - 1));
    const lineObj = doc.lineAt(clampedIdx);
    const startCol = Math.min(lineObj.firstNonWhitespaceCharacterIndex, lineObj.text.length);
    return new vscode.Range(clampedIdx, startCol, clampedIdx, lineObj.text.length);
  } catch {
    return new vscode.Range(lineIdx, 0, lineIdx, Number.MAX_SAFE_INTEGER);
  }
}

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel("AI Diff Auditor");
  const diagnostics = vscode.languages.createDiagnosticCollection("aiDiffAuditor");
  const treeProvider = new AuditTreeProvider();
  const treeView = vscode.window.createTreeView("aiDiffAuditorFindings", {
    treeDataProvider: treeProvider,
    showCollapseAll: true,
  });
  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  statusBar.command = "aiDiffAuditor.auditNow";

  let timer: NodeJS.Timeout | undefined;
  let activeAbort: AbortController | undefined;
  let latestRunId = 0;
  let currentMode: "working" | "staged" = "working";

  const timerDisposable = new vscode.Disposable(() => {
    if (timer) {
      clearTimeout(timer);
      timer = undefined;
    }
    activeAbort?.abort();
  });

  context.subscriptions.push(
    output,
    diagnostics,
    treeProvider,
    treeView,
    statusBar,
    timerDisposable,
    vscode.languages.registerCodeActionsProvider(
      { scheme: "file" },
      new AuditIgnoreCodeActionProvider(),
      { providedCodeActionKinds: AuditIgnoreCodeActionProvider.providedCodeActionKinds }
    )
  );

  const auditWorkspace = async (stagedOnly = false) => {
    const folders = vscode.workspace.workspaceFolders ?? [];
    if (folders.length === 0) {
      statusBar.hide();
      return;
    }

    currentMode = stagedOnly ? "staged" : "working";
    latestRunId += 1;
    const runId = latestRunId;
    activeAbort?.abort();
    const controller = new AbortController();
    activeAbort = controller;

    // Discover unique git repo roots across all multi-root workspace folders
    const repoRoots = new Set<string>();
    for (const folder of folders) {
      try {
        const root = (await runGit(["rev-parse", "--show-toplevel"], folder.uri.fsPath, controller.signal)).trim();
        if (root) repoRoots.add(root);
      // ai-audit-ignore: empty-error-swallow
      } catch {
        // Not a git repository or aborted
      }
    }

    if (runId !== latestRunId) return;
    if (repoRoots.size === 0) {
      diagnostics.clear();
      treeProvider.update([]);
      treeView.badge = undefined;
      treeView.message = "Open a Git repository to audit diffs.";
      statusBar.hide();
      return;
    }

    const allItems: Array<{ finding: Finding; repoRoot: string }> = [];
    const byFile = new Map<string, vscode.Diagnostic[]>();
    let totalFilesScanned = 0;
    let totalDurationMs = 0;

    for (const repoRoot of repoRoots) {
      let diffText = "";
      try {
        if (stagedOnly) {
          diffText = await runGit(["diff", "--cached", ...HARDENED_DIFF_FLAGS], repoRoot, controller.signal);
        } else {
          try {
            await runGit(["rev-parse", "--verify", "HEAD"], repoRoot, controller.signal);
            diffText = await runGit(["diff", "HEAD", ...HARDENED_DIFF_FLAGS], repoRoot, controller.signal);
          } catch {
            diffText = await runGit(["diff", "--cached", ...HARDENED_DIFF_FLAGS], repoRoot, controller.signal);
          }
          const untrackedRaw = await runGit(
            ["ls-files", "--others", "--exclude-standard", "-z"],
            repoRoot,
            controller.signal
          );
          if (untrackedRaw) {
            const extra = untrackedRaw
              .split("\0")
              .filter(Boolean)
              .map((rel) => buildUntrackedFileDiff(repoRoot, rel))
              .filter(Boolean)
              .join("\n");
            if (extra) diffText = `${diffText}\n${extra}`;
          }
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        output.appendLine(`[git] ${repoRoot}: ${err instanceof Error ? err.message : String(err)}`);
        continue;
      }

      if (runId !== latestRunId) return;

      const config = loadConfig(repoRoot, output);
      const safeAccess = createSafeRepoAccess(repoRoot);
      const result = auditDiff(diffText, {
        repoRoot,
        config,
        ...safeAccess,
      });

      totalFilesScanned += result.summary.filesScanned;
      totalDurationMs += result.durationMs;

      for (const f of result.findings) {
        allItems.push({ finding: f, repoRoot });
        const fullPath = path.join(repoRoot, f.filePath);
        const range = await computeDiagnosticRange(fullPath, f.line);
        if (runId !== latestRunId) return;

        const diag = new vscode.Diagnostic(
          range,
          `[${f.ruleId}] ${f.message}`,
          toVscodeSeverity(f.severity)
        );
        diag.source = "AI Diff Auditor";
        diag.code = f.ruleId;
        const list = byFile.get(fullPath) ?? [];
        list.push(diag);
        byFile.set(fullPath, list);
      }
    }

    if (runId !== latestRunId) return;

    diagnostics.clear();
    for (const [fullPath, list] of byFile.entries()) {
      diagnostics.set(vscode.Uri.file(fullPath), list);
    }

    treeProvider.update(allItems);

    const blockers = allItems.filter((i) => i.finding.severity === "blocker").length;
    const warnings = allItems.filter((i) => i.finding.severity === "warning").length;
    const modeLabel = stagedOnly ? "Staged" : "Working";

    if (allItems.length === 0) {
      treeView.badge = undefined;
      treeView.message = `No findings (${modeLabel.toLowerCase()} tree clean, ${totalFilesScanned} file(s) scanned).`;
    } else {
      treeView.badge = {
        value: blockers > 0 ? blockers : allItems.length,
        tooltip: `${blockers} blocker(s), ${warnings} warning(s)`,
      };
      treeView.message = undefined;
    }

    if (blockers > 0) {
      statusBar.text = `$(shield-x) ${modeLabel}: ${blockers} blocker(s)`;
      statusBar.backgroundColor = new vscode.ThemeColor("statusBarItem.errorBackground");
    } else if (warnings > 0) {
      statusBar.text = `$(alert) ${modeLabel}: ${warnings} warning(s)`;
      statusBar.backgroundColor = new vscode.ThemeColor("statusBarItem.warningBackground");
    } else {
      statusBar.text = `$(shield) ${modeLabel}: Clean`;
      statusBar.backgroundColor = undefined;
    }
    statusBar.tooltip = `AI Diff Auditor (${totalFilesScanned} files scanned in ${Math.round(totalDurationMs)}ms)`;
    statusBar.show();
  };

  const scheduleAudit = (preserveMode = false) => {
    const enabled = vscode.workspace.getConfiguration("aiDiffAuditor").get<boolean>("autoAuditOnSave", true);
    if (!enabled) return;
    if (timer) clearTimeout(timer);
    const staged = preserveMode && currentMode === "staged";
    timer = setTimeout(() => {
      void auditWorkspace(staged);
    }, 400);
  };

  const configWatcher = vscode.workspace.createFileSystemWatcher("**/.ai-audit.json");
  const gitWatcher = vscode.workspace.createFileSystemWatcher("**/.git/{HEAD,index}");

  context.subscriptions.push(
    configWatcher,
    gitWatcher,
    configWatcher.onDidChange(() => scheduleAudit(true)),
    configWatcher.onDidCreate(() => scheduleAudit(true)),
    configWatcher.onDidDelete(() => scheduleAudit(true)),
    gitWatcher.onDidChange(() => scheduleAudit(true)),
    gitWatcher.onDidCreate(() => scheduleAudit(true)),
    vscode.workspace.onDidChangeWorkspaceFolders(() => scheduleAudit(false)),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("aiDiffAuditor")) scheduleAudit(true);
    }),
    vscode.commands.registerCommand("aiDiffAuditor.auditNow", () => auditWorkspace(false)),
    vscode.commands.registerCommand("aiDiffAuditor.auditStaged", () => auditWorkspace(true)),
    vscode.commands.registerCommand("aiDiffAuditor.openFinding", async (finding?: Finding, repoRoot?: string) => {
      if (!finding || !repoRoot) {
        await vscode.commands.executeCommand("aiDiffAuditor.auditNow");
        return;
      }
      const uri = vscode.Uri.file(path.join(repoRoot, finding.filePath));
      const doc = await vscode.workspace.openTextDocument(uri);
      const editor = await vscode.window.showTextDocument(doc);
      const lineIdx = Math.min(Math.max(0, finding.line - 1), Math.max(0, doc.lineCount - 1));
      const pos = new vscode.Position(lineIdx, 0);
      editor.selection = new vscode.Selection(pos, pos);
      editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
    }),
    vscode.workspace.onDidSaveTextDocument(() => scheduleAudit(false))
  );

  void auditWorkspace(false);
}

export function deactivate(): void {
  // All disposables (including timer/abort cleanup) are registered on context.subscriptions.
}
