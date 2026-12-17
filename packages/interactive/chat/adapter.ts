/**
 * chat/adapter.ts — the seam between the harness and a chat platform.
 *
 * An adapter delivers incoming messages to the harness and posts replies.
 * This package ships only the interface and a terminal adapter (stdio-adapter.ts)
 * for local use.
 *
 * TODO(chat-bridge): a Discord adapter (gateway listener, per-channel
 * conversations, 2000-character message limit) is planned but not written yet.
 * Telegram and other platforms would follow the same interface.
 */

export interface IncomingMessage {
  /** Conversation key: a channel, thread or DM id. Sessions are kept per key. */
  conversationId: string;
  /** Platform user id of the sender, for the allowlist. */
  userId: string;
  text: string;
  /** True when the sender is a bot; the harness ignores these. */
  fromBot?: boolean;
}

export type MessageHandler = (msg: IncomingMessage) => Promise<void>;

export interface ChatAdapter {
  readonly name: string;
  /** Longest message the platform accepts; replies are split to fit. */
  readonly maxMessageChars?: number;
  /** Begin delivering messages. Resolves once the adapter is listening. */
  start(onMessage: MessageHandler): Promise<void>;
  /** Post one message (already within maxMessageChars). */
  send(conversationId: string, text: string): Promise<void>;
  stop(): Promise<void>;
}

/**
 * Split text into chunks of at most `max` characters, preferring paragraph,
 * then line, then sentence breaks in the second half of each chunk.
 */
export function chunkText(text: string, max: number): string[] {
  if (max <= 0 || text.length <= max) return [text];
  const chunks: string[] = [];
  let rest = text;
  const floor = Math.floor(max / 2);
  while (rest.length > max) {
    const slice = rest.slice(0, max);
    let at = slice.lastIndexOf('\n\n');
    if (at < floor) at = slice.lastIndexOf('\n');
    if (at < floor) at = slice.lastIndexOf('. ') >= floor ? slice.lastIndexOf('. ') + 1 : -1;
    if (at < floor) at = max;
    const piece = rest.slice(0, at).trimEnd();
    if (piece) chunks.push(piece);
    rest = rest.slice(at).trimStart();
  }
  if (rest) chunks.push(rest);
  return chunks;
}
