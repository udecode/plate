import type { CDPSession, Page } from 'puppeteer';

import type { CorePluginCensusEntryId } from '../../src/app/dev/editor-perf/plugin-census';
import type {
  EditorPerfScenarioId,
  EditorPerfWorkloadId,
} from '../../src/app/dev/editor-perf/workloads';

export type BenchmarkName =
  | 'construction'
  | 'core-mount'
  | 'init-dissection'
  | 'find-edit'
  | 'input'
  | 'mount'
  | 'plugin-census'
  | 'prebuilt-mount'
  | 'store-fanout';

export type PresetName =
  | 'layer-0'
  | 'layer-0-smoke'
  | 'layer-1-core-plugins'
  | 'layer-1-core-plugins-smoke'
  | 'layer-3-core-stress'
  | 'public-slate-vs-plate';

export type ScenarioWorkloadId = EditorPerfWorkloadId;
export type ScenarioId = EditorPerfScenarioId;
export type VisibilityMode = 'chunk' | 'element' | 'none';

export type RunnerJob = {
  benchmarks: BenchmarkName[];
  blocks: number;
  chunkSize: number;
  chunking: boolean;
  coreMountCase?: string;
  fanoutSubscribers?: string;
  id: string;
  pluginCensusEntry?: CorePluginCensusEntryId | 'all';
  scenario?: ScenarioId;
  scenarioWorkload: ScenarioWorkloadId;
  timeoutMs?: number;
  visibility: VisibilityMode;
};

export type PresetRunPayload = {
  benchmarks: BenchmarkName[];
  id: string;
  results: any;
  settings: {
    blocks: number;
    chunkSize: number;
    chunking: boolean;
    scenario?: ScenarioId;
    scenarioWorkload: ScenarioWorkloadId;
    visibility: VisibilityMode;
  };
};

export function getArg(name: string) {
  const index = process.argv.indexOf(`--${name}`);

  if (index === -1) return undefined;

  return process.argv[index + 1];
}

export function hasFlag(name: string) {
  return process.argv.includes(`--${name}`);
}

export function parseBenchmarks(value?: string): BenchmarkName[] {
  if (!value) return ['construction', 'mount', 'input'];

  return value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean) as BenchmarkName[];
}

export function sleep(ms: number) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export function summarize(values: number[]) {
  if (values.length === 0) return null;

  const sorted = [...values].sort((a, b) => a - b);
  const at = (quantile: number) =>
    sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * quantile))];

  return {
    max: sorted.at(-1),
    mean: values.reduce((sum, value) => sum + value, 0) / values.length,
    median: at(0.5),
    min: sorted[0],
    p95: at(0.95),
    samples: values.length,
    values,
  };
}

export async function readCdpMetrics(client: CDPSession) {
  const { metrics } = await client.send('Performance.getMetrics');

  return Object.fromEntries(metrics.map(({ name, value }) => [name, value]));
}

export async function waitForHarness(page: Page, timeoutMs: number) {
  await page.waitForFunction(
    () =>
      typeof (
        window as typeof window & {
          __editorPerfHarness?: { configure?: unknown };
        }
      ).__editorPerfHarness?.configure === 'function',
    { timeout: timeoutMs }
  );
}
