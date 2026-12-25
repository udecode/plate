'use client';

import { ListTodoIcon, PlusIcon, SlidersHorizontalIcon } from 'lucide-react';
import { nodesSet, valueGet } from 'platejs';
import { EditorRoot, useCreateEditor, useEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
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
  insertLiveBlock,
  LIVE_BLOCK_TYPE,
  type LiveBlockSpec,
} from '@/registry/components/editor/live-block-schema';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import {
  DataExplainerPanel,
  ExplainerToolbar,
} from '@/registry/examples/live-explainer-demo';
import {
  createPricingLiveBlockSpec,
  createTrackerLiveBlockSpec,
} from '@/registry/examples/values/live-block-presets';

type LiveExplainerTab = 'blocks' | 'explainer';

const TABS: ReadonlyArray<{
  id: LiveExplainerTab;
  label: string;
  shortLabel: string;
}> = [
  { id: 'explainer', label: 'Data Explainer', shortLabel: 'Explainer' },
  {
    id: 'blocks',
    label: 'Calculator & Checklist',
    shortLabel: 'Calc & List',
  },
];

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

const SHARED_PRICING_SEED = {
  seats: 25,
  selectedTier: 'team',
  tiers: [
    {
      description: 'For small docs teams',
      features: [
        'Unlimited documents',
        'Markdown & HTML export',
        'Basic themes',
      ],
      id: 'starter',
      monthlyPrice: 12,
      name: 'Starter',
    },
    {
      description: 'Real-time collab & AI',
      features: [
        'Multiplayer CRDT sync',
        'Live generative blocks',
        'Priority support',
      ],
      highlighted: true,
      id: 'team',
      monthlyPrice: 29,
      name: 'Team',
    },
    {
      description: 'Audit & custom SSO',
      features: [
        'Signed WORM audit log',
        'Role-based policies',
        'Dedicated SLA',
      ],
      id: 'enterprise',
      monthlyPrice: 79,
      name: 'Enterprise',
    },
  ],
} as const;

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
        text: 'Team moves to seat-based billing on November 18. Pressure-test a few quotes with the calculator, then work the checklist down before we announce. Every change here syncs to the team.',
      },
    ],
    id: 'brief-intro',
    type: 'paragraph',
  },
  {
    children: [{ text: '' }],
    id: 'pricing',
    spec: createPricingLiveBlockSpec(SHARED_PRICING_SEED),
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
    create: () => createPricingLiveBlockSpec(SHARED_PRICING_SEED),
    description: 'Tiers, billing toggle and seat math',
    icon: (
      <SlidersHorizontalIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
    ),
    label: 'Pricing calculator',
  },
  {
    create: createTrackerLiveBlockSpec,
    description: 'Status pills with live completion',
    icon: (
      <ListTodoIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
    ),
    label: 'Launch checklist',
  },
];

function InsertBlockPopover() {
  const editor = useEditor();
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
      const index = valueGet(editor).children.findIndex(
        (node) => 'id' in node && node.id === id
      );

      if (!next || index === -1) continue;
      editor.update({ history: 'merge' }, (tx) =>
        nodesSet(tx, { spec: next }, { at: [index] })
      );
    }

    if (mountedRef.current) setStreaming(false);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          aria-label="Insert block"
          className="size-7 gap-1 rounded-full p-0 text-xs sm:w-auto sm:ps-2.5 sm:pe-3"
          size="xs"
          type="button"
        >
          <PlusIcon className="size-3.5" />
          <span className="hidden sm:inline">Insert block</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-72 p-1.5"
        collisionPadding={16}
        sideOffset={8}
      >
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
          <PlateAiIcon className="mt-0.5 size-4 shrink-0 text-primary" still />
          <span className="flex flex-col gap-0.5">
            <span className="text-sm font-medium">Stream AI spec</span>
            <span className="text-xs text-muted-foreground">
              Watch a budget block stream live
            </span>
          </span>
        </button>
      </PopoverContent>
    </Popover>
  );
}

function LiveBlocksPanel({
  onReaderChange,
  reader,
  switcher,
}: {
  onReaderChange: (reader: boolean) => void;
  reader: boolean;
  switcher: React.ReactNode;
}) {
  const editor = useCreateEditor({
    initialValue: LIVE_BLOCKS_INITIAL_VALUE,
    plugins: [...BasicBlocksKit, ...BasicMarksKit, ...LiveBlockKit],
  });

  return (
    <EditorRoot editor={editor}>
      <ExplainerToolbar
        extraActions={<InsertBlockPopover />}
        reader={reader}
        switcher={switcher}
        onReaderChange={onReaderChange}
      />
      <EditorFrame className="min-h-0 flex-1" data-slot="live-block-demo">
        <EditorContainer className="h-full overflow-y-auto overscroll-contain bg-background">
          <Editor
            aria-label="Launch brief"
            className="mx-auto max-w-3xl px-4 pt-4 pb-16 text-base sm:px-8 sm:pt-7 [&_h1]:text-2xl [&_h1]:leading-tight sm:[&_h1]:text-3xl [&>h1:first-child]:mt-0"
            readOnly={reader}
            variant="none"
          />
        </EditorContainer>
      </EditorFrame>
    </EditorRoot>
  );
}

export default function LiveExplainerHost({
  defaultTab = 'explainer',
}: {
  defaultTab?: LiveExplainerTab;
} = {}) {
  const [activeTab, setActiveTab] =
    React.useState<LiveExplainerTab>(defaultTab);
  const [reader, setReader] = React.useState(false);

  const switcher = (
    <div
      aria-label="Live block views"
      className="flex shrink-0 flex-nowrap items-center gap-0.5 rounded-full bg-muted p-0.5"
      role="tablist"
    >
      {TABS.map((tab) => (
        <Button
          key={tab.id}
          aria-selected={activeTab === tab.id}
          className={
            activeTab === tab.id
              ? 'h-6 rounded-full bg-background px-2 text-xs text-foreground shadow-xs hover:bg-background sm:px-2.5'
              : 'h-6 rounded-full px-2 text-xs text-muted-foreground hover:bg-transparent hover:text-foreground sm:px-2.5'
          }
          role="tab"
          size="xs"
          type="button"
          variant="ghost"
          onClick={() => setActiveTab(tab.id)}
        >
          <span className="sm:hidden">{tab.shortLabel}</span>
          <span className="hidden sm:inline">{tab.label}</span>
        </Button>
      ))}
    </div>
  );

  return (
    <div
      className="flex h-full w-full flex-col overflow-hidden bg-background"
      data-slot="live-explainer-demo"
    >
      {activeTab === 'explainer' ? (
        <DataExplainerPanel
          extraActions={<InsertBlockPopover />}
          reader={reader}
          switcher={switcher}
          onReaderChange={setReader}
        />
      ) : (
        <LiveBlocksPanel
          reader={reader}
          switcher={switcher}
          onReaderChange={setReader}
        />
      )}
    </div>
  );
}
