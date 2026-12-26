import {
  blockAt,
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
  type Path,
  type Point,
  type TextSelection,
  type Transaction,
} from '../core';
import { inputStages } from '../core/input-stages';
import { TABLE_CELL_TYPES, TABLE_ROW_TYPES } from '../core/selected-cells';
import {
  findEnclosingBlockEl,
  findFirstLeafPath,
  findLastLeafPoint,
  isInsideNestedEditorRoot,
  nodeFocusTarget,
  stripReviewMarks,
} from '../dom/input-helpers';
import type { InputClipboardContext } from '../dom/input/clipboard-types';
import { type FeatureStage, inputFeatures } from '../dom/input/features';
import { fromDOMPoint } from '../dom/input/points';
import type { MountTransfer, PointerMount } from '../dom/input/transfer';
import { textBlockPath } from '../dom/motion';
import { getActiveElement } from '../dom/platform';
import { toDOMPoint } from '../dom/reconciler';
import {
  getSelectionForEditable,
  readDOMSelectionRange,
} from '../dom/selection-writes';
import type { Listener } from '../dom/stages';
import type { MountOptions } from '../dom/types';
import { createInputClipboardController } from './html-clipboard';

export { getHtmlDocument } from '../dom/html-platform';
export { toTrustedHtml } from '../dom/trusted-html';
export const parseHeadlessHtml:
  | typeof import('./platform').parseHeadlessHtml
  | null = null;

let last: PointerMount['editable'] | null = null;

export const mountClipboard: MountTransfer = (m) => {
  const {
    editor,
    root,
    editable,
    readNode,
    range,
    getActiveSelection: getSel,
  } = m;
  const doc = editable.ownerDocument;
  const { schema } = editor.state;
  const isInline = (n: ElementNode | string) => schema.isInline(n);
  const isVoid = (n: ElementNode | string) => schema.isVoid(n);
  const blockPath = (p: Path) => textBlockPath(p, readNode, isInline);
  const role = (exp: 'cell' | 'grid' | 'row') => (n: Descendant | null) =>
    isElementNode(n) &&
    ((schema.element(n.type)?.structure as { role?: string } | undefined)
      ?.role === exp ||
      (exp === 'cell'
        ? TABLE_CELL_TYPES.has(n.type)
        : exp === 'row'
          ? TABLE_ROW_TYPES.has(n.type)
          : n.type === 'table'));
  const isCell = role('cell');
  const isGrid = role('grid');
  const anc = (p: Path, pred: (n: Descendant | null) => boolean) => {
    for (let i = p.length - 1; i > 0; i -= 1) {
      const s = p.slice(0, i);
      if (pred(readNode(s))) return s;
    }
    return null;
  };
  const runTx = (
    fn: (tx: Transaction) => void,
    origin: string,
    merge = false
  ) => editor.tx(fn, { merge, origin, tags: ['semantic-command'] });

  const ctx = {
    ...m,
    ORIGIN_PASTE: 'clipboard:paste',
    blockPath,
    commitInsertText: (
      text: string,
      origin: string,
      _mg?: boolean,
      sel?: TextSelection | null,
      pt?: Point | null
    ) => {
      const a = sel ?? (pt && range(pt));
      return a && m.edit(a, text, origin) ? (getSel()?.focus ?? null) : null;
    },
    doc,
    findEnclosingBlockEl,
    findEnclosingTableCellPath: (p: Path) => anc(p, isCell),
    findEnclosingTablePath: (p: Path) => anc(p, isGrid),
    findEnclosingVoidPath: (p: Path) =>
      anc(p, (n) => isElementNode(n) && schema.isVoid(n)),
    findFirstLeafPath,
    findLastLeafPoint,
    fromDOMPoint,
    getActiveTextPoint: () => getSel()?.focus ?? null,
    getBlock: (i: number) => blockAt(editor, i, root),
    getDefaultParagraphType: () =>
      schema.element('p') && !schema.element('paragraph') ? 'p' : 'paragraph',
    getDomSel: () => getSelectionForEditable(editable),
    getEditableActiveElement: () => getActiveElement(doc),
    getLastInteractedEditable: () => last,
    getNodeSelectionFocus: () => m.options.nodeSelectionFocus,
    getOnPasteResult: () => m.options.onPasteResult,
    getSelectionForEditable,
    getSelectionHintIdx: () => getSel()?.focus.path[0],
    handledClipboardEvents: new WeakSet<Event>(),
    isInsideNestedEditorRoot,
    isInsidePlainTextBlock: (p: Path) =>
      !!anc(
        p,
        (n) =>
          isElementNode(n) &&
          (/^code(?:Block|_block|-block)$/.test(n.type) ||
            !!schema.getElementSlicePolicy?.(n).plainText)
      ),
    isPointOrSelectionReadOnly: (
      sel?: {
        readonly anchor: { readonly path: Path };
        readonly focus: { readonly path: Path };
      } | null,
      pt?: { readonly path: Path } | null
    ) =>
      m.isReadOnly() ||
      [pt, sel?.anchor, sel?.focus].some(
        (p) =>
          p &&
          anc(
            p.path,
            (n) => isElementNode(n) && !!schema.getElementBehavior(n).readOnly
          )
      ),
    isSessionBound: (s: unknown, ep: number) =>
      s === editor.getSession() && editor.getSession().epoch === ep,
    isSetRoot: () =>
      editable.getAttribute('data-editor-root-structure') === 'set',
    isTableCellNode: isCell,
    isTableGridNode: isGrid,
    isTableRowNode: role('row'),
    isTextOnlyCellNode: (n: ElementNode) =>
      isCell(n) && n.children.every((c) => isTextNode(c) || isInline(c)),
    isVoidBlock: isVoid,
    isVoidType: isVoid,
    maybeScrollForSoftKeyboard: () =>
      m.slotView
        .getBlockElement(getSel()?.focus.path[0] ?? 0)
        ?.scrollIntoView?.({ block: 'nearest' }),
    readDOMSelectionRange,
    resolveBlockPathForPoint: (p: { path: Path }) => blockPath(p.path),
    resolveNodeSelectionFocusTarget: (t: MountOptions['nodeSelectionFocus']) =>
      nodeFocusTarget(editable, t),
    runTx,
    stripReviewMarks,
    toDOMPoint,
    withRoot: <T extends object>(pt: T) => (root ? { ...pt, root } : pt),
  } as unknown as InputClipboardContext;

  const cb = createInputClipboardController(ctx);
  const unreg = cb.registerDomClipboardViews();
  const listeners: Listener[] = [
    [
      editable,
      'focusin',
      () => {
        last = editable;
      },
    ],
    [editable, 'copy', cb.onCopy],
    [editable, 'cut', cb.onCut],
    [editable, 'paste', cb.onPaste],
    [doc, 'paste', cb.handleDocumentPaste],
    [doc, 'copy', cb.onDocumentCopy],
    [doc, 'cut', cb.onDocumentCut],
  ];
  const ptr = inputFeatures(editor).mountPointer?.({
    ...m,
    ...ctx,
    ...cb,
    runTx,
    setLastInteractedEditable: (el) => {
      last = el;
    },
  });
  return {
    destroy() {
      if (last === editable) last = null;
      unreg?.();
      ptr?.destroy();
    },
    isPointerPressed: () => ptr?.isPointerPressed() ?? false,
    listeners: [...listeners, ...(ptr?.listeners ?? [])],
    onBeforePaste: cb.onBeforePaste,
    onSessionSwapped: () => ptr?.onSessionSwapped(),
  };
};

export const htmlInputSlots =
  /*#__PURE__*/
  inputStages<FeatureStage>({
    feature: 'mountClipboard',
    intent: mountClipboard,
  });
