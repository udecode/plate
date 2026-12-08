#!/usr/bin/env node
/**
 * Captures light and dark screenshots of the public zero-auth demo routes for
 * Plate Space, Paper, and Plate Agent into `apps/www/public/images/templates/`.
 *
 * Usage:
 *   node apps/www/scripts/capture-template-previews.mjs
 */
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from '@playwright/test';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const OUT_DIR = join(ROOT, 'apps', 'www', 'public', 'images', 'templates');

const TARGETS = [
  {
    name: 'space',
    readyText: 'Product Spec',
    url: 'https://space.platejs.org/templates/product-spec?embed=1',
  },
  {
    name: 'paper',
    readyText: 'Project Proposal',
    url: 'https://paper.platejs.org/templates/project-proposal?embed=1',
  },
  {
    name: 'agent',
    readyText: 'Plate Agent',
    url: 'https://agent.platejs.org/?embed=1',
  },
];

const VIEWPORT = { height: 760, width: 1200 };

mkdirSync(OUT_DIR, { recursive: true });

const browser = await chromium.launch({ headless: true });

try {
  for (const theme of ['light', 'dark']) {
    const context = await browser.newContext({
      colorScheme: theme,
      deviceScaleFactor: 1,
      viewport: VIEWPORT,
    });

    for (const target of TARGETS) {
      const page = await context.newPage();
      const targetUrl = `${target.url}&theme=${theme}`;

      await page.addInitScript((mode) => {
        try {
          window.localStorage.setItem('theme', mode);
          window.localStorage.setItem('plate-agent-theme', mode);
        } catch {
          // Ignore storage restrictions during headless capture.
        }
      }, theme);

      await page.goto(targetUrl, {
        timeout: 45_000,
        waitUntil: 'networkidle',
      });

      await page.waitForFunction(
        (needle) =>
          document.body.innerText.toLowerCase().includes(needle.toLowerCase()),
        target.readyText,
        { timeout: 25_000 }
      );

      // Ensure theme class and clean embed framing are settled before capture.
      await page.evaluate((mode) => {
        document.documentElement.classList.toggle('dark', mode === 'dark');
        document.documentElement.style.colorScheme = mode;
        for (const el of document.querySelectorAll('a[href="/login"]')) {
          el.setAttribute('style', 'display:none');
        }
      }, theme);

      await page.waitForTimeout(1500);

      const outPath = join(OUT_DIR, `${target.name}-${theme}.png`);
      await page.screenshot({ path: outPath, type: 'png' });
      console.log(`Captured ${outPath}`);
      await page.close();
    }

    await context.close();
  }
} finally {
  await browser.close();
}
