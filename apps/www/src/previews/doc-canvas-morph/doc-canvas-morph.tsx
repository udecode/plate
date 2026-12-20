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
  BoardPlugin,
  BoardSurface,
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
  boardMessages,
  BoardShapeKit,
} from '@/registry/components/editor/board';
import { BOARD_COLORS } from '@/registry/components/editor/board-styles';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { LiveBlockKit } from '@/registry/components/editor/live-block';
import { liveBlockDocStateSet } from '@/registry/components/editor/live-block-schema';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { SuggestionKit } from '@/registry/components/editor/suggestion';
import { Toolbar, ToolbarButton } from '@/registry/components/editor/toolbar';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';

import * as eng from './doc-canvas-morph-engine';
import * as proto from './doc-canvas-morph-protocol';
import { DocCanvasMorphSurfacePanel } from './doc-canvas-morph-surface';
import {
  DocCanvasMorphWireDrawer,
  type WireEntry,
} from './doc-canvas-morph-wire-drawer';

type MorphMode = 'board' | 'doc';
const PROMOTE_ITEM = 'spec-proration';
const QUOTE_KEYS = ['tier', 'seats', 'annual'] as const;
const PRESS =
  'transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97]';
const FLOAT_BAR =
  'flex items-center gap-1 rounded-full border bg-background/95 p-1 backdrop-blur-md';
const DEMO_USERS = {
  [eng.MORPH_AGENT_ID]: { id: eng.MORPH_AGENT_ID, name: 'AG-UI Surface' },
  you: { id: 'you', name: 'You' },
};
const TRACKED_COLORS =
  '[&_[data-editor-authored-kind~=insert]]:[--suggestion-fg:var(--color-emerald-700)]! [&_[data-editor-authored-kind~=insert]]:[--suggestion-bg:color-mix(in_oklab,var(--color-emerald-500)_16%,transparent)]! [&_[data-editor-authored-kind~=insert]]:[--suggestion-hover:color-mix(in_oklab,var(--color-emerald-500)_24%,transparent)]! [&_[data-editor-authored-kind~=delete]]:[--suggestion-fg:var(--color-rose-700)]! [&_[data-editor-authored-kind~=delete]]:[--suggestion-bg:color-mix(in_oklab,var(--color-rose-500)_12%,transparent)]! [&_[data-editor-authored-kind~=delete]]:[--suggestion-hover:color-mix(in_oklab,var(--color-rose-500)_20%,transparent)]! dark:[&_[data-editor-authored-kind~=insert]]:[--suggestion-fg:var(--color-emerald-300)]! dark:[&_[data-editor-authored-kind~=delete]]:[--suggestion-fg:var(--color-rose-300)]!';
const MORPH_KEYFRAMES =
  '@keyframes morph-panel-in{from{opacity:0;transform:translateX(16px)}}@keyframes morph-panel-up{from{opacity:0;transform:translateY(16px)}}';
const BOARD_MSGS = {
  ...boardMessages,
  instructions:
    'Launch spec board. Drag a card into another lane, then fold it back into the doc.',
  label: 'Checkout v2 launch board',
};
const BOARD_CLS = cn(
  '@container relative rounded-xl border bg-muted/30 bg-[radial-gradient(var(--border)_1px,transparent_1px)] bg-size-[16px_16px]',
  BOARD_COLORS
);
const DOCK_TOOLS = [
  [MousePointer2Icon, 'Select', 'select'],
  [StickyNoteIcon, 'Note', 'note'],
  [MoveUpRightIcon, 'Arrow', 'arrow'],
] as const;
const MODES = [
  [FileTextIcon, 'Doc', 'doc'],
  [LayoutDashboardIcon, 'Board', 'board'],
] as const;
const DOC_CLS =
  'mx-auto max-w-3xl px-5 pt-6 pb-20 text-base sm:px-10 sm:pt-8 [&_h1]:text-2xl sm:[&_h1]:text-3xl [&_h2]:mt-6 [&_h2]:text-lg';
const BOARD_EDITOR_CLS =
  'h-full p-2 sm:p-3 [&_[data-editor-node=element]:not([data-morph-board],[data-morph-board]_*)]:hidden';

const MorphContext = React.createContext<{
  canPromote: boolean;
  foldCount: number;
  mode: MorphMode;
  onFold: () => void;
  onPromote: () => void;
}>({
  canPromote: false,
  foldCount: 0,
  mode: 'doc',
  onFold: () => {},
  onPromote: () => {},
});

const Pill = ({ className, ...props }: React.ComponentProps<typeof Button>) => (
  <Button
    className={cn('h-7 gap-1.5 rounded-full px-2.5 text-xs', className)}
    size="sm"
    type="button"
    {...props}
  />
);

const FoldBtn = ({
  className,
  count,
  onClick,
}: {
  className?: string;
  count: number;
  onClick: () => void;
}) => (
  <Pill
    className={cn('px-3', PRESS, className)}
    disabled={count === 0}
    onClick={onClick}
  >
    <ArrowDownToLineIcon className="size-3.5" />
    <span className="hidden sm:inline">Fold to Doc</span>
    {count > 0 && (
      <span className="rounded-full bg-amber-400/90 px-1.5 text-xs font-semibold text-amber-950 tabular-nums">
        {count}
      </span>
    )}
  </Pill>
);

function MorphBoardDock() {
  const { canPromote, foldCount, onFold, onPromote } =
    React.useContext(MorphContext);
  const tool = useBoardView((v) => v.tool);
  const { setTool } = useBoardActions();
  return (
    <Toolbar
      aria-label="Board tools"
      className={cn(
        FLOAT_BAR,
        'absolute bottom-3 left-1/2 z-20 max-w-[calc(100%-1.5rem)] -translate-x-1/2 shadow-[0_1px_2px_rgba(0,0,0,0.06),0_8px_24px_rgba(0,0,0,0.1)]'
      )}
    >
      {DOCK_TOOLS.map(([Icon, label, value]) => (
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
        className={cn('h-8 gap-1 px-3', PRESS)}
        disabled={!canPromote}
        variant="outline"
        onClick={onPromote}
      >
        <ZapIcon className="size-3.5 text-amber-500" />
        Promote proration
      </Pill>
      <FoldBtn className="h-8" count={foldCount} onClick={onFold} />
    </Toolbar>
  );
}

const MORPH_BOARD_DOCK = <MorphBoardDock />;

function MorphBoardElement(props: EditorElementProps<typeof BoardPlugin>) {
  const { mode } = React.useContext(MorphContext);
  return mode === 'doc' ? (
    <EditorElement {...props} className="hidden" data-morph-board-hidden="true">
      {props.children}
    </EditorElement>
  ) : (
    <BoardSurface
      {...props}
      attributes={{
        ...props.attributes,
        className: BOARD_CLS,
        'data-morph-board': 'true',
      }}
      height="100%"
      messages={BOARD_MSGS}
      toolbar={MORPH_BOARD_DOCK}
    />
  );
}

const MORPH_PLUGINS = [
  ...BasicBlocksKit,
  ...BasicMarksKit,
  ...SuggestionKit,
  ...LiveBlockKit,
  BoardPlugin.configure({ component: MorphBoardElement }),
  ...BoardShapeKit,
];

function ReviewBar() {
  const editor = useEditor();
  const { canUndo } = useEditorHistory({ editor });
  const pending = useEditorSelector((c) => eng.countTrackedDiffs(c), {
    dependsOn: ['document', 'authored'],
  });
  if (pending === 0) return null;
  return (
    <div
      className="pointer-events-none sticky bottom-3 z-10 flex justify-center px-3 motion-safe:animate-[morph-panel-up_220ms_cubic-bezier(0.23,1,0.32,1)]"
      data-slot="morph-review-bar"
    >
      <div
        className={cn(
          FLOAT_BAR,
          'pointer-events-auto pl-3 shadow-[0_1px_2px_rgba(0,0,0,0.06),0_8px_24px_rgba(0,0,0,0.12)]'
        )}
      >
        <span className="me-1 text-xs font-medium">
          Tracked diffs
          <span className="hidden text-muted-foreground sm:inline">
            {' '}
            from AG-UI Surface
          </span>
        </span>
        <Pill onClick={() => eng.acceptAllTrackedDiffs(editor)}>
          <CheckIcon className="size-3.5" />
          Accept all
        </Pill>
        <Pill
          variant="outline"
          onClick={() => eng.rejectAllTrackedDiffs(editor)}
        >
          <XIcon className="size-3.5" />
          Reject all
        </Pill>
        <Pill
          aria-label="Undo"
          className="size-7 px-0"
          disabled={!canUndo}
          variant="ghost"
          onClick={() => editor.api.history.undo()}
        >
          <Undo2Icon className="size-3.5" />
        </Pill>
      </div>
    </div>
  );
}

const sameQuote = (a: proto.LaunchQuoteState, b: proto.LaunchQuoteState) =>
  QUOTE_KEYS.every((k) => a[k] === b[k]);
const sameSummary = (a: eng.SpatialEditSummary, b: eng.SpatialEditSummary) =>
  JSON.stringify([a.moves, a.textEdits, a.addedNotes, a.quoteDelta?.after]) ===
  JSON.stringify([b.moves, b.textEdits, b.addedNotes, b.quoteDelta?.after]);

function DocCanvasMorphSession({ onStartOver }: { onStartOver: () => void }) {
  const [initialValue] = React.useState(eng.createSeededDocCanvasMorphValue);
  const editor = useCreateEditor({
    initialValue,
    plugins: MORPH_PLUGINS,
    userId: 'you',
  });
  const [mode, setMode] = React.useState<MorphMode>('doc');
  const [baseline, setBaseline] = React.useState(() =>
    eng.captureBaseline(editor)
  );
  const [ag, setAg] = React.useState<{
    replay: proto.AgUiReplay;
    seq: number;
    started: boolean;
    wire: readonly WireEntry[];
  }>({
    replay: proto.EMPTY_AG_UI_REPLAY,
    seq: 0,
    started: false,
    wire: [],
  });
  const quoteRef = React.useRef(ag.replay.state.quote);
  const timerRef = React.useRef<number | null>(null);
  React.useEffect(() => {
    quoteRef.current = ag.replay.state.quote;
  }, [ag.replay.state.quote]);
  React.useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    []
  );

  const emit = React.useCallback((event: proto.AgUiEvent) => {
    setAg((cur) => {
      const replay = proto.reduceAgUiEvent(cur.replay, event);
      const refusal =
        replay.blocked.length > cur.replay.blocked.length
          ? (replay.blocked.at(-1)?.reason ?? null)
          : null;
      const seq = cur.seq + 1;
      return {
        ...cur,
        replay,
        seq,
        wire: [...cur.wire.slice(-59), { event, id: seq, refusal }],
      };
    });
  }, []);

  React.useEffect(() => {
    let prevPending = eng.countTrackedDiffs(editor);
    let prevQuote = eng.readDocQuote(editor);
    return editor.subscribe(() => {
      const pending = eng.countTrackedDiffs(editor);
      if (prevPending > 0 && pending === 0) {
        setBaseline(eng.baselineFromDoc(editor));
      }
      prevPending = pending;
      const next = eng.readDocQuote(editor);
      const cur = quoteRef.current;
      if (!sameQuote(prevQuote, next) && !sameQuote(cur, next)) {
        const delta = QUOTE_KEYS.flatMap((k) =>
          cur[k] !== next[k]
            ? [{ op: 'replace' as const, path: `/quote/${k}`, value: next[k] }]
            : []
        );
        if (delta.length > 0) emit({ delta, type: 'STATE_DELTA' });
      }
      prevQuote = next;
    });
  }, [editor, emit]);

  const compiled = React.useMemo(
    () => proto.compileA2UiSurfaceToLiveBlockSpec(ag.replay.surface),
    [ag.replay.surface]
  );
  const docHasLiveBlock = useEditorSelector(
    editor,
    (c) => Boolean(c.read.nodes.byId(eng.MORPH_LIVE_BLOCK_ID)),
    { dependsOn: 'structure' }
  );
  const summary = useEditorSelector(
    editor,
    (c) =>
      eng.detectSpatialEdits(
        c,
        baseline,
        ag.replay.state.quote,
        eng.readDocQuote(c)
      ),
    {
      dependsOn: [
        'document',
        'authored',
        { id: eng.MORPH_LIVE_BLOCK_ID, recordSet: liveBlockDocStateSet.name },
      ],
      equalityFn: sameSummary,
    }
  );
  const canPromote = useEditorSelector(
    editor,
    (c) => eng.planPromotion(c, PROMOTE_ITEM) !== null,
    { dependsOn: 'document' }
  );
  const foldCount =
    summary.totalCount +
    (compiled.spec && ag.replay.finished && !docHasLiveBlock ? 1 : 0);

  const streamA2Ui = () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    const events = proto.createLaunchReadinessAgUiStream({
      quote: ag.replay.state.quote,
    });
    setAg((cur) => ({
      ...cur,
      replay: { ...cur.replay, finished: false, surface: null },
      started: true,
    }));
    const step = (i: number) => {
      if (i >= events.length) {
        timerRef.current = null;
        return;
      }
      emit(events[i]);
      timerRef.current = window.setTimeout(() => step(i + 1), 140);
    };
    step(0);
  };

  const onDelta = React.useCallback(
    (delta: readonly proto.JsonPatchOperation[]) =>
      emit({ delta, type: 'STATE_DELTA' }),
    [emit]
  );
  const fold = React.useCallback(() => {
    const q = ag.replay.state.quote;
    const live = eng.detectSpatialEdits(
      editor,
      baseline,
      q,
      eng.readDocQuote(editor)
    );
    const needEmbed = Boolean(
      compiled.spec &&
      ag.replay.finished &&
      !editor.read.nodes.byId(eng.MORPH_LIVE_BLOCK_ID)
    );
    eng.foldSpatialEditsIntoDoc(
      editor,
      baseline,
      live,
      needEmbed || live.quoteDelta ? compiled.spec : null,
      q
    );
    setBaseline(eng.captureBaseline(editor));
    setMode('doc');
  }, [
    ag.replay.finished,
    ag.replay.state.quote,
    baseline,
    compiled.spec,
    editor,
  ]);
  const morph = () => {
    const dirty =
      summary.moves.length > 0 ||
      summary.textEdits.length > 0 ||
      summary.addedNotes.length > 0;
    if (eng.countTrackedDiffs(editor) === 0 && !dirty) {
      setBaseline(eng.projectDocToBoard(editor));
    }
    setMode('board');
  };
  const promote = React.useCallback(() => {
    eng.promoteItemToShipNow(editor, PROMOTE_ITEM);
  }, [editor]);
  const ctx = React.useMemo(
    () => ({ canPromote, foldCount, mode, onFold: fold, onPromote: promote }),
    [canPromote, foldCount, fold, mode, promote]
  );

  return (
    <MorphContext.Provider value={ctx}>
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
              {MODES.map(([Icon, label, value]) => (
                <Pill
                  key={value}
                  aria-pressed={mode === value}
                  className={cn(
                    'h-6 gap-1',
                    mode === value
                      ? 'bg-background text-foreground shadow-xs hover:bg-background'
                      : 'text-muted-foreground hover:bg-transparent hover:text-foreground'
                  )}
                  variant="ghost"
                  onClick={() => (value === 'board' ? morph() : setMode('doc'))}
                >
                  <Icon className="size-3.5" />
                  {label}
                </Pill>
              ))}
            </div>
            {mode === 'doc' ? (
              <Pill className={cn('px-3', PRESS)} onClick={morph}>
                <LayoutDashboardIcon className="size-3.5" />
                <span className="hidden sm:inline">Morph to Board</span>
              </Pill>
            ) : (
              <FoldBtn
                className={cn(
                  foldCount > 0 &&
                    'bg-emerald-600 text-white hover:bg-emerald-600/90'
                )}
                count={foldCount}
                onClick={fold}
              />
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Pill variant="outline" onClick={streamA2Ui}>
              <PlateAiIcon className="size-3.5" />
              <span className="hidden sm:inline">Stream A2UI</span>
            </Pill>
            <DocCanvasMorphWireDrawer
              entries={ag.wire}
              onPolicyCheck={() => emit(proto.createBlockedPolicyProbeEvent())}
            />
            <Pill
              aria-label="Start over"
              className="size-7 px-0 text-muted-foreground"
              variant="ghost"
              onClick={onStartOver}
            >
              <RotateCcwIcon className="size-3.5" />
            </Pill>
          </div>
        </header>
        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          <EditorFrame className="min-h-0 flex-1">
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
                  mode === 'doc' ? DOC_CLS : BOARD_EDITOR_CLS
                )}
                variant="none"
              />
              {mode === 'doc' && <ReviewBar />}
            </EditorContainer>
          </EditorFrame>
          {ag.started && (mode === 'board' || !docHasLiveBlock) && (
            <DocCanvasMorphSurfacePanel
              blocked={compiled.blockedComponents}
              live={ag.replay.finished}
              spec={compiled.spec}
              state={ag.replay.state}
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
          onStartOver={() => setSession((c) => c + 1)}
        />
      </UserDirectoryProvider>
    </div>
  );
}
