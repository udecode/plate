import React, {
  type CSSProperties,
  type HTMLAttributes,
  type ReactElement,
  type ReactNode,
} from 'react';

import {
  BaseInkPlugin,
  type InkBox,
  type InkBrush,
  type InkDigitizedMode,
  type InkDirection,
  type InkMargin,
  type InkMark,
  type InkPassage,
  type InkRulerState,
  type InkSample,
  type InkStrokePlaybackPayload,
  type InkTool,
  type InkViewState,
  renderInkPassageSvg,
} from '../../../features/ink';
import {
  type AnchorGeometry,
  type RangeAnchorGeometry,
  toReactPlugin,
  useEditorSelector,
} from '../../react';

/**
 * One layout-relative stroke sample inside a measured target box:
 * `u` runs `0..1` across target width, `v` runs `0..1` across target height.
 */
export type InkAnchoredSample =
  | readonly [u: number, v: number]
  | readonly [u: number, v: number, pressure: number]
  | readonly [u: number, v: number, pressure: number, time: number];

/** Target of a layout-relative ink anchor inside one leaf block. */
export type InkAnchorTarget =
  | Readonly<{ blockId: string; kind: 'block' }>
  | Readonly<{ blockId: string; end: number; kind: 'range'; start: number }>
  | Readonly<{
      blockId: string;
      kind: 'text';
      maxErrorRatio?: number;
      occurrence?: number;
      text: string;
    }>
  | Readonly<{
      blockId?: string;
      kind: 'quote';
      maxErrorRatio?: number;
      quote: unknown;
    }>
  | Readonly<{
      blockId?: string;
      kind: 'offset';
      maxErrorRatio?: number;
      offset: unknown;
    }>;

/** Options for `InkPlugin`'s `api.measureAnchor(target, options)`. */
export type InkAnchorMeasureOptions = Readonly<{
  container?: HTMLElement | null;
}>;

/** Measured container-relative layout geometry for an anchored block or text span. */
export type InkAnchorLayout = Readonly<{
  blockBox: InkBox;
  blockId: string;
  box: InkBox;
  geometry: AnchorGeometry;
  isVoid: boolean;
  lineBoxes?: readonly AnchorGeometry[];
  rangeGeometry?: RangeAnchorGeometry | null;
  segmentBoxes: readonly InkBox[];
  textAnchor?: unknown;
}>;

/** Input accepted by `InkPlugin`'s `api.addAnchoredMark(input)`. */
export type InkAnchoredMarkInput = Readonly<{
  at?: number;
  brush: InkBrush;
  direction?: InkDirection;
  history?: 'isolate' | 'merge' | 'push' | 'skip';
  margin?: InkMargin;
  samples: readonly InkAnchoredSample[];
  target: InkAnchorTarget;
}>;

/** Options for `InkPlugin`'s `api.images(passages, options)`. */
export type InkImagesOptions = Readonly<{
  maxSide: number;
  priorMarkIds?: readonly string[];
}>;

/** Rendered PNG snapshots and bounding boxes for one ink passage. */
export type InkPassageImages = Readonly<{
  boxes: Readonly<
    Record<
      string,
      readonly [left: number, top: number, right: number, bottom: number]
    >
  >;
  inkAlone: string;
  inkOnText: string;
  voids: Readonly<Record<number, string>>;
}>;

/** Options for replaying ink marks chronologically. */
export type InkReplayOptions = Readonly<{
  durationMs?: number;
  markIds?: readonly string[];
  onComplete?: () => void;
}>;

/** Minimal blob-store contract accepted by stroke-playback helpers. */
export type InkStrokeBlobStore = Readonly<{
  get: (uri: string) => Promise<Uint8Array | null>;
  put: (bytes: Uint8Array) => Promise<Readonly<{ uri: string }> | string>;
}>;

export type InkStrokeTimelineSnapshot = Readonly<{
  playing?: boolean;
  timeMs: number;
}>;

export type InkStrokeTimeline = Readonly<{
  getSnapshot: () => InkStrokeTimelineSnapshot;
  subscribe: (listener: () => void) => () => void;
}>;

export type InkStrokeTextPaintContext = Readonly<{
  blockId: string;
  payload: InkStrokePlaybackPayload;
  timeMs: number | null;
}>;

export type InkStrokeTextPainter = (ctx: InkStrokeTextPaintContext) => void;

export type InkStrokePlaybackOptions = Readonly<{
  painter?: InkStrokeTextPainter;
}>;

export type InkStrokeTipAnchor = Readonly<{
  blockId: string;
  x: number;
  y: number;
}>;

type InkReactApi = {
  readonly addAnchoredMark: (input: InkAnchoredMarkInput) => string | null;
  readonly images: (
    passages: readonly InkPassage[],
    options: InkImagesOptions
  ) => Promise<ReadonlyArray<InkPassageImages | null>>;
  readonly measureAnchor: (
    target: InkAnchorTarget,
    options?: InkAnchorMeasureOptions
  ) => InkAnchorLayout | null;
  readonly registerStrokePayload: (
    blobUri: string,
    payload: InkStrokePlaybackPayload
  ) => void;
  readonly replayMarks: (options?: InkReplayOptions) => boolean;
  readonly resolveStrokeTipAnchor: (
    blockId: string,
    timeMs?: number,
    container?: HTMLElement | null
  ) => InkStrokeTipAnchor | null;
  readonly setDigitizedMode: (digitizedMode: InkDigitizedMode) => void;
  readonly setFingerDraws: (fingerDraws: boolean) => void;
  readonly setHidden: (hidden: boolean) => void;
  readonly setHiddenAuthors: (authors: readonly string[]) => void;
  readonly setPicked: (ids: readonly string[]) => void;
  readonly setPrintInk: (printInk: boolean) => void;
  readonly setRuler: (patch: Partial<InkRulerState>) => void;
  readonly setStrokeBlobStore: (blobStore: InkStrokeBlobStore | null) => void;
  readonly setStrokePlaybackTime: (timeMs: number | null) => void;
  readonly setStrokePlaybackTimeline: (
    timeline: InkStrokeTimeline | null,
    options?: InkStrokePlaybackOptions
  ) => void;
  readonly setTool: (tool: InkTool | null) => boolean;
  readonly stopReplay: () => void;
  readonly storeStrokePayload: (
    blobStore: InkStrokeBlobStore,
    payload: InkStrokePlaybackPayload
  ) => Promise<string>;
  readonly toggleAuthor: (author: string) => void;
  readonly toggleLastTool: () => boolean;
};

let inkMarkCounter = 1;

function encodeSvgDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function resolveAnchorBlockId(target: InkAnchorTarget): string | null {
  return target.blockId ?? null;
}

const ReactInkBase = BaseInkPlugin.extend<
  Record<never, never>,
  Record<never, never>,
  InkReactApi,
  InkViewState
>({
  api: ({ editor, state }): InkReactApi => {
    const strokePayloads = new Map<string, InkStrokePlaybackPayload>();
    let lastNonNullTool: InkTool | null = null;
    let activeBlobStore: InkStrokeBlobStore | null = null;
    let playbackTimeMs: number | null = null;
    let activeTimelineUnsub: (() => void) | null = null;
    let activePainter: InkStrokeTextPainter | null = null;
    let replayTimer: ReturnType<typeof setTimeout> | null = null;

    const measureAnchor = (
      target: InkAnchorTarget,
      options?: InkAnchorMeasureOptions
    ): InkAnchorLayout | null => {
      const blockId = resolveAnchorBlockId(target);
      if (!blockId) return null;
      const root =
        options?.container ??
        (typeof document !== 'undefined' ? document.body : null);
      if (!root) return null;
      const blockEl = root.querySelector<HTMLElement>(
        `[data-block-id="${CSS.escape ? CSS.escape(blockId) : blockId}"], [data-node-id="${CSS.escape ? CSS.escape(blockId) : blockId}"]`
      );
      if (!blockEl) return null;
      const containerRect = root.getBoundingClientRect();
      const rect = blockEl.getBoundingClientRect();
      const box: InkBox = {
        height: rect.height,
        left: rect.left - containerRect.left,
        top: rect.top - containerRect.top,
        width: rect.width,
      };
      const viewportRect = {
        bottom: rect.bottom,
        height: rect.height,
        left: rect.left,
        right: rect.right,
        top: rect.top,
        width: rect.width,
        x: rect.left,
        y: rect.top,
      };
      const relativeRect = {
        bottom: box.top + box.height,
        height: box.height,
        left: box.left,
        right: box.left + box.width,
        top: box.top,
        width: box.width,
        x: box.left,
        y: box.top,
      };
      const geometry: AnchorGeometry = {
        ...viewportRect,
        boundingRect: viewportRect,
        paddingOriginTop: box.top,
        rects: [viewportRect],
        relativeRect,
        relativeRects: [relativeRect],
        scaleX: 1,
        scaleY: 1,
        viewportRect,
        visible: rect.width > 0 || rect.height > 0,
      };
      return {
        blockBox: box,
        blockId,
        box,
        geometry,
        isVoid:
          blockEl.dataset.slateVoid === 'true' ||
          blockEl.dataset.void === 'true',
        segmentBoxes: [box],
      };
    };

    const stopReplay = (): void => {
      if (replayTimer !== null) {
        clearTimeout(replayTimer);
        replayTimer = null;
      }
      state.set('replaying', false);
    };

    return {
      addAnchoredMark: (input: InkAnchoredMarkInput): string | null => {
        const blockId = resolveAnchorBlockId(input.target);
        if (!blockId || input.samples.length === 0) return null;
        const layout = measureAnchor(input.target);
        const box = layout?.box ?? { height: 24, left: 0, top: 0, width: 200 };
        const samples: InkSample[] = input.samples.map((s) => [
          box.left + s[0] * box.width,
          box.top + s[1] * box.height,
          s[2] ?? 0.5,
          s[3] ?? 0,
        ]);
        inkMarkCounter += 1;
        const id = `ink-mark-${Date.now().toString(36)}-${inkMarkCounter}`;
        const mark: InkMark = {
          at: input.at ?? Date.now(),
          author: editor.userId ?? 'anon',
          blocks: [
            {
              copy: blockId,
              left: box.left,
              runs: [],
              top: box.top,
            },
          ],
          brush: input.brush,
          direction: input.direction ?? 'ltr',
          id,
          ...(input.margin ? { margin: input.margin } : {}),
          samples,
        };
        const commit = editor.tx(
          (tx) => {
            tx.setRecord('ink:marks', id, mark);
          },
          {
            merge: input.history === 'merge',
            origin: 'ink:add-anchored-mark',
            save: input.history !== 'skip',
          }
        );
        return commit !== null ? id : null;
      },
      images: (
        passages: readonly InkPassage[],
        options: InkImagesOptions
      ): Promise<ReadonlyArray<InkPassageImages | null>> => {
        const rendered = passages.map((passage) => {
          const svg = renderInkPassageSvg(editor, passage, {
            maxSide: options.maxSide,
            priorMarkIds: options.priorMarkIds,
          });
          if (!svg) return null;
          return {
            boxes: svg.boxes,
            inkAlone: encodeSvgDataUrl(svg.inkAlone),
            inkOnText: encodeSvgDataUrl(svg.inkOnText),
            voids: svg.voids,
          };
        });
        return Promise.resolve(rendered);
      },
      measureAnchor,
      registerStrokePayload: (
        blobUri: string,
        payload: InkStrokePlaybackPayload
      ): void => {
        strokePayloads.set(blobUri, payload);
      },
      replayMarks: (options?: InkReplayOptions): boolean => {
        stopReplay();
        const duration = Math.max(0, options?.durationMs ?? 1000);
        state.set('replaying', true);
        replayTimer = setTimeout(() => {
          replayTimer = null;
          state.set('replaying', false);
          options?.onComplete?.();
        }, duration);
        return true;
      },
      resolveStrokeTipAnchor: (
        blockId: string,
        timeMs?: number,
        container?: HTMLElement | null
      ): InkStrokeTipAnchor | null => {
        const targetTime = timeMs ?? playbackTimeMs;
        const payload = strokePayloads.get(blockId);
        if (payload && payload.strokes.length > 0) {
          const lastStroke = payload.strokes.at(-1);
          const stroke =
            targetTime === null
              ? lastStroke
              : (payload.strokes.find(
                  (s) => targetTime >= s.startMs && targetTime <= s.endMs
                ) ?? lastStroke);
          const pt = stroke?.points.at(-1);
          if (pt) {
            return { blockId, x: pt[0], y: pt[1] };
          }
        }
        const layout = measureAnchor({ blockId, kind: 'block' }, { container });
        if (!layout) return null;
        return {
          blockId,
          x: layout.box.left + layout.box.width,
          y: layout.box.top + layout.box.height / 2,
        };
      },
      setDigitizedMode: (digitizedMode: InkDigitizedMode): void => {
        state.set('digitizedMode', digitizedMode);
      },
      setFingerDraws: (fingerDraws: boolean): void => {
        state.set('fingerDraws', fingerDraws);
      },
      setHidden: (hidden: boolean): void => {
        state.set('hidden', hidden);
      },
      setHiddenAuthors: (authors: readonly string[]): void => {
        state.set('hiddenAuthors', [...new Set(authors)]);
      },
      setPicked: (ids: readonly string[]): void => {
        state.set('picked', [...ids]);
      },
      setPrintInk: (printInk: boolean): void => {
        state.set('printInk', printInk);
      },
      setRuler: (patch: Partial<InkRulerState>): void => {
        const prev = state.get('ruler');
        state.set('ruler', {
          angle: patch.angle ?? prev.angle,
          visible: patch.visible ?? prev.visible,
          x: patch.x ?? prev.x,
          y: patch.y ?? prev.y,
        });
      },
      setStrokeBlobStore: (blobStore: InkStrokeBlobStore | null): void => {
        activeBlobStore = blobStore;
        void activeBlobStore;
      },
      setStrokePlaybackTime: (timeMs: number | null): void => {
        playbackTimeMs = timeMs;
        if (activePainter) {
          for (const [blockId, payload] of strokePayloads.entries()) {
            activePainter({ blockId, payload, timeMs });
          }
        }
      },
      setStrokePlaybackTimeline: (
        timeline: InkStrokeTimeline | null,
        options?: InkStrokePlaybackOptions
      ): void => {
        activeTimelineUnsub?.();
        activeTimelineUnsub = null;
        activePainter = options?.painter ?? null;
        if (!timeline) return;
        const sync = () => {
          const snap = timeline.getSnapshot();
          playbackTimeMs = snap.timeMs;
          if (activePainter) {
            for (const [blockId, payload] of strokePayloads.entries()) {
              activePainter({ blockId, payload, timeMs: snap.timeMs });
            }
          }
        };
        sync();
        activeTimelineUnsub = timeline.subscribe(sync);
      },
      setTool: (tool: InkTool | null): boolean => {
        if (tool !== null) {
          lastNonNullTool = tool;
        }
        state.set('tool', tool);
        return true;
      },
      stopReplay,
      storeStrokePayload: async (
        blobStore: InkStrokeBlobStore,
        payload: InkStrokePlaybackPayload
      ): Promise<string> => {
        const encoded = new TextEncoder().encode(JSON.stringify(payload));
        const res = await blobStore.put(encoded);
        const uri = typeof res === 'string' ? res : res.uri;
        strokePayloads.set(uri, payload);
        return uri;
      },
      toggleAuthor: (author: string): void => {
        const current = state.get('hiddenAuthors');
        state.set(
          'hiddenAuthors',
          current.includes(author)
            ? current.filter((item) => item !== author)
            : [...current, author]
        );
      },
      toggleLastTool: (): boolean => {
        const current = state.get('tool');
        if (current !== null) {
          lastNonNullTool = current;
          state.set('tool', null);
          return true;
        }
        if (lastNonNullTool !== null) {
          state.set('tool', lastNonNullTool);
          return true;
        }
        return false;
      },
    };
  },
});

export const InkPlugin = toReactPlugin(ReactInkBase);

export interface InkContentProps extends HTMLAttributes<HTMLDivElement> {
  readonly children?: ReactNode;
  readonly className?: string;
  readonly style?: CSSProperties;
}

export function InkContent({
  children,
  className,
  style,
  ...props
}: InkContentProps): ReactElement {
  const inkFlags = useEditorSelector((ed) => {
    try {
      const store = ed.use(ReactInkBase).state;
      return {
        hidden: store.get('hidden'),
        replaying: store.get('replaying'),
        toolType: store.get('tool')?.type ?? 'none',
      };
    } catch {
      return { hidden: false, replaying: false, toolType: 'none' };
    }
  });

  return React.createElement(
    'div',
    {
      ...props,
      className,
      'data-ink-content': 'true',
      'data-ink-hidden': inkFlags.hidden ? 'true' : 'false',
      'data-ink-replaying': inkFlags.replaying ? 'true' : 'false',
      'data-ink-tool': inkFlags.toolType,
      style,
    },
    children
  );
}
