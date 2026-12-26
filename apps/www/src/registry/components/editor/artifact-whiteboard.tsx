'use client';

import {
  PenLineIcon,
  QuoteIcon,
  ShapesIcon,
  StickyNoteIcon,
} from 'lucide-react';
import type {
  EditorApplicationSchema,
  EditorDocumentValue,
  PluginReference,
} from 'platejs';
import { valueGet } from 'platejs';
import { boardNoteInsert, boardShapes } from 'platejs/labs/board';
import {
  BoardArrowhead,
  BoardArrowLabel,
  BoardArrowPath,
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
} from 'platejs/labs/board/react';
import { inkSetHidden, inkSetTool } from 'platejs/labs/ink/react';
import {
  type EditorElementProps,
  EditorRoot,
  useCreateEditor,
  useEditorSelector,
  nodeView,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

import {
  ARTIFACT_HEADER_BUTTON,
  ARTIFACT_MODALITY_PADDING,
  ArtifactModalityShell,
} from './artifact-modality-shell';
import { BasicNodesKit } from './basic-nodes';
import { getInkBrushPrefs, toolForInkKind } from './draw-toolbar-button';
import { InkKit } from './ink';
import { renderUnknownElement } from './unknown-element';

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
        children: [p('Growth: $39 monthly, $31.20 annual')],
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

function WhiteboardGeoElement(
  props: EditorElementProps<typeof BoardGeoPlugin>
) {
  const fill =
    typeof props.element.fill === 'string' ? props.element.fill : 'blue';

  return (
    <BoardShape
      {...props}
      className={cn(
        'flex flex-col justify-center rounded-xl border-2 px-3 py-2 text-center text-xs leading-4 shadow-xs',
        NOTE_FILL_STYLES[fill] ?? NOTE_FILL_STYLES.blue
      )}
    >
      {props.children}
    </BoardShape>
  );
}

function WhiteboardArrowElement(
  props: EditorElementProps<typeof BoardArrowPlugin>
) {
  const { element } = props;

  return (
    <BoardShape {...props} className="text-muted-foreground">
      <div className="absolute top-0 [left:0]" contentEditable={false}>
        <svg
          aria-hidden
          className="pointer-events-none overflow-visible"
          height={1}
          width={1}
        >
          <g
            style={{
              color:
                typeof element.strokeColor === 'string'
                  ? element.strokeColor
                  : 'currentColor',
            }}
          >
            <BoardArrowPath
              fill="none"
              stroke="currentColor"
              strokeLinecap="round"
              strokeWidth={1.75}
            />
            <BoardArrowhead>
              <polygon fill="currentColor" points="-9,-4 0,0 -9,4" />
            </BoardArrowhead>
          </g>
        </svg>
      </div>
      <BoardArrowLabel className="rounded bg-background/95 px-1.5 py-0.5 text-[10px] font-medium whitespace-nowrap text-muted-foreground shadow-2xs">
        {props.children}
      </BoardArrowLabel>
    </BoardShape>
  );
}

/** Client plugins of the whiteboard workspace; a synced room server mirrors their schema. */
export const ArtifactWhiteboardKit = [
  ...BasicNodesKit,
  BoardPlugin,
  nodeView({
    component: WhiteboardElement,
    hydrate: 'eager',
    type: BoardPlugin.key,
  }),
  BoardNotePlugin,
  nodeView({
    component: WhiteboardNoteElement,
    hydrate: 'eager',
    type: BoardNotePlugin.key,
  }),
  BoardGeoPlugin,
  nodeView({
    component: WhiteboardGeoElement,
    hydrate: 'eager',
    type: BoardGeoPlugin.key,
  }),
  BoardArrowPlugin,
  nodeView({
    component: WhiteboardArrowElement,
    hydrate: 'eager',
    type: BoardArrowPlugin.key,
  }),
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

function WhiteboardShell({
  className,
  headerActions,
  syncEnabled,
  syncStatusSlot,
  title,
}: Readonly<{
  className?: string;
  headerActions: React.ReactNode;
  syncEnabled: boolean;
  syncStatusSlot?: React.ReactNode;
  title: string;
}>) {
  const hasBoard = useEditorSelector(
    (current) =>
      valueGet(current).children.some(
        (node) => 'type' in node && node.type === 'board'
      ),
    { dependsOn: 'document' }
  );

  return (
    <ArtifactModalityShell
      className={className}
      dataSlot="artifact-whiteboard-pane"
      headerActions={headerActions}
      icon={<ShapesIcon className="size-4 shrink-0 text-muted-foreground" />}
      status={syncStatusSlot}
      syncCanvas={{
        ariaLabel: 'Whiteboard canvas',
        cardClassName: 'm-4 sm:m-5',
        className: ARTIFACT_MODALITY_PADDING,
        connectingLabel: 'Connecting whiteboard…',
        connectingSlot: 'whiteboard-connecting-state',
        contentClassName:
          'flex min-h-[460px] flex-1 flex-col outline-none [&>*]:flex [&>*]:min-h-0 [&>*]:flex-1 [&>*]:flex-col [&>*>*]:flex [&>*>*]:min-h-0 [&>*>*]:flex-1 [&>*>*]:flex-col',
        hasContent: hasBoard,
        messages: WHITEBOARD_STOP_MESSAGES,
        pausedTitle: 'Whiteboard sync paused',
        recoverySlot: 'whiteboard-recovery-state',
        syncEnabled,
      }}
      title={title}
    />
  );
}

/**
 * Whiteboard workspace with sticky notes, shapes, arrows and ink. Notes are
 * inserted through the board API so each one is its own synced shape.
 */
export function ArtifactWhiteboardWorkspace({
  className,
  initialDocument,
  onQuoteToChat,
  plugins,
  schema,
  syncEnabled = false,
  syncStatusSlot,
  title = 'Whiteboard & Ink',
}: Readonly<{
  className?: string;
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
      const index = valueGet(editor).children.findIndex(
        (node) => 'type' in node && node.type === 'board'
      );
      const boardKey = index === -1 ? undefined : tx.key([index]);
      if (!boardKey) return;

      const n = boardShapes(tx, boardKey).length + 1;
      boardNoteInsert(
        tx,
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
    if (!next) {
      inkSetTool(editor, null);
      return;
    }
    inkSetHidden(editor, false);
    inkSetTool(editor, toolForInkKind(getInkBrushPrefs(editor), 'pen'));
  };

  const headerActions = (
    <>
      <Button
        aria-label="Add note"
        className={ARTIFACT_HEADER_BUTTON}
        onClick={addStickyNote}
        size="sm"
        type="button"
        variant="ghost"
      >
        <StickyNoteIcon className="size-3.5" />
        <span className="hidden @[520px]:inline">Add note</span>
      </Button>
      <Button
        aria-label="Ink"
        aria-pressed={inkEnabled}
        className={ARTIFACT_HEADER_BUTTON}
        onClick={toggleInk}
        size="sm"
        title="Ink"
        type="button"
        variant={inkEnabled ? 'secondary' : 'ghost'}
      >
        <PenLineIcon className="size-3.5" />
        <span className="hidden @[520px]:inline">Ink</span>
      </Button>
      {onQuoteToChat ? (
        <Button
          aria-label="Cite board"
          className={ARTIFACT_HEADER_BUTTON}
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
          <span className="hidden @[600px]:inline">Cite board</span>
        </Button>
      ) : null}
    </>
  );

  return (
    <EditorRoot editor={editor} unknownWidget={renderUnknownElement}>
      <WhiteboardShell
        className={className}
        headerActions={headerActions}
        syncEnabled={syncEnabled}
        syncStatusSlot={syncStatusSlot}
        title={title}
      />
    </EditorRoot>
  );
}
