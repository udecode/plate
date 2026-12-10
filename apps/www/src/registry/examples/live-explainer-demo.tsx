'use client';

import { EyeIcon, PencilIcon, Undo2Icon } from 'lucide-react';
import {
  EditorRoot,
  useCreateEditor,
  useEditor,
  useEditorHistory,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { BoardKit } from '@/registry/components/editor/board';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { LiveBlockKit } from '@/registry/components/editor/live-block';
import {
  LIVE_BLOCK_TYPE,
  type LiveBlockExplainerBinding,
  type LiveBlockSpec,
} from '@/registry/components/editor/live-block-engine';
import { LedgerTableKit } from '@/registry/components/editor/records';

const p = (text: string) => ({ children: [{ text }], type: 'paragraph' });

const h = (text: string, level = 2) => ({ ...p(text), level, type: 'heading' });

const row = (id: string, cells: readonly string[], header = false) => ({
  children: cells.map((text) => ({
    children: [p(text)],
    ...(header ? { header: true } : {}),
    type: 'tableCell',
  })),
  id,
  type: 'tableRow',
});

const PRICING_ROWS = [
  row('tier-head', ['Tier', 'Seats', 'Price/seat', 'ARR'], true),
  row('tier-starter', ['Starter', '40', '12', '=B2*C2*12']),
  row('tier-team', ['Team', '25', '29', '=B3*C3*12']),
  row('tier-enterprise', ['Enterprise', '8', '79', '=B4*C4*12']),
  row('tier-total', ['Total', '', '', '=SUM(D2:D4)']),
];

const SERVICE_ROWS = [
  row('svc-head', ['Node', 'Service', 'Status'], true),
  row('svc-edge', ['edge', 'Edge cache', 'Healthy']),
  row('svc-api', ['api', 'Billing API', 'Degraded']),
  row('svc-ledger', ['ledger', 'Ledger store', 'Healthy']),
];

const ARCHITECTURE = `flowchart LR
  %% step: Edge | nodes: edge | Checkout requests land on the edge cache, which serves plan prices.
  %% step: Billing API | nodes: api | The API reads seats and price per seat, then quotes ARR.
  %% step: Ledger | nodes: ledger | Every accepted quote is written to the ledger as one row.
  edge[Edge cache] --> api[Billing API]
  api --> ledger[Ledger store]`;

const ledger = { tableId: 'pricing-ledger' } as const;

const teamCell = (column: string, statePath: string, writable = false) => ({
  ...ledger,
  column,
  kind: 'cell' as const,
  rowId: 'tier-team',
  statePath,
  writable,
});

const BINDINGS: readonly LiveBlockExplainerBinding[] = [
  teamCell('Seats', '/seats', true),
  teamCell('Price/seat', '/price', true),
  teamCell('ARR', '/teamArr'),
  { ...ledger, column: 'ARR', kind: 'summary', op: 'sum', statePath: '/total' },
  {
    ...ledger,
    kind: 'chart',
    labelColumn: 'Tier',
    statePath: '/arrByTier',
    valueColumn: 'ARR',
  },
  {
    idColumn: 'Node',
    kind: 'diagramStatus',
    statePath: '/statuses',
    statusColumn: 'Status',
    tableId: 'services',
  },
];

type Props = Record<string, unknown>;

const leaf = (type: string, props: Props, children: string[] = []) => ({
  children,
  props,
  type,
});

const slider = (path: string, label: string, min: number, max: number) =>
  leaf('Slider', { label, max, min, step: 1, value: { $bindState: path } });

const metric = (label: string, caption: string, path: string) =>
  leaf('Metric', {
    caption,
    label,
    value: { $computed: 'formatCurrency', args: { amount: { $state: path } } },
  });

const EXPLAINER: LiveBlockSpec = {
  elements: {
    arch: leaf('Diagram', {
      activeStep: { $bindState: '/step' },
      boardId: 'explainer-arch-board',
      nodeStatuses: { $state: '/statuses' },
      source: { $bindState: '/diagram' },
      title: 'Where a quote goes',
    }),
    chart: leaf('Chart', {
      data: { $state: '/arrByTier' },
      title: 'ARR by tier',
    }),
    controls: leaf('Grid', { columns: 2, gap: 'md' }, ['seats', 'price']),
    formula: leaf('Formula', {
      label: 'Team tier',
      latex: '\\text{ARR} = {{seats}} \\times {{price}} \\times 12 = {{arr}}',
      params: {
        arr: { $state: '/teamArr' },
        price: { $state: '/price' },
        seats: { $state: '/seats' },
      },
    }),
    kpis: leaf('Grid', { columns: 2, gap: 'md' }, ['teamArr', 'total']),
    price: slider('/price', 'Team price per seat (USD)', 10, 60),
    root: leaf('Stack', { direction: 'vertical', gap: 'lg' }, [
      'controls',
      'kpis',
      'formula',
      'chart',
      'arch',
    ]),
    seats: slider('/seats', 'Team seats', 5, 120),
    teamArr: metric('Team tier', 'ARR', '/teamArr'),
    total: metric('Portfolio', 'ARR, all tiers', '/total'),
  },
  root: 'root',
  state: { diagram: ARCHITECTURE, step: 0 },
  subtitle: 'Drag a slider: the ledger, chart and formula follow',
  title: 'Team tier explainer',
};

const EXPLAINER_INITIAL_VALUE = {
  children: [
    h('Pricing & architecture explainer', 1),
    p(
      'Team is our fastest-growing tier. This page keeps the price model, the numbers and the request path in one place, so a pricing change and its blast radius are reviewed together.'
    ),
    h('Pricing ledger'),
    { children: PRICING_ROWS, id: 'pricing-ledger', type: 'table' },
    {
      bindings: BINDINGS,
      children: [{ text: '' }],
      id: 'explainer-calc',
      spec: EXPLAINER,
      stateMode: 'document',
      stateVersion: 1,
      title: 'Team tier explainer',
      type: LIVE_BLOCK_TYPE,
    },
    h('Services'),
    { children: SERVICE_ROWS, id: 'services', type: 'table' },
    p('Sync the walkthrough onto the board, rearrange it, then pull it back.'),
    {
      childRoots: { shapes: 'board:explainer' },
      children: [{ text: '' }],
      height: 360,
      id: 'explainer-arch-board',
      type: 'board',
    },
  ],
  roots: { 'board:explainer': [] },
};

const modes: Array<{ icon: React.ReactNode; label: string; value: boolean }> = [
  { icon: <PencilIcon className="size-3" />, label: 'Author', value: false },
  { icon: <EyeIcon className="size-3" />, label: 'Reader', value: true },
];

function ExplainerToolbar({
  onReaderChange,
  reader,
  switcher,
}: {
  onReaderChange: (reader: boolean) => void;
  reader: boolean;
  switcher?: React.ReactNode;
}) {
  const editor = useEditor();
  const { canUndo } = useEditorHistory({ editor });

  return (
    <header className="flex min-h-11 shrink-0 flex-wrap items-center justify-between gap-2 border-b bg-background/95 px-3 py-1.5 backdrop-blur-xs sm:px-4">
      {switcher ?? (
        <span className="min-w-0 truncate text-sm font-semibold tracking-tight">
          Team tier review
        </span>
      )}
      <div className="flex shrink-0 items-center gap-1.5">
        <Button
          aria-label="Undo"
          className="h-7 gap-1 rounded-full px-2.5 text-xs text-muted-foreground"
          disabled={!canUndo || reader}
          size="xs"
          type="button"
          variant="ghost"
          onClick={() => editor.api.history.undo()}
        >
          <Undo2Icon className="size-3.5" />
          <span className="hidden sm:inline">Undo</span>
        </Button>
        <div
          className="flex items-center rounded-full border p-0.5"
          role="group"
          title="Authors write slider changes to the ledger. Readers get a what-if that leaves the document unchanged."
        >
          {modes.map((mode) => (
            <Button
              key={mode.label}
              aria-pressed={reader === mode.value}
              className="h-6 gap-1 rounded-full px-2.5 text-xs"
              size="xs"
              type="button"
              variant={reader === mode.value ? 'default' : 'ghost'}
              onClick={() => onReaderChange(mode.value)}
            >
              {mode.icon}
              {mode.label}
            </Button>
          ))}
        </div>
      </div>
    </header>
  );
}

const EXPLAINER_PLUGINS = [
  ...BasicBlocksKit,
  ...BasicMarksKit,
  ...LedgerTableKit,
  ...LiveBlockKit,
  ...BoardKit,
];

export function DataExplainerPanel({
  switcher,
}: {
  switcher?: React.ReactNode;
}) {
  const [reader, setReader] = React.useState(false);
  const editor = useCreateEditor({
    initialValue: EXPLAINER_INITIAL_VALUE,
    plugins: EXPLAINER_PLUGINS,
  });

  return (
    <EditorRoot editor={editor}>
      <ExplainerToolbar
        reader={reader}
        switcher={switcher}
        onReaderChange={setReader}
      />
      <EditorFrame className="min-h-0 flex-1">
        <EditorContainer className="h-full overflow-y-auto overscroll-contain bg-background">
          <Editor
            aria-label="Pricing explainer"
            className="mx-auto max-w-3xl px-4 pt-4 pb-16 text-base sm:px-8 sm:pt-6"
            readOnly={reader}
            variant="none"
          />
        </EditorContainer>
      </EditorFrame>
    </EditorRoot>
  );
}

export default function LiveExplainerDemo() {
  return (
    <div
      className="flex h-full w-full flex-col overflow-hidden bg-background"
      data-slot="live-explainer-demo"
    >
      <DataExplainerPanel />
    </div>
  );
}
