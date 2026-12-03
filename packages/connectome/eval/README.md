# Connectome retrieval-quality eval

Measures how well `connectome.retrieve()` surfaces the engrams a query *should*
surface, so retrieval changes (reranker, weight tuning, MMR) can be validated as
**actually better** against a captured baseline — not guessed.

## Files

| File | Role |
|---|---|
| `metrics.ts` | **Pure** metric functions (no native deps): `recallAtK`, `ndcgAtK` (graded), `hitRate`, `precisionAtK`, `mrr`, `checkRankConstraints`, plus `engramText` / `matchesEngram` / `gradedRelevance`. Unit-tested in `../__tests__/recall_eval.test.ts`. |
| `mcp-client.ts` | **Pure** MCP HTTP client (no native deps; only `import type Engram` + global `fetch`) backing the harness's `--via-mcp` transport: `resolveMcpClientConfig`, `parseSseJson`, `parseRetrieveResult`, `initMcpSession`, `retrieveViaMcp`. Unit-tested in `../__tests__/recall_eval_mcp_client.test.ts`. |
| `recall-queries.example.json` | An example query set: copy it and ground queries in your own corpus. Predicates are **content substrings + graded `gain`**, not engram ids. |
| `../scripts/recall-eval.ts` | The runnable harness. Loads the query set, runs each query through `retrieve()` (stateless — no `session_id`, no plasticity side effects), scores, prints a table, writes a JSON report. Two transports: an in-process `Connectome` (default) or the live daemon over MCP (`--via-mcp`). |

## Two transports: in-process vs `--via-mcp` (the Kuzu single-writer fix)

Kuzu is **single-writer**. While the running Connectome server is up it
holds the one-and-only Kuzu write lock, so the **default** mode — which constructs
its OWN `Connectome` (opening SQLite **and** Kuzu) — dies at startup with:

```
Could not set lock on file: connectome-kuzu
```

`--via-mcp` is the runnable answer: retrieval goes **through the
daemon** over its MCP HTTP endpoint (`connectome_retrieve`). The harness opens **no
database of any kind** — the daemon owns the Kuzu connection. It is **flag-gated,
default OFF** (`--via-mcp` or `CONNECTOME_EVAL_VIA_MCP=1`), matching the
`CONNECTOME_SOFT_FORGETTING` / `CONNECTOME_COMMUNITY_DETECT_SCHEDULE` idiom — merging
this changes nothing until the flag is set. With `--via-mcp`, `--store` / `--kuzu` /
`--mock-embed` are ignored (the daemon owns the store + embedder). Retrieval is still
stateless: no `session_id` is sent, so no plasticity / writes touch the DB.

## The relevance model (why these metrics are honest)

There is **no hand-labelled gold set** over a real corpus, so:

- **recall@k** is computed against the **curated expected-predicate set** as the
  gold standard: `recall@k = (# distinct expected predicates satisfied in top-k) /
  (# expected predicates)`. The denominator is a *known, curated* quantity — it is
  NOT the (genuinely unknown) total of relevant engrams in the corpus. We do not
  fake that denominator.
- **nDCG@k** uses **graded relevance**: each predicate carries an optional `gain`
  (default 1; 3 = bullseye, 2 = strong, 1 = peripheral). An engram's grade = max
  gain over the predicates it satisfies. `nDCG = DCG@k / idealDCG@k ∈ [0,1]`.

See the long header comment in `metrics.ts` for the full derivation.

## Unit tests (run anywhere — no live store, no Ollama)

```bash
bun test packages/connectome/__tests__/recall_eval.test.ts
```

Covers the metric math (recall@k, nDCG@k, DCG/idealDCG, MRR, precision,
hit-rate, rank constraints, graded relevance) with hand-built fixtures.

## Capturing the baseline (OPERATIONAL — runs against the LIVE store)

> ⚠️ The steps below are an **OPERATIONAL run**, NOT a build step — do not run
> them as part of landing this code; sequence them deliberately. They must run
> **where the daemon's MCP endpoint is reachable** (`CONNECTOME_MCP_URL`: the
> server's host, or a tunnel to it). They are **read-only** — the
> harness sends no `session_id`, so no plasticity / write side effects touch the
> DB. `recall-before.json` is the read-only baseline to compare against.

### Recommended: `--via-mcp` (works while the daemon is up — no second Kuzu open)

```bash
# 1. (Recommended) Dry-run first to eyeball what each query actually returns,
#    and tighten any predicate / mustRank / gain the corpus doesn't support:
CONNECTOME_MCP_TOKEN=$TOKEN bun packages/connectome/scripts/recall-eval.ts \
  --via-mcp --mcp-url http://localhost:8766/ \
  --k 10 --dry-run

# 2. Capture the BASELINE:
CONNECTOME_MCP_TOKEN=$TOKEN bun packages/connectome/scripts/recall-eval.ts \
  --via-mcp --mcp-url http://localhost:8766/ \
  --k 10 \
  --run-id baseline-$(date +%Y%m%d) \
  --json-out packages/connectome/eval/recall-before.json
```

### Alternative: in-process `--store` (ONLY when the daemon is STOPPED)

This opens its own Kuzu, so it works **only** when no daemon holds the lock (e.g.
a host with the store mounted + `bge-m3` served, daemon down). If the daemon is up
it will fail with `Could not set lock on file: connectome-kuzu` — use `--via-mcp`.

```bash
bun packages/connectome/scripts/recall-eval.ts \
  --store /data/connectome/connectome.sqlite \
  --k 10 \
  --run-id baseline-$(date +%Y%m%d) \
  --json-out packages/connectome/eval/recall-before.json
```

`recall-before.json` carries the macro `recall@k` / `nDCG@k` / `hit_rate` /
`precision` / `MRR` aggregates + per-query detail. Commit it (or stash it) as the
fixed point. After any retrieval change, re-run with `--json-out
…/recall-after.json` and diff the `aggregate` blocks. **Do not tune weights or
wire the cross-encoder (audit R2/R3) until this baseline exists** — otherwise
every change is blind.

### FTS-only quick check (no Ollama)

```bash
bun packages/connectome/scripts/recall-eval.ts --store … --mock-embed --k 10
```

`--mock-embed` swaps in a deterministic stub embedder, so this measures
BM25/FTS retrieval only (the vector path is meaningless under the mock). Useful
for a smoke test where Ollama is unavailable; **not** a substitute for the real
baseline.
