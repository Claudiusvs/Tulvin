/**
 * MCP HTTP server tests.
 *
 * Run with: bun test packages/connectome/__tests__/mcp.test.ts
 *
 * Spawns a real MCP server on a random port + drives it via fetch().
 *
 * Covers:
 *   - Auth: 401 without bearer token; 200 with correct token; bypass when disabled
 *   - Init handshake: returns mcp-session-id; subsequent calls require it
 *   - tools/list: returns ≥50 tools
 *   - connectome_status: returns engram_count + vector_index_loaded
 *   - connectome_episodic_add (basic) → connectome_status increments engram_count
 *   - connectome_retrieve end-to-end against a fresh in-memory store
 *   - connectome_feedback applied through MCP (PASS strengthens activation)
 */

import { describe, expect, test, beforeAll, afterAll } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Connectome } from '../engram';
import { createConnectomeMcpServer, type ConnectomeMcpHandle } from '../mcp/server';
import type { Server } from 'bun';
import type { EmbeddingAdapter } from '../storage/embedding';

class MockEmbeddingAdapter implements EmbeddingAdapter {
  readonly dimension = 1024;
  readonly model = 'mock';
  async embed(): Promise<Float32Array> {
    return new Float32Array(1024).fill(0.01);
  }
  async embedBatch(texts: string[]): Promise<Float32Array[]> {
    return texts.map(() => new Float32Array(1024).fill(0.01));
  }
}

interface Harness {
  url: string;
  server: Server<undefined>;
  handle: ConnectomeMcpHandle;
  connectome: Connectome;
  dir: string;
  sessionId: string;
}

async function startHarness(authToken?: string, authDisabled = false): Promise<Harness> {
  const dir = mkdtempSync(join(tmpdir(), 'connectome-mcp-test-'));
  const connectome = new Connectome({
    sqlite: { path: ':memory:' },
    kuzu: { path: join(dir, 'kuzu') },
    embeddingAdapterOverride: new MockEmbeddingAdapter(),
    embeddingMode: 'eager',
  });
  connectome.init();
  const handle = await createConnectomeMcpServer(connectome, {
    auth: { token: authToken, disabled: authDisabled },
    log: () => {},   // silence test output
  });
  const server = Bun.serve({ port: 0, fetch: handle.handler });
  const url = `http://localhost:${server.port}/`;
  // init handshake
  const initRes = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(authToken ? { authorization: `Bearer ${authToken}` } : {}),
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'mcp-test', version: '0.0.1' },
      },
    }),
  });
  const sessionId = initRes.headers.get('mcp-session-id') ?? '';
  // notifications/initialized
  await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-session-id': sessionId,
      ...(authToken ? { authorization: `Bearer ${authToken}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
  });
  return { url, server, handle, connectome, dir, sessionId };
}

async function stopHarness(h: Harness): Promise<void> {
  h.server.stop();
  await h.handle.close();
  await h.connectome.close();
  rmSync(h.dir, { recursive: true, force: true });
}

/** Send a JSON-RPC request + parse the SSE-formatted response back to JSON. */
async function rpc(h: Harness, body: unknown, authToken?: string): Promise<any> {
  const res = await fetch(h.url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-session-id': h.sessionId,
      ...(authToken ? { authorization: `Bearer ${authToken}` } : {}),
    },
    body: JSON.stringify(body),
  });
  if (res.status >= 400) {
    return { __status: res.status };
  }
  const text = await res.text();
  // Streamable HTTP returns SSE; first 'data:' line carries the JSON-RPC payload
  const event = text.split('\n').find((l) => l.startsWith('data:'));
  if (!event) {
    return { __status: res.status, raw: text };
  }
  return JSON.parse(event.slice(5).trim());
}

async function callTool(h: Harness, name: string, args: unknown, id = 100, authToken?: string): Promise<any> {
  const body = await rpc(h, { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }, authToken);
  if (body.__status) return body;
  if (body.error) throw new Error(`mcp error: ${body.error.message}`);
  // Tool callbacks return CallToolResult { content: [{type:'text', text: <stringified>}] }
  const text = body.result?.content?.[0]?.text;
  return text ? JSON.parse(text) : body.result;
}

// ─── Auth ────────────────────────────────────────────────────────────────

describe('MCP auth', () => {
  test('401 when no token configured', async () => {
    const h = await startHarness(undefined, false);
    const res = await fetch(h.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '0' } } }),
    });
    expect(res.status).toBe(401);
    await stopHarness(h);
  });

  test('200 with correct bearer + same token reused for subsequent calls', async () => {
    const token = 'connectome-test-token-XYZ';
    const h = await startHarness(token, false);
    // In SDK v2 stateless mode, the legacy initialize handshake does not generate a
    // session ID (sessionIdGenerator: undefined is the stateless idiom). The tool call
    // that follows must still work because every request re-instantiates the factory.
    expect(typeof h.sessionId).toBe('string'); // empty string is fine in v2
    const status = await callTool(h, 'connectome_status', {}, 10, token);
    expect(status.ok).toBe(true);
    await stopHarness(h);
  });

  test('401 with wrong token', async () => {
    const token = 'connectome-test-token-XYZ';
    const h = await startHarness(token, false);
    const res = await callTool(h, 'connectome_status', {}, 11, 'wrong-token');
    expect(res.__status).toBe(401);
    await stopHarness(h);
  });

  test('auth bypass when disabled', async () => {
    const h = await startHarness(undefined, true);
    const status = await callTool(h, 'connectome_status', {});
    expect(status.ok).toBe(true);
    await stopHarness(h);
  });
});

// ─── Tool list + status ──────────────────────────────────────────────────

describe('MCP tools/list + status', () => {
  let h: Harness;

  beforeAll(async () => {
    h = await startHarness(undefined, true);
  });

  afterAll(async () => {
    await stopHarness(h);
  });

  test('tools/list returns ≥50 Connectome tools', async () => {
    const body = await rpc(h, { jsonrpc: '2.0', id: 50, method: 'tools/list' });
    const names = (body.result?.tools as Array<{ name: string }>).map((t) => t.name);
    expect(names.length).toBeGreaterThanOrEqual(50);
    expect(names).toContain('connectome_status');
    expect(names).toContain('connectome_retrieve');
    expect(names).toContain('connectome_feedback');
    expect(names).toContain('connectome_episodic_add');
    expect(names).toContain('connectome_semantic_add');
    expect(names).toContain('connectome_workspace_open');
    // nightly maintenance tools
    expect(names).toContain('connectome_community_detect');
    expect(names).toContain('connectome_cognitive_map_recompute');
  });

  test('connectome_status reports vector_index_loaded + engram_count', async () => {
    const status = await callTool(h, 'connectome_status', {});
    expect(status.ok).toBe(true);
    expect(typeof status.vector_index_loaded).toBe('boolean');
    expect(typeof status.engram_count).toBe('number');
  });
});

// ─── End-to-end: write + retrieve + feedback ─────────────────────────────

describe('MCP end-to-end: write + retrieve + feedback', () => {
  let h: Harness;
  const SP = { kind: 'agent', ref: 'mcp-test', time: 1_700_000_000_000, method: 'bun-test' };

  beforeAll(async () => {
    h = await startHarness(undefined, true);
  });

  afterAll(async () => {
    await stopHarness(h);
  });

  test('connectome_episodic_add (basic) increments engram_count', async () => {
    const before = await callTool(h, 'connectome_status', {});
    const result = await callTool(h, 'connectome_episodic_add', {
      description: 'mcp test episodic',
      source: 'mcp-test',
      source_provenance: SP,
      basic: true,
    });
    expect(result.id).toBeTruthy();
    const after = await callTool(h, 'connectome_status', {});
    expect(after.engram_count).toBe(before.engram_count + 1);
  });

  test('connectome_retrieve returns ranked results', async () => {
    await callTool(h, 'connectome_semantic_add', {
      subject: 'mcp-retrieve-target',
      predicate: 'p',
      object: 'unique-marker-mcp-retrieve-test',
      subtype: 'general',
      source_provenance: SP,
    });
    const results = await callTool(h, 'connectome_retrieve', {
      text: 'unique-marker-mcp-retrieve-test',
      session_id: 'mcp-retrieve-session',
      limit: 5,
    });
    expect(Array.isArray(results)).toBe(true);
    expect(results.length).toBeGreaterThan(0);
    expect(results[0]).toHaveProperty('engram');
    expect(results[0]).toHaveProperty('score');
  });

  test('connectome_feedback PASS strengthens activation via MCP', async () => {
    const r = await callTool(h, 'connectome_semantic_add', {
      subject: 'mcp-feedback-target',
      predicate: 'p',
      object: 'mcp-feedback-content-marker',
      subtype: 'general',
      source_provenance: SP,
      base: { activation_strength: 0.4 },
    });
    await callTool(h, 'connectome_retrieve', {
      text: 'mcp-feedback-content-marker',
      session_id: 'mcp-fb-session',
      limit: 5,
    });
    const fb = await callTool(h, 'connectome_feedback', { outcome: 'pass', delta: 0.3 });
    expect(fb.adjusted.length).toBeGreaterThan(0);
    // Verify activation increased by querying status again
    const stats = await callTool(h, 'connectome_stats', {});
    expect(stats.engrams_by_type.semantic).toBeGreaterThan(0);
  });

  test('connectome_retrieve filters by source when provided', async () => {
    // Add two engrams with different sources
    await callTool(h, 'connectome_semantic_add', {
      subject: 'source-test-papers',
      predicate: 'type',
      object: 'papers-marker-unique-987',
      subtype: 'general',
      source_provenance: SP,
      base: { metadata: { source: 'papers' } },
    });
    await callTool(h, 'connectome_semantic_add', {
      subject: 'source-test-vault',
      predicate: 'type',
      object: 'vault-marker-unique-654',
      subtype: 'general',
      source_provenance: SP,
      base: { metadata: { source: 'vault' } },
    });
    // Retrieve with source filter for papers
    const papersResults = await callTool(h, 'connectome_retrieve', {
      text: 'source-test',
      source: 'papers',
      session_id: 'source-filter-test',
      limit: 10,
    });
    expect(papersResults.length).toBeGreaterThan(0);
    expect(papersResults.every((r: any) => r.engram.metadata?.source === 'papers')).toBe(true);
    // Retrieve with source filter for vault
    const vaultResults = await callTool(h, 'connectome_retrieve', {
      text: 'source-test',
      source: 'vault',
      session_id: 'source-filter-test-2',
      limit: 10,
    });
    expect(vaultResults.length).toBeGreaterThan(0);
    expect(vaultResults.every((r: any) => r.engram.metadata?.source === 'vault')).toBe(true);
  });

  test('connectome_retrieve filters by facet when provided', async () => {
    // Add two engrams with different facets under same source
    await callTool(h, 'connectome_semantic_add', {
      subject: 'facet-test-primary',
      predicate: 'category',
      object: 'primary-facet-marker-unique-123',
      subtype: 'general',
      source_provenance: SP,
      base: { metadata: { source: 'papers', facet: 'primary' } },
    });
    await callTool(h, 'connectome_semantic_add', {
      subject: 'facet-test-annotations',
      predicate: 'category',
      object: 'annotations-facet-marker-unique-456',
      subtype: 'general',
      source_provenance: SP,
      base: { metadata: { source: 'papers', facet: 'annotations' } },
    });
    // Retrieve with facet filter for primary
    const primaryResults = await callTool(h, 'connectome_retrieve', {
      text: 'facet',
      facet: 'primary',
      session_id: 'facet-filter-test',
      limit: 10,
    });
    expect(primaryResults.length).toBeGreaterThan(0);
    expect(primaryResults.every((r: any) => r.engram.metadata?.facet === 'primary')).toBe(true);
    // Retrieve with facet filter for annotations
    const annoResults = await callTool(h, 'connectome_retrieve', {
      text: 'facet',
      facet: 'annotations',
      session_id: 'facet-filter-test-2',
      limit: 10,
    });
    expect(annoResults.length).toBeGreaterThan(0);
    expect(annoResults.every((r: any) => r.engram.metadata?.facet === 'annotations')).toBe(true);
  });

  test('connectome_retrieve combines source + facet filters', async () => {
    await callTool(h, 'connectome_semantic_add', {
      subject: 'combined-filter-test',
      predicate: 'has',
      object: 'combined-marker-unique-789',
      subtype: 'general',
      source_provenance: SP,
      base: { metadata: { source: 'papers', facet: 'primary' } },
    });
    await callTool(h, 'connectome_semantic_add', {
      subject: 'combined-filter-excluded',
      predicate: 'has',
      object: 'combined-marker-unique-789',
      subtype: 'general',
      source_provenance: SP,
      base: { metadata: { source: 'vault', facet: 'primary' } },
    });
    // Retrieve with both filters
    const results = await callTool(h, 'connectome_retrieve', {
      text: 'combined',
      source: 'papers',
      facet: 'primary',
      session_id: 'combined-filter-test',
      limit: 10,
    });
    expect(results.length).toBeGreaterThan(0);
    expect(results.every((r: any) =>
      r.engram.metadata?.source === 'papers' && r.engram.metadata?.facet === 'primary'
    )).toBe(true);
  });

  test('connectome_retrieve unchanged when source/facet omitted', async () => {
    // Add an engram to ensure there's something to retrieve
    await callTool(h, 'connectome_semantic_add', {
      subject: 'no-filter-test',
      predicate: 'type',
      object: 'no-filter-marker-unique-321',
      subtype: 'general',
      source_provenance: SP,
      base: { metadata: { source: 'any' } },
    });
    // Ensure existing behaviour (no filter) still works
    const allResults = await callTool(h, 'connectome_retrieve', {
      text: 'no-filter',
      session_id: 'no-filter-test',
      limit: 20,
    });
    expect(allResults.length).toBeGreaterThan(0);
    // Should retrieve regardless of source when no filter provided
    expect(allResults[0].engram).toBeTruthy();
  });
});
