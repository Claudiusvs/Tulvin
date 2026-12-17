/**
 * Over the public listener, admin tools that change state (decay, purge, raw
 * memory writes, quarantine promote/reject) run only after the person confirms
 * through MCP elicitation, and fail closed when the client cannot ask.
 */
import { describe, expect, test } from 'bun:test';
import { confirmingServer, needsPublicConfirmation } from '../mcp/server';

describe('needsPublicConfirmation()', () => {
  test('state-changing admin tools need confirmation', () => {
    for (const t of ['connectome_decay', 'connectome_purge_extraction_run', 'connectome_semantic_add', 'connectome_update', 'connectome_quarantine_reject']) {
      expect(needsPublicConfirmation(t)).toBe(true);
    }
  });
  test('delegate_start hands work to the agent harness, so it asks too', () => {
    expect(needsPublicConfirmation('delegate_start')).toBe(true);
    expect(needsPublicConfirmation('delegate_status')).toBe(false);
  });
  test('with a custom delegate prefix (alfred_*), only _start asks', () => {
    const prev = process.env.CONNECTOME_DELEGATE_TOOL_PREFIX;
    process.env.CONNECTOME_DELEGATE_TOOL_PREFIX = 'alfred';
    try {
      expect(needsPublicConfirmation('alfred_start')).toBe(true);
      expect(needsPublicConfirmation('alfred_status')).toBe(false);
      expect(needsPublicConfirmation('alfred_result')).toBe(false);
    } finally {
      if (prev === undefined) delete process.env.CONNECTOME_DELEGATE_TOOL_PREFIX; else process.env.CONNECTOME_DELEGATE_TOOL_PREFIX = prev;
    }
  });
  test('tools that confirm themselves, read-only admin tools and non-admin tools do not', () => {
    for (const t of ['vault_write', 'vault_move', 'ops_run', 'connectome_quarantine_list', 'remember', 'connectome_retrieve', 'vault_read']) {
      expect(needsPublicConfirmation(t)).toBe(false);
    }
  });
  test('an unknown tool counts as admin and changing state, so it asks', () => {
    expect(needsPublicConfirmation('some_new_tool')).toBe(true);
  });
});

function fakeServer() {
  const handlers = new Map<string, (...a: any[]) => any>();
  const server = { registerTool: (name: string, _cfg: unknown, h: (...a: any[]) => any) => { handlers.set(name, h); return {}; } } as any;
  return { server, handlers };
}

const yesFor = (first: any) => ({ mcpReq: { inputResponses: { tulvin_confirm: { action: 'accept', content: { confirmed: true } } }, requestState: () => first.requestState } });
const noFor = (first: any) => ({ mcpReq: { inputResponses: { tulvin_confirm: { action: 'accept', content: { confirmed: false } } }, requestState: () => first.requestState } });

describe('confirmingServer()', () => {
  test('asks first, then runs a wrapped tool only after a yes', async () => {
    const { server, handlers } = fakeServer();
    let ran = 0;
    confirmingServer(server, (n) => n === 'connectome_decay').registerTool('connectome_decay', {}, async () => { ran++; return { content: [] }; });
    const h = handlers.get('connectome_decay')!;
    const first = await h({}, {});
    expect(first.resultType).toBe('input_required');
    expect(ran).toBe(0);
    const refused = await h({}, noFor(first));
    expect(refused.isError).toBe(true);
    expect(ran).toBe(0);
    await h({}, yesFor(first));
    expect(ran).toBe(1);
  });
  test('a yes for one set of arguments does not run another', async () => {
    const { server, handlers } = fakeServer();
    let ran = 0;
    confirmingServer(server, () => true).registerTool('connectome_purge_extraction_run', {}, async () => { ran++; return { content: [] }; });
    const h = handlers.get('connectome_purge_extraction_run')!;
    const first = await h({ run_id: 'a' }, {});
    const res = await h({ run_id: 'b' }, yesFor(first));
    expect(res.isError).toBe(true);
    expect(ran).toBe(0);
  });
  test('leaves other tools untouched', async () => {
    const { server, handlers } = fakeServer();
    const h = async () => ({ content: [{ type: 'text' as const, text: 'ok' }] });
    confirmingServer(server, () => false).registerTool('connectome_retrieve', {} as any, h as any);
    expect(handlers.get('connectome_retrieve')).toBe(h);
  });
});
