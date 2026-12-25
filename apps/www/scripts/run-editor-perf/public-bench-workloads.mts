import type { CDPSession, Page } from 'puppeteer';

import {
  PUBLIC_BENCH_LANES,
  type PublicBenchInspect,
  type PublicBenchLane,
  type PublicBenchMountSample,
  type PublicBenchTypingRound,
  summarizeNumbers,
  verifyPublicMountInspect,
} from './public-bench-types.mts';
import { readCdpMetrics, type ScenarioWorkloadId } from './shared.mts';

export async function runPublicMountWorkload({
  blocks,
  client,
  measuredRounds,
  mode = 'cold',
  page,
  warmupRounds,
  workload,
}: {
  blocks: number;
  client: CDPSession;
  measuredRounds: number;
  mode?: 'cold' | 'prebuilt';
  page: Page;
  warmupRounds: number;
  workload: ScenarioWorkloadId;
}) {
  const byLane = new Map<PublicBenchLane['id'], PublicBenchMountSample[]>(
    PUBLIC_BENCH_LANES.map((lane) => [lane.id, []])
  );
  const totalRounds = warmupRounds + measuredRounds;
  const method: 'measureMount' | 'measurePrebuiltMount' =
    mode === 'prebuilt' ? 'measurePrebuiltMount' : 'measureMount';

  for (let round = 0; round < totalRounds; round++) {
    const isWarmup = round < warmupRounds;
    const order = PUBLIC_BENCH_LANES.map(
      (_, index) =>
        PUBLIC_BENCH_LANES[(index + round) % PUBLIC_BENCH_LANES.length]
    );

    process.stderr.write(
      `[editor-perf] public ${workload} ${mode} mount round ${round + 1}/${totalRounds}${isWarmup ? ' (warmup)' : ''}\n`
    );

    for (const lane of order) {
      await page.evaluate(async () => {
        await (
          window as typeof window & {
            __editorPerfHarness?: {
              publicBench: { unmountLive: () => Promise<void> };
            };
          }
        ).__editorPerfHarness?.publicBench.unmountLive();
      });

      const before = await readCdpMetrics(client);
      const mount = await page.evaluate(
        async ({ controls, mountMethod }) => {
          const harness = (
            window as typeof window & {
              __editorPerfHarness?: {
                publicBench: Record<
                  'measureMount' | 'measurePrebuiltMount',
                  (input: typeof controls) => Promise<{
                    commitMs: number;
                    firstPaintMs: number;
                    inspect: PublicBenchInspect;
                    settledPaintMs: number;
                  }>
                >;
              };
            }
          ).__editorPerfHarness;

          if (!harness?.publicBench) {
            throw new Error('Public benchmark harness not available on window');
          }

          return harness.publicBench[mountMethod](controls);
        },
        {
          controls: {
            blocks,
            chunkSize: lane.chunkSize,
            chunking: lane.chunking,
            scenario: lane.scenario,
            scenarioWorkload: workload,
            visibility: lane.visibility,
          },
          mountMethod: method,
        }
      );
      const after = await readCdpMetrics(client);

      verifyPublicMountInspect({
        blocks,
        inspect: mount.inspect,
        lane,
        workload,
      });

      if (!isWarmup) {
        byLane.get(lane.id)?.push({
          commitMs: mount.commitMs,
          domNodes: after.Nodes ?? 0,
          firstPaintMs: mount.firstPaintMs,
          inspect: mount.inspect,
          layoutCount: (after.LayoutCount ?? 0) - (before.LayoutCount ?? 0),
          layoutDurationMs:
            ((after.LayoutDuration ?? 0) - (before.LayoutDuration ?? 0)) * 1000,
          recalcStyleCount:
            (after.RecalcStyleCount ?? 0) - (before.RecalcStyleCount ?? 0),
          recalcStyleDurationMs:
            ((after.RecalcStyleDuration ?? 0) -
              (before.RecalcStyleDuration ?? 0)) *
            1000,
          settledPaintMs: mount.settledPaintMs,
          taskDurationMs:
            ((after.TaskDuration ?? 0) - (before.TaskDuration ?? 0)) * 1000,
        });
      }
    }
  }

  return Object.fromEntries(
    PUBLIC_BENCH_LANES.map((lane) => {
      const samples = byLane.get(lane.id) ?? [];
      const lastInspect = samples.at(-1)?.inspect ?? null;

      return [
        lane.id,
        {
          codeElements: lastInspect?.codeElements ?? 0,
          commitMs: summarizeNumbers(samples.map((s) => s.commitMs)),
          docBlocks: lastInspect?.docBlocks ?? 0,
          domNodes: summarizeNumbers(samples.map((s) => s.domNodes)),
          firstPaintMs: summarizeNumbers(samples.map((s) => s.firstPaintMs)),
          isVirtualized: lastInspect?.isVirtualized ?? false,
          label: lane.label,
          layoutDurationMs: summarizeNumbers(
            samples.map((s) => s.layoutDurationMs)
          ),
          mountedDomBlocks: lastInspect?.mountedDomBlocks ?? 0,
          recalcStyleDurationMs: summarizeNumbers(
            samples.map((s) => s.recalcStyleDurationMs)
          ),
          settledPaintMs: summarizeNumbers(
            samples.map((s) => s.settledPaintMs)
          ),
          taskDurationMs: summarizeNumbers(
            samples.map((s) => s.taskDurationMs)
          ),
          viewportHeight: lastInspect?.viewportHeight ?? 0,
        },
      ];
    })
  );
}

export async function runPublicTypingWorkload({
  blocks,
  client,
  keystrokesPerRound,
  page,
  typingRounds,
  warmupKeystrokes,
}: {
  blocks: number;
  client: CDPSession;
  keystrokesPerRound: number;
  page: Page;
  typingRounds: number;
  warmupKeystrokes: number;
}) {
  const byLane = new Map<PublicBenchLane['id'], PublicBenchTypingRound[]>(
    PUBLIC_BENCH_LANES.map((lane) => [lane.id, []])
  );

  for (let round = 0; round < typingRounds; round++) {
    const order = PUBLIC_BENCH_LANES.map(
      (_, index) =>
        PUBLIC_BENCH_LANES[(index + round) % PUBLIC_BENCH_LANES.length]
    );

    process.stderr.write(
      `[editor-perf] public huge-mixed-block typing round ${round + 1}/${typingRounds}\n`
    );

    for (const lane of order) {
      const mount = await page.evaluate(
        async (controls) => {
          const harness = (
            window as typeof window & {
              __editorPerfHarness?: {
                publicBench: {
                  measureMount: (input: typeof controls) => Promise<{
                    inspect: PublicBenchInspect;
                  }>;
                };
              };
            }
          ).__editorPerfHarness;

          if (!harness?.publicBench) {
            throw new Error('Public benchmark harness not available on window');
          }

          return harness.publicBench.measureMount(controls);
        },
        {
          blocks,
          chunkSize: lane.chunkSize,
          chunking: lane.chunking,
          scenario: lane.scenario,
          scenarioWorkload: 'huge-mixed-block',
          visibility: lane.visibility,
        }
      );

      verifyPublicMountInspect({
        blocks,
        inspect: mount.inspect,
        lane,
        workload: 'huge-mixed-block',
      });

      const before = await readCdpMetrics(client);
      const typing = await page.evaluate(
        async (options) => {
          const harness = (
            window as typeof window & {
              __editorPerfHarness?: {
                publicBench: {
                  measureTyping: (input: typeof options) => Promise<{
                    actualDomPrefix: string;
                    actualModelPrefix: string;
                    expectedPrefix: string;
                    inspect: PublicBenchInspect;
                    samples: number[];
                    verified: boolean;
                  }>;
                };
              };
            }
          ).__editorPerfHarness;

          if (!harness?.publicBench) {
            throw new Error('Public benchmark harness not available on window');
          }

          return harness.publicBench.measureTyping(options);
        },
        { measured: keystrokesPerRound, warmup: warmupKeystrokes }
      );
      const after = await readCdpMetrics(client);

      if (!typing.verified) {
        throw new Error(
          `${lane.id} typing verification failed: expected "${typing.expectedPrefix}", model "${typing.actualModelPrefix}", dom "${typing.actualDomPrefix}"`
        );
      }

      const totalChars = warmupKeystrokes + keystrokesPerRound;

      byLane.get(lane.id)?.push({
        expectedPrefix: typing.expectedPrefix,
        inspect: typing.inspect,
        layoutCount: (after.LayoutCount ?? 0) - (before.LayoutCount ?? 0),
        layoutDurationMs:
          ((after.LayoutDuration ?? 0) - (before.LayoutDuration ?? 0)) * 1000,
        recalcStyleCount:
          (after.RecalcStyleCount ?? 0) - (before.RecalcStyleCount ?? 0),
        recalcStyleDurationMs:
          ((after.RecalcStyleDuration ?? 0) -
            (before.RecalcStyleDuration ?? 0)) *
          1000,
        samples: typing.samples,
        taskDurationPerKeyMs:
          (((after.TaskDuration ?? 0) - (before.TaskDuration ?? 0)) * 1000) /
          totalChars,
        verified: typing.verified,
      });
    }
  }

  return Object.fromEntries(
    PUBLIC_BENCH_LANES.map((lane) => {
      const rounds = byLane.get(lane.id) ?? [];
      const allKeystrokes = rounds.flatMap((r) => r.samples);
      const lastInspect = rounds.at(-1)?.inspect ?? null;

      return [
        lane.id,
        {
          docBlocks: lastInspect?.docBlocks ?? 0,
          isVirtualized: lastInspect?.isVirtualized ?? false,
          keystrokePaintMs: summarizeNumbers(allKeystrokes),
          label: lane.label,
          mountedDomBlocks: lastInspect?.mountedDomBlocks ?? 0,
          rounds: rounds.length,
          taskDurationPerKeyMs: summarizeNumbers(
            rounds.map((r) => r.taskDurationPerKeyMs)
          ),
          verified: rounds.every((r) => r.verified),
        },
      ];
    })
  );
}
