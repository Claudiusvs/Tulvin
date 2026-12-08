/**
 * Connectome code-graph ingester.
 *
 * Walks a repository, extracts files, symbols, imports and calls, and writes
 * them as CodeRepo / CodeModule / CodeFile / CodeSymbol nodes with their
 * relations into the shared Kuzu graph (schema in `../schema/code-kuzu.cypher`).
 *
 * Languages:
 *   - TypeScript / TSX / JavaScript: ast-grep extracts functions, classes,
 *     methods, interfaces, type aliases, enums and exported consts, plus
 *     intra-repo IMPORTS. ts-morph then resolves call targets across files
 *     through the TypeScript checker; a CALLS edge carries `is_resolved = 1`
 *     when its target is a symbol in the graph.
 *   - R: when `Rscript` is on PATH, `r_extract.R` parses the file with R's own
 *     parser (correct multi-line spans, `source(here::here(...))` paths);
 *     otherwise a line-based extractor catches top-level function
 *     definitions, `library()` / `require()` and literal `source()` calls.
 *   - Python: line-based extraction of `def`, `class` and methods, plus
 *     `import` / `from ... import` edges. The bundled ast-grep build ships no
 *     Python or R grammar, which is why these two use line-based fallbacks.
 *   - Quarto / R Markdown: each code chunk becomes a `chunk` symbol and its
 *     body goes through the R or Python extractor.
 *
 * External packages (`library(x)`, `import x`) become stub CodeFile nodes
 * (`ext:<kind>:<name>`) so dependency queries see them without pulling them in.
 * Per-language builtins (`console`, `print`, `c`, ...) are filtered from CALLS
 * so they do not turn into hubs that every symbol points at.
 *
 * Writes:
 *   - `ingestRepo` rebuilds a repo from scratch (deletes its nodes first).
 *   - `ingestFiles` re-extracts only the listed files and re-links them, so it
 *     is cheap enough to run after every change.
 *   - `ingestCrossLinks` is a separate, optional pass that links each symbol
 *     to related SemanticEngrams (SYMBOL_RELATES_TO) through Connectome recall.
 *
 * Kuzu allows one writer per database. Run a full rebuild only while nothing
 * else writes the graph; incremental updates are safe through the running
 * server's own connection. Only the synchronous Kuzu API is used: the async
 * path of the native binding crashes under Bun.
 */

import { ts, tsx } from '@ast-grep/napi';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, relative, extname, resolve, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { Project, SyntaxKind } from 'ts-morph';
import type { Connection } from 'kuzu';
import type { EngramType } from '@connectome';
import { cy, rowsOf } from '../kuzu-rows';
import { isBuiltin } from './builtins';

// ─── Types ──────────────────────────────────────────────────────────────────

export interface IngestConfig {
  /** Pre-opened Kuzu connection (single-writer; caller owns lifecycle). */
  kuzu: { conn: Connection };
  /** Absolute path to the repository root on disk. */
  repoRoot: string;
  /** Stable repo identifier (stored in CodeRepo.id as `repo:<repoId>`). */
  repoId: string;
  /**
   * Commit SHA to stamp all nodes with. Used as a cache key and for
   * diffing across re-ingestions. Defaults to "unknown" if not supplied.
   */
  commitSha?: string;
  /**
   * File extensions to include. Defaults to ["ts", "tsx"].
   * Use lowercase without the leading dot.
   */
  langs?: string[];
  /**
   * When true (default), DETACH DELETE all code nodes scoped to this
   * repo_id before re-ingesting. Set to false for incremental updates.
   */
  rebuild?: boolean;
  /** Optional progress callback invoked after each file is processed. */
  onProgress?: (progress: IngestProgress) => void;
  /**
   * Path to the tsconfig.json for ts-morph call resolution. When omitted,
   * `<repoRoot>/tsconfig.json` is used, then the parent directory's (for a
   * package inside a monorepo). Set to null to disable ts-morph and fall back
   * to ast-grep name-based call extraction only.
   */
  tsConfigPath?: string | null;
}

export interface IngestProgress {
  filesProcessed: number;
  filesTotal: number;
  currentFile: string;
}

export interface CodeIngestResult {
  repos: number;
  modules: number;
  files: number;
  symbols: number;
  calls: number;
  imports: number;
  errors: Array<{ file: string; error: string }>;
  elapsedMs: number;
}

// ─── Symbol kinds we extract ─────────────────────────────────────────────────

type SymbolKind = 'function' | 'class' | 'method' | 'interface' | 'type' | 'const' | 'enum' | 'variable' | 'chunk';

interface ExtractedSymbol {
  name: string;
  kind: SymbolKind;
  spanStart: number;
  spanEnd: number;
  signature: string;
  isExported: boolean;
  lang?: string; // for chunk symbols, the language of the chunk body
}

interface ImportSpec {
  specifier: string;
  isRelative: boolean;
}

// ─── File walker ─────────────────────────────────────────────────────────────

function walkFiles(root: string, exts: Set<string>): string[] {
  const results: string[] = [];
  const queue: string[] = [root];
  while (queue.length > 0) {
    const dir = queue.pop()!;
    let entries: string[];
    try {
      entries = Array.from(new Bun.Glob('*').scanSync({ cwd: dir, onlyFiles: false }));
    } catch {
      continue;
    }
    for (const entry of entries) {
      const fullPath = join(dir, entry);
      try {
        const stat = statSync(fullPath);
        if (stat.isDirectory()) {
          if (!['node_modules', '.git', 'dist', 'build', '.cache', 'coverage'].includes(entry)) {
            queue.push(fullPath);
          }
        } else if (stat.isFile()) {
          const ext = extname(entry).slice(1).toLowerCase();
          if (exts.has(ext)) results.push(fullPath);
        }
      } catch {
        // ignore permission errors
      }
    }
  }
  return results;
}

// ─── AST symbol extractor (TypeScript / TSX) ────────────────────────────────

function extractSymbols(source: string, lang: string): ExtractedSymbol[] {
  const ast = lang === 'tsx' ? tsx.parse(source) : ts.parse(source);
  const root = ast.root();
  const symbols: ExtractedSymbol[] = [];

  function isExported(node: ReturnType<typeof root.findAll>[number]): boolean {
    const parent = node.parent();
    if (!parent) return false;
    return parent.kind() === 'export_statement';
  }

  // function_declaration
  for (const node of root.findAll({ rule: { kind: 'function_declaration' } })) {
    const name = node.field('name')?.text() ?? '';
    if (!name) continue;
    const range = node.range();
    const text = node.text();
    symbols.push({
      name,
      kind: 'function',
      spanStart: range.start.line,
      spanEnd: range.end.line,
      signature: text.split('\n')[0].slice(0, 512),
      isExported: isExported(node),
    });
  }

  // class_declaration
  for (const node of root.findAll({ rule: { kind: 'class_declaration' } })) {
    const name = node.field('name')?.text() ?? '';
    if (!name) continue;
    const range = node.range();
    const text = node.text();
    symbols.push({
      name,
      kind: 'class',
      spanStart: range.start.line,
      spanEnd: range.end.line,
      signature: text.split('\n')[0].slice(0, 512),
      isExported: isExported(node),
    });

    for (const method of node.findAll({ rule: { kind: 'method_definition' } })) {
      const mName = method.field('name')?.text() ?? '';
      if (!mName) continue;
      const mr = method.range();
      const mText = method.text();
      symbols.push({
        name: `${name}#${mName}`,
        kind: 'method',
        spanStart: mr.start.line,
        spanEnd: mr.end.line,
        signature: mText.split('\n')[0].slice(0, 512),
        isExported: false,
      });
    }
  }

  // interface_declaration
  for (const node of root.findAll({ rule: { kind: 'interface_declaration' } })) {
    const name = node.field('name')?.text() ?? '';
    if (!name) continue;
    const range = node.range();
    const text = node.text();
    symbols.push({
      name,
      kind: 'interface',
      spanStart: range.start.line,
      spanEnd: range.end.line,
      signature: text.split('\n')[0].slice(0, 512),
      isExported: isExported(node),
    });
  }

  // type_alias_declaration
  for (const node of root.findAll({ rule: { kind: 'type_alias_declaration' } })) {
    const name = node.field('name')?.text() ?? '';
    if (!name) continue;
    const range = node.range();
    const text = node.text();
    symbols.push({
      name,
      kind: 'type',
      spanStart: range.start.line,
      spanEnd: range.end.line,
      signature: text.split('\n')[0].slice(0, 512),
      isExported: isExported(node),
    });
  }

  // enum_declaration
  for (const node of root.findAll({ rule: { kind: 'enum_declaration' } })) {
    const name = node.field('name')?.text() ?? '';
    if (!name) continue;
    const range = node.range();
    const text = node.text();
    symbols.push({
      name,
      kind: 'enum',
      spanStart: range.start.line,
      spanEnd: range.end.line,
      signature: text.split('\n')[0].slice(0, 512),
      isExported: isExported(node),
    });
  }

  // Exported const/variable declarations at top level
  for (const node of root.findAll({ rule: { kind: 'export_statement' } })) {
    const inner = node.field('declaration');
    if (!inner) continue;
    const innerKind = inner.kind();
    if (innerKind !== 'lexical_declaration') continue;
    for (const declarator of inner.findAll({ rule: { kind: 'variable_declarator' } })) {
      const name = declarator.field('name')?.text() ?? '';
      if (!name) continue;
      const range = declarator.range();
      const text = declarator.text();
      const declText = inner.text().slice(0, 10).trim();
      const isConst = declText.startsWith('const');
      symbols.push({
        name,
        kind: isConst ? 'const' : 'variable',
        spanStart: range.start.line,
        spanEnd: range.end.line,
        signature: text.split('\n')[0].slice(0, 512),
        isExported: true,
      });
    }
  }

  return symbols;
}

// ─── Import extractor (TypeScript / TSX) ────────────────────────────────────

function extractImports(source: string, lang = 'ts'): string[] {
  const specifiers: string[] = [];
  const ast = lang === 'tsx' ? tsx.parse(source) : ts.parse(source);
  const root = ast.root();

  for (const node of root.findAll({ rule: { kind: 'import_statement' } })) {
    const src = node.field('source');
    if (src) {
      const raw = src.text();
      specifiers.push(raw.replace(/^['"]|['"]$/g, ''));
    }
  }

  for (const node of root.findAll({ rule: { kind: 'export_statement' } })) {
    const src = node.field('source');
    if (src) {
      const raw = src.text();
      specifiers.push(raw.replace(/^['"]|['"]$/g, ''));
    }
  }

  return specifiers;
}

// ─── R extractor ─────────────────────────────────────────────────────────────

/**
 * R keywords to skip when extracting call sites (best-effort).
 */
const R_CALL_SKIP = new Set([
  'if', 'for', 'while', 'function', 'library', 'require', 'source',
  'return', 'TRUE', 'FALSE', 'NULL', 'c', 'list', 'data.frame', 'factor',
  'message', 'cat', 'stop', 'warning', 'print', 'paste', 'paste0', 'sprintf',
  'invisible', 'tryCatch', 'withCallingHandlers', 'on.exit', 'Sys.time',
  'do.call', 'lapply', 'sapply', 'vapply', 'mapply', 'Map', 'Reduce',
  'Filter', 'Find', 'Position', 'system.time', 'proc.time',
]);

/**
 * Strip a trailing R comment (everything after # unless inside a string).
 * Very conservative: only strips `# ...` when not preceded by an even number
 * of single-quotes or double-quotes on that same substring, which avoids
 * mangling strings that contain #. Good enough for top-level function def lines.
 */
function stripRComment(line: string): string {
  // Find the first # that's not inside a string literal (rough heuristic)
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "'" && !inDouble) { inSingle = !inSingle; continue; }
    if (ch === '"' && !inSingle) { inDouble = !inDouble; continue; }
    if (ch === '#' && !inSingle && !inDouble) {
      return line.slice(0, i).trimEnd();
    }
  }
  return line;
}

export function extractRSymbols(source: string): ExtractedSymbol[] {
  const lines = source.split('\n');
  const symbols: ExtractedSymbol[] = [];
  // Top-level function assignment: name <- function(...) or name = function(...)
  const FN_RE = /^([a-zA-Z_\.][a-zA-Z0-9_\.]*)\s*(?:<-|=)\s*function\s*\(/;
  // R 4.1+ lambda shorthand: name <- \(...)
  const LAMBDA_RE = /^([a-zA-Z_\.][a-zA-Z0-9_\.]*)\s*<-\s*\\\(/;

  for (let i = 0; i < lines.length; i++) {
    const stripped = stripRComment(lines[i]);
    let m = FN_RE.exec(stripped);
    if (!m) m = LAMBDA_RE.exec(stripped);
    if (m) {
      symbols.push({
        name: m[1],
        kind: 'function',
        spanStart: i,
        spanEnd: i,
        signature: lines[i].slice(0, 512),
        isExported: true, // R has no formal export; treat all top-level as exported
      });
    }
  }
  return symbols;
}

export function extractRImports(source: string): ImportSpec[] {
  const lines = source.split('\n');
  const imports: ImportSpec[] = [];
  // library(pkg) or require(pkg) — pkg may be quoted or unquoted
  const LIB_RE = /^\s*(?:library|require)\s*\(\s*['"]?([a-zA-Z0-9_\.]+)['"]?\s*(?:,.*?)?\)/;
  // source("path") — path must be quoted
  const SRC_RE = /^\s*source\s*\(\s*['"]([^'"]+)['"]\s*\)/;

  for (const rawLine of lines) {
    const line = stripRComment(rawLine);
    const libM = LIB_RE.exec(line);
    if (libM) {
      imports.push({ specifier: libM[1], isRelative: false });
      continue;
    }
    const srcM = SRC_RE.exec(line);
    if (srcM) {
      imports.push({ specifier: srcM[1], isRelative: true });
    }
  }
  return imports;
}

// ─── R extraction via Rscript ────────────────────────────────────────────────

/** Cached result of the Rscript availability check. */
let _rscriptAvailable: boolean | null = null;

/**
 * Check once whether Rscript is on PATH.
 * Result is cached for the process lifetime.
 */
function rscriptAvailable(): boolean {
  if (_rscriptAvailable !== null) return _rscriptAvailable;
  try {
    execFileSync('Rscript', ['--version'], { stdio: 'ignore', timeout: 5000 });
    _rscriptAvailable = true;
  } catch {
    _rscriptAvailable = false;
  }
  return _rscriptAvailable;
}

/** Absolute path to the bundled r_extract.R script. */
const R_EXTRACT_SCRIPT = resolve(import.meta.dir, 'r_extract.R');

interface RExtractResult {
  symbols: Array<{
    name: string;
    kind: string;
    span_start: number;
    span_end: number;
    signature: string;
    is_exported: boolean;
  }>;
  imports: Array<{
    specifier: string;
    is_relative: boolean;
    via: string;
  }>;
  error: string | null;
}

/**
 * Extract symbols + imports from an R file using `Rscript r_extract.R`.
 *
 * Returns null if Rscript is unavailable or the script fails — callers
 * should fall back to the line-based extractor.
 *
 * NOTE: This shells out synchronously (no Kuzu async constraint applies here
 * because we're in a Node child_process call, not a Kuzu query call).
 */
export function extractRViaRscript(absPath: string): RExtractResult | null {
  if (!rscriptAvailable()) return null;
  if (!existsSync(R_EXTRACT_SCRIPT)) return null;
  try {
    const stdout = execFileSync(
      'Rscript',
      [R_EXTRACT_SCRIPT, absPath],
      { encoding: 'utf8', timeout: 30_000 },
    );
    const parsed = JSON.parse(stdout.trim()) as RExtractResult;
    if (parsed.error) {
      // Parse error in R — return null so caller falls back to regex
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

// ─── Python extractor ────────────────────────────────────────────────────────

export function extractPythonSymbols(source: string): ExtractedSymbol[] {
  const lines = source.split('\n');
  const symbols: ExtractedSymbol[] = [];
  const DEF_RE = /^def ([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/;
  const CLASS_RE = /^class ([a-zA-Z_][a-zA-Z0-9_]*)\s*[:(]/;
  // Method: 4-space indent def (inside a class)
  const METHOD_RE = /^    def ([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/;

  let currentClass: string | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // Track current class (when we see a top-level class def)
    const classM = CLASS_RE.exec(line);
    if (classM) {
      currentClass = classM[1];
      symbols.push({
        name: classM[1],
        kind: 'class',
        spanStart: i,
        spanEnd: i,
        signature: line.slice(0, 512),
        isExported: true,
      });
      continue;
    }
    // Method inside class (4-space indent)
    const methodM = METHOD_RE.exec(line);
    if (methodM && currentClass) {
      symbols.push({
        name: `${currentClass}#${methodM[1]}`,
        kind: 'method',
        spanStart: i,
        spanEnd: i,
        signature: line.slice(0, 512),
        isExported: false,
      });
      continue;
    }
    // Top-level function (no leading whitespace)
    const defM = DEF_RE.exec(line);
    if (defM) {
      // If line starts at col 0, it's top-level
      if (!line.startsWith(' ') && !line.startsWith('\t')) {
        currentClass = null; // leaving a class
        symbols.push({
          name: defM[1],
          kind: 'function',
          spanStart: i,
          spanEnd: i,
          signature: line.slice(0, 512),
          isExported: true,
        });
      }
    }
    // If we hit a non-indented non-def/class line, reset currentClass
    if (line.length > 0 && !line.startsWith(' ') && !line.startsWith('\t') && !line.startsWith('#')) {
      if (!CLASS_RE.test(line) && !DEF_RE.test(line)) {
        currentClass = null;
      }
    }
  }
  return symbols;
}

export function extractPythonImports(source: string): ImportSpec[] {
  const lines = source.split('\n');
  const imports: ImportSpec[] = [];
  const IMPORT_RE = /^\s*import\s+([a-zA-Z_][a-zA-Z0-9_]*)/;
  const FROM_RE = /^\s*from\s+(\.+[a-zA-Z0-9_\.]*|[a-zA-Z_][a-zA-Z0-9_\.]*)\s+import\s+/;

  for (const line of lines) {
    const fromM = FROM_RE.exec(line);
    if (fromM) {
      const spec = fromM[1];
      const isRelative = spec.startsWith('.');
      imports.push({ specifier: spec, isRelative });
      continue;
    }
    const importM = IMPORT_RE.exec(line);
    if (importM) {
      imports.push({ specifier: importM[1], isRelative: false });
    }
  }
  return imports;
}

// ─── Quarto / RMarkdown extractor ────────────────────────────────────────────

interface QmdChunk {
  label: string;
  lang: 'r' | 'python';
  spanStart: number; // line of opening ```{lang}
  spanEnd: number;   // line of closing ```
  header: string;    // first line of chunk header (truncated to 512)
  body: string[];    // lines of chunk body
}

/**
 * Split a .qmd / .Rmd source into labeled code chunks.
 * Handles:
 *   ```{r}
 *   ```{r label}
 *   ```{r label, opts...}
 *   ```{python}
 *   ```{python label}
 *   ```{python label, opts...}
 */
function splitQmdChunks(source: string): QmdChunk[] {
  const lines = source.split('\n');
  const chunks: QmdChunk[] = [];
  const CHUNK_OPEN_RE = /^```\{(r|python)(?:\s+([a-zA-Z0-9_.-]+))?(,.*?)?\}$/;
  const CHUNK_CLOSE_RE = /^```\s*$/;

  let inChunk = false;
  let chunkLang: 'r' | 'python' = 'r';
  let chunkLabel = '';
  let chunkHeader = '';
  let chunkStart = 0;
  let chunkBody: string[] = [];
  let chunkCounter = 0;

  // Skip YAML front-matter (between first --- and second ---)
  let yamlEnd = 0;
  if (lines[0]?.trim() === '---') {
    for (let i = 1; i < lines.length; i++) {
      if (lines[i].trim() === '---') {
        yamlEnd = i;
        break;
      }
    }
  }

  for (let i = yamlEnd + 1; i < lines.length; i++) {
    const line = lines[i];
    if (!inChunk) {
      const m = CHUNK_OPEN_RE.exec(line.trim());
      if (m) {
        inChunk = true;
        chunkLang = m[1] as 'r' | 'python';
        chunkCounter++;
        chunkLabel = m[2] ?? `chunk_${chunkCounter}`;
        chunkHeader = line.slice(0, 512);
        chunkStart = i;
        chunkBody = [];
      }
    } else {
      if (CHUNK_CLOSE_RE.test(line.trim())) {
        chunks.push({
          label: chunkLabel,
          lang: chunkLang,
          spanStart: chunkStart,
          spanEnd: i,
          header: chunkHeader,
          body: chunkBody,
        });
        inChunk = false;
        chunkBody = [];
      } else {
        chunkBody.push(line);
      }
    }
  }
  return chunks;
}

/**
 * Extract CodeSymbol entries + ImportSpec entries from a .qmd/.Rmd file.
 *
 * Returns:
 *   - symbols: CodeSymbol entries (chunks + any function defs inside chunks)
 *   - imports: ImportSpec entries (from source()/library() inside chunks)
 */
export function extractQmdChunks(source: string): {
  symbols: ExtractedSymbol[];
  imports: ImportSpec[];
} {
  const chunks = splitQmdChunks(source);
  const symbols: ExtractedSymbol[] = [];
  const imports: ImportSpec[] = [];

  for (const chunk of chunks) {
    // Emit the chunk itself as a CodeSymbol
    symbols.push({
      name: chunk.label,
      kind: 'chunk',
      spanStart: chunk.spanStart,
      spanEnd: chunk.spanEnd,
      signature: chunk.header,
      isExported: false,
      lang: chunk.lang,
    });

    // Parse chunk body
    const chunkSource = chunk.body.join('\n');
    if (chunk.lang === 'r') {
      const rSymbols = extractRSymbols(chunkSource);
      // Adjust span offsets: they're relative to chunk body start
      for (const s of rSymbols) {
        symbols.push({
          ...s,
          spanStart: chunk.spanStart + 1 + s.spanStart,
          spanEnd: chunk.spanStart + 1 + s.spanEnd,
        });
      }
      const rImports = extractRImports(chunkSource);
      imports.push(...rImports);
    } else if (chunk.lang === 'python') {
      const pySymbols = extractPythonSymbols(chunkSource);
      for (const s of pySymbols) {
        symbols.push({
          ...s,
          spanStart: chunk.spanStart + 1 + s.spanStart,
          spanEnd: chunk.spanStart + 1 + s.spanEnd,
        });
      }
      const pyImports = extractPythonImports(chunkSource);
      imports.push(...pyImports);
    }
  }

  return { symbols, imports };
}

// ─── External module stub writer ──────────────────────────────────────────────

/**
 * MERGE a stub CodeFile node for an external package dependency.
 * Uses id: `ext:pkg:<pkgName>` with lang: `<baseLang>-pkg` (e.g. `r-pkg`).
 * Idempotent — safe to call multiple times for the same package.
 */
function ensureExternalModule(
  conn: Connection,
  pkgName: string,
  baseLang: string,
): string {
  const extId = `ext:pkg:${pkgName}`;
  const extLang = `${baseLang}-pkg`;
  conn.querySync(`
    MERGE (f:CodeFile {id: ${cy(extId)}})
    SET f.repo_id = 'external',
        f.commit_sha = 'external',
        f.path = ${cy(`external:${pkgName}`)},
        f.lang = ${cy(extLang)},
        f.line_count = 0
  `);
  return extId;
}

// ─── ID generators ──────────────────────────────────────────────────────────

function repoNodeId(repoId: string): string {
  return `repo:${repoId}`;
}

function moduleNodeId(repoId: string, modPath: string): string {
  return `mod:${repoId}:${modPath}`;
}

function fileNodeId(repoId: string, commitSha: string, filePath: string): string {
  return `file:${repoId}:${commitSha}:${filePath}`;
}

function symbolNodeId(fileId: string, name: string, kind: SymbolKind, spanStart: number): string {
  return `sym:${fileId}:${name}:${kind}:${spanStart}`;
}

// ─── ts-morph cross-file call resolver ──────────────────────────────────────

/**
 * Build a ts-morph Project for call resolution.
 * Returns null if tsconfig is missing or ts-morph fails to initialize.
 */
function buildTsMorphProject(tsConfigPath: string): Project | null {
  try {
    if (!existsSync(tsConfigPath)) return null;
    return new Project({
      tsConfigFilePath: tsConfigPath,
      skipAddingFilesFromTsConfig: true,
    });
  } catch {
    return null;
  }
}

/**
 * For a given source file, extract all call expression targets that can be
 * resolved to a declaration in another file within the project.
 *
 * Returns an array of { callerName, calleeName, calleeFilePath, isResolved }.
 * callerName is the enclosing function/method name (best-effort).
 */
interface CallEdge {
  callerName: string;
  calleeName: string;
  calleeFilePath: string; // absolute path
  isResolved: boolean;
}

function extractCrossFileCalls(
  project: Project,
  absPath: string,
  repoRoot: string,
): CallEdge[] {
  const edges: CallEdge[] = [];
  let sf;
  try {
    sf = project.addSourceFileAtPath(absPath);
  } catch {
    return edges;
  }

  const calls = sf.getDescendantsOfKind(SyntaxKind.CallExpression);

  for (const call of calls) {
    const expr = call.getExpression();
    let calleeName: string;

    // Determine the callee name from the expression text
    if (expr.getKind() === SyntaxKind.PropertyAccessExpression) {
      // e.g. conn.querySync → "querySync"
      const propAccess = expr.asKindOrThrow(SyntaxKind.PropertyAccessExpression);
      calleeName = propAccess.getName();
    } else {
      calleeName = expr.getText().split('.').pop() ?? expr.getText();
    }
    if (!calleeName || calleeName.length === 0) continue;

    // Resolve symbol
    let calleeFilePath = '';
    let isResolved = false;
    try {
      const symbol = expr.getSymbol();
      if (symbol) {
        const decls = symbol.getDeclarations();
        if (decls.length > 0) {
          const declFile = decls[0].getSourceFile().getFilePath();
          // Only include if the declaration is inside repoRoot (intra-repo)
          if (declFile.startsWith(repoRoot) && declFile !== absPath) {
            calleeFilePath = declFile;
            isResolved = true;
          }
        }
      }
    } catch {
      // Unresolvable — skip
      continue;
    }

    if (!isResolved) continue;

    // Find the enclosing function/method name (best-effort)
    let callerName = '<file>';
    let node: ReturnType<typeof call.getParent> = call.getParent();
    while (node) {
      const kind = node.getKind();
      if (
        kind === SyntaxKind.FunctionDeclaration ||
        kind === SyntaxKind.MethodDeclaration ||
        kind === SyntaxKind.ArrowFunction ||
        kind === SyntaxKind.FunctionExpression
      ) {
        try {
          // @ts-ignore — getNameOrThrow available on named nodes
          callerName = node.getName?.() ?? '<anonymous>';
        } catch {
          callerName = '<anonymous>';
        }
        break;
      }
      node = node.getParent();
    }

    edges.push({ callerName, calleeName, calleeFilePath, isResolved });
  }

  return edges;
}

// ─── Core ingestion helpers ──────────────────────────────────────────────────

interface FileRecord {
  fileId: string;
  absPath: string;
  relPath: string;
  lang: string;
}

/**
 * Write CodeFile node + module grouping. Returns the fileId.
 */
function writeFile(
  conn: Connection,
  absPath: string,
  relPath: string,
  lang: string,
  repoId: string,
  repoNodeIdStr: string,
  commitSha: string,
  moduleCache: Map<string, string>,
  result: CodeIngestResult,
): string {
  const fId = fileNodeId(repoId, commitSha, relPath);
  const parts = relPath.split('/');
  const modPath = parts.length > 1 ? parts[0] : '.';

  if (!moduleCache.has(modPath)) {
    const mId = moduleNodeId(repoId, modPath);
    conn.querySync(`
      MERGE (m:CodeModule {id: ${cy(mId)}})
      SET m.repo_id = ${cy(repoId)},
          m.path = ${cy(modPath)},
          m.name = ${cy(modPath)}
    `);
    conn.querySync(`
      MATCH (r:CodeRepo {id: ${cy(repoNodeIdStr)}}), (m:CodeModule {id: ${cy(mId)}})
      MERGE (r)-[:REPO_CONTAINS_MODULE]->(m)
    `);
    moduleCache.set(modPath, mId);
    result.modules++;
  }

  const mId = moduleCache.get(modPath)!;

  let lineCount = 0;
  try {
    const content = readFileSync(absPath, 'utf8');
    lineCount = content.split('\n').length;
  } catch {
    lineCount = 0;
  }

  conn.querySync(`
    MERGE (f:CodeFile {id: ${cy(fId)}})
    SET f.repo_id = ${cy(repoId)},
        f.commit_sha = ${cy(commitSha)},
        f.path = ${cy(relPath)},
        f.lang = ${cy(lang)},
        f.line_count = ${cy(lineCount)}
  `);
  conn.querySync(`
    MATCH (m:CodeModule {id: ${cy(mId)}}), (f:CodeFile {id: ${cy(fId)}})
    MERGE (m)-[:MODULE_CONTAINS_FILE]->(f)
  `);
  result.files++;

  return fId;
}

/**
 * Extract symbols from a file and write them to Kuzu.
 * Returns a map of symbolName → symbolId for CALLS resolution.
 * Dispatches on lang: ts/tsx use ast-grep; r uses Rscript with a line-based
 * fallback; py is line-based; qmd/rmd use the chunk splitter.
 *
 * For R files `extractRViaRscript` is tried first when Rscript is available:
 * it gives correct multi-line span_end values and resolves
 * source(here::here(...)) paths that a line-based scan cannot.
 */
function writeSymbols(
  conn: Connection,
  source: string,
  fileId: string,
  repoId: string,
  commitSha: string,
  lang: string,
  result: CodeIngestResult,
  /** Absolute path to the file on disk — needed for the Rscript extractor. */
  absPath?: string,
): Map<string, string> {
  const nameToId = new Map<string, string>();
  let symbols: ExtractedSymbol[] = [];

  try {
    const langLower = lang.toLowerCase();
    if (langLower === 'ts' || langLower === 'tsx') {
      symbols = extractSymbols(source, langLower);
    } else if (langLower === 'r') {
      // Prefer the Rscript parser; fall back to the line-based extractor.
      let usedRscript = false;
      if (absPath) {
        const rResult = extractRViaRscript(absPath);
        if (rResult) {
          usedRscript = true;
          symbols = rResult.symbols.map((s) => ({
            name: s.name,
            kind: s.kind as SymbolKind,
            spanStart: s.span_start,
            spanEnd: s.span_end,
            signature: s.signature,
            isExported: s.is_exported,
          }));
        }
      }
      if (!usedRscript) {
        symbols = extractRSymbols(source);
      }
    } else if (langLower === 'py') {
      symbols = extractPythonSymbols(source);
    } else if (langLower === 'qmd' || langLower === 'rmd') {
      const { symbols: qmdSymbols } = extractQmdChunks(source);
      symbols = qmdSymbols;
    }
    // Unknown lang: no symbols (non-fatal)
  } catch {
    // parse error — non-fatal
  }

  for (const sym of symbols) {
    const sId = symbolNodeId(fileId, sym.name, sym.kind, sym.spanStart);
    // For chunk symbols, use the chunk's sub-language; otherwise use the file's lang
    const symLang = sym.lang ?? lang;
    conn.querySync(`
      MERGE (s:CodeSymbol {id: ${cy(sId)}})
      SET s.file_id = ${cy(fileId)},
          s.repo_id = ${cy(repoId)},
          s.commit_sha = ${cy(commitSha)},
          s.name = ${cy(sym.name)},
          s.kind = ${cy(sym.kind)},
          s.lang = ${cy(symLang)},
          s.span_start = ${cy(sym.spanStart)},
          s.span_end = ${cy(sym.spanEnd)},
          s.signature = ${cy(sym.signature)},
          s.is_exported = ${cy(sym.isExported ? 1 : 0)}
    `);
    conn.querySync(`
      MATCH (f:CodeFile {id: ${cy(fileId)}}), (s:CodeSymbol {id: ${cy(sId)}})
      MERGE (f)-[:FILE_CONTAINS_SYMBOL]->(s)
    `);
    result.symbols++;
    // Map bare name and class#method style
    nameToId.set(sym.name, sId);
    // Also map just the method part for resolution convenience
    if (sym.name.includes('#')) {
      const methodPart = sym.name.split('#')[1];
      if (methodPart && !nameToId.has(methodPart)) {
        nameToId.set(methodPart, sId);
      }
    }
  }

  return nameToId;
}

/**
 * Write IMPORTS edges.
 * - TS/TSX: intra-repo relative imports only.
 * - R/r: source() → intra-repo; library()/require() → external module stub.
 * - Python: import X / from X import Y → external stubs; relative → skip (no resolution).
 * - QMD/RMD: delegates chunk body imports to R or Python handler.
 */
function writeImports(
  conn: Connection,
  source: string,
  lang: string,
  fileId: string,
  absPath: string,
  repoRoot: string,
  pathKeyToFileId: Map<string, string>,
  result: CodeIngestResult,
): void {
  const langLower = lang.toLowerCase();

  if (langLower === 'ts' || langLower === 'tsx') {
    // TypeScript: intra-repo relative imports only
    let importSpecifiers: string[] = [];
    try {
      importSpecifiers = extractImports(source, langLower);
    } catch {
      return;
    }
    for (const spec of importSpecifiers) {
      if (!spec.startsWith('.')) continue;
      const absDir = dirname(absPath);
      const resolved = resolve(absDir, spec);
      const relResolved = relative(repoRoot, resolved);
      const targetId =
        pathKeyToFileId.get(relResolved) ??
        pathKeyToFileId.get(join(relResolved, 'index'));

      if (targetId && targetId !== fileId) {
        conn.querySync(`
          MATCH (from:CodeFile {id: ${cy(fileId)}}), (to:CodeFile {id: ${cy(targetId)}})
          MERGE (from)-[r:IMPORTS]->(to)
          SET r.import_specifier = ${cy(spec)}
        `);
        result.imports++;
      }
    }
    return;
  }

  if (langLower === 'r') {
    writeRImports(conn, source, fileId, absPath, repoRoot, pathKeyToFileId, result);
    return;
  }

  if (langLower === 'py') {
    writePythonImports(conn, source, fileId, result);
    return;
  }

  if (langLower === 'qmd' || langLower === 'rmd') {
    // Parse chunks and delegate to the appropriate handler
    const { imports } = extractQmdChunks(source);
    const chunks = splitQmdChunks(source);
    for (const chunk of chunks) {
      const chunkSource = chunk.body.join('\n');
      if (chunk.lang === 'r') {
        writeRImports(conn, chunkSource, fileId, absPath, repoRoot, pathKeyToFileId, result);
      } else if (chunk.lang === 'python') {
        writePythonImports(conn, chunkSource, fileId, result);
      }
    }
    // imports is already collected — but we used the chunk loop above for actual writes
    void imports; // suppress unused warning
    return;
  }
}

/**
 * Write IMPORTS edges for R files (source + library/require).
 *
 * When Rscript is available, also resolves source(here::here(...)) and
 * source(file.path(...)) patterns that the line-based scan cannot handle.
 * The two import lists (Rscript + regex) are merged; Rscript imports are
 * preferred for source() calls (they include here::here paths) while the
 * regex path covers library()/require() (Rscript extractor does not emit those).
 */
function writeRImports(
  conn: Connection,
  source: string,
  fileId: string,
  absPath: string,
  repoRoot: string,
  pathKeyToFileId: Map<string, string>,
  result: CodeIngestResult,
): void {
  const absDir = dirname(absPath);

  // Line-based imports (covers library/require and literal source() paths)
  const regexImports = extractRImports(source);

  // Extra source() imports from Rscript (covers here::here patterns)
  const rscriptResult = existsSync(absPath) ? extractRViaRscript(absPath) : null;
  const rscriptSourceImports: ImportSpec[] = rscriptResult
    ? rscriptResult.imports.map((i) => ({ specifier: i.specifier, isRelative: i.is_relative }))
    : [];

  // Merge: library/require from regex, source() from rscript (prefer) + regex fallback
  // Deduplicate by specifier to avoid double-writing
  const seen = new Set<string>();
  const allImports: ImportSpec[] = [];

  // Add non-relative (library/require) from regex first
  for (const imp of regexImports) {
    if (!imp.isRelative) {
      allImports.push(imp);
      seen.add(imp.specifier);
    }
  }
  // Add Rscript source() imports (superset of regex source() coverage)
  for (const imp of rscriptSourceImports) {
    if (!seen.has(imp.specifier)) {
      allImports.push(imp);
      seen.add(imp.specifier);
    }
  }
  // Add any regex source() imports not already covered by rscript
  for (const imp of regexImports) {
    if (imp.isRelative && !seen.has(imp.specifier)) {
      allImports.push(imp);
      seen.add(imp.specifier);
    }
  }

  for (const imp of allImports) {
    if (imp.isRelative) {
      // source("relative/path.R") → resolve and find in graph
      const resolved = resolve(absDir, imp.specifier);
      const relResolved = relative(repoRoot, resolved);
      // Try with extension, then without (strip known R extensions)
      const withoutExt = relResolved.replace(/\.(R|r|rmd|qmd)$/i, '');
      const targetId =
        pathKeyToFileId.get(relResolved) ??
        pathKeyToFileId.get(withoutExt);

      if (targetId && targetId !== fileId) {
        conn.querySync(`
          MATCH (from:CodeFile {id: ${cy(fileId)}}), (to:CodeFile {id: ${cy(targetId)}})
          MERGE (from)-[r:IMPORTS]->(to)
          SET r.import_specifier = ${cy(imp.specifier)}
        `);
        result.imports++;
      }
    } else {
      // library(pkg) / require(pkg) → external stub node
      const extId = ensureExternalModule(conn, imp.specifier, 'r');
      conn.querySync(`
        MATCH (from:CodeFile {id: ${cy(fileId)}}), (to:CodeFile {id: ${cy(extId)}})
        MERGE (from)-[r:IMPORTS]->(to)
        SET r.import_specifier = ${cy(imp.specifier)}
      `);
      result.imports++;
    }
  }
}

/**
 * Write IMPORTS edges for Python files.
 */
function writePythonImports(
  conn: Connection,
  source: string,
  fileId: string,
  result: CodeIngestResult,
): void {
  const imports = extractPythonImports(source);
  for (const imp of imports) {
    if (imp.isRelative) {
      // Relative imports (from . import X) — skip resolution for now
      continue;
    }
    // External module: import X or from X import Y
    const extId = ensureExternalModule(conn, imp.specifier, 'py');
    conn.querySync(`
      MATCH (from:CodeFile {id: ${cy(fileId)}}), (to:CodeFile {id: ${cy(extId)}})
      MERGE (from)-[r:IMPORTS]->(to)
      SET r.import_specifier = ${cy(imp.specifier)}
    `);
    result.imports++;
  }
}

// ─── Extension normalization ──────────────────────────────────────────────────

/**
 * Strip known source extensions for pathKeyToFileId lookups.
 * Covers TS/TSX/JS/JSX and R/r/py/qmd/rmd.
 */
function stripKnownExt(relPath: string): string {
  return relPath.replace(/\.(ts|tsx|js|jsx|R|r|py|qmd|rmd)$/, '');
}

// ─── Main ingest function ────────────────────────────────────────────────────

export async function ingestRepo(config: IngestConfig): Promise<CodeIngestResult> {
  const t0 = Date.now();
  const conn = config.kuzu.conn;
  const repoId = config.repoId;
  const repoRoot = resolve(config.repoRoot);
  const commitSha = config.commitSha ?? 'unknown';
  const langs = config.langs ?? ['ts', 'tsx'];
  const rebuild = config.rebuild ?? true;
  // walkFiles uses the raw extension; lowercase for set membership
  const exts = new Set(langs.map((l) => l.toLowerCase()));
  // Also add uppercase R if r is in langs (file extension may be .R)
  if (exts.has('r')) exts.add('R'.toLowerCase()); // already lowercase

  const result: CodeIngestResult = {
    repos: 0,
    modules: 0,
    files: 0,
    symbols: 0,
    calls: 0,
    imports: 0,
    errors: [],
  } as unknown as CodeIngestResult;

  // ── Rebuild: delete existing code nodes for this repo ─────────────────────
  if (rebuild) {
    conn.querySync(`MATCH (s:CodeSymbol {repo_id: ${cy(repoId)}}) DETACH DELETE s`);
    conn.querySync(`MATCH (f:CodeFile {repo_id: ${cy(repoId)}}) DETACH DELETE f`);
    conn.querySync(`MATCH (m:CodeModule {repo_id: ${cy(repoId)}}) DETACH DELETE m`);
    conn.querySync(`MATCH (r:CodeRepo {id: ${cy(repoNodeId(repoId))}}) DETACH DELETE r`);
  }

  // ── MERGE CodeRepo ────────────────────────────────────────────────────────
  const rId = repoNodeId(repoId);
  conn.querySync(`
    MERGE (r:CodeRepo {id: ${cy(rId)}})
    SET r.name = ${cy(repoId)},
        r.root_path = ${cy(repoRoot)}
  `);
  result.repos = 1;

  // ── ts-morph setup ────────────────────────────────────────────────────────
  // Resolve tsconfig: use provided path, or auto-discover at repo root / parent
  let tsConfigPath: string | null = null;
  if (config.tsConfigPath !== null) {
    if (config.tsConfigPath) {
      tsConfigPath = config.tsConfigPath;
    } else {
      // Auto-discover: try repoRoot first, then parent
      const inRepo = join(repoRoot, 'tsconfig.json');
      const inParent = join(dirname(repoRoot), 'tsconfig.json');
      tsConfigPath = existsSync(inRepo) ? inRepo : existsSync(inParent) ? inParent : null;
    }
  }

  const tsMorphProject = tsConfigPath ? buildTsMorphProject(tsConfigPath) : null;

  // ── Walk files ────────────────────────────────────────────────────────────
  // walkFiles uses lowercase ext comparison; .R files have ext 'R' (uppercase)
  // We need to handle this: add both 'r' and 'R' to the walk set if needed.
  const walkExts = new Set(exts);
  if (walkExts.has('r')) {
    // Bun.Glob is case-sensitive on macOS; we need to walk both .r and .R
    // Since walkFiles uses extname().slice(1).toLowerCase(), both map to 'r'
    // but we still need the Set to contain 'r' to match the lowercase result.
    // No change needed — extname returns the actual case, then we lowercase it.
  }
  const files = walkFiles(repoRoot, walkExts);
  const filesTotal = files.length;

  const fileIdToPath = new Map<string, string>();
  const pathKeyToFileId = new Map<string, string>();
  const moduleCache = new Map<string, string>();

  // First pass: create CodeFile nodes
  const fileIds: FileRecord[] = [];

  for (let i = 0; i < files.length; i++) {
    const absPath = files[i];
    const relPath = relative(repoRoot, absPath);
    const ext = extname(absPath).slice(1).toLowerCase();
    const lang = ext;
    const fId = fileNodeId(repoId, commitSha, relPath);
    fileIds.push({ fileId: fId, absPath, relPath, lang });
    fileIdToPath.set(fId, absPath);

    const withoutExt = stripKnownExt(relPath);
    pathKeyToFileId.set(withoutExt, fId);
    // Also store with original relPath for direct source() lookups
    pathKeyToFileId.set(relPath, fId);

    writeFile(conn, absPath, relPath, lang, repoId, rId, commitSha, moduleCache, result);
  }

  // fileId → symbol name → symbolId (for cross-file CALLS resolution)
  const fileSymbolIndex = new Map<string, Map<string, string>>();
  // absolute path → fileId
  const absPathToFileId = new Map<string, string>();
  for (const { fileId, absPath } of fileIds) {
    absPathToFileId.set(absPath, fileId);
  }

  // Second pass: parse symbols, imports, and collect intra-file call stubs
  for (let i = 0; i < fileIds.length; i++) {
    const { fileId, absPath, relPath, lang } = fileIds[i];

    config.onProgress?.({ filesProcessed: i, filesTotal, currentFile: relPath });

    let source: string;
    try {
      source = readFileSync(absPath, 'utf8');
    } catch (err) {
      result.errors.push({ file: relPath, error: (err as Error).message });
      continue;
    }

    const nameToId = writeSymbols(conn, source, fileId, repoId, commitSha, lang, result, absPath);
    fileSymbolIndex.set(fileId, nameToId);

    writeImports(conn, source, lang, fileId, absPath, repoRoot, pathKeyToFileId, result);
  }

  // Third pass: cross-file CALLS resolution via ts-morph (TS/TSX only)
  if (tsMorphProject) {
    const tsFileIds = fileIds.filter((f) => f.lang === 'ts' || f.lang === 'tsx');
    for (const { fileId, absPath, relPath } of tsFileIds) {
      const callerSymbols = fileSymbolIndex.get(fileId) ?? new Map<string, string>();

      let callEdges: CallEdge[] = [];
      try {
        callEdges = extractCrossFileCalls(tsMorphProject, absPath, repoRoot);
      } catch (err) {
        result.errors.push({ file: relPath, error: `ts-morph: ${(err as Error).message}` });
        continue;
      }

      for (const edge of callEdges) {
        // Skip builtin globals (console, Array, etc.): they would become hubs
        if (isBuiltin(edge.calleeName, 'ts')) continue;

        // Resolve callee file → fileId
        const calleeFileId = absPathToFileId.get(edge.calleeFilePath);
        if (!calleeFileId) continue;

        // Find the callee symbolId in that file
        const calleeSymbols = fileSymbolIndex.get(calleeFileId);
        const calleeId = calleeSymbols?.get(edge.calleeName);
        if (!calleeId) continue;

        // Find the caller symbolId (best-effort: match by name)
        const callerId = callerSymbols.get(edge.callerName);
        if (!callerId) continue;

        // Write CALLS edge
        try {
          conn.querySync(`
            MATCH (caller:CodeSymbol {id: ${cy(callerId)}}),
                  (callee:CodeSymbol {id: ${cy(calleeId)}})
            MERGE (caller)-[r:CALLS]->(callee)
            SET r.call_count = 1,
                r.is_resolved = 1
          `);
          result.calls++;
        } catch {
          // Duplicate or constraint error — non-fatal
        }
      }
    }
  }

  config.onProgress?.({ filesProcessed: filesTotal, filesTotal, currentFile: '' });

  return { ...result, elapsedMs: Date.now() - t0 };
}

// ─── Incremental ingest ──────────────────────────────────────────────────────

/**
 * Incremental ingest: re-process only the specified changed files.
 *
 * 1. Deletes existing CodeSymbol nodes (and their edges) for the affected files.
 * 2. Re-extracts symbols, imports, and CALLS for those files only.
 * 3. Leaves all other nodes/edges intact.
 *
 * The CodeFile and CodeRepo nodes are preserved (only symbols are deleted).
 * If a changed file is new (not yet in the graph), it is created.
 *
 * @param config      Same IngestConfig as ingestRepo.
 * @param changedFiles  Absolute or repo-relative paths to the changed files.
 */
export async function ingestFiles(
  config: IngestConfig,
  changedFiles: string[],
): Promise<CodeIngestResult> {
  const t0 = Date.now();
  const conn = config.kuzu.conn;
  const repoId = config.repoId;
  const repoRoot = resolve(config.repoRoot);
  const commitSha = config.commitSha ?? 'unknown';
  const langs = config.langs ?? ['ts', 'tsx'];

  const result: CodeIngestResult = {
    repos: 0,
    modules: 0,
    files: 0,
    symbols: 0,
    calls: 0,
    imports: 0,
    errors: [],
  } as unknown as CodeIngestResult;

  if (changedFiles.length === 0) {
    return { ...result, elapsedMs: Date.now() - t0 };
  }

  // Normalize changed file paths to relative
  const normalizedChanged = changedFiles.map((f) => {
    const abs = resolve(f);
    if (abs.startsWith(repoRoot)) return relative(repoRoot, abs);
    return f; // already relative
  });

  // Ensure CodeRepo exists
  const rId = repoNodeId(repoId);
  conn.querySync(`
    MERGE (r:CodeRepo {id: ${cy(rId)}})
    SET r.name = ${cy(repoId)},
        r.root_path = ${cy(repoRoot)}
  `);
  result.repos = 1;

  // Build module cache from existing modules in the graph
  const moduleCache = new Map<string, string>();

  // For import resolution, we need the full pathKeyToFileId map
  // from the existing graph state (all files, not just changed ones)
  const pathKeyToFileId = new Map<string, string>();
  try {
    const allFilesResult = conn.querySync(
      `MATCH (f:CodeFile {repo_id: ${cy(repoId)}}) RETURN f.id AS id, f.path AS path`
    );
    const allFileRows = rowsOf(allFilesResult) as Array<Record<string, unknown>>;
    for (const row of allFileRows) {
      const relPath = String(row.path);
      const fileId = String(row.id);
      const withoutExt = stripKnownExt(relPath);
      pathKeyToFileId.set(withoutExt, fileId);
      pathKeyToFileId.set(relPath, fileId); // also store with extension for source() lookups
    }
  } catch {
    // Graph might be empty — OK
  }

  // ts-morph setup
  let tsConfigPath: string | null = null;
  if (config.tsConfigPath !== null) {
    if (config.tsConfigPath) {
      tsConfigPath = config.tsConfigPath;
    } else {
      const inRepo = join(repoRoot, 'tsconfig.json');
      const inParent = join(dirname(repoRoot), 'tsconfig.json');
      tsConfigPath = existsSync(inRepo) ? inRepo : existsSync(inParent) ? inParent : null;
    }
  }
  const tsMorphProject = tsConfigPath ? buildTsMorphProject(tsConfigPath) : null;

  const processedFileIds: Array<{ fileId: string; absPath: string; relPath: string; lang: string }> = [];

  for (const relPath of normalizedChanged) {
    const ext = extname(relPath).slice(1).toLowerCase();
    if (!langs.map((l) => l.toLowerCase()).includes(ext)) continue;

    const absPath = join(repoRoot, relPath);
    if (!existsSync(absPath)) continue;

    const lang = ext;
    const fId = fileNodeId(repoId, commitSha, relPath);

    // Delete ALL existing CodeFile nodes for this path (any commitSha) and their symbols.
    try {
      conn.querySync(`
        MATCH (f:CodeFile {repo_id: ${cy(repoId)}, path: ${cy(relPath)}})
        MATCH (f)-[:FILE_CONTAINS_SYMBOL]->(s:CodeSymbol)
        DETACH DELETE s
      `);
    } catch {
      // No symbols yet — non-fatal
    }
    try {
      conn.querySync(`
        MATCH (f:CodeFile {repo_id: ${cy(repoId)}, path: ${cy(relPath)}})
        DETACH DELETE f
      `);
    } catch {
      // No file yet — non-fatal
    }

    // Re-create / update CodeFile node (with new commitSha)
    writeFile(conn, absPath, relPath, lang, repoId, rId, commitSha, moduleCache, result);

    // Update pathKeyToFileId with this file
    const withoutExt = stripKnownExt(relPath);
    pathKeyToFileId.set(withoutExt, fId);
    pathKeyToFileId.set(relPath, fId);

    processedFileIds.push({ fileId: fId, absPath, relPath, lang });
  }

  // For each changed file: write symbols + imports
  const fileSymbolIndex = new Map<string, Map<string, string>>();
  const absPathToFileId = new Map<string, string>();

  for (const { fileId, absPath, relPath, lang } of processedFileIds) {
    absPathToFileId.set(absPath, fileId);

    let source: string;
    try {
      source = readFileSync(absPath, 'utf8');
    } catch (err) {
      result.errors.push({ file: relPath, error: (err as Error).message });
      continue;
    }

    const nameToId = writeSymbols(conn, source, fileId, repoId, commitSha, lang, result, absPath);
    fileSymbolIndex.set(fileId, nameToId);

    writeImports(conn, source, lang, fileId, absPath, repoRoot, pathKeyToFileId, result);
  }

  // Cross-file CALLS resolution for changed TS/TSX files
  if (tsMorphProject) {
    // We need symbol indexes for all files in the graph (to find callees in unchanged files)
    const globalSymbolIndex = new Map<string, string>(); // name → id (last-wins for ambiguous names)
    try {
      const symResult = conn.querySync(
        `MATCH (s:CodeSymbol {repo_id: ${cy(repoId)}}) RETURN s.id AS id, s.name AS name, s.file_id AS file_id`
      );
      const symRows = rowsOf(symResult) as Array<Record<string, unknown>>;
      for (const row of symRows) {
        const name = String(row.name);
        const id = String(row.id);
        const fid = String(row.file_id);
        if (!fileSymbolIndex.has(fid)) {
          // Unchanged file — add to global index
          globalSymbolIndex.set(name, id);
        }
      }
    } catch {
      // OK
    }

    // Also get path→fileId for unchanged files
    const globalAbsPathToFileId = new Map<string, string>();
    for (const [withoutExt, fileId] of pathKeyToFileId) {
      for (const ext of langs) {
        const relPath = `${withoutExt}.${ext}`;
        const absPath = join(repoRoot, relPath);
        if (existsSync(absPath)) {
          globalAbsPathToFileId.set(absPath, fileId);
          break;
        }
      }
    }

    const tsFileIds = processedFileIds.filter((f) => f.lang === 'ts' || f.lang === 'tsx');
    for (const { fileId, absPath, relPath } of tsFileIds) {
      const callerSymbols = fileSymbolIndex.get(fileId) ?? new Map<string, string>();

      let callEdges: CallEdge[] = [];
      try {
        callEdges = extractCrossFileCalls(tsMorphProject, absPath, repoRoot);
      } catch (err) {
        result.errors.push({ file: relPath, error: `ts-morph: ${(err as Error).message}` });
        continue;
      }

      for (const edge of callEdges) {
        // Skip builtin globals so they do not become hubs
        if (isBuiltin(edge.calleeName, 'ts')) continue;

        // Find callee in changed file index or global index
        const calleeFileId =
          absPathToFileId.get(edge.calleeFilePath) ??
          globalAbsPathToFileId.get(edge.calleeFilePath);
        if (!calleeFileId) continue;

        const calleeSymbols = fileSymbolIndex.get(calleeFileId);
        const calleeId =
          calleeSymbols?.get(edge.calleeName) ?? globalSymbolIndex.get(edge.calleeName);
        if (!calleeId) continue;

        const callerId = callerSymbols.get(edge.callerName);
        if (!callerId) continue;

        try {
          conn.querySync(`
            MATCH (caller:CodeSymbol {id: ${cy(callerId)}}),
                  (callee:CodeSymbol {id: ${cy(calleeId)}})
            MERGE (caller)-[r:CALLS]->(callee)
            SET r.call_count = 1,
                r.is_resolved = 1
          `);
          result.calls++;
        } catch {
          // Non-fatal
        }
      }
    }
  }

  return { ...result, elapsedMs: Date.now() - t0 };
}

// ─── Engram cross-link pass ──────────────────────────────────────────────────

/**
 * Configuration for the optional cross-link ingester pass.
 * Gated behind `CONNECTOME_CODE_CROSS_LINK=true`.
 */
/** The slice of `Connectome` the cross-link pass needs (tests pass a stub). */
export interface EngramRetriever {
  retrieve(query: { text?: string; types?: readonly EngramType[]; limit?: number }): Promise<Array<{ engram: { id: string }; score: number }>>;
}

export interface CrossLinkConfig {
  /** Pre-opened Kuzu connection. */
  kuzu: { conn: Connection };
  /** Scope to symbols from this repo. */
  repoId: string;
  /**
   * Where related engrams come from: normally the running `Connectome`
   * (`connectome.retrieve()`), so the pass needs no HTTP round-trip.
   */
  connectome: EngramRetriever;
  /** Top-K engrams to link per symbol. Default 3. */
  topK?: number;
  /** Relation tag to write on SYMBOL_RELATES_TO edges. Default "semantically-related". */
  relation?: string;
  /** Optional progress callback. */
  onProgress?: (done: number, total: number) => void;
}

export interface CrossLinkResult {
  symbolsProcessed: number;
  /** Edges actually created or matched (the MERGE returned a row), not attempts. */
  edgesWritten: number;
  /**
   * Merges that did nothing because the recalled engram has no SemanticEngram
   * node in the graph yet (stored in SQLite but not mirrored to Kuzu).
   */
  mergesSkipped: number;
  errors: Array<{ symbolId: string; error: string }>;
  elapsedMs: number;
}

/**
 * Cross-link pass: for each CodeSymbol in the repo, recall the top-K related
 * SemanticEngrams (query = name + signature) and write SYMBOL_RELATES_TO edges.
 *
 * A separate, optional pass: ingestRepo never runs it, because it costs one
 * recall per symbol. Run it after base ingestion. Edges are MERGEd, so it is
 * safe to repeat.
 */
export async function ingestCrossLinks(config: CrossLinkConfig): Promise<CrossLinkResult> {
  const t0 = Date.now();
  const conn = config.kuzu.conn;
  const repoId = config.repoId;
  const topK = config.topK ?? 3;
  const relation = config.relation ?? 'semantically-related';

  const result: CrossLinkResult = {
    symbolsProcessed: 0,
    edgesWritten: 0,
    mergesSkipped: 0,
    errors: [],
    elapsedMs: 0,
  };

  // Load all symbols for this repo
  let symbols: Array<{ id: string; name: string; signature: string; kind: string }> = [];
  try {
    const rows = rowsOf(conn.querySync(
      `MATCH (s:CodeSymbol {repo_id: ${cy(repoId)}})
       RETURN s.id AS id, s.name AS name, s.signature AS signature, s.kind AS kind`
    )) as Array<Record<string, unknown>>;
    symbols = rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      signature: String(r.signature ?? ''),
      kind: String(r.kind ?? ''),
    }));
  } catch (err) {
    result.errors.push({ symbolId: '__load', error: (err as Error).message });
    return { ...result, elapsedMs: Date.now() - t0 };
  }

  const total = symbols.length;

  for (let i = 0; i < symbols.length; i++) {
    const sym = symbols[i];
    config.onProgress?.(i, total);
    result.symbolsProcessed++;

    // Build a query string from name + signature
    const query = `${sym.name} ${sym.signature}`.slice(0, 256).trim();
    if (!query) continue;

    // Query Connectome for related SemanticEngrams
    let engrams: Array<{ id: string; similarity?: number }> = [];
    try {
      const results = await config.connectome.retrieve({
        text: query,
        types: ['semantic'],
        limit: topK,
      });
      engrams = results.slice(0, topK).map((r) => ({
        id: r.engram.id,
        similarity: r.score,
      }));
    } catch {
      // Connectome unavailable — skip this symbol, not fatal
      continue;
    }

    // Write SYMBOL_RELATES_TO edges. A MERGE whose MATCH binds nothing (the
    // engram has no graph node) silently does nothing, so RETURN count(r) to
    // tell a real edge from a no-op.
    for (const engram of engrams) {
      try {
        const rows = rowsOf(conn.querySync(`
          MATCH (s:CodeSymbol {id: ${cy(sym.id)}}), (e:SemanticEngram {id: ${cy(engram.id)}})
          MERGE (s)-[r:SYMBOL_RELATES_TO]->(e)
          SET r.relation = ${cy(relation)}
          RETURN count(r) AS n
        `)) as Array<Record<string, unknown>>;
        const created = rows.length > 0 ? Number(rows[0].n ?? 0) : 0;
        if (created > 0) result.edgesWritten++;
        else result.mergesSkipped++;
      } catch {
        // Unexpected query error — count as skipped, non-fatal
        result.mergesSkipped++;
      }
    }
  }

  config.onProgress?.(total, total);
  return { ...result, elapsedMs: Date.now() - t0 };
}

// ─── code_explain implementation helper ──────────────────────────────────────

/**
 * Retrieve a CodeSymbol's data plus its related SemanticEngrams via
 * SYMBOL_RELATES_TO edges.
 *
 * Used by the `code_explain` tool in provider.ts.
 * Returns null if the symbol is not found.
 */
export function explainSymbol(
  conn: Connection,
  symbolId: string,
): {
  symbol: Record<string, unknown>;
  engrams: Array<{ id: string; subject: string; predicate: string; object: string; relation: string }>;
} | null {
  // Get the symbol itself
  let symRow: Record<string, unknown> | null = null;
  try {
    const rows = rowsOf(conn.querySync(`
      MATCH (s:CodeSymbol {id: ${cy(symbolId)}})
      RETURN s.id AS id, s.name AS name, s.kind AS kind, s.lang AS lang,
             s.file_id AS file_id, s.repo_id AS repo_id,
             s.span_start AS span_start, s.span_end AS span_end,
             s.signature AS signature, s.is_exported AS is_exported
      LIMIT 1
    `)) as Array<Record<string, unknown>>;
    symRow = rows[0] ?? null;
  } catch {
    return null;
  }
  if (!symRow) return null;

  // Get related engrams via SYMBOL_RELATES_TO
  const engrams: Array<{ id: string; subject: string; predicate: string; object: string; relation: string }> = [];
  try {
    const rows = rowsOf(conn.querySync(`
      MATCH (s:CodeSymbol {id: ${cy(symbolId)}})-[r:SYMBOL_RELATES_TO]->(e:SemanticEngram)
      RETURN e.id AS id,
             e.subject AS subject,
             e.predicate AS predicate,
             e.object AS object,
             r.relation AS relation
      LIMIT 10
    `)) as Array<Record<string, unknown>>;
    for (const row of rows) {
      engrams.push({
        id: String(row.id ?? ''),
        subject: String(row.subject ?? ''),
        predicate: String(row.predicate ?? ''),
        object: String(row.object ?? ''),
        relation: String(row.relation ?? ''),
      });
    }
  } catch {
    // SYMBOL_RELATES_TO table empty — non-fatal
  }

  return { symbol: symRow, engrams };
}

// ─── Re-ingest what git says changed ─────────────────────────────────────────

/**
 * Read the list of files changed since the last merge/commit using `git diff`
 * and run incremental ingest on them.
 *
 * @param config    IngestConfig for the repo.
 * @param gitRef    The git ref to diff against (default: `HEAD~1`).
 * @param repoRoot  The git repo root (default: `config.repoRoot`).
 */
export async function ingestChangedFiles(
  config: IngestConfig,
  gitRef = 'HEAD~1',
  repoRoot?: string,
): Promise<CodeIngestResult> {
  const root = resolve(repoRoot ?? config.repoRoot);
  const langs = config.langs ?? ['ts', 'tsx'];

  let changedFiles: string[] = [];
  try {
    const stdout = execFileSync(
      'git',
      ['diff', '--name-only', '--diff-filter=ACM', gitRef],
      { encoding: 'utf8', cwd: root, timeout: 15_000 },
    );
    changedFiles = stdout
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => {
        if (!l) return false;
        const ext = l.split('.').pop()?.toLowerCase() ?? '';
        return langs.map((lg) => lg.toLowerCase()).includes(ext);
      })
      .map((l) => join(root, l));
  } catch (err) {
    // git not available or not a git repo — return empty result
    return {
      repos: 0, modules: 0, files: 0, symbols: 0, calls: 0, imports: 0,
      errors: [{ file: '__git', error: (err as Error).message }],
      elapsedMs: 0,
    };
  }

  if (changedFiles.length === 0) {
    return {
      repos: 0, modules: 0, files: 0, symbols: 0, calls: 0, imports: 0,
      errors: [], elapsedMs: 0,
    };
  }

  return ingestFiles(config, changedFiles);
}
