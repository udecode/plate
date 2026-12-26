import type {
  Benchmark,
  Lane,
  Measurement,
  Peer,
  Suite,
  Surface,
} from './schema';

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
