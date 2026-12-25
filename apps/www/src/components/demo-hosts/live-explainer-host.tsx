'use client';

import { PlusIcon } from 'lucide-react';
import { nodesSet, valueGet } from 'platejs';
import { EditorRoot, useCreateEditor, useEditor } from 'platejs/react';
import * as React from 'react';
import { flushSync } from 'react-dom';

import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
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
  type LiveBlockSpec,
} from '@/registry/components/editor/live-block-schema';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import {
  DataExplainerPanel,
  ExplainerToolbar,
} from '@/registry/examples/live-explainer-demo';

import {
  LIVE_BLOCK_PRESETS,
  LIVE_BLOCKS_INITIAL_VALUE,
  STREAM_DRAFT,
  STREAM_LINES,
} from './live-explainer-host-presets';

type LiveExplainerTab = 'blocks' | 'explainer';

const TABS: ReadonlyArray<{
  id: LiveExplainerTab;
  label: string;
  shortLabel: string;
}> = [
  { id: 'explainer', label: 'Data Explainer', shortLabel: 'Explainer' },
  { id: 'blocks', label: 'Calculator & Checklist', shortLabel: 'Blocks' },
];

const STREAM_STEP_MS = 320;

const INSERT_ITEM_CLASS =
  'flex w-full items-start gap-3 rounded-md p-2.5 text-left transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none disabled:opacity-50';

function InsertBlockPopover() {
  const editor = useEditor();
  const [open, setOpen] = React.useState(false);
  const [streaming, setStreaming] = React.useState(false);
  const streamTimer = React.useRef<number | undefined>(undefined);
  const streamLabel = streaming ? 'Streaming AI spec' : 'Stream AI spec';

  React.useEffect(() => () => window.clearInterval(streamTimer.current), []);

  const insert = (spec: LiveBlockSpec) => {
    insertLiveBlock(editor, spec);
    setOpen(false);
  };

  const stream = () => {
    setOpen(false);
    setStreaming(true);

    const id = insertLiveBlock(editor, STREAM_DRAFT);
    const reader = createLiveBlockJsonlStream(STREAM_DRAFT);
    const lines = [...STREAM_LINES];

    streamTimer.current = window.setInterval(() => {
      const next = reader.pushLine(lines.shift() ?? '');
      const index = valueGet(editor).children.findIndex(
        (node) => 'id' in node && node.id === id
      );

      if (next && index !== -1) {
        editor.update({ history: 'merge' }, (tx) =>
          nodesSet(tx, { spec: next }, { at: [index] })
        );
      }
      if (lines.length === 0) {
        window.clearInterval(streamTimer.current);
        setStreaming(false);
      }
    }, STREAM_STEP_MS);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          aria-label="Insert block"
          className="extend-touch-target size-7 gap-1 rounded-full p-0 text-xs sm:w-auto sm:ps-2.5 sm:pe-3 pointer-coarse:after:-inset-x-1"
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
        {LIVE_BLOCK_PRESETS.map(
          ({ create, description, icon: Icon, label }) => (
            <button
              key={label}
              aria-label={`Insert ${label}`}
              className={INSERT_ITEM_CLASS}
              type="button"
              onClick={() => insert(create())}
            >
              <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              <span className="flex flex-col gap-0.5">
                <span className="text-sm font-medium">{label}</span>
                <span className="text-xs text-muted-foreground">
                  {description}
                </span>
              </span>
            </button>
          )
        )}
        <div className="mx-1 my-1.5 border-t" />
        <button
          aria-busy={streaming}
          aria-label={streamLabel}
          className={INSERT_ITEM_CLASS}
          disabled={streaming}
          type="button"
          onClick={stream}
        >
          <PlateAiIcon className="mt-0.5 size-4 shrink-0 text-primary" still />
          <span className="flex flex-col gap-0.5">
            <span className="text-sm font-medium">{streamLabel}</span>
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
  const tabListRef = React.useRef<HTMLDivElement>(null);

  const selectTab = (tab: LiveExplainerTab) => {
    // Each panel draws the tab list in its own toolbar, so a switch remounts
    // the tab a keyboard user is on. Focus its replacement so arrow keys go on.
    flushSync(() => setActiveTab(tab));
    tabListRef.current
      ?.querySelector<HTMLElement>('[data-state="active"]')
      ?.focus({ preventScroll: true });
  };

  const switcher = (
    <TabsList
      ref={tabListRef}
      aria-label="Live block views"
      className="h-7! shrink-0 gap-0.5 rounded-full p-0.5"
    >
      {TABS.map((tab) => (
        <TabsTrigger
          key={tab.id}
          className="h-6 flex-none rounded-full border-0 px-1.5 text-xs sm:px-2.5 dark:data-[state=active]:bg-background pointer-coarse:before:absolute pointer-coarse:before:inset-x-0 pointer-coarse:before:-inset-y-2"
          value={tab.id}
        >
          <span className="sm:hidden">{tab.shortLabel}</span>
          <span className="hidden sm:inline">{tab.label}</span>
        </TabsTrigger>
      ))}
    </TabsList>
  );

  return (
    <Tabs
      className="h-full w-full gap-0 overflow-hidden bg-background"
      data-slot="live-explainer-demo"
      value={activeTab}
      onValueChange={(value) => {
        const next = TABS.find((tab) => tab.id === value);

        if (next) selectTab(next.id);
      }}
    >
      <TabsContent
        className="flex min-h-0 flex-col"
        tabIndex={-1}
        value="explainer"
      >
        <DataExplainerPanel
          extraActions={<InsertBlockPopover />}
          reader={reader}
          switcher={switcher}
          onReaderChange={setReader}
        />
      </TabsContent>
      <TabsContent
        className="flex min-h-0 flex-col"
        tabIndex={-1}
        value="blocks"
      >
        <LiveBlocksPanel
          reader={reader}
          switcher={switcher}
          onReaderChange={setReader}
        />
      </TabsContent>
    </Tabs>
  );
}
