'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  MousePointer2Icon,
  RotateCcwIcon,
  ScanIcon,
  StickyNoteIcon,
  Undo2Icon,
  XIcon,
} from 'lucide-react';
import { type EditorDocumentValue, NodeApi } from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import { BaseBoardPlugin, type BoardPlace } from 'platejs/board';
import {
  BoardPlugin,
  BoardSurface,
  useBoardActions,
  useBoardView,
} from 'platejs/board/react';
import {
  createEditor,
  type EditorElementProps,
  EditorRoot,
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
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { SuggestionKit } from '@/registry/components/editor/suggestion';
import { Toolbar, ToolbarButton } from '@/registry/components/editor/toolbar';
import {
  UserDirectoryProvider,
  type UserProfile,
} from '@/registry/components/editor/user-directory';

import {
  BOARD_FAIRIES,
  type BoardFairyId,
  type BoardFairyPose,
  decideFairySummary,
  FAIRY_BY_ID,
  FAIRY_SUMMARY_BLOCK_ID,
  FAIRY_SUMMARY_CHANGE_ID,
  FAIRY_SUMMARY_PLACEHOLDER,
  type FairiesState,
  findBoardBlockKey,
  runFairyFlight,
} from './board-fairies-engine';

const BOARD_ID = 'fairies-board';
const BOARD_ROOT = 'board:fairies';
const FAIRY_MIME = 'text/x-board-fairy';

const FairiesContext = React.createContext<Readonly<{
  dropAll: () => void;
  dropFairy: (fairyId: BoardFairyId, point?: BoardPlace | null) => void;
  recall: () => void;
  state: FairiesState;
  summaryBlockId: string;
}> | null>(null);

const useFairies = () => {
  const ctx = React.useContext(FairiesContext);

  if (!ctx) {
    throw new Error(
      'BoardFairies components must render inside <BoardFairiesProvider>.'
    );
  }

  return ctx;
};

const initialState = (): FairiesState => {
  const idle = (status: string): BoardFairyPose => ({
    lookX: 0,
    lookY: 0,
    phase: 'idle',
    status,
    trail: [],
    wingSpeed: 1,
    x: 240,
    y: 320,
  });

  return {
    arrowPreview: null,
    highlights: {},
    poses: {
      milo: idle(FAIRY_BY_ID.milo.role),
      pip: idle(FAIRY_BY_ID.pip.role),
      sera: idle(FAIRY_BY_ID.sera.role),
    },
    streaming: false,
  };
};

const FAIRY_KEYFRAMES = `@keyframes board-fairy-wing-left{0%,100%{transform:rotate(-16deg) scaleY(1)}50%{transform:rotate(22deg) scaleY(.84)}}@keyframes board-fairy-wing-right{0%,100%{transform:rotate(16deg) scaleY(1)}50%{transform:rotate(-22deg) scaleY(.84)}}@keyframes board-fairy-hover{0%,100%{transform:translateY(0)}50%{transform:translateY(-4px)}}`;
const FLOAT_PILL =
  'border bg-background/95 shadow-[inset_0_1px_0_rgba(255,255,255,0.7),0_1px_2px_rgba(0,0,0,0.06),0_6px_16px_rgba(0,0,0,0.08)] backdrop-blur-md dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_2px_8px_rgba(0,0,0,0.35),0_8px_20px_rgba(0,0,0,0.28)]';
const BOARD_SURFACE_CLASS = cn(
  '@container relative rounded-xl border bg-muted/30 bg-[radial-gradient(var(--border)_1px,transparent_1px)] bg-size-[16px_16px]',
  BOARD_COLORS
);
const FAIRY_BOARD_MESSAGES = {
  ...boardMessages,
  instructions: 'Board with interactive sticky notes and agent fairies.',
  label: 'Board Fairies Canvas',
};
const SUMMARY_LABELS = {
  accepted: 'Accepted into doc',
  dismissed: 'Dismissed',
  idle: 'Live Plate block',
  pending: 'Tracked suggestion',
} as const;
const DEMO_USERS: Readonly<Record<string, UserProfile>> = {
  'fairy-milo': { id: 'fairy-milo', name: 'Milo (Connector)' },
  'fairy-pip': { id: 'fairy-pip', name: 'Pip (Cluster)' },
  'fairy-sera': { id: 'fairy-sera', name: 'Sera (Summary)' },
  you: { id: 'you', name: 'You' },
};
const SEEDED_NOTES = [
  ['note-auth', 'One-click OAuth', 'yellow', 24, 34],
  ['note-perf', 'Cut cold start 40%', 'orange', 186, 18],
  ['note-sync', 'Live room presence', 'blue', 318, 58],
  ['note-export', 'PDF export worker', 'violet', 42, 158],
  ['note-mobile', 'Touch swipe review', 'yellow', 194, 188],
  ['note-pricing', 'Publish Pro pricing', 'green', 314, 194],
] as const;

const isFairyId = (value: string): value is BoardFairyId =>
  value === 'pip' || value === 'milo' || value === 'sera';

export function FairySpriteIcon({
  accent,
  className,
  lookX = 0,
  lookY = 0,
  size = 34,
  wingSpeed = 1,
}: {
  accent: string;
  className?: string;
  lookX?: number;
  lookY?: number;
  size?: number;
  wingSpeed?: number;
}) {
  const flap = `${Math.max(0.11, 0.42 / Math.max(0.6, wingSpeed)).toFixed(2)}s`;

  return (
    <svg
      aria-hidden
      className={cn('overflow-visible select-none', className)}
      height={size}
      viewBox="0 0 40 40"
      width={size}
    >
      {(
        [
          ['left', 11, '17px 19px'],
          ['right', 29, '23px 19px'],
        ] as const
      ).map(([side, cx, transformOrigin]) => (
        <ellipse
          key={side}
          cx={cx}
          cy="17"
          fill={accent}
          fillOpacity="0.34"
          rx="8.5"
          ry="5"
          stroke={accent}
          strokeOpacity="0.65"
          style={{
            animation: `board-fairy-wing-${side} ${flap} ease-in-out infinite`,
            transformOrigin,
          }}
        />
      ))}
      <circle cx="20" cy="21" fill={accent} fillOpacity="0.18" r="13.5" />
      <circle
        cx="20"
        cy="21"
        fill={accent}
        r="9.2"
        stroke="#fff"
        strokeWidth="2"
      />
      <circle cx="17" cy="17.5" fill="#fff" fillOpacity="0.35" r="2.6" />
      <g transform={`translate(${lookX.toFixed(2)}, ${lookY.toFixed(2)})`}>
        {[17.2, 22.8].map((cx) => (
          <React.Fragment key={cx}>
            <circle cx={cx} cy="21.2" fill="#fff" r="1.8" />
            <circle cx={cx + 0.3} cy="21.2" fill="#0f172a" r="0.95" />
          </React.Fragment>
        ))}
      </g>
      <path
        d="M20 7.5L21.4 10.6L24.5 12L21.4 13.4L20 16.5L18.6 13.4L15.5 12L18.6 10.6Z"
        fill="#fff"
        fillOpacity="0.92"
        stroke={accent}
        strokeWidth="0.9"
      />
    </svg>
  );
}

/** Coordinate fairy flights, board edits, and live summary streaming for a Plate editor. */
export function BoardFairiesProvider({
  boardId = BOARD_ID,
  children,
  summaryBlockId = FAIRY_SUMMARY_BLOCK_ID,
}: {
  boardId?: string;
  children: React.ReactNode;
  summaryBlockId?: string;
}) {
  const editor = useEditor();
  const [state, setState] = React.useState(initialState);
  const refs = React.useRef({
    mounted: true,
    timers: [] as number[],
    tokens: { milo: 0, pip: 0, sera: 0 },
  });

  const actions = React.useMemo(() => {
    const cancel = (stopFlights: boolean) => {
      for (const id of refs.current.timers) window.clearTimeout(id);
      refs.current.timers = [];
      if (stopFlights) {
        for (const f of BOARD_FAIRIES) refs.current.tokens[f.id] += 1;
      }
    };
    const patch = (fn: (s: FairiesState) => Partial<FairiesState>) => {
      if (refs.current.mounted) setState((s) => ({ ...s, ...fn(s) }));
    };
    const dropFairy = (fairyId: BoardFairyId, point?: BoardPlace | null) => {
      refs.current.tokens[fairyId] += 1;
      const token = refs.current.tokens[fairyId];
      const start = point ?? { x: FAIRY_BY_ID[fairyId].launchX, y: 318 };

      patch((s) => ({
        poses: {
          ...s.poses,
          [fairyId]: {
            ...s.poses[fairyId],
            phase: 'flying',
            status: 'launching…',
            trail: [start],
            wingSpeed: 2.8,
            x: start.x,
            y: start.y,
          },
        },
      }));
      void runFairyFlight({
        boardId,
        editor,
        fairyId,
        isCancelled: () =>
          !refs.current.mounted || refs.current.tokens[fairyId] !== token,
        patch,
        startPoint: start,
        summaryBlockId,
      });
    };

    return {
      cancel,
      dropAll: () => {
        cancel(false);
        dropFairy('pip', { x: 140, y: 290 });
        refs.current.timers = [
          window.setTimeout(() => dropFairy('milo', { x: 245, y: 290 }), 380),
          window.setTimeout(() => dropFairy('sera', { x: 350, y: 290 }), 640),
        ];
      },
      dropFairy,
      recall: () => {
        cancel(true);
        setState(initialState);
      },
    };
  }, [boardId, editor, summaryBlockId]);

  React.useEffect(() => {
    const r = refs.current;

    r.mounted = true;

    return () => {
      r.mounted = false;
      actions.cancel(true);
    };
  }, [actions]);

  const value = React.useMemo(
    () => ({ ...actions, state, summaryBlockId }),
    [actions, state, summaryBlockId]
  );

  return (
    <FairiesContext.Provider value={value}>
      <style>{FAIRY_KEYFRAMES}</style>
      {children}
    </FairiesContext.Provider>
  );
}

function BoardFairiesDock() {
  const { dropAll, dropFairy, recall, state } = useFairies();
  const { poses } = state;
  const anyFlying = BOARD_FAIRIES.some((f) => poses[f.id].phase === 'flying');
  const allDone = BOARD_FAIRIES.every((f) => poses[f.id].phase === 'done');

  return (
    <div
      aria-label="Agent fairies dock"
      className={cn(
        'absolute inset-x-0 bottom-2.5 z-20 mx-auto flex w-max max-w-[calc(100%-1rem)] items-center gap-1 rounded-full px-1.5 py-1 sm:gap-1.5 sm:px-2 sm:py-1.5',
        FLOAT_PILL
      )}
      data-slot="board-fairies-dock"
      role="group"
    >
      {BOARD_FAIRIES.map((profile) => {
        const pose = poses[profile.id];

        return (
          <button
            key={profile.id}
            aria-label={`Drop ${profile.name} (${profile.role}) onto board`}
            className={cn(
              'group relative flex min-w-0 items-center gap-1 rounded-full border px-1.5 py-1 text-left transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] select-none active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none sm:gap-1.5 sm:px-2.5',
              pose.phase !== 'idle'
                ? 'border-border/80 bg-muted/60 hover:bg-muted'
                : 'cursor-grab border-border bg-background shadow-xs active:cursor-grabbing [@media(hover:hover)_and_(pointer:fine)]:hover:-translate-y-0.5 [@media(hover:hover)_and_(pointer:fine)]:hover:shadow-sm'
            )}
            data-fairy={profile.id}
            data-slot="board-fairy-token"
            data-state={pose.phase}
            draggable
            title={`Drag or click ${profile.name}: ${profile.tagline}`}
            type="button"
            onClick={() => dropFairy(profile.id, null)}
            onDragStart={(e) => {
              e.dataTransfer.effectAllowed = 'copy';
              e.dataTransfer.setData(FAIRY_MIME, profile.id);
            }}
          >
            <span
              className="flex size-6 shrink-0 items-center justify-center rounded-full sm:size-7"
              style={{ backgroundColor: `${profile.accent}24` }}
            >
              <FairySpriteIcon
                accent={profile.accent}
                className="size-5 sm:size-6.5"
                size={26}
                wingSpeed={pose.phase === 'flying' ? 2.6 : 1}
              />
            </span>
            <span className="flex flex-col leading-none">
              <span className="text-xs font-semibold text-foreground">
                {profile.name}
              </span>
              <span className="mt-0.5 hidden text-xs font-normal text-muted-foreground sm:block">
                {pose.phase === 'idle' ? profile.role : pose.phase}
              </span>
            </span>
          </button>
        );
      })}

      <div className="mx-0.5 h-5 w-px shrink-0 bg-border sm:h-6" />

      <Button
        className="h-7 shrink-0 gap-1 rounded-full px-2.5 text-xs font-medium sm:h-8 sm:gap-1.5 sm:px-3"
        data-slot={
          anyFlying ? 'board-fairies-recall' : 'board-fairies-drop-all'
        }
        size="xs"
        type="button"
        variant={anyFlying ? 'outline' : 'default'}
        onClick={anyFlying ? recall : dropAll}
      >
        {!anyFlying && <PlateAiIcon className="size-3.5" />}
        {anyFlying ? 'Recall' : allDone ? 'Run again' : 'Drop all 3'}
      </Button>
    </div>
  );
}

function BoardFairiesMiniTools() {
  const tool = useBoardView((v) => v.tool);
  const { fit, setTool } = useBoardActions();

  return (
    <Toolbar
      aria-label="Board tools"
      className={cn(
        'absolute top-2.5 right-2.5 z-20 flex items-center gap-0.5 rounded-full px-1.5 py-1',
        FLOAT_PILL
      )}
    >
      <ToolbarButton
        aria-label="Select tool"
        className="size-7 rounded-full p-0"
        pressed={tool === 'select'}
        tooltip="Select (V)"
        onClick={() => setTool('select')}
      >
        <MousePointer2Icon className="size-3.5" />
      </ToolbarButton>
      <ToolbarButton
        aria-label="Add sticky note"
        className="size-7 rounded-full p-0"
        pressed={tool === 'note'}
        tooltip="Sticky Note (N)"
        onClick={() => setTool('note')}
      >
        <StickyNoteIcon className="size-3.5" />
      </ToolbarButton>
      <ToolbarButton
        aria-label="Fit board in view"
        className="size-7 rounded-full p-0"
        tooltip="Fit all (Shift+1)"
        onClick={fit}
      >
        <ScanIcon className="size-3.5" />
      </ToolbarButton>
    </Toolbar>
  );
}

function BoardFairiesCanvasOverlay() {
  const camera = useBoardView((v) => v.camera);
  const { fit } = useBoardActions();
  const { dropFairy, state } = useFairies();
  const { arrowPreview, highlights, poses } = state;
  const overlayRef = React.useRef<HTMLDivElement>(null);
  const cameraRef = React.useRef(camera);

  const fittedRef = React.useRef(false);

  React.useLayoutEffect(() => {
    cameraRef.current = camera;
  }, [camera]);

  React.useEffect(() => {
    const frame = fittedRef.current
      ? 0
      : requestAnimationFrame(() => {
          fittedRef.current = true;
          fit();
        });
    const surface = overlayRef.current?.closest<HTMLElement>('[data-board]');

    if (!surface) return () => cancelAnimationFrame(frame);

    const onDragOver = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes(FAIRY_MIME)) return;
      e.preventDefault();
      e.stopPropagation();
    };
    const onDrop = (e: DragEvent) => {
      const id = e.dataTransfer?.getData(FAIRY_MIME);

      if (!id || !isFairyId(id)) return;
      e.preventDefault();
      e.stopPropagation();
      const r = surface.getBoundingClientRect();
      const cam = cameraRef.current;

      dropFairy(id, {
        x: cam.x + (e.clientX - (r.left + surface.clientLeft)) / cam.zoom,
        y: cam.y + (e.clientY - (r.top + surface.clientTop)) / cam.zoom,
      });
    };

    surface.addEventListener('dragover', onDragOver, true);
    surface.addEventListener('drop', onDrop, true);

    return () => {
      cancelAnimationFrame(frame);
      surface.removeEventListener('dragover', onDragOver, true);
      surface.removeEventListener('drop', onDrop, true);
    };
  }, [dropFairy, fit]);

  const highlightBoxes = useEditorSelector(
    (current) =>
      Object.entries(highlights).flatMap(([id, accent]) => {
        const entry = accent
          ? current.plugin(BaseBoardPlugin).read.shape(id)
          : null;

        return accent && entry?.kind === 'shape'
          ? [{ accent, id, ...entry.place, ...entry.size }]
          : [];
      }),
    { dependsOn: ['structure', 'properties'] }
  );

  const toScreen = (pt: BoardPlace) => ({
    x: (pt.x - camera.x) * camera.zoom,
    y: (pt.y - camera.y) * camera.zoom,
  });

  const activeFairies = BOARD_FAIRIES.filter(
    (p) => poses[p.id].phase !== 'idle'
  );
  const spriteScale = Math.min(1, Math.max(0.6, camera.zoom));
  const from = arrowPreview ? toScreen(arrowPreview.from) : null;
  const to = arrowPreview ? toScreen(arrowPreview.to) : null;
  const labelW = arrowPreview
    ? Math.max(48, arrowPreview.label.length * 7 + 16)
    : 0;

  return (
    <div
      ref={overlayRef}
      className="pointer-events-none absolute inset-0 z-15 overflow-hidden"
      contentEditable={false}
      data-editor-root-chrome-ignore="true"
      data-slot="board-fairies-overlay"
    >
      {highlightBoxes.map((box) => {
        const pos = toScreen(box);

        return (
          <div
            key={box.id}
            className="absolute rounded-md transition-opacity duration-150"
            data-slot="board-fairy-note-highlight"
            style={{
              border: `2px solid ${box.accent}`,
              boxShadow: `0 0 0 4px ${box.accent}26, 0 8px 20px ${box.accent}22`,
              height: box.height * camera.zoom + 8,
              left: pos.x - 4,
              top: pos.y - 4,
              width: box.width * camera.zoom + 8,
            }}
          />
        );
      })}

      {(arrowPreview || activeFairies.length > 0) && (
        <svg
          aria-hidden
          className="absolute inset-0 size-full overflow-visible"
          data-slot={arrowPreview ? 'board-fairy-arrow-preview' : undefined}
        >
          {activeFairies.flatMap((profile) =>
            poses[profile.id].trail.map((pt, i, list) => {
              const pos = toScreen(pt);
              const ratio = (i + 1) / (list.length + 1);

              return (
                <circle
                  key={`${profile.id}-t-${i}`}
                  cx={pos.x}
                  cy={pos.y}
                  fill={profile.accent}
                  opacity={ratio * 0.55}
                  r={1.5 + ratio * 2.5}
                />
              );
            })
          )}
          {arrowPreview && from && to && (
            <>
              <line
                stroke={arrowPreview.color}
                strokeDasharray="6 4"
                strokeLinecap="round"
                strokeWidth={2.5}
                x1={from.x}
                x2={to.x}
                y1={from.y}
                y2={to.y}
              />
              <circle
                cx={from.x}
                cy={from.y}
                fill={arrowPreview.color}
                r={3.5}
              />
              <circle cx={to.x} cy={to.y} fill={arrowPreview.color} r={4} />
              <g
                transform={`translate(${(from.x + to.x) / 2}, ${(from.y + to.y) / 2 - 12})`}
              >
                <rect
                  fill="var(--background)"
                  fillOpacity="0.92"
                  height="18"
                  rx="9"
                  stroke={arrowPreview.color}
                  width={labelW}
                  x={-labelW / 2}
                  y="-9"
                />
                <text
                  dominantBaseline="central"
                  fill={arrowPreview.color}
                  fontSize="10"
                  fontWeight="600"
                  textAnchor="middle"
                >
                  {arrowPreview.label}
                </text>
              </g>
            </>
          )}
        </svg>
      )}

      {activeFairies.map((profile) => {
        const pose = poses[profile.id];
        const screen = toScreen(pose);

        return (
          <button
            key={profile.id}
            aria-label={`${profile.name}: ${pose.status}. Click to run again.`}
            className="pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2 cursor-pointer focus-visible:outline-none"
            data-fairy-sprite={profile.id}
            data-slot="board-fairy-sprite"
            data-state={pose.phase}
            style={{ left: screen.x, top: screen.y }}
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              dropFairy(profile.id, { x: pose.x, y: pose.y });
            }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div
              className="relative flex items-center"
              style={{
                animation:
                  pose.phase === 'done'
                    ? 'board-fairy-hover 2.4s ease-in-out infinite'
                    : undefined,
                scale: spriteScale,
              }}
            >
              <FairySpriteIcon
                accent={profile.accent}
                lookX={pose.lookX}
                lookY={pose.lookY}
                size={36}
                wingSpeed={pose.wingSpeed}
              />
              <div
                className="ml-0.5 flex items-center gap-1 rounded-full border border-white/75 px-2 py-0.5 text-xs font-semibold whitespace-nowrap text-white shadow-md"
                style={{ backgroundColor: profile.accent }}
              >
                <span>{profile.name}</span>
                <span className="font-normal opacity-90">· {pose.status}</span>
              </div>
            </div>
          </button>
        );
      })}
    </div>
  );
}

/** Compact status bar paired with the live Plate summary block drafted by Sera. */
export function BoardFairiesSummaryBar() {
  const editor = useEditor();
  const { dropFairy, state, summaryBlockId } = useFairies();
  const summaryState = useEditorSelector(
    (current) => {
      const authored = current.plugin(AuthoredPlugin);

      if (authored.installed && authored.read.change(FAIRY_SUMMARY_CHANGE_ID)) {
        return 'pending' as const;
      }
      const block = current.read.nodes.byId(summaryBlockId)?.node;
      const text = block ? NodeApi.string(block).trim() : '';

      if (!text) return 'dismissed' as const;

      return text === FAIRY_SUMMARY_PLACEHOLDER
        ? ('idle' as const)
        : ('accepted' as const);
    },
    { dependsOn: ['document', 'authored'] }
  );
  const { accent } = FAIRY_BY_ID.sera;

  return (
    <div
      className="flex w-full items-center justify-between gap-2 rounded-xl border bg-muted/25 px-3 py-2 sm:px-3.5"
      data-slot="board-fairies-summary-bar"
    >
      <div className="flex min-w-0 items-center gap-2">
        <span
          className="flex size-5 shrink-0 items-center justify-center rounded-full"
          style={{ backgroundColor: `${accent}24` }}
        >
          <span
            className={cn(
              'size-2 rounded-full',
              state.streaming && 'animate-pulse'
            )}
            style={{ backgroundColor: accent }}
          />
        </span>
        <span
          className="truncate rounded-full bg-background/90 px-2.5 py-0.5 text-xs font-medium text-muted-foreground ring-1 ring-border/70"
          data-slot="board-fairies-summary-status"
        >
          {state.streaming ? 'Sera is drafting…' : SUMMARY_LABELS[summaryState]}
        </span>
      </div>

      <div className="flex shrink-0 items-center gap-1">
        {summaryState === 'pending' && !state.streaming ? (
          <>
            <Button
              aria-label="Accept Sera's summary"
              className="h-6 gap-1 rounded-full px-2.5 text-xs"
              data-slot="board-fairies-accept-summary"
              size="xs"
              type="button"
              onClick={() => decideFairySummary(editor, 'accept')}
            >
              <CheckIcon className="size-3" />
              Accept
            </Button>
            <Button
              aria-label="Dismiss Sera's summary"
              className="h-6 gap-1 rounded-full px-2 text-xs text-muted-foreground"
              data-slot="board-fairies-dismiss-summary"
              size="xs"
              type="button"
              variant="ghost"
              onClick={() => decideFairySummary(editor, 'reject')}
            >
              <XIcon className="size-3" />
              Dismiss
            </Button>
          </>
        ) : (
          <Button
            className="h-6 rounded-full px-2.5 text-xs text-muted-foreground"
            disabled={state.streaming}
            size="xs"
            type="button"
            variant="ghost"
            onClick={() => dropFairy('sera', null)}
          >
            {summaryState === 'accepted' ? 'Redraft' : 'Draft with Sera'}
          </Button>
        )}
      </div>
    </div>
  );
}

const FAIRY_BOARD_TOOLBAR = (
  <>
    <BoardFairiesMiniTools />
    <BoardFairiesDock />
  </>
);

/** Board element hosting Plate's native BoardSurface plus live animated agent fairies. */
export function BoardFairiesElement(
  props: EditorElementProps<typeof BoardPlugin>
) {
  return (
    <BoardSurface
      {...props}
      attributes={{ ...props.attributes, className: BOARD_SURFACE_CLASS }}
      height="clamp(360px, 66dvh, 620px)"
      messages={FAIRY_BOARD_MESSAGES}
      toolbar={FAIRY_BOARD_TOOLBAR}
    >
      <BoardFairiesCanvasOverlay />
    </BoardSurface>
  );
}

/** Board plugin kit configured with animated agent fairies over native Plate shapes. */
export const BoardFairiesKit = [
  BoardPlugin.configure({ component: BoardFairiesElement }),
  ...BoardShapeKit,
];

function BoardFairiesHeader({ onReset }: { onReset: () => void }) {
  const editor = useEditor();
  const { canUndo } = useEditorHistory({ editor });
  const stats = useEditorSelector(
    (current) => {
      const key = findBoardBlockKey(current, BOARD_ID);
      const shapes = key
        ? current.plugin(BaseBoardPlugin).read.shapes(key)
        : [];
      const notes = shapes.filter((s) => s.node.type === 'boardNote').length;
      const frames = shapes.filter((s) => s.kind === 'frame').length;
      const arrows = shapes.filter((s) => s.kind === 'arrow').length;

      return `${notes} notes${frames ? ` · ${frames} frames` : ''}${arrows ? ` · ${arrows} arrows` : ''}`;
    },
    { dependsOn: 'structure' }
  );

  return (
    <header className="flex shrink-0 items-center justify-between gap-2 border-b bg-background/95 px-4 py-2 backdrop-blur-xs">
      <div className="flex min-w-0 items-center gap-2">
        <span className="truncate text-sm font-semibold tracking-tight text-foreground">
          Board Fairies
        </span>
        <span
          aria-live="polite"
          className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground tabular-nums"
          data-slot="board-fairies-stats"
        >
          {stats}
        </span>
      </div>

      <div className="flex shrink-0 items-center gap-1">
        <Button
          aria-label="Undo last board change"
          className="h-7 gap-1 rounded-full px-2.5 text-xs text-muted-foreground"
          disabled={!canUndo}
          size="xs"
          type="button"
          variant="ghost"
          onClick={() => editor.api.history.undo()}
        >
          <Undo2Icon className="size-3.5" />
          Undo
        </Button>
        <Button
          aria-label="Reset board stickies"
          className="h-7 gap-1 rounded-full px-2.5 text-xs text-muted-foreground"
          data-slot="board-fairies-reset"
          size="xs"
          type="button"
          variant="ghost"
          onClick={onReset}
        >
          <RotateCcwIcon className="size-3.5" />
          Reset
        </Button>
      </div>
    </header>
  );
}

function BoardFairiesSession({ onReset }: { onReset: () => void }) {
  const [editor] = React.useState(() => {
    const initialValue: EditorDocumentValue = {
      children: [
        {
          childRoots: { shapes: BOARD_ROOT },
          children: [{ text: '' }],
          height: 416,
          id: BOARD_ID,
          type: 'board',
        },
        {
          children: [{ text: 'Sprint Summary' }],
          id: 'fairies-summary-heading',
          level: 3,
          type: 'heading',
        },
        {
          children: [{ text: FAIRY_SUMMARY_PLACEHOLDER }],
          id: FAIRY_SUMMARY_BLOCK_ID,
          type: 'paragraph',
        },
      ],
      roots: {
        [BOARD_ROOT]: SEEDED_NOTES.map(
          ([shapeId, text, fill, x, y], index) => ({
            children: [{ children: [{ text }], type: 'paragraph' }],
            fill,
            place: { x, y },
            shapeId,
            size: { height: 78, width: 162 },
            textSize: 'l',
            type: 'boardNote',
            zIndex: `a${index}`,
          })
        ),
      },
    };

    return createEditor({
      initialValue,
      plugins: [
        ...BasicBlocksKit,
        ...BasicMarksKit,
        ...SuggestionKit,
        ...BoardFairiesKit,
      ],
      userId: 'you',
    });
  });

  return (
    <div
      className="flex h-full w-full flex-col overflow-hidden bg-background"
      data-slot="board-fairies-demo"
    >
      <UserDirectoryProvider initialUsers={DEMO_USERS}>
        <EditorRoot editor={editor}>
          <BoardFairiesProvider>
            <BoardFairiesHeader onReset={onReset} />

            <EditorFrame className="min-h-0 flex-1">
              <EditorContainer className="h-full overflow-y-auto overscroll-contain bg-background">
                <Editor
                  aria-label="Board Fairies workspace"
                  className="mx-auto max-w-5xl px-3 pt-2.5 pb-2 text-base sm:px-6 [&_h3]:mt-3 [&_h3]:mb-1 [&_h3]:text-base [&_h3]:font-semibold [&_h3]:tracking-tight"
                  variant="none"
                />
                <div className="mx-auto w-full max-w-5xl px-3 pb-3 sm:px-6">
                  <BoardFairiesSummaryBar />
                </div>
              </EditorContainer>
            </EditorFrame>
          </BoardFairiesProvider>
        </EditorRoot>
      </UserDirectoryProvider>
    </div>
  );
}

export default function BoardFairiesDemo() {
  const [resetKey, setResetKey] = React.useState(0);

  return (
    <BoardFairiesSession
      key={resetKey}
      onReset={() => setResetKey((current) => current + 1)}
    />
  );
}
