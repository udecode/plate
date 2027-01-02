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

/** The pen of a mark. `opacity` runs from 0 to 1, and `size` is the width of its line at full pressure. */
export type InkBrush = Readonly<{
  color: string;
  opacity: number;
  size: number;
  style?: InkBrushStyle;
}>;

/** One pen sample: a place in the mark's space, a pressure from 0 to 1, and the milliseconds since the mark's `at`. */
export type InkSample = readonly [
  x: number,
  y: number,
  pressure: number,
  time: number,
];

/** A rectangle in ink-layer or block-local CSS pixels. */
export type InkBox = Readonly<
  Record<'height' | 'left' | 'top' | 'width', number>
>;

/** One visual line of a copied block: the text offset it ends at, and its box inside the block's box. */
export type InkLine = InkBox & Readonly<{ end: number }>;

/** Words that a mark marks in one block, and where they sat on their line, inside the block's box. */
export type InkRun = Readonly<
  Record<'end' | 'left' | 'start' | 'width', number>
>;

/** A note in the margin beside its block: its side, and how far past the block's edge it reaches. */
export type InkMargin = Readonly<{ reach: number; side: 'left' | 'right' }>;

/** A block as it was when a mark was drawn on it. */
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
export type InkMarkInput = Omit<InkMark, 'author' | 'blocks' | 'id'> &
  Readonly<{
    blocks: ReadonlyArray<Omit<InkCopy, 'id'> & Omit<InkMarkBlock, 'copy'>>;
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

/** A word's character offsets in its saved copy's text. */
export type InkPassageWord = Readonly<{ end: number; start: number }>;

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

/** One authored suggestion highlight span inside a passage's live text. */
export type InkPassageSvgSuggestion = InkPassageWord &
  Readonly<{ kind: 'delete' | 'insert' }>;

/** Where a block or a line was measured: inside its container, or in the window. */
type InkMeasuredRect =
  | Readonly<{ relativeRect: InkBox; viewportRect?: InkBox }>
  | Readonly<{ relativeRect: null; viewportRect: InkBox }>;

/** Measured line-box geometry for one visual line. */
export type InkPassageSvgLineBox = InkMeasuredRect &
  Readonly<{ endOffset: number; startOffset: number }>;

/** Measured block layout. */
export type InkPassageSvgBlockLayout = Readonly<{
  blockGeometry?: InkMeasuredRect;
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

/** Options for drawing the ink of a whole document, as `renderInkDocumentSvg` and `renderInkDocumentPngs` do. */
export type InkDocumentSvgOptions = Readonly<{
  includeDigitized?: boolean;
  maxSide?: number;
}>;

/** Options for `overlayInkOnStaticHtml`. With a `root`, only the ink in that root of the document is drawn. */
export type InkStaticHtmlOptions = InkDocumentSvgOptions &
  Readonly<{ root?: string }>;

/**
 * Two pictures of one passage, each mark's box in them in pixels, and the
 * label of each inline void by its character offset in the passage's block.
 */
export type InkPassageSvg = Readonly<{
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
