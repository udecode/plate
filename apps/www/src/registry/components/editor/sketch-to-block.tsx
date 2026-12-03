'use client';

import { cn } from 'cn';
import {
  WandSparklesIcon,
  CheckIcon,
  LassoIcon,
  MinusIcon,
  MousePointer2Icon,
  PenLineIcon,
  PlusIcon,
  LockIcon,
  SparklesIcon,
  SquareIcon,
  Trash2Icon,
  XIcon,
} from 'lucide-react';
import { ElementApi } from 'platejs';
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
  EditorElement,
  type EditorElementProps,
  toReactPlugin,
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
import {
  BaseSketchBlockPlugin,
  classifyLassoSelection,
  compileSketchToSpec,
  createLassoAround,
  findShapesInLasso,
  formatSketchPrice,
  insertSketchBlockIntoDocument,
  nextSketchTrackerStatus,
  readBoardSketchShapes,
  removeSketchBlockFromDocument,
  requestByokSketchSpec,
  SKETCH_BLOCK_TYPE,
  type SketchBlockSpec,
  type SketchBoardPresetId,
  type SketchBoardShape,
  type SketchBounds,
  type SketchByokConfig,
  type SketchPricingSpec,
  sketchPricingTotal,
  sketchTierMonthly,
  type SketchTrackerSpec,
  type SketchTrackerStatus,
  sketchTrackerProgress,
  sketchTrackerStatusLabel,
  updateSketchBlockSpec,
  validateSketchBlockSpec,
} from '@/registry/components/editor/sketch-to-block-engine';
import { Toolbar, ToolbarButton } from '@/registry/components/editor/toolbar';

type SketchByokState = SketchByokConfig & Readonly<{ enabled: boolean }>;

type SketchToBlockContextValue = Readonly<{
  byok: SketchByokState;
  preset: SketchBoardPresetId;
  setByok: React.Dispatch<React.SetStateAction<SketchByokState>>;
}>;

type SketchInk = Readonly<{
  phase: 'drawing' | 'miss' | 'scan' | 'sweep';
  points: readonly BoardPlace[];
}>;

type SketchScan = Readonly<{ bounds: SketchBounds; label: string }>;

const DEFAULT_BYOK: SketchByokState = {
  apiKey: '',
  enabled: false,
  endpoint: 'https://api.openai.com/v1',
  model: 'gpt-4o-mini',
};

const SketchToBlockContext = React.createContext<SketchToBlockContextValue>({
  byok: DEFAULT_BYOK,
  preset: 'pricing',
  setByok: () => {},
});

const SCAN_MS = 650;
const SWEEP_MS = 520;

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
  const value = React.useMemo(
    () => ({ byok, preset, setByok }),
    [byok, preset]
  );

  return (
    <SketchToBlockContext.Provider value={value}>
      {children}
    </SketchToBlockContext.Provider>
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
          <WandSparklesIcon className="size-3.5" />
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
  const pick = (next: 'geo' | 'pen' | 'select') => {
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
        <span className="hidden @sm:inline">Lasso</span>
      </ToolbarButton>
      <ToolbarButton
        aria-label="Box"
        className={toolClass}
        pressed={active === 'geo'}
        tooltip="Sketch a box"
        onClick={() => pick('geo')}
      >
        <SquareIcon className="size-3.5" />
        <span className="hidden @sm:inline">Box</span>
      </ToolbarButton>
      <ToolbarButton
        aria-label="Pen"
        className={toolClass}
        pressed={active === 'pen'}
        tooltip="Draw freehand"
        onClick={() => pick('pen')}
      >
        <PenLineIcon className="size-3.5" />
        <span className="hidden @sm:inline">Pen</span>
      </ToolbarButton>
      <ToolbarButton
        aria-label="Select"
        className={toolClass}
        pressed={active === 'select'}
        tooltip="Select and double-click to edit text"
        onClick={() => pick('select')}
      >
        <MousePointer2Icon className="size-3.5" />
        <span className="hidden @sm:inline">Select</span>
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
        <SparklesIcon className="size-3.5" />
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
            <SparklesIcon className="size-3 animate-pulse" />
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
 * shapes, or press Make Real, and the board compiles them into a live
 * `sketchBlock` right below it in the same document.
 */
export function SketchBoardElement(
  props: EditorElementProps<typeof BoardPlugin>
) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const { byok, preset } = React.useContext(SketchToBlockContext);
  const boardKey = editor.key(props.element);
  const [mode, setMode] = React.useState<'board' | 'lasso'>('lasso');
  const [ink, setInk] = React.useState<SketchInk | null>(null);
  const [glow, setGlow] = React.useState<readonly SketchBoardShape[]>([]);
  const [scan, setScan] = React.useState<SketchScan | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [hintDismissed, setHintDismissed] = React.useState(false);
  const busyRef = React.useRef(false);
  const mountedRef = React.useRef(true);
  const hasBlock = useEditorSelector((current) =>
    current.read
      .value()
      .children.some(
        (node) => ElementApi.isElement(node) && node.type === SKETCH_BLOCK_TYPE
      )
  );

  React.useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
    };
  }, []);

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

  const run = async (points: readonly BoardPlace[]) => {
    const selection = classifyLassoSelection(points, shapesOf());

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
    let spec: SketchBlockSpec = compileSketchToSpec(selection.shapes, preset);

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

    setScan(null);
    setInk(null);
    setGlow([]);
    window.setTimeout(() => {
      if (mountedRef.current) setNotice(null);
    }, 1600);

    if (!id) return;

    requestAnimationFrame(() => {
      document
        .querySelector(`[data-sketch-block-id="${id}"]`)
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

    if (mountedRef.current) await run(points);
  };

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
      height="clamp(296px, 41dvh, 408px)"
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

const STATUS_STYLES: Readonly<Record<SketchTrackerStatus, string>> = {
  blocked:
    'bg-rose-500/12 text-rose-700 ring-rose-500/25 dark:text-rose-300 [&>i]:bg-rose-500',
  done: 'bg-emerald-500/12 text-emerald-700 ring-emerald-500/25 dark:text-emerald-300 [&>i]:bg-emerald-500',
  in_progress:
    'bg-amber-500/14 text-amber-700 ring-amber-500/30 dark:text-amber-300 [&>i]:bg-amber-500',
  todo: 'bg-slate-500/10 text-slate-700 ring-slate-500/20 dark:text-slate-300 [&>i]:bg-slate-400',
};

const GRID_COLUMNS = ['grid-cols-1', 'grid-cols-2', 'grid-cols-3'];

function PricingBody({
  disabled,
  spec,
  onChange,
}: {
  disabled: boolean;
  spec: SketchPricingSpec;
  onChange: (updater: (spec: SketchPricingSpec) => SketchPricingSpec) => void;
}) {
  const { period, tier: selected, total } = sketchPricingTotal(spec);

  return (
    <div className="space-y-3 p-3 sm:p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          Per seat, billed {spec.billing === 'yearly' ? 'yearly' : 'monthly'}
        </p>
        <div className="flex items-center gap-2">
          {spec.annualDiscountPercent > 0 && (
            <span className="rounded-full bg-emerald-500/12 px-2 py-0.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
              Save {spec.annualDiscountPercent}%
            </span>
          )}
          <div
            className="inline-flex rounded-full border bg-muted/60 p-0.5"
            data-slot="pricing-billing-toggle"
            role="group"
            aria-label="Billing period"
          >
            {(['monthly', 'yearly'] as const).map((billing) => (
              <button
                key={billing}
                aria-pressed={spec.billing === billing}
                className="h-6 rounded-full px-2.5 text-xs font-medium text-muted-foreground transition-colors disabled:opacity-60 aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs"
                data-billing={billing}
                disabled={disabled}
                type="button"
                onClick={() => onChange((current) => ({ ...current, billing }))}
              >
                {billing === 'monthly' ? 'Monthly' : 'Yearly'}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div
        className={cn(
          'grid gap-2 sm:gap-3',
          GRID_COLUMNS[Math.min(spec.tiers.length, 3) - 1]
        )}
      >
        {spec.tiers.map((tier) => {
          const isSelected = tier.id === selected.id;
          const price = sketchTierMonthly(spec, tier);

          return (
            <button
              key={tier.id}
              aria-pressed={isSelected}
              className={cn(
                'group relative flex min-w-0 flex-col rounded-lg border bg-background p-2.5 text-start transition-[border-color,box-shadow,transform] hover:-translate-y-px hover:shadow-sm disabled:pointer-events-none sm:p-3',
                tier.highlighted &&
                  'border-violet-500/60 bg-violet-500/4 ring-1 ring-violet-500/30',
                isSelected &&
                  'border-violet-600 ring-2 ring-violet-600/70 dark:border-violet-400 dark:ring-violet-400/60'
              )}
              data-selected={isSelected || undefined}
              data-slot="pricing-tier"
              disabled={disabled}
              type="button"
              onClick={() =>
                onChange((current) => ({ ...current, selectedTierId: tier.id }))
              }
            >
              <span className="flex items-center gap-1.5">
                <span className="truncate text-sm font-semibold">
                  {tier.name}
                </span>
                {tier.badge && (
                  <span className="hidden shrink-0 rounded-full bg-violet-600 px-1.5 py-px text-xs font-semibold text-white @md:inline dark:bg-violet-500">
                    {tier.badge}
                  </span>
                )}
              </span>
              <span className="mt-1.5 flex items-baseline gap-0.5">
                <span className="text-xl font-semibold tracking-tight tabular-nums sm:text-2xl">
                  {formatSketchPrice(price)}
                </span>
                <span className="text-xs text-muted-foreground">/mo</span>
              </span>
              <span className="h-4 text-xs text-muted-foreground tabular-nums">
                {spec.billing === 'yearly' && tier.monthlyPrice > price ? (
                  <s>{formatSketchPrice(tier.monthlyPrice)}</s>
                ) : (
                  <span className="line-clamp-1">{tier.tagline}</span>
                )}
              </span>
              <span className="mt-2 flex flex-col gap-1 border-t pt-2">
                {tier.features.map((feature) => (
                  <span
                    key={feature}
                    className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground sm:text-xs"
                  >
                    <CheckIcon className="size-3 shrink-0 text-violet-600 dark:text-violet-400" />
                    <span className="truncate">{feature}</span>
                  </span>
                ))}
              </span>
              <span
                className={cn(
                  'mt-2.5 truncate rounded-md border px-2 py-1 text-center text-xs font-medium sm:text-xs',
                  tier.highlighted
                    ? 'border-transparent bg-violet-600 text-white dark:bg-violet-500'
                    : 'bg-muted/40'
                )}
              >
                {tier.ctaLabel}
              </span>
              {isSelected && (
                <span className="absolute -top-2 -right-1.5 flex size-4 items-center justify-center rounded-full bg-violet-600 text-white shadow-sm dark:bg-violet-500">
                  <CheckIcon className="size-2.5" />
                </span>
              )}
            </button>
          );
        })}
      </div>

      <div
        className="flex items-center justify-between gap-2 rounded-lg border bg-muted/40 px-2.5 py-1.5"
        data-slot="pricing-summary"
      >
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex items-center rounded-full border bg-background">
            <Button
              aria-label="Remove a seat"
              className="size-6 rounded-full"
              data-slot="pricing-seats-dec"
              disabled={disabled || spec.seats <= 1}
              size="icon-xs"
              type="button"
              variant="ghost"
              onClick={() =>
                onChange((current) => ({
                  ...current,
                  seats: current.seats - 1,
                }))
              }
            >
              <MinusIcon />
            </Button>
            <span className="w-5 text-center text-xs font-semibold tabular-nums">
              {spec.seats}
            </span>
            <Button
              aria-label="Add a seat"
              className="size-6 rounded-full"
              data-slot="pricing-seats-inc"
              disabled={disabled}
              size="icon-xs"
              type="button"
              variant="ghost"
              onClick={() =>
                onChange((current) => ({
                  ...current,
                  seats: current.seats + 1,
                }))
              }
            >
              <PlusIcon />
            </Button>
          </div>
          <span className="truncate text-xs text-muted-foreground">
            seat{spec.seats === 1 ? '' : 's'}
          </span>
        </div>
        <span
          aria-live="polite"
          className="truncate text-xs font-medium tabular-nums"
          data-slot="pricing-total"
        >
          {selected.name} · {spec.seats} seat{spec.seats === 1 ? '' : 's'} ·{' '}
          <span className="font-semibold">
            {formatSketchPrice(total)}/{period}
          </span>
        </span>
      </div>
    </div>
  );
}

function TrackerBody({
  disabled,
  spec,
  onChange,
}: {
  disabled: boolean;
  spec: SketchTrackerSpec;
  onChange: (updater: (spec: SketchTrackerSpec) => SketchTrackerSpec) => void;
}) {
  const progress = sketchTrackerProgress(spec);
  const visible = spec.items.filter((item) =>
    spec.filter === 'all'
      ? true
      : spec.filter === 'done'
        ? item.status === 'done'
        : item.status !== 'done'
  );

  return (
    <div className="space-y-3 p-3 sm:p-4">
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <span
            className="text-xs font-medium tabular-nums"
            data-slot="tracker-progress"
          >
            {progress.done} / {progress.total} shipped ·{' '}
            <span className="text-emerald-700 dark:text-emerald-300">
              {progress.percent}%
            </span>
          </span>
          <div
            aria-label="Filter tasks"
            className="inline-flex rounded-full border bg-muted/60 p-0.5"
            role="group"
          >
            {(['all', 'active', 'done'] as const).map((filter) => (
              <button
                key={filter}
                aria-pressed={spec.filter === filter}
                className="h-6 rounded-full px-2.5 text-xs font-medium text-muted-foreground capitalize transition-colors disabled:opacity-60 aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs"
                disabled={disabled}
                type="button"
                onClick={() => onChange((current) => ({ ...current, filter }))}
              >
                {filter}
              </button>
            ))}
          </div>
        </div>
        <div className="h-1.5 overflow-hidden rounded-full bg-muted">
          <div
            className="h-full rounded-full bg-emerald-500 transition-[width] duration-500 ease-out"
            style={{ width: `${progress.percent}%` }}
          />
        </div>
      </div>

      <ul className="divide-y rounded-lg border bg-background">
        {visible.map((item) => (
          <li
            key={item.id}
            className="flex items-center gap-2 px-2.5 py-2"
            data-status={item.status}
          >
            <span className="min-w-0 flex-1">
              <span
                className={cn(
                  'block truncate text-sm font-medium',
                  item.status === 'done' &&
                    'text-muted-foreground line-through decoration-muted-foreground/50'
                )}
              >
                {item.title}
              </span>
              <span className="block truncate text-xs text-muted-foreground">
                {item.owner}
                {item.eta ? ` · ${item.eta}` : ''}
              </span>
            </span>
            <button
              aria-label={`${item.title}: ${sketchTrackerStatusLabel(item.status)}. Change status`}
              className={cn(
                'inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full px-2 text-xs font-medium ring-1 transition-colors ring-inset disabled:opacity-70',
                STATUS_STYLES[item.status]
              )}
              data-slot="tracker-status"
              disabled={disabled}
              type="button"
              onClick={() =>
                onChange((current) => ({
                  ...current,
                  items: current.items.map((entry) =>
                    entry.id === item.id
                      ? {
                          ...entry,
                          status: nextSketchTrackerStatus(entry.status),
                        }
                      : entry
                  ),
                }))
              }
            >
              <i className="size-1.5 rounded-full" />
              {sketchTrackerStatusLabel(item.status)}
            </button>
          </li>
        ))}
        {visible.length === 0 && (
          <li className="px-2.5 py-3 text-center text-xs text-muted-foreground">
            Nothing here yet
          </li>
        )}
      </ul>
    </div>
  );
}

/**
 * Live block generated from a sketch. It renders only a validated spec, and
 * every control writes the spec back to the document as one undoable step.
 */
export function SketchBlockElement(
  props: EditorElementProps<typeof SketchBlockPlugin>
) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const raw = props.element.spec;
  const spec = React.useMemo(() => validateSketchBlockSpec(raw), [raw]);
  const blockId = typeof props.element.id === 'string' ? props.element.id : '';
  const disabled = readOnly || !blockId;
  const change = (updater: (spec: SketchBlockSpec) => SketchBlockSpec) => {
    if (blockId) updateSketchBlockSpec(editor, blockId, updater);
  };

  return (
    <EditorElement {...props} className="my-3">
      <div
        className="rounded-xl border bg-card text-card-foreground shadow-xs select-none [animation-duration:300ms] motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-2"
        contentEditable={false}
        data-sketch-block-id={blockId}
        data-sketch-kind={spec?.kind}
        data-slot="sketch-live-block"
      >
        <div className="flex items-center justify-between gap-2 border-b px-3 py-2 sm:px-4">
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate text-sm font-semibold tracking-tight">
              {spec?.title ?? 'Sketch block'}
            </span>
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-500/10 px-1.5 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-300">
              <span className="relative flex size-1.5">
                <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-500 opacity-60" />
                <span className="relative inline-flex size-1.5 rounded-full bg-emerald-500" />
              </span>
              Live block
            </span>
            {spec?.subtitle && (
              <span className="hidden truncate text-xs text-muted-foreground @lg:inline">
                {spec.subtitle}
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            <Popover>
              <PopoverTrigger asChild>
                <button
                  className="inline-flex h-6 items-center gap-1 rounded-full px-1.5 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
                  data-slot="sketch-csp-badge"
                  type="button"
                >
                  <LockIcon className="size-3" />
                  CSP-safe
                </button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-64 p-3 text-xs">
                <p className="font-medium">Schema-validated rendering</p>
                <p className="mt-1 text-muted-foreground">
                  This block renders a closed spec stored in the document. Every
                  field is allowlisted, stripped of markup and clamped first: no
                  eval, no raw HTML, even for AI replies.
                </p>
              </PopoverContent>
            </Popover>
            <Button
              aria-label="Remove live block"
              className="size-6 rounded-full text-muted-foreground"
              data-slot="sketch-remove"
              disabled={disabled}
              size="icon-xs"
              type="button"
              variant="ghost"
              onClick={() => removeSketchBlockFromDocument(editor, blockId)}
            >
              <Trash2Icon />
            </Button>
          </div>
        </div>

        {spec?.kind === 'pricing' && (
          <PricingBody
            disabled={disabled}
            spec={spec}
            onChange={(updater) =>
              change((current) =>
                current.kind === 'pricing' ? updater(current) : current
              )
            }
          />
        )}
        {spec?.kind === 'tracker' && (
          <TrackerBody
            disabled={disabled}
            spec={spec}
            onChange={(updater) =>
              change((current) =>
                current.kind === 'tracker' ? updater(current) : current
              )
            }
          />
        )}
        {!spec && (
          <p className="p-4 text-sm text-muted-foreground">
            This block’s spec did not validate, so nothing renders.
          </p>
        )}
      </div>
      {props.children}
    </EditorElement>
  );
}

/** React descriptor of the generated live block. */
export const SketchBlockPlugin = toReactPlugin(BaseSketchBlockPlugin);

/**
 * Board with the lasso sketch surface and every board shape, plus the live
 * block it generates below.
 */
export const SketchToBlockKit = [
  BoardPlugin.configure({ component: SketchBoardElement }),
  BoardNotePlugin.configure({ component: BoardNoteElement }),
  BoardTextPlugin.configure({ component: BoardTextElement }),
  BoardGeoPlugin.configure({ component: BoardGeoElement }),
  BoardArrowPlugin.configure({ component: BoardArrowElement }),
  BoardFramePlugin.configure({ component: BoardFrameElement }),
  BoardStrokePlugin.configure({ component: BoardStrokeElement }),
  SketchBlockPlugin.configure({ component: SketchBlockElement }),
];
