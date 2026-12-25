import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { arch, cpus, platform, totalmem } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  type ScenarioId,
  type ScenarioWorkloadId,
  summarize,
  type VisibilityMode,
} from './shared.mts';

export type PublicBenchLane = Readonly<{
  chunkSize: number;
  chunking: boolean;
  expectsCodeElements: boolean;
  expectsVirtualized: boolean;
  id:
    | 'upstream-slate'
    | 'plite-default'
    | 'plite-virtualized'
    | 'plate-core-default'
    | 'plate-core-virtualized'
    | 'plate-basic-default'
    | 'plate-basic-virtualized';
  label: string;
  scenario: ScenarioId;
  visibility: VisibilityMode;
}>;

export type PublicBenchInspect = Readonly<{
  codeElements: number;
  docBlocks: number;
  firstBlockDomText: string;
  firstBlockText: string;
  isVirtualized: boolean;
  mountedDomBlocks: number;
  scrollHeight: number;
  viewportHeight: number;
}>;

export type PublicBenchMountSample = Readonly<{
  commitMs: number;
  domNodes: number;
  firstPaintMs: number;
  inspect: PublicBenchInspect;
  layoutCount: number;
  layoutDurationMs: number;
  recalcStyleCount: number;
  recalcStyleDurationMs: number;
  settledPaintMs: number;
  taskDurationMs: number;
}>;

export type PublicBenchTypingRound = Readonly<{
  expectedPrefix: string;
  inspect: PublicBenchInspect;
  layoutCount: number;
  layoutDurationMs: number;
  recalcStyleCount: number;
  recalcStyleDurationMs: number;
  samples: number[];
  taskDurationPerKeyMs: number;
  verified: boolean;
}>;

export const PUBLIC_BENCH_LANES: readonly PublicBenchLane[] = [
  {
    chunkSize: 1000,
    chunking: true,
    expectsCodeElements: true,
    expectsVirtualized: false,
    id: 'upstream-slate',
    label: 'Slate (chunked)',
    scenario: 'upstream-slate',
    visibility: 'chunk',
  },
  {
    chunkSize: 1000,
    chunking: false,
    expectsCodeElements: true,
    expectsVirtualized: false,
    id: 'plite-default',
    label: 'Plite (default)',
    scenario: 'slate',
    visibility: 'none',
  },
  {
    chunkSize: 1000,
    chunking: true,
    expectsCodeElements: true,
    expectsVirtualized: true,
    id: 'plite-virtualized',
    label: 'Plite (virtualized)',
    scenario: 'slate',
    visibility: 'none',
  },
  {
    chunkSize: 1000,
    chunking: false,
    expectsCodeElements: false,
    expectsVirtualized: false,
    id: 'plate-core-default',
    label: 'Plate core (default)',
    scenario: 'plate-core',
    visibility: 'none',
  },
  {
    chunkSize: 1000,
    chunking: true,
    expectsCodeElements: false,
    expectsVirtualized: true,
    id: 'plate-core-virtualized',
    label: 'Plate core (virtualized)',
    scenario: 'plate-core',
    visibility: 'none',
  },
  {
    chunkSize: 1000,
    chunking: false,
    expectsCodeElements: true,
    expectsVirtualized: false,
    id: 'plate-basic-default',
    label: 'Plate with basic plugins (default)',
    scenario: 'plate-basic',
    visibility: 'none',
  },
  {
    chunkSize: 1000,
    chunking: true,
    expectsCodeElements: true,
    expectsVirtualized: true,
    id: 'plate-basic-virtualized',
    label: 'Plate with basic plugins (virtualized)',
    scenario: 'plate-basic',
    visibility: 'none',
  },
];

export function readJsonVersion(filePath: string) {
  if (!existsSync(filePath)) return null;

  return (
    (JSON.parse(readFileSync(filePath, 'utf-8')) as { version?: string })
      .version ?? null
  );
}

export function readPublicBenchMetadata() {
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const wwwDir = path.resolve(scriptDir, '../..');
  const repoRoot = path.resolve(wwwDir, '../..');
  const wwwPkg = JSON.parse(
    readFileSync(path.join(wwwDir, 'package.json'), 'utf-8')
  ) as { dependencies?: Record<string, string> };

  let gitHead = 'unknown';

  try {
    gitHead = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: repoRoot,
      encoding: 'utf-8',
    }).trim();
  } catch {
    gitHead = 'unknown';
  }

  return {
    gitHead,
    host: {
      arch: arch(),
      cores: cpus().length,
      cpu: cpus()[0]?.model ?? 'unknown',
      memoryGb: Math.round(totalmem() / 1024 ** 3),
      platform: platform(),
    },
    versions: {
      platejs: readJsonVersion(
        path.join(repoRoot, 'packages/platejs/package.json')
      ),
      react: wwwPkg.dependencies?.react ?? null,
      slate: wwwPkg.dependencies?.slate ?? null,
      slateReact: wwwPkg.dependencies?.['slate-react'] ?? null,
    },
  };
}

export function roundMs(value: number) {
  return Math.round(value * 100) / 100;
}

export function summarizeNumbers(values: number[]) {
  const stats = summarize(values);

  if (!stats) return null;

  return {
    max: roundMs(stats.max ?? 0),
    mean: roundMs(stats.mean),
    median: roundMs(stats.median ?? 0),
    min: roundMs(stats.min ?? 0),
    p95: roundMs(stats.p95 ?? 0),
    samples: stats.samples,
  };
}

export function verifyPublicMountInspect({
  blocks,
  inspect,
  lane,
  workload,
}: {
  blocks: number;
  inspect: PublicBenchInspect;
  lane: PublicBenchLane;
  workload: ScenarioWorkloadId;
}) {
  if (inspect.docBlocks !== blocks) {
    throw new Error(
      `${lane.id} (${workload}): expected ${blocks} doc blocks, got ${inspect.docBlocks}`
    );
  }

  if (lane.expectsVirtualized) {
    if (!inspect.isVirtualized) {
      throw new Error(
        `${lane.id} (${workload}): expected virtualized viewport`
      );
    }
    if (inspect.mountedDomBlocks <= 8 || inspect.mountedDomBlocks >= blocks) {
      throw new Error(
        `${lane.id} (${workload}): expected bounded virtualized DOM blocks in (8, ${blocks}), got ${inspect.mountedDomBlocks}`
      );
    }
  } else if (inspect.mountedDomBlocks !== blocks) {
    throw new Error(
      `${lane.id} (${workload}): expected ${blocks} mounted DOM blocks, got ${inspect.mountedDomBlocks}`
    );
  }

  if (workload === 'huge-code' && lane.expectsCodeElements) {
    const expectedCode = lane.expectsVirtualized
      ? inspect.mountedDomBlocks
      : blocks;

    if (inspect.codeElements !== expectedCode) {
      throw new Error(
        `${lane.id} (${workload}): expected ${expectedCode} <code> elements, got ${inspect.codeElements}`
      );
    }
  }
}
