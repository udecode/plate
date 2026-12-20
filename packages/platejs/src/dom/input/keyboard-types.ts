import type {
  Commit,
  Descendant,
  Editor,
  ElementNode,
  Path,
  Point,
  Selection,
  TextSelection,
  Transaction,
} from '../../core';
import type { DOMSyncTrack, MountedBlockSlotView } from '../types';
import type { InputPointerState } from './pointer-types';

export interface InputKeydownAdvancedContext {
  readonly ORIGIN_INSERT: string;
  readonly clearNonTextDomSelection: (clearDom?: boolean) => void;
  readonly commitCollapsedSelection: (tx: Transaction, pt: Point) => void;
  readonly commitObjectNodeSelection: (
    tx: Transaction,
    blockPath: Path
  ) => void;
  readonly deleteRangeTx: (sel: TextSelection, origin: string) => void;
  readonly deleteSelectionInTx: (
    tx: Transaction,
    sel: TextSelection,
    mode?: 'delete' | 'replace'
  ) => Point;
  readonly deleteTextTx: (
    path: Path,
    offset: number,
    length: number,
    nextCaret: Point,
    origin: string,
    merge: boolean
  ) => void;
  readonly doc: Document;
  readonly editable: HTMLElement;
  readonly editor: Editor;
  readonly findEnclosingTableCellPath: (path: Path) => Path | null;
  readonly findEnclosingTablePath: (path: Path) => Path | null;
  readonly findEnclosingVoidPath: (path: Path) => Path | null;
  readonly findFirstLeafPath: (
    nodes: readonly Descendant[],
    prefix: Path
  ) => Path;
  readonly findLastLeafPoint: (node: Descendant, prefix: Path) => Point;
  readonly fromDOMPoint: (
    editable: HTMLElement,
    getBlock: (index: number) => Descendant | null,
    domNode: Node,
    domOffset: number,
    hintIdx?: number
  ) => Point | null;
  readonly getActiveSelection: () => TextSelection | null;
  readonly getActiveTextPoint: () => Point | null;
  readonly getBlock: (index: number) => Descendant | null;
  readonly getDefaultParagraphType: () => string;
  readonly getDomSel: () => globalThis.Selection | null;
  readonly getMemberEdgePoint: (
    memberIdx: number,
    atEnd: boolean
  ) => Point | null;
  readonly getSelectionHintIdx: () => number | undefined;
  readonly hasActiveProjectedViewSelection: () => boolean;
  readonly hasCmdMw: (name: string) => boolean;
  readonly inEditable: (node: Node) => boolean;
  readonly insertParagraphAfterVoid: (voidPath: Path, origin: string) => void;
  readonly isCollapsedSelection: (sel: TextSelection) => boolean;
  readonly isForeign: (target: EventTarget | null) => boolean;
  readonly isIgnoredNonTextComposition: () => boolean;
  readonly isObjectBlock: (node: Descendant | null | undefined) => boolean;
  readonly isPathInsideHiddenSkipBoundary: (path: Path) => boolean;
  readonly isPointOrSelectionReadOnly: (
    sel: TextSelection | null,
    pt?: Point | null
  ) => boolean;
  readonly isReadOnly: () => boolean;
  readonly isRecentlyIgnoredNonTextComposition: () => boolean;
  readonly isSchemaInline: (type: string) => boolean;
  readonly isSetRoot: () => boolean;
  readonly isTableCellNode: (node: Descendant | null) => boolean;
  readonly isTableRowNode: (node: Descendant | null) => boolean;
  readonly isTextOnlyCellNode: (node: ElementNode) => boolean;
  readonly isVoidBlock: (el: ElementNode) => boolean;
  readonly markBeforeInputHandled: () => void;
  readonly performInsertLineBreak: (
    isRange: boolean,
    activeSel: TextSelection | null
  ) => void;
  readonly ps: InputPointerState;
  readonly readNode: (path: Path) => Descendant | null;
  readonly resolveBlockPathForPoint: (pt: Point) => Path;
  readonly root: string | undefined;
  readonly runCmdMwInTx: <T>(
    name: string,
    input: unknown,
    baseFn: (resolvedInput: unknown) => T,
    meta: {
      readonly merge?: boolean;
      readonly origin: string;
      readonly tags?: readonly string[];
    }
  ) => { readonly committed: unknown; readonly result: T | undefined };
  readonly runTx: (
    fn: (tx: Transaction) => void,
    origin: string,
    merge?: boolean
  ) => Commit | null;
  readonly scheduleCaretReveal: () => void;
  readonly slotView: MountedBlockSlotView;
  readonly syncSelectionToDOM: (
    track?: DOMSyncTrack,
    forceResetRanges?: boolean,
    overrideSel?: TextSelection | null
  ) => void;
  readonly clearAndroidCtrlState: () => void;
  readonly compLease: { readonly active: boolean };
  readonly getCachedDomSel: () => {
    readonly aNode: Node | null;
    readonly aOff: number;
    readonly fNode: Node | null;
    readonly fOff: number;
  };
  readonly getPendingAndroidCtrlDelete: () => {
    readonly inputType: string;
  } | null;
  readonly handleCharDelete: (
    forward: boolean,
    sel: TextSelection | null,
    isRange: boolean
  ) => void;
  readonly hasExternalTextHeldSelection: () => boolean;
  readonly hasUnmountedVirtualizedSelection: () => boolean;
  readonly isAndroid: boolean;
  readonly isInsideNestedEditorRoot: (
    editable: HTMLElement,
    target: EventTarget | null
  ) => HTMLElement | null;
  readonly onSelectionChange: (rawEvent?: Event) => void;
  readonly setCachedDomSel: (
    aNode: Node | null,
    aOff: number,
    fNode: Node | null,
    fOff: number
  ) => void;
  readonly shouldGuardProjectedSelection: (
    domSel: globalThis.Selection | null
  ) => boolean;
  readonly withRoot: (pt: Point) => Point;
}

export interface InputKeydownAdvancedController {
  readonly deleteVoidPaths: (
    paths: readonly Path[],
    forward: boolean,
    origin: string
  ) => boolean;
  readonly handleBeforeInputNonText: (
    event: InputEvent,
    rawCurSel: Selection
  ) => void;
  readonly handleBeforeInputTranspose: (
    event: InputEvent,
    isRange: boolean
  ) => void;
  readonly handleBeforeInputWordLineDelete: (
    event: InputEvent,
    inputType: string,
    activeSel: TextSelection | null,
    isRange: boolean,
    beforeInputTargetRange: TextSelection | null
  ) => void;
  readonly handleKeyDownPost: (
    event: KeyboardEvent,
    isApple: boolean,
    getLiveOrActiveTextPoint: () => Point | null
  ) => void;
  readonly onKeyUpEditable: (rawEvent: Event) => void;
  readonly runDeferredAndroidCtrlDelete: (deferredType: string) => void;
  readonly handleKeyDownPre: (
    event: KeyboardEvent,
    isApple: boolean,
    getLiveOrActiveTextPoint: () => Point | null
  ) => void;
}
