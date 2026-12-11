'use client';

import { cn } from 'cn';
import {
  LassoIcon,
  MousePointer2Icon,
  PenLineIcon,
  SquareIcon,
  StickyNoteIcon,
  XIcon,
} from 'lucide-react';
import { type Editor, ElementApi } from 'platejs';
import type { BoardPlace } from 'platejs/board';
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
  type EditorElementProps,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { Switch } from '@/components/ui/switch';
import {
  BoardArrowElement,
  BoardFrameElement,
  BoardGeoElement,
  BoardNoteElement,
  BoardStrokeElement,
  BoardTextElement,
} from '@/registry/components/editor/board';
import { BOARD_COLORS } from '@/registry/components/editor/board-styles';
import { LiveBlockKit } from '@/registry/components/editor/live-block';
import {
  LIVE_BLOCK_TYPE,
  type LiveBlockSpec,
  liveBlockDocStateSet,
  liveBlockSessionStateSet,
  mergeLiveBlockState,
  sanitizeLiveBlockSpec,
} from '@/registry/components/editor/live-block-engine';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { Toolbar, ToolbarButton } from '@/registry/components/editor/toolbar';

import {
  classifyLassoSelection,
  compileSketchToSpec,
  compileSketchWithLinks,
  createLassoAround,
  findShapesInLasso,
  findSketchLiveBlockId,
  insertSketchBlockIntoDocument,
  readBoardSketchShapes,
  requestByokSketchSpec,
  type SketchBoardLinks,
  type SketchBoardPresetId,
  type SketchBoardShape,
  type SketchBounds,
  type SketchByokConfig,
  syncSketchBlockSpec,
} from './sketch-to-block-engine';

type SketchByokState = SketchByokConfig & Readonly<{ enabled: boolean }>;

type SketchToBlockContextValue = Readonly<{
  byok: SketchByokState;
  notifySync: (source: SketchSyncSource) => void;
  preset: SketchBoardPresetId;
  setByok: React.Dispatch<React.SetStateAction<SketchByokState>>;
}>;

type SketchSyncSource = 'Block -> Board' | 'Board -> Block';

type SketchSyncSignal = Readonly<{
  count: number;
  source: SketchSyncSource | null;
}>;

type SketchInk = Readonly<{
  phase: 'drawing' | 'miss' | 'scan' | 'sweep';
  points: readonly BoardPlace[];
}>;

type SketchScan = Readonly<{ bounds: SketchBounds; label: string }>;

type SketchPulse = Readonly<{ key: number; label: string; shapeId: string }>;

type SketchLiveState = Readonly<{
  blockId: string;
  state: Readonly<Record<string, unknown>>;
}>;

const DEFAULT_BYOK: SketchByokState = {
  apiKey: '',
  enabled: false,
  endpoint: 'https://api.openai.com/v1',
  model: 'gpt-4o-mini',
};

const SketchToBlockContext = React.createContext<SketchToBlockContextValue>({
  byok: DEFAULT_BYOK,
  notifySync: () => {},
  preset: 'pricing',
  setByok: () => {},
});

// Kept apart so a sync pulse re-renders the header badge, not the board.
const SketchSyncSignalContext = React.createContext<SketchSyncSignal>({
  count: 0,
  source: null,
});

const SCAN_MS = 650;
const SWEEP_MS = 520;
const PULSE_MS = 1400;

const NO_SHAPES: readonly SketchBoardShape[] = [];

const STATUS_LABELS: Readonly<Record<string, string>> = {
  blocked: 'Blocked',
  done: 'Done',
  in_progress: 'In progress',
  todo: 'Todo',
};

const FILTER_LABELS: Readonly<Record<string, string>> = {
  active: 'Active',
  all: 'All',
  done: 'Done',
};

const sameShapes = (
  left: readonly SketchBoardShape[],
  right: readonly SketchBoardShape[]
) =>
  left.length === right.length &&
  left.every((shape, index) => {
    const other = right[index];

    return (
      shape.id === other.id &&
      shape.x === other.x &&
      shape.y === other.y &&
      shape.width === other.width &&
      shape.height === other.height &&
      shape.text === other.text &&
      shape.fill === other.fill &&
      shape.strokeColor === other.strokeColor &&
      shape.type === other.type
    );
  });

const recordSetOf = (stateMode: unknown) =>
  stateMode === 'local'
    ? liveBlockSessionStateSet.name
    : liveBlockDocStateSet.name;

/** The state a live block shows: its spec's defaults under its record. */
const readLiveState = (
  editor: Editor,
  blockId: string | null
): SketchLiveState | null => {
  const node = blockId ? editor.read.nodes.byId(blockId)?.node : null;

  if (!blockId || !node || !ElementApi.isElement(node)) return null;

  const spec = sanitizeLiveBlockSpec(node.spec);

  return spec
    ? {
        blockId,
        state: mergeLiveBlockState(
          spec.state,
          editor.read.records.get(recordSetOf(node.stateMode), blockId),
          1
        ),
      }
    : null;
};

/**
 * The board shape a live block state change points back to, with the badge
 * it shows: billing on the toggle, a tier on its card, seats on the seats
 * sticky, a status on its tracker card and a filter on the tracker header.
 */
const pulseFor = (
  previous: Readonly<Record<string, unknown>>,
  next: Readonly<Record<string, unknown>>,
  links: SketchBoardLinks,
  discountLabel: string
): Omit<SketchPulse, 'key'> | null => {
  for (const [key, value] of Object.entries(next)) {
    if (Object.is(previous[key], value)) continue;

    const text = String(value);
    const target =
      key === 'billing'
        ? {
            label:
              value === 'annual'
                ? `Annual -${/\d+/.exec(discountLabel)?.[0] ?? '20'}%`
                : 'Monthly',
            shapeId: links.billingShapeId,
          }
        : key === 'selectedTier'
          ? { label: 'Selected', shapeId: links.tierShapeIds[text] }
          : key === 'seats'
            ? {
                label: value === 1 ? '1 seat' : `${text} seats`,
                shapeId:
                  links.seatsShapeId ??
                  links.tierShapeIds[String(next.selectedTier)],
              }
            : key === 'filter'
              ? {
                  label: FILTER_LABELS[text] ?? text,
                  shapeId: links.trackerHeaderShapeId,
                }
              : key.startsWith('status_')
                ? {
                    label: STATUS_LABELS[text] ?? text,
                    shapeId:
                      links.trackerItemShapeIds[key.slice('status_'.length)],
                  }
                : null;

    if (target?.shapeId) {
      return { label: target.label, shapeId: target.shapeId };
    }
  }

  return null;
};

const SKETCH_BOARD_MESSAGES: BoardMessages = {
  aim: () => 'Aiming arrow',
  connecting: () => 'Connecting shapes',
  free: ({ x, y }) => `Point ${x}, ${y}`,
  instructions:
    'Sketch board. Circle shapes with the lasso to turn them into a live block below.',
  label: 'Sketch board',
  pick: () => 'Picking shape',
  picking: () => 'Picking shapes',
  removed: (count) =>
    count === 1 ? 'Shape deleted' : `${count} shapes deleted`,
  resize: ({ height, width }) => `${width} by ${height}`,
  resizing: () => 'Resizing shape',
  shape: (shape) => shape.text || shape.kind,
  shapes: (count) => `${count} shapes selected`,
  starting: () => 'Starting arrow',
  tool: (tool) => `${tool} tool`,
  toolLock: (locked) => (locked ? 'Tool lock on' : 'Tool lock off'),
  zoom: (percent) => `Zoom ${percent}%`,
};

const BOARD_SURFACE_CLASS = cn(
  '@container relative rounded-xl border bg-muted/25 bg-[radial-gradient(var(--border)_1px,transparent_1px)] bg-size-[16px_16px]',
  BOARD_COLORS
);

const wait = (ms: number) =>
  new Promise<void>((resolve) => {
    window.setTimeout(resolve, ms);
  });

const toInkPath = (
  points: ReadonlyArray<Readonly<{ x: number; y: number }>>
) => {
  if (points.length === 0) return '';

  const [first, ...rest] = points;
  let path = `M${first.x.toFixed(1)} ${first.y.toFixed(1)}`;

  for (let index = 0; index < rest.length; index += 1) {
    const point = rest[index];
    const next = rest[index + 1] ?? point;

    path += ` Q${point.x.toFixed(1)} ${point.y.toFixed(1)} ${((point.x + next.x) / 2).toFixed(1)} ${((point.y + next.y) / 2).toFixed(1)}`;
  }

  return path;
};

/**
 * Holds the preset blank sketches compile to and the optional bring-your-own
 * model settings, for the sketch board and `SketchByokPopover`.
 */
export function SketchToBlockProvider({
  children,
  preset = 'pricing',
}: {
  children: React.ReactNode;
  preset?: SketchBoardPresetId;
}) {
  const [byok, setByok] = React.useState(DEFAULT_BYOK);
  const [signal, setSignal] = React.useState<SketchSyncSignal>({
    count: 0,
    source: null,
  });
  const notifySync = React.useCallback((source: SketchSyncSource) => {
    setSignal((current) => ({ count: current.count + 1, source }));
  }, []);
  const value = React.useMemo(
    () => ({ byok, notifySync, preset, setByok }),
    [byok, notifySync, preset]
  );

  return (
    <SketchToBlockContext.Provider value={value}>
      <SketchSyncSignalContext.Provider value={signal}>
        {children}
      </SketchSyncSignalContext.Provider>
    </SketchToBlockContext.Provider>
  );
}

/**
 * Live sync badge whose dot pings each time the board updates the block or the
 * block points back at the board.
 */
export function SketchLiveSyncBadge() {
  const { count, source } = React.useContext(SketchSyncSignalContext);

  return (
    <span
      className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 text-xs font-medium text-emerald-700 dark:border-emerald-400/30 dark:bg-emerald-400/10 dark:text-emerald-300"
      data-slot="sketch-live-sync"
      data-state={source === null ? 'idle' : 'synced'}
      title="The board and the block below stay in sync"
    >
      <span className="relative flex size-1.5">
        {count > 0 && (
          <span
            key={count}
            className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-500 opacity-75 [animation-iteration-count:2] dark:bg-emerald-400"
          />
        )}
        <span className="relative inline-flex size-1.5 rounded-full bg-emerald-500 dark:bg-emerald-400" />
      </span>
      <span className="hidden sm:inline">Live sync</span>
    </span>
  );
}

/**
 * AI button and popover for an optional OpenAI-compatible endpoint. Off by
 * default: the offline compiler reads the sketch, and an AI reply still passes
 * the same spec validator.
 */
export function SketchByokPopover() {
  const { byok, setByok } = React.useContext(SketchToBlockContext);
  const id = React.useId();
  const set = (patch: Partial<SketchByokState>) =>
    setByok((current) => ({ ...current, ...patch }));

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          aria-label="AI compiler settings"
          className={cn(
            'h-7 gap-1 rounded-full px-2.5 text-xs text-muted-foreground',
            byok.enabled && 'text-violet-700 dark:text-violet-300'
          )}
          data-slot="sketch-byok-trigger"
          size="xs"
          type="button"
          variant="ghost"
        >
          <PlateAiIcon className="size-3.5" />
          AI
          {byok.enabled && (
            <span className="size-1.5 rounded-full bg-violet-500" />
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 space-y-3 p-3.5">
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-0.5">
            <p className="text-sm font-medium">Bring your own model</p>
            <p className="text-xs text-muted-foreground">
              Off: an offline compiler reads your sketch. Replies pass the same
              validator either way.
            </p>
          </div>
          <Switch
            aria-label="Use AI compiler"
            checked={byok.enabled}
            onCheckedChange={(enabled) => set({ enabled })}
          />
        </div>
        <div className="space-y-2">
          <div className="space-y-1">
            <Label className="text-xs" htmlFor={`${id}-endpoint`}>
              Endpoint
            </Label>
            <Input
              className="h-8 text-xs"
              id={`${id}-endpoint`}
              value={byok.endpoint}
              onChange={(event) => set({ endpoint: event.target.value })}
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <Label className="text-xs" htmlFor={`${id}-model`}>
                Model
              </Label>
              <Input
                className="h-8 text-xs"
                id={`${id}-model`}
                value={byok.model}
                onChange={(event) => set({ model: event.target.value })}
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs" htmlFor={`${id}-key`}>
                API key
              </Label>
              <Input
                autoComplete="off"
                className="h-8 text-xs"
                id={`${id}-key`}
                placeholder="sk-…"
                type="password"
                value={byok.apiKey}
                onChange={(event) => set({ apiKey: event.target.value })}
              />
            </div>
          </div>
        </div>
        <p className="text-xs text-muted-foreground">
          The key stays in this tab and is sent only to your endpoint.
        </p>
      </PopoverContent>
    </Popover>
  );
}

function SketchDock({
  busy,
  mode,
  onLasso,
  onMakeReal,
  onBoardTool,
}: {
  busy: boolean;
  mode: 'board' | 'lasso';
  onBoardTool: () => void;
  onLasso: () => void;
  onMakeReal: () => void;
}) {
  const tool = useBoardView((view) => view.tool);
  const { setTool } = useBoardActions();
  const active = mode === 'lasso' ? 'lasso' : tool;
  const pick = (next: 'geo' | 'note' | 'pen' | 'select') => {
    onBoardTool();
    setTool(next);
  };
  const toolClass =
    'h-7 gap-1 rounded-full px-2 text-xs font-medium data-[state=on]:bg-violet-600 data-[state=on]:text-white dark:data-[state=on]:bg-violet-500';

  return (
    <Toolbar
      aria-label="Sketch tools"
      className="absolute bottom-2.5 left-1/2 z-20 flex -translate-x-1/2 items-center gap-0.5 rounded-full border bg-background/90 p-1 shadow-md backdrop-blur-md"
      data-slot="sketch-dock"
    >
      <ToolbarButton
        aria-label="Select"
        className={toolClass}
        pressed={active === 'select'}
        tooltip="Drag shapes and double-click to edit text"
        onClick={() => pick('select')}
      >
        <MousePointer2Icon className="size-3.5" />
        <span className="hidden @lg:inline">Select</span>
      </ToolbarButton>
      <ToolbarButton
        aria-label="Lasso"
        className={toolClass}
        pressed={active === 'lasso'}
        tooltip="Circle shapes to make them real"
        onClick={() => {
          onLasso();
          setTool('select');
        }}
      >
        <LassoIcon className="size-3.5" />
        <span className="hidden @lg:inline">Lasso</span>
      </ToolbarButton>
      <ToolbarButton
        aria-label="Box"
        className={toolClass}
        pressed={active === 'geo'}
        tooltip="Sketch a box"
        onClick={() => pick('geo')}
      >
        <SquareIcon className="size-3.5" />
        <span className="hidden @lg:inline">Box</span>
      </ToolbarButton>
      <ToolbarButton
        aria-label="Sticky"
        className={toolClass}
        pressed={active === 'note'}
        tooltip="Add a sticky note"
        onClick={() => pick('note')}
      >
        <StickyNoteIcon className="size-3.5" />
        <span className="hidden @lg:inline">Sticky</span>
      </ToolbarButton>
      <ToolbarButton
        aria-label="Pen"
        className={toolClass}
        pressed={active === 'pen'}
        tooltip="Draw freehand"
        onClick={() => pick('pen')}
      >
        <PenLineIcon className="size-3.5" />
        <span className="hidden @lg:inline">Pen</span>
      </ToolbarButton>
      <span aria-hidden className="mx-1 h-4 w-px bg-border" />
      <Button
        className="h-7 gap-1.5 rounded-full bg-violet-600 px-3 text-xs font-semibold text-white shadow-sm hover:bg-violet-700 dark:bg-violet-500 dark:hover:bg-violet-400"
        data-slot="sketch-make-real"
        disabled={busy}
        size="xs"
        type="button"
        onClick={onMakeReal}
      >
        <PlateAiIcon className="size-3.5" />
        Make Real
      </Button>
    </Toolbar>
  );
}

function SketchLassoOverlay({
  active,
  glow,
  hint,
  ink,
  notice,
  pulse,
  scan,
  shapesOf,
  onDismissHint,
  onGlow,
  onInk,
  onRelease,
}: {
  active: boolean;
  glow: readonly SketchBoardShape[];
  hint: boolean;
  ink: SketchInk | null;
  notice: string | null;
  pulse: (SketchPulse & Readonly<{ shape: SketchBoardShape }>) | null;
  scan: SketchScan | null;
  onDismissHint: () => void;
  onGlow: (shapes: readonly SketchBoardShape[]) => void;
  onInk: (ink: SketchInk | null) => void;
  onRelease: (points: readonly BoardPlace[]) => void;
  shapesOf: () => SketchBoardShape[];
}) {
  const camera = useBoardView((view) => view.camera);
  const { fit } = useBoardActions();
  const overlayRef = React.useRef<HTMLDivElement>(null);
  const shapesRef = React.useRef<SketchBoardShape[]>([]);
  const latest = React.useRef({ camera, onGlow, onInk, onRelease, shapesOf });

  React.useLayoutEffect(() => {
    latest.current = { camera, onGlow, onInk, onRelease, shapesOf };
  });

  React.useEffect(() => {
    const overlay = overlayRef.current;
    let frame = requestAnimationFrame(() => fit());

    if (!overlay || typeof ResizeObserver === 'undefined') {
      return () => cancelAnimationFrame(frame);
    }

    let lastWidth = Math.round(overlay.clientWidth);
    let lastHeight = Math.round(overlay.clientHeight);
    const observer = new ResizeObserver((entries) => {
      const box = entries[0]?.contentRect;

      if (!box) return;

      const width = Math.round(box.width);
      const height = Math.round(box.height);

      if (width === lastWidth && height === lastHeight) return;
      lastWidth = width;
      lastHeight = height;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => fit());
    });

    observer.observe(overlay);

    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [fit]);

  React.useEffect(() => {
    const overlay = overlayRef.current;

    if (!overlay || !active) return undefined;

    let points: BoardPlace[] | null = null;
    const toBoard = (event: PointerEvent): BoardPlace => {
      const rect = overlay.getBoundingClientRect();
      const { camera: view } = latest.current;

      return {
        x: view.x + (event.clientX - rect.left) / view.zoom,
        y: view.y + (event.clientY - rect.top) / view.zoom,
      };
    };
    // Native listeners stop the board's own gestures, which listen on an
    // ancestor before React's root listener would see the event.
    const down = (event: PointerEvent) => {
      if (event.button !== 0) return;
      // The hint's dismiss button lives in the overlay; capturing here would
      // steal its click.
      if (event.target instanceof Element && event.target.closest('button')) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (event.isTrusted) {
        overlay.setPointerCapture(event.pointerId);
      }
      shapesRef.current = latest.current.shapesOf();
      points = [toBoard(event)];
      latest.current.onInk({ phase: 'drawing', points });
    };
    const move = (event: PointerEvent) => {
      if (!points) return;
      event.stopPropagation();

      const point = toBoard(event);
      const last = points.at(-1);
      const minStep = 2 / latest.current.camera.zoom;

      if (last && Math.hypot(point.x - last.x, point.y - last.y) < minStep) {
        return;
      }

      points = [...points, point];
      latest.current.onInk({ phase: 'drawing', points });
      latest.current.onGlow(findShapesInLasso(points, shapesRef.current));
    };
    const up = (event: PointerEvent) => {
      if (!points) return;
      event.stopPropagation();

      const finished = points;

      points = null;
      latest.current.onRelease(finished);
    };

    overlay.addEventListener('pointerdown', down);
    overlay.addEventListener('pointermove', move);
    overlay.addEventListener('pointerup', up);
    overlay.addEventListener('pointercancel', up);

    return () => {
      overlay.removeEventListener('pointerdown', down);
      overlay.removeEventListener('pointermove', move);
      overlay.removeEventListener('pointerup', up);
      overlay.removeEventListener('pointercancel', up);
    };
  }, [active]);

  const toScreen = (point: BoardPlace) => ({
    x: (point.x - camera.x) * camera.zoom,
    y: (point.y - camera.y) * camera.zoom,
  });
  const screenInk = ink?.points.map(toScreen) ?? [];
  const inkPath = toInkPath(screenInk);
  const closed = ink?.phase === 'scan' || ink?.phase === 'sweep';
  const scanBox = scan
    ? {
        height: scan.bounds.height * camera.zoom,
        width: scan.bounds.width * camera.zoom,
        ...toScreen(scan.bounds),
      }
    : null;
  const pulseBox = pulse
    ? {
        height: pulse.shape.height * camera.zoom,
        width: pulse.shape.width * camera.zoom,
        ...toScreen(pulse.shape),
      }
    : null;
  // Tall cards put the callout inside their top padding so it never covers the
  // toggle or seats sticky above; short shapes put it below or above.
  const pulseInside = pulseBox ? pulseBox.height >= 100 : false;
  const pulseAbove = pulseBox ? !pulseInside && pulseBox.y > 34 : false;

  return (
    <div
      className="pointer-events-none absolute inset-0 z-10 overflow-hidden"
      contentEditable={false}
      data-editor-root-chrome-ignore="true"
    >
      {/* Nested data-board-toolbar keeps BoardSurface's capture pointerdown off
          the lasso without matching its :scope > [data-board-toolbar] layout query. */}
      <div
        ref={overlayRef}
        className={cn(
          'absolute inset-0',
          active
            ? 'pointer-events-auto cursor-crosshair'
            : 'pointer-events-none'
        )}
        data-board-toolbar=""
        data-slot="sketch-lasso-overlay"
        data-state={ink?.phase ?? 'idle'}
      >
        <svg
          aria-hidden
          className="absolute inset-0 size-full overflow-visible"
        >
          <defs>
            <linearGradient id="sketch-scan-band" x1="0" x2="1" y1="0" y2="0">
              <stop offset="0" stopColor="#7c3aed" stopOpacity="0" />
              <stop offset="0.8" stopColor="#7c3aed" stopOpacity="0.22" />
              <stop offset="1" stopColor="#a78bfa" stopOpacity="0.9" />
            </linearGradient>
            <pattern
              height="12"
              id="sketch-blueprint"
              patternUnits="userSpaceOnUse"
              width="12"
            >
              <path
                className="stroke-violet-500/25"
                d="M12 0H0V12"
                fill="none"
                strokeWidth="0.75"
              />
            </pattern>
          </defs>

          {glow.map((shape) => {
            const at = toScreen(shape);

            return (
              <rect
                key={shape.id}
                className="fill-violet-500/6 stroke-violet-500/70 drop-shadow-[0_0_6px_rgba(124,58,237,0.45)] dark:stroke-violet-400/80"
                height={shape.height * camera.zoom + 8}
                rx="10"
                strokeWidth="1.5"
                width={shape.width * camera.zoom + 8}
                x={at.x - 4}
                y={at.y - 4}
              />
            );
          })}

          {pulse && pulseBox && (
            <g
              key={pulse.key}
              className="text-emerald-500 dark:text-emerald-400"
              data-slot="sketch-node-pulse-ring"
            >
              <rect
                className="fill-emerald-500/8 drop-shadow-[0_0_8px_rgba(16,185,129,0.55)]"
                height={pulseBox.height + 8}
                rx="12"
                stroke="currentColor"
                strokeWidth="2"
                width={pulseBox.width + 8}
                x={pulseBox.x - 4}
                y={pulseBox.y - 4}
              >
                <animate
                  attributeName="opacity"
                  dur={`${PULSE_MS}ms`}
                  fill="freeze"
                  keyTimes="0;0.12;0.7;1"
                  values="0;1;1;0"
                />
              </rect>
              <rect
                fill="none"
                height={pulseBox.height + 8}
                rx="14"
                stroke="currentColor"
                strokeWidth="1.5"
                width={pulseBox.width + 8}
                x={pulseBox.x - 4}
                y={pulseBox.y - 4}
              >
                <animate
                  attributeName="stroke-opacity"
                  dur="900ms"
                  fill="freeze"
                  values="0.8;0"
                />
                <animate
                  attributeName="x"
                  dur="900ms"
                  fill="freeze"
                  from={pulseBox.x - 4}
                  to={pulseBox.x - 16}
                />
                <animate
                  attributeName="y"
                  dur="900ms"
                  fill="freeze"
                  from={pulseBox.y - 4}
                  to={pulseBox.y - 16}
                />
                <animate
                  attributeName="width"
                  dur="900ms"
                  fill="freeze"
                  from={pulseBox.width + 8}
                  to={pulseBox.width + 32}
                />
                <animate
                  attributeName="height"
                  dur="900ms"
                  fill="freeze"
                  from={pulseBox.height + 8}
                  to={pulseBox.height + 32}
                />
              </rect>
            </g>
          )}

          {scanBox && (
            <g>
              <clipPath id="sketch-scan-clip">
                <rect
                  height={scanBox.height}
                  rx="14"
                  width={scanBox.width}
                  x={scanBox.x}
                  y={scanBox.y}
                />
              </clipPath>
              <g clipPath="url(#sketch-scan-clip)">
                <rect
                  fill="url(#sketch-blueprint)"
                  height={scanBox.height}
                  opacity="0"
                  width={scanBox.width}
                  x={scanBox.x}
                  y={scanBox.y}
                >
                  <animate
                    attributeName="opacity"
                    dur={`${SCAN_MS}ms`}
                    fill="freeze"
                    values="0;1;0.6"
                  />
                </rect>
                <rect
                  fill="url(#sketch-scan-band)"
                  height={scanBox.height}
                  width="56"
                  x={scanBox.x - 56}
                  y={scanBox.y}
                >
                  <animate
                    attributeName="x"
                    dur={`${SCAN_MS}ms`}
                    fill="freeze"
                    from={scanBox.x - 56}
                    to={scanBox.x + scanBox.width}
                  />
                </rect>
              </g>
            </g>
          )}

          {inkPath && (
            <g
              className={cn(
                'transition-opacity duration-300',
                ink?.phase === 'miss' && 'opacity-0'
              )}
            >
              <path
                className="fill-violet-600/8 dark:fill-violet-400/10"
                d={`${inkPath}${closed ? ' Z' : ''}`}
                stroke="none"
              />
              {ink?.phase === 'sweep' ? (
                <path
                  className="stroke-violet-600 dark:stroke-violet-400"
                  d={inkPath}
                  fill="none"
                  pathLength={100}
                  strokeDasharray="100"
                  strokeDashoffset="100"
                  strokeLinecap="round"
                  strokeWidth="2.5"
                >
                  <animate
                    attributeName="stroke-dashoffset"
                    dur={`${SWEEP_MS}ms`}
                    fill="freeze"
                    from="100"
                    to="0"
                  />
                </path>
              ) : (
                <path
                  className="stroke-violet-600 drop-shadow-[0_0_4px_rgba(124,58,237,0.35)] dark:stroke-violet-400"
                  d={inkPath}
                  fill="none"
                  strokeDasharray="7 6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="2.25"
                >
                  <animate
                    attributeName="stroke-dashoffset"
                    dur="0.9s"
                    from="0"
                    repeatCount="indefinite"
                    to="-26"
                  />
                  {ink?.phase === 'scan' && (
                    <animate
                      attributeName="stroke-width"
                      dur="0.45s"
                      values="2.25;4.5;2.25"
                    />
                  )}
                </path>
              )}
            </g>
          )}
        </svg>

        {scanBox && (
          <div
            className="pointer-events-none absolute z-20 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-violet-500/30 bg-background/95 px-2.5 py-1 text-xs font-medium whitespace-nowrap text-violet-700 shadow-sm backdrop-blur-md dark:text-violet-300"
            data-slot="sketch-scan-pill"
            role="status"
            style={{
              left: `clamp(120px, ${Math.round(scanBox.x + scanBox.width / 2)}px, calc(100% - 120px))`,
              top: Math.max(scanBox.y - 14, 8),
            }}
          >
            <PlateAiIcon className="size-3" state="thinking" />
            {scan?.label}
          </div>
        )}

        {notice && !scanBox && (
          <div
            className="pointer-events-none absolute top-3 left-1/2 z-20 -translate-x-1/2 rounded-full bg-foreground/90 px-2.5 py-1 text-xs font-medium whitespace-nowrap text-background shadow-sm"
            role="status"
          >
            {notice}
          </div>
        )}

        {pulse && pulseBox && (
          <div
            key={pulse.key}
            className={cn(
              'pointer-events-none absolute z-20 flex -translate-x-1/2 animate-in items-center gap-1 rounded-full border border-emerald-500/40 bg-background/95 px-2 py-0.5 text-xs font-semibold whitespace-nowrap text-emerald-700 shadow-sm backdrop-blur-md duration-200 fade-in-0 zoom-in-95 dark:border-emerald-400/40 dark:text-emerald-300',
              pulseAbove && '-translate-y-full'
            )}
            data-pulse-shape-id={pulse.shapeId}
            data-slot="sketch-node-pulse"
            role="status"
            style={{
              left: `clamp(56px, ${Math.round(pulseBox.x + pulseBox.width / 2)}px, calc(100% - 56px))`,
              top: pulseInside
                ? pulseBox.y + 8
                : pulseAbove
                  ? pulseBox.y - 8
                  : pulseBox.y + pulseBox.height + 8,
            }}
          >
            <span className="size-1.5 rounded-full bg-emerald-500 dark:bg-emerald-400" />
            {pulse.label}
          </div>
        )}

        {hint && !ink && (
          <div
            className="pointer-events-auto absolute top-2 left-2.5 z-20 flex items-center gap-1 rounded-full border border-dashed border-violet-500/40 bg-background/90 py-0.5 ps-2 pe-0.5 text-[11px] font-medium text-violet-700 shadow-xs backdrop-blur-sm dark:text-violet-300"
            data-slot="sketch-hint"
          >
            <LassoIcon className="size-3" />
            Circle to make real
            <button
              aria-label="Dismiss hint"
              className="flex size-4 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
              type="button"
              onClick={onDismissHint}
              onPointerDown={(event) => event.stopPropagation()}
            >
              <XIcon className="size-2.5" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Board element with a lasso over Plate's `BoardSurface`: circle sketched
 * shapes, or press Make Real, and the board compiles them into a live block
 * right below it in the same document. From then on the two stay linked: a
 * board edit recompiles the block in the same frame, and a control used in
 * the block pulses the board shape it came from.
 */
export function SketchBoardElement(
  props: EditorElementProps<typeof BoardPlugin>
) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const { byok, notifySync, preset } = React.useContext(SketchToBlockContext);
  const boardKey = editor.key(props.element);
  const hasBlock = useEditorSelector(
    (current) =>
      current.read
        .value()
        .children.some(
          (node) => ElementApi.isElement(node) && node.type === LIVE_BLOCK_TYPE
        ),
    { dependsOn: 'structure' }
  );
  const [mode, setMode] = React.useState<'board' | 'lasso'>(() =>
    hasBlock ? 'board' : 'lasso'
  );
  const [ink, setInk] = React.useState<SketchInk | null>(null);
  const [glow, setGlow] = React.useState<readonly SketchBoardShape[]>([]);
  const [scan, setScan] = React.useState<SketchScan | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [hintDismissed, setHintDismissed] = React.useState(false);
  const [pulse, setPulse] = React.useState<SketchPulse | null>(null);
  // null links the whole board; a lasso around some shapes links just those.
  const [syncedShapeIds, setSyncedShapeIds] = React.useState<
    readonly string[] | null
  >(null);
  const busyRef = React.useRef(false);
  const mountedRef = React.useRef(true);

  const boardShapes = useEditorSelector(
    (current) =>
      boardKey ? readBoardSketchShapes(current, boardKey) : NO_SHAPES,
    { equalityFn: sameShapes }
  );
  const blockId = useEditorSelector((current) =>
    findSketchLiveBlockId(current)
  );
  // Raw node spec and record, compared by reference: sanitizing on every
  // editor change would cost more than the board itself.
  const liveSource = useEditorSelector(
    (current) => {
      const node = blockId ? current.read.nodes.byId(blockId)?.node : null;

      return blockId && node && ElementApi.isElement(node)
        ? {
            blockId,
            record: current.read.records.get(
              recordSetOf(node.stateMode),
              blockId
            ),
            spec: node.spec,
          }
        : null;
    },
    {
      equalityFn: (left, right) =>
        left === right ||
        (left?.blockId === right?.blockId &&
          left?.spec === right?.spec &&
          left?.record === right?.record),
    }
  );
  const liveState = React.useMemo(() => {
    const spec = liveSource ? sanitizeLiveBlockSpec(liveSource.spec) : null;

    return liveSource && spec
      ? {
          blockId: liveSource.blockId,
          state: mergeLiveBlockState(spec.state, liveSource.record, 1),
        }
      : null;
  }, [liveSource]);
  const compiled = React.useMemo(
    () =>
      compileSketchWithLinks(
        syncedShapeIds
          ? boardShapes.filter((shape) => syncedShapeIds.includes(shape.id))
          : boardShapes,
        preset
      ),
    [boardShapes, preset, syncedShapeIds]
  );
  const seenShapesRef = React.useRef(boardShapes);
  const seenStateRef = React.useRef(liveState);
  const linksRef = React.useRef(compiled.links);

  React.useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Board -> block, before paint. Whatever state the block holds after a
  // board edit, its own or undone with the edit, is the board's doing, so the
  // pulse effect below takes it as already seen.
  React.useLayoutEffect(() => {
    linksRef.current = compiled.links;

    if (seenShapesRef.current === boardShapes) return;
    seenShapesRef.current = boardShapes;

    if (
      blockId &&
      !readOnly &&
      syncSketchBlockSpec(editor, blockId, compiled.spec)
    ) {
      notifySync('Board -> Block');
    }
    seenStateRef.current = readLiveState(editor, blockId);
  }, [blockId, boardShapes, compiled, editor, notifySync, readOnly]);

  // Block -> board: a control used in the live block pulses its shape.
  React.useEffect(() => {
    const previous = seenStateRef.current;

    seenStateRef.current = liveState;

    if (!previous || !liveState || previous.blockId !== liveState.blockId) {
      return;
    }

    const node = editor.read.nodes.byId(liveState.blockId)?.node;
    const spec =
      node && ElementApi.isElement(node)
        ? sanitizeLiveBlockSpec(node.spec)
        : null;
    const billingOptions = spec?.elements['billing-row']?.props.options;
    const annualOptionLabel = Array.isArray(billingOptions)
      ? billingOptions.find(
          (option): option is { label?: unknown; value?: unknown } =>
            typeof option === 'object' &&
            option !== null &&
            (option as { value?: unknown }).value === 'annual'
        )?.label
      : undefined;
    const annualLabel =
      annualOptionLabel ?? spec?.elements['billing-annual']?.props.label;
    const next = pulseFor(
      previous.state,
      liveState.state,
      linksRef.current,
      typeof annualLabel === 'string' ? annualLabel : ''
    );

    if (!next) return;
    setPulse({ ...next, key: performance.now() });
    notifySync('Block -> Board');
  }, [editor, liveState, notifySync]);

  React.useEffect(() => {
    if (!pulse) return undefined;

    const timer = window.setTimeout(() => setPulse(null), PULSE_MS);

    return () => window.clearTimeout(timer);
  }, [pulse]);

  const shapesOf = () =>
    boardKey ? readBoardSketchShapes(editor, boardKey) : [];

  const flash = (message: string) => {
    setNotice(message);
    window.setTimeout(() => {
      if (!mountedRef.current) return;
      setNotice(null);
      setInk(null);
      setGlow([]);
    }, 1100);
  };

  const run = async (points: readonly BoardPlace[], sweep = false) => {
    const shapes = shapesOf();
    const selection = classifyLassoSelection(points, shapes);

    if (!selection || selection.shapes.length === 0) {
      setInk({ phase: 'miss', points });
      setGlow([]);
      flash(
        selection ? 'Nothing inside that loop' : 'Close the loop around shapes'
      );

      return;
    }

    busyRef.current = true;
    setInk({ phase: 'scan', points });
    setGlow(selection.shapes);
    setScan({
      bounds: selection.bounds,
      label: `Reading ${selection.summary}…`,
    });

    const started = performance.now();
    let spec: LiveBlockSpec = compileSketchToSpec(selection.shapes, preset);

    if (byok.enabled && byok.apiKey) {
      try {
        spec = (await requestByokSketchSpec(byok, selection.shapes)) ?? spec;
      } catch {
        setNotice('AI unavailable · used the offline compiler');
      }
    }

    await wait(Math.max(0, SCAN_MS - (performance.now() - started)));

    busyRef.current = false;

    if (!mountedRef.current) return;

    const id = insertSketchBlockIntoDocument(editor, spec);

    setSyncedShapeIds(
      sweep || selection.shapes.length === shapes.length
        ? null
        : selection.shapeIds
    );
    setMode('board');
    setScan(null);
    setInk(null);
    setGlow([]);
    window.setTimeout(() => {
      if (mountedRef.current) setNotice(null);
    }, 1600);

    if (!id) return;

    requestAnimationFrame(() => {
      document
        .querySelector(`[data-live-block-id="${id}"]`)
        ?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
  };

  const makeReal = async () => {
    if (busyRef.current || readOnly) return;

    const shapes = shapesOf();

    if (shapes.length === 0) {
      flash('Sketch something first');

      return;
    }

    const points = createLassoAround(shapes);

    busyRef.current = true;
    setInk({ phase: 'sweep', points });
    setGlow(shapes);
    await wait(SWEEP_MS);
    busyRef.current = false;

    if (mountedRef.current) await run(points, true);
  };

  const pulseShape = pulse
    ? boardShapes.find((shape) => shape.id === pulse.shapeId)
    : undefined;

  const toolbar = (
    <SketchDock
      busy={readOnly || scan !== null || ink?.phase === 'sweep'}
      mode={mode}
      onBoardTool={() => setMode('board')}
      onLasso={() => setMode('lasso')}
      onMakeReal={() => void makeReal()}
    />
  );

  return (
    <BoardSurface
      {...props}
      attributes={{ ...props.attributes, className: BOARD_SURFACE_CLASS }}
      height="clamp(256px, 35dvh, 336px)"
      messages={SKETCH_BOARD_MESSAGES}
      toolbar={toolbar}
    >
      {boardKey && (
        <SketchLassoOverlay
          active={mode === 'lasso' && !readOnly && scan === null}
          glow={glow}
          hint={!hasBlock && !hintDismissed}
          ink={ink}
          notice={notice}
          pulse={pulse && pulseShape ? { ...pulse, shape: pulseShape } : null}
          scan={scan}
          shapesOf={shapesOf}
          onDismissHint={() => setHintDismissed(true)}
          onGlow={setGlow}
          onInk={setInk}
          onRelease={(points) => {
            if (!busyRef.current) void run(points);
          }}
        />
      )}
    </BoardSurface>
  );
}

/**
 * Board with the lasso sketch surface and every board shape, plus the
 * interactive `LiveBlockKit` it compiles sketches into.
 */
export const SketchToBlockKit = [
  BoardPlugin.configure({ component: SketchBoardElement }),
  BoardNotePlugin.configure({ component: BoardNoteElement }),
  BoardTextPlugin.configure({ component: BoardTextElement }),
  BoardGeoPlugin.configure({ component: BoardGeoElement }),
  BoardArrowPlugin.configure({ component: BoardArrowElement }),
  BoardFramePlugin.configure({ component: BoardFrameElement }),
  BoardStrokePlugin.configure({ component: BoardStrokeElement }),
  ...LiveBlockKit,
];
