import type {
  Benchmark,
  Lane,
  Measurement,
  Peer,
  Suite,
  Surface,
} from './schema';

export type Section = 'bench' | 'compare';

export const checkpoints = [
  ['baseline', 'Baseline'],
  ['ready', 'Ready'],
  ['input', 'Input'],
  ['firstCall', 'First call'],
  ['holdingOutput', 'Holding output'],
  ['releasedOutput', 'Released output'],
] as const;

export function matrixRows(suites: Suite[], surfaces: Surface[]) {
  return suites.flatMap((suite) =>
    suite.lanes.flatMap((lane) =>
      surfaces.flatMap((surface) => {
        const result = lane.results[surface.id];
        return result ? [{ suite, lane, surface, result }] : [];
      })
    )
  );
}

export const metrics = [
  {
    id: 'frameMs',
    label: 'Time to frame',
    description: 'Time through two animation frames.',
    unit: 'ms',
    higherIsBetter: false,
  },
  {
    id: 'syncMs',
    label: 'Synchronous work',
    description: 'Time before control returns to the browser.',
    unit: 'ms',
    higherIsBetter: false,
  },
  {
    id: 'gap',
    label: 'Worst frame gap',
    description: 'Longest wait between animation frame callbacks (rAF).',
    unit: 'ms',
    higherIsBetter: false,
  },
  {
    id: 'retainedHeapBytes',
    label: 'Retained heap',
    description: 'Change in V8 heap after garbage collection.',
    unit: 'B',
    higherIsBetter: false,
  },
  {
    id: 'grossAllocBytes',
    label: 'Gross allocation',
    description: 'Bytes allocated before memory is reclaimed.',
    unit: 'B',
    higherIsBetter: false,
  },
] as const;

export type Metric = (typeof metrics)[number];

export function recordedMetrics(lanes: Lane[]) {
  return metrics.filter((metric) =>
    lanes.some((lane) =>
      Object.values(lane.results).some((row) => row[metric.id] != null)
    )
  );
}

const decimal = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

export function formatValue(value: number, unit: Metric['unit'] = 'B') {
  if (unit === 'ms') return `${decimal.format(value)} ms`;
  const size = Math.abs(value);
  if (size >= 1024 ** 2) return `${decimal.format(value / 1024 ** 2)} MiB`;
  if (size >= 1024) return `${decimal.format(value / 1024)} KiB`;
  return `${decimal.format(value)} B`;
}

export function rank(
  lane: Lane,
  surfaces: Surface[],
  metric: {
    id: keyof Omit<Measurement, 'stages'>;
    higherIsBetter: boolean;
  }
) {
  return surfaces
    .flatMap((surface) => {
      const value = lane.results[surface.id]?.[metric.id];
      return value == null ? [] : [{ surface, value }];
    })
    .sort((a, b) =>
      metric.higherIsBetter ? b.value - a.value : a.value - b.value
    );
}

/** Picks the opening workload by spread, not by hand, so the default favors no editor. */
export function widestLane(suite: Suite) {
  const spread = (lane: Lane) => {
    const values = Object.values(lane.results).map((row) => row.frameMs);
    return Math.max(...values) - Math.min(...values);
  };
  return suite.lanes.reduce((widest, lane) =>
    spread(lane) > spread(widest) ? lane : widest
  );
}

export const groups = ['React', 'Vanilla'] as const;

function pairedResults({ surfaces, suites }: Benchmark, peer?: Peer) {
  return suites.flatMap((suite) =>
    suite.lanes.flatMap((lane) =>
      groups.flatMap((group) => {
        const rows = rank(
          lane,
          surfaces.filter((row) => row.group === group),
          { id: 'frameMs', higherIsBetter: false }
        );
        const plate = rows.filter((row) => row.surface.editor === 'plate');
        const matches = rows.filter((row) =>
          peer ? row.surface.editor === peer.id : row.surface.editor !== 'plate'
        );
        return matches.length && plate.length
          ? [{ suite, lane, group, plate, matches }]
          : [];
      })
    )
  );
}

export function peerWins(report: Benchmark) {
  return pairedResults(report).flatMap(({ plate, matches, ...row }) =>
    matches[0].value < plate[0].value
      ? [{ ...row, best: matches[0], plate: plate[0] }]
      : []
  );
}

export function peerSlices(report: Benchmark, peer: Peer) {
  return pairedResults(report, peer);
}

const ACTION_LABELS: Record<string, string> = {
  apply: 'apply',
  'backspace-char': 'backspace',
  'backspace-merge': 'backspace merge',
  'cell-type': 'type in cell',
  clear: 'clear',
  cold: 'cold mount',
  'delete-col': 'delete column',
  'delete-row': 'delete row',
  'enter-split': 'split paragraph',
  'format-bold': 'toggle bold',
  'insert-col': 'insert column',
  'insert-row': 'insert row',
  mount: 'mount',
  'multi-cell-select': 'select cells',
  'paste-large-32kb': 'paste 32 KB',
  'paste-plain': 'paste text',
  prebuilt: 'prebuilt mount',
  redo: 'redo',
  'replace-selection': 'replace selection',
  'scroll-sweep': 'scroll sweep',
  'scroll-then-type': 'scroll then type',
  'serialize-json': 'serialize JSON',
  'toggle-hook-state': 'toggle hook state',
  type: 'type',
  'type-active': 'type with active matches',
  'type-end': 'type at end',
  'type-in-node': 'type in node',
  'type-inside': 'type inside',
  'type-middle': 'type in middle',
  'type-sibling': 'type in sibling',
  'type-start': 'type at start',
  undo: 'undo',
};

const STANDALONE_LANE_LABELS: Record<string, string> = {
  'ai-stream-40-chunks': 'AI stream (40 chunks)',
  'continuous-scroll-10k': 'Continuous scroll (10,000 blocks)',
  'hover-chrome-sweep-10k': 'Hover chrome sweep (10,000 blocks)',
  'ime-composition-500': 'IME composition (500 blocks)',
  'paste-html-200-blocks': 'Paste 200 HTML blocks',
  'paste-html-table-30x8': 'Paste 30×8 HTML table',
  'paste-html-wrapped-200': 'Paste 200 wrapped HTML blocks',
  'range-delete-400-blocks': 'Delete 400-block range',
  'select-all-delete-500': 'Select all and delete (500 blocks)',
  'select-all-format-bold-500': 'Select all and bold (500 blocks)',
  'selection-sweep-500': 'Selection sweep (500 blocks)',
  'type-burst-40-10k': '40-keystroke burst (10,000 blocks)',
};

const count = new Intl.NumberFormat('en-US');

function formatSubject(raw: string) {
  const mixed = /^mixed-(\d+)$/.exec(raw);
  if (mixed) return `${count.format(Number(mixed[1]))}-block mixed doc`;
  const rich = /^rich-(\d+)$/.exec(raw);
  if (rich) return `${count.format(Number(rich[1]))}-block rich doc`;
  const code = /^code-(\d+)$/.exec(raw);
  if (code) return `${count.format(Number(code[1]))}-line code doc`;
  const table = /^table-(\d+)x(\d+)$/.exec(raw);
  if (table) return `${table[1]}×${table[2]} table`;
  if (raw === 'table-in-doc-2k') return 'Table in 2,000-block doc';
  const multi = /^multi-(\d+)$/.exec(raw);
  if (multi) return `${multi[1]} editors`;
  const cards = /^hooks-cards-(\d+)$/.exec(raw);
  if (cards) return `${cards[1]} hook cards`;
  const containers = /^hooks-container-(\d+)$/.exec(raw);
  if (containers) return `${containers[1]} hook containers`;
  const find = /^find-decorations-(\d+)$/.exec(raw);
  if (find) return `Find highlights (${count.format(Number(find[1]))} blocks)`;
  if (raw === 'long-paragraph-10k') return '10,000-char paragraph';
  return raw.replaceAll('-', ' ');
}

export function formatLaneLabel(label: string) {
  if (label in STANDALONE_LANE_LABELS) return STANDALONE_LANE_LABELS[label];
  const [subject, action] = label.split(':');
  if (!action) return formatSubject(label);
  return `${formatSubject(subject)} · ${ACTION_LABELS[action] ?? action.replaceAll('-', ' ')}`;
}

export function representativePeerSlices<
  T extends ReturnType<typeof peerSlices>[number],
>(slices: readonly T[]) {
  const byKey = new Map<string, T>();
  const peak = (row: T) =>
    Math.max(
      ...row.plate.map((r) => r.value),
      ...row.matches.map((r) => r.value)
    );
  for (const row of slices) {
    const key = `${row.suite.id}:${row.group}`;
    const existing = byKey.get(key);
    if (!existing || peak(row) > peak(existing)) {
      byKey.set(key, row);
    }
  }
  return [...byKey.values()];
}

export function warning({ provenance, downloadRun }: Benchmark) {
  return [
    provenance.draft && 'Draft with synthetic data. Do not cite these numbers.',
    provenance.dirty && 'Dirty checkout.',
    !provenance.dirty &&
      downloadRun.dirty &&
      'Dirty checkout for the download measurements.',
  ]
    .filter(Boolean)
    .join(' ');
}

export function methodFields({ provenance: p, downloadRun }: Benchmark) {
  return {
    'Report date': p.publishedAt,
    Commit: p.commit,
    Checkout: p.dirty ? 'Dirty' : 'Clean',
    Status: p.draft ? 'Draft' : 'Published',
    CPU: p.cpu,
    Memory: `${decimal.format(p.memoryBytes / 1024 ** 3)} GiB`,
    OS: p.os,
    Chrome: p.chrome,
    Bun: p.bun,
    'Package SHA-256': p.packageSha256,
    'Download run': downloadRun.publishedAt,
    'Download commit': downloadRun.commit,
    'Download checkout': downloadRun.dirty ? 'Dirty' : 'Clean',
    'Download Bun': downloadRun.bun,
  };
}

type ConditionFormats = Record<
  string,
  [label: string, format?: (raw: string) => string]
>;

function sentence(raw: string) {
  const words = raw
    .replaceAll(/(?<=[a-z\d])(?=[A-Z])/g, ' ')
    .replaceAll(/(?<!\d)-/g, ' ')
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

type Json = boolean | number | string | null | Json[] | { [key: string]: Json };

function readable(value: Json): string {
  if (value === null) return 'None';
  if (typeof value === 'number') return decimal.format(value);
  if (typeof value === 'boolean') return value ? 'On' : 'Off';
  if (Array.isArray(value)) return value.map(readable).join(', ') || 'None';
  if (typeof value === 'object') {
    return Object.entries(value)
      .map(([key, item]) => `${sentence(key)}: ${readable(item)}`)
      .join(', ');
  }
  return value.replaceAll(/[[\]{}"]/g, '');
}

function readableRaw(raw: string) {
  try {
    return readable(JSON.parse(raw));
  } catch {
    return readable(raw);
  }
}

function formatConditions(lines: readonly string[], formats: ConditionFormats) {
  return Object.fromEntries(
    lines.map((line) => {
      const [key, ...rest] = line.split(':');
      const raw = rest.join(':').trim();
      const [label, format = readableRaw] = formats[key] ?? [sentence(key)];
      return [label, raw === 'null' ? 'None' : format(raw)];
    })
  );
}

function pixels(raw: string) {
  const { width, height } = JSON.parse(raw) as {
    width: number;
    height: number;
  };
  return `${width} × ${height} px`;
}

const THROTTLING_FLAGS = [
  '--disable-background-timer-throttling',
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
];

function browserFlags(raw: string) {
  const flags = JSON.parse(raw) as string[];
  const unthrottled = THROTTLING_FLAGS.every((flag) => flags.includes(flag));
  const rest = unthrottled
    ? flags.filter((flag) => !THROTTLING_FLAGS.includes(flag))
    : flags;
  return readable([
    ...(unthrottled ? ['Timer and background throttling disabled'] : []),
    ...rest.map((flag) => sentence(flag.replace(/^--/, ''))),
  ]);
}

function contention(raw: string) {
  const { coreCount, meanBusyPct, noisySamples, peakBusyPct } = JSON.parse(
    raw
  ) as Record<
    'coreCount' | 'meanBusyPct' | 'noisySamples' | 'peakBusyPct',
    number
  >;
  return `${meanBusyPct.toFixed(1)}% mean, ${peakBusyPct.toFixed(1)}% peak (${coreCount} cores, ${noisySamples} noisy)`;
}

const machineFormats: ConditionFormats = {
  viewport: ['Viewport', pixels],
  scrollContainerPx: ['Scroll container', pixels],
  reactCompiler: ['React Compiler'],
  buildMode: ['Build mode', sentence],
  harness: ['Harness', sentence],
  warmupDocument: ['Warmup document', sentence],
  browserArgs: ['Browser flags', browserFlags],
  aggregation: ['Aggregation', sentence],
  execution: [
    'Execution',
    (raw) => sentence(raw).replace('browser ', 'browser, '),
  ],
  contention: ['CPU contention', contention],
  loadBefore: ['Load average before'],
  loadAfter: ['Load average after'],
};

/** Wordgard is measured on /bench but is not one of the editors /compare covers. */
const UNCOMPARED_EDITOR = 'wordgard';

export function formatMachineConditions(
  lines: readonly string[],
  { surfaces }: Benchmark,
  section: Section
): Record<string, string> {
  const editors =
    section === 'compare'
      ? surfaces
          .filter((row) => row.editor !== UNCOMPARED_EDITOR)
          .map((row) => (row.editor === 'plate' ? 'Plate' : row.label))
      : surfaces.map((row) => row.label);
  return formatConditions(lines, {
    ...machineFormats,
    surfaces: ['Editors', () => [...new Set(editors)].join(', ')],
  });
}

const downloadFormats: ConditionFormats = {
  format: ['Format', (raw) => raw.toUpperCase()],
  minify: ['Minified', (raw) => (raw === 'true' ? 'Yes' : 'No')],
  external: [
    'External',
    (raw) => {
      const names = JSON.parse(raw) as string[];
      return readable([
        ...new Set(names.map((name) => name.replace(/\/\*$/, ''))),
      ]);
    },
  ],
  css: ['CSS', (raw) => (raw === 'true' ? 'Included' : 'Excluded')],
};

export function formatDownloadConditions(
  lines: readonly string[]
): Record<string, string> {
  return formatConditions(lines, downloadFormats);
}

/** Drops git revisions such as `wordgardRef`, which name no npm package. */
export function methodologyVersions(
  { provenance: { versions } }: Benchmark,
  section: Section
): Record<string, string> {
  const { platejs, ...rest } = versions;
  return {
    platejs,
    ...Object.fromEntries(
      Object.entries(rest)
        .filter(
          ([name]) =>
            !name.endsWith('Ref') &&
            (section === 'bench' || name !== UNCOMPARED_EDITOR)
        )
        .sort(([a], [b]) => a.localeCompare(b))
    ),
  };
}
