#!/usr/bin/env bun
/**
 * Renders the README panels in docs/panels/src/panels.html to docs/assets/<id>.png.
 *
 * Each panel is 1012 CSS px wide (GitHub's README column) and is captured at
 * deviceScaleFactor 2, so on GitHub its text shows at the size it was designed
 * for and stays sharp on high-density screens. The height comes from the
 * content: the element itself is screenshotted, so there is no dead space.
 * Each panel is rendered twice, for GitHub's light and dark themes, with a
 * transparent background, so it sits directly on the page; the README picks
 * the right one with <picture> and prefers-color-scheme.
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
const THEMES = [
  { theme: 'light', dir: outDir },
  { theme: 'dark', dir: join(outDir, 'dark') },
];

const PANELS = ['hero', 'architecture', 'mechanisms', 'footer'];
const requested = process.argv.slice(2).filter(a => !a.startsWith('--'));
const panels = requested.length ? PANELS.filter(p => requested.includes(p)) : PANELS;

mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1012, height: 800 }, deviceScaleFactor: 2 });
  for (const id of panels) {
    for (const { theme, dir } of THEMES) {
      mkdirSync(dir, { recursive: true });
      await page.goto(`${source}?p=${id}&theme=${theme}`, { waitUntil: 'networkidle' });
      await page.evaluate(() => document.fonts.ready);
      const el = await page.$(`#${id}`);
      if (!el) throw new Error(`panel #${id} not found in panels.html`);
      const out = join(dir, `${id}.png`);
      await el.screenshot({ path: out, omitBackground: true });
      const box = await el.boundingBox();
      console.log(`✓ ${id} (${theme})  ${box?.width}×${Math.round(box?.height ?? 0)} CSS px → ${out}`);
    }
  }
} finally {
  await browser.close();
}
