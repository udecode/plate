import type { DocumentJSON, Selection } from 'platejs';

export type MigrationSnapshot = Readonly<{
  document: DocumentJSON;
  schema: Readonly<{ id: string; kind: 'named'; version: number }>;
  selection: Selection | null;
}>;

export const DASHBOARD_IMAGE =
  'https://images.unsplash.com/photo-1551288049-bebda4e38f71?q=80&w=960&auto=format&fit=crop';

const cellTint = 'rgba(245, 158, 11, 0.14)';

const row = (label: string, value: string) =>
  ({
    children: [
      {
        background: cellTint,
        borders: { right: { size: 1, style: 'solid' } },
        children: [{ children: [{ bold: true, text: label }], type: 'p' }],
        size: 160,
        type: 'th',
      },
      {
        children: [{ children: [{ text: value }], type: 'p' }],
        size: 420,
        type: 'td',
      },
    ],
    size: 40,
    type: 'tr',
  }) as const;

/** A rollout brief saved by Plate v53, before the v54 node and mark renames. */
export const paymentsBriefV53 = {
  children: [
    {
      children: [{ text: 'Payments API v2 Rollout Brief' }],
      type: 'h2',
    },
    {
      align: 'justify',
      children: [
        { text: 'Checkout moves to ' },
        { bold: true, text: 'Payments API v2' },
        { text: ' on March 18. Every charge must stay under 120 ms' },
        { subscript: true, text: 'p99' },
        { text: ' while legacy webhooks replay in the background.' },
      ],
      type: 'p',
    },
    {
      children: [
        row('Owner', 'Payments platform'),
        row('Waves', 'Shadow traffic, then 25%, then 100%'),
        row('Rollback', 'Turn off the payments-v2 flag'),
      ],
      type: 'table',
    },
    {
      children: [
        { text: "Replay last week's webhooks against the v2 sandbox." },
      ],
      indent: 1,
      listStart: 4,
      listStyleType: 'decimal',
      type: 'p',
    },
    {
      children: [
        { text: 'Promote checkout workers once the ledger diff is empty.' },
      ],
      indent: 1,
      listStart: 5,
      listStyleType: 'decimal',
      type: 'p',
    },
    {
      children: [
        { children: [{ text: 'export const rollout = {' }], type: 'code_line' },
        { children: [{ text: "  api: 'payments-v2'," }], type: 'code_line' },
        { children: [{ text: '  waves: [0.25, 1],' }], type: 'code_line' },
        { children: [{ text: '};' }], type: 'code_line' },
      ],
      lang: 'typescript',
      type: 'code_block',
    },
    {
      caption: [
        {
          children: [
            { text: 'Latency dashboard from the shadow-traffic week' },
          ],
          type: 'p',
        },
      ],
      children: [{ text: '' }],
      initialHeight: 240,
      initialWidth: 480,
      isUpload: true,
      placeholderId: 'rollout-dashboard',
      type: 'img',
      url: DASHBOARD_IMAGE,
    },
  ],
} as const;

/** Key facts about the loaded document and the last saved snapshot. */
export const migrationFacts = ({
  schema,
  snapshot,
  source,
  steps,
}: {
  schema: { id: string; version: number };
  snapshot: MigrationSnapshot | null;
  source: number;
  steps: number;
}) => [
  { label: 'Schema', value: schema.id },
  { label: 'Active version', value: `v${schema.version}` },
  { label: 'Source version', value: `v${source}` },
  { label: 'Historical steps run', value: String(steps) },
  ...(snapshot
    ? [
        {
          label: 'Snapshot version',
          value:
            snapshot.schema.kind === 'named'
              ? `v${snapshot.schema.version}`
              : 'Unversioned',
        },
        {
          label: 'Snapshot blocks',
          value: String(snapshot.document.children.length),
        },
        {
          label: 'Selection',
          value: snapshot.selection ? 'Captured' : 'Not captured',
        },
      ]
    : []),
];
