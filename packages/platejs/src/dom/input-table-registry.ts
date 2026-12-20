import type {
  Descendant,
  Editor,
  ElementNode,
  Path,
  Point,
  Selection,
  TextSelection,
  Transaction,
} from '../core';
import type {
  InputPointerState,
  InputPointerDragContext,
} from './input-pointer-drag';
import type { EditorDomElement } from './types';

export interface TableClipboardCtx {
  readonly ORIGIN_PASTE: string;
  readonly collectReferencedRoots: (
    nodes: readonly Descendant[],
    docRoots: Readonly<Record<string, readonly Descendant[]>> | undefined
  ) => Readonly<Record<string, readonly Descendant[]>> | undefined;
  readonly editor: Editor;
  readonly findEnclosingTableCellPath: (path: Path) => Path | null;
  readonly findEnclosingTablePath: (path: Path) => Path | null;
  readonly getActiveSelection: () => TextSelection | null;
  readonly getDefaultParagraphType: () => string;
  readonly isCollapsedSelection: (sel: TextSelection) => boolean;
  readonly isReadOnly: () => boolean;
  readonly isTableCellNode: (node: Descendant | null) => boolean;
  readonly isTableGridNode: (node: Descendant | null) => boolean;
  readonly isTableRowNode: (node: Descendant | null) => boolean;
  readonly isTextOnlyCellNode: (node: ElementNode) => boolean;
  readonly isVoidBlock: (node: ElementNode) => boolean;
  readonly readNode: (path: Path) => Descendant | null;
  readonly root: string | undefined;
  readonly stripReviewMarks: (node: Descendant) => Descendant;
  readonly syncSelectionToDOM: () => void;
}

export interface TablePointerCtx extends Pick<
  InputPointerDragContext,
  'compLease' | 'foreignSurfaces' | 'inEditable' | 'isReadOnly' | 'isSetRoot'
> {
  readonly commitCollapsedSelection: (tx: Transaction, pt: Point) => void;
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
  readonly findLastLeafPoint: (node: Descendant, prefix: Path) => Point;
  readonly getAttr: (el: Element, k: string) => string | null;
  readonly getBlock: (index: number) => Descendant | null;
  readonly getSelectionHintIdx: () => number | undefined;
  readonly isForeign: (target: EventTarget | null) => boolean;
  readonly isInsideNestedEditorRoot: (
    editable: HTMLElement,
    node: EventTarget | null
  ) => HTMLElement | null;
  readonly isTableGridNode: (node: Descendant | null) => boolean;
  readonly ps: InputPointerState;
  readonly syncSelectionToDOM: (
    track?: undefined,
    forceResetRanges?: boolean
  ) => void;
}

export interface TableKeydownCtx {
  readonly commitCollapsedSelection: (tx: Transaction, pt: Point) => void;
  readonly editor: Editor;
  readonly findEnclosingTableCellPath: (path: Path) => Path | null;
  readonly findEnclosingTablePath: (path: Path) => Path | null;
  readonly getActiveSelection: () => TextSelection | null;
  readonly isCollapsedSelection: (sel: TextSelection) => boolean;
  readonly isReadOnly: () => boolean;
  readonly isTableCellNode: (node: Descendant | null) => boolean;
  readonly readNode: (path: Path) => Descendant | null;
  readonly root: string | undefined;
  readonly syncSelectionToDOM: () => void;
}

export interface DomTableInputModule {
  readonly deleteSelectedTableRange: (
    tx: Transaction,
    from: Point,
    to: Point,
    root: string | undefined,
    isCell: (el: ElementNode) => boolean,
    isGrid: (el: ElementNode) => boolean,
    isInlinePred: ((t: string) => boolean) | undefined,
    isVoidPred: ((t: string) => boolean) | undefined,
    mode: 'delete' | 'replace',
    isIsolatingPred: ((el: ElementNode) => boolean) | undefined,
    defaultParagraphType: string,
    isSkippedHiddenPath: ((path: Path) => boolean) | undefined,
    rootPrefixLen: number,
    isSuggesting: boolean,
    recurseDelete: (
      tx: Transaction,
      sel: TextSelection,
      root: string | undefined,
      isCellPred?: (el: ElementNode) => boolean,
      isGridPred?: (el: ElementNode) => boolean,
      isInlinePred?: (t: string) => boolean,
      isVoidPred?: (t: string) => boolean,
      mode?: 'delete' | 'replace',
      isIsolatingPred?: (el: ElementNode) => boolean,
      defaultParagraphType?: string,
      isSkippedHiddenPath?: (path: Path) => boolean,
      rootPrefixLen?: number,
      isSuggesting?: boolean
    ) => Point,
    findFirstLeafPath: (nodes: readonly Descendant[], prefix: Path) => Path,
    findLastLeafPoint: (node: Descendant, prefix: Path) => Point,
    comparePoints: (a: Point, b: Point) => -1 | 0 | 1,
    isInlineTypeName: (t: string, pred?: (t: string) => boolean) => boolean
  ) => Point | null;
  readonly extractTableCopySlice: (
    ctx: TableClipboardCtx,
    rawSel: Selection | null,
    targetRoot: string | undefined
  ) => {
    readonly content: readonly Descendant[];
    readonly openEnd: number;
    readonly openStart: number;
    readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
  } | null;
  readonly handleTableKeyDown: (
    ctx: TableKeydownCtx,
    event: KeyboardEvent
  ) => boolean;
  readonly handleTableSidePaddingPointerDown: (
    ctx: TablePointerCtx,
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
    slice: {
      readonly content: readonly Descendant[];
      readonly openEnd: number;
      readonly openStart: number;
    }
  ) => boolean;
  readonly tryToggleTableMultiCellMark: (
    ctx: TableClipboardCtx,
    markKey: string,
    rawSel: Selection | null
  ) => boolean;
}

let cachedTableMod: DomTableInputModule | null = null;
let tableModPromise: Promise<DomTableInputModule | null> | null = null;

export function getDomTableModule(): DomTableInputModule | null {
  return cachedTableMod;
}

export function ensureDomTableModule(): Promise<DomTableInputModule | null> {
  if (cachedTableMod) return Promise.resolve(cachedTableMod);
  if (!tableModPromise) {
    tableModPromise = import('./input-table')
      .then((mod) => {
        cachedTableMod = mod.domTableInputModule;
        return cachedTableMod;
      })
      .catch(() => {
        tableModPromise = null;
        return null;
      });
  }
  return tableModPromise;
}
