/**
 * Tests for setup-page.ts and setup-tools.ts (#113).
 * Run: bun test packages/connectome/__tests__/setup.test.ts
 */

import { describe, it, expect } from 'bun:test';
import jsQR from 'jsqr';
import { McpServer } from '@modelcontextprotocol/server';
import {
  renderSetupPage,
  makeSetupHandler,
  qrMatrix,
  qrSvg,
  setupPageEnabled,
  SETUP_CSP,
  SETUP_JS,
  type SetupHandlerOptions,
} from '../mcp/setup-page';
import {
  buildStatusReport,
  createSetupToolProvider,
  detectSurface,
  setupToolsEnabled,
  type SetupToolsConfig,
} from '../mcp/setup-tools';
import { scopeForTool } from '../mcp/oauth/scopes';
import { buildOAuthConfig } from '../mcp/oauth/config';
import { createPublicListener } from '../mcp/oauth/public';
import { OAuthStore } from '../mcp/oauth/store';
import { TOOL_ANNOTATIONS } from '../mcp/tool-annotations';
import type { Connectome } from '../engram';

const TOKEN = 'test-token-0123456789abcdef';

// ── QR code ──────────────────────────────────────────────────────────────────

/** Rasterise a module matrix (with quiet zone) to RGBA and decode it with jsQR. */
function decode(matrix: boolean[][]): string | null {
  const scale = 4;
  const quiet = 4;
  const n = matrix.length + quiet * 2;
  const px = n * scale;
  const data = new Uint8ClampedArray(px * px * 4).fill(255);
  for (let r = 0; r < matrix.length; r++) {
    for (let c = 0; c < matrix.length; c++) {
      if (!matrix[r][c]) continue;
      for (let y = 0; y < scale; y++) {
        for (let x = 0; x < scale; x++) {
          const i = (((r + quiet) * scale + y) * px + (c + quiet) * scale + x) * 4;
          data[i] = data[i + 1] = data[i + 2] = 0;
        }
      }
    }
  }
  return jsQR(data, px, px)?.data ?? null;
}

/** Parse the dark modules back out of qrSvg()'s path data. */
function matrixFromSvg(svg: string): boolean[][] {
  const vb = /viewBox="0 0 (\d+) \d+"/.exec(svg)!;
  const dim = Number(vb[1]);
  const n = dim - 8;
  const m = Array.from({ length: n }, () => Array<boolean>(n).fill(false));
  for (const [, x, y, len] of svg.matchAll(/M(\d+) (\d+)h(\d+)v1h-\3z/g)) {
    for (let i = 0; i < Number(len); i++) m[Number(y) - 4][Number(x) - 4 + i] = true;
  }
  return m;
}

describe('QR code', () => {
  it('produces the standard size: version 1 (21×21) for a short string, version 3 (29×29) for a 30-byte URL', () => {
    expect(qrMatrix('HELLO').length).toBe(21);
    expect(qrMatrix('https://example.test/mcp/abcde').length).toBe(29); // 30 bytes > v2-M's 26
  });

  it('has the three finder patterns', () => {
    const m = qrMatrix('https://example.test/mcp');
    const n = m.length;
    const finderAt = (r0: number, c0: number) => {
      for (let r = 0; r < 7; r++) {
        for (let c = 0; c < 7; c++) {
          const ring = r === 0 || r === 6 || c === 0 || c === 6;
          const core = r >= 2 && r <= 4 && c >= 2 && c <= 4;
          expect(m[r0 + r][c0 + c]).toBe(ring || core);
        }
      }
    };
    finderAt(0, 0);
    finderAt(0, n - 7);
    finderAt(n - 7, 0);
  });

  for (const vector of [
    'https://example.test/mcp',
    'https://connector.example.test:8443/mcp?x=1&y=2',
    'Grüße ✓ — UTF-8',
    'a'.repeat(200),
  ]) {
    it(`round-trips through an independent decoder (jsQR): ${vector.slice(0, 40)}`, () => {
      expect(decode(qrMatrix(vector))).toBe(vector);
    });
  }

  it('the SVG encodes the same matrix, and decodes', () => {
    const text = 'https://example.test/mcp';
    const svg = qrSvg(text, 160);
    expect(svg.startsWith('<svg')).toBe(true);
    expect(svg).toContain('width="160"');
    expect(svg).not.toContain('style=');
    const fromSvg = matrixFromSvg(svg);
    expect(fromSvg).toEqual(qrMatrix(text));
    expect(decode(fromSvg)).toBe(text);
  });

  it('escapes the text in the aria-label', () => {
    const svg = qrSvg('https://example.test/?a=1&b="2"<x>');
    expect(svg).toContain('&amp;b=&quot;2&quot;&lt;x&gt;');
    expect(svg).not.toContain('<x>');
  });
});

// ── renderSetupPage ───────────────────────────────────────────────────────────

describe('renderSetupPage', () => {
  const page = renderSetupPage({ mcpUrl: 'http://127.0.0.1:8766/mcp' });
  const withPublic = renderSetupPage({ mcpUrl: 'http://127.0.0.1:8766/mcp', publicMcpUrl: 'https://example.test/mcp' });

  it('is a complete HTML document', () => {
    expect(page).toContain('<!DOCTYPE html>');
    expect(page).toContain('</html>');
  });

  it('has no inline script, inline style, or event-handler attributes', () => {
    for (const p of [page, withPublic]) {
      expect(p).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/);
      expect(p).not.toContain('<style');
      expect(p).not.toMatch(/\sstyle=/);
      expect(p).not.toMatch(/\son[a-z]+=/i);
    }
    expect(page).toContain('<script src="/setup/assets/setup.js" defer></script>');
    expect(page).toContain('<link rel="stylesheet" href="/setup/assets/setup.css">');
  });

  it('shows the Claude Code connector command with the current CLI syntax and a token variable, not a token', () => {
    expect(page).toContain('claude mcp add --transport http connectome http://127.0.0.1:8766/mcp');
    expect(page).toContain('Bearer $CONNECTOME_MCP_TOKEN');
    expect(page).not.toContain('--url');
  });

  it('shows "Needs setup" and no QR when no public URL is set', () => {
    expect(page).toContain('Needs setup');
    expect(page).not.toContain('<svg');
  });

  it('shows the public connector URL and a scannable QR when set', () => {
    expect(withPublic).toContain('https://example.test/mcp');
    const svg = /<svg[\s\S]*?<\/svg>/.exec(withPublic)![0];
    expect(decode(matrixFromSvg(svg))).toBe('https://example.test/mcp');
  });

  it('makes no claim that a vendor path is verified', () => {
    expect(withPublic.toLowerCase()).not.toContain('verified');
    expect(withPublic).toContain('current help page for adding a custom connector');
  });

  it('has a live-status section wired by id, not by onclick', () => {
    expect(page).toContain('Live status');
    expect(page).toContain('id="refresh-status"');
    expect(SETUP_JS).toContain('/setup/status');
    expect(SETUP_JS).not.toContain('innerHTML');
  });
});

// ── makeSetupHandler ──────────────────────────────────────────────────────────

function handlerWith(over: Partial<SetupHandlerOptions> = {}) {
  let t = 1_000_000;
  const opts: SetupHandlerOptions = {
    auth: { token: TOKEN, disabled: false },
    now: () => t,
    status: async () => ({
      pass: false,
      checks: [
        { id: 'token_set', label: 'Bearer token set', status: 'pass', detail: `token is ${TOKEN}` },
        { id: 'soma_files', label: '<b>Soma</b>', status: 'fail', hint: 'Run: bun run soma:interview' },
      ],
    }),
    ...over,
  };
  return { handle: makeSetupHandler(opts), advance: (ms: number) => { t += ms; } };
}

const get = (path: string, headers: Record<string, string> = {}) =>
  new Request(`http://127.0.0.1:8766${path}`, { headers });

const login = (token: string, headers: Record<string, string> = {}) =>
  new Request('http://127.0.0.1:8766/setup/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers },
    body: new URLSearchParams({ token }).toString(),
  });

async function signIn(handle: ReturnType<typeof makeSetupHandler>): Promise<string> {
  const res = (await handle(login(TOKEN)))!;
  expect(res.status).toBe(303);
  const cookie = res.headers.get('set-cookie')!;
  return cookie.split(';')[0];
}

describe('makeSetupHandler', () => {
  it('returns null for paths it does not own, so the MCP handler serves them', async () => {
    const { handle } = handlerWith();
    expect(await handle(get('/mcp'))).toBeNull();
    expect(await handle(get('/setupx'))).toBeNull();
  });

  it('without auth, /setup shows only the sign-in form (no page content)', async () => {
    const { handle } = handlerWith();
    const res = (await handle(get('/setup')))!;
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain('action="/setup/login"');
    expect(body).toContain('type="password"');
    expect(body).not.toContain('claude mcp add');
  });

  it('with the bearer header, /setup serves the page and never the token', async () => {
    const { handle } = handlerWith();
    const res = (await handle(get('/setup', { Authorization: `Bearer ${TOKEN}` })))!;
    const body = await res.text();
    expect(body).toContain('claude mcp add');
    expect(body).not.toContain(TOKEN);
  });

  it('derives the private MCP URL from the host the browser used', async () => {
    const { handle } = handlerWith();
    const res = (await handle(new Request('http://tulvin.example.test:8766/setup', { headers: { Authorization: `Bearer ${TOKEN}` } })))!;
    expect(await res.text()).toContain('connectome http://tulvin.example.test:8766/mcp');
  });

  it('sets the strict security headers on every response', async () => {
    const { handle } = handlerWith();
    for (const res of [
      (await handle(get('/setup')))!,
      (await handle(get('/setup', { Authorization: `Bearer ${TOKEN}` })))!,
      (await handle(get('/setup/assets/setup.js')))!,
      (await handle(get('/setup/assets/setup.css')))!,
      (await handle(get('/setup/status')))!,
    ]) {
      const csp = res.headers.get('Content-Security-Policy')!;
      expect(csp).toBe(SETUP_CSP);
      expect(csp).toContain("default-src 'self'");
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).not.toContain('unsafe-inline');
      expect(csp).not.toContain('unsafe-eval');
      expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
      expect(res.headers.get('Referrer-Policy')).toBe('no-referrer');
      expect(res.headers.get('X-Frame-Options')).toBe('DENY');
      expect(res.headers.get('Cache-Control')).toBe('no-store');
    }
  });

  it('serves the static assets with the right content types', async () => {
    const { handle } = handlerWith();
    expect((await handle(get('/setup/assets/setup.js')))!.headers.get('Content-Type')).toContain('text/javascript');
    expect((await handle(get('/setup/assets/setup.css')))!.headers.get('Content-Type')).toContain('text/css');
  });

  it('sign-in with the right token sets an HttpOnly, SameSite=Strict, /setup-scoped cookie that opens the page', async () => {
    const { handle } = handlerWith();
    const res = (await handle(login(TOKEN)))!;
    expect(res.status).toBe(303);
    expect(res.headers.get('Location')).toBe('/setup');
    const cookie = res.headers.get('set-cookie')!;
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Strict');
    expect(cookie).toContain('Path=/setup');
    expect(cookie).not.toContain(TOKEN);
    const page = (await handle(get('/setup', { Cookie: cookie.split(';')[0] })))!;
    expect(await page.text()).toContain('claude mcp add');
  });

  it('marks the cookie Secure when reached over https', async () => {
    const { handle } = handlerWith();
    const res = (await handle(new Request('https://127.0.0.1/setup/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: TOKEN }).toString(),
    })))!;
    expect(res.headers.get('set-cookie')).toContain('Secure');
  });

  it('the session expires', async () => {
    const { handle, advance } = handlerWith({ sessionTtlMs: 1000 });
    const cookie = await signIn(handle);
    advance(1001);
    expect(await (await handle(get('/setup', { Cookie: cookie })))!.text()).toContain('action="/setup/login"');
  });

  it('a wrong token is refused (401) and rate-limited after repeated failures (429)', async () => {
    const { handle } = handlerWith({ maxFailedLoginsPerMinute: 3 });
    for (let i = 0; i < 3; i++) expect((await handle(login('wrong')))!.status).toBe(401);
    expect((await handle(login(TOKEN)))!.status).toBe(429);
  });

  it('refuses a cross-origin sign-in', async () => {
    const { handle } = handlerWith();
    expect((await handle(login(TOKEN, { Origin: 'https://evil.example.test' })))!.status).toBe(403);
    expect((await handle(login(TOKEN, { Origin: 'null' })))!.status).toBe(403);
    expect((await handle(login(TOKEN, { Origin: 'http://127.0.0.1:8766' })))!.status).toBe(303);
  });

  it('a forged cookie does not authenticate', async () => {
    const { handle } = handlerWith();
    const res = (await handle(get('/setup/status', { Cookie: 'tulvin_setup=forged' })))!;
    expect(res.status).toBe(401);
  });

  it('/setup/status needs auth, returns the report, and redacts the token', async () => {
    const { handle } = handlerWith();
    expect((await handle(get('/setup/status')))!.status).toBe(401);
    const res = (await handle(get('/setup/status', { Authorization: `Bearer ${TOKEN}` })))!;
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('application/json');
    const text = await res.text();
    expect(text).not.toContain(TOKEN);
    expect(text).toContain('[redacted]');
    const body = JSON.parse(text);
    expect(body.checks).toHaveLength(2);
    expect(body.pass).toBe(false);
  });

  it('/setup/status says so when no status source is configured', async () => {
    const { handle } = handlerWith({ status: undefined });
    const res = (await handle(get('/setup/status', { Authorization: `Bearer ${TOKEN}` })))!;
    expect(JSON.parse(await res.text()).note).toContain('not available');
  });

  it('with auth disabled (local experiments) the page opens without sign-in', async () => {
    const { handle } = handlerWith({ auth: { disabled: true } });
    expect(await (await handle(get('/setup')))!.text()).toContain('claude mcp add');
  });

  it('with no token configured, nothing but the sign-in form is reachable', async () => {
    const { handle } = handlerWith({ auth: { token: undefined, disabled: false } });
    const saved = process.env.CONNECTOME_MCP_TOKEN;
    delete process.env.CONNECTOME_MCP_TOKEN;
    try {
      expect((await handle(login('anything')))!.status).toBe(401);
      expect((await handle(get('/setup/status')))!.status).toBe(401);
    } finally {
      if (saved !== undefined) process.env.CONNECTOME_MCP_TOKEN = saved;
    }
  });

  it('is gated by CONNECTOME_SETUP_PAGE=on (default off)', () => {
    expect(setupPageEnabled({})).toBe(false);
    expect(setupPageEnabled({ CONNECTOME_SETUP_PAGE: 'true' })).toBe(false);
    expect(setupPageEnabled({ CONNECTOME_SETUP_PAGE: 'on' })).toBe(true);
  });
});

// ── setup tools ───────────────────────────────────────────────────────────────

const toolsConfig: SetupToolsConfig = {
  mcpUrl: 'http://private.example.test:8766/mcp',
  publicMcpUrl: 'https://example.test/mcp',
  tokenConfigured: true,
  somaConfigured: false,
  setupPageEnabled: true,
};

/** Capture what a provider registers, and let tests call the handlers. */
function capture(config: SetupToolsConfig) {
  const tools = new Map<string, { config: any; cb: (...a: any[]) => any }>();
  const prompts = new Map<string, { config: any; cb: (...a: any[]) => any }>();
  const server = new Proxy(new McpServer({ name: 'test', version: '0.0.1' }), {
    get(target, prop, receiver) {
      if (prop === 'registerTool') return (name: string, c: any, cb: any) => { tools.set(name, { config: c, cb }); };
      if (prop === 'registerPrompt') return (name: string, c: any, cb: any) => { prompts.set(name, { config: c, cb }); };
      return Reflect.get(target, prop, receiver);
    },
  }) as McpServer;
  createSetupToolProvider(config)(server, {} as Connectome);
  return { tools, prompts };
}

const oauthCaller = (scopes: string[], clientId = 'claude-ai') => ({
  http: { authInfo: { token: 'x', clientId, scopes, extra: {} } },
});

describe('setup tools', () => {
  it('are gated by CONNECTOME_SETUP_TOOLS=on (default off)', () => {
    expect(setupToolsEnabled({})).toBe(false);
    expect(setupToolsEnabled({ CONNECTOME_SETUP_TOOLS: 'yes' })).toBe(false);
    expect(setupToolsEnabled({ CONNECTOME_SETUP_TOOLS: 'on' })).toBe(true);
  });

  it('register setup_status (read-only) and the setup prompt', () => {
    const { tools, prompts } = capture(toolsConfig);
    expect([...tools.keys()]).toEqual(['setup_status']);
    expect([...prompts.keys()]).toEqual(['setup']);
    expect(tools.get('setup_status')!.config.annotations.readOnlyHint).toBe(true);
  });

  it('every tool they register has a TOOL_ANNOTATIONS entry', () => {
    const { tools } = capture(toolsConfig);
    for (const name of tools.keys()) {
      expect(TOOL_ANNOTATIONS[name]).toBeDefined();
      expect(TOOL_ANNOTATIONS[name].annotations.readOnlyHint).toBe(true);
    }
  });

  it('setup_status needs identity:read on the public listener — not the delegate scope its suffix would suggest', () => {
    expect(scopeForTool('setup_status')).toBe('identity:read');
  });

  it('a private (token) caller gets Claude Code guidance with the private URL and no token', async () => {
    const { tools } = capture(toolsConfig);
    const res = await tools.get('setup_status')!.cb({}, {});
    const text = res.content[0].text as string;
    expect(text).toContain('Detected surface: claude-code');
    expect(text).toContain('claude mcp add --transport http connectome http://private.example.test:8766/mcp');
    expect(text).toContain('$CONNECTOME_MCP_TOKEN');
    expect(text).toContain('✗ Identity (Soma) not configured');
  });

  it('a public (OAuth) caller never sees the private URL', async () => {
    const { tools, prompts } = capture(toolsConfig);
    const t = (await tools.get('setup_status')!.cb({}, oauthCaller(['identity:read']))).content[0].text as string;
    expect(t).toContain('Detected surface: claude-app');
    expect(t).toContain('https://example.test/mcp');
    expect(t).not.toContain('private.example.test');
    const p = prompts.get('setup')!.cb({}, oauthCaller(['identity:read'], 'claude-code-cli')).messages[0].content.text as string;
    expect(p).toContain('<your private MCP URL>');
    expect(p).not.toContain('private.example.test');
  });

  it('a public caller without identity:read is refused', async () => {
    const { tools, prompts } = capture(toolsConfig);
    const res = await tools.get('setup_status')!.cb({}, oauthCaller(['memory:read']));
    expect(res.isError).toBe(true);
    expect(prompts.get('setup')!.cb({}, oauthCaller(['memory:read'])).messages[0].content.text).toContain('identity:read');
  });

  it('reports complete when token and identity are configured', () => {
    expect(buildStatusReport({ ...toolsConfig, somaConfigured: true }, 'claude-code', true).status).toBe('complete');
    expect(buildStatusReport({ ...toolsConfig, tokenConfigured: false }, 'claude-code', true).status).toBe('not_started');
  });

  it('detects the surface from the OAuth client', () => {
    expect(detectSurface(undefined)).toBe('claude-code');
    expect(detectSurface({ token: 'x', clientId: 'chatgpt-123', scopes: [] })).toBe('chatgpt');
    expect(detectSurface({ token: 'x', clientId: 'abc', scopes: [], extra: { clientName: 'Gemini' } })).toBe('gemini');
    expect(detectSurface({ token: 'x', clientId: 'abc', scopes: [] })).toBe('unknown');
  });
});

// ── the public listener never serves /setup ───────────────────────────────────

describe('public OAuth listener', () => {
  it('404s /setup and its sub-paths (the page is mounted on the private listener only)', async () => {
    const config = buildOAuthConfig({ publicUrl: 'https://example.test', dbPath: ':memory:', subjects: [{ id: 'owner', groupId: 'g' }] });
    const store = new OAuthStore(':memory:');
    const pub = createPublicListener({
      config,
      store,
      audit: () => {},
      mcp: { handleAuthenticated: async () => new Response('mcp') },
    });
    try {
      for (const path of ['/setup', '/setup/status', '/setup/assets/setup.js']) {
        const res = await pub.fetch(new Request(`https://example.test${path}`, { headers: { Authorization: `Bearer ${TOKEN}` } }));
        expect(res.status).toBe(404);
      }
    } finally {
      pub.close();
    }
  });
});
