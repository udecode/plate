'use client';

import { EyeIcon, PencilIcon, Undo2Icon } from 'lucide-react';
import {
  byId,
  type DocumentJSON,
  historyOf,
  isElementNode,
  setProps,
  span,
} from 'platejs';
import {
  type LiveBlockExplainerBinding,
  syncMermaidToBoardGraph,
} from 'platejs/labs/explainer';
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
import { BoardImageKit, BoardKit } from '@/registry/components/editor/board';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { LiveBlockKit } from '@/registry/components/editor/live-block';
import {
  LIVE_BLOCK_TYPE,
  type LiveBlockSpec,
} from '@/registry/components/editor/live-block-schema';
import { MediaKit } from '@/registry/components/editor/media';
import { LedgerTableKit } from '@/registry/components/editor/records';
import { UploadKit } from '@/registry/components/editor/upload';
import { createBrowserUploadKit } from '@/registry/components/editor/upload/browser';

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

const BOARD_TONE_STROKE = {
  default: 'currentColor',
  error: '#dc2626',
  info: '#2563eb',
  ok: '#059669',
  warn: '#d97706',
} as const;

const BOARD_TONE_FILL = {
  default: '#e2e8f0',
  error: '#fee2e2',
  info: '#dbeafe',
  ok: '#d1fae5',
  warn: '#fef3c7',
} as const;

const INITIAL_BOARD_PLAN = syncMermaidToBoardGraph(ARCHITECTURE, [], {
  boardId: 'explainer-arch-board',
  nodeStatuses: {
    api: 'Degraded',
    edge: 'Healthy',
    ledger: 'Healthy',
  },
});

const INITIAL_BOARD_SHAPES = (() => {
  const plan = INITIAL_BOARD_PLAN;

  if (!plan) return [];

  const placed = new Map<
    string,
    { height: number; width: number; x: number; y: number }
  >();

  const nodes = plan.nodes.map((node, index) => {
    const x = 40 + index * 228;
    const y = 44;
    const width = 168;
    const height = 64;
    placed.set(node.shapeId, { height, width, x, y });

    return {
      children: [
        { children: [{ bold: true, text: node.label }], type: 'paragraph' },
      ],
      dash: 'solid',
      fill: BOARD_TONE_FILL[node.tone],
      geo: 'rectangle',
      opacity: 1,
      place: { x, y },
      shapeId: node.shapeId,
      size: { height, width },
      strokeColor: BOARD_TONE_STROKE[node.tone],
      strokeWidth: 's',
      textSize: 's',
      type: 'boardGeo',
      zIndex: `a${index}`,
    };
  });

  const arrows = plan.arrows.flatMap((arrow, index) => {
    const from = placed.get(arrow.startShapeId);
    const to = placed.get(arrow.endShapeId);

    if (!from || !to) return [];

    return [
      {
        children: [p(arrow.label ?? '')],
        dash: 'solid',
        end: {
          anchor: [0, 0.5],
          shape: arrow.endShapeId,
          x: to.x,
          y: to.y + to.height / 2,
        },
        opacity: 1,
        shapeId: arrow.shapeId,
        start: {
          anchor: [1, 0.5],
          shape: arrow.startShapeId,
          x: from.x + from.width,
          y: from.y + from.height / 2,
        },
        strokeColor: '#94a3b8',
        strokeWidth: 's',
        textSize: 's',
        type: 'boardArrow',
        zIndex: `a${nodes.length + index}`,
      },
    ];
  });

  return [...nodes, ...arrows];
})();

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
      format: 'currency',
      highlightLabel: 'Team',
      title: 'ARR by tier',
    }),
    controls: leaf('Grid', { columns: 2, gap: 'lg' }, ['seats', 'price']),
    formula: leaf('Formula', {
      label: 'Formula',
      latex: '\\text{ARR} = {{seats}} \\times {{price}} \\times 12 = {{arr}}',
      params: {
        arr: {
          $computed: 'formatCurrency',
          args: { amount: { $state: '/teamArr' } },
        },
        price: {
          $computed: 'formatCurrency',
          args: { amount: { $state: '/price' } },
        },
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
  subtitle: 'Drag a slider; everything below follows',
  title: 'Team tier explainer',
};

const EXPLAINER_INITIAL_VALUE = {
  children: [
    h('Pricing & architecture explainer', 1),
    p(
      'Team is our fastest-growing tier. Drag a slider to model ARR; the ledger, chart and request path below stay in sync.'
    ),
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
    h('Pricing ledger'),
    { children: PRICING_ROWS, id: 'pricing-ledger', type: 'table' },
    h('Services'),
    { children: SERVICE_ROWS, id: 'services', type: 'table' },
    h('Architecture board'),
    p(
      'Rearrange or relabel nodes on the board, then pull changes back into the walkthrough above.'
    ),
    {
      childRoots: { shapes: 'board:explainer' },
      children: [{ text: '' }],
      height: 224,
      id: 'explainer-arch-board',
      type: 'board',
    },
  ],
  roots: { 'board:explainer': INITIAL_BOARD_SHAPES },
};

const modes: Array<{ icon: React.ReactNode; label: string; value: boolean }> = [
  { icon: <PencilIcon className="size-3" />, label: 'Author', value: false },
  { icon: <EyeIcon className="size-3" />, label: 'Reader', value: true },
];

export function ExplainerToolbar({
  extraActions,
  onReaderChange,
  reader,
  switcher,
}: {
  extraActions?: React.ReactNode;
  onReaderChange: (reader: boolean) => void;
  reader: boolean;
  switcher?: React.ReactNode;
}) {
  const editor = useEditor();
  const { canUndo } = useEditorHistory({ editor });

  return (
    <header className="flex h-11 shrink-0 flex-nowrap items-center justify-between gap-1.5 border-b bg-background/95 px-4 backdrop-blur-xs sm:gap-2">
      {switcher ?? (
        <span className="min-w-0 truncate text-sm font-semibold tracking-tight">
          Team tier review
        </span>
      )}
      <div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
        {!reader && (
          <Button
            aria-label="Undo"
            className="size-7 gap-1 rounded-full p-0 text-xs text-muted-foreground sm:w-auto sm:px-2.5"
            disabled={!canUndo}
            size="xs"
            type="button"
            variant="ghost"
            onClick={() => historyOf(editor)?.undo()}
          >
            <Undo2Icon className="size-3.5" />
            <span className="hidden sm:inline">Undo</span>
          </Button>
        )}
        {!reader && extraActions}
        <div
          className="flex shrink-0 items-center gap-0.5 rounded-full bg-muted p-0.5"
          role="group"
          title="Authors write slider changes to the ledger. Readers get a what-if that leaves the document unchanged."
        >
          {modes.map((mode) => (
            <Button
              key={mode.label}
              aria-pressed={reader === mode.value}
              className={
                reader === mode.value
                  ? 'h-6 gap-1 rounded-full bg-background px-2 text-xs text-foreground shadow-xs hover:bg-background sm:px-2.5'
                  : 'h-6 gap-1 rounded-full px-2 text-xs text-muted-foreground hover:bg-transparent hover:text-foreground sm:px-2.5'
              }
              size="xs"
              type="button"
              variant="ghost"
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

const EXPLAINER_BASE_PLUGINS = [
  ...BasicBlocksKit,
  ...BasicMarksKit,
  ...MediaKit,
  ...UploadKit,
];

const EXPLAINER_TAIL_PLUGINS = [
  ...LedgerTableKit,
  ...LiveBlockKit,
  ...BoardKit,
  ...BoardImageKit,
];

export function DataExplainerPanel({
  extraActions,
  onReaderChange,
  reader: controlledReader,
  switcher,
}: {
  extraActions?: React.ReactNode;
  onReaderChange?: (reader: boolean) => void;
  reader?: boolean;
  switcher?: React.ReactNode;
}) {
  const [localReader, setLocalReader] = React.useState(false);
  const reader = controlledReader ?? localReader;
  const setReader = onReaderChange ?? setLocalReader;
  const [browserUploads] = React.useState(createBrowserUploadKit);
  const editor = useCreateEditor({
    initialValue: structuredClone(
      EXPLAINER_INITIAL_VALUE
    ) as unknown as DocumentJSON,
    plugins: [
      ...EXPLAINER_BASE_PLUGINS,
      ...browserUploads.plugins,
      ...EXPLAINER_TAIL_PLUGINS,
    ],
  });

  React.useEffect(() => browserUploads.dispose, [browserUploads]);

  React.useLayoutEffect(() => {
    if (
      !INITIAL_BOARD_PLAN ||
      typeof window === 'undefined' ||
      !window.matchMedia('(max-width: 639px)').matches
    ) {
      return;
    }

    const boardWidth = Math.min(Math.max(window.innerWidth - 34, 240), 356);
    const nodeWidth = 168;
    const nodeHeight = 54;
    const x = Math.max(24, Math.round((boardWidth - nodeWidth) / 2));
    const placed = new Map<
      string,
      { height: number; width: number; x: number; y: number }
    >();

    editor.update(
      (tx) => {
        const boardKey = byId(tx, 'explainer-arch-board');
        if (boardKey) {
          setProps(tx, boardKey, { height: 344 });
        }
        const rootName = 'board:explainer-arch-board';
        const shapeKeys = new Map<string, ReturnType<typeof byId>>();
        for (const [key, , node] of tx.state.doc.nodes(
          span(0, tx.state.doc.size(rootName), rootName)
        )) {
          if (isElementNode(node) && typeof node.shapeId === 'string') {
            shapeKeys.set(node.shapeId, key);
          }
        }

        INITIAL_BOARD_PLAN.nodes.forEach((node, index) => {
          const y = 24 + index * 90;
          placed.set(node.shapeId, {
            height: nodeHeight,
            width: nodeWidth,
            x,
            y,
          });
          const shapeKey = shapeKeys.get(node.shapeId);
          if (shapeKey) {
            setProps(tx, shapeKey, {
              place: { x, y },
              size: { height: nodeHeight, width: nodeWidth },
            });
          }
        });

        for (const arrow of INITIAL_BOARD_PLAN.arrows) {
          const from = placed.get(arrow.startShapeId);
          const to = placed.get(arrow.endShapeId);
          const arrowKey = shapeKeys.get(arrow.shapeId);
          if (!from || !to || !arrowKey) continue;

          setProps(tx, arrowKey, {
            end: {
              anchor: [0.5, 0],
              shape: arrow.endShapeId,
              x: to.x + to.width / 2,
              y: to.y,
            },
            start: {
              anchor: [0.5, 1],
              shape: arrow.startShapeId,
              x: from.x + from.width / 2,
              y: from.y + from.height,
            },
          });
        }
      },
      { save: false }
    );
  }, [editor]);

  return (
    <EditorRoot editor={editor}>
      <ExplainerToolbar
        extraActions={extraActions}
        reader={reader}
        switcher={switcher}
        onReaderChange={setReader}
      />
      <EditorFrame className="min-h-0 flex-1">
        <EditorContainer className="h-full overflow-y-auto overscroll-contain bg-background">
          <Editor
            aria-label="Pricing explainer"
            className="mx-auto max-w-3xl px-4 pt-4 pb-16 text-base sm:px-8 sm:pt-7 [&_h1]:text-2xl [&_h1]:leading-tight sm:[&_h1]:text-3xl [&>h1:first-child]:mt-0"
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
