import {
  type Commit,
  type Descendant,
  type Editor,
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  pathEquals,
  type Point,
  type Selection as EditorSelection,
  type TextNode,
  type TextSelection,
  type Transaction,
  blockAt,
  blockCount,
  childrenGet,
  nodeGet,
  nodeKey,
  selectionGet,
  textDeleteAt,
  textInsertAt,
  chunksGet,
} from '../../core';
import {
  EDITOR_INTERNALS,
  getSurfaceRuntime,
  unwrapParentEditor,
} from '../../core/commit-pipeline';
import { definePlugin } from '../../core/define-plugin';
import {
  getEditorPluginRuntime,
  hasEditorCommandHook,
  runEditorCommandHook,
} from '../../core/editor-plugins';
import { extractLeafMarks } from '../../core/kernel-read';
import type { PluginSpec } from '../../core/plugins';
import { explicitRootOf } from '../../core/selection-root';
import { mapPath, mapPoint } from '../../core/step-mapping';
import { normalizeRoot } from '../../core/step-validate';
import { invertSteps } from '../../core/steps';
import {
  isPlainTextPaste,
  markPlainTextPaste,
} from '../../core/transfer-formats';
import {
  pathInsertChildren,
  pathMoveNode,
  pathRemoveChildren,
  pathSplitNode,
} from '../../core/verbs/path-ops';
import { isComposingKeyEvent } from '../composing-key';
import {
  clampOffset,
  elOf,
  getAttr,
  isIdleEl,
  isNode,
  isTextDOM,
} from '../dom-tree';
import { runEditableKeyDownHandler } from '../editable-keydown.internal';
import {
  type CompositionLeaseState,
  DEFER_COMPOSITION_MERGE_TAG,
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
  restoreUnlockedInlineVoids,
  writeDOMSelectionPoints,
} from '../selection-writes';
import { bindEditorStages, type Listener } from '../stages';
import type {
  DOMSyncTrack,
  ForeignSurfaceRegistry,
  MountedBlockSlotView,
  MountOptions,
  WidgetHoleHooks,
} from '../types';
import { historyKey, replayHistory, watchKeyboard } from './android';
import { inputFeatures } from './features';
import { insertMarkedText } from './marks';
import { isObjectBlock } from './object-selection';
import { fromDOMPoint, getDeco, isExcludedCopyBlock } from './points';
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
  readonly afterCommit: (
    commit: Commit,
    track: DOMSyncTrack,
    structureChanged: boolean,
    isLocal: boolean,
    focused: boolean
  ) => boolean;
  readonly beforeCommit: () => DOMSyncTrack;
  readonly destroy: () => void;
  readonly isComposing: () => boolean;
  readonly deferComp: (blockIndex: number) => void;
  readonly observer: DOMObserver;
  readonly onFocusIn: () => void;
  readonly onSessionSwapped: () => void;
  readonly syncSelectionToDOM: (
    track?: DOMSyncTrack,
    forceResetRanges?: boolean,
    overrideSel?: TextSelection | null
  ) => void;
  readonly syncView: (focused: boolean) => boolean;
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
  options: MountOptions &
    TransferMount['options'] & {
      readonly onBlockRepaired?: (index: number) => void;
    }
): InputControllerHandle {
  const root = normalizeRoot(options.root ?? editor?.state.root);
  const { peerViews } = options;
  const doc = editable.ownerDocument;
  const win = doc.defaultView;
  const ua = win?.navigator.userAgent ?? '';
  const android = /Android/i.test(ua);
  const ios = /iPad|iPhone|iPod/i.test(ua);
  const mobile = android || ios;
  const safari = /Safari/i.test(ua) && !/Chrome|Chromium|Edg|Firefox/i.test(ua);
  const observer = createDOMObserver();
  observer.connect(editable);
  const lease: CompositionLeaseState = {
    active: false,
    blockIndex: -1,
    bufferedData: '',
    committedData: '',
    lastEndAt: 0,
    startPoint: null,
  };
  const liveOpts = { ...options };
  const keyboard = watchKeyboard(editable, options.scrollContainer);

  let pointerFocus: 0 | 1 | 2 = 0;
  let readOnly = options.readOnly === true;
  let nativeDelete: (() => void) | undefined;
  let nativeInsert: TextSelection | null = null;
  let committingNativeInsert = false;
  let anchorNode: Node | null = null;
  let dragSource: number | undefined;
  let destroyed = false;
  let writingSelection = false;
  let syncedSel: TextSelection | null = null;
  let pinnedEdge: Point | null = null;
  let tripleClickPt: Point | null = null;
  let inCommand = false;
  let compositionReplaced = false;
  let cancelReplacement: (() => void) | undefined;
  let unidentified = false;
  let ctrl = false;
  let pendingDelete: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pendingComposition: TextSelection | null = null;
  let compParent: Path | null = null;
  let rejectedComposition: Set<number> | null = null;
  let nodeImeHost: HTMLSpanElement | null = null;
  let hiddenImeBlocks: HTMLElement[] = [];
  const deferredComp = new Set<number>();
  let terminalText: string | null = null;
  let lastNavDir: 'ArrowLeft' | 'ArrowRight' | null = null;
  let prevNavPoint: Point | null = null;
  let prevPrevNavPoint: Point | null = null;
  let transfer: Transfer | undefined;

  const schema = () => editor.kit.schema;
  const curSel = () => selectionGet(editor);
  const getBlock = (i: number) => blockAt(editor, i, root);
  const atNode = (p: Path) => nodeGet(editor, p, root);
  const txNode = (tx: Transaction, p: Path) =>
    getNodeAtDoc(tx.getValue(), p, root);
  const domSel = () => getSelectionForEditable(editable);
  const es = () => editor.kit.surfaces.editor;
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
  const blockEl = slotView.getBlockElement;
  const COV = '[data-editor-dom-coverage-boundary]';
  const hiddenBoundary = (i: number) => {
    const b = blockEl(i);
    return Boolean(b && (b.matches(COV) || b.querySelector(COV)));
  };
  const isSetRoot = () =>
    getAttr(editable, 'data-editor-root-structure') === 'set';
  const projectedSelection = () => {
    const e = editor as {
      __externalTextHeldSelection?: boolean;
      __projectedViewSelection?: unknown;
    };
    return Boolean(
      e.__externalTextHeldSelection ||
      e.__projectedViewSelection ||
      (unwrapParentEditor(editor) as { __projectedViewSelection?: unknown })
        .__projectedViewSelection
    );
  };
  const isVirtualHideSuppressed = () =>
    Boolean(
      (editable as HTMLElement & { __edVirtualHideSuppress?: boolean })
        .__edVirtualHideSuppress
    );
  const activeEl = () => getActiveElement(doc);
  const isFocused = () => activeEl() === editable;
  const isForeign = (target: EventTarget | null) => {
    if (foreignSurfaces.contains(target)) return true;
    const match =
      target !== editable
        ? elOf(target)?.closest?.(
            'input,textarea,select,[data-foreign-surface]'
          )
        : null;
    return Boolean(match && match !== editable && editable.contains(match));
  };
  const isIdle = (el: EventTarget | null) => isIdleEl(el, doc);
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
  const isInline = (n: unknown): n is ElementNode =>
    isElementNode(n) && schema().isInline(n);
  const isVoid = (n: unknown) => isElementNode(n) && schema().isVoid(n);
  const voidAt = (p: Point) => isVoid(atNode(parentOf(p.path)));
  const isInlinePeer = (p: Point, other: Point): boolean => {
    const leaf = atNode(p.path);
    if (!isTextNode(leaf)) return false;
    const bp = blockPath(p.path);
    const pIn = isInline(atNode(parentOf(p.path)));
    for (const fwd of [false, true]) {
      if (p.offset !== (fwd ? leaf.text.length : 0)) continue;
      const adj = adjacent(p, fwd);
      if (
        adj &&
        !comparePoints(adj, other) &&
        pathEquals(blockPath(adj.path), bp) &&
        !pathEquals(parentOf(adj.path), parentOf(p.path)) &&
        (pIn || isInline(atNode(parentOf(adj.path))))
      ) {
        return true;
      }
    }
    return false;
  };
  const pinEdge = (sel: TextSelection | null) => {
    pinnedEdge =
      sel && !isPointerPressed() && isCollapsedSelection(sel)
        ? sel.focus
        : null;
  };
  const objectSelection = (path: Path) => ({
    anchorPath: path,
    focusPath: path,
    kind: 'node' as const,
    mode: 'object' as const,
    paths: [path],
    ...(root ? { root } : {}),
  });

  const keyOf = (n: Descendant) =>
    nodeKey(editor, n, root) ?? (0 as unknown as NodeKey);
  const toDom = (p: Point) => toDOMPoint(slotView, p, null, getBlock);
  const hitCoords = (x: number, y: number) =>
    posAtCoords(editable, getBlock, x, y);
  const hitEvent = (e: MouseEvent) => hitCoords(e.clientX, e.clientY);
  const repair = (i: number) => {
    const block = getBlock(i);
    if (block) {
      observer.ignore(() => {
        slotView.patchBlock(i, block, undefined, keyOf);
        options.onBlockRepaired?.(i);
      });
    }
  };

  const readSelection = (pts = observer.sample()): TextSelection | null => {
    if (!pts || !inEditable(pts.anchor[0]) || !inEditable(pts.focus[0])) {
      return null;
    }
    const [[aN, aO], [fN, fO]] = [pts.anchor, pts.focus];
    const a = toPoint(aN, aO);
    const sameDom = aN === fN && aO === fO;
    const b = sameDom ? a : toPoint(fN, fO);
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
    if (sameDom) {
      const assoc = getRecordedSelectionAssoc(getTreeForEditable(editable));
      if (assoc !== undefined) return range({ ...a, assoc });
    }
    return range(a, b);
  };
  const activeSel = () => selection() ?? readSelection();

  const clearEditableSel = () => {
    clearNodeIme();
    const dom = domSel();
    if (dom?.anchorNode && inEditable(dom.anchorNode)) {
      observer.ignore(() => clearDOMSelection(dom));
    }
  };

  const canReplaceNode = (sel: Extract<EditorSelection, { kind: 'node' }>) =>
    Boolean(
      sel.paths.length &&
      inRoot(sel) &&
      !readOnly &&
      !isSetRoot() &&
      !liveOpts.nodeSelectionFocus &&
      !sel.paths.some((p) => isLocked({ offset: 0, path: p }))
    );

  const inNodeIme = () => {
    const dom = nodeImeHost?.isConnected ? domSel() : null;
    return Boolean(dom?.isCollapsed && nodeImeHost?.contains(dom.anchorNode));
  };

  const clearNodeIme = () => {
    const host = nodeImeHost;
    if (!host) return;
    const els = hiddenImeBlocks;
    hiddenImeBlocks = [];
    nodeImeHost = null;
    observer.ignore(() => {
      for (const el of els) el.style.opacity = '';
      host.remove();
    });
  };

  const writeDomSel = (
    aNode: Node,
    aOff: number,
    bNode: Node,
    bOff: number,
    opts?: { assoc?: -1 | 1; backward?: boolean; force?: boolean }
  ) => {
    writingSelection = true;
    try {
      return observer.writeSelection(aNode, aOff, bNode, bOff, {
        ...opts,
        foreignSurfaces,
      });
    } finally {
      writingSelection = false;
    }
  };

  const parkNodeIme = () => {
    const dom = domSel();
    if (
      dom?.rangeCount &&
      dom.anchorNode?.isConnected &&
      !inEditable(dom.anchorNode)
    ) {
      return;
    }
    let host = nodeImeHost;
    observer.ignore(() => {
      if (host?.parentNode !== editable || host.textContent) {
        host?.remove();
        host = doc.createElement('span');
        host.setAttribute('data-editor-root-chrome-ignore', 'true');
        host.setAttribute('data-editor-node-selection-ime', 'true');
        host.appendChild(doc.createElement('br'));
        editable.appendChild(host);
        nodeImeHost = host;
      }
      host.style.cssText = 'position:fixed;pointer-events:none;top:0;opacity:0';
    });
    if (
      host &&
      !inNodeIme() &&
      !writeDomSel(host, 0, host, 0, { force: true })
    ) {
      clearNodeIme();
    }
  };

  const sync: InputControllerHandle['syncSelectionToDOM'] = (
    _,
    force,
    override
  ) => {
    if (destroyed || lease.active || projectedSelection()) return;
    const current = override ?? curSel();
    if (rejectedComposition) {
      if (current?.kind === 'node') return;
      finishRejectedComposition();
    }
    if (current?.kind === 'node' || current?.kind === 'grid') {
      syncedSel = null;
      if (!inRoot(current)) return;
      const focus =
        current.kind === 'node'
          ? nodeFocusTarget(editable, liveOpts.nodeSelectionFocus)
          : null;
      const active = activeEl();
      if (
        focus?.isConnected &&
        focus !== active &&
        !transfer?.isPointerPressed() &&
        isIdle(active)
      ) {
        focus.focus({ preventScroll: true });
      }
      if (
        current.kind === 'node' &&
        canReplaceNode(current) &&
        isFocused() &&
        !isPointerPressed()
      ) {
        parkNodeIme();
      } else {
        clearEditableSel();
      }
      return;
    }
    clearNodeIme();
    const sel = override ?? selection();
    if (!sel || (!force && !readOnly && !isFocused())) {
      return;
    }
    const a = toDom(sel.anchor);
    const b = isCollapsedSelection(sel) ? a : toDom(sel.focus);
    if (!a || !b) return;
    if (
      writeDomSel(a[0], a[1], b[0], b[1], {
        assoc: sel.focus.assoc,
        backward: comparePoints(sel.anchor, sel.focus) > 0,
        force,
      })
    ) {
      anchorNode = a[0];
    }
    syncedSel = sel;
    pinEdge(sel);
  };

  const isExtPressed = () =>
    pointerFocus === 1 || Boolean(transfer?.isPointerPressed());
  const peers = peerViews?.createController({
    editable,
    editor,
    isExternalPointerPressed: isExtPressed,
    readSelection,
    selection,
    sync,
  });
  const isPointerPressed = () =>
    isExtPressed() || Boolean(peers?.isPointerPressed());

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

  const canImportSelection = (active = activeEl(), liveDom = domSel()) =>
    !isForeign(active) &&
    (isIdle(active) || editable.contains(active) || !liveDom?.isCollapsed) &&
    !projectedSelection() &&
    !isVirtualHideSuppressed();

  const importSelection = (force?: boolean | Event) => {
    if (writingSelection || lease.active || rejectedComposition || destroyed) {
      return;
    }
    const active = activeEl();
    const liveDom = domSel();
    restoreUnlockedInlineVoids(
      editable,
      liveDom?.isCollapsed ? null : liveDom?.anchorNode,
      liveDom?.isCollapsed ? null : liveDom?.focusNode
    );
    if (!canImportSelection(active, liveDom)) return;
    peers?.observeSelection();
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
      isIdle(active) &&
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
      !peers?.hasPeers()
    ) {
      commitSelection(null);
    }
    const kind = curSel()?.kind;
    if (
      (kind === 'grid' || kind === 'node') &&
      !isPointerPressed() &&
      (typeof force !== 'object' || force.isTrusted) &&
      next &&
      isCollapsedSelection(next)
    ) {
      sync();
    }
    if (!next || kind === 'node' || kind === 'grid') return;
    if (
      pinnedEdge &&
      !isPointerPressed() &&
      prev &&
      isCollapsedSelection(prev) &&
      !comparePoints(prev.focus, pinnedEdge) &&
      isCollapsedSelection(next) &&
      isInlinePeer(prev.focus, next.focus)
    ) {
      return;
    }
    const applyNext = () => {
      if (
        !prev ||
        comparePoints(prev.anchor, next.anchor) ||
        comparePoints(prev.focus, next.focus)
      ) {
        commitSelection(next);
      }
      syncedSel = selection();
    };
    if (peers) peers.importSelection(next, applyNext);
    else applyNext();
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
  const dropAt = (tx: Transaction, p: Path) =>
    pathRemoveChildren(tx, parentOf(p), p.at(-1) ?? 0, 1, root);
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
    return [a, b].every((p) => {
      const n = txNode(tx, p);
      if (!isElementNode(n) || sc.isVoid(n) || sc.isObject(n)) return false;
      const spec = sc.element(n.type);
      return (
        !spec?.isolating &&
        !spec?.behavior?.isolating &&
        !sc.getElementBehavior(n).readOnly &&
        n.children.every(
          (c) =>
            isTextNode(c) ||
            (isElementNode(c) && isInlineTypeName(c.type, sc.isInline))
        )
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
          getBlockElement: blockEl,
          ignoreMutations: observer.ignore,
          isInlineTypeName,
          root,
        })
      : null;
    if (tablePt) {
      clearEditableSel();
      return tablePt;
    }
    const kids = tx.children(root);
    const last = kids.length - 1;
    const noPrefix = !schema().rootConstraint?.prefix.length;
    if (noPrefix && !a.offset && !a.path[0] && zeroRest(a.path)) {
      const [first, lastNode] = [kids[0], kids[last]];
      if (
        (mode === 'delete' || !samePath) &&
        first &&
        lastNode &&
        (last > 0 ||
          !samePath ||
          !isElementNode(first) ||
          !/^p(?:aragraph)?$/.test(first.type)) &&
        !comparePoints(b, findLastLeafPoint(lastNode, [last]))
      ) {
        pathRemoveChildren(tx, [], 0, kids.length, root);
        pathInsertChildren(
          tx,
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
      pathRemoveChildren(tx, [], a.path[0], 1, root);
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
        textDeleteAt(tx, a, b.offset - a.offset, root);
      }
      if (
        mode === 'delete' &&
        !full &&
        isInline(container) &&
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
      !a.path[1] &&
      isTextNode(start) &&
      isElementNode(startBlock) &&
      noPrefix
    ) {
      if (start.text.length) {
        textDeleteAt(tx, a, start.text.length, root);
      }
      if (startBlock.children.length > 1) {
        pathRemoveChildren(
          tx,
          [a.path[0]],
          1,
          startBlock.children.length - 1,
          root
        );
      }
      if (b.path[0] > a.path[0] + 1) {
        pathRemoveChildren(
          tx,
          [],
          a.path[0] + 1,
          b.path[0] - a.path[0] - 1,
          root
        );
      }
      return a;
    }
    if (!isTextNode(start)) return a;
    if (b.offset) textDeleteAt(tx, { offset: 0, path: b.path }, b.offset, root);
    if (start.text.length > a.offset) {
      textDeleteAt(tx, a, start.text.length - a.offset, root);
    }
    let common = 0;
    while (a.path[common] === b.path[common]) common += 1;
    for (let i = b.path.length - 1; i > common; i -= 1) {
      if (b.path[i]) {
        pathRemoveChildren(tx, b.path.slice(0, i), 0, b.path[i], root);
      }
    }
    for (let i = a.path.length - 1; i > common; i -= 1) {
      const parent = a.path.slice(0, i);
      const n = txNode(tx, parent);
      const count = isElementNode(n) ? n.children.length - a.path[i] - 1 : 0;
      if (count > 0) {
        pathRemoveChildren(tx, parent, a.path[i] + 1, count, root);
      }
    }
    const gap = b.path[common] - a.path[common] - 1;
    if (gap > 0) {
      pathRemoveChildren(
        tx,
        a.path.slice(0, common),
        a.path[common] + 1,
        gap,
        root
      );
    }
    const left = blockPath(a.path, tx);
    const nextRight = nextSiblingPath(left);
    if (left.length === common + 1) {
      if (canJoin(left, nextRight, tx)) tx.joinNodes(nextRight, root);
      else if (isVoid(txNode(tx, nextRight))) dropAt(tx, nextRight);
      else if (isVoid(txNode(tx, left))) {
        dropAt(tx, left);
        const kept = txNode(tx, left);
        if (isElementNode(kept)) return firstLeaf(kept.children, left);
      }
    }
    const siblingPath = nextSiblingPath(a.path);
    const before = txNode(tx, a.path);
    const after = txNode(tx, siblingPath);
    if (
      isTextNode(before) &&
      isTextNode(after) &&
      sameTextLeafMarks(before, after) &&
      !tx.tags.has?.(DEFER_COMPOSITION_MERGE_TAG)
    ) {
      if (after.text) {
        textInsertAt(
          tx,
          { offset: before.text.length, path: a.path },
          after.text,
          root
        );
      }
      dropAt(tx, siblingPath);
    }
    return a;
  };

  const applyRules = (
    point: Point,
    trigger: 'beforeInsert' | 'break' | 'insert' | 'paste' = 'insert',
    text = ''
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
    rawSel: TextSelection,
    text: string,
    origin: string,
    provisional = false
  ) => {
    const collapsed = isCollapsedSelection(rawSel);
    const sel = collapsed
      ? rawSel
      : (getDeco()?.del(blockEl, getBlock, rawSel, true, false) ?? rawSel);
    if (readOnly || destroyed || locked(sel)) return false;
    const typing =
      origin === 'input:insertText' || origin === 'input:compositionEnd';
    if (typing && collapsed && applyRules(sel.focus, 'beforeInsert', text)) {
      sync();
      return true;
    }
    let marks =
      typing || text === '\n'
        ? (EDITOR_INTERNALS.get(
            unwrapParentEditor(editor)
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
          marks = extractLeafMarks(txNode(tx, pt.path));
        }
        const moveFromTx = () => {
          const m = tx.selection();
          if (m?.kind === 'text') pt = m.focus;
        };
        const lines =
          origin === 'input:insertLineBreak' || typing
            ? [text]
            : text.replaceAll('\r\n', '\n').split('\n');
        for (let i = 0; i < lines.length; i += 1) {
          const line = lines[i];
          if (i) {
            const leaf = txNode(tx, pt.path);
            if (
              origin === 'input:insertParagraph' &&
              isTextNode(leaf) &&
              leaf.text[pt.offset] === '\n'
            ) {
              textDeleteAt(tx, pt, 1, root);
            }
            const breakInsertFn = es()?.breakInsert;
            if (breakInsertFn) {
              breakInsertFn(tx, { at: pt, root });
              moveFromTx();
            } else {
              const target = blockPath(pt.path, tx);
              pathSplitNode(tx, pt.path, pt.offset, root);
              for (let d = pt.path.length - 1; d > target.length; d -= 1) {
                pathSplitNode(
                  tx,
                  pt.path.slice(0, d - 1),
                  pt.path[d - 1] + 1,
                  root
                );
              }
              const nextPath = nextSiblingPath(target);
              const nextBlock = txNode(tx, nextPath);
              pt = isElementNode(nextBlock)
                ? firstLeaf(nextBlock.children, nextPath)
                : { offset: 0, path: [...nextPath, 0] };
            }
          }
          if (line) {
            setCaret(tx, pt);
            const activeMarks = marks;
            if (marks) {
              tx.setStoredMarks(marks);
              marks = null;
            }
            const textInsertFn = es()?.textInsert;
            if (textInsertFn) {
              textInsertFn(tx, line, { root });
              moveFromTx();
            } else {
              pt = activeMarks
                ? insertMarkedText(tx, pt, line, activeMarks, root)
                : (textInsertAt(tx, pt, line, root),
                  { offset: pt.offset + line.length, path: pt.path });
              setCaret(tx, pt);
            }
          }
        }
        if (!text || text === '\n') {
          setCaret(tx, pt);
          const active = txNode(tx, pt.path);
          const carry = extractLeafMarks(atNode(sel.anchor.path));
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
      const version = editor.state.docVersion;
      const cancel = () => {
        if (
          session === editor.getSession() &&
          editor.state.docVersion === version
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
    next: (value: unknown, tx?: Transaction) => unknown
  ) => {
    const runtime = getEditorPluginRuntime(editor);
    if (!hasEditorCommandHook(editor, runtime, name)) return next(input);
    const committed = editor.tx(
      (tx) => {
        inCommand = true;
        try {
          runEditorCommandHook(
            editor,
            runtime,
            name,
            input,
            (val) => {
              next(val, tx);
              return true;
            },
            editor
          );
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

  const runInputSurface = (
    at: TextSelection,
    origin: string,
    merge: boolean | undefined,
    text: string | null,
    force = false
  ): boolean | null => {
    const { inputRules, surfaces } = editor.kit;
    const isBreak = text === null;
    const cmd = isBreak
      ? surfaces.editor?.InsertBreak
      : surfaces.editor?.InsertText;
    if (!cmd || !isCollapsedSelection(at)) return null;
    if (
      !inputRules.some(({ target, trigger }) =>
        isBreak
          ? target === 'insertBreak'
          : target === 'insertText' &&
            (force ||
              trigger === undefined ||
              trigger instanceof RegExp ||
              (typeof trigger === 'string'
                ? trigger === text
                : trigger.includes(text)))
      )
    ) {
      return null;
    }
    const committed = editor.tx(
      (tx) => {
        const cur = selection();
        if (
          force ||
          !cur ||
          !isCollapsedSelection(cur) ||
          comparePoints(at.focus, cur.focus)
        ) {
          tx.setSelection(at);
        }
        if (isBreak) {
          tx.run(
            cmd as NonNullable<typeof surfaces.editor>['InsertBreak'] & {},
            { root }
          );
        } else {
          tx.run(
            cmd as NonNullable<typeof surfaces.editor>['InsertText'] & {},
            { text }
          );
        }
      },
      semOpts(origin, merge)
    );
    sync();
    return Boolean(committed);
  };

  const insert = (
    sel: TextSelection,
    text: string,
    origin = 'input:insertText'
  ) => {
    const composing = origin === 'input:compositionEnd';
    const pt =
      composing && editor.kit.inputRules.length && isCollapsedSelection(sel)
        ? feats().compositionPoint?.(editor, sel.focus, text, root)
        : null;
    const at = pt ? range(pt) : sel;
    const handled = runInputSurface(
      at,
      origin,
      composing ? compositionReplaced : undefined,
      text,
      composing
    );
    if (handled !== null) return handled;
    return command('insertText', { text }, origin, (value) => {
      const rec =
        value && typeof value === 'object'
          ? (value as { at?: unknown; text?: string })
          : undefined;
      const ra = rec?.at;
      const targetAt =
        ra && typeof ra === 'object'
          ? 'anchor' in ra && 'focus' in ra
            ? (ra as TextSelection)
            : 'path' in ra && 'offset' in ra
              ? range(ra as Point)
              : at
          : at;
      return edit(
        targetAt,
        typeof value === 'string' ? value : (rec?.text ?? text),
        origin
      );
    });
  };

  const joinBoundary = (
    left: Point,
    right: Point,
    sel: TextSelection,
    leaf: TextNode,
    forward: boolean,
    origin: string
  ) => {
    const sc = schema();
    const [lp, rp] = [blockPath(left.path), blockPath(right.path)];
    const [tail, after] = [atNode(lp), atNode(rp)];
    if (lp.length > 1 && rp.length === 1 && lp[0] + 1 === rp[0]) {
      if (
        isElementNode(tail) &&
        sc.element(tail.type)?.structure?.role === 'cell'
      ) {
        txSync(
          (tx) => {
            if (
              !forward &&
              isElementNode(after) &&
              after.children.length === 1 &&
              !leaf.text
            ) {
              pathRemoveChildren(tx, [], rp[0], 1, root);
            }
            setCaret(tx, left);
          },
          origin,
          { force: true }
        );
      } else {
        txSync((tx) => {
          if (!canJoin(lp, lp, tx) || !canJoin(rp, rp, tx)) return;
          const dest = nextSiblingPath(lp);
          pathMoveNode(tx, rp, dest, root);
          tx.joinNodes(dest, root);
          setCaret(tx, left);
        }, origin);
      }
      return;
    }
    if (!pathEquals(parentOf(lp), parentOf(rp))) return;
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
      txSync((tx) => {
        if (n) {
          textInsertAt(tx, left, rl.text.slice(0, n), root);
        }
        textDeleteAt(tx, { offset: 0, path: right.path }, n + 1, root);
        setCaret(tx, left);
      }, origin);
      return;
    }
    txSync((tx) => {
      if (!canJoin(lp, rp, tx)) return;
      const deleteBackFn = es()?.textDeleteBackward;
      if (!forward && deleteBackFn) {
        tx.setSelection(sel);
        deleteBackFn(tx, { root });
      } else {
        tx.joinNodes(rp, root);
        setCaret(tx, left);
      }
    }, origin);
  };

  const removeDefault = (sel: TextSelection, type: string): void => {
    const forward = type.endsWith('Forward');
    const word = type.startsWith('deleteWord');
    const origin = `input:${type}`;
    if (!isCollapsedSelection(sel)) {
      edit(sel, '', origin);
      return;
    }
    if (type === 'deleteByCut' || type === 'deleteByDrag') return;
    let p = sel.focus;
    let leaf = atNode(p.path);
    if (!isTextNode(leaf)) return;
    const sc = schema();
    if (forward ? p.offset === leaf.text.length : !p.offset) {
      const ownerPath = parentOf(p.path);
      if (!leaf.text && isInline(atNode(ownerPath)) && !voidAt(p)) {
        txSync((tx) => removeInlineAt(tx, ownerPath, p), origin);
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
        (isVoid(node) || sc.getElementBehavior(node).readOnly)
      ) {
        if (!isLocked(p)) txSync((tx) => removeInlineAt(tx, parent, p), origin);
        return;
      }
      if (isLocked(other)) return;
      if (voidAt(other) && other.path.length === 2) {
        const block = atNode([p.path[0]]);
        txSync((tx) => {
          if (
            !leaf?.text &&
            p.path.length === 2 &&
            isElementNode(block) &&
            block.children.length === 1
          ) {
            pathRemoveChildren(tx, [], p.path[0], 1, root);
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
        }, origin);
        return;
      }
      if (!pathEquals(blockPath(other.path), blockPath(p.path))) {
        const [left, right] = forward ? [p, other] : [other, p];
        joinBoundary(left, right, sel, leaf, forward, origin);
        return;
      }
      p = other;
      leaf = atNode(p.path);
      if (!isTextNode(leaf)) return;
    }
    const target = getDeco()?.del(blockEl, getBlock, range(p), forward, word);
    if (target) {
      edit(target, '', origin);
      return;
    }
    let offset = word
      ? wordDeleteOffset(leaf.text, p.offset, forward)
      : p.offset +
        (forward ? 1 : -1) * codePointStep(leaf.text, p.offset, forward);
    if (type.includes('Line')) {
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

  const remove = (sel: TextSelection, type: string) => {
    const forward = type.endsWith('Forward');
    const init = {
      at: isCollapsedSelection(sel) ? undefined : sel,
      direction: forward ? ('forward' as const) : ('backward' as const),
      unit: type.includes('Word')
        ? ('word' as const)
        : type.includes('Line')
          ? ('line' as const)
          : ('character' as const),
    };
    return command('delete', init, `input:${type}`, (value, tx) => {
      const r =
        typeof value === 'object' && value
          ? (value as Record<string, any>)
          : null;
      if (
        !r ||
        !tx ||
        r === init ||
        (r.at === init.at &&
          (r.unit ?? init.unit) === init.unit &&
          (r.distance ?? 1) === 1 &&
          (r.direction ?? init.direction) === init.direction &&
          (r.reverse ?? !forward) === !forward &&
          r.offset === undefined &&
          r.length === undefined &&
          (r.root ?? root) === root)
      ) {
        removeDefault(sel, type);
        return;
      }
      const surface = es();
      if (!tx.selection() && r.at === undefined) tx.setSelection(sel);
      if (r.at === undefined) {
        if (r.direction === 'forward' || r.reverse === false) {
          surface?.textDeleteForward?.(tx, r);
        } else {
          surface?.textDeleteBackward?.(tx, r);
        }
      } else if (
        Array.isArray(r.at) &&
        (r.offset !== undefined || r.length !== undefined)
      ) {
        surface?.textDelete?.(tx, r.at, r.offset, r.length, r.root);
      } else {
        surface?.textDelete?.(
          tx,
          r.direction !== undefined && r.reverse === undefined
            ? { ...r, reverse: r.direction === 'backward' }
            : r
        );
      }
    });
  };

  const clearKey = () => {
    clearTimeout(timer);
    unidentified = false;
    pendingDelete = undefined;
  };
  const noteRejectedComposition = (event?: InputEvent) => {
    rejectedComposition ??= new Set();
    const blocks = rejectedComposition;
    blocks.add(readSelection()?.anchor.path[0] ?? 0);
    const tp = event && targetPoints(event);
    if (tp) blocks.add(tp[0].path[0]).add(tp[1].path[0]);
  };
  const finishRejectedComposition = () => {
    const blocks = rejectedComposition;
    if (!blocks) return;
    rejectedComposition = null;
    const pt = readSelection()?.anchor;
    if (pt) blocks.add(pt.path[0]);
    for (const i of blocks) repair(i);
    if (curSel()?.kind === 'node') clearEditableSel();
  };

  const setCompPin = (target = -1) =>
    observer.ignore(() => {
      slotView.clearPins?.('composition');
      if (target >= 0) slotView.pinBlock?.(target, 'composition');
    });

  const setLease = (active: boolean, point: Point | null = null) => {
    lease.active = active;
    lease.bufferedData = '';
    lease.committedData = '';
    lease.startPoint = point;
    compParent = active ? (point ? parentOf(point.path) : [0]) : null;
    lease.blockIndex = compParent?.[0] ?? -1;
    setCompPin(lease.blockIndex);
  };

  const reset = () => {
    clearKey();
    deferredComp.clear();
    setLease(false);
    clearNodeIme();
    rejectedComposition = null;
    nativeInsert = null;
    nativeDelete = undefined;
    dragSource = undefined;
    pointerFocus = 0;
    pinnedEdge = null;
    restoreUnlockedInlineVoids(editable);
  };

  const startComposition = (event: Event) => {
    if (readOnly || lease.active) return;
    const currentSel = curSel();
    if (currentSel?.kind === 'node') {
      if (!canReplaceNode(currentSel)) {
        noteRejectedComposition(event as InputEvent);
        return;
      }
      const idx = currentSel.paths[0]?.[0] ?? 0;
      if (mobile) keyboard?.reveal();
      setLease(true, { offset: 0, path: [idx, 0] });
      if (inNodeIme() && nodeImeHost) {
        const host = nodeImeHost;
        observer.ignore(() => {
          const r = blockEl(idx)?.getBoundingClientRect();
          host.style.cssText = `position:fixed;pointer-events:none;left:${r?.left ?? 0}px;top:${r?.top ?? 0}px`;
          for (const p of currentSel.paths) {
            const b = p.length === 1 ? blockEl(p[0]) : null;
            if (b) {
              b.style.opacity = '0';
              hiddenImeBlocks.push(b);
            }
          }
        });
      }
      return;
    }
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
    setLease(true, p);
  };

  const untrack = editor.subscribe((commit) => {
    if (!lease.active || !compParent) return;
    for (const step of commit.steps) {
      const mapped = lease.startPoint && mapPoint(lease.startPoint, step, root);
      lease.startPoint = mapped;
      compParent = mapped
        ? parentOf(mapped.path)
        : compParent && mapPath(compParent, step, root);
      lease.blockIndex = compParent?.[0] ?? -1;
      if (pendingComposition) {
        const a = mapPoint(pendingComposition.anchor, step, root);
        pendingComposition = a && mapped ? range(a, mapped) : null;
      }
    }
  });

  const endComp = (extra: number[], commit?: () => void) => {
    const stale = new Set([...deferredComp, ...extra]);
    reset();
    lease.lastEndAt = Date.now();
    commit?.();
    stale.forEach(repair);
    sync(undefined, true);
  };

  const finish = (event: Event) => {
    if (!lease.active) {
      if (rejectedComposition) {
        finishRejectedComposition();
      } else if (curSel()?.kind === 'node') {
        const pt = readSelection()?.anchor;
        if (pt) repair(pt.path[0]);
        clearEditableSel();
      }
      return;
    }
    const rawData = (event as CompositionEvent).data;
    const data =
      rawData === '' ? lease.committedData : (rawData ?? lease.bufferedData);
    const current = curSel();
    const sel =
      pendingComposition ??
      (lease.startPoint ? range(lease.startPoint) : selection());
    pendingComposition = null;
    terminalText = data;
    endComp(
      [
        lease.blockIndex >= 0 ? lease.blockIndex : (sel?.focus.path[0] ?? -1),
        readSelection()?.anchor.path[0] ?? -1,
      ],
      data
        ? current?.kind === 'node'
          ? () =>
              handleSpecialEdit(event, current, null, 'compositionEnd', data)
          : sel
            ? () => insert(sel, data, 'input:compositionEnd')
            : undefined
        : undefined
    );
    if (ios) observer.flushSoon(20);
  };

  const onStaleComposition = () => endComp([lease.blockIndex]);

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

  const runHistory = (redo: boolean) => {
    if (!replayHistory(editor, redo)) return false;
    sync();
    return true;
  };

  const insertBreak = (sel: TextSelection, soft: boolean, ev: Event) => {
    prevent(ev);
    if (
      soft &&
      (root === undefined || root === 'main') &&
      editor.kit.pluginsByKey.has('singleLine')
    ) {
      return;
    }
    const origin = soft ? 'input:insertLineBreak' : 'input:insertParagraph';
    if (!soft) {
      if (!locked(sel) && runInputSurface(sel, origin, false, null) !== null) {
        return;
      }
      if (applyRules(sel.focus, 'break', '\n')) return;
    }
    command(
      soft ? 'insertSoftBreak' : 'insertBreak',
      root !== undefined ? { root } : {},
      origin,
      (value, tx) => {
        const rec =
          !soft && typeof value === 'object' && value
            ? (value as {
                readonly at?: unknown;
                readonly root?: string;
                readonly splitReset?: unknown;
              })
            : undefined;
        if (
          tx &&
          rec &&
          (rec.at !== undefined ||
            rec.splitReset !== undefined ||
            (rec.root !== undefined && rec.root !== root))
        ) {
          es()?.breakInsert?.(tx, rec as any);
          return;
        }
        edit(sel, '\n', origin);
      }
    );
  };

  const handleSpecialEdit = (
    event: Event,
    current: EditorSelection | null,
    sel: TextSelection | null,
    type: string,
    text = '',
    fromKey = false
  ) => {
    prevent(event);
    const origin = `input:${type}`;
    const back = type.endsWith('Backward');
    const run = (tx: Transaction) => {
      if (feats().applyModelEdit?.(editor, tx, current, text, origin, root)) {
        return;
      }
      if (current?.kind === 'node') {
        if (text) {
          if (
            canReplaceNode(current) &&
            !(event as InputEvent).isComposing &&
            (type === 'insertText' ||
              type === 'insertReplacementText' ||
              type === 'compositionEnd')
          ) {
            es()?.sliceReplace?.(
              tx,
              { content: [mkPara(text)], openEnd: 0, openStart: 0 },
              { root }
            );
          }
        } else if (fromKey) {
          es()?.nodesRemove?.(tx, { at: current });
        }
        return;
      }
      if (!fromKey || !sel) return;
      const path = parentOf(sel.focus.path);
      if (path.length > 1) removeInlineAt(tx, path, sel.focus);
      else {
        const pt = adjacent(sel.focus, !back) ?? adjacent(sel.focus, back);
        pathRemoveChildren(tx, [], path[0], 1, root);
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
    };
    if (fromKey || current?.kind === 'node') txSync(run, origin);
    else editor.tx(run, { origin });
  };

  const before = (raw: Event) => {
    const event = raw as InputEvent;
    const type = event.inputType;
    if (event.defaultPrevented || isForeignEvent(event)) return;
    if (!event.isComposing && type && !type.includes('Composition')) {
      if (lease.active) onStaleComposition();
      if (rejectedComposition) finishRejectedComposition();
    }
    if (type === 'insertFromPaste' && transfer) {
      prevent(event);
      if (event.isTrusted) transfer.onBeforePaste?.();
      return;
    }
    const current = curSel();
    const terminal = terminalText;
    terminalText = null;
    if (!lease.active && current?.kind !== 'node') peers?.claim();
    if (
      !readOnly &&
      !lease.active &&
      current?.kind === 'node' &&
      type.includes('Composition')
    ) {
      startComposition(event);
      if (!lease.active) {
        prevent(event);
        return;
      }
    }
    if (
      readOnly ||
      (current?.kind === 'text' && locked(current)) ||
      (!lease.active &&
        (type === 'insertFromComposition' ||
          (!type && terminal && event.data === terminal)))
    ) {
      prevent(event);
      return;
    }
    if (type === 'historyUndo' || type === 'historyRedo') {
      prevent(event);
      runHistory(type === 'historyRedo');
      return;
    }
    if (!lease.active) {
      const active = isFocused();
      const nonVoid = current?.kind === 'text' && !voidAt(current.focus);
      if (
        !slotView.isVirtualized &&
        editable.isConnected &&
        (anchorNode || active) &&
        nonVoid &&
        !domSel()?.rangeCount
      ) {
        return;
      }
      if (
        active &&
        !EDITOR_INTERNALS.get(editor)?.getStoredMarks?.() &&
        !feats().requireModelInput?.(editor) &&
        (!current || nonVoid)
      ) {
        importSelection();
      }
    }
    const sel = activeSel();
    if (type === 'insertCompositionText' || type === 'deleteCompositionText') {
      if (!lease.active) setLease(true, sel?.focus ?? null);
      lease.bufferedData = type.startsWith('d') ? '' : (event.data ?? '');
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
      if (
        (feats().applyModelEdit || current?.kind === 'node') &&
        /^(?:delete|insert)/.test(type)
      ) {
        handleSpecialEdit(event, current, null, type, event.data ?? '');
      }
      return;
    }
    if (type === 'insertText' && !event.cancelable) {
      nativeInsert = sel;
      return;
    }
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
      const r =
        tp &&
        comparePoints(tp[0], tp[1]) &&
        !(
          tp[0].path.length !== tp[1].path.length &&
          type.startsWith('deleteContent')
        ) &&
        sameBlock(tp, true)
          ? range(tp[0], tp[1])
          : null;
      const target = r && !locked(r) ? deletionTarget(r, type, atNode) : null;
      prevent(event);
      if (target) {
        if (event.cancelable) remove(target, type);
        else nativeDelete = () => remove(target, type);
      } else if (
        unidentified &&
        (type === 'deleteContentBackward' || type === 'deleteWordBackward')
      ) {
        clearKey();
        pendingDelete = () => {
          clearKey();
          if (!destroyed && !readOnly && selection() === sel) remove(sel, type);
        };
        timer = setTimeout(pendingDelete, 80);
      } else remove(sel, type);
    } else if (type.startsWith('insert')) {
      if (type === 'insertParagraph' || type === 'insertLineBreak') {
        insertBreak(sel, type === 'insertLineBreak', event);
      } else {
        prevent(event);
        if (type === 'insertTranspose' && collapsed) {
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
          return;
        }
        const rep = type === 'insertReplacementText';
        const data = rep
          ? (event.data ?? event.dataTransfer?.getData('text/plain') ?? '')
          : event.data;
        if (!rep && !data) return;
        const text = data as string;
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
        if (rep) {
          if (!edit(replace, text, 'dom:autocorrect')) {
            repair(replace.focus.path[0] ?? 0);
          }
        } else insert(replace, text);
      }
    }
  };

  let plainPasteShortcut = false;
  const takePlainPasteShortcut = () => {
    const active = plainPasteShortcut;
    plainPasteShortcut = false;
    return active;
  };
  const inputContext: TransferMount = {
    commitCollapsedSelection: setCaret,
    compLease: lease,
    deleteSelectionInTx: erase,
    edit,
    editable,
    editor,
    foreignSurfaces,
    getActiveSelection: activeSel,
    getSelectionClaims: () => peers?.claims ?? null,
    inEditable,
    isCollapsedSelection,
    isDestroyed: () => destroyed,
    isForeign,
    isReadOnly: () => readOnly,
    isSchemaInline: (type: string) => schema().isInline(type),
    onSelectionChange: importSelection,
    options: liveOpts,
    range,
    readNode: atNode,
    root,
    runInputRules: applyRules,
    setCachedDomSel: (node) => {
      anchorNode = node;
    },
    slotView,
    syncSelectionToDOM: sync,
    takePlainPasteShortcut,
  };

  const keydown = (raw: Event) => {
    const event = raw as KeyboardEvent;
    const { altKey, ctrlKey, isTrusted, key, metaKey, shiftKey } = event;
    const keyLower = key?.toLowerCase() ?? '';
    const foreign = isForeignEvent(event);
    const apple = usesAppleDOMHotkeys(event);
    plainPasteShortcut =
      !foreign &&
      shiftKey &&
      metaKey === apple &&
      ctrlKey === !apple &&
      !(ctrlKey && altKey && event.getModifierState?.('AltGraph')) &&
      (keyLower === 'v' || event.code?.toLowerCase() === 'keyv');
    const isNavKey = /^(Arrow|Home|End)/.test(key);
    const plain = !altKey && !metaKey && !ctrlKey;
    const charKey = typeof key === 'string' && key.length === 1;
    const composingKey = isComposingKeyEvent(event);
    if (!foreign) {
      if (!composingKey) {
        if (lease.active && isTrusted) onStaleComposition();
        finishRejectedComposition();
        if (canImportSelection() && observer.readSelection()) {
          importSelection(true);
        }
      }
      if (
        safari &&
        key === 'Enter' &&
        plain &&
        !shiftKey &&
        Date.now() - lease.lastEndAt < 100
      ) {
        lease.lastEndAt = 0;
        prevent(event);
        return;
      }
      if (!lease.active && !event.defaultPrevented) peers?.claim();
      if (
        runEditableKeyDownHandler(
          editable,
          event,
          editor,
          readOnly,
          lease.active
        ) ||
        (mobile && shiftKey && plain && charKey)
      ) {
        return;
      }
      if (isNavKey) {
        pinnedEdge = null;
        peers?.openKeyGesture();
      }
      if (android && key === 'Control') ctrl = true;
      unidentified = android && (ctrlKey || ctrl) && key === 'Unidentified';
    }
    const redo = historyKey(event);
    if (
      !readOnly &&
      redo !== undefined &&
      (!foreign || (!event.defaultPrevented && !lease.active)) &&
      (android || runHistory(redo))
    ) {
      prevent(event);
      return;
    }
    if (foreign) return;
    const lineKey =
      ctrlKey &&
      !metaKey &&
      !altKey &&
      !android &&
      (keyLower === 'a' || keyLower === 'e') &&
      apple;
    const setRoot = isSetRoot();
    if (!lineKey && (ctrlKey || metaKey) && !altKey && keyLower === 'a') {
      const blocks = childrenGet(editor, root);
      const idx = setRoot ? activeSel()?.focus.path[0] : undefined;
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
    const horizArrow = key === 'ArrowRight' || key === 'ArrowLeft';
    const sel =
      isTrusted &&
      current?.kind === 'text' &&
      horizArrow &&
      !projectedSelection()
        ? (readSelection() ?? selection())
        : activeSel();
    const back = key === 'Backspace';
    const del = key === 'Delete';
    const delType = (fwd: boolean) =>
      fwd ? 'deleteContentForward' : 'deleteContentBackward';
    const voidFocus = Boolean(sel && voidAt(sel.focus));
    const collapsed = Boolean(sel && isCollapsedSelection(sel));
    if (back || del) {
      if (readOnly || (sel && locked(sel))) {
        prevent(event);
        return;
      }
      if (current?.kind === 'node' || (collapsed && voidFocus)) {
        handleSpecialEdit(event, current, sel, delType(del), '', true);
        return;
      }
    }
    if (
      !readOnly &&
      current?.kind === 'node' &&
      !setRoot &&
      plain &&
      !composingKey &&
      charKey
    ) {
      if (!inNodeIme()) {
        handleSpecialEdit(event, current, sel, 'insertText', key, true);
      }
      return;
    }
    const objArrow = () =>
      feats().objectArrow?.(inputContext, event, current, sel, blockPath);
    if (!sel) {
      objArrow();
      return;
    }
    if (!readOnly && !metaKey && !altKey) {
      if (
        key === 'Enter' &&
        !ctrlKey &&
        sel.focus.path.length === 2 &&
        voidFocus
      ) {
        prevent(event);
        txSync(
          (tx) => {
            const i = sel.focus.path[0] + 1;
            pathInsertChildren(tx, [], i, [mkPara()], root);
            setCaret(tx, { offset: 0, path: [i, 0] });
          },
          'input:insertParagraph',
          { force: true }
        );
        return;
      }
      if (ctrlKey && key === 'o') {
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
    }
    if (feats().table?.handleTableKeyDown(inputContext, event) || objArrow()) {
      return;
    }
    const navCommit = (pt: Point) =>
      commitSelection(
        range(shiftKey ? sel.anchor : pt, pt),
        true,
        'input:navigation'
      );
    const navDir = plain && horizArrow ? key : null;
    if (navDir !== lastNavDir) {
      lastNavDir = navDir;
      prevNavPoint = null;
      prevPrevNavPoint = null;
    }
    if (isNavKey && !setRoot && (shiftKey || collapsed)) {
      if (
        !lease.active &&
        !event.isComposing &&
        isFocused() &&
        !domSel()?.rangeCount &&
        !projectedSelection()
      ) {
        sync(undefined, true);
      }
      let next = navigationPoint(
        editor,
        event,
        sel.focus,
        adjacent,
        root,
        slotView.navigateVertical,
        hitCoords,
        blockEl,
        toDom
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
          win &&
          !editable.dispatchEvent(
            new win.Event('selectstart', {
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
    } else if (
      !setRoot &&
      plain &&
      (key === 'ArrowDown' || key === 'ArrowUp')
    ) {
      const [start, end] = orderedSelectionPoints(sel);
      const down = key === 'ArrowDown';
      (
        editable as HTMLElement & { readonly __edWidgetHooks?: WidgetHoleHooks }
      ).__edWidgetHooks?.syncStaticWidgetNav?.(
        editable,
        blockEl,
        (down ? end : start).path[0],
        down ? 1 : -1
      );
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
      pinnedEdge = null;
      prevent(event);
      const edge = lineEdge(
        editor,
        domSel(),
        sel.focus,
        blockEl(sel.focus.path[0]),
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
      const desktop = !mobile && !lease.active && !composingKey;
      if (
        key === 'Enter' &&
        (desktop ? shiftKey || !voidFocus : !isTrusted && !voidFocus)
      ) {
        insertBreak(sel, shiftKey, event);
      } else if (
        (back || del) &&
        ((desktop && !shiftKey && isStructuralDeleteBoundary(sel, del)) ||
          (!isTrusted && !voidFocus))
      ) {
        prevent(event);
        remove(sel, delType(del));
      }
    }
  };

  const surfaceClipboard = () => {
    const rt = getSurfaceRuntime(editor);
    return rt ? es()?.getClipboard?.(rt) : undefined;
  };

  const paste = (event: Event) => {
    if (event.defaultPrevented || isForeignEvent(event)) return;
    const data = (event as ClipboardEvent).clipboardData;
    if (!data) return;
    if (takePlainPasteShortcut()) markPlainTextPaste(data);
    prevent(event);
    if (readOnly) return;
    const clipboard = surfaceClipboard();
    const rawSel = activeSel();
    const sel =
      rawSel && !isCollapsedSelection(rawSel)
        ? (getDeco()?.del(blockEl, getBlock, rawSel, true, false) ?? rawSel)
        : rawSel;
    if (clipboard && sel && sel !== rawSel) {
      editor.tx((tx) => tx.setSelection(sel), {
        origin: 'input:atomic-expand',
        save: false,
      });
    }
    const text = data.getData('text/plain');
    const upload =
      !isPlainTextPaste(data) &&
      data.files?.length &&
      feats().getUploadSubmitFn?.(editor);
    const inserted = Boolean(
      upload
        ? upload(data.files, { replaceEmpty: true })
        : !sel && blockCount(editor, root) === 0 && text
          ? editor.tx(
              (tx) => {
                tx.tags.add('paste');
                pathInsertChildren(tx, [], 0, [mkPara(text)], root);
                setCaret(tx, { offset: text.length, path: [0, 0] });
              },
              { merge: false, origin: 'clipboard:paste' }
            )
          : clipboard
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
    const rawSel = activeSel();
    const nodeSelection =
      current?.kind === 'node' && current.paths.length > 0 ? current : null;
    if (
      !data ||
      event.defaultPrevented ||
      isForeignEvent(event) ||
      (!nodeSelection && (!rawSel || isCollapsedSelection(rawSel)))
    ) {
      return;
    }
    prevent(event);
    const keptNodePaths = nodeSelection
      ? nodeSelection.paths.filter(
          (p) => !(p.length === 1 && isExcludedCopyBlock(editor, root, p[0]))
        )
      : null;
    if (keptNodePaths && !keptNodePaths.length) return;
    const sel =
      !nodeSelection && rawSel && !isCollapsedSelection(rawSel)
        ? (getDeco()?.del(blockEl, getBlock, rawSel, true, false) ?? rawSel)
        : rawSel;
    const cb = surfaceClipboard();
    if (cb) {
      const filteredNode =
        nodeSelection &&
        keptNodePaths &&
        keptNodePaths.length !== nodeSelection.paths.length
          ? { ...nodeSelection, paths: keptNodePaths }
          : null;
      const nextSel = filteredNode ?? (sel && sel !== rawSel ? sel : null);
      if (nextSel) {
        editor.tx((tx) => tx.setSelection(nextSel), {
          origin: 'input:clipboard-scope',
          save: false,
        });
      }
      cb.writeSelection(data);
      if (filteredNode && nodeSelection && event.type !== 'cut') {
        editor.tx((tx) => tx.setSelection(nodeSelection), {
          origin: 'input:clipboard-scope',
          save: false,
        });
      }
    } else if (sel) {
      const [a, b] = orderedSelectionPoints(sel);
      let out = '';
      for (
        let cur: Point | null = a, prevBlk = a.path[0];
        cur;
        cur = adjacent(cur, true)
      ) {
        if (cur.path[0] > prevBlk) {
          out += '\n'.repeat(cur.path[0] - prevBlk);
          prevBlk = cur.path[0];
        }
        const leaf = atNode(cur.path);
        const end = pathEquals(cur.path, b.path);
        if (isTextNode(leaf)) {
          out += leaf.text.slice(
            cur === a ? a.offset : 0,
            end ? b.offset : undefined
          );
        }
        if (end) break;
      }
      data.setData('text/plain', out);
    }
    if (event.type === 'cut' && !readOnly) {
      if (nodeSelection && keptNodePaths) {
        txSync(
          (tx) =>
            es()?.nodesRemove?.(tx, {
              at:
                keptNodePaths.length === nodeSelection.paths.length
                  ? nodeSelection
                  : { ...nodeSelection, paths: keptNodePaths },
            }),
          'clipboard:cut'
        );
      } else if (sel) edit(sel, '', 'clipboard:cut');
    }
  };

  const index = (ev: Event) => {
    const t = getComposedEventTarget(ev);
    return isNode(t)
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
        : hitEvent(e),
    (a, b) => commitSelection(range(a, b), true)
  );

  const onWinPointer = (ev: Event) => {
    const t = getComposedEventTarget(ev);
    const hit = isNode(t) && inEditable(t);
    const touch = (ev as PointerEvent).pointerType === 'touch';
    if (ev.type === 'pointerdown') {
      if (hit) pinnedEdge = null;
      pointerFocus = hit ? (touch ? 2 : 1) : 0;
      return;
    }
    desktopDrag.clear();
    const activeHit = ev.type !== 'pointercancel' && hit;
    pointerFocus = activeHit && touch && pointerFocus === 2 ? 1 : 0;
    if (
      activeHit &&
      ev.isTrusted &&
      !ev.defaultPrevented &&
      !projectedSelection() &&
      !feats().mountPointer &&
      curSel()?.kind !== 'node'
    ) {
      importSelection();
      const s = selection();
      if (
        s &&
        isCollapsedSelection(s) &&
        voidAt(s.focus) &&
        isInline(atNode(parentOf(s.focus.path))) &&
        !elOf(t)?.closest?.('[data-editor-void]')
      ) {
        const after = adjacent(s.focus, true);
        if (after?.path[0] === s.focus.path[0]) {
          commitSelection(range(after), true);
        }
      }
    }
  };
  const native: Listener[] = [
    [editable, 'beforeinput', before],
    [
      editable,
      'blur',
      () => {
        pointerFocus = 0;
        tripleClickPt = null;
        restoreUnlockedInlineVoids(editable);
        finishRejectedComposition();
        if (!lease.active) clearNodeIme();
      },
    ],
    [
      editable,
      'click',
      (ev) => {
        pointerFocus = 0;
        const target = getComposedEventTarget(ev);
        if (isForeign(target)) return;
        if (ev.isTrusted && !ev.defaultPrevented) {
          if (feats().requireModelInput?.(editor)) importSelection();
          if (
            !readOnly &&
            !lease.active &&
            isFocused() &&
            !domSel()?.rangeCount &&
            !curSel()
          ) {
            const b0 = getBlock(0);
            const pt =
              hitEvent(ev as MouseEvent) ??
              (isElementNode(b0) ? firstLeaf(b0.children, [0]) : null);
            if (pt) commitSelection(range(pt), true);
          }
        }
        if (
          curSel()?.kind === 'node' &&
          !ev.defaultPrevented &&
          !elOf(target)?.closest?.(
            'button,[contenteditable="false"],[data-editor-void]'
          )
        ) {
          const next = readSelection();
          if (next && !voidAt(next.focus)) commitSelection(next);
        }
        if (!liveOpts.onSemanticClick) return;
        for (
          let el = elOf(target);
          el && el !== editable;
          el = el.parentElement
        ) {
          for (const attrName of SEMANTIC_ATTRS) {
            const attrValue = getAttr(el, attrName);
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
    ],
    [editable, 'compositionend', finish],
    [editable, 'compositionstart', startComposition],
    [
      editable,
      'compositionupdate',
      (ev) => {
        if (rejectedComposition) {
          noteRejectedComposition();
          return;
        }
        lease.bufferedData = (ev as CompositionEvent).data;
      },
    ],
    [editable, 'copy', copy],
    [editable, 'cut', copy],
    [
      editable,
      'dragend',
      () => {
        dragSource = undefined;
      },
    ],
    [
      editable,
      'dragover',
      (ev) => {
        if (
          dragSource !== undefined ||
          (!readOnly &&
            !isForeignEvent(ev) &&
            (ev as DragEvent).dataTransfer?.types.includes('Files') &&
            feats().getUploadSubmitFn?.(editor))
        ) {
          prevent(ev);
        }
      },
    ],
    [
      editable,
      'dragstart',
      (ev) => {
        if (options.dragRuntime || editor.kit.slots.has('dragRuntime')) {
          options.dragSession?.handleDragStart(ev as DragEvent);
        } else if (!readOnly) dragSource = index(ev);
      },
    ],
    [
      editable,
      'drop',
      (ev) => {
        const from = dragSource;
        dragSource = undefined;
        if (readOnly || ev.defaultPrevented || isForeignEvent(ev)) return;
        const drag = ev as DragEvent;
        if (
          drag.dataTransfer?.files?.length &&
          feats().handleDroppedFilesUpload?.(
            {
              ...inputContext,
              findEnclosingBlockEl,
              getUploadSubmitFn: feats().getUploadSubmitFn,
            },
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
        prevent(ev);
        editor.tx(
          (tx) => pathMoveNode(tx, [from], [from < to ? to - 1 : to], root),
          { origin: 'input:drop' }
        );
      },
    ],
    [
      editable,
      'focus',
      () => {
        observer.noteFocus();
        const pressed = isPointerPressed();
        pointerFocus = 0;
        if (pressed) return;
        const shown = readSelection();
        if (shown && !isCollapsedSelection(shown)) importSelection();
        else sync(undefined, true, peers?.parkedText() ?? null);
      },
    ],
    [
      editable,
      'input',
      (ev) => {
        if (isForeignEvent(ev)) return;
        if (rejectedComposition) {
          noteRejectedComposition();
          return;
        }
        if (lease.active) {
          if (curSel()?.kind === 'node') return;
          const dom = domSel();
          const tn = dom?.anchorNode;
          if (
            isTextDOM(tn) &&
            dom?.isCollapsed &&
            lease.bufferedData &&
            inEditable(tn)
          ) {
            const val = tn.nodeValue ?? '';
            const sb = getDeco()?.slice(tn);
            const i =
              Math.max(0, (lease.startPoint?.offset ?? 0) - (sb?.[0] ?? 0)) +
              Number(val.startsWith('\uFEFF'));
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
        const { data, inputType, isComposing, isTrusted } = ev as InputEvent;
        if (pending) {
          committingNativeInsert = true;
          try {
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
          return;
        }
        const sel = selection();
        const currentBlockCount = blockCount(editor, root);
        const detached = (el: HTMLElement | null | false) =>
          Boolean(el && !editable.contains(el));
        if (
          currentBlockCount > 0 &&
          (detached(sel && blockEl(sel.focus.path[0])) ||
            detached(blockEl(0)) ||
            (slotView.getMountedCount() > 0 && !editable.childElementCount))
        ) {
          observer.ignore(() =>
            slotView.mountAll(
              childrenGet(editor, root),
              keyOf,
              chunksGet(editor, root)
            )
          );
          if (!readOnly && sel && !isComposing) {
            if (inputType.startsWith('delete')) {
              remove(sel, inputType);
            } else if (inputType === 'insertText' && data) {
              edit(sel, data, 'input:insertText');
            }
          }
          sync(undefined, true);
          return;
        }
        if (!sel || isComposing || inputType !== 'insertText' || !data) {
          return;
        }
        const dom = domSel();
        const leaf = atNode(sel.focus.path);
        const li = (dom?.focusOffset ?? 0) - data.length;
        const sb = getDeco()?.slice(dom?.focusNode);
        const raw = isTextNode(leaf)
          ? leaf.text.slice(sb?.[0] ?? 0, sb?.[1])
          : null;
        if (
          isTrusted ||
          (raw !== null &&
            li >= 0 &&
            dom?.focusNode?.nodeValue ===
              raw.slice(0, li) + data + raw.slice(li))
        ) {
          const applied = edit(
            isTrusted
              ? sel
              : range({ ...sel.focus, offset: (sb?.[0] ?? 0) + li }),
            data,
            'input:insertText'
          );
          if (!applied || !isTrusted) {
            repair(sel.focus.path[0]);
            sync();
          }
        }
      },
    ],
    [editable, 'keydown', keydown],
    [
      editable,
      'keyup',
      (ev) => {
        const ke = ev as KeyboardEvent;
        const k = curSel()?.kind;
        const isArrow =
          typeof ke.key === 'string' && ke.key.startsWith('Arrow');
        if (k === 'grid' || (k === 'node' && isArrow)) {
          sync();
        } else if (ke.shiftKey && isArrow) importSelection();
        const redo =
          android && !lease.active && !readOnly
            ? historyKey(ke, ctrl || Boolean(pendingDelete))
            : undefined;
        if (ke.key === 'Control') ctrl = false;
        if (redo !== undefined) {
          clearKey();
          runHistory(redo);
        } else if (pendingDelete && ke.key === 'Backspace') pendingDelete();
      },
    ],
    [
      editable,
      'mousedown',
      (ev) => {
        tripleClickPt = null;
        if (!ev.defaultPrevented && !lease.active) {
          if (!feats().mountPointer) peers?.onMouseDown();
          feats().handleCodeBlockPointerDown?.(
            {
              ...inputContext,
              findEnclosingBlockEl,
              getSelectionForEditable,
              isInsideNestedEditorRoot,
              readDOMSelectionRange,
              toDOMPoint,
            },
            ev,
            ev as MouseEvent
          );
          const me = ev as MouseEvent;
          const targetEl = elOf(getComposedEventTarget(ev));
          if (
            !ev.defaultPrevented &&
            me.button === 0 &&
            me.detail >= 3 &&
            !(me.shiftKey || me.ctrlKey || me.metaKey || me.altKey) &&
            targetEl?.isContentEditable &&
            inEditable(targetEl)
          ) {
            tripleClickPt = hitEvent(me);
          }
        }
      },
    ],
    [
      doc,
      'mouseup',
      (ev) => {
        const pt = tripleClickPt;
        tripleClickPt = null;
        const me = ev as MouseEvent;
        const dom = domSel();
        if (
          !pt ||
          ev.defaultPrevented ||
          lease.active ||
          me.button !== 0 ||
          me.detail < 3 ||
          (!readOnly && !isFocused()) ||
          (dom && !dom.isCollapsed)
        ) {
          return;
        }
        const leaf = atNode(pt.path);
        let sel: TextSelection | null = null;
        if (isTextNode(leaf) && leaf.text.includes('\n')) {
          const { text } = leaf;
          const off = clampOffset(pt.offset, text.length);
          const nextNl = text.indexOf('\n', off);
          sel = range(
            {
              offset: off ? text.lastIndexOf('\n', off - 1) + 1 : 0,
              path: pt.path,
            },
            { offset: nextNl === -1 ? text.length : nextNl, path: pt.path }
          );
        } else {
          const bp = blockPath(pt.path);
          const block = atNode(bp);
          if (isElementNode(block) && !isVoid(block)) {
            const nextBp = nextSiblingPath(bp);
            const nextBlock = atNode(nextBp);
            const nextStart =
              isElementNode(nextBlock) &&
              !isVoid(nextBlock) &&
              !schema().element(nextBlock.type)?.isolating
                ? firstLeaf(nextBlock.children, nextBp)
                : null;
            sel = range(
              firstLeaf(block.children, bp),
              nextStart && pathEquals(blockPath(nextStart.path), nextBp)
                ? nextStart
                : findLastLeafPoint(block, bp)
            );
          }
        }
        if (sel && !isCollapsedSelection(sel)) commitSelection(sel, true);
      },
    ],
    [editable, 'paste', paste],
    [
      editable,
      'pointerdown',
      (ev) => {
        const target = getComposedEventTarget(ev);
        if (isForeign(target) || feats().mountPointer || isSetRoot()) return;
        peers?.onPointerDown();
        desktopDrag.onDown(ev as PointerEvent);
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
          prevent(ev);
          editable.focus({ preventScroll: true });
        }
        commitSelection(
          range(firstLeaf(node.children, [i])),
          readOnly ? undefined : true
        );
      },
    ],
    ...(['pointerdown', 'pointerup', 'pointercancel'] as const).map(
      (e) => [win ?? doc, e, onWinPointer, true] as const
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
        if (isNode(t) && !inEditable(t)) return;
        desktopDrag.onMove(ev as PointerEvent);
      },
    ],
    [doc, 'selectionchange', importSelection],
    [
      doc,
      'keydown',
      (ev) => {
        pointerFocus = 0;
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

  const stages = bindEditorStages(
    editor,
    editable,
    () => {
      transfer?.destroy();
      transfer = feats().mountClipboard?.(inputContext);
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
    afterCommit(commit, track, structureChanged, isLocal, focused) {
      if (lease.active) {
        const target = lease.blockIndex;
        deferredComp.delete(target);
        const stale = [...deferredComp];
        deferredComp.clear();
        if (
          target < 0 ||
          !slotView.isPinned?.(target, 'composition') ||
          stale.length
        ) {
          setCompPin(target);
        }
        stale.forEach(repair);
      }
      const origin = commit.meta.origin ?? '';
      if (origin !== 'dom:selection') pinEdge(selection());
      const baseShouldSync =
        (commit.selectionChanged || structureChanged) &&
        origin !== 'dom:selection' &&
        origin !== 'footnote:focus-definition' &&
        (isLocal || structureChanged || !isVirtualHideSuppressed());
      const nativeNoSync =
        committingNativeInsert &&
        !commit.sessionSwapped &&
        !commit.kitChanged &&
        commit.docChanged &&
        commit.steps.length > 0 &&
        commit.steps.every(
          (s) => s.kind === 'spliceText' || s.kind === 'setSelection'
        ) &&
        !track.written &&
        !track.structural;
      if (peers) {
        return peers.afterCommit(
          commit,
          track,
          structureChanged,
          baseShouldSync,
          nativeNoSync,
          focused
        );
      }
      if (!baseShouldSync) return false;
      if (!nativeNoSync) sync(track, false);
      return true;
    },
    beforeCommit() {
      nativeInsert = null;
      nativeDelete = undefined;
      peers?.beforeCommit();
      return { node: anchorNode, structural: false, written: false };
    },
    destroy() {
      destroyed = true;
      desktopDrag.clear();
      observer.disconnect();
      keyboard?.destroy();
      stages.destroy();
      untrack();
      transfer?.destroy();
      peers?.destroy();
      reset();
      forgetDOMSelectionRecordWithin(getTreeForEditable(editable), editable);
    },
    isComposing: () => lease.active,
    deferComp(i) {
      if (lease.active) deferredComp.add(i);
    },
    observer,
    onFocusIn() {
      if (!isPointerPressed() && peers?.claim(false)) sync(undefined, true);
    },
    onSessionSwapped() {
      reset();
      transfer?.onSessionSwapped();
    },
    syncSelectionToDOM: sync,
    syncView: (focused) => (peers ? peers.sync(focused) : (sync(), true)),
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
