import type {
  BrowserDisplayedSelectionSnapshot,
  BrowserKernelTraceEntry,
  BrowserTextPathRangeClickOptions,
  DOMSelectionLocationSnapshot,
  DOMSelectionSnapshot,
  EditorSnapshot,
  FocusOwnerSnapshot,
  PlaceholderShape,
  RenderedBlockDOMShapeSnapshot,
  SelectionPoint,
  SelectionSnapshot,
} from './types';

export type RootInteractionState = {
  hasDOMSelection: boolean;
  hasSelectionHandle: boolean;
  hasUsableKeyboardFocus: boolean;
};

export type SelectionSyncState = {
  expectedSelection: SelectionSnapshot | undefined;
  handleSelection: SelectionSnapshot | null;
  hasProjectedSelectionMarkers: boolean;
  modelBackedSelection: boolean;
  nativeSelection: SelectionSnapshot | null;
  nativeSelectionInRoot: boolean;
  projectedSelection: SelectionSnapshot | null;
  synced: boolean;
};

export type FastFocusResult = {
  dispatched?: boolean;
  done: boolean;
  focused: boolean;
  interactionState: RootInteractionState | null;
  selectionBeforeFocus: SelectionSnapshot | null;
};

export type FastSelectResult = {
  done: boolean;
  selected: boolean;
  supportsRootScoped: boolean;
};

export type FastSelectAllResult = {
  done: boolean;
  expectedSelection: SelectionSnapshot | null;
  selected: boolean;
};

export type CoreBrowserOpPayload =
  | { op: 'clickSyncState' }
  | {
      align?: 'center' | 'end' | 'nearest' | 'start';
      op: 'collapseDOMAtTextPath';
      point: SelectionPoint;
    }
  | { op: 'collapsedModelDOMSelection' }
  | { op: 'dispatchSelectionChange' }
  | { op: 'domSelection' }
  | { op: 'domSelectionLocation' }
  | {
      eventInit?: {
        altKey: boolean;
        code?: string;
        ctrlKey: boolean;
        key: string;
        metaKey: boolean;
        shiftKey: boolean;
        which?: number;
      };
      op: 'ensureInteractionState';
    }
  | { op: 'focus' }
  | { op: 'focusOwner' }
  | { op: 'handleSelectionMatches'; selection: SelectionSnapshot }
  | { op: 'hasDOMSelection' }
  | { op: 'importAndMatchSelection'; selection: SelectionSnapshot }
  | { op: 'interactionState' }
  | { op: 'modelSelection' }
  | { op: 'select'; selection: SelectionSnapshot }
  | { op: 'selectAll' }
  | { op: 'selectDOM'; selection: SelectionSnapshot }
  | { op: 'selectedText' }
  | {
      allowMissingNativeSelection?: boolean;
      expectedSelection?: SelectionSnapshot;
      op: 'selectionSync';
    }
  | { op: 'setDOMSelection'; selection: SelectionSnapshot }
  | { op: 'supportsRootScoped' };

export type InspectBrowserOpPayload =
  | { op: 'blockTexts' }
  | { offset: number; op: 'clickTextOffsetPoint'; path: number[] }
  | {
      endOffset: number;
      op: 'clickTextPathRangePoint';
      path: number[];
      startOffset: number;
      xAffinity: NonNullable<BrowserTextPathRangeClickOptions['xAffinity']>;
    }
  | { op: 'displayedSelection' }
  | { op: 'placeholderShape'; selector?: string }
  | { blockIndex?: number; op: 'renderedBlocks' }
  | {
      align?: 'center' | 'end' | 'nearest' | 'start';
      op: 'scrollAndCheckMaterialized';
      path: number[];
    }
  | { includeRenderedBlocks?: boolean; op: 'snapshot' };

export type BrowserOpPayload = CoreBrowserOpPayload | InspectBrowserOpPayload;

export type BrowserOpResultMap = {
  blockTexts: string[];
  clickSyncState: RootInteractionState & { synced: boolean };
  clickTextOffsetPoint: { isTopFrame: boolean; x: number; y: number };
  clickTextPathRangePoint: { isTopFrame: boolean; x: number; y: number };
  collapseDOMAtTextPath: { done: boolean; materialized: boolean };
  collapsedModelDOMSelection: {
    dom: DOMSelectionSnapshot | null;
    domLocation: DOMSelectionLocationSnapshot | null;
    domResolved: SelectionSnapshot | null;
    model: SelectionSnapshot | null;
  };
  dispatchSelectionChange: void;
  displayedSelection: BrowserDisplayedSelectionSnapshot;
  domSelection: DOMSelectionSnapshot | null;
  domSelectionLocation: DOMSelectionLocationSnapshot | null;
  ensureInteractionState: FastFocusResult;
  focus: FastFocusResult;
  focusOwner: FocusOwnerSnapshot;
  handleSelectionMatches: boolean;
  hasDOMSelection: boolean;
  importAndMatchSelection: boolean;
  interactionState: RootInteractionState;
  modelSelection: SelectionSnapshot | null;
  placeholderShape: PlaceholderShape | null;
  renderedBlocks: RenderedBlockDOMShapeSnapshot[];
  scrollAndCheckMaterialized: boolean;
  select: FastSelectResult;
  selectAll: FastSelectAllResult;
  selectDOM: 'failed' | 'matched' | 'pending';
  selectedText: string;
  selectionSync: SelectionSyncState;
  setDOMSelection: boolean;
  snapshot: EditorSnapshot & { history: unknown };
  supportsRootScoped: boolean;
};

export type CoreBrowserOpArg = CoreBrowserOpPayload & { key: string };
export type InspectBrowserOpArg = InspectBrowserOpPayload & { key: string };
export type BrowserOpArg = BrowserOpPayload & { key: string };

export type BrowserHandleLike = {
  focus?: () => void;
  getBlockTexts?: () => string[];
  getDOMSelection?: () => SelectionSnapshot | null;
  getElementByPath?: (path: number[]) => HTMLElement | null;
  getHistory?: () => unknown;
  getInputState?: () => { modelOwnedDOMCoverageSelection?: boolean } | null;
  getKernelTrace?: () => BrowserKernelTraceEntry[];
  getLastCommit?: () => unknown;
  getNodeKey?: (path: number[]) => string | null;
  getPathByNodeKey?: (nodeKey: string) => number[] | null;
  getSelection?: () => SelectionSnapshot | null;
  getViewSelection?: () => { anchor?: unknown; focus?: unknown } | null;
  importDOMSelection?: () => void;
  resolveDOMPoint?: (point: SelectionPoint) => readonly [Node, number] | null;
  scrollPathIntoView?: (path: number[], align?: string) => void;
  selectAll?: () => void;
  selectRange?: (selection: SelectionSnapshot) => void;
  setNativeDOMSelection?: (selection: SelectionSnapshot) => boolean;
};

export type CachedBrowserOpResult =
  | { hit: false }
  | { hit: true; value: unknown };
