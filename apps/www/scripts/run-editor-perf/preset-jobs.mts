import { CORE_PLUGIN_CENSUS_ENTRIES } from '../../src/app/dev/editor-perf/plugin-census';
import type { PresetName, RunnerJob } from './shared.mts';

export function getMaxJobTimeout(jobs: RunnerJob[], fallbackTimeoutMs: number) {
  return Math.max(
    fallbackTimeoutMs,
    ...jobs.map((job) => job.timeoutMs ?? fallbackTimeoutMs)
  );
}

export function getProtocolTimeoutMs(
  preset: PresetName | undefined,
  fallbackTimeoutMs: number
) {
  const jobs = getJobsForPreset(preset);
  const maxJobTimeout = getMaxJobTimeout(jobs, fallbackTimeoutMs);

  return Math.max(300_000, maxJobTimeout + 120_000, fallbackTimeoutMs * 2);
}

export function getLayer0Jobs(): RunnerJob[] {
  return [
    {
      benchmarks: ['construction', 'mount', 'prebuilt-mount', 'input'],
      blocks: 5000,
      chunkSize: 1000,
      chunking: true,
      id: 'core-mixed-5k-chunk',
      scenarioWorkload: 'huge-mixed-block',
      visibility: 'chunk',
    },
    {
      benchmarks: ['mount', 'prebuilt-mount', 'input'],
      blocks: 5000,
      chunkSize: 1000,
      chunking: true,
      id: 'core-paragraph-5k-chunk',
      scenarioWorkload: 'huge-paragraph',
      visibility: 'chunk',
    },
    {
      benchmarks: ['mount', 'prebuilt-mount', 'input'],
      blocks: 5000,
      chunkSize: 1000,
      chunking: true,
      id: 'core-heading-5k-chunk',
      scenarioWorkload: 'huge-heading',
      visibility: 'chunk',
    },
    {
      benchmarks: ['mount', 'prebuilt-mount', 'input'],
      blocks: 5000,
      chunkSize: 1000,
      chunking: true,
      id: 'core-blockquote-5k-chunk',
      scenarioWorkload: 'huge-blockquote',
      visibility: 'chunk',
    },
    {
      benchmarks: ['mount', 'prebuilt-mount', 'input'],
      blocks: 5000,
      chunkSize: 1000,
      chunking: false,
      id: 'core-mixed-5k-no-chunk',
      scenarioWorkload: 'huge-mixed-block',
      visibility: 'none',
    },
  ];
}

export function getLayer1CorePluginJobs({
  blocks,
  chunkSize,
  chunking,
  idPrefix,
  timeoutMs,
}: {
  blocks: number;
  chunkSize: number;
  chunking: boolean;
  idPrefix: string;
  timeoutMs?: number;
}): RunnerJob[] {
  return CORE_PLUGIN_CENSUS_ENTRIES.map((entry) => ({
    benchmarks: ['plugin-census'],
    blocks,
    chunkSize,
    chunking,
    id: `${idPrefix}-${entry.id}`,
    pluginCensusEntry: entry.id,
    scenarioWorkload: 'huge-paragraph',
    timeoutMs,
    visibility: 'chunk',
  }));
}

export function getLayer3CoreStressJobs(): RunnerJob[] {
  return [
    {
      benchmarks: ['mount', 'prebuilt-mount', 'input'],
      blocks: 5000,
      chunkSize: 1000,
      chunking: true,
      id: 'core-dense-text-5k-chunk',
      scenarioWorkload: 'huge-dense-text',
      visibility: 'chunk',
    },
    {
      benchmarks: ['mount', 'prebuilt-mount', 'input'],
      blocks: 5000,
      chunkSize: 1000,
      chunking: true,
      id: 'core-dense-inline-props-5k-chunk',
      scenarioWorkload: 'huge-dense-inline-props',
      visibility: 'chunk',
    },
  ];
}

export function getPublicSlateVsPlateJobs(): RunnerJob[] {
  return [
    {
      benchmarks: ['mount', 'input'],
      blocks: 10_000,
      chunkSize: 1000,
      chunking: true,
      id: 'public-mixed-10k-chunk',
      scenarioWorkload: 'huge-mixed-block',
      timeoutMs: 300_000,
      visibility: 'chunk',
    },
    {
      benchmarks: ['mount'],
      blocks: 10_000,
      chunkSize: 1000,
      chunking: true,
      id: 'public-code-10k-chunk',
      scenarioWorkload: 'huge-code',
      timeoutMs: 300_000,
      visibility: 'chunk',
    },
  ];
}

export function getLayer0SmokeJobs(): RunnerJob[] {
  return [
    {
      benchmarks: ['construction', 'mount', 'prebuilt-mount'],
      blocks: 1000,
      chunkSize: 1000,
      chunking: true,
      id: 'smoke-core-mixed-1k-chunk',
      scenarioWorkload: 'huge-mixed-block',
      timeoutMs: 120_000,
      visibility: 'chunk',
    },
    {
      benchmarks: ['mount'],
      blocks: 1000,
      chunkSize: 1000,
      chunking: true,
      id: 'smoke-core-paragraph-1k-chunk',
      scenarioWorkload: 'huge-paragraph',
      timeoutMs: 120_000,
      visibility: 'chunk',
    },
    {
      benchmarks: ['mount'],
      blocks: 1000,
      chunkSize: 1000,
      chunking: true,
      id: 'smoke-core-heading-1k-chunk',
      scenarioWorkload: 'huge-heading',
      timeoutMs: 120_000,
      visibility: 'chunk',
    },
    {
      benchmarks: ['mount'],
      blocks: 1000,
      chunkSize: 1000,
      chunking: true,
      id: 'smoke-core-blockquote-1k-chunk',
      scenarioWorkload: 'huge-blockquote',
      timeoutMs: 120_000,
      visibility: 'chunk',
    },
  ];
}

export function getLayer1CorePluginSmokeJobs(): RunnerJob[] {
  return getLayer1CorePluginJobs({
    blocks: 1000,
    chunkSize: 1000,
    chunking: true,
    idPrefix: 'smoke-core-plugin-1k-chunk',
    timeoutMs: 120_000,
  });
}

export function getLayer1CorePluginFullJobs(): RunnerJob[] {
  return getLayer1CorePluginJobs({
    blocks: 5000,
    chunkSize: 1000,
    chunking: true,
    idPrefix: 'core-plugin-5k-chunk',
    timeoutMs: 240_000,
  });
}

export function getJobsForPreset(preset: PresetName | undefined): RunnerJob[] {
  if (preset === 'layer-0') return getLayer0Jobs();
  if (preset === 'layer-0-smoke') return getLayer0SmokeJobs();
  if (preset === 'layer-1-core-plugins') return getLayer1CorePluginFullJobs();
  if (preset === 'layer-1-core-plugins-smoke') {
    return getLayer1CorePluginSmokeJobs();
  }
  if (preset === 'layer-3-core-stress') return getLayer3CoreStressJobs();
  if (preset === 'public-slate-vs-plate') return getPublicSlateVsPlateJobs();

  return [];
}
