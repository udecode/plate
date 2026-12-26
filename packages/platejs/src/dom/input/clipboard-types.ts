import type {
  Descendant,
  ElementNode,
  Path,
  Point,
  Selection,
  TextSelection,
  Transaction,
} from '../../core';
import type {
  findEnclosingBlockEl,
  isInsideNestedEditorRoot,
} from '../input-helpers';
import type { toDOMPoint } from '../reconciler';
import type {
  getSelectionForEditable,
  readDOMSelectionRange,
} from '../selection-writes';
import type { MountOptions } from '../types';
import type { fromDOMPoint } from './points';
import type { TransferMount } from './transfer';

export interface ClipboardSlice {
  readonly content: readonly Descendant[];
  readonly openEnd: number;
  readonly openStart: number;
  readonly records?: Readonly<Record<string, unknown>>;
  readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
}

export interface InputClipboardContext extends TransferMount {
  readonly ORIGIN_PASTE: string;
  readonly blockPath: (path: Path) => Path;
  readonly commitInsertText: (
    text: string,
    origin: string,
    merge: boolean,
    activeSel: TextSelection | null,
    basePt: Point | null
  ) => Point | null;
  readonly doc: Document;
  readonly findEnclosingBlockEl: typeof findEnclosingBlockEl;
  readonly findEnclosingTableCellPath: (path: Path) => Path | null;
  readonly findEnclosingTablePath: (path: Path) => Path | null;
  readonly findEnclosingVoidPath: (path: Path) => Path | null;
  readonly findFirstLeafPath: (
    nodes: readonly Descendant[],
    prefix: Path
  ) => Path;
  readonly findLastLeafPoint: (node: Descendant, prefix: Path) => Point;
  readonly fromDOMPoint: typeof fromDOMPoint;
  readonly getActiveTextPoint: () => Point | null;
  readonly getBlock: (index: number) => Descendant | null;
  readonly getDefaultParagraphType: () => string;
  readonly getDomSel: () => globalThis.Selection | null;
  readonly getEditableActiveElement: () => Element | null;
  readonly getLastInteractedEditable: () => HTMLElement | null;
  readonly getNodeSelectionFocus: () => unknown;
  readonly getOnPasteResult: () => MountOptions['onPasteResult'];
  readonly getSelectionForEditable: typeof getSelectionForEditable;
  readonly getSelectionHintIdx: () => number | undefined;
  readonly handledClipboardEvents: WeakSet<Event>;
  readonly hasCmdMw: (name: string) => boolean;
  readonly insertTextWithStoredMarks: (
    tx: Transaction,
    pt: Point,
    text: string,
    marks: Record<string, unknown>
  ) => Point;
  readonly isInsideNestedEditorRoot: typeof isInsideNestedEditorRoot;
  readonly isInsidePlainTextBlock: (path: Path) => boolean;
  readonly isPointOrSelectionReadOnly: (
    sel: TextSelection | null,
    pt?: Point | null
  ) => boolean;
  readonly isSessionBound: (session: object | null, epoch: number) => boolean;
  readonly isSetRoot: () => boolean;
  readonly isTableCellNode: (node: Descendant | null) => boolean;
  readonly isTableGridNode: (node: Descendant | null) => boolean;
  readonly isTableRowNode: (node: Descendant | null) => boolean;
  readonly isTextOnlyCellNode: (node: ElementNode) => boolean;
  readonly isVoidBlock: (el: ElementNode) => boolean;
  readonly isVoidType: (type: string) => boolean;
  readonly maybeScrollForSoftKeyboard: () => void;
  readonly pluginRuntime: any;
  readonly readDOMSelectionRange: typeof readDOMSelectionRange;
  readonly resolveBlockPathForPoint: (pt: Point) => Path;
  readonly resolveNodeSelectionFocusTarget: (
    target: unknown
  ) => HTMLElement | null;
  readonly runCmdMw: (
    name: string,
    input: unknown,
    baseFn: (resolvedInput: unknown) => unknown
  ) => unknown;
  readonly runTx: (
    fn: (tx: Transaction) => void,
    origin: string,
    merge?: boolean
  ) => unknown;
  readonly stripReviewMarks: (node: Descendant) => Descendant;
  readonly toDOMPoint: typeof toDOMPoint;
  readonly withRoot: (pt: Point) => Point;
}

export interface InputClipboardController {
  readonly collectReferencedRoots: (
    nodes: readonly Descendant[],
    docRoots: Readonly<Record<string, readonly Descendant[]>> | undefined
  ) => Record<string, readonly Descendant[]> | undefined;
  readonly decodeBuiltInClipboardSlice: (
    clipboardData: DataTransfer | null | undefined,
    html?: string
  ) => ClipboardSlice | null;
  readonly decodeBuiltInClipboardSlicePayload: (
    raw: string
  ) => ClipboardSlice | null;
  readonly editorSupportsRichHtml: () => boolean;
  readonly extractCopySlice: (overrideRoot?: string) => ClipboardSlice | null;
  readonly getUploadSubmitFn: () =>
    | ((
        files: FileList | readonly File[],
        opts?: Record<string, unknown>
      ) => boolean)
    | null;
  readonly handleDocumentPaste: (rawEvent: Event) => void;
  readonly isForeignClipboardTarget: (target: EventTarget | null) => boolean;
  readonly onCopy: (rawEvent: Event) => void;
  readonly onCut: (rawEvent: Event) => void;
  readonly onDocumentCopy: (rawEvent: Event) => void;
  readonly onDocumentCut: (rawEvent: Event) => void;
  readonly onPaste: (rawEvent: Event) => void;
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
    slice: ClipboardSlice
  ) => boolean;
}
