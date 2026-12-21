import {
  type Commit,
  type Descendant,
  type Editor,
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
import { EDITOR_INTERNALS } from '../../core/commit-pipeline';
import { getEditorPluginRuntime } from '../../core/editor-plugins';
import { definePlugin, type PluginSpec } from '../../core/plugins';
import { mapPoint } from '../../core/step-mapping';
import { invertSteps } from '../../core/steps';
import { extractLeafMarks } from '../../core/tx-utils';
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
  nextSiblingPath,
  nodeFocusTarget,
  orderedSelectionPoints,
  readPointRoot,
  sameTextLeafMarks,
} from '../input-helpers';
import {
  deletionTarget,
  lineEdge,
  navigationPoint,
  removeInlineAndMergeSiblings,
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
  getSelectionForEditable,
  getTreeForEditable,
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
import { insertMarkedText } from './marks';
import { isObjectBlock } from './object-selection';
import { fromDOMPoint } from './points';
import { hasProjectedViewSelection } from './root-state';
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
  readonly matchActiveLease?: (commit: Commit) => number;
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

const LEASE_RE =
  /^(?:insert(?:Text|ReplacementText)|deleteContent(?:Backward|Forward))$/;

type PendingNativeLease = readonly [Text, string, Path];

const isZeroTail = (p: Path, from = 0) => {
  for (let i = from; i < p.length; i += 1) if (p[i] !== 0) return false;
  return true;
};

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
  const ua = doc.defaultView?.navigator.userAgent ?? '';
  const android = /Android/i.test(ua);
  const ios = /iPad|iPhone|iPod/i.test(ua);
  const mobile = android || ios;
  const safari = /Safari/i.test(ua) && !/Chrome|Chromium|Edg|Firefox/i.test(ua);
  const observer = createDOMObserver();
  observer.connect(editable, () => collectShadowRoots(editable));
  const lease = createCompositionLease();
  let pendingLease: PendingNativeLease | null = null;
  let activeLease: NativeEditLease | null = null;
  let leaseTimer: ReturnType<typeof setTimeout> | null = null;
  const endLease = (mode?: 'flush' | 'verify') => {
    const l = activeLease;
    if (leaseTimer !== null) clearTimeout(leaseTimer);
    leaseTimer = null;
    pendingLease = null;
    activeLease = null;
    if (!l || !mode || (l.text.isConnected && l.text.data === l.expect)) return;
    if (mode === 'flush') {
      if (l.text.isConnected) observer.ignore(() => (l.text.data = l.expect));
    } else {
      repair(l.leaf.path[0] ?? 0);
      sync(undefined, true);
    }
  };
  let pressing = false;
  let readOnly = options.readOnly === true;
  const liveOpts = { ...options };
  const keyboard = watchKeyboard(editable, options.scrollContainer);
  let nativeDelete: (() => void) | undefined;
  let nativeInsert: TextSelection | null = null;
  let committingNativeInsert = false;
  let anchorNode: Node | null = null;
  let dragSource: number | undefined;
  let destroyed = false;
  const schema = () => editor.kit.schema;
  const getBlock = (i: number) => editor.read.blockAt(i, root);
  const atNode = (p: Path) => editor.read.node(p, root);
  const txNode = (tx: Transaction, p: Path) =>
    getNodeAtDoc(tx.getValue(), p, root);
  const domSel = () => getSelectionForEditable(editable);
  const feats = () => inputFeatures(editor);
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
  const inRoot = (s: { readonly anchor?: Point; readonly root?: string }) =>
    (s.root ?? (s.anchor ? readPointRoot(s.anchor) : undefined) ?? 'main') ===
    (root ?? 'main');
  const hiddenBoundary = (i: number) => {
    const b = slotView.getBlockElement(i);
    return (
      b?.matches('[data-editor-dom-coverage-boundary]') ||
      b?.querySelector('[data-editor-dom-coverage-boundary]')
    );
  };
  const isSetRoot = () =>
    editable.getAttribute('data-editor-root-structure') === 'set';
  const projectedSelection = () =>
    !!(
      (editor as { __externalTextHeldSelection?: boolean })
        .__externalTextHeldSelection ||
      (editor as { __projectedViewSelection?: unknown })
        .__projectedViewSelection ||
      hasProjectedViewSelection(editor)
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
  const isIdle = (el: EventTarget | null) =>
    !el || el === doc.body || el === doc.documentElement;
  const isForeignEvent = (ev: Event) => isForeign(getComposedEventTarget(ev));
  const isLocked = (p: Point) =>
    p.path.some((_, i) => {
      const n = atNode(p.path.slice(0, i + 1));
      return n && isElementNode(n) && schema().getElementBehavior(n).readOnly;
    });
  const toPoint = (node: Node, offset: number) =>
    fromDOMPoint(editable, getBlock, node, offset);
  const inEditable = (node: Node | null) =>
    editable.contains(node) &&
    !foreignSurfaces.contains(node) &&
    !isInsideNestedEditorRoot(editable, node);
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
    const sel = editor.read.selection();
    return sel?.kind === 'text' && inRoot(sel) ? sel : null;
  };
  const range = (anchor: Point, focus = anchor): TextSelection => ({
    anchor,
    focus,
    kind: 'text',
    ...(root ? { root } : {}),
  });
  const voidAt = (p: Point) => {
    const n = atNode(p.path.slice(0, -1));
    return n && isElementNode(n) && schema().isVoid(n);
  };
  const objectSelection = (path: Path) => ({
    anchorPath: path,
    focusPath: path,
    kind: 'node' as const,
    mode: 'object' as const,
    paths: [path],
    root,
  });
  let visibleRange:
    | { model: TextSelection; node: Node; offset: number }
    | undefined;
  const readSelection = (
    pre?: ReturnType<DOMObserver['sample']>
  ): TextSelection | null => {
    const pts = pre !== undefined ? pre : observer.sample();
    if (!pts || !inEditable(pts.anchor[0]) || !inEditable(pts.focus[0])) {
      return null;
    }
    const [aN, aO] = pts.anchor;
    const [fN, fO] = pts.focus;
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
      const member = getBlock(i);
      if (!member || !isElementNode(member)) return null;
      return range(
        a,
        i < b.path[0]
          ? findLastLeafPoint(member, [i])
          : firstLeaf(member.children, [i])
      );
    }
    return range(a, b);
  };
  const clearEditableSel = () => {
    const dom = domSel();
    if (dom?.anchorNode && inEditable(dom.anchorNode)) {
      observer.ignore(() => clearDOMSelection(dom));
    }
  };
  let writingSelection = false;
  let syncedSel: TextSelection | null = null;
  const sync: InputControllerHandle['syncSelectionToDOM'] = (
    _,
    force,
    override
  ) => {
    if (destroyed || activeLease || lease.active || projectedSelection()) {
      return;
    }
    const current = override ?? editor.read.selection();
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
    if (!sel || (!force && getActiveElement(doc) !== editable)) return;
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
    return !!committed;
  };
  const importSelection = (force?: boolean | Event) => {
    if (writingSelection || lease.active || destroyed) return;
    const active = getActiveElement(doc);
    const liveDom = domSel();
    const hostMeta = editable as HTMLElement & {
      __edShouldGuardProjectedSelection?: (s: Selection | null) => boolean;
      __edVirtualHideSuppress?: boolean;
    };
    const isIdleActive = isIdle(active);
    if (
      isForeign(active) ||
      (!isIdleActive && !editable.contains(active) && liveDom?.isCollapsed) ||
      projectedSelection() ||
      hostMeta.__edVirtualHideSuppress
    ) {
      return;
    }
    claims?.observeSelection();
    if (hostMeta.__edShouldGuardProjectedSelection?.(liveDom)) return;
    const pts = observer.sample();
    if (pts && observer.isSpuriousFocusReset(pts)) {
      sync(undefined, true);
      return;
    }
    const prev = selection();
    const selChanged = observer.readSelection(pts);
    if (
      force !== true &&
      prev &&
      prev === syncedSel &&
      pts &&
      !selChanged &&
      !claims
    ) {
      return;
    }
    const next = readSelection(pts);
    if (
      !readOnly &&
      isIdleActive &&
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
      !liveDom?.rangeCount &&
      !options.peerViews?.hasPeerViews(editor)
    ) {
      commitSelection(null);
    }
    const kind = editor.read.selection()?.kind;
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
    decision?.commit();
  };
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
  const removeInline = (tx: Transaction, p: Path, i: number, fb: Point) =>
    removeInlineAndMergeSiblings({ root }, tx, p, i, fb, true);
  const setCaret = (tx: Transaction, pt: Point) => tx.setSelection(range(pt));
  const removeInlineAt = (tx: Transaction, p: Path, fb: Point) =>
    setCaret(tx, removeInline(tx, p.slice(0, -1), p.at(-1) ?? 0, fb));
  const joinable = (path: Path) => {
    const sc = schema();
    const n = atNode(path);
    if (!n || !isElementNode(n) || sc.isVoid(n) || sc.isObject(n)) return false;
    const spec = sc.element(n.type);
    return (
      !spec?.isolating &&
      !spec?.behavior?.isolating &&
      !sc.getElementBehavior(n).readOnly &&
      n.children.every(
        (c) => isTextNode(c) || isInlineTypeName(c.type, sc.isInline)
      )
    );
  };
  const canJoin = (left: Path, right: Path) =>
    pathEquals(left.slice(0, -1), right.slice(0, -1)) &&
    joinable(left) &&
    joinable(right);
  const erase = (
    tx: Transaction,
    sel: TextSelection,
    mode: 'delete' | 'replace' = 'delete'
  ): Point => {
    const [a, b] = orderedSelectionPoints(sel);
    const samePath = pathEquals(a.path, b.path);
    if (!samePath) {
      const handled = feats().table?.deleteSelectedTableRange(tx, a, b, mode, {
        comparePoints,
        editor,
        erase,
        findFirstLeafPath,
        findLastLeafPoint,
        isInlineTypeName,
        root,
      });
      if (handled) return handled;
    }
    const kids = tx.children(root);
    const last = kids.length - 1;
    const noPrefix = !schema().rootConstraint?.prefix.length;
    if (
      (mode === 'delete' || !samePath) &&
      (last > 0 ||
        !samePath ||
        (kids[0].type !== 'paragraph' && kids[0].type !== 'p')) &&
      !a.offset &&
      isZeroTail(a.path) &&
      b.path[0] === last &&
      !comparePoints(b, findLastLeafPoint(kids[last], [last])) &&
      noPrefix
    ) {
      const id =
        isElementNode(kids[0]) && kids[0].type === paraType()
          ? kids[0].id
          : undefined;
      tx.removeNodes([], 0, kids.length, root);
      tx.insertNodes([], 0, [mkPara('', id)], root);
      return { offset: 0, path: [0, 0] };
    }
    if (
      mode === 'delete' &&
      a.path[0] === b.path[0] &&
      a.path[1] !== b.path[1] &&
      !a.offset &&
      isZeroTail(a.path, 1) &&
      kids.length > 1 &&
      !comparePoints(b, findLastLeafPoint(kids[a.path[0]], [a.path[0]]))
    ) {
      tx.removeNodes([], a.path[0], 1, root);
      const idx = Math.min(a.path[0], last - 1);
      const bk = tx.children(root)[idx];
      if (isElementNode(bk)) return firstLeaf(bk.children, [idx]);
    }
    if (samePath) {
      const parent = a.path.slice(0, -1);
      const leaf = txNode(tx, a.path);
      if (!isTextNode(leaf)) return a;
      const box = txNode(tx, parent);
      const i = a.path.at(-1) ?? 0;
      const full = !a.offset && b.offset === leaf.text.length;
      if (
        mode === 'delete' &&
        full &&
        !lease.active &&
        isElementNode(box) &&
        (isTextNode(box.children[i - 1]) || isTextNode(box.children[i + 1]))
      ) {
        return removeInline(tx, parent, i, a);
      }
      tx.deleteText(a.path, a.offset, b.offset - a.offset, root);
      if (
        mode === 'delete' &&
        !full &&
        isElementNode(box) &&
        schema().isInline(box) &&
        !isCollapsedSelection(selection() ?? range(a))
      ) {
        if (!a.offset && !i) return adjacent(a, false) ?? a;
        if (b.offset === leaf.text.length && i === box.children.length - 1) {
          return adjacent(b, true) ?? a;
        }
      }
      return a;
    }
    const start = txNode(tx, a.path);
    if (!isTextNode(start)) return a;
    if (
      b.path[0] > a.path[0] &&
      !b.offset &&
      isZeroTail(b.path, 1) &&
      !a.offset &&
      isZeroTail(a.path, 1) &&
      noPrefix
    ) {
      tx.deleteText(a.path, 0, start.text.length, root);
      if (b.path[0] > a.path[0] + 1) {
        tx.removeNodes([], a.path[0] + 1, b.path[0] - a.path[0] - 1, root);
      }
      return a;
    }
    tx.deleteText(b.path, 0, b.offset, root);
    tx.deleteText(a.path, a.offset, start.text.length - a.offset, root);
    let c = 0;
    while (a.path[c] === b.path[c]) c += 1;
    for (let i = b.path.length - 1; i > c; i--) {
      if (b.path[i]) tx.removeNodes(b.path.slice(0, i), 0, b.path[i], root);
    }
    for (let i = a.path.length - 1; i > c; i--) {
      const p = a.path.slice(0, i);
      const n = txNode(tx, p);
      const cnt = isElementNode(n) ? n.children.length - a.path[i] - 1 : 0;
      if (cnt > 0) tx.removeNodes(p, a.path[i] + 1, cnt, root);
    }
    const gap = b.path[c] - a.path[c] - 1;
    if (gap > 0) tx.removeNodes(a.path.slice(0, c), a.path[c] + 1, gap, root);
    const left = blockPath(a.path);
    if (left.length === c + 1 && canJoin(left, blockPath(b.path))) {
      tx.joinNodes(nextSiblingPath(left), root);
    }
    if (!lease.active) {
      const sp = nextSiblingPath(a.path);
      const bf = txNode(tx, a.path);
      const af = txNode(tx, sp);
      if (isTextNode(bf) && isTextNode(af) && sameTextLeafMarks(bf, af)) {
        if (af.text) tx.insertText(a.path, bf.text.length, af.text, root);
        tx.removeNodes(a.path.slice(0, -1), sp.at(-1) ?? 0, 1, root);
      }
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
        let pt = isCollapsedSelection(sel)
          ? sel.anchor
          : erase(tx, sel, text ? 'replace' : 'delete');
        if (
          isCollapsedSelection(sel) &&
          typing &&
          feats().insertTextExitingInlineLink?.(tx, pt, text, inputContext)
        ) {
          return;
        }
        const curFocus = selection()?.focus;
        if (
          typing &&
          tx.text?.insert &&
          !voidAt(pt) &&
          isCollapsedSelection(sel) &&
          !marks &&
          curFocus &&
          !comparePoints(pt, curFocus) &&
          pathEquals(pt.path, curFocus.path)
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
            const leaf = txNode(tx, pt.path);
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
            for (let d = pt.path.length - 2; d >= block.length; d--) {
              tx.splitNode(
                pt.path.slice(0, d),
                pt.path[d] + 1,
                undefined,
                root
              );
            }
            const path = nextSiblingPath(block);
            const next = txNode(tx, path);
            if (!isElementNode(next)) return;
            pt = firstLeaf(next.children, path);
          }
          if (line && marks) {
            pt = insertMarkedText(tx, pt, line, marks, root);
            marks = null;
          } else if (line) {
            tx.insertText(pt.path, pt.offset, line, root);
            pt = { offset: pt.offset + line.length, path: pt.path };
          }
        }
        tx.setSelection(range(pt));
        const active = txNode(tx, pt.path);
        if (!text || text === '\n') {
          const prev = atNode(sel.anchor.path);
          if (isTextNode(prev)) {
            const carry = extractLeafMarks(prev);
            if (!text && android && !pathEquals(sel.anchor.path, pt.path)) {
              tx.setStoredMarks(carry);
            } else if (
              isTextNode(active) &&
              !active.text &&
              Object.keys(carry).length
            ) {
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
        } else if (
          typing &&
          (initialMarks || !isCollapsedSelection(sel)) &&
          isTextNode(active)
        ) {
          const carry = extractLeafMarks(active);
          if (
            Object.keys(carry).some(
              (key) =>
                schema().property?.({ key, placement: 'text' })?.lifecycle
                  ?.inclusive === false
            )
          ) {
            tx.setStoredMarks(carry);
          }
        }
        if (initialMarks && text === '\n') tx.setStoredMarks(initialMarks);
      },
      semOpts(
        origin === 'input:compositionStart' ? 'input:compositionEnd' : origin,
        origin === 'input:compositionEnd'
          ? compositionReplaced
          : origin === 'input:insertText' && isCollapsedSelection(sel)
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
    return !!committed;
  };
  let cancelReplacement: (() => void) | undefined;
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
        const pt = feats().compositionPoint?.(editor, sel.focus, text, root);
        if (pt) at = range(pt);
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
          semOpts(origin, composing ? compositionReplaced : undefined)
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
      const ownerPath = p.path.slice(0, -1);
      const owner = atNode(ownerPath);
      if (
        !leaf.text &&
        isElementNode(owner) &&
        sc.isInline(owner) &&
        !voidAt(p)
      ) {
        runTx((tx) => removeInlineAt(tx, ownerPath, p));
        return;
      }
      const other = adjacent(p, forward);
      if (
        !other ||
        (p.path[0] !== other.path[0] && hiddenBoundary(other.path[0]))
      ) {
        return;
      }
      const parent = other.path.slice(0, -1);
      const node = atNode(parent);
      if (
        node &&
        isElementNode(node) &&
        sc.isInline(node) &&
        (sc.isVoid(node) || sc.getElementBehavior(node).readOnly)
      ) {
        runTx((tx) => removeInlineAt(tx, parent, p));
        return;
      }
      if (voidAt(other) && other.path.length === 2) {
        runTx((tx) => {
          if (isTextNode(leaf) && !leaf.text && p.path.length === 2) {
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
        const rl = atNode(right.path);
        if (
          forward &&
          isTextNode(rl) &&
          !right.offset &&
          rl.text.includes('\n') &&
          canJoin(lp, rp)
        ) {
          const n = rl.text.indexOf('\n');
          runTx((tx) => {
            if (n) {
              tx.insertText(left.path, left.offset, rl.text.slice(0, n), root);
            }
            tx.deleteText(right.path, 0, n + 1, root);
            setCaret(tx, left);
          });
          return;
        }
        if (canJoin(lp, rp)) {
          runTx((tx) => {
            tx.joinNodes(rp, root);
            setCaret(tx, left);
          });
          return;
        }
        if (lp.length <= 1 || rp.length !== 1 || lp[0] + 1 !== rp[0]) return;
        const tail = atNode(lp);
        const after = atNode(rp);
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
          return;
        }
        if (
          isElementNode(tail) &&
          isElementNode(after) &&
          joinable(lp) &&
          joinable(rp)
        ) {
          runTx((tx) => {
            tx.removeNodes([], rp[0], 1, root);
            tx.insertNodes(lp, tail.children.length, after.children, root);
            setCaret(tx, left);
          });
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
    resetCompositionLease(lease);
    activeLease = null;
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
      (block && isElementNode(block) ? firstLeaf(block.children, [0]) : null);
    if (!p) return;
    if (mobile) keyboard?.reveal();
    beginComposition(lease, p);
    slotView.pinBlock?.(lease.blockIndex, 'composition');
  };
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
  const isStructuralDeleteBoundary = (
    sel: TextSelection,
    forward: boolean
  ): boolean => {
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
      [p, other].some((pt) => {
        const o = atNode(pt.path.slice(0, -1));
        return isElementNode(o) && schema().isInline(o);
      })
    );
  };
  const insertBreak = (sel: TextSelection, soft: boolean, ev: Event) => {
    // native-override: editor owns paragraph and soft line break splitting.
    ev.preventDefault();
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
      // native-override: clipboard transfer runtime handles rich paste decoding.
      event.preventDefault();
      if (event.isTrusted) transfer.onBeforePaste?.();
      return;
    }
    if (!lease.active && editor.read.selection()?.kind !== 'node') claimCaret();
    const current = editor.read.selection();
    if (
      readOnly ||
      (current?.kind === 'node' && type.includes('Composition')) ||
      (current?.kind === 'text' &&
        (isLocked(current.anchor) || isLocked(current.focus)))
    ) {
      // native-override: block native edits in readOnly, locked, or node selections.
      event.preventDefault();
      return;
    }
    if (type === 'historyUndo' || type === 'historyRedo') {
      // native-override: replay linear editor history instead of browser DOM undo.
      event.preventDefault();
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
      // native-override: suppress duplicate post-composition insertFromComposition event.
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
      !domSel()?.rangeCount
    ) {
      return;
    }
    const storedMarks = EDITOR_INTERNALS.get(editor)?.getStoredMarks?.();
    const reqModel = !!feats().requireModelInput?.(editor);
    if (
      !lease.active &&
      getActiveElement(doc) === editable &&
      !storedMarks &&
      !reqModel &&
      ((root && !current) ||
        (current?.kind === 'text' && !voidAt(current.focus)))
    ) {
      importSelection();
    }
    const sel = selection() ?? readSelection();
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
        (type.startsWith('delete') || type.startsWith('insert'))
      ) {
        // native-override: apply non-text or node-selection edits through model tx.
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
    const runLeased = (
      target: TextSelection,
      fn: () => void,
      text?: string
    ) => {
      if (activeLease) endLease('flush');
      pendingLease = null;
      const dom = domSel();
      if (
        event.isTrusted &&
        event.cancelable &&
        !event.isComposing &&
        !isSetRoot() &&
        LEASE_RE.test(type) &&
        isCollapsedSelection(target) &&
        (text === undefined ||
          (text.length > 0 &&
            (type !== 'insertText' || text.length <= 2) &&
            !text.includes('\n'))) &&
        !editor._runtimeDecorators?.length &&
        !storedMarks &&
        !reqModel &&
        !slotView
          .getBlockElement(target.focus.path[0] ?? 0)
          ?.querySelector?.('[data-decoration],[data-editor-highlight]')
      ) {
        const dp = toDOMPoint(slotView, target.focus, null, getBlock);
        const tn =
          dom?.isCollapsed && dom.anchorNode === dp?.[0] ? dp[0] : null;
        if (
          tn?.nodeType === 3 &&
          dom?.anchorOffset === dp?.[1] &&
          editable.contains(tn) &&
          !(tn as Text).data.includes('\uFEFF')
        ) {
          pendingLease = [tn as Text, (tn as Text).data, target.focus.path];
        }
      }
      fn();
      pendingLease = null;
      if (!activeLease) {
        // native-override: prevent duplicate native DOM mutation when no lease was granted.
        event.preventDefault();
      }
    };
    const sameBlock = (tp: readonly [Point, Point], matchAnchor = false) =>
      pathEquals(blockPath(tp[0].path), blockPath(tp[1].path)) ||
      (android &&
        !editor.lastCommit()?.docChanged &&
        (!matchAnchor || !comparePoints(tp[0], sel.anchor)));
    if (type.startsWith('delete')) {
      if (
        isCollapsedSelection(sel) &&
        /^delete(?:Content|Word)|Line/.test(type)
      ) {
        const tp = unidentified ? null : targetPoints(event);
        if (
          tp &&
          !isLocked(tp[0]) &&
          !isLocked(tp[1]) &&
          !(
            pathEquals(tp[0].path, tp[1].path) && tp[0].offset === tp[1].offset
          ) &&
          !(
            tp[0].path.length !== tp[1].path.length &&
            type.startsWith('deleteContent')
          ) &&
          sameBlock(tp, true)
        ) {
          const target = deletionTarget(range(tp[0], tp[1]), type, atNode);
          if (target) {
            if (event.cancelable) runLeased(target, () => remove(target, type));
            else {
              // native-override: defer uncancelable target-range delete to input reconciliation.
              event.preventDefault();
              nativeDelete = () => remove(target, type);
            }
            return;
          }
        }
      }
      if (
        unidentified &&
        (type === 'deleteContentBackward' || type === 'deleteWordBackward')
      ) {
        // native-override: debounce Android Ctrl+Unidentified backspace before model delete.
        event.preventDefault();
        clearKey();
        pendingDelete = () => {
          clearKey();
          if (!destroyed && !readOnly && selection() === sel) remove(sel, type);
        };
        timer = setTimeout(pendingDelete, 80);
      } else runLeased(sel, () => remove(sel, type));
    } else if (type.startsWith('insert')) {
      if (type === 'insertParagraph' || type === 'insertLineBreak') {
        insertBreak(sel, type === 'insertLineBreak', event);
      } else if (type === 'insertTranspose' && isCollapsedSelection(sel)) {
        // native-override: transpose adjacent grapheme clusters in model text.
        event.preventDefault();
        const { offset, path } = sel.focus;
        const leaf = atNode(path);
        if (!isTextNode(leaf) || offset < 1 || leaf.text.length < 2) return;
        const end = Math.min(
          offset + codePointStep(leaf.text, offset, true),
          leaf.text.length
        );
        const mid = end - codePointStep(leaf.text, end, false);
        const start = mid - codePointStep(leaf.text, mid, false);
        edit(
          range({ offset: start, path }, { offset: end, path }),
          leaf.text.slice(mid, end) + leaf.text.slice(start, mid),
          'input:insertTranspose'
        );
      } else {
        const rep = type === 'insertReplacementText';
        const data = rep
          ? (event.data ?? event.dataTransfer?.getData('text/plain') ?? '')
          : event.data;
        if (rep || data) {
          const text = data ?? '';
          const tp = targetPoints(event);
          const replace = rep
            ? tp
              ? range(tp[0], tp[1])
              : sel
            : tp &&
                sameBlock(tp) &&
                isCollapsedSelection(sel) &&
                (comparePoints(tp[0], tp[1]) ||
                  (pathEquals(tp[0].path, sel.focus.path) && !event.isTrusted))
              ? range(tp[0], tp[1])
              : sel;
          if (!rep || pathEquals(replace.anchor.path, replace.focus.path)) {
            runLeased(
              replace,
              () => {
                if (rep) {
                  if (!edit(replace, text, 'dom:autocorrect')) {
                    repair(replace.focus.path[0] ?? 0);
                  }
                } else insert(replace, text);
              },
              text
            );
          }
        } else {
          // native-override: block empty insert beforeinput without text payload.
          event.preventDefault();
        }
      }
    }
  };
  const activeSel = () => selection() ?? readSelection();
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
    if (!foreign) {
      if (activeLease) endLease('flush');
      // oxlint-disable-next-line typescript/no-deprecated -- keyCode 229 is the cross-browser IME sentinel.
      if (!event.isComposing && event.keyCode !== 229) {
        clearStaleComposition(event, lease, onStaleComposition);
        if (observer.readSelection()) importSelection(true);
      }
      if (isPostCompositionEnterGuard(event, lease, safari)) {
        // native-override: drop Safari Enter keydown immediately after compositionend.
        event.preventDefault();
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
        )
      ) {
        return;
      }
      if (isMobileAutocapitalizeShift(event, mobile)) return;
      if (/^(Arrow|Home|End)/.test(key)) claims?.openKeyGesture();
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
      // native-override: editor history handles undo and redo keyboard shortcuts.
      event.preventDefault();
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
      // native-override: select entire document or active set member in model.
      event.preventDefault();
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
    const current = editor.read.selection();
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
      if (sel && (isLocked(sel.focus) || isLocked(sel.anchor))) {
        // native-override: block Backspace and Delete inside locked read-only blocks.
        event.preventDefault();
        return;
      }
      if (
        !readOnly &&
        (current?.kind === 'node' ||
          (sel && isCollapsedSelection(sel) && voidAt(sel.focus)))
      ) {
        // native-override: remove selected node or void element via model transaction.
        event.preventDefault();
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
          const path = sel.focus.path.slice(0, -1);
          if (path.length > 1) {
            removeInlineAt(tx, path, sel.focus);
          } else {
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
    if (!sel) return;
    const plain = !altKey && !metaKey && !ctrlKey;
    if (
      !readOnly &&
      key === 'Enter' &&
      plain &&
      sel.focus.path.length === 2 &&
      voidAt(sel.focus)
    ) {
      // native-override: insert paragraph after selected void block on Enter.
      event.preventDefault();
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
      // native-override: Apple Ctrl+O splits paragraph while keeping caret in place.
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
    if (feats().table?.handleTableKeyDown(inputContext, event)) return;
    const navCommit = (pt: Point) =>
      commitSelection(
        range(shiftKey ? sel.anchor : pt, pt),
        true,
        'input:navigation'
      );
    if (
      /^(Arrow|Home|End)/.test(key) &&
      !isSetRoot() &&
      (shiftKey || isCollapsedSelection(sel))
    ) {
      const next = navigationPoint(
        editor,
        event,
        sel.focus,
        adjacent,
        root,
        slotView.isVirtualized,
        (x, y) => posAtCoords(editable, getBlock, x, y)
      );
      if (next) {
        // native-override: engine-owned caret motion handles void, shadow, and virtual bounds.
        event.preventDefault();
        if (
          shiftKey &&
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
        navCommit(next);
        return;
      }
    }
    if (metaKey && !readOnly && (del || back)) {
      // native-override: delete to visual line boundary through model command.
      event.preventDefault();
      const dom = domSel();
      if (dom && isCollapsedSelection(sel)) {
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
      // native-override: compute visual and BiDi line edges in editor motion engine.
      event.preventDefault();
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
      if (!edge) {
        importSelection();
        return;
      }
      navCommit(edge);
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
        // native-override: run structural boundary delete at keydown for WebKit parity.
        event.preventDefault();
        remove(sel, del ? 'deleteContentForward' : 'deleteContentBackward');
      }
    }
  };
  const paste = (event: Event) => {
    if (event.defaultPrevented || isForeignEvent(event)) return;
    const data = (event as ClipboardEvent).clipboardData;
    if (!data) return;
    // native-override: editor clipboard pipeline decodes pasted files, HTML, and text.
    event.preventDefault();
    if (readOnly) return;
    const clipboard = editor.api.dom?.clipboard;
    const sel = activeSel();
    const text = data.getData('text/plain');
    const upload = data.files?.length && feats().getUploadSubmitFn?.(editor);
    let inserted = false;
    if (upload) {
      inserted = Boolean(upload(data.files, { replaceEmpty: true }));
    } else if (!sel && editor.read.blockCount(root) === 0 && text) {
      inserted = Boolean(
        editor.tx(
          (tx) => {
            tx.tags.add('paste');
            tx.insertNodes([], 0, [mkPara(text)], root);
            tx.setSelection(range({ offset: text.length, path: [0, 0] }));
          },
          { merge: false, origin: 'clipboard:paste' }
        )
      );
    } else if (clipboard?.insertData) {
      inserted = Boolean(clipboard.insertData(data));
    } else if (text && sel) {
      inserted = edit(
        sel,
        text,
        'clipboard:paste',
        !isCollapsedSelection(sel) && !data.types && !!data.getData('text/html')
      );
    }
    liveOpts.onPasteResult?.({ diagnostics: [], inserted });
    sync();
  };
  const copy = (event: Event) => {
    const data = (event as ClipboardEvent).clipboardData;
    const current = editor.read.selection();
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
    // native-override: serialize selected model fragment for copy and cut clipboard payloads.
    event.preventDefault();
    const cb = editor.api.dom?.clipboard;
    if (cb?.writeSelection) cb.writeSelection(data);
    else if (sel) {
      const [a, b] = orderedSelectionPoints(sel);
      const walk = (n: Descendant, p: Path): string =>
        isTextNode(n)
          ? comparePoints({ offset: n.text.length, path: p }, a) >= 0 &&
            comparePoints({ offset: 0, path: p }, b) <= 0
            ? n.text.slice(
                pathEquals(p, a.path) ? a.offset : 0,
                pathEquals(p, b.path) ? b.offset : undefined
              )
            : ''
          : n.children.map((c, i) => walk(c, [...p, i])).join('');
      const blocks: string[] = [];
      for (let i = a.path[0]; i <= b.path[0]; i++) {
        const bk = getBlock(i);
        if (bk) blocks.push(walk(bk, [i]));
      }
      data.setData('text/plain', blocks.join('\n'));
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
  const index = (ev: Event) => {
    const t = getComposedEventTarget(ev);
    return t instanceof Node
      ? findEnclosingBlockEl(editable, t)?.__edBlockIdx
      : undefined;
  };
  const handlers: Record<string, EventListener> = {
    beforeinput: before,
    click: (ev) => {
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
        editor.read.selection()?.kind === 'node' &&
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
        for (const attrName of 'data-comment-id data-suggestion-id data-semantic-link'.split(
          ' '
        )) {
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
        // native-override: allow drop events for block drags and file uploads.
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
      // native-override: reorder dragged top-level block in editor model.
      ev.preventDefault();
      editor.tx((tx) => tx.moveNode([from], [from < to ? to - 1 : to], root), {
        origin: 'input:drop',
      });
    },
    focus: () => {
      observer.noteFocus();
      if (pressing || isPointerPressed()) return;
      const shown = readSelection();
      if (shown && !isCollapsedSelection(shown)) importSelection();
      else {
        const parked = options.peerViews?.resolveParkedViewCaret(editor);
        sync(undefined, true, parked?.kind === 'text' ? parked : null);
      }
    },
    input: (ev) => {
      if (isForeignEvent(ev)) return;
      if (activeLease) {
        endLease('verify');
        observer.clear();
        observer.readSelection();
        syncedSel = selection();
        return;
      }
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
      if (!pending) {
        const input = ev as InputEvent;
        const sel = selection();
        if (
          sel &&
          !input.isComposing &&
          input.inputType === 'insertText' &&
          input.data
        ) {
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
        }
        return;
      }
      committingNativeInsert = true;
      try {
        const { data } = ev as InputEvent;
        if (
          !data ||
          !insert(pending, data) ||
          feats().requireModelInput?.(editor)
        ) {
          repair(pending.focus.path[0]);
        }
      } finally {
        committingNativeInsert = false;
      }
    },
    keydown,
    keyup: (ev) => {
      const ke = ev as KeyboardEvent;
      if (editor.read.selection()?.kind === 'grid') sync();
      else if (ke.shiftKey && ke.key.startsWith('Arrow')) importSelection();
      const redo =
        android && !lease.active && !readOnly
          ? historyKey(ke, ctrl || !!pendingDelete)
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
      if (!foreign) clearStaleComposition(ev, lease, onStaleComposition);
      const pe = ev as PointerEvent;
      pressing = !foreign && !ev.defaultPrevented && pe.pointerType === 'mouse';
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
      if (!node || !isElementNode(node)) return;
      if (isObjectBlock(editor, node)) {
        commitSelection(objectSelection([i]));
        return;
      }
      if (!schema().isVoid(node)) return;
      if (!readOnly) {
        // native-override: focus editable and place caret on clicked void block.
        ev.preventDefault();
        editable.focus({ preventScroll: true });
      }
      commitSelection(
        range(firstLeaf(node.children, [i])),
        readOnly ? undefined : true
      );
    },
  };
  const desktopDrag = createDesktopDragTracker(
    (e) => posAtCoords(editable, getBlock, e.clientX, e.clientY),
    (a, b) => commitSelection(range(a, b), true)
  );
  let transfer: Transfer | undefined;
  const isPointerPressed = () =>
    !!(claims?.isPointerPressed() || transfer?.isPointerPressed());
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
      const clearPointer = () => {
        pressing = false;
        desktopDrag.clear();
      };
      const native: Listener[] = [
        ...Object.entries(handlers).map(
          ([event, handler]) => [editable, event, handler] as const
        ),
        [
          doc,
          'pointermove',
          (ev) => {
            if (!feats().mountPointer) desktopDrag.onMove(ev as PointerEvent);
          },
        ],
        [
          doc.defaultView ?? doc,
          'pointerup',
          (ev) => {
            clearPointer();
            const t = getComposedEventTarget(ev);
            if (
              ev.isTrusted &&
              !ev.defaultPrevented &&
              t instanceof Node &&
              inEditable(t) &&
              !feats().mountPointer
            ) {
              importSelection();
            }
          },
          true,
        ],
        [doc, 'pointercancel', clearPointer, true],
        [doc, 'selectionchange', importSelection],
        [
          doc,
          'keydown',
          (ev) => {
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
  const backend: InputBackend = {
    attach: () => () => {},
    isComposing: () => lease.active,
    kind: 'contenteditable',
    syncSelection: () => sync(),
  };
  return {
    backend,
    captureUnclaimedPress: () =>
      claims?.captureUnclaimedPress(readSelection) ?? false,
    destroy() {
      destroyed = true;
      desktopDrag.clear();
      endLease();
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
      endLease('flush');
      nativeInsert = null;
      nativeDelete = undefined;
    },
    isCommittingNativeInsert: () => committingNativeInsert,
    isComposing: () => lease.active,
    isPointerPressed,
    markDeferredCompositionBlock(i) {
      if (lease.active && lease.blockIndex === i) lease.deferredResync = true;
    },
    matchActiveLease(commit) {
      const p = pendingLease;
      pendingLease = null;
      if (
        !p ||
        !commit.docChanged ||
        commit.sessionSwapped ||
        commit.kitChanged
      ) {
        return -1;
      }
      let sp: Extract<Commit['steps'][number], { kind: 'spliceText' }> | null =
        null;
      for (const s of commit.steps) {
        if (s.kind === 'spliceText') {
          if (sp) return -1;
          sp = s;
        } else if (s.kind !== 'setSelection') return -1;
      }
      const [text, beforeText, path] = p;
      if (
        !sp ||
        !beforeText.length ||
        (!sp.insert && sp.removed.length > 2) ||
        !pathEquals(sp.path, path) ||
        !text.isConnected ||
        text.data !== beforeText
      ) {
        return -1;
      }
      const expect =
        beforeText.slice(0, sp.offset) +
        sp.insert +
        beforeText.slice(sp.offset + sp.removed.length);
      if (!expect.length) return -1;
      const next: NativeEditLease = {
        expect,
        leaf: { path, root },
        seq: commit.version ?? 0,
        text,
      };
      activeLease = next;
      leaseTimer = setTimeout(() => {
        if (activeLease === next) endLease('verify');
      }, 0);
      return sp.path[0] ?? -1;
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
