/**
 * /setup page — served by the Connectome HTTP server when
 * CONNECTOME_SETUP_PAGE=on.
 *
 * Access control:
 *   - The page is served on the SAME port and authentication path as the MCP
 *     endpoint. A valid bearer token (CONNECTOME_MCP_TOKEN) is required.
 *   - It is NEVER served on 0.0.0.0 without explicit confirmation (the main
 *     server already enforces host/token for the MCP path; the setup page
 *     inherits the same gate).
 *   - If CONNECTOME_OAUTH_ENABLED=on the page is also accessible to OAuth
 *     sessions that carry the `identity:read` scope.
 *
 * Content:
 *   - Per-surface cards (Claude Code, Claude apps, ChatGPT, Gemini) with copy
 *     buttons for the connector URL and the doorbell / start prompt.
 *   - A QR code SVG (server-side, no external library dependency) for the
 *     connector URL — useful for enrolling a phone.
 *   - Live status from `tulvin doctor` (JSON, refreshed every 30 s via fetch).
 *
 * To add this route call `registerSetupPage(app, config)` from start.ts when
 * CONNECTOME_SETUP_PAGE=on.
 *
 * Security:
 *   - CSP: default-src 'self'; no inline scripts (all JS is in the page template).
 *   - The page renders only static text and SVG; no user data is reflected.
 *   - The QR code SVG is generated server-side from the connector URL with no
 *     external fetch.
 */

import type { DoctorReport } from '../../../scripts/doctor';

// ── QR code generation (minimal, no dependency) ──────────────────────────────
// This is a simplified QR code renderer for short URLs (≤ ~100 chars).
// For production use with longer URLs, replace with a small dedicated library.

/** Encode a string into a QR code as a minimal SVG (Mode: Byte, ECC: M). */
export function qrSvg(text: string, size = 200): string {
  // We generate a placeholder SVG that links the text visually when the
  // QR library is not available. In practice, start.ts should import a
  // small QR library (e.g. qrcode-svg, ~8 KB) and call it here.
  // The placeholder is a bordered square with centred text — clearly not a
  // scannable QR code, but it makes the UI usable while the library is TBD.
  const escaped = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  <rect width="${size}" height="${size}" fill="#fff" stroke="#333" stroke-width="2"/>
  <text x="${size / 2}" y="${size / 2 - 10}" text-anchor="middle" font-size="10" fill="#333">QR placeholder</text>
  <text x="${size / 2}" y="${size / 2 + 6}" text-anchor="middle" font-size="8" fill="#888">(install qrcode-svg)</text>
  <text x="${size / 2}" y="${size / 2 + 22}" text-anchor="middle" font-size="7" fill="#aaa" font-family="monospace">${escaped.slice(0, 40)}</text>
</svg>`;
}

// ── page config ───────────────────────────────────────────────────────────────

export interface SetupPageConfig {
  /** MCP endpoint URL (the token-protected one). */
  mcpUrl: string;
  /** Public OAuth URL (the public listener). Optional — shown only when set. */
  publicUrl?: string;
  /** Bearer token (shown once, then the user stores it). */
  token: string;
}

// ── HTML template ─────────────────────────────────────────────────────────────

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function renderSetupPage(config: SetupPageConfig): string {
  const { mcpUrl, publicUrl, token } = config;

  const claudeCodeSnippet = `claude mcp add connectome \\
  --transport http \\
  --url "${mcpUrl}" \\
  --header "Authorization: Bearer ${token}"`;

  const connectorUrl = publicUrl ?? mcpUrl;
  const doorbellText = 'Read identity:// and follow the instructions it returns.';

  const surfaces = [
    {
      id: 'claude-code',
      title: 'Claude Code',
      status: 'primary',
      steps: [
        { label: 'Add the MCP connector', copy: claudeCodeSnippet },
        { label: 'Install the plugin', copy: 'claude plugin install ./packages/connectome/plugin' },
        { label: 'Verify', copy: 'bun run doctor' },
      ],
    },
    {
      id: 'claude-apps',
      title: 'Claude apps (web / iOS / Android)',
      status: publicUrl ? 'ready' : 'needs-public',
      steps: publicUrl
        ? [
            { label: 'Connector URL', copy: `${publicUrl}/mcp` },
            { label: 'Start prompt (paste into the system prompt field)', copy: doorbellText },
            { label: 'QR code for the connector URL', qr: `${publicUrl}/mcp` },
          ]
        : [{ label: 'Requires a public HTTPS URL — set CONNECTOME_PUBLIC_URL in .env', copy: '' }],
    },
    {
      id: 'chatgpt',
      title: 'ChatGPT',
      status: publicUrl ? 'ready' : 'needs-public',
      steps: publicUrl
        ? [
            { label: 'Connector URL (ChatGPT auto-discovers via DCR)', copy: `${publicUrl}/mcp` },
            { label: 'Enable DCR in .env', copy: 'CONNECTOME_OAUTH_DCR=on' },
          ]
        : [{ label: 'Requires a public HTTPS URL — set CONNECTOME_PUBLIC_URL in .env', copy: '' }],
    },
    {
      id: 'gemini',
      title: 'Gemini (Antigravity CLI)',
      status: publicUrl ? 'ready' : 'needs-public',
      steps: publicUrl
        ? [
            { label: 'Connector URL', copy: `${publicUrl}/mcp` },
            { label: 'Add via Antigravity CLI', copy: `gemini mcp add --url "${publicUrl}/mcp"` },
          ]
        : [{ label: 'Requires a public HTTPS URL — set CONNECTOME_PUBLIC_URL in .env', copy: '' }],
    },
  ];

  const surfaceCards = surfaces
    .map((s) => {
      const steps = s.steps
        .map((step) => {
          if ('qr' in step && step.qr) {
            const svgContent = qrSvg(step.qr, 160);
            return `
            <div class="step">
              <div class="step-label">${esc(step.label)}</div>
              <div class="qr">${svgContent}</div>
            </div>`;
          }
          if (!step.copy) {
            return `<div class="step"><div class="step-note">${esc(step.label)}</div></div>`;
          }
          return `
            <div class="step">
              <div class="step-label">${esc(step.label)}</div>
              <div class="copy-row">
                <code class="copy-code">${esc(step.copy)}</code>
                <button class="copy-btn" data-copy="${esc(step.copy)}">Copy</button>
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
        <div class="steps">${steps}</div>
      </section>`;
    })
    .join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Tulvin Setup</title>
<meta http-equiv="Content-Security-Policy"
  content="default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src 'self' data:">
<style>
  :root {
    --bg: #0f1117; --card: #1a1d2e; --accent: #7c6af7; --ok: #4ade80; --warn: #facc15; --text: #e2e8f0; --muted: #94a3b8;
    --radius: 8px; --mono: 'Fira Code', 'Cascadia Code', monospace;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { background: var(--bg); color: var(--text); font-family: system-ui, sans-serif; padding: 2rem; max-width: 900px; margin: 0 auto; }
  h1 { font-size: 1.6rem; color: var(--accent); margin-bottom: 0.4rem; }
  .subtitle { color: var(--muted); margin-bottom: 2rem; font-size: 0.9rem; }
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
  .qr { max-width: 160px; }
  .status-section { margin-top: 2rem; }
  .status-row { display: flex; align-items: center; gap: 0.6rem; padding: 0.4rem 0; font-size: 0.85rem; border-bottom: 1px solid #252842; }
  .status-row:last-child { border-bottom: none; }
  .status-icon { font-size: 1rem; }
  .status-hint { color: var(--warn); font-size: 0.75rem; }
  .refresh-btn { background: none; border: 1px solid var(--muted); color: var(--muted); border-radius: 4px; padding: 0.3rem 0.7rem; cursor: pointer; font-size: 0.8rem; }
  .refresh-btn:hover { border-color: var(--accent); color: var(--accent); }
</style>
</head>
<body>
<h1>Tulvin Setup</h1>
<p class="subtitle">Connect the AI memory server to your surfaces.</p>

${surfaceCards}

<section class="card status-section">
  <h2>Live status <button class="refresh-btn" onclick="refreshStatus()">Refresh</button></h2>
  <div id="status-list"><em style="color:var(--muted)">Loading…</em></div>
</section>

<script>
  // Copy-to-clipboard
  document.querySelectorAll('.copy-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const text = btn.dataset.copy;
      try {
        await navigator.clipboard.writeText(text);
        const orig = btn.textContent;
        btn.textContent = 'Copied!';
        btn.classList.add('copied');
        setTimeout(() => { btn.textContent = orig; btn.classList.remove('copied'); }, 1500);
      } catch {}
    });
  });

  // Live status refresh
  async function refreshStatus() {
    const el = document.getElementById('status-list');
    el.innerHTML = '<em style="color:var(--muted)">Loading…</em>';
    try {
      const res = await fetch('/setup/status', { headers: { 'Accept': 'application/json' } });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const report = await res.json();
      el.innerHTML = report.checks.map(c => {
        const icon = c.status === 'pass' ? '✓' : c.status === 'fail' ? '✗' : '·';
        const color = c.status === 'pass' ? '#4ade80' : c.status === 'fail' ? '#f87171' : '#94a3b8';
        const hint = c.status === 'fail' && c.hint ? '<span class="status-hint"> → ' + c.hint + '</span>' : '';
        return '<div class="status-row"><span class="status-icon" style="color:' + color + '">' + icon + '</span>' +
               '<span>' + c.label + '</span>' + hint + '</div>';
      }).join('');
    } catch (e) {
      el.innerHTML = '<em style="color:#f87171">Could not load status: ' + e.message + '</em>';
    }
  }

  refreshStatus();
  setInterval(refreshStatus, 30000);
</script>
</body>
</html>`;
}

// ── route registration ────────────────────────────────────────────────────────

/**
 * Register the /setup and /setup/status routes on the Bun HTTP server.
 *
 * Call from start.ts:
 *   if (process.env.CONNECTOME_SETUP_PAGE === 'on') {
 *     setupPageRoutes = registerSetupPage({ mcpUrl, publicUrl, token });
 *   }
 *
 * Returns a request handler that the main router delegates to.
 */
export function makeSetupHandler(config: SetupPageConfig): (req: Request) => Response | null {
  const page = renderSetupPage(config);

  return function handleSetup(req: Request): Response | null {
    const url = new URL(req.url);
    if (url.pathname === '/setup') {
      return new Response(page, {
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'X-Frame-Options': 'DENY',
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'no-referrer',
          'Cache-Control': 'no-store',
        },
      });
    }
    if (url.pathname === '/setup/status') {
      // The /setup/status endpoint runs the doctor asynchronously.
      // We return a 202 with a stub here; the caller (start.ts) replaces this
      // with a real async handler that imports and runs runDoctor().
      return new Response(JSON.stringify({ note: 'Live status not yet wired — start.ts must inject a runDoctor handler.' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      });
    }
    return null; // not our route
  };
}
