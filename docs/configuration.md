# Configuration Reference

All settings are read from environment variables. Copy `.env.example` to `.env` and edit. Bun loads `.env` automatically. Docker Compose passes them from `.env` to the container.

## Server

| Variable | Default | Effect |
|---|---|---|
| `CONNECTOME_MCP_HOST` | `127.0.0.1` | Bind address for the token-protected MCP listener. Keep on loopback; expose only via a reverse proxy. |
| `CONNECTOME_MCP_PORT` | `8766` | Port for the token-protected listener. |
| `CONNECTOME_MCP_TOKEN` | *(required)* | Bearer token every MCP client must send. Generate: `openssl rand -hex 32`. The server refuses to start if this is the placeholder value. |
| `CONNECTOME_MCP_AUTH_DISABLED` | `false` | Set to `"true"` to skip auth entirely. For throwaway local experiments only — never expose without auth. |

## Storage

| Variable | Default | Effect |
|---|---|---|
| `CONNECTOME_SQLITE_PATH` | `./data/connectome.db` | SQLite database path. Created on first start. |
| `CONNECTOME_KUZU_PATH` | `./data/connectome-kuzu` | Kùzu graph database directory. Created on first start. |

## Embeddings and LLM

| Variable | Default | Effect |
|---|---|---|
| `CONNECTOME_EMBEDDING_HOST` | `http://localhost:11434` | Ollama URL for bge-m3 embeddings. |
| `CONNECTOME_EMBED_WARMUP` | `on` | Set to `off` to skip loading the embedding model in the background after the listeners start. |
| `CONNECTOME_EMBED_COLD_WAIT_MS` | `2000` | Until the embedding model has answered once, how long a request waits for it. After that, retrieval runs lexical-only (BM25, flagged in the result's `_meta`) and writes are stored with the embedding deferred until the model is ready. `connectome_status` reports the warm-up state. |
| `CONNECTOME_LLM_HOST` | `http://localhost:11434` | Ollama URL for the LLM used in consolidation and extraction. |
| `CONNECTOME_LLM_MODEL` | `qwen3:8b` | Local Ollama model for consolidation and extraction. |
| `CONNECTOME_LLM_PROVIDER` | `ollama` | LLM backend. Set to `claude` to use the Claude API instead. |
| `ANTHROPIC_API_KEY` | *(none)* | Required when `CONNECTOME_LLM_PROVIDER=claude`. Data is sent to Anthropic. |
| `CONNECTOME_EXTRACT_LLM_MODEL` | `claude-sonnet-5-5` | Model for extraction when using the Claude API. Consolidation uses a faster default. |

## Identity (Soma)

| Variable | Default | Effect |
|---|---|---|
| `CONNECTOME_IDENTITY_SOMA_DIR` | *(none)* | Path to a Soma folder (see `templates/soma/`). Served by `load_identity` and `identity://` resources. |
| `CONNECTOME_IDENTITY_PRINCIPAL` | *(none)* | Display name of the principal (the person the agents work for). Used in `load_identity` output. |
| `CONNECTOME_IDENTITY_PERSONA` | *(none)* | Display name of the agent persona. Used in `load_identity` output. |
| `CONNECTOME_IDENTITY_PERSONA_DIR` | *(none)* | Path to a persona definition folder. |
| `CONNECTOME_IDENTITY_HOT_CACHE` | *(none)* | Path to a hot-cache file (last ~500 chars appended to `load_identity` output). |
| `CONNECTOME_IDENTITY_MISTAKES` | *(none)* | Path to a mistakes/lessons file (bounded opening section in `load_identity` output). |
| `CONNECTOME_IDENTITY_FRAMING` | `directive` | How `load_identity` introduces the persona. `directive` = "You are \<persona\>. Adopt its name, voice…" (confirmed working in Claude Desktop). `factual` = labelled-data preamble per Anthropic secure-MCP guidelines. Use `factual` for A/B testing before promoting to default. |

## Markdown folder ingest

| Variable | Default | Effect |
|---|---|---|
| `CONNECTOME_VAULT_WATCH` | `false` | Set to `"true"` to watch `CONNECTOME_VAULT_PATH` and ingest changes live. |
| `CONNECTOME_VAULT_PATH` | *(none)* | Folder of Markdown notes to ingest. Required when `CONNECTOME_VAULT_WATCH=true`. One-shot: `bun run connectome:ingest /path/to/notes`. |
| `CONNECTOME_VAULT_EXCLUDE` | *(none)* | Comma-separated path substrings to skip during ingest (e.g. `/archive/,/drafts/`). |
| `CONNECTOME_CHUNK_ID_PREFIX` | *(none)* | Prefix for deterministic chunk engram ids. Set to match an earlier importer to update instead of duplicate. |

## Retrieval behaviour

| Variable | Default | Effect |
|---|---|---|
| `CONNECTOME_GRAPH_RETRIEVAL` | `off` | Set to `on` to blend graph neighbourhoods into recall (spreading activation, community boost, locus-based spatial factor). The default path is unaffected when off. |
| `CONNECTOME_RERANK` | `off` | Set to `on` to run a cross-encoder reranker after composition. Requires `RERANKER_URL`. |
| `RERANKER_URL` | *(none)* | HTTP endpoint for the cross-encoder reranker: `POST /rerank {query, documents} → {scores}`. |
| `CONNECTOME_ANN` | `off` | Set to `on` to use a usearch HNSW index for vector search. Build the index first with `scripts/build-usearch-index.ts`. |
| `CONNECTOME_AUTO_INVALIDATE` | `on` | Contradicted semantic facts are superseded (not kept side by side) when a new fact with the same subject–predicate is written. Set to `shadow` to log candidates without acting. |
| `CONNECTOME_RECENCY_HALF_LIFE_DAYS` | `7` | Recency decay half-life in days for the retrieval composite score. |

## Scheduled enrichment

| Variable | Default | Effect |
|---|---|---|
| `CONNECTOME_EMBED_SCHEDULE` | `off` | Set to `on` to allow `connectome_batch_embed_recent` (embeds engrams written without embeddings). |
| `CONNECTOME_EXTRACT_SCHEDULE` | `off` | Set to `on` to allow `connectome_extract_recent` and to register the example research extraction schema. |

## OAuth public listener

The public listener is **off by default**. Enable it to reach Connectome from Claude apps, ChatGPT and Gemini.

| Variable | Default | Effect |
|---|---|---|
| `CONNECTOME_OAUTH_ENABLED` | `off` | Set to `on` to start the public OAuth listener. |
| `CONNECTOME_PUBLIC_URL` | *(required when on)* | HTTPS origin clients reach, e.g. `https://box.example.com`. Must be https. |
| `CONNECTOME_PUBLIC_HOST` | `127.0.0.1` | Bind address for the public listener. Put HTTPS in front. |
| `CONNECTOME_PUBLIC_PORT` | `8767` | Port for the public listener. |
| `CONNECTOME_OAUTH_DB` | `./data/oauth.sqlite` | SQLite file for clients, passkeys and tokens. |
| `CONNECTOME_OAUTH_SUBJECTS` | *(required when on)* | Comma-separated `subject-id:group-id[:namespace]` entries for each person allowed to sign in. |
| `CONNECTOME_OAUTH_SCOPES` | `identity:read memory:read memory:write` | Scopes the connector may grant. Add `vault:read findings:read` for vault reads and `vault:write` for vault writes and moves. `admin` is never granted here, even if listed. |
| `CONNECTOME_OAUTH_DCR` | `off` | Set to `on` for Dynamic Client Registration (needed for ChatGPT and Gemini automatic setup). DCR is deprecated in MCP 2026-07-28; prefer CIMD. |
| `CONNECTOME_OAUTH_CIMD` | `on` | Serve Client ID Metadata Documents (the preferred alternative to DCR in 2026-07-28). |
| `CONNECTOME_OAUTH_REDIRECT_HOSTS` | *(any https + loopback)* | Hosts a client may redirect to after sign-in, comma-separated. Set to `claude.ai,claude.com` to restrict. |
| `CONNECTOME_OAUTH_ACCESS_TTL` | `3600` | Access-token lifetime in seconds. |
| `CONNECTOME_OAUTH_REFRESH_TTL` | `2592000` | Refresh-token lifetime in seconds (30 days). |
| `CONNECTOME_OAUTH_RATE_LIMIT` | `120` | MCP requests per client per minute. |
| `CONNECTOME_OAUTH_AUTH_RATE_LIMIT` | `30` | Sign-in, token and registration requests per address per minute. |
| `CONNECTOME_OAUTH_AUDIT_LOG` | *(none)* | JSON-lines audit log path. When not set, events go to the process log. |
| `CONNECTOME_OAUTH_TRUST_PROXY` | `off` | Set to `on` behind a reverse proxy that appends `X-Forwarded-For`. |

## Gateway tools (Phase 5, all off by default)

| Variable | Default | Effect |
|---|---|---|
| `CONNECTOME_GATEWAY_READS` | `off` | Set to `on` to enable vault and findings read tools (phase 5.1). Requires `CONNECTOME_VAULT_ROOT`. |
| `CONNECTOME_VAULT_ROOT` | *(none)* | Vault root path. Required for gateway reads and ops. |
| `CONNECTOME_FINDINGS_DIR` | `$CONNECTOME_VAULT_ROOT/findings` | Findings directory of the autonomous harness. |
| `CONNECTOME_GATEWAY_OPS` | `off` | Set to `on` to enable `vault_write`, `vault_move` (scope `vault:write`) and `ops_run` (scope `admin`, private network only). |
| `CONNECTOME_VAULT_STAGING` | *(none)* | Folder outside the vault. For 30 minutes after a connector session used a proxied tool marked `returnsTaint`, `vault_write` stages there instead of writing: `promoteStaged()` (`mcp/vault-staging.ts`, run it on a schedule) moves new notes into the vault and holds replacements of existing notes for you. Unset: such writes are refused. `vault_move` is refused while tainted either way. |
| `CONNECTOME_VAULT_SNAPSHOTS` | `<vault parent>/.vault-snapshots` | Where `vault_write` keeps the previous version of a file it overwrites. Keep it outside the vault. |
| `CONNECTOME_JOBS_DIR` | *(none)* | Directory where `ops_run` writes job requests for the autonomous harness. Required when ops tools are on. |
| `CONNECTOME_OPS_AUDIT_LOG` | *(none)* | JSON-lines audit log for ops writes. |
| `CONNECTOME_PROXY_CONFIG` | *(none)* | Path to or inline JSON for the upstream proxy config (phase 5.2b): `{"upstreams":[{"name","url","token","allowlist","scope","include","exclude","returnsTaint","annotations","tools":{...}}]}`. Each upstream's tools appear as `<name>__<tool>` and need scope `tools` (add it to `CONNECTOME_OAUTH_SCOPES`) unless the upstream or tool names another. Upstreams in private ranges need their host in `allowlist`; sessions and restarts are handled. |
| `CONNECTOME_PROXY_TIMEOUT_MS` | `120000` | Time limit for one proxied call. |
| `CONNECTOME_HOOK_EXTRAS_TIMEOUT_MS` | `12000` | How long `hook_context` waits for an instance's extra context (`hookExtras`) before answering without it. |
| `CHAT_HOOKS_CONFIG` | unset | JSON file naming the hooks `packages/hooks/chat-parity.ts` runs for Claude app chats (`firstPrompt`, `everyPrompt`, `sessionEndSkip`, `idleMinutes`, `hookTimeoutMs`, `maxChars`). Unset: chat parity off. |
| `CHAT_HOOKS_DIR` | unset | Folder holding those hook files. |
| `CHAT_TRANSCRIPTS_DIR` | unset | Where chat parity keeps each chat's turns, for the session-end hooks. |
| `NOTE_DRAFTS` | on | `off` stops the note-drafts station (`packages/notes`). |
| `CONNECTOME_PROXY_DISCOVERY_ATTEMPTS` / `_RETRY_MS` | 1 / 10000 | Tries to list an upstream's tools at start-up, and the wait between them, for upstreams that start after Connectome. An upstream that never answers is skipped until the next restart. |
| `CONNECTOME_DELEGATE` | `off` | Set to `on` to enable the delegate job-dispatch tools (`delegate_start`, `delegate_status`, `delegate_result`; scope `delegate`). |
| `CONNECTOME_DELEGATE_URL` | *(none)* | Dispatch URL (docker-network only). Required when delegate is enabled. |
| `CONNECTOME_DELEGATE_TOKEN` | *(none)* | Static token for the dispatch URL. |
| `CONNECTOME_DELEGATE_TOOL_PREFIX` | `delegate` | Prefix of the job tools (`<prefix>_start/_status/_result`). |
| `CONNECTOME_DELEGATE_MAX_CONCURRENT` / `_MAX_DAILY` / `_JOB_TIMEOUT_MS` | 2 / 30 / 300000 | Job limits. |
| `CONNECTOME_DELEGATE_DB` | `./data/delegate.db` | SQLite job table. |
| `CONNECTOME_DELEGATE_MAX_CONCURRENT` | `2` | Maximum concurrent delegate jobs. |
| `CONNECTOME_DELEGATE_MAX_DAILY` | `30` | Maximum delegate jobs per day. |
| `CONNECTOME_DELEGATE_JOB_TIMEOUT_MS` | `300000` | Per-job timeout in milliseconds (5 minutes). |

## Self-improvement loops (off by default)

| Variable | Default | Effect |
|---|---|---|
| `TULVIN_LOOPS_DIR` | *(none)* | Turns on skill-use, retrospective and correction capture from the Claude apps (`hook_tool_event`, `hook_context`, `hook_capture`). Same folder as the harness's. Per-file overrides and the jobs: [self-improvement.md](self-improvement.md). |

## Plugins (all off by default)

### Myelin (Anki spaced repetition)

| Variable | Default | Effect |
|---|---|---|
| `MYELIN_ENABLED` | `off` | Set to `on` to add five `myelin_*` tools. Requires Anki desktop with the AnkiConnect add-on. |
| `MYELIN_ANKICONNECT_URL` | `http://localhost:8765` | AnkiConnect endpoint. |
| `MYELIN_DECK_PARENT` | `Connectome` | Parent deck name. Cards go to `<parent>::Notes`, `::Papers`, `::Suggested`. |
| `MYELIN_PAPERS_SOURCE` | `papers` | Source name that routes engrams to the Papers deck. |
| `MYELIN_TOPIC_DECKS` | *(none)* | Comma-separated `tag=DeckName` pairs for topic routing. |
| `MYELIN_SUGGEST_INCLUDE` | *(everywhere)* | Path prefixes or `source:<name>` entries `myelin_suggest` may draw from. |
| `MYELIN_SUGGEST_EXCLUDE` | *(none)* | Paths never suggested from. |
| `MYELIN_ANKIWEB_SYNC` | `off` | Set to `on` to sync Anki with AnkiWeb before and after the nightly pass. |
| `MYELIN_ANKIWEB_SETTLE_MS` | `60000` | Wait after the first sync before reading reviews. |

### Code graph

| Variable | Default | Effect |
|---|---|---|
| `CONNECTOME_CODE_ENABLED` | `off` | Set to `on` to index source repos and add eight `code_*` tools. |
| `CONNECTOME_CODE_REPOS` | *(none)* | Comma-separated `id=path` or `path` entries (id defaults to folder name). |
| `CONNECTOME_CODE_LANGS` | `ts,tsx,js,py,r,qmd,rmd` | File extensions to index. |
| `CONNECTOME_CODE_CROSS_LINK` | `off` | Set to `on` to link symbols to related engrams after each `code_ingest_changed`. |
| `CONNECTOME_CROSSLINK_THROTTLE_MS` | `200` | Pause between cross-link backfill chunks. |

### Cortex (Zotero academic library)

| Variable | Default | Effect |
|---|---|---|
| `CORTEX_ENABLED` | `off` | Set to `on` to add 17 `cortex_*` tools and the `papers` source. |
| `CORTEX_CACHE_DIR` | `./data/cortex` | Parse cache, downloaded PDFs, async-task store. |
| `CORTEX_INGEST` | `off` | Set to `on` to run the Zotero ingest daemon in the server process. Requires either `CORTEX_ZOTERO_DB_PATH` or `CORTEX_ZOTERO_API_KEY`. |
| `CORTEX_ZOTERO_DB_PATH` | *(none)* | Path to a local `zotero.sqlite` file (read-only, offline). |
| `CORTEX_ZOTERO_STORAGE_DIR` | `storage/` next to zotero.sqlite | Zotero attachment storage directory. |
| `CORTEX_ZOTERO_API_KEY` | *(none)* | Zotero Web API key (create at zotero.org/settings/keys). |
| `CORTEX_ZOTERO_LIBRARY_ID` | *(none)* | Numeric Zotero user or group library ID. |
| `CORTEX_ZOTERO_LIBRARY_TYPE` | `users` | `users` for personal library or `groups`. |
| `CORTEX_SIDECAR_PYTHON` | *(none)* | Path to the Python sidecar venv for Docling parsing and reranking. |
| `CORTEX_DOCLING_TIMEOUT_MS` | `600000` | Per-PDF parse timeout. |
| `CORTEX_RERANK_MAX_SEQ_LENGTH` | `512` | Reranker input length in tokens. |
| `CORTEX_POLL_TIMEOUT_MS` | *(none — no cap)* | Hard cap on one Zotero poll cycle. Set to 60000–120000 to prevent runaway polling. |
| `CORTEX_SOURCE_NAME` | `papers` | Source name written on every paper engram. |
| `CORTEX_ID_PREFIX` | `papers` | Prefix for deterministic chunk engram IDs. |
