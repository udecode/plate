import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

import puppeteer from 'puppeteer';

import type { CorePluginCensusEntryId } from '../src/app/dev/editor-perf/plugin-census';
import { runFindLane } from './run-editor-perf/find-lane.mts';
import {
  getJobsForPreset,
  getProtocolTimeoutMs,
} from './run-editor-perf/preset-jobs.mts';
import {
  runBenchmarksWithRecovery,
  runJobWithRecovery,
  summarizePresetPayload,
} from './run-editor-perf/preset-runner.mts';
import { runPublicSlateVsPlatePreset } from './run-editor-perf/public-bench.mts';
import {
  type BenchmarkName,
  getArg,
  hasFlag,
  type PresetName,
  parseBenchmarks,
  type ScenarioId,
  type ScenarioWorkloadId,
  type VisibilityMode,
  waitForHarness,
} from './run-editor-perf/shared.mts';

async function main() {
  const url = getArg('url') ?? 'http://localhost:3000/dev/editor-perf';
  const preset = getArg('preset') as PresetName | undefined;
  const blocks = Number(getArg('blocks') ?? '5000');
  const chunkSize = Number(getArg('chunk-size') ?? '1000');
  const chunking = (getArg('chunking') ?? 'true') === 'true';
  const contentVisibility = (getArg('visibility') ?? 'chunk') as VisibilityMode;
  const fanoutSubscribers = getArg('fanout-subscribers');
  const coreMountCase = getArg('core-mount-case');
  const pluginCensusEntry = getArg('plugin-census-entry') as
    | CorePluginCensusEntryId
    | 'all'
    | undefined;
  const scenario = getArg('scenario') as ScenarioId | undefined;
  const scenarioWorkload =
    (getArg('scenario-workload') as ScenarioWorkloadId | undefined) ??
    'huge-mixed-block';
  const out = getArg('out');
  const summaryOut = getArg('summary-out');
  const timeoutMs = Number(getArg('timeout') ?? '180000');
  const benchmarks = parseBenchmarks(getArg('benchmarks'));
  const headless = !hasFlag('headed');
  const protocolTimeoutMs = getProtocolTimeoutMs(preset, timeoutMs);

  if (benchmarks.includes('find-edit')) {
    if (benchmarks.length > 1 || preset) {
      throw new Error(
        '--benchmarks find-edit runs alone; run the other benchmarks or the preset in their own invocation'
      );
    }

    await runFindLane({ out, timeoutMs, url });

    return;
  }

  if (preset === 'public-slate-vs-plate') {
    const publicBlocks = Number(getArg('blocks') ?? '10000');

    await runPublicSlateVsPlatePreset({
      blocks: publicBlocks,
      headless,
      out,
      protocolTimeoutMs,
      summaryOut,
      timeoutMs,
      url,
    });

    return;
  }

  const browser = await puppeteer.launch({
    headless,
    protocolTimeout: protocolTimeoutMs,
  });

  try {
    const page = await browser.newPage();

    page.setDefaultTimeout(timeoutMs);
    await page.goto(url, { waitUntil: 'networkidle2' });
    await page.waitForSelector('[data-testid="editor-perf-json"]');
    await waitForHarness(page, timeoutMs);

    let payload: unknown;

    if (preset) {
      const jobs = getJobsForPreset(preset);
      const runs: Array<{
        benchmarks: BenchmarkName[];
        id: string;
        results: unknown;
        settings: {
          blocks: number;
          chunkSize: number;
          chunking: boolean;
          pluginCensusEntry?: CorePluginCensusEntryId | 'all';
          scenario?: ScenarioId;
          scenarioWorkload: ScenarioWorkloadId;
          visibility: VisibilityMode;
        };
      }> = [];

      for (const job of jobs) {
        runs.push({
          benchmarks: job.benchmarks,
          id: job.id,
          results: await runJobWithRecovery(page, job, timeoutMs),
          settings: {
            blocks: job.blocks,
            chunkSize: job.chunkSize,
            chunking: job.chunking,
            pluginCensusEntry: job.pluginCensusEntry,
            scenario: job.scenario,
            scenarioWorkload: job.scenarioWorkload,
            visibility: job.visibility,
          },
        });
      }

      const presetPayload = {
        capturedAt: new Date().toISOString(),
        preset,
        runs,
        url,
      };
      const summaryPayload = summarizePresetPayload(presetPayload);

      payload = presetPayload;

      if (summaryOut) {
        const summaryOutputPath = path.resolve(process.cwd(), summaryOut);

        await mkdir(path.dirname(summaryOutputPath), { recursive: true });
        await writeFile(
          summaryOutputPath,
          `${JSON.stringify(summaryPayload, null, 2)}\n`
        );
      }
    } else {
      const results = await runBenchmarksWithRecovery(page, {
        benchmarks,
        blocks,
        chunkSize,
        chunking,
        coreMountCase,
        fanoutSubscribers,
        pluginCensusEntry,
        scenario,
        scenarioWorkload,
        timeoutMs,
        visibility: contentVisibility,
      });
      payload = {
        benchmarks,
        capturedAt: new Date().toISOString(),
        scenario: scenario ?? 'all',
        url,
        ...results,
      };
    }

    if (out) {
      const outputPath = path.resolve(process.cwd(), out);

      await mkdir(path.dirname(outputPath), { recursive: true });
      await writeFile(outputPath, `${JSON.stringify(payload, null, 2)}\n`);
    }

    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  } finally {
    await browser.close();
  }
}

await main();
