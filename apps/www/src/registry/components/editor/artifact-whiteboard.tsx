'use client';

import {
  Loader2Icon,
  PenLineIcon,
  QuoteIcon,
  RefreshCwIcon,
  ShapesIcon,
  StickyNoteIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import type {
  EditorApplicationSchema,
  EditorDocumentValue,
  PluginReference,
} from 'platejs';
import {
  BoardArrowPlugin,
  BoardFramePlugin,
  BoardGeoPlugin,
  type BoardMessages,
  BoardNotePlugin,
  BoardPlugin,
  BoardShape,
  BoardStrokePlugin,
  BoardSurface,
  BoardTextPlugin,
} from 'platejs/board/react';
import { InkPlugin } from 'platejs/ink/react';
import {
  type EditorElementProps,
  EditorContent,
  EditorRoot,
  useCreateEditor,
  useEditor,
  useEditorSelector,
} from 'platejs/react';
import { useSyncApi, useSyncStatus } from 'platejs/sync/react';
import * as React from 'react';
import { createPortal } from 'react-dom';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

import { BasicNodesKit } from './basic-nodes';
import { getInkBrushPrefs, toolForInkKind } from './draw-toolbar-button';
import { InkKit } from './ink';

/** Shapes root of the starter board. */
export const BOARD_ROOT = 'board:launch-canvas';

const BOARD_HEIGHT = 460;

const p = (text: string) => ({
  children: [{ text }],
  type: 'paragraph',
});

export const INITIAL_WHITEBOARD_DOC: EditorDocumentValue = {
  children: [
    {
      childRoots: { shapes: BOARD_ROOT },
      children: [{ text: '' }],
      height: BOARD_HEIGHT,
      id: 'launch-whiteboard',
      type: 'board',
    },
  ],
  roots: {
    [BOARD_ROOT]: [
      {
        children: [p('Price anchor: $18/seat annual, $22 monthly')],
        fill: 'blue',
        place: { x: 28, y: 36 },
        shapeId: 'note-anchor',
        size: { height: 96, width: 184 },
        textSize: 'm',
        type: 'boardNote',
        zIndex: 'a0',
      },
      {
        children: [p('Annual discount cap 20% (sales escalates to 25%)')],
        fill: 'yellow',
        place: { x: 244, y: 40 },
        shapeId: 'note-discount',
        size: { height: 96, width: 184 },
        textSize: 'm',
        type: 'boardNote',
        zIndex: 'a1',
      },
      {
        children: [p('Overage risk: alert at 80% before any charge')],
        fill: 'orange',
        place: { x: 56, y: 180 },
        shapeId: 'note-overage',
        size: { height: 96, width: 196 },
        textSize: 'm',
        type: 'boardNote',
        zIndex: 'a2',
      },
      {
        children: [p('Lazy hydration: p95 < 4s unlocks Wave 3')],
        fill: 'green',
        place: { x: 288, y: 184 },
        shapeId: 'note-hydration',
        size: { height: 96, width: 196 },
        textSize: 'm',
        type: 'boardNote',
        zIndex: 'a3',
      },
    ],
  },
};

// A synced client starts blank and takes the room snapshot, so its local
// value never races the server's seeded board.
const SYNCED_PLACEHOLDER_DOC: EditorDocumentValue = {
  children: [{ children: [{ text: '' }], type: 'paragraph' }],
};

const NOTE_FILLS = ['yellow', 'blue', 'green', 'orange', 'violet'] as const;

const NOTE_FILL_STYLES: Readonly<Record<string, string>> = {
  blue: 'border-sky-300/80 bg-sky-50 text-sky-950 dark:border-sky-500/35 dark:bg-sky-950/70 dark:text-sky-100',
  green:
    'border-emerald-300/80 bg-emerald-50 text-emerald-950 dark:border-emerald-500/35 dark:bg-emerald-950/70 dark:text-emerald-100',
  orange:
    'border-orange-300/80 bg-orange-50 text-orange-950 dark:border-orange-500/35 dark:bg-orange-950/70 dark:text-orange-100',
  violet:
    'border-violet-300/80 bg-violet-50 text-violet-950 dark:border-violet-500/35 dark:bg-violet-950/70 dark:text-violet-100',
  yellow:
    'border-amber-300/80 bg-amber-50 text-amber-950 dark:border-amber-500/35 dark:bg-amber-950/70 dark:text-amber-100',
};

const WHITEBOARD_MESSAGES: BoardMessages = {
  aim: (shape, { position, side, total }) =>
    `${side === 'start' ? 'From' : 'To'} ${shape.kind} (${position} of ${total})`,
  connecting: (from) => `Connecting ${from ? from.kind : 'point'}.`,
  free: ({ x, y }, { side }) =>
    `${side === 'start' ? 'Start' : 'End'} at ${x}, ${y}`,
  instructions:
    'Use Tab to move between shapes, arrow keys to nudge, and Enter to edit.',
  label: 'Whiteboard',
  pick: (shape, state) =>
    `${shape.kind} ${state.selected ? 'selected' : 'not selected'}`,
  picking: (shape, state) =>
    `Picking ${shape.kind} (${state.selected ? 'selected' : 'unselected'})`,
  removed: (count) =>
    count === 1 ? 'Shape deleted' : `${count} shapes deleted`,
  resize: ({ height, width }) => `${width} by ${height}`,
  resizing: (shape, { height, width }) =>
    `Resizing ${shape.kind} to ${width} by ${height}`,
  shape: (shape, { position, total }) =>
    `${shape.kind}, ${position} of ${total}`,
  shapes: (count) =>
    count === 0 ? 'No shapes selected' : `${count} shapes selected`,
  starting: ({ x, y }) => `Drawing arrow from ${x}, ${y}`,
  tool: (tool) => `Tool: ${tool}`,
  toolLock: (locked) => (locked ? 'Tool lock on' : 'Tool lock off'),
  zoom: (percent) => `Zoom ${percent}%`,
};

function WhiteboardElement(props: EditorElementProps<typeof BoardPlugin>) {
  return (
    <div className="relative min-h-[460px] flex-1 overflow-hidden rounded-xl border bg-muted/15">
      <div className="absolute inset-0">
        <BoardSurface {...props} height="100%" messages={WHITEBOARD_MESSAGES} />
      </div>
    </div>
  );
}

function WhiteboardNoteElement(
  props: EditorElementProps<typeof BoardNotePlugin>
) {
  const fill =
    typeof props.element.fill === 'string' ? props.element.fill : 'yellow';

  return (
    <BoardShape
      {...props}
      className={cn(
        'rounded-lg border p-3 text-xs leading-5 shadow-xs',
        NOTE_FILL_STYLES[fill] ?? NOTE_FILL_STYLES.yellow
      )}
    >
      {props.children}
    </BoardShape>
  );
}

/** Client plugins of the whiteboard workspace; a synced room server mirrors their schema. */
export const ArtifactWhiteboardKit = [
  ...BasicNodesKit,
  BoardPlugin.configure({ component: WhiteboardElement }),
  BoardNotePlugin.configure({ component: WhiteboardNoteElement }),
  BoardGeoPlugin,
  BoardArrowPlugin,
  BoardFramePlugin,
  BoardStrokePlugin,
  BoardTextPlugin,
  ...InkKit,
];

const WHITEBOARD_STOP_MESSAGES: Readonly<Record<string, string>> = {
  auth: 'Your session expired before this board could sync. Recover to reconnect.',
  protocol: 'A newer version is available. Refresh to keep syncing this board.',
  room: 'This whiteboard room is temporarily unavailable. Recover to retry.',
  unservable:
    'This board cannot sync with the server right now. Copy or export your content.',
};

function WhiteboardCanvasViewport({
  syncEnabled,
}: Readonly<{ syncEnabled: boolean }>) {
  const editor = useEditor();
  const syncApi = useSyncApi(editor);
  const status = useSyncStatus(syncApi ? editor : null);
  const hasBoard = useEditorSelector(
    (current) =>
      current.read
        .value()
        .children.some((node) => 'type' in node && node.type === 'board'),
    { dependsOn: 'document' }
  );
  const [recovering, setRecovering] = React.useState(false);

  const isStopped = Boolean(
    syncEnabled && syncApi && status.connection === 'stopped'
  );
  const isWaitingForBoard = Boolean(
    syncEnabled && syncApi && !isStopped && !hasBoard
  );

  const handleRecover = async () => {
    if (!syncApi || recovering) return;
    setRecovering(true);
    try {
      await syncApi.recover();
    } finally {
      setRecovering(false);
    }
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto overscroll-contain p-3 sm:p-4">
      {isStopped ? (
        <div
          className="flex min-h-[360px] flex-1 items-center justify-center rounded-xl border border-dashed bg-muted/15 p-6"
          data-slot="whiteboard-recovery-state"
          role="status"
        >
          <div className="flex w-full max-w-sm flex-col items-center gap-3 rounded-xl border bg-card p-6 text-center shadow-xs">
            <div className="flex size-10 items-center justify-center rounded-full border bg-muted text-foreground">
              <TriangleAlertIcon className="size-4" />
            </div>
            <div className="space-y-1">
              <p className="text-sm font-medium text-foreground">
                Whiteboard sync paused
              </p>
              <p className="text-xs text-pretty text-muted-foreground">
                {WHITEBOARD_STOP_MESSAGES[status.stoppedReason ?? ''] ??
                  'Live sync stopped unexpectedly. Recover to reconnect.'}
              </p>
            </div>
            {status.stoppedReason === 'protocol' ? (
              <Button
                className="extend-touch-target gap-1.5"
                data-sync-action="canvas-refresh"
                onClick={() => {
                  if (typeof window !== 'undefined') {
                    window.location.reload();
                  }
                }}
                size="sm"
                type="button"
              >
                <RefreshCwIcon className="size-3.5" />
                Refresh
              </Button>
            ) : status.stoppedReason === 'unservable' ? null : (
              <Button
                className="extend-touch-target gap-1.5"
                data-sync-action="canvas-recover"
                disabled={recovering}
                onClick={() => {
                  void handleRecover();
                }}
                size="sm"
                type="button"
              >
                <RefreshCwIcon className="size-3.5" />
                {recovering ? 'Recovering…' : 'Recover'}
              </Button>
            )}
          </div>
        </div>
      ) : isWaitingForBoard ? (
        <div
          className="flex min-h-[360px] flex-1 items-center justify-center rounded-xl border bg-muted/15 p-6 text-xs text-muted-foreground"
          data-slot="whiteboard-connecting-state"
          role="status"
        >
          <div className="inline-flex items-center gap-2">
            <Loader2Icon className="size-4 animate-spin" />
            <span>Connecting whiteboard…</span>
          </div>
        </div>
      ) : null}
      <EditorContent
        aria-label="Whiteboard canvas"
        className={cn(
          'flex min-h-[460px] flex-1 flex-col outline-none [&>*]:flex [&>*]:min-h-0 [&>*]:flex-1 [&>*]:flex-col',
          (isStopped || isWaitingForBoard) && 'sr-only'
        )}
      />
    </div>
  );
}

/**
 * Whiteboard workspace with sticky notes, shapes, arrows and ink. Notes are
 * inserted through the board API so each one is its own synced shape.
 */
export function ArtifactWhiteboardWorkspace({
  className,
  headerTarget,
  initialDocument,
  onQuoteToChat,
  plugins,
  schema,
  syncEnabled = false,
  syncStatusSlot,
  title = 'Whiteboard & Ink',
}: Readonly<{
  className?: string;
  headerTarget?: HTMLElement | null;
  initialDocument?: EditorDocumentValue;
  onQuoteToChat?: (text: string) => void;
  plugins?: readonly PluginReference[];
  schema?: EditorApplicationSchema;
  syncEnabled?: boolean;
  syncStatusSlot?: React.ReactNode;
  title?: string;
}>) {
  const [inkEnabled, setInkEnabled] = React.useState(false);
  const editor = useCreateEditor({
    initialValue: syncEnabled
      ? SYNCED_PLACEHOLDER_DOC
      : (initialDocument ?? INITIAL_WHITEBOARD_DOC),
    plugins: [...ArtifactWhiteboardKit, ...(plugins ?? [])],
    ...(schema ? { schema } : {}),
  });

  const addStickyNote = () => {
    editor.update((tx) => {
      // A synced room seeds its board under a generated id, so look up the
      // first board block instead of the starter id.
      const index = editor.read
        .value()
        .children.findIndex((node) => 'type' in node && node.type === 'board');
      const boardKey = index === -1 ? undefined : tx.key([index]);
      if (!boardKey) return;

      const n = tx.plugin(BoardPlugin).shapes(boardKey).length + 1;
      tx.plugin(BoardNotePlugin).insert(
        {
          children: [p(`New launch idea #${n}`)],
          fill: NOTE_FILLS[n % NOTE_FILLS.length],
          height: 90,
          width: 180,
          x: 40 + ((n * 48) % 320),
          y: 290 + ((n * 24) % 90),
        },
        { board: boardKey }
      );
    });
  };

  const toggleInk = () => {
    const next = !inkEnabled;
    setInkEnabled(next);
    const ink = editor.plugin(InkPlugin).api;
    if (!next) {
      ink.setTool(null);
      return;
    }
    ink.setHidden(false);
    ink.setTool(toolForInkKind(getInkBrushPrefs(editor), 'pen'));
  };

  const headerActions = (
    <>
      {syncStatusSlot}
      <Button
        aria-label="Add note"
        className="extend-touch-target h-7 gap-1 px-2 text-xs"
        onClick={addStickyNote}
        size="sm"
        type="button"
        variant="ghost"
      >
        <StickyNoteIcon className="size-3.5" />
        <span className="hidden sm:inline">Add note</span>
      </Button>
      <Button
        aria-pressed={inkEnabled}
        className="extend-touch-target h-7 gap-1 px-2 text-xs"
        onClick={toggleInk}
        size="sm"
        type="button"
        variant={inkEnabled ? 'secondary' : 'ghost'}
      >
        <PenLineIcon className="size-3.5" />
        Ink
      </Button>
      {onQuoteToChat ? (
        <Button
          aria-label="Cite board"
          className="extend-touch-target h-7 gap-1 px-2 text-xs"
          onClick={() =>
            onQuoteToChat(
              'Synthesize the @board sticky notes (Price anchor, Annual discount, Overage risk, Lazy hydration) into the Q4 Launch Spec.'
            )
          }
          size="sm"
          type="button"
          variant="ghost"
        >
          <QuoteIcon className="size-3.5" />
          <span className="hidden sm:inline">Cite board</span>
        </Button>
      ) : null}
    </>
  );

  return (
    <EditorRoot editor={editor}>
      <div
        className={cn('flex h-full min-h-0 flex-col bg-background', className)}
        data-slot="artifact-whiteboard-pane"
      >
        {headerTarget === undefined ? (
          <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b px-3">
            <div className="flex min-w-0 items-center gap-2">
              <ShapesIcon className="size-4 shrink-0 text-muted-foreground" />
              <span className="truncate text-sm font-medium">{title}</span>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {headerActions}
            </div>
          </div>
        ) : headerTarget ? (
          createPortal(headerActions, headerTarget)
        ) : null}

        <WhiteboardCanvasViewport syncEnabled={syncEnabled} />
      </div>
    </EditorRoot>
  );
}
