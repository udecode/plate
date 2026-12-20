import {
  type Descendant,
  type NodeKey,
  type Editor,
  type Point,
  type TextSelection,
  type Transaction,
  type Path,
  getNodeAtDoc,
  isTextNode,
  isElementNode,
  pathEquals,
} from '../core';
import { getEditorPluginRuntime } from '../core/editor-plugins';
import { isNumber } from '../core/plugin-utils';
import { definePlugin, type PluginSpec } from '../core/plugins';
import { runEditableKeyDownHandler } from './editable-keydown.internal';
import {
  createCompositionLease,
  handleBeforeInputIme,
  isComposingKeyEvent,
} from './ime-runtime';
import {
  orderedSelectionPoints,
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
import { handleBidiHomeEnd } from './input/bidi';
import { beginComposition } from './input/composition';
import {
  deletionTarget,
  removeInlineAndMergeSiblings,
  textBlockPath,
  wordDeleteOffset,
} from './input/delete';
import { inputFeatures } from './input/features';
import { leafPoints } from './input/leaf-points';
import { fromDOMPointRich } from './input/points';
import { collectShortcutCombos } from './input/shortcuts';
import {
  writeEditableDOMSelection,
  getSelectionForEditable,
  forgetDOMSelectionRecordWithin,
  getTreeForEditable,
} from './selection-writes';
import { bindEditorStages } from './stages';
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
  readonly updateNodeSelectionFocus?: (target: unknown) => void;
  readonly updatePasteResult?: (handler: MountOptions['onPasteResult']) => void;
  readonly updateReadOnly: (readOnly: boolean) => void;
  readonly updateSemanticClick: (
    handler: MountOptions['onSemanticClick']
  ) => void;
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
  options: MountOptions & {
    readonly dragSession?: {
      readonly handleDragStart: (event: DragEvent) => void;
      readonly resetDrag: () => void;
    };
  }
): InputControllerHandle {
  const { root } = options;
  const { toDOMPoint, fromDOMPoint: readPoint } =
    options.points ?? options.input?.points ?? leafPoints;
  const doc = editable.ownerDocument;
  const lease = createCompositionLease();
  let readOnly = options.readOnly === true;
  let { onPasteResult, onSemanticClick } = options;
  let nativeInsert: TextSelection | null = null;
  let committingNativeInsert = false;
  let anchorNode: Node | null = null;
  let dragSource: number | undefined;
  let destroyed = false;
  const getBlock = (i: number) => editor.read.blockAt(i, root);
  const toPoint = (node: Node, offset: number) =>
    readPoint(editable, getBlock, node, offset);
  const inEditable = (node: Node) =>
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
    const a = toPoint(sel.anchorNode, sel.anchorOffset);
    const b = sel.isCollapsed ? a : toPoint(sel.focusNode, sel.focusOffset);
    return a && b ? range(a, b) : null;
  };
  const sync: InputControllerHandle['syncSelectionToDOM'] = (
    _,
    force,
    override
  ) => {
    if (destroyed || lease.active) return;
    const sel = override ?? selection();
    if (
      !sel ||
      (!force && doc.activeElement !== editable && !readSelection())
    ) {
      return;
    }
    const a = toDOMPoint(slotView, sel.anchor, null, getBlock);
    const b = isCollapsedSelection(sel)
      ? a
      : toDOMPoint(slotView, sel.focus, null, getBlock);
    if (
      a &&
      b &&
      writeEditableDOMSelection(editable, ...a, ...b, {
        backward: comparePoints(sel.anchor, sel.focus) > 0,
        foreignSurfaces,
        resetRanges: force,
      })
    ) {
      anchorNode = a[0];
    }
  };
  const stages = options.input?.stages(
    editable,
    editor,
    slotView,
    foreignSurfaces,
    lease,
    {
      selection,
      targetRange,
      get readOnly() {
        return readOnly;
      },
      get onPasteResult() {
        return onPasteResult;
      },
      get onSemanticClick() {
        return onSemanticClick;
      },
    },
    options.input.features,
    options
  );
  const claims =
    !stages && options.peerViews
      ? new options.peerViews.ViewSelectionClaims(editor, editable, () =>
          sync(undefined, true)
        )
      : null;
  const importSelection = () => {
    claims?.observeSelection();
    if (lease.active || destroyed) return;
    const next = readSelection();
    if (!next) return;
    const decision = claims?.decide(() => next);
    if (decision?.verdict === 'veto' || decision?.verdict === 'kept') return;
    if (decision?.verdict === 'claim') {
      options.peerViews?.claimViewCaret(editor, decision.selection ?? next, {
        origin: 'dom:selection',
      });
      decision.commit();
      return;
    }
    const prev = selection();
    if (
      prev &&
      !comparePoints(prev.anchor, next.anchor) &&
      !comparePoints(prev.focus, next.focus)
    ) {
      return;
    }
    editor.tx((tx) => tx.setSelection(next), {
      origin: 'dom:selection',
      save: false,
    });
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
  const erase = (tx: Transaction, sel: TextSelection) => {
    const [a, b] = orderedSelectionPoints(sel);
    if (pathEquals(a.path, b.path)) {
      tx.deleteText(a.path, a.offset, b.offset - a.offset, root);
      return a;
    }
    const start = getNodeAtDoc(tx.getValue(), a.path, root);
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
    return a;
  };
  const edit = (sel: TextSelection, text: string, origin: string) => {
    if (readOnly || destroyed) return false;
    const committed = editor.tx(
      (tx) => {
        if (origin === 'clipboard:paste') tx.tags.add('paste');
        let pt = isCollapsedSelection(sel) ? sel.anchor : erase(tx, sel);
        if (
          isCollapsedSelection(sel) &&
          (origin === 'input:insertText' ||
            origin === 'input:compositionEnd') &&
          inputFeatures(editor).insertTextExitingInlineLink?.(tx, pt, text, {
            editor,
            root,
            isSchemaInline: (type) => editor.kit.schema.isInline(type),
            commitCollapsedSelection: (transaction, point) =>
              transaction.setSelection(range(point)),
          })
        ) {
          return;
        }
        const lines =
          origin === 'input:insertLineBreak'
            ? [text]
            : text.replaceAll('\r\n', '\n').split('\n');
        for (const [i, line] of lines.entries()) {
          if (i) {
            const block = blockPath(pt.path, tx);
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
          if (line) {
            tx.insertText(pt.path, pt.offset, line, root);
            pt = { path: pt.path, offset: pt.offset + line.length };
          }
        }
        tx.setSelection(range(pt));
      },
      { origin, merge: origin === 'input:insertText' }
    );
    sync();
    return !!committed;
  };
  const remove = (sel: TextSelection, type: string) => {
    const forward = type.endsWith('Forward');
    const origin = `input:${type}`;
    if (!isCollapsedSelection(sel)) {
      const runtime = getEditorPluginRuntime(editor);
      const eraseRange = () => edit(sel, '', origin);
      if (runtime?.hasCommandMiddleware('delete')) {
        runtime.runWithCommandMiddleware(
          'delete',
          {
            at: sel,
            direction: forward ? 'forward' : 'backward',
            unit: 'character',
          },
          eraseRange,
          editor
        );
        sync();
      } else eraseRange();
      return;
    }
    if (type === 'deleteByCut' || type === 'deleteByDrag') return;
    let p = sel.focus;
    const at = (path: Path) => editor.read.node(path, root);
    let leaf = at(p.path);
    if (!isTextNode(leaf)) return;
    if (forward ? p.offset === leaf.text.length : !p.offset) {
      const other = adjacent(p, forward);
      if (!other) return;
      const parent = other.path.slice(0, -1);
      const node = at(parent);
      const { schema } = editor.kit;
      if (
        node &&
        isElementNode(node) &&
        schema.isInline(node) &&
        schema.isVoid(node)
      ) {
        if (schema.getElementBehavior(node).readOnly) return;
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
      if (!pathEquals(blockPath(other.path), blockPath(p.path))) {
        const left = forward ? p : other;
        const right = forward ? other : p;
        const rightPath = blockPath(right.path);
        if (!canJoin(blockPath(left.path), rightPath)) return;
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
  const reset = () => {
    slotView.unpinBlock?.(lease.blockIndex, 'composition');
    lease.active = false;
    lease.bufferedData = '';
    lease.startPoint = null;
    nativeInsert = null;
    dragSource = undefined;
  };
  const start = () => {
    if (readOnly || lease.active) return;
    const block = getBlock(0);
    const p =
      (selection() ?? readSelection())?.focus ??
      (block && isElementNode(block)
        ? { path: findFirstLeafPath(block.children, [0]), offset: 0 }
        : null);
    if (!p) return;
    beginComposition(lease, p);
    slotView.pinBlock?.(lease.blockIndex, 'composition');
  };
  const finish = (event: Event) => {
    if (!lease.active) return;
    const data = (event as CompositionEvent).data ?? lease.bufferedData;
    const sel = selection() ?? (lease.startPoint && range(lease.startPoint));
    const i = lease.blockIndex;
    reset();
    if (data && sel) edit(sel, data, 'input:compositionEnd');
    repair(i);
    sync(undefined, true);
  };
  const before = (raw: Event) => {
    const event = raw as InputEvent;
    if (event.defaultPrevented || foreignSurfaces.contains(event.target)) {
      return;
    }
    if (readOnly) {
      // native-override: protect read-only content against native mutations
      event.preventDefault();
      return;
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
    if (!sel || lease.active) return;
    const type = event.inputType;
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
        (type.startsWith('deleteWord') || type.includes('Line'))
      ) {
        const tr = targetRange(event);
        const from = tr && toPoint(tr.startContainer, tr.startOffset);
        const to = tr && toPoint(tr.endContainer, tr.endOffset);
        if (
          from &&
          to &&
          pathEquals(blockPath(from.path), blockPath(to.path))
        ) {
          const target = deletionTarget(range(from, to), type, (path) =>
            editor.read.node(path, root)
          );
          if (target) {
            edit(target, '', `input:${type}`);
            return;
          }
        }
      }
      remove(sel, type);
    } else if (type.startsWith('insert')) {
      // native-override: keep text insertion and block splitting in the same editor transaction
      event.preventDefault();
      if (type === 'insertParagraph' || type === 'insertLineBreak') {
        edit(sel, '\n', `input:${type}`);
      } else if (event.data) edit(sel, event.data, 'input:insertText');
    }
  };
  const keydown = (raw: Event) => {
    const event = raw as KeyboardEvent;
    if (event.defaultPrevented || foreignSurfaces.contains(event.target)) {
      return;
    }
    runEditableKeyDownHandler(editable, event);
    if (event.defaultPrevented || isComposingKeyEvent(event, lease.active)) {
      return;
    }
    for (const combo of collectShortcutCombos(editable, event)) {
      for (const map of [editor.kit.shortcuts, editor._runtimeShortcuts]) {
        for (const binding of map?.get(combo) ?? []) {
          if (!binding.readOnly && readOnly) continue;
          const plugin = editor.kit.pluginsByKey.get(binding.pluginKey);
          if (!plugin) continue;
          const access = editor.use(plugin.handle);
          const context = {
            editor,
            event,
            options: access.options,
            state: access.state,
          };
          if (binding.handler(context) !== false) {
            // native-override: the active plugin owns this shortcut
            event.preventDefault();
            event.stopPropagation();
            return;
          }
        }
      }
    }
    const sel = selection() ?? readSelection();
    if (!sel) return;
    if (event.key === 'Home' || event.key === 'End') {
      handleBidiHomeEnd(
        {
          doc,
          editable,
          editor,
          fromDOMPoint: readPoint,
          getBlock,
          getDomSel: () => getSelectionForEditable(editable),
          getSelectionHintIdx: () => sel.focus.path[0],
          inEditable,
          isForeign: (t) => !!foreignSurfaces.contains(t),
          isSetRoot: () => false,
          root,
          withRoot: (p) => (root ? { ...p, root } : p),
        },
        event,
        event.key === 'End',
        sel.focus,
        getBlock(sel.focus.path[0]),
        sel
      );
    } else if (
      !event.isTrusted &&
      !readOnly &&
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
    if (event.defaultPrevented || foreignSurfaces.contains(event.target)) {
      return;
    }
    const data = (event as ClipboardEvent).clipboardData;
    if (!data) return;
    // native-override: paste the captured clipboard selection through the editor
    event.preventDefault();
    if (readOnly) return;
    const clipboard = editor.api.dom?.clipboard;
    const sel = selection() ?? readSelection();
    const text = data.getData('text/plain');
    const insert = () => {
      const inserted = clipboard?.insertData
        ? clipboard.insertData(data)
        : !!(text && sel && edit(sel, text, 'clipboard:paste'));
      onPasteResult?.({ inserted, diagnostics: [] });
      sync();
    };
    if (
      !clipboard &&
      sel &&
      !isCollapsedSelection(sel) &&
      !data.types?.includes('text/plain') &&
      data.getData('text/html')
    ) {
      // Only untyped rich transfers lack an advertised plain fallback. Allow the host
      // to cancel that lossy replacement before discarding the selected content.
      const session = editor.getSession();
      const version = editor.read.docVersion();
      queueMicrotask(() => {
        if (
          !destroyed &&
          !readOnly &&
          session === editor.getSession() &&
          version === editor.read.docVersion()
        ) {
          insert();
        }
      });
    } else insert();
  };
  const copy = (event: Event) => {
    const data = (event as ClipboardEvent).clipboardData;
    const sel = selection() ?? readSelection();
    if (
      !sel ||
      !data ||
      isCollapsedSelection(sel) ||
      event.defaultPrevented ||
      foreignSurfaces.contains(event.target)
    ) {
      return;
    }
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
    // native-override: write the selected model range into the clipboard
    event.preventDefault();
    data.setData('text/plain', parts.join(''));
    if (event.type === 'cut' && !readOnly) edit(sel, '', 'clipboard:cut');
  };
  const index = (ev: Event) =>
    ev.target instanceof Node
      ? findEnclosingBlockEl(editable, ev.target)?.__edBlockIdx
      : undefined;
  const handlers: Record<string, EventListener> = {
    pointerdown: (ev: Event) => {
      const i = index(ev);
      if (
        i == null ||
        (ev as MouseEvent).button !== 0 ||
        ev.defaultPrevented ||
        foreignSurfaces.contains(ev.target)
      ) {
        return;
      }
      const node = getBlock(i);
      if (!node || !isElementNode(node) || !editor.kit.schema.isObject(node)) {
        return;
      }
      const path = [i];
      editor.tx(
        (tx) =>
          tx.setSelection({
            kind: 'node',
            mode: 'object',
            anchorPath: path,
            focusPath: path,
            paths: [path],
            root,
          }),
        { origin: 'dom:selection', save: false }
      );
    },
    beforeinput: before,
    input: (ev) => {
      if (lease.active || foreignSurfaces.contains(ev.target)) return;
      const pending = nativeInsert;
      nativeInsert = null;
      if (!pending) return;
      committingNativeInsert = true;
      try {
        const { data } = ev as InputEvent;
        if (!data || !edit(pending, data, 'input:insertText')) {
          repair(pending.focus.path[0]);
        }
      } finally {
        committingNativeInsert = false;
      }
    },
    click: (ev) => {
      if (!onSemanticClick || foreignSurfaces.contains(ev.target)) return;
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
    compositionstart: start,
    compositionend: finish,
    compositionupdate: (ev) => {
      lease.bufferedData = (ev as CompositionEvent).data;
    },
    keydown,
    keyup: importSelection,
    focus: () => sync(undefined, true),
    paste,
    copy,
    cut: copy,
    dragstart: (ev) => {
      if (options.dragRuntime || editor.kit.slots.has('dragRuntime')) {
        options.dragSession?.handleDragStart(ev as DragEvent);
      } else if (!readOnly) dragSource = index(ev);
    },
    dragover: (ev) => {
      // native-override: accept a drop only during a local block drag
      if (dragSource !== undefined) ev.preventDefault();
    },
    dragend: () => {
      dragSource = undefined;
    },
    drop: (ev) => {
      const from = dragSource;
      const to = index(ev);
      dragSource = undefined;
      if (
        readOnly ||
        from === undefined ||
        to === undefined ||
        from === to ||
        ev.defaultPrevented
      ) {
        return;
      }
      // native-override: commit a single model move for the dragged block
      ev.preventDefault();
      editor.tx((tx) => tx.moveNode([from], [from < to ? to - 1 : to], root), {
        origin: 'input:drop',
      });
    },
    ...stages?.events,
  };
  const unbind = bindEditorStages(
    editor,
    editable,
    [
      ...(stages?.listeners ?? []),
      ...Object.entries(handlers).map(
        ([event, handler]) =>
          [
            event === 'dragstart'
              ? (stages?.dragStartTarget ?? editable)
              : editable,
            event,
            handler,
          ] as const
      ),
      [doc, 'selectionchange', stages?.selectionChange ?? importSelection],
      [
        doc,
        'keydown',
        stages?.documentKeyDown ??
          ((ev) => {
            if (
              readOnly &&
              (ev.target === doc.body ||
                ev.target === doc ||
                ev.target === doc.documentElement) &&
              readSelection()
            ) {
              keydown(ev);
            }
          }),
      ],
    ],
    foreignSurfaces,
    options.stages
  );
  return {
    getCachedSelectionAnchor: () => anchorNode,
    ensurePeerTracking: () => claims?.ensureAttached(),
    invalidatePendingNativeInsert: () => {
      nativeInsert = null;
    },
    isCommittingNativeInsert: () => committingNativeInsert,
    onSessionSwapped: reset,
    syncSelectionToDOM: sync,
    ...stages,
    destroy() {
      destroyed = true;
      unbind();
      if (stages) stages.destroy();
      else {
        claims?.destroy();
        reset();
        forgetDOMSelectionRecordWithin(getTreeForEditable(editable), editable);
      }
    },
    isComposing: () => lease.active,
    markDeferredCompositionBlock(i) {
      if (lease.active && lease.blockIndex === i) lease.deferredResync = true;
    },
    updateReadOnly(next) {
      readOnly = next;
      if (next && !stages) reset();
    },
    updatePasteResult(next) {
      onPasteResult = next;
    },
    updateSemanticClick(next) {
      onSemanticClick = next;
    },
  };
}
