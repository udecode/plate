export type BrowserNativeEventTraceType =
  | 'beforeinput'
  | 'compositionend'
  | 'compositionstart'
  | 'compositionupdate'
  | 'input'
  | 'keydown'
  | 'pointerdown'
  | 'selectionchange';

export type BrowserNativeEventTraceNodeSnapshot = {
  nodeName: string | null;
  parentNodeName: string | null;
  parentPath: string | null;
  parentSignature: string | null;
  path: string | null;
  text: string | null;
};

export type BrowserNativeEventTraceSelectionSnapshot = {
  anchor: BrowserNativeEventTraceNodeSnapshot | null;
  anchorOffset: number | null;
  collapsed: boolean | null;
  focus: BrowserNativeEventTraceNodeSnapshot | null;
  focusOffset: number | null;
  rangeCount: number;
  selectedText: string;
};

export type BrowserNativeEventTraceRect = {
  height: number;
  width: number;
  x: number;
  y: number;
};

export type BrowserNativeEventTraceTargetRangeSnapshot = {
  collapsed: boolean;
  end: BrowserNativeEventTraceNodeSnapshot;
  endOffset: number;
  rects: BrowserNativeEventTraceRect[];
  start: BrowserNativeEventTraceNodeSnapshot;
  startOffset: number;
};

export type BrowserNativeEventTraceTextNodeSnapshot = {
  id: string;
  parentPath: string | null;
  parentSignature: string;
  text: string;
};

export type BrowserNativeEventTraceTextNodeDelta = {
  after: BrowserNativeEventTraceTextNodeSnapshot | null;
  before: BrowserNativeEventTraceTextNodeSnapshot | null;
  type: 'added' | 'deleted' | 'modified' | 'moved';
};

export type BrowserNativeEventTraceDOMDelta = {
  textNodes: BrowserNativeEventTraceTextNodeDelta[];
};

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

export type BrowserNativeEventTraceSnapshot = {
  anomalies: BrowserNativeEventTraceAnomaly[];
  entries: BrowserNativeEventTraceEntry[];
};

export type BrowserNativeEventTraceOptions = {
  events?: readonly BrowserNativeEventTraceType[];
  maxEntries?: number;
};
