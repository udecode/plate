import type { AtLeastOne } from './types-kernel';

export type * from './types-native-event-trace';
export type * from './types-snapshots';

/** The element a read runs against: a Playwright locator, or a page reached another way. */
export type EditorRoot = {
  evaluate: <R, Arg>(
    pageFunction: (element: HTMLElement, arg: Arg) => R | Promise<R>,
    arg?: Arg
  ) => Promise<R>;
};

export type BrowserNumberBudget =
  | number
  | { exact: number; max?: never; min?: never }
  | (AtLeastOne<{ max: number; min: number }> & { exact?: never });

export type SelectionSnapshot = {
  anchor: { path: number[]; offset: number };
  focus: { path: number[]; offset: number };
};

export type BrowserRawViewSelectionOwner = {
  childRoot: string;
  ownerPath: number[];
  ownerRoot: string;
};

export type BrowserRawViewSelectionPoint = {
  owner?: BrowserRawViewSelectionOwner;
  point: { path: number[]; offset: number; root?: string };
};

export type BrowserRawViewSelectionSnapshot = {
  anchor: BrowserRawViewSelectionPoint;
  focus: BrowserRawViewSelectionPoint;
  segments: { backward: boolean; [key: string]: unknown };
};

export type DOMSelectionSnapshot = {
  anchorNodeText: string | null;
  anchorOffset: number;
  focusNodeText: string | null;
  focusOffset: number;
};

export type DOMSelectionLocationSnapshot = {
  anchorOffset: number | null;
  anchorPath: number[] | null;
  anchorText: string | null;
  isCollapsed: boolean | null;
};

export type DOMSelectionLocationExpectation =
  AtLeastOne<DOMSelectionLocationSnapshot>;

export type BrowserNativeSelectionSummary = {
  collapsed: boolean | null;
  rangeCount: number;
  selection: SelectionSnapshot | null;
  textLength: number;
};

export type BrowserViewSelectionSnapshot = {
  active: boolean;
  anchor: SelectionPoint | null;
  focus: SelectionPoint | null;
  markerCount: number;
  markerPaths: Array<string | null>;
  markerRects: SelectionRectSnapshot[];
  selection: SelectionSnapshot | null;
  textLength: number;
};

export type BrowserDisplayedSelectionSnapshot = {
  displayed: SelectionSnapshot | null;
  doubleHighlighted: boolean;
  hasVisibleEditorSelection: boolean;
  hasVisibleSelection: boolean;
  model: SelectionSnapshot | null;
  native: BrowserNativeSelectionSummary;
  source: 'native' | 'none' | 'view';
  view: BrowserViewSelectionSnapshot;
};

export type ClipboardPayloadSnapshot = {
  html: string | null;
  markdown?: string | null;
  fragment?: string | null;
  text: string;
  types: string[];
};

export type SelectionRectSnapshot = {
  x: number;
  y: number;
  width: number;
  height: number;
};

/**
 * How a Playwright project delivers `editor.clipboard.pasteText` and `pasteHtml`: `'native'` writes the system
 * clipboard and presses the paste shortcut, `'event'` dispatches a synthetic paste event, and `'handle'` inserts through
 * the page handle as a stand-in.
 */
export type BrowserClipboardTransport = 'event' | 'handle' | 'native';

export type BrowserTestOptions = {
  clipboardTransport?: BrowserClipboardTransport;
};

export type SelectionPoint = SelectionSnapshot['anchor'];

export type RangeAnchorAssociation =
  | 'forward'
  | 'backward'
  | 'outward'
  | 'inward';

export type SelectionAnchorHandle = {
  id: string;
};

export type SelectionCaptureOptions = {
  association?: RangeAnchorAssociation;
};

export type BrowserDOMPathOptions = {
  align?: 'center' | 'end' | 'nearest' | 'start';
  timeoutMs?: number;
};

export type BrowserTextPathRangeClickOptions = BrowserDOMPathOptions & {
  endOffset: number;
  xAffinity?: 'center' | 'end' | 'start';
  path: number[];
  startOffset: number;
};

export type BrowserTextOffsetClickOptions = {
  clickCount?: number;
  offset: number;
  path: number[];
  waitForSelectionSync?: boolean;
};

export type BrowserDragTextRangeOptions = {
  direction?: 'backward' | 'forward';
  endAffinity?: 'after' | 'inside';
  endOffset: number;
  endText?: string;
  endTextNodeIndex?: number;
  settleMs?: number;
  startOffset: number;
  steps?: number;
  text: string;
  textNodeIndex?: number;
};

export type BrowserDoubleClickDragTextRangeOptions = {
  doubleClickOffset: number;
  endOffset: number;
  gestureDelayMs?: number;
  steps?: number;
  text: string;
  textNodeIndex?: number;
};

export type OffsetExpectation = number | readonly [number, number];

export type SelectionSnapshotExpectation = {
  anchor: { path: number[]; offset: OffsetExpectation };
  focus: { path: number[]; offset: OffsetExpectation };
};

export type DOMSelectionSnapshotExpectation = {
  anchorNodeText: string | null;
  anchorOffset: OffsetExpectation;
  focusNodeText: string | null;
  focusOffset: OffsetExpectation;
};

export type CollapsedModelDOMSelectionExpectation = {
  offset: OffsetExpectation;
  path: number[];
  text: string;
};

export type HtmlNormalizationOptions = {
  ignoreClasses?: boolean;
  ignoreInlineStyles?: boolean;
  ignoreDir?: boolean;
};

export type ReadyOptions = {
  editor?: 'visible';
  placeholder?: 'visible' | 'hidden';
  selector?: string;
  text?: RegExp | string;
  selection?: 'settled' | SelectionSnapshot;
  timeoutMs?: number;
};

export type EditorSurfaceOptions = {
  frame?: string;
  scope?: string;
};

export type OpenExampleOptions = {
  query?:
    | Record<string, boolean | null | number | string | undefined>
    | URLSearchParams
    | string;
  ready?: ReadyOptions;
  surface?: EditorSurfaceOptions;
};

export type BrowserSelectionContractExpectation = AtLeastOne<{
  domSelection?: DOMSelectionSnapshotExpectation;
  domSelectionTarget?: DOMSelectionLocationExpectation;
  hasVisibleEditorSelection?: boolean;
  hasVisibleSelection?: boolean;
  noDoubleSelectionHighlight?: true;
  selectedText?: string;
  selection?: SelectionSnapshotExpectation;
}>;
