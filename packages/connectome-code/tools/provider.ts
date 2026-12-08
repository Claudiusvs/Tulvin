/**
 * Code-graph MCP tool provider, registered through the ConnectomePlugin
 * `ToolProvider` seam.
 *
 * Read tools:
 *   code_search      symbol name search with optional repo / language / kind filters
 *   code_neighbors   direct callers / callees of a symbol
 *   code_path        shortest CALLS path between two symbols (bounded BFS)
 *   code_explain     a symbol plus the engrams linked to it via SYMBOL_RELATES_TO
 *
 * Write tools:
 *   code_ingest_changed                    incremental ingest of changed files
 *   code_crosslink_backfill_async_start    link every symbol of a repo to related engrams
 *   code_crosslink_backfill_async_status   (poll)
 *   code_crosslink_backfill_async_results  (final summary)
 *
 * Only the synchronous Kuzu API is used: the async path crashes under Bun.
 */

import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Connectome } from '@connectome/engram';
import type { ToolProvider } from '@connectome/plugin';
import { explainSymbol } from '../ingester/index';
import { cy, rowsOf } from '../kuzu-rows';
import { createCodeIngestToolProvider } from './code-ingest-tool';
import { createCodeCrosslinkBackfillToolProvider } from './code-crosslink-backfill';
import { codeGraphConfigFromEnv, type CodeGraphConfig } from '../config';

/** Wrap a payload as an MCP `CallToolResult`. */
function ok(data: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] };
}

// ─── code_search ─────────────────────────────────────────────────────────────

const codeSearchSchema = {
  query:   z.string().describe('Substring to match against CodeSymbol.name (case-sensitive contains).'),
  repo_id: z.string().optional().describe('Scope to a specific repository id.'),
  lang:    z.string().optional().describe('Filter by language tag, e.g. "ts", "tsx".'),
  kind:    z.string().optional().describe('Filter by symbol kind: function | class | method | interface | type | const | enum | variable.'),
  limit:   z.number().int().min(1).max(200).optional().describe('Maximum results to return. Default 20.'),
};

function codeSearch(
  connectome: Connectome,
  args: { query: string; repo_id?: string; lang?: string; kind?: string; limit?: number },
): unknown {
  const limit = args.limit ?? 20;
  const conn = connectome.storage.kuzu.conn;

  const conditions: string[] = [`s.name CONTAINS ${cy(args.query)}`];
  if (args.repo_id) conditions.push(`s.repo_id = ${cy(args.repo_id)}`);
  if (args.lang)    conditions.push(`s.lang = ${cy(args.lang)}`);
  if (args.kind)    conditions.push(`s.kind = ${cy(args.kind)}`);

  const whereClause = conditions.join(' AND ');

  const cypher = `
    MATCH (s:CodeSymbol)
    WHERE ${whereClause}
    RETURN s.id AS id,
           s.name AS name,
           s.kind AS kind,
           s.lang AS lang,
           s.file_id AS file_id,
           s.repo_id AS repo_id,
           s.span_start AS span_start,
           s.span_end AS span_end,
           s.signature AS signature,
           s.is_exported AS is_exported
    LIMIT ${limit}
  `.trim();

  let rows: Record<string, unknown>[];
  try {
    const result = conn.querySync(cypher);
    rows = (rowsOf(result) as Record<string, unknown>[]);
  } catch (err) {
    return { error: (err as Error).message, query: args.query };
  }

  return {
    query: args.query,
    total: rows.length,
    results: rows.map((r) => ({
      id: r.id,
      name: r.name,
      kind: r.kind,
      lang: r.lang,
      file_id: r.file_id,
      repo_id: r.repo_id,
      span: { start: r.span_start, end: r.span_end },
      signature: r.signature,
      is_exported: Number(r.is_exported) === 1,
    })),
  };
}

// ─── code_neighbors ──────────────────────────────────────────────────────────

const codeNeighborsSchema = {
  symbol_id: z.string().describe('The CodeSymbol id to query neighbors for.'),
  direction: z
    .enum(['outgoing', 'incoming', 'both'])
    .describe('Edge direction relative to the seed symbol.'),
  rel_types: z
    .array(z.enum(['CALLS', 'DEFINES', 'REFERENCES_SYMBOL']))
    .optional()
    .describe('Relation types to include. Default: all three.'),
  limit: z
    .number().int().min(1).max(200)
    .optional()
    .describe('Maximum neighbors to return. Default 20.'),
};

function codeNeighbors(
  connectome: Connectome,
  args: {
    symbol_id: string;
    direction: 'outgoing' | 'incoming' | 'both';
    rel_types?: ('CALLS' | 'DEFINES' | 'REFERENCES_SYMBOL')[];
    limit?: number;
  },
): unknown {
  const conn = connectome.storage.kuzu.conn;
  const limit = args.limit ?? 20;
  const relTypes = args.rel_types ?? ['CALLS', 'DEFINES', 'REFERENCES_SYMBOL'];
  const symId = args.symbol_id;

  // Build union queries per rel type + direction
  // Each union arm returns: neighbor_id, neighbor_name, kind, rel_type, direction, is_resolved
  const arms: string[] = [];

  for (const rel of relTypes) {
    if (rel === 'DEFINES') {
      // DEFINES is FROM CodeFile TO CodeSymbol — not a CodeSymbol→CodeSymbol edge.
      // We interpret "neighbors via DEFINES" as: which file defines this symbol, and
      // what other symbols does that file define (i.e., siblings).
      // Skip for direction purposes — DEFINES doesn't connect Symbol→Symbol.
      continue;
    }

    if (args.direction === 'outgoing' || args.direction === 'both') {
      // seed -[rel]-> neighbor
      if (rel === 'CALLS') {
        arms.push(`
          MATCH (seed:CodeSymbol {id: ${cy(symId)}})-[r:CALLS]->(n:CodeSymbol)
          RETURN n.id AS neighbor_id,
                 n.name AS neighbor_name,
                 n.kind AS neighbor_kind,
                 n.file_id AS neighbor_file_id,
                 '${rel}' AS rel_type,
                 'outgoing' AS direction,
                 r.is_resolved AS is_resolved
        `);
      } else if (rel === 'REFERENCES_SYMBOL') {
        arms.push(`
          MATCH (seed:CodeSymbol {id: ${cy(symId)}})-[r:REFERENCES_SYMBOL]->(n:CodeSymbol)
          RETURN n.id AS neighbor_id,
                 n.name AS neighbor_name,
                 n.kind AS neighbor_kind,
                 n.file_id AS neighbor_file_id,
                 '${rel}' AS rel_type,
                 'outgoing' AS direction,
                 0 AS is_resolved
        `);
      }
    }

    if (args.direction === 'incoming' || args.direction === 'both') {
      // neighbor -[rel]-> seed
      if (rel === 'CALLS') {
        arms.push(`
          MATCH (n:CodeSymbol)-[r:CALLS]->(seed:CodeSymbol {id: ${cy(symId)}})
          RETURN n.id AS neighbor_id,
                 n.name AS neighbor_name,
                 n.kind AS neighbor_kind,
                 n.file_id AS neighbor_file_id,
                 '${rel}' AS rel_type,
                 'incoming' AS direction,
                 r.is_resolved AS is_resolved
        `);
      } else if (rel === 'REFERENCES_SYMBOL') {
        arms.push(`
          MATCH (n:CodeSymbol)-[r:REFERENCES_SYMBOL]->(seed:CodeSymbol {id: ${cy(symId)}})
          RETURN n.id AS neighbor_id,
                 n.name AS neighbor_name,
                 n.kind AS neighbor_kind,
                 n.file_id AS neighbor_file_id,
                 '${rel}' AS rel_type,
                 'incoming' AS direction,
                 0 AS is_resolved
        `);
      }
    }
  }

  if (arms.length === 0) {
    return { symbol_id: symId, neighbors: [], total: 0 };
  }

  // Execute each arm separately and merge (Kuzu UNION support is limited in 0.11.3)
  const allRows: Record<string, unknown>[] = [];
  for (const arm of arms) {
    try {
      const r = conn.querySync(arm.trim() + ` LIMIT ${limit}`);
      const rows = rowsOf(r) as Record<string, unknown>[];
      allRows.push(...rows);
    } catch {
      // Rel table may be empty — non-fatal
    }
  }

  // Deduplicate by neighbor_id + rel_type + direction
  const seen = new Set<string>();
  const deduped = allRows.filter((row) => {
    const key = `${row.neighbor_id}|${row.rel_type}|${row.direction}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, limit);

  return {
    symbol_id: symId,
    total: deduped.length,
    neighbors: deduped.map((r) => ({
      id: r.neighbor_id,
      name: r.neighbor_name,
      kind: r.neighbor_kind,
      file_id: r.neighbor_file_id,
      rel_type: r.rel_type,
      direction: r.direction,
      is_resolved: Number(r.is_resolved) === 1,
    })),
  };
}

// ─── code_path ───────────────────────────────────────────────────────────────
//
// Implementation note: Kuzu 0.11.3 does NOT reliably support variable-length
// relationship syntax (`[:CALLS*1..4]`) in all configurations — specifically,
// it can throw a Binder error when the graph is sparse or the rel table is
// empty. We therefore implement bounded BFS in TypeScript over repeated
// querySync(CALLS) calls. This is safe, predictable, and avoids the async
// path that causes segfaults.
//
// Max hops is capped at 4 (per API spec) to prevent runaway traversals.
// Each BFS level expands at most `limit` nodes total (default 20 per hop).

const codePathSchema = {
  from_id: z.string().describe('Starting CodeSymbol id.'),
  to_id: z.string().describe('Target CodeSymbol id.'),
  max_hops: z
    .number().int().min(1).max(4)
    .optional()
    .describe('Maximum number of CALLS hops to traverse. Default 4, max 4.'),
};

function codePath(
  connectome: Connectome,
  args: { from_id: string; to_id: string; max_hops?: number },
): unknown {
  const conn = connectome.storage.kuzu.conn;
  const maxHops = Math.min(args.max_hops ?? 4, 4);
  const fromId = args.from_id;
  const toId = args.to_id;

  if (fromId === toId) {
    return {
      from_id: fromId,
      to_id: toId,
      found: true,
      hops: 0,
      path: [fromId],
    };
  }

  // BFS: queue of { currentId, path }
  // We track visited to avoid cycles
  const visited = new Set<string>([fromId]);
  let frontier: Array<{ id: string; path: string[] }> = [{ id: fromId, path: [fromId] }];

  for (let hop = 0; hop < maxHops; hop++) {
    const nextFrontier: Array<{ id: string; path: string[] }> = [];

    for (const { id, path } of frontier) {
      // Get direct callees of `id`
      let rows: Array<Record<string, unknown>> = [];
      try {
        const r = conn.querySync(`
          MATCH (s:CodeSymbol {id: ${cy(id)}})-[:CALLS]->(n:CodeSymbol)
          RETURN n.id AS neighbor_id
          LIMIT 50
        `);
        rows = rowsOf(r) as Array<Record<string, unknown>>;
      } catch {
        continue;
      }

      for (const row of rows) {
        const neighborId = String(row.neighbor_id);
        if (visited.has(neighborId)) continue;

        const newPath = [...path, neighborId];

        if (neighborId === toId) {
          return {
            from_id: fromId,
            to_id: toId,
            found: true,
            hops: newPath.length - 1,
            path: newPath,
          };
        }

        visited.add(neighborId);
        nextFrontier.push({ id: neighborId, path: newPath });
      }
    }

    frontier = nextFrontier;
    if (frontier.length === 0) break;
  }

  return {
    from_id: fromId,
    to_id: toId,
    found: false,
    hops: null,
    path: null,
    message: `No CALLS path found within ${maxHops} hops.`,
  };
}

// ─── code_explain ────────────────────────────────────────────────────────────

const codeExplainSchema = {
  symbol_id: z.string().describe('The CodeSymbol id to explain.'),
  depth: z
    .enum(['brief', 'standard', 'full'])
    .optional()
    .describe(
      'Response depth. brief=symbol record only; standard=symbol+engrams (default); ' +
      'full=symbol+engrams+signature detail.',
    ),
};

function codeExplain(
  connectome: Connectome,
  args: { symbol_id: string; depth?: 'brief' | 'standard' | 'full' },
): unknown {
  const conn = connectome.storage.kuzu.conn;
  const depth = args.depth ?? 'standard';

  const result = explainSymbol(conn, args.symbol_id);
  if (!result) {
    return { error: `Symbol not found: ${args.symbol_id}` };
  }

  if (depth === 'brief') {
    return {
      symbol: result.symbol,
      engrams: [],
      engram_count: result.engrams.length,
    };
  }

  return {
    symbol: result.symbol,
    engrams: result.engrams,
    engram_count: result.engrams.length,
    note: result.engrams.length === 0
      ? 'No SYMBOL_RELATES_TO edges found. Run code_crosslink_backfill_async_start (or code_ingest_changed with run_cross_link) to populate.'
      : undefined,
  };
}

// ─── Factory ─────────────────────────────────────────────────────────────────

/** Build the code-graph `ToolProvider` (all tools listed at the top of this file). */
export function createCodeToolProvider(config: CodeGraphConfig = codeGraphConfigFromEnv()): ToolProvider {
  const ingestProvider = createCodeIngestToolProvider(config);
  const backfillProvider = createCodeCrosslinkBackfillToolProvider(config.repos);

  return (server: McpServer, connectome: Connectome) => {
    // ── code_search ───────────────────────────────────────────────────────
    server.registerTool(
      'code_search',
      {
        description:
          'Search the code graph for symbols by name. Supports optional filters for repo, language, and symbol kind.',
        inputSchema: codeSearchSchema,
      },
      async (args: { query: string; repo_id?: string; lang?: string; kind?: string; limit?: number }) =>
        ok(codeSearch(connectome, args)),
    );

    // ── code_neighbors ───────────────────────────────────────────────────
    server.registerTool(
      'code_neighbors',
      {
        description:
          'Return direct neighbors of a CodeSymbol via CALLS and REFERENCES_SYMBOL edges. ' +
          'direction="incoming" → callers; direction="outgoing" → callees; direction="both" → all.',
        inputSchema: codeNeighborsSchema,
      },
      async (args: {
        symbol_id: string;
        direction: 'outgoing' | 'incoming' | 'both';
        rel_types?: ('CALLS' | 'DEFINES' | 'REFERENCES_SYMBOL')[];
        limit?: number;
      }) => ok(codeNeighbors(connectome, args)),
    );

    // ── code_path ────────────────────────────────────────────────────────
    server.registerTool(
      'code_path',
      {
        description:
          'Find the shortest CALLS path between two CodeSymbol nodes via bounded BFS. ' +
          'Returns the sequence of symbol ids from from_id to to_id, or found=false if no path exists within max_hops.',
        inputSchema: codePathSchema,
      },
      async (args: { from_id: string; to_id: string; max_hops?: number }) =>
        ok(codePath(connectome, args)),
    );

    // ── code_explain ─────────────────────────────────────────────────────
    server.registerTool(
      'code_explain',
      {
        description:
          'Explain a CodeSymbol: returns the symbol record plus any related SemanticEngrams ' +
          'connected via SYMBOL_RELATES_TO edges (populated by the cross-link pass).',
        inputSchema: codeExplainSchema,
      },
      async (args: { symbol_id: string; depth?: 'brief' | 'standard' | 'full' }) =>
        ok(codeExplain(connectome, args)),
    );

    // ── write tools ──────────────────────────────────────────────────────
    ingestProvider(server, connectome);
    backfillProvider(server, connectome);
  };
}
