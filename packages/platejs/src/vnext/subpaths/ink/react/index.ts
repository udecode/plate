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
  type InkPassage,
  type InkRulerState,
  type InkStrokePlaybackPayload,
  type InkTool,
  type InkViewState,
} from '../../../features/ink';
import {
  type AnchorGeometry,
  type RangeAnchorGeometry,
  toReactPlugin,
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

const ReactInkBase = BaseInkPlugin.extend<
  Record<never, never>,
  Record<never, never>,
  InkReactApi,
  InkViewState
>({
  api: ({ state }): InkReactApi => ({
    addAnchoredMark: (_input: InkAnchoredMarkInput): string | null => null,
    images: (
      _passages: readonly InkPassage[],
      _options: InkImagesOptions
    ): Promise<ReadonlyArray<InkPassageImages | null>> => Promise.resolve([]),
    measureAnchor: (
      _target: InkAnchorTarget,
      _options?: InkAnchorMeasureOptions
    ): InkAnchorLayout | null => null,
    registerStrokePayload: (
      _blobUri: string,
      _payload: InkStrokePlaybackPayload
    ): void => {},
    replayMarks: (_options?: InkReplayOptions): boolean => false,
    resolveStrokeTipAnchor: (
      _blockId: string,
      _timeMs?: number,
      _container?: HTMLElement | null
    ): InkStrokeTipAnchor | null => null,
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
    setStrokeBlobStore: (_blobStore: InkStrokeBlobStore | null): void => {},
    setStrokePlaybackTime: (_timeMs: number | null): void => {},
    setStrokePlaybackTimeline: (
      _timeline: InkStrokeTimeline | null,
      _options?: InkStrokePlaybackOptions
    ): void => {},
    setTool: (tool: InkTool | null): boolean => {
      state.set('tool', tool);
      return true;
    },
    stopReplay: (): void => {
      state.set('replaying', false);
    },
    storeStrokePayload: async (
      blobStore: InkStrokeBlobStore,
      payload: InkStrokePlaybackPayload
    ): Promise<string> => {
      const encoded = new TextEncoder().encode(JSON.stringify(payload));
      const res = await blobStore.put(encoded);
      return typeof res === 'string' ? res : res.uri;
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
    toggleLastTool: (): boolean => false,
  }),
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
  return React.createElement(
    'div',
    { ...props, className, 'data-ink-content': 'true', style },
    children
  );
}
