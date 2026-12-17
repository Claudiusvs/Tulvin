/**
 * The YES prompt over a real MCP client on a connection that keeps state (an
 * in-memory pair, like stdio): the SDK's legacy shim turns the input-required
 * answer into a classic elicitation/create request, and the tool runs only on yes.
 */
import { describe, expect, test } from 'bun:test';
import { McpServer, InMemoryTransport } from '@modelcontextprotocol/server';
import { Client } from '@modelcontextprotocol/client';
import { confirmGate } from '../mcp/confirm';

async function run(answer: { action: string; content?: Record<string, unknown> }) {
  const server = new McpServer({ name: 't', version: '0' });
  let ran = 0;
  server.registerTool('guarded', { description: 'x' }, async (ctx: any) => {
    const g = confirmGate(ctx, 'guarded', 'Run guarded?', { tool: 'guarded' });
    if (g.kind === 'ask') return g.result as any;
    if (g.kind === 'refused') return { content: [{ type: 'text', text: g.reason }], isError: true };
    ran++;
    return { content: [{ type: 'text', text: 'ran' }] };
  });
  const client = new Client({ name: 'c', version: '0' }, { capabilities: { elicitation: { form: {} } } });
  let asked = 0;
  client.setRequestHandler('elicitation/create', async () => { asked++; return answer as any; });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  const res: any = await client.callTool({ name: 'guarded', arguments: {} });
  await client.close();
  return { ran, asked, text: res.content[0].text };
}

describe('the YES prompt over a 2025-era connection that keeps state', () => {
  test('accept with confirmed=true runs it', async () => {
    expect(await run({ action: 'accept', content: { confirmed: true } })).toEqual({ ran: 1, asked: 1, text: 'ran' });
  });
  test('accept with confirmed=false refuses', async () => {
    const r = await run({ action: 'accept', content: { confirmed: false } });
    expect(r.ran).toBe(0);
    expect(r.asked).toBe(1);
  });
  test('decline refuses', async () => {
    const r = await run({ action: 'decline' });
    expect(r).toEqual({ ran: 0, asked: 1, text: 'user_declined' });
  });
});
