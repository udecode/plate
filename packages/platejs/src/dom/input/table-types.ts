import type * as C from '../../core';
import type * as CT from './clipboard-types';
import type { InputPointerDragContext } from './pointer-types';

export type TableClipboardCtx = CT.InputClipboardContext &
  Pick<CT.InputClipboardController, 'collectReferencedRoots'>;

export interface TableKeydownCtx {
  readonly commitCollapsedSelection: (tx: C.Transaction, pt: C.Point) => void;
  readonly editor: C.Editor;
  readonly findEnclosingTableCellPath?: (path: C.Path) => C.Path | null;
  readonly findEnclosingTablePath?: (path: C.Path) => C.Path | null;
  readonly getActiveSelection: () => C.TextSelection | null;
  readonly isCollapsedSelection: (sel: C.TextSelection) => boolean;
  readonly isReadOnly: () => boolean;
  readonly isTableCellNode?: (node: C.Descendant | null) => boolean;
  readonly readNode: (path: C.Path) => C.Descendant | null;
  readonly root: string | undefined;
  readonly syncSelectionToDOM: () => void;
}

interface TableBlockElLike {
  readonly offsetHeight: number;
  readonly querySelector: (selector: string) => TableBlockElLike | null;
  readonly style: { display: string };
  readonly tagName: string;
}

export interface TableDeleteContext {
  readonly comparePoints: (a: C.Point, b: C.Point) => number;
  readonly editor: C.Editor;
  readonly erase: (
    tx: C.Transaction,
    sel: C.TextSelection,
    mode?: 'delete' | 'replace'
  ) => C.Point;
  readonly findFirstLeafPath: (
    nodes: readonly C.Descendant[],
    prefix: C.Path
  ) => C.Path;
  readonly findLastLeafPoint: (node: C.Descendant, prefix: C.Path) => C.Point;
  readonly getBlockElement?: (index: number) => TableBlockElLike | null;
  readonly isInlineTypeName: (
    t: string,
    pred?: (t: string) => boolean
  ) => boolean;
  readonly root?: string;
}

export interface TableHandlers {
  readonly deleteSelectedTableRange: (
    tx: C.Transaction,
    from: C.Point,
    to: C.Point,
    mode: 'delete' | 'replace',
    ctx: TableDeleteContext
  ) => C.Point | null;
  readonly extractTableCopySlice: (
    ctx: TableClipboardCtx,
    rawSel: C.Selection | null,
    targetRoot: string | undefined
  ) => CT.ClipboardSlice | null;
  readonly handleTableKeyDown: (
    ctx: TableKeydownCtx,
    event: KeyboardEvent
  ) => boolean;
  readonly handleTableSidePaddingPointerDown: (
    ctx: InputPointerDragContext,
    event: Event,
    mouseEv: MouseEvent
  ) => boolean;
  readonly serializeTableClipboardHtml: (
    el: C.ElementNode,
    path: C.Path,
    renderChildren: (
      children: readonly C.Descendant[],
      basePath: C.Path
    ) => string
  ) => string | null;
  readonly tryPasteTableRectangle: (
    ctx: TableClipboardCtx,
    slice: CT.ClipboardSlice
  ) => boolean;
  readonly tryToggleTableMultiCellMark: (
    ctx: TableClipboardCtx,
    markKey: string,
    rawSel: C.Selection | null
  ) => boolean;
}
