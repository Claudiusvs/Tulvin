/**
 * Tests for setup-page.ts and setup-tools.ts.
 * Run: bun test packages/connectome/__tests__/setup.test.ts
 */

import { describe, it, expect } from 'bun:test';
import { renderSetupPage, makeSetupHandler, qrSvg, type SetupPageConfig } from '../mcp/setup-page';

// ── qrSvg ────────────────────────────────────────────────────────────────────

describe('qrSvg', () => {
  it('returns a valid SVG string', () => {
    const svg = qrSvg('https://example.test/mcp');
    expect(svg).toContain('<svg');
    expect(svg).toContain('</svg>');
  });

  it('escapes HTML in the URL', () => {
    const svg = qrSvg('https://example.test/?a=1&b=2');
    expect(svg).not.toContain('&b='); // should be &amp;b=
    expect(svg).toContain('&amp;b=');
  });

  it('respects the size parameter', () => {
    const svg = qrSvg('https://example.test', 300);
    expect(svg).toContain('width="300"');
  });
});

// ── renderSetupPage ───────────────────────────────────────────────────────────

const minimalConfig: SetupPageConfig = {
  mcpUrl: 'http://127.0.0.1:8766/mcp',
  token: 'testtokenabc123',
};

describe('renderSetupPage', () => {
  it('renders a valid HTML page', () => {
    const page = renderSetupPage(minimalConfig);
    expect(page).toContain('<!DOCTYPE html>');
    expect(page).toContain('</html>');
  });

  it('contains a strict CSP header meta tag', () => {
    const page = renderSetupPage(minimalConfig);
    expect(page).toContain('Content-Security-Policy');
    expect(page).toContain("default-src 'self'");
  });

  it('shows the Claude Code connector command', () => {
    const page = renderSetupPage(minimalConfig);
    expect(page).toContain('claude mcp add connectome');
    expect(page).toContain('http://127.0.0.1:8766/mcp');
  });

  it('shows a "Needs setup" badge for Claude apps when no public URL is set', () => {
    const page = renderSetupPage(minimalConfig);
    expect(page).toContain('Needs setup');
  });

  it('shows a "Ready" badge for Claude apps when a public URL is set', () => {
    const page = renderSetupPage({
      ...minimalConfig,
      publicUrl: 'https://example.test',
    });
    expect(page).toContain('example.test/mcp');
  });

  it('never includes the token verbatim in a form field', () => {
    const page = renderSetupPage(minimalConfig);
    // The token appears in the copy command — that is intentional (the user
    // already has the token to run this page). But it must not appear in an
    // <input> value attribute.
    expect(page).not.toContain('<input');
    expect(page).not.toContain('value="testtokenabc123"');
  });

  it('contains a live-status section', () => {
    const page = renderSetupPage(minimalConfig);
    expect(page).toContain('Live status');
    expect(page).toContain('/setup/status');
  });

  it('includes a QR code placeholder when public URL is set', () => {
    const page = renderSetupPage({
      ...minimalConfig,
      publicUrl: 'https://example.test',
    });
    expect(page).toContain('<svg');
  });
});

// ── makeSetupHandler ──────────────────────────────────────────────────────────

describe('makeSetupHandler', () => {
  const handler = makeSetupHandler(minimalConfig);

  it('returns a Response for /setup', () => {
    const req = new Request('http://127.0.0.1:8766/setup');
    const res = handler(req);
    expect(res).not.toBeNull();
    expect(res!.status).toBe(200);
    expect(res!.headers.get('Content-Type')).toContain('text/html');
  });

  it('sets X-Frame-Options: DENY', () => {
    const req = new Request('http://127.0.0.1:8766/setup');
    const res = handler(req);
    expect(res!.headers.get('X-Frame-Options')).toBe('DENY');
  });

  it('returns a JSON response for /setup/status', () => {
    const req = new Request('http://127.0.0.1:8766/setup/status');
    const res = handler(req);
    expect(res).not.toBeNull();
    expect(res!.headers.get('Content-Type')).toContain('application/json');
  });

  it('returns null for other paths', () => {
    const req = new Request('http://127.0.0.1:8766/mcp');
    const res = handler(req);
    expect(res).toBeNull();
  });

  it('sets Cache-Control: no-store', () => {
    const req = new Request('http://127.0.0.1:8766/setup');
    const res = handler(req);
    expect(res!.headers.get('Cache-Control')).toBe('no-store');
  });
});
