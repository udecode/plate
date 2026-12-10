'use client';

import { cn } from 'cn';
import {
  ArrowUpIcon,
  Calendar,
  ChartColumnIcon,
  CheckIcon,
  CircleIcon,
  ExternalLinkIcon,
  Grid3x3Icon,
  HashIcon,
  ImageIcon,
  MoveUpRightIcon,
  PenLineIcon,
  Rows3Icon,
  StickyNote,
  StrikethroughIcon,
  TableIcon,
  Trash2Icon,
  Undo2Icon,
  XIcon,
} from 'lucide-react';
import {
  type AgentCanvasInkSteerPacket,
  type BoardCanvasRect,
  type BoardChatPromptChip,
  type BoardFairyActionPlan,
  type InkSteerPoint,
  type InkSteerStroke,
  type InkSteerTool,
  type ScreenshotSteerSvgResult,
  applyChatTableCellEdit,
  buildBoardChatPromptChip,
  buildChatTableOverrideKey,
  buildInkSteerPacket,
  extractBoardSelectionContext,
  extractMarkdownReplyBlocks,
  extractStreamedMarkdownTables,
  planBoardFairyAction,
  renderBoardCanvasOverlaySvg,
  renderScreenshotSteerSvg,
  resolveCanvasActorColor,
} from 'platejs/ai/canvas';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';

import {
  type AgentCanvasBoard,
  type AgentCanvasBoardShape,
  type AgentCanvasChip,
  type AgentCanvasMessage,
  type AgentCanvasScreenshot,
  type AgentCanvasThread,
  AgentReplyBlock,
  evaluateChatTable,
  formatChatTableTotal,
  svgToDataUrl,
} from './agent-canvas-static';
import { RecordsPivotView, RecordsTimelineView } from './records-dataviz';
import { RecordsChartSvg } from './records-static';

/** What `InkSteerCard` hands back when the user sends a steer turn. */
export type InkSteerTurn = Readonly<{
  inkSrc: string;
  packet: AgentCanvasInkSteerPacket;
  preview: ScreenshotSteerSvgResult;
  summary: string;
  backdropSrc?: string;
}>;

const INK_TOOLS = [
  { icon: <PenLineIcon className="size-3.5" />, label: 'Pen', tool: 'pen' },
  {
    icon: <MoveUpRightIcon className="size-3.5" />,
    label: 'Arrow',
    tool: 'arrow',
  },
  {
    icon: <CircleIcon className="size-3.5" />,
    label: 'Circle',
    tool: 'circle',
  },
  {
    icon: <StrikethroughIcon className="size-3.5" />,
    label: 'Strike out',
    tool: 'scratchout',
  },
] as const;

const INK_COLORS = [
  { label: 'Red', value: '#dc2626' },
  { label: 'Blue', value: '#2563eb' },
  { label: 'Amber', value: '#d97706' },
] as const;

const INK_FALLBACK_SIZE = { height: 420, width: 720 };

function clampUnit(value: number) {
  return Math.min(1, Math.max(0, value));
}

function ellipsePoints(rect: BoardCanvasRect, pad = 0.025) {
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  const rx = rect.width / 2 + pad;
  const ry = rect.height / 2 + pad;

  return Array.from({ length: 33 }, (_, index) => {
    const angle = (index / 32) * Math.PI * 2;

    return {
      x: clampUnit(cx + rx * Math.cos(angle)),
      y: clampUnit(cy + ry * Math.sin(angle)),
    };
  });
}

function toPoint(event: React.PointerEvent<HTMLDivElement>) {
  const rect = event.currentTarget.getBoundingClientRect();

  if (rect.width === 0 || rect.height === 0) return null;

  return {
    x: clampUnit((event.clientX - rect.left) / rect.width),
    y: clampUnit((event.clientY - rect.top) / rect.height),
  };
}

function useElementSize<T extends HTMLElement>(fallback: {
  height: number;
  width: number;
}) {
  const ref = React.useRef<T>(null);
  const [size, setSize] = React.useState(fallback);

  React.useEffect(() => {
    const element = ref.current;

    if (!element || typeof ResizeObserver === 'undefined') return undefined;

    const observer = new ResizeObserver(([entry]) => {
      const width = Math.round(entry?.contentRect.width ?? 0);
      const height = Math.round(entry?.contentRect.height ?? 0);

      if (width > 0 && height > 0) setSize({ height, width });
    });

    observer.observe(element);

    return () => observer.disconnect();
  }, []);

  return [ref, size] as const;
}

/**
 * An assistant reply or UI capture with a freehand Ink layer. Marks become a
 * validated steer packet; the preview is engine-rendered vector SVG.
 */
export function InkSteerCard({
  className,
  defaultInstruction = '',
  onSteer,
  quickMarkBlockId,
  target,
}: {
  target:
    | Readonly<{ kind: 'reply'; markdown: string; title: string }>
    | Readonly<{ kind: 'screenshot'; screenshot: AgentCanvasScreenshot }>;
  className?: string;
  defaultInstruction?: string;
  quickMarkBlockId?: string;
  onSteer?: (turn: InkSteerTurn) => void;
}) {
  const [surfaceRef, size] = useElementSize<HTMLDivElement>(INK_FALLBACK_SIZE);
  const draftRef = React.useRef<InkSteerPoint[] | null>(null);
  const strokeSeq = React.useRef(0);
  const [draft, setDraft] = React.useState<readonly InkSteerPoint[] | null>(
    null
  );
  const [tool, setTool] = React.useState<InkSteerTool>('circle');
  const [color, setColor] = React.useState<string>(INK_COLORS[0].value);
  const [strokes, setStrokes] = React.useState<readonly InkSteerStroke[]>([]);
  const [instruction, setInstruction] = React.useState(defaultInstruction);
  const [sent, setSent] = React.useState<InkSteerTurn | null>(null);

  const screenshot = target.kind === 'screenshot' ? target.screenshot : null;
  const markdown = target.kind === 'reply' ? target.markdown : null;
  const title =
    target.kind === 'reply' ? target.title : target.screenshot.title;
  const blocks = React.useMemo(
    () => (markdown ? extractMarkdownReplyBlocks(markdown) : []),
    [markdown]
  );
  const inkSrc = React.useMemo(
    () =>
      svgToDataUrl(
        renderScreenshotSteerSvg({
          height: size.height,
          strokes,
          width: size.width,
        }).inkAloneSvg
      ),
    [size, strokes]
  );

  const measureBlock = (blockId: string | undefined) => {
    const surface = surfaceRef.current;
    const element = blockId
      ? surface?.querySelector<HTMLElement>(`[data-block-id="${blockId}"]`)
      : null;

    if (!surface || !element) return null;

    const outer = surface.getBoundingClientRect();
    const inner = element.getBoundingClientRect();

    if (outer.width === 0 || outer.height === 0) return null;

    return {
      height: inner.height / outer.height,
      width: inner.width / outer.width,
      x: (inner.left - outer.left) / outer.width,
      y: (inner.top - outer.top) / outer.height,
    };
  };

  const resolveBlockId = (points: readonly InkSteerPoint[]) => {
    const surface = surfaceRef.current;

    if (!surface || blocks.length === 0) return undefined;

    const outer = surface.getBoundingClientRect();
    const meanY =
      points.reduce((sum, point) => sum + point.y, 0) / points.length;
    const pageY = outer.top + meanY * outer.height;
    let best: { distance: number; id: string } | null = null;

    for (const element of surface.querySelectorAll<HTMLElement>(
      '[data-block-id]'
    )) {
      const rect = element.getBoundingClientRect();
      const distance =
        pageY < rect.top
          ? rect.top - pageY
          : pageY > rect.bottom
            ? pageY - rect.bottom
            : 0;
      const id = element.dataset.blockId;

      if (id && (!best || distance < best.distance)) best = { distance, id };
    }

    return best?.id;
  };

  const commitStroke = (
    strokeTool: InkSteerTool,
    points: readonly InkSteerPoint[],
    blockId = resolveBlockId(points)
  ) => {
    strokeSeq.current += 1;
    const stroke: InkSteerStroke = {
      ...(blockId ? { blockId } : {}),
      color,
      id: `ink-${strokeSeq.current}`,
      points,
      tool: strokeTool,
      width: strokeTool === 'scratchout' ? 4 : 3,
    };

    setStrokes((previous) => [...previous, stroke]);
    setSent(null);
  };

  const finishDraft = () => {
    const points = draftRef.current;

    draftRef.current = null;
    setDraft(null);

    if (points && points.length > 0) commitStroke(tool, points);
  };

  const quickMark = () => {
    if (screenshot) {
      commitStroke('circle', ellipsePoints(screenshot.hotspot));

      return;
    }

    const blockId =
      quickMarkBlockId ??
      blocks.find(
        (block) => block.kind === 'paragraph' || block.kind === 'list'
      )?.blockId ??
      blocks[0]?.blockId;

    commitStroke(
      'circle',
      ellipsePoints(
        measureBlock(blockId) ?? { height: 0.16, width: 0.9, x: 0.05, y: 0.3 },
        0.015
      ),
      blockId
    );
  };

  const send = () => {
    if (strokes.length === 0) return;

    const packet = buildInkSteerPacket({
      instruction,
      ...(screenshot
        ? {
            screenshotHeight: screenshot.height,
            screenshotWidth: screenshot.width,
          }
        : {}),
      strokes,
      targetKind: target.kind,
    });
    const preview = renderScreenshotSteerSvg({
      contextLabel: title,
      height: screenshot?.height ?? size.height,
      ...(screenshot ? { screenshotDataUrl: screenshot.src } : {}),
      strokes: packet.strokes,
      width: screenshot?.width ?? size.width,
    });
    const marks = `${packet.strokes.length} ${packet.strokes.length === 1 ? 'mark' : 'marks'}`;
    const layered = screenshot && !preview.embeddedScreenshot;
    const turn: InkSteerTurn = {
      ...(layered ? { backdropSrc: screenshot.src } : {}),
      inkSrc: svgToDataUrl(
        layered ? preview.inkAloneSvg : preview.inkOnContextSvg
      ),
      packet,
      preview,
      summary: `${marks} on ${title}`,
    };

    onSteer?.(turn);
    setSent(turn);
    setStrokes([]);
    setInstruction('');
  };

  return (
    <section
      className={cn(
        'flex flex-col overflow-hidden rounded-xl border border-border bg-card text-card-foreground',
        className
      )}
      data-slot="ink-steer-card"
    >
      <header className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
        <div className="me-auto min-w-0">
          <p className="truncate text-sm font-medium">{title}</p>
          <p className="text-xs text-muted-foreground">
            Draw on the {screenshot ? 'capture' : 'reply'} to steer the next
            turn
          </p>
        </div>
        <div
          aria-label="Ink tools"
          className="flex items-center gap-0.5 rounded-lg border border-border bg-background p-1"
          role="toolbar"
        >
          {INK_TOOLS.map(({ icon, label, tool: value }) => (
            <Button
              key={value}
              aria-label={label}
              aria-pressed={tool === value}
              className="size-7"
              onClick={() => setTool(value)}
              size="icon"
              title={label}
              variant={tool === value ? 'secondary' : 'ghost'}
            >
              {icon}
            </Button>
          ))}
        </div>
        <div className="flex items-center gap-1.5 px-1">
          {INK_COLORS.map((swatch) => (
            <button
              key={swatch.value}
              aria-label={`${swatch.label} ink`}
              aria-pressed={color === swatch.value}
              className={cn(
                'size-4 rounded-full ring-offset-2 ring-offset-card transition-shadow outline-none focus-visible:ring-2 focus-visible:ring-ring',
                color === swatch.value && 'ring-2 ring-foreground/50'
              )}
              onClick={() => setColor(swatch.value)}
              style={{ backgroundColor: swatch.value }}
              type="button"
            />
          ))}
        </div>
        <div className="flex items-center">
          <Button
            aria-label="Undo mark"
            className="size-7"
            disabled={strokes.length === 0}
            onClick={() => setStrokes((previous) => previous.slice(0, -1))}
            size="icon"
            title="Undo"
            variant="ghost"
          >
            <Undo2Icon className="size-3.5" />
          </Button>
          <Button
            aria-label="Clear marks"
            className="size-7"
            disabled={strokes.length === 0}
            onClick={() => setStrokes([])}
            size="icon"
            title="Clear"
            variant="ghost"
          >
            <Trash2Icon className="size-3.5" />
          </Button>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-auto bg-muted/40 p-3 sm:p-5">
        <div
          ref={surfaceRef}
          className="relative mx-auto max-w-3xl overflow-hidden rounded-lg bg-background shadow-xs ring-1 ring-border"
          data-ink-target={target.kind}
        >
          {screenshot ? (
            // oxlint-disable-next-line nextjs/no-img-element -- Copied registry UI renders caller-supplied captures without the Next image loader.
            <img
              alt={screenshot.alt}
              className="block h-auto w-full select-none"
              draggable={false}
              height={screenshot.height}
              src={screenshot.src}
              width={screenshot.width}
            />
          ) : (
            <div className="space-y-3 p-5 text-sm leading-relaxed sm:p-6">
              {blocks.map((block) => (
                <AgentReplyBlock key={block.blockId} block={block} />
              ))}
            </div>
          )}
          {/* oxlint-disable-next-line nextjs/no-img-element -- Committed marks are engine-rendered SVG shown through an inert image. */}
          <img
            alt=""
            aria-hidden
            className="pointer-events-none absolute inset-0 size-full"
            data-ink-layer={strokes.length}
            src={inkSrc}
          />
          {draft ? (
            <svg
              aria-hidden
              className="pointer-events-none absolute inset-0 size-full"
              preserveAspectRatio="none"
              viewBox={`0 0 ${size.width} ${size.height}`}
            >
              <polyline
                fill="none"
                points={draft
                  .map(
                    (point) =>
                      `${point.x * size.width},${point.y * size.height}`
                  )
                  .join(' ')}
                stroke={color}
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={3}
              />
            </svg>
          ) : null}
          <div
            aria-label={`Ink surface over ${title}`}
            className="absolute inset-0 cursor-crosshair touch-none"
            data-ink-surface=""
            onPointerCancel={finishDraft}
            onPointerDown={(event) => {
              if (event.button !== 0) return;

              const point = toPoint(event);

              if (!point) return;

              event.currentTarget.setPointerCapture(event.pointerId);
              draftRef.current = [point];
              setDraft([point]);
            }}
            onPointerMove={(event) => {
              const points = draftRef.current;
              const point = points ? toPoint(event) : null;
              const last = points?.at(-1);

              if (!points || !point || !last) return;
              if (Math.hypot(point.x - last.x, point.y - last.y) < 0.004) {
                return;
              }

              points.push(point);
              setDraft([...points]);
            }}
            onPointerUp={finishDraft}
            role="application"
          />
        </div>
      </div>

      <footer className="flex flex-col gap-2 border-t border-border p-3 sm:flex-row sm:items-center">
        <Button
          className="shrink-0"
          onClick={quickMark}
          size="sm"
          variant="outline"
        >
          <PlateAiIcon />
          {screenshot ? 'Mark the hotspot' : 'Mark key passage'}
        </Button>
        <Input
          aria-label="Steer instruction"
          className="h-8 flex-1"
          onChange={(event) => setInstruction(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') send();
          }}
          placeholder={
            screenshot
              ? 'What should change in the marked area?'
              : 'What should the agent rewrite?'
          }
          value={instruction}
        />
        <Button
          className="shrink-0"
          disabled={strokes.length === 0}
          onClick={send}
          size="sm"
        >
          <ArrowUpIcon />
          Send steer turn
        </Button>
      </footer>
      {sent ? (
        <p
          className="flex items-center gap-1.5 border-t border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
          role="status"
        >
          <CheckIcon className="size-3.5 text-emerald-600 dark:text-emerald-400" />
          Sent {sent.summary}
        </p>
      ) : null}
    </section>
  );
}

const BOARD_FAIRY_MOVES = [
  { action: 'cluster', actor: 'agent:pip', fairy: 'Pip', label: 'Cluster' },
  { action: 'connect', actor: 'agent:milo', fairy: 'Milo', label: 'Connect' },
  {
    action: 'compare-matrix',
    actor: 'agent:sera',
    fairy: 'Sera',
    label: 'Compare',
  },
  {
    action: 'summarize-to-doc',
    actor: 'agent:sera',
    fairy: 'Sera',
    label: 'Summarize',
  },
] as const;

const NOTE_TONES = {
  amber:
    'border-amber-300/70 bg-amber-50 text-amber-950 dark:border-amber-400/30 dark:bg-amber-400/10 dark:text-amber-50',
  emerald:
    'border-emerald-300/70 bg-emerald-50 text-emerald-950 dark:border-emerald-400/30 dark:bg-emerald-400/10 dark:text-emerald-50',
  rose: 'border-rose-300/70 bg-rose-50 text-rose-950 dark:border-rose-400/30 dark:bg-rose-400/10 dark:text-rose-50',
  sky: 'border-sky-300/70 bg-sky-50 text-sky-950 dark:border-sky-400/30 dark:bg-sky-400/10 dark:text-sky-50',
  violet:
    'border-violet-300/70 bg-violet-50 text-violet-950 dark:border-violet-400/30 dark:bg-violet-400/10 dark:text-violet-50',
} as const;

type BoardArrow = Readonly<{
  from: string;
  id: string;
  to: string;
  label?: string;
}>;

function applyFairyOps(
  shapes: readonly AgentCanvasBoardShape[],
  arrows: readonly BoardArrow[],
  ops: BoardFairyActionPlan['ops'],
  runId: string
) {
  const nextShapes = [...shapes];
  const nextArrows = [...arrows];
  const frames = new Map<string, AgentCanvasBoardShape>();

  for (const op of ops) {
    const id = `${runId}-${op.op === 'move_to_frame' ? op.shapeId : op.ref.slice(1)}`;

    if (op.op === 'create_frame') {
      const frame: AgentCanvasBoardShape = {
        height: op.height,
        id,
        text: op.label,
        type: 'boardFrame',
        width: op.width,
        x: op.x,
        y: op.y,
      };

      frames.set(op.ref, frame);
      nextShapes.push(frame);
    } else if (op.op === 'move_to_frame') {
      const frame = frames.get(op.frameRef);
      const index = nextShapes.findIndex((shape) => shape.id === op.shapeId);
      const shape = nextShapes[index];

      if (frame && shape) {
        nextShapes[index] = {
          ...shape,
          frame: frame.id,
          x: frame.x + op.x,
          y: frame.y + op.y,
        };
      }
    } else if (op.op === 'create_arrow') {
      nextArrows.push({
        from: op.fromShapeId,
        id,
        ...(op.label ? { label: op.label } : {}),
        to: op.toShapeId,
      });
    } else {
      const frame = op.frameRef ? frames.get(op.frameRef) : undefined;

      nextShapes.push({
        ...(frame ? { frame: frame.id } : {}),
        height: 64,
        id,
        text: op.text,
        tone: 'sky',
        type: 'boardNote',
        width: 184,
        x: (frame?.x ?? 0) + op.x,
        y: (frame?.y ?? 0) + op.y,
      });
    }
  }

  return { arrows: nextArrows, shapes: nextShapes };
}

/**
 * A spatial board docked beside chat: select notes, send a fairy to cluster,
 * connect, compare or summarize them, and cite the selection into chat.
 */
export function BoardChatDock({
  board,
  className,
  onCite,
}: {
  board: AgentCanvasBoard;
  className?: string;
  onCite?: (chip: AgentCanvasChip, prompt: BoardChatPromptChip) => void;
}) {
  const markerId = `board-arrow-${React.useId().replace(/[^\w-]/g, '')}`;
  const runSeq = React.useRef(0);
  const [shapes, setShapes] = React.useState(board.shapes);
  const [arrows, setArrows] = React.useState<readonly BoardArrow[]>([]);
  const [selected, setSelected] = React.useState<readonly string[]>(
    board.selectedShapeIds ?? []
  );
  const [plan, setPlan] = React.useState<BoardFairyActionPlan | null>(null);
  const [overlayLive, setOverlayLive] = React.useState(false);
  const [citedLabel, setCitedLabel] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!plan || !overlayLive) return undefined;

    const timer = window.setTimeout(
      () => setOverlayLive(false),
      plan.overlay.ttlMs
    );

    return () => window.clearTimeout(timer);
  }, [overlayLive, plan]);

  const overlaySrc = React.useMemo(
    () =>
      plan
        ? svgToDataUrl(
            renderBoardCanvasOverlaySvg([plan.overlay], {
              height: board.height,
              width: board.width,
            })
          )
        : null,
    [board.height, board.width, plan]
  );

  const readSelection = () =>
    extractBoardSelectionContext({
      boardId: board.boardId,
      ...(selected.length > 0 ? { selectedShapeIds: selected } : {}),
      shapes,
    });

  const runFairy = (move: (typeof BOARD_FAIRY_MOVES)[number]) => {
    runSeq.current += 1;
    const next = planBoardFairyAction({
      action: move.action,
      actor: move.actor,
      context: readSelection(),
      fairyName: move.fairy,
    });
    const applied = applyFairyOps(
      shapes,
      arrows,
      next.ops,
      `${move.fairy.toLowerCase()}-${runSeq.current}`
    );

    setShapes(applied.shapes);
    setArrows(applied.arrows);
    setPlan(next);
    setOverlayLive(true);
  };

  const cite = () => {
    const context = readSelection();
    const prompt = buildBoardChatPromptChip(context);

    onCite?.(
      {
        detail: prompt.markdownRef,
        id: prompt.chipId,
        kind: 'board',
        label: prompt.label,
        lines: context.shapes.map((shape) => shape.text),
      },
      prompt
    );
    setCitedLabel(prompt.label);
  };

  const toggle = (id: string) => {
    setCitedLabel(null);
    setSelected((previous) =>
      previous.includes(id)
        ? previous.filter((item) => item !== id)
        : [...previous, id]
    );
  };

  const byId = new Map(shapes.map((shape) => [shape.id, shape]));
  const ordered = [
    ...shapes.filter((shape) => shape.type === 'boardFrame'),
    ...shapes.filter((shape) => shape.type !== 'boardFrame'),
  ];
  const box = (shape: AgentCanvasBoardShape) => ({
    height: `${(shape.height / board.height) * 100}%`,
    left: `${(shape.x / board.width) * 100}%`,
    top: `${(shape.y / board.height) * 100}%`,
    width: `${(shape.width / board.width) * 100}%`,
  });

  return (
    <section
      className={cn(
        'flex flex-col overflow-hidden rounded-xl border border-border bg-card text-card-foreground',
        className
      )}
      data-slot="board-chat-dock"
    >
      <header className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
        <div className="me-auto min-w-0">
          <p className="truncate text-sm font-medium">{board.title}</p>
          <p className="text-xs text-muted-foreground">
            {selected.length > 0
              ? `${selected.length} selected`
              : 'Nothing selected: fairies read the whole board'}
          </p>
        </div>
        {selected.length > 0 ? (
          <Button onClick={() => setSelected([])} size="sm" variant="ghost">
            Clear selection
          </Button>
        ) : null}
        <Button onClick={cite} size="sm" variant="outline">
          <HashIcon />
          Cite cluster to chat
        </Button>
      </header>

      <div
        aria-label="Fairies"
        className="flex flex-wrap gap-1.5 border-b border-border bg-muted/30 px-3 py-2"
        role="toolbar"
      >
        {BOARD_FAIRY_MOVES.map((move) => (
          <Button
            key={move.action}
            className="h-7 gap-1.5 px-2 text-xs"
            onClick={() => runFairy(move)}
            size="sm"
            variant="ghost"
          >
            <span
              aria-hidden
              className="flex size-4 items-center justify-center rounded-full text-[9px] font-semibold text-white"
              style={{ backgroundColor: resolveCanvasActorColor(move.actor) }}
            >
              {move.fairy[0]}
            </span>
            <span className="font-medium">{move.fairy}</span>
            <span className="text-muted-foreground">{move.label}</span>
          </Button>
        ))}
      </div>

      <div className="flex min-h-0 flex-1 overflow-auto p-3 sm:p-4">
        <div
          className="relative min-h-full w-full min-w-[520px] overflow-hidden rounded-lg border border-border bg-background bg-[radial-gradient(circle,var(--border)_1px,transparent_1px)] bg-size-[20px_20px]"
          data-board-id={board.boardId}
          style={{ aspectRatio: `${board.width} / ${board.height}` }}
        >
          <svg
            aria-hidden
            className="pointer-events-none absolute inset-0 size-full text-muted-foreground"
            viewBox={`0 0 ${board.width} ${board.height}`}
          >
            <defs>
              <marker
                id={markerId}
                markerHeight="8"
                markerWidth="8"
                orient="auto-start-reverse"
                refX="7"
                refY="4"
              >
                <path d="M0,0 L8,4 L0,8 z" fill="currentColor" />
              </marker>
            </defs>
            {arrows.map((arrow) => {
              const from = byId.get(arrow.from);
              const to = byId.get(arrow.to);

              if (!from || !to) return null;

              return (
                <line
                  key={arrow.id}
                  data-board-arrow={arrow.id}
                  markerEnd={`url(#${markerId})`}
                  stroke="currentColor"
                  strokeWidth={1.5}
                  x1={from.x + from.width / 2}
                  x2={to.x + to.width / 2}
                  y1={from.y + from.height / 2}
                  y2={to.y + to.height / 2}
                />
              );
            })}
          </svg>
          {ordered.map((shape) => {
            const isSelected = selected.includes(shape.id);

            if (shape.type === 'boardFrame') {
              return (
                <button
                  key={shape.id}
                  aria-pressed={isSelected}
                  className={cn(
                    'absolute rounded-xl border border-dashed border-foreground/25 bg-foreground/[0.03] text-start transition-[left,top,width,height] duration-500 ease-out motion-reduce:transition-none',
                    isSelected && 'border-primary ring-2 ring-primary/30'
                  )}
                  data-board-shape={shape.id}
                  onClick={() => toggle(shape.id)}
                  style={box(shape)}
                  type="button"
                >
                  <span className="absolute top-1.5 left-2.5 truncate text-[11px] font-medium text-muted-foreground">
                    {shape.text}
                  </span>
                </button>
              );
            }

            return (
              <button
                key={shape.id}
                aria-pressed={isSelected}
                className={cn(
                  'absolute overflow-hidden rounded-md border px-2 py-1.5 text-start text-[11px] leading-[1.3] shadow-xs transition-[left,top,box-shadow] duration-500 ease-out outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none',
                  NOTE_TONES[shape.tone ?? 'amber'],
                  isSelected && 'ring-2 ring-primary'
                )}
                data-board-shape={shape.id}
                onClick={() => toggle(shape.id)}
                style={box(shape)}
                type="button"
              >
                <span className="line-clamp-4">{shape.text}</span>
              </button>
            );
          })}
          {overlaySrc ? (
            // oxlint-disable-next-line nextjs/no-img-element -- The fairy overlay is engine-rendered SVG shown through an inert image.
            <img
              alt=""
              aria-hidden
              className={cn(
                'pointer-events-none absolute inset-0 size-full transition-opacity duration-700',
                overlayLive ? 'opacity-100' : 'opacity-0'
              )}
              data-board-overlay={plan?.actor}
              src={overlaySrc}
            />
          ) : null}
        </div>
      </div>

      {plan || citedLabel ? (
        <footer
          className="space-y-2 border-t border-border bg-muted/30 px-3 py-2.5 text-xs"
          role="status"
        >
          {plan ? (
            <div className="space-y-1.5">
              <p className="flex items-center gap-1.5 font-medium">
                <PlateAiIcon className="size-3.5 text-muted-foreground" />
                {plan.overlay.label}
              </p>
              {plan.action === 'summarize-to-doc' ? (
                <div className="space-y-1 text-muted-foreground">
                  {extractMarkdownReplyBlocks(plan.summaryMarkdown).map(
                    (block) => (
                      <AgentReplyBlock key={block.blockId} block={block} />
                    )
                  )}
                </div>
              ) : null}
            </div>
          ) : null}
          {citedLabel ? (
            <p className="flex items-center gap-1.5 text-muted-foreground">
              <CheckIcon className="size-3.5 text-emerald-600 dark:text-emerald-400" />
              Cited {citedLabel} in the composer
            </p>
          ) : null}
        </footer>
      ) : null}
    </section>
  );
}

const TABLE_VIEWS = [
  {
    icon: <Rows3Icon className="size-3.5" />,
    label: 'Ledger',
    value: 'ledger',
  },
  {
    icon: <Calendar className="size-3.5" />,
    label: 'Timeline',
    value: 'timeline',
  },
  {
    icon: <ChartColumnIcon className="size-3.5" />,
    label: 'Chart',
    value: 'chart',
  },
  {
    icon: <Grid3x3Icon className="size-3.5" />,
    label: 'Pivot',
    value: 'pivot',
  },
] as const;

type ChatTableEdit = Readonly<{
  after: string;
  before: string;
  column: string;
  key: string;
  row: string;
}>;

/**
 * Upgrades a streamed Markdown table into a live artifact: click a cell to
 * edit it, and the exact-decimal totals, Timeline, Chart and Pivot follow.
 */
export function ChatTableArtifact({
  className,
  defaultView = 'ledger',
  markdown,
  onShare,
  streaming = false,
  tableIndex = 0,
  title = 'Table',
}: {
  markdown: string;
  className?: string;
  defaultView?: (typeof TABLE_VIEWS)[number]['value'];
  streaming?: boolean;
  tableIndex?: number;
  title?: string;
  onShare?: (chip: AgentCanvasChip) => void;
}) {
  const [overrides, setOverrides] = React.useState<
    Readonly<Record<string, string>>
  >({});
  const [view, setView] = React.useState(defaultView);
  const [editing, setEditing] = React.useState<{
    col: number;
    row: number;
  } | null>(null);
  const [draft, setDraft] = React.useState('');
  const [edits, setEdits] = React.useState<readonly ChatTableEdit[]>([]);
  const [activeBar, setActiveBar] = React.useState<number | null>(null);

  const table = React.useMemo(
    () =>
      extractStreamedMarkdownTables(markdown, {
        flush: !streaming,
        overrides,
      })[tableIndex],
    [markdown, overrides, streaming, tableIndex]
  );
  const model = React.useMemo(
    () => (table ? evaluateChatTable(table) : null),
    [table]
  );
  const timelineConfig = React.useMemo(
    () =>
      model?.views.timeline
        ? { ...model.views.timeline, zoom: 'week' as const }
        : null,
    [model]
  );

  if (!table || !model) {
    return (
      <section
        className={cn(
          'flex min-h-48 items-center justify-center rounded-xl border border-dashed border-border bg-card p-6 text-sm text-muted-foreground',
          className
        )}
        data-slot="chat-table-artifact"
      >
        The table opens here as soon as its header streams in.
      </section>
    );
  }

  const summaryColumns = table.columns.filter(
    (column) => column.summaryFormula
  );
  const available = {
    chart: model.chart !== null,
    ledger: true,
    pivot: model.views.pivot !== undefined,
    timeline: timelineConfig !== null,
  };
  const activeView = available[view] ? view : 'ledger';

  const commit = () => {
    if (!editing) return;

    const before = table.rows[editing.row]?.[editing.col] ?? '';
    const value = draft.trim();

    setEditing(null);

    if (value === before) return;

    const { overrideKey } = applyChatTableCellEdit(table, {
      colIndex: editing.col,
      rowIndex: editing.row,
      value,
    });

    if (!overrideKey) return;

    setOverrides((previous) => ({ ...previous, [overrideKey]: value }));
    setEdits((previous) => [
      ...previous.filter((edit) => edit.key !== overrideKey),
      {
        after: value,
        before:
          previous.find((edit) => edit.key === overrideKey)?.before ?? before,
        column: table.headers[editing.col] ?? '',
        key: overrideKey,
        row: table.rows[editing.row]?.[0] ?? `Row ${editing.row + 1}`,
      },
    ]);
  };

  const share = () => {
    const totals = summaryColumns
      .map(
        (column) =>
          `${column.header} ${formatChatTableTotal(model.totalDisplay(column.index), column)}`
      )
      .join(' · ');

    onShare?.({
      detail: totals,
      id: `${table.id}-${edits.map((edit) => `${edit.key}=${edit.after}`).join('|')}`,
      kind: 'table',
      label: `${title} · ${edits.length} ${edits.length === 1 ? 'edit' : 'edits'}`,
      lines: edits.map(
        (edit) => `${edit.row} ${edit.column}: ${edit.before} → ${edit.after}`
      ),
    });
    setEdits([]);
  };

  const headline = summaryColumns[0];

  return (
    <section
      className={cn(
        'flex flex-col overflow-hidden rounded-xl border border-border bg-card text-card-foreground',
        className
      )}
      data-slot="chat-table-artifact"
      data-streaming={streaming || undefined}
    >
      <header className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
        <div className="me-auto min-w-0">
          <p className="truncate text-sm font-medium">{title}</p>
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            {streaming ? (
              <span
                aria-hidden
                className="size-1.5 animate-pulse rounded-full bg-emerald-500"
              />
            ) : null}
            {table.rows.length} rows
            {streaming ? ' · streaming' : ''}
            {headline
              ? ` · ${headline.header} ${formatChatTableTotal(model.totalDisplay(headline.index), headline)}`
              : ''}
          </p>
        </div>
        <div
          aria-label="Table views"
          className="flex items-center gap-0.5 rounded-lg border border-border bg-background p-1"
          role="tablist"
        >
          {TABLE_VIEWS.map(({ icon, label, value }) => (
            <Button
              key={value}
              aria-selected={activeView === value}
              className="h-7 gap-1 px-2 text-xs"
              disabled={!available[value]}
              onClick={() => setView(value)}
              role="tab"
              size="sm"
              variant={activeView === value ? 'secondary' : 'ghost'}
            >
              {icon}
              <span className="max-sm:sr-only">{label}</span>
            </Button>
          ))}
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-auto">
        {activeView === 'ledger' ? (
          <table
            className="w-full text-left text-sm"
            data-chat-table={table.id}
          >
            <thead className="sticky top-0 bg-muted/60 text-xs text-muted-foreground backdrop-blur">
              <tr>
                {table.columns.map((column) => (
                  <th
                    key={column.slug}
                    className={cn(
                      'px-3 py-2 font-medium whitespace-nowrap',
                      column.summaryFormula && 'text-right'
                    )}
                    scope="col"
                  >
                    {column.header}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {table.rows.map((row, rowIndex) => (
                <tr
                  key={table.rowIds[rowIndex]}
                  className="border-t border-border"
                >
                  {table.columns.map((column) => {
                    const cell = row[column.index] ?? '';
                    const isEditing =
                      editing?.row === rowIndex && editing.col === column.index;
                    const edited = Object.hasOwn(
                      overrides,
                      buildChatTableOverrideKey(
                        table.index,
                        rowIndex,
                        column.slug
                      )
                    );

                    return (
                      <td
                        key={column.slug}
                        className={cn(
                          'p-0.5 whitespace-nowrap tabular-nums',
                          column.summaryFormula && 'text-right'
                        )}
                      >
                        {isEditing ? (
                          <Input
                            ref={(element) => element?.focus()}
                            aria-label={`${column.header} for ${row[0] ?? `row ${rowIndex + 1}`}`}
                            className={cn(
                              'h-8 min-w-24',
                              column.summaryFormula && 'text-right'
                            )}
                            onBlur={commit}
                            onChange={(event) => setDraft(event.target.value)}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter') commit();
                              if (event.key === 'Escape') setEditing(null);
                            }}
                            value={draft}
                          />
                        ) : (
                          <button
                            aria-label={`Edit ${column.header} for ${row[0] ?? `row ${rowIndex + 1}`}`}
                            className={cn(
                              'w-full rounded-md px-2.5 py-1.5 text-inherit outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring',
                              column.summaryFormula
                                ? 'text-right'
                                : 'text-left',
                              edited &&
                                'bg-amber-500/10 text-amber-900 dark:text-amber-200'
                            )}
                            data-edited={edited || undefined}
                            onClick={() => {
                              setDraft(cell);
                              setEditing({ col: column.index, row: rowIndex });
                            }}
                            type="button"
                          >
                            {cell || ' '}
                          </button>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
            {summaryColumns.length > 0 ? (
              <tfoot>
                <tr className="border-t-2 border-border bg-muted/40 font-medium">
                  {table.columns.map((column) => (
                    <td
                      key={column.slug}
                      className={cn(
                        'px-3 py-2 whitespace-nowrap tabular-nums',
                        column.summaryFormula && 'text-right'
                      )}
                      data-chat-table-total={
                        column.summaryFormula ? column.slug : undefined
                      }
                    >
                      {column.summaryFormula
                        ? formatChatTableTotal(
                            model.totalDisplay(column.index),
                            column
                          )
                        : column.index === 0
                          ? 'Total'
                          : ''}
                    </td>
                  ))}
                </tr>
              </tfoot>
            ) : null}
          </table>
        ) : null}
        {activeView === 'chart' && model.chart ? (
          <div className="p-4" data-chat-table-view="chart">
            <RecordsChartSvg
              activeIndex={activeBar}
              className="h-auto w-full"
              height={300}
              onSelectIndex={setActiveBar}
              projection={model.chart}
              title={`${table.columns.find((column) => column.slug === model.chart?.yField)?.header ?? 'Total'} by ${table.columns.find((column) => column.slug === model.chart?.xField)?.header ?? 'row'}`}
              width={720}
            />
          </div>
        ) : null}
        {activeView === 'timeline' && timelineConfig ? (
          <div className="p-3" data-chat-table-view="timeline">
            <RecordsTimelineView config={timelineConfig} rows={model.rows} />
          </div>
        ) : null}
        {activeView === 'pivot' && model.views.pivot ? (
          <div className="p-3" data-chat-table-view="pivot">
            <RecordsPivotView
              columnLabels={model.columnLabels}
              config={model.views.pivot}
              rows={model.rows}
            />
          </div>
        ) : null}
      </div>

      {edits.length > 0 ? (
        <footer className="flex flex-wrap items-center gap-2 border-t border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
          <span className="me-auto">
            {edits.length} {edits.length === 1 ? 'edit' : 'edits'} since the
            agent's reply
          </span>
          {onShare ? (
            <Button className="h-7 text-xs" onClick={share} size="sm">
              <ExternalLinkIcon />
              Share edits to chat
            </Button>
          ) : null}
        </footer>
      ) : null}
    </section>
  );
}

const CANVAS_TABS = [
  {
    icon: <PenLineIcon className="size-3.5" />,
    label: 'Ink Steer',
    value: 'ink',
  },
  {
    icon: <StickyNote className="size-3.5" />,
    label: 'Board & Fairies',
    value: 'board',
  },
  {
    icon: <TableIcon className="size-3.5" />,
    label: 'Live Table',
    value: 'table',
  },
] as const;

const STREAM_CHARS = 28;
const STREAM_TICK_MS = 32;

function hasTable(message: AgentCanvasMessage) {
  return extractMarkdownReplyBlocks(message.text).some(
    (block) => block.kind === 'table'
  );
}

function tableTitle(text: string) {
  const blocks = extractMarkdownReplyBlocks(text);
  const tableAt = blocks.findIndex((block) => block.kind === 'table');
  const heading = blocks
    .slice(0, Math.max(0, tableAt))
    .findLast((block) => block.kind === 'heading');

  return heading ? heading.text.replace(/^#{1,6}\s+/, '') : 'Table';
}

function composeAgentReply(chips: readonly AgentCanvasChip[]) {
  const blocks: string[] = [];

  for (const chip of chips) {
    if (chip.kind === 'ink') {
      blocks.push(
        `Read your ink: ${chip.label}. I'll change only what you marked${chip.detail ? ` (“${chip.detail}”)` : ''} and keep the rest of the plan as is.`
      );
    } else if (chip.kind === 'board') {
      blocks.push(
        `Pulled **${chip.label}** from the board into context:`,
        (chip.lines ?? []).map((line) => `- ${line}`).join('\n')
      );
    } else {
      blocks.push(
        `Updated the plan to your numbers: ${chip.detail ?? chip.label}.`,
        (chip.lines ?? []).map((line) => `- ${line}`).join('\n')
      );
    }
  }

  if (blocks.length === 0) {
    blocks.push(
      "Noted. I'll fold that into the launch plan and flag anything that moves the budget."
    );
  }

  return blocks.filter(Boolean).join('\n\n');
}

function prefersReducedMotion() {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function ChipCard({
  chip,
  onRemove,
}: {
  chip: AgentCanvasChip;
  onRemove?: () => void;
}) {
  const icon =
    chip.kind === 'board' ? (
      <HashIcon className="size-3.5" />
    ) : chip.kind === 'table' ? (
      <TableIcon className="size-3.5" />
    ) : (
      <ImageIcon className="size-3.5" />
    );

  return (
    <div
      className="flex max-w-full min-w-0 items-center gap-2 rounded-lg border border-border bg-card py-1 ps-1 pe-2 text-xs text-card-foreground"
      data-chip-kind={chip.kind}
    >
      {chip.inkSrc ? (
        <span className="relative h-8 w-12 shrink-0 overflow-hidden rounded-md bg-muted ring-1 ring-border">
          {chip.backdropSrc ? (
            // oxlint-disable-next-line nextjs/no-img-element -- Chip thumbnails reuse the capture already on the page.
            <img
              alt=""
              className="absolute inset-0 size-full object-cover"
              src={chip.backdropSrc}
            />
          ) : null}
          {/* oxlint-disable-next-line nextjs/no-img-element -- Engine-rendered ink SVG shown through an inert image. */}
          <img
            alt=""
            className="absolute inset-0 size-full object-cover"
            src={chip.inkSrc}
          />
        </span>
      ) : (
        <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
          {icon}
        </span>
      )}
      <span className="min-w-0">
        <span className="block truncate font-medium">{chip.label}</span>
        {chip.detail ? (
          <span className="block truncate text-muted-foreground">
            {chip.detail}
          </span>
        ) : null}
      </span>
      {onRemove ? (
        <button
          aria-label={`Remove ${chip.label}`}
          className="ms-1 rounded p-0.5 text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          onClick={onRemove}
          type="button"
        >
          <XIcon className="size-3" />
        </button>
      ) : null}
    </div>
  );
}

/**
 * A chat thread beside a three-mode canvas: steer replies and UI captures
 * with Ink, send board fairies and cite clusters, and edit streamed tables
 * live. Every artifact hands context back to the chat composer.
 */
export function AgentCanvasWorkspace({
  className,
  defaultTab = 'table',
  playback = true,
  thread,
}: {
  thread: AgentCanvasThread;
  className?: string;
  defaultTab?: (typeof CANVAS_TABS)[number]['value'];
  playback?: boolean;
}) {
  const listRef = React.useRef<HTMLOListElement>(null);
  const turnSeq = React.useRef(0);
  // oxlint-disable-next-line react-doctor/no-derived-useState -- The thread seeds a live chat session; a host loads another thread by remounting with a new key.
  const [messages, setMessages] = React.useState(thread.messages);
  const [stream, setStream] = React.useState<{
    id: string;
    shown: number;
  } | null>(() => {
    const last = thread.messages.at(-1);

    return playback && last?.role === 'assistant'
      ? { id: last.id, shown: 0 }
      : null;
  });
  const [tab, setTab] = React.useState(defaultTab);
  const [inkTarget, setInkTarget] = React.useState<'reply' | 'screenshot'>(
    'screenshot'
  );
  const [tableMessageId, setTableMessageId] = React.useState(
    () => thread.messages.findLast(hasTable)?.id ?? null
  );
  const [composerChips, setComposerChips] = React.useState<
    readonly AgentCanvasChip[]
  >([]);
  const [draft, setDraft] = React.useState('');

  React.useEffect(() => {
    if (!stream) return undefined;

    const length =
      messages.find((item) => item.id === stream.id)?.text.length ?? 0;
    const timer = window.setTimeout(() => {
      const shown = stream.shown + STREAM_CHARS;

      setStream(
        shown >= length || prefersReducedMotion()
          ? null
          : { id: stream.id, shown }
      );
    }, STREAM_TICK_MS);

    return () => window.clearTimeout(timer);
  }, [messages, stream]);

  React.useEffect(() => {
    const list = listRef.current;

    if (list) list.scrollTop = list.scrollHeight;
  }, [messages.length, stream]);

  const visibleText = (message: AgentCanvasMessage) =>
    stream?.id === message.id
      ? message.text.slice(0, stream.shown)
      : message.text;

  const agentName =
    thread.messages.findLast((message) => message.role === 'assistant')
      ?.author ?? 'Agent';
  const steerMessage =
    messages.find((message) => message.id === thread.steerMessageId) ??
    messages.find(
      (message) => message.role === 'assistant' && !hasTable(message)
    );
  const tableMessage = messages.find(
    (message) => message.id === tableMessageId
  );

  const sendTurn = (text: string, chips: readonly AgentCanvasChip[]) => {
    turnSeq.current += 1;
    const replyId = `turn-${turnSeq.current}-reply`;

    setMessages((previous) => [
      ...previous,
      {
        author: 'You',
        chips,
        id: `turn-${turnSeq.current}-ask`,
        role: 'user',
        text,
      },
      {
        author: agentName,
        id: replyId,
        role: 'assistant',
        text: composeAgentReply(chips),
      },
    ]);

    if (playback && !prefersReducedMotion()) {
      setStream({ id: replyId, shown: 0 });
    }
  };

  const addChip = (chip: AgentCanvasChip) => {
    setComposerChips((previous) =>
      previous.some((item) => item.id === chip.id)
        ? previous
        : [...previous, chip]
    );
  };

  const submit = () => {
    const text = draft.trim();

    if (!text && composerChips.length === 0) return;

    sendTurn(text, composerChips);
    setDraft('');
    setComposerChips([]);
  };

  return (
    <div
      className={cn(
        'flex flex-col overflow-hidden rounded-xl border border-border bg-background text-foreground shadow-xs lg:h-[min(880px,calc(100dvh-2rem))]',
        className
      )}
      data-slot="agent-canvas-workspace"
    >
      <header className="flex h-12 shrink-0 items-center gap-3 border-b border-border px-4">
        <div className="me-auto flex min-w-0 items-baseline gap-2">
          <h2 className="truncate text-sm font-semibold">{thread.title}</h2>
          {thread.subtitle ? (
            <p className="hidden truncate text-xs text-muted-foreground sm:block">
              {thread.subtitle}
            </p>
          ) : null}
        </div>
        {thread.participants ? (
          <div aria-label="People in this thread" className="flex -space-x-1.5">
            {thread.participants.map((name) => (
              <span
                key={name}
                className="flex size-6 items-center justify-center rounded-full border-2 border-background bg-muted text-[10px] font-medium text-muted-foreground"
                title={name}
              >
                {name
                  .split(' ')
                  .map((part) => part[0])
                  .join('')
                  .slice(0, 2)}
              </span>
            ))}
          </div>
        ) : null}
      </header>

      <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[minmax(0,34fr)_minmax(0,66fr)]">
        <section
          aria-label="Chat"
          className="flex max-h-[34rem] min-h-0 min-w-0 flex-col border-b border-border lg:max-h-none lg:border-e lg:border-b-0"
        >
          <ol
            ref={listRef}
            className="min-h-0 flex-1 space-y-5 overflow-y-auto px-4 py-4"
          >
            {messages.map((message) => {
              const text = visibleText(message);

              if (message.role === 'user') {
                return (
                  <li
                    key={message.id}
                    className="flex flex-col items-end gap-1.5"
                    data-message-role="user"
                  >
                    <span className="text-[11px] text-muted-foreground">
                      {message.author}
                      {message.time ? ` · ${message.time}` : ''}
                    </span>
                    {message.chips?.map((chip) => (
                      <ChipCard key={chip.id} chip={chip} />
                    ))}
                    {text ? (
                      <p className="max-w-[92%] rounded-2xl rounded-se-sm bg-primary px-3 py-2 text-sm text-primary-foreground">
                        {text}
                      </p>
                    ) : null}
                  </li>
                );
              }

              const blocks = extractMarkdownReplyBlocks(text);
              const streamingThis = stream?.id === message.id;

              return (
                <li
                  key={message.id}
                  className="flex gap-2.5"
                  data-message-role="assistant"
                >
                  <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-foreground text-background">
                    <PlateAiIcon
                      className="size-3.5"
                      state={streamingThis ? 'writing' : 'idle'}
                      still={!streamingThis}
                    />
                  </span>
                  <div className="min-w-0 flex-1 space-y-2 text-sm leading-relaxed">
                    <span className="text-[11px] text-muted-foreground">
                      {message.author}
                      {message.time ? ` · ${message.time}` : ''}
                    </span>
                    {blocks.map((block) => {
                      if (block.kind !== 'table') {
                        return (
                          <AgentReplyBlock key={block.blockId} block={block} />
                        );
                      }

                      const [table] = extractStreamedMarkdownTables(
                        block.text,
                        {
                          flush: !streamingThis,
                        }
                      );
                      const open =
                        tab === 'table' && tableMessageId === message.id;

                      return (
                        <button
                          key={block.blockId}
                          className={cn(
                            'flex w-full items-center gap-3 rounded-lg border border-border bg-card p-2.5 text-start transition-colors outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring',
                            open && 'border-primary/40 bg-primary/5'
                          )}
                          data-table-pill={message.id}
                          onClick={() => {
                            setTableMessageId(message.id);
                            setTab('table');
                          }}
                          type="button"
                        >
                          <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
                            <TableIcon className="size-4" />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-medium">
                              {tableTitle(message.text)}
                            </span>
                            <span className="block text-xs text-muted-foreground">
                              {table?.rows.length ?? 0} rows ·{' '}
                              {table?.headers.length ?? 0} columns
                              {streamingThis ? ' · streaming' : ''}
                            </span>
                          </span>
                          <span className="shrink-0 text-xs font-medium text-muted-foreground">
                            {open ? 'Open' : 'Open live table'}
                          </span>
                        </button>
                      );
                    })}
                    {streamingThis ? (
                      <span
                        aria-hidden
                        className="inline-block h-4 w-1.5 animate-pulse rounded-sm bg-foreground/60 align-middle"
                      />
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ol>

          <form
            className="shrink-0 space-y-2 border-t border-border p-3"
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            {composerChips.length > 0 ? (
              <div
                aria-label="Attached context"
                className="flex flex-wrap gap-1.5"
              >
                {composerChips.map((chip) => (
                  <ChipCard
                    key={chip.id}
                    chip={chip}
                    onRemove={() =>
                      setComposerChips((previous) =>
                        previous.filter((item) => item.id !== chip.id)
                      )
                    }
                  />
                ))}
              </div>
            ) : null}
            <div className="flex items-center gap-2">
              <Input
                aria-label="Message"
                className="h-9"
                onChange={(event) => setDraft(event.target.value)}
                placeholder={
                  composerChips.length > 0
                    ? 'Ask about the attached context…'
                    : `Message ${agentName}…`
                }
                value={draft}
              />
              <Button
                aria-label="Send message"
                className="size-9 shrink-0"
                disabled={!draft.trim() && composerChips.length === 0}
                size="icon"
                type="submit"
              >
                <ArrowUpIcon />
              </Button>
            </div>
          </form>
        </section>

        <section aria-label="Canvas" className="flex min-h-0 min-w-0 flex-col">
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-3 py-2">
            <div
              aria-label="Canvas mode"
              className="flex items-center gap-0.5 rounded-lg bg-muted p-1"
              role="tablist"
            >
              {CANVAS_TABS.map(({ icon, label, value }) => (
                <button
                  key={value}
                  aria-selected={tab === value}
                  className={cn(
                    'flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium text-muted-foreground transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    tab === value && 'bg-background text-foreground shadow-xs'
                  )}
                  onClick={() => setTab(value)}
                  role="tab"
                  type="button"
                >
                  {icon}
                  {label}
                </button>
              ))}
            </div>
            {tab === 'ink' ? (
              <div
                aria-label="Ink target"
                className="ms-auto flex items-center gap-0.5 rounded-lg border border-border p-1"
                role="radiogroup"
              >
                {(
                  [
                    ['screenshot', thread.screenshot.title],
                    ['reply', 'Agent reply'],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    aria-checked={inkTarget === value}
                    className={cn(
                      'h-6 rounded-md px-2 text-xs text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring',
                      inkTarget === value && 'bg-muted text-foreground'
                    )}
                    onClick={() => setInkTarget(value)}
                    role="radio"
                    type="button"
                  >
                    {label}
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          <div className="min-h-[28rem] flex-1 overflow-auto bg-muted/30 p-3 sm:p-4">
            <div className="h-full" hidden={tab !== 'ink'}>
              <InkSteerCard
                key={inkTarget}
                className="h-full"
                onSteer={(turn) =>
                  sendTurn(turn.packet.instruction, [
                    {
                      ...(turn.backdropSrc
                        ? { backdropSrc: turn.backdropSrc }
                        : {}),
                      detail: turn.packet.instruction,
                      id: turn.packet.packetId,
                      inkSrc: turn.inkSrc,
                      kind: 'ink',
                      label: turn.summary,
                    },
                  ])
                }
                target={
                  inkTarget === 'reply' && steerMessage
                    ? {
                        kind: 'reply',
                        markdown: steerMessage.text,
                        title: `${steerMessage.author}'s plan`,
                      }
                    : { kind: 'screenshot', screenshot: thread.screenshot }
                }
              />
            </div>
            <div className="h-full" hidden={tab !== 'board'}>
              <BoardChatDock
                board={thread.board}
                className="h-full"
                onCite={addChip}
              />
            </div>
            <div className="h-full" hidden={tab !== 'table'}>
              <ChatTableArtifact
                key={tableMessage?.id}
                className="h-full"
                markdown={tableMessage ? visibleText(tableMessage) : ''}
                onShare={addChip}
                streaming={stream?.id === tableMessage?.id}
                title={tableMessage ? tableTitle(tableMessage.text) : 'Table'}
              />
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
