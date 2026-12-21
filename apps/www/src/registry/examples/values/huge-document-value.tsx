import { faker } from '@faker-js/faker';
import type { Value } from 'platejs';

type HugeDocumentBlock = {
  text: string;
  type: 'heading-one' | 'paragraph';
};

export type EngineKind = 'plate' | 'upstream-slate';
export type ContentVisibilityMode = 'chunk' | 'element' | 'none';
export type MountedEngines = 'both' | EngineKind;

export type EngineStatistics = {
  averageKeyPressDuration: number | null;
  lastKeyPressDuration: number | null;
  lastLongAnimationFrameDuration: number | null;
};

export const defaultStatistics: EngineStatistics = {
  averageKeyPressDuration: null,
  lastKeyPressDuration: null,
  lastLongAnimationFrameDuration: null,
};

export const STAT_METRICS: ReadonlyArray<
  readonly [string, keyof EngineStatistics, string]
> = [
  ['Last keypress (ms)', 'lastKeyPressDuration', 'PerformanceEventTiming'],
  [
    'Average of last 10 keypresses (ms)',
    'averageKeyPressDuration',
    'PerformanceEventTiming',
  ],
  [
    'Last long animation frame (ms)',
    'lastLongAnimationFrameDuration',
    'PerformanceLongAnimationFrameTiming',
  ],
];

export type HugeDocumentConfig = {
  blocks: number;
  chunkDivs: boolean;
  chunkOutlines: boolean;
  chunkSize: number;
  chunking: boolean;
  contentVisibilityMode: ContentVisibilityMode;
  mountedEngines: MountedEngines;
  showSelectedHeadings: boolean;
  strictMode: boolean;
};

export const HUGE_DOCUMENT_BLOCK_OPTIONS: ReadonlyArray<[string, string]> = [
  2, 1000, 2500, 5000, 7500, 10_000, 15_000, 20_000, 25_000, 30_000, 40_000,
  50_000, 100_000, 200_000,
].map((n) => [String(n), String(n).replace(/(\d{3})$/, ',$1')]);
export const HUGE_DOCUMENT_CHUNK_SIZE_OPTIONS: ReadonlyArray<[string, string]> =
  [3, 10, 100, 1000].map((n) => [String(n), String(n)]);
export const HUGE_DOCUMENT_ENGINE_OPTIONS: ReadonlyArray<[string, string]> = [
  ['both', 'Plate + upstream Slate'],
  ['plate', 'Plate only'],
  ['upstream-slate', 'Upstream Slate only'],
];

const DEFAULT_HUGE_DOCUMENT_BLOCKS = 10_000;
const HEADING_INTERVAL = 100;
const cachedHugeDocumentBlocks: HugeDocumentBlock[] = [];

const DEFAULT_CONFIG: HugeDocumentConfig = {
  blocks: DEFAULT_HUGE_DOCUMENT_BLOCKS,
  chunkDivs: true,
  chunkOutlines: false,
  chunkSize: 1000,
  chunking: true,
  contentVisibilityMode: 'chunk',
  mountedEngines: 'both',
  showSelectedHeadings: false,
  strictMode: false,
};

const PARAM_KEYS: Record<keyof HugeDocumentConfig, string> = {
  blocks: 'blocks',
  chunkDivs: 'chunk_divs',
  chunkOutlines: 'chunk_outlines',
  chunkSize: 'chunk_size',
  chunking: 'chunking',
  contentVisibilityMode: 'content_visibility',
  mountedEngines: 'engines',
  showSelectedHeadings: 'selected_headings',
  strictMode: 'strict',
};

const ENUM_OPTIONS = {
  contentVisibilityMode: ['none', 'element', 'chunk'] as const,
  mountedEngines: ['both', 'plate', 'upstream-slate'] as const,
};

const getSearchParams = () =>
  typeof document === 'undefined'
    ? null
    : new URLSearchParams(document.location.search);

export function getInitialHugeDocumentConfig(): HugeDocumentConfig {
  const params = getSearchParams();
  const next: Record<string, boolean | number | string> = { ...DEFAULT_CONFIG };
  for (const [field, key] of Object.entries(PARAM_KEYS) as Array<
    [keyof HugeDocumentConfig, string]
  >) {
    const raw = params?.get(key);
    if (!raw) continue;
    const fallback = DEFAULT_CONFIG[field];
    if (typeof fallback === 'boolean') next[field] = raw === 'true';
    else if (typeof fallback === 'number') {
      next[field] = Number.parseInt(raw, 10) || fallback;
    } else if (
      (
        ENUM_OPTIONS[field as keyof typeof ENUM_OPTIONS] as readonly string[]
      ).includes(raw)
    ) {
      next[field] = raw;
    }
  }
  return next as HugeDocumentConfig;
}

export function writeHugeDocumentSearchParams(config: HugeDocumentConfig) {
  const params = getSearchParams();
  if (!params) return;
  for (const [field, key] of Object.entries(PARAM_KEYS) as Array<
    [keyof HugeDocumentConfig, string]
  >) {
    params.set(key, String(config[field]));
  }
  history.replaceState({}, '', `?${params.toString()}`);
}

export function getMountedEngines({
  mountedEngines,
}: Pick<HugeDocumentConfig, 'mountedEngines'>) {
  return mountedEngines === 'both'
    ? (['plate', 'upstream-slate'] as const)
    : [mountedEngines];
}

export function createHugeDocumentBenchmarkHref(config: HugeDocumentConfig) {
  const params = new URLSearchParams({
    blocks: String(config.blocks),
    chunk_size: String(config.chunkSize),
    chunking: String(config.chunking),
    content_visibility: config.contentVisibilityMode,
    scenario_workload: 'huge-mixed-block',
  });
  return `/dev/editor-perf?${params.toString()}` as const;
}

const buildHugeDocumentBlocks = (blocks: number): HugeDocumentBlock[] => {
  faker.seed(1);

  return Array.from({ length: blocks }, (_, index) =>
    index % HEADING_INTERVAL === 0
      ? { text: faker.lorem.sentence(), type: 'heading-one' }
      : { text: faker.lorem.paragraph(), type: 'paragraph' }
  );
};

const getHugeDocumentBlocks = (
  blocks = DEFAULT_HUGE_DOCUMENT_BLOCKS
): HugeDocumentBlock[] => {
  if (cachedHugeDocumentBlocks.length < blocks) {
    cachedHugeDocumentBlocks.length = 0;
    cachedHugeDocumentBlocks.push(...buildHugeDocumentBlocks(blocks));
  }
  return structuredClone(cachedHugeDocumentBlocks.slice(0, blocks));
};

export const createHugeDocumentValue = ({
  blocks = DEFAULT_HUGE_DOCUMENT_BLOCKS,
  engine = 'plate',
}: {
  blocks?: number;
  engine?: EngineKind;
} = {}): Value =>
  getHugeDocumentBlocks(blocks).map(({ text, type }) =>
    engine === 'plate' && type === 'heading-one'
      ? { children: [{ text }], level: 1, type: 'heading' }
      : { children: [{ text }], type }
  );
