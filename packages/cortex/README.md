# Cortex

Cortex connects a [Zotero](https://www.zotero.org) library to Connectome. It
parses each paper's PDF into chunks, writes them as Semantic engrams under the
`papers` source, and adds 17 `cortex_*` MCP tools for working with them. Papers
then sit in the same store as everything else, so a normal recall can find
them, and the Cortex tools can search them on their own.

Cortex is a Connectome plugin (see `packages/connectome/plugin`). It is off by
default.

## Tools

| Tool | What it does |
|---|---|
| `cortex_search` | Search the papers; optional `collection` limits results to one Zotero collection. Reranked by a cross-encoder when the sidecar is installed. |
| `cortex_summarize` | Summarize one paper (brief, standard or full) with the configured LLM. |
| `cortex_explore_graph` | Papers related to a seed paper, by spreading activation over the graph. |
| `cortex_export` | A paper as Markdown (full text) or BibTeX. |
| `cortex_manage_database` | Store status. |
| `cortex_manage_collections`, `cortex_manage_tags`, `cortex_manage_notes` | List or add Zotero collections, tags and notes (Web API). |

Search, summarize and explore-graph each also have `_async_start`,
`_async_status` and `_async_results` variants. Use them when a call may take a
while (a large library, or reranking on CPU): start returns a task id at once,
and status reports progress and elapsed time.

## Turning it on

In `.env`:

```bash
CORTEX_ENABLED=on
```

That registers the `papers` source and the tools. To fill the store, also run
the ingest daemon inside the server process:

```bash
CORTEX_INGEST=on
# either a local Zotero database (read-only, works offline, no API key) ...
CORTEX_ZOTERO_DB_PATH=/path/to/Zotero/zotero.sqlite
# ... or the Zotero Web API (suits a server without Zotero installed)
CORTEX_ZOTERO_API_KEY=...
CORTEX_ZOTERO_LIBRARY_ID=...          # numeric user or group id
CORTEX_ZOTERO_LIBRARY_TYPE=users      # or groups
```

With a local database the daemon watches `zotero.sqlite` and also polls it.
With the Web API it polls, and downloads each new PDF into
`CORTEX_CACHE_DIR/pdfs`. The Web API settings are also what the
`cortex_manage_*` tools and collection-scoped search use. Every variable is
listed in `.env.example`.

## The Python sidecars (optional)

PDF parsing uses [Docling](https://github.com/docling-project/docling), which
only exists in Python, so Cortex runs it in a long-lived sidecar process. The
same environment serves the optional `bge-reranker-v2-m3` cross-encoder for
`cortex_search`. You need them only for ingest and for reranking; the tools
work on already-ingested papers without them.

```bash
python3 -m venv packages/cortex/sidecar/.venv
packages/cortex/sidecar/.venv/bin/pip install -r packages/cortex/sidecar/requirements.txt
```

This installs PyTorch and downloads models on first use, several gigabytes in
all. Cortex looks for `packages/cortex/sidecar/.venv/bin/python`; point
`CORTEX_SIDECAR_PYTHON` at another interpreter if Docling lives elsewhere. If
no interpreter is found, search runs without reranking. The Docker image does
not include Python.

## Layout

| Path | What |
|---|---|
| `index.ts` | The plugin (`createCortexPlugin`) and the package exports |
| `config.ts` | Reads the `CORTEX_*` environment variables |
| `cortex-daemon.ts` | Builds the ingest daemon from configuration |
| `daemon/` | Queue, file watcher, poller, orchestrator, manager, the two Zotero readers |
| `clients/zotero-web-client.ts` | Zotero Web API client (rate-limit aware) |
| `parse-cache.ts`, `pdf-cache.ts` | Parsed-PDF cache and downloaded-PDF cache |
| `docling-bridge.ts`, `sidecar/` | The Python sidecars and their bridges |
| `tools/` | The `cortex_*` tools, the async-task store, the reranker bridge |

Tests live in `__tests__/` and run with the rest of the suite (`bun run test`).
They use fakes for Zotero, the Web API and the parser, so they need no network,
no Zotero and no Python.
