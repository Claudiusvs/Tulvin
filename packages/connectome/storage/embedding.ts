/**
 * Connectome embedding adapter.
 *
 * Wraps Ollama's bge-m3 embedding model. Returns 1024-dim Float32Array
 * vectors (the bge-m3 native dimension; matches our SQLite + Kuzu schema).
 *
 * Cognitive-science framing: bge-m3 is structurally a *hub* in the
 * Patterson 2007 / Lambon Ralph 2017 hub-and-spoke model — a multimodal
 * embedding space into which all engram content resolves for unified
 * similarity-based retrieval.
 *
 * Configurable via env vars:
 *   CONNECTOME_EMBEDDING_HOST    — Ollama host URL (default: http://localhost:11434)
 *   CONNECTOME_EMBEDDING_MODEL   — Ollama model tag (default: bge-m3)
 *   CONNECTOME_EMBED_TIMEOUT_MS  — per-request embed timeout in ms (default 600000).
 *       On a CPU-only host a single bge-m3 embed can take 4–87s depending on CPU
 *       contention, and a 32-chunk batch can exceed undici's 300s fetch default —
 *       which silently kills a long ingest.
 *       We inject an explicit AbortSignal so the client waits long enough for a
 *       CPU-bound embed instead of dying at the undici default.
 */

import { Ollama } from 'ollama';

export const EMBEDDING_DIM = 1024 as const;

export interface EmbeddingAdapterConfig {
  host?: string;
  model?: string;
}

/**
 * Adapter contract — narrow surface so failure-injection tests can swap
 * a mock implementation.
 */
export interface EmbeddingAdapter {
  embed(text: string): Promise<Float32Array>;
  embedBatch(texts: string[]): Promise<Float32Array[]>;
  readonly dimension: number;
  readonly model: string;
}

export class OllamaEmbeddingAdapter implements EmbeddingAdapter {
  readonly dimension = EMBEDDING_DIM;
  readonly model: string;
  private client: Ollama;

  constructor(config: EmbeddingAdapterConfig = {}) {
    const host = config.host ?? process.env.CONNECTOME_EMBEDDING_HOST ?? 'http://localhost:11434';
    this.model = config.model ?? process.env.CONNECTOME_EMBEDDING_MODEL ?? 'bge-m3';
    // Inject a fetch with an explicit per-request timeout. ollama-js otherwise
    // relies on undici's default fetch timeout (~300s headers), which is too
    // short for a CPU-only batch embed and silently killed the vault soak.
    // CONNECTOME_EMBED_TIMEOUT_MS (default 10min) is generous enough for the
    // worst-case contended single embed (~87s observed) while still bounding a
    // genuinely wedged Ollama.
    const timeoutMs = Number(process.env.CONNECTOME_EMBED_TIMEOUT_MS ?? '600000');
    const timedFetch = (
      input: Parameters<typeof fetch>[0],
      init?: Parameters<typeof fetch>[1],
    ): Promise<Response> =>
      fetch(input, { ...(init ?? {}), signal: AbortSignal.timeout(timeoutMs) });
    // Bun's `typeof fetch` also carries a `preconnect` member, which ollama never calls.
    this.client = new Ollama({ host, fetch: timedFetch as unknown as typeof fetch });
  }

  async embed(text: string): Promise<Float32Array> {
    const result = await this.client.embed({ model: this.model, input: text });
    const vec = result.embeddings?.[0];
    if (!vec || vec.length !== EMBEDDING_DIM) {
      throw new Error(`Embedding adapter: expected ${EMBEDDING_DIM}-dim vector from ${this.model}, got ${vec?.length ?? 0}`);
    }
    return Float32Array.from(vec);
  }

  async embedBatch(texts: string[]): Promise<Float32Array[]> {
    if (texts.length === 0) return [];
    const result = await this.client.embed({ model: this.model, input: texts });
    if (!result.embeddings || result.embeddings.length !== texts.length) {
      throw new Error(`Embedding adapter: expected ${texts.length} vectors, got ${result.embeddings?.length ?? 0}`);
    }
    return result.embeddings.map((v) => Float32Array.from(v));
  }
}

// ─── Similarity helpers ────────────────────────────────────────────────────

/**
 * Cosine similarity between two same-dimension vectors.
 * Returns a value in [-1, 1]; 1 = identical direction.
 *
 * Used by the pattern-separation guard (>0.95 cosine → link as iteration
 * rather than create a duplicate). Hippocampal-DG-inspired pattern
 * separation (Yassa & Stark 2011 TICS 15).
 */
export function cosineSimilarity(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (a.length !== b.length) {
    throw new Error(`cosineSimilarity: dimension mismatch (${a.length} vs ${b.length})`);
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/**
 * Convert a Float32Array embedding to the bytes representation that
 * sqlite-vec's vec0 virtual table expects (little-endian f32 buffer).
 */
export function embeddingToBytes(embedding: Float32Array): Uint8Array {
  return new Uint8Array(embedding.buffer, embedding.byteOffset, embedding.byteLength);
}

/**
 * Convert a stored bytes representation back to a Float32Array.
 */
export function bytesToEmbedding(bytes: Uint8Array): Float32Array {
  if (bytes.byteLength !== EMBEDDING_DIM * 4) {
    throw new Error(`bytesToEmbedding: expected ${EMBEDDING_DIM * 4} bytes, got ${bytes.byteLength}`);
  }
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  return new Float32Array(buf);
}
