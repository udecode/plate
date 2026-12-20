import type {
  Commit,
  Descendant,
  Editor,
  ElementNode,
  Path,
  Point,
  TextSelection,
  Transaction,
} from '../../core';
import type { ViewSelectionClaims } from '../selection-claims';
import type {
  DOMSyncTrack,
  EditorDomElement,
  ForeignSurfaceRegistry,
  MountedBlockSlotView,
} from '../types';

export interface InputPointerState {
  allowVirtualizedPointerUp: boolean;
  focusNonTextGuardUntil: number;
  hasDragClientPos: boolean;
  lastDragClientX: number;
  lastDragClientY: number;
  lastExportedCollapsedModelPt: Point | null;
  objectSelectPointerEvent: Event | null;
  pendingKeyNavClamp: {
    readonly anchor: Point;
    readonly memberIdx: number;
    readonly shiftKey: boolean;
  } | null;
  pointerAnchorMemberIdx: number | null;
  pointerDownDragAnchor: Point | null;
  pointerDownInDoc: boolean;
  pointerDownInEditable: boolean;
  pointerDownSelectedObject: boolean;
  pointerDownShiftKey: boolean;
  pointerDownTableAnchor: Point | null;
  pointerUpSelectionSync: boolean;
  pointerUpSelectionSyncTimer: ReturnType<typeof setTimeout> | null;
  sawMarqueeDuringPointer: boolean;
  suppressSelectionSync: boolean;
  touchPointerDownInEditable: boolean;
  touchPointerResetTimer: ReturnType<typeof setTimeout> | null;
  tripleClickedBlockPath: Path | null;
}

export interface InputPointerDragContext {
  readonly FORM_TAGS: ReadonlySet<string>;
  readonly LEGACY_PL_FRAGMENT_MIME: string;
  readonly applyClampedSelection: (anchor: Point, focus: Point) => void;
  readonly clearPendingKeyboardCaretScroll: () => void;
  readonly clearProgrammaticExportGuard: () => void;
  readonly collectReferencedRoots: (
    nodes: readonly Descendant[],
    docRoots: Readonly<Record<string, readonly Descendant[]>> | undefined
  ) => Record<string, readonly Descendant[]> | undefined;
  readonly commitCollapsedSelection: (tx: Transaction, pt: Point) => void;
  readonly commitObjectNodeSelection: (
    tx: Transaction,
    blockPath: Path
  ) => void;
  readonly compLease: { readonly active: boolean };
  readonly decodeBuiltInClipboardSlice: (
    clipboardData: DataTransfer | null | undefined,
    html?: string
  ) => {
    readonly content: readonly Descendant[];
    readonly openEnd: number;
    readonly openStart: number;
    readonly records?: Readonly<Record<string, unknown>>;
    readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
  } | null;
  readonly decodeBuiltInClipboardSlicePayload: (raw: string) => {
    readonly content: readonly Descendant[];
    readonly openEnd: number;
    readonly openStart: number;
    readonly records?: Readonly<Record<string, unknown>>;
    readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
  } | null;
  readonly deleteSelectedRange: (
    tx: Transaction,
    sel: TextSelection,
    root?: string,
    isTableCellNode?: (node: Descendant | null) => boolean,
    isTableGridNode?: (node: Descendant | null) => boolean,
    isSchemaInline?: (type: string) => boolean,
    isVoidType?: (type: string) => boolean,
    mode?: 'delete' | 'replace'
  ) => Point;
  readonly deleteSelectionInTx: (
    tx: Transaction,
    sel: TextSelection,
    mode?: 'delete' | 'replace'
  ) => Point;
  readonly doc: Document;
  readonly editable: HTMLElement;
  readonly findFirstLeafPath: (
    nodes: readonly Descendant[],
    prefix: Path
  ) => Path;
  readonly editor: Editor;
  readonly editorSupportsRichHtml: () => boolean;
  readonly extractCopySlice: () => {
    readonly content: readonly Descendant[];
    readonly openEnd: number;
    readonly openStart: number;
    readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
  } | null;
  readonly findEnclosingBlockEl: (
    editable: HTMLElement,
    node: Node,
    hintIdx?: number
  ) => EditorDomElement | null;
  readonly findEnclosingTableCellPath: (path: Path) => Path | null;
  readonly findEnclosingVoidPath: (path: Path) => Path | null;
  readonly findLastLeafPoint: (node: Descendant, prefix: Path) => Point;
  readonly foreignSurfaces: ForeignSurfaceRegistry;
  readonly fromDOMPoint: (
    editable: HTMLElement,
    getBlock: (index: number) => Descendant | null,
    domNode: Node,
    domOffset: number,
    hintIdx?: number
  ) => Point | null;
  readonly getActiveSelection: () => TextSelection | null;
  readonly getAttr: (el: Element, name: string) => string | null;
  readonly getBlock: (index: number) => Descendant | null;
  readonly getDefaultParagraphType: () => string;
  readonly getDomSel: () => globalThis.Selection | null;
  readonly getSelectionHintIdx: () => number | undefined;
  readonly getUploadSubmitFn: () =>
    | ((files: File[] | FileList, opts?: Record<string, unknown>) => unknown)
    | null;
  readonly inEditable: (node: Node) => boolean;
  readonly isCodeBlockType: (type: string) => boolean;
  readonly isCollapsedSelection: (sel: TextSelection) => boolean;
  readonly isDestroyed: () => boolean;
  readonly isForeign: (target: EventTarget | null) => boolean;
  readonly isForeignClipboardTarget: (target: EventTarget | null) => boolean;
  readonly isHardForeignTarget: (target: EventTarget | null) => boolean;
  readonly isInsideNestedEditorRoot: (
    editable: HTMLElement,
    target: EventTarget | null
  ) => HTMLElement | null;
  readonly isObjectBlock: (node: Descendant | null | undefined) => boolean;
  readonly isReadOnly: () => boolean;
  readonly isSchemaInline: (type: string) => boolean;
  readonly isSessionBound: (session: object | null, epoch: number) => boolean;
  readonly isSetRoot: () => boolean;
  readonly isTableCellNode: (node: Descendant | null) => boolean;
  readonly isTableGridNode: (node: Descendant | null) => boolean;
  readonly isVoidBlock: (el: ElementNode) => boolean;
  readonly isVoidType: (type: string) => boolean;
  readonly onSelectionChange: (rawEvent?: Event) => void;
  readonly options: {
    readonly dragSession?: {
      readonly handleDragStart: (event: DragEvent) => void;
      readonly resetDrag: () => void;
    };
    readonly scrollContainer?: HTMLElement | null;
  };
  readonly ps: InputPointerState;
  readonly readNode: (path: Path) => Descendant | null;
  readonly resolveBlockPathForPoint: (pt: Point) => Path;
  readonly root: string | undefined;
  readonly runInputRules: (
    caretAfter: Point,
    trigger?: 'beforeInsert' | 'break' | 'insert' | 'paste',
    overrideText?: string
  ) => boolean;
  readonly runTx: (
    fn: (tx: Transaction) => void,
    origin: string,
    merge?: boolean
  ) => Commit | null;
  readonly getSelectionClaims: () => ViewSelectionClaims | null;
  readonly setCachedDomSel: (
    aNode: Node | null,
    aOff: number,
    fNode: Node | null,
    fOff: number
  ) => void;
  readonly setLastInteractedEditable: (el: HTMLElement | null) => void;
  readonly slotView: MountedBlockSlotView;
  readonly stripReviewMarks: (node: Descendant) => Descendant;
  readonly syncSelectionToDOM: (
    track?: DOMSyncTrack,
    forceResetRanges?: boolean,
    overrideSel?: TextSelection | null
  ) => void;
  readonly withRoot: (pt: Point) => Point;
  readonly writeCopyPayloadToClipboard: (
    clipboardData: DataTransfer | null
  ) => boolean;
  readonly writeSliceToClipboardData: (
    dt: DataTransfer | null | undefined,
    slice: {
      readonly content: readonly Descendant[];
      readonly openEnd: number;
      readonly openStart: number;
      readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
    }
  ) => boolean;
}

export interface InputPointerDragController {
  readonly destroy: () => void;
  readonly onDragEndText: () => void;
  readonly onDragLeaveEditable: (rawEvent: Event) => void;
  readonly onDragOverText: (rawEvent: Event) => void;
  readonly onDragStart: (
    rawEvent: Event,
    preCapturedTarget?: EventTarget | null
  ) => void;
  readonly onDropText: (rawEvent: Event) => void;
  readonly onPointerDownCaptureEditable: (event: Event) => void;
  readonly onPointerDownDoc: (rawEvent: Event) => void;
  readonly onPointerDownEditable: (event: Event) => void;
  readonly onPointerMoveDoc: (rawEvent: Event) => void;
  readonly onPointerUpDoc: (rawEvent: Event) => void;
  readonly onSessionSwapped: () => void;
  readonly stopDragAutoScroll: () => void;
}
