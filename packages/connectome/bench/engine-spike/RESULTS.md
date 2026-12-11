# #112 task D: graph-engine spike (decision D3)

Run 2026-12-11. Three questions left open in design §4, each answered by measurement:

- **(a)** Does RyuGraph publish a Node/npm binding usable from Bun?
- **(b)** Can LadybugDB or RyuGraph open a database written by Kùzu 0.11.3, or is dump → reload required?
- **(c)** How fast are Connectome's actual graph access patterns on Kùzu 0.11.3, SQLite `engram_edges`, LadybugDB, and RyuGraph?

## Verdict

| | Kùzu 0.11.3 (pinned) | SQLite `engram_edges` | LadybugDB 0.23.1 | RyuGraph 25.9.1 |
|---|---|---|---|---|
| Bun binding | yes | yes (`bun:sqlite`) | yes | **yes** (npm `ryugraph`) |
| Opens a Kùzu 0.11.3 file | — | n/a | **no** | **no** |
| Dump → reload from Kùzu | — | CSV (this spike) | works (EXPORT/IMPORT DATABASE, COPY) | works |
| Simulated `connectome_retrieve`, real graph, p50 / p95 | 125 / 225 ms | **1.8 / 4.8 ms** | 43 / 61 ms (6.7 / 8.2 prepared) | 111 / 135 ms |
| Simulated recall CLI (reads + 180 writes), real graph, p50 / p95 | 2.8 / 4.3 s | **14 / 52 ms** | 3.4 / 4.3 s (1.6 / 2.9 s prepared; 0.59 / 0.92 s prepared + one transaction) | 4.6 / 6.9 s |
| Maintenance | archived | n/a | very active (commit today) | dormant: no default-branch commit since 2025-12-06 |

**Recommendation for D3: SQLite `engram_edges`.** On the real graph it is about 70x faster than Kùzu for a plain retrieve and about 200x faster for a recall-CLI call. Every pattern stays under 80 ms at p95. It also removes the engine, so the archived-dependency risk and the torn-WAL class of failure go with it. A fork does not avoid a migration: neither fork opens the Kùzu file, so moving to one is the same dump → reload, plus Cypher API drift. LadybugDB is the only credible graph-DB fallback. It is the fastest Cypher engine here, but even with prepared statements it is still 5–160x slower than SQLite on every pattern. Do not stay on Kùzu: it is the slowest engine, and on a copy of the real 22.7 GB file, with a 3 GiB pool, its first write failed with "buffer pool is full" (see below).

## (a) RyuGraph Node binding: verified, and it runs under Bun

- npm `ryugraph` exists: versions 25.9.0 (2025-10-24) and 25.9.1 (2025-11-16), MIT, repository `predictable-labs/ryugraph`. The package ships prebuilt N-API binaries for darwin-arm64/x64, linux-arm64/x64 and win32-x64 under `prebuilt/`. It is 508 MB unpacked because it also carries the full C++ source. `install.js` only copies the matching prebuilt.
- It is the Kùzu Node API under a new name (`Database`, `Connection`, `querySync`, `getAllSync`, `prepareSync`/`executeSync`). The benchmark ran it under Bun 1.3.13 on macOS arm64 and inside the Connectome image (Debian 13, linux-x64) with no code change beyond the module name.
- Maintenance: GitHub shows 149 stars, 10 forks and 21 open issues. The last default-branch commit was 2025-12-06 (release v25.9.2), and v25.9.2 was never published to npm. That is about 12 months without a commit.
- Engine quality in this spike: `COPY RELATED` from CSV took 134–148 s, against 2.3–8.2 s on Kùzu and LadybugDB, which is 15–60x slower. Query latency matched Kùzu 0.11.3 (same engine lineage).

So the design's hard blocker is resolved: the binding exists. RyuGraph still loses on maintenance and offers no speed advantage.

LadybugDB: npm `@ladybugdb/core` 0.23.1, with per-platform binary packages (`@ladybugdb/core-<os>-<arch>`). The repository had 2.0k stars, 184 forks and its last commit on 2026-12-11. Its storage version moved 40 → 55 across releases 0.12–0.24. Its reader accepts every LadybugDB version from 40 to 55, and nothing else.

## (b) Opening a Kùzu 0.11.3 file: neither fork can; dump → reload works

`format-compat.ts` + `open-probe.ts`: each open runs in a disposable child process.

| File | LadybugDB ro / rw | RyuGraph ro / rw | Kùzu reopens it afterwards |
|---|---|---|---|
| Small DB written by Kùzu 0.11.3 (canonical schema, 500 nodes, 4,000 RELATED, Conway edges, CHECKPOINTed). Run on macOS and on linux in the image | `not a valid Lbug database file` | `not a valid Ryu database file` | yes, counts identical (the forks leave the file untouched) |
| COPY of the real snapshot (22,695,735,296 B + 12.7 MB pending WAL) | refused at WAL replay: `serialized with enableChecksums=False…` | same | yes: 362,392 nodes / 2,876,905 RELATED |

Mechanism (verified in source): the file header starts with magic bytes `KUZU` and storage version 39. LadybugDB checks for `LBUG` and versions 40–55. RyuGraph checks for `RYU`.

**Dump → reload (verified):**

- Kùzu `EXPORT DATABASE … (format='csv')`, then `IMPORT DATABASE` into each fork, succeeded on the small DB. Node/edge counts and the RELATED weight sum matched; the weight sum differs only by float summation order.
- On the real graph, `export-real.ts` streamed the engram subgraph (362,392 nodes in 2.4 s, 2,876,905 RELATED in 13.1 s) out of the snapshot copy. Each engine then loaded it with `COPY`.
- On all six real-data runs, the spreading-activation checksum (20 seeds, 2 hops) is identical to the digit: **579.305405 over 555 activations**. On synthetic data every engine also agrees: 531.391619 / 1,398.

Not tested: a full `EXPORT DATABASE` of the 22.7 GB file, including the academic graph and the code graph.

## (c) Latency

### Method

`backends.ts` implements each pattern twice: once as Connectome issues it today, and once on SQLite.

- **Cypher backends:** the same string-built Cypher as `storage/kuzu.ts` / `retrieval/compose.ts`, one auto-committed `querySync` per call. The `+prepared` columns bind parameters to statements prepared once. That is a code change Connectome does not have today.
- **SQLite backend:** this table:

  ```sql
  engram_edges(from_id, to_id, type, weight, edge_type, last_updated, retrieval_count,
               PRIMARY KEY (from_id, to_id, type)) WITHOUT ROWID
  INDEX engram_edges_to (to_id, type)
  engram_nodes(id PK, kind, centrality_score, …) WITHOUT ROWID
  ```

  Pragmas are WAL with `synchronous=NORMAL`, as in `storage/sqlite.ts`. The upsert is `INSERT … ON CONFLICT DO UPDATE`.

`spreadingActivation` is a verbatim port of the TypeScript loop: one single-hop query per frontier node. The SQLite `_cte` rows do the whole activation in one recursive CTE. The CTE expands every path, with no `seen` set, so it prices the option rather than reproducing the loop exactly.

The two simulated calls follow the code-derived counts in the Task A inventory §4:

- `recall_A`: 60 centrality point reads + 3 × `spreadingActivation(seed, 2)`, about 87–110 queries.
- `recall_B`: `recall_A` + 10 × `spreadingActivation(id, 1)` + 180 `strengthenEdge` MERGEs (ltpCoActivate 45 pairs × 2, then STDP 45 pairs × 2).
- `recall_B_tx`: the same 180 writes inside one explicit transaction.

Conway `walkUp`/`walkDown` run on a synthetic hierarchy, because the live graph has 0 groups: 1 life_story ← 10 themes ← 50 lifetime_periods ← 1,000 general_events ← 10,000 episodics. walkDown starts at a lifetime_period, which is about 21 groups or 42 queries.

Iterations: 2,000 point/1-hop, 1,000 h1, 500 h2, 100 h3, 100 recalls. Every engine runs on a fresh copy of the same built file, with the same seeds (PRNG seed 7).

Hosts:

- **Real:** the production VPS inside `docker run --rm --network none --memory 6g --cpus 2` with the Connectome image. Kùzu-family buffer pool 3 GiB. Only the scratch copy was mounted.
- **Synthetic:** Apple-silicon Mac, 16 GB RAM.

### Real graph (VPS, 2 CPUs): 362,392 nodes / 2,876,905 RELATED from the 2026-12-11 01:16Z snapshot

The Kùzu-family engines below were rebuilt from the exported CSV, so they are compact files of about 200 MB. The live 22.7 GB file is measured separately further down.

| pattern (p50 / p95 ms) | sqlite | kuzu | kuzu+prepared | ladybug | ladybug+prepared | ryugraph |
|---|---:|---:|---:|---:|---:|---:|
| centrality_point | 0.012 / 0.022 | 0.571 / 1.32 | 0.267 / 0.532 | 0.331 / 0.385 | 0.058 / 0.096 | 0.501 / 1.06 |
| neighbours_1hop | 0.020 / 0.037 | 3.34 / 6.69 | 2.58 / 4.93 | 0.664 / 0.815 | 0.191 / 0.271 | 2.98 / 4.90 |
| spreading_h1 | 0.031 / 0.058 | 2.86 / 5.82 | 2.64 / 5.12 | 0.688 / 0.806 | 0.190 / 0.265 | 3.16 / 5.07 |
| spreading_h2 | 0.197 / 0.364 | 25.7 / 36.1 | 27.2 / 37.9 | 6.09 / 7.71 | 1.53 / 2.32 | 30.2 / 52.5 |
| spreading_h3 | 0.663 / 1.68 | 92.4 / 219 | 83.9 / 180 | 20.9 / 45.4 | 5.68 / 13.1 | 86.0 / 194 |
| spreading_h2_cte | 0.197 / 0.469 | — | — | — | — | — |
| spreading_h3_cte | 1.08 / 2.18 | — | — | — | — | — |
| edge_weight_hit | 0.017 / 0.025 | 1.49 / 2.56 | 1.57 / 4.86 | 0.722 / 0.872 | 0.151 / 0.215 | 1.66 / 2.61 |
| edge_weight_miss | 0.016 / 0.025 | 1.54 / 2.61 | 1.38 / 3.96 | 0.695 / 0.824 | 0.136 / 0.217 | 1.63 / 2.63 |
| conway_walkUp | 0.050 / 0.083 | 9.60 / 21.4 | 8.38 / 13.4 | 2.97 / 3.41 | 3.10 / 3.66 | 9.26 / 13.9 |
| conway_walkDown_lifetime_period | 0.531 / 1.09 | 91.6 / 138 | 85.6 / 107 | 25.6 / 41.9 | 23.1 / 26.7 | 96.8 / 126 |
| **recall_A_read_only** | **1.80 / 4.75** | 125 / 225 | 115 / 152 | 42.9 / 60.6 | 6.71 / 8.21 | 111 / 135 |
| strengthen_existing (LTP MERGE) | 0.055 / 0.155 | 12.6 / 23.1 | 12.2 / 25.3 | 10.5 / 15.7 | 8.66 / 22.2 | 8.65 / 12.6 |
| strengthen_new | 0.128 / 0.341 | 14.9 / 27.7 | 12.1 / 21.0 | 12.3 / 16.7 | 7.12 / 14.0 | 8.55 / 12.5 |
| weaken_existing (LTD) | 0.036 / 0.073 | 12.5 / 20.2 | 10.4 / 16.0 | 9.88 / 13.9 | 11.4 / 17.0 | 8.25 / 12.2 |
| **recall_B (reads + 180 writes)** | **14.2 / 52.0** | 2797 / 4284 | 2797 / 4603 | 3371 / 4310 | 1580 / 2855 | 4620 / 6872 |
| recall_B_tx (sqlite) | 7.34 / 77.2 | — | — | — | — | — |
| _checksum (h=2, 20 seeds)_ | 579.305405 (555) | 579.305405 (555) | 579.305405 (555) | 579.305405 (555) | 579.305405 (555) | 579.305405 (555) |

A second real-data pass (`--only recall_B`, fresh copies) priced the code fix of putting one recall's 180 writes in one explicit transaction. Connectome auto-commits every write today:

| real graph, VPS (p50 / p95 ms) | sqlite | kuzu | ladybug+prepared | ryugraph |
|---|---:|---:|---:|---:|
| recall_B, auto-commit per write (repeat run) | 11.4 / 31.2 | 2348 / 3641 | 1741 / 2674 | 4591 / 7139 |
| recall_B_tx, one transaction | **3.96 / 27.9** | 1589 / 2627 | 592 / 916 | 1753 / 6009 |

Even the best-case Cypher configuration still spends about 0.6 s per recall-CLI call: LadybugDB, prepared statements, batched writes. That is about 150x SQLite. On the Kùzu family a MERGE costs about 8–15 ms whether or not it sits in a transaction, so the cost is per statement, not per commit or fsync.

### The live Kùzu file itself: a copy of the 22.7 GB snapshot, opened read-write

| pattern (p50 / p95 ms) | kuzu on the real 22.7 GB file (3 GiB pool) |
|---|---:|
| open (WAL replay of 12.7 MB) | 6,674 ms |
| centrality_point | 0.510 / 1.08 |
| neighbours_1hop | 3.62 / 6.34 |
| spreading_h1 | 3.73 / 6.76 |
| spreading_h2 | 36.7 / 57.9 |
| spreading_h3 | 133 / 342 |
| edge_weight_hit / miss | 2.15 / 5.48 · 2.14 / 5.67 |
| **recall_A_read_only** | **128 / 205** |
| strengthen / weaken / recall_B | **failed on the first write**: `Buffer manager exception: Unable to allocate memory! The buffer pool is full and no memory could be freed!` |

The reads cost about what they cost on the compact rebuild, 1.0–1.5x. Writes did not run at all. With every result closed and a 3 GiB pool, after the read phases (about 25k queries), the first LTP MERGE into the live file failed. Two earlier attempts on the same copy failed the same way, partway into `recall_B`. The rebuilt 210 MB Kùzu file ran every write with the same 3 GiB pool.

Production runs with the default pool (a share of host RAM) and no container memory cap, so this exact failure need not occur there. That is *untested*, and so is the mechanism. The Conway hierarchy could not be added to this copy (the `--hierarchy-only` COPY into the populated file errored), so walkUp/walkDown are measured on the rebuilds only.

### Build / load time and size on disk

All builds load the engram subgraph only. Kùzu-family engines use `COPY FROM csv` + `CHECKPOINT`. SQLite uses one prepared INSERT in one transaction, builds the `to_id` index afterwards, then runs `ANALYZE` and `wal_checkpoint(TRUNCATE)`.

| | sqlite | kuzu 0.11.3 | ladybug | ryugraph |
|---|---:|---:|---:|---:|
| real, VPS 2 CPU: total load | 62.8 s (insert 48.7 + index 8.7 + analyze 1.5) | 10.0 s | 11.6 s | 160.1 s |
| real, VPS: size | 730 MB | 210 MB | 197 MB | 200 MB |
| synthetic, Mac: total load | 32.2 s | 3.4 s | 4.1 s | 144.3 s |
| synthetic, Mac: size | 676 MB | 140 MB | 188 MB | 130 MB |

The live Kùzu file is **22,695,735,296 B**. It also holds the academic graph (about 248k edges), the code graph and every node's text properties, and it has been grown by MERGE since 2026-05. That is about 100x the compact rebuild.

SQLite is about 3.5x larger than the graph engines because it stores the 36-char UUIDs twice (PK + `to_id` index). Mapping ids to an INTEGER rowid would shrink it; that is not measured here. +0.73 GB on the 3.2 GB `connectome.sqlite` is the Litestream cost.

### Synthetic graph (Mac): same size and degree shape

Generated by `gen-synthetic.ts`: 362,392 nodes and 2,876,905 edges. 2.0% of nodes have no out-edges; the rest have k = 8 plus a tail capped at 51. 25% of targets are drawn from a Zipf hub pool.

| pattern (p50 / p95 ms) | sqlite | kuzu | kuzu+prepared | ladybug | ladybug+prepared | ryugraph |
|---|---:|---:|---:|---:|---:|---:|
| centrality_point | 0.008 / 0.012 | 0.164 / 0.253 | 0.119 / 0.232 | 0.201 / 0.404 | 0.126 / 0.466 | 0.201 / 0.379 |
| neighbours_1hop | 0.012 / 0.017 | 1.53 / 2.10 | 1.74 / 3.13 | 0.532 / 1.02 | 0.198 / 0.622 | 1.63 / 2.17 |
| spreading_h1 | 0.017 / 0.035 | 1.54 / 2.10 | 1.60 / 2.14 | 0.505 / 0.818 | 0.176 / 0.607 | 1.59 / 2.13 |
| spreading_h2 | 0.119 / 0.174 | 13.9 / 17.4 | 22.6 / 86.4 | 4.68 / 7.01 | 1.48 / 3.51 | 15.9 / 22.7 |
| spreading_h3 | 0.994 / 1.96 | 116 / 141 | 191 / 419 | 37.2 / 47.0 | 15.7 / 26.9 | 126 / 175 |
| spreading_h2_cte | 0.155 / 0.191 | — | — | — | — | — |
| spreading_h3_cte | 1.19 / 1.39 | — | — | — | — | — |
| edge_weight_hit | 0.009 / 0.010 | 0.872 / 1.26 | 1.22 / 3.50 | 0.487 / 0.827 | 0.132 / 0.424 | 0.763 / 1.58 |
| edge_weight_miss | 0.009 / 0.011 | 0.845 / 1.21 | 0.814 / 2.50 | 0.470 / 0.799 | 0.141 / 0.484 | 0.747 / 1.84 |
| conway_walkUp | 0.037 / 0.046 | 3.51 / 4.89 | 3.58 / 5.45 | 1.90 / 3.18 | 3.09 / 8.00 | 3.66 / 6.42 |
| conway_walkDown_lifetime_period | 0.252 / 0.322 | 38.9 / 45.7 | 35.7 / 45.9 | 13.7 / 17.9 | 22.9 / 51.2 | 39.0 / 47.7 |
| recall_A_read_only | 0.806 / 1.09 | 61.9 / 74.7 | 47.3 / 57.6 | 25.6 / 35.0 | 11.0 / 24.4 | 56.0 / 67.0 |
| strengthen_existing | 0.041 / 0.049 | 9.07 / 11.5 | 8.17 / 9.80 | 8.43 / 10.1 | 6.35 / 10.2 | 8.13 / 9.38 |
| strengthen_new | 0.080 / 0.140 | 8.73 / 9.94 | 8.15 / 11.3 | 10.3 / 12.1 | 6.17 / 9.37 | 8.06 / 8.61 |
| weaken_existing | 0.024 / 0.031 | 8.19 / 9.23 | 6.50 / 8.05 | 10.1 / 11.6 | 11.0 / 15.8 | 6.29 / 7.30 |
| recall_B_reads_plus_180_writes | 7.19 / 18.2 | 1676 / 2054 | 1584 / 1800 | 2499 / 10357 | 1274 / 1583 | 2566 / 3457 |
| recall_B_tx (separate run) | 3.11 / 24.2 | 1018 / 2426 | — | — | 165 / 275 | 750 / 2569 |
| _checksum_ | 531.391619 (1398) | 531.391619 (1398) | 531.391619 (1398) | 531.391619 (1398) | 531.391619 (1398) | 531.391619 (1398) |

## Finding: every unclosed read result leaks about 270 KB of buffer pool (Kùzu 0.11.3, LadybugDB and RyuGraph under Bun)

Connectome reads with `querySync(...).getAllSync()` and never calls `result.close()` (`storage/kuzu.ts` `rowsOf`, `retrieval/compose.ts`, `connectome-code/kuzu-rows.ts`). Measured on the synthetic graph with a 256 MiB buffer pool:

| loop of 1-hop neighbour reads | result |
|---|---|
| Kùzu, no close | `Buffer manager exception: … buffer pool is full` after **939** queries |
| Kùzu, `Bun.gc(true)` every 100 queries | fails after 932 (GC does not reclaim it) |
| Kùzu, `result.close()` after `getAllSync()` | 300,000+ queries without error, RSS flat at about 160–230 MB |
| LadybugDB / RyuGraph, no close | fail after 839 / 929 |
| Kùzu, 20,000 MERGE writes, result not read or closed | no failure (the leak is on the read path) |

The first full Kùzu run of this benchmark died this way with the default buffer pool on a 16 GB Mac. The benchmark therefore closes every result, which is a deliberate deviation from production. **Production impact is untested.** At about 270 KB per read, a pool of size P allows roughly P / 270 KB reads between restarts. That is about 100 reads per recall, plus ingest and maintenance reads. Closing results is a small fix worth making whatever D3 decides.

**Status: fixed.** Every non-test Connectome and connectome-code Kùzu call now goes through `storage/kuzu-result.ts` (`queryRows` / `runQuery` / `rowsOf`), which closes every result, including each result of a multi-statement query, in `finally`. Regression test: `__tests__/kuzu_result_close.test.ts` runs 2,500 reads per adapter path on a 32 MiB pool; on that pool an unclosed loop fails after about 100 reads.

## Verified vs estimated

- **Verified by command output in this spike:** (a) the npm package, versions, prebuilt platforms, Bun load on both OSes, and the GitHub maintenance dates; (b) both forks refuse both files, the header magic and version mechanism (source read), and EXPORT/IMPORT and COPY reload with identical counts and checksums; (c) every latency, build time and size above; the buffer-pool leak and its `close()` fix.
- **Estimated / not measured:**
  - The recall profiles are code-derived query counts (Task A §4), not traces of live calls.
  - The VPS runs used 2 CPUs and a 3 GiB pool. Production runs uncapped (6 CPUs, default pool, a warm long-lived process).
  - Single-writer contention between `engram_edges` writes and engram ingest in one SQLite file is untested.
  - Kùzu-family text properties were not loaded into the rebuilt files.
  - The real-file Kùzu run carried writes from two earlier aborted attempts, roughly 0.1% extra edges; its checksum is 579.343539 against 579.305405.
  - The CTE variant's semantics differ from the TS loop (it is shown for cost only).
  - Production impact of the leak is untested.

## Reproduce

```sh
# Forks live OUTSIDE the repo (spike only). Mac:
mkdir -p "$X/engines" && cd "$X/engines" && echo '{"name":"engines","private":true}' > package.json
bun add --ignore-scripts @ladybugdb/core@0.23.1 ryugraph@25.9.1
(cd node_modules/ryugraph && bun install.js); (cd node_modules/@ladybugdb/core && bun install.js)  # copy prebuilt .node
export ENGINE_MODULES_DIR="$X/engines"
cd packages/connectome/bench/engine-spike

# (b)
bun format-compat.ts "$X/fc"
bun dump-reload.ts export "$X/fc/kuzu-0.11.3.db" "$X/fc/export"
bun dump-reload.ts import ladybug "$X/fc/imp-ladybug.db" "$X/fc/export"   # same for ryugraph

# (c) synthetic
bun gen-synthetic.ts "$X/syn"                       # 344 MB of CSV
for e in sqlite kuzu ladybug ryugraph; do bun build.ts $e "$X/syn" "$X/db/$e.db"; done
RUN_FLAGS="--buffer-bytes 3221225472" ./run-all.sh "$X/db" "$X/db/runs.jsonl"
RUN_FLAGS="--buffer-bytes 3221225472 --only recall_B" ./run-all.sh "$X/db" "$X/db/tx.jsonl" kuzu ladybug:prepared ryugraph sqlite
bun summarize.ts "$X/db/runs.jsonl"
```

Real data (VPS, copy only, never the live graph):

```sh
B=$(ls -1 deploy/backups/tulvin-backup-*.tar.gz | sort | tail -1)
tar -xzf "$B" -O ./kuzu-snapshot.tar.gz | tar -xzf - -C ~/scratch-112-bench/snap      # 509 s, 22.7 GB
# fork install: the only step with network, into the scratch dir only
docker run --rm --memory 2g -v ~/scratch-112-bench/engines:/engines -w /engines --entrypoint sh <connectome image> -c 'bun add --ignore-scripts … && bun install.js …'
# everything else: isolated, scratch-only
docker run --rm --network none --memory 6g --cpus 2 -v ~/scratch-112-bench:/scratch \
  -v ~/scratch-112-bench/bench:/app/framework/packages/connectome/bench/engine-spike:ro \
  -e ENGINE_MODULES_DIR=/scratch/engines -w /app/framework/packages/connectome/bench/engine-spike \
  --entrypoint bash <connectome image> -c '
    bun export-real.ts /scratch/snap/connectome-kuzu /scratch/real --buffer-bytes 3221225472
    bun gen-synthetic.ts /scratch/real --hierarchy-only
    for e in sqlite kuzu ladybug ryugraph; do bun build.ts $e /scratch/real /scratch/db/$e.db --buffer-bytes 3221225472; done
    RUN_FLAGS="--buffer-bytes 3221225472" ./run-all.sh /scratch/db /scratch/db/vps-runs.jsonl sqlite kuzu kuzu:prepared ladybug ladybug:prepared ryugraph
    bun run.ts kuzu /scratch/snap/connectome-kuzu --buffer-bytes 3221225472'
rm -rf ~/scratch-112-bench   # (sudo: container-created files are root-owned)
```

Safety record for this run: the live graph and the live stack were never opened, restarted or recomposed. The scratch copy lived 10:27–11:53 UTC and was deleted afterwards. Synthetic data on the Mac stayed under 2.3 GB and was deleted after the run.

Raw output: `raw/real-vps-*.jsonl` holds every real-data run (n, mean, p50, p95, p99 and max per pattern, plus the errors of the live-file run), the builds, and `raw/format-compat-mac.json` holds the macOS format probe. The Mac synthetic runs survive only as the tables above; their JSON lines were deleted together with the synthetic data.

Files: `engines.ts` (module loader), `backends.ts` (the patterns per engine), `run.ts`, `run-all.sh`, `build.ts`, `gen-synthetic.ts`, `export-real.ts`, `format-compat.ts`, `open-probe.ts`, `make-small-kuzu.ts`, `dump-reload.ts`, `summarize.ts`.
