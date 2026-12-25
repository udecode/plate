import type { Page } from 'puppeteer';

import type { CorePluginCensusEntryId } from '../../src/app/dev/editor-perf/plugin-census';
import {
  type BenchmarkName,
  type PresetName,
  type PresetRunPayload,
  type RunnerJob,
  type ScenarioId,
  type ScenarioWorkloadId,
  type VisibilityMode,
  sleep,
  waitForHarness,
} from './shared.mts';

export function isRecoverablePageError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);

  return (
    message.includes('Benchmark timed out') ||
    message.includes('Runtime.callFunctionOn timed out') ||
    message.includes('Execution context was destroyed') ||
    message.includes('Cannot find context with specified id') ||
    message.includes('Editor perf harness not available on window') ||
    message.includes('Target closed') ||
    message.includes('Session closed')
  );
}

function getMountMean(results: any, scenarioId: string) {
  return results?.results?.[scenarioId]?.mount?.mean ?? null;
}

function getInputMean(results: any, scenarioId: string) {
  return results?.results?.[scenarioId]?.input?.mean ?? null;
}

function getPrebuiltMountMean(results: any, scenarioId: string) {
  return results?.results?.[scenarioId]?.prebuiltMount?.mean ?? null;
}

function getConstructionMean(results: any, scenarioId: string) {
  return results?.results?.[scenarioId]?.construction?.mean ?? null;
}

function getPluginCensusEntry(results: any, entryId: CorePluginCensusEntryId) {
  return results?.pluginCensus?.results?.[entryId] ?? null;
}

function summarizePluginCensusEntry(
  results: any,
  entryId: CorePluginCensusEntryId
) {
  const entryResults = getPluginCensusEntry(results, entryId);

  if (!entryResults) return null;

  return {
    activated: {
      deltaVsCoreMean:
        entryResults.activated?.plugin?.mean != null &&
        entryResults.activated?.['plate-core']?.mean != null
          ? entryResults.activated.plugin.mean -
            entryResults.activated['plate-core'].mean
          : null,
      plateCoreMean: entryResults.activated?.['plate-core']?.mean ?? null,
      pluginMean: entryResults.activated?.plugin?.mean ?? null,
      slateMean: entryResults.activated?.slate?.mean ?? null,
    },
    inactive: {
      deltaVsCoreMean:
        entryResults.inactive?.plugin?.mean != null &&
        entryResults.inactive?.['plate-core']?.mean != null
          ? entryResults.inactive.plugin.mean -
            entryResults.inactive['plate-core'].mean
          : null,
      plateCoreMean: entryResults.inactive?.['plate-core']?.mean ?? null,
      pluginMean: entryResults.inactive?.plugin?.mean ?? null,
      slateMean: entryResults.inactive?.slate?.mean ?? null,
    },
  };
}

function summarizePresetRun(run: PresetRunPayload) {
  const includesInput = run.benchmarks.includes('input');
  const includesMount = run.benchmarks.includes('mount');
  const includesPrebuiltMount = run.benchmarks.includes('prebuilt-mount');
  const includesConstruction = run.benchmarks.includes('construction');

  return {
    id: run.id,
    benchmarks: run.benchmarks,
    settings: run.settings,
    completed: run.results?.lastCompletedRun ?? null,
    slateMountMean: includesMount ? getMountMean(run.results, 'slate') : null,
    plateCoreMountMean: includesMount
      ? getMountMean(run.results, 'plate-core')
      : null,
    plateBasicMountMean: includesMount
      ? getMountMean(run.results, 'plate-basic')
      : null,
    slateInputMean: includesInput ? getInputMean(run.results, 'slate') : null,
    plateCoreInputMean: includesInput
      ? getInputMean(run.results, 'plate-core')
      : null,
    plateBasicInputMean: includesInput
      ? getInputMean(run.results, 'plate-basic')
      : null,
    slatePrebuiltMountMean: includesPrebuiltMount
      ? getPrebuiltMountMean(run.results, 'slate')
      : null,
    plateCorePrebuiltMountMean: includesPrebuiltMount
      ? getPrebuiltMountMean(run.results, 'plate-core')
      : null,
    plateCoreConstructionMean: includesConstruction
      ? getConstructionMean(run.results, 'plate-core')
      : null,
    pluginCensusEntry:
      run.results?.pluginCensus?.activeEntryId &&
      run.results.pluginCensus.activeEntryId !== 'all'
        ? run.results.pluginCensus.activeEntryId
        : null,
    pluginCensusSummary:
      run.results?.pluginCensus?.activeEntryId &&
      run.results.pluginCensus.activeEntryId !== 'all'
        ? summarizePluginCensusEntry(
            run.results,
            run.results.pluginCensus.activeEntryId
          )
        : null,
  };
}

export function summarizePresetPayload({
  capturedAt,
  preset,
  runs,
  url,
}: {
  capturedAt: string;
  preset: PresetName;
  runs: PresetRunPayload[];
  url: string;
}) {
  return {
    capturedAt,
    preset,
    url,
    runs: runs.map(summarizePresetRun),
  };
}

export async function recoverHarnessPage(page: Page, timeoutMs: number) {
  await page.goto(page.url(), {
    timeout: timeoutMs,
    waitUntil: 'networkidle2',
  });
  await page.waitForSelector('[data-testid="editor-perf-json"]', {
    timeout: timeoutMs,
  });
  await waitForHarness(page, timeoutMs);
}

export async function configurePage(
  page: Page,
  job: Pick<
    RunnerJob,
    | 'blocks'
    | 'chunkSize'
    | 'chunking'
    | 'coreMountCase'
    | 'fanoutSubscribers'
    | 'pluginCensusEntry'
    | 'scenario'
    | 'scenarioWorkload'
    | 'visibility'
  >
) {
  await page.evaluate(async (controls) => {
    const harness = (
      window as typeof window & {
        __editorPerfHarness?: {
          configure: (controls: {
            blocks: number;
            chunkSize: number;
            chunking: boolean;
            coreMountCase?: string;
            fanoutSubscribers?: string;
            pluginCensusEntry?: CorePluginCensusEntryId | 'all';
            scenario?: ScenarioId;
            scenarioWorkload: ScenarioWorkloadId;
            visibility: VisibilityMode;
          }) => Promise<void>;
        };
      }
    ).__editorPerfHarness;

    if (!harness) {
      throw new Error('Editor perf harness not available on window');
    }

    await harness.configure(controls);
  }, job);
}

export async function runBenchmark(
  page: Page,
  benchmark: BenchmarkName,
  timeoutMs: number
) {
  let timedOut = false;
  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;

  const runPromise = page
    .evaluate(
      async ({ benchmark: innerBenchmark }: { benchmark: BenchmarkName }) => {
        const harness = (
          window as typeof window & {
            __editorPerfHarness?: {
              runBenchmark: (benchmark: BenchmarkName) => Promise<void>;
            };
          }
        ).__editorPerfHarness;

        if (!harness) {
          throw new Error('Editor perf harness not available on window');
        }

        await harness.runBenchmark(innerBenchmark);
      },
      { benchmark }
    )
    .catch((error: unknown) => {
      if (timedOut) return;

      throw error;
    });

  try {
    await Promise.race([
      runPromise,
      new Promise<never>((_resolve, reject) => {
        timeoutHandle = setTimeout(() => {
          timedOut = true;
          reject(
            new Error(`Benchmark timed out after ${timeoutMs}ms: ${benchmark}`)
          );
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle);
    void runPromise.catch(() => {});
  }

  await sleep(Math.min(timeoutMs, 100));
}

export async function getResults(page: Page) {
  return page.evaluate(() => {
    const node = document.querySelector('[data-testid="editor-perf-json"]');

    if (!(node instanceof HTMLElement) || !node.textContent) {
      throw new Error('Benchmark JSON export not found');
    }

    return JSON.parse(node.textContent);
  });
}

export async function runJobWithRecovery(
  page: Page,
  job: RunnerJob,
  timeoutMs: number
) {
  const maxAttempts = 3;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      process.stderr.write(
        `\n[editor-perf] job ${job.id} (attempt ${attempt}/${maxAttempts})\n`
      );

      await configurePage(page, job);

      for (const benchmark of job.benchmarks) {
        process.stderr.write(`[editor-perf]   benchmark ${benchmark}\n`);
        await runBenchmark(page, benchmark, job.timeoutMs ?? timeoutMs);
      }

      return await getResults(page);
    } catch (error) {
      if (!isRecoverablePageError(error) || attempt === maxAttempts) {
        throw error;
      }

      process.stderr.write(
        `[editor-perf]   recoverable page error, retrying job ${job.id}: ${
          error instanceof Error ? error.message : String(error)
        }\n`
      );
      await recoverHarnessPage(page, timeoutMs);
    }
  }

  throw new Error(`Unreachable: retries exhausted for job ${job.id}`);
}

export async function runBenchmarksWithRecovery(
  page: Page,
  {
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
    visibility,
  }: {
    benchmarks: BenchmarkName[];
    blocks: number;
    chunkSize: number;
    chunking: boolean;
    coreMountCase?: string;
    fanoutSubscribers?: string;
    pluginCensusEntry?: CorePluginCensusEntryId | 'all';
    scenario?: ScenarioId;
    scenarioWorkload: ScenarioWorkloadId;
    timeoutMs: number;
    visibility: VisibilityMode;
  }
) {
  const maxAttempts = 3;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await configurePage(page, {
        blocks,
        chunkSize,
        chunking,
        coreMountCase,
        fanoutSubscribers,
        pluginCensusEntry,
        scenario,
        scenarioWorkload,
        visibility,
      });

      for (const benchmark of benchmarks) {
        process.stderr.write(
          `[editor-perf] benchmark ${benchmark} (attempt ${attempt}/${maxAttempts})\n`
        );
        await runBenchmark(page, benchmark, timeoutMs);
      }

      return await getResults(page);
    } catch (error) {
      if (!isRecoverablePageError(error) || attempt === maxAttempts) {
        throw error;
      }

      process.stderr.write(
        `[editor-perf] recoverable page error, retrying benchmark run: ${
          error instanceof Error ? error.message : String(error)
        }\n`
      );
      await recoverHarnessPage(page, timeoutMs);
    }
  }

  throw new Error('Unreachable: retries exhausted for benchmark run');
}
