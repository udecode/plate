import type {
  Descendant,
  Editor,
  ElementNode,
  Path,
  Point,
  Selection,
  TextSelection,
  Transaction,
} from '../../core';
import type {
  ForeignSurfaceRegistry,
  MountedBlockSlotView,
  MountOptions,
} from '../types';
import type { InputPointerDragContext } from './pointer-types';

export interface InputClipboardContext {
  readonly isCollapsedSelection: (sel: TextSelection) => boolean;
  readonly ORIGIN_PASTE: string;
  readonly clearPendingNativePaste: () => void;
  readonly commitCollapsedSelection: (tx: Transaction, pt: Point) => void;
  readonly commitInsertText: (
    text: string,
    origin: string,
    merge: boolean,
    activeSel: TextSelection | null,
    basePt: Point | null
  ) => Point | null;
  readonly deleteRangeTx: (sel: TextSelection, origin: string) => void;
  readonly deleteSelectedRange: (
    tx: Transaction,
    sel: TextSelection,
    root: string | undefined,
    isTableCellNode: (node: Descendant | null) => boolean,
    isTableGridNode: (node: Descendant | null) => boolean,
    isSchemaInline: (type: string) => boolean,
    isVoidType: (type: string) => boolean,
    mode?: 'delete' | 'replace'
  ) => Point;
  readonly deleteSelectionInTx: (
    tx: Transaction,
    sel: TextSelection,
    mode?: 'delete' | 'replace'
  ) => Point;
  readonly deleteVoidPaths: (
    paths: readonly Path[],
    forward: boolean,
    origin: string
  ) => boolean;
  readonly doc: Document;
  readonly editable: HTMLElement;
  readonly findFirstLeafPath: (
    nodes: readonly Descendant[],
    prefix: Path
  ) => Path;
  readonly editor: Editor;
  readonly findEnclosingTableCellPath: (path: Path) => Path | null;
  readonly findEnclosingTablePath: (path: Path) => Path | null;
  readonly findEnclosingVoidPath: (path: Path) => Path | null;
  readonly findLastLeafPoint: (node: Descendant, prefix: Path) => Point;
  readonly foreignSurfaces: ForeignSurfaceRegistry;
  readonly getActiveSelection: () => TextSelection | null;
  readonly getActiveTextPoint: () => Point | null;
  readonly getDefaultParagraphType: () => string;
  readonly getDomSel: () => globalThis.Selection | null;
  readonly getEditableActiveElement: () => Element | null;
  readonly getLastInteractedEditable: () => HTMLElement | null;
  readonly getNodeSelectionFocus: () => unknown;
  readonly getOnPasteResult: () => MountOptions['onPasteResult'];
  readonly getPendingNativePaste: () => (() => void) | null;
  readonly handledClipboardEvents: WeakSet<Event>;
  readonly hasCmdMw: (name: string) => boolean;
  readonly inEditable: (node: Node) => boolean;
  readonly insertTextWithStoredMarks: (
    tx: Transaction,
    pt: Point,
    text: string,
    marks: Record<string, unknown>
  ) => Point;
  readonly isDestroyed: () => boolean;
  readonly isForeign: (target: EventTarget | null) => boolean;
  readonly isInsideNestedEditorRoot: (
    editable: HTMLElement,
    target: EventTarget | null
  ) => HTMLElement | null;
  readonly isInsidePlainTextBlock: (path: Path) => boolean;
  readonly isPointOrSelectionReadOnly: (
    sel: TextSelection | null,
    pt?: Point | null
  ) => boolean;
  readonly isReadOnly: () => boolean;
  readonly isSchemaInline: (type: string) => boolean;
  readonly isSessionBound: (session: object | null, epoch: number) => boolean;
  readonly isTableCellNode: (node: Descendant | null) => boolean;
  readonly isTableGridNode: (node: Descendant | null) => boolean;
  readonly isTableRowNode: (node: Descendant | null) => boolean;
  readonly isTextOnlyCellNode: (node: ElementNode) => boolean;
  readonly isVoidBlock: (el: ElementNode) => boolean;
  readonly isVoidType: (type: string) => boolean;
  readonly maybeScrollForSoftKeyboard: () => void;
  readonly pluginRuntime: any;
  readonly readNode: (path: Path) => Descendant | null;
  readonly resolveBlockPathForPoint: (pt: Point) => Path;
  readonly resolveNodeSelectionFocusTarget: (
    target: unknown
  ) => HTMLElement | null;
  readonly root: string | undefined;
  readonly runCmdMw: (
    name: string,
    input: unknown,
    baseFn: (resolvedInput: unknown) => unknown
  ) => unknown;
  readonly runInputRules: (
    caretAfter: Point,
    trigger?: 'beforeInsert' | 'break' | 'insert' | 'paste',
    overrideText?: string
  ) => boolean;
  readonly runTx: (
    fn: (tx: Transaction) => void,
    origin: string,
    merge?: boolean
  ) => unknown;
  readonly setPendingNativePaste: (
    fn: (() => void) | null,
    timer: ReturnType<typeof setTimeout> | null
  ) => void;
  readonly slotView: MountedBlockSlotView;
  readonly stripReviewMarks: (node: Descendant) => Descendant;
  readonly syncSelectionToDOM: (
    track?: any,
    forceResetRanges?: boolean,
    overrideSel?: TextSelection | null
  ) => void;
  readonly tryArmNativeInsertText: (
    event: Event,
    text: string,
    origin?: string,
    merge?: boolean
  ) => boolean;
}

export interface InputClipboardController {
  readonly collectReferencedRoots: (
    nodes: readonly Descendant[],
    docRoots: Readonly<Record<string, readonly Descendant[]>> | undefined
  ) => Record<string, readonly Descendant[]> | undefined;
  readonly decodeBuiltInClipboardSlice: InputPointerDragContext['decodeBuiltInClipboardSlice'];
  readonly decodeBuiltInClipboardSlicePayload: InputPointerDragContext['decodeBuiltInClipboardSlicePayload'];
  readonly editorSupportsRichHtml: () => boolean;
  readonly extractCopySlice: (overrideRoot?: string) => {
    readonly content: readonly Descendant[];
    readonly openEnd: number;
    readonly openStart: number;
    readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
  } | null;
  readonly getUploadSubmitFn: () =>
    | ((
        files: FileList | readonly File[],
        opts?: Record<string, unknown>
      ) => boolean)
    | null;
  readonly handleDocumentPaste: (rawEvent: Event) => void;
  readonly handlePaste: (rawEvent: Event, isFromEditable: boolean) => void;
  readonly isForeignClipboardTarget: (target: EventTarget | null) => boolean;
  readonly onCopy: (rawEvent: Event) => void;
  readonly onCut: (rawEvent: Event) => void;
  readonly onDocumentCopy: (rawEvent: Event) => void;
  readonly onDocumentCut: (rawEvent: Event) => void;
  readonly registerDomClipboardViews: () => (() => void) | null;
  readonly tryToggleTableMultiCellMark: (
    markKey: string,
    rawSel: Selection | null
  ) => boolean;
  readonly writeCopyPayloadToClipboard: (
    clipboardData: DataTransfer | null
  ) => boolean;
  readonly writeSliceToClipboardData: (
    clipboardData: Pick<DataTransfer, 'setData'> | null | undefined,
    slice: {
      readonly content: readonly Descendant[];
      readonly openEnd: number;
      readonly openStart: number;
      readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
    }
  ) => boolean;
}
