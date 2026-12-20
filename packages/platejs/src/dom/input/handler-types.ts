import type {
  Descendant,
  Editor,
  Path,
  Point,
  TextSelection,
  Transaction,
} from '../../core';
import type { ClipboardSlice, InputClipboardContext } from './clipboard-types';
import type {
  InputPointerDragContext,
  InputPointerState,
} from './pointer-types';

export type PendingBottomPaddingClick =
  | Readonly<{ eligible: true; x: number; y: number }>
  | Readonly<{ eligible: false }>;

export interface RichDragDropCtx extends InputPointerDragContext {
  readonly findEnclosingVoidEl: (
    target: EventTarget | null
  ) => HTMLElement | null;
  readonly resolveCaretPointFromCoords: (x: number, y: number) => Point | null;
  readonly resolveVoidElementPath: (el: HTMLElement) => Path | null;
}

export interface RichAutoScrollState {
  direction: -1 | 0 | 1;
  lastTime: number;
  rafId: number | null;
  remainder: number;
}

export interface InputHandlers {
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
  readonly extractCollapsedVoidCopySliceRich: (
    ctx: InputClipboardContext,
    sel: TextSelection,
    targetRoot: string | undefined
  ) => ClipboardSlice | null;
  readonly findInlineLinkEndExit: (
    editor: Editor,
    docVal: ReturnType<Transaction['getValue']>,
    pt: Point,
    root: string | undefined,
    isSchemaInline: (t: string) => boolean
  ) => {
    readonly afterLinkPath: Path;
    readonly linkIdx: number;
    readonly parentPath: Path;
  } | null;
  readonly getUploadSubmitFn: (
    editor: Editor
  ) =>
    | ((
        files: FileList | readonly File[],
        opts?: Record<string, unknown>
      ) => boolean)
    | null;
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
  readonly handleRichHtmlPaste: (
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
  readonly handleTripleClickRich: (
    ctx: InputPointerDragContext,
    mouseEv: MouseEvent,
    resolveCaretPointFromCoords: (x: number, y: number) => Point | null
  ) => boolean;
  readonly insertDroppedRichPayload: (
    ctx: InputPointerDragContext,
    dt: DataTransfer,
    html: string,
    text: string,
    dropPt: Point
  ) => boolean;
  readonly insertTextExitingInlineLink: (
    tx: Transaction,
    pt: Point,
    text: string,
    params: {
      readonly commitCollapsedSelection: (tx: Transaction, pt: Point) => void;
      readonly editor: Editor;
      readonly isSchemaInline: (t: string) => boolean;
      readonly root: string | undefined;
    }
  ) => Point | null;
  readonly isForeignWidgetClipboardTargetRich: (
    ctx: InputClipboardContext,
    target: EventTarget | null,
    surfaceEntry: any
  ) => boolean;
  readonly normalizeBuiltInPasteSliceRich: (
    ctx: InputClipboardContext,
    builtInSlice: any,
    targetPt: Point | null,
    text: string,
    commitPlainTextPaste: (rawText: string) => void
  ) => { readonly handled: boolean; readonly slice: any };
  readonly relocateDraggedTextRich: (
    ctx: InputPointerDragContext,
    from: Point,
    to: Point,
    dropPt: Point,
    draggedSlice: ClipboardSlice | null,
    movedText: string
  ) => void;
  readonly resolveCaretPointFromCoordsRich: (
    ctx: InputPointerDragContext,
    x: number,
    y: number
  ) => Point | null;
  readonly tryPasteSingleUrl: (
    ctx: InputClipboardContext,
    event: ClipboardEvent,
    html: string,
    text: string,
    alreadyPrevented: boolean,
    activeSelForPaste: TextSelection | null,
    targetPtForPaste: Point | null
  ) => boolean;
}
