import type * as C from '../../core';
import type * as IH from '../input-helpers';
import type { toDOMPoint } from '../reconciler';
import type * as SW from '../selection-writes';
import type { MountOptions } from '../types';
import type { fromDOMPoint } from './points';
import type { TransferMount } from './transfer';

export interface ClipboardSlice {
  readonly content: readonly C.Descendant[];
  readonly openEnd: number;
  readonly openStart: number;
  readonly records?: Readonly<Record<string, unknown>>;
  readonly roots?: Readonly<Record<string, readonly C.Descendant[]>>;
}

export type OutgoingData = Pick<DataTransfer, 'setData'> &
  Partial<Pick<DataTransfer, 'getData'>>;

export interface InputClipboardContext extends TransferMount {
  readonly ORIGIN_PASTE: string;
  readonly blockPath: (path: C.Path) => C.Path;
  readonly commitInsertText: (
    text: string,
    origin: string,
    merge: boolean,
    activeSel: C.TextSelection | null,
    basePt: C.Point | null
  ) => C.Point | null;
  readonly doc: Document;
  readonly findEnclosingBlockEl: typeof IH.findEnclosingBlockEl;
  readonly findEnclosingTableCellPath: (path: C.Path) => C.Path | null;
  readonly findEnclosingTablePath: (path: C.Path) => C.Path | null;
  readonly findEnclosingVoidPath: (path: C.Path) => C.Path | null;
  readonly findFirstLeafPath: (
    nodes: readonly C.Descendant[],
    prefix: C.Path
  ) => C.Path;
  readonly findLastLeafPoint: (node: C.Descendant, prefix: C.Path) => C.Point;
  readonly fromDOMPoint: typeof fromDOMPoint;
  readonly getActiveTextPoint: () => C.Point | null;
  readonly getBlock: (index: number) => C.Descendant | null;
  readonly getDefaultParagraphType: () => string;
  readonly getDomSel: () => globalThis.Selection | null;
  readonly getEditableActiveElement: () => Element | null;
  readonly getLastInteractedEditable: () => HTMLElement | null;
  readonly getNodeSelectionFocus: () => unknown;
  readonly getOnPasteResult: () => MountOptions['onPasteResult'];
  readonly getSelectionForEditable: typeof SW.getSelectionForEditable;
  readonly getSelectionHintIdx: () => number | undefined;
  readonly handledClipboardEvents: WeakSet<Event>;
  readonly hasCmdMw: (name: string) => boolean;
  readonly insertTextWithStoredMarks: (
    tx: C.Transaction,
    pt: C.Point,
    text: string,
    marks: Record<string, unknown>
  ) => C.Point;
  readonly isInsideNestedEditorRoot: typeof IH.isInsideNestedEditorRoot;
  readonly isInsidePlainTextBlock: (path: C.Path) => boolean;
  readonly isPointOrSelectionReadOnly: (
    sel: C.TextSelection | null,
    pt?: C.Point | null
  ) => boolean;
  readonly isSessionBound: (session: object | null, epoch: number) => boolean;
  readonly isSetRoot: () => boolean;
  readonly isTableCellNode: (node: C.Descendant | null) => boolean;
  readonly isTableGridNode: (node: C.Descendant | null) => boolean;
  readonly isTableRowNode: (node: C.Descendant | null) => boolean;
  readonly isTextOnlyCellNode: (node: C.ElementNode) => boolean;
  readonly isVoidBlock: (el: C.ElementNode) => boolean;
  readonly isVoidType: (type: string) => boolean;
  readonly maybeScrollForSoftKeyboard: () => void;
  readonly pluginRuntime: any;
  readonly readDOMSelectionRange: typeof SW.readDOMSelectionRange;
  readonly resolveBlockPathForPoint: (pt: C.Point) => C.Path;
  readonly resolveNodeSelectionFocusTarget: (
    target: unknown
  ) => HTMLElement | null;
  readonly runCmdMw: (
    name: string,
    input: unknown,
    baseFn: (resolvedInput: unknown) => unknown
  ) => unknown;
  readonly runTx: (
    fn: (tx: C.Transaction) => void,
    origin: string,
    merge?: boolean
  ) => unknown;
  readonly stripReviewMarks: (node: C.Descendant) => C.Descendant;
  readonly toDOMPoint: typeof toDOMPoint;
  readonly withRoot: (pt: C.Point) => C.Point;
}

export interface InputClipboardController {
  readonly collectReferencedRoots: (
    nodes: readonly C.Descendant[],
    docRoots: Readonly<Record<string, readonly C.Descendant[]>> | undefined
  ) => Record<string, readonly C.Descendant[]> | undefined;
  readonly decodeBuiltInClipboardSlice: (
    clipboardData: DataTransfer | null | undefined,
    html?: string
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
    rawSel: C.Selection | null
  ) => boolean;
  readonly writeCopyPayloadToClipboard: (
    clipboardData: DataTransfer | null,
    operation: 'copy' | 'cut' | 'drag'
  ) => boolean;
  readonly writeSliceToClipboardData: (
    clipboardData: OutgoingData | null | undefined,
    slice: ClipboardSlice,
    operation: 'copy' | 'cut' | 'drag'
  ) => boolean;
}
