import type * as C from '../../core';
import type { ClipboardSlice, InputClipboardContext } from './clipboard-types';
import type * as PT from './pointer-types';

export type PendingBottomPaddingClick =
  | Readonly<{ eligible: true; x: number; y: number }>
  | Readonly<{ eligible: false }>;

export interface RichDragDropCtx extends PT.InputPointerDragContext {
  readonly findEnclosingVoidEl: (
    target: EventTarget | null
  ) => HTMLElement | null;
  readonly resolveCaretPointFromCoords: (
    x: number,
    y: number
  ) => C.Point | null;
  readonly resolveVoidElementPath: (el: HTMLElement) => C.Path | null;
}

export interface RichAutoScrollState {
  direction: -1 | 0 | 1;
  lastTime: number;
  rafId: number | null;
  remainder: number;
}

export interface InputHandlers {
  readonly collectReferencedRootsRich: (
    nodes: readonly C.Descendant[],
    allRoots: Readonly<Record<string, readonly C.Descendant[]>> | undefined
  ) => Record<string, readonly C.Descendant[]> | undefined;
  readonly commitMultilinePlainTextPasteRich: (
    ctx: InputClipboardContext,
    lines: readonly string[],
    activeSel: C.TextSelection | null,
    isRange: boolean,
    basePt: C.Point | null
  ) => void;
  readonly createPasteTaggedEditor: (
    editor: C.Editor,
    origin: string
  ) => C.Editor;
  readonly extractCollapsedVoidCopySliceRich: (
    ctx: InputClipboardContext,
    sel: C.TextSelection,
    targetRoot: string | undefined
  ) => ClipboardSlice | null;
  readonly findInlineLinkEndExit: (
    editor: C.Editor,
    docVal: ReturnType<C.Transaction['getValue']>,
    pt: C.Point,
    root: string | undefined,
    isSchemaInline: (t: string) => boolean
  ) => {
    readonly afterLinkPath: C.Path;
    readonly linkIdx: number;
    readonly parentPath: C.Path;
  } | null;
  readonly getUploadSubmitFn: (
    editor: C.Editor
  ) =>
    | ((
        files: FileList | readonly File[],
        opts?: Record<string, unknown>
      ) => boolean)
    | null;
  readonly handleDragOverTextRich: (
    ctx: PT.InputPointerDragContext,
    rawEvent: Event,
    helpers: any
  ) => void;
  readonly handleDropTextRich: (
    ctx: PT.InputPointerDragContext,
    rawEvent: Event,
    helpers: any
  ) => void;
  readonly handlePointerUpDocRich: (
    ctx: PT.InputPointerDragContext,
    rawEvent: Event,
    state: any
  ) => void;
  readonly handlePointerMoveEdgeScroll: (params: {
    readonly applyClampedSelection: (a: C.Point, f: C.Point) => void;
    readonly doc: Document;
    readonly editable: HTMLElement;
    readonly isDestroyed: () => boolean;
    readonly ps: PT.InputPointerState;
    readonly resolveCaretPointFromCoords: (
      x: number,
      y: number
    ) => C.Point | null;
    readonly state: RichAutoScrollState;
    readonly stopDragAutoScroll: () => void;
  }) => void;
  readonly handleRichHtmlPaste: (
    ctx: InputClipboardContext,
    html: string,
    text: string,
    commitPlainTextPaste: (
      rawText: string,
      overrideSelection?: C.TextSelection | null,
      overrideFallbackPt?: C.Point | null
    ) => void,
    captured?: {
      readonly boundDocVersion: number;
      readonly boundEpoch: number;
      readonly boundSelection: C.TextSelection | null;
      readonly boundSession: object;
      readonly fallbackPoint: C.Point;
    }
  ) => void;
  readonly handleTripleClickRich: (
    ctx: PT.InputPointerDragContext,
    mouseEv: MouseEvent,
    resolveCaretPointFromCoords: (x: number, y: number) => C.Point | null
  ) => boolean;
  readonly insertDroppedRichPayload: (
    ctx: PT.InputPointerDragContext,
    dt: DataTransfer,
    html: string,
    text: string,
    dropPt: C.Point
  ) => boolean;
  readonly insertTextExitingInlineLink: (
    tx: C.Transaction,
    pt: C.Point,
    text: string,
    params: {
      readonly commitCollapsedSelection: (
        tx: C.Transaction,
        pt: C.Point
      ) => void;
      readonly editor: C.Editor;
      readonly isSchemaInline: (t: string) => boolean;
      readonly root: string | undefined;
    }
  ) => C.Point | null;
  readonly isForeignWidgetClipboardTargetRich: (
    ctx: InputClipboardContext,
    target: EventTarget | null,
    surfaceEntry: any
  ) => boolean;
  readonly normalizeBuiltInPasteSliceRich: (
    ctx: InputClipboardContext,
    builtInSlice: any,
    targetPt: C.Point | null,
    text: string,
    commitPlainTextPaste: (rawText: string) => void
  ) => { readonly handled: boolean; readonly slice: any };
  readonly relocateDraggedTextRich: (
    ctx: PT.InputPointerDragContext,
    from: C.Point,
    to: C.Point,
    dropPt: C.Point,
    draggedSlice: ClipboardSlice | null,
    movedText: string
  ) => void;
  readonly resolveCaretPointFromCoordsRich: (
    ctx: PT.InputPointerDragContext,
    x: number,
    y: number
  ) => C.Point | null;
  readonly tryPasteSingleUrl: (
    ctx: InputClipboardContext,
    event: ClipboardEvent,
    html: string,
    text: string,
    alreadyPrevented: boolean,
    activeSelForPaste: C.TextSelection | null,
    targetPtForPaste: C.Point | null
  ) => boolean;
}
