import {
  definePlugin,
  type Editor,
  type ElementNode,
  type NodeKey,
} from '../../core';

export interface InkPoint {
  readonly pressure?: number;
  readonly x: number;
  readonly y: number;
}

export interface InkStroke {
  readonly color: string;
  readonly id: string;
  readonly points: readonly InkPoint[];
  readonly width: number;
}

/** Which way a mark's text runs. */
export type InkDirection = 'ltr' | 'rtl';

/** Visual nib/stroke style of an opaque ink pen. Defaults to `'solid'`. */
export type InkBrushStyle =
  | 'calligraphy'
  | 'dashed'
  | 'dotted'
  | 'fountain'
  | 'pencil'
  | 'solid';

/**
 * The pen a mark was drawn with. `opacity` runs from 0 to 1. `size` is the
 * line's width at full pressure, and a lighter press paints thinner.
 */
export type InkBrush = Readonly<{
  color: string;
  opacity: number;
  size: number;
  style?: InkBrushStyle;
}>;

/**
 * One pen sample: where it was in the mark's space, its pressure from 0 to 1,
 * and its time in milliseconds after the mark's `at`.
 */
export type InkSample = readonly [
  x: number,
  y: number,
  pressure: number,
  time: number,
];

/** A rectangle in ink-layer or block-local CSS pixels. */
export type InkBox = Readonly<{
  height: number;
  left: number;
  top: number;
  width: number;
}>;

/**
 * One visual line of a copied block: the text offset its line ends at, and its
 * box inside the block's box.
 */
export type InkLine = Readonly<{
  end: number;
  height: number;
  left: number;
  top: number;
  width: number;
}>;

/**
 * Words a mark marks in one block: the text offsets of the run, and where the
 * run sat on its line, inside the block's box.
 */
export type InkRun = Readonly<{
  end: number;
  left: number;
  start: number;
  width: number;
}>;

/**
 * A note drawn in the margin beside its block: the side it sits on, and how
 * far past the block's edge it reaches.
 */
export type InkMargin = Readonly<{
  reach: number;
  side: 'left' | 'right';
}>;

/**
 * A block as it was when a mark was drawn on it: its element id, its text,
 * each visual line and its box's size.
 */
export type InkCopy = Readonly<{
  block: string;
  height: number;
  id: string;
  lines: readonly InkLine[];
  text: string;
  voids?: string;
  width: number;
}>;

/** A block a mark crosses: its copy, position in mark space, and touched runs. */
export type InkMarkBlock = Readonly<{
  copy: string;
  left: number;
  runs: readonly InkRun[];
  top: number;
}>;

/** One pen contact on the document. */
export type InkMark = Readonly<{
  at: number;
  author: string;
  blocks: readonly InkMarkBlock[];
  brush: InkBrush;
  direction: InkDirection;
  id: string;
  margin?: InkMargin;
  samples: readonly InkSample[];
}>;

/** Input accepted when adding a new ink mark. */
export type InkMarkInput = Readonly<{
  at: number;
  blocks: ReadonlyArray<Omit<InkCopy, 'id'> & Omit<InkMarkBlock, 'copy'>>;
  brush: InkBrush;
  direction: InkDirection;
  margin?: InkMargin;
  samples: readonly InkSample[];
}>;

/** Discriminated union of active ink tools. */
export type InkTool =
  | Readonly<{ brush: InkBrush; type: 'draw' }>
  | Readonly<{
      mode?: 'partial' | 'stroke';
      only?: 'all' | 'highlighter';
      size: number;
      type: 'erase';
    }>
  | Readonly<{ color?: string; type: 'laser' }>
  | Readonly<{ type: 'lasso' }>;

/** How a view renders digitized marks: hidden, dimmed at 30% opacity, or full opacity. */
export type InkDigitizedMode = 'dim' | 'hide' | 'show';

/** Position, orientation, and visibility of the on-screen ink straightedge ruler. */
export type InkRulerState = Readonly<{
  angle: number;
  visible: boolean;
  x: number;
  y: number;
}>;

/** Per-view ink UI state. */
export type InkViewState = {
  digitizedMode: InkDigitizedMode;
  fingerDraws: boolean;
  hidden: boolean;
  hiddenAuthors: readonly string[];
  picked: readonly string[];
  printInk: boolean;
  replaying: boolean;
  ruler: InkRulerState;
  tool: InkTool | null;
};

/** Where a copy's block stands now. */
export type InkCopyPlace = Readonly<{
  key: NodeKey;
  kind: 'changed' | 'live';
}>;

/** A word's character offsets in its saved copy's text. */
export type InkPassageWord = Readonly<{
  end: number;
  start: number;
}>;

/** Provenance metadata recorded when an ink mark is digitized/addressed. */
export type InkDigitizedMeta = Readonly<{
  at?: number;
  by?: string;
  changeIds?: readonly string[];
  roundId?: string;
  threadIds?: readonly string[];
}>;

/** Lifecycle status of an ink review round. */
export type InkRoundStatus = 'answered' | 'approved' | 'pending';

/** One synced ink review round submitted or approved by an author. */
export type InkRoundRecord = Readonly<{
  author: string;
  id: string;
  markIds: readonly string[];
  status: InkRoundStatus;
  submittedAt: number;
}>;

/** Options for submitting a review round. */
export type InkSubmitRoundOptions = Readonly<{
  status?: 'approved' | 'pending';
}>;

/** One spatial cluster of nearby ink marks inside an `InkPassage`. */
export type InkPassageCluster = Readonly<{
  id: string;
  markIds: readonly string[];
  position: 'margin' | 'text';
  words: readonly number[];
}>;

/** One mark's metadata, touched words, and point gaps inside an `InkPassage`. */
export type InkPassageMark = Readonly<{
  author: string;
  gaps: readonly number[];
  id: string;
  kind: 'highlighter' | 'pen';
  margin?: InkMargin['side'];
  roundId?: string;
  shape: 'box' | 'flow' | 'rigid' | 'span';
  words: readonly number[];
}>;

/** One run of marked lines on a live block. */
export type InkPassage = Readonly<{
  block: string;
  clusters: readonly InkPassageCluster[];
  copy: string;
  marks: readonly InkPassageMark[];
  start: number;
  text: string;
  words: readonly InkPassageWord[];
}>;

/** Presentation mode of a stroke-backed text block. */
export type InkStrokeTextMode = 'stroke' | 'text';

/** One timed polyline stroke inside a stroke-backed text playback payload. */
export type InkPlaybackStroke = Readonly<{
  brush: InkBrush;
  endMs: number;
  halfWidths?: readonly number[];
  points: ReadonlyArray<readonly [x: number, y: number]>;
  role?: 'strike' | 'write';
  startMs: number;
}>;

/** Content-addressed stroke-playback geometry bound to one editable text block. */
export type InkStrokePlaybackPayload = Readonly<{
  baselineY?: number;
  bleedY?: number;
  height: number;
  strokes: readonly InkPlaybackStroke[];
  width: number;
}>;

/** Resolved binding for one editable text block. */
export type InkStrokeTextBinding = Readonly<{
  blockId: string;
  blobUri: string;
  endMs: number;
  id: string;
  key: NodeKey;
  liveText: string;
  mode: InkStrokeTextMode;
  startMs: number;
  textModified: boolean;
  textSnapshot: string;
}>;

/** Input accepted by `bindStrokeText`. */
export type InkStrokeTextBindingInput = Readonly<{
  blockId: string;
  blobUri: string;
  endMs: number;
  id?: string;
  mode?: InkStrokeTextMode;
  startMs: number;
  textSnapshot?: string;
}>;

/** One authored suggestion highlight span inside a passage's live text. */
export type InkPassageSvgSuggestion = Readonly<{
  end: number;
  kind: 'delete' | 'insert';
  start: number;
}>;

/** Measured line-box geometry for one visual line. */
export type InkPassageSvgLineBox = Readonly<{
  endOffset: number;
  relativeRect: InkBox | null;
  startOffset: number;
  viewportRect: InkBox;
}>;

/** Measured block layout. */
export type InkPassageSvgBlockLayout = Readonly<{
  blockGeometry?: Readonly<{
    relativeRect: InkBox | null;
    viewportRect: InkBox;
  }>;
  lines: readonly InkPassageSvgLineBox[];
  text?: string;
}>;

/** Options for pure-JS headless SVG rendering of an `InkPassage`. */
export type InkPassageSvgOptions = Readonly<{
  lineBoxes?: Readonly<Record<string, InkPassageSvgBlockLayout>>;
  maxSide?: number;
  priorMarkIds?: readonly string[];
  suggestions?: readonly InkPassageSvgSuggestion[];
}>;

/** Options for pure-JS static HTML ink export via `renderInkDocumentSvg`. */
export type InkDocumentSvgOptions = Readonly<{
  includeDigitized?: boolean;
  maxSide?: number;
}>;

/** Pure-JS zero-DOM SVG renders and metadata for one `InkPassage`. */
export type InkPassageSvg = Readonly<{
  boxes: Readonly<Record<string, readonly [number, number, number, number]>>;
  inkAlone: string;
  inkOnText: string;
  voids: Readonly<Record<number, string>>;
}>;

/**
 * Zero-DOM SVG path serializer for ink strokes.
 */
export function strokeToSvgPath(points: readonly InkPoint[]): string {
  const valid: InkPoint[] = [];
  for (const pt of points) {
    if (
      pt &&
      typeof pt.x === 'number' &&
      typeof pt.y === 'number' &&
      Number.isFinite(pt.x) &&
      Number.isFinite(pt.y)
    ) {
      valid.push(pt);
    }
  }
  if (valid.length === 0) return '';
  let d = `M ${valid[0].x} ${valid[0].y}`;
  for (let i = 1; i < valid.length; i += 1) {
    d += ` L ${valid[i].x} ${valid[i].y}`;
  }
  return d;
}

const UTF8_ENCODER = new TextEncoder();

/** Encode an `InkStrokePlaybackPayload` into deterministic UTF-8 bytes for `BlobStore`. */
export function encodeInkStrokePayload(
  payload: InkStrokePlaybackPayload
): Uint8Array {
  return UTF8_ENCODER.encode(JSON.stringify(payload));
}

/** Pure-JS zero-DOM SVG renderer for an `InkPassage`. */
export function renderInkPassageSvg(
  _editor: Editor,
  _passage: InkPassage,
  _options?: InkPassageSvgOptions
): InkPassageSvg | null {
  return {
    boxes: {},
    inkAlone: '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
    inkOnText: '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
    voids: {},
  };
}

/** Pure-JS zero-DOM HTML/SVG renderer for every live ink passage in `editor`. */
export function renderInkDocumentSvg(
  _editor: Editor,
  _options?: InkDocumentSvgOptions
): string | null {
  return null;
}

export const InkPlugin = definePlugin({
  api: ({ editor }) => {
    const ed = editor;
    return {
      canRemoveMark: (_id: string): boolean => true,
      copy: (_id: string): InkCopy | undefined => undefined,
      digitized: (_id: string): InkDigitizedMeta | undefined => undefined,
      documentSvg: (options?: InkDocumentSvgOptions): string | null =>
        renderInkDocumentSvg(ed, options),
      listStrokes: (canvasId: string): InkStroke[] => {
        const recs = ed.read.records();
        const key = `ink:${canvasId}`;
        const col = Object.hasOwn(recs, key) ? recs[key] : {};
        return Object.values(col) as InkStroke[];
      },
      liveMarks: (): readonly InkMark[] => [],
      mark: (_id: string): InkMark | undefined => undefined,
      marks: (): readonly InkMark[] => [],
      overlayStaticHtml: (
        html: string,
        _options?: InkDocumentSvgOptions
      ): string => html,
      passages: (_ids: readonly string[]): readonly InkPassage[] => [],
      place: (_copyId: string): InkCopyPlace | undefined => undefined,
      round: (_id: string): InkRoundRecord | undefined => undefined,
      rounds: (): readonly InkRoundRecord[] => [],
      shownMarks: (): readonly InkMark[] => [],
      strokeText: (_blockId: string): InkStrokeTextBinding | null => null,
      strokeTexts: (): readonly InkStrokeTextBinding[] => [],
      toSvgPath: strokeToSvgPath,
    };
  },
  commands: ({ editor }) => {
    const ed = editor;
    return {
      add: (_input: InkMarkInput): string => '',
      addStroke: (canvasId: string, stroke: InkStroke) => {
        ed.tx((tx) => {
          tx.setRecord(`ink:${canvasId}`, stroke.id, stroke);
        });
      },
      bindStrokeText: (_input: InkStrokeTextBindingInput): string => '',
      dropDigitized: (_ids?: readonly string[]): string[] => [],
      duplicateMarks: (
        _ids: readonly string[],
        _offset?: Readonly<{ dx?: number; dy?: number }>
      ): string[] => [],
      reanchor: (
        _entries: ReadonlyArray<Readonly<{ id: string; input: InkMarkInput }>>
      ): string[] => [],
      remove: (_ids: readonly string[]): void => {},
      removeStroke: (canvasId: string, strokeId: string) => {
        ed.tx((tx) => {
          tx.deleteRecord(`ink:${canvasId}`, strokeId);
        });
      },
      setDigitized: (
        _ids: readonly string[],
        _value: boolean | InkDigitizedMeta
      ): void => {},
      setStrokeTextMode: (
        _blockId: string,
        _mode: InkStrokeTextMode
      ): boolean => false,
      submitRound: (
        _markIds?: readonly string[],
        _options?: InkSubmitRoundOptions
      ): InkRoundRecord | null => null,
      unbindStrokeText: (_blockId: string): boolean => false,
      updateMarks: (
        _ids: readonly string[],
        _patch: Readonly<{ brush: Partial<InkBrush> }>
      ): string[] => [],
    };
  },
  dom: {
    element: () => ({
      foreignSurface: 'foreign-widget',
      tag: 'div',
      void: true,
      widget: true,
    }),
  },
  key: 'ink',
  node: { type: 'ink', void: true },
  renderStatic: () => '<figure data-ink-canvas="true"></figure>',
  stateFields: (): InkViewState => ({
    digitizedMode: 'hide',
    fingerDraws: false,
    hidden: false,
    hiddenAuthors: [],
    picked: [],
    printInk: true,
    replaying: false,
    ruler: { angle: 0, visible: false, x: 0, y: 0 },
    tool: null,
  }),
});

export { InkPlugin as BaseInkPlugin };
export type InkElement = ElementNode & { readonly type: 'ink' };
