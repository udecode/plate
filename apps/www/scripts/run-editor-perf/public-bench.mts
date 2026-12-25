import { mkdir, writeFile } from 'node:fs/promises';
import { loadavg } from 'node:os';
import path from 'node:path';

import puppeteer from 'puppeteer';

import { readPublicBenchMetadata } from './public-bench-types.mts';
import {
  runPublicMountWorkload,
  runPublicTypingWorkload,
} from './public-bench-workloads.mts';
import { getArg, waitForHarness } from './shared.mts';

export async function runPublicSlateVsPlatePreset({
  blocks,
  headless,
  out,
  protocolTimeoutMs,
  summaryOut,
  timeoutMs,
  url,
}: {
  blocks: number;
  headless: boolean;
  out?: string;
  protocolTimeoutMs: number;
  summaryOut?: string;
  timeoutMs: number;
  url: string;
}) {
  const measuredRounds = Number(getArg('rounds') ?? '7');
  const warmupRounds = Number(getArg('warmup-rounds') ?? '2');
  const typingRounds = Number(getArg('typing-rounds') ?? '5');
  const keystrokesPerRound = Number(getArg('keystrokes') ?? '20');
  const warmupKeystrokes = 5;
  const loadBefore = loadavg();
  const metadata = readPublicBenchMetadata();

  const browser = await puppeteer.launch({
    headless,
    protocolTimeout: protocolTimeoutMs,
  });

  try {
    const browserVersion = await browser.version();
    const page = await browser.newPage();

    await page.setViewport({ height: 900, width: 1440 });
    await page.evaluateOnNewDocument(() => {
      Object.defineProperty(console, 'timeStamp', { value: undefined });
    });

    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];

    page.on('console', (message) => {
      if (message.type() === 'error') {
        consoleErrors.push(message.text());
      }
    });
    page.on('pageerror', (error) => {
      pageErrors.push(error instanceof Error ? error.message : String(error));
    });

    const client = await page.createCDPSession();

    await client.send('Performance.enable');
    page.setDefaultTimeout(timeoutMs);
    await page.goto(url, { waitUntil: 'networkidle2' });
    await page.waitForSelector('[data-testid="editor-perf-json"]');
    await waitForHarness(page, timeoutMs);

    const buildMode = await page.evaluate(
      () =>
        document
          .querySelector('main[data-build-mode]')
          ?.getAttribute('data-build-mode') ?? 'unknown'
    );

    const mixedMount = await runPublicMountWorkload({
      blocks,
      client,
      measuredRounds,
      mode: 'cold',
      page,
      warmupRounds,
      workload: 'huge-mixed-block',
    });
    const mixedPrebuiltMount = await runPublicMountWorkload({
      blocks,
      client,
      measuredRounds,
      mode: 'prebuilt',
      page,
      warmupRounds,
      workload: 'huge-mixed-block',
    });
    const mixedTyping = await runPublicTypingWorkload({
      blocks,
      client,
      keystrokesPerRound,
      page,
      typingRounds,
      warmupKeystrokes,
    });
    const codeMount = await runPublicMountWorkload({
      blocks,
      client,
      measuredRounds,
      mode: 'cold',
      page,
      warmupRounds,
      workload: 'huge-code',
    });

    if (consoleErrors.length > 0 || pageErrors.length > 0) {
      throw new Error(
        `Public benchmark saw browser errors (pageErrors=${pageErrors.length}, consoleErrors=${consoleErrors.length}): ${[...pageErrors, ...consoleErrors].slice(0, 5).join(' | ')}`
      );
    }

    const summary = {
      blocks,
      browser: browserVersion,
      buildMode,
      capturedAt: new Date().toISOString(),
      errors: {
        consoleErrors: consoleErrors.length,
        pageErrors: pageErrors.length,
      },
      gitHead: metadata.gitHead,
      host: {
        ...metadata.host,
        loadAfter: loadavg(),
        loadBefore,
      },
      methodology: {
        interleaved: true,
        keystrokesPerRound,
        measuredMountRounds: measuredRounds,
        typingRounds,
        viewportHeightPx: 640,
        warmupKeystrokes,
        warmupMountRounds: warmupRounds,
      },
      preset: 'public-slate-vs-plate' as const,
      url,
      versions: metadata.versions,
      workloads: {
        code10kMount: codeMount,
        mixed10kMount: mixedMount,
        mixed10kPrebuiltMount: mixedPrebuiltMount,
        mixed10kTyping: mixedTyping,
      },
    };

    if (summaryOut) {
      const summaryOutputPath = path.resolve(process.cwd(), summaryOut);

      await mkdir(path.dirname(summaryOutputPath), { recursive: true });
      await writeFile(
        summaryOutputPath,
        `${JSON.stringify(summary, null, 2)}\n`
      );
    }

    if (out) {
      const outputPath = path.resolve(process.cwd(), out);

      await mkdir(path.dirname(outputPath), { recursive: true });
      await writeFile(outputPath, `${JSON.stringify(summary, null, 2)}\n`);
    }

    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  } finally {
    await browser.close();
  }
}
