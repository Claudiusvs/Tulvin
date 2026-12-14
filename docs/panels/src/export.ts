#!/usr/bin/env bun
/**
 * Exports the README figures from their Claude Design boards to PNG, once per
 * GitHub theme, on a transparent background.
 *
 * Source of truth: the boards in docs/panels/src/boards/*.dc.html, copies of the
 * artboards in the "Tulvin GitHub README" Claude Design canvas. A board is plain
 * HTML inside <x-dc>; its <helmet> holds the fonts and the dark-theme colour
 * variables. This script lifts that HTML into a page, swaps in the light-theme
 * variables for the light export, and screenshots the board's root element at 2×.
 *
 * An <img data-export="seahorse"> is left out of the screenshot and its box is
 * written to <id>.box.json, so hero.py can composite the animated seahorse there.
 *
 * Usage: bun docs/panels/src/export.ts [board ...]   (default: every board)
 * Needs Playwright's Chromium: bunx playwright install chromium
 */
import { chromium } from 'playwright';
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');
const boardsDir = join(here, 'boards');
const LIGHT = `:root{--bg-dot:#ffffff;--ink:#1f2328;--body:#3f515b;--muted:#526570;--faint:#5f7580;--cyan:#097a95;--ice:#0a6f88;
  --line:rgba(11,136,166,.45);--rule:rgba(90,109,119,.34);--grid:rgba(90,109,119,.2);--card:rgba(11,136,166,.04);
  --dead:#7f9099;--glow:none}`;
const OUT = [
  { theme: 'light', dir: join(root, 'docs/assets') },
  { theme: 'dark', dir: join(root, 'docs/assets/dark') },
];

function page(src: string, theme: string): string {
  const helmet = src.match(/<helmet>([\s\S]*?)<\/helmet>/)?.[1] ?? '';
  const body = src.match(/<\/helmet>([\s\S]*?)<\/x-dc>/)?.[1] ?? '';
  return `<!doctype html><html><head><meta charset="utf-8">${helmet}
<style>html,body{margin:0;background:transparent!important}[data-export="seahorse"]{visibility:hidden}</style>
${theme === 'light' ? `<style>${LIGHT}</style>` : ''}</head><body>${body}</body></html>`;
}

const all = readdirSync(boardsDir).filter((f) => f.endsWith('.dc.html')).map((f) => basename(f, '.dc.html'));
const wanted = process.argv.slice(2);
const boards = wanted.length ? all.filter((b) => wanted.includes(b)) : all;

const browser = await chromium.launch({ headless: true });
try {
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 900 }, deviceScaleFactor: 2 });
  const tab = await ctx.newPage();
  for (const id of boards) {
    const src = readFileSync(join(boardsDir, `${id}.dc.html`), 'utf8');
    for (const { theme, dir } of OUT) {
      mkdirSync(dir, { recursive: true });
      await tab.setContent(page(src, theme), { waitUntil: 'networkidle' });
      await tab.evaluate(() => document.fonts.ready);
      const el = await tab.$('body > *');
      if (!el) throw new Error(`${id}: no root element`);
      // the hero's type layer is an intermediate; hero.py composites the animated seahorse onto it
      const out = join(dir, id === 'hero' ? 'hero-type.png' : `${id}.png`);
      await el.screenshot({ path: out, omitBackground: true });
      const box = await el.boundingBox();
      const slot = await tab.$('[data-export="seahorse"]');
      if (slot && theme === 'dark') {
        const s = await slot.boundingBox();
        writeFileSync(join(here, `${id}.box.json`), JSON.stringify({
          scale: 2, width: box!.width, height: box!.height,
          x: s!.x - box!.x, y: s!.y - box!.y, w: s!.width, h: s!.height,
        }));
      }
      console.log(`✓ ${id} (${theme}) ${box?.width}×${Math.round(box?.height ?? 0)} → ${out}`);
    }
  }
} finally {
  await browser.close();
}
