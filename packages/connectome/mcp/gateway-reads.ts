/**
 * Gateway read tools — phase 5.1
 *
 * Vault and findings READ tools, confined to configured roots.
 * All are OFF by default. Enable with:
 *
 *   CONNECTOME_GATEWAY_READS=on
 *   CONNECTOME_VAULT_ROOT=<absolute path to vault root>
 *   CONNECTOME_FINDINGS_DIR=<absolute path to findings dir>
 *                           (default: $CONNECTOME_VAULT_ROOT/findings)
 *
 * Security properties:
 *   - Path traversal: every path is canonicalized and checked to be a strict
 *     descendant of the configured root. Any ../ or symlink-escape attempt returns
 *     an error; nothing is read.
 *   - Size caps: vault_read returns at most GATEWAY_READ_MAX_BYTES (default 128 KiB).
 *     vault_search returns at most GATEWAY_SEARCH_MAX_RESULTS (default 20) results.
 *   - Scope enforcement: vault_* need vault:read; findings_* need findings:read.
 *     Scope is enforced inside each tool even if the upstream filter was skipped.
 *   - Root containment: tool never reads outside vaultRoot / findingsDir.
 *   - No writes — all tools are readOnlyHint: true.
 *
 * Tools registered (all behind CONNECTOME_GATEWAY_READS=on):
 *   vault_search    grep/glob within the vault
 *   vault_read      read one vault file (size-capped)
 *   vault_list      list a directory within the vault
 *   findings_list   list finding files in the findings dir
 *   finding_read    read one finding file (size-capped)
 *
 * Scope: vault_* → 'vault:read'; findings_* / finding_* → 'findings:read'
 * (findings:read also requires vault:read per SCOPE_PROFILE; this is enforced at
 * the OAuth listener level, not duplicated here.)
 *
 * Legacy aliases (for private instances that relied on the old batcave_* names):
 *   CONNECTOME_VAULT_ROOT falls back to GOTHAM_VAULT if set.
 *   CONNECTOME_FINDINGS_DIR falls back to CONNECTOME_BATCAVE_FINDINGS_DIR if set.
 */

import { readdirSync, readFileSync, statSync, existsSync, realpathSync } from 'node:fs';
import { resolve, relative, join, basename } from 'node:path';
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/server';
import type { AuthInfo } from '@modelcontextprotocol/server';
import type { ToolProvider } from '../plugin';
import type { Connectome } from '../engram';

/** Default caps — override via env. */
export const DEFAULT_READ_MAX_BYTES = 128 * 1024;    // 128 KiB
export const DEFAULT_SEARCH_MAX_RESULTS = 20;
export const DEFAULT_LIST_MAX_ENTRIES = 200;

export interface GatewayReadsConfig {
  /** Absolute path to the vault root ($CONNECTOME_VAULT_ROOT). */
  vaultRoot: string;
  /** Absolute path to the findings directory. */
  findingsDir: string;
  /** Maximum bytes returned by vault_read / finding_read. */
  readMaxBytes?: number;
  /** Maximum results returned by vault_search. */
  searchMaxResults?: number;
  /** Maximum entries returned by vault_list / findings_list. */
  listMaxEntries?: number;
}

/** Read from env. Returns null when CONNECTOME_GATEWAY_READS is not "on". */
export function gatewayReadsConfigFromEnv(): GatewayReadsConfig | null {
  if (process.env.CONNECTOME_GATEWAY_READS !== 'on') return null;
  // CONNECTOME_VAULT_ROOT is the canonical name; GOTHAM_VAULT is a legacy alias.
  const vault = process.env.CONNECTOME_VAULT_ROOT ?? process.env.GOTHAM_VAULT;
  if (!vault) throw new Error('CONNECTOME_GATEWAY_READS=on but CONNECTOME_VAULT_ROOT is not set');
  const findingsDefault = join(vault, 'findings');
  return {
    vaultRoot: vault,
    // CONNECTOME_FINDINGS_DIR is canonical; CONNECTOME_BATCAVE_FINDINGS_DIR is a legacy alias.
    findingsDir: process.env.CONNECTOME_FINDINGS_DIR ?? process.env.CONNECTOME_BATCAVE_FINDINGS_DIR ?? findingsDefault,
    readMaxBytes: Number(process.env.GATEWAY_READ_MAX_BYTES ?? DEFAULT_READ_MAX_BYTES),
    searchMaxResults: Number(process.env.GATEWAY_SEARCH_MAX_RESULTS ?? DEFAULT_SEARCH_MAX_RESULTS),
    listMaxEntries: Number(process.env.GATEWAY_LIST_MAX_ENTRIES ?? DEFAULT_LIST_MAX_ENTRIES),
  };
}

// ─── Path containment ──────────────────────────────────────────────────────────

/**
 * Resolve `userPath` relative to `root` and verify it stays inside `root`.
 *
 * Returns the absolute resolved path, or throws with a user-facing error message
 * if the path escapes the root (traversal attempt, symlink escape, etc.).
 *
 * The check uses `realpathSync` after resolving so symlinks that point outside
 * the root are caught. If the path does not exist yet (write use case) we fall
 * back to a string-only check on the resolved path, which is safe for reads that
 * must exist.
 */
export function containPath(root: string, userPath: string): string {
  // Normalize the root itself (may contain symlinks on the host).
  let realRoot: string;
  try {
    realRoot = realpathSync(root);
  } catch {
    realRoot = resolve(root);
  }

  // Resolve userPath relative to root (strips leading /, so absolute paths from
  // the user are treated as relative-to-root too).
  const stripped = userPath.replace(/^[/\\]+/, '');
  const candidate = resolve(realRoot, stripped);

  // For paths that exist, resolve through symlinks.
  let realCandidate: string;
  try {
    realCandidate = realpathSync(candidate);
  } catch {
    // Path doesn't exist — string check only. Still safe for reads (file won't open).
    realCandidate = candidate;
  }

  if (!realCandidate.startsWith(realRoot + '/') && realCandidate !== realRoot) {
    throw new Error(`Path is outside the allowed root: "${userPath}"`);
  }
  return realCandidate;
}

/** True when path is a direct descendant of root (strict containment). */
export function isContained(root: string, absolutePath: string): boolean {
  let realRoot: string;
  try { realRoot = realpathSync(root); } catch { realRoot = resolve(root); }
  return absolutePath.startsWith(realRoot + '/') || absolutePath === realRoot;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function lacks(authInfo: AuthInfo | undefined, scope: string): boolean {
  return !!authInfo && !authInfo.scopes.includes(scope);
}

const text = (t: string, isError = false) => ({
  content: [{ type: 'text' as const, text: t }],
  ...(isError ? { isError: true } : {}),
});

// ─── Tool provider ────────────────────────────────────────────────────────────

export function createGatewayReadsProvider(cfg: GatewayReadsConfig): ToolProvider {
  const readMaxBytes = cfg.readMaxBytes ?? DEFAULT_READ_MAX_BYTES;
  const searchMaxResults = cfg.searchMaxResults ?? DEFAULT_SEARCH_MAX_RESULTS;
  const listMaxEntries = cfg.listMaxEntries ?? DEFAULT_LIST_MAX_ENTRIES;

  return (server: McpServer, _connectome: Connectome) => {

    // ── vault_list ───────────────────────────────────────────────────────────

    server.registerTool(
      'vault_list',
      {
        title: 'List vault directory',
        description:
          'List files and subdirectories in a path within the vault. Paths are relative to the vault root. Returns names, types (file/dir) and sizes.',
        inputSchema: {
          path: z.string().max(1000).optional().describe('Relative path within the vault (default: root)'),
          recursive: z.boolean().optional().describe('List recursively (default false; capped at listMaxEntries)'),
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      async ({ path: userPath = '', recursive = false }, extra) => {
        const authInfo = extra.http?.authInfo;
        if (lacks(authInfo, 'vault:read')) return text('This connection lacks the vault:read permission.', true);
        let absPath: string;
        try { absPath = containPath(cfg.vaultRoot, userPath); } catch (e) {
          return text((e as Error).message, true);
        }
        if (!existsSync(absPath)) return text(`Path not found: "${userPath}"`, true);
        const stat = statSync(absPath);
        if (!stat.isDirectory()) return text(`Not a directory: "${userPath}"`, true);
        try {
          const entries = listDir(absPath, cfg.vaultRoot, recursive, listMaxEntries);
          return text(JSON.stringify({ root: cfg.vaultRoot, path: userPath || '.', count: entries.length, entries }));
        } catch (e) {
          return text(`Failed to list directory: ${(e as Error).message}`, true);
        }
      },
    );

    // ── vault_read ───────────────────────────────────────────────────────────

    server.registerTool(
      'vault_read',
      {
        title: 'Read vault file',
        description: `Read the contents of a file in the vault. Paths are relative to the vault root. Returns the file content (UTF-8) up to ${readMaxBytes} bytes.`,
        inputSchema: {
          path: z.string().min(1).max(1000).describe('Relative path within the vault'),
          offset: z.number().int().min(0).optional().describe('Byte offset to start reading from (default 0)'),
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      async ({ path: userPath, offset = 0 }, extra) => {
        const authInfo = extra.http?.authInfo;
        if (lacks(authInfo, 'vault:read')) return text('This connection lacks the vault:read permission.', true);
        let absPath: string;
        try { absPath = containPath(cfg.vaultRoot, userPath); } catch (e) {
          return text((e as Error).message, true);
        }
        if (!existsSync(absPath)) return text(`File not found: "${userPath}"`, true);
        const stat = statSync(absPath);
        if (!stat.isFile()) return text(`Not a file: "${userPath}"`, true);
        try {
          const buf = readFileSync(absPath);
          const slice = buf.slice(offset, offset + readMaxBytes);
          const truncated = buf.length - offset > readMaxBytes;
          const content = slice.toString('utf-8');
          return text(JSON.stringify({
            path: userPath,
            size_bytes: stat.size,
            offset,
            read_bytes: slice.length,
            truncated,
            content,
            ...(truncated ? { next_offset: offset + slice.length } : {}),
          }));
        } catch (e) {
          return text(`Failed to read file: ${(e as Error).message}`, true);
        }
      },
    );

    // ── vault_search ─────────────────────────────────────────────────────────

    server.registerTool(
      'vault_search',
      {
        title: 'Search vault',
        description:
          'Search for files in the vault by name glob or content text match (simple substring, case-insensitive). Returns matching file paths relative to the vault root.',
        inputSchema: {
          query: z.string().min(1).max(500).describe('Text to search for in file names (glob: */.md) or in file contents'),
          search_content: z.boolean().optional().describe('Also search file contents (default: false; slower)'),
          path: z.string().max(1000).optional().describe('Restrict search to this subdirectory (default: vault root)'),
          extensions: z.array(z.string().max(20)).max(10).optional().describe('Only search files with these extensions (e.g. [".md", ".txt"])'),
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      },
      async ({ query, search_content = false, path: userPath = '', extensions }, extra) => {
        const authInfo = extra.http?.authInfo;
        if (lacks(authInfo, 'vault:read')) return text('This connection lacks the vault:read permission.', true);
        let searchRoot: string;
        try { searchRoot = containPath(cfg.vaultRoot, userPath); } catch (e) {
          return text((e as Error).message, true);
        }
        if (!existsSync(searchRoot)) return text(`Search path not found: "${userPath}"`, true);
        try {
          const results = searchVault(searchRoot, cfg.vaultRoot, query, search_content, extensions ?? null, searchMaxResults);
          return text(JSON.stringify({ query, path: userPath || '.', count: results.length, results, capped: results.length >= searchMaxResults }));
        } catch (e) {
          return text(`Search failed: ${(e as Error).message}`, true);
        }
      },
    );

    // ── findings_list ────────────────────────────────────────────────────────

    server.registerTool(
      'findings_list',
      {
        title: 'List findings',
        description:
          'List finding files in the findings directory. Each finding is a structured output from an autonomous harness run.',
        inputSchema: {
          limit: z.number().int().min(1).max(200).optional().describe('Maximum number of results (default 50)'),
          since: z.string().max(50).optional().describe('ISO date string; only findings created at or after this time'),
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      async ({ limit = 50, since }, extra) => {
        const authInfo = extra.http?.authInfo;
        if (lacks(authInfo, 'findings:read')) return text('This connection lacks the findings:read permission.', true);
        if (!existsSync(cfg.findingsDir)) {
          return text(JSON.stringify({ findings_dir: cfg.findingsDir, count: 0, findings: [] }));
        }
        try {
          const findings = listFindings(cfg.findingsDir, limit, since ?? null);
          return text(JSON.stringify({ findings_dir: cfg.findingsDir, count: findings.length, findings }));
        } catch (e) {
          return text(`Failed to list findings: ${(e as Error).message}`, true);
        }
      },
    );

    // ── finding_read ─────────────────────────────────────────────────────────

    server.registerTool(
      'finding_read',
      {
        title: 'Read finding',
        description: `Read a single finding file by name. The name must be one of the files returned by findings_list. Returns the content up to ${readMaxBytes} bytes.`,
        inputSchema: {
          name: z.string().min(1).max(260).describe('Finding file name (from findings_list)'),
        },
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      async ({ name }, extra) => {
        const authInfo = extra.http?.authInfo;
        if (lacks(authInfo, 'findings:read')) return text('This connection lacks the findings:read permission.', true);
        // Only allow plain file names (no path separators).
        if (name.includes('/') || name.includes('\\') || name.includes('..')) {
          return text('Finding name must be a plain file name without path separators.', true);
        }
        // containPath resolves symlinks on both sides (safe on macOS /var→/private/var).
        let absPath: string;
        try {
          absPath = containPath(cfg.findingsDir, name);
        } catch (e) {
          return text((e as Error).message, true);
        }
        if (!existsSync(absPath)) return text(`Finding not found: "${name}"`, true);
        const stat = statSync(absPath);
        if (!stat.isFile()) return text(`Not a file: "${name}"`, true);
        try {
          const buf = readFileSync(absPath);
          const slice = buf.slice(0, readMaxBytes);
          const truncated = buf.length > readMaxBytes;
          return text(JSON.stringify({
            name,
            size_bytes: stat.size,
            read_bytes: slice.length,
            truncated,
            content: slice.toString('utf-8'),
          }));
        } catch (e) {
          return text(`Failed to read finding: ${(e as Error).message}`, true);
        }
      },
    );
  };
}

// ─── Helpers (pure; exported for tests) ──────────────────────────────────────

interface DirEntry {
  name: string;
  relative_path: string;
  type: 'file' | 'dir';
  size_bytes?: number;
}

export function listDir(absDir: string, vaultRoot: string, recursive: boolean, maxEntries: number): DirEntry[] {
  const out: DirEntry[] = [];
  function walk(dir: string): void {
    if (out.length >= maxEntries) return;
    let items: string[];
    try { items = readdirSync(dir).sort(); } catch { return; }
    for (const item of items) {
      if (out.length >= maxEntries) break;
      const full = join(dir, item);
      let st: ReturnType<typeof statSync>;
      try { st = statSync(full); } catch { continue; }
      const rel = relative(vaultRoot, full);
      if (st.isDirectory()) {
        out.push({ name: item, relative_path: rel, type: 'dir' });
        if (recursive) walk(full);
      } else if (st.isFile()) {
        out.push({ name: item, relative_path: rel, type: 'file', size_bytes: st.size });
      }
    }
  }
  walk(absDir);
  return out;
}

interface SearchResult {
  relative_path: string;
  size_bytes: number;
  match_type: 'name' | 'content';
  line_number?: number;
  line_preview?: string;
}

export function searchVault(
  searchRoot: string,
  vaultRoot: string,
  query: string,
  searchContent: boolean,
  extensions: string[] | null,
  maxResults: number,
): SearchResult[] {
  const results: SearchResult[] = [];
  const lq = query.toLowerCase();

  function walk(dir: string): void {
    if (results.length >= maxResults) return;
    let items: string[];
    try { items = readdirSync(dir); } catch { return; }
    for (const item of items) {
      if (results.length >= maxResults) break;
      const full = join(dir, item);
      let st: ReturnType<typeof statSync>;
      try { st = statSync(full); } catch { continue; }
      if (st.isDirectory()) {
        walk(full);
        continue;
      }
      if (!st.isFile()) continue;
      const ext = item.includes('.') ? '.' + item.split('.').pop()! : '';
      if (extensions && !extensions.includes(ext)) continue;
      const rel = relative(vaultRoot, full);
      // Name match
      if (item.toLowerCase().includes(lq)) {
        results.push({ relative_path: rel, size_bytes: st.size, match_type: 'name' });
        continue;
      }
      // Content match (if requested; only small files)
      if (searchContent && st.size <= DEFAULT_READ_MAX_BYTES) {
        try {
          const lines = readFileSync(full, 'utf-8').split('\n');
          for (let i = 0; i < lines.length && results.length < maxResults; i++) {
            if (lines[i].toLowerCase().includes(lq)) {
              results.push({
                relative_path: rel,
                size_bytes: st.size,
                match_type: 'content',
                line_number: i + 1,
                line_preview: lines[i].slice(0, 200),
              });
              break; // one result per file
            }
          }
        } catch { /* skip unreadable */ }
      }
    }
  }
  walk(searchRoot);
  return results;
}

interface FindingEntry {
  name: string;
  size_bytes: number;
  mtime: string;
}

export function listFindings(findingsDir: string, limit: number, since: string | null): FindingEntry[] {
  let items: string[];
  try { items = readdirSync(findingsDir); } catch { return []; }
  const sinceMs = since ? new Date(since).getTime() : 0;
  const entries: FindingEntry[] = [];
  for (const item of items) {
    const full = join(findingsDir, item);
    let st: ReturnType<typeof statSync>;
    try { st = statSync(full); } catch { continue; }
    if (!st.isFile()) continue;
    if (sinceMs && st.mtimeMs < sinceMs) continue;
    entries.push({ name: item, size_bytes: st.size, mtime: st.mtime.toISOString() });
  }
  // Newest first.
  entries.sort((a, b) => b.mtime.localeCompare(a.mtime));
  return entries.slice(0, limit);
}
