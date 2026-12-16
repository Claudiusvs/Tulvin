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

describe('confirmingServer()', () => {
  test('runs a wrapped tool only after a yes', async () => {
    const { server, handlers } = fakeServer();
    let ran = 0;
    confirmingServer(server, (n) => n === 'connectome_decay').registerTool('connectome_decay', {}, async () => { ran++; return { content: [] }; });
    const yes = { elicit: async () => ({ action: 'accept', content: { confirmed: true } }) };
    const no = { elicit: async () => ({ action: 'accept', content: { confirmed: false } }) };
    const h = handlers.get('connectome_decay')!;
    const refused = await h({}, no);
    expect(refused.isError).toBe(true);
    expect(ran).toBe(0);
    await h({}, yes);
    expect(ran).toBe(1);
  });
  test('fails closed when the client cannot ask', async () => {
    const { server, handlers } = fakeServer();
    let ran = 0;
    confirmingServer(server, () => true).registerTool('connectome_decay', {}, async () => { ran++; return { content: [] }; });
    const res = await handlers.get('connectome_decay')!({}, {});
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain('client_does_not_support_elicitation');
    expect(ran).toBe(0);
  });
  test('leaves other tools untouched', async () => {
    const { server, handlers } = fakeServer();
    const h = async () => ({ content: [{ type: 'text' as const, text: 'ok' }] });
    confirmingServer(server, () => false).registerTool('connectome_retrieve', {} as any, h as any);
    expect(handlers.get('connectome_retrieve')).toBe(h);
  });
});
