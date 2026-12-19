import type {
  Commit,
  Descendant,
  Editor,
  ElementNode,
  NodeKey,
  Path,
  Point,
  Selection,
  TextNode,
  TextSelection,
  Transaction,
} from '../core';
import type { ActiveDragSession } from './drag-session';
import type { InputClipboardContext } from './input-clipboard';
import type { InputKeydownAdvancedContext } from './input-keydown-advanced';
import type {
  InputPointerDragContext,
  InputPointerState,
} from './input-pointer-drag';
import type { EditorDomElement, MountedBlockSlotView } from './types';

export type PendingBottomPaddingClick =
  | Readonly<{ eligible: true; x: number; y: number }>
  | Readonly<{ eligible: false }>;

export interface RichClipboardCtx {
  readonly ORIGIN_PASTE: string;
  readonly editor: Editor;
  readonly editable: HTMLElement;
  readonly findEnclosingVoidPath: (path: Path) => Path | null;
  readonly getActiveSelection: () => {
    readonly anchor: Point;
    readonly focus: Point;
  } | null;
  readonly getOnPasteResult: () =>
    | ((result: {
        readonly diagnostics: readonly unknown[];
        readonly inserted: boolean;
      }) => void)
    | undefined;
  readonly isVoidBlock: (node: ElementNode) => boolean;
  readonly readNode: (path: Path) => Descendant | null;
  readonly root: string | undefined;
  readonly runCmdMw: (
    key: string,
    payload: Record<string, unknown>,
    fn: (resolved: Record<string, unknown>) => unknown
  ) => unknown;
  readonly syncSelectionToDOM: () => void;
}

export interface RichDragDropCtx {
  readonly collectReferencedRoots: (
    nodes: readonly Descendant[],
    docRoots: Readonly<Record<string, readonly Descendant[]>> | undefined
  ) => Readonly<Record<string, readonly Descendant[]>> | undefined;
  readonly commitCollapsedSelection: (tx: Transaction, pt: Point) => void;
  readonly doc: Document;
  readonly editable: HTMLElement;
  readonly editor: Editor;
  readonly findEnclosingBlockEl: (
    editable: HTMLElement,
    node: Node,
    hintIdx?: number
  ) => EditorDomElement | null;
  readonly findEnclosingVoidEl: (
    target: EventTarget | null
  ) => HTMLElement | null;
  readonly findFirstLeafPath: (
    nodes: readonly Descendant[],
    prefix: Path
  ) => Path;
  readonly findPathByNodeKeyInRoot: (
    targetEditor: Editor,
    key: unknown,
    targetRoot: string | undefined
  ) => Path | null;
  readonly getAttr: (el: Element, k: string) => string | null;
  readonly getBlock: (index: number) => Descendant | null;
  readonly getSelectionHintIdx: () => number | undefined;
  readonly getStrippedMarksAtLeafEnd: (
    editor: Editor,
    leaf: TextNode
  ) => {
    readonly hadNonInclusive: boolean;
    readonly keptMarks: Record<string, unknown>;
  };
  readonly getUploadSubmitFn: () =>
    | ((
        files: FileList | readonly File[],
        opts?: Record<string, unknown>
      ) => boolean)
    | null;
  readonly inEditable: (node: Node | null) => boolean;
  readonly isForeignClipboardTarget: (target: EventTarget | null) => boolean;
  readonly isInlineTypeName: (
    t: string,
    pred?: (t: string) => boolean
  ) => boolean;
  readonly isReadOnly: () => boolean;
  readonly isSchemaInline: (t: string) => boolean;
  readonly isSessionBound: (sess: object | null, ep: number) => boolean;
  readonly readNode: (path: Path) => Descendant | null;
  readonly resolveCaretPointFromCoords: (x: number, y: number) => Point | null;
  readonly resolveVoidElementPath: (el: HTMLElement) => Path | null;
  readonly root: string | undefined;
  readonly sameTextMarks: (a: unknown, b: unknown) => boolean;
  readonly slotView: MountedBlockSlotView;
  readonly stripReviewMarks: (node: Descendant) => Descendant;
  readonly syncSelectionToDOM: () => void;
  readonly writeSliceToClipboardData: (
    dt: Pick<DataTransfer, 'setData'> | null | undefined,
    slice: {
      readonly content: readonly Descendant[];
      readonly openEnd: number;
      readonly openStart: number;
      readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
    }
  ) => boolean;
}

export interface RichAutoScrollState {
  direction: -1 | 0 | 1;
  lastTime: number;
  rafId: number | null;
  remainder: number;
}

export interface RichSetRootArrowCtx {
  readonly comparePoints: (a: Point, b: Point) => -1 | 0 | 1;
  readonly editable: HTMLElement;
  readonly fromDOMPoint: (
    editable: HTMLElement,
    getBlock: (index: number) => Descendant | null,
    domNode: Node,
    domOffset: number,
    hintIdx?: number
  ) => Point | null;
  readonly getActiveSelection: () => {
    readonly anchor: Point;
    readonly focus: Point;
  } | null;
  readonly getBlock: (index: number) => Descendant | null;
  readonly getDomSel: () => globalThis.Selection | null;
  readonly getMemberEdgePoint: (
    memberIdx: number,
    toEnd: boolean
  ) => Point | null;
  readonly getSelectionHintIdx: () => number | undefined;
  readonly inEditable: (node: Node) => boolean;
  readonly isForeign: (target: EventTarget | null) => boolean;
  readonly ps: InputPointerState;
}

export interface DomRichFeaturesModule {
  readonly applyParsedHtmlSlice: (
    ctx: InputClipboardContext,
    html: string,
    targetSelection?: Selection | null
  ) => boolean;
  readonly captureBottomPaddingPointerDown: (
    ctx: InputPointerDragContext,
    event: Event
  ) => PendingBottomPaddingClick;
  readonly collectReferencedRootsRich: (
    nodes: readonly Descendant[],
    allRoots: Readonly<Record<string, readonly Descendant[]>> | undefined
  ) => Record<string, readonly Descendant[]> | undefined;
  readonly commitMultilinePlainTextPasteRich: (
    ctx: InputClipboardContext,
    lines: readonly string[],
    activeSel: TextSelection | null,
    isRange: boolean,
    basePt: Point | null
  ) => void;
  readonly createPasteTaggedEditor: (editor: Editor, origin: string) => Editor;
  readonly deferTrustedPasteToBeforeInputRich: (
    ctx: InputClipboardContext,
    event: ClipboardEvent,
    html: string,
    text: string,
    runDefaultPaste: (
      event: ClipboardEvent,
      html: string,
      text: string,
      alreadyPrevented: boolean
    ) => void
  ) => void;
  readonly deleteRangeTxRich: (
    ctx: any,
    sel: TextSelection,
    origin: string
  ) => void;
  readonly deleteSelectedRangeRich: (
    tx: Transaction,
    sel: TextSelection,
    root: string | undefined,
    isCellPred: ((el: ElementNode) => boolean) | undefined,
    isGridPred: ((el: ElementNode) => boolean) | undefined,
    isInlinePred: ((t: string) => boolean) | undefined,
    isVoidPred: ((t: string) => boolean) | undefined,
    mode: 'delete' | 'replace',
    isIsolatingPred: ((el: ElementNode) => boolean) | undefined,
    defaultParagraphType: string,
    isSkippedHiddenPath: ((path: Path) => boolean) | undefined,
    rootPrefixLen: number,
    isSuggesting: boolean,
    helpers: {
      readonly canJoinElements: (
        left: ElementNode,
        right: ElementNode,
        isInline?: (t: string) => boolean,
        isVoid?: (t: string) => boolean
      ) => boolean;
      readonly comparePoints: (a: Point, b: Point) => -1 | 0 | 1;
      readonly findFirstLeafPath: (
        children: readonly Descendant[],
        prefix?: Path
      ) => Path;
      readonly findLastLeafPoint: (node: Descendant, prefix: Path) => Point;
      readonly isInlineTypeName: (
        type: string,
        isInline?: (t: string) => boolean
      ) => boolean;
      readonly sameTextLeafMarks: (a: TextNode, b: TextNode) => boolean;
    }
  ) => Point;
  readonly deleteVoidPathsRich: (
    ctx: InputKeydownAdvancedContext,
    paths: readonly Path[],
    forward: boolean,
    origin: string
  ) => boolean;
  readonly encodePluginTransferFormats: (
    editor: Editor,
    clipboardData: Pick<DataTransfer, 'setData'>,
    slicePayload: {
      readonly content: readonly Descendant[];
      readonly openEnd: number;
      readonly openStart: number;
      readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
    }
  ) => void;
  readonly ensureMixedEmptyTextSpacersRich: (
    domEl: HTMLElement,
    modelNode: Descendant,
    resolveKey: ((node: Descendant) => NodeKey) | undefined,
    helpers: any
  ) => void;
  readonly enrichVoidNodesForClipboardDisplay: (
    ctx: RichClipboardCtx,
    node: Descendant
  ) => Descendant;
  readonly extractCollapsedVoidCopySliceRich: (
    ctx: InputClipboardContext,
    sel: TextSelection,
    targetRoot: string | undefined
  ) => {
    readonly content: readonly Descendant[];
    readonly openEnd: number;
    readonly openStart: number;
    readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
  } | null;
  readonly extractCoverageFilteredCopySlice: (
    ctx: InputClipboardContext,
    rootChildren: readonly Descendant[],
    from: Point,
    to: Point,
    collectReferencedRoots: (
      nodes: readonly Descendant[],
      allRoots: Readonly<Record<string, readonly Descendant[]>> | undefined
    ) => Record<string, readonly Descendant[]> | undefined
  ) =>
    | {
        readonly content: readonly Descendant[];
        readonly openEnd: number;
        readonly openStart: number;
        readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
      }
    | null
    | undefined;
  readonly extractSingleUrlMatchingHtml: (
    doc: Document,
    html: string,
    text: string
  ) => string | null;
  readonly executeInsertParagraphRich: (
    ctx: any,
    activeSel: TextSelection | null,
    isRange: boolean
  ) => void;
  readonly extendDragOntoBlockVoid: (
    ctx: InputPointerDragContext,
    rawEvent: Event
  ) => boolean;
  readonly findDOMNodeInViewRich: (
    editor: Editor,
    view: any,
    target: unknown
  ) => HTMLElement | null;
  readonly findDOMNodeForTargetRich: (
    ctx: any,
    target: unknown
  ) => HTMLElement | null;
  readonly focusDomHostRich: (ctx: any, focusOpts: any) => boolean;
  readonly fromDOMPointRich: (
    editable: HTMLElement,
    getBlock: (index: number) => Descendant | null,
    node: Node,
    offset: number,
    hintIdx: number | undefined,
    helpers: any
  ) => Point | null;
  readonly findDecoratedContentContainer: (
    parent: HTMLElement
  ) => HTMLElement | null;
  readonly findEventRange: (
    ctx: {
      readonly blockAt: (idx: number) => Descendant | null;
      readonly doc: Document;
      readonly editable: HTMLElement;
      readonly editor: Editor;
      readonly fromDOMPoint: (
        editable: HTMLElement,
        getBlock: (index: number) => Descendant | null,
        domNode: Node,
        domOffset: number,
        hintIdx?: number
      ) => Point | null;
      readonly resolveDomPoint: (
        pt: Point,
        preferAfterBoundary?: boolean
      ) => readonly [Node, number] | null;
      readonly resolvePoint: (domNode: unknown, offset: number) => unknown;
      readonly root: string | undefined;
      readonly slotView: MountedBlockSlotView;
      readonly toEventTextRange: (pt: Point) => {
        readonly anchor: Point;
        readonly focus: Point;
        readonly kind: 'text';
        readonly root?: string;
      };
    },
    event: unknown
  ) => {
    readonly anchor: Point;
    readonly focus: Point;
    readonly kind: 'text';
    readonly root?: string;
  } | null;
  readonly findInlineLinkEndExit: (
    editor: Editor,
    docVal: ReturnType<Transaction['getValue']>,
    pt: Point,
    root: string | undefined,
    isInlineTypeName: (t: string, pred?: (t: string) => boolean) => boolean,
    isSchemaInline: (t: string) => boolean,
    findLastLeafPoint: (node: Descendant, prefix: Path) => Point
  ) => {
    readonly afterLinkPath: Path;
    readonly linkIdx: number;
    readonly parentPath: Path;
  } | null;
  readonly getStrippedMarksAtLeafEnd: (
    editor: Editor,
    leaf: TextNode
  ) => {
    readonly hadNonInclusive: boolean;
    readonly keptMarks: Record<string, unknown>;
  };
  readonly getUploadSubmitFn: (
    editor: Editor
  ) =>
    | ((
        files: FileList | readonly File[],
        opts?: Record<string, unknown>
      ) => boolean)
    | null;
  readonly handleBeforeInputWordLineDeleteRich: (
    ctx: InputKeydownAdvancedContext,
    event: InputEvent,
    inputType: string,
    activeSel: TextSelection | null,
    isRange: boolean,
    beforeInputTargetRange: TextSelection | null,
    runWithDeleteMw: (
      direction: 'backward' | 'forward',
      unit: 'character' | 'line' | 'word',
      origin: string,
      merge: boolean,
      fn: () => void
    ) => void,
    deleteLineForwardAt: (
      pt: Point,
      origin: string,
      resetHeading: boolean
    ) => boolean,
    handleLineBackwardDelete: (
      origin: string,
      activeSel: TextSelection | null,
      isRange: boolean
    ) => boolean
  ) => void;
  readonly handleBeforeInputTranspose: (
    ctx: InputKeydownAdvancedContext,
    event: InputEvent,
    isRange: boolean
  ) => void;
  readonly handleBidiHomeEnd: (
    ctx: InputKeydownAdvancedContext,
    event: KeyboardEvent,
    isEnd: boolean,
    effectiveFocus: Point | null,
    focusBlockNode: Descendant | null,
    activeSel: { readonly anchor: Point; readonly focus: Point } | null
  ) => boolean;
  readonly handleBottomPaddingPointerUp: (
    ctx: InputPointerDragContext,
    rawEvent: Event,
    pendingPadding: PendingBottomPaddingClick,
    wasMarqueeDrag: boolean
  ) => boolean;
  readonly handleCodeBlockPointerDown: (
    ctx: InputPointerDragContext,
    event: Event,
    mouseEv: MouseEvent,
    resolveCodeBlockLineClickPoint: (
      x: number,
      y: number,
      blockIdx: number,
      blockNode: ElementNode
    ) => Point | null
  ) => boolean;
  readonly handleDragOverTextRich: (
    ctx: InputPointerDragContext,
    rawEvent: Event,
    helpers: any
  ) => void;
  readonly handleDropTextRich: (
    ctx: InputPointerDragContext,
    rawEvent: Event,
    helpers: any
  ) => void;
  readonly handleDraggableInlineVoidPointerUp: (
    ctx: InputPointerDragContext,
    pendingInlineVoid: {
      readonly targetEl: HTMLElement;
      readonly voidPath: Path;
    },
    hasActiveDrag: boolean,
    resolveVoidElementPath: (el: HTMLElement) => Path | null
  ) => void;
  readonly handleDroppedFilesUpload: (
    ctx: RichDragDropCtx,
    rawEvent: Event,
    event: DragEvent,
    coords: {
      readonly clientX: number;
      readonly clientY: number;
      readonly target?: EventTarget | null;
    },
    droppedFiles: FileList
  ) => boolean;
  readonly handleInlineVoidDrop: (
    ctx: RichDragDropCtx,
    rawEvent: Event,
    event: DragEvent,
    activeSession: ActiveDragSession,
    coords: {
      readonly clientX: number;
      readonly clientY: number;
      readonly target?: EventTarget | null;
    }
  ) => void;
  readonly handleKeyUpEditableRich: (
    ctx: InputKeydownAdvancedContext,
    rawEvent: Event
  ) => void;
  readonly handleMacOpenLine: (
    ctx: InputKeydownAdvancedContext,
    event: KeyboardEvent
  ) => boolean;
  readonly handleObjectBlockPointerDown: (
    ctx: InputPointerDragContext,
    event: Event,
    mouseEv: MouseEvent,
    resolveVoidElementPath: (el: HTMLElement) => Path | null
  ) => boolean;
  readonly handleNonTextSyncSelectionRich: (
    ctx: any,
    rawSel: Selection
  ) => void;
  readonly handleOnInputFallbackRich: (
    ctx: any,
    rawEvent: Event,
    pendingNonCancel: any
  ) => void;
  readonly handlePointerUpDocRich: (
    ctx: InputPointerDragContext,
    rawEvent: Event,
    state: any
  ) => void;
  readonly handlePointerMoveEdgeScroll: (params: {
    readonly applyClampedSelection: (a: Point, f: Point) => void;
    readonly doc: Document;
    readonly editable: HTMLElement;
    readonly isDestroyed: () => boolean;
    readonly ps: InputPointerState;
    readonly resolveCaretPointFromCoords: (
      x: number,
      y: number
    ) => Point | null;
    readonly state: RichAutoScrollState;
    readonly stopDragAutoScroll: () => void;
  }) => void;
  readonly handleRichAndroidKeyUp: (
    ctx: InputKeydownAdvancedContext,
    rawEvent: Event
  ) => void;
  readonly handleRichArrowKeyDown: (
    ctx: InputKeydownAdvancedContext,
    event: KeyboardEvent,
    stepCollapsedGrapheme: (
      pt: Point,
      isForward: boolean
    ) => { readonly handledBoundary: boolean; readonly nextPt: Point | null }
  ) => boolean;
  readonly handleRichCharDeleteBoundary: (
    ctx: any,
    params: {
      readonly forward: boolean;
      readonly origin: string;
      readonly parentNode: ElementNode | null;
      readonly parentPath: Path;
      readonly pt: Point;
    }
  ) => { readonly blockPath: Path; readonly handled: boolean };
  readonly handleRichCharDeleteJoin: (
    ctx: {
      readonly commitCollapsedSelection: (tx: Transaction, pt: Point) => void;
      readonly editor: Editor;
      readonly findFirstLeafPath: (
        nodes: readonly Descendant[],
        prefix: Path
      ) => Path;
      readonly findLastLeafPoint: (node: Descendant, prefix: Path) => Point;
      readonly isCodeBlockType: (t: string) => boolean;
      readonly isInlineTypeName: (
        t: string,
        pred?: (t: string) => boolean
      ) => boolean;
      readonly isIsolatingBlock: (el: Descendant | null | undefined) => boolean;
      readonly isSchemaInline: (t: string) => boolean;
      readonly isTableCellNode: (node: Descendant | null) => boolean;
      readonly isTableGridNode: (node: Descendant | null) => boolean;
      readonly isTableRowNode: (node: Descendant | null) => boolean;
      readonly isVoidBlock: (el: ElementNode) => boolean;
      readonly isVoidType: (t: string) => boolean;
      readonly root: string | undefined;
      readonly runTx: (
        fn: (tx: Transaction) => void,
        origin: string,
        merge?: boolean
      ) => unknown;
      readonly sameTextMarks: (a: TextNode, b: TextNode) => boolean;
      readonly stripReviewMarks: (node: Descendant) => Descendant;
    },
    params: {
      readonly canJoin: boolean;
      readonly forward: boolean;
      readonly joinTarget: Point;
      readonly leftBlock: ElementNode;
      readonly leftPath: Path;
      readonly origin: string;
      readonly rightBlock: ElementNode;
      readonly rightPath: Path;
    }
  ) => boolean;
  readonly handleRichCharDeletePre: (
    ctx: {
      readonly commitCollapsedSelection: (tx: Transaction, pt: Point) => void;
      readonly comparePoints: (a: Point, b: Point) => -1 | 0 | 1;
      readonly editor: Editor;
      readonly findFirstLeafPath: (
        nodes: readonly Descendant[],
        prefix: Path
      ) => Path;
      readonly findLastLeafPoint: (node: Descendant, prefix: Path) => Point;
      readonly isTableCellNode: (node: Descendant | null) => boolean;
      readonly isTableGridNode: (node: Descendant | null) => boolean;
      readonly isTableRowNode: (node: Descendant | null) => boolean;
      readonly isVoidBlock: (el: ElementNode) => boolean;
      readonly ps: InputPointerState;
      readonly readNode: (path: Path) => Descendant | null;
      readonly root: string | undefined;
      readonly runTx: (
        fn: (tx: Transaction) => void,
        origin: string,
        merge?: boolean
      ) => unknown;
      readonly syncSelectionToDOM: () => void;
    },
    activeSel: TextSelection,
    origin: string
  ) => boolean;
  readonly handleRichCompositionEnd: (ctx: any, rawEvent: Event) => void;
  readonly handleRichCompositionStart: (ctx: any, event: Event) => void;
  readonly handleRichCompositionUpdate: (ctx: any, rawEvent: Event) => void;
  readonly handleRichHtmlPasteAsync: (
    ctx: InputClipboardContext,
    html: string,
    text: string,
    commitPlainTextPaste: (
      rawText: string,
      overrideSelection?: TextSelection | null,
      overrideFallbackPt?: Point | null
    ) => void,
    captured?: {
      readonly boundDocVersion: number;
      readonly boundEpoch: number;
      readonly boundSelection: TextSelection | null;
      readonly boundSession: object;
      readonly fallbackPoint: Point;
    }
  ) => void;
  readonly handleRichSelectionChangePre: (
    ctx: any,
    rawEvent: Event | undefined,
    domSel: globalThis.Selection | null
  ) => boolean;
  readonly handleRichSelectionChangeClamps: (
    ctx: {
      readonly applyClampedSelection: (anchor: Point, focus: Point) => void;
      readonly comparePoints: (a: Point, b: Point) => -1 | 0 | 1;
      readonly editable: HTMLElement;
      readonly editor: Editor;
      readonly findEnclosingBlockEl: (
        editable: HTMLElement,
        node: Node,
        hintIdx?: number
      ) => EditorDomElement | null;
      readonly findFirstLeafPath: (
        nodes: readonly Descendant[],
        prefix: Path
      ) => Path;
      readonly getBlock: (index: number) => Descendant | null;
      readonly getMemberEdgePoint: (
        memberIdx: number,
        fromEnd: boolean
      ) => Point | null;
      readonly isInlineTypeName: (
        t: string,
        pred?: (t: string) => boolean
      ) => boolean;
      readonly isInsideNestedEditorRoot: (
        editable: HTMLElement,
        target: EventTarget | null
      ) => HTMLElement | null;
      readonly isSchemaInline: (t: string) => boolean;
      readonly isSetRoot: () => boolean;
      readonly isVoidBlock: (el: ElementNode) => boolean;
      readonly ps: InputPointerState;
      readonly readNode: (path: Path) => Descendant | null;
      readonly root: string | undefined;
      readonly withRoot: (pt: Point) => Point;
    },
    params: {
      readonly anchor: Point;
      readonly domSel: globalThis.Selection;
      readonly focus: Point | null;
      readonly hintIdx: number | undefined;
    }
  ) => { readonly handled: boolean; readonly resolvedFocus: Point | null };
  readonly handleRichShiftArrowKeyDown: (
    ctx: InputKeydownAdvancedContext,
    event: KeyboardEvent,
    sel: { readonly anchor: Point; readonly focus: Point }
  ) => { readonly handled: boolean; readonly nextFocus: Point | null };
  readonly handleSetRootMemberArrow: (
    ctx: RichSetRootArrowCtx,
    event: KeyboardEvent
  ) => boolean;
  readonly handleTrailingInlinePointerDown: (
    ctx: InputPointerDragContext,
    event: Event,
    mouseEv: MouseEvent
  ) => boolean;
  readonly handleVoidBlockDrop: (
    ctx: RichDragDropCtx,
    rawEvent: Event,
    event: DragEvent,
    voidDrag: {
      readonly boundEpoch: number;
      readonly boundSession: object;
      readonly fromIdx: number;
    },
    coords: {
      readonly clientX: number;
      readonly clientY: number;
      readonly target?: EventTarget | null;
    }
  ) => void;
  readonly handleVoidDragStart: (
    ctx: RichDragDropCtx,
    event: DragEvent,
    rawTarget: Node,
    voidEl: HTMLElement,
    setDragState: (
      voidBlockDrag: {
        readonly boundEpoch: number;
        readonly boundSession: object;
        readonly fromIdx: number;
      } | null
    ) => void
  ) => boolean;
  readonly handleTripleClickRich: (
    ctx: InputPointerDragContext,
    mouseEv: MouseEvent,
    resolveCaretPointFromCoords: (x: number, y: number) => Point | null
  ) => boolean;
  readonly handleWordAndParagraphArrowKeyDown: (
    ctx: InputKeydownAdvancedContext,
    event: KeyboardEvent,
    isApple: boolean
  ) => boolean;
  readonly insertDroppedRichPayload: (
    ctx: InputPointerDragContext,
    dt: DataTransfer,
    html: string,
    text: string,
    dropPt: Point
  ) => boolean;
  readonly insertNonInclusiveLeafEndSplit: (
    tx: Transaction,
    editor: Editor,
    pt: Point,
    text: string,
    root: string | undefined,
    commitCollapsedSelection: (tx: Transaction, pt: Point) => void
  ) => Point | null;
  readonly insertTextExitingInlineLink: (
    tx: Transaction,
    pt: Point,
    text: string,
    params: {
      readonly commitCollapsedSelection: (tx: Transaction, pt: Point) => void;
      readonly editor: Editor;
      readonly findLastLeafPoint: (node: Descendant, prefix: Path) => Point;
      readonly isInlineTypeName: (
        t: string,
        pred?: (t: string) => boolean
      ) => boolean;
      readonly isSchemaInline: (t: string) => boolean;
      readonly root: string | undefined;
    }
  ) => Point | null;
  readonly isForeignWidgetClipboardTargetRich: (
    ctx: InputClipboardContext,
    target: EventTarget | null,
    surfaceEntry: any
  ) => boolean;
  readonly isCaptionElementVisible: (
    doc: Document,
    editable: HTMLElement,
    captionEl: HTMLElement | null,
    stopAt: HTMLElement | null
  ) => boolean;
  readonly isPathInsideHiddenSkipBoundary: (
    slotView: MountedBlockSlotView,
    path: Path
  ) => boolean;
  readonly isPlainHtmlPayload: (
    doc: Document,
    html: string,
    text: string,
    supportsRichHtml: boolean
  ) => boolean;
  readonly isSetRootOwner: (editor: Editor, targetRoot: string) => boolean;
  readonly isSuggestingModeActive: (editor: Editor) => boolean;
  readonly mergeCompositionStartHistory: (editor: Editor) => void;
  readonly normalizeBuiltInPasteSliceRich: (
    ctx: InputClipboardContext,
    builtInSlice: any,
    targetPt: Point | null,
    text: string,
    commitPlainTextPaste: (rawText: string) => void
  ) => { readonly handled: boolean; readonly slice: any };
  readonly patchMixedInlineRefreshRich: (
    container: HTMLElement,
    directEls: HTMLElement[],
    isChrome: (node: Node) => boolean,
    lastNonEmptyIdx: number,
    newNode: ElementNode,
    patchEl: (
      childDom: HTMLElement,
      child: ElementNode,
      childPath: Path
    ) => HTMLElement,
    path: Path,
    pushLeaf: (
      out: Node[],
      leaf: TextNode,
      leafPath: Path,
      prevLeaf: TextNode | undefined,
      isTrailing: boolean
    ) => void,
    reconcileSlice: (
      oldSlice: readonly ChildNode[],
      createdNodes: readonly Node[],
      tailRef: ChildNode | null
    ) => void
  ) => boolean;
  readonly probeDomLineStartForBackwardDelete: (
    ctx: InputKeydownAdvancedContext,
    pt: Point,
    blockPath: Path,
    softLineStartInLeaf: number
  ) => Point | null;
  readonly resolvePrimaryScrollContainerRich: (ctx: any) => HTMLElement | null;
  readonly revealVirtualBlockIfOffscreenRich: (
    ctx: any,
    blockIdx: number
  ) => boolean;
  readonly revealMountRich: (
    ctx: any,
    target?: unknown,
    scrollOpts?: any
  ) => boolean;
  readonly redrawBlocksRich: (
    ctx: any,
    keys?: ReadonlyArray<string | number>,
    injectRefresh?: boolean
  ) => void;
  readonly relocateCompositionSelection: (
    commit: Commit,
    nextSel: TextSelection,
    root: string | undefined,
    findFirstLeafPath: (nodes: readonly Descendant[], prefix: Path) => Path,
    findLastLeafPoint: (node: Descendant, prefix: Path) => Point
  ) => Point | null;
  readonly relocateDraggedTextRich: (
    ctx: InputPointerDragContext,
    from: Point,
    to: Point,
    dropPt: Point,
    draggedSlice: {
      readonly content: readonly Descendant[];
      readonly openEnd: number;
      readonly openStart: number;
      readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
    } | null,
    movedText: string
  ) => void;
  readonly resetWholeRootAfterDelete: (
    tx: Transaction,
    root: string | undefined,
    params: {
      readonly getDefaultParagraphType: () => string;
      readonly isInlineTypeName: (
        t: string,
        pred?: (t: string) => boolean
      ) => boolean;
      readonly isSchemaInline: (t: string) => boolean;
      readonly isTableGridNode: (node: Descendant | null) => boolean;
      readonly isVoidBlock: (el: ElementNode) => boolean;
    }
  ) => { readonly nextPt: Point | null; readonly reset: boolean };
  readonly resolveActiveViewForSameRootRich: (ctx: any) => any;
  readonly resolveRangeRectRich: (ctx: any, range: unknown) => DOMRect | null;
  readonly resolveRangeRich: (
    ctx: any,
    domRange: unknown,
    opts?: { readonly exactMatch?: boolean }
  ) => any;
  readonly resolveRangeToDOMRich: (ctx: any, range: unknown) => Range | null;
  readonly resolveBeforeInputTargetRangeRich: (
    ctx: any,
    event: InputEvent,
    cachedActiveSel?: TextSelection | null
  ) => TextSelection | null;
  readonly resolveCaretPointFromCoordsRich: (
    ctx: InputPointerDragContext,
    x: number,
    y: number
  ) => Point | null;
  readonly resolveCodeBlockLineClickPoint: (params: {
    readonly blockIdx: number;
    readonly blockNode: ElementNode;
    readonly doc: Document;
    readonly getBlock: (index: number) => Descendant | null;
    readonly isCodeBlockType: (t: string) => boolean;
    readonly slotView: MountedBlockSlotView;
    readonly x: number;
    readonly y: number;
  }) => Point | null;
  readonly resolveCoverageBoundaryDomPoint: (
    editable: HTMLElement,
    node: Node,
    resolveElementChain: (
      startEl: HTMLElement | null
    ) => { domEl: HTMLElement; model: Descendant; path: number[] } | null,
    findFirstLeafPath: (children: readonly Descendant[], prefix?: Path) => Path
  ) => Point | null;
  readonly resolveDecoratedDOMPoint: (
    editable: HTMLElement,
    node: Node | null,
    offset: number
  ) => Point | null;
  readonly runDeferredAndroidCtrlDelete: (
    ctx: InputKeydownAdvancedContext,
    deferredType: string
  ) => void;
  readonly serializeCopyPlainText: (
    ctx: InputClipboardContext,
    nodes: readonly Descendant[],
    allRoots: Readonly<Record<string, readonly Descendant[]>> | undefined,
    activeRootName?: string
  ) => string;
  readonly serializeRichClipboardSliceHtml: (
    editor: Editor,
    nodes: readonly Descendant[],
    options?: { readonly inlineOnly?: boolean }
  ) => string | null;
  readonly syncInjectedEditorAttrsInSubtreeRich: (
    domEl: HTMLElement,
    node: Descendant,
    path: Path,
    domSpec: any,
    kit: any,
    schema: any,
    editor: Editor | undefined,
    insideInline: boolean,
    helpers: any
  ) => void;
  readonly splitObjectBlockOnEnter: (
    tx: Transaction,
    params: {
      readonly blockPath: Path;
      readonly commitCollapsedSelection: (tx: Transaction, pt: Point) => void;
      readonly curBlockForEnter: ElementNode;
      readonly getDefaultParagraphType: () => string;
      readonly pt: Point;
      readonly root: string | undefined;
      readonly splitInline: boolean;
    }
  ) => void;
  readonly trackCompositionCommit: (
    ctx: any,
    commit: Commit,
    compSelection: TextSelection
  ) => TextSelection | null;
  readonly toDOMPointRich: (
    blockEl: any,
    blockModel: Descendant | undefined,
    relPath: Path,
    offset: number,
    preferAfterBoundary: boolean,
    helpers: any
  ) => readonly [Node, number] | null;
  readonly toDecoratedDOMPoint: (
    decoratedRoot: HTMLElement,
    relPath: Path,
    offset: number,
    preferAfterBoundary?: boolean
  ) => readonly [Node, number] | null;
  readonly tryDecodePluginTransferFormats: (
    ctx: RichClipboardCtx,
    clipboardData: DataTransfer
  ) => boolean;
  readonly tryPasteSingleUrl: (
    ctx: InputClipboardContext,
    event: ClipboardEvent,
    html: string,
    text: string,
    alreadyPrevented: boolean,
    activeSelForPaste: TextSelection | null,
    targetPtForPaste: Point | null
  ) => boolean;
  readonly updateDropCursor: (params: {
    readonly clearDropCursor: () => void;
    readonly clientX: number;
    readonly clientY: number;
    readonly doc: Document;
    readonly editable: HTMLElement;
    readonly getAttr: (el: Element, k: string) => string | null;
    readonly targetEl: HTMLElement | null;
  }) => void;
  readonly wrappersMatchDom: (
    domEl: HTMLElement,
    rawWrappers:
      | ReadonlyArray<{
          readonly attrs?: Readonly<Record<string, string | undefined>>;
          readonly className?: string;
          readonly style?: Readonly<
            Record<string, string | number | undefined>
          >;
          readonly tag: string;
        }>
      | undefined
  ) => boolean;
}

let cachedRichMod: DomRichFeaturesModule | null = null;
let richModPromise: Promise<DomRichFeaturesModule | null> | null = null;

export function getDomRichModule(): DomRichFeaturesModule | null {
  return cachedRichMod;
}

export function ensureDomRichModule(): Promise<DomRichFeaturesModule | null> {
  if (cachedRichMod) return Promise.resolve(cachedRichMod);
  if (!richModPromise) {
    richModPromise = import('./input-rich-features')
      .then((mod) => {
        cachedRichMod = mod.domRichFeaturesModule;
        return cachedRichMod;
      })
      .catch(() => {
        richModPromise = null;
        return null;
      });
  }
  return richModPromise;
}
