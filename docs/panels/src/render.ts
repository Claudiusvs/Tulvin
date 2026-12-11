#!/usr/bin/env bun
/**
 * Panel render script.
 *
 * Renders each panel in docs/panels/src/panel-template.html to PNG at 2024px
 * wide, writing both light (docs/assets/) and dark (docs/assets/dark/) variants.
 *
 * Usage:
 *   bun docs/panels/src/render.ts                   # render all panels
 *   bun docs/panels/src/render.ts stats engram       # render specific panels
 *   bun docs/panels/src/render.ts --dry-run          # list panels without rendering
 *
 * Requirements:
 *   bunx playwright install chromium --with-deps
 *   (or: npx playwright install chromium)
 */

import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dir = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dir, '../../..');
const templatePath = resolve(__dir, 'panel-template.html');

const PANELS = [
  { id: 'intro',              width: 2024, height: 600  },
  { id: 'stats',              width: 2024, height: 300  },
  { id: 'capabilities',       width: 2024, height: 912  },
  { id: 'architecture',       width: 2024, height: 1200 },
  { id: 'engram',             width: 2024, height: 1100 },
  { id: 'memory-lifecycle',   width: 2024, height: 700  },
  { id: 'memory',             width: 2024, height: 900  },
  { id: 'mechanisms',         width: 2024, height: 1300 },
  { id: 'repo',               width: 2024, height: 1948 },
  { id: 'make-it-yours',      width: 2024, height: 620  },
  { id: 'engineering',        width: 2024, height: 680  },
  { id: 'glossary',           width: 2024, height: 900  },
  { id: 'footer',             width: 2024, height: 400  },
];

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const requested = args.filter(a => !a.startsWith('--'));
const panels = requested.length > 0
  ? PANELS.filter(p => requested.includes(p.id))
  : PANELS;

if (dryRun) {
  console.log('Panels to render:');
  panels.forEach(p => console.log(`  ${p.id}  (${p.width}×${p.height})`));
  process.exit(0);
}

const lightDir = resolve(root, 'docs/assets');
const darkDir  = resolve(root, 'docs/assets/dark');
mkdirSync(lightDir, { recursive: true });
mkdirSync(darkDir,  { recursive: true });

const templateUrl = `file://${templatePath}`;

console.log(`Rendering ${panels.length} panels…`);

const browser = await chromium.launch({ headless: true });

try {
  for (const panel of panels) {
    const lightOut = join(lightDir, `${panel.id}.png`);
    const darkOut  = join(darkDir,  `${panel.id}.png`);

    // ── Light variant ─────────────────────────────────────────────────────
    {
      const page = await browser.newPage();
      await page.setViewportSize({ width: panel.width, height: panel.height });
      await page.goto(`${templateUrl}#${panel.id}`, { waitUntil: 'networkidle' });
      // Wait for fonts to load
      await page.waitForTimeout(500);
      const el = await page.$(`#${panel.id}`);
      if (!el) {
        console.warn(`  ⚠ panel #${panel.id} not found in template`);
        await page.close();
        continue;
      }
      await el.screenshot({ path: lightOut, omitBackground: false });
      await page.close();
      console.log(`  ✓ ${panel.id}  light → ${lightOut}`);
    }

    // ── Dark variant (same look, slightly deeper background) ─────────────
    {
      const page = await browser.newPage();
      await page.setViewportSize({ width: panel.width, height: panel.height });
      await page.goto(`${templateUrl}#${panel.id}`, { waitUntil: 'networkidle' });
      // Override CSS custom properties for the dark variant
      await page.addStyleTag({ content: `
        :root {
          --bg:  #0a1220;
          --bg2: #0d1a2a;
          --border: #162840;
        }
      `});
      await page.waitForTimeout(500);
      const el = await page.$(`#${panel.id}`);
      if (!el) { await page.close(); continue; }
      await el.screenshot({ path: darkOut, omitBackground: false });
      await page.close();
      console.log(`  ✓ ${panel.id}  dark  → ${darkOut}`);
    }
  }
} finally {
  await browser.close();
}

console.log('\nDone.');
