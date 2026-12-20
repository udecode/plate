import {
  type Descendant,
  type NodeKey,
  type Editor,
  type Point,
  type TextSelection,
  type Selection as EditorSelection,
  type Transaction,
  type Path,
  getNodeAtDoc,
  isTextNode,
  isElementNode,
  pathEquals,
} from '../core';
import { EDITOR_INTERNALS } from '../core/commit-pipeline';
import { getEditorPluginRuntime } from '../core/editor-plugins';
import { isNumber } from '../core/plugin-utils';
import { definePlugin, type PluginSpec } from '../core/plugins';
import { mapPoint } from '../core/step-mapping';
import { invertSteps } from '../core/steps';
import { runEditableKeyDownHandler } from './editable-keydown.internal';
import { createCompositionLease, handleBeforeInputIme } from './ime-runtime';
import {
  orderedSelectionPoints,
  nodeFocusTarget,
  sameTextLeafMarks,
  readPointRoot,
  comparePoints,
  findFirstLeafPath,
  isCollapsedSelection,
  isInlineTypeName,
  isInsideNestedEditorRoot,
  codePointStep,
  nextSiblingPath,
  findLastLeafPoint,
  findEnclosingBlockEl,
} from './input-helpers';
import { historyKey, replayHistory, watchKeyboard } from './input/android';
import { navigationPoint } from './input/arrows';
import { lineEdge } from './input/bidi';
import { beginComposition } from './input/composition';
import {
  deletionTarget,
  removeInlineAndMergeSiblings,
  textBlockPath,
  wordDeleteOffset,
} from './input/delete';
import { inputFeatures } from './input/features';
import { insertMarkedText } from './input/marks';
import { isObjectBlock } from './input/object-selection';
import { fromDOMPointRich } from './input/points';
import { readProjectedViewSelection } from './input/root-state';
import type { Transfer, TransferMount } from './input/transfer';
import { getActiveElement, usesAppleDOMHotkeys } from './platform';
import { toDOMPoint } from './reconciler';
import {
  clearDOMSelection,
  modifyDOMSelection,
  readDOMSelectionRange,
  writeEditableDOMSelection,
  writeDOMSelectionPoints,
  getSelectionForEditable,
  forgetDOMSelectionRecordWithin,
  getTreeForEditable,
} from './selection-writes';
import { bindEditorStages, type Listener } from './stages';
import type {
  DOMSyncTrack,
  MountOptions,
  ForeignSurfaceRegistry,
  MountedBlockSlotView,
} from './types';

/** Resolves a browser DOM node and offset inside an editable into a model point. */
export function fromDOMPoint(
  editable: HTMLElement,
  getBlock: (index: number) => Descendant | null,
  node: Node | null,
  offset: number,
  hintIdx?: number
): Point | null {
  if (!node || !editable.contains(node)) return null;
  if (node === editable) {
    const kids = editable.childNodes;
    if (kids.length === 0) return null;
    for (let i = offset; i < kids.length; i += 1) {
      if (kids[i].nodeType === 1) {
        const resolved = fromDOMPoint(editable, getBlock, kids[i], 0, hintIdx);
        if (resolved) return resolved;
      }
    }
    for (let i = Math.min(offset, kids.length) - 1; i >= 0; i -= 1) {
      if (kids[i].nodeType === 1) {
        const lastBlockEl = findEnclosingBlockEl(editable, kids[i], hintIdx);
        if (lastBlockEl && isNumber(lastBlockEl.__edBlockIdx)) {
          const lastBlock = getBlock(lastBlockEl.__edBlockIdx);
          if (lastBlock) {
            return findLastLeafPoint(lastBlock, [lastBlockEl.__edBlockIdx]);
          }
        }
      }
    }
    return null;
  }
  return fromDOMPointRich(editable, getBlock, node, offset, hintIdx, {
    fromDOMPoint,
  });
}

/** Control handle returned when attaching the DOM input controller to an editable. */
export interface InputControllerHandle {
  readonly captureUnclaimedPress?: () => boolean;
  readonly clearNonTextFocusGuard?: () => void;
  readonly destroy: () => void;
  readonly ensureCodeBlockSelectionVisible?: () => void;
  readonly ensurePeerTracking?: () => void;
  readonly getCachedSelectionAnchor: () => Node | null;
  readonly hasPendingDOMSelectionImport?: () => boolean;
  readonly onDocClip?: (ev: Event) => void;
  readonly invalidatePendingNativeInsert: () => void;
  readonly isCommittingNativeInsert: () => boolean;
  readonly isComposing: () => boolean;
  readonly isPointerPressed?: () => boolean;
  readonly markDeferredCompositionBlock: (blockIndex: number) => void;
  readonly onOwnCaretPreserved?: () => void;
  readonly onSessionSwapped: () => void;
  readonly syncSelectionToDOM: (
    track?: DOMSyncTrack,
    forceResetRanges?: boolean,
    overrideSel?: TextSelection | null
  ) => void;
  readonly updateHandlers: (patch: Partial<MountOptions>) => void;
  readonly updateReadOnly: (readOnly: boolean) => void;
}

/** Policy controlling how non-rendered or hidden blocks participate in clipboard copy. */
export type DOMCoverageCopyPolicy = 'exclude' | 'model';

/** Policy controlling how non-rendered or hidden blocks participate in DOM selection. */
export type DOMCoverageSelectionPolicy = 'materialize' | 'model' | 'skip';

/** Named DataTransfer format bundle descriptor for clipboard import/export plugins. */
export interface DataTransferFormatsDescriptor<TFormat = unknown> {
  readonly formats: readonly TFormat[];
  readonly key: string;
}

/** Creates a named DataTransfer format plugin descriptor compatible with `dependencies` and kit registration. */
export function dataTransferFormats<TFormat = unknown>(
  key: string,
  formats: readonly TFormat[]
): DataTransferFormatsDescriptor<TFormat> {
  const formatList = Object.freeze([...formats]);
  const plugin = definePlugin({
    dataTransferFormats: formatList,
    key,
  } as PluginSpec<string>);
  return Object.freeze(
    Object.create(plugin, {
      formats: { enumerable: true, value: formatList },
      key: { enumerable: true, value: key },
    })
  ) as DataTransferFormatsDescriptor<TFormat>;
}

/** Connect browser input to the currently mounted model and selection. */
export function attachInputController(
  editable: HTMLElement,
  editor: Editor,
  slotView: MountedBlockSlotView,
  foreignSurfaces: ForeignSurfaceRegistry,
  options: MountOptions & TransferMount['options']
): InputControllerHandle {
  const rawRoot = options.root ?? editor.read.view?.root?.();
  const root = rawRoot === 'main' ? undefined : rawRoot;
  const doc = editable.ownerDocument;
  const lease = createCompositionLease();
  let pressing = false;
  let readOnly = options.readOnly === true;
  let { onPasteResult, onSemanticClick, nodeSelectionFocus } = options;
  const keyboard = watchKeyboard(editable, options.scrollContainer);
  let nativeDelete: (() => void) | undefined;
  let nativeInsert: TextSelection | null = null;
  let committingNativeInsert = false;
  let anchorNode: Node | null = null;
  let dragSource: number | undefined;
  let destroyed = false;
  const getBlock = (i: number) => editor.read.blockAt(i, root);
  const hiddenBoundary = (index: number) => {
    const block = slotView.getBlockElement(index);
    const selector = '[data-editor-dom-coverage-boundary]';
    return block?.matches(selector) || block?.querySelector(selector);
  };
  const isSetRoot = () =>
    editable.getAttribute('data-editor-root-structure') === 'set';
  const projectedSelection = () =>
    !!(
      (editor as { __externalTextHeldSelection?: boolean })
        .__externalTextHeldSelection ||
      (editor as { __projectedViewSelection?: unknown })
        .__projectedViewSelection ||
      readProjectedViewSelection(editor)
    );
  const isForeign = (target: EventTarget | null) =>
    !!foreignSurfaces.contains(target) ||
    !!(
      target &&
      target !== editable &&
      (target as Element).closest?.(
        'input,textarea,select,[data-foreign-surface]'
      ) &&
      editable.contains(target as Node)
    );
  const isLocked = (p: Point) =>
    p.path.some((_, i) => {
      const n = editor.read.node(p.path.slice(0, i + 1), root);
      return (
        n &&
        isElementNode(n) &&
        editor.kit.schema.getElementBehavior(n).readOnly
      );
    });
  const toPoint = (node: Node, offset: number) =>
    fromDOMPoint(editable, getBlock, node, offset);
  const inEditable = (node: Node | null) =>
    editable.contains(node) &&
    !foreignSurfaces.contains(node) &&
    !isInsideNestedEditorRoot(editable, node);
  const targetRange = (event: InputEvent) => {
    const target = event.getTargetRanges?.()[0];
    return target &&
      inEditable(target.startContainer) &&
      inEditable(target.endContainer)
      ? target
      : null;
  };
  const selection = () => {
    const sel = editor.read.selection();
    if (sel?.kind !== 'text') return null;
    const owner = sel.root ?? readPointRoot(sel.anchor);
    return (owner ?? 'main') === (root ?? 'main') ? sel : null;
  };
  const range = (anchor: Point, focus = anchor): TextSelection => ({
    kind: 'text',
    anchor,
    focus,
    ...(root ? { root } : {}),
  });
  let visibleRange:
    | { model: TextSelection; node: Node; offset: number }
    | undefined;
  const readSelection = () => {
    const sel = getSelectionForEditable(editable);
    if (
      !sel?.anchorNode ||
      !sel.focusNode ||
      !inEditable(sel.anchorNode) ||
      !inEditable(sel.focusNode)
    ) {
      return null;
    }
    if (
      visibleRange &&
      visibleRange.model === selection() &&
      visibleRange.node === sel.anchorNode &&
      visibleRange.offset === sel.anchorOffset &&
      sel.focusNode === sel.anchorNode
    ) {
      const { model } = visibleRange;
      const pt = toPoint(sel.focusNode, sel.focusOffset);
      if (pt && !comparePoints(model.focus, pt)) return model;
    }
    const a = toPoint(sel.anchorNode, sel.anchorOffset);
    const b = sel.isCollapsed ? a : toPoint(sel.focusNode, sel.focusOffset);
    if (!a || !b) return null;
    if (isSetRoot() && a.path[0] !== b.path[0]) {
      const i = a.path[0];
      const member = getBlock(i);
      if (!member || !isElementNode(member)) return null;
      return range(
        a,
        i < b.path[0]
          ? findLastLeafPoint(member, [i])
          : { path: findFirstLeafPath(member.children, [i]), offset: 0 }
      );
    }
    return range(a, b);
  };
  let writingSelection = false;
  const sync: InputControllerHandle['syncSelectionToDOM'] = (
    _,
    force,
    override
  ) => {
    if (destroyed || lease.active || projectedSelection()) return;
    const current = override ?? editor.read.selection();
    visibleRange = undefined;
    if (current?.kind === 'node' || current?.kind === 'grid') {
      if ((current.root ?? 'main') !== (root ?? 'main')) return;
      const focus =
        current.kind === 'node'
          ? nodeFocusTarget(editable, nodeSelectionFocus)
          : null;
      const active = getActiveElement(doc);
      if (
        focus?.isConnected &&
        focus !== active &&
        !transfer?.isPointerPressed() &&
        (!active || active === doc.body || active === doc.documentElement)
      ) {
        focus.focus({ preventScroll: true });
      }
      const dom = getSelectionForEditable(editable);
      if (dom?.anchorNode && inEditable(dom.anchorNode)) clearDOMSelection(dom);
      return;
    }
    const sel = override ?? selection();
    if (!sel || (!force && getActiveElement(doc) !== editable)) {
      return;
    }
    let a = toDOMPoint(slotView, sel.anchor, null, getBlock);
    const b = isCollapsedSelection(sel)
      ? a
      : toDOMPoint(slotView, sel.focus, null, getBlock);
    if (!a || !b) return;
    const backward = comparePoints(sel.anchor, sel.focus) > 0;
    // Exclude the hidden subtree and its block separator from native selection.
    if (
      sel.anchor.path[0] !== sel.focus.path[0] &&
      b[0].nodeType === 3 &&
      hiddenBoundary((backward ? sel.focus : sel.anchor).path[0])
    ) {
      const edge = backward ? (b[0] as Text).length : 0;
      const leaf = editor.read.node(sel.anchor.path, root);
      if (
        b[1] !== edge &&
        isTextNode(leaf) &&
        sel.anchor.offset === (backward ? 0 : leaf.text.length)
      ) {
        a = [b[0], edge];
        visibleRange = { model: sel, node: b[0], offset: edge };
      }
    }
    writingSelection = true;
    try {
      if (
        writeEditableDOMSelection(editable, ...a, ...b, {
          backward,
          foreignSurfaces,
          resetRanges: force,
        })
      ) {
        anchorNode = a[0];
      }
    } finally {
      writingSelection = false;
    }
  };
  const claimCaret = () => {
    const peers = options.peerViews;
    if (!peers?.hasPeerViews(editor) || peers.holdsViewCaret(editor)) return;
    const caret = peers.resolveParkedViewCaret(editor) ?? readSelection();
    if (caret) peers.claimViewCaret(editor, caret, { origin: 'dom:selection' });
  };
  const claims = options.peerViews
    ? new options.peerViews.ViewSelectionClaims(editor, editable, () =>
        sync(undefined, true)
      )
    : null;
  const commitSelection = (next: EditorSelection | null) => {
    editor.tx((tx) => tx.setSelection(next), {
      origin: 'dom:selection',
      save: false,
    });
  };
  const importSelection = () => {
    if (writingSelection) return;
    const active = getActiveElement(doc);
    if (
      lease.active ||
      destroyed ||
      isForeign(active) ||
      // The final expanded range can arrive after Tab, before paint collapses it.
      (active &&
        active !== doc.body &&
        active !== doc.documentElement &&
        !editable.contains(active) &&
        getSelectionForEditable(editable)?.isCollapsed) ||
      projectedSelection() ||
      (editable as HTMLElement & { __edVirtualHideSuppress?: boolean })
        .__edVirtualHideSuppress
    ) {
      return;
    }
    claims?.observeSelection();
    const projected = (
      editable as HTMLElement & {
        __edShouldGuardProjectedSelection?: (sel: Selection | null) => boolean;
      }
    ).__edShouldGuardProjectedSelection;
    if (projected?.(getSelectionForEditable(editable))) return;
    const next = readSelection();
    const prev = selection();
    // A toolbar edit can split the selected leaf before focus returns. A new
    // pointer press owns the caret even if the document still has focus.
    if (
      !readOnly &&
      (active === doc.body || active === doc.documentElement) &&
      editor.lastCommit()?.docChanged &&
      !pressing &&
      !claims?.isPointerPressed() &&
      !transfer?.isPointerPressed() &&
      prev &&
      !isCollapsedSelection(prev) &&
      next &&
      isCollapsedSelection(next)
    ) {
      return;
    }
    if (
      !next &&
      readOnly &&
      prev &&
      !isCollapsedSelection(prev) &&
      !getSelectionForEditable(editable)?.rangeCount &&
      !options.peerViews?.hasPeerViews(editor)
    ) {
      commitSelection(null);
    }
    const kind = editor.read.selection()?.kind;
    // Arrow keyup can restore a native caret. Keep expanded clipboard ranges intact.
    if (kind === 'grid' && next && isCollapsedSelection(next)) sync();
    if (!next || kind === 'node' || kind === 'grid') return;
    const decision = claims?.decide(() => next);
    if (decision?.verdict === 'veto' || decision?.verdict === 'kept') return;
    if (decision?.verdict === 'claim') {
      options.peerViews?.claimViewCaret(editor, decision.selection ?? next, {
        origin: 'dom:selection',
      });
      if (decision.selection) sync(undefined, true);
      decision.commit();
      return;
    }
    if (
      prev &&
      !comparePoints(prev.anchor, next.anchor) &&
      !comparePoints(prev.focus, next.focus)
    ) {
      decision?.commit();
      return;
    }
    commitSelection(next);
    decision?.commit();
  };
  const repair = (i: number) => {
    const block = getBlock(i);
    if (block) {
      slotView.patchBlock(
        i,
        block,
        undefined,
        (n) => editor.read.key(n, root) ?? (0 as unknown as NodeKey)
      );
    }
  };
  const adjacent = (p: Point, forward: boolean) => {
    const path = [...p.path];
    while (path.length) {
      path[path.length - 1] += forward ? 1 : -1;
      const n = (path.at(-1) ?? 0) < 0 ? null : editor.read.node(path, root);
      if (n) {
        if (!forward) return findLastLeafPoint(n, path);
        return {
          offset: 0,
          path: isTextNode(n) ? path : findFirstLeafPath(n.children, path),
        };
      }
      path.pop();
    }
    return null;
  };
  const blockPath = (path: Path, tx?: Transaction) =>
    textBlockPath(
      path,
      (p) =>
        tx ? getNodeAtDoc(tx.getValue(), p, root) : editor.read.node(p, root),
      editor.kit.schema.isInline
    );
  const canJoin = (left: Path, right: Path) => {
    const { schema } = editor.kit;
    return (
      pathEquals(left.slice(0, -1), right.slice(0, -1)) &&
      [left, right].every((path) => {
        const node = editor.read.node(path, root);
        if (
          !node ||
          !isElementNode(node) ||
          schema.isVoid(node) ||
          schema.isObject(node)
        ) {
          return false;
        }
        const spec = schema.element(node.type);
        return (
          !spec?.isolating &&
          !spec?.behavior?.isolating &&
          !schema.getElementBehavior(node).readOnly &&
          node.children.every(
            (child) =>
              isTextNode(child) || isInlineTypeName(child.type, schema.isInline)
          )
        );
      })
    );
  };
  const erase = (
    tx: Transaction,
    sel: TextSelection,
    mode: 'delete' | 'replace' = 'delete'
  ): Point => {
    const [a, b] = orderedSelectionPoints(sel);
    if (!pathEquals(a.path, b.path)) {
      const handled = inputFeatures(editor).table?.deleteSelectedTableRange(
        tx,
        a,
        b,
        mode,
        {
          editor,
          root,
          findFirstLeafPath,
          findLastLeafPoint,
          comparePoints,
          isInlineTypeName,
          erase,
        }
      );
      if (handled) return handled;
    }
    const children = tx.children(root);
    const last = children.length - 1;
    if (
      (mode === 'delete' || !pathEquals(a.path, b.path)) &&
      (last > 0 ||
        !pathEquals(a.path, b.path) ||
        (children[0].type !== 'paragraph' && children[0].type !== 'p')) &&
      a.path[0] === 0 &&
      b.path[0] === last &&
      !a.offset &&
      a.path.every((i) => i === 0) &&
      !comparePoints(b, findLastLeafPoint(children[last], [last])) &&
      !editor.kit.schema.rootConstraint?.prefix.length
    ) {
      const type =
        editor.kit.schema.element('p') &&
        !editor.kit.schema.element('paragraph')
          ? 'p'
          : 'paragraph';
      const first = children[0];
      const id =
        isElementNode(first) && first.type === type ? first.id : undefined;
      tx.removeNodes([], 0, children.length, root);
      tx.insertNodes(
        [],
        0,
        [{ ...(id ? { id } : {}), type, children: [{ text: '' }] }],
        root
      );
      return { offset: 0, path: [0, 0] };
    }
    if (
      mode === 'delete' &&
      a.path[0] === b.path[0] &&
      a.path[1] !== b.path[1] &&
      !a.offset &&
      a.path.slice(1).every((i) => !i) &&
      !comparePoints(b, findLastLeafPoint(children[a.path[0]], [a.path[0]])) &&
      children.length > 1
    ) {
      tx.removeNodes([], a.path[0], 1, root);
      const idx = Math.min(a.path[0], last - 1);
      const block = tx.children(root)[idx];
      if (isElementNode(block)) {
        return { path: findFirstLeafPath(block.children, [idx]), offset: 0 };
      }
    }
    if (pathEquals(a.path, b.path)) {
      const parent = a.path.slice(0, -1);
      const leaf = getNodeAtDoc(tx.getValue(), a.path, root);
      if (!isTextNode(leaf)) return a;
      const container = getNodeAtDoc(tx.getValue(), parent, root);
      const i = a.path.at(-1) ?? 0;
      const full = !a.offset && b.offset === leaf.text.length;
      if (
        mode === 'delete' &&
        full &&
        isElementNode(container) &&
        (isTextNode(container.children[i - 1]) ||
          isTextNode(container.children[i + 1]))
      ) {
        return removeInlineAndMergeSiblings({ root }, tx, parent, i, a, true);
      }
      tx.deleteText(a.path, a.offset, b.offset - a.offset, root);
      if (
        mode === 'delete' &&
        !full &&
        isElementNode(container) &&
        editor.kit.schema.isInline(container) &&
        !isCollapsedSelection(selection() ?? range(a))
      ) {
        if (!a.offset && !i) return adjacent(a, false) ?? a;
        if (
          b.offset === leaf.text.length &&
          i === container.children.length - 1
        ) {
          return adjacent(b, true) ?? a;
        }
      }
      return a;
    }
    const start = getNodeAtDoc(tx.getValue(), a.path, root);
    if (
      b.path[0] > a.path[0] &&
      !b.offset &&
      b.path.slice(1).every((i) => !i) &&
      !a.offset &&
      a.path.slice(1).every((i) => !i) &&
      isTextNode(start) &&
      !editor.kit.schema.rootConstraint?.prefix.length
    ) {
      tx.deleteText(a.path, 0, start.text.length, root);
      if (b.path[0] > a.path[0] + 1) {
        tx.removeNodes([], a.path[0] + 1, b.path[0] - a.path[0] - 1, root);
      }
      return a;
    }
    if (!isTextNode(start)) return a;
    tx.deleteText(b.path, 0, b.offset, root);
    tx.deleteText(a.path, a.offset, start.text.length - a.offset, root);
    let common = 0;
    while (a.path[common] === b.path[common]) common += 1;
    for (let i = b.path.length - 1; i > common; i--) {
      if (b.path[i]) tx.removeNodes(b.path.slice(0, i), 0, b.path[i], root);
    }
    for (let i = a.path.length - 1; i > common; i--) {
      const parent = a.path.slice(0, i);
      const n = getNodeAtDoc(tx.getValue(), parent, root);
      const count = isElementNode(n) ? n.children.length - a.path[i] - 1 : 0;
      if (count > 0) tx.removeNodes(parent, a.path[i] + 1, count, root);
    }
    const gap = b.path[common] - a.path[common] - 1;
    if (gap > 0) {
      tx.removeNodes(a.path.slice(0, common), a.path[common] + 1, gap, root);
    }
    const left = blockPath(a.path);
    const right = blockPath(b.path);
    if (left.length === common + 1 && canJoin(left, right)) {
      tx.joinNodes(nextSiblingPath(left), root);
    }
    const siblingPath = nextSiblingPath(a.path);
    const before = getNodeAtDoc(tx.getValue(), a.path, root);
    const after = getNodeAtDoc(tx.getValue(), siblingPath, root);
    if (
      isTextNode(before) &&
      isTextNode(after) &&
      sameTextLeafMarks(before, after)
    ) {
      if (after.text) {
        tx.insertText(a.path, before.text.length, after.text, root);
      }
      tx.removeNodes(a.path.slice(0, -1), siblingPath.at(-1) ?? 0, 1, root);
    }
    return a;
  };
  const applyRules = (
    point: Point,
    trigger: 'beforeInsert' | 'insert' | 'paste' | 'break',
    text: string
  ) => {
    if (!editor.kit.inputRules.length) return false;
    const leaf = editor.read.node(point.path, root);
    if (!isTextNode(leaf)) return false;
    const source =
      trigger === 'insert' || trigger === 'break'
        ? leaf.text.slice(0, point.offset)
        : text;
    for (const rule of editor.kit.inputRules) {
      if (!rule.match || !rule.run || (rule.on ?? 'insert') !== trigger) {
        continue;
      }
      const match = source.match(rule.match);
      if (match && rule.run(editor, match, point)) return true;
    }
    return false;
  };
  let cancelReplacement: (() => void) | undefined;
  let inCommand = false;
  let compositionReplaced = false;
  const edit = (
    sel: TextSelection,
    text: string,
    origin: string,
    provisional = false
  ) => {
    if (readOnly || destroyed || isLocked(sel.anchor) || isLocked(sel.focus)) {
      return false;
    }
    const typing =
      origin === 'input:insertText' || origin === 'input:compositionEnd';
    if (
      typing &&
      isCollapsedSelection(sel) &&
      applyRules(sel.focus, 'beforeInsert', text)
    ) {
      sync();
      return true;
    }
    const controls = EDITOR_INTERNALS.get(editor);
    const marksOwner = controls?.parentEditor ?? editor;
    let marks =
      typing || text === '\n'
        ? (EDITOR_INTERNALS.get(marksOwner)?.getStoredMarks?.() ?? null)
        : null;
    const initialMarks = marks;
    const committed = editor.tx(
      (tx) => {
        if (origin === 'clipboard:paste') tx.tags.add('paste');
        if (
          inputFeatures(editor).applyModelEdit?.(
            editor,
            tx,
            sel,
            text,
            origin,
            root
          )
        ) {
          return;
        }
        let pt = isCollapsedSelection(sel)
          ? sel.anchor
          : erase(tx, sel, text ? 'replace' : 'delete');
        if (
          isCollapsedSelection(sel) &&
          typing &&
          inputFeatures(editor).insertTextExitingInlineLink?.(
            tx,
            pt,
            text,
            inputContext
          )
        ) {
          return;
        }
        if (
          typing &&
          tx.text?.insert &&
          !voidAt(pt) &&
          isCollapsedSelection(sel) &&
          !marks &&
          !comparePoints(pt, selection()?.focus ?? pt) &&
          pathEquals(pt.path, selection()?.focus.path ?? [])
        ) {
          tx.text.insert(text);
          return;
        }
        const lines =
          origin === 'input:insertLineBreak' || typing
            ? [text]
            : text.replaceAll('\r\n', '\n').split('\n');
        for (const [i, line] of lines.entries()) {
          if (i) {
            const block = blockPath(pt.path, tx);
            const leaf = getNodeAtDoc(tx.getValue(), pt.path, root);
            if (
              origin === 'input:insertParagraph' &&
              isTextNode(leaf) &&
              leaf.text[pt.offset] === '\n'
            ) {
              tx.deleteText(pt.path, pt.offset, 1, root);
            }
            if (
              tx.break?.insert &&
              (origin === 'input:insertParagraph' ||
                pt.path.length > block.length + 1 ||
                voidAt(pt))
            ) {
              tx.break.insert({ at: pt, root });
              const moved = tx.selection();
              if (moved?.kind === 'text') pt = moved.focus;
              continue;
            }
            tx.splitNode(pt.path, pt.offset, undefined, root);
            for (
              let depth = pt.path.length - 2;
              depth >= block.length;
              depth--
            ) {
              tx.splitNode(
                pt.path.slice(0, depth),
                pt.path[depth] + 1,
                undefined,
                root
              );
            }
            const path = nextSiblingPath(block);
            const next = getNodeAtDoc(tx.getValue(), path, root);
            if (!isElementNode(next)) return;
            pt = { path: findFirstLeafPath(next.children, path), offset: 0 };
          }
          if (line && marks) {
            pt = insertMarkedText(tx, pt, line, marks, root);
            marks = null;
          } else if (line) {
            tx.insertText(pt.path, pt.offset, line, root);
            pt = { path: pt.path, offset: pt.offset + line.length };
          }
        }
        tx.setSelection(range(pt));
        const active = getNodeAtDoc(tx.getValue(), pt.path, root);
        if (!text || text === '\n') {
          const previous = editor.read.node(sel.anchor.path, root);
          if (
            isTextNode(previous) &&
            !text &&
            android &&
            !pathEquals(sel.anchor.path, pt.path)
          ) {
            const { text: _, ...carry } = previous;
            tx.setStoredMarks(carry);
          } else if (
            isTextNode(active) &&
            !active.text &&
            isTextNode(previous)
          ) {
            const { text: _, ...carry } = previous;
            const patch = Object.fromEntries(
              Object.keys(carry).map((k) => [k, undefined])
            );
            if (Object.keys(patch).length) {
              tx.setLeafMarks(pt.path, patch, root);
              tx.setStoredMarks(carry);
            }
          }
        } else if (
          typing &&
          (initialMarks || !isCollapsedSelection(sel)) &&
          isTextNode(active)
        ) {
          const { text: _, ...carry } = active;
          if (
            Object.keys(carry).some(
              (key) =>
                editor.kit.schema.property?.({ key, placement: 'text' })
                  ?.lifecycle?.inclusive === false
            )
          ) {
            tx.setStoredMarks(carry);
          }
        }
        if (initialMarks && text === '\n') tx.setStoredMarks(initialMarks);
      },
      {
        origin:
          origin === 'input:compositionStart' ? 'input:compositionEnd' : origin,
        merge:
          origin === 'input:compositionEnd'
            ? compositionReplaced
            : origin === 'input:insertText' && isCollapsedSelection(sel)
              ? undefined
              : false,
        tags: ['semantic-command'],
      }
    );
    if (android && typing) keyboard?.reveal();
    if (inCommand) return true;
    if (provisional && committed) {
      // A host can revoke an untyped HTML replacement by locking the view in
      // the dispatch turn. Never roll back edits made after that paste.
      const session = editor.getSession();
      const version = editor.read.docVersion();
      const cancel = () => {
        if (
          session === editor.getSession() &&
          editor.read.docVersion() === version
        ) {
          editor.applySteps(invertSteps(committed.steps), {
            origin: 'clipboard:cancel',
            save: false,
          });
        }
      };
      cancelReplacement = cancel;
      queueMicrotask(() => {
        if (cancelReplacement === cancel) cancelReplacement = undefined;
      });
    }
    const caret = selection()?.focus;
    if (
      committed &&
      caret &&
      (typing || (!transfer && origin === 'clipboard:paste'))
    ) {
      applyRules(caret, typing ? 'insert' : 'paste', text);
    }
    sync();
    return !!committed;
  };
  const command = (
    name: string,
    input: unknown,
    origin: string,
    next: (value: unknown) => unknown
  ) => {
    const runtime = getEditorPluginRuntime(editor);
    if (!runtime?.hasCommandMiddleware(name)) return next(input);
    const committed = editor.tx(
      () => {
        inCommand = true;
        try {
          runtime.runWithCommandMiddleware(name, input, next, editor);
        } finally {
          inCommand = false;
        }
      },
      {
        origin,
        merge:
          origin === 'input:compositionEnd' ? compositionReplaced : undefined,
        tags: ['semantic-command'],
      }
    );
    const point = selection()?.focus;
    if (committed && point && name === 'insertText') {
      applyRules(point, 'insert', '');
    }
    sync();
    return !!committed;
  };
  const insert = (
    sel: TextSelection,
    text: string,
    origin = 'input:insertText'
  ) => {
    const composing = origin === 'input:compositionEnd';
    const { inputRules } = editor.kit;
    let at = sel;
    if (inputRules.length && isCollapsedSelection(sel)) {
      if (composing) {
        const point = inputFeatures(editor).compositionPoint?.(
          editor,
          sel.focus,
          text,
          root
        );
        if (point) at = range(point);
      }
      if (
        editor.kit.surfaces.editor &&
        editor.update.text?.insert &&
        inputRules.some(
          ({ target, trigger }) =>
            target === 'insertText' &&
            (composing ||
              trigger === undefined ||
              trigger instanceof RegExp ||
              (typeof trigger === 'string'
                ? trigger === text
                : trigger.includes(text)))
        )
      ) {
        const committed = editor.tx(
          (tx) => {
            if (
              composing ||
              comparePoints(sel.focus, selection()?.focus ?? sel.focus)
            ) {
              tx.setSelection(at);
            }
            editor.update.text.insert(text);
          },
          {
            origin,
            merge: composing ? compositionReplaced : undefined,
            tags: ['semantic-command'],
          }
        );
        sync();
        return !!committed;
      }
    }
    return command('insertText', { text }, origin, (value) =>
      edit(
        at,
        typeof value === 'string'
          ? value
          : ((value as { text?: string })?.text ?? text),
        origin
      )
    );
  };
  const remove = (sel: TextSelection, type: string) =>
    command(
      'delete',
      {
        at: sel,
        direction: type.endsWith('Forward') ? 'forward' : 'backward',
        unit: type.includes('Word')
          ? 'word'
          : type.includes('Line')
            ? 'line'
            : 'character',
      },
      `input:${type}`,
      () => removeDefault(sel, type)
    );
  const removeDefault = (sel: TextSelection, type: string) => {
    const forward = type.endsWith('Forward');
    const origin = `input:${type}`;
    if (!isCollapsedSelection(sel)) {
      edit(sel, '', origin);
      return;
    }
    if (type === 'deleteByCut' || type === 'deleteByDrag') return;
    let p = sel.focus;
    const at = (path: Path) => editor.read.node(path, root);
    let leaf = at(p.path);
    if (!isTextNode(leaf)) return;
    if (forward ? p.offset === leaf.text.length : !p.offset) {
      const ownerPath = p.path.slice(0, -1);
      const owner = at(ownerPath);
      if (
        !leaf.text &&
        isElementNode(owner) &&
        editor.kit.schema.isInline(owner) &&
        !voidAt(p)
      ) {
        editor.tx(
          (tx) =>
            tx.setSelection(
              range(
                removeInlineAndMergeSiblings(
                  { root },
                  tx,
                  ownerPath.slice(0, -1),
                  ownerPath.at(-1) ?? 0,
                  p,
                  true
                )
              )
            ),
          { origin }
        );
        sync();
        return;
      }
      const other = adjacent(p, forward);
      if (!other) return;
      if (p.path[0] !== other.path[0] && hiddenBoundary(other.path[0])) return;
      const parent = other.path.slice(0, -1);
      const node = at(parent);
      const { schema } = editor.kit;
      if (
        node &&
        isElementNode(node) &&
        schema.isInline(node) &&
        (schema.isVoid(node) || schema.getElementBehavior(node).readOnly)
      ) {
        editor.tx(
          (tx) => {
            const caret = removeInlineAndMergeSiblings(
              { root },
              tx,
              parent.slice(0, -1),
              parent.at(-1) ?? 0,
              p,
              true
            );
            tx.setSelection(range(caret));
          },
          { origin }
        );
        sync();
        return;
      }
      if (voidAt(other) && other.path.length === 2) {
        editor.tx(
          (tx) => {
            if (isTextNode(leaf) && !leaf.text && p.path.length === 2) {
              tx.removeNodes([], p.path[0], 1, root);
              tx.setSelection(
                range({
                  path: [Math.min(p.path[0], other.path[0]), 0],
                  offset: 0,
                })
              );
            } else {
              tx.setSelection(
                isObjectBlock(editor, node)
                  ? objectSelection(parent)
                  : range(other)
              );
            }
          },
          { origin }
        );
        sync();
        return;
      }
      if (!pathEquals(blockPath(other.path), blockPath(p.path))) {
        const left = forward ? p : other;
        const right = forward ? other : p;
        const rightPath = blockPath(right.path);
        const leftPath = blockPath(left.path);
        const rightLeaf = at(right.path);
        if (
          forward &&
          isTextNode(rightLeaf) &&
          !right.offset &&
          rightLeaf.text.includes('\n') &&
          canJoin(leftPath, rightPath)
        ) {
          const n = rightLeaf.text.indexOf('\n');
          editor.tx(
            (tx) => {
              if (n) {
                tx.insertText(
                  left.path,
                  left.offset,
                  rightLeaf.text.slice(0, n),
                  root
                );
              }
              tx.deleteText(right.path, 0, n + 1, root);
              tx.setSelection(range(left));
            },
            { origin }
          );
          sync();
          return;
        }
        if (!canJoin(leftPath, rightPath)) {
          if (
            leftPath.length <= 1 ||
            rightPath.length !== 1 ||
            leftPath[0] + 1 !== rightPath[0]
          ) {
            return;
          }
          const tail = at(leftPath);
          const after = at(rightPath);
          if (
            isElementNode(tail) &&
            schema.element(tail.type)?.structure?.role === 'cell'
          ) {
            editor.tx(
              (tx) => {
                if (
                  !forward &&
                  isElementNode(after) &&
                  after.children.length === 1 &&
                  isTextNode(leaf) &&
                  !leaf.text
                ) {
                  tx.removeNodes([], rightPath[0], 1, root);
                }
                tx.setSelection(range(left));
              },
              { origin }
            );
            sync(undefined, true);
            return;
          }
          if (
            !isElementNode(tail) ||
            !isElementNode(after) ||
            !canJoin(leftPath, leftPath) ||
            !canJoin(rightPath, rightPath)
          ) {
            return;
          }
          editor.tx(
            (tx) => {
              tx.removeNodes([], rightPath[0], 1, root);
              tx.insertNodes(
                leftPath,
                tail.children.length,
                after.children,
                root
              );
              tx.setSelection(range(left));
            },
            { origin }
          );
          sync();
          return;
        }
        editor.tx(
          (tx) => {
            tx.joinNodes(rightPath, root);
            tx.setSelection(range(left));
          },
          { origin }
        );
        sync();
        return;
      }
      p = other;
      leaf = at(p.path);
      if (!isTextNode(leaf)) return;
    }
    let offset =
      p.offset +
      (forward ? 1 : -1) * codePointStep(leaf.text, p.offset, forward);
    if (type.startsWith('deleteWord')) {
      offset = wordDeleteOffset(leaf.text, p.offset, forward);
    } else if (type.includes('Line')) {
      const end = leaf.text.indexOf('\n', p.offset);
      const edge = forward
        ? end === -1
          ? leaf.text.length
          : end
        : leaf.text.lastIndexOf('\n', p.offset - 1) + 1;
      if (edge !== p.offset) offset = edge;
    }
    edit(range(p, { path: p.path, offset }), '', origin);
  };
  const android = /Android/i.test(doc.defaultView?.navigator.userAgent ?? '');
  let unidentified = false;
  let ctrl = false;
  let pendingDelete: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const clearKey = () => {
    clearTimeout(timer);
    unidentified = false;
    pendingDelete = undefined;
  };
  const reset = () => {
    clearKey();
    slotView.unpinBlock?.(lease.blockIndex, 'composition');
    lease.active = false;
    lease.bufferedData = '';
    lease.startPoint = null;
    nativeInsert = null;
    nativeDelete = undefined;
    dragSource = undefined;
  };
  let pendingComposition: TextSelection | null = null;
  let terminalText: string | null = null;
  const startComposition = (event: Event) => {
    if (readOnly || lease.active || editor.read.selection()?.kind === 'node') {
      return;
    }
    const current = selection();
    pendingComposition =
      current && !isCollapsedSelection(current) ? current : null;
    compositionReplaced =
      !!pendingComposition &&
      event.isTrusted &&
      !pathEquals(
        pendingComposition.anchor.path,
        pendingComposition.focus.path
      ) &&
      edit(pendingComposition, '', 'input:compositionStart');
    if (compositionReplaced) pendingComposition = null;
    const block = getBlock(0);
    const p =
      (selection() ?? readSelection())?.focus ??
      (block && isElementNode(block)
        ? { path: findFirstLeafPath(block.children, [0]), offset: 0 }
        : null);
    if (!p) return;
    keyboard?.reveal();
    beginComposition(lease, p);
    slotView.pinBlock?.(lease.blockIndex, 'composition');
  };
  // A remote selection is not the local IME insertion point.
  const untrack = editor.subscribe((commit) => {
    if (!lease.active || !lease.startPoint) return;
    for (const step of commit.steps) {
      if (!lease.startPoint) break;
      lease.startPoint = mapPoint(lease.startPoint, step, root);
      if (pendingComposition) {
        const a = mapPoint(pendingComposition.anchor, step, root);
        pendingComposition =
          a && lease.startPoint ? range(a, lease.startPoint) : null;
      }
    }
  });
  const finish = (event: Event) => {
    if (!lease.active) {
      if (editor.read.selection()?.kind === 'node') {
        const dom = getSelectionForEditable(editable);
        const point = readSelection()?.anchor;
        if (point) repair(point.path[0]);
        if (dom?.anchorNode && inEditable(dom.anchorNode)) {
          clearDOMSelection(dom);
        }
      }
      return;
    }
    const data = (event as CompositionEvent).data ?? lease.bufferedData;
    const sel =
      pendingComposition ??
      (lease.startPoint ? range(lease.startPoint) : selection());
    pendingComposition = null;
    terminalText = data;
    const i = lease.blockIndex;
    reset();
    if (data && sel) insert(sel, data, 'input:compositionEnd');
    repair(i);
    sync(undefined, true);
  };
  const before = (raw: Event) => {
    const event = raw as InputEvent;
    if (event.defaultPrevented || isForeign(event.target)) {
      return;
    }
    if (event.inputType === 'insertFromPaste' && transfer) {
      // native-override: commit the captured transfer instead of browser insertion.
      event.preventDefault();
      if (event.isTrusted) transfer.onBeforePaste?.();
      return;
    }
    if (!lease.active && editor.read.selection()?.kind !== 'node') claimCaret();
    const current = editor.read.selection();
    if (
      readOnly ||
      (current?.kind === 'node' && event.inputType.includes('Composition')) ||
      (current?.kind === 'text' &&
        (isLocked(current.anchor) || isLocked(current.focus)))
    ) {
      // native-override: protect read-only content against native mutations
      event.preventDefault();
      return;
    }
    if (
      event.inputType === 'historyUndo' ||
      event.inputType === 'historyRedo'
    ) {
      // native-override: keep the browser's undo stack separate from editor history.
      event.preventDefault();
      replayHistory(editor, event.inputType === 'historyRedo');
      sync();
      return;
    }
    const terminal = terminalText;
    terminalText = null;
    if (
      !lease.active &&
      (event.inputType === 'insertFromComposition' ||
        (!event.inputType && terminal && event.data === terminal))
    ) {
      // native-override: compositionend already committed this text.
      event.preventDefault();
      return;
    }
    if (
      !lease.active &&
      !slotView.isVirtualized &&
      editable.isConnected &&
      (anchorNode || getActiveElement(doc) === editable) &&
      current?.kind === 'text' &&
      !voidAt(current.focus) &&
      !getSelectionForEditable(editable)?.rangeCount
    ) {
      return;
    }

    if (
      !lease.active &&
      getActiveElement(doc) === editable &&
      !EDITOR_INTERNALS.get(editor)?.getStoredMarks?.() &&
      !inputFeatures(editor).requireModelInput?.(editor) &&
      ((root && !current) ||
        (current?.kind === 'text' && !voidAt(current.focus)))
    ) {
      importSelection();
    }
    const sel = selection() ?? readSelection();
    if (
      handleBeforeInputIme(event, lease, {
        editable,
        editor,
        fromDOMPoint: toPoint,
        getActiveTextPoint: () => sel?.focus ?? null,
        resyncBlock: repair,
        root,
        slotView,
        syncSelectionToDOM: sync,
      })
    ) {
      return;
    }
    if (lease.active) {
      if (event.inputType === 'insertFromComposition' && event.data != null) {
        lease.bufferedData = event.data;
      }
      return;
    }
    const type = event.inputType;
    if (!sel || (current && current.kind !== 'text')) {
      const apply = inputFeatures(editor).applyModelEdit;
      if (
        (apply || current?.kind === 'node') &&
        (type.startsWith('delete') || type.startsWith('insert'))
      ) {
        // native-override: the model owns replacements of node and grid selections.
        event.preventDefault();
        const origin = `input:${type}`;
        editor.tx(
          (tx) => {
            const text = event.data ?? '';
            if (apply?.(editor, tx, current, text, origin, root)) return;
            if (
              text &&
              current?.kind === 'node' &&
              !isSetRoot() &&
              !event.isComposing &&
              (type === 'insertText' || type === 'insertReplacementText')
            ) {
              const paragraph = editor.kit.schema.element('p')
                ? 'p'
                : 'paragraph';
              tx.slice?.replace(
                {
                  content: [{ type: paragraph, children: [{ text }] }],
                  openStart: 0,
                  openEnd: 0,
                },
                { root }
              );
            }
          },
          { origin }
        );
      }
      return;
    }
    // Android may apply an uncancelable insertion before reporting its final data.
    if (type === 'insertText' && !event.cancelable) {
      nativeInsert = sel;
      return;
    }
    if (type.startsWith('delete')) {
      // native-override: apply range deletion once through the editor transaction
      event.preventDefault();
      if (
        isCollapsedSelection(sel) &&
        (type.startsWith('deleteContent') ||
          type.startsWith('deleteWord') ||
          type.includes('Line'))
      ) {
        const tr = unidentified ? null : targetRange(event);
        const from = tr && toPoint(tr.startContainer, tr.startOffset);
        const to = tr && toPoint(tr.endContainer, tr.endOffset);
        if (
          from &&
          to &&
          !isLocked(from) &&
          !isLocked(to) &&
          !(pathEquals(from.path, to.path) && from.offset === to.offset) &&
          !(
            from.path.length !== to.path.length &&
            type.startsWith('deleteContent')
          ) &&
          (pathEquals(blockPath(from.path), blockPath(to.path)) ||
            (android &&
              !comparePoints(from, sel.anchor) &&
              !editor.lastCommit()?.docChanged))
        ) {
          const target = deletionTarget(range(from, to), type, (path) =>
            editor.read.node(path, root)
          );
          if (target) {
            if (event.cancelable) remove(target, type);
            else nativeDelete = () => remove(target, type);
            return;
          }
        }
      }
      if (
        unidentified &&
        (type === 'deleteContentBackward' || type === 'deleteWordBackward')
      ) {
        // Gboard issues a provisional deletion before Ctrl+Z resolves on keyup.
        clearKey();
        pendingDelete = () => {
          clearKey();
          if (!destroyed && !readOnly && selection() === sel) remove(sel, type);
        };
        timer = setTimeout(pendingDelete, 80);
      } else remove(sel, type);
    } else if (type.startsWith('insert')) {
      // native-override: keep text insertion and block splitting in the same editor transaction
      event.preventDefault();
      if (type === 'insertParagraph' || type === 'insertLineBreak') {
        if (
          type === 'insertParagraph' &&
          applyRules(sel.focus, 'break', '\n')
        ) {
          return;
        }
        command(
          type === 'insertParagraph' ? 'insertBreak' : 'insertSoftBreak',
          {},
          `input:${type}`,
          () => edit(sel, '\n', `input:${type}`)
        );
      } else if (type === 'insertTranspose' && isCollapsedSelection(sel)) {
        const { offset, path } = sel.focus;
        const leaf = editor.read.node(path, root);
        if (!isTextNode(leaf) || offset < 1 || leaf.text.length < 2) return;
        const end = Math.min(
          offset + codePointStep(leaf.text, offset, true),
          leaf.text.length
        );
        const mid = end - codePointStep(leaf.text, end, false);
        const start = mid - codePointStep(leaf.text, mid, false);
        edit(
          range({ path, offset: start }, { path, offset: end }),
          leaf.text.slice(mid, end) + leaf.text.slice(start, mid),
          'input:insertTranspose'
        );
      } else if (event.data) {
        const text = event.data;
        const target = targetRange(event);
        const from =
          target && toPoint(target.startContainer, target.startOffset);
        const to = target && toPoint(target.endContainer, target.endOffset);
        const replace =
          from &&
          to &&
          (pathEquals(blockPath(from.path), blockPath(to.path)) ||
            (android && !editor.lastCommit()?.docChanged)) &&
          isCollapsedSelection(sel) &&
          (comparePoints(from, to) ||
            (pathEquals(from.path, sel.focus.path) && !event.isTrusted))
            ? range(from, to)
            : sel;
        insert(replace, text);
      }
    }
  };
  const inputContext = {
    editor,
    editable,
    doc,
    root,
    slotView,
    foreignSurfaces,
    inEditable,
    getBlock,
    findEnclosingBlockEl,
    isInsideNestedEditorRoot,
    toDOMPoint,
    isCollapsedSelection,
    getDomSel: () => getSelectionForEditable(editable),
    readDOMSelectionRange,
    fromDOMPoint,
    isForeign,
    isSetRoot,
    withRoot: (point: Point) => (root ? { ...point, root } : point),
    getActiveSelection: () => selection() ?? readSelection(),
    getSelectionHintIdx: () => inputContext.getActiveSelection()?.focus.path[0],
    isReadOnly: () => readOnly,
    isSchemaInline: (type: string) => editor.kit.schema.isInline(type),
    readNode: (path: Path) => editor.read.node(path, root),
    commitCollapsedSelection: (tx: Transaction, point: Point) =>
      tx.setSelection(range(point)),
    syncSelectionToDOM: sync,
    getUploadSubmitFn: () =>
      inputFeatures(editor).getUploadSubmitFn?.(editor) ?? null,
  };
  const voidAt = (p: Point) => {
    const node = editor.read.node(p.path.slice(0, -1), root);
    return node && isElementNode(node) && editor.kit.schema.isVoid(node);
  };
  const objectSelection = (path: Path) => ({
    kind: 'node' as const,
    mode: 'object' as const,
    anchorPath: path,
    focusPath: path,
    paths: [path],
    root,
  });
  const keydown = (raw: Event) => {
    const event = raw as KeyboardEvent;
    const foreign = isForeign(event.target);
    if (!foreign) {
      if (!lease.active && !event.defaultPrevented) claimCaret();
      if (
        runEditableKeyDownHandler(
          editable,
          event,
          editor,
          readOnly,
          lease.active
        )
      ) {
        return;
      }
      if (/^(Arrow|Home|End)/.test(event.key)) claims?.openKeyGesture();
      if (android && event.key === 'Control') ctrl = true;
      unidentified =
        android && (event.ctrlKey || ctrl) && event.key === 'Unidentified';
    }
    const redo = historyKey(event);
    if (
      !readOnly &&
      redo !== undefined &&
      (!foreign || (!event.defaultPrevented && !lease.active)) &&
      (android || replayHistory(editor, redo))
    ) {
      // native-override: Android completes the command on keyup.
      event.preventDefault();
      if (!android) sync();
      return;
    }
    if (foreign) return;
    const lineKey =
      event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      !android &&
      ['a', 'e'].includes(event.key?.toLowerCase()) &&
      usesAppleDOMHotkeys(doc);
    if (
      !lineKey &&
      (event.ctrlKey || event.metaKey) &&
      !event.altKey &&
      event.key?.toLowerCase() === 'a'
    ) {
      const blocks = editor.read.children(root);
      const idx = isSetRoot()
        ? inputContext.getActiveSelection()?.focus.path[0]
        : undefined;
      const last = idx === undefined ? blocks.at(-1) : blocks[idx];
      if (!last) return;
      // native-override: select only the active root, including unmounted blocks.
      event.preventDefault();
      editor.tx(
        (tx) =>
          tx.setSelection(
            range(
              {
                path:
                  idx === undefined
                    ? findFirstLeafPath(blocks)
                    : findFirstLeafPath(last.children, [idx]),
                offset: 0,
              },
              findLastLeafPoint(last, [idx ?? blocks.length - 1])
            )
          ),
        { origin: 'input:selectAll', save: false }
      );
      sync(undefined, true);
      return;
    }
    const current = editor.read.selection();
    const sel =
      event.isTrusted &&
      current?.kind === 'text' &&
      (event.key === 'ArrowRight' || event.key === 'ArrowLeft') &&
      !projectedSelection()
        ? (readSelection() ?? selection())
        : inputContext.getActiveSelection();
    const back = event.key === 'Backspace';
    if (
      (back || event.key === 'Delete') &&
      sel &&
      (isLocked(sel.focus) || isLocked(sel.anchor))
    ) {
      // native-override: a line command must not extend a protected caret.
      event.preventDefault();
      return;
    }
    if (
      !readOnly &&
      (back || event.key === 'Delete') &&
      (current?.kind === 'node' ||
        (sel && isCollapsedSelection(sel) && voidAt(sel.focus)))
    ) {
      // native-override: non-editable selections do not receive beforeinput.
      event.preventDefault();
      const origin = back
        ? 'input:deleteContentBackward'
        : 'input:deleteContentForward';
      editor.tx(
        (tx) => {
          if (
            inputFeatures(editor).applyModelEdit?.(
              editor,
              tx,
              current,
              '',
              origin,
              root
            )
          ) {
            return;
          }
          if (current?.kind === 'node') {
            tx.nodes?.remove({ at: current });
            return;
          }
          if (!sel) return;
          const path = sel.focus.path.slice(0, -1);
          if (path.length > 1) {
            const pt = removeInlineAndMergeSiblings(
              { root },
              tx,
              path.slice(0, -1),
              path.at(-1) ?? 0,
              sel.focus,
              true
            );
            tx.setSelection(range(pt));
          } else {
            const pt = adjacent(sel.focus, !back) ?? adjacent(sel.focus, back);
            tx.removeNodes([], path[0], 1, root);
            if (pt) {
              tx.setSelection(
                range({
                  ...pt,
                  path: [
                    pt.path[0] - Number(pt.path[0] > path[0]),
                    ...pt.path.slice(1),
                  ],
                })
              );
            }
          }
        },
        { origin }
      );
      sync();
      return;
    }
    if (!sel) return;
    if (
      !readOnly &&
      event.key === 'Enter' &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      sel.focus.path.length === 2 &&
      voidAt(sel.focus)
    ) {
      // native-override: a hidden void caret cannot start a native paragraph.
      event.preventDefault();
      editor.tx(
        (tx) => {
          const i = sel.focus.path[0] + 1;
          tx.insertNodes(
            [],
            i,
            [
              {
                type: editor.kit.schema.element('p') ? 'p' : 'paragraph',
                children: [{ text: '' }],
              },
            ],
            root
          );
          tx.setSelection(range({ path: [i, 0], offset: 0 }));
        },
        { origin: 'input:insertParagraph' }
      );
      sync(undefined, true);
      return;
    }
    if (
      !readOnly &&
      event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      event.key === 'o'
    ) {
      // native-override: open a line without advancing the original caret.
      event.preventDefault();
      editor.tx(
        (tx) => {
          edit(sel, '\n', 'input:insertParagraph');
          tx.setSelection(sel);
        },
        { origin: 'input:insertParagraph' }
      );
      return;
    }
    if (inputFeatures(editor).table?.handleTableKeyDown(inputContext, event)) {
      return;
    }
    if (
      /^(Arrow|Home|End)/.test(event.key) &&
      !isSetRoot() &&
      (event.shiftKey || isCollapsedSelection(sel))
    ) {
      const next = navigationPoint(editor, event, sel.focus, adjacent, root);
      if (next) {
        // native-override: do not leave the caret in a void's hidden text node.
        event.preventDefault();
        if (
          event.shiftKey &&
          isCollapsedSelection(sel) &&
          doc.defaultView &&
          !editable.dispatchEvent(
            new doc.defaultView.Event('selectstart', {
              bubbles: true,
              cancelable: true,
            })
          )
        ) {
          return;
        }
        commitSelection(range(event.shiftKey ? sel.anchor : next, next));
        sync(undefined, true);
        return;
      }
    }
    if (
      event.metaKey &&
      !readOnly &&
      (event.key === 'Delete' || event.key === 'Backspace')
    ) {
      // native-override: some WebKit and Chromium builds omit beforeinput on Command+Delete.
      event.preventDefault();
      const dom = inputContext.getDomSel();
      if (dom && isCollapsedSelection(sel)) {
        modifyDOMSelection(
          dom,
          'extend',
          event.key === 'Delete' ? 'forward' : 'backward',
          'lineboundary'
        );
      }
      remove(
        readSelection() ?? sel,
        event.key === 'Delete'
          ? 'deleteSoftLineForward'
          : 'deleteSoftLineBackward'
      );
      return;
    }
    if (lineKey || event.key === 'Home' || event.key === 'End') {
      // native-override: keep logical line boundaries independent of soft wrapping.
      event.preventDefault();
      const end = event.key === 'End' || event.key.toLowerCase() === 'e';
      const edge = lineEdge(
        editor,
        inputContext.getDomSel(),
        sel.focus,
        slotView.getBlockElement(sel.focus.path[0]),
        event.shiftKey,
        end,
        adjacent,
        blockPath,
        root
      );
      if (!edge) {
        importSelection();
        return;
      }
      commitSelection(range(event.shiftKey ? sel.anchor : edge, edge));
      sync(undefined, true);
    } else if (
      !event.isTrusted &&
      !event.altKey &&
      !event.metaKey &&
      !event.ctrlKey &&
      !readOnly &&
      !voidAt(sel.focus) &&
      ['Enter', 'Delete', 'Backspace'].includes(event.key)
    ) {
      // native-override: synthetic keys have no browser beforeinput event
      event.preventDefault();
      if (event.key === 'Enter') {
        edit(
          sel,
          '\n',
          event.shiftKey ? 'input:insertLineBreak' : 'input:insertParagraph'
        );
      } else {
        remove(
          sel,
          event.key === 'Delete'
            ? 'deleteContentForward'
            : 'deleteContentBackward'
        );
      }
    }
  };
  const paste = (event: Event) => {
    if (event.defaultPrevented || isForeign(event.target)) {
      return;
    }
    const data = (event as ClipboardEvent).clipboardData;
    if (!data) return;
    // native-override: paste the captured clipboard selection through the editor
    event.preventDefault();
    if (readOnly) return;
    const clipboard = editor.api.dom?.clipboard;
    const sel = inputContext.getActiveSelection();
    const text = data.getData('text/plain');
    const { files } = data;
    const upload =
      files?.length && inputFeatures(editor).getUploadSubmitFn?.(editor);
    const inserted = upload
      ? upload(files, { replaceEmpty: true })
      : clipboard?.insertData
        ? clipboard.insertData(data)
        : !!(
            text &&
            sel &&
            edit(
              sel,
              text,
              'clipboard:paste',
              !isCollapsedSelection(sel) &&
                !data.types &&
                !!data.getData('text/html')
            )
          );
    onPasteResult?.({ inserted, diagnostics: [] });
    sync();
  };
  const copy = (event: Event) => {
    const data = (event as ClipboardEvent).clipboardData;
    const current = editor.read.selection();
    const sel = inputContext.getActiveSelection();
    const nodeSel = current?.kind === 'node' && current.paths.length > 0;
    if (
      !data ||
      event.defaultPrevented ||
      isForeign(event.target) ||
      (!nodeSel && (!sel || isCollapsedSelection(sel)))
    ) {
      return;
    }
    // native-override: write the selected model range into the clipboard
    event.preventDefault();
    const clipboard = editor.api.dom?.clipboard;
    if (clipboard?.writeSelection) {
      clipboard.writeSelection(data);
    } else if (sel) {
      const [a, b] = orderedSelectionPoints(sel);
      const parts: string[] = [];
      const visit = (node: Descendant, path: Path) => {
        if (isTextNode(node)) {
          if (
            comparePoints({ path, offset: node.text.length }, a) >= 0 &&
            comparePoints({ path, offset: 0 }, b) <= 0
          ) {
            parts.push(
              node.text.slice(
                pathEquals(path, a.path) ? a.offset : 0,
                pathEquals(path, b.path) ? b.offset : undefined
              )
            );
          }
        } else node.children.forEach((ch, i) => visit(ch, [...path, i]));
      };
      for (let i = a.path[0]; i <= b.path[0]; i++) {
        if (i > a.path[0]) parts.push('\n');
        const block = getBlock(i);
        if (block) visit(block, [i]);
      }
      data.setData('text/plain', parts.join(''));
    }
    if (event.type === 'cut' && !readOnly) {
      if (nodeSel) {
        editor.tx((tx) => tx.nodes?.remove({ at: current }), {
          origin: 'clipboard:cut',
        });
        sync();
      } else if (sel) edit(sel, '', 'clipboard:cut');
    }
  };
  const index = (ev: Event) =>
    ev.target instanceof Node
      ? findEnclosingBlockEl(editable, ev.target)?.__edBlockIdx
      : undefined;
  const handlers: Record<string, EventListener> = {
    mousedown: (ev) => {
      if (!ev.defaultPrevented && !lease.active) {
        if (!inputFeatures(editor).mountPointer) claims?.onMouseDown();
        inputFeatures(editor).handleCodeBlockPointerDown?.(
          inputContext,
          ev,
          ev as MouseEvent
        );
      }
    },
    pointerdown: (ev: Event) => {
      const foreign = isForeign(ev.target);
      pressing =
        !foreign &&
        !ev.defaultPrevented &&
        (ev as PointerEvent).pointerType === 'mouse';
      if (foreign || inputFeatures(editor).mountPointer || isSetRoot()) return;
      claims?.onPointerDown();
      const i = index(ev);
      if (i == null || (ev as MouseEvent).button !== 0 || ev.defaultPrevented) {
        return;
      }
      if ((ev.target as Element).closest?.('[data-widget-content]')) return;
      const node = getBlock(i);
      if (!node || !isElementNode(node)) return;
      const path = [i];
      if (!isObjectBlock(editor, node)) {
        if (!editor.kit.schema.isVoid(node)) return;
        if (!readOnly) {
          // native-override: the model owns the hidden caret of an atomic block.
          ev.preventDefault();
          editable.focus({ preventScroll: true });
        }
        commitSelection(
          range({ path: findFirstLeafPath(node.children, path), offset: 0 })
        );
        if (!readOnly) sync(undefined, true);
        return;
      }
      commitSelection(objectSelection(path));
    },
    beforeinput: before,
    input: (ev) => {
      if (isForeign(ev.target)) return;
      if (lease.active) {
        const dom = getSelectionForEditable(editable);
        const tn = dom?.anchorNode;
        if (
          tn?.nodeType === 3 &&
          dom?.isCollapsed &&
          lease.bufferedData &&
          inEditable(tn)
        ) {
          const value = tn.nodeValue ?? '';
          const i =
            (lease.startPoint?.offset ?? 0) +
            Number(value.startsWith('\uFEFF'));
          const end = i + lease.bufferedData.length;
          if (
            dom.anchorOffset !== end &&
            value.startsWith(lease.bufferedData, i)
          ) {
            writeDOMSelectionPoints(dom, tn, end, tn, end, {
              collapseWhenEqual: true,
            });
          }
        }
        return;
      }
      if (nativeDelete) {
        const apply = nativeDelete;
        nativeDelete = undefined;
        apply();
        return;
      }
      const pending = nativeInsert;
      nativeInsert = null;
      if (!pending) {
        const input = ev as InputEvent;
        const sel = selection();
        if (
          sel &&
          !input.isComposing &&
          input.inputType === 'insertText' &&
          input.data
        ) {
          const dom = getSelectionForEditable(editable);
          const leaf = editor.read.node(sel.focus.path, root);
          const value = dom?.focusNode?.nodeValue;
          const i = (dom?.focusOffset ?? 0) - input.data.length;
          if (
            input.isTrusted ||
            (isTextNode(leaf) &&
              i >= 0 &&
              value === leaf.text.slice(0, i) + input.data + leaf.text.slice(i))
          ) {
            const applied = edit(
              input.isTrusted ? sel : range({ ...sel.focus, offset: i }),
              input.data,
              'input:insertText'
            );
            if (!applied || !input.isTrusted) {
              repair(sel.focus.path[0]);
              sync();
            }
          }
        }
        return;
      }
      committingNativeInsert = true;
      try {
        const { data } = ev as InputEvent;
        if (
          !data ||
          !insert(pending, data) ||
          inputFeatures(editor).requireModelInput?.(editor)
        ) {
          repair(pending.focus.path[0]);
        }
      } finally {
        committingNativeInsert = false;
      }
    },
    click: (ev) => {
      if (isForeign(ev.target)) return;
      // Model-driven edits can arrive before selectionchange publishes this click.
      if (
        ev.isTrusted &&
        !ev.defaultPrevented &&
        inputFeatures(editor).requireModelInput?.(editor)
      ) {
        importSelection();
      }
      if (
        editor.read.selection()?.kind === 'node' &&
        !ev.defaultPrevented &&
        !(ev.target as Element).closest?.(
          'button,[contenteditable="false"],[data-editor-void]'
        )
      ) {
        const next = readSelection();
        if (next && !voidAt(next.focus)) {
          commitSelection(next);
        }
      }
      if (!onSemanticClick) return;
      for (
        let el = ev.target as HTMLElement | null;
        el && el !== editable;
        el = el.parentElement
      ) {
        for (const attrName of [
          'data-comment-id',
          'data-suggestion-id',
          'data-semantic-link',
        ]) {
          const attrValue = el.getAttribute?.(attrName);
          if (attrValue != null) {
            onSemanticClick({
              attrName,
              attrValue,
              element: el,
              event: ev as MouseEvent,
            });
            return;
          }
        }
      }
    },
    compositionstart: startComposition,
    compositionend: finish,
    compositionupdate: (ev) => {
      lease.bufferedData = (ev as CompositionEvent).data;
    },
    keydown,
    keyup: (ev) => {
      if (editor.read.selection()?.kind === 'grid') sync();
      else if (
        (ev as KeyboardEvent).shiftKey &&
        (ev as KeyboardEvent).key.startsWith('Arrow')
      ) {
        // Native range extension can finish before the next selectionchange.
        importSelection();
      }
      const redo =
        android && !lease.active && !readOnly
          ? historyKey(ev as KeyboardEvent, ctrl || !!pendingDelete)
          : undefined;
      if ((ev as KeyboardEvent).key === 'Control') ctrl = false;
      if (redo !== undefined) {
        clearKey();
        if (replayHistory(editor, redo)) sync();
      } else if (pendingDelete && (ev as KeyboardEvent).key === 'Backspace') {
        pendingDelete();
      }
    },
    focus: () => {
      if (pressing || claims?.isPointerPressed()) return;
      const shown = readSelection();
      if (shown && !isCollapsedSelection(shown)) importSelection();
      else {
        const parked = options.peerViews?.resolveParkedViewCaret(editor);
        sync(undefined, true, parked?.kind === 'text' ? parked : null);
      }
    },
    paste,
    copy,
    cut: copy,
    dragstart: (ev) => {
      if (options.dragRuntime || editor.kit.slots.has('dragRuntime')) {
        options.dragSession?.handleDragStart(ev as DragEvent);
      } else if (!readOnly) dragSource = index(ev);
    },
    dragover: (ev) => {
      if (
        dragSource !== undefined ||
        (!readOnly &&
          !isForeign(ev.target) &&
          (ev as DragEvent).dataTransfer?.types.includes('Files') &&
          inputContext.getUploadSubmitFn())
      ) {
        // native-override: allow local moves and files the upload plugin can receive
        ev.preventDefault();
      }
    },
    dragend: () => {
      dragSource = undefined;
    },
    drop: (ev) => {
      const from = dragSource;
      dragSource = undefined;
      if (readOnly || ev.defaultPrevented || isForeign(ev.target)) {
        return;
      }
      const drag = ev as DragEvent;
      const files = drag.dataTransfer?.files;
      if (
        files?.length &&
        inputFeatures(editor).handleDroppedFilesUpload?.(
          inputContext,
          ev,
          drag,
          drag,
          files
        )
      ) {
        return;
      }
      const to = index(ev);
      if (from === undefined || to === undefined || from === to) {
        return;
      }
      // native-override: commit a single model move for the dragged block
      ev.preventDefault();
      editor.tx((tx) => tx.moveNode([from], [from < to ? to - 1 : to], root), {
        origin: 'input:drop',
      });
    },
  };
  let transfer: Transfer | undefined;
  const stages = bindEditorStages(
    editor,
    editable,
    () => {
      transfer?.destroy();
      transfer = inputFeatures(editor).mountClipboard?.({
        ...inputContext,
        options,
        edit,
        blockPath,
        getOnPasteResult: () => onPasteResult,
        getNodeSelectionFocus: () => nodeSelectionFocus,
        isDestroyed: () => destroyed,
        compLease: lease,
        deleteSelectionInTx: erase,
        runInputRules: (point, trigger = 'insert', text = '') =>
          applyRules(point, trigger, text),
        getSelectionClaims: () => claims,
        onSelectionChange: importSelection,
        setCachedDomSel: (node) => {
          anchorNode = node;
        },
        range,
      });
      const native: Listener[] = [
        ...Object.entries(handlers).map(
          ([event, handler]) => [editable, event, handler] as const
        ),
        [
          doc.defaultView ?? doc,
          'pointerup',
          (ev) => {
            pressing = false;
            if (
              ev.isTrusted &&
              !ev.defaultPrevented &&
              ev.target instanceof Node &&
              inEditable(ev.target) &&
              !inputFeatures(editor).mountPointer
            ) {
              importSelection();
            }
          },
          true,
        ],
        [
          doc,
          'pointercancel',
          () => {
            pressing = false;
          },
          true,
        ],
        [doc, 'selectionchange', importSelection],
        [
          doc,
          'keydown',

          (ev) => {
            if (
              readOnly &&
              (ev.target === doc.body ||
                ev.target === doc ||
                ev.target === doc.documentElement) &&
              readSelection()
            ) {
              keydown(ev);
            }
          },
        ],
      ];
      if (!transfer) return native;
      const { listeners } = transfer;
      return [
        ...listeners,
        ...native.filter(
          ([target, event]) =>
            !listeners.some(
              ([t, e, , capture]) => !capture && t === target && e === event
            )
        ),
      ];
    },
    foreignSurfaces,
    options.stages
  );
  return {
    getCachedSelectionAnchor: () => anchorNode,
    ensurePeerTracking: () => claims?.ensureAttached(),
    captureUnclaimedPress: () =>
      claims?.captureUnclaimedPress(readSelection) ?? false,
    onOwnCaretPreserved: () => claims?.onOwnCaretPreserved(),
    invalidatePendingNativeInsert: () => {
      nativeInsert = null;
      nativeDelete = undefined;
    },
    isCommittingNativeInsert: () => committingNativeInsert,
    isPointerPressed: () =>
      !!(claims?.isPointerPressed() || transfer?.isPointerPressed()),
    updateHandlers(patch) {
      if ('nodeSelectionFocus' in patch) {
        ({ nodeSelectionFocus } = patch);
      }
      if ('onPasteResult' in patch) ({ onPasteResult } = patch);
      if ('onSemanticClick' in patch) ({ onSemanticClick } = patch);
      if ('stages' in patch) stages.update(patch.stages);
    },
    onSessionSwapped() {
      reset();
      transfer?.onSessionSwapped();
    },
    syncSelectionToDOM: sync,
    destroy() {
      destroyed = true;
      keyboard?.destroy();
      stages.destroy();
      untrack();
      transfer?.destroy();
      claims?.destroy();
      reset();
      forgetDOMSelectionRecordWithin(getTreeForEditable(editable), editable);
    },
    isComposing: () => lease.active,
    markDeferredCompositionBlock(i) {
      if (lease.active && lease.blockIndex === i) lease.deferredResync = true;
    },
    updateReadOnly(next) {
      readOnly = next;
      if (next) {
        cancelReplacement?.();
        cancelReplacement = undefined;
        reset();
      }
    },
  };
}
