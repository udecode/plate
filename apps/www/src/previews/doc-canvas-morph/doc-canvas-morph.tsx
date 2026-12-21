'use client';

import { cn } from 'cn';
import {
  ArrowDownToLineIcon,
  CheckIcon,
  FileTextIcon,
  LayoutDashboardIcon,
  MousePointer2Icon,
  MoveUpRightIcon,
  RadioTowerIcon,
  RotateCcwIcon,
  ScanIcon,
  StickyNoteIcon,
  Undo2Icon,
  XIcon,
  ZapIcon,
} from 'lucide-react';
import {
  BoardNotePlugin,
  BoardPlugin,
  BoardSurface,
  useBoardActions,
  useBoardView,
} from 'platejs/board/react';
import {
  EditorElement,
  type EditorElementProps,
  EditorRoot,
  ParagraphPlugin,
  useCreateEditor,
  useEditor,
  useEditorHistory,
  useEditorSelector,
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
  boardMessages,
  BoardNoteElement,
  BoardShapeKit,
} from '@/registry/components/editor/board';
import { BOARD_COLORS } from '@/registry/components/editor/board-styles';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import {
  LiveBlockKit,
  LiveBlockSurface,
} from '@/registry/components/editor/live-block';
import { liveBlockDocStateSet } from '@/registry/components/editor/live-block-schema';
import { ParagraphElement } from '@/registry/components/editor/paragraph';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { SuggestionKit } from '@/registry/components/editor/suggestion';
import { Toolbar, ToolbarButton } from '@/registry/components/editor/toolbar';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';
import { observeResize } from '@/registry/lib/resize-observer';

import * as eng from './doc-canvas-morph-engine';

type MorphMode = 'board' | 'doc';
type AgState = {
  replay: eng.AgUiReplay;
  seq: number;
  started: boolean;
  wire: Array<{ event: eng.AgUiEvent; id: number; refusal: string | null }>;
};

const DEMO_USERS = {
  [eng.MORPH_AGENT_ID]: { id: eng.MORPH_AGENT_ID, name: 'AG-UI Surface' },
  you: { id: 'you', name: 'You' },
};
const WIRE_TONES: Record<eng.AgUiEvent['type'], string> = {
  CUSTOM: 'bg-violet-500/10 text-violet-700 dark:text-violet-300',
  STATE_DELTA: 'bg-amber-500/10 text-amber-700 dark:text-amber-300',
  STATE_SNAPSHOT: 'bg-sky-500/10 text-sky-700 dark:text-sky-300',
};
const MORPH_CSS = `
[data-slot=doc-canvas-morph] h2{margin:1rem 0 .35rem;font-size:.875rem;font-weight:600;letter-spacing:-.01em}
[data-slot=doc-canvas-morph] [data-editor-authored-kind~=insert]{--suggestion-fg:var(--color-emerald-700)!important;--suggestion-bg:color-mix(in oklab,var(--color-emerald-500) 16%,transparent)!important}
[data-slot=doc-canvas-morph] [data-editor-authored-kind~=delete]{--suggestion-fg:var(--color-rose-700)!important;--suggestion-bg:color-mix(in oklab,var(--color-rose-500) 12%,transparent)!important}
.dark [data-slot=doc-canvas-morph] [data-editor-authored-kind~=insert]{--suggestion-fg:var(--color-emerald-300)!important}
.dark [data-slot=doc-canvas-morph] [data-editor-authored-kind~=delete]{--suggestion-fg:var(--color-rose-300)!important}
[data-slot=doc-canvas-morph] [data-slot=live-block][data-state=pending]{pointer-events:auto!important;cursor:not-allowed;opacity:1!important}
[data-slot=doc-canvas-morph] [data-slot=live-block][data-state=pending] *{pointer-events:none!important}
[data-morph-board] [data-board-shape^="frame-"]{border-radius:0.75rem;border:1px solid var(--border);background:color-mix(in oklab,var(--background) 75%,transparent)}
[data-morph-board][data-proration-shipped=true] [data-board-shape="arrow-spec-failover-spec-proration"]{display:none}
[data-morph-board][data-empty-frames~=frame-ship] [data-board-shape=frame-ship]::after,[data-morph-board][data-empty-frames~=frame-harden] [data-board-shape=frame-harden]::after,[data-morph-board][data-empty-frames~=frame-next] [data-board-shape=frame-next]::after{content:"Drop cards here";position:absolute;inset:1rem;display:flex;align-items:center;justify-content:center;border:1px dashed var(--border);border-radius:0.5rem;font-size:0.75rem;color:var(--muted-foreground);pointer-events:none}
[data-morph-board] [data-morph-moved=true] [data-board-note-paper]{box-shadow:inset 3px 0 0 var(--color-emerald-600),0 0 0 1px color-mix(in oklab,var(--color-emerald-600) 45%,transparent),0 4px 6px -1px rgb(0 0 0 / .1)}
`;
const BOARD_TOOLS = [
  [MousePointer2Icon, 'Select', 'select'],
  [StickyNoteIcon, 'Note', 'note'],
  [MoveUpRightIcon, 'Arrow', 'arrow'],
] as const;
const MorphContext = React.createContext<{
  mode: MorphMode;
  snap: eng.MorphSnapshot;
} | null>(null);
const useMorphCtx = () => {
  const ctx = React.useContext(MorphContext);
  if (!ctx) throw new Error('MorphContext missing');
  return ctx;
};
const Pill = ({ className, ...props }: React.ComponentProps<typeof Button>) => (
  <Button
    className={cn('h-7 gap-1.5 rounded-full px-2.5 text-xs', className)}
    size="sm"
    type="button"
    {...props}
  />
);
const appendWire = (cur: AgState, event: eng.AgUiEvent): AgState => {
  const replay = eng.reduceAgUiEvent(cur.replay, event);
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
};

function MorphBoardDock() {
  const editor = useEditor();
  const { snap } = useMorphCtx();
  const tool = useBoardView((v) => v.tool);
  const { fit, setTool } = useBoardActions();
  React.useEffect(() => {
    const board = document.querySelector<HTMLElement>('[data-morph-board]');
    if (!board) return undefined;
    let raf = 0;
    const go = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => fit());
    };
    const stop = observeResize(board, go);
    go();
    return () => {
      stop();
      cancelAnimationFrame(raf);
    };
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
        className="h-8 px-3"
        disabled={!snap.canPromote}
        variant={snap.canPromote ? 'default' : 'outline'}
        onClick={() => eng.promoteItemToShipNow(editor, 'spec-proration')}
      >
        <ZapIcon className="size-3.5 text-amber-400" />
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

function MorphBoardNoteElement(
  props: EditorElementProps<typeof BoardNotePlugin>
) {
  const { snap } = useMorphCtx();
  const id =
    typeof props.element.shapeId === 'string' ? props.element.shapeId : '';
  const lane = snap.laneByShapeId[id];
  const fill = lane ? eng.LANE_META[lane].fill : props.element.fill;
  const meta = id.startsWith('card-') ? eng.seedMetaOf(id.slice(5)) : undefined;
  const moved =
    id && snap.summary.moves.some((m) => eng.shapeIdForItem(m.itemId) === id);
  return (
    <BoardNoteElement
      {...props}
      attributes={{
        ...props.attributes,
        'data-morph-moved': moved ? 'true' : undefined,
      }}
      element={
        fill === props.element.fill ? props.element : { ...props.element, fill }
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

function MorphBoardElement(props: EditorElementProps<typeof BoardPlugin>) {
  const { mode, snap } = useMorphCtx();
  return mode === 'doc' ? (
    <EditorElement {...props} className="hidden" data-morph-board-hidden="true">
      {props.children}
    </EditorElement>
  ) : (
    <BoardSurface
      {...props}
      attributes={{
        ...props.attributes,
        className: cn(
          '@container relative rounded-xl border bg-muted/30 bg-[radial-gradient(var(--border)_1px,transparent_1px)] bg-size-[16px_16px]',
          BOARD_COLORS
        ),
        'data-empty-frames': snap.emptyFrames || undefined,
        'data-morph-board': 'true',
        'data-proration-shipped': snap.canPromote ? undefined : 'true',
      }}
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

function MorphParagraphElement(
  props: EditorElementProps<typeof ParagraphPlugin>
) {
  const { snap } = useMorphCtx();
  const id = typeof props.element.id === 'string' ? props.element.id : null;
  if (id === 'spec-intro') {
    return (
      <EditorElement
        {...props}
        as="p"
        className="mt-1.5 mb-2.5 rounded-xl border bg-muted/35 px-4 py-2 text-sm leading-relaxed text-muted-foreground"
      >
        {props.children}
      </EditorElement>
    );
  }
  const specItem = id ? snap.specItems.find((x) => x.id === id) : undefined;
  if (!specItem) return <ParagraphElement {...props} />;
  const meta = eng.LANE_META[specItem.laneId];
  const itemMeta = eng.seedMetaOf(id, specItem.title);
  return (
    <EditorElement
      {...props}
      as="div"
      className="my-1.5 scroll-mb-2 rounded-xl border bg-card px-3.5 py-2 shadow-2xs"
    >
      <div
        className="mb-1 flex flex-wrap items-center gap-1.5"
        contentEditable={false}
      >
        <span
          className={cn(
            'inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium',
            meta.badge
          )}
        >
          <span
            aria-hidden="true"
            className={cn('size-1.5 rounded-full', meta.dot)}
          />
          {meta.label}
        </span>
        {id && snap.pendingItemIds.includes(id) && (
          <span className="rounded-full border bg-muted/40 px-2 py-0.5 text-[11px] text-muted-foreground">
            Board
          </span>
        )}
        {itemMeta && (
          <span className="ms-auto font-mono text-xs text-muted-foreground tabular-nums">
            {itemMeta.owner} · {itemMeta.target}
          </span>
        )}
      </div>
      <div className="text-sm leading-relaxed">{props.children}</div>
    </EditorElement>
  );
}

const MORPH_PLUGINS = [
  ...BasicBlocksKit,
  ParagraphPlugin.configure({ component: MorphParagraphElement }),
  ...BasicMarksKit,
  ...SuggestionKit,
  ...LiveBlockKit,
  BoardPlugin.configure({ component: MorphBoardElement }),
  ...BoardShapeKit,
  BoardNotePlugin.configure({ component: MorphBoardNoteElement }),
];

function DocCanvasMorphSession({ onStartOver }: { onStartOver: () => void }) {
  const [initialValue] = React.useState(eng.createSeededDocCanvasMorphValue);
  const editor = useCreateEditor({
    initialValue,
    plugins: MORPH_PLUGINS,
    userId: 'you',
  });
  const { canUndo } = useEditorHistory({ editor });
  const [mode, setMode] = React.useState<MorphMode>('doc');
  const [baseline, setBaseline] = React.useState(() =>
    eng.captureBaseline(editor)
  );
  const [ag, setAg] = React.useState<AgState>({
    replay: eng.EMPTY_AG_UI_REPLAY,
    seq: 0,
    started: false,
    wire: [],
  });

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
      if (eng.quoteDeltaBetween(prevQuote, next).length > 0) {
        setAg((cur) => {
          const delta = eng.quoteDeltaBetween(cur.replay.state.quote, next);
          return delta.length > 0
            ? appendWire(cur, { delta, type: 'STATE_DELTA' })
            : cur;
        });
      }
      prevQuote = next;
    });
  }, [editor]);

  const snap = useEditorSelector(
    editor,
    (c) => eng.readMorphSnapshot(c, baseline, ag.replay.state.quote),
    {
      dependsOn: [
        'document',
        'authored',
        { id: eng.MORPH_LIVE_BLOCK_ID, recordSet: liveBlockDocStateSet.name },
      ],
      equalityFn: (a, b) => JSON.stringify(a) === JSON.stringify(b),
    }
  );
  const foldCount =
    snap.summary.totalCount + (ag.replay.spec && !snap.docHasLiveBlock ? 1 : 0);
  const surfacePanelOpen =
    ag.started && (mode === 'board' || !snap.docHasLiveBlock);

  const streamA2Ui = () =>
    setAg((cur) =>
      eng
        .createLaunchReadinessAgUiStream({ quote: cur.replay.state.quote })
        .reduce(appendWire, {
          ...cur,
          replay: {
            ...eng.EMPTY_AG_UI_REPLAY,
            blocked: cur.replay.blocked,
            state: cur.replay.state,
          },
          started: true,
        })
    );
  const fold = () => {
    const q = ag.replay.state.quote;
    const live = eng.detectSpatialEdits(
      editor,
      baseline,
      q,
      eng.readDocQuote(editor)
    );
    const spec =
      (ag.replay.spec && !snap.docHasLiveBlock) || live.quoteDelta
        ? ag.replay.spec
        : null;
    eng.foldSpatialEditsIntoDoc(editor, baseline, live, spec, q);
    setBaseline(eng.captureBaseline(editor));
    setMode('doc');
    requestAnimationFrame(() =>
      document
        .querySelector(
          '[data-slot="doc-canvas-morph"] [data-editor-authored-kind]'
        )
        ?.scrollIntoView({ behavior: 'instant', block: 'end' })
    );
  };
  const morph = () => {
    if (
      snap.pendingCount === 0 &&
      snap.summary.totalCount === (snap.summary.quoteDelta ? 1 : 0)
    ) {
      setBaseline(eng.projectDocToBoard(editor));
    }
    setMode('board');
  };

  const ctx = React.useMemo(() => ({ mode, snap }), [mode, snap]);
  const reviewSrc =
    snap.pendingItemIds.length > 0
      ? snap.hasAgUiPending
        ? 'Board + AG-UI'
        : 'Board'
      : 'AG-UI Surface';
  const [ActionIcon, actionLabel, actionVariant, onAction, actionCls] =
    mode === 'doc'
      ? ([
          LayoutDashboardIcon,
          'Morph to Board',
          snap.pendingCount > 0 ? 'outline' : 'default',
          morph,
          '',
        ] as const)
      : foldCount > 0
        ? ([
            ArrowDownToLineIcon,
            'Fold to Doc',
            'default',
            fold,
            'bg-emerald-600 text-white hover:bg-emerald-600/90',
          ] as const)
        : ([
            FileTextIcon,
            'Back to Doc',
            'outline',
            () => setMode('doc'),
            '',
          ] as const);

  return (
    <MorphContext.Provider value={ctx}>
      <EditorRoot editor={editor}>
        <style>{MORPH_CSS}</style>
        <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b bg-background/95 px-3 sm:grid sm:grid-cols-[1fr_auto_1fr] sm:px-4">
          <button
            aria-label={
              mode === 'board' ? 'Return to Doc' : 'Checkout v2 Launch Spec'
            }
            className={cn(
              'hidden min-w-0 items-center gap-1.5 truncate text-sm font-medium text-muted-foreground sm:inline-flex',
              mode === 'board' && 'hover:text-foreground'
            )}
            disabled={mode === 'doc'}
            type="button"
            onClick={() => setMode('doc')}
          >
            <FileTextIcon className="size-4 shrink-0" />
            <span className="truncate">Checkout v2 Launch Spec</span>
          </button>
          <Pill
            className={cn(
              'min-w-[144px] justify-center justify-self-center px-3',
              actionCls
            )}
            variant={actionVariant}
            onClick={onAction}
          >
            <ActionIcon className="size-3.5" />
            {actionLabel}
            {mode === 'board' && foldCount > 0 && (
              <span className="rounded-full bg-amber-400/95 px-1.5 font-semibold text-amber-950 tabular-nums">
                {foldCount}
              </span>
            )}
          </Pill>
          <div className="flex shrink-0 items-center justify-end gap-1">
            <Pill
              aria-pressed={surfacePanelOpen}
              className={cn(surfacePanelOpen && 'bg-accent')}
              variant="outline"
              onClick={streamA2Ui}
            >
              <PlateAiIcon className="size-3.5" />
              <span className="sm:hidden">A2UI</span>
              <span className="hidden sm:inline">Stream A2UI</span>
            </Pill>
            <Popover>
              <PopoverTrigger asChild>
                <Pill
                  aria-label={`AG-UI stream, ${ag.wire.length} events`}
                  variant="outline"
                >
                  <RadioTowerIcon className="size-3.5" />
                  <span className="hidden sm:inline">AG-UI</span>
                  <span className="rounded-full bg-muted px-1.5 tabular-nums">
                    {ag.wire.length}
                  </span>
                </Pill>
              </PopoverTrigger>
              <PopoverContent
                align="end"
                className="w-[min(22rem,calc(100vw-1.5rem))] p-0"
              >
                <div className="flex items-center justify-between border-b px-3 py-2 text-xs text-muted-foreground">
                  <div>
                    <div className="text-sm font-semibold text-foreground">
                      AG-UI 1.0 wire
                    </div>
                    {eng.AGENT_WIRE_POLICY.name} · /quote/
                  </div>
                  <Pill
                    variant="outline"
                    onClick={() =>
                      setAg((cur) =>
                        appendWire(cur, eng.createBlockedPolicyProbeEvent())
                      )
                    }
                  >
                    Policy check
                  </Pill>
                </div>
                <ol
                  ref={(el) => {
                    if (el) el.scrollTop = el.scrollHeight;
                  }}
                  className="max-h-[min(70vh,42rem)] overflow-y-auto py-1.5"
                >
                  {ag.wire.length === 0 ? (
                    <li className="px-3 py-5 text-center text-xs text-muted-foreground">
                      Stream A2UI to inspect live events.
                    </li>
                  ) : (
                    ag.wire.map(({ event, id, refusal }) => {
                      const [label, detail] = eng.describeAgUiEvent(event);
                      return (
                        <li
                          key={id}
                          className="space-y-1 px-3 py-1.5 font-mono text-xs"
                        >
                          <span
                            className={cn(
                              'inline-block rounded-full px-2 py-0.5 font-medium',
                              refusal
                                ? 'bg-rose-500/10 text-rose-700 dark:text-rose-300'
                                : WIRE_TONES[event.type]
                            )}
                          >
                            {refusal ? 'Policy guard · Blocked' : label}
                          </span>
                          <div className="break-words whitespace-pre-wrap text-muted-foreground">
                            {detail}
                            {refusal && (
                              <div className="text-rose-700 dark:text-rose-300">
                                {refusal}
                              </div>
                            )}
                          </div>
                        </li>
                      );
                    })
                  )}
                </ol>
              </PopoverContent>
            </Popover>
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
          <EditorFrame className="flex min-h-0 flex-1 flex-col">
            <EditorContainer
              className={cn(
                'min-h-0 flex-1 bg-background',
                mode === 'doc' ? 'overflow-y-auto' : 'overflow-hidden'
              )}
            >
              <Editor
                aria-label="Checkout v2 Launch Spec"
                className={
                  mode === 'doc'
                    ? 'mx-auto max-w-3xl px-5 pt-4 pb-20 text-base sm:px-10 [&_h1]:text-2xl [&_h1]:tracking-tight sm:[&_h1]:text-3xl'
                    : 'h-full p-2 sm:p-3 [&_[data-editor-node=element]:not([data-morph-board],[data-morph-board]_*)]:hidden'
                }
                variant="none"
              />
            </EditorContainer>
            {mode === 'doc' && snap.pendingCount > 0 && (
              <div
                className="flex shrink-0 flex-wrap items-center justify-center gap-1.5 border-t bg-background/95 px-3 py-2"
                data-slot="morph-review-bar"
              >
                <span className="me-1 text-xs font-medium">
                  Tracked diffs
                  <span className="hidden text-muted-foreground sm:inline">
                    {' '}
                    · {reviewSrc}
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
            )}
          </EditorFrame>
          {surfacePanelOpen && ag.replay.spec && (
            <aside
              aria-label="A2UI surface"
              className="flex max-h-[46%] shrink-0 flex-col border-t bg-background md:max-h-none md:w-76 md:border-t-0 md:border-l"
              data-slot="morph-surface-panel"
            >
              <div className="flex h-10 shrink-0 items-center justify-between border-b px-3 text-sm font-semibold">
                <span className="truncate">
                  {ag.replay.spec.title ?? 'Launch quote'}
                </span>
                <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-300">
                  A2UI v1.0 · Live
                </span>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto p-3">
                <LiveBlockSurface
                  onPatches={(delta) =>
                    setAg((c) => appendWire(c, { delta, type: 'STATE_DELTA' }))
                  }
                  spec={ag.replay.spec}
                  state={ag.replay.state}
                />
              </div>
            </aside>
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
