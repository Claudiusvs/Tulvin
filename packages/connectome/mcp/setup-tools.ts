/**
 * setup_status MCP tool + `setup` prompt.
 *
 * Off by default. start.ts registers them only when CONNECTOME_SETUP_TOOLS=on.
 * Enabling them on the public (OAuth) connector is an owner decision: once the
 * flag is on, app connectors see setup_status if their token carries
 * `identity:read` (oauth/scopes.ts maps it explicitly).
 *
 * setup_status (read-only)
 *   Returns what is configured and what is missing for the calling surface,
 *   plus the exact text to paste into each gap. It never reads .env, never
 *   returns a token, never writes anything. Callers on the public listener
 *   are not told the private listener's URL.
 *
 * setup (prompt)
 *   The same report as a user message, for clients with a Prompts menu.
 */

import type { McpServer } from '@modelcontextprotocol/server';
import type { AuthInfo } from '@modelcontextprotocol/server';
import type { ToolProvider } from '../plugin';

export interface SetupToolsConfig {
  /** The token-protected MCP URL (shown only to private-listener callers). */
  mcpUrl: string;
  /** The public OAuth connector URL (the public listener's /mcp), when enabled. */
  publicMcpUrl?: string;
  /** Whether the bearer token is configured (true/false — never the token itself). */
  tokenConfigured: boolean;
  /** Whether an identity (Soma folder) is configured. */
  somaConfigured: boolean;
  /** Whether the setup page is served (CONNECTOME_SETUP_PAGE=on). */
  setupPageEnabled?: boolean;
}

/** True when CONNECTOME_SETUP_TOOLS is exactly "on" (default off). */
export function setupToolsEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.CONNECTOME_SETUP_TOOLS === 'on';
}

// ── surface detection ─────────────────────────────────────────────────────────

export type Surface = 'claude-code' | 'claude-app' | 'chatgpt' | 'gemini' | 'unknown';

export function detectSurface(authInfo: AuthInfo | undefined, userAgent?: string): Surface {
  // No OAuth → the private, token-protected listener → Claude Code or a direct call.
  if (!authInfo) return 'claude-code';
  const clientId = (authInfo.clientId ?? '').toLowerCase();
  const clientName = String((authInfo.extra as Record<string, unknown> | undefined)?.clientName ?? '').toLowerCase();
  const ua = (userAgent ?? '').toLowerCase();
  if (clientId.includes('claude-code') || clientName.includes('claude code')) return 'claude-code';
  if (clientId.includes('chatgpt') || clientName.includes('chatgpt') || ua.includes('openai')) return 'chatgpt';
  if (clientId.includes('gemini') || clientName.includes('gemini') || ua.includes('google')) return 'gemini';
  if (clientId.includes('claude') || clientName.includes('claude')) return 'claude-app';
  return 'unknown';
}

// ── guidance text ─────────────────────────────────────────────────────────────

const VENDOR_NOTE = "Where to paste it moves between app versions: check the vendor's current help page for adding a custom connector.";

function claudeCodeGuidance(config: SetupToolsConfig, privateCaller: boolean): string {
  const url = privateCaller ? config.mcpUrl : '<your private MCP URL>';
  const lines: string[] = ['## Claude Code'];
  if (!config.tokenConfigured) lines.push('- Token not configured. Set CONNECTOME_MCP_TOKEN in .env (openssl rand -hex 32).');
  if (!config.somaConfigured) lines.push('- Identity not set up. Run: bun run soma:interview');
  lines.push(
    `- Connector (run where CONNECTOME_MCP_TOKEN is set):\n  claude mcp add --transport http connectome ${url} --header "Authorization: Bearer $CONNECTOME_MCP_TOKEN"`,
  );
  lines.push('- Optional plugin, if this checkout ships one (.claude-plugin/marketplace.json): claude plugin marketplace add ./ && claude plugin install tulvin@tulvin');
  lines.push('- Verify: bun run doctor');
  return lines.join('\n');
}

function publicGuidance(title: string, config: SetupToolsConfig, extra: string[] = []): string {
  if (!config.publicMcpUrl) {
    return `## ${title}\n\nThe public listener is not enabled. Set CONNECTOME_OAUTH_ENABLED=on and CONNECTOME_PUBLIC_URL=https://your-host in .env, then restart the server.`;
  }
  return [`## ${title}`, '- Connector name: Tulvin', `- Connector URL: ${config.publicMcpUrl}`, ...extra, `- ${VENDOR_NOTE}`].join('\n');
}

function claudeAppGuidance(config: SetupToolsConfig, privateCaller: boolean): string {
  const extra = ['- Start prompt: Read identity:// and follow the instructions it returns.'];
  if (config.setupPageEnabled && privateCaller) {
    extra.push(`- Setup page (copy buttons + QR code): ${config.mcpUrl.replace(/\/mcp$/, '')}/setup`);
  }
  return publicGuidance('Claude apps (web / desktop / mobile)', config, extra);
}

export function buildStatusReport(
  config: SetupToolsConfig,
  surface: Surface,
  privateCaller: boolean,
): { status: 'complete' | 'partial' | 'not_started'; items: string[]; guidance: string } {
  const items: string[] = [];
  let missing = 0;

  // Reaching this tool means the calling surface is connected.
  items.push('✓ Connector reachable from this surface');

  if (config.tokenConfigured) items.push('✓ Bearer token set');
  else { items.push('✗ Bearer token not configured'); missing++; }

  if (config.somaConfigured) items.push('✓ Identity (Soma) configured');
  else { items.push('✗ Identity (Soma) not configured — run: bun run soma:interview'); missing++; }

  items.push(config.publicMcpUrl ? '✓ Public OAuth listener enabled' : '· Public listener off (Claude Code only until enabled)');

  const guidance =
    surface === 'claude-code' ? claudeCodeGuidance(config, privateCaller) :
    surface === 'claude-app' ? claudeAppGuidance(config, privateCaller) :
    surface === 'chatgpt' ? publicGuidance('ChatGPT', config, ['- Clients that register themselves need CONNECTOME_OAUTH_DCR=on in .env.']) :
    surface === 'gemini' ? publicGuidance('Gemini', config, ['- Gemini command-line tool: check `gemini mcp add --help` for the HTTP-transport syntax.']) :
    [claudeCodeGuidance(config, privateCaller), claudeAppGuidance(config, privateCaller)].join('\n\n');

  const status = missing === 0 ? 'complete' : missing === 2 ? 'not_started' : 'partial';
  return { status, items, guidance };
}

function report(config: SetupToolsConfig, authInfo: AuthInfo | undefined, userAgent: string | undefined): string {
  const surface = detectSurface(authInfo, userAgent);
  const { status, items, guidance } = buildStatusReport(config, surface, !authInfo);
  const statusLine =
    status === 'complete' ? '✓ Setup complete for this surface' :
    status === 'partial' ? '⚠ Setup partially complete' :
    '✗ Setup not started';
  return `${statusLine}\n\nDetected surface: ${surface}\n\n${items.join('\n')}\n\n---\n\n${guidance}`;
}

// ── tool + prompt registration ────────────────────────────────────────────────

type Extra = { http?: { authInfo?: AuthInfo; req?: Request } };

const userAgentOf = (extra: Extra | undefined): string | undefined =>
  extra?.http?.req?.headers.get('user-agent') ?? undefined;

/** OAuth callers need identity:read (same rule as load_identity); private callers always pass. */
const lacksIdentityRead = (authInfo: AuthInfo | undefined): boolean =>
  !!authInfo && !authInfo.scopes.includes('identity:read');

export function registerSetupTools(server: McpServer, config: SetupToolsConfig): void {
  server.registerTool(
    'setup_status',
    {
      title: 'Setup status',
      description:
        'Returns the current setup status for the calling surface: what is configured, ' +
        'what is missing, and the exact text to paste into each gap. Read-only — reveals no secrets.',
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (_args: Record<string, unknown>, extra: Extra) => {
      const authInfo = extra?.http?.authInfo;
      if (lacksIdentityRead(authInfo)) {
        return { content: [{ type: 'text' as const, text: 'This connection lacks the identity:read permission.' }], isError: true };
      }
      return { content: [{ type: 'text' as const, text: report(config, authInfo, userAgentOf(extra)) }] };
    },
  );

  server.registerPrompt(
    'setup',
    {
      title: 'Tulvin setup',
      description: 'In-chat setup guide for the calling surface: what is configured, what is missing, and the exact text to paste.',
    },
    (_args: Record<string, unknown>, extra: Extra) => {
      const authInfo = extra?.http?.authInfo;
      const text = lacksIdentityRead(authInfo)
        ? 'identity:read permission required for the setup guide.'
        : report(config, authInfo, userAgentOf(extra));
      return { messages: [{ role: 'user' as const, content: { type: 'text' as const, text } }] };
    },
  );
}

/** The setup tools as a ToolProvider for createConnectomeMcpServer({ toolProviders }). */
export function createSetupToolProvider(config: SetupToolsConfig): ToolProvider {
  return (server) => registerSetupTools(server, config);
}
