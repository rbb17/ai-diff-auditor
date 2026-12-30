import * as path from "node:path";
import * as vscode from "vscode";
import type { AuditResult, Finding, Severity } from "@ai-diff-auditor/core";

export type TreeNode = CategoryNode | FindingNode;

export class CategoryNode extends vscode.TreeItem {
  constructor(
    public readonly severity: Severity,
    public readonly findings: Finding[]
  ) {
    const label = `${severity.toUpperCase()} (${findings.length})`;
    super(label, vscode.TreeItemCollapsibleState.Expanded);
    this.id = `category:${severity}`;
    this.contextValue = "category";
    this.iconPath = new vscode.ThemeIcon(
      severity === "blocker" ? "error" : severity === "warning" ? "warning" : "info"
    );
  }
}

export class FindingNode extends vscode.TreeItem {
  constructor(
    public readonly finding: Finding,
    public readonly repoRoot: string,
    index: number
  ) {
    super(`${finding.filePath}:${finding.line}`, vscode.TreeItemCollapsibleState.None);
    this.id = `finding:${repoRoot}:${finding.filePath}:${finding.line}:${finding.ruleId}:${index}`;
    this.resourceUri = vscode.Uri.file(path.join(repoRoot, finding.filePath));
    this.description = `${finding.ruleId} — ${finding.message}`;
    this.tooltip = new vscode.MarkdownString(
      `**${finding.severity.toUpperCase()} · ${finding.ruleId}**\n\n${finding.message}\n\n\`\`\`\n${finding.snippet}\n\`\`\`${
        finding.suggestion ? `\n\n**Fix:** ${finding.suggestion}` : ""
      }`
    );
    this.command = {
      command: "aiDiffAuditor.openFinding",
      title: "Open Finding",
      arguments: [finding, repoRoot],
    };
  }
}

export class AuditTreeProvider implements vscode.TreeDataProvider<TreeNode>, vscode.Disposable {
  private readonly _onDidChangeTreeData = new vscode.EventEmitter<TreeNode | undefined | void>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private items: Array<{ finding: Finding; repoRoot: string }> = [];

  update(items: Array<{ finding: Finding; repoRoot: string }>): void {
    this.items = items;
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(element: TreeNode): vscode.TreeItem {
    return element;
  }

  getChildren(element?: TreeNode): TreeNode[] {
    if (!element) {
      const severities: Severity[] = ["blocker", "warning", "info"];
      return severities
        .map((sev) => {
          const matching = this.items.filter((item) => item.finding.severity === sev);
          return matching.length > 0
            ? new CategoryNode(
                sev,
                matching.map((m) => m.finding)
              )
            : null;
        })
        .filter((n): n is CategoryNode => n !== null);
    }
    if (element instanceof CategoryNode) {
      return this.items
        .filter((item) => item.finding.severity === element.severity)
        .map((item, idx) => new FindingNode(item.finding, item.repoRoot, idx));
    }
    return [];
  }

  dispose(): void {
    this._onDidChangeTreeData.dispose();
  }
}
