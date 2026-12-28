import { cn } from 'cn';
import {
  MousePointer2Icon,
  MoveUpRightIcon,
  ScanIcon,
  StickyNoteIcon,
  ZapIcon,
} from 'lucide-react';
import {
  BoardFramePlugin,
  BoardNotePlugin,
  BoardPlugin,
  BoardSurface,
  useBoardActions,
  useBoardView,
} from 'platejs/labs/board/react';
import {
  EditorElement,
  type EditorElementProps,
  nodeView,
  ParagraphPlugin,
  useEditor,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import {
  BoardFrameElement,
  boardMessages,
  BoardNoteElement,
  BoardShapeKit,
} from '@/registry/components/editor/board';
import { BOARD_COLORS } from '@/registry/components/editor/board-styles';
import { LiveBlockKit } from '@/registry/components/editor/live-block';
import { ParagraphElement } from '@/registry/components/editor/paragraph';
import { SuggestionKit } from '@/registry/components/editor/suggestion';
import { Toolbar, ToolbarButton } from '@/registry/components/editor/toolbar';
import { observeResize } from '@/registry/lib/resize-observer';

import * as fold from './doc-canvas-morph-fold';
import * as model from './doc-canvas-morph-model';

export const MorphContext = React.createContext<{
  mode: 'board' | 'doc';
  snap: fold.MorphSnapshot;
} | null>(null);
const useMorph = () => {
  const morph = React.useContext(MorphContext);
  if (!morph) throw new Error('MorphContext missing');
  return morph;
};

export function Pill({
  children,
  className,
  icon: Icon,
  ...props
}: React.ComponentProps<typeof Button> & {
  icon: React.ComponentType<{ className?: string }>;
}) {
  return (
    <Button
      className={cn(
        'extend-touch-target h-7 gap-1.5 rounded-full text-xs',
        children ? 'px-2.5' : 'w-7 px-0',
        className
      )}
      size="sm"
      type="button"
      {...props}
    >
      <Icon className="size-3.5" />
      {children}
    </Button>
  );
}

const BOARD_TOOLS = [
  [MousePointer2Icon, 'Select', 'select'],
  [StickyNoteIcon, 'Note', 'note'],
  [MoveUpRightIcon, 'Arrow', 'arrow'],
] as const;

function MorphBoardDock() {
  const editor = useEditor();
  const { snap } = useMorph();
  const tool = useBoardView((view) => view.tool);
  const { fit, setTool } = useBoardActions();
  React.useEffect(() => {
    const board = document.querySelector('[data-morph-board]');
    return board ? observeResize(board, fit) : undefined;
  }, [fit]);

  return (
    <Toolbar
      aria-label="Board tools"
      className="absolute bottom-3 left-1/2 z-20 flex max-w-[calc(100%-1.5rem)] -translate-x-1/2 items-center gap-1 rounded-full border bg-background/95 p-1 shadow-lg backdrop-blur-md"
    >
      {BOARD_TOOLS.map(([Icon, label, value]) => (
        <ToolbarButton
          key={value}
          aria-label={`${label} tool`}
          className="size-8 rounded-full p-0"
          pressed={tool === value}
          tooltip={label}
          onClick={() => setTool(value)}
        >
          <Icon className="size-4" />
        </ToolbarButton>
      ))}
      <span className="mx-0.5 h-5 w-px bg-border" />
      <Pill
        className="h-8 px-3 [&_svg]:text-amber-400"
        disabled={!snap.canPromote}
        icon={ZapIcon}
        variant={snap.canPromote ? 'default' : 'outline'}
        onClick={() => fold.promoteItemToShipNow(editor, 'spec-proration')}
      >
        Promote proration
      </Pill>
      <ToolbarButton
        aria-label="Fit board to view"
        className="size-8 rounded-full p-0"
        tooltip="Fit to view"
        onClick={fit}
      >
        <ScanIcon className="size-4" />
      </ToolbarButton>
    </Toolbar>
  );
}

function MorphBoardElement(props: EditorElementProps<typeof BoardPlugin>) {
  const { mode, snap } = useMorph();
  if (mode === 'doc') {
    return (
      <EditorElement {...props} className="hidden">
        {props.children}
      </EditorElement>
    );
  }
  return (
    <BoardSurface
      {...props}
      attributes={{
        ...props.attributes,
        'data-empty-frames': snap.emptyFrames || undefined,
        'data-morph-board': 'true',
        'data-proration-shipped': snap.canPromote ? undefined : 'true',
      }}
      className={cn(
        '@container relative rounded-xl border bg-muted/30 bg-[radial-gradient(var(--border)_1px,transparent_1px)] bg-size-[16px_16px]',
        '[&_[data-board-shape^=frame-]]:rounded-xl [&_[data-board-shape^=frame-]]:border [&_[data-board-shape^=frame-]]:border-border [&_[data-board-shape^=frame-]]:bg-background/75',
        '[&_[data-morph-moved]_[data-board-note-paper]]:ring-1 [&_[data-morph-moved]_[data-board-note-paper]]:ring-emerald-600/45 [&_[data-morph-moved]_[data-board-note-paper]]:inset-shadow-[3px_0_0_var(--color-emerald-600)]',
        !snap.canPromote &&
          '[&_[data-board-shape=arrow-spec-failover-spec-proration]]:hidden',
        BOARD_COLORS
      )}
      height="100%"
      messages={{
        ...boardMessages,
        instructions:
          'Launch spec board. Drag a card into another lane, then fold it back into the doc.',
        label: 'Checkout v2 launch board',
      }}
      toolbar={<MorphBoardDock />}
    />
  );
}

function MorphBoardFrameElement(
  props: EditorElementProps<typeof BoardFramePlugin>
) {
  const { snap } = useMorph();
  const { shapeId } = props.element;
  return (
    <BoardFrameElement {...props}>
      {props.children}
      {snap.emptyFrames.split(' ').some((id) => id === shapeId) && (
        <div
          className="pointer-events-none absolute inset-4 flex items-center justify-center rounded-lg border border-dashed text-xs text-muted-foreground select-none"
          contentEditable={false}
        >
          Drop cards here
        </div>
      )}
    </BoardFrameElement>
  );
}

function MorphBoardNoteElement(
  props: EditorElementProps<typeof BoardNotePlugin>
) {
  const { snap } = useMorph();
  const { element } = props;
  const shapeId = String(element.shapeId);
  const itemId = model.itemIdForShape(shapeId);
  const laneId = snap.laneByShapeId[shapeId];
  const meta = model.seedMetaOf(itemId);
  const moved = snap.summary.moves.some((move) => move.itemId === itemId);
  return (
    <BoardNoteElement
      {...props}
      attributes={{
        ...props.attributes,
        'data-morph-moved': moved ? 'true' : undefined,
      }}
      element={
        laneId ? { ...element, fill: model.LANE_META[laneId].fill } : element
      }
    >
      <div className="font-medium">{props.children}</div>
      {meta && (
        <div
          className="pointer-events-none mt-2 font-mono text-[11px] text-foreground/55 tabular-nums select-none"
          contentEditable={false}
        >
          {meta.owner} · {meta.target}
        </div>
      )}
    </BoardNoteElement>
  );
}

function MorphParagraphElement(
  props: EditorElementProps<typeof ParagraphPlugin>
) {
  const editor = useEditor();
  const { snap } = useMorph();
  const { id } = props.element;
  if (id === 'spec-intro') {
    return (
      <EditorElement
        {...props}
        as="p"
        className="mt-1.5 mb-5 border-b border-border/50 pb-4 text-[15px] leading-relaxed text-muted-foreground"
      >
        {props.children}
      </EditorElement>
    );
  }
  const card = snap.cardByKey[String(editor.key(props.element))];
  if (!card) return <ParagraphElement {...props} />;
  const meta = model.seedMetaOf(card.id, card.title);
  return (
    <EditorElement
      {...props}
      as="div"
      className={cn(
        'my-1.5 scroll-mb-2 rounded-lg border px-3.5 py-2.5 transition-colors',
        card.deleted
          ? 'border-rose-600/25 bg-rose-500/[0.04] dark:border-rose-400/25 dark:bg-rose-400/[0.06]'
          : card.pending
            ? 'border-emerald-600/30 bg-emerald-500/[0.04] dark:border-emerald-400/30 dark:bg-emerald-400/[0.06]'
            : 'border-border/35 bg-transparent hover:border-border/70 hover:bg-muted/25'
      )}
    >
      <div
        className="mb-1 flex flex-wrap items-center gap-1.5"
        contentEditable={false}
      >
        <span
          aria-hidden="true"
          className={cn(
            'size-2 rounded-full',
            model.LANE_META[card.laneId].dot,
            card.deleted && 'opacity-50'
          )}
        />
        {meta && (
          <span
            className={cn(
              'font-mono text-xs text-muted-foreground tabular-nums',
              card.deleted && 'opacity-70'
            )}
          >
            {meta.owner} · {meta.target}
          </span>
        )}
        {card.pending && (
          <span
            className={cn(
              'ms-auto rounded-full border px-2 py-0.5 text-[11px]',
              card.deleted
                ? 'border-rose-600/25 bg-rose-500/10 text-rose-700 dark:border-rose-400/25 dark:text-rose-300'
                : 'border-emerald-600/25 bg-emerald-500/10 text-emerald-700 dark:border-emerald-400/25 dark:text-emerald-300'
            )}
          >
            {card.deleted ? 'Moved' : 'Board'}
          </span>
        )}
      </div>
      <div className="text-sm leading-relaxed">{props.children}</div>
    </EditorElement>
  );
}

const eagerView = (
  type: string,
  component: Parameters<typeof nodeView>[0]['component']
) => nodeView({ component, hydrate: 'eager', type });

export const MORPH_PLUGINS = [
  ...BasicBlocksKit,
  eagerView(ParagraphPlugin.key, MorphParagraphElement),
  ...BasicMarksKit,
  ...SuggestionKit,
  ...LiveBlockKit,
  BoardPlugin,
  eagerView(BoardPlugin.key, MorphBoardElement),
  ...BoardShapeKit,
  eagerView(BoardFramePlugin.key, MorphBoardFrameElement),
  eagerView(BoardNotePlugin.key, MorphBoardNoteElement),
];
