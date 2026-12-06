'use client';

import {
  ListTodoIcon,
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
  type LiveBlockSpec,
} from '@/registry/components/editor/live-block-engine';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';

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

const INITIAL_VALUE = [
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

const PRESETS: ReadonlyArray<{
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

export default function LiveBlockDemo() {
  const editor = useCreateEditor({
    initialValue: INITIAL_VALUE,
    plugins: [...BasicBlocksKit, ...BasicMarksKit, ...LiveBlockKit],
  });

  return (
    <div
      className="flex h-full w-full flex-col overflow-hidden bg-background"
      data-slot="live-block-demo"
    >
      <EditorRoot editor={editor}>
        <BriefToolbar />
        <EditorFrame className="min-h-0 flex-1">
          <EditorContainer className="h-full overflow-y-auto overscroll-contain bg-background">
            <Editor
              aria-label="Launch brief"
              className="mx-auto max-w-3xl px-4 pt-4 pb-16 text-base sm:px-8 sm:pt-6"
              variant="none"
            />
          </EditorContainer>
        </EditorFrame>
      </EditorRoot>
    </div>
  );
}

function BriefToolbar() {
  const editor = useEditor();
  const { canUndo } = useEditorHistory({ editor });
  const [open, setOpen] = React.useState(false);
  const [streaming, setStreaming] = React.useState(false);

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

      const next = reader.pushLine(line);
      const index = editor.read
        .value()
        .children.findIndex((node) => 'id' in node && node.id === id);

      if (!next || index === -1) continue;
      editor.update({ history: 'merge' }, (tx) =>
        tx.nodes.set({ spec: next }, { at: [index] })
      );
    }

    setStreaming(false);
  };

  return (
    <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b bg-background/95 px-3 backdrop-blur-xs sm:px-4">
      <span className="min-w-0 truncate text-sm font-semibold tracking-tight">
        Launch brief
      </span>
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
            {PRESETS.map((preset) => (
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
