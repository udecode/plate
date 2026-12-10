'use client';

import {
  EyeIcon,
  ListTodoIcon,
  PencilIcon,
  PlusIcon,
  SlidersHorizontalIcon,
  Undo2Icon,
} from 'lucide-react';
import {
  EditorRoot,
  useCreateEditor,
  useEditor,
  useEditorHistory,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { BoardKit } from '@/registry/components/editor/board';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import {
  createLiveBlockJsonlStream,
  LiveBlockKit,
} from '@/registry/components/editor/live-block';
import {
  createPricingLiveBlockSpec,
  createTrackerLiveBlockSpec,
  insertLiveBlock,
  LIVE_BLOCK_TYPE,
  type LiveBlockExplainerBinding,
  type LiveBlockSpec,
} from '@/registry/components/editor/live-block-engine';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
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

function ExplainerToolbar({
  onReaderChange,
  reader,
  switcher,
}: {
  onReaderChange: (reader: boolean) => void;
  reader: boolean;
  switcher: React.ReactNode;
}) {
  const editor = useEditor();
  const { canUndo } = useEditorHistory({ editor });
  const modes: Array<{ icon: React.ReactNode; label: string; value: boolean }> =
    [
      {
        icon: <PencilIcon className="size-3" />,
        label: 'Author',
        value: false,
      },
      { icon: <EyeIcon className="size-3" />, label: 'Reader', value: true },
    ];

  return (
    <header className="flex min-h-11 shrink-0 flex-wrap items-center justify-between gap-2 border-b bg-background/95 px-3 py-1.5 backdrop-blur-xs sm:px-4">
      {switcher}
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

export function DataExplainerPanel({
  switcher,
}: {
  switcher: React.ReactNode;
}) {
  const [reader, setReader] = React.useState(false);
  const editor = useCreateEditor({
    initialValue: EXPLAINER_INITIAL_VALUE,
    plugins: [
      ...BasicBlocksKit,
      ...BasicMarksKit,
      ...LedgerTableKit,
      ...LiveBlockKit,
      ...BoardKit,
    ],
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

const STREAM_DRAFT: LiveBlockSpec = {
  elements: {
    root: {
      children: [],
      props: { direction: 'vertical', gap: 'md' },
      type: 'Stack',
    },
  },
  root: 'root',
  state: { budget: 24_000, channels: 3 },
  subtitle: 'Drafting…',
  title: 'Launch budget',
};

// What a model streams back: one RFC 6902 patch per JSONL line.
const STREAM_LINES = [
  '{"op":"add","path":"/elements/kpis","value":{"type":"Grid","props":{"columns":2,"gap":"sm"},"children":[]}}',
  '{"op":"add","path":"/elements/root/children/0","value":"kpis"}',
  '{"op":"add","path":"/elements/budget","value":{"type":"Metric","props":{"label":"Paid budget","value":{"$computed":"formatCurrency","args":{"amount":{"$state":"/budget"}}},"caption":"Q4"},"children":[]}}',
  '{"op":"add","path":"/elements/kpis/children/0","value":"budget"}',
  '{"op":"add","path":"/elements/reach","value":{"type":"Metric","props":{"label":"Channels","value":{"$state":"/channels"},"caption":"live"},"children":[]}}',
  '{"op":"add","path":"/elements/kpis/children/1","value":"reach"}',
  '{"op":"add","path":"/elements/controls","value":{"type":"Stack","props":{"direction":"horizontal","gap":"xs","wrap":true},"children":[]}}',
  '{"op":"add","path":"/elements/root/children/1","value":"controls"}',
  '{"op":"add","path":"/elements/less","value":{"type":"Button","props":{"label":"− $1k","size":"sm"},"on":{"press":{"action":"stepState","params":{"statePath":"/budget","delta":-1000,"min":0,"max":90000}}},"children":[]}}',
  '{"op":"add","path":"/elements/more","value":{"type":"Button","props":{"label":"+ $1k","size":"sm"},"on":{"press":{"action":"stepState","params":{"statePath":"/budget","delta":1000,"min":0,"max":90000}}},"children":[]}}',
  '{"op":"add","path":"/elements/channel","value":{"type":"Button","props":{"label":"Add channel","size":"sm","variant":"secondary"},"on":{"press":{"action":"stepState","params":{"statePath":"/channels","delta":1,"min":1,"max":8}}},"children":[]}}',
  '{"op":"add","path":"/elements/controls/children/0","value":"less"}',
  '{"op":"add","path":"/elements/controls/children/1","value":"more"}',
  '{"op":"add","path":"/elements/controls/children/2","value":"channel"}',
  '{"op":"replace","path":"/subtitle","value":"Generated live · adjust spend before sign-off"}',
];

const STREAM_STEP_MS = 320;

const LIVE_BLOCKS_INITIAL_VALUE = [
  {
    children: [{ text: 'Q4 Pricing & Launch Brief' }],
    id: 'brief-title',
    level: 1,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'Pro moves to seat-based billing on November 18. Pressure-test a few quotes with the calculator, then work the checklist down before we announce. Every change here syncs to the team.',
      },
    ],
    id: 'brief-intro',
    type: 'paragraph',
  },
  {
    children: [{ text: '' }],
    id: 'pricing',
    spec: createPricingLiveBlockSpec(),
    stateMode: 'document',
    stateVersion: 1,
    title: 'Pricing calculator',
    type: LIVE_BLOCK_TYPE,
  },
  {
    children: [{ text: 'Ship list for launch week, owners in parentheses.' }],
    id: 'brief-checklist',
    type: 'paragraph',
  },
  {
    children: [{ text: '' }],
    id: 'checklist',
    spec: createTrackerLiveBlockSpec(),
    stateMode: 'document',
    stateVersion: 1,
    title: 'Launch checklist',
    type: LIVE_BLOCK_TYPE,
  },
  { children: [{ text: '' }], id: 'brief-end', type: 'paragraph' },
];

const LIVE_BLOCK_PRESETS: ReadonlyArray<{
  create: () => LiveBlockSpec;
  description: string;
  icon: React.ReactNode;
  label: string;
}> = [
  {
    create: createPricingLiveBlockSpec,
    description: 'Tiers, billing toggle and seat math',
    icon: (
      <SlidersHorizontalIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
    ),
    label: 'Pricing Calculator',
  },
  {
    create: createTrackerLiveBlockSpec,
    description: 'Status pills with live completion',
    icon: (
      <ListTodoIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
    ),
    label: 'Launch Checklist',
  },
];

function BriefToolbar({ switcher }: { switcher: React.ReactNode }) {
  const editor = useEditor();
  const { canUndo } = useEditorHistory({ editor });
  const [open, setOpen] = React.useState(false);
  const [streaming, setStreaming] = React.useState(false);
  const mountedRef = React.useRef(true);

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const insert = (spec: LiveBlockSpec) => {
    insertLiveBlock(editor, spec);
    setOpen(false);
  };

  const stream = async () => {
    setOpen(false);
    setStreaming(true);

    const id = insertLiveBlock(editor, STREAM_DRAFT);
    const reader = createLiveBlockJsonlStream(STREAM_DRAFT);

    for (const line of STREAM_LINES) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, STREAM_STEP_MS);
      });

      if (!mountedRef.current) return;

      const next = reader.pushLine(line);
      const index = editor.read
        .value()
        .children.findIndex((node) => 'id' in node && node.id === id);

      if (!next || index === -1) continue;
      editor.update({ history: 'merge' }, (tx) =>
        tx.nodes.set({ spec: next }, { at: [index] })
      );
    }

    if (mountedRef.current) setStreaming(false);
  };

  return (
    <header className="flex min-h-11 shrink-0 flex-wrap items-center justify-between gap-2 border-b bg-background/95 px-3 py-1.5 backdrop-blur-xs sm:px-4">
      {switcher}
      <div className="flex shrink-0 items-center gap-1">
        <Button
          aria-label="Undo"
          className="h-7 gap-1 rounded-full px-2.5 text-xs text-muted-foreground"
          disabled={!canUndo}
          size="xs"
          type="button"
          variant="ghost"
          onClick={() => editor.api.history.undo()}
        >
          <Undo2Icon className="size-3.5" />
          <span className="hidden sm:inline">Undo</span>
        </Button>
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <Button
              className="h-7 gap-1 rounded-full px-3 text-xs"
              size="xs"
              type="button"
            >
              <PlusIcon className="size-3.5" />
              Insert block
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-72 p-1.5">
            {LIVE_BLOCK_PRESETS.map((preset) => (
              <button
                key={preset.label}
                aria-label={`Insert ${preset.label}`}
                className="flex w-full items-start gap-3 rounded-md p-2.5 text-left transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
                type="button"
                onClick={() => insert(preset.create())}
              >
                {preset.icon}
                <span className="flex flex-col gap-0.5">
                  <span className="text-sm font-medium">{preset.label}</span>
                  <span className="text-xs text-muted-foreground">
                    {preset.description}
                  </span>
                </span>
              </button>
            ))}
            <div className="mx-1 my-1.5 border-t" />
            <button
              className="flex w-full items-start gap-3 rounded-md p-2.5 text-left transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none disabled:opacity-50"
              disabled={streaming}
              type="button"
              onClick={() => void stream()}
            >
              <PlateAiIcon className="mt-0.5 size-4 shrink-0 text-primary" />
              <span className="flex flex-col gap-0.5">
                <span className="text-sm font-medium">Stream AI Spec</span>
                <span className="text-xs text-muted-foreground">
                  Watch a launch budget block assemble patch by patch
                </span>
              </span>
            </button>
          </PopoverContent>
        </Popover>
      </div>
    </header>
  );
}

export function LiveBlocksPanel({ switcher }: { switcher: React.ReactNode }) {
  const editor = useCreateEditor({
    initialValue: LIVE_BLOCKS_INITIAL_VALUE,
    plugins: [...BasicBlocksKit, ...BasicMarksKit, ...LiveBlockKit],
  });

  return (
    <EditorRoot editor={editor}>
      <BriefToolbar switcher={switcher} />
      <EditorFrame className="min-h-0 flex-1" data-slot="live-block-demo">
        <EditorContainer className="h-full overflow-y-auto overscroll-contain bg-background">
          <Editor
            aria-label="Launch brief"
            className="mx-auto max-w-3xl px-4 pt-4 pb-16 text-base sm:px-8 sm:pt-6"
            variant="none"
          />
        </EditorContainer>
      </EditorFrame>
    </EditorRoot>
  );
}
