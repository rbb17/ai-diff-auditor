import { builtinModules } from "node:module";
import path from "node:path";
import type { AuditContext, DiffFile, Finding } from "../types.js";

const JS_TS_EXT_RE = /\.(?:[cm]?[jt]sx?)$/i;
const PYTHON_EXT_RE = /\.py$/i;

const NODE_BUILTINS = new Set<string>([
  ...builtinModules,
  ...builtinModules.map((m) => (m.startsWith("node:") ? m.slice(5) : `node:${m}`)),
]);

const PYTHON_STDLIB = new Set<string>([
  "abc", "argparse", "array", "ast", "asyncio", "atexit", "base64", "bdb", "binascii",
  "bisect", "builtins", "bz2", "calendar", "cmath", "cmd", "code", "codecs", "codeop",
  "collections", "colorsys", "compileall", "concurrent", "configparser", "contextlib",
  "contextvars", "copy", "copyreg", "cProfile", "csv", "ctypes", "curses", "dataclasses",
  "datetime", "dbm", "decimal", "difflib", "dis", "doctest", "email", "encodings", "enum",
  "errno", "faulthandler", "fcntl", "filecmp", "fileinput", "fnmatch", "fractions",
  "ftplib", "functools", "gc", "getopt", "getpass", "gettext", "glob", "graphlib", "grp",
  "gzip", "hashlib", "heapq", "hmac", "html", "http", "imaplib", "importlib", "inspect",
  "io", "ipaddress", "itertools", "json", "keyword", "linecache", "locale", "logging",
  "lzma", "mailbox", "marshal", "math", "mimetypes", "mmap", "modulefinder",
  "multiprocessing", "netrc", "numbers", "operator", "optparse", "os", "pathlib", "pdb",
  "pickle", "pickletools", "pkgutil", "platform", "plistlib", "poplib", "posixpath",
  "pprint", "profile", "pstats", "pty", "pwd", "py_compile", "pyclbr", "pydoc", "queue",
  "quopri", "random", "re", "readline", "reprlib", "resource", "rlcompleter", "runpy",
  "sched", "secrets", "select", "selectors", "shelve", "shlex", "shutil", "signal",
  "site", "smtplib", "socket", "socketserver", "sqlite3", "ssl", "stat", "statistics",
  "string", "stringprep", "struct", "subprocess", "sys", "sysconfig", "syslog",
  "tabnanny", "tarfile", "tempfile", "termios", "test", "textwrap", "threading", "time",
  "timeit", "tkinter", "token", "tokenize", "tomllib", "trace", "traceback",
  "tracemalloc", "tty", "turtle", "types", "typing", "unicodedata", "unittest", "urllib",
  "uuid", "venv", "warnings", "wave", "weakref", "webbrowser", "winreg", "winsound",
  "wsgiref", "xml", "xmlrpc", "zipapp", "zipfile", "zipimport", "zlib", "__future__",
  "zoneinfo",
]);

// Common PyPI distribution name -> Python import module name mappings
const PYPI_IMPORT_ALIASES: Record<string, string[]> = {
  pyyaml: ["yaml"],
  pillow: ["pil"],
  beautifulsoup4: ["bs4"],
  "scikit-learn": ["sklearn"],
  "python-dotenv": ["dotenv"],
  pyjwt: ["jwt"],
  "opencv-python": ["cv2"],
  "opencv-python-headless": ["cv2"],
  "python-dateutil": ["dateutil"],
  "python-multipart": ["multipart"],
  "google-generativeai": ["google"],
  "google-auth": ["google"],
  attrs: ["attr"],
  pydantic_settings: ["pydantic_settings"],
};

const JS_IMPORT_RE =
  /^\s*(?:import\s+(?:type\s+)?(?:[^'"`]+\s+from\s+)?['"]([^'"]+)['"]|export\s+(?:[^'"`]+\s+from\s+)['"]([^'"]+)['"]|(?:(?:const|let|var)\s+[^=]+=\s*)?require\(\s*['"]([^'"]+)['"]\s*\)|\bimport\(\s*['"]([^'"]+)['"]\s*\))/;

const JS_START_MULTILINE_IMPORT_RE = /^\s*(?:import|export)\s+(?:type\s+)?[\s\S]*$/;
const JS_FROM_END_RE = /\bfrom\s+['"]([^'"]+)['"]/;

const PY_FROM_RE = /^\s*from\s+([A-Za-z0-9_.]+)\s+import\b/;
const PY_IMPORT_RE = /^\s*import\s+([A-Za-z0-9_.,\s]+?)(?:#.*)?$/;

function getPackageRoot(specifier: string): string {
  if (specifier.startsWith("@")) {
    const parts = specifier.split("/");
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : specifier;
  }
  return specifier.split("/")[0];
}

function normalizePyName(name: string): string {
  return name.toLowerCase().replace(/[-_.]+/g, "-");
}

function collectDeclaredJsDeps(filePath: string, ctx: AuditContext): { deps: Set<string>; selfNames: Set<string> } | null {
  if (!ctx.readFile) return null;

  const deps = new Set<string>();
  const selfNames = new Set<string>();
  let foundAny = false;

  let dir = path.posix.dirname(filePath);
  while (true) {
    const pkgPath = dir === "." ? "package.json" : `${dir}/package.json`;
    const raw = ctx.readFile(pkgPath);
    if (raw !== null) {
      foundAny = true;
      try {
        const parsed = JSON.parse(raw) as {
          name?: string;
          dependencies?: Record<string, unknown>;
          devDependencies?: Record<string, unknown>;
          peerDependencies?: Record<string, unknown>;
          optionalDependencies?: Record<string, unknown>;
        };
        if (typeof parsed.name === "string" && parsed.name) {
          selfNames.add(parsed.name);
        }
        for (const section of [
          parsed.dependencies,
          parsed.devDependencies,
          parsed.peerDependencies,
          parsed.optionalDependencies,
        ]) {
          if (section && typeof section === "object") {
            for (const key of Object.keys(section)) deps.add(key);
          }
        }
      // ai-audit-ignore: empty-error-swallow
      } catch {
        // Ignore malformed package.json
      }
    }
    if (dir === "." || dir === "") break;
    const parent = path.posix.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }

  return foundAny ? { deps, selfNames } : null;
}

function collectTsPathPrefixes(ctx: AuditContext): string[] {
  if (!ctx.readFile) return [];
  const prefixes: string[] = [];
  for (const cfgName of ["tsconfig.json", "tsconfig.base.json", "jsconfig.json"]) {
    const raw = ctx.readFile(cfgName);
    if (!raw) continue;
    try {
      // Strip simple // comments before parsing tsconfig
      const cleaned = raw.replace(/^\s*\/\/.*$/gm, "");
      const parsed = JSON.parse(cleaned) as { compilerOptions?: { paths?: Record<string, unknown> } };
      const pathsObj = parsed.compilerOptions?.paths;
      if (pathsObj && typeof pathsObj === "object") {
        for (const key of Object.keys(pathsObj)) {
          const prefix = key.replace(/\*.*$/, "");
          if (prefix) prefixes.push(prefix);
        }
      }
    // ai-audit-ignore: empty-error-swallow
    } catch {
      // Ignore JSONC parse issues
    }
  }
  return prefixes;
}

function collectDeclaredPyDeps(filePath: string, ctx: AuditContext): Set<string> | null {
  if (!ctx.readFile) return null;

  const deps = new Set<string>();
  let foundManifest = false;

  const candidates = ["pyproject.toml", "requirements.txt", "requirements-dev.txt"];
  let dir = path.posix.dirname(filePath);
  const dirsToCheck = new Set<string>([dir, "."]);
  while (dir !== "." && dir !== "") {
    dirsToCheck.add(dir);
    const parent = path.posix.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }

  const addPyDep = (rawName: string) => {
    const norm = normalizePyName(rawName);
    deps.add(norm);
    const aliases = PYPI_IMPORT_ALIASES[norm];
    if (aliases) {
      for (const alias of aliases) deps.add(normalizePyName(alias));
    }
  };

  for (const d of dirsToCheck) {
    for (const name of candidates) {
      const rel = d === "." ? name : `${d}/${name}`;
      const raw = ctx.readFile(rel);
      if (raw === null) continue;
      foundManifest = true;

      if (name === "pyproject.toml") {
        // Only inspect dependency blocks to avoid matching license/author metadata strings
        const depArrays = raw.matchAll(/(?:dependencies|optional-dependencies)\s*=\s*\[([\s\S]*?)\]/g);
        for (const arr of depArrays) {
          for (const m of arr[1].matchAll(/["']([A-Za-z0-9_.-]+)/g)) {
            addPyDep(m[1]);
          }
        }
        const poetrySection = /\[tool\.poetry(?:\.group\.[^.]+)?\.dependencies\]([\s\S]*?)(?:\n\[|$)/.exec(raw);
        if (poetrySection) {
          for (const line of poetrySection[1].split(/\r?\n/)) {
            const m = /^\s*([A-Za-z0-9_.-]+)\s*=/.exec(line);
            if (m && m[1] !== "python") addPyDep(m[1]);
          }
        }
      } else {
        for (const line of raw.split(/\r?\n/)) {
          const clean = line.trim();
          if (!clean || clean.startsWith("#") || clean.startsWith("-")) continue;
          const m = /^([A-Za-z0-9_.-]+)/.exec(clean);
          if (m) addPyDep(m[1]);
        }
      }
    }
  }

  return foundManifest ? deps : null;
}

function relativeJsTargetExists(fromFile: string, specifier: string, ctx: AuditContext): boolean {
  if (!ctx.fileExists) return true;

  const cleanSpec = specifier.split("?")[0].split("#")[0];
  const baseDir = path.posix.dirname(fromFile);
  const resolved = path.posix.normalize(baseDir === "." ? cleanSpec : `${baseDir}/${cleanSpec}`);
  if (resolved.startsWith("..") || path.posix.isAbsolute(resolved)) {
    return false;
  }

  const stripped = resolved.replace(/\.(?:[cm]?js|jsx)$/i, "");
  const candidates = [
    resolved,
    `${resolved}.ts`,
    `${resolved}.tsx`,
    `${resolved}.js`,
    `${resolved}.jsx`,
    `${resolved}.mts`,
    `${resolved}.mjs`,
    `${resolved}.cjs`,
    `${resolved}.cts`,
    `${resolved}.json`,
    `${resolved}/index.ts`,
    `${resolved}/index.tsx`,
    `${resolved}/index.js`,
    `${resolved}/index.jsx`,
    `${resolved}/index.mts`,
    `${resolved}/index.mjs`,
    `${resolved}/index.cjs`,
    `${stripped}.ts`,
    `${stripped}.tsx`,
    `${stripped}.mts`,
    `${stripped}.cts`,
  ];

  return candidates.some((c) => {
    if (ctx.deletedFiles?.has(c)) return false;
    return Boolean(ctx.fileExists?.(c) || ctx.addedFiles?.has(c));
  });
}

function localPyModuleExists(filePath: string, rootMod: string, ctx: AuditContext): boolean {
  const dir = path.posix.dirname(filePath);
  const pathsToCheck = [
    `${rootMod}.py`,
    `${rootMod}/__init__.py`,
    `src/${rootMod}.py`,
    `src/${rootMod}/__init__.py`,
    ...(dir !== "." ? [`${dir}/${rootMod}.py`, `${dir}/${rootMod}/__init__.py`] : []),
  ];
  return pathsToCheck.some((p) => {
    if (ctx.deletedFiles?.has(p)) return false;
    return Boolean(ctx.fileExists?.(p) || ctx.addedFiles?.has(p));
  });
}

function isCommentLine(trimmed: string): boolean {
  return trimmed.startsWith("//") || trimmed.startsWith("#") || trimmed.startsWith("/*") || trimmed.startsWith("* ");
}

export function checkPhantomImports(file: DiffFile, ctx: AuditContext): Finding[] {
  const findings: Finding[] = [];
  const isJsTs = JS_TS_EXT_RE.test(file.path);
  const isPy = PYTHON_EXT_RE.test(file.path);
  if (!isJsTs && !isPy) return findings;

  const jsPkg = isJsTs ? collectDeclaredJsDeps(file.path, ctx) : null;
  const tsPrefixes = isJsTs ? collectTsPathPrefixes(ctx) : [];
  const pyDeps = isPy ? collectDeclaredPyDeps(file.path, ctx) : null;

  const checkJsSpecifier = (specifier: string, lineNum: number, snippet: string) => {
    if (specifier.startsWith("./") || specifier.startsWith("../")) {
      if (!relativeJsTargetExists(file.path, specifier, ctx)) {
        findings.push({
          ruleId: "broken-relative-import",
          category: "phantom-import",
          severity: "blocker",
          filePath: file.path,
          line: lineNum,
          message: `Relative import "${specifier}" does not resolve to an existing or added file`,
          snippet,
          suggestion: "Verify the file path or create the missing module before committing.",
        });
      }
      return;
    }

    if (
      specifier.startsWith("/") ||
      specifier.startsWith("#") ||
      specifier.startsWith("@/") ||
      specifier.startsWith("~/") ||
      specifier.startsWith("node:") ||
      specifier === "vscode" ||
      NODE_BUILTINS.has(specifier) ||
      tsPrefixes.some((p) => specifier.startsWith(p))
    ) {
      return;
    }

    const pkgRoot = getPackageRoot(specifier);
    if (jsPkg && !jsPkg.deps.has(pkgRoot) && !jsPkg.selfNames.has(pkgRoot)) {
      findings.push({
        ruleId: "phantom-dependency-import",
        category: "phantom-import",
        severity: "blocker",
        filePath: file.path,
        line: lineNum,
        message: `Package "${pkgRoot}" is imported but not declared in package.json`,
        snippet,
        suggestion: `Confirm "${pkgRoot}" is a real package (not hallucinated) and add it explicitly to package.json.`,
      });
    }
  };

  for (const hunk of file.hunks) {
    let multilineJsLine: number | null = null;
    let multilineBuf = "";

    for (const entry of hunk.lines) {
      if (entry.type !== "add") {
        multilineJsLine = null;
        multilineBuf = "";
        continue;
      }
      const lineNum = Math.max(1, entry.newLineNumber ?? hunk.newStart);
      const trimmed = entry.content.trim();
      if (isCommentLine(trimmed)) continue;

      if (isJsTs) {
        const singleMatch = JS_IMPORT_RE.exec(entry.content);
        const specifier = singleMatch?.[1] ?? singleMatch?.[2] ?? singleMatch?.[3] ?? singleMatch?.[4];
        if (specifier) {
          multilineJsLine = null;
          multilineBuf = "";
          checkJsSpecifier(specifier, lineNum, trimmed);
          continue;
        }

        if (multilineJsLine !== null) {
          multilineBuf += ` ${trimmed}`;
          const endMatch = JS_FROM_END_RE.exec(multilineBuf);
          if (endMatch) {
            checkJsSpecifier(endMatch[1], lineNum, trimmed);
            multilineJsLine = null;
            multilineBuf = "";
          } else if (trimmed.endsWith(";")) {
            multilineJsLine = null;
            multilineBuf = "";
          }
        } else if (
          /^\s*(?:import|export)\s+/.test(entry.content) &&
          !entry.content.includes(";") &&
          !JS_FROM_END_RE.test(entry.content) &&
          JS_START_MULTILINE_IMPORT_RE.test(entry.content)
        ) {
          multilineJsLine = lineNum;
          multilineBuf = trimmed;
        }
      } else if (isPy) {
        const fromMatch = PY_FROM_RE.exec(entry.content);
        const modulesToCheck: string[] = [];

        if (fromMatch) {
          if (!fromMatch[1].startsWith(".")) {
            modulesToCheck.push(fromMatch[1].split(".")[0]);
          }
        } else {
          const importMatch = PY_IMPORT_RE.exec(entry.content);
          if (importMatch) {
            for (const part of importMatch[1].split(",")) {
              const modName = part.trim().split(/\s+as\s+/i)[0]?.trim();
              if (modName && !modName.startsWith(".")) {
                modulesToCheck.push(modName.split(".")[0]);
              }
            }
          }
        }

        for (const rootMod of modulesToCheck) {
          if (PYTHON_STDLIB.has(rootMod)) continue;
          if (localPyModuleExists(file.path, rootMod, ctx)) continue;
          if (pyDeps && !pyDeps.has(normalizePyName(rootMod))) {
            findings.push({
              ruleId: "phantom-dependency-import",
              category: "phantom-import",
              severity: "warning",
              filePath: file.path,
              line: lineNum,
              message: `Python import "${rootMod}" is not in stdlib or local pyproject.toml/requirements`,
              snippet: trimmed,
              suggestion: `Verify "${rootMod}" exists on PyPI (not hallucinated) and declare it in project dependencies.`,
            });
          }
        }
      }
    }
  }

  return findings;
}
