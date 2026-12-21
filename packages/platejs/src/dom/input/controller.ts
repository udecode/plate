import {
  type Descendant,
  type Editor,
  type ElementNode,
  type NodeKey,
  type Path,
  type Point,
  type Selection as EditorSelection,
  type TextSelection,
  type Transaction,
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  pathEquals,
} from '../../core';
import {
  EDITOR_INTERNALS,
  unwrapParentEditor,
} from '../../core/commit-pipeline';
import { definePlugin } from '../../core/define-plugin';
import { getEditorPluginRuntime } from '../../core/editor-plugins';
import { extractLeafMarks } from '../../core/kernel-read';
import type { PluginSpec } from '../../core/plugins';
import { explicitRootOf } from '../../core/selection-root';
import { mapPoint } from '../../core/step-mapping';
import { normalizeRoot } from '../../core/step-validate';
import { invertSteps } from '../../core/steps';
import { isComposingKeyEvent } from '../composing-key';
import { runEditableKeyDownHandler } from '../editable-keydown.internal';
import { collectShadowRoots } from '../foreign-surface';
import {
  beginComposition,
  clearStaleComposition,
  createCompositionLease,
  DEFER_COMPOSITION_MERGE_TAG,
  handleBeforeInputIme,
  isMobileAutocapitalizeShift,
  isPostCompositionEnterGuard,
  resetCompositionLease,
} from '../ime-runtime';
import {
  codePointStep,
  comparePoints,
  findEnclosingBlockEl,
  findFirstLeafPath,
  findLastLeafPoint,
  isCollapsedSelection,
  isInlineTypeName,
  isInsideNestedEditorRoot,
  nodeFocusTarget,
  orderedSelectionPoints,
  sameTextLeafMarks,
} from '../input-helpers';
import {
  deletionTarget,
  lineEdge,
  navigationPoint,
  removeInlineAndMergeSiblings,
  resolveBounceFreeMotion,
  textBlockPath,
  wordDeleteOffset,
} from '../motion';
import {
  createDOMObserver,
  type DOMObserver,
  getComposedEventTarget,
  type InputBackend,
} from '../observer';
import { getActiveElement, usesAppleDOMHotkeys } from '../platform';
import { createDesktopDragTracker, posAtCoords } from '../pointer';
import { toDOMPoint } from '../reconciler';
import {
  clearDOMSelection,
  forgetDOMSelectionRecordWithin,
  getRecordedSelectionAssoc,
  getSelectionForEditable,
  getTreeForEditable,
  isOwnedBlockVoidContentNode,
  modifyDOMSelection,
  readDOMSelectionRange,
  writeDOMSelectionPoints,
} from '../selection-writes';
import { bindEditorStages, type Listener } from '../stages';
import type {
  DOMSyncTrack,
  ForeignSurfaceRegistry,
  MountedBlockSlotView,
  MountOptions,
} from '../types';
import { historyKey, replayHistory, watchKeyboard } from './android';
import { inputFeatures } from './features';
import { isObjectBlock } from './object-selection';
import { fromDOMPoint } from './points';
import type { Transfer, TransferMount } from './transfer';

export { fromDOMPoint, type InputBackend };

/** Narrow lease letting the browser apply a trusted single-leaf text edit before verification. */
export interface NativeEditLease {
  readonly expect: string;
  readonly leaf: { readonly path: Path; readonly root?: string };
  readonly seq: number;
  readonly text: Text;
}

/** Lifecycle and selection-sync handle returned by attachInputController. */
export interface InputControllerHandle {
  readonly backend: InputBackend;
  readonly captureUnclaimedPress?: () => boolean;
  readonly destroy: () => void;
  readonly ensurePeerTracking?: () => void;
  readonly getCachedSelectionAnchor: () => Node | null;
  readonly invalidatePendingNativeInsert: () => void;
  readonly isCommittingNativeInsert: () => boolean;
  readonly isComposing: () => boolean;
  readonly isPointerPressed?: () => boolean;
  readonly markDeferredCompositionBlock: (blockIndex: number) => void;
  readonly observer: DOMObserver;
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

/** Policy controlling how off-screen virtualized content is handled on copy. */
export type DOMCoverageCopyPolicy = 'exclude' | 'model';
/** Policy controlling how off-screen virtualized content is handled on selection. */
export type DOMCoverageSelectionPolicy = 'materialize' | 'model' | 'skip';

/** Plugin descriptor declaring custom clipboard or drag DataTransfer format handlers. */
export interface DataTransferFormatsDescriptor<TFormat = unknown> {
  readonly formats: readonly TFormat[];
  readonly key: string;
}

/** Creates a frozen plugin descriptor registering custom DataTransfer formats. */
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

const SEMANTIC_ATTRS = [
  'data-comment-id',
  'data-suggestion-id',
  'data-semantic-link',
] as const;

/** Connect browser input to the currently mounted model and selection. */
export function attachInputController(
  editable: HTMLElement,
  editor: Editor,
  slotView: MountedBlockSlotView,
  foreignSurfaces: ForeignSurfaceRegistry,
  options: MountOptions & TransferMount['options']
): InputControllerHandle {
  const root = normalizeRoot(options.root ?? editor.read.view?.root?.());
  const doc = editable.ownerDocument;
  const ua = doc.defaultView?.navigator.userAgent ?? '';
  const android = /Android/i.test(ua);
  const ios = /iPad|iPhone|iPod/i.test(ua);
  const mobile = android || ios;
  const safari = /Safari/i.test(ua) && !/Chrome|Chromium|Edg|Firefox/i.test(ua);
  const observer = createDOMObserver();
  observer.connect(editable, () => collectShadowRoots(editable));
  const lease = createCompositionLease();
  const liveOpts = { ...options };
  const keyboard = watchKeyboard(editable, options.scrollContainer);

  let pointerFocus: 'none' | 'ready' | 'touch-down' = 'none';
  let readOnly = options.readOnly === true;
  let nativeDelete: (() => void) | undefined;
  let nativeInsert: TextSelection | null = null;
  let committingNativeInsert = false;
  let anchorNode: Node | null = null;
  let dragSource: number | undefined;
  let destroyed = false;
  let visibleRange:
    | { model: TextSelection; node: Node; offset: number }
    | undefined;
  let writingSelection = false;
  let syncedSel: TextSelection | null = null;
  let inCommand = false;
  let compositionReplaced = false;
  let cancelReplacement: (() => void) | undefined;
  let unidentified = false;
  let ctrl = false;
  let pendingDelete: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pendingComposition: TextSelection | null = null;
  let terminalText: string | null = null;
  let lastNavDir: 'ArrowLeft' | 'ArrowRight' | null = null;
  let prevNavPoint: Point | null = null;
  let prevPrevNavPoint: Point | null = null;
  let transfer: Transfer | undefined;

  const schema = () => editor.kit.schema;
  const curSel = () => editor.read.selection();
  const getBlock = (i: number) => editor.read.blockAt(i, root);
  const atNode = (p: Path) => editor.read.node(p, root);
  const txNode = (tx: Transaction, p: Path) =>
    getNodeAtDoc(tx.getValue(), p, root);
  const domSel = () => getSelectionForEditable(editable);
  const feats = () => inputFeatures(editor);
  const parentOf = (p: Path) => p.slice(0, -1);
  const paraType = () =>
    schema().element('p') && !schema().element('paragraph') ? 'p' : 'paragraph';
  const mkPara = (text = '', id?: string): Descendant => ({
    ...(id ? { id } : {}),
    children: [{ text }],
    type: paraType(),
  });
  const firstLeaf = (nodes: readonly Descendant[], p: Path = []): Point => ({
    offset: 0,
    path: findFirstLeafPath(nodes, p),
  });
  const zeroRest = (p: Path) => p.slice(1).every((i) => !i);
  const inRoot = (s: unknown) => normalizeRoot(explicitRootOf(s)) === root;
  const hiddenBoundary = (i: number) => {
    const b = slotView.getBlockElement(i);
    return Boolean(
      b?.matches('[data-editor-dom-coverage-boundary]') ||
      b?.querySelector('[data-editor-dom-coverage-boundary]')
    );
  };
  const isSetRoot = () =>
    editable.getAttribute('data-editor-root-structure') === 'set';
  const projectedSelection = () => {
    const e = editor as {
      __externalTextHeldSelection?: boolean;
      __projectedViewSelection?: unknown;
    };
    if (e.__externalTextHeldSelection || e.__projectedViewSelection) {
      return true;
    }
    const bus = (
      globalThis as Record<
        symbol,
        | WeakMap<Editor, { readonly value?: Record<string, unknown> }>
        | undefined
      >
    )[Symbol.for('platejs.vnext.viewSelectionBus')];
    if (!bus) return false;
    const r = bus.get(unwrapParentEditor(editor))?.value;
    return Boolean(
      r?.anchor &&
      typeof r.anchor === 'object' &&
      'point' in r.anchor &&
      r?.focus &&
      typeof r.focus === 'object' &&
      'point' in r.focus
    );
  };
  const isForeign = (target: EventTarget | null) => {
    if (foreignSurfaces.contains(target)) return true;
    const node =
      target &&
      target !== editable &&
      typeof (target as Node).nodeType === 'number' &&
      editable.contains(target as Node)
        ? (target as Node)
        : null;
    const match = (
      node?.nodeType === 1 ? (node as Element) : node?.parentElement
    )?.closest?.('input,textarea,select,[data-foreign-surface]');
    return Boolean(match && match !== editable && editable.contains(match));
  };
  const isIdle = (el: EventTarget | null) =>
    !el || el === doc.body || el === doc.documentElement;
  const isForeignEvent = (ev: Event) => isForeign(getComposedEventTarget(ev));
  const isLocked = (p: Point) =>
    p.path.some((_, i) => {
      const n = atNode(p.path.slice(0, i + 1));
      return isElementNode(n) && schema().getElementBehavior(n).readOnly;
    });
  const locked = (s: TextSelection) => isLocked(s.anchor) || isLocked(s.focus);
  const toPoint = (node: Node, offset: number) =>
    fromDOMPoint(editable, getBlock, node, offset);
  const inEditable = (node: Node | null) =>
    Boolean(
      node &&
      editable.contains(node) &&
      (!foreignSurfaces.contains(node) ||
        isOwnedBlockVoidContentNode(editable, node, foreignSurfaces)) &&
      !isInsideNestedEditorRoot(editable, node)
    );
  const targetPoints = (event: InputEvent): readonly [Point, Point] | null => {
    try {
      const t = event.getTargetRanges?.()[0];
      if (!t || !inEditable(t.startContainer) || !inEditable(t.endContainer)) {
        return null;
      }
      const a = toPoint(t.startContainer, t.startOffset);
      const b = toPoint(t.endContainer, t.endOffset);
      return a && b ? [a, b] : null;
    } catch {
      return null;
    }
  };
  const selection = (): TextSelection | null => {
    const sel = curSel();
    return sel?.kind === 'text' && inRoot(sel) ? sel : null;
  };
  const range = (anchor: Point, focus = anchor): TextSelection => ({
    anchor,
    focus,
    kind: 'text',
    ...(root ? { root } : {}),
  });
  const isInline = (n: unknown) => isElementNode(n) && schema().isInline(n);
  const isVoid = (n: unknown) => isElementNode(n) && schema().isVoid(n);
  const leafMarks = (n: unknown) =>
    extractLeafMarks((n as Descendant | null) ?? null);
  const voidAt = (p: Point) => isVoid(atNode(parentOf(p.path)));
  const objectSelection = (path: Path) => ({
    anchorPath: path,
    focusPath: path,
    kind: 'node' as const,
    mode: 'object' as const,
    paths: [path],
    ...(root ? { root } : {}),
  });

  const repair = (i: number) => {
    const block = getBlock(i);
    if (block) {
      observer.ignore(() =>
        slotView.patchBlock(
          i,
          block,
          undefined,
          (n) => editor.read.key(n, root) ?? (0 as unknown as NodeKey)
        )
      );
    }
  };

  const readSelection = (
    pre?: ReturnType<DOMObserver['sample']>
  ): TextSelection | null => {
    const pts = pre !== undefined ? pre : observer.sample();
    if (!pts || !inEditable(pts.anchor[0]) || !inEditable(pts.focus[0])) {
      return null;
    }
    const [[aN, aO], [fN, fO]] = [pts.anchor, pts.focus];
    if (
      visibleRange &&
      visibleRange.model === selection() &&
      visibleRange.node === aN &&
      visibleRange.offset === aO &&
      fN === aN
    ) {
      const pt = toPoint(fN, fO);
      if (pt && !comparePoints(visibleRange.model.focus, pt)) {
        return visibleRange.model;
      }
    }
    const a = toPoint(aN, aO);
    const b = aN === fN && aO === fO ? a : toPoint(fN, fO);
    if (!a || !b) return null;
    if (isSetRoot() && a.path[0] !== b.path[0]) {
      const i = a.path[0];
      const m = getBlock(i);
      return isElementNode(m)
        ? range(
            a,
            i < b.path[0]
              ? findLastLeafPoint(m, [i])
              : firstLeaf(m.children, [i])
          )
        : null;
    }
    if (aN === fN && aO === fO) {
      const assoc = getRecordedSelectionAssoc(getTreeForEditable(editable));
      if (assoc !== undefined) {
        const pt = { ...a, assoc };
        return range(pt, pt);
      }
    }
    return range(a, b);
  };
  const activeSel = () => selection() ?? readSelection();

  const clearEditableSel = () => {
    const dom = domSel();
    if (dom?.anchorNode && inEditable(dom.anchorNode)) {
      observer.ignore(() => clearDOMSelection(dom));
    }
  };

  const sync: InputControllerHandle['syncSelectionToDOM'] = (
    _,
    force,
    override
  ) => {
    if (destroyed || lease.active || projectedSelection()) return;
    const current = override ?? curSel();
    visibleRange = undefined;
    if (current?.kind === 'node' || current?.kind === 'grid') {
      syncedSel = null;
      if (!inRoot(current)) return;
      const focus =
        current.kind === 'node'
          ? nodeFocusTarget(editable, liveOpts.nodeSelectionFocus)
          : null;
      const active = getActiveElement(doc);
      if (
        focus?.isConnected &&
        focus !== active &&
        !transfer?.isPointerPressed() &&
        isIdle(active)
      ) {
        focus.focus({ preventScroll: true });
      }
      clearEditableSel();
      return;
    }
    const sel =
      override ??
      (current?.kind === 'text' && inRoot(current) ? current : null);
    if (!sel || (!force && !readOnly && getActiveElement(doc) !== editable)) {
      return;
    }
    let a = toDOMPoint(slotView, sel.anchor, null, getBlock);
    const b = isCollapsedSelection(sel)
      ? a
      : toDOMPoint(slotView, sel.focus, null, getBlock);
    if (!a || !b) return;
    const backward = comparePoints(sel.anchor, sel.focus) > 0;
    if (
      sel.anchor.path[0] !== sel.focus.path[0] &&
      b[0].nodeType === 3 &&
      hiddenBoundary((backward ? sel.focus : sel.anchor).path[0])
    ) {
      const edge = backward ? (b[0] as Text).length : 0;
      const leaf = atNode(sel.anchor.path);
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
        observer.writeSelection(a[0], a[1], b[0], b[1], {
          assoc: sel.focus.assoc,
          backward,
          force,
          foreignSurfaces,
        })
      ) {
        anchorNode = a[0];
      }
      syncedSel = sel;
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
  const isPointerPressed = () =>
    pointerFocus === 'ready' ||
    Boolean(claims?.isPointerPressed() || transfer?.isPointerPressed());
  const commitSelection = (
    next: EditorSelection | null,
    syncForce?: boolean,
    origin = 'dom:selection'
  ) => {
    editor.tx((tx) => tx.setSelection(next), { origin, save: false });
    if (syncForce !== undefined) sync(undefined, syncForce);
  };
  const txSync = (
    fn: (tx: Transaction) => void,
    origin: string,
    opts?: { readonly force?: boolean; readonly save?: boolean }
  ) => {
    const committed = editor.tx(fn, {
      origin,
      ...(opts?.save === false ? { save: false } : {}),
    });
    if (committed) sync(undefined, opts?.force);
    return Boolean(committed);
  };

  const canImportSelection = (
    active = getActiveElement(doc),
    liveDom = domSel()
  ) =>
    !isForeign(active) &&
    (isIdle(active) || editable.contains(active) || !liveDom?.isCollapsed) &&
    !projectedSelection() &&
    !(editable as HTMLElement & { __edVirtualHideSuppress?: boolean })
      .__edVirtualHideSuppress;

  const importSelection = (force?: boolean | Event) => {
    if (writingSelection || lease.active || destroyed) return;
    const active = getActiveElement(doc);
    const liveDom = domSel();
    const isIdleActive = isIdle(active);
    if (!canImportSelection(active, liveDom)) return;
    claims?.observeSelection();
    if (
      (
        editable as HTMLElement & {
          __edShouldGuardProjectedSelection?: (s: Selection | null) => boolean;
        }
      ).__edShouldGuardProjectedSelection?.(liveDom)
    ) {
      return;
    }
    const pts = observer.sample();
    if (pts && observer.isSpuriousFocusReset(pts)) {
      sync(undefined, true);
      return;
    }
    const prev = selection();
    const selChanged = observer.readSelection(pts);
    if (force !== true && prev && prev === syncedSel && pts && !selChanged) {
      return;
    }
    const next = readSelection(pts);
    if (
      !readOnly &&
      isIdleActive &&
      editor.lastCommit()?.docChanged &&
      !isPointerPressed() &&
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
      !liveDom?.rangeCount &&
      !options.peerViews?.hasPeerViews(editor)
    ) {
      commitSelection(null);
    }
    const kind = curSel()?.kind;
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
      !prev ||
      comparePoints(prev.anchor, next.anchor) ||
      comparePoints(prev.focus, next.focus)
    ) {
      commitSelection(next);
    }
    syncedSel = selection();
    if (decision?.verdict === 'sync') decision.commit();
  };

  const adjacent = (p: Point, forward: boolean): Point | null => {
    const path = [...p.path];
    while (path.length) {
      path[path.length - 1] += forward ? 1 : -1;
      const n = (path.at(-1) ?? 0) < 0 ? null : atNode(path);
      if (n) {
        return forward
          ? isTextNode(n)
            ? { offset: 0, path }
            : firstLeaf(n.children, path)
          : findLastLeafPoint(n, path);
      }
      path.pop();
    }
    return null;
  };
  const blockPath = (path: Path, tx?: Transaction) =>
    textBlockPath(
      path,
      (p) => (tx ? txNode(tx, p) : atNode(p)),
      schema().isInline
    );
  const setCaret = (tx: Transaction, pt: Point) => tx.setSelection(range(pt));
  const nextSib = (p: Path): Path => [...parentOf(p), (p.at(-1) ?? 0) + 1];
  const dropAt = (tx: Transaction, p: Path) =>
    tx.removeNodes(parentOf(p), p.at(-1) ?? 0, 1, root);
  const removeInlineAt = (tx: Transaction, p: Path, fb: Point) =>
    setCaret(
      tx,
      removeInlineAndMergeSiblings(
        { root },
        tx,
        parentOf(p),
        p.at(-1) ?? 0,
        fb,
        true
      )
    );

  const canJoin = (a: Path, b: Path, tx: Transaction) => {
    if (a.length !== b.length || !pathEquals(parentOf(a), parentOf(b))) {
      return false;
    }
    const sc = schema();
    const isInlineNode = (n: Descendant) =>
      isElementNode(n) && isInlineTypeName(n.type, sc.isInline);
    return [a, b].every((p) => {
      const n = txNode(tx, p);
      if (!isElementNode(n) || sc.isVoid(n) || sc.isObject(n)) return false;
      const spec = sc.element(n.type);
      return (
        !spec?.isolating &&
        !spec?.behavior?.isolating &&
        !sc.getElementBehavior(n).readOnly &&
        n.children.every((c) => isTextNode(c) || isInlineNode(c))
      );
    });
  };

  const erase = (
    tx: Transaction,
    sel: TextSelection,
    mode: 'delete' | 'replace' = 'delete'
  ): Point => {
    const [a, b] = orderedSelectionPoints(sel);
    const samePath = pathEquals(a.path, b.path);
    const tablePt = !samePath
      ? feats().table?.deleteSelectedTableRange(tx, a, b, mode, {
          comparePoints,
          editor,
          erase,
          findFirstLeafPath,
          findLastLeafPoint,
          isInlineTypeName,
          root,
        })
      : null;
    if (tablePt) return tablePt;
    const kids = tx.children(root);
    const last = kids.length - 1;
    const [first, lastNode] = [kids[0], kids[last]];
    const noPrefix = !schema().rootConstraint?.prefix.length;
    if (
      (mode === 'delete' || !samePath) &&
      first &&
      lastNode &&
      (last > 0 ||
        !samePath ||
        !isElementNode(first) ||
        !/^p(?:aragraph)?$/.test(first.type)) &&
      !a.offset &&
      !a.path[0] &&
      zeroRest(a.path) &&
      !comparePoints(b, findLastLeafPoint(lastNode, [last])) &&
      noPrefix
    ) {
      tx.removeNodes([], 0, kids.length, root);
      tx.insertNodes(
        [],
        0,
        [
          mkPara(
            '',
            isElementNode(first) &&
              first.type === paraType() &&
              typeof first.id === 'string'
              ? first.id
              : undefined
          ),
        ],
        root
      );
      return { offset: 0, path: [0, 0] };
    }
    if (
      mode === 'delete' &&
      a.path[0] === b.path[0] &&
      a.path[1] !== b.path[1] &&
      !a.offset &&
      zeroRest(a.path) &&
      !comparePoints(b, findLastLeafPoint(kids[a.path[0]], [a.path[0]])) &&
      kids.length > 1 &&
      noPrefix
    ) {
      tx.removeNodes([], a.path[0], 1, root);
      const idx = Math.min(a.path[0], last - 1);
      const blk = tx.children(root)[idx];
      if (isElementNode(blk)) {
        return firstLeaf(blk.children, [idx]);
      }
    }
    if (samePath) {
      const parent = parentOf(a.path);
      const leaf = txNode(tx, a.path);
      if (!isTextNode(leaf)) return a;
      const container = txNode(tx, parent);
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
      if (b.offset > a.offset) {
        tx.deleteText(a.path, a.offset, b.offset - a.offset, root);
      }
      if (
        mode === 'delete' &&
        !full &&
        isElementNode(container) &&
        schema().isInline(container) &&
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
    const start = txNode(tx, a.path);
    const startBlock = a.path.length === 2 ? txNode(tx, [a.path[0]]) : null;
    if (
      b.path[0] > a.path[0] &&
      !b.offset &&
      zeroRest(b.path) &&
      !a.offset &&
      a.path.length === 2 &&
      !a.path[1] &&
      isTextNode(start) &&
      isElementNode(startBlock) &&
      noPrefix
    ) {
      if (start.text.length) tx.deleteText(a.path, 0, start.text.length, root);
      if (startBlock.children.length > 1) {
        tx.removeNodes([a.path[0]], 1, startBlock.children.length - 1, root);
      }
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
    for (let i = b.path.length - 1; i > common; i -= 1) {
      if (b.path[i]) tx.removeNodes(b.path.slice(0, i), 0, b.path[i], root);
    }
    for (let i = a.path.length - 1; i > common; i -= 1) {
      const parent = a.path.slice(0, i);
      const n = txNode(tx, parent);
      const count = isElementNode(n) ? n.children.length - a.path[i] - 1 : 0;
      if (count > 0) tx.removeNodes(parent, a.path[i] + 1, count, root);
    }
    const gap = b.path[common] - a.path[common] - 1;
    if (gap > 0) {
      tx.removeNodes(a.path.slice(0, common), a.path[common] + 1, gap, root);
    }
    const left = blockPath(a.path, tx);
    const nextRight = nextSib(left);
    if (left.length === common + 1) {
      if (canJoin(left, nextRight, tx)) {
        tx.joinNodes(nextRight, root);
      } else if (isVoid(txNode(tx, nextRight))) {
        dropAt(tx, nextRight);
      } else if (isVoid(txNode(tx, left))) {
        dropAt(tx, left);
        const kept = txNode(tx, left);
        if (isElementNode(kept)) return firstLeaf(kept.children, left);
      }
    }
    const siblingPath = nextSib(a.path);
    const before = txNode(tx, a.path);
    const after = txNode(tx, siblingPath);
    if (
      isTextNode(before) &&
      isTextNode(after) &&
      sameTextLeafMarks(before, after)
    ) {
      if (after.text) {
        tx.insertText(a.path, before.text.length, after.text, root);
      }
      dropAt(tx, siblingPath);
    }
    return a;
  };

  const applyRules = (
    point: Point,
    trigger: 'beforeInsert' | 'break' | 'insert' | 'paste',
    text: string
  ) => {
    if (!editor.kit.inputRules.length) return false;
    const leaf = atNode(point.path);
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
  const semOpts = (origin: string, merge?: boolean) => ({
    merge,
    origin,
    tags: ['semantic-command'],
  });

  const edit = (
    sel: TextSelection,
    text: string,
    origin: string,
    provisional = false
  ) => {
    if (readOnly || destroyed || locked(sel)) return false;
    const typing =
      origin === 'input:insertText' || origin === 'input:compositionEnd';
    const collapsed = isCollapsedSelection(sel);
    if (typing && collapsed && applyRules(sel.focus, 'beforeInsert', text)) {
      sync();
      return true;
    }
    const controls = EDITOR_INTERNALS.get(editor);
    let marks =
      typing || text === '\n'
        ? (EDITOR_INTERNALS.get(
            controls?.parentEditor ?? editor
          )?.getStoredMarks?.() ?? null)
        : null;
    const initialMarks = marks;
    const committed = editor.tx(
      (tx) => {
        if (lease.active) tx.tags.add(DEFER_COMPOSITION_MERGE_TAG);
        if (origin === 'clipboard:paste') tx.tags.add('paste');
        if (feats().applyModelEdit?.(editor, tx, sel, text, origin, root)) {
          return;
        }
        let pt = collapsed
          ? sel.anchor
          : erase(tx, sel, text ? 'replace' : 'delete');
        if (
          collapsed &&
          typing &&
          feats().insertTextExitingInlineLink?.(tx, pt, text, inputContext)
        ) {
          return;
        }
        if (typing && !collapsed && !marks) {
          marks = leafMarks(txNode(tx, pt.path));
        }
        const txApi = tx as {
          readonly break?: { readonly insert?: (o?: unknown) => unknown };
          readonly text?: {
            readonly insert?: (t: string, o?: unknown) => unknown;
          };
        };
        const moveFromTx = () => {
          const m = tx.selection();
          if (m?.kind === 'text') pt = m.focus;
        };
        const lines =
          origin === 'input:insertLineBreak' || typing
            ? [text]
            : text.replaceAll('\r\n', '\n').split('\n');
        for (const [i, line] of lines.entries()) {
          if (i) {
            const leaf = txNode(tx, pt.path);
            if (
              origin === 'input:insertParagraph' &&
              isTextNode(leaf) &&
              leaf.text[pt.offset] === '\n'
            ) {
              tx.deleteText(pt.path, pt.offset, 1, root);
            }
            if (txApi.break?.insert) {
              txApi.break.insert({ at: pt, root });
              moveFromTx();
            } else {
              tx.splitNode(pt.path, pt.offset, undefined, root);
              let splitAt = parentOf(pt.path);
              while (splitAt.length > 1) {
                const n = txNode(tx, splitAt);
                if (
                  isElementNode(n) &&
                  !isInlineTypeName(n.type, schema().isInline)
                ) {
                  break;
                }
                const idx = (splitAt.at(-1) ?? 0) + 1;
                splitAt = parentOf(splitAt);
                tx.splitNode(splitAt, idx, undefined, root);
              }
              const nextPath = [
                ...parentOf(splitAt),
                (splitAt.at(-1) ?? 0) + 1,
              ];
              const nextBlock = txNode(tx, nextPath);
              pt = {
                offset: 0,
                path: isElementNode(nextBlock)
                  ? findFirstLeafPath(nextBlock.children, nextPath)
                  : [...nextPath, 0],
              };
            }
          }
          if (line) {
            setCaret(tx, pt);
            const activeMarks = marks;
            if (marks) {
              tx.setStoredMarks(marks);
              marks = null;
            }
            if (txApi.text?.insert) {
              txApi.text.insert(line, { root });
              moveFromTx();
            } else {
              const curLeaf = activeMarks ? txNode(tx, pt.path) : null;
              if (activeMarks && isTextNode(curLeaf)) {
                if (!curLeaf.text) {
                  tx.insertText(pt.path, 0, line, root);
                  tx.setLeafMarks(pt.path, activeMarks, root);
                  pt = { offset: line.length, path: pt.path };
                } else {
                  const parent = parentOf(pt.path);
                  const idx = pt.path.at(-1) ?? 0;
                  const at =
                    pt.offset > 0 && pt.offset < curLeaf.text.length
                      ? (tx.splitNode(pt.path, pt.offset, undefined, root),
                        idx + 1)
                      : idx + Number(pt.offset > 0);
                  tx.insertNodes(
                    parent,
                    at,
                    [{ ...activeMarks, text: line }],
                    root
                  );
                  pt = { offset: line.length, path: [...parent, at] };
                }
                tx.setStoredMarks(null);
              } else {
                tx.insertText(pt.path, pt.offset, line, root);
                pt = { offset: pt.offset + line.length, path: pt.path };
              }
              setCaret(tx, pt);
            }
          }
        }
        const active = txNode(tx, pt.path);
        const carry =
          !text || text === '\n' ? leafMarks(atNode(sel.anchor.path)) : null;
        if (!text || text === '\n') {
          setCaret(tx, pt);
          if (carry) {
            if (!text && android && !pathEquals(sel.anchor.path, pt.path)) {
              tx.setStoredMarks(carry);
            } else if (isTextNode(active) && !active.text) {
              tx.setLeafMarks(
                pt.path,
                Object.fromEntries(
                  Object.keys(carry).map((k) => [k, undefined])
                ),
                root
              );
              tx.setStoredMarks(carry);
            }
          }
          if (initialMarks && text === '\n') tx.setStoredMarks(initialMarks);
        }
      },
      semOpts(
        origin === 'input:compositionStart' ? 'input:compositionEnd' : origin,
        origin === 'input:compositionEnd'
          ? compositionReplaced
          : origin === 'input:insertText' && collapsed
            ? undefined
            : false
      )
    );
    if (android && typing) keyboard?.reveal();
    if (inCommand) return true;
    if (provisional && committed) {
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
    return Boolean(committed);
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
      semOpts(
        origin,
        origin === 'input:compositionEnd' ? compositionReplaced : undefined
      )
    );
    const pt = selection()?.focus;
    if (committed && pt && name === 'insertText') applyRules(pt, 'insert', '');
    sync();
    return Boolean(committed);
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
      const pt = composing
        ? feats().compositionPoint?.(editor, sel.focus, text, root)
        : null;
      if (pt) at = range(pt);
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
          semOpts(origin, composing ? compositionReplaced : undefined)
        );
        sync();
        return Boolean(committed);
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

  const removeDefault = (sel: TextSelection, type: string): void => {
    const forward = type.endsWith('Forward');
    const origin = `input:${type}`;
    if (!isCollapsedSelection(sel)) {
      edit(sel, '', origin);
      return;
    }
    if (type === 'deleteByCut' || type === 'deleteByDrag') return;
    let p = sel.focus;
    let leaf = atNode(p.path);
    if (!isTextNode(leaf)) return;
    const runTx = (fn: (tx: Transaction) => void, force = false) =>
      txSync(fn, origin, { force });
    const sc = schema();
    if (forward ? p.offset === leaf.text.length : !p.offset) {
      const owner = atNode(parentOf(p.path));
      if (!leaf.text && isInline(owner) && !voidAt(p)) {
        runTx((tx) => removeInlineAt(tx, parentOf(p.path), p));
        return;
      }
      const other = adjacent(p, forward);
      if (
        !other ||
        (p.path[0] !== other.path[0] && hiddenBoundary(other.path[0]))
      ) {
        return;
      }
      const parent = parentOf(other.path);
      const node = atNode(parent);
      if (
        isInline(node) &&
        (sc.isVoid(node as ElementNode) ||
          sc.getElementBehavior(node as ElementNode).readOnly)
      ) {
        if (isLocked(p)) return;
        runTx((tx) => removeInlineAt(tx, parent, p));
        return;
      }
      if (isLocked(other)) return;
      if (voidAt(other) && other.path.length === 2) {
        const block = atNode([p.path[0]]);
        runTx((tx) => {
          if (
            isTextNode(leaf) &&
            !leaf.text &&
            p.path.length === 2 &&
            isElementNode(block) &&
            block.children.length === 1
          ) {
            tx.removeNodes([], p.path[0], 1, root);
            setCaret(tx, {
              offset: 0,
              path: [Math.min(p.path[0], other.path[0]), 0],
            });
          } else {
            tx.setSelection(
              isObjectBlock(editor, node)
                ? objectSelection(parent)
                : range(other)
            );
          }
        });
        return;
      }
      if (!pathEquals(blockPath(other.path), blockPath(p.path))) {
        const [left, right] = forward ? [p, other] : [other, p];
        const [lp, rp] = [blockPath(left.path), blockPath(right.path)];
        const [tail, after] = [atNode(lp), atNode(rp)];
        const isTail = lp.length > 1 && rp.length === 1 && lp[0] + 1 === rp[0];
        if (isTail) {
          if (
            isElementNode(tail) &&
            sc.element(tail.type)?.structure?.role === 'cell'
          ) {
            runTx((tx) => {
              if (
                !forward &&
                isElementNode(after) &&
                after.children.length === 1 &&
                isTextNode(leaf) &&
                !leaf.text
              ) {
                tx.removeNodes([], rp[0], 1, root);
              }
              setCaret(tx, left);
            }, true);
          } else {
            runTx((tx) => {
              if (!canJoin(lp, lp, tx) || !canJoin(rp, rp, tx)) return;
              const dest = nextSib(lp);
              tx.moveNode(rp, dest, root);
              tx.joinNodes(dest, root);
              setCaret(tx, left);
            });
          }
          return;
        }
        if (pathEquals(parentOf(lp), parentOf(rp))) {
          const rl = atNode(right.path);
          if (
            forward &&
            isTextNode(rl) &&
            !right.offset &&
            rl.text.includes('\n') &&
            isElementNode(tail) &&
            isElementNode(after) &&
            !sc.element(tail.type)?.isolating &&
            !sc.element(after.type)?.isolating
          ) {
            const n = rl.text.indexOf('\n');
            runTx((tx) => {
              if (n) {
                tx.insertText(
                  left.path,
                  left.offset,
                  rl.text.slice(0, n),
                  root
                );
              }
              tx.deleteText(right.path, 0, n + 1, root);
              setCaret(tx, left);
            });
          } else {
            runTx((tx) => {
              if (!canJoin(lp, rp, tx)) return;
              if (!forward && tx.text?.deleteBackward) {
                tx.setSelection(sel);
                tx.text.deleteBackward({ root });
              } else {
                tx.joinNodes(rp, root);
                setCaret(tx, left);
              }
            });
          }
        }
        return;
      }
      p = other;
      leaf = atNode(p.path);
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
    edit(range(p, { offset, path: p.path }), '', origin);
  };

  const remove = (sel: TextSelection, type: string) =>
    command(
      'delete',
      {
        at: isCollapsedSelection(sel) ? undefined : sel,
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

  const clearKey = () => {
    clearTimeout(timer);
    unidentified = false;
    pendingDelete = undefined;
  };
  const reset = () => {
    clearKey();
    slotView.unpinBlock?.(lease.blockIndex, 'composition');
    resetCompositionLease(lease);
    nativeInsert = null;
    nativeDelete = undefined;
    dragSource = undefined;
    pointerFocus = 'none';
  };

  const startComposition = (event: Event) => {
    if (readOnly || lease.active || curSel()?.kind === 'node') return;
    const current = selection();
    pendingComposition =
      current && !isCollapsedSelection(current) ? current : null;
    compositionReplaced = Boolean(
      pendingComposition &&
      event.isTrusted &&
      !pathEquals(
        pendingComposition.anchor.path,
        pendingComposition.focus.path
      ) &&
      edit(pendingComposition, '', 'input:compositionStart')
    );
    if (compositionReplaced) pendingComposition = null;
    const block = getBlock(0);
    const p =
      activeSel()?.focus ??
      (isElementNode(block) ? firstLeaf(block.children, [0]) : null);
    if (!p) return;
    if (mobile) keyboard?.reveal();
    beginComposition(lease, p);
    slotView.pinBlock?.(lease.blockIndex, 'composition');
  };

  const untrack = editor.subscribe((commit) => {
    if (!lease.active || !lease.startPoint) return;
    for (const step of commit.steps) {
      if (!lease.startPoint) break;
      const mapped = mapPoint(lease.startPoint, step, root);
      lease.startPoint = mapped;
      if (mapped && mapped.path[0] !== lease.blockIndex) {
        slotView.unpinBlock?.(lease.blockIndex, 'composition');
        lease.blockIndex = mapped.path[0];
        slotView.pinBlock?.(lease.blockIndex, 'composition');
      }
      if (pendingComposition) {
        const a = mapPoint(pendingComposition.anchor, step, root);
        pendingComposition =
          a && lease.startPoint ? range(a, lease.startPoint) : null;
      }
    }
  });

  const finish = (event: Event) => {
    if (!lease.active) {
      if (curSel()?.kind === 'node') {
        const pt = readSelection()?.anchor;
        if (pt) repair(pt.path[0]);
        clearEditableSel();
      }
      return;
    }
    const rawData = (event as CompositionEvent).data;
    const data =
      rawData === '' ? lease.committedData : (rawData ?? lease.bufferedData);
    const sel =
      pendingComposition ??
      (lease.startPoint ? range(lease.startPoint) : selection());
    pendingComposition = null;
    terminalText = data;
    const i = lease.blockIndex;
    reset();
    lease.lastEndAt = Date.now();
    if (data && sel) insert(sel, data, 'input:compositionEnd');
    repair(i);
    sync(undefined, true);
    if (ios) observer.flushSoon(20);
  };

  const onStaleComposition = (idx: number) => {
    slotView.unpinBlock?.(idx, 'composition');
    if (idx >= 0) repair(idx);
    sync(undefined, true);
  };

  const isStructuralDeleteBoundary = (sel: TextSelection, forward: boolean) => {
    if (!isCollapsedSelection(sel)) return true;
    const p = sel.focus;
    const leaf = atNode(p.path);
    if (!isTextNode(leaf)) return true;
    if (p.offset !== (forward ? leaf.text.length : 0)) return false;
    const other = adjacent(p, forward);
    return (
      !other ||
      !pathEquals(blockPath(other.path), blockPath(p.path)) ||
      voidAt(p) ||
      voidAt(other) ||
      isInline(atNode(parentOf(p.path))) ||
      isInline(atNode(parentOf(other.path)))
    );
  };

  const prevent = (ev: Event) => {
    // native-override: editor model handles or blocks this native input event
    ev.preventDefault();
  };

  const insertBreak = (sel: TextSelection, soft: boolean, ev: Event) => {
    prevent(ev);
    if (!soft && applyRules(sel.focus, 'break', '\n')) return;
    const origin = soft ? 'input:insertLineBreak' : 'input:insertParagraph';
    command(soft ? 'insertSoftBreak' : 'insertBreak', {}, origin, () =>
      edit(sel, '\n', origin)
    );
  };

  const before = (raw: Event) => {
    const event = raw as InputEvent;
    const type = event.inputType;
    if (event.defaultPrevented || isForeignEvent(event)) return;
    clearStaleComposition(event, lease, onStaleComposition);
    if (type === 'insertFromPaste' && transfer) {
      prevent(event);
      if (event.isTrusted) transfer.onBeforePaste?.();
      return;
    }
    const current = curSel();
    if (!lease.active && current?.kind !== 'node') claimCaret();
    if (
      readOnly ||
      (current?.kind === 'node' && type.includes('Composition')) ||
      (current?.kind === 'text' && locked(current))
    ) {
      prevent(event);
      return;
    }
    if (type === 'historyUndo' || type === 'historyRedo') {
      prevent(event);
      replayHistory(editor, type === 'historyRedo');
      sync();
      return;
    }
    const terminal = terminalText;
    terminalText = null;
    if (
      !lease.active &&
      (type === 'insertFromComposition' ||
        (!type && terminal && event.data === terminal))
    ) {
      prevent(event);
      return;
    }
    if (
      !lease.active &&
      !slotView.isVirtualized &&
      editable.isConnected &&
      (anchorNode || getActiveElement(doc) === editable) &&
      current?.kind === 'text' &&
      !voidAt(current.focus) &&
      !domSel()?.rangeCount
    ) {
      return;
    }
    const storedMarks = EDITOR_INTERNALS.get(editor)?.getStoredMarks?.();
    const reqModel = Boolean(feats().requireModelInput?.(editor));
    if (
      !lease.active &&
      getActiveElement(doc) === editable &&
      !storedMarks &&
      !reqModel &&
      (!current || (current.kind === 'text' && !voidAt(current.focus)))
    ) {
      importSelection();
    }
    const sel = activeSel();
    if (
      handleBeforeInputIme(event, lease, {
        getActiveTextPoint: () => sel?.focus ?? null,
        slotView,
      })
    ) {
      return;
    }
    if (lease.active) {
      if (
        (type === 'insertFromComposition' || type === 'insertText') &&
        event.data != null
      ) {
        lease.bufferedData = event.data;
        lease.committedData = event.data;
      }
      return;
    }
    if (!sel || (current && current.kind !== 'text')) {
      const apply = feats().applyModelEdit;
      if (
        (apply || current?.kind === 'node') &&
        /^(?:delete|insert)/.test(type)
      ) {
        prevent(event);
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
              tx.slice?.replace(
                { content: [mkPara(text)], openEnd: 0, openStart: 0 },
                { root }
              );
            }
          },
          { origin }
        );
      }
      return;
    }
    if (type === 'insertText' && !event.cancelable) {
      nativeInsert = sel;
      return;
    }
    const runControlled = (fn: () => void) => {
      prevent(event);
      fn();
    };
    const sameBlock = (tp: readonly [Point, Point], matchAnchor = false) =>
      pathEquals(blockPath(tp[0].path), blockPath(tp[1].path)) ||
      (android &&
        !editor.lastCommit()?.docChanged &&
        (!matchAnchor || !comparePoints(tp[0], sel.anchor)));
    const collapsed = isCollapsedSelection(sel);
    if (type.startsWith('delete')) {
      const tp =
        collapsed && !unidentified && /^delete(?:Content|Word)|Line/.test(type)
          ? targetPoints(event)
          : null;
      const target =
        tp &&
        !isLocked(tp[0]) &&
        !isLocked(tp[1]) &&
        comparePoints(tp[0], tp[1]) &&
        !(
          tp[0].path.length !== tp[1].path.length &&
          type.startsWith('deleteContent')
        ) &&
        sameBlock(tp, true)
          ? deletionTarget(range(tp[0], tp[1]), type, atNode)
          : null;
      if (target) {
        if (event.cancelable) runControlled(() => remove(target, type));
        else {
          prevent(event);
          nativeDelete = () => remove(target, type);
        }
      } else if (
        unidentified &&
        (type === 'deleteContentBackward' || type === 'deleteWordBackward')
      ) {
        prevent(event);
        clearKey();
        pendingDelete = () => {
          clearKey();
          if (!destroyed && !readOnly && selection() === sel) remove(sel, type);
        };
        timer = setTimeout(pendingDelete, 80);
      } else {
        runControlled(() => remove(sel, type));
      }
    } else if (type.startsWith('insert')) {
      if (type === 'insertParagraph' || type === 'insertLineBreak') {
        insertBreak(sel, type === 'insertLineBreak', event);
      } else if (type === 'insertTranspose' && collapsed) {
        const { offset, path } = sel.focus;
        const leaf = atNode(path);
        if (!isTextNode(leaf) || offset < 1 || leaf.text.length < 2) {
          prevent(event);
          return;
        }
        const end = Math.min(
          offset + codePointStep(leaf.text, offset, true),
          leaf.text.length
        );
        const mid = end - codePointStep(leaf.text, end, false);
        const start = mid - codePointStep(leaf.text, mid, false);
        runControlled(() =>
          edit(
            range({ offset: start, path }, { offset: end, path }),
            leaf.text.slice(mid, end) + leaf.text.slice(start, mid),
            'input:insertTranspose'
          )
        );
      } else {
        const rep = type === 'insertReplacementText';
        const data = rep
          ? (event.data ?? event.dataTransfer?.getData('text/plain') ?? '')
          : event.data;
        if (!rep && !data) {
          prevent(event);
          return;
        }
        const text = data ?? '';
        const tp = targetPoints(event);
        const replace =
          tp &&
          (rep ||
            (sameBlock(tp) &&
              collapsed &&
              (comparePoints(tp[0], tp[1]) ||
                (pathEquals(tp[0].path, sel.focus.path) && !event.isTrusted))))
            ? range(tp[0], tp[1])
            : sel;
        runControlled(() => {
          if (rep) {
            if (!edit(replace, text, 'dom:autocorrect')) {
              repair(replace.focus.path[0] ?? 0);
            }
          } else insert(replace, text);
        });
      }
    }
  };

  const inputContext = {
    commitCollapsedSelection: setCaret,
    doc,
    editable,
    editor,
    findEnclosingBlockEl,
    foreignSurfaces,
    fromDOMPoint,
    getActiveSelection: activeSel,
    getBlock,
    getDomSel: domSel,
    getSelectionHintIdx: () => activeSel()?.focus.path[0],
    getUploadSubmitFn: () => feats().getUploadSubmitFn?.(editor) ?? null,
    inEditable,
    isCollapsedSelection,
    isForeign,
    isInsideNestedEditorRoot,
    isReadOnly: () => readOnly,
    isSchemaInline: (type: string) => schema().isInline(type),
    isSetRoot,
    readDOMSelectionRange,
    readNode: atNode,
    root,
    slotView,
    syncSelectionToDOM: sync,
    toDOMPoint,
    withRoot: (point: Point) => (root ? { ...point, root } : point),
  };

  const keydown = (raw: Event) => {
    const event = raw as KeyboardEvent;
    const { altKey, ctrlKey, isTrusted, key, metaKey, shiftKey } = event;
    const foreign = isForeignEvent(event);
    const isNavKey = /^(Arrow|Home|End)/.test(key);
    if (!foreign) {
      // oxlint-disable-next-line typescript/no-deprecated -- keyCode 229 is the cross-browser IME sentinel.
      if (!event.isComposing && event.keyCode !== 229) {
        clearStaleComposition(event, lease, onStaleComposition);
        if (canImportSelection() && observer.readSelection()) {
          importSelection(true);
        }
      }
      if (isPostCompositionEnterGuard(event, lease, safari)) {
        prevent(event);
        return;
      }
      if (!lease.active && !event.defaultPrevented) claimCaret();
      if (
        runEditableKeyDownHandler(
          editable,
          event,
          editor,
          readOnly,
          lease.active
        ) ||
        isMobileAutocapitalizeShift(event, mobile)
      ) {
        return;
      }
      if (isNavKey) claims?.openKeyGesture();
      if (android && key === 'Control') ctrl = true;
      unidentified = android && (ctrlKey || ctrl) && key === 'Unidentified';
    }
    const redo = historyKey(event);
    if (
      !readOnly &&
      redo !== undefined &&
      (!foreign || (!event.defaultPrevented && !lease.active)) &&
      (android || replayHistory(editor, redo))
    ) {
      prevent(event);
      if (!android) sync();
      return;
    }
    if (foreign) return;
    const keyLower = key?.toLowerCase() ?? '';
    const lineKey =
      ctrlKey &&
      !metaKey &&
      !altKey &&
      !android &&
      (keyLower === 'a' || keyLower === 'e') &&
      usesAppleDOMHotkeys(doc);
    if (!lineKey && (ctrlKey || metaKey) && !altKey && keyLower === 'a') {
      const blocks = editor.read.children(root);
      const idx = isSetRoot() ? activeSel()?.focus.path[0] : undefined;
      const last = idx === undefined ? blocks.at(-1) : blocks[idx];
      if (!last) return;
      prevent(event);
      txSync(
        (tx) =>
          tx.setSelection(
            range(
              idx === undefined
                ? firstLeaf(blocks)
                : firstLeaf(last.children, [idx]),
              findLastLeafPoint(last, [idx ?? blocks.length - 1])
            )
          ),
        'input:selectAll',
        { force: true, save: false }
      );
      return;
    }
    const current = curSel();
    const sel =
      isTrusted &&
      current?.kind === 'text' &&
      (key === 'ArrowRight' || key === 'ArrowLeft') &&
      !projectedSelection()
        ? (readSelection() ?? selection())
        : activeSel();
    const back = key === 'Backspace';
    const del = key === 'Delete';
    if (back || del) {
      if (sel && locked(sel)) {
        prevent(event);
        return;
      }
      if (
        !readOnly &&
        (current?.kind === 'node' ||
          (sel && isCollapsedSelection(sel) && voidAt(sel.focus)))
      ) {
        prevent(event);
        const origin = back
          ? 'input:deleteContentBackward'
          : 'input:deleteContentForward';
        txSync((tx) => {
          if (feats().applyModelEdit?.(editor, tx, current, '', origin, root)) {
            return;
          }
          if (current?.kind === 'node') {
            tx.nodes?.remove({ at: current });
            return;
          }
          if (!sel) return;
          const path = parentOf(sel.focus.path);
          if (path.length > 1) removeInlineAt(tx, path, sel.focus);
          else {
            const pt = adjacent(sel.focus, !back) ?? adjacent(sel.focus, back);
            tx.removeNodes([], path[0], 1, root);
            if (pt) {
              setCaret(tx, {
                ...pt,
                path: [
                  pt.path[0] - Number(pt.path[0] > path[0]),
                  ...pt.path.slice(1),
                ],
              });
            }
          }
        }, origin);
        return;
      }
    }
    const objArrow = () =>
      feats().objectArrow?.(inputContext, event, current, sel, blockPath);
    if (!sel) {
      objArrow();
      return;
    }
    const plain = !altKey && !metaKey && !ctrlKey;
    if (
      !readOnly &&
      key === 'Enter' &&
      plain &&
      sel.focus.path.length === 2 &&
      voidAt(sel.focus)
    ) {
      prevent(event);
      txSync(
        (tx) => {
          const i = sel.focus.path[0] + 1;
          tx.insertNodes([], i, [mkPara()], root);
          setCaret(tx, { offset: 0, path: [i, 0] });
        },
        'input:insertParagraph',
        { force: true }
      );
      return;
    }
    if (!readOnly && ctrlKey && !metaKey && !altKey && key === 'o') {
      prevent(event);
      editor.tx(
        (tx) => {
          edit(sel, '\n', 'input:insertParagraph');
          tx.setSelection(sel);
        },
        { origin: 'input:insertParagraph' }
      );
      return;
    }
    if (feats().table?.handleTableKeyDown(inputContext, event)) return;
    if (objArrow()) return;
    const navCommit = (pt: Point) =>
      commitSelection(
        range(shiftKey ? sel.anchor : pt, pt),
        true,
        'input:navigation'
      );
    const collapsed = isCollapsedSelection(sel);
    const navDir =
      plain && (key === 'ArrowLeft' || key === 'ArrowRight') ? key : null;
    if (navDir !== lastNavDir) {
      lastNavDir = navDir;
      prevNavPoint = null;
      prevPrevNavPoint = null;
    }
    if (isNavKey && !isSetRoot() && (shiftKey || collapsed)) {
      let next = navigationPoint(
        editor,
        event,
        sel.focus,
        adjacent,
        root,
        slotView.isVirtualized,
        (x, y) => posAtCoords(editable, getBlock, x, y)
      );
      if (next && navDir) {
        next = resolveBounceFreeMotion(sel.focus, next, prevPrevNavPoint, () =>
          adjacent(sel.focus, navDir === 'ArrowRight')
        );
        prevPrevNavPoint = prevNavPoint;
        prevNavPoint = sel.focus;
      }
      if (next) {
        prevent(event);
        if (
          shiftKey &&
          collapsed &&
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
        navCommit(next);
        return;
      }
    }
    if (metaKey && !readOnly && (del || back)) {
      prevent(event);
      const dom = domSel();
      if (dom && collapsed) {
        modifyDOMSelection(
          dom,
          'extend',
          del ? 'forward' : 'backward',
          'lineboundary'
        );
      }
      remove(
        readSelection() ?? sel,
        del ? 'deleteSoftLineForward' : 'deleteSoftLineBackward'
      );
      return;
    }
    if (lineKey || key === 'Home' || key === 'End') {
      prevent(event);
      const edge = lineEdge(
        editor,
        domSel(),
        sel.focus,
        slotView.getBlockElement(sel.focus.path[0]),
        shiftKey,
        key === 'End' || keyLower === 'e',
        adjacent,
        blockPath,
        root
      );
      if (edge) navCommit(edge);
      else importSelection();
      return;
    }
    if (!readOnly && plain) {
      const desktop = !mobile && !lease.active && !isComposingKeyEvent(event);
      if (
        key === 'Enter' &&
        (desktop
          ? shiftKey || !voidAt(sel.focus)
          : !isTrusted && !voidAt(sel.focus))
      ) {
        insertBreak(sel, shiftKey, event);
      } else if (
        (back || del) &&
        ((desktop && !shiftKey && isStructuralDeleteBoundary(sel, del)) ||
          (!isTrusted && !voidAt(sel.focus)))
      ) {
        prevent(event);
        remove(sel, del ? 'deleteContentForward' : 'deleteContentBackward');
      }
    }
  };

  const paste = (event: Event) => {
    if (event.defaultPrevented || isForeignEvent(event)) return;
    const data = (event as ClipboardEvent).clipboardData;
    if (!data) return;
    // native-override: decode structured clipboard formats and files through editor paste pipeline
    event.preventDefault();
    if (readOnly) return;
    const clipboard = editor.api.dom?.clipboard;
    const sel = activeSel();
    const text = data.getData('text/plain');
    const upload = data.files?.length && feats().getUploadSubmitFn?.(editor);
    const inserted = Boolean(
      upload
        ? upload(data.files, { replaceEmpty: true })
        : !sel && editor.read.blockCount(root) === 0 && text
          ? editor.tx(
              (tx) => {
                tx.tags.add('paste');
                tx.insertNodes([], 0, [mkPara(text)], root);
                setCaret(tx, { offset: text.length, path: [0, 0] });
              },
              { merge: false, origin: 'clipboard:paste' }
            )
          : clipboard?.insertData
            ? clipboard.insertData(data)
            : text &&
              sel &&
              edit(
                sel,
                text,
                'clipboard:paste',
                !isCollapsedSelection(sel) &&
                  !data.types &&
                  Boolean(data.getData('text/html'))
              )
    );
    liveOpts.onPasteResult?.({ diagnostics: [], inserted });
    sync();
  };

  const copy = (event: Event) => {
    const data = (event as ClipboardEvent).clipboardData;
    const current = curSel();
    const sel = activeSel();
    const nodeSel = current?.kind === 'node' && current.paths.length > 0;
    if (
      !data ||
      event.defaultPrevented ||
      isForeignEvent(event) ||
      (!nodeSel && (!sel || isCollapsedSelection(sel)))
    ) {
      return;
    }
    // native-override: serialize structured editor slice and fragment metadata onto clipboard
    event.preventDefault();
    const cb = editor.api.dom?.clipboard;
    if (cb?.writeSelection) cb.writeSelection(data);
    else if (sel) {
      const [a, b] = orderedSelectionPoints(sel);
      const walk = (n: Descendant, p: Path): string =>
        isTextNode(n)
          ? comparePoints({ offset: n.text.length, path: p }, a) < 0 ||
            comparePoints({ offset: 0, path: p }, b) > 0
            ? ''
            : n.text.slice(
                pathEquals(p, a.path) ? a.offset : 0,
                pathEquals(p, b.path) ? b.offset : undefined
              )
          : n.children.map((c, i) => walk(c, [...p, i])).join('');
      const out: string[] = [];
      for (let i = a.path[0]; i <= b.path[0]; i++) {
        const bk = getBlock(i);
        out.push(bk ? walk(bk, [i]) : '');
      }
      data.setData('text/plain', out.join('\n'));
    }
    if (event.type === 'cut' && !readOnly) {
      if (nodeSel) {
        txSync((tx) => tx.nodes?.remove({ at: current }), 'clipboard:cut');
      } else if (sel) edit(sel, '', 'clipboard:cut');
    }
  };

  const index = (ev: Event) => {
    const t = getComposedEventTarget(ev);
    return t instanceof Node
      ? findEnclosingBlockEl(editable, t)?.__edBlockIdx
      : undefined;
  };

  const desktopDrag = createDesktopDragTracker(
    (e) =>
      projectedSelection() ||
      editable.querySelector(
        '[data-editor-content-root-key],[data-editor-root-structure="set"]'
      ) !== null
        ? null
        : posAtCoords(editable, getBlock, e.clientX, e.clientY),
    (a, b) => commitSelection(range(a, b), true)
  );

  const handlers: Record<string, EventListener> = {
    beforeinput: before,
    blur: () => {
      pointerFocus = 'none';
    },
    click: (ev) => {
      pointerFocus = 'none';
      const target = getComposedEventTarget(ev);
      if (isForeign(target)) return;
      if (
        ev.isTrusted &&
        !ev.defaultPrevented &&
        feats().requireModelInput?.(editor)
      ) {
        importSelection();
      }
      if (
        curSel()?.kind === 'node' &&
        !ev.defaultPrevented &&
        !(target as Element | null)?.closest?.(
          'button,[contenteditable="false"],[data-editor-void]'
        )
      ) {
        const next = readSelection();
        if (next && !voidAt(next.focus)) commitSelection(next);
      }
      if (!liveOpts.onSemanticClick) return;
      for (
        let el = target as HTMLElement | null;
        el && el !== editable;
        el = el.parentElement
      ) {
        for (const attrName of SEMANTIC_ATTRS) {
          const attrValue = el.getAttribute?.(attrName);
          if (attrValue != null) {
            liveOpts.onSemanticClick({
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
    compositionend: finish,
    compositionstart: startComposition,
    compositionupdate: (ev) => {
      lease.bufferedData = (ev as CompositionEvent).data;
    },
    copy,
    cut: copy,
    dragend: () => {
      dragSource = undefined;
    },
    dragover: (ev) => {
      if (
        dragSource !== undefined ||
        (!readOnly &&
          !isForeignEvent(ev) &&
          (ev as DragEvent).dataTransfer?.types.includes('Files') &&
          inputContext.getUploadSubmitFn())
      ) {
        // native-override: allow block drag reorder or file upload drop onto editable surface
        ev.preventDefault();
      }
    },
    dragstart: (ev) => {
      if (options.dragRuntime || editor.kit.slots.has('dragRuntime')) {
        options.dragSession?.handleDragStart(ev as DragEvent);
      } else if (!readOnly) dragSource = index(ev);
    },
    drop: (ev) => {
      const from = dragSource;
      dragSource = undefined;
      if (readOnly || ev.defaultPrevented || isForeignEvent(ev)) return;
      const drag = ev as DragEvent;
      if (
        drag.dataTransfer?.files?.length &&
        feats().handleDroppedFilesUpload?.(
          inputContext,
          ev,
          drag,
          drag,
          drag.dataTransfer.files
        )
      ) {
        return;
      }
      const to = index(ev);
      if (from === undefined || to === undefined || from === to) return;
      // native-override: commit dragged block reorder in model instead of browser text drop
      ev.preventDefault();
      editor.tx((tx) => tx.moveNode([from], [from < to ? to - 1 : to], root), {
        origin: 'input:drop',
      });
    },
    focus: () => {
      observer.noteFocus();
      const pressed = isPointerPressed();
      pointerFocus = 'none';
      if (pressed) return;
      const shown = readSelection();
      if (shown && !isCollapsedSelection(shown)) importSelection();
      else {
        const parked = options.peerViews?.resolveParkedViewCaret(editor);
        sync(undefined, true, parked?.kind === 'text' ? parked : null);
      }
    },
    input: (ev) => {
      if (isForeignEvent(ev)) return;
      if (lease.active) {
        const dom = domSel();
        const tn = dom?.anchorNode;
        if (
          tn?.nodeType === 3 &&
          dom?.isCollapsed &&
          lease.bufferedData &&
          inEditable(tn)
        ) {
          const val = tn.nodeValue ?? '';
          const i =
            (lease.startPoint?.offset ?? 0) + Number(val.startsWith('\uFEFF'));
          const end = i + lease.bufferedData.length;
          if (
            dom.anchorOffset !== end &&
            val.startsWith(lease.bufferedData, i)
          ) {
            observer.ignore(() =>
              writeDOMSelectionPoints(dom, tn, end, tn, end, {
                collapseWhenEqual: true,
              })
            );
          }
        }
        return;
      }
      if (nativeDelete) {
        const fn = nativeDelete;
        nativeDelete = undefined;
        fn();
        return;
      }
      const pending = nativeInsert;
      nativeInsert = null;
      const input = ev as InputEvent;
      if (pending) {
        committingNativeInsert = true;
        try {
          if (
            !input.data ||
            !insert(pending, input.data) ||
            feats().requireModelInput?.(editor)
          ) {
            repair(pending.focus.path[0]);
          }
        } finally {
          committingNativeInsert = false;
        }
        return;
      }
      const sel = selection();
      if (
        !sel ||
        input.isComposing ||
        input.inputType !== 'insertText' ||
        !input.data
      ) {
        return;
      }
      const dom = domSel();
      const leaf = atNode(sel.focus.path);
      const val = dom?.focusNode?.nodeValue;
      const i = (dom?.focusOffset ?? 0) - input.data.length;
      if (
        input.isTrusted ||
        (isTextNode(leaf) &&
          i >= 0 &&
          val === leaf.text.slice(0, i) + input.data + leaf.text.slice(i))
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
    },
    keydown,
    keyup: (ev) => {
      const ke = ev as KeyboardEvent;
      const k = curSel()?.kind;
      if (k === 'grid' || (k === 'node' && ke.key.startsWith('Arrow'))) sync();
      else if (ke.shiftKey && ke.key.startsWith('Arrow')) importSelection();
      const redo =
        android && !lease.active && !readOnly
          ? historyKey(ke, ctrl || Boolean(pendingDelete))
          : undefined;
      if (ke.key === 'Control') ctrl = false;
      if (redo !== undefined) {
        clearKey();
        if (replayHistory(editor, redo)) sync();
      } else if (pendingDelete && ke.key === 'Backspace') pendingDelete();
    },
    mousedown: (ev) => {
      if (!ev.defaultPrevented && !lease.active) {
        if (!feats().mountPointer) claims?.onMouseDown();
        feats().handleCodeBlockPointerDown?.(
          inputContext,
          ev,
          ev as MouseEvent
        );
      }
    },
    paste,
    pointerdown: (ev) => {
      const target = getComposedEventTarget(ev);
      const foreign = isForeign(target);
      const pe = ev as PointerEvent;
      if (foreign || feats().mountPointer || isSetRoot()) return;
      claims?.onPointerDown();
      desktopDrag.onDown(pe);
      const i = index(ev);
      if (
        i == null ||
        (ev as MouseEvent).button !== 0 ||
        ev.defaultPrevented ||
        (target as Element | null)?.closest?.('[data-widget-content]')
      ) {
        return;
      }
      const node = getBlock(i);
      if (!isElementNode(node)) return;
      if (isObjectBlock(editor, node)) {
        commitSelection(objectSelection([i]));
        return;
      }
      if (!isVoid(node)) return;
      if (!readOnly) {
        // native-override: focus editable and select block void in model instead of native text caret
        ev.preventDefault();
        editable.focus({ preventScroll: true });
      }
      commitSelection(
        range(firstLeaf(node.children, [i])),
        readOnly ? undefined : true
      );
    },
  };

  const stages = bindEditorStages(
    editor,
    editable,
    () => {
      transfer?.destroy();
      transfer = feats().mountClipboard?.({
        ...inputContext,
        blockPath,
        compLease: lease,
        deleteSelectionInTx: erase,
        edit,
        getNodeSelectionFocus: () => liveOpts.nodeSelectionFocus,
        getOnPasteResult: () => liveOpts.onPasteResult,
        getSelectionClaims: () => claims,
        isDestroyed: () => destroyed,
        onSelectionChange: importSelection,
        options,
        range,
        runInputRules: (point, trigger = 'insert', text = '') =>
          applyRules(point, trigger, text),
        setCachedDomSel: (node) => {
          anchorNode = node;
        },
      });
      const win = doc.defaultView ?? doc;
      const onWinPointer = (ev: Event) => {
        const t = getComposedEventTarget(ev);
        const hit = t instanceof Node && inEditable(t);
        const touch = (ev as PointerEvent).pointerType === 'touch';
        if (ev.type === 'pointerdown') {
          pointerFocus = hit ? (touch ? 'touch-down' : 'ready') : 'none';
          return;
        }
        desktopDrag.clear();
        pointerFocus =
          ev.type !== 'pointercancel' &&
          touch &&
          hit &&
          pointerFocus === 'touch-down'
            ? 'ready'
            : 'none';
        if (
          ev.type !== 'pointercancel' &&
          hit &&
          ev.isTrusted &&
          !ev.defaultPrevented &&
          !projectedSelection() &&
          !feats().mountPointer
        ) {
          importSelection();
        }
      };
      const native: Listener[] = [
        ...Object.entries(handlers).map(
          ([event, handler]) => [editable, event, handler] as const
        ),
        [
          doc,
          'pointermove',
          (ev) => {
            if (feats().mountPointer) return;
            if (projectedSelection()) {
              desktopDrag.clear();
              return;
            }
            const t = getComposedEventTarget(ev);
            if (t instanceof Node && !inEditable(t)) return;
            desktopDrag.onMove(ev as PointerEvent);
          },
        ],
        [win, 'pointerdown', onWinPointer, true],
        [win, 'pointerup', onWinPointer, true],
        [win, 'pointercancel', onWinPointer, true],
        [doc, 'selectionchange', importSelection],
        [
          doc,
          'keydown',
          (ev) => {
            pointerFocus = 'none';
            if (
              readOnly &&
              (ev.target === doc || isIdle(ev.target)) &&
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
          ([t, e]) =>
            !listeners.some(([lt, le, , c]) => !c && lt === t && le === e)
        ),
      ];
    },
    foreignSurfaces,
    options.stages
  );

  return {
    backend: {
      attach: () => () => {},
      isComposing: () => lease.active,
      kind: 'contenteditable',
      syncSelection: () => sync(),
    },
    captureUnclaimedPress: () =>
      claims?.captureUnclaimedPress(readSelection) ?? false,
    destroy() {
      destroyed = true;
      desktopDrag.clear();
      observer.disconnect();
      keyboard?.destroy();
      stages.destroy();
      untrack();
      transfer?.destroy();
      claims?.destroy();
      reset();
      forgetDOMSelectionRecordWithin(getTreeForEditable(editable), editable);
    },
    ensurePeerTracking: () => claims?.ensureAttached(),
    getCachedSelectionAnchor: () => anchorNode,
    invalidatePendingNativeInsert: () => {
      nativeInsert = null;
      nativeDelete = undefined;
    },
    isCommittingNativeInsert: () => committingNativeInsert,
    isComposing: () => lease.active,
    isPointerPressed,
    markDeferredCompositionBlock(i) {
      if (lease.active && lease.blockIndex === i) lease.deferredResync = true;
    },
    observer,
    onOwnCaretPreserved: () => claims?.onOwnCaretPreserved(),
    onSessionSwapped() {
      reset();
      transfer?.onSessionSwapped();
    },
    syncSelectionToDOM: sync,
    updateHandlers(patch) {
      Object.assign(liveOpts, patch);
      if ('stages' in patch) stages.update(patch.stages);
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
