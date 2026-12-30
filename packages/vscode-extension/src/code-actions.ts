import * as vscode from "vscode";

const HASH_COMMENT_LANGUAGES = new Set([
  "python",
  "shellscript",
  "yaml",
  "toml",
  "dockerfile",
  "ruby",
  "makefile",
  "perl",
  "r",
  "dotenv",
  "properties",
  "ini",
]);

const SLASH_COMMENT_LANGUAGES = new Set([
  "typescript",
  "typescriptreact",
  "javascript",
  "javascriptreact",
  "go",
  "java",
  "c",
  "cpp",
  "csharp",
  "rust",
  "php",
  "swift",
  "kotlin",
  "jsonc",
]);

export class AuditIgnoreCodeActionProvider implements vscode.CodeActionProvider {
  static readonly providedCodeActionKinds = [vscode.CodeActionKind.QuickFix];

  provideCodeActions(
    document: vscode.TextDocument,
    _range: vscode.Range,
    context: vscode.CodeActionContext
  ): vscode.CodeAction[] {
    const actions: vscode.CodeAction[] = [];

    let commentPrefix: string | null = null;
    if (HASH_COMMENT_LANGUAGES.has(document.languageId)) {
      commentPrefix = "#";
    } else if (SLASH_COMMENT_LANGUAGES.has(document.languageId)) {
      commentPrefix = "//";
    }
    if (!commentPrefix) {
      return actions;
    }

    for (const diagnostic of context.diagnostics) {
      if (diagnostic.source !== "AI Diff Auditor" || typeof diagnostic.code !== "string") {
        continue;
      }
      if (diagnostic.code === "env-file-added") {
        continue;
      }
      const lineIdx = diagnostic.range.start.line;
      if (lineIdx < 0 || lineIdx >= document.lineCount) {
        continue;
      }
      const lineText = document.lineAt(lineIdx).text;
      const indent = /^(\s*)/.exec(lineText)?.[1] ?? "";

      const action = new vscode.CodeAction(
        `Suppress AI Diff Auditor (${diagnostic.code}) on this line`,
        vscode.CodeActionKind.QuickFix
      );
      action.diagnostics = [diagnostic];
      const edit = new vscode.WorkspaceEdit();
      edit.insert(
        document.uri,
        new vscode.Position(lineIdx, 0),
        `${indent}${commentPrefix} ai-audit-ignore: ${diagnostic.code}\n`
      );
      action.edit = edit;
      actions.push(action);
    }

    return actions;
  }
}
