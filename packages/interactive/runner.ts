/**
 * runner.ts — the agent runtime behind the orchestrator seat.
 *
 * The harness talks to an `AgentRunner`, so the runtime can be swapped or
 * faked in tests. `claudeAgentSdkRunner` is the default: it runs one turn per
 * message through the Claude Agent SDK, resuming the saved session id, with the
 * Connectome memory server attached over MCP.
 *
 * The SDK is an optional dependency and is loaded on first use:
 *   bun add @anthropic-ai/claude-agent-sdk
 */

export interface TurnRequest {
  /** Text sent as the user turn (may include harness context blocks). */
  content: string;
  /** Appended to the runtime's system prompt. Sent on fresh sessions only. */
  systemAppend?: string;
  /** Session id to resume, if any. */
  resume?: string;
  model: string;
  /** Called with the accumulated reply text as it streams. */
  onText?: (soFar: string) => void;
}

export interface TurnResult {
  text: string;
  /** The runtime's session id for this conversation, to save for the next turn. */
  sessionId?: string;
}

export interface AgentRunner {
  runTurn(req: TurnRequest): Promise<TurnResult>;
}

export interface ClaudeAgentSdkRunnerOptions {
  /** Working directory: the runtime reads settings, agents and hooks from here. */
  cwd: string;
  /** Connectome MCP endpoint. Omit to run without memory tools. */
  memoryUrl?: string;
  /** Bearer token for the memory server. Read from the environment by the caller. */
  memoryToken?: string;
  /**
   * Allow every tool without asking. A chat surface cannot answer permission
   * prompts, so with this off, tools not pre-approved in the cwd's settings are
   * denied. Turn it on only for a bot that answers to you alone.
   */
  autoAllowTools?: boolean;
  /** Module specifier, overridable for tests. */
  sdkModule?: string;
}

// Minimal structural types for the parts of the SDK used here.
interface SdkMessage {
  type: string;
  subtype?: string;
  session_id?: string;
  result?: string;
  message?: { content?: Array<{ type: string; text?: string }> };
}
interface SdkModule {
  query(args: { prompt: string; options: Record<string, unknown> }): AsyncIterable<SdkMessage>;
}

export function claudeAgentSdkRunner(opts: ClaudeAgentSdkRunnerOptions): AgentRunner {
  let sdk: SdkModule | null = null;
  const load = async (): Promise<SdkModule> => {
    if (sdk) return sdk;
    const spec = opts.sdkModule ?? '@anthropic-ai/claude-agent-sdk';
    try {
      sdk = (await import(spec)) as SdkModule;
    } catch (err) {
      throw new Error(
        `could not load ${spec} (${(err as Error).message}). Install it with: bun add @anthropic-ai/claude-agent-sdk`,
      );
    }
    return sdk;
  };

  return {
    async runTurn(req: TurnRequest): Promise<TurnResult> {
      const { query } = await load();
      const options: Record<string, unknown> = {
        cwd: opts.cwd,
        settingSources: ['user', 'project', 'local'],
        model: req.model,
      };
      if (req.resume) options.resume = req.resume;
      if (req.systemAppend) {
        options.systemPrompt = { type: 'preset', preset: 'claude_code', append: req.systemAppend };
      }
      if (opts.memoryUrl) {
        options.mcpServers = {
          tulvin: {
            type: 'http',
            url: opts.memoryUrl,
            ...(opts.memoryToken ? { headers: { Authorization: `Bearer ${opts.memoryToken}` } } : {}),
          },
        };
      }
      if (opts.autoAllowTools) {
        options.canUseTool = async (_tool: string, input: Record<string, unknown>) => ({
          behavior: 'allow' as const,
          updatedInput: input,
        });
      }

      let sessionId: string | undefined;
      let text = '';
      let final: string | undefined;
      for await (const msg of query({ prompt: req.content, options })) {
        if (msg.session_id) sessionId = msg.session_id;
        if (msg.type === 'assistant' && msg.message?.content) {
          const part = msg.message.content
            .filter((b) => b.type === 'text' && typeof b.text === 'string')
            .map((b) => b.text)
            .join('');
          if (part) {
            text = text ? `${text}\n\n${part}` : part;
            req.onText?.(text);
          }
        }
        if (msg.type === 'result' && typeof msg.result === 'string') final = msg.result;
      }
      return { text: (final ?? text).trim(), sessionId };
    },
  };
}
