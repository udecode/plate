import type { ReactRenderProfilerSnapshot } from './render-profiler';
import type { AtLeastOne, BrowserKernelTraceEntry } from './types-kernel';

/** Rendered zero-width placeholder marker shape. */
export type PlaceholderShape = {
  hasBr: boolean;
  hasFEFF: boolean;
  kind: string | null;
};

/** The element a read runs against: a Playwright locator, or a page reached another way. */
export type EditorRoot = {
  evaluate: <R, Arg>(
    pageFunction: (element: HTMLElement, arg: Arg) => R | Promise<R>,
    arg?: Arg
  ) => Promise<R>;
};

/** Exact or bounded numeric assertion used by browser proof steps. */
export type BrowserNumberBudget =
  | number
  | { exact: number; max?: never; min?: never }
  | (AtLeastOne<{ max: number; min: number }> & { exact?: never });

/** Model selection snapshot captured from the editor runtime. */
export type SelectionSnapshot = {
  anchor: { path: number[]; offset: number };
  focus: { path: number[]; offset: number };
};

/** Owner metadata for a raw view-selection snapshot. */
export type BrowserRawViewSelectionOwner = {
  childRoot: string;
  ownerPath: number[];
  ownerRoot: string;
};

/** Point in a raw view-selection snapshot. */
export type BrowserRawViewSelectionPoint = {
  owner?: BrowserRawViewSelectionOwner;
  point: { path: number[]; offset: number; root?: string };
};

/** Raw view-selection snapshot captured from editor view state. */
export type BrowserRawViewSelectionSnapshot = {
  anchor: BrowserRawViewSelectionPoint;
  focus: BrowserRawViewSelectionPoint;
  segments: { backward: boolean; [key: string]: unknown };
};

/** Browser-native DOM selection snapshot. */
export type DOMSelectionSnapshot = {
  anchorNodeText: string | null;
  anchorOffset: number;
  focusNodeText: string | null;
  focusOffset: number;
};

/** DOM selection endpoints with resolved node-location metadata. */
export type DOMSelectionLocationSnapshot = {
  anchorOffset: number | null;
  anchorPath: number[] | null;
  anchorText: string | null;
  isCollapsed: boolean | null;
};

export type DOMSelectionLocationExpectation =
  AtLeastOne<DOMSelectionLocationSnapshot>;

/** Combined model and native selection summary for proof assertions. */
export type BrowserNativeSelectionSummary = {
  collapsed: boolean | null;
  rangeCount: number;
  selection: SelectionSnapshot | null;
  textLength: number;
};

/** Editor view-selection snapshot used by browser proof helpers. */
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

/** Displayed selection snapshot for one root in the rendered document. */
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

/** Clipboard payload snapshot captured during paste/copy proof. */
export type ClipboardPayloadSnapshot = {
  html: string | null;
  markdown?: string | null;
  fragment?: string | null;
  text: string;
  types: string[];
};

/** Client-rect bounds for a visible selection segment. */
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

/** Project `use` options the editor browser harness reads. */
export type BrowserTestOptions = {
  clipboardTransport?: BrowserClipboardTransport;
};

/** Native event categories recorded by the browser trace helper. */
export type BrowserNativeEventTraceType =
  | 'beforeinput'
  | 'compositionend'
  | 'compositionstart'
  | 'compositionupdate'
  | 'input'
  | 'keydown'
  | 'pointerdown'
  | 'selectionchange';

/** DOM node summary captured in a native event trace. */
export type BrowserNativeEventTraceNodeSnapshot = {
  nodeName: string | null;
  parentNodeName: string | null;
  parentPath: string | null;
  parentSignature: string | null;
  path: string | null;
  text: string | null;
};

/** Selection summary captured during a native event trace. */
export type BrowserNativeEventTraceSelectionSnapshot = {
  anchor: BrowserNativeEventTraceNodeSnapshot | null;
  anchorOffset: number | null;
  collapsed: boolean | null;
  focus: BrowserNativeEventTraceNodeSnapshot | null;
  focusOffset: number | null;
  rangeCount: number;
  selectedText: string;
};

/** Rectangle captured from native event target ranges. */
export type BrowserNativeEventTraceRect = {
  height: number;
  width: number;
  x: number;
  y: number;
};

/** Target-range snapshot captured from a native input event. */
export type BrowserNativeEventTraceTargetRangeSnapshot = {
  collapsed: boolean;
  end: BrowserNativeEventTraceNodeSnapshot;
  endOffset: number;
  rects: BrowserNativeEventTraceRect[];
  start: BrowserNativeEventTraceNodeSnapshot;
  startOffset: number;
};

/** Text-node snapshot captured before or after a native event. */
export type BrowserNativeEventTraceTextNodeSnapshot = {
  id: string;
  parentPath: string | null;
  parentSignature: string;
  text: string;
};

/** Text-node before/after delta captured by native event tracing. */
export type BrowserNativeEventTraceTextNodeDelta = {
  after: BrowserNativeEventTraceTextNodeSnapshot | null;
  before: BrowserNativeEventTraceTextNodeSnapshot | null;
  type: 'added' | 'deleted' | 'modified' | 'moved';
};

/** DOM delta captured around one native event. */
export type BrowserNativeEventTraceDOMDelta = {
  textNodes: BrowserNativeEventTraceTextNodeDelta[];
};

/** Suspicious native-event trace finding. */
export type BrowserNativeEventTraceAnomaly = {
  detail: string;
  type:
    | 'composition-mismatch'
    | 'data-content-mismatch'
    | 'inputtype-mismatch'
    | 'missing-beforeinput'
    | 'node-type-change'
    | 'parent-mismatch'
    | 'selection-jump'
    | 'sibling-created';
};

/** One recorded native browser event with selection and DOM evidence. */
export type BrowserNativeEventTraceEntry = {
  cancelable: boolean;
  /** Viewport x in CSS pixels for pointerdown entries. */
  clientX: number | null;
  /** Viewport y in CSS pixels for pointerdown entries. */
  clientY: number | null;
  data: string | null;
  domDelta: BrowserNativeEventTraceDOMDelta | null;
  inputType: string | null;
  isComposing: boolean | null;
  /** False for events a script dispatched; true for browser-delivered input. */
  isTrusted: boolean;
  /** `KeyboardEvent.key` for keydown entries. */
  key: string | null;
  /** `KeyboardEvent.keyCode` for keydown entries; 229 while an IME owns the key. */
  keyCode: number | null;
  selection: BrowserNativeEventTraceSelectionSnapshot;
  /** Increases by one per recorded entry from the trace start, so entries stay ordered after the cap trims older ones. */
  seq: number;
  targetRanges: BrowserNativeEventTraceTargetRangeSnapshot[];
  timestamp: number;
  type: BrowserNativeEventTraceType;
};

/** Complete native event trace snapshot. */
export type BrowserNativeEventTraceSnapshot = {
  anomalies: BrowserNativeEventTraceAnomaly[];
  entries: BrowserNativeEventTraceEntry[];
};

/** Options for installing a native event trace recorder in the page. */
export type BrowserNativeEventTraceOptions = {
  events?: readonly BrowserNativeEventTraceType[];
  maxEntries?: number;
};

/** Focus ownership snapshot for editor and native controls. */
export type FocusOwnerSnapshot = {
  isContentEditable: boolean;
  kind: 'contenteditable' | 'editor' | 'internal-control' | 'none' | 'outside';
  role: string | null;
  tagName: string | null;
  testId: string | null;
};

/** Rendered zero-width node shape captured from the DOM. */
export type BrowserZeroWidthNodeShape = {
  hasBr: boolean;
  hasFEFF: boolean;
  html: string;
  index: number;
  kind: string | null;
  length: string | null;
  textContent: string;
};

/** Rendered block DOM shape used by structure assertions. */
export type RenderedBlockDOMShapeSnapshot = {
  index: number;
  innerText: string;
  lineBoxCount: number;
  textContent: string;
  unexpectedZeroWidthBreaks: BrowserZeroWidthNodeShape[];
  zeroWidthNodes: BrowserZeroWidthNodeShape[];
};

/** Expected rendered DOM shape for proof assertions. */
export type RenderedDOMShapeExpectation = {
  blockIndex?: number;
} & AtLeastOne<{
  domSelectionTarget?: DOMSelectionLocationExpectation;
  innerText?: string;
  lineBoxCount?: number | AtLeastOne<{ max: number; min: number }>;
  noUnexpectedZeroWidthBreaks?: true;
  textContent?: string;
  zeroWidthBreakCount?: number;
  zeroWidthCount?: number;
}>;

/** Point shape reused from a model selection snapshot. */
export type SelectionPoint = SelectionSnapshot['anchor'];

/** Association used when capturing or restoring selection anchors. */
export type RangeAnchorAssociation =
  | 'forward'
  | 'backward'
  | 'outward'
  | 'inward';

/** Serializable selection anchor used by replay helpers. */
export type SelectionAnchorHandle = {
  id: string;
};

/** Options for capturing model and DOM selection snapshots. */
export type SelectionCaptureOptions = {
  association?: RangeAnchorAssociation;
};

/** Options for resolving a DOM node from an editor path. */
export type BrowserDOMPathOptions = {
  align?: 'center' | 'end' | 'nearest' | 'start';
  timeoutMs?: number;
};

/** Options for clicking a text range resolved by editor path. */
export type BrowserTextPathRangeClickOptions = BrowserDOMPathOptions & {
  endOffset: number;
  xAffinity?: 'center' | 'end' | 'start';
  path: number[];
  startOffset: number;
};

/** Options for clicking a text node at a character offset. */
export type BrowserTextOffsetClickOptions = {
  clickCount?: number;
  offset: number;
  path: number[];
  waitForSelectionSync?: boolean;
};

/** Options for dragging across a resolved text range. */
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

/** Options for double-click drag selection across text. */
export type BrowserDoubleClickDragTextRangeOptions = {
  doubleClickOffset: number;
  endOffset: number;
  gestureDelayMs?: number;
  steps?: number;
  text: string;
  textNodeIndex?: number;
};

/** Exact or inclusive offset expectation for selection assertions. */
export type OffsetExpectation = number | readonly [number, number];

/** Expected model selection snapshot shape. */
export type SelectionSnapshotExpectation = {
  anchor: { path: number[]; offset: OffsetExpectation };
  focus: { path: number[]; offset: OffsetExpectation };
};

/** Expected browser-native DOM selection snapshot shape. */
export type DOMSelectionSnapshotExpectation = {
  anchorNodeText: string | null;
  anchorOffset: OffsetExpectation;
  focusNodeText: string | null;
  focusOffset: OffsetExpectation;
};

/** Expected collapsed model and DOM selection agreement. */
export type CollapsedModelDOMSelectionExpectation = {
  offset: OffsetExpectation;
  path: number[];
  text: string;
};

/** Options for normalizing HTML before paste or clipboard assertions. */
export type HtmlNormalizationOptions = {
  ignoreClasses?: boolean;
  ignoreInlineStyles?: boolean;
  ignoreDir?: boolean;
};

/** Options for waiting until an editor example route is ready. */
export type ReadyOptions = {
  editor?: 'visible';
  placeholder?: 'visible' | 'hidden';
  selector?: string;
  text?: RegExp | string;
  selection?: 'settled' | SelectionSnapshot;
  timeoutMs?: number;
};

/** Options for locating an editor surface on an example route. */
export type EditorSurfaceOptions = {
  frame?: string;
  scope?: string;
};

/** Options for opening and preparing an editor example route. */
export type OpenExampleOptions = {
  query?:
    | Record<string, boolean | null | number | string | undefined>
    | URLSearchParams
    | string;
  ready?: ReadyOptions;
  surface?: EditorSurfaceOptions;
};

/** Serialized editor state captured from an example route. */
export type EditorSnapshot = {
  text: string;
  blockTexts: string[];
  renderedBlocks: RenderedBlockDOMShapeSnapshot[];
  selectedText: string;
  selection: SelectionSnapshot | null;
  domSelection: DOMSelectionSnapshot | null;
  focusOwner: FocusOwnerSnapshot;
  kernelTrace: BrowserKernelTraceEntry[];
  lastCommit: unknown;
  placeholderShape: PlaceholderShape | null;
};

/** Summary of a rendered editor shell node. */
export type BrowserShellSummary = {
  isInline: boolean;
  isVoid: boolean;
  kind: string | null;
  path: string | null;
  nodeKey: string | null;
  tagName: string | null;
};

/** Snapshot of selected rendered shell nodes. */
export type BrowserSelectedShellSnapshot = {
  element: BrowserShellSummary | null;
  node: BrowserShellSummary | null;
  offset: number;
  path: number[];
  point: 'anchor' | 'focus';
};

/** Snapshot of rendered shell nodes related to selection. */
export type BrowserSelectionShellsSnapshot = {
  anchor: BrowserSelectedShellSnapshot;
  focus: BrowserSelectedShellSnapshot;
  nodeKeys: string[];
};

/** Editor snapshot with rendered shell and DOM shape evidence. */
export type BrowserRenderStateSnapshot = EditorSnapshot & {
  renderCounts: ReactRenderProfilerSnapshot;
  selectionShells: BrowserSelectionShellsSnapshot | null;
};

/** Browser-side trace entry emitted by scenario runners. */
export type BrowserTraceEntry = {
  label: string;
  snapshot: EditorSnapshot;
  stepIndex: number | null;
};

/** Expected selection state for `assertBrowserSelectionContract`. */
export type BrowserSelectionContractExpectation = AtLeastOne<{
  domSelection?: DOMSelectionSnapshotExpectation;
  domSelectionTarget?: DOMSelectionLocationExpectation;
  hasVisibleEditorSelection?: boolean;
  hasVisibleSelection?: boolean;
  noDoubleSelectionHighlight?: true;
  selectedText?: string;
  selection?: SelectionSnapshotExpectation;
}>;
