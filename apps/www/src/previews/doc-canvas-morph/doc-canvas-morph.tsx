'use client';

import { cn } from 'cn';
import {
  ArrowDownToLineIcon,
  CheckIcon,
  FileTextIcon,
  LayoutDashboardIcon,
  MousePointer2Icon,
  MoveUpRightIcon,
  RotateCcwIcon,
  StickyNoteIcon,
  Undo2Icon,
  XIcon,
  ZapIcon,
} from 'lucide-react';
import {
  BoardArrowPlugin,
  BoardFramePlugin,
  BoardGeoPlugin,
  type BoardMessages,
  BoardNotePlugin,
  BoardPlugin,
  BoardStrokePlugin,
  BoardSurface,
  BoardTextPlugin,
  useBoardActions,
  useBoardView,
} from 'platejs/board/react';
import {
  EditorElement,
  type EditorElementProps,
  EditorRoot,
  useCreateEditor,
  useEditor,
  useEditorHistory,
  useEditorSelector,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import {
  BoardArrowElement,
  BoardFrameElement,
  BoardGeoElement,
  BoardNoteElement,
  BoardStrokeElement,
  BoardTextElement,
} from '@/registry/components/editor/board';
import { BOARD_COLORS } from '@/registry/components/editor/board-styles';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { LiveBlockKit } from '@/registry/components/editor/live-block';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { SuggestionKit } from '@/registry/components/editor/suggestion';
import { Toolbar, ToolbarButton } from '@/registry/components/editor/toolbar';
import {
  UserDirectoryProvider,
  type UserProfile,
} from '@/registry/components/editor/user-directory';

import {
  acceptAllTrackedDiffs,
  type BoardMorphBaseline,
  captureBaseline,
  countTrackedDiffs,
  createSeededDocCanvasMorphValue,
  detectSpatialEdits,
  foldSpatialEditsIntoDoc,
  growShipFrame,
  MORPH_AGENT_ID,
  MORPH_LIVE_BLOCK_ID,
  moveBoardShapeTo,
  planPromotion,
  projectDocToBoard,
  promoteItemToShipNow,
  rejectAllTrackedDiffs,
  type SpatialEditSummary,
} from './doc-canvas-morph-engine';
import {
  type AgUiEvent,
  type AgUiReplay,
  compileA2UiSurfaceToLiveBlockSpec,
  createBlockedPolicyProbeEvent,
  createLaunchReadinessAgUiStream,
  DEFAULT_LAUNCH_QUOTE_STATE,
  EMPTY_AG_UI_REPLAY,
  type JsonPatchOperation,
  type LaunchQuoteState,
  reduceAgUiEvent,
} from './doc-canvas-morph-protocol';
import { DocCanvasMorphSurfacePanel } from './doc-canvas-morph-surface';
import {
  DocCanvasMorphWireDrawer,
  type WireEntry,
} from './doc-canvas-morph-wire-drawer';

type MorphMode = 'board' | 'doc';

const PROMOTE_ITEM = 'spec-proration';
const STREAM_STEP_MS = 140;
const GLIDE_MS = 260;
const EASE_OUT = 'cubic-bezier(0.23, 1, 0.32, 1)';

const DEMO_USERS: Readonly<Record<string, UserProfile>> = {
  [MORPH_AGENT_ID]: { id: MORPH_AGENT_ID, name: 'AG-UI Surface' },
  you: { id: 'you', name: 'You' },
};

const TRACKED_COLORS = [
  '[&_[data-editor-authored-kind~=insert]]:[--suggestion-fg:var(--color-emerald-700)]!',
  '[&_[data-editor-authored-kind~=insert]]:[--suggestion-bg:color-mix(in_oklab,var(--color-emerald-500)_16%,transparent)]!',
  '[&_[data-editor-authored-kind~=insert]]:[--suggestion-hover:color-mix(in_oklab,var(--color-emerald-500)_24%,transparent)]!',
  '[&_[data-editor-authored-kind~=delete]]:[--suggestion-fg:var(--color-rose-700)]!',
  '[&_[data-editor-authored-kind~=delete]]:[--suggestion-bg:color-mix(in_oklab,var(--color-rose-500)_12%,transparent)]!',
  '[&_[data-editor-authored-kind~=delete]]:[--suggestion-hover:color-mix(in_oklab,var(--color-rose-500)_20%,transparent)]!',
  'dark:[&_[data-editor-authored-kind~=insert]]:[--suggestion-fg:var(--color-emerald-300)]!',
  'dark:[&_[data-editor-authored-kind~=delete]]:[--suggestion-fg:var(--color-rose-300)]!',
].join(' ');

const MORPH_KEYFRAMES = `
@keyframes morph-view-in { from { opacity: 0; transform: translateY(6px) scale(0.985); } }
@keyframes morph-panel-in { from { opacity: 0; transform: translateX(16px); } }
@keyframes morph-panel-up { from { opacity: 0; transform: translateY(16px); } }
@media (prefers-reduced-motion: reduce) {
  @keyframes morph-view-in { from { opacity: 0; } }
}
`;

const MORPH_BOARD_MESSAGES: BoardMessages = {
  aim: () => 'Aiming arrow',
  connecting: () => 'Connecting cards',
  free: ({ x, y }) => `Point ${x}, ${y}`,
  instructions:
    'Launch spec board. Drag a card into another lane, then fold it back into the doc.',
  label: 'Checkout v2 launch board',
  pick: () => 'Picking card',
  picking: () => 'Picking cards',
  removed: (count) => (count === 1 ? 'Card deleted' : `${count} cards deleted`),
  resize: ({ height, width }) => `${width} by ${height}`,
  resizing: () => 'Resizing',
  shape: (shape) => shape.text || shape.kind,
  shapes: (count) => `${count} cards selected`,
  starting: () => 'Starting arrow',
  tool: (tool) => `${tool} tool`,
  toolLock: (locked) => (locked ? 'Tool lock on' : 'Tool lock off'),
  zoom: (percent) => `Zoom ${percent}%`,
};

type MorphContextValue = Readonly<{
  canPromote: boolean;
  foldCount: number;
  mode: MorphMode;
  onFold: () => void;
  onPromote: () => void;
}>;

const MorphContext = React.createContext<MorphContextValue>({
  canPromote: false,
  foldCount: 0,
  mode: 'doc',
  onFold: () => {},
  onPromote: () => {},
});

const prefersReducedMotion = () =>
  typeof window !== 'undefined' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function FoldCount({ count }: { count: number }) {
  return count > 0 ? (
    <span className="rounded-full bg-amber-400/90 px-1.5 text-xs font-semibold text-amber-950 tabular-nums">
      {count}
    </span>
  ) : null;
}

const DOCK_TOOLS = [
  { icon: MousePointer2Icon, label: 'Select', value: 'select' },
  { icon: StickyNoteIcon, label: 'Note', value: 'note' },
  { icon: MoveUpRightIcon, label: 'Arrow', value: 'arrow' },
] as const;

function MorphBoardDock() {
  const { canPromote, foldCount, onFold, onPromote } =
    React.useContext(MorphContext);
  const tool = useBoardView((view) => view.tool);
  const { setTool } = useBoardActions();
  return (
    <Toolbar
      aria-label="Board tools"
      className="absolute bottom-3 left-1/2 z-20 flex max-w-[calc(100%-1.5rem)] -translate-x-1/2 items-center gap-1 rounded-full border bg-background/95 p-1 shadow-[0_1px_2px_rgba(0,0,0,0.06),0_8px_24px_rgba(0,0,0,0.1)] backdrop-blur-md"
    >
      {DOCK_TOOLS.map(({ icon: Icon, label, value }) => (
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
      <Button
        className="h-8 gap-1 rounded-full px-3 text-xs transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97]"
        disabled={!canPromote}
        size="sm"
        type="button"
        variant="outline"
        onClick={onPromote}
      >
        <ZapIcon className="size-3.5 text-amber-500" />
        Promote proration
      </Button>
      <Button
        className="h-8 gap-1.5 rounded-full px-3 text-xs transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97]"
        disabled={foldCount === 0}
        size="sm"
        type="button"
        onClick={onFold}
      >
        <ArrowDownToLineIcon className="size-3.5" />
        <span className="hidden sm:inline">Fold to Doc</span>
        <FoldCount count={foldCount} />
      </Button>
    </Toolbar>
  );
}

const MORPH_BOARD_DOCK = <MorphBoardDock />;

/** The board block: hidden in the doc view, the whole canvas in the board view. */
function MorphBoardElement(props: EditorElementProps<typeof BoardPlugin>) {
  const { mode } = React.useContext(MorphContext);

  if (mode === 'doc') {
    return (
      <EditorElement
        {...props}
        className="hidden"
        data-morph-board-hidden="true"
      >
        {props.children}
      </EditorElement>
    );
  }

  return (
    <BoardSurface
      {...props}
      attributes={{
        ...props.attributes,
        className: cn(
          '@container relative rounded-xl border bg-muted/30 bg-[radial-gradient(var(--border)_1px,transparent_1px)] bg-size-[16px_16px]',
          BOARD_COLORS
        ),
        'data-morph-board': 'true',
      }}
      height="100%"
      messages={MORPH_BOARD_MESSAGES}
      toolbar={MORPH_BOARD_DOCK}
    />
  );
}

const MorphBoardKit = [
  BoardPlugin.configure({ component: MorphBoardElement }),
  BoardNotePlugin.configure({ component: BoardNoteElement }),
  BoardTextPlugin.configure({ component: BoardTextElement }),
  BoardGeoPlugin.configure({ component: BoardGeoElement }),
  BoardArrowPlugin.configure({ component: BoardArrowElement }),
  BoardFramePlugin.configure({ component: BoardFrameElement }),
  BoardStrokePlugin.configure({ component: BoardStrokeElement }),
];

const MORPH_PLUGINS = [
  ...BasicBlocksKit,
  ...BasicMarksKit,
  ...SuggestionKit,
  ...LiveBlockKit,
  ...MorphBoardKit,
];

function ReviewBar() {
  const editor = useEditor();
  const { canUndo } = useEditorHistory({ editor });
  const pending = useEditorSelector((current) => countTrackedDiffs(current), {
    dependsOn: ['document', 'authored'],
  });

  if (pending === 0) return null;

  return (
    <div
      className="pointer-events-none sticky bottom-3 z-10 flex justify-center px-3 motion-safe:animate-[morph-panel-up_220ms_cubic-bezier(0.23,1,0.32,1)]"
      data-slot="morph-review-bar"
    >
      <div className="pointer-events-auto flex items-center gap-1 rounded-full border bg-background/95 p-1 pl-3 shadow-[0_1px_2px_rgba(0,0,0,0.06),0_8px_24px_rgba(0,0,0,0.12)] backdrop-blur-md">
        <span className="me-1 text-xs font-medium">
          Tracked diffs
          <span className="hidden text-muted-foreground sm:inline">
            {' '}
            from AG-UI Surface
          </span>
        </span>
        <Button
          className="h-7 gap-1 rounded-full px-2.5 text-xs"
          size="sm"
          type="button"
          onClick={() => acceptAllTrackedDiffs(editor)}
        >
          <CheckIcon className="size-3.5" />
          Accept all
        </Button>
        <Button
          className="h-7 gap-1 rounded-full px-2.5 text-xs"
          size="sm"
          type="button"
          variant="outline"
          onClick={() => rejectAllTrackedDiffs(editor)}
        >
          <XIcon className="size-3.5" />
          Reject all
        </Button>
        <Button
          aria-label="Undo"
          className="size-7 rounded-full p-0"
          disabled={!canUndo}
          size="sm"
          type="button"
          variant="ghost"
          onClick={() => editor.api.history.undo()}
        >
          <Undo2Icon className="size-3.5" />
        </Button>
      </div>
    </div>
  );
}

const sameSummary = (left: SpatialEditSummary, right: SpatialEditSummary) =>
  left.labels.join('|') === right.labels.join('|');

function DocCanvasMorphSession({ onStartOver }: { onStartOver: () => void }) {
  const editor = useCreateEditor({
    initialValue: createSeededDocCanvasMorphValue(),
    plugins: MORPH_PLUGINS,
    userId: 'you',
  });
  const [mode, setMode] = React.useState<MorphMode>('doc');
  const [baseline, setBaseline] = React.useState<BoardMorphBaseline>(() =>
    captureBaseline(editor)
  );
  const [foldedQuote, setFoldedQuote] = React.useState<LaunchQuoteState>(
    DEFAULT_LAUNCH_QUOTE_STATE
  );
  const [replay, setReplay] = React.useState<AgUiReplay>(EMPTY_AG_UI_REPLAY);
  const [wire, setWire] = React.useState<readonly WireEntry[]>([]);
  const [streamStarted, setStreamStarted] = React.useState(false);
  const replayRef = React.useRef(replay);
  const wireIdRef = React.useRef(0);
  const streamTokenRef = React.useRef(0);
  const glideTokenRef = React.useRef(0);

  React.useEffect(
    () => () => {
      streamTokenRef.current += 1;
      glideTokenRef.current += 1;
    },
    []
  );

  const emit = React.useCallback((event: AgUiEvent) => {
    const previous = replayRef.current;
    const next = reduceAgUiEvent(previous, event);
    const refusal =
      next.blocked.length > previous.blocked.length
        ? (next.blocked.at(-1)?.reason ?? null)
        : null;

    wireIdRef.current += 1;
    replayRef.current = next;
    setReplay(next);
    setWire((entries) => [
      ...entries.slice(-59),
      { event, id: wireIdRef.current, refusal },
    ]);
  }, []);

  const compiled = React.useMemo(
    () => compileA2UiSurfaceToLiveBlockSpec(replay.surface),
    [replay.surface]
  );
  const { quote } = replay.state;
  const docHasLiveBlock = useEditorSelector(
    editor,
    (current) => Boolean(current.read.nodes.byId(MORPH_LIVE_BLOCK_ID)),
    { dependsOn: 'structure' }
  );
  const summary = useEditorSelector(
    editor,
    (current) => detectSpatialEdits(current, baseline, quote, foldedQuote),
    { equalityFn: sameSummary }
  );
  const canPromote = useEditorSelector(
    editor,
    (current) => planPromotion(current, PROMOTE_ITEM) !== null
  );
  const embedPending = Boolean(
    compiled.spec && replay.finished && !docHasLiveBlock
  );
  const foldCount = summary.totalCount + (embedPending ? 1 : 0);

  const streamA2Ui = () => {
    streamTokenRef.current += 1;
    const token = streamTokenRef.current;
    const events = createLaunchReadinessAgUiStream({
      ...replayRef.current.state,
      quote,
    });

    replayRef.current = {
      ...replayRef.current,
      finished: false,
      surface: null,
    };
    setReplay(replayRef.current);
    setStreamStarted(true);

    const step = (index: number) => {
      if (streamTokenRef.current !== token || index >= events.length) return;
      emit(events[index]);
      window.setTimeout(() => step(index + 1), STREAM_STEP_MS);
    };

    step(0);
  };

  const onDelta = (delta: readonly JsonPatchOperation[]) => {
    emit({ delta, type: 'STATE_DELTA' });
  };

  const fold = React.useCallback(() => {
    glideTokenRef.current += 1;
    foldSpatialEditsIntoDoc(
      editor,
      baseline,
      summary,
      embedPending || summary.quoteDelta ? compiled.spec : null,
      quote
    );
    setBaseline(captureBaseline(editor));
    setFoldedQuote(quote);
    setMode('doc');
  }, [baseline, compiled.spec, editor, embedPending, quote, summary]);

  const morph = () => {
    if (countTrackedDiffs(editor) === 0) setBaseline(projectDocToBoard(editor));
    setMode('board');
  };

  const promote = React.useCallback(() => {
    const plan = planPromotion(editor, PROMOTE_ITEM);

    if (!plan) return;
    if (prefersReducedMotion()) {
      promoteItemToShipNow(editor, PROMOTE_ITEM);

      return;
    }

    glideTokenRef.current += 1;
    const token = glideTokenRef.current;
    let started = false;

    if (plan.frameHeight) {
      growShipFrame(editor, plan.frameHeight);
      started = true;
    }

    const startedAt = performance.now();
    const frame = (now: number) => {
      if (glideTokenRef.current !== token) return;

      const t = Math.min(1, (now - startedAt) / GLIDE_MS);
      const eased = 1 - (1 - t) ** 3;
      const moved = moveBoardShapeTo(
        editor,
        plan.shapeId,
        {
          x: plan.from.x + (plan.to.x - plan.from.x) * eased,
          y: plan.from.y + (plan.to.y - plan.from.y) * eased,
        },
        started ? 'merge' : 'newBatch'
      );

      started ||= moved;
      if (t < 1) requestAnimationFrame(frame);
    };

    requestAnimationFrame(frame);
  }, [editor]);

  const contextValue = React.useMemo<MorphContextValue>(
    () => ({ canPromote, foldCount, mode, onFold: fold, onPromote: promote }),
    [canPromote, foldCount, fold, mode, promote]
  );
  const showPanel = streamStarted && (mode === 'board' || !docHasLiveBlock);

  return (
    <MorphContext.Provider value={contextValue}>
      <EditorRoot editor={editor}>
        <style>{MORPH_KEYFRAMES}</style>
        <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b bg-background/95 px-3 backdrop-blur-xs sm:px-4">
          <span className="hidden min-w-0 items-center gap-1.5 truncate text-sm font-medium text-muted-foreground lg:inline-flex">
            <FileTextIcon className="size-4 shrink-0" />
            <span className="truncate">Checkout v2 Launch Spec</span>
          </span>
          <div className="flex min-w-0 items-center gap-1.5">
            <div
              aria-label="Surface"
              className="flex shrink-0 items-center gap-0.5 rounded-full bg-muted p-0.5"
              role="group"
            >
              {(
                [
                  { icon: FileTextIcon, label: 'Doc', value: 'doc' },
                  { icon: LayoutDashboardIcon, label: 'Board', value: 'board' },
                ] as const
              ).map(({ icon: Icon, label, value }) => (
                <Button
                  key={value}
                  aria-pressed={mode === value}
                  className={cn(
                    'h-6 gap-1 rounded-full px-2.5 text-xs',
                    mode === value
                      ? 'bg-background text-foreground shadow-xs hover:bg-background'
                      : 'text-muted-foreground hover:bg-transparent hover:text-foreground'
                  )}
                  size="sm"
                  type="button"
                  variant="ghost"
                  onClick={() => (value === 'board' ? morph() : setMode('doc'))}
                >
                  <Icon className="size-3.5" />
                  {label}
                </Button>
              ))}
            </div>
            {mode === 'doc' ? (
              <Button
                className="h-7 gap-1.5 rounded-full px-3 text-xs transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97]"
                size="sm"
                type="button"
                onClick={morph}
              >
                <LayoutDashboardIcon className="size-3.5" />
                <span className="hidden sm:inline">Morph to Board</span>
              </Button>
            ) : (
              <Button
                className={cn(
                  'h-7 gap-1.5 rounded-full px-3 text-xs transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97]',
                  foldCount > 0 &&
                    'bg-emerald-600 text-white hover:bg-emerald-600/90'
                )}
                disabled={foldCount === 0}
                size="sm"
                type="button"
                onClick={fold}
              >
                <ArrowDownToLineIcon className="size-3.5" />
                <span className="hidden sm:inline">Fold to Doc</span>
                <FoldCount count={foldCount} />
              </Button>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Button
              className="h-7 gap-1.5 rounded-full px-2.5 text-xs"
              size="sm"
              type="button"
              variant="outline"
              onClick={streamA2Ui}
            >
              <PlateAiIcon className="size-3.5" />
              <span className="hidden sm:inline">Stream A2UI</span>
            </Button>
            <DocCanvasMorphWireDrawer
              entries={wire}
              onPolicyCheck={() => emit(createBlockedPolicyProbeEvent())}
            />
            <Button
              aria-label="Start over"
              className="size-7 rounded-full p-0 text-muted-foreground"
              size="sm"
              type="button"
              variant="ghost"
              onClick={onStartOver}
            >
              <RotateCcwIcon className="size-3.5" />
            </Button>
          </div>
        </header>
        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          <EditorFrame
            key={mode}
            className="min-h-0 flex-1"
            style={{ animation: `morph-view-in 240ms ${EASE_OUT}` }}
          >
            <EditorContainer
              className={cn(
                'h-full bg-background',
                mode === 'doc'
                  ? 'overflow-y-auto overscroll-contain'
                  : 'overflow-hidden'
              )}
            >
              <Editor
                aria-label="Checkout v2 Launch Spec"
                className={cn(
                  TRACKED_COLORS,
                  mode === 'doc'
                    ? 'mx-auto max-w-3xl px-5 pt-6 pb-20 text-base sm:px-10 sm:pt-8 [&_h1]:text-2xl sm:[&_h1]:text-3xl [&_h2]:mt-6 [&_h2]:text-lg'
                    : 'h-full p-2 sm:p-3 [&_[data-editor-node=element]:not([data-morph-board],[data-morph-board]_*)]:hidden'
                )}
                variant="none"
              />
              {mode === 'doc' && <ReviewBar />}
            </EditorContainer>
          </EditorFrame>
          {showPanel && (
            <DocCanvasMorphSurfacePanel
              blocked={compiled.blockedComponents}
              live={replay.finished}
              spec={compiled.spec}
              state={replay.state}
              onDelta={onDelta}
            />
          )}
        </div>
      </EditorRoot>
    </MorphContext.Provider>
  );
}

/** Doc-to-board morph over one Plate document, with an AG-UI streamed A2UI quote surface. */
export function DocCanvasMorphWorkbench() {
  const [session, setSession] = React.useState(0);

  return (
    <div
      className="flex h-full min-h-0 flex-col overflow-hidden bg-background"
      data-slot="doc-canvas-morph"
    >
      <UserDirectoryProvider initialUsers={DEMO_USERS}>
        <DocCanvasMorphSession
          key={session}
          onStartOver={() => setSession((current) => current + 1)}
        />
      </UserDirectoryProvider>
    </div>
  );
}
