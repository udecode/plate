import type { ElementNode, NodeKey } from '../../core';

/** Single 2D ink coordinate sample with optional pressure value. */
export interface InkPoint {
  readonly pressure?: number;
  readonly x: number;
  readonly y: number;
}

/** Freehand ink stroke with color, width, and sampled points. */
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

/** Element node representing an embedded ink canvas block. */
export type InkElement = ElementNode & { readonly type: 'ink' };
