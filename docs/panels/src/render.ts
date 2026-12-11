#!/usr/bin/env bun
/**
 * Renders the README panels in docs/panels/src/panels.html to docs/assets/<id>.png.
 *
 * Each panel is 1012 CSS px wide (GitHub's README column) and is captured at
 * deviceScaleFactor 2, so on GitHub its text shows at the size it was designed
 * for and stays sharp on high-density screens. The height comes from the
 * content: the element itself is screenshotted, so there is no dead space.
 * Corners outside the rounded panel stay transparent, so one file works on
 * GitHub's light and dark themes alike.
 *
 * Usage:
 *   bun docs/panels/src/render.ts                 # all panels
 *   bun docs/panels/src/render.ts mechanisms      # one panel
 *
 * Needs Playwright's Chromium:  bunx playwright install chromium
 */

import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');
const source = `file://${resolve(here, 'panels.html')}`;
const outDir = resolve(root, 'docs/assets');

const PANELS = ['architecture', 'mechanisms', 'footer'];
const requested = process.argv.slice(2).filter(a => !a.startsWith('--'));
const panels = requested.length ? PANELS.filter(p => requested.includes(p)) : PANELS;

mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1012, height: 800 }, deviceScaleFactor: 2 });
  for (const id of panels) {
    await page.goto(`${source}?p=${id}`, { waitUntil: 'networkidle' });
    await page.evaluate(() => document.fonts.ready);
    const el = await page.$(`#${id}`);
    if (!el) throw new Error(`panel #${id} not found in panels.html`);
    const out = join(outDir, `${id}.png`);
    await el.screenshot({ path: out, omitBackground: true });
    const box = await el.boundingBox();
    console.log(`✓ ${id}  ${box?.width}×${Math.round(box?.height ?? 0)} CSS px → ${out}`);
  }
} finally {
  await browser.close();
}
