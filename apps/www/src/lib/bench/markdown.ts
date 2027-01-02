import type { getBenchmark } from './loader';
import { plateFeatures } from './peers';
import {
  benchTakeaway,
  checkpoints,
  downloadBuilds,
  formatDownloadConditions,
  formatLaneLabel,
  formatMachineConditions,
  formatValue,
  matrixRows,
  methodFields,
  methodologyVersions,
  metrics,
  peerSlices,
  peerWins,
  recordedMetrics,
  type Section,
  TIME_ANCHOR,
  warning,
} from './results';

type Report = ReturnType<typeof getBenchmark>;

function evidence(report: Report, section: Section) {
  return [
    '## Method and environment',
    '',
    ...Object.entries({
      ...report.methodology,
      ...formatMachineConditions(report.provenance.conditions, report, section),
      ...methodFields(report),
      ...formatDownloadConditions(report.downloadRun.conditions),
      ...methodologyVersions(report, section),
    }).map(([key, value]) => `- **${key}** ${value}`),
    '',
    '[Summary JSON](/bench/benchmark.json)',
    report.provenance.draft
      ? 'Raw samples are unavailable for this draft.'
      : `[Download raw samples](${report.rawUrl})`,
    '',
  ];
}

function table(rows: string[][]) {
  return [rows[0], rows[0].map(() => '---'), ...rows.slice(1)].map(
    (row) =>
      `| ${row.map((value) => value.replaceAll('|', '\\|')).join(' | ')} |`
  );
}

export function renderBenchMarkdown(report: Report) {
  const memory = matrixRows(report.suites, report.surfaces).flatMap(
    ({ suite, lane, surface, result }) => {
      const { stages } = result;
      return stages
        ? [
            [
              suite.label,
              lane.label,
              surface.id,
              ...checkpoints.map(([key]) => String(stages[key])),
            ],
          ]
        : [];
    }
  );
  const usedMetrics = recordedMetrics(
    report.suites.flatMap((suite) => suite.lanes)
  );
  const { clear: clearPeerWins, close: closePeerTies } = peerWins(report);
  const hasPeerDownloads = report.downloads.some(
    (row) =>
      report.surfaces.find((surface) => surface.id === row.surface)?.editor !==
      'plate'
  );
  const banner = warning(report);
  const formatPeerWinLine = ({
    suite,
    lane,
    group,
    best,
    plate,
  }: (typeof clearPeerWins)[number]) =>
    `- ${suite.label}, ${formatLaneLabel(lane.label)} (${group}) · ${best.surface.label} ${formatValue(best.value, 'ms')} vs ${plate.surface.label} ${formatValue(plate.value, 'ms')}`;
  return [
    '# Editor benchmarks',
    '',
    ...(banner ? [banner, ''] : []),
    benchTakeaway(report),
    '',
    TIME_ANCHOR,
    '',
    '[Interactive charts](/bench) · [Compare editors](/compare.md)',
    '',
    '## Metrics',
    '',
    ...usedMetrics.map(
      (metric) => `- **${metric.label}** ${metric.description}`
    ),
    '',
    ...report.suites.flatMap((suite) => [
      `## [${suite.label}](/bench/${suite.id})`,
      '',
      suite.description,
      '',
      ...table([
        [
          'Workload',
          'Editor',
          'Version',
          'Mode',
          ...metrics.map((metric) => metric.label),
        ],
        ...matrixRows([suite], report.surfaces).map(
          ({ lane, surface, result }) => [
            formatLaneLabel(lane.label),
            surface.label,
            report.provenance.versions[surface.package],
            surface.mode,
            ...metrics.map((metric) => {
              const value = result[metric.id];
              return value == null ? 'n/a' : formatValue(value, metric.unit);
            }),
          ]
        ),
      ]),
      '',
    ]),
    '## Where peers win',
    '',
    `Workloads where the fastest peer finished painting more than 1 ms and more than 10% ahead of every Plate configuration in its group (${clearPeerWins.length} ${clearPeerWins.length === 1 ? 'result' : 'results'}).`,
    '',
    ...(clearPeerWins.length
      ? clearPeerWins.map(formatPeerWinLine)
      : [
          'No peer beat Plate by more than 1 ms and 10% in the available pairs.',
        ]),
    '',
    ...(closePeerTies.length
      ? [
          '### Close ties (within 1 ms or 10%)',
          '',
          `Workloads where the fastest peer finished slightly ahead of Plate within 1 ms or 10% (${closePeerTies.length} ${closePeerTies.length === 1 ? 'result' : 'results'}).`,
          '',
          ...closePeerTies.map(formatPeerWinLine),
          '',
        ]
      : []),
    ...(memory.length
      ? [
          '## Memory checkpoints (bytes)',
          '',
          ...checkpoints.map(([, label, gloss]) => `- **${label}** ${gloss}`),
          '',
          ...table([
            [
              'Suite',
              'Workload',
              'Surface',
              ...checkpoints.map(([, label]) => label),
            ],
            ...memory,
          ]),
          '',
        ]
      : []),
    '## Browser downloads',
    '',
    ...(!hasPeerDownloads
      ? [
          'Plate gzipped package sizes (peer bundle sizes vary by plugin set). React is not counted.',
          '',
          ...downloadBuilds.map(
            ({ tier, includes }) => `- **${tier}** ${includes}`
          ),
          '',
        ]
      : []),
    ...table([
      ['Surface', 'Tier', 'JS gzip', 'CSS gzip'],
      ...report.downloads.map((row) => [
        row.surface,
        row.tier,
        formatValue(row.gzipBytes),
        formatValue(row.cssGzipBytes),
      ]),
    ]),
    '',
    ...evidence(report, 'bench'),
  ].join('\n');
}

export function renderCompareMarkdown(report: Report) {
  return [
    '# Compare editors',
    '',
    warning(report),
    '',
    `Plate · ${plateFeatures.model}. ${plateFeatures.ui}. ${plateFeatures.collaboration}.`,
    '',
    '[All benchmarks](/bench.md) · [Licenses and prices](/pricing.md) · Time to paint in matching rendering groups. Lower is better.',
    '',
    ...report.peers.flatMap((peer) => {
      const slices = peerSlices(report, peer);
      return [
        `## [Plate vs ${peer.name}](/compare/${peer.id})`,
        '',
        `${peer.model}. ${peer.ui}. ${peer.collaboration}.`,
        '',
        peer.strength,
        '',
        peer.tradeoff,
        '',
        `**Migration** ${peer.migration}`,
        '',
        `[${peer.name} documentation](${peer.source})`,
        '',
        ...(slices.length
          ? slices.map(
              ({ suite, lane, group, matches, plate }) =>
                `- [${suite.label}](/bench/${suite.id}) · ${lane.label} (${group}) · ${[...matches, ...plate].map(({ surface, value }) => `${surface.label} (${surface.mode}) ${formatValue(value, 'ms')}`).join(' vs ')}`
            )
          : ['No paired benchmark in this report.']),
        '',
      ];
    }),
    ...evidence(report, 'compare'),
  ].join('\n');
}
