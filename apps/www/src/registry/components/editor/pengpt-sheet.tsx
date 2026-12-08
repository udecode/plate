'use client';

import type { Editor } from 'platejs';
import {
  BaseInkPlugin,
  type InkBrush,
  type InkMark,
  type InkSample,
} from 'platejs/ink';
import {
  definePlugin,
  EditorElement,
  type EditorElementProps,
  HistoryPlugin,
  useEditor,
  useEditorSelector,
} from 'platejs/react';
import * as React from 'react';

import type {
  PenPoint,
  PenStroke,
  PenStyleSample,
  PenWord,
} from './pengpt-engine';
import type { PenWorkerRequest, PenWorkerResponse } from './pengpt-worker';

/** Vertical spacing between ruled notebook lines in CSS pixels. */
export const PEN_SHEET_RULE_SPACING = 44;

/** Left margin rule offset inside the notebook sheet in CSS pixels. */
export const PEN_SHEET_MARGIN_LEFT = 48;

/** Fixed number of ruled lines per sheet so void-block ink stays unscaled. */
export const PEN_SHEET_LINE_COUNT = 8;

/** Fixed sheet height in CSS pixels. */
export const PEN_SHEET_HEIGHT =
  PEN_SHEET_RULE_SPACING * PEN_SHEET_LINE_COUNT + 20;

const MODEL_UNIT_PX = 112;
const WORD_SPACE_PX = 18;
const RIGHT_PADDING_PX = 24;
const SHEET_LEFT_PADDING_PX = PEN_SHEET_MARGIN_LEFT + 14;
const BASELINE_OFFSET_PX = 41;

/** Default fountain-pen indigo ink used for AI handwritten replies. */
export const PEN_DEFAULT_REPLY_BRUSH: InkBrush = Object.freeze({
  color: '#1a237e',
  opacity: 1,
  size: 2.3,
});

/** Plate block void plugin representing a ruled notebook page for PenGPT ink. */
export const PenSheetPlugin = definePlugin('penSheet', {
  schema: { element: { void: 'block' } },
});

export type PenLiveStroke = Readonly<{
  brush: InkBrush;
  points: readonly PenPoint[];
  sheetId: string;
  visibleCount: number;
}>;

const isMarkOnBlock = (
  readCopy: (id: string) => Readonly<{ block: string }> | undefined,
  mark: InkMark,
  blockId: string
): boolean =>
  mark.blocks.some((block) => readCopy(block.copy)?.block === blockId);

type LiveOverlayListener = () => void;

type LiveOverlayState = {
  activeBySheet: Map<string, PenLiveStroke>;
  listeners: Set<LiveOverlayListener>;
};

const liveOverlays = new WeakMap<object, LiveOverlayState>();

function getLiveOverlay(editor: Editor): LiveOverlayState {
  let state = liveOverlays.get(editor);

  if (!state) {
    state = { activeBySheet: new Map(), listeners: new Set() };
    liveOverlays.set(editor, state);
  }

  return state;
}

function setLiveOverlay(
  editor: Editor,
  sheetId: string,
  active: PenLiveStroke | null
): void {
  const state = getLiveOverlay(editor);

  if (active) {
    state.activeBySheet.set(sheetId, active);
  } else {
    state.activeBySheet.delete(sheetId);
  }
  for (const listener of state.listeners) listener();
}

function useLiveOverlay(editor: Editor, sheetId: string): PenLiveStroke | null {
  const subscribe = React.useCallback(
    (listener: () => void) => {
      const state = getLiveOverlay(editor);

      state.listeners.add(listener);

      return () => {
        state.listeners.delete(listener);
      };
    },
    [editor]
  );
  const getSnapshot = React.useCallback(
    () => getLiveOverlay(editor).activeBySheet.get(sheetId) ?? null,
    [editor, sheetId]
  );

  return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

function svgPolylinePath(points: readonly PenPoint[], count: number): string {
  const limit = Math.min(count, points.length);

  if (limit <= 0) return '';
  if (limit === 1) {
    const [x, y] = points[0];

    return `M${x.toFixed(1)} ${y.toFixed(1)} l0.1 0`;
  }

  let d = `M${points[0][0].toFixed(1)} ${points[0][1].toFixed(1)}`;

  for (let i = 1; i < limit; i += 1) {
    d += ` L${points[i][0].toFixed(1)} ${points[i][1].toFixed(1)}`;
  }

  return d;
}

/**
 * Ruled notebook void block mounted inside `EditorRoot` + `InkKit`.
 * Marks drawn by the user or synthesized by PenGPT anchor directly to its
 * `[data-ink-box]` surface so they persist, reflow, erase, lasso, and undo as
 * native `platejs/ink` marks.
 */
export function PenSheetElement(
  props: EditorElementProps<typeof PenSheetPlugin>
) {
  const editor = useEditor();
  const elementId =
    typeof props.element.id === 'string' ? props.element.id : 'pengpt-sheet';
  const liveStroke = useLiveOverlay(editor, elementId);
  const hasInk = useEditorSelector((current) => {
    const ink = current.plugin(BaseInkPlugin);

    return (
      ink.installed &&
      ink.read
        .shownMarks()
        .some((mark) => isMarkOnBlock(ink.read.copy, mark, elementId))
    );
  });

  const tip =
    liveStroke && liveStroke.visibleCount > 0
      ? liveStroke.points[
          Math.min(liveStroke.visibleCount - 1, liveStroke.points.length - 1)
        ]
      : null;

  return (
    <EditorElement
      {...props}
      attributes={{ ...props.attributes, contentEditable: false }}
    >
      <div
        className="relative my-3 overflow-hidden rounded-xl border border-stone-200/90 bg-[#fffdf8] shadow-xs select-none dark:border-stone-800 dark:bg-[#191815]"
        data-pengpt-sheet={elementId}
        data-slot="pengpt-sheet"
      >
        <div
          className="relative w-full"
          data-ink-box=""
          style={{
            backgroundImage: `repeating-linear-gradient(to bottom, transparent 0px, transparent ${PEN_SHEET_RULE_SPACING - 1}px, var(--pengpt-rule, rgba(148, 179, 214, 0.36)) ${PEN_SHEET_RULE_SPACING - 1}px, var(--pengpt-rule, rgba(148, 179, 214, 0.36)) ${PEN_SHEET_RULE_SPACING}px)`,
            height: PEN_SHEET_HEIGHT,
          }}
        >
          <div
            aria-hidden
            className="pointer-events-none absolute inset-y-0 w-px bg-rose-300/65 dark:bg-rose-400/25"
            style={{ left: PEN_SHEET_MARGIN_LEFT }}
          />
          {!hasInk && !liveStroke ? (
            <div
              className="pointer-events-none absolute right-6 font-serif text-sm text-stone-400/80 italic dark:text-stone-500/80"
              style={{
                left: SHEET_LEFT_PADDING_PX,
                top: BASELINE_OFFSET_PX - 21,
              }}
            >
              Ask below or draw right here. Answers appear on these lines in
              your hand…
            </div>
          ) : null}
          {liveStroke ? (
            <svg
              aria-hidden
              className="pointer-events-none absolute inset-0 size-full overflow-visible"
              data-pengpt-live=""
            >
              <path
                d={svgPolylinePath(liveStroke.points, liveStroke.visibleCount)}
                fill="none"
                opacity={liveStroke.brush.opacity}
                stroke={liveStroke.brush.color}
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={liveStroke.brush.size}
              />
              {tip ? (
                <circle
                  cx={tip[0]}
                  cy={tip[1]}
                  fill={liveStroke.brush.color}
                  r={3.2}
                />
              ) : null}
            </svg>
          ) : null}
        </div>
      </div>
      {props.children}
    </EditorElement>
  );
}

/** Cursor tracking where the next synthesized word lands on the ruled sheet. */
export type PenSheetCursor = {
  line: number;
  x: number;
};

/**
 * Compute calligraphic velocity-modulated `[x, y, pressure, time]` samples for
 * one synthesized stroke mapped into `[data-ink-layer]` coordinates.
 */
export function buildInkSamplesFromPoints(
  points: readonly PenPoint[],
  offsetX: number,
  offsetY: number
): InkSample[] {
  const samples: InkSample[] = [];
  let prevPressure = 0.56;

  for (let i = 0; i < points.length; i += 1) {
    const [lx, ly] = points[i];
    let targetPressure = 0.56;

    if (i === 0 || i === points.length - 1) {
      targetPressure = 0.42;
    } else {
      const [px, py] = points[i - 1];
      const dist = Math.hypot(lx - px, ly - py);

      targetPressure = Math.max(0.38, Math.min(0.76, 0.72 - dist * 0.035));
    }

    const pressure = prevPressure * 0.55 + targetPressure * 0.45;

    prevPressure = pressure;
    samples.push([
      Math.round((offsetX + lx) * 100) / 100,
      Math.round((offsetY + ly) * 100) / 100,
      Math.round(pressure * 1000) / 1000,
      i * 8,
    ]);
  }

  return samples;
}

/** Map one PenGPT `PenWord` onto the sheet's ruled lines, advancing `cursor`. */
export function placePenWordOnSheet(
  word: PenWord,
  cursor: PenSheetCursor,
  sheetWidth: number
): PenPoint[][] {
  if (word.strokes.length === 0) return [];

  const wordWidth = Math.max(0, (word.maxX - word.minX) * MODEL_UNIT_PX);
  const maxRight = Math.max(
    SHEET_LEFT_PADDING_PX + 120,
    sheetWidth - RIGHT_PADDING_PX
  );

  if (cursor.x > SHEET_LEFT_PADDING_PX && cursor.x + wordWidth > maxRight) {
    cursor.x = SHEET_LEFT_PADDING_PX;
    cursor.line = Math.min(PEN_SHEET_LINE_COUNT - 1, cursor.line + 1);
  }

  const baseX = cursor.x - word.minX * MODEL_UNIT_PX;
  const baseY = cursor.line * PEN_SHEET_RULE_SPACING + BASELINE_OFFSET_PX;
  const placed = word.strokes.map((stroke) =>
    stroke.map(([x, y]): PenPoint => [
      baseX + x * MODEL_UNIT_PX,
      baseY + y * MODEL_UNIT_PX,
    ])
  );

  cursor.x += wordWidth + WORD_SPACE_PX;

  return placed;
}

function measureSheetBox(sheetId: string) {
  const sheetRoot = document.querySelector(`[data-pengpt-sheet="${sheetId}"]`);
  const inkBox = sheetRoot?.querySelector('[data-ink-box]');
  const layer = sheetRoot
    ?.closest('[data-slot="editor-container"]')
    ?.querySelector('[data-ink-layer]');

  if (!inkBox || !layer) return null;

  const boxRect = inkBox.getBoundingClientRect();
  const layerRect = layer.getBoundingClientRect();

  if (boxRect.width <= 0 || boxRect.height <= 0) return null;

  return {
    height: boxRect.height,
    left: boxRect.left - layerRect.left,
    top: boxRect.top - layerRect.top,
    width: boxRect.width,
  };
}

function commitStrokeToInk(
  editor: Editor,
  sheetId: string,
  points: readonly PenPoint[],
  brush: InkBrush,
  mergeHistory: boolean
): void {
  if (points.length === 0) return;

  const box = measureSheetBox(sheetId);

  if (!box) return;

  const samples = buildInkSamplesFromPoints(points, box.left, box.top);

  editor.update((tx) => {
    if (!tx.nodes.byId(sheetId)) return;
    if (mergeHistory && editor.plugin(HistoryPlugin).installed) {
      tx.history.merge();
    }
    tx.plugin(BaseInkPlugin).add({
      at: Date.now(),
      blocks: [
        {
          block: sheetId,
          height: box.height,
          left: box.left,
          lines: [],
          runs: [],
          text: '',
          top: box.top,
          width: box.width,
        },
      ],
      brush,
      direction: 'ltr',
      samples,
    });
  });
}

export type PenGptStatus = 'error' | 'idle' | 'loading' | 'ready' | 'writing';

export type PenGptState = Readonly<{
  cached: boolean;
  clonedSample: PenStyleSample | null;
  error: string | null;
  fast: boolean;
  lastStats: Readonly<{ elapsedMs: number; wordCount: number }> | null;
  progress: number;
  status: PenGptStatus;
  writers: readonly string[];
}>;

/**
 * React controller driving the client-side PenGPT Web Worker, style cloning,
 * live stroke-by-stroke pen animation, and committing replies to `platejs/ink`.
 */
export function usePenGpt({
  editor,
  modelUrl = '/api/pengpt/hand',
  sheetId = 'pengpt-sheet',
}: Readonly<{
  editor: Editor;
  modelUrl?: string;
  sheetId?: string;
}>) {
  const [state, setState] = React.useState<PenGptState>({
    cached: false,
    clonedSample: null,
    error: null,
    fast: false,
    lastStats: null,
    progress: 0,
    status: 'loading',
    writers: ['sam'],
  });

  const workerRef = React.useRef<Worker | null>(null);
  const clonedSampleRef = React.useRef<PenStyleSample | null>(null);
  const requestIdRef = React.useRef(0);
  const activeWriteIdRef = React.useRef(0);
  const strokeQueueRef = React.useRef<
    Array<{ brush: InkBrush; mergeHistory: boolean; points: PenPoint[] }>
  >([]);
  const activeStrokeRef = React.useRef<{
    brush: InkBrush;
    mergeHistory: boolean;
    points: PenPoint[];
    visibleCount: number;
  } | null>(null);
  const rafRef = React.useRef(0);
  const lastFrameRef = React.useRef(0);
  const cursorRef = React.useRef<PenSheetCursor>({
    line: 0,
    x: SHEET_LEFT_PADDING_PX,
  });
  const replyStartedRef = React.useRef(false);
  const activeBrushRef = React.useRef<InkBrush>(PEN_DEFAULT_REPLY_BRUSH);
  const workerDoneRef = React.useRef<{
    elapsedMs: number;
    requestId: number;
    wordCount: number;
  } | null>(null);

  const stopAnimation = React.useCallback(() => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    strokeQueueRef.current = [];
    activeStrokeRef.current = null;
    workerDoneRef.current = null;
    setLiveOverlay(editor, sheetId, null);
  }, [editor, sheetId]);

  const flushAndAdvance = React.useCallback(
    function step(now: number) {
      const dt = lastFrameRef.current
        ? Math.min(now - lastFrameRef.current, 60)
        : 16;

      lastFrameRef.current = now;

      let active = activeStrokeRef.current;

      if (!active && strokeQueueRef.current.length > 0) {
        const next = strokeQueueRef.current.shift();

        if (next) {
          active = { ...next, visibleCount: 1 };
          activeStrokeRef.current = active;
        }
      }

      if (!active) {
        rafRef.current = 0;
        setLiveOverlay(editor, sheetId, null);
        if (workerDoneRef.current) {
          const done = workerDoneRef.current;

          workerDoneRef.current = null;
          setState((prev) => ({
            ...prev,
            lastStats: {
              elapsedMs: done.elapsedMs,
              wordCount: done.wordCount,
            },
            status: 'ready',
          }));
        }

        return;
      }

      const queuedPoints = strokeQueueRef.current.reduce(
        (sum, item) => sum + item.points.length,
        active.points.length - active.visibleCount
      );
      const pointsPerMs = Math.max(0.22, Math.min(0.65, queuedPoints / 1200));
      let budget = Math.max(1, Math.ceil(dt * pointsPerMs));

      while (budget > 0 && active) {
        const remaining = active.points.length - active.visibleCount;
        const take = Math.min(budget, remaining);

        budget -= take;

        if (take >= remaining) {
          commitStrokeToInk(
            editor,
            sheetId,
            active.points,
            active.brush,
            active.mergeHistory
          );
          const next = strokeQueueRef.current.shift();

          active = next ? { ...next, visibleCount: 1 } : null;
        } else {
          active = { ...active, visibleCount: active.visibleCount + take };
        }
        activeStrokeRef.current = active;
      }

      if (active) {
        setLiveOverlay(editor, sheetId, {
          brush: active.brush,
          points: active.points,
          sheetId,
          visibleCount: active.visibleCount,
        });
        rafRef.current = requestAnimationFrame(step);
      } else {
        rafRef.current = 0;
        setLiveOverlay(editor, sheetId, null);
        if (workerDoneRef.current) {
          const done = workerDoneRef.current;

          workerDoneRef.current = null;
          setState((prev) => ({
            ...prev,
            lastStats: {
              elapsedMs: done.elapsedMs,
              wordCount: done.wordCount,
            },
            status: 'ready',
          }));
        }
      }
    },
    [editor, sheetId]
  );

  const ensureAnimating = React.useCallback(() => {
    if (!rafRef.current) {
      lastFrameRef.current = 0;
      rafRef.current = requestAnimationFrame(flushAndAdvance);
    }
  }, [flushAndAdvance]);

  React.useEffect(() => {
    const worker = new Worker(new URL('pengpt-worker.ts', import.meta.url), {
      type: 'module',
    });

    workerRef.current = worker;

    const handleMessage = (event: MessageEvent<PenWorkerResponse>) => {
      const msg = event.data;

      if (msg.type === 'progress') {
        const pct = msg.total > 0 ? Math.min(1, msg.loaded / msg.total) : 0;

        setState((prev) => ({ ...prev, progress: pct, status: 'loading' }));

        return;
      }

      if (msg.type === 'ready') {
        const writers = [
          'sam',
          ...msg.writers.filter((name) => name !== 'sam'),
        ];

        setState((prev) => ({
          ...prev,
          cached: msg.cached,
          error: null,
          fast: msg.fast,
          progress: 1,
          status: 'ready',
          writers,
        }));

        return;
      }

      if (msg.type === 'cloned') {
        clonedSampleRef.current = msg.sample;
        setState((prev) => ({ ...prev, clonedSample: msg.sample }));

        return;
      }

      if (msg.type === 'word') {
        if (msg.requestId !== activeWriteIdRef.current) return;

        const box = measureSheetBox(sheetId);
        const sheetWidth = box?.width ?? 620;
        const placed = placePenWordOnSheet(
          msg.word,
          cursorRef.current,
          sheetWidth
        );

        for (const points of placed) {
          const mergeHistory = replyStartedRef.current;

          replyStartedRef.current = true;
          strokeQueueRef.current.push({
            brush: activeBrushRef.current,
            mergeHistory,
            points,
          });
        }
        ensureAnimating();

        return;
      }

      if (msg.type === 'done') {
        if (msg.requestId !== activeWriteIdRef.current) return;
        if (!activeStrokeRef.current && strokeQueueRef.current.length === 0) {
          setState((prev) => ({
            ...prev,
            lastStats: {
              elapsedMs: msg.elapsedMs,
              wordCount: msg.wordCount,
            },
            status: 'ready',
          }));
        } else {
          workerDoneRef.current = msg;
        }

        return;
      }

      if (msg.type === 'error') {
        stopAnimation();
        setState((prev) => ({
          ...prev,
          error: msg.message,
          status: prev.writers.length > 1 ? 'ready' : 'error',
        }));
      }
    };

    const handleError = (event: ErrorEvent) => {
      stopAnimation();
      setState((prev) => ({
        ...prev,
        error: event.message || 'PenGPT worker failed to start',
        status: 'error',
      }));
    };

    worker.addEventListener('message', handleMessage);
    worker.addEventListener('error', handleError);

    const loadRequest: PenWorkerRequest = { modelUrl, type: 'load' };

    worker.postMessage(loadRequest, []);

    return () => {
      worker.removeEventListener('message', handleMessage);
      worker.removeEventListener('error', handleError);
      stopAnimation();
      worker.terminate();
      workerRef.current = null;
    };
  }, [ensureAnimating, modelUrl, sheetId, stopAnimation]);

  const cloneFromStrokes = React.useCallback(
    (strokes: readonly PenStroke[], promptText: string) => {
      const worker = workerRef.current;

      if (!worker || strokes.length === 0) {
        clonedSampleRef.current = null;
        setState((prev) => ({ ...prev, clonedSample: null }));

        return;
      }

      requestIdRef.current += 1;
      const requestId = requestIdRef.current;
      const req: PenWorkerRequest = {
        promptText,
        requestId,
        strokes,
        type: 'clone',
      };

      worker.postMessage(req, []);
    },
    []
  );

  const clearClonedStyle = React.useCallback(() => {
    clonedSampleRef.current = null;
    setState((prev) => ({ ...prev, clonedSample: null }));
  }, []);

  const cancel = React.useCallback(() => {
    activeWriteIdRef.current += 1;
    stopAnimation();
    const req: PenWorkerRequest = { type: 'cancel' };

    workerRef.current?.postMessage(req, []);
    setState((prev) =>
      prev.status === 'writing' ? { ...prev, status: 'ready' } : prev
    );
  }, [stopAnimation]);

  const resetCursor = React.useCallback(() => {
    cursorRef.current = { line: 0, x: SHEET_LEFT_PADDING_PX };
  }, []);

  const writeReply = React.useCallback(
    ({
      brush = PEN_DEFAULT_REPLY_BRUSH,
      clearSheet = false,
      seed = Math.floor(Math.random() * 100_000),
      temperature = 0.15,
      text,
      useCloned = true,
      writer = 'sam',
    }: Readonly<{
      brush?: InkBrush;
      clearSheet?: boolean;
      seed?: number;
      temperature?: number;
      text: string;
      useCloned?: boolean;
      writer?: string;
    }>) => {
      const worker = workerRef.current;
      const trimmed = text.trim();

      if (!worker || !trimmed) return;

      stopAnimation();

      if (clearSheet) {
        const inkRead = editor.plugin(BaseInkPlugin).read;
        const markIds = inkRead
          .marks()
          .filter((mark) => isMarkOnBlock(inkRead.copy, mark, sheetId))
          .map((mark) => mark.id);

        if (markIds.length > 0) {
          editor.update((tx) => {
            tx.plugin(BaseInkPlugin).remove(markIds);
          });
        }
        cursorRef.current = { line: 0, x: SHEET_LEFT_PADDING_PX };
      } else {
        // Place the new reply cleanly below existing marks on the sheet.
        const box = measureSheetBox(sheetId);
        const inkRead = editor.plugin(BaseInkPlugin).read;
        const existingMarks = inkRead
          .shownMarks()
          .filter((mark) => isMarkOnBlock(inkRead.copy, mark, sheetId));

        if (box && existingMarks.length > 0) {
          let maxLocalY = 0;

          for (const mark of existingMarks) {
            const matchedBlock = mark.blocks.find(
              (block) => inkRead.copy(block.copy)?.block === sheetId
            );
            const blockTop = matchedBlock?.top ?? box.top;

            for (const [, y] of mark.samples) {
              const localY = y - blockTop;

              if (localY > maxLocalY) maxLocalY = localY;
            }
          }

          const nextLine = Math.ceil(maxLocalY / PEN_SHEET_RULE_SPACING);

          if (nextLine >= PEN_SHEET_LINE_COUNT - 1) {
            cursorRef.current = { line: 0, x: SHEET_LEFT_PADDING_PX };
          } else {
            cursorRef.current = {
              line: Math.max(0, nextLine),
              x: SHEET_LEFT_PADDING_PX,
            };
          }
        } else {
          cursorRef.current = { line: 0, x: SHEET_LEFT_PADDING_PX };
        }
      }

      requestIdRef.current += 1;
      const requestId = requestIdRef.current;

      activeWriteIdRef.current = requestId;
      activeBrushRef.current = brush;
      replyStartedRef.current = false;

      const req: PenWorkerRequest = {
        requestId,
        sample: useCloned ? clonedSampleRef.current : null,
        seed,
        temperature,
        text: trimmed,
        type: 'write',
        writer,
      };

      worker.postMessage(req, []);
      setState((prev) => ({ ...prev, error: null, status: 'writing' }));
    },
    [editor, sheetId, stopAnimation]
  );

  return {
    cancel,
    clearClonedStyle,
    cloneFromStrokes,
    resetCursor,
    state,
    writeReply,
  };
}
