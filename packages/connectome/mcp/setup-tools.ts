/**
 * setup_status MCP tool + `setup` prompt.
 *
 * setup_status (read-only)
 *   Returns what is configured and what is missing for the calling surface,
 *   plus the exact text to paste into each gap.
 *
 *   Enabled by default: it is entirely read-only and reveals no secrets.
 *   The only information it surfaces is configuration state (token set?
 *   server reachable? soma present?) and guidance text. It never reads .env,
 *   never returns a token, and never writes anything.
 *
 *   Gate: if CONNECTOME_SETUP_TOOLS_DISABLED=on, neither the tool nor the prompt
 *   is registered.  Operators that want a minimal surface area can disable them.
 *
 * setup (prompt)
 *   "In-chat setup guide for the calling surface." Calls setup_status and
 *   returns a formatted response the user can act on. Registered as an MCP
 *   prompt so it appears in the Prompts menu of supported clients.
 *
 * Usage: register with registerSetupTools(server, config) from start.ts.
 */

import type { McpServer } from '@modelcontextprotocol/server';
import type { AuthInfo } from '@modelcontextprotocol/server';

export interface SetupToolsConfig {
  /** The token-protected MCP URL (shown in guidance text). */
  mcpUrl: string;
  /** The public OAuth URL (shown when OAuth is enabled). */
  publicUrl?: string;
  /** Whether the bearer token is configured (true/false — do NOT pass the token itself). */
  tokenConfigured: boolean;
  /** Whether the Soma directory exists and has the required files. */
  somaConfigured: boolean;
  /** Whether the OAuth public listener is running. */
  oauthEnabled: boolean;
  /** The claudeCode MCP name registered (if known). */
  mcpRegisteredName?: string;
}

// ── surface detection ─────────────────────────────────────────────────────────

type Surface = 'claude-code' | 'claude-app' | 'chatgpt' | 'gemini' | 'unknown';

function detectSurface(authInfo: AuthInfo | undefined, userAgent?: string): Surface {
  // OAuth sessions carry the client name from registration
  const clientId = authInfo?.clientId ?? '';
  const clientName = ((authInfo?.extra as Record<string, unknown>)?.clientName ?? '') as string;
  const ua = userAgent ?? '';
  if (clientId.includes('claude-code') || clientName.toLowerCase().includes('claude code')) {
    return 'claude-code';
  }
  if (clientId.includes('chatgpt') || ua.toLowerCase().includes('openai')) {
    return 'chatgpt';
  }
  if (clientId.includes('gemini') || ua.toLowerCase().includes('google')) {
    return 'gemini';
  }
  if (!authInfo) {
    // No OAuth → private listener → Claude Code or a direct API call
    return 'claude-code';
  }
  return 'claude-app';
}

// ── guidance text generators ──────────────────────────────────────────────────

function claudeCodeGuidance(config: SetupToolsConfig): string {
  const lines: string[] = ['## Claude Code'];
  if (!config.tokenConfigured) {
    lines.push('- Token not configured. Set CONNECTOME_MCP_TOKEN in .env.');
  }
  if (!config.somaConfigured) {
    lines.push('- Identity not set up. Run: bun run soma:interview');
  }
  lines.push(`- Connector command:\n  claude mcp add connectome --transport http --url "${config.mcpUrl}" --header "Authorization: Bearer <your-token>"`);
  lines.push('- Plugin: claude plugin install ./packages/connectome/plugin');
  lines.push('- Verify: bun run doctor');
  return lines.join('\n');
}

function claudeAppGuidance(config: SetupToolsConfig): string {
  if (!config.oauthEnabled || !config.publicUrl) {
    return `## Claude apps (web / iOS / Android)\n\nThe public listener is not enabled.\nSet CONNECTOME_OAUTH_ENABLED=on and CONNECTOME_PUBLIC_URL=https://your-host in .env, then restart the server.`;
  }
  return [
    '## Claude apps (web / iOS / Android)',
    `- Connector URL: ${config.publicUrl}/mcp`,
    '- In Settings → Integrations → Add connector, paste the URL above.',
    '- Start prompt to paste in the system prompt field:',
    '  Read identity:// and follow the instructions it returns.',
    '- Passkey enrolment: bun packages/connectome/mcp/oauth/cli.ts enroll <subject>',
    `- Setup page (copy buttons + QR code): ${config.mcpUrl.replace('/mcp', '/setup')}`,
  ].join('\n');
}

function chatgptGuidance(config: SetupToolsConfig): string {
  if (!config.oauthEnabled || !config.publicUrl) {
    return `## ChatGPT\n\nThe public listener is not enabled. See Claude apps instructions above.`;
  }
  return [
    '## ChatGPT',
    `- Connector URL: ${config.publicUrl}/mcp`,
    '- In ChatGPT Settings → Connectors → Add connector, paste the URL above.',
    '- ChatGPT uses DCR to register automatically. Enable: CONNECTOME_OAUTH_DCR=on',
  ].join('\n');
}

function geminiGuidance(config: SetupToolsConfig): string {
  if (!config.oauthEnabled || !config.publicUrl) {
    return `## Gemini\n\nThe public listener is not enabled. See Claude apps instructions above.`;
  }
  return [
    '## Gemini (Antigravity CLI)',
    `- Connector URL: ${config.publicUrl}/mcp`,
    `- Run: gemini mcp add --url "${config.publicUrl}/mcp"`,
    '- Note: Check "gemini mcp --help" — flag names may vary between versions.',
  ].join('\n');
}

function buildStatusReport(
  config: SetupToolsConfig,
  surface: Surface,
): { status: 'complete' | 'partial' | 'not_started'; items: string[]; guidance: string } {
  const items: string[] = [];
  let incomplete = 0;

  if (!config.tokenConfigured) {
    items.push('✗ Bearer token not configured');
    incomplete++;
  } else {
    items.push('✓ Bearer token set');
  }

  if (!config.somaConfigured) {
    items.push('✗ Soma (identity files) not found — run: bun run soma:interview');
    incomplete++;
  } else {
    items.push('✓ Soma configured');
  }

  if (!config.mcpRegisteredName) {
    items.push('✗ MCP connector not registered in Claude Code');
    incomplete++;
  } else {
    items.push(`✓ MCP registered as "${config.mcpRegisteredName}"`);
  }

  if (config.oauthEnabled) {
    items.push('✓ Public OAuth listener enabled');
  } else {
    items.push('· Public listener off (Claude Code only until enabled)');
  }

  const surfaceGuidance =
    surface === 'claude-code' ? claudeCodeGuidance(config) :
    surface === 'claude-app' ? claudeAppGuidance(config) :
    surface === 'chatgpt' ? chatgptGuidance(config) :
    surface === 'gemini' ? geminiGuidance(config) :
    [claudeCodeGuidance(config), claudeAppGuidance(config)].join('\n\n');

  const status = incomplete === 0 ? 'complete' :
    items.some((i) => i.startsWith('✓')) ? 'partial' : 'not_started';

  return { status, items, guidance: surfaceGuidance };
}

// ── tool + prompt registration ────────────────────────────────────────────────

const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }] });

export function registerSetupTools(server: McpServer, config: SetupToolsConfig): void {
  if (process.env.CONNECTOME_SETUP_TOOLS_DISABLED === 'on') return;

  // ── setup_status tool ──

  server.registerTool(
    'setup_status',
    {
      description:
        'Returns the current setup status for the calling surface: what is configured, ' +
        'what is missing, and the exact text to paste into each gap. Read-only — reveals no secrets.',
      inputSchema: {},
      annotations: {
        readOnlyHint: true,
        openWorldHint: false,
        idempotentHint: true,
      },
    },
    async (_args: Record<string, unknown>, extra: { http?: { authInfo?: AuthInfo; request?: Request } }) => {
      const surface = detectSurface(
        extra.http?.authInfo,
        extra.http?.request?.headers.get('User-Agent') ?? undefined,
      );
      const { status, items, guidance } = buildStatusReport(config, surface);
      const statusLine =
        status === 'complete' ? '✓ Setup complete for this surface' :
        status === 'partial' ? '⚠ Setup partially complete' :
        '✗ Setup not started';
      return text(
        `${statusLine}\n\nDetected surface: ${surface}\n\n${items.join('\n')}\n\n---\n\n${guidance}`,
      );
    },
  );

  // ── setup prompt ──

  server.registerPrompt(
    'setup',
    {
      description: 'In-chat setup guide for the calling surface. ' +
        'Shows what is configured, what is missing, and the exact text to paste.',
    },
    async (extra: { http?: { authInfo?: AuthInfo; request?: Request } }) => {
      const surface = detectSurface(
        extra.http?.authInfo,
        extra.http?.request?.headers.get('User-Agent') ?? undefined,
      );
      const { status, items, guidance } = buildStatusReport(config, surface);
      const statusEmoji = status === 'complete' ? '✓' : status === 'partial' ? '⚠' : '✗';
      return {
        messages: [
          {
            role: 'user' as const,
            content: {
              type: 'text' as const,
              text: `${statusEmoji} Tulvin setup status (surface: ${surface})\n\n${items.join('\n')}\n\n${guidance}`,
            },
          },
        ],
      };
    },
  );
}
