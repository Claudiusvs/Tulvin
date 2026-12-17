/**
 * /setup page — served by the token-protected (private) Connectome listener
 * when CONNECTOME_SETUP_PAGE=on. Off by default.
 *
 * Where it is served:
 *   - Only on the private listener (CONNECTOME_MCP_HOST:CONNECTOME_MCP_PORT),
 *     the one that already requires CONNECTOME_MCP_TOKEN. start.ts never mounts
 *     it on the public OAuth listener; that listener 404s every path it does
 *     not own (oauth/public.ts).
 *
 * Access control:
 *   - /setup and /setup/status need either the bearer token in the
 *     Authorization header, or a setup session cookie. A browser cannot send a
 *     bearer header on navigation, so GET /setup without one returns a sign-in
 *     form: the user pastes the token once, POST /setup/login checks it in
 *     constant time and sets a short-lived HttpOnly, SameSite=Strict cookie
 *     scoped to /setup. Failed attempts are rate-limited.
 *   - With CONNECTOME_MCP_AUTH_DISABLED=true (local experiments only) the page
 *     is served without sign-in, like the MCP endpoint itself.
 *
 * Content (no secrets):
 *   - Per-surface cards (Claude Code, Claude apps, ChatGPT, Gemini) with copy
 *     buttons. The token is NEVER rendered: commands reference the
 *     $CONNECTOME_MCP_TOKEN shell variable instead.
 *   - A real, scannable QR code (qrcode-generator, MIT) for the public
 *     connector URL, rendered server-side as SVG.
 *   - Live status from `tulvin doctor`, fetched from /setup/status; any
 *     occurrence of the token in that JSON is redacted before it is sent.
 *
 * Security headers on every response: a strict CSP (default-src 'self', no
 * 'unsafe-inline' — script and style are static assets under /setup/assets/),
 * frame-ancestors 'none', X-Frame-Options DENY, X-Content-Type-Options nosniff,
 * Referrer-Policy no-referrer, Cache-Control no-store.
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import qrcode from 'qrcode-generator';
import type { AuthOptions } from './auth';

// ── QR code ──────────────────────────────────────────────────────────────────

/**
 * The QR module matrix for `text` (byte mode, UTF-8, error correction M,
 * smallest version that fits). `true` = dark module. No quiet zone.
 */
export function qrMatrix(text: string): boolean[][] {
  const qr = qrcode(0, 'M');
  // qrcode-generator's default byte conversion keeps the low 8 bits of each
  // UTF-16 code unit. Feed it UTF-8 bytes, one per char, so non-ASCII survives.
  const utf8 = Array.from(new TextEncoder().encode(text), (b) => String.fromCharCode(b)).join('');
  qr.addData(utf8, 'Byte');
  qr.make();
  const n = qr.getModuleCount();
  const rows: boolean[][] = [];
  for (let r = 0; r < n; r++) {
    const row: boolean[] = [];
    for (let c = 0; c < n; c++) row.push(qr.isDark(r, c));
    rows.push(row);
  }
  return rows;
}

/** A scannable QR code for `text` as an SVG string (4-module quiet zone). */
export function qrSvg(text: string, size = 200): string {
  const m = qrMatrix(text);
  const quiet = 4;
  const dim = m.length + quiet * 2;
  let d = '';
  // One rectangle per horizontal run of dark modules.
  for (let r = 0; r < m.length; r++) {
    for (let c = 0; c < m.length; ) {
      if (!m[r][c]) { c++; continue; }
      let len = 1;
      while (c + len < m.length && m[r][c + len]) len++;
      d += `M${c + quiet} ${r + quiet}h${len}v1h-${len}z`;
      c += len;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${dim} ${dim}" shape-rendering="crispEdges" role="img" aria-label="QR code: ${esc(text)}"><rect width="${dim}" height="${dim}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}

// ── page config ───────────────────────────────────────────────────────────────

export interface SetupPageConfig {
  /** The private, token-protected MCP endpoint URL. */
  mcpUrl: string;
  /** The public OAuth connector URL (the public listener's /mcp). Shown only when set. */
  publicMcpUrl?: string;
}

/** What /setup/status returns (a `tulvin doctor` report, or a subset of it). */
export interface SetupStatusReport {
  pass: boolean;
  /** False when some check could not be measured. Optional for older reports. */
  complete?: boolean;
  checks: Array<{ id: string; label: string; status: 'pass' | 'fail' | 'off' | 'unmeasured'; detail?: string; hint?: string }>;
}

export interface SetupHandlerOptions {
  /**
   * The private MCP URL to show. Omitted → derived per request from the URL
   * the browser used to reach /setup (same listener, so the same host:port).
   */
  mcpUrl?: string;
  /** The public OAuth connector URL. Shown only when set. */
  publicMcpUrl?: string;
  /** The same auth options the private MCP listener uses. */
  auth: AuthOptions;
  /** Produces the live status; omitted → /setup/status reports it unavailable. */
  status?: () => Promise<SetupStatusReport>;
  /** Session cookie lifetime. Default 15 minutes. */
  sessionTtlMs?: number;
  /** Cache the status this long. Default 30 s. */
  statusCacheMs?: number;
  /** Failed sign-ins allowed per minute before 429. Default 10. */
  maxFailedLoginsPerMinute?: number;
  now?: () => number;
}

// ── HTML ──────────────────────────────────────────────────────────────────────

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

type Step = { label: string; copy?: string; qr?: string; note?: string };

const NEEDS_PUBLIC = 'Requires the public listener: set CONNECTOME_OAUTH_ENABLED=on and CONNECTOME_PUBLIC_URL in .env, then restart.';
const VENDOR_NOTE = "Where to paste it moves between app versions: check the vendor's current help page for adding a custom connector.";

export function renderSetupPage(config: SetupPageConfig): string {
  const { mcpUrl, publicMcpUrl } = config;

  const claudeCodeSnippet =
    `claude mcp add --transport http connectome ${mcpUrl} \\\n  --header "Authorization: Bearer $CONNECTOME_MCP_TOKEN"`;
  const doorbellText = 'Read identity:// and follow the instructions it returns.';

  const surfaces: Array<{ id: string; title: string; status: 'primary' | 'ready' | 'needs-public'; steps: Step[] }> = [
    {
      id: 'claude-code',
      title: 'Claude Code',
      status: 'primary',
      steps: [
        { note: 'Run in a shell where CONNECTOME_MCP_TOKEN is set (for example: set -a; . ./.env; set +a). This page never shows the token.', label: '' },
        { label: 'Add the MCP connector', copy: claudeCodeSnippet },
        {
          label: 'Optional: the Claude Code plugin, if this checkout ships one (.claude-plugin/marketplace.json)',
          copy: 'claude plugin marketplace add ./ && claude plugin install tulvin@tulvin',
        },
        { label: 'Verify', copy: 'bun run doctor' },
      ],
    },
    {
      id: 'claude-apps',
      title: 'Claude apps (web / desktop / mobile)',
      status: publicMcpUrl ? 'ready' : 'needs-public',
      steps: publicMcpUrl
        ? [
            { label: 'Connector name', copy: 'Tulvin' },
            { label: 'Connector URL', copy: publicMcpUrl },
            { label: '', note: VENDOR_NOTE },
            { label: 'Start prompt', copy: doorbellText },
            { label: 'QR code for the connector URL (scan with your phone)', qr: publicMcpUrl },
          ]
        : [{ label: '', note: NEEDS_PUBLIC }],
    },
    {
      id: 'chatgpt',
      title: 'ChatGPT',
      status: publicMcpUrl ? 'ready' : 'needs-public',
      steps: publicMcpUrl
        ? [
            { label: 'Connector name', copy: 'Tulvin' },
            { label: 'Connector URL', copy: publicMcpUrl },
            { label: 'Clients that register themselves need dynamic client registration in .env', copy: 'CONNECTOME_OAUTH_DCR=on' },
            { label: '', note: VENDOR_NOTE },
          ]
        : [{ label: '', note: NEEDS_PUBLIC }],
    },
    {
      id: 'gemini',
      title: 'Gemini',
      status: publicMcpUrl ? 'ready' : 'needs-public',
      steps: publicMcpUrl
        ? [
            { label: 'Connector URL', copy: publicMcpUrl },
            { label: '', note: "For the Gemini command-line tool, check `gemini mcp add --help` for the HTTP-transport syntax; flag names differ between versions. " + VENDOR_NOTE },
          ]
        : [{ label: '', note: NEEDS_PUBLIC }],
    },
  ];

  const surfaceCards = surfaces
    .map((s) => {
      const steps = s.steps
        .map((step) => {
          if (step.qr) {
            return `
      <div class="step">
        <div class="step-label">${esc(step.label)}</div>
        <div class="qr">${qrSvg(step.qr, 200)}</div>
      </div>`;
          }
          if (step.note) {
            return `
      <div class="step"><div class="step-note">${esc(step.note)}</div></div>`;
          }
          return `
      <div class="step">
        <div class="step-label">${esc(step.label)}</div>
        <div class="copy-row">
          <code class="copy-code">${esc(step.copy ?? '')}</code>
          <button type="button" class="copy-btn" data-copy="${esc(step.copy ?? '')}">Copy</button>
        </div>
      </div>`;
        })
        .join('');
      const badge =
        s.status === 'primary' ? '<span class="badge primary">Primary</span>' :
        s.status === 'ready' ? '<span class="badge ready">Ready</span>' :
        '<span class="badge warn">Needs setup</span>';
      return `
  <section class="card" id="${esc(s.id)}">
    <h2>${esc(s.title)} ${badge}</h2>
    <div class="steps">${steps}
    </div>
  </section>`;
    })
    .join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Tulvin Setup</title>
<link rel="stylesheet" href="/setup/assets/setup.css">
<script src="/setup/assets/setup.js" defer></script>
</head>
<body>
<h1>Tulvin Setup</h1>
<p class="subtitle">Connect the memory server to your surfaces.</p>
${surfaceCards}

<section class="card status-section">
  <h2>Live status <button type="button" class="refresh-btn" id="refresh-status">Refresh</button></h2>
  <div id="status-list"><em class="muted">Loading…</em></div>
</section>
</body>
</html>`;
}

function renderLoginPage(error?: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Tulvin Setup — sign in</title>
<link rel="stylesheet" href="/setup/assets/setup.css">
</head>
<body>
<h1>Tulvin Setup</h1>
<section class="card">
  <h2>Sign in</h2>
  <p class="subtitle">Paste the server token (CONNECTOME_MCP_TOKEN from .env). It is checked once and never shown again; a 15-minute session cookie keeps you signed in.</p>
  ${error ? `<p class="step-note">${esc(error)}</p>` : ''}
  <form method="post" action="/setup/login" autocomplete="off">
    <input type="password" name="token" class="token-input" aria-label="Server token" required autofocus>
    <button type="submit" class="copy-btn">Sign in</button>
  </form>
</section>
</body>
</html>`;
}

// ── static assets (served from /setup/assets/, so the CSP needs no 'unsafe-inline') ──

export const SETUP_CSS = `:root {
  --bg: #0f1117; --card: #1a1d2e; --accent: #7c6af7; --ok: #4ade80; --warn: #facc15; --bad: #f87171; --text: #e2e8f0; --muted: #94a3b8;
  --radius: 8px; --mono: ui-monospace, 'SF Mono', Menlo, Consolas, monospace;
}
* { box-sizing: border-box; margin: 0; padding: 0; }
body { background: var(--bg); color: var(--text); font-family: system-ui, sans-serif; padding: 2rem; max-width: 900px; margin: 0 auto; }
h1 { font-size: 1.6rem; color: var(--accent); margin-bottom: 0.4rem; }
.subtitle { color: var(--muted); margin-bottom: 1.5rem; font-size: 0.9rem; }
.muted { color: var(--muted); }
.card { background: var(--card); border-radius: var(--radius); padding: 1.5rem; margin-bottom: 1.5rem; }
h2 { font-size: 1.1rem; margin-bottom: 1rem; display: flex; align-items: center; gap: 0.5rem; }
.badge { font-size: 0.72rem; padding: 0.15rem 0.5rem; border-radius: 999px; font-weight: 600; }
.badge.primary { background: var(--accent); color: #fff; }
.badge.ready { background: var(--ok); color: #000; }
.badge.warn { background: var(--warn); color: #000; }
.steps { display: flex; flex-direction: column; gap: 1rem; }
.step-label { font-size: 0.85rem; color: var(--muted); margin-bottom: 0.4rem; }
.step-note { font-size: 0.85rem; color: var(--warn); }
.copy-row { display: flex; gap: 0.5rem; align-items: flex-start; flex-wrap: wrap; }
.copy-code { background: #0d0f1a; padding: 0.6rem 0.8rem; border-radius: 4px; font-family: var(--mono); font-size: 0.8rem; white-space: pre-wrap; word-break: break-all; flex: 1; color: #c4b5fd; }
.copy-btn { background: var(--accent); color: #fff; border: none; border-radius: 4px; padding: 0.4rem 0.8rem; cursor: pointer; font-size: 0.8rem; white-space: nowrap; flex-shrink: 0; }
.copy-btn:hover { opacity: 0.85; }
.copy-btn.copied { background: var(--ok); color: #000; }
.token-input { background: #0d0f1a; color: var(--text); border: 1px solid var(--muted); border-radius: 4px; padding: 0.5rem; width: 100%; margin: 0.5rem 0 1rem; font-family: var(--mono); }
.qr { width: 200px; background: #fff; border-radius: 4px; }
.qr svg { display: block; width: 100%; height: auto; }
.status-row { display: flex; align-items: center; gap: 0.6rem; padding: 0.4rem 0; font-size: 0.85rem; border-bottom: 1px solid #252842; flex-wrap: wrap; }
.status-row:last-child { border-bottom: none; }
.status-icon { font-size: 1rem; width: 1rem; }
.status-icon.pass { color: var(--ok); }
.status-icon.fail { color: var(--bad); }
.status-icon.off { color: var(--muted); }
.status-icon.unmeasured { color: var(--warn); }
.status-hint { color: var(--warn); font-size: 0.75rem; }
.status-error { color: var(--bad); }
.refresh-btn { background: none; border: 1px solid var(--muted); color: var(--muted); border-radius: 4px; padding: 0.3rem 0.7rem; cursor: pointer; font-size: 0.8rem; }
.refresh-btn:hover { border-color: var(--accent); color: var(--accent); }
`;

// Builds every status row with textContent — server strings are never parsed as HTML.
export const SETUP_JS = `'use strict';
(function () {
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  document.querySelectorAll('.copy-btn[data-copy]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var text = btn.getAttribute('data-copy') || '';
      navigator.clipboard.writeText(text).then(function () {
        var orig = btn.textContent;
        btn.textContent = 'Copied!';
        btn.classList.add('copied');
        setTimeout(function () { btn.textContent = orig; btn.classList.remove('copied'); }, 1500);
      }, function () {});
    });
  });

  var list = document.getElementById('status-list');
  function render(report) {
    list.replaceChildren();
    if (!report || !Array.isArray(report.checks)) {
      list.appendChild(el('em', 'muted', (report && report.note) || 'Live status unavailable.'));
      return;
    }
    report.checks.forEach(function (c) {
      var row = el('div', 'status-row');
      // Anything that is not a known state is shown as "not checked", never as fine.
      var st = c.status === 'pass' || c.status === 'fail' || c.status === 'off' ? c.status : 'unmeasured';
      row.appendChild(el('span', 'status-icon ' + st, st === 'pass' ? '\\u2713' : st === 'fail' ? '\\u2717' : st === 'off' ? '\\u00b7' : '?'));
      row.appendChild(el('span', '', String(c.label || c.id || '') + (st === 'off' ? ' (off)' : st === 'unmeasured' ? ' (not checked)' : '')));
      if ((st === 'fail' || st === 'unmeasured') && c.hint) row.appendChild(el('span', 'status-hint', '\\u2192 ' + String(c.hint)));
      list.appendChild(row);
    });
  }
  function refresh() {
    if (!list) return;
    list.replaceChildren(el('em', 'muted', 'Loading\\u2026'));
    fetch('/setup/status', { headers: { Accept: 'application/json' }, credentials: 'same-origin' })
      .then(function (res) {
        if (res.status === 401) { window.location.assign('/setup'); throw new Error('signed out'); }
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(render)
      .catch(function (e) {
        list.replaceChildren(el('em', 'status-error', 'Could not load status: ' + e.message));
      });
  }
  var btn = document.getElementById('refresh-status');
  if (btn) btn.addEventListener('click', refresh);
  refresh();
  setInterval(refresh, 30000);
})();
`;

// ── security headers ──────────────────────────────────────────────────────────

export const SETUP_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

function securityHeaders(contentType: string, extra: Record<string, string> = {}): Headers {
  return new Headers({
    'Content-Type': contentType,
    'Content-Security-Policy': SETUP_CSP,
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
    ...extra,
  });
}

// ── route handler ─────────────────────────────────────────────────────────────

const COOKIE = 'tulvin_setup';

function sha256(s: string): Buffer {
  return createHash('sha256').update(s, 'utf8').digest();
}

/** Constant-time string comparison (hash both sides so lengths always match). */
function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(sha256(a), sha256(b));
}

function readCookie(req: Request, name: string): string | undefined {
  const raw = req.headers.get('cookie');
  if (!raw) return undefined;
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}

/**
 * The /setup routes. Returns null for any path it does not own, so start.ts
 * falls through to the MCP handler:
 *
 *   fetch: async (req) => (await setup(req)) ?? mcp.handler(req)
 */
export function makeSetupHandler(opts: SetupHandlerOptions): (req: Request) => Promise<Response | null> {
  const now = opts.now ?? Date.now;
  const ttl = opts.sessionTtlMs ?? 15 * 60_000;
  const statusCacheMs = opts.statusCacheMs ?? 30_000;
  const maxFails = opts.maxFailedLoginsPerMinute ?? 10;
  const authDisabled = opts.auth.disabled ?? process.env.CONNECTOME_MCP_AUTH_DISABLED === 'true';
  const token = (): string | undefined => opts.auth.token ?? process.env.CONNECTOME_MCP_TOKEN;

  const fixedPage = opts.mcpUrl ? renderSetupPage({ mcpUrl: opts.mcpUrl, publicMcpUrl: opts.publicMcpUrl }) : null;
  const pageFor = (url: URL): string => {
    if (fixedPage) return fixedPage;
    // url.host comes from the Host header; accept only a plain host[:port].
    const host = /^[A-Za-z0-9.\-]+(:\d{1,5})?$|^\[[0-9A-Fa-f:.]+\](:\d{1,5})?$/.test(url.host) ? url.host : 'localhost';
    return renderSetupPage({ mcpUrl: `${url.protocol}//${host}/mcp`, publicMcpUrl: opts.publicMcpUrl });
  };
  const sessions = new Map<string, number>(); // session id → expiry
  let fails: number[] = [];
  let cached: { at: number; body: string } | null = null;

  const pruneSessions = () => {
    const t = now();
    for (const [id, exp] of sessions) if (exp <= t) sessions.delete(id);
    // Hard cap: drop the oldest when someone mints many sessions.
    while (sessions.size > 64) sessions.delete(sessions.keys().next().value as string);
  };

  const authorized = (req: Request): boolean => {
    if (authDisabled) return true;
    const t = token();
    if (!t) return false;
    const header = req.headers.get('authorization');
    if (header && safeEqual(header, `Bearer ${t}`)) return true;
    const sid = readCookie(req, COOKIE);
    if (!sid) return false;
    pruneSessions();
    const exp = sessions.get(sid);
    return exp !== undefined && exp > now();
  };

  const redact = (body: string): string => {
    const t = token();
    return t && t.length >= 8 ? body.split(t).join('[redacted]') : body;
  };

  const html = (body: string, status = 200, extra: Record<string, string> = {}) =>
    new Response(body, { status, headers: securityHeaders('text/html; charset=utf-8', extra) });
  const json = (body: string, status = 200) =>
    new Response(body, { status, headers: securityHeaders('application/json; charset=utf-8') });

  const sameOrigin = (req: Request): boolean => {
    const origin = req.headers.get('origin');
    if (!origin || origin === 'null') return origin === null; // a form post from an opaque origin is refused
    const host = req.headers.get('host') ?? new URL(req.url).host;
    try {
      return new URL(origin).host === host;
    } catch {
      return false;
    }
  };

  return async function handleSetup(req: Request): Promise<Response | null> {
    const url = new URL(req.url);
    const path = url.pathname;
    if (path !== '/setup' && !path.startsWith('/setup/')) return null;

    if (path === '/setup/assets/setup.css' && req.method === 'GET') {
      return new Response(SETUP_CSS, { headers: securityHeaders('text/css; charset=utf-8') });
    }
    if (path === '/setup/assets/setup.js' && req.method === 'GET') {
      return new Response(SETUP_JS, { headers: securityHeaders('text/javascript; charset=utf-8') });
    }

    if (path === '/setup' && req.method === 'GET') {
      return authorized(req) ? html(pageFor(url)) : html(renderLoginPage());
    }

    if (path === '/setup/login' && req.method === 'POST') {
      if (authDisabled) return new Response(null, { status: 303, headers: securityHeaders('text/plain', { Location: '/setup' }) });
      if (!sameOrigin(req)) return html(renderLoginPage('Cross-origin sign-in refused.'), 403);
      const t = now();
      fails = fails.filter((f) => f > t - 60_000);
      if (fails.length >= maxFails) return html(renderLoginPage('Too many failed attempts. Wait a minute.'), 429);
      const expected = token();
      let supplied = '';
      try {
        const form = await req.formData();
        supplied = String(form.get('token') ?? '').trim();
      } catch {
        /* empty or malformed body → treated as a wrong token */
      }
      if (!expected || !supplied || !safeEqual(supplied, expected)) {
        fails.push(t);
        return html(renderLoginPage('That token is not correct.'), 401);
      }
      pruneSessions();
      const sid = randomBytes(32).toString('base64url');
      sessions.set(sid, t + ttl);
      const secure = url.protocol === 'https:' || req.headers.get('x-forwarded-proto') === 'https' ? '; Secure' : '';
      return new Response(null, {
        status: 303,
        headers: securityHeaders('text/plain', {
          Location: '/setup',
          'Set-Cookie': `${COOKIE}=${sid}; HttpOnly; SameSite=Strict; Path=/setup; Max-Age=${Math.floor(ttl / 1000)}${secure}`,
        }),
      });
    }

    if (path === '/setup/status' && req.method === 'GET') {
      if (!authorized(req)) return json(JSON.stringify({ error: 'unauthorized' }), 401);
      if (!opts.status) return json(JSON.stringify({ note: 'Live status is not available on this server.' }));
      if (cached && now() - cached.at < statusCacheMs) return json(cached.body);
      try {
        const report = await opts.status();
        const body = redact(JSON.stringify({
          pass: report.pass,
          checks: report.checks.map(({ id, label, status, detail, hint }) => ({ id, label, status, detail, hint })),
        }));
        cached = { at: now(), body };
        return json(body);
      } catch (e) {
        return json(redact(JSON.stringify({ note: `Status check failed: ${(e as Error).message}` })), 500);
      }
    }

    return new Response('Not found', { status: 404, headers: securityHeaders('text/plain; charset=utf-8') });
  };
}

/** True when CONNECTOME_SETUP_PAGE is exactly "on" (default off). */
export function setupPageEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.CONNECTOME_SETUP_PAGE === 'on';
}
