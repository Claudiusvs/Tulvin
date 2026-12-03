/**
 * Bearer-token authentication for the Connectome MCP server.
 *
 * Resolved at request time (not at server startup) so the token can
 * rotate without restarting the process. Configurable via env:
 *
 *   CONNECTOME_MCP_TOKEN          — required token. If unset, server starts
 *                              but every authed request returns 401.
 *   CONNECTOME_MCP_AUTH_DISABLED  — when 'true', auth is bypassed entirely.
 *                              Use only for local dev.
 */

export interface AuthOptions {
  token?: string;
  disabled?: boolean;
}

export interface AuthResult {
  ok: boolean;
  /** When ok=false, the Response to return to the client (401). */
  response?: Response;
}

export function authorize(request: Request, options: AuthOptions = {}): AuthResult {
  const disabled = options.disabled ?? process.env.CONNECTOME_MCP_AUTH_DISABLED === 'true';
  if (disabled) return { ok: true };

  const token = options.token ?? process.env.CONNECTOME_MCP_TOKEN;
  if (!token) {
    return {
      ok: false,
      response: jsonResponse(401, {
        jsonrpc: '2.0',
        error: { code: -32001, message: 'Connectome MCP: server has no CONNECTOME_MCP_TOKEN configured' },
      }),
    };
  }

  const header = request.headers.get('authorization') ?? '';
  const expected = `Bearer ${token}`;
  // Constant-time-ish comparison (lengths must match)
  if (header.length !== expected.length || header !== expected) {
    return {
      ok: false,
      response: jsonResponse(401, {
        jsonrpc: '2.0',
        error: { code: -32001, message: 'Connectome MCP: missing or invalid bearer token' },
      }),
    };
  }
  return { ok: true };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}
