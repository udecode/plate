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
  ClipboardSlice,
  InputClipboardContext,
  InputClipboardController,
} from './clipboard-types';
import type { InputPointerDragContext } from './pointer-types';

export type TableClipboardCtx = InputClipboardContext &
  Pick<InputClipboardController, 'collectReferencedRoots'>;

export interface TableKeydownCtx {
  readonly commitCollapsedSelection: (tx: Transaction, pt: Point) => void;
  readonly editor: Editor;
  readonly findEnclosingTableCellPath?: (path: Path) => Path | null;
  readonly findEnclosingTablePath?: (path: Path) => Path | null;
  readonly getActiveSelection: () => TextSelection | null;
  readonly isCollapsedSelection: (sel: TextSelection) => boolean;
  readonly isReadOnly: () => boolean;
  readonly isTableCellNode?: (node: Descendant | null) => boolean;
  readonly readNode: (path: Path) => Descendant | null;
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
  readonly comparePoints: (a: Point, b: Point) => number;
  readonly editor: Editor;
  readonly erase: (
    tx: Transaction,
    sel: TextSelection,
    mode?: 'delete' | 'replace'
  ) => Point;
  readonly findFirstLeafPath: (
    nodes: readonly Descendant[],
    prefix: Path
  ) => Path;
  readonly findLastLeafPoint: (node: Descendant, prefix: Path) => Point;
  readonly getBlockElement?: (index: number) => TableBlockElLike | null;
  readonly isInlineTypeName: (
    t: string,
    pred?: (t: string) => boolean
  ) => boolean;
  readonly root?: string;
}

export interface TableHandlers {
  readonly deleteSelectedTableRange: (
    tx: Transaction,
    from: Point,
    to: Point,
    mode: 'delete' | 'replace',
    ctx: TableDeleteContext
  ) => Point | null;
  readonly extractTableCopySlice: (
    ctx: TableClipboardCtx,
    rawSel: Selection | null,
    targetRoot: string | undefined
  ) => ClipboardSlice | null;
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
    el: ElementNode,
    path: Path,
    renderChildren: (children: readonly Descendant[], basePath: Path) => string
  ) => string | null;
  readonly tryPasteTableRectangle: (
    ctx: TableClipboardCtx,
    slice: ClipboardSlice
  ) => boolean;
  readonly tryToggleTableMultiCellMark: (
    ctx: TableClipboardCtx,
    markKey: string,
    rawSel: Selection | null
  ) => boolean;
}
