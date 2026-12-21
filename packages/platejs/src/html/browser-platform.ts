import {
  type Descendant,
  type Path,
  type Transaction,
  isTextNode,
  isElementNode,
} from '../core';
import { getEditorPluginRuntime } from '../core/editor-plugins';
import { inputStages } from '../core/input-stages';
import { TABLE_CELL_TYPES, TABLE_ROW_TYPES } from '../core/selected-cells';
import {
  findFirstLeafPath,
  nodeFocusTarget,
  findLastLeafPoint,
  stripReviewMarks,
} from '../dom/input-helpers';
import type { InputClipboardContext } from '../dom/input/clipboard-types';
import { type FeatureStage, inputFeatures } from '../dom/input/features';
import { insertMarkedText } from '../dom/input/marks';
import type { MountTransfer, PointerMount } from '../dom/input/transfer';
import { getActiveElement } from '../dom/platform';
import type { Listener } from '../dom/stages';
import { createInputClipboardController } from './html-clipboard';

export { getHtmlDocument } from '../dom/html-platform';

let last: PointerMount['editable'] | null = null;
export const mountClipboard: MountTransfer = (m) => {
  const { editor, root, editable, doc, readNode, range, getActiveSelection } =
    m;
  const { schema } = editor.kit;
  const runtime = getEditorPluginRuntime(editor);
  const handledClipboardEvents = new WeakSet<Event>();
  const role =
    (expected: 'cell' | 'grid' | 'row') => (n: Descendant | null) => {
      if (!isElementNode(n)) return false;
      const structure = schema.element(n.type)?.structure as
        | { role?: string }
        | undefined;
      if (structure?.role === expected) return true;
      if (expected === 'cell') return TABLE_CELL_TYPES.has(n.type);
      if (expected === 'row') return TABLE_ROW_TYPES.has(n.type);
      return n.type === 'table';
    };
  const isTableCellNode = role('cell');
  const isTableGridNode = role('grid');
  const ancestor = (p: Path, pred: (n: Descendant | null) => boolean) => {
    for (let i = p.length - 1; i > 0; i--) {
      const path = p.slice(0, i);
      if (pred(readNode(path))) return path;
    }
    return null;
  };
  const runTx = (
    fn: (tx: Transaction) => void,
    origin: string,
    merge = false
  ) => editor.tx(fn, { origin, merge, tags: ['semantic-command'] });
  const ctx: InputClipboardContext = {
    ...m,
    ORIGIN_PASTE: 'clipboard:paste',
    pluginRuntime: runtime,
    handledClipboardEvents,
    stripReviewMarks,
    findFirstLeafPath,
    findLastLeafPoint,
    getActiveTextPoint: () => getActiveSelection()?.focus ?? null,
    getEditableActiveElement: () => getActiveElement(doc),
    getLastInteractedEditable: () => last,
    hasCmdMw: (name) => runtime?.hasCommandMiddleware(name) ?? false,
    runCmdMw: (name, input, next) =>
      runtime
        ? runtime.runWithCommandMiddleware(name, input, next, editor)
        : next(input),
    isSessionBound: (session, epoch) =>
      session === editor.getSession() && editor.getSession().epoch === epoch,
    isTableCellNode,
    isTableGridNode,
    isTableRowNode: role('row'),
    isTextOnlyCellNode: (n) =>
      isTableCellNode(n) &&
      n.children.every((c) => isTextNode(c) || schema.isInline(c)),
    findEnclosingTableCellPath: (p) => ancestor(p, isTableCellNode),
    findEnclosingTablePath: (p) => ancestor(p, isTableGridNode),
    findEnclosingVoidPath: (p) =>
      ancestor(p, (n) => isElementNode(n) && schema.isVoid(n)),
    isVoidBlock: schema.isVoid,
    isVoidType: schema.isVoid,
    isInsidePlainTextBlock: (p) =>
      !!ancestor(
        p,
        (n) =>
          isElementNode(n) &&
          (n.type === 'codeBlock' ||
            n.type === 'code_block' ||
            n.type === 'code-block' ||
            !!schema.getElementSlicePolicy?.(n).plainText)
      ),
    isPointOrSelectionReadOnly: (sel, pt) =>
      m.isReadOnly() ||
      [pt, sel?.anchor, sel?.focus].some(
        (p) =>
          p &&
          ancestor(
            p.path,
            (n) => isElementNode(n) && !!schema.getElementBehavior(n).readOnly
          )
      ),
    resolveBlockPathForPoint: (p) => m.blockPath(p.path),
    resolveNodeSelectionFocusTarget: (target) =>
      nodeFocusTarget(editable, target),
    getDefaultParagraphType: () =>
      schema.element('p') && !schema.element('paragraph') ? 'p' : 'paragraph',
    maybeScrollForSoftKeyboard: () =>
      m.slotView
        .getBlockElement(getActiveSelection()?.focus.path[0] ?? 0)
        ?.scrollIntoView?.({ block: 'nearest' }),
    runTx,
    commitInsertText(text, origin, _merge, sel, point) {
      const active = sel ?? (point && range(point));
      return active && m.edit(active, text, origin)
        ? (getActiveSelection()?.focus ?? null)
        : null;
    },
    insertTextWithStoredMarks(tx, pt, text, marks) {
      const next = insertMarkedText(tx, pt, text, marks, root);
      m.commitCollapsedSelection(tx, next);
      return next;
    },
  };
  const clipboard = createInputClipboardController(ctx);
  const unregister = clipboard.registerDomClipboardViews();
  const focus = () => {
    last = editable;
  };
  const listeners: Listener[] = [
    [editable, 'focusin', focus],
    [editable, 'copy', clipboard.onCopy],
    [editable, 'cut', clipboard.onCut],
    [editable, 'paste', clipboard.onPaste],
    [doc, 'paste', clipboard.handleDocumentPaste],
    [doc, 'copy', clipboard.onDocumentCopy],
    [doc, 'cut', clipboard.onDocumentCut],
  ];
  const pointer = inputFeatures(editor).mountPointer?.({
    ...m,
    ...ctx,
    ...clipboard,
    runTx,
    setLastInteractedEditable: (el) => {
      last = el;
    },
  });
  return {
    listeners: [...listeners, ...(pointer?.listeners ?? [])],
    onBeforePaste: clipboard.onBeforePaste,
    isPointerPressed: () => pointer?.isPointerPressed() ?? false,
    onSessionSwapped: () => pointer?.onSessionSwapped(),
    destroy() {
      if (last === editable) last = null;
      unregister?.();
      pointer?.destroy();
    },
  };
};
export const htmlInputSlots = inputStages<FeatureStage>({
  feature: 'mountClipboard',
  intent: mountClipboard,
});
