import type { CDPSession, Page } from 'puppeteer';

import {
  FIND_SPARSE_QUERY,
  type FindDocSpec,
  type FindReadBack,
  type FindRefreshMode,
  type FindRendering,
  type FindSample,
} from '../../src/app/dev/editor-perf/find-workload';
import {
  assertFindState,
  describeKeyMisses,
  FIND_COUNT_LINES,
  FIND_COUNT_STEPS,
  FIND_DRAIN_MS,
  FIND_SAMPLE_FIELDS,
  type FindCdpDelta,
  type FindCohort,
  type FindDoc,
  type FindRunOptions,
  type FindScan,
  findDocExpectation,
} from './find-constants.mts';
import {
  callFindHarness,
  runFindBurst,
  takeFindScan,
} from './find-harness.mts';
import { getArg, readCdpMetrics, summarize } from './shared.mts';

export async function timeFindCohort({
  cohort,
  doc,
  options,
  page,
  samples: sampleCount,
}: {
  cohort: FindCohort;
  doc: FindDoc;
  options: FindRunOptions;
  page: Page;
  samples: number;
}) {
  const client = await page.createCDPSession();

  await client.send('Performance.enable');

  let pair = 0;
  const run = async () => {
    const result = await runFindBurst<FindCdpDelta>({
      cohort,
      doc,
      firstIndex: 2 + pair * 2,
      inspect: false,
      measure: async (burst) => {
        await client.send('HeapProfiler.collectGarbage');

        const before = await readCdpMetrics(client);
        const sample = await burst();
        const after = await readCdpMetrics(client);

        return [
          sample,
          {
            layoutCount: after.LayoutCount - before.LayoutCount,
            recalcStyleCount: after.RecalcStyleCount - before.RecalcStyleCount,
            taskDurationMs: (after.TaskDuration - before.TaskDuration) * 1000,
          },
        ];
      },
      options,
      page,
      steps: 2,
    });

    pair += 1;

    return { ...result.sample, ...result.measured };
  };

  for (let index = 0; index < 2; index++) {
    await runFindBurst({
      cohort,
      doc,
      firstIndex: index,
      inspect: false,
      measure: async (burst) => [await burst(), null],
      options,
      page,
      steps: 1,
    });
  }

  const startedAt = performance.now();
  const samples: Array<Awaited<ReturnType<typeof run>>> = [];

  while (samples.length < sampleCount) samples.push(await run());
  await client.detach();

  const of = (values: number[]) => summarize(values);

  return {
    burst: { drainMs: FIND_DRAIN_MS, steps: 2 },
    elapsedMs: performance.now() - startedAt,
    layoutCount: of(samples.map((sample) => sample.layoutCount)),
    presentationMs: of(
      samples.flatMap((sample) =>
        sample.presentationMs === null ? [] : [sample.presentationMs]
      )
    ),
    presentationMissing: samples.filter(
      (sample) => sample.presentationMs === null
    ).length,
    recalcStyleCount: of(samples.map((sample) => sample.recalcStyleCount)),
    samples: samples.length,
    taskDurationMs: of(samples.map((sample) => sample.taskDurationMs)),
    warmupSteps: 2,
    ...Object.fromEntries(
      FIND_SAMPLE_FIELDS.map((field) => [
        field,
        of(samples.map((sample) => sample[field])),
      ])
    ),
  };
}

export async function countFindCohort({
  client,
  cohort,
  doc,
  options,
  page,
}: {
  client: CDPSession;
  cohort: FindCohort;
  doc: FindDoc;
  options: FindRunOptions;
  page: Page;
}) {
  const scripts = new Set<string>();
  const steps: Array<FindSample & FindScan> = [];

  for (let index = 0; index < 2 + FIND_COUNT_STEPS; index++) {
    const { measured, sample } = await runFindBurst<FindScan>({
      cohort,
      doc,
      firstIndex: index,
      inspect: true,
      measure: async (burst) => {
        // Taking coverage resets its counters.
        await takeFindScan(client, scripts);

        const burstSample = await burst();

        return [burstSample, await takeFindScan(client, scripts)];
      },
      options,
      page,
      steps: 1,
    });

    if (measured.textRunsScanned < measured.searches) {
      throw new Error(
        `Find ${cohort.id} step ${index}: coverage lost calls (${measured.searches} findTextRanges calls, ${measured.textRunsScanned} runs scanned)`
      );
    }
    if (index >= 2) steps.push({ ...sample, ...measured });
  }

  const line = FIND_COUNT_LINES[`${doc.kind}.${cohort.action}`];
  const lineMisses = line
    ? steps.flatMap((step) => {
        const misses: string[] = [];
        const expect = (name: string, value: number, want?: number) => {
          if (want !== undefined && value !== want) {
            misses.push(`${name} ${value}, line ${want}`);
          }
        };

        expect('store writes', step.storeWrites, line.storeWrites);
        expect('searches', step.searches, line.searches);
        expect('text runs scanned', step.textRunsScanned, line.textRunsScanned);
        expect('refresh calls', step.refreshCalls, line.refreshCalls);
        expect('refresh-all calls', step.refreshAllCalls, 0);
        if (line.refresh === 'none') {
          expect('refresh keys', step.refreshKeys, 0);
        } else {
          const keyMisses = describeKeyMisses(step);

          if (keyMisses) misses.push(keyMisses.slice(2));
        }

        return misses.map((miss) => `step ${step.firstIndex}: ${miss}`);
      })
    : [];
  const of = (key: (typeof FIND_SAMPLE_FIELDS)[number] | keyof FindScan) =>
    summarize(steps.map((step) => step[key]));

  return {
    textRunsScanned: of('textRunsScanned'),
    drainMs: FIND_DRAIN_MS,
    line: line
      ? { ...line, holds: lineMisses.length === 0, misses: lineMisses }
      : null,
    scripts: [...scripts],
    searches: of('searches'),
    steps: steps.map((step) => ({
      textRunsScanned: step.textRunsScanned,
      droppedRefreshes: step.droppedRefreshes,
      firstFrameMismatch: step.firstFrameMismatch,
      index: step.firstIndex,
      leafRenders: step.leafRenders,
      refreshAllCalls: step.refreshAllCalls,
      refreshCalls: step.refreshCalls,
      refreshExtra: step.refreshExtra,
      refreshExtraCount: step.refreshExtraCount,
      refreshKeys: step.refreshKeys,
      refreshReads: step.refreshReads,
      runtimeReads: step.runtimeReads,
      searches: step.searches,
      storeWrites: step.storeWrites,
    })),
    ...Object.fromEntries(
      FIND_SAMPLE_FIELDS.map((field) => [field, of(field)])
    ),
  };
}

export async function runFindDoc({
  client,
  cohorts,
  doc,
  onCohort,
  options,
  page,
}: {
  client: CDPSession;
  cohorts: readonly FindCohort[];
  doc: FindDoc;
  onCohort: (index: number, result: unknown) => Promise<void>;
  options: Readonly<{
    phase: 'counts' | 'timing';
    plantMs: ReadonlyMap<string, number>;
    refresh: ReadonlyMap<string, FindRefreshMode>;
    rendering: FindRendering;
    samples: number;
  }>;
  page: Page;
}) {
  const { phase, rendering } = options;
  const knownBad = doc.id === 'dense-1k' ? getArg('find-known-bad') : undefined;
  const mounted: FindDocSpec = {
    ...doc,
    ...(knownBad === 'workload' && { query: FIND_SPARSE_QUERY }),
    ...(knownBad === 'active' && { wrongActiveIndex: 1 }),
    rendering,
  };

  process.stderr.write(`[editor-perf] find ${phase} mount ${doc.id}\n`);
  assertFindState({
    actual: await callFindHarness<FindReadBack>(page, 'mount', mounted),
    expected: findDocExpectation(doc),
    label: `document ${doc.id} at mount`,
    rendering,
  });

  if (phase === 'counts') {
    const { searches } = await takeFindScan(client, new Set());

    if (searches === 0) {
      throw new Error(
        `Find coverage counted no findTextRanges call for the mount search of ${doc.id}, so it cannot count searches`
      );
    }
  }

  for (const [index, cohort] of cohorts.entries()) {
    if (cohort.doc !== doc.id) continue;
    process.stderr.write(`[editor-perf] find ${phase} ${cohort.id}\n`);

    const runOptions: FindRunOptions = {
      plantMs: options.plantMs.get(cohort.id) ?? 0,
      refresh: options.refresh.get(cohort.id) ?? 'pass',
      rendering,
    };

    await onCohort(
      index,
      phase === 'timing'
        ? await timeFindCohort({
            cohort,
            doc,
            options: runOptions,
            page,
            samples: options.samples,
          })
        : await countFindCohort({
            client,
            cohort,
            doc,
            options: runOptions,
            page,
          })
    );
  }
}
