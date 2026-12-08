/**
 * Pluggable LLM-summarizer interface.
 *
 * Used by Consolidation (Episodic → Semantic) + Surfacing (Implicit →
 * Episodic) when a free-text distillation step is needed. Default
 * implementation calls Ollama with a small local model; tests use a
 * deterministic mock.
 *
 * Provider switch (CONNECTOME_LLM_PROVIDER):
 *   claude  — Route generative enrichment to the Claude API (ANTHROPIC_API_KEY).
 *             Consolidation uses claude-haiku-5-5 (fast + cheap); extraction
 *             uses claude-sonnet-5-5 (quality-critical).
 *             Overridable per-pass:
 *               CONNECTOME_LLM_MODEL         — consolidation summarizer model
 *               CONNECTOME_EXTRACT_LLM_MODEL — extraction model
 *   ollama  — (default) Local Ollama server with qwen3:8b.
 *
 * Ollama env:
 *   CONNECTOME_LLM_HOST   — Ollama host
 *                           (default: http://ollama:11434 inside Docker;
 *                            http://localhost:11434 outside)
 *   CONNECTOME_LLM_MODEL  — Ollama model tag (default: qwen3:8b)
 *
 * qwen3 ships with thinking mode enabled by default. On CPU this produces a
 * large <think>…</think> block that (a) is slow, (b) can cause timeouts, and
 * (c) ends up in `result.thinking` rather than `result.response`, so the
 * response field can be empty or very short. We pass `think: false` in every
 * generate call to disable it, and additionally strip any residual
 * <think>…</think> markup from the response before returning.
 */

import { Ollama } from 'ollama';
import Anthropic from '@anthropic-ai/sdk';

/** Minimal summarizer surface. */
export interface LlmSummarizer {
  summarize(prompt: string, options?: { maxTokens?: number }): Promise<string>;
  readonly model: string;
}

export interface OllamaSummarizerConfig {
  host?: string;
  model?: string;
}

/**
 * Detect whether we are running inside a Docker container.
 * Heuristic: the file /.dockerenv exists (set by the Docker runtime).
 * Falls back gracefully — any I/O error means "not in Docker".
 */
function isInsideDocker(): boolean {
  try {
    // Node/Bun both expose `existsSync` via fs
    const { existsSync } = require('node:fs') as { existsSync: (p: string) => boolean };
    return existsSync('/.dockerenv');
  } catch {
    return false;
  }
}

/** Default Ollama host: service-name inside Docker, localhost otherwise. */
function defaultLlmHost(): string {
  return isInsideDocker() ? 'http://ollama:11434' : 'http://localhost:11434';
}

/**
 * Strip qwen3-style thinking blocks from an LLM response.
 *
 * When `think:false` is passed but the model was loaded with thinking
 * enabled, some versions still emit a <think>…</think> prefix block.
 * Remove it so the caller always receives clean JSON / prose.
 */
export function stripThinkingBlock(text: string): string {
  // Remove <think>…</think> (greedy across newlines, possibly multiple blocks)
  return text.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
}

export class OllamaSummarizer implements LlmSummarizer {
  readonly model: string;
  private client: Ollama;

  constructor(config: OllamaSummarizerConfig = {}) {
    const host = config.host ?? process.env.CONNECTOME_LLM_HOST ?? defaultLlmHost();
    this.model = config.model ?? process.env.CONNECTOME_LLM_MODEL ?? 'qwen3:8b';
    this.client = new Ollama({ host });
  }

  async summarize(prompt: string, options: { maxTokens?: number } = {}): Promise<string> {
    const result = await this.client.generate({
      model: this.model,
      prompt,
      stream: false,
      // think:false disables qwen3's extended thinking mode, which on CPU can
      // produce large hidden-state blocks, slow responses (60 s+), and an
      // empty `response` field while filling `thinking` instead.
      think: false,
      options: {
        num_predict: options.maxTokens ?? 256,
        temperature: 0.3,
      },
    });
    // Strip any residual <think>…</think> markup before returning.
    // A non-streaming generate response always carries `response`.
    return stripThinkingBlock(result.response!);
  }
}

/**
 * Deterministic mock summarizer. Tests use this so consolidation runs
 * without an external LLM dependency. The output is a stable function
 * of the prompt's first 64 characters.
 */
export class MockSummarizer implements LlmSummarizer {
  readonly model = 'mock';
  callCount = 0;

  async summarize(prompt: string): Promise<string> {
    this.callCount += 1;
    const seed = prompt.slice(0, 64);
    return `[mock summary for: "${seed.replace(/\s+/g, ' ').trim().slice(0, 48)}"]`;
  }
}

// ─── Claude summarizer (Claude API) ──────────────────────────────────────────

/** Per-call timeout for Claude API requests (ms). Claude is ~1-3s; 30s is generous. */
const CLAUDE_TIMEOUT_MS = 30_000;

// One client per process, shared across all ClaudeSummarizer instances.
let _cachedClient: Anthropic | null = null;

function getClaudeClient(): Anthropic {
  if (_cachedClient) return _cachedClient;
  if (!process.env['ANTHROPIC_API_KEY']?.trim()) {
    throw new Error(
      'CONNECTOME_LLM_PROVIDER=claude needs ANTHROPIC_API_KEY. Create a key at https://console.anthropic.com',
    );
  }
  _cachedClient = new Anthropic(); // reads ANTHROPIC_API_KEY
  return _cachedClient;
}

export interface ClaudeSummarizerConfig {
  /** Claude model ID. Defaults to CONNECTOME_LLM_MODEL or 'claude-haiku-5-5'. */
  model?: string;
  /**
   * Per-call timeout in milliseconds (default 30 000).
   * Claude is ~1-3 s; 30 s is generous and avoids the qwen3 CPU timeout issue.
   */
  timeoutMs?: number;
}

/**
 * LLM summarizer backed by the Claude API.
 *
 * Single-turn, stateless — suitable for both the consolidation summarizer
 * (Haiku by default) and the extraction LLM (Sonnet by default).
 * Claude returns clean output with no <think> blocks; stripThinkingBlock
 * is NOT applied (no qwen3-style noise). JSON-out callers (parseTriple /
 * parseExtractionResponse) are tolerant of any preamble anyway.
 *
 * Auth: ANTHROPIC_API_KEY.
 */
export class ClaudeSummarizer implements LlmSummarizer {
  readonly model: string;
  private readonly timeoutMs: number;

  constructor(config: ClaudeSummarizerConfig = {}) {
    this.model =
      config.model ??
      process.env['CONNECTOME_LLM_MODEL'] ??
      'claude-haiku-5-5';
    this.timeoutMs = config.timeoutMs ?? CLAUDE_TIMEOUT_MS;
  }

  async summarize(prompt: string, options: { maxTokens?: number } = {}): Promise<string> {
    const maxTokens = options.maxTokens ?? 512;

    const client = getClaudeClient();
    const abortCtrl = new AbortController();
    const timer = setTimeout(() => abortCtrl.abort(), this.timeoutMs);
    try {
      const response = await client.messages.create(
        {
          model: this.model,
          max_tokens: maxTokens,
          messages: [{ role: 'user', content: prompt }],
        },
        { signal: abortCtrl.signal },
      );
      return response.content
        .filter((b) => b.type === 'text')
        .map((b) => (b as { type: 'text'; text: string }).text)
        .join('');
    } finally {
      clearTimeout(timer);
    }
  }
}

// ─── Provider factory ─────────────────────────────────────────────────────────

/**
 * Create an LLM summarizer based on the CONNECTOME_LLM_PROVIDER env var.
 *
 * CONNECTOME_LLM_PROVIDER=claude  → ClaudeSummarizer
 *   Model:  CONNECTOME_LLM_MODEL (default: 'claude-haiku-5-5')
 *
 * CONNECTOME_LLM_PROVIDER=ollama  → OllamaSummarizer (default)
 *   Model:  CONNECTOME_LLM_MODEL (default: 'qwen3:8b')
 *   Host:   CONNECTOME_LLM_HOST  (default: Docker/localhost auto-detect)
 *
 * When the env var is absent it defaults to 'ollama'.
 *
 * Extraction LLM uses the same provider but a separate model env var:
 *   CONNECTOME_EXTRACT_LLM_MODEL (default for claude: 'claude-sonnet-5-5').
 * Pass useExtractModel=true to pick up that override.
 */
/** Builds a summarizer for a provider registered by the host application. */
export type LlmProviderFactory = (opts: { useExtractModel?: boolean }) => LlmSummarizer;

const registeredProviders = new Map<string, LlmProviderFactory>();

/**
 * Register an extra LLM provider under a name, then select it with
 * CONNECTOME_LLM_PROVIDER=<name>. This lets an application route enrichment to
 * a model or account of its own without changing this package. Registered
 * names take precedence over the built-in 'claude' and 'ollama'.
 */
export function registerLlmProvider(name: string, factory: LlmProviderFactory): void {
  registeredProviders.set(name.toLowerCase(), factory);
}

/** Remove a registered provider (used by tests). */
export function unregisterLlmProvider(name: string): void {
  registeredProviders.delete(name.toLowerCase());
}

export function createLlmSummarizer(opts: { useExtractModel?: boolean } = {}): LlmSummarizer {
  const provider = (process.env['CONNECTOME_LLM_PROVIDER'] ?? 'ollama').toLowerCase();

  const registered = registeredProviders.get(provider);
  if (registered) return registered(opts);

  if (provider === 'claude') {
    // Extraction gets sonnet (quality-critical); consolidation gets haiku (fast/cheap).
    const defaultModel = opts.useExtractModel ? 'claude-sonnet-5-5' : 'claude-haiku-5-5';
    const modelEnv = opts.useExtractModel
      ? (process.env['CONNECTOME_EXTRACT_LLM_MODEL'] ?? process.env['CONNECTOME_LLM_MODEL'])
      : process.env['CONNECTOME_LLM_MODEL'];
    return new ClaudeSummarizer({ model: modelEnv ?? defaultModel });
  }

  // Ollama (default) — model may be overridden via CONNECTOME_LLM_MODEL.
  return new OllamaSummarizer();
}
