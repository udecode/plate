import {
  blockAt,
  blockCount,
  childrenGet,
  chunksGet,
  type Commit,
  type Descendant,
  type Editor,
  type ElementNode,
  facet,
  inputRuleFacet,
  isElementNode,
  isTextNode,
  nodeGet,
  type NodeKey,
  nodeKey,
  type Path,
  pathEquals,
  type Point,
  type Selection as EditorSelection,
  slotFacet,
  textDeleteAt,
  type TextSelection,
  type Transaction,
} from '../../core';
import { hasCommandOverrides, runCommandWithBase } from '../../core/command';
import {
  EDITOR_INTERNALS,
  getSurfaceRuntime,
  unwrapParentEditor,
} from '../../core/commit-pipeline';
import { collectNodeText } from '../../core/node-query';
import { isFunction, isObj, isString } from '../../core/plugin-utils';
import { explicitRootOf } from '../../core/selection-root';
import { normalizeRoot } from '../../core/step-validate';
import { invertSteps } from '../../core/steps';
import {
  isPlainTextPaste,
  markPlainTextPaste,
} from '../../core/transfer-formats';
import { isPointLike, isRangeLike } from '../../core/tx-delete';
import { extractLeafMarks as extractRawLeafMarks } from '../../core/tx-utils';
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
  isEditableActiveTarget,
  isOwnedBlockVoidContentNode,
} from '../editing-host';
import { isAltGraphEvent } from '../hotkey-match.internal';
import {
  createCompositionLease,
  DEFER_COMPOSITION_MERGE_TAG,
  mapCompositionCommit,
  setCompositionLease,
  syncCompositionPin,
} from '../ime-runtime';
import {
  codePointStep,
  comparePoints,
  findEnclosingBlockEl,
  findLastLeafPoint,
  firstLeafPoint as firstLeaf,
  isCollapsedSelection,
  isInsideNestedEditorRoot,
  lineBounds,
  nextSiblingPath,
  nodeFocusTarget,
  orderedSelectionPoints,
} from '../input-helpers';
import {
  deletionTarget,
  lineEdge,
  navigationPoint,
  removeInlineAndMergeSiblings,
  resolveBounceFreeMotion,
  wordDeleteOffset,
} from '../motion';
import {
  createDOMObserver,
  type DOMObserver,
  getComposedEventTarget,
} from '../observer';
import {
  getActiveElement,
  isIOSBrowser,
  usesAppleDOMHotkeys,
} from '../platform';
import { createDesktopDragTracker, posAtCoords } from '../pointer';
import { toDOMPoint } from '../reconciler';
import {
  clearDOMSelection,
  forgetDOMSelectionRecordWithin,
  getRecordedSelectionAssoc,
  getSelectionForEditable,
  getTreeForEditable,
  isVirtualHideSuppressed,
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
import {
  applyInputRulesAt,
  dropNodeAt,
  eraseModelRange,
  findAdjacentPoint,
  firstBlockLeaf,
  insertParagraphAt,
  joinBlockBoundary,
  makeParagraphNode,
  parentOf,
  removeNodeSelectionInTx,
  resolveTextBlockPath,
  splitModelBlockAt,
  txNodeAt,
} from './model-edit';
import { isObjectBlock } from './object-selection';
import { fromDOMPoint, getDeco, isExcludedCopyBlock } from './points';
import type { Transfer, TransferMount } from './transfer';

export { fromDOMPoint };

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
    forceResetRanges?: boolean | 'repaint',
    overrideSel?: TextSelection | null
  ) => void;
  readonly syncView: (focused: boolean) => boolean;
  readonly updateHandlers: (patch: Partial<MountOptions>) => void;
  readonly updateReadOnly: (readOnly: boolean) => void;
}

const extractLeafMarks = (node: Descendant | null | undefined) => {
  const m = isTextNode(node) ? extractRawLeafMarks(node) : null;
  return m && Object.keys(m).length ? m : null;
};

/** Connect browser input to the currently mounted model and selection. */
export function attachInputController(
  editable: HTMLElement,
  editor: Editor,
  slotView: MountedBlockSlotView,
  foreignSurfaces: ForeignSurfaceRegistry,
  options: MountOptions &
    TransferMount['options'] & {
      readonly repairBlock: (index: number, block: Descendant) => void;
    }
): InputControllerHandle {
  const root = normalizeRoot(options.root ?? editor?.state.root);
  const { peerViews } = options;
  const doc = editable.ownerDocument;
  const win = doc.defaultView;
  const ua = win?.navigator.userAgent ?? '';
  const android = /Android/i.test(ua);
  const ios = isIOSBrowser(doc);
  const mobile = android || ios;
  const safari = /Safari/i.test(ua) && !/Chrome|Chromium|Edg|Firefox/i.test(ua);
  const observer = createDOMObserver();
  observer.connect(editable);
  const liveOpts = { ...options };
  const keyboard = watchKeyboard(editable, options.scrollContainer);
  const lease = createCompositionLease();
  const isComp = () => lease.active;

  let compBuf = '';
  let compData = '';
  let compEndAt = 0;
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
  let rejectedComposition: Set<number> | null = null;
  let rejectedVoidComp = false;
  let nodeImeHost: HTMLSpanElement | null = null;
  let hiddenImeBlocks: HTMLElement[] = [];
  const deferredComp = new Set<number>();
  let terminalText: string | null = null;
  let lastNavDir: 'ArrowLeft' | 'ArrowRight' | null = null;
  let prevNavPoint: Point | null = null;
  let prevPrevNavPoint: Point | null = null;
  let transfer: Transfer | undefined;

  const schema = () => editor.state.schema;
  const curSel = () => editor.state.selection;
  const getBlock = (i: number) => blockAt(editor, i, root);
  const atNode = (p: Path) => nodeGet(editor, p, root);
  const txNode = (tx: Transaction, p: Path) => txNodeAt(tx, p, root);
  const domSel = () => getSelectionForEditable(editable);
  const feats = () => inputFeatures(editor);
  const insertPara = (tx: Transaction, p: number | Path, text = '') =>
    insertParagraphAt(
      editor,
      root,
      tx,
      typeof p === 'number' ? [p] : p,
      range,
      text
    );
  const builtinCmd = (name: string) =>
    editor.state.plugins.builtinCommands?.get(name);
  const IME_HOST_STYLE = 'position:fixed;pointer-events:none;';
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
  const isReadOnlyEl = (n: unknown) =>
    isElementNode(n) && schema().getElementBehavior(n).readOnly;
  const isIsolating = (n: ElementNode) =>
    Boolean(schema().element(n.type)?.isolating);
  const hasAnc = (p: Point, fn: (n: unknown) => boolean) =>
    p.path.some((_, i) => fn(atNode(p.path.slice(0, i + 1))));
  const isLocked = (p: Point) => hasAnc(p, isReadOnlyEl);
  const locked = (s: TextSelection) => isLocked(s.anchor) || isLocked(s.focus);
  const toPoint = (node: Node, offset: number) =>
    fromDOMPoint(editable, getBlock, node, offset);
  const inEditable = (node: Node | null) =>
    Boolean(
      node &&
      editable.contains(node) &&
      !isInsideNestedEditorRoot(editable, node) &&
      (!foreignSurfaces.contains(node) ||
        isOwnedBlockVoidContentNode(editable, node, foreignSurfaces))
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
  const voidAt = (p: Point) => hasAnc(p, isVoid);
  const isVoidCaret = (s: EditorSelection | null | undefined): boolean =>
    Boolean(s?.kind === 'text' && isCollapsedSelection(s) && voidAt(s.focus));
  const inlineAt = (p: Point) => isInline(atNode(parentOf(p.path)));
  const isInlinePeer = (p: Point, other: Point): boolean => {
    const leaf = atNode(p.path);
    if (!isTextNode(leaf)) return false;
    const bp = blockPath(p.path);
    const pIn = inlineAt(p);
    for (const fwd of [false, true]) {
      if (p.offset !== (fwd ? leaf.text.length : 0)) continue;
      const adj = adjacent(p, fwd);
      if (
        adj &&
        !comparePoints(adj, other) &&
        pathEquals(blockPath(adj.path), bp) &&
        !pathEquals(parentOf(adj.path), parentOf(p.path)) &&
        (pIn || inlineAt(adj))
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
    if (block) options.repairBlock(i, block);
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
    for (const el of els) el.style.opacity = '';
    host.remove();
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
    if (host?.parentNode !== editable || host.textContent) {
      host?.remove();
      host = doc.createElement('span');
      host.setAttribute('data-editor-root-chrome-ignore', 'true');
      host.setAttribute('data-editor-node-selection-ime', 'true');
      host.appendChild(doc.createElement('br'));
      editable.appendChild(host);
      nodeImeHost = host;
    }
    host.style.cssText = `${IME_HOST_STYLE}top:0;opacity:0`;
    if (
      host &&
      !inNodeIme() &&
      !writeDomSel(host, 0, host, 0, { force: true })
    ) {
      clearNodeIme();
    }
  };
  const setLease = (
    active: boolean,
    point: Point | null = null,
    mode: 'node' | 'text' = 'text'
  ) => {
    compBuf = '';
    compData = '';
    if (active) {
      rejectedComposition = null;
      rejectedVoidComp = false;
    }
    setCompositionLease(lease, slotView, active, point, mode);
  };
  const noteRejected = (event?: InputEvent) => {
    if (isComp()) return;
    lease.phase = 'rejected';
    rejectedComposition ??= new Set();
    const cur = selection();
    if (cur && isVoidCaret(cur)) {
      rejectedVoidComp = true;
      rejectedComposition.add(cur.focus.path[0]);
    }
    rejectedComposition.add(readSelection()?.anchor.path[0] ?? 0);
    const tp = event && targetPoints(event);
    if (tp) rejectedComposition.add(tp[0].path[0]).add(tp[1].path[0]);
  };
  const finishRejected = (force = false, restore = true) => {
    const blocks = rejectedComposition;
    const vc = rejectedVoidComp;
    if (!blocks && !force) return;
    rejectedComposition = null;
    rejectedVoidComp = false;
    if (!isComp()) lease.phase = 'idle';
    const cur = selection();
    const pt = readSelection()?.anchor;
    const targets = blocks ?? new Set<number>();
    if (pt) targets.add(pt.path[0]);
    if (vc && cur && isVoidCaret(cur)) targets.add(cur.focus.path[0]);
    targets.forEach(repair);
    if (curSel()?.kind === 'node') clearEditableSel();
    else if (restore && vc && cur && isVoidCaret(cur)) {
      sync(undefined, true, cur);
    }
  };
  const reset = () => {
    clearKey();
    deferredComp.clear();
    rejectedComposition = null;
    rejectedVoidComp = false;
    pendingComposition = null;
    lease.phase = 'idle';
    setLease(false);
    clearNodeIme();
    nativeInsert = null;
    nativeDelete = undefined;
    dragSource = undefined;
    pointerFocus = 0;
    pinnedEdge = null;
    restoreUnlockedInlineVoids(editable);
  };
  const startComposition = (event: Event) => {
    if (readOnly || isComp()) return;
    const currentSel = curSel();
    if (currentSel?.kind === 'node') {
      if (!canReplaceNode(currentSel)) {
        noteRejected(event as InputEvent);
        return;
      }
      const idx = currentSel.paths[0]?.[0] ?? 0;
      if (mobile) keyboard?.reveal();
      setLease(true, { offset: 0, path: [idx, 0] }, 'node');
      if (inNodeIme() && nodeImeHost) {
        const host = nodeImeHost;
        const r = blockEl(idx)?.getBoundingClientRect();
        host.style.cssText = `${IME_HOST_STYLE}left:${r?.left ?? 0}px;top:${r?.top ?? 0}px`;
        for (const p of currentSel.paths) {
          const b = p.length === 1 ? blockEl(p[0]) : null;
          if (b) {
            b.style.opacity = '0';
            hiddenImeBlocks.push(b);
          }
        }
      }
      return;
    }
    const current = selection();
    if (isVoidCaret(current)) {
      noteRejected(event as InputEvent);
      return;
    }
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
    const p = activeSel()?.focus ?? firstBlockLeaf(getBlock(0), [0]);
    if (!p) return;
    if (mobile) keyboard?.reveal();
    setLease(true, p, 'text');
  };
  const endComp = (extra: number[], commit?: () => void) => {
    const stale = new Set([...deferredComp, ...extra]);
    reset();
    compEndAt = Date.now();
    commit?.();
    stale.forEach(repair);
    sync(undefined, true);
  };
  const finishComp = (event: Event) => {
    if (!isComp()) {
      if (rejectedComposition || curSel()?.kind === 'node') {
        finishRejected(true);
      }
      return;
    }
    const rawData = (event as CompositionEvent).data;
    const data = rawData === '' ? compData : (rawData ?? compBuf);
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
  };

  const clearEditableSel = () => {
    clearNodeIme();
    const dom = domSel();
    if (dom?.anchorNode && inEditable(dom.anchorNode)) {
      clearDOMSelection(dom);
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

  const writeDomSel = (
    aNode: Node,
    aOff: number,
    bNode: Node,
    bOff: number,
    opts?: {
      assoc?: -1 | 1;
      backward?: boolean;
      force?: boolean | 'repaint';
    }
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

  const sync: InputControllerHandle['syncSelectionToDOM'] = (
    _,
    force,
    override
  ) => {
    if (destroyed || isComp() || projectedSelection()) return;
    const current = override ?? curSel();
    if (rejectedComposition) {
      if (
        current?.kind === 'node' ||
        (rejectedVoidComp && isVoidCaret(current))
      ) {
        return;
      }
      finishRejected();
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
        !isPointerPressed() &&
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
    return !!committed;
  };

  const canImportSelection = (active = activeEl(), liveDom = domSel()) =>
    !isForeign(active) &&
    (isIdle(active) ||
      isEditableActiveTarget(editable, active, foreignSurfaces) ||
      !liveDom?.isCollapsed) &&
    !projectedSelection() &&
    !isVirtualHideSuppressed(editable);

  const importSelection = (force?: boolean | Event) => {
    if (writingSelection || isComp() || rejectedComposition || destroyed) {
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

  const adjacent = (p: Point, forward: boolean): Point | null =>
    findAdjacentPoint(editor, root, p, forward);
  const blockPath = (path: Path, tx?: Transaction) =>
    resolveTextBlockPath(editor, root, path, tx);
  const setCaret = (tx: Transaction, pt: Point) => tx.setSelection(range(pt));
  const dropAt = (tx: Transaction, p: Path) => dropNodeAt(tx, p, root);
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
  const eraseEnv = [blockEl, clearEditableSel, selection, range] as const;
  const applyRules = (
    point: Point,
    trigger: 'beforeInsert' | 'break' | 'insert' | 'paste' = 'insert',
    text = ''
  ) => applyInputRulesAt(editor, root, point, trigger, text);
  const semOpts = (origin: string, merge?: boolean) => ({
    merge,
    origin,
    tags: ['semantic-command'],
  });

  const expandAtomicSel = (rawSel: TextSelection | null) =>
    rawSel && !isCollapsedSelection(rawSel)
      ? (getDeco()?.del(blockEl, getBlock, rawSel, true, false) ?? rawSel)
      : rawSel;

  const edit = (
    rawSel: TextSelection,
    text: string,
    origin: string,
    provisional = false
  ) => {
    const collapsed = isCollapsedSelection(rawSel);
    const sel = expandAtomicSel(rawSel) ?? rawSel;
    if (readOnly || destroyed || locked(sel) || (text && isVoidCaret(sel))) {
      return false;
    }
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
    let nestedSteps = 0;
    const committed = editor.tx(
      (tx) => {
        const beforeSteps = tx.steps.length;
        try {
          if (isComp()) tx.tags.add(DEFER_COMPOSITION_MERGE_TAG);
          if (origin === 'clipboard:paste') tx.tags.add('paste');
          if (feats().applyModelEdit?.(editor, tx, sel, text, origin, root)) {
            return;
          }
          let pt = collapsed
            ? sel.anchor
            : eraseModelRange(
                editor,
                root,
                tx,
                sel,
                text ? 'replace' : 'delete',
                eraseEnv
              );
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
              pt = splitModelBlockAt(editor, root, tx, pt);
              setCaret(tx, pt);
            }
            if (line) {
              const activeMarks = marks;
              marks = null;
              pt = insertMarkedText(tx, pt, line, activeMarks, root);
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
        } finally {
          nestedSteps = tx.steps.length - beforeSteps;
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
    if (committed && caret && typing) {
      applyRules(caret, 'insert', text);
    }
    sync();
    return Boolean(committed || nestedSteps > 0);
  };

  const command = (
    name: string,
    input: unknown,
    origin: string,
    next: (value: unknown, tx?: Transaction) => unknown
  ) => {
    const { commandOverrides } = editor.state.plugins;
    const cmd = builtinCmd(name);
    if (!cmd || !hasCommandOverrides(commandOverrides, cmd)) return next(input);
    const committed = editor.tx(
      (tx) => {
        inCommand = true;
        try {
          runCommandWithBase(
            tx,
            cmd as any,
            input as any,
            commandOverrides,
            (t, val) => {
              next(val, t);
              return true;
            }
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
    return !!committed;
  };

  const runInputSurface = (
    at: TextSelection,
    origin: string,
    merge: boolean | undefined,
    text: string | null,
    force = false
  ): boolean | null => {
    const inputRules = facet(editor, inputRuleFacet);
    const isBreak = text === null;
    if (!isCollapsedSelection(at)) return null;
    if (
      !inputRules.some(({ target, trigger }) =>
        isBreak
          ? target === 'insertBreak'
          : target === 'insertText' &&
            (force ||
              trigger === undefined ||
              trigger instanceof RegExp ||
              (isString(trigger) ? trigger === text : trigger.includes(text)))
      )
    ) {
      return null;
    }
    const builtin = builtinCmd(isBreak ? 'insertBreak' : 'insertText');
    const dispatchFn = (
      inputRules.find((r: any) => isFunction(r.dispatch)) as any
    )?.dispatch;
    if (!builtin && !dispatchFn) return null;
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
        if (builtin) {
          tx.run(builtin, isBreak ? { root } : { text });
          return;
        }
        const rt = getSurfaceRuntime(editor);
        if (rt) {
          dispatchFn(
            rt,
            tx,
            isBreak ? 'insertBreak' : 'insertText',
            text ?? '',
            (rep: unknown) => {
              if (isBreak) {
                setCaret(
                  tx,
                  splitModelBlockAt(editor, root, tx, at.focus, false)
                );
              } else {
                const val = isString(rep) ? rep : (text ?? '');
                if (!val) return;
                const s = tx.selection() ?? at;
                if (
                  feats().applyModelEdit?.(editor, tx, s, val, origin, root)
                ) {
                  return;
                }
                const pt =
                  s.kind === 'text'
                    ? isCollapsedSelection(s)
                      ? s.focus
                      : eraseModelRange(
                          editor,
                          root,
                          tx,
                          s,
                          'replace',
                          eraseEnv
                        )
                    : at.focus;
                insertMarkedText(tx, pt, val, null, root);
              }
            }
          );
        }
      },
      semOpts(origin, merge)
    );
    sync();
    return !!committed;
  };

  const insert = (
    sel: TextSelection,
    text: string,
    origin = 'input:insertText'
  ) => {
    const composing = origin === 'input:compositionEnd';
    const pt =
      composing &&
      facet(editor, inputRuleFacet).length &&
      isCollapsedSelection(sel)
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
      const rec = isObj(value)
        ? (value as { at?: unknown; text?: string })
        : undefined;
      const ra = rec?.at;
      const targetAt = isRangeLike(ra)
        ? (ra as TextSelection)
        : isPointLike(ra)
          ? range(ra)
          : at;
      return edit(
        targetAt,
        isString(value) ? value : (rec?.text ?? text),
        origin
      );
    });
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
    const leaf = atNode(p.path);
    if (!isTextNode(leaf)) return;
    let curLeaf = leaf;
    if (forward ? p.offset === curLeaf.text.length : !p.offset) {
      const ownerPath = parentOf(p.path);
      if (!curLeaf.text && isInline(atNode(ownerPath)) && !voidAt(p)) {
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
      if (isInline(node) && (isVoid(node) || isReadOnlyEl(node))) {
        if (!isLocked(p)) txSync((tx) => removeInlineAt(tx, parent, p), origin);
        return;
      }
      if (isLocked(other)) return;
      if (voidAt(other) && other.path.length === 2) {
        const block = atNode([p.path[0]]);
        txSync((tx) => {
          if (
            !curLeaf.text &&
            p.path.length === 2 &&
            isElementNode(block) &&
            block.children.length === 1
          ) {
            dropAt(tx, [p.path[0]]);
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
        joinBlockBoundary(
          editor,
          root,
          left,
          right,
          curLeaf,
          forward,
          origin,
          range,
          txSync
        );
        return;
      }
      p = other;
      const nextLeaf = atNode(p.path);
      if (!isTextNode(nextLeaf)) return;
      curLeaf = nextLeaf;
    }
    const target = getDeco()?.del(blockEl, getBlock, range(p), forward, word);
    if (target) {
      edit(target, '', origin);
      return;
    }
    let offset = word
      ? wordDeleteOffset(curLeaf.text, p.offset, forward)
      : p.offset +
        (forward ? 1 : -1) * codePointStep(curLeaf.text, p.offset, forward);
    if (type.includes('Line')) {
      const [start, end] = lineBounds(curLeaf.text, p.offset);
      const edge = forward ? end : start;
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
      const r = isObj(value) ? (value as Record<string, any>) : null;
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
      if (!tx.selection() && r.at === undefined) tx.setSelection(sel);
      builtinCmd('delete')?.run(tx, r);
    });
  };

  const clearKey = () => {
    clearTimeout(timer);
    unidentified = false;
    pendingDelete = undefined;
  };
  const untrack = editor.subscribe((commit) => {
    pendingComposition = mapCompositionCommit(
      lease,
      pendingComposition,
      commit,
      root,
      range
    );
  });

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
      inlineAt(p) ||
      inlineAt(other)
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
    if (soft && !root && editor.state.plugins.pluginKeys.has('singleLine')) {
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
          !soft && isObj(value)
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
          builtinCmd('insertBreak')?.run(tx, rec);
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
        const rep =
          text &&
          canReplaceNode(current) &&
          !(event as InputEvent).isComposing &&
          (type === 'insertText' ||
            type === 'insertReplacementText' ||
            type === 'compositionEnd');
        if (!rep && (text || !fromKey)) return;
        const cmd = builtinCmd(rep ? 'replaceSlice' : 'removeNodes');
        if (cmd) {
          (tx.run as (c: unknown, i: unknown) => unknown)(
            cmd,
            rep
              ? { root, slice: { content: [makeParagraphNode(editor, text)] } }
              : { options: { at: current } }
          );
        } else {
          removeNodeSelectionInTx(
            editor,
            root,
            tx,
            current.paths,
            range,
            rep ? text : undefined
          );
        }
        return;
      }
      if (!fromKey || !sel) return;
      const path = parentOf(sel.focus.path);
      if (path.length > 1) removeInlineAt(tx, path, sel.focus);
      else {
        const pt = adjacent(sel.focus, !back) ?? adjacent(sel.focus, back);
        dropAt(tx, [path[0]]);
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
      if (isComp()) endComp([lease.blockIndex]);
      if (rejectedComposition) finishRejected();
    }
    if (type === 'insertFromPaste' && transfer) {
      prevent(event);
      if (event.isTrusted) transfer.onBeforePaste?.();
      return;
    }
    const current = curSel();
    const terminal = terminalText;
    terminalText = null;
    if (!isComp() && current?.kind !== 'node') peers?.claim();
    if (
      !readOnly &&
      !isComp() &&
      current?.kind === 'node' &&
      type.includes('Composition')
    ) {
      startComposition(event);
      if (!isComp()) {
        prevent(event);
        return;
      }
    }
    if (
      readOnly ||
      (current?.kind === 'text' && locked(current)) ||
      (!isComp() &&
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
    if (!isComp()) {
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
    if (
      isVoidCaret(sel) &&
      (type.includes('Composition') ||
        /^insert(?!Paragraph$|LineBreak$)/.test(type))
    ) {
      prevent(event);
      if (type.includes('Composition')) noteRejected(event);
      return;
    }
    if (type === 'insertCompositionText' || type === 'deleteCompositionText') {
      if (!isComp()) setLease(true, sel?.focus ?? null);
      compBuf = type.startsWith('d') ? '' : (event.data ?? '');
      return;
    }
    if (isComp()) {
      if (
        (type === 'insertFromComposition' || type === 'insertText') &&
        event.data != null
      ) {
        compBuf = event.data;
        compData = event.data;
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
  const inputContext = {
    commitCollapsedSelection: setCaret,
    compLease: lease,
    deleteSelectionInTx: (
      tx: Transaction,
      sel: TextSelection,
      mode: 'delete' | 'replace' = 'delete'
    ) => eraseModelRange(editor, root, tx, sel, mode, eraseEnv),
    edit,
    editable,
    editor,
    findEnclosingBlockEl,
    foreignSurfaces,
    getActiveSelection: activeSel,
    getSelectionClaims: () => peers?.claims ?? null,
    getSelectionForEditable,
    get getUploadSubmitFn() {
      return feats().getUploadSubmitFn;
    },
    inEditable,
    isCollapsedSelection,
    isDestroyed: () => destroyed,
    isForeign,
    isInsideNestedEditorRoot,
    isReadOnly: () => readOnly,
    isSchemaInline: (type: string) => schema().isInline(type),
    onSelectionChange: importSelection,
    options: liveOpts,
    range,
    readDOMSelectionRange,
    readNode: atNode,
    root,
    runInputRules: applyRules,
    setCachedDomSel: (node: Node | null) => {
      anchorNode = node;
    },
    slotView,
    syncSelectionToDOM: sync,
    takePlainPasteShortcut,
    toDOMPoint,
  } satisfies TransferMount & Record<string, unknown>;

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
      !isAltGraphEvent(event) &&
      (keyLower === 'v' || event.code?.toLowerCase() === 'keyv');
    const isNavKey = /^(Arrow|Home|End)/.test(key);
    const plain = !altKey && !metaKey && !ctrlKey;
    const charKey = isString(key) && key.length === 1;
    const composingKey = isComposingKeyEvent(event);
    if (!foreign) {
      if (!composingKey) {
        if (isComp() && isTrusted) endComp([lease.blockIndex]);
        finishRejected();
        if (canImportSelection() && observer.readSelection()) {
          importSelection(true);
        }
      }
      if (
        safari &&
        key === 'Enter' &&
        plain &&
        !shiftKey &&
        Date.now() - compEndAt < 100
      ) {
        compEndAt = 0;
        prevent(event);
        return;
      }
      if (!isComp() && !event.defaultPrevented) peers?.claim();
      if (
        runEditableKeyDownHandler(
          editable,
          event,
          editor,
          readOnly,
          isComp()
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
      (!foreign || (!event.defaultPrevented && !isComp())) &&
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
    const voidFocus = !!(sel && voidAt(sel.focus));
    const collapsed = !!(sel && isCollapsedSelection(sel));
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
          (tx) => insertPara(tx, sel.focus.path[0] + 1),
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
        !isComp() &&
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
      const desktop = !mobile && !isComp() && !composingKey;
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

  const paste = (event: Event) => {
    if (event.defaultPrevented || isForeignEvent(event)) return;
    const data = (event as ClipboardEvent).clipboardData;
    if (!data) return;
    if (takePlainPasteShortcut()) markPlainTextPaste(data);
    prevent(event);
    if (readOnly) return;
    const rawSel = activeSel();
    const sel = expandAtomicSel(rawSel);
    if (feats().writeClipboardSelection && sel && sel !== rawSel) {
      commitSelection(sel, undefined, 'input:atomic-expand');
    }
    const upload =
      !isPlainTextPaste(data) &&
      data.files?.length &&
      feats().getUploadSubmitFn?.(editor);
    const pastePlain = (dt: any) => {
      const nextText = dt?.getData
        ? String(dt.getData('text/plain') ?? '')
        : typeof dt?.text === 'string'
          ? dt.text
          : '';
      if (!nextText) return false;
      if (!sel && !blockCount(editor, root)) {
        return editor.tx(
          (tx) => {
            tx.tags.add('paste');
            insertPara(tx, 0, nextText);
          },
          { merge: false, origin: 'clipboard:paste' }
        );
      }
      if (
        sel &&
        !isPlainTextPaste(dt) &&
        applyRules(sel.focus, 'paste', nextText)
      ) {
        return true;
      }
      return (
        sel &&
        edit(
          sel,
          nextText,
          'clipboard:paste',
          !isCollapsedSelection(sel) &&
            !dt?.types &&
            !!dt?.getData?.('text/html')
        )
      );
    };
    const inserted = !!(upload
      ? upload(data.files, { replaceEmpty: true })
      : command('insertData', data, 'clipboard:paste', pastePlain));
    liveOpts.onPasteResult?.({ diagnostics: [], inserted });
    sync();
  };

  const copy = (event: Event) => {
    const data = (event as ClipboardEvent).clipboardData;
    const current = curSel();
    const rawSel = activeSel();
    const nodeSelection =
      current?.kind === 'node' && current.paths.length ? current : null;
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
    const sel = nodeSelection ? rawSel : expandAtomicSel(rawSel);
    const writeCb = feats().writeClipboardSelection;
    if (writeCb) {
      const filteredNode =
        nodeSelection &&
        keptNodePaths &&
        keptNodePaths.length !== nodeSelection.paths.length
          ? { ...nodeSelection, paths: keptNodePaths }
          : null;
      const nextSel = filteredNode ?? (sel && sel !== rawSel ? sel : null);
      if (nextSel) commitSelection(nextSel, undefined, 'input:clipboard-scope');
      writeCb(editor, data);
      if (filteredNode && nodeSelection && event.type !== 'cut') {
        commitSelection(nodeSelection, undefined, 'input:clipboard-scope');
      }
    } else if (keptNodePaths) {
      data.setData(
        'text/plain',
        keptNodePaths.map((p) => collectNodeText(atNode(p))).join('\n')
      );
    } else if (sel) {
      const [a, b] = orderedSelectionPoints(sel);
      let out = '';
      for (
        let cur: Point | null = a, prev = a.path[0];
        cur;
        cur = adjacent(cur, true)
      ) {
        if (cur.path[0] > prev) {
          out += '\n'.repeat(cur.path[0] - prev);
          prev = cur.path[0];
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
      if (keptNodePaths) {
        txSync(
          (tx) =>
            removeNodeSelectionInTx(editor, root, tx, keptNodePaths, range),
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
    (e, down) => {
      const pt =
        projectedSelection() ||
        editable.querySelector(
          '[data-editor-content-root-key],[data-editor-root-structure="set"]'
        )
          ? null
          : hitEvent(e);
      if (!pt || !down) return pt;
      const sel = selection();
      const [a, b] =
        sel && !isCollapsedSelection(sel) ? orderedSelectionPoints(sel) : [];
      return voidAt(pt) ||
        (a && b && comparePoints(pt, a) >= 0 && comparePoints(pt, b) <= 0)
        ? null
        : pt;
    },
    (a, b) => commitSelection(range(a, b), true)
  );

  const onWinPointer = (ev: Event) => {
    const t = getComposedEventTarget(ev);
    const hit = isNode(t) && inEditable(t);
    const touch = (ev as PointerEvent).pointerType === 'touch';
    if (ev.type === 'pointerdown') {
      if (hit) {
        pinnedEdge = null;
        finishRejected(false, false);
      }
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
        isVoidCaret(s) &&
        inlineAt(s.focus) &&
        !elOf(t)?.closest?.('[data-editor-void]')
      ) {
        const after = adjacent(s.focus, true);
        if (after?.path[0] === s.focus.path[0]) {
          commitSelection(range(after), true);
        }
      }
    }
  };
  const onEd = (ev: string, fn: EventListener): Listener => [editable, ev, fn];
  const onDoc = (ev: string, fn: EventListener): Listener => [doc, ev, fn];
  const native: Listener[] = [
    onEd('beforeinput', before),
    onEd('blur', () => {
      pointerFocus = 0;
      tripleClickPt = null;
      restoreUnlockedInlineVoids(editable);
      finishRejected(false, false);
      if (!isComp()) clearNodeIme();
    }),
    onEd('click', (ev) => {
      pointerFocus = 0;
      const target = getComposedEventTarget(ev);
      if (isForeign(target)) return;
      if (ev.isTrusted && !ev.defaultPrevented) {
        if (feats().requireModelInput?.(editor)) importSelection();
        if (
          !readOnly &&
          !isComp() &&
          isFocused() &&
          !domSel()?.rangeCount &&
          !curSel()
        ) {
          const pt =
            hitEvent(ev as MouseEvent) ?? firstBlockLeaf(getBlock(0), [0]);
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
        for (const attrName of [
          'data-comment-id',
          'data-suggestion-id',
          'data-semantic-link',
        ] as const) {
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
    }),
    onEd('compositionend', finishComp),
    onEd('compositionstart', startComposition),
    onEd('compositionupdate', (ev) => {
      if (rejectedComposition) {
        noteRejected();
        return;
      }
      compBuf = (ev as CompositionEvent).data;
    }),
    onEd('copy', copy),
    onEd('cut', copy),
    onEd('dragend', () => {
      dragSource = undefined;
    }),
    onEd('dragover', (ev) => {
      if (
        dragSource !== undefined ||
        (!readOnly &&
          !isForeignEvent(ev) &&
          (ev as DragEvent).dataTransfer?.types.includes('Files') &&
          feats().getUploadSubmitFn?.(editor))
      ) {
        prevent(ev);
      }
    }),
    onEd('dragstart', (ev) => {
      if (desktopDrag.active() && !ev.defaultPrevented) {
        // native-override: cancel browser text drag triggered after pointermove writes selection past macOS drag delay
        prevent(ev);
        return;
      }
      if (options.dragRuntime || facet(editor, slotFacet).has('dragRuntime')) {
        options.dragSession?.handleDragStart(ev as DragEvent);
      } else if (!readOnly) dragSource = index(ev);
    }),
    onEd('drop', (ev) => {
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
      prevent(ev);
      editor.tx((tx) => tx.moveNode([from], [from < to ? to - 1 : to], root), {
        origin: 'input:drop',
      });
    }),
    onEd('focus', () => {
      observer.noteFocus();
      const pressed = isPointerPressed();
      pointerFocus = 0;
      if (pressed) return;
      const shown = readSelection();
      if (shown && !isCollapsedSelection(shown)) importSelection();
      else sync(undefined, true, peers?.parkedText() ?? null);
    }),
    onEd('input', (ev) => {
      if (isForeignEvent(ev)) return;
      if (rejectedComposition) {
        noteRejected();
        const cur = rejectedVoidComp ? selection() : null;
        if (cur && isVoidCaret(cur)) {
          rejectedComposition.forEach(repair);
          const a = toDom(cur.anchor);
          if (a) writeDomSel(a[0], a[1], a[0], a[1], { force: true });
        }
        return;
      }
      if (isComp()) {
        if (curSel()?.kind === 'node') return;
        const dom = domSel();
        const tn = dom?.anchorNode;
        if (isTextDOM(tn) && dom?.isCollapsed && compBuf && inEditable(tn)) {
          const val = tn.nodeValue ?? '';
          const sb = getDeco()?.slice(tn);
          const i =
            Math.max(0, (lease.startPoint?.offset ?? 0) - (sb?.[0] ?? 0)) +
            Number(val.startsWith('\uFEFF'));
          const end = i + compBuf.length;
          if (dom.anchorOffset !== end && val.startsWith(compBuf, i)) {
            writeDOMSelectionPoints(dom, tn, end, tn, end, {
              collapseWhenEqual: true,
            });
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
      if (sel && isVoidCaret(sel)) {
        if (isComposing) {
          noteRejected(ev as InputEvent);
          return;
        }
        repair(sel.focus.path[0]);
        sync(undefined, true);
        return;
      }
      const currentBlockCount = blockCount(editor, root);
      const detached = (el: HTMLElement | null | false) =>
        Boolean(el && !editable.contains(el));
      if (
        currentBlockCount > 0 &&
        (detached(sel && blockEl(sel.focus.path[0])) ||
          detached(blockEl(0)) ||
          (slotView.getMountedCount() > 0 && !editable.childElementCount))
      ) {
        slotView.mountAll(
          childrenGet(editor, root),
          keyOf,
          chunksGet(editor, root)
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
          dom?.focusNode?.nodeValue === raw.slice(0, li) + data + raw.slice(li))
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
    }),
    onEd('keydown', keydown),
    onEd('keyup', (ev) => {
      const ke = ev as KeyboardEvent;
      const k = curSel()?.kind;
      const isArrow = isString(ke.key) && ke.key.startsWith('Arrow');
      if (k === 'grid' || (k === 'node' && isArrow)) {
        sync();
      } else if (ke.shiftKey && isArrow) importSelection();
      const redo =
        android && !isComp() && !readOnly
          ? historyKey(ke, ctrl || Boolean(pendingDelete))
          : undefined;
      if (ke.key === 'Control') ctrl = false;
      if (redo !== undefined) {
        clearKey();
        runHistory(redo);
      } else if (pendingDelete && ke.key === 'Backspace') pendingDelete();
    }),
    onEd('mousedown', (ev) => {
      tripleClickPt = null;
      finishRejected(false, false);
      if (!ev.defaultPrevented && !isComp()) {
        if (!feats().mountPointer) peers?.onMouseDown();
        feats().handleCodeBlockPointerDown?.(
          inputContext,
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
    }),
    onDoc('mouseup', (ev) => {
      const pt = tripleClickPt;
      tripleClickPt = null;
      const me = ev as MouseEvent;
      const dom = domSel();
      if (
        !pt ||
        ev.defaultPrevented ||
        isComp() ||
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
        const [start, end] = lineBounds(
          leaf.text,
          clampOffset(pt.offset, leaf.text.length)
        );
        sel = range(
          { offset: start, path: pt.path },
          { offset: end, path: pt.path }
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
            !isIsolating(nextBlock)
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
    }),
    onEd('paste', paste),
    onEd('pointerdown', (ev) => {
      const target = getComposedEventTarget(ev);
      if (isForeign(target) || feats().mountPointer || isSetRoot()) return;
      peers?.onPointerDown();
      const i = index(ev);
      if (
        i != null &&
        !(ev as MouseEvent).button &&
        !ev.defaultPrevented &&
        !(target as Element | null)?.closest?.('[data-widget-content]')
      ) {
        const node = getBlock(i);
        if (isElementNode(node)) {
          if (isObjectBlock(editor, node)) {
            commitSelection(objectSelection([i]));
            return;
          }
          if (isVoid(node)) {
            if (!readOnly) {
              prevent(ev);
              editable.focus({ preventScroll: true });
            }
            commitSelection(
              range(firstLeaf(node.children, [i])),
              readOnly ? undefined : true
            );
            return;
          }
        }
      }
      desktopDrag.onDown(ev as PointerEvent);
    }),
    ...(['pointerdown', 'pointerup', 'pointercancel'] as const).map(
      (e) => [win ?? doc, e, onWinPointer, true] as const
    ),
    onDoc('pointermove', (ev) => {
      if (feats().mountPointer) return;
      if (projectedSelection()) {
        desktopDrag.clear();
        return;
      }
      const t = getComposedEventTarget(ev);
      if (isNode(t) && !inEditable(t)) return;
      desktopDrag.onMove(ev as PointerEvent);
    }),
    onDoc('selectionchange', importSelection),
    onDoc('keydown', (ev) => {
      pointerFocus = 0;
      if (
        readOnly &&
        (ev.target === doc || isIdle(ev.target)) &&
        readSelection()
      ) {
        keydown(ev);
      }
    }),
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
      if (isComp()) {
        const target = lease.blockIndex;
        deferredComp.delete(target);
        const stale = [...deferredComp];
        deferredComp.clear();
        if (
          target < 0 ||
          !slotView.isPinned?.(target, 'composition') ||
          stale.length
        ) {
          syncCompositionPin(slotView, target);
        }
        stale.forEach(repair);
      }
      const origin = commit.meta.origin ?? '';
      if (origin !== 'dom:selection') pinEdge(selection());
      const baseShouldSync =
        (commit.selectionChanged || structureChanged) &&
        origin !== 'dom:selection' &&
        origin !== 'footnote:focus-definition' &&
        (isLocal || structureChanged || !isVirtualHideSuppressed(editable));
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
    isComposing: isComp,
    deferComp: (i: number) => {
      if (isComp()) deferredComp.add(i);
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
