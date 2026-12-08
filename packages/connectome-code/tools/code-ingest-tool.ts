/**
 * code_ingest_changed: incremental code-graph ingestion over MCP.
 *
 * A client (an editor hook, a post-commit hook, an agent at the end of a
 * session) sends the files it changed; the tool deletes and re-extracts their
 * symbols, imports and calls, and can then refresh the engram cross-links.
 *
 * Writes go through the server's own Kuzu connection. Kuzu allows one writer
 * per database, so opening a second connection from another process would
 * fail while the server runs; routing the update through the server avoids that.
 *
 * Only repositories listed in CONNECTOME_CODE_REPOS are accepted, and only
 * files inside them, so a client cannot make the server read other paths.
 */

import { z } from 'zod';
import { basename, isAbsolute, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Connectome } from '@connectome/engram';
import type { ToolProvider } from '@connectome/plugin';
import { ingestFiles, ingestCrossLinks, type IngestConfig } from '../ingester/index';
import { DEFAULT_LANGS, isInside, resolveRepo, type CodeGraphConfig } from '../config';

const codeIngestChangedSchema = {
  changed_files: z
    .array(z.string())
    .describe(
      'Changed file paths, absolute or relative to the repository root. ' +
      'Files with extensions outside CONNECTOME_CODE_LANGS are ignored.',
    ),
  repo_id: z
    .string()
    .optional()
    .describe('Id of a repository in CONNECTOME_CODE_REPOS. Optional when exactly one is configured.'),
  repo_root: z
    .string()
    .optional()
    .describe('Alternative to repo_id: the root path of a repository in CONNECTOME_CODE_REPOS.'),
  run_cross_link: z
    .boolean()
    .optional()
    .describe(
      'Refresh SYMBOL_RELATES_TO links to related engrams after the ingest. ' +
      'Defaults to CONNECTOME_CODE_CROSS_LINK.',
    ),
};

/** True when the file's extension is one of `langs` (case-insensitive, so `.R` counts as `r`). */
export function isIngestable(filePath: string, langs: readonly string[] = DEFAULT_LANGS): boolean {
  const name = basename(filePath);
  const dot = name.lastIndexOf('.');
  if (dot < 0) return false;
  return langs.includes(name.slice(dot + 1).toLowerCase());
}

function resolveCommitSha(repoRoot: string): string {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], {
      encoding: 'utf8',
      cwd: repoRoot,
      timeout: 5_000,
    }).trim();
  } catch {
    return 'unknown';
  }
}

export async function codeIngestChanged(
  connectome: Connectome,
  config: CodeGraphConfig,
  args: { changed_files: string[]; repo_id?: string; repo_root?: string; run_cross_link?: boolean },
): Promise<Record<string, unknown>> {
  const repo = resolveRepo(config.repos, args);
  if ('error' in repo) return { ok: false, error: repo.error };

  const outside = args.changed_files.filter((f) => !isInside(repo.root, f));
  const files = args.changed_files
    .filter((f) => isInside(repo.root, f) && isIngestable(f, config.langs))
    .map((f) => (isAbsolute(f) ? resolve(f) : resolve(repo.root, f)));

  if (files.length === 0) {
    return {
      ok: true,
      message: 'No ingestable files in changed_files; nothing to do.',
      repo_id: repo.id,
      input_file_count: args.changed_files.length,
      filtered_file_count: 0,
      rejected_outside_repo: outside,
    };
  }

  const commitSha = resolveCommitSha(repo.root);
  const ingestConfig: IngestConfig = {
    kuzu: { conn: connectome.storage.kuzu.conn },
    repoRoot: repo.root,
    repoId: repo.id,
    commitSha,
    langs: config.langs,
    rebuild: false,
  };

  let ingestResult;
  try {
    ingestResult = await ingestFiles(ingestConfig, files);
  } catch (err) {
    return { ok: false, error: `ingestFiles failed: ${(err as Error).message}`, repo_id: repo.id };
  }

  let crossLink: Record<string, unknown> | null = null;
  if (args.run_cross_link ?? config.crossLink) {
    try {
      const cl = await ingestCrossLinks({
        kuzu: { conn: connectome.storage.kuzu.conn },
        repoId: repo.id,
        connectome,
        topK: 3,
        relation: 'semantically-related',
      });
      crossLink = {
        edges_written: cl.edgesWritten,
        merges_skipped: cl.mergesSkipped,
        symbols_processed: cl.symbolsProcessed,
        elapsed_ms: cl.elapsedMs,
      };
    } catch (err) {
      // The ingest itself succeeded; report the cross-link failure without failing the call.
      crossLink = { error: (err as Error).message };
    }
  }

  return {
    ok: true,
    repo_id: repo.id,
    commit_sha: commitSha,
    ingest: {
      files: ingestResult.files,
      symbols: ingestResult.symbols,
      imports: ingestResult.imports,
      calls: ingestResult.calls,
      elapsed_ms: ingestResult.elapsedMs,
      error_count: ingestResult.errors.length,
      errors: ingestResult.errors.slice(0, 5),
    },
    cross_link: crossLink,
    input_file_count: args.changed_files.length,
    filtered_file_count: files.length,
    rejected_outside_repo: outside,
  };
}

/** Registers `code_ingest_changed` onto the MCP server. */
export function createCodeIngestToolProvider(config: CodeGraphConfig): ToolProvider {
  return (server: McpServer, connectome: Connectome) => {
    server.registerTool(
      'code_ingest_changed',
      {
        description:
          'Incrementally ingest changed code files into the code graph: deletes and re-extracts ' +
          'symbols, imports and calls for each file. Optionally refreshes SYMBOL_RELATES_TO links ' +
          'to related engrams (run_cross_link). Only repositories in CONNECTOME_CODE_REPOS are accepted.',
        inputSchema: codeIngestChangedSchema,
      },
      async (args: { changed_files: string[]; repo_id?: string; repo_root?: string; run_cross_link?: boolean }) => {
        const result = await codeIngestChanged(connectome, config, args);
        return { content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }] };
      },
    );
  };
}
