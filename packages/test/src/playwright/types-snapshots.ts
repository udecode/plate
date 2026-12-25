import type { ReactRenderProfilerSnapshot } from './render-profiler';
import type {
  DOMSelectionLocationExpectation,
  DOMSelectionSnapshot,
  SelectionSnapshot,
} from './types-core';
import type { AtLeastOne, BrowserKernelTraceEntry } from './types-kernel';

export type PlaceholderShape = {
  hasBr: boolean;
  hasFEFF: boolean;
  kind: string | null;
};

export type FocusOwnerSnapshot = {
  isContentEditable: boolean;
  kind: 'contenteditable' | 'editor' | 'internal-control' | 'none' | 'outside';
  role: string | null;
  tagName: string | null;
  testId: string | null;
};

export type BrowserZeroWidthNodeShape = {
  hasBr: boolean;
  hasFEFF: boolean;
  html: string;
  index: number;
  kind: string | null;
  length: string | null;
  textContent: string;
};

export type RenderedBlockDOMShapeSnapshot = {
  index: number;
  innerText: string;
  lineBoxCount: number;
  textContent: string;
  unexpectedZeroWidthBreaks: BrowserZeroWidthNodeShape[];
  zeroWidthNodes: BrowserZeroWidthNodeShape[];
};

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

export type BrowserShellSummary = {
  isInline: boolean;
  isVoid: boolean;
  kind: string | null;
  path: string | null;
  nodeKey: string | null;
  tagName: string | null;
};

export type BrowserSelectedShellSnapshot = {
  element: BrowserShellSummary | null;
  node: BrowserShellSummary | null;
  offset: number;
  path: number[];
  point: 'anchor' | 'focus';
};

export type BrowserSelectionShellsSnapshot = {
  anchor: BrowserSelectedShellSnapshot;
  focus: BrowserSelectedShellSnapshot;
  nodeKeys: string[];
};

export type BrowserRenderStateSnapshot = EditorSnapshot & {
  renderCounts: ReactRenderProfilerSnapshot;
  selectionShells: BrowserSelectionShellsSnapshot | null;
};

export type BrowserTraceEntry = {
  label: string;
  snapshot: EditorSnapshot;
  stepIndex: number | null;
};
