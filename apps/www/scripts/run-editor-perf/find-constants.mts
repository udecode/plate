import {
  FIND_DENSE_ALT_QUERY,
  FIND_DENSE_QUERY,
  FIND_SPARSE_QUERY,
  type FindAction,
  type FindDocKind,
  type FindDocSpec,
  type FindInput,
  type FindReadBack,
  type FindRefreshMode,
  type FindRendering,
  type FindSample,
} from '../../src/app/dev/editor-perf/find-workload';

export type FindDoc = Omit<FindDocSpec, 'rendering'>;

export const FIND_DOCS: readonly FindDoc[] = [
  { blocks: 100, id: 'dense-100', kind: 'dense', query: FIND_DENSE_QUERY },
  { blocks: 1000, id: 'dense-1k', kind: 'dense', query: FIND_DENSE_QUERY },
  { blocks: 10_000, id: 'dense-10k', kind: 'dense', query: FIND_DENSE_QUERY },
  {
    blocks: 10_000,
    id: 'sparse-10k',
    kind: 'sparse',
    query: FIND_SPARSE_QUERY,
  },
  { blocks: 1000, id: 'idle-1k', kind: 'idle', query: '' },
  { blocks: 10_000, id: 'idle-10k', kind: 'idle', query: '' },
];

export type FindCohort = Readonly<{
  action: FindAction;
  doc: string;
  id: string;
  input: FindInput;
}>;

const findCohort = (
  doc: string,
  action: FindAction,
  input: FindInput = 'proxy'
): FindCohort => ({ action, doc, id: `${doc}.${action}.${input}`, input });

export const FIND_COHORTS: readonly FindCohort[] = [
  findCohort('dense-100', 'shift'),
  findCohort('dense-1k', 'no-change'),
  findCohort('dense-1k', 'shift'),
  findCohort('dense-1k', 'create-destroy'),
  findCohort('dense-1k', 'split-above'),
  findCohort('dense-1k', 'query-change'),
  findCohort('dense-1k', 'no-change', 'trusted'),
  findCohort('dense-1k', 'shift', 'trusted'),
  findCohort('dense-1k', 'create-destroy', 'trusted'),
  findCohort('dense-10k', 'no-change'),
  findCohort('dense-10k', 'shift'),
  findCohort('dense-10k', 'split-above'),
  findCohort('dense-10k', 'query-change'),
  findCohort('dense-10k', 'no-change', 'trusted'),
  findCohort('dense-10k', 'shift', 'trusted'),
  findCohort('dense-10k', 'create-destroy', 'trusted'),
  findCohort('sparse-10k', 'no-change'),
  findCohort('idle-1k', 'no-change'),
  findCohort('idle-1k', 'no-change', 'trusted'),
  findCohort('idle-10k', 'no-change'),
];

export type FindCountLine = Readonly<{
  refresh: 'edited-block' | 'none';
  refreshCalls?: number;
  searches?: number;
  storeWrites: number;
  textRunsScanned?: number;
}>;

export const FIND_COUNT_LINES: Partial<
  Record<`${FindDocKind}.${FindAction}`, FindCountLine>
> = {
  'dense.create-destroy': {
    refresh: 'edited-block',
    storeWrites: 1,
    textRunsScanned: 1,
  },
  'dense.no-change': {
    refresh: 'none',
    searches: 1,
    storeWrites: 0,
    textRunsScanned: 1,
  },
  'dense.shift': {
    refresh: 'edited-block',
    storeWrites: 1,
    textRunsScanned: 1,
  },
  'dense.split-above': { refresh: 'none', storeWrites: 1 },
  'idle.no-change': {
    refresh: 'none',
    refreshCalls: 0,
    searches: 0,
    storeWrites: 0,
  },
};

export const FIND_FIRST_FRAME_ACTIONS: ReadonlySet<FindAction> = new Set([
  'create-destroy',
  'shift',
]);

/**
 * The decoration runtime re-reads natively typed nodes 50 to 250 ms after the
 * input, so every burst drains this long before its counters and its CDP
 * window close.
 */
export const FIND_DRAIN_MS = 350;
export const FIND_COUNT_STEPS = 4;
export const FIND_SCAN_FUNCTIONS = [
  'findTextRanges',
  'getTextEntryRanges',
] as const;

export const FIND_SAMPLE_FIELDS = [
  'leafRenders',
  'refreshCalls',
  'refreshKeys',
  'refreshReads',
  'runtimeReads',
  'storeWrites',
] as const;

export const FIND_CALL_TIMEOUT_MS = 180_000;

export type FindExpectation = Readonly<{
  blocks: number;
  matchedBlocks: number;
  matches: number;
  query: string;
}>;

export type FindCdpDelta = Readonly<{
  layoutCount: number;
  recalcStyleCount: number;
  taskDurationMs: number;
}>;

export type FindScan = Readonly<{ textRunsScanned: number; searches: number }>;

export type FindRunOptions = Readonly<{
  plantMs: number;
  refresh: FindRefreshMode;
  rendering: FindRendering;
}>;

export function findDocExpectation(doc: FindDoc): FindExpectation {
  const matches =
    doc.kind === 'dense' ? doc.blocks : doc.kind === 'sparse' ? 1 : 0;

  return {
    blocks: doc.blocks,
    matchedBlocks: matches,
    matches,
    query: doc.query,
  };
}

export function expectAfterFindStep(
  doc: FindDoc,
  action: FindAction,
  index: number
): FindExpectation {
  const mounted = findDocExpectation(doc);

  if (index % 2 === 1) return mounted;
  if (action === 'split-above') {
    return { ...mounted, blocks: mounted.blocks + 1 };
  }
  if (action === 'create-destroy') {
    return { ...mounted, matches: mounted.matches + 1 };
  }
  if (action === 'query-change') {
    return { ...mounted, query: FIND_DENSE_ALT_QUERY };
  }

  return mounted;
}

export function assertFindState({
  actual,
  expected,
  label,
  rendering,
}: {
  actual: FindReadBack;
  expected: FindExpectation;
  label: string;
  rendering: FindRendering;
}) {
  const problems: string[] = [];
  const check = (
    name: string,
    value: number | string,
    want: number | string
  ) => {
    if (value !== want) problems.push(`${name} ${value}, expected ${want}`);
  };

  check('blocks', actual.blocks, expected.blocks);
  check('query', `"${actual.query}"`, `"${expected.query}"`);
  check('matches', actual.matches, expected.matches);
  check('matched blocks', actual.matchedBlocks, expected.matchedBlocks);
  check('fresh search matches', actual.freshMatches, actual.matches);
  if (rendering === 'complete') {
    check('rendered blocks', actual.renderedBlocks, actual.blocks);
    check('painted matches', actual.paintedMatches, actual.freshMatches);
  }
  if (actual.paintMismatch) {
    problems.push(`stale paint: ${actual.paintMismatch}`);
  }
  if (problems.length > 0) {
    throw new Error(
      `Find ${label} read back wrong state: ${problems.join('; ')}`
    );
  }
}

export function describeKeyMisses(sample: FindSample) {
  return sample.refreshExtraCount > 0
    ? `; ${sample.refreshExtraCount} refreshed keys outside the edited block (${sample.refreshExtra.join(', ')})`
    : '';
}
