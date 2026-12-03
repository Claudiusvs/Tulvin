#!/usr/bin/env bun
/**
 * recall-eval.ts — Connectome Retrieval Quality Evaluation Harness
 *
 * Measures retrieval quality against a fixed query set so you can score
 * recall BEFORE and AFTER enabling a graph feature (hybrid search, community
 * detection, graph-distance reranking, etc.) and diff the JSON output to
 * validate whether "more features = actually better".
 *
 * ── HOW IT WORKS ──────────────────────────────────────────────────────────
 *
 * 1. Loads a query set JSON (default: eval/recall-queries.example.json).
 *    Each query specifies:
 *      - id, query text
 *      - expected: array of { match: substring, mustRank?: k }
 *        "match" is checked as a case-insensitive substring against the
 *        retrieved engram's text fields (subject/predicate/object for semantic,
 *        description for episodic, content for working, trigger_pattern for
 *        implicit, intended_action for prospective, title for episodic_group).
 *
 * 2. Constructs a Connectome instance pointing at the configured SQLite
 *    store (default: CONNECTOME_SQLITE_PATH or ./data/connectome.db).
 *    Uses a mock/no-op embedding adapter if CONNECTOME_EVAL_MOCK_EMBED=1.
 *    The mock is safe for measuring BM25/FTS retrieval without Ollama.
 *    For full vector retrieval, omit the flag — Ollama must be reachable.
 *
 * 3. Runs each query through connectome.retrieve() with the configured --k,
 *    disabling in-session plasticity (no session_id, no side effects on the DB).
 *
 * 4. Scores each query (metric functions are PURE and live in ../eval/metrics):
 *    - recall@k     : (# distinct expected predicates satisfied in top-k)
 *                     / (# expected predicates) — the curated predicate set IS
 *                     the gold standard, so the denominator is known and honest.
 *    - nDCG@k       : graded relevance via each predicate's `gain` (default 1),
 *                     normalised by the ideal achievable DCG. nDCG correlates
 *                     better with end-to-end RAG quality than binary metrics.
 *    - hit_rate@k   : fraction of expected matches found anywhere in top-k
 *    - precision@k  : fraction of top-k results that are relevant (hit any match)
 *    - MRR          : mean reciprocal rank of the FIRST expected match found
 *    - rank_ok      : all mustRank constraints satisfied (boolean)
 *
 *    See ../eval/metrics for the relevance model (why recall@k is honest given
 *    no hand-labelled gold set, and how nDCG's graded gains / ideal DCG work).
 *
 * 5. Prints a per-query table to stderr + aggregate metrics.
 *    Writes a machine-readable JSON report to --json-out (or stdout with --json).
 *
 * ── BEFORE / AFTER WORKFLOW ───────────────────────────────────────────────
 *
 *   # BEFORE enabling a feature:
 *   bun packages/connectome/scripts/recall-eval.ts \
 *     --store ./data/connectome.db \
 *     --k 10 \
 *     --json-out /tmp/recall-before.json
 *
 *   # Enable the feature (e.g. flip CONNECTOME_HYBRID_SEARCH=1 in .env)
 *   # then re-run:
 *   bun packages/connectome/scripts/recall-eval.ts \
 *     --store ./data/connectome.db \
 *     --k 10 \
 *     --json-out /tmp/recall-after.json
 *
 *   # Diff the JSON:
 *   diff <(jq . /tmp/recall-before.json) <(jq . /tmp/recall-after.json)
 *
 *   # Or compare aggregates only:
 *   jq '{run_id, k, aggregate}' /tmp/recall-before.json
 *   jq '{run_id, k, aggregate}' /tmp/recall-after.json
 *
 * ── FLAGS ─────────────────────────────────────────────────────────────────
 *
 *   --store <path>       SQLite path (default: $CONNECTOME_SQLITE_PATH or
 *                        ./data/connectome.db)
 *   --kuzu <path>        Kuzu graph DB dir (default: same dir as store + /kuzu)
 *   --k <n>              Top-k for scoring (default: 10)
 *   --query-set <path>   Query set JSON (default: eval/recall-queries.example.json
 *                        relative to the Tulvin root, or absolute path)
 *   --json-out <path>    Write JSON report to this file (instead of stdout)
 *   --json               Also print JSON report to stdout (default: human table only)
 *   --dry-run            Run retrieval and print raw results per query; skip scoring
 *                        (useful for curating expected.match substrings)
 *   --mock-embed         Use a deterministic mock embedding adapter (no Ollama needed)
 *                        — suitable for measuring FTS/BM25 retrieval quality only
 *   --run-id <id>        Label for this run in the JSON (default: ISO timestamp)
 *   --types <t,t,...>    Restrict to specific engram types (comma-separated;
 *                        default: all types)
 *   --via-mcp            Run retrieval THROUGH the live daemon over its MCP HTTP
 *                        endpoint (calls connectome_retrieve), opening NO second
 *                        Kuzu/SQLite connection. This is the ONLY mode that works
 *                        against the live store while the daemon is up — the
 *                        daemon holds the single-writer Kuzu lock, so the default
 *                        (own-Connectome) mode dies with "Could not set lock on
 *                        file: connectome-kuzu". Default OFF. With
 *                        --via-mcp, --store/--kuzu/--mock-embed are IGNORED (the
 *                        daemon owns the store + embedder).
 *   --mcp-url <url>      MCP endpoint for --via-mcp (default $CONNECTOME_MCP_URL
 *                        or http://localhost:8766/).
 *   --mcp-token <tok>    Bearer token for --via-mcp (default $CONNECTOME_MCP_TOKEN).
 *
 * ── ENV VARS ──────────────────────────────────────────────────────────────
 *
 *   CONNECTOME_SQLITE_PATH    — store path (overridden by --store)
 *   CONNECTOME_KUZU_PATH      — kuzu path (overridden by --kuzu)
 *   CONNECTOME_EVAL_MOCK_EMBED=1 — use mock embedder
 *   CONNECTOME_EVAL_VIA_MCP=1  — run via the daemon's MCP endpoint (= --via-mcp;
 *                                default OFF). No second Kuzu open. Matches the
 *                                CONNECTOME_SOFT_FORGETTING / *_COMMUNITY_DETECT_SCHEDULE
 *                                flag idiom (gated, default off).
 *   CONNECTOME_MCP_URL         — MCP endpoint for --via-mcp (default http://localhost:8766/)
 *   CONNECTOME_MCP_TOKEN       — bearer token for --via-mcp
 *   CONNECTOME_HYBRID_SEARCH   — set to '0' to disable BM25 fusion in the engine
 *
 * ── --via-mcp QUICK START (the runnable command needing NO second Kuzu) ─────
 *
 *   # From a host that can reach the daemon (locally, or via a tunnelled
 *   # CONNECTOME_MCP_URL), with the daemon RUNNING and holding the Kuzu lock:
 *   CONNECTOME_MCP_TOKEN=$TOKEN bun packages/connectome/scripts/recall-eval.ts \
 *     --via-mcp --mcp-url http://localhost:8766/ --k 10 \
 *     --run-id baseline-$(date +%Y%m%d) \
 *     --json-out packages/connectome/eval/recall-before.json
 */

import '../storage/_sqlite-bootstrap';
import { join, resolve, dirname } from 'node:path';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Connectome } from '../engram';
import type { Engram, EngramType } from '../types';
import type { EmbeddingAdapter } from '../storage/embedding';

// Pure metric functions live in ../eval/metrics (no runtime deps — unit-tested
// separately without Ollama/sqlite-vec/kuzu). Re-exported here for back-compat
// with any caller that imported them from this script historically.
import {
  engramText,
  matchesEngram,
  hitRate,
  precisionAtK,
  mrr,
  recallAtK,
  ndcgAtK,
  checkRankConstraints,
  canaryFailures,
  type ExpectedMatch,
} from '../eval/metrics';

export {
  engramText,
  matchesEngram,
  hitRate,
  precisionAtK,
  mrr,
  recallAtK,
  ndcgAtK,
  checkRankConstraints,
  canaryFailures,
};
export type { ExpectedMatch };

// --via-mcp transport: pure, dependency-free MCP HTTP client. Lets the
// harness run retrieval THROUGH the live daemon (which holds the single-writer
// Kuzu lock) instead of opening a second Connectome/Kuzu. See ../eval/mcp-client.
import {
  resolveMcpClientConfig,
  initMcpSession,
  retrieveViaMcp,
} from '../eval/mcp-client';

// ─── Types ────────────────────────────────────────────────────────────────────

/** One query in the query set. */
export interface EvalQuery {
  id: string;
  domain?: string;
  query: string;
  expected: ExpectedMatch[];
  notes?: string;
  curator?: string;
  /**
   * Forgetting-gate CANARY. When true, EVERY expected match
   * must be present somewhere in the top-k (hit_rate === 1.0). A canary that
   * returns less than a full hit is a hard FAIL — it means a "should-always-be-
   * findable" anchor was hidden, the exact silent false-negative the time-only
   * forgetting gate can produce. Surfaced separately in the aggregate so a gate
   * regression is loud, not buried in averaged metrics.
   */
  canary?: boolean;
}

/** The full query set JSON format. */
export interface QuerySet {
  _meta?: Record<string, unknown>;
  queries: EvalQuery[];
}

// (The pure scoring functions — engramText, matchesEngram, hitRate,
// precisionAtK, mrr, recallAtK, ndcgAtK, checkRankConstraints, canaryFailures —
// now live in ../eval/metrics and are imported + re-exported at the top of this
// file. They were moved out so the unit test can import them WITHOUT pulling in
// the Connectome class and its native deps. See ../eval/metrics for the
// relevance model, the recall@k / nDCG@k definitions, and the canary guard.)

// ─── Score a single query result ─────────────────────────────────────────────

export interface QueryScore {
  id: string;
  domain?: string;
  query: string;
  k: number;
  result_count: number;
  hit_rate: number;
  /** recall@k against the curated expected-predicate set (denominator = #predicates). */
  recall_at_k: number;
  precision_at_k: number;
  mrr: number;
  /** nDCG@k using each predicate's graded `gain` (default 1). */
  ndcg_at_k: number;
  rank_ok: boolean;
  rank_violations: string[];
  /** Whether this query is a forgetting-gate canary. */
  is_canary?: boolean;
  /** For canaries: true iff every expected anchor was found. */
  canary_ok?: boolean;
  /** For canaries: the anchor match strings that went missing (gate FN). */
  canary_missing?: string[];
  /** Top-k result summaries (engram id + first 80 chars of text). */
  top_results: Array<{ id: string; type: string; text_preview: string; score: number }>;
  notes?: string;
}

// ─── Mock embedding adapter (for dry-run / FTS-only eval) ────────────────────

class MockEmbeddingAdapter implements EmbeddingAdapter {
  readonly dimension = 1024;
  readonly model = 'mock-eval';

  async embed(text: string): Promise<Float32Array> {
    return MockEmbeddingAdapter.deriveVector(text);
  }

  async embedBatch(texts: string[]): Promise<Float32Array[]> {
    return texts.map(MockEmbeddingAdapter.deriveVector);
  }

  static deriveVector(text: string): Float32Array {
    const seed = text.slice(0, 32);
    const v = new Float32Array(1024);
    let h = 0;
    for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
    for (let i = 0; i < 1024; i++) {
      h = (h * 1664525 + 1013904223) >>> 0;
      v[i] = ((h % 2000) - 1000) / 1000;
    }
    return v;
  }
}

// ─── CLI arg parsing ──────────────────────────────────────────────────────────

function parseArgs(argv: string[]): {
  store: string;
  kuzuPath: string | undefined;
  k: number;
  querySetPath: string;
  jsonOut: string | undefined;
  printJson: boolean;
  dryRun: boolean;
  mockEmbed: boolean;
  runId: string;
  types: EngramType[] | undefined;
  viaMcp: boolean;
  mcpUrl: string | undefined;
  mcpToken: string | undefined;
} {
  const tulvinRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

  const defaultStore =
    process.env.CONNECTOME_SQLITE_PATH ?? './data/connectome.db';
  const defaultQuerySet = join(
    tulvinRoot,
    'packages/connectome/eval/recall-queries.example.json',
  );

  let store = defaultStore;
  let kuzuPath: string | undefined = process.env.CONNECTOME_KUZU_PATH;
  let k = 10;
  let querySetPath = defaultQuerySet;
  let jsonOut: string | undefined;
  let printJson = false;
  let dryRun = false;
  let mockEmbed = process.env.CONNECTOME_EVAL_MOCK_EMBED === '1';
  let runId = new Date().toISOString();
  let types: EngramType[] | undefined;
  // --via-mcp is FLAG-GATED, default OFF (CONNECTOME_EVAL_VIA_MCP=1 enables it),
  // matching the CONNECTOME_SOFT_FORGETTING / *_COMMUNITY_DETECT_SCHEDULE idiom.
  let viaMcp = process.env.CONNECTOME_EVAL_VIA_MCP === '1';
  let mcpUrl: string | undefined;
  let mcpToken: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    switch (argv[i]) {
      case '--store':
        store = argv[++i];
        break;
      case '--kuzu':
        kuzuPath = argv[++i];
        break;
      case '--k':
        k = parseInt(argv[++i], 10);
        break;
      case '--query-set':
        querySetPath = argv[++i];
        break;
      case '--json-out':
        jsonOut = argv[++i];
        break;
      case '--json':
        printJson = true;
        break;
      case '--dry-run':
        dryRun = true;
        break;
      case '--mock-embed':
        mockEmbed = true;
        break;
      case '--run-id':
        runId = argv[++i];
        break;
      case '--types': {
        const raw = argv[++i];
        types = raw.split(',').map((t) => t.trim()) as EngramType[];
        break;
      }
      case '--via-mcp':
        viaMcp = true;
        break;
      case '--mcp-url':
        mcpUrl = argv[++i];
        break;
      case '--mcp-token':
        mcpToken = argv[++i];
        break;
    }
  }

  return {
    store,
    kuzuPath,
    k,
    querySetPath,
    jsonOut,
    printJson,
    dryRun,
    mockEmbed,
    runId,
    types,
    viaMcp,
    mcpUrl,
    mcpToken,
  };
}

// ─── Human-readable table output ─────────────────────────────────────────────

function padEnd(s: string, n: number): string {
  return s.length >= n ? s.slice(0, n) : s + ' '.repeat(n - s.length);
}

function printTable(scores: QueryScore[]): void {
  const header =
    padEnd('ID', 10) +
    padEnd('Domain', 26) +
    padEnd('R@k', 7) +
    padEnd('nDCG', 7) +
    padEnd('P@k', 7) +
    padEnd('MRR', 7) +
    padEnd('Rank?', 7) +
    'N';
  console.error('');
  console.error('─'.repeat(header.length));
  console.error(header);
  console.error('─'.repeat(header.length));

  for (const s of scores) {
    const rankStr = s.rank_ok ? 'OK' : 'FAIL';
    console.error(
      padEnd(s.id, 10) +
      padEnd((s.domain ?? '').slice(0, 25), 26) +
      padEnd(s.recall_at_k.toFixed(3), 7) +
      padEnd(s.ndcg_at_k.toFixed(3), 7) +
      padEnd(s.precision_at_k.toFixed(3), 7) +
      padEnd(s.mrr.toFixed(3), 7) +
      padEnd(rankStr, 7) +
      String(s.result_count),
    );
    if (s.rank_violations.length > 0) {
      console.error('  ^ rank violations: ' + s.rank_violations.join('; '));
    }
  }
  console.error('─'.repeat(header.length));
}

function printAggregate(scores: QueryScore[]): void {
  if (scores.length === 0) {
    console.error('No scores to aggregate.');
    return;
  }
  const avg = (arr: number[]) => arr.reduce((a, b) => a + b, 0) / arr.length;
  const macro_hr = avg(scores.map((s) => s.hit_rate));
  const macro_recall = avg(scores.map((s) => s.recall_at_k));
  const macro_p = avg(scores.map((s) => s.precision_at_k));
  const macro_mrr = avg(scores.map((s) => s.mrr));
  const macro_ndcg = avg(scores.map((s) => s.ndcg_at_k));
  const rank_ok_count = scores.filter((s) => s.rank_ok).length;

  const canaries = scores.filter((s) => s.is_canary);
  const canaryFails = canaries.filter((s) => s.canary_ok === false);

  console.error('');
  console.error(`Aggregate over ${scores.length} queries (k=${scores[0]?.k ?? '?'})`);
  console.error(`  Macro Recall@k    : ${macro_recall.toFixed(4)}`);
  console.error(`  Macro nDCG@k      : ${macro_ndcg.toFixed(4)}`);
  console.error(`  Macro Hit-rate@k  : ${macro_hr.toFixed(4)}`);
  console.error(`  Macro Precision@k : ${macro_p.toFixed(4)}`);
  console.error(`  Macro MRR         : ${macro_mrr.toFixed(4)}`);
  console.error(`  Rank constraints  : ${rank_ok_count}/${scores.length} queries fully satisfied`);
  if (canaries.length > 0) {
    console.error(
      `  Canaries (gate FN): ${canaries.length - canaryFails.length}/${canaries.length} findable`,
    );
    for (const c of canaryFails) {
      console.error(
        `    !! CANARY FAIL [${c.id}] "${c.query}" — missing: ${(c.canary_missing ?? []).join(', ')}`,
      );
    }
    if (canaryFails.length > 0) {
      console.error(
        '    ^^ a forgetting-gate false-negative: a should-always-be-findable anchor was hidden.',
      );
    }
  }
  console.error('');
}

// ─── Dry-run: print raw retrieval results per query ──────────────────────────

function printDryRunResult(q: EvalQuery, engrams: Engram[], k: number): void {
  console.error(`\n[${q.id}] ${q.query}`);
  console.error(`  Expected matches: ${q.expected.map((e) => JSON.stringify(e)).join(', ')}`);
  if (engrams.length === 0) {
    console.error('  ← no results returned');
    return;
  }
  for (let i = 0; i < engrams.length; i++) {
    const e = engrams[i];
    const text = engramText(e).slice(0, 100);
    const hitStr = q.expected.some((ex) => matchesEngram(e, ex.match)) ? '✓' : ' ';
    console.error(`  ${hitStr} [${i + 1}] (${e.type}) ${text}`);
  }
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));

  // ── Load query set ──
  const qsPath = resolve(args.querySetPath);
  if (!existsSync(qsPath)) {
    console.error(`[recall-eval] ERROR: query set not found: ${qsPath}`);
    process.exit(1);
  }
  const querySet: QuerySet = JSON.parse(readFileSync(qsPath, 'utf-8'));
  const queries = querySet.queries;
  if (!queries || queries.length === 0) {
    console.error('[recall-eval] ERROR: query set has no queries.');
    process.exit(1);
  }

  console.error(`[recall-eval] Query set     : ${qsPath} (${queries.length} queries)`);
  console.error(`[recall-eval] Store         : ${args.store}`);
  console.error(`[recall-eval] k             : ${args.k}`);
  console.error(`[recall-eval] Mock embed    : ${args.mockEmbed}`);
  console.error(`[recall-eval] Dry run       : ${args.dryRun}`);
  console.error(`[recall-eval] Run ID        : ${args.runId}`);
  console.error(`[recall-eval] Via MCP       : ${args.viaMcp}`);
  if (args.types) console.error(`[recall-eval] Types filter  : ${args.types.join(',')}`);

  // ── Wire the retrieval transport ───────────────────────────────────────────
  // Two transports, ONE scoring loop. `retrieveOne(q)` returns the ranked
  // engrams for query `q`; `closeTransport()` tears down whatever it opened.
  //
  //  • --via-mcp: retrieval goes THROUGH the live daemon over MCP.
  //    We open NO Connectome and NO Kuzu — the daemon owns the single-writer
  //    Kuzu lock. This is the only mode that works while the daemon is up.
  //  • default: construct our OWN Connectome (opens SQLite + Kuzu). Fails with
  //    "Could not set lock on file: connectome-kuzu" if the daemon holds the
  //    lock — use --via-mcp in that situation.
  let retrieveOne: (q: EvalQuery) => Promise<Array<{ engram: Engram; score: number }>>;
  let closeTransport: () => Promise<void>;

  if (args.viaMcp) {
    const mcpCfg = resolveMcpClientConfig({ url: args.mcpUrl, token: args.mcpToken });
    console.error(`[recall-eval] MCP endpoint   : ${mcpCfg.url}`);
    let session: { id?: string };
    try {
      session = await initMcpSession(mcpCfg);
    } catch (err) {
      console.error(`[recall-eval] ERROR: ${(err as Error).message}`);
      console.error(`[recall-eval] --via-mcp needs a reachable daemon. Set CONNECTOME_MCP_URL / --mcp-url and CONNECTOME_MCP_TOKEN / --mcp-token.`);
      process.exit(1);
    }
    console.error(
      `[recall-eval] MCP ready (${session.id ? 'stateful' : 'stateless'}). Running ${queries.length} queries via daemon...`,
    );
    retrieveOne = (q) =>
      retrieveViaMcp(
        mcpCfg,
        { text: q.query, limit: args.k, ...(args.types ? { types: args.types } : {}) },
        session,
      );
    closeTransport = async () => {};
  } else {
    // ── Construct Connectome (read-only intent — no plasticity side effects) ──
    const kuzuPath =
      args.kuzuPath ??
      join(dirname(args.store), 'kuzu');

    let connectome: Connectome;
    try {
      connectome = new Connectome({
        sqlite: { path: args.store },
        kuzu: { path: kuzuPath },
        ...(args.mockEmbed ? { embeddingAdapterOverride: new MockEmbeddingAdapter() } : {}),
        embeddingMode: 'lazy',
        // Disable in-session plasticity side effects: no session_id is passed,
        // so the retrieval engine's plasticity blocks are skipped automatically.
        retrieval: {
          disablePlasticity: true,
          disableRif: true,
        },
      });
      connectome.init();
    } catch (err) {
      const msg = (err as Error).message;
      console.error(`[recall-eval] ERROR: failed to open store at ${args.store}: ${msg}`);
      if (/lock|kuzu/i.test(msg)) {
        console.error(`[recall-eval] The daemon likely holds the single-writer Kuzu lock. Re-run with --via-mcp to retrieve THROUGH the daemon (no second Kuzu open).`);
      } else {
        console.error(`[recall-eval] Ensure the SQLite path is correct and the file exists.`);
      }
      process.exit(1);
    }

    console.error(`[recall-eval] Connectome ready. Running ${queries.length} queries...`);
    retrieveOne = (q) =>
      connectome.retrieve({
        text: q.query,
        limit: args.k,
        ...(args.types ? { types: args.types } : {}),
        // No session_id → stateless, no plasticity side effects.
      });
    closeTransport = () => connectome.close();
  }

  const scores: QueryScore[] = [];
  let queryIdx = 0;

  for (const q of queries) {
    queryIdx++;
    process.stderr.write(`  [${queryIdx}/${queries.length}] ${q.id}... `);

    let engrams: Engram[] = [];
    // Map engram id → composite score so we can plumb the engine's real score
    // into the top_results diagnostics (was hardcoded 0 before).
    const scoreById = new Map<string, number>();
    try {
      const results = await retrieveOne(q);
      engrams = results.map((r) => r.engram);
      for (const r of results) scoreById.set(r.engram.id, r.score);

      if (args.dryRun) {
        process.stderr.write('\n');
        printDryRunResult(q, engrams, args.k);
        continue;
      }

      const hr = hitRate(engrams, q.expected);
      const rec = recallAtK(engrams, q.expected, args.k);
      const p = precisionAtK(engrams, q.expected);
      const m = mrr(engrams, q.expected);
      const ndcg = ndcgAtK(engrams, q.expected, args.k);
      const { ok, violations } = checkRankConstraints(engrams, q.expected);
      const canaryMissing = q.canary ? canaryFailures(engrams, q.expected) : undefined;

      const score: QueryScore = {
        id: q.id,
        domain: q.domain,
        query: q.query,
        k: args.k,
        result_count: engrams.length,
        hit_rate: hr,
        recall_at_k: rec,
        precision_at_k: p,
        mrr: m,
        ndcg_at_k: ndcg,
        rank_ok: ok,
        rank_violations: violations,
        ...(q.canary
          ? {
              is_canary: true,
              canary_ok: canaryMissing!.length === 0,
              canary_missing: canaryMissing,
            }
          : {}),
        top_results: engrams.slice(0, 5).map((e) => ({
          id: e.id,
          type: e.type,
          text_preview: engramText(e).slice(0, 80),
          score: scoreById.get(e.id) ?? 0,
        })),
        notes: q.notes,
      };
      scores.push(score);
      const canaryTag =
        q.canary && canaryMissing
          ? canaryMissing.length === 0
            ? ' CANARY-OK'
            : ` CANARY-FAIL(missing: ${canaryMissing.join(', ')})`
          : '';
      process.stderr.write(
        `R@k=${rec.toFixed(2)} nDCG=${ndcg.toFixed(2)} MRR=${m.toFixed(2)}${canaryTag}\n`,
      );
    } catch (err) {
      process.stderr.write(`ERROR: ${(err as Error).message}\n`);
      if (!args.dryRun) {
        scores.push({
          id: q.id,
          domain: q.domain,
          query: q.query,
          k: args.k,
          result_count: 0,
          hit_rate: 0,
          recall_at_k: 0,
          precision_at_k: 0,
          mrr: 0,
          ndcg_at_k: 0,
          rank_ok: false,
          rank_violations: [`retrieval error: ${(err as Error).message}`],
          top_results: [],
          notes: q.notes,
        });
      }
    }
  }

  await closeTransport();

  if (args.dryRun) {
    console.error('\n[recall-eval] Dry-run complete. Use these previews to curate expected.match substrings.');
    return;
  }

  // ── Print human-readable table ──
  printTable(scores);
  printAggregate(scores);

  // ── Build JSON report ──
  const avg = (arr: number[]) =>
    arr.length === 0 ? 0 : arr.reduce((a, b) => a + b, 0) / arr.length;

  const report = {
    run_id: args.runId,
    timestamp: new Date().toISOString(),
    k: args.k,
    store: args.store,
    via_mcp: args.viaMcp,
    query_set: qsPath,
    mock_embed: args.mockEmbed,
    types_filter: args.types ?? null,
    query_count: scores.length,
    aggregate: {
      // Primary metrics (graded relevance + true @k recall):
      macro_recall_at_k: avg(scores.map((s) => s.recall_at_k)),
      macro_ndcg_at_k: avg(scores.map((s) => s.ndcg_at_k)),
      // Retained binary metrics for back-compat with earlier report shape:
      macro_hit_rate: avg(scores.map((s) => s.hit_rate)),
      macro_precision_at_k: avg(scores.map((s) => s.precision_at_k)),
      macro_mrr: avg(scores.map((s) => s.mrr)),
      rank_ok_count: scores.filter((s) => s.rank_ok).length,
      rank_ok_fraction:
        scores.length > 0 ? scores.filter((s) => s.rank_ok).length / scores.length : 0,
      // Forgetting-gate canary roll-up. `canary_all_ok` is the
      // single boolean a CI/eval gate should assert: false ⇒ a should-always-be-
      // findable anchor was hidden (a silent false-negative).
      canary_count: scores.filter((s) => s.is_canary).length,
      canary_ok_count: scores.filter((s) => s.is_canary && s.canary_ok).length,
      canary_all_ok: scores
        .filter((s) => s.is_canary)
        .every((s) => s.canary_ok === true),
      canary_failures: scores
        .filter((s) => s.is_canary && s.canary_ok === false)
        .map((s) => ({ id: s.id, query: s.query, missing: s.canary_missing ?? [] })),
    },
    per_query: scores,
  };

  const jsonStr = JSON.stringify(report, null, 2);

  if (args.jsonOut) {
    writeFileSync(args.jsonOut, jsonStr, 'utf-8');
    console.error(`[recall-eval] JSON report written to: ${args.jsonOut}`);
  }

  if (args.printJson || !args.jsonOut) {
    // If no --json-out specified, print to stdout so it can be piped / redirected.
    process.stdout.write(jsonStr + '\n');
  }
}

// Only run main() when invoked directly (not when imported by tests).
// Bun sets import.meta.main = true when the file is the entry point.
if (import.meta.main) {
  main().catch((err) => {
    console.error('[recall-eval] FATAL:', err);
    process.exit(1);
  });
}
