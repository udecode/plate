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
  ['baseline', 'Baseline', 'Empty worker heap before loading editor code.'],
  ['ready', 'Ready', 'After loading editor modules and setup.'],
  ['input', 'Input', 'After building the benchmark input document.'],
  ['firstCall', 'First call', 'Right after the first measured run.'],
  [
    'holdingOutput',
    'Holding output',
    'While keeping references to the run output.',
  ],
  [
    'releasedOutput',
    'Released output',
    'After dropping output references and running GC.',
  ],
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
      'Net JavaScript heap change after garbage collection. Lower is better; negative values mean GC freed baseline memory.',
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
const ratioDecimal = fixed(1);

export function formatValueParts(value: number, unit: Metric['unit'] = 'B') {
  if (unit === 'ms') return { amount: milliseconds.format(value), unit: 'ms' };
  const size = Math.abs(value);
  if (size >= 1024 ** 2) {
    return { amount: binarySize.format(value / 1024 ** 2), unit: 'MB' };
  }
  if (size >= 1024) {
    return { amount: binarySize.format(value / 1024), unit: 'KB' };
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

/** Opens the full comparison section on editing so it does not repeat the overview mount chart. */
export function defaultCompareSuite(suites: Suite[]) {
  return suites.find((suite) => suite.id === 'editing') ?? suites[0];
}

export const TIME_ANCHOR =
  '16.7 ms = 1 frame at 60 fps; under 50 ms feels instant.';

function formatMultiple(ratio: number) {
  return Math.round(ratio * 10) >= 100
    ? `${Math.round(ratio)}×`
    : `${ratioDecimal.format(ratio)}×`;
}

function formatMultipleRange(min: number, max: number) {
  const low = formatMultiple(min);
  const high = formatMultiple(max);
  return low === high ? low : `${low} to ${high}`;
}

function formatValueRange(min: number, max: number, unit: Metric['unit']) {
  const low = formatValue(min, unit);
  const high = formatValue(max, unit);
  return low === high ? low : `${low} to ${high}`;
}

export function benchTakeaway(report: Pick<Benchmark, 'suites' | 'surfaces'>) {
  const lane = overviewLanes(report.suites)[0];
  if (!lane) {
    return 'Compare paint time and memory use across rich-text editors, plus Plate bundle sizes.';
  }
  const reactSurfaces = report.surfaces.filter(
    (surface) => surface.group === 'React'
  );
  const paintRows = rank(lane, reactSurfaces, metrics[0]);
  const heapRows = rank(lane, reactSurfaces, metrics[3]);
  const primaryPlateRow = (rows: typeof paintRows) =>
    rows.find((row) => row.surface.id === 'platejs/react') ??
    rows.find((row) => row.surface.editor === 'plate');
  const platePaint = primaryPlateRow(paintRows)?.value;
  const peerPaints = paintRows
    .filter((row) => row.surface.editor !== 'plate')
    .map((row) => row.value);
  const plateHeap = primaryPlateRow(heapRows)?.value;
  const peerHeaps = heapRows
    .filter((row) => row.surface.editor !== 'plate')
    .map((row) => row.value);

  let paintClause: string | undefined;
  let paintBeatsAll = false;
  if (platePaint != null && peerPaints.length) {
    const minPeer = Math.min(...peerPaints);
    const maxPeer = Math.max(...peerPaints);
    if (platePaint > 0 && minPeer > platePaint) {
      paintBeatsAll = true;
      paintClause = `paints ${formatMultipleRange(minPeer / platePaint, maxPeer / platePaint)} faster`;
    } else {
      paintClause = `paints in ${formatValue(platePaint, 'ms')} (React peers: ${formatValueRange(minPeer, maxPeer, 'ms')})`;
    }
  }

  let heapClause: string | undefined;
  let heapBeatsAll = false;
  if (plateHeap != null && peerHeaps.length) {
    const minPeer = Math.min(...peerHeaps);
    const maxPeer = Math.max(...peerHeaps);
    if (plateHeap > 0 && minPeer > plateHeap) {
      heapBeatsAll = true;
      heapClause = `keeps ${formatMultipleRange(minPeer / plateHeap, maxPeer / plateHeap)} less memory`;
    } else {
      heapClause = `keeps ${formatValue(plateHeap, 'B')} (React peers: ${formatValueRange(minPeer, maxPeer, 'B')})`;
    }
  }

  if (!paintClause && !heapClause) {
    return 'Compare paint time and memory use across rich-text editors, plus Plate bundle sizes.';
  }

  const doc = formatDocumentLabel(lane.label);
  const prefix = `Opening a fresh ${doc} in React, Plate`;
  if (paintClause && heapClause) {
    if (paintBeatsAll && heapBeatsAll) {
      return `${prefix} ${paintClause} and ${heapClause} than tested React peers.`;
    }
    if (paintBeatsAll) {
      return `${prefix} ${paintClause} than tested React peers and ${heapClause}.`;
    }
    if (heapBeatsAll) {
      return `${prefix} ${paintClause} and ${heapClause} than tested React peers.`;
    }
    return `${prefix} ${paintClause} and ${heapClause}.`;
  }
  if (paintClause) {
    return paintBeatsAll
      ? `${prefix} ${paintClause} than tested React peers.`
      : `${prefix} ${paintClause}.`;
  }
  return heapBeatsAll
    ? `${prefix} ${heapClause} than tested React peers.`
    : `${prefix} ${heapClause}.`;
}

export const PEER_WIN_MIN_MS = 1;
export const PEER_WIN_MIN_RATIO = 0.1;

export function isClearPeerWin(peerMs: number, plateMs: number) {
  const diffMs = plateMs - peerMs;
  return (
    diffMs > PEER_WIN_MIN_MS &&
    plateMs > 0 &&
    diffMs / plateMs > PEER_WIN_MIN_RATIO
  );
}

export type PeerWin = {
  best: { surface: Surface; value: number };
  group: Group;
  lane: Lane;
  plate: { surface: Surface; value: number };
  suite: Suite;
};

export function peerWins(report: Benchmark) {
  const clear: PeerWin[] = [];
  const close: PeerWin[] = [];
  for (const { plate, matches, ...row } of pairedResults(report)) {
    const best = matches[0];
    const fastestPlate = plate[0];
    if (best.value < fastestPlate.value) {
      const entry = { ...row, best, plate: fastestPlate };
      if (isClearPeerWin(best.value, fastestPlate.value)) {
        clear.push(entry);
      } else {
        close.push(entry);
      }
    }
  }
  return { clear, close };
}

export function peerSlices(report: Benchmark, peer: Peer) {
  return pairedResults(report, peer);
}

const ACTION_LABELS: Record<string, string> = {
  apply: 'highlight matches',
  'backspace-char': 'backspace',
  'backspace-merge': 'merge paragraphs',
  'cell-type': 'type in cell',
  clear: 'clear highlights',
  cold: 'fresh open',
  'delete-col': 'delete column',
  'delete-row': 'delete row',
  'enter-split': 'split paragraph',
  'format-bold': 'toggle bold',
  'insert-col': 'insert column',
  'insert-row': 'insert row',
  mount: 'open',
  'multi-cell-select': 'select cells',
  'paste-large-32kb': 'paste 32 KB',
  'paste-plain': 'paste text',
  prebuilt: 'pre-parsed open',
  redo: 'redo',
  'replace-selection': 'replace selection',
  'scroll-sweep': 'scroll sweep',
  'scroll-then-type': 'scroll then type',
  'serialize-json': 'serialize JSON',
  'toggle-hook-state': 'toggle hook state',
  type: 'type',
  'type-active': 'type with active matches',
  'type-end': 'type at end',
  'type-in-node': 'type in card',
  'type-inside': 'type inside',
  'type-middle': 'type in middle',
  'type-sibling': 'type in sibling',
  'type-start': 'type at start',
  undo: 'undo',
};

const STANDALONE_LANE_LABELS: Record<string, string> = {
  'ai-stream-40-chunks': 'AI stream (40 chunks)',
  'continuous-scroll-10k': 'Continuous scroll (10,000 blocks)',
  'hover-chrome-sweep-10k': 'Pointer hover sweep (10,000 blocks)',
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
  const multiIsolated = /^multi-(\d+)-isolated$/.exec(raw);
  if (multiIsolated) return `${multiIsolated[1]} isolated editors`;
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
  cold: 'Parse initial data and open a fresh editor.',
  'delete-col': 'Delete a column from the table.',
  'delete-row': 'Delete a row from the table.',
  'enter-split': 'Press Enter to split a paragraph into two blocks.',
  'format-bold': 'Toggle bold formatting on a selected text range.',
  'insert-col': 'Insert a new column into the table.',
  'insert-row': 'Insert a new row into the table.',
  'multi-cell-select': 'Drag a selection across multiple table cells.',
  'paste-large-32kb': 'Paste 32 KB of plain text into the document.',
  'paste-plain': 'Paste plain text at the current cursor position.',
  prebuilt: 'Open an editor from already-parsed document state.',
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
      return 'Open a table inside a 2,000-block document.';
    }
    if (subject.startsWith('table-')) {
      return 'Open a fresh table with all cells rendered.';
    }
    if (subject.startsWith('multi-') && subject.endsWith('-isolated')) {
      return 'Open isolated editor instances in separate containers.';
    }
    if (subject.startsWith('multi-')) {
      return 'Open all editor instances together on one page.';
    }
    if (subject.startsWith('hooks-cards-')) {
      return 'Open cards with live React hook subscribers.';
    }
    if (subject.startsWith('hooks-container-')) {
      return 'Open containers with live React hook subscribers.';
    }
    return 'Open the editor and paint its initial content.';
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

/** What each measured Plate build adds to the one before it. Must match the entries the download benchmark compiles. */
export const downloadBuilds = [
  { tier: 'Base', includes: 'Editor, paragraphs, and undo.' },
  {
    tier: 'Rich',
    includes: 'Adds formatting, links, quotes, code, and tables.',
  },
  { tier: 'Full UI', includes: 'Adds HTML paste and a toolbar.' },
] as const;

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
    Memory: `${decimal.format(p.memoryBytes / 1024 ** 3)} GB`,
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
