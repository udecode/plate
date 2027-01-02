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

function queryTerms(token: string) {
  const terms = [token];
  if (token.endsWith('ing') && token.length > 4) {
    const stem = token.slice(0, -3);
    terms.push(stem, `${stem}e`);
    if (stem.length > 2 && stem.at(-1) === stem.at(-2)) {
      terms.push(stem.slice(0, -1));
    }
  } else if (token.endsWith('s') && token.length > 3) {
    terms.push(token.slice(0, -1));
  }
  return terms;
}

export function matchesMatrixQuery(
  { lane, suite, surface }: { lane: Lane; suite: Suite; surface: Surface },
  query: string
) {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return true;
  const haystack = [
    `${suite.id}:${lane.id}`,
    suite.label,
    lane.label,
    formatLaneLabel(lane.label),
    formatLaneDescription(lane.label, lane.description),
    surface.id,
    surface.label,
    surface.group,
    surface.mode,
  ]
    .join(' ')
    .toLowerCase();
  return tokens.every((token) =>
    queryTerms(token).some((term) => haystack.includes(term))
  );
}

export const metrics = [
  {
    id: 'frameMs',
    label: 'Time to paint',
    description:
      'Time from the action until the browser finishes painting the screen. Lower is better.',
    unit: 'ms',
    higherIsBetter: false,
  },
  {
    id: 'syncMs',
    label: 'Main-thread work',
    description:
      'JavaScript time that blocks the browser before it can paint. Lower is better.',
    unit: 'ms',
    higherIsBetter: false,
  },
  {
    id: 'gap',
    label: 'Worst frame gap',
    description:
      'Longest pause between painted frames. Anything over 16.7 ms drops below 60 fps. Lower is better.',
    unit: 'ms',
    higherIsBetter: false,
  },
  {
    id: 'retainedHeapBytes',
    label: 'Memory kept',
    description:
      'JavaScript heap still held after garbage collection. Lower is better.',
    unit: 'B',
    higherIsBetter: false,
  },
  {
    id: 'grossAllocBytes',
    label: 'Memory allocated',
    description:
      'Total JavaScript bytes allocated during the action, including short-lived garbage. Lower is better.',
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

const count = new Intl.NumberFormat('en-US');
const decimal = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

/** A fixed fraction length per unit keeps decimals aligned down a column. */
const fixed = (digits: number) =>
  new Intl.NumberFormat('en-US', {
    maximumFractionDigits: digits,
    minimumFractionDigits: digits,
  });
const milliseconds = fixed(1);
const binarySize = fixed(2);

export function formatValueParts(value: number, unit: Metric['unit'] = 'B') {
  if (unit === 'ms') return { amount: milliseconds.format(value), unit: 'ms' };
  const size = Math.abs(value);
  if (size >= 1024 ** 2) {
    return { amount: binarySize.format(value / 1024 ** 2), unit: 'MiB' };
  }
  if (size >= 1024) {
    return { amount: binarySize.format(value / 1024), unit: 'KiB' };
  }
  return { amount: count.format(value), unit: 'B' };
}

export function formatValue(value: number, unit: Metric['unit'] = 'B') {
  const parts = formatValueParts(value, unit);
  return `${parts.amount} ${parts.unit}`;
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

const STANDALONE_LANE_DESCRIPTIONS: Record<string, string> = {
  'ai-stream-40-chunks': 'Append 40 streamed text chunks into the editor.',
  'continuous-scroll-10k':
    'Scroll continuously through a 10,000-block document.',
  'hover-chrome-sweep-10k':
    'Move the pointer across blocks in a 10,000-block document.',
  'ime-composition-500': 'Commit an IME composition in a 500-block document.',
  'paste-html-200-blocks':
    'Paste 200 HTML paragraphs and headings from the clipboard.',
  'paste-html-table-30x8': 'Paste a 30-by-8 HTML table from the clipboard.',
  'paste-html-wrapped-200':
    'Paste 200 HTML blocks wrapped in nested containers.',
  'range-delete-400-blocks': 'Select and delete a 400-block range in one edit.',
  'select-all-delete-500': 'Select all 500 blocks and delete the document.',
  'select-all-format-bold-500':
    'Select all 500 blocks and toggle bold formatting.',
  'selection-sweep-500': 'Extend a text selection across a 500-block document.',
  'type-burst-40-10k':
    'Type 40 consecutive characters in a 10,000-block document.',
};

const ACTION_DESCRIPTIONS: Record<string, string> = {
  apply: 'Highlight all search matches across the document.',
  'backspace-char': 'Press Backspace to delete one character.',
  'backspace-merge': 'Press Backspace at a block start to merge paragraphs.',
  'cell-type': 'Type a character inside a table cell.',
  clear: 'Clear all active search match highlights.',
  cold: 'Parse initial data and mount a fresh editor.',
  'delete-col': 'Delete a column from the table.',
  'delete-row': 'Delete a row from the table.',
  'enter-split': 'Press Enter to split a paragraph into two blocks.',
  'format-bold': 'Toggle bold formatting on a selected text range.',
  'insert-col': 'Insert a new column into the table.',
  'insert-row': 'Insert a new row into the table.',
  'multi-cell-select': 'Drag a selection across multiple table cells.',
  'paste-large-32kb': 'Paste 32 KB of plain text into the document.',
  'paste-plain': 'Paste plain text at the current cursor position.',
  prebuilt: 'Mount an editor from a prebuilt document state.',
  redo: 'Redo the last undone document edit.',
  'replace-selection': 'Replace a selected text range with typed text.',
  'scroll-sweep': 'Scroll across the viewport of a large document.',
  'scroll-then-type': 'Scroll deep into the document, then type a character.',
  'serialize-json': 'Convert the full document state into JSON.',
  'toggle-hook-state':
    'Toggle external React hook state across subscribed cards.',
  'type-active': 'Type while search match highlights remain active.',
  'type-end': 'Type a character at the end of the document.',
  'type-in-node': 'Type inside a card subscribed to React hooks.',
  'type-inside': 'Type inside a container with React hook subscribers.',
  'type-middle': 'Type a character in the middle of the document.',
  'type-sibling': 'Type in a sibling block next to subscribed cards.',
  'type-start': 'Type a character at the start of the document.',
  undo: 'Undo the previous document edit.',
};

const PLACEHOLDER_DESCRIPTION = /\bworkload\s*\([^)]+\)\.?$/i;

export function formatLaneDescription(label: string, fallback?: string) {
  if (fallback && !PLACEHOLDER_DESCRIPTION.test(fallback)) return fallback;
  if (label in STANDALONE_LANE_DESCRIPTIONS) {
    return STANDALONE_LANE_DESCRIPTIONS[label];
  }
  const [subject, action] = label.split(':');
  if (action === 'mount') {
    if (subject === 'table-in-doc-2k') {
      return 'Mount a table inside a 2,000-block document.';
    }
    if (subject.startsWith('table-')) {
      return 'Render a fresh table with all cells mounted.';
    }
    if (subject.startsWith('multi-')) {
      return 'Mount all editor instances together on one page.';
    }
    if (subject.startsWith('hooks-cards-')) {
      return 'Mount cards with live React hook subscribers.';
    }
    if (subject.startsWith('hooks-container-')) {
      return 'Mount containers with live React hook subscribers.';
    }
    return 'Mount the editor and paint its initial content.';
  }
  if (action === 'type') {
    if (subject.startsWith('multi-')) {
      return 'Type a character in one of the mounted editors.';
    }
    if (subject === 'long-paragraph-10k') {
      return 'Insert a character into one 10,000-character paragraph.';
    }
    return 'Type a single character into the document.';
  }
  if (action && action in ACTION_DESCRIPTIONS) {
    return ACTION_DESCRIPTIONS[action];
  }
  return `Measure ${formatLaneLabel(label)}.`;
}

export function formatDocumentLabel(label: string) {
  const [subject] = label.split(':');
  return formatSubject(subject);
}

export type Group = (typeof groups)[number];

/** Picks mount lanes with both paint and heap data, largest document first. */
export function overviewLanes(suites: Suite[]) {
  const mount = suites.find((suite) => suite.id === 'mount') ?? suites[0];
  const withHeap = mount.lanes.filter((lane) =>
    Object.values(lane.results).some((row) => row.retainedHeapBytes != null)
  );
  const candidates = withHeap.length ? withHeap : mount.lanes;
  const rankWeight = (lane: Lane) => {
    if (lane.id === 'mixed-10000:cold') return Number.MAX_SAFE_INTEGER;
    const digits = /(\d+)/.exec(lane.id);
    return digits ? Number(digits[1]) : 0;
  };
  return [...candidates].sort((a, b) => rankWeight(b) - rankWeight(a));
}

export type DownloadRow = {
  bytes: number;
  cssGzipBytes: number;
  gzipBytes: number;
  highlight: boolean;
  id: string;
  label: string;
  meta: string;
  tier: string;
};

export function downloadComparison(
  { downloads, surfaces }: Pick<Benchmark, 'downloads' | 'surfaces'>,
  group: Group,
  selectedTier?: string
) {
  const byId = new Map(surfaces.map((surface) => [surface.id, surface]));
  const joined = downloads.flatMap((row) => {
    const surface = byId.get(row.surface);
    return surface
      ? [
          {
            ...row,
            bytes: row.gzipBytes + row.cssGzipBytes,
            surface,
          },
        ]
      : [];
  });
  const groupRows = joined.filter((row) => row.surface.group === group);
  const hasPeers = groupRows.some((row) => row.surface.editor !== 'plate');

  if (hasPeers) {
    const tiers = [...new Set(groupRows.map((row) => row.tier))];
    const tier =
      selectedTier && tiers.includes(selectedTier)
        ? selectedTier
        : tiers.reduce((best, candidate) => {
            const countOf = (name: string) =>
              groupRows.filter((row) => row.tier === name).length;
            return countOf(candidate) > countOf(best) ? candidate : best;
          }, tiers[0]);
    const rows: DownloadRow[] = groupRows
      .filter((row) => row.tier === tier)
      .sort(
        (a, b) =>
          a.bytes - b.bytes || a.surface.label.localeCompare(b.surface.label)
      )
      .map((row) => ({
        bytes: row.bytes,
        cssGzipBytes: row.cssGzipBytes,
        gzipBytes: row.gzipBytes,
        highlight: row.surface.editor === 'plate',
        id: `${row.surface.id}:${row.tier}`,
        label: row.surface.label,
        meta: `${row.tier} · ${row.surface.mode}`,
        tier: row.tier,
      }));
    return { hasPeers: true, rows, tier, tiers };
  }

  const scoped = groupRows.length ? groupRows : joined;
  const rows: DownloadRow[] = [...scoped]
    .sort(
      (a, b) =>
        a.bytes - b.bytes || a.surface.label.localeCompare(b.surface.label)
    )
    .map((row) => ({
      bytes: row.bytes,
      cssGzipBytes: row.cssGzipBytes,
      gzipBytes: row.gzipBytes,
      highlight: row.surface.editor === 'plate',
      id: `${row.surface.id}:${row.tier}`,
      label: `${row.surface.label} · ${row.tier}`,
      meta: `${row.surface.group} · ${row.surface.mode}`,
      tier: row.tier,
    }));
  return { hasPeers: false, rows, tier: undefined, tiers: [] as string[] };
}

const utcDate = new Intl.DateTimeFormat('en-US', {
  day: 'numeric',
  month: 'long',
  timeZone: 'UTC',
  year: 'numeric',
});

export function provenanceStamp({ provenance }: Pick<Benchmark, 'provenance'>) {
  const date = utcDate.format(new Date(provenance.publishedAt));
  const chromeMajor = provenance.chrome.split('.')[0];
  const roundsLine = provenance.conditions.find((line) =>
    line.startsWith('rounds:')
  );
  const roundsMatch = roundsLine ? /(\d+)/.exec(roundsLine) : null;
  const rounds = roundsMatch ? Number(roundsMatch[1]) : undefined;
  const parts = [
    `Recorded ${date}`,
    `Chrome ${chromeMajor}`,
    provenance.cpu,
    ...(rounds ? [`${rounds} ${rounds === 1 ? 'run' : 'runs'}`] : []),
  ];
  return {
    chrome: chromeMajor,
    cpu: provenance.cpu,
    date,
    rounds,
    text: parts.join(' · '),
  };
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
