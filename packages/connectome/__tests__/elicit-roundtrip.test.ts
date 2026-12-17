import { describe, expect, test } from 'bun:test';
import { McpServer, InMemoryTransport } from '@modelcontextprotocol/server';
import { Client } from '@modelcontextprotocol/client';
import { requestConfirmation } from '../mcp/gateway-ops';

async function run(answer: { action: string; content?: Record<string, unknown> }) {
  const server = new McpServer({ name: 't', version: '0' });
  server.registerTool('guarded', { description: 'x' }, async (ctx: any) => {
    const r = await requestConfirmation(ctx, 'Confirm guarded', { tool: 'guarded' });
    return { content: [{ type: 'text', text: JSON.stringify(r) }] };
  });
  const client = new Client({ name: 'c', version: '0' }, { capabilities: { elicitation: { form: {} } } });
  client.setRequestHandler('elicitation/create', async () => answer as any);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  const res: any = await client.callTool({ name: 'guarded', arguments: {} });
  await client.close();
  return JSON.parse(res.content[0].text);
}

describe('requestConfirmation over a real MCP client', () => {
  test('accept with confirmed=true confirms', async () => {
    expect((await run({ action: 'accept', content: { confirmed: true } })).confirmed).toBe(true);
  });
  test('accept with confirmed=false refuses', async () => {
    expect((await run({ action: 'accept', content: { confirmed: false } })).confirmed).toBe(false);
  });
  test('decline refuses', async () => {
    expect((await run({ action: 'decline' })).confirmed).toBe(false);
  });
});
