# Connectome in depth

Connectome is Tulvin's memory engine: a standalone MCP server that stores everything your agents remember as typed, versioned records called **engrams**, and changes them as they are used. This page is the long version of the README's memory section. Source: [`packages/connectome`](../packages/connectome).

The mechanisms below are *modelled on* findings from memory research. They are engineering analogies, not claims that the software reproduces the brain.

## The engram

Richard Semon coined *engram* in 1904 for the physical trace an experience leaves in the brain. Susumu Tonegawa's lab identified engram cells in 2012: specific hippocampal neurons that encode, store and reinstate an experience. In Connectome, an engram is one typed record carrying what an accessible memory needs. Schema: [`packages/connectome/schema/sqlite.sql`](../packages/connectome/schema/sqlite.sql).

| Field group | Fields | Modelled on |
|---|---|---|
| Identity and type | `id`, `type`, `content`, `tags`, `namespace` | — |
| Strength and decay | `activation_strength`, `decay_rate`, `decay_floor`, `retrieval_count` | Hebb 1949; Ebbinghaus 1885; Bahrick 1984 |
| Metamemory | `content_confidence`, `source_confidence`, `feeling_of_knowing_score`, `uncertainty` | Nelson & Narens 1990; Johnson et al. 1993 |
| Provenance | `source_provenance` (kind, ref, time, method), `salience_score`, `emotional_valence` | — |
| Spaced review | `review_state`, `eligibility_trace` | — |
| Structure | `parent_id`, `parent_group_id`, `locus` (2-D map position), bi-temporal validity | O'Keefe & Nadel 1978 |

## Six memory types

| Type | Holds | Modelled on |
|---|---|---|
| **Episodic** | What happened, and when | Tulving 1972 |
| **Episodic groups** | Episodes nested into events, periods, themes and a life story | Conway 2005 |
| **Semantic** | What is true, as subject–predicate–object facts with a validity period | Renoult et al. 2012 |
| **Working** | What matters now; scoped to a session or workspace, then released | Baddeley 1974 |
| **Implicit** | How you like things done: a trigger and an action, promoted from often-used facts | Schneider & Shiffrin 1977 |
| **Prospective** | What to do later, surfaced when its trigger appears | Ellis 1996 |

## A memory's life

| Stage | What happens | Code |
|---|---|---|
| **Encode** | A tool call writes an engram; a near-duplicate is linked to the existing memory as a new version | `storage/index.ts` |
| **Consolidate** | Overnight, related episodes are grouped and distilled into lasting semantic facts | `transitions/consolidation.ts` |
| **Retrieve** | Keyword and vector search are fused, filtered by decay, widened through the graph and reranked. Recall strengthens what was used and slightly weakens close competitors | `retrieval/engine.ts` |
| **Reconsolidate** | A recalled memory can be revised; the revision is a linked child version, never an overwrite | `retrieval/reconsolidation.ts` |
| **Fade or automatize** | Unused memories fade; a fact retrieved five or more times in similar contexts becomes an implicit pattern | `retrieval/decay.ts`, `transitions/automatization.ts` |

## All mechanisms

The README panel shows twelve. Two more run in the engine:

| Mechanism | What it does | Modelled on | Code |
|---|---|---|---|
| Forgetting curves | Unused memories fade at a per-type rate, with a floor for well-learned ones | Ebbinghaus 1885 | `retrieval/decay.ts` |
| Spaced review | SM-2, FSRS or Leitner scheduling; outcomes feed back into strength | Ebbinghaus | `retrieval/spacing.ts` |
| Retrieval-induced forgetting | Recalling one memory slightly weakens close, unrecalled competitors | Anderson, Bjork & Bjork 1994 | `retrieval/forgetting.ts` |
| Pattern separation | Near-duplicates become versions, not competitors | Hippocampal dentate gyrus | `storage/index.ts` |
| Consolidation | Episodes distilled into facts overnight | McClelland, McNaughton & O'Reilly 1995 | `transitions/consolidation.ts` |
| Reconsolidation | Revisions create linked versions | Nader, Schafe & LeDoux 2000 | `retrieval/reconsolidation.ts` |
| Facts with a timeline | Contradicted facts are superseded, and you can ask what was true at a date | Bi-temporal data | `engram/semantic.ts` |
| Hybrid recall | Keyword + vector + graph distance + recency and strength | — | `retrieval/engine.ts` |
| Strengthening with use | Co-recalled memories grow linked (LTP); unhelpful links weaken (LTD) | Hebb 1949; Bliss & Lømo 1973; Ito 1989 | `retrieval/plasticity.ts` |
| Spreading activation and hubs | Recall spreads to neighbours; a daily PageRank pass marks hub memories | Hebb 1949; Lorente de Nó | `integration/cell_assembly.ts` |
| Life-story hierarchy | Episodes nest into events, periods and themes | Conway 2005 | `engram/episodic_group.ts` |
| Habits from repetition | Often-used facts become implicit patterns | Schneider & Shiffrin 1977 | `transitions/automatization.ts` |
| Schemas | A fact can describe another fact, one level deep | Bartlett 1932 | `integration/schema_meta.ts` |
| Communities and a memory map | Louvain clustering groups topics; UMAP places memories on a 2-D map whose proximity can inform recall | O'Keefe & Nadel 1978 | `integration/community_detection.ts`, `cognitive_map/` |
| Eligibility traces | A recalled memory is credited or debited when a later outcome (pass/fail) arrives | Sutton & Barto 1998 | `retrieval/eligibility.ts` |

## Why the names

| Name | In the brain | In Tulvin |
|---|---|---|
| **Connectome** | The full map of a brain's neural connections | The memory engine |
| **Engram** | The physical trace of a memory (Semon 1904) | One stored memory |
| **Soma** | A neuron's cell body | Your identity layer |
| **Cortex** | The outer layer, seat of reasoning | The academic library add-on (Zotero) |
| **Myelin** | The sheath that speeds well-used pathways | The spaced-review bridge to Anki |
| **Hippocampus** | The seahorse-shaped region that encodes new episodes | The logo |

## Storage and resilience

- **SQLite** holds every engram, the keyword index and the vectors (`sqlite-vec`). It is the source of truth.
- **Kùzu** holds the graph of links between memories. Its write-ahead log is checkpointed on a schedule (`connectome_kuzu_checkpoint`), every change to a learned link is also appended to an `engram_events` log in SQLite, and `packages/connectome/scripts/rebuild-graph.ts` can rebuild the graph from SQLite if it is ever lost.
- **Ollama** computes embeddings locally (`bge-m3`) and, by default, runs the consolidation model (`qwen3:8b`).

## Benchmarks

There is no public benchmark yet. A reproducible LongMemEval run, with the harness committed so anyone can repeat it, is planned. The repository has an internal recall evaluation suite (`packages/connectome/eval/`); its results are not comparable to published numbers.
