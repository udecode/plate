import {
  blockAt,
  type Descendant,
  InsertData,
  isElementNode,
  isTextNode,
  type Path,
  ReplaceSlice,
  type Transaction,
} from '../core';
import { hasCommandOverrides, runCommandWithBase } from '../core/command';
import { inputStages } from '../core/input-stages';
import { TABLE_CELL_TYPES, TABLE_ROW_TYPES } from '../core/selected-cells';
import { forgetTransfer } from '../core/transfer-formats';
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
import { insertMarkedText } from '../dom/input/marks';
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
import { createInputClipboardController } from './html-clipboard';

export { getHtmlDocument } from '../dom/html-platform';
export { toTrustedHtml } from '../dom/trusted-html';

let last: PointerMount['editable'] | null = null;

export const mountClipboard: MountTransfer = (m) => {
  const { editor, root, editable, readNode, range, getActiveSelection } = m;
  const doc = editable.ownerDocument;
  const { schema } = editor.state;
  const blockPath = (p: Path) => textBlockPath(p, readNode, schema.isInline);
  const resolveCmd = (name: string) =>
    editor.state.plugins.builtinCommands?.get(name) ??
    (name === 'insertData'
      ? InsertData
      : name === 'replaceSlice'
        ? ReplaceSlice
        : undefined);
  const role =
    (expected: 'cell' | 'grid' | 'row') => (n: Descendant | null) => {
      if (!isElementNode(n)) return false;
      const r = (
        schema.element(n.type)?.structure as { role?: string } | undefined
      )?.role;
      return (
        r === expected ||
        (expected === 'cell'
          ? TABLE_CELL_TYPES.has(n.type)
          : expected === 'row'
            ? TABLE_ROW_TYPES.has(n.type)
            : n.type === 'table')
      );
    };
  const isTableCellNode = role('cell');
  const isTableGridNode = role('grid');
  const ancestor = (p: Path, pred: (n: Descendant | null) => boolean) => {
    for (let i = p.length - 1; i > 0; i -= 1) {
      const path = p.slice(0, i);
      if (pred(readNode(path))) return path;
    }
    return null;
  };
  const runTx = (
    fn: (tx: Transaction) => void,
    origin: string,
    merge = false
  ) => editor.tx(fn, { merge, origin, tags: ['semantic-command'] });

  const ctx: InputClipboardContext = {
    ...m,
    ORIGIN_PASTE: 'clipboard:paste',
    blockPath,
    commitInsertText: (text, origin, _merge, sel, point) => {
      const active = sel ?? (point && range(point));
      return active && m.edit(active, text, origin)
        ? (getActiveSelection()?.focus ?? null)
        : null;
    },
    doc,
    findEnclosingBlockEl,
    findEnclosingTableCellPath: (p) => ancestor(p, isTableCellNode),
    findEnclosingTablePath: (p) => ancestor(p, isTableGridNode),
    findEnclosingVoidPath: (p) =>
      ancestor(p, (n) => isElementNode(n) && schema.isVoid(n)),
    findFirstLeafPath,
    findLastLeafPoint,
    fromDOMPoint,
    getActiveTextPoint: () => getActiveSelection()?.focus ?? null,
    getBlock: (i) => blockAt(editor, i, root),
    getDefaultParagraphType: () =>
      schema.element('p') && !schema.element('paragraph') ? 'p' : 'paragraph',
    getDomSel: () => getSelectionForEditable(editable),
    getEditableActiveElement: () => getActiveElement(doc),
    getLastInteractedEditable: () => last,
    getNodeSelectionFocus: () => m.options.nodeSelectionFocus,
    getOnPasteResult: () => m.options.onPasteResult,
    getSelectionForEditable,
    getSelectionHintIdx: () => getActiveSelection()?.focus.path[0],
    handledClipboardEvents: new WeakSet<Event>(),
    hasCmdMw: (name) => {
      const cmd = resolveCmd(name);
      return Boolean(
        cmd && hasCommandOverrides(editor.state.plugins.commandOverrides, cmd)
      );
    },
    insertTextWithStoredMarks: (tx, pt, text, marks) =>
      insertMarkedText(tx, pt, text, marks, root),
    isInsideNestedEditorRoot,
    isInsidePlainTextBlock: (p) =>
      !!ancestor(
        p,
        (n) =>
          isElementNode(n) &&
          (/^code(?:Block|_block|-block)$/.test(n.type) ||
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
    isSessionBound: (session, epoch) =>
      session === editor.getSession() && editor.getSession().epoch === epoch,
    isSetRoot: () =>
      editable.getAttribute('data-editor-root-structure') === 'set',
    isTableCellNode,
    isTableGridNode,
    isTableRowNode: role('row'),
    isTextOnlyCellNode: (n) =>
      isTableCellNode(n) &&
      n.children.every((c) => isTextNode(c) || schema.isInline(c)),
    isVoidBlock: schema.isVoid,
    isVoidType: schema.isVoid,
    maybeScrollForSoftKeyboard: () =>
      m.slotView
        .getBlockElement(getActiveSelection()?.focus.path[0] ?? 0)
        ?.scrollIntoView?.({ block: 'nearest' }),
    pluginRuntime: undefined,
    readDOMSelectionRange,
    resolveBlockPathForPoint: (p) => blockPath(p.path),
    resolveNodeSelectionFocusTarget: (target) =>
      nodeFocusTarget(editable, target),
    runCmdMw: (name, input, next) => {
      const cmd = resolveCmd(name);
      if (
        !cmd ||
        !hasCommandOverrides(editor.state.plugins.commandOverrides, cmd)
      ) {
        return next(input);
      }
      let out: unknown;
      editor.tx(
        (tx) => {
          out = runCommandWithBase(
            tx,
            cmd as any,
            input as any,
            editor.state.plugins.commandOverrides,
            (_t, resolved) => next(resolved)
          );
        },
        {
          merge: false,
          origin: 'clipboard:paste',
          tags: ['semantic-command', 'paste'],
        }
      );
      return out;
    },
    runTx,
    stripReviewMarks,
    toDOMPoint,
    withRoot: (pt) => (root ? { ...pt, root } : pt),
  };

  const clipboard = createInputClipboardController(ctx);
  const unregister = clipboard.registerDomClipboardViews();
  const listeners: Listener[] = [
    [
      editable,
      'focusin',
      () => {
        last = editable;
      },
    ],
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
    destroy() {
      if (last === editable) last = null;
      forgetTransfer(editor);
      unregister?.();
      pointer?.destroy();
    },
    isPointerPressed: () => pointer?.isPointerPressed() ?? false,
    listeners: [...listeners, ...(pointer?.listeners ?? [])],
    onBeforePaste: clipboard.onBeforePaste,
    onSessionSwapped: () => pointer?.onSessionSwapped(),
  };
};

export const htmlInputSlots =
  /*#__PURE__*/
  inputStages<FeatureStage>({
    feature: 'mountClipboard',
    intent: mountClipboard,
  });
