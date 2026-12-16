/**
 * chat/stdio-adapter.ts — a terminal chat adapter, the example implementation
 * of ChatAdapter. One conversation ("local"), one user ("local-user").
 * Useful for trying the harness before a real chat bridge exists.
 */

import * as readline from 'node:readline';
import type { ChatAdapter, MessageHandler } from './adapter.js';

export interface StdioAdapterOptions {
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
  prompt?: string;
  conversationId?: string;
  userId?: string;
}

export function stdioAdapter(opts: StdioAdapterOptions = {}): ChatAdapter {
  const output = opts.output ?? process.stdout;
  const conversationId = opts.conversationId ?? 'local';
  const userId = opts.userId ?? 'local-user';
  const promptText = opts.prompt ?? '> ';
  let rl: readline.Interface | null = null;

  return {
    name: 'stdio',
    async start(onMessage: MessageHandler) {
      rl = readline.createInterface({ input: opts.input ?? process.stdin, terminal: false });
      output.write(promptText);
      // Serialise turns: one message at a time, in order.
      let chain = Promise.resolve();
      rl.on('line', (line) => {
        const text = line.trim();
        if (!text) {
          output.write(promptText);
          return;
        }
        chain = chain
          .then(() => onMessage({ conversationId, userId, text }))
          .catch((err) => {
            output.write(`[error] ${(err as Error).message}\n`);
          })
          .then(() => {
            output.write(promptText);
          });
      });
    },
    async send(_conversationId: string, text: string) {
      output.write(`${text}\n`);
    },
    async stop() {
      rl?.close();
      rl = null;
    },
  };
}
