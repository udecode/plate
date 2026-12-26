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
  getNodeAtDoc,
  inputRuleFacet,
  isElementNode,
  isTextNode,
  nodeGet,
  type NodeKey,
  nodeKey,
  type Path,
  pathCompare,
  pathEquals,
  type Point,
  type Selection as EditorSelection,
  slotFacet,
  textDeleteAt,
  textInsertAt,
  type TextNode,
  type TextSelection,
  type Transaction,
} from '../core';
import {
  type Command,
  hasCommandOverrides,
  runCommandWithBase,
} from '../core/command';
import {
  EDITOR_INTERNALS,
  getSurfaceRuntime,
  unwrapParentEditor,
} from '../core/commit-pipeline';
import { collectNodeText } from '../core/node-query';
import { getOrInit, isFunction, isObj, isString } from '../core/plugin-utils';
import { HOOK_BEFORE_COMMIT } from '../core/ports';
import { normalizeRoot } from '../core/step-validate';
import { invertSteps } from '../core/steps';
import { isPlainTextPaste, markPlainTextPaste } from '../core/transfer-formats';
import { isPointLike, isRangeLike } from '../core/tx-delete';
import {
  extractLeafMarks as rawLeafMarks,
  optRoot,
  parentAndIndex,
} from '../core/tx-utils';
import { isComposingKeyEvent } from './composing-key';
import {
  clampOffset,
  elOf,
  getAttr,
  hasAttr,
  isIdleEl,
  isNode,
  isTextDOM,
} from './dom-tree';
import { runEditableKeyDownHandler } from './editable-keydown.internal';
import {
  isEditableActiveTarget,
  isInsideNonEditableDescendant,
  isOwnedBlockVoidContentNode,
} from './editing-host';
import {
  type DispatcherTarget,
  getDocumentHostDispatcher,
  type HostDispatcher,
  listen,
} from './host/dispatcher';
import { isAltGraphEvent } from './hotkey-match.internal';
import {
  type CompositionLeaseState,
  createCompositionLease,
  DEFER_COMPOSITION_MERGE_TAG,
  mapCompositionCommit,
  setCompositionLease,
  syncCompositionPin,
} from './ime-runtime';
import {
  codePointStep,
  comparePoints,
  findEnclosingBlockEl,
  findFirstLeafPath,
  findLastLeafPoint,
  firstLeafPoint as firstLeaf,
  isCollapsedSelection as isCol,
  isInlineTypeName,
  isInsideNestedEditorRoot,
  lineBounds,
  nextSiblingPath,
  nodeFocusTarget,
  orderedSelectionPoints,
  sameTextLeafMarks,
  selectionRoot,
} from './input-helpers';
import { historyKey, replayHistory, watchKeyboard } from './input/android';
import { inputFeatures } from './input/features';
import { insertMarkedText } from './input/marks';
import { isObjectBlock } from './input/object-selection';
import { fromDOMPoint, getDeco, isExcludedCopyBlock } from './input/points';
import type { Transfer, TransferMount } from './input/transfer';
import {
  deletionTarget,
  lineEdge,
  navigationPoint,
  removeInlineAndMergeSiblings,
  resolveBounceFreeMotion,
  textBlockPath,
  wordDeleteOffset,
} from './motion';
import {
  createDOMObserver,
  type DOMObserver,
  getComposedEventTarget as evTarget,
} from './observer';
import {
  getActiveElement,
  isIOSBrowser,
  usesAppleDOMHotkeys,
} from './platform';
import { posAtCoords } from './pointer';
import { toDOMPoint } from './reconciler';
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
} from './selection-writes';
import { bindEditorStages, type Listener } from './stages';
import type {
  DOMSyncTrack,
  ForeignSurfaceRegistry,
  MountedBlockSlotView,
  MountOptions,
  WidgetHoleHooks,
} from './types';

export type ControllerOptions = MountOptions &
  TransferMount['options'] & {
    readonly repairBlock: (index: number, block: Descendant) => void;
  };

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
  readonly deferComp: (blockIndex: number) => void;
  readonly destroy: () => void;
  readonly isComposing: () => boolean;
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

interface Witness {
  readonly data: string;
  readonly exp: string;
  readonly sel: TextSelection;
  readonly tn: Text;
}

type EvFn = (h: InputHost, ev: Event) => void;

const IME_STYLE = 'position:fixed;pointer-events:none;';
const COV = '[data-editor-dom-coverage-boundary]';
const SET_OR_NESTED_SEL =
  '[data-editor-content-root-key],[data-editor-root-structure="set"]';
const SEMANTIC_ATTRS = [
  'data-comment-id',
  'data-suggestion-id',
  'data-semantic-link',
] as const;
const PLAIN_RE = /^[\u0020-\u058F]+$/;
const UA_CACHE =
  /*#__PURE__*/
  new WeakMap<Document, { flags: number; ua: string }>();

const uaFlags = (doc: Document) => {
  const ua = doc.defaultView?.navigator?.userAgent ?? '';
  const hit = UA_CACHE.get(doc);
  if (hit && hit.ua === ua) return hit.flags;
  const and = /Android/i.test(ua);
  const flags =
    (and ? 4 : 0) |
    (and || isIOSBrowser(doc) ? 8 : 0) |
    (/Safari/i.test(ua) && !/Chrome|Chromium|Edg|Firefox/i.test(ua) ? 16 : 0);
  UA_CACHE.set(doc, { flags, ua });
  return flags;
};

const prevent = (ev: Event) => {
  // native-override: model owns non-witness edits, structural deletes, and prevented gestures
  ev.preventDefault();
};
const dp = (ev: Event) => ev.defaultPrevented;
const toggleMap = (
  el: HTMLElement,
  h: InputHost,
  map: Record<string, EvFn>,
  on: boolean
) => {
  for (const key of Object.keys(map)) listen(el, key, h, on);
};

// High-frequency host accessors shared across handlers
const uSel = (h: InputHost) => h.u.state.selection;
const sc = (h: InputHost) => h.u.state.schema;
const domSel = (h: InputHost) => getSelectionForEditable(h.e);
const feats = (h: InputHost) => inputFeatures(h.u);
const bel = (h: InputHost, i: number) => h.v.getBlockElement(i);
const at = (h: InputHost, p: Path) => nodeGet(h.u, p, h.r);
const blk = (h: InputHost, i: number) => blockAt(h.u, i, h.r);
const txNode = (h: InputHost, tx: Transaction, p: Path) =>
  getNodeAtDoc(tx.getValue(), p, h.r);
const dropAt = (h: InputHost, tx: Transaction, p: Path) => {
  const [par, idx] = parentAndIndex(p);
  tx.removeNodes(par, idx, 1, h.r);
};
const isVoid = (h: InputHost, n: unknown) =>
  isElementNode(n) && sc(h).isVoid(n);
const isRoNode = (h: InputHost, n: ElementNode) =>
  sc(h).getElementBehavior(n).readOnly;
const isNodeSel = (
  s: EditorSelection | null | undefined
): s is Extract<EditorSelection, { kind: 'node' }> => s?.kind === 'node';
const isObjSel = (s: EditorSelection | null | undefined) =>
  s?.kind === 'node' || s?.kind === 'grid';
const fromDom = (h: InputHost, n: Node | null, o: number) =>
  fromDOMPoint(h.e, (i) => blk(h, i), n, o);
const decoDel = (h: InputHost, s: TextSelection, fwd: boolean, word: boolean) =>
  getDeco()?.del(h.v.getBlockElement, (i) => blk(h, i), s, fwd, word);
const scrollVv = (h: InputHost) => {
  if (!h.kb) h.kb = watchKeyboard(h.e, h.o.scrollContainer);
  h.kb?.reveal();
};
const parentOf = (p: Path) => p.slice(0, -1);
const zeroRest = (p: Path) => p.slice(1).every((i) => !i);
const paraType = (h: InputHost) =>
  sc(h).element('p') && !sc(h).element('paragraph') ? 'p' : 'paragraph';
const makePara = (h: InputHost, text = '', id?: string): Descendant => ({
  ...(id ? { id } : {}),
  children: [{ text }],
  type: paraType(h),
});
const firstBlockLeaf = (
  n: Descendant | null | undefined,
  p: Path
): Point | null => (isElementNode(n) ? firstLeaf(n.children, p) : null);
const rng = (h: InputHost, anchor: Point, focus = anchor): TextSelection => ({
  anchor,
  focus,
  kind: 'text',
  ...optRoot(h.r),
});
const setPt = (h: InputHost, tx: Transaction, p: Point, f = p) =>
  tx.setSelection(rng(h, p, f));
const objSel = (h: InputHost, path: Path) => ({
  anchorPath: path,
  focusPath: path,
  kind: 'node' as const,
  mode: 'object' as const,
  paths: [path],
  ...optRoot(h.r),
});
const bp = (h: InputHost, p: Path, tx?: Transaction): Path =>
  textBlockPath(
    p,
    (path) => (tx ? txNode(h, tx, path) : at(h, path)),
    sc(h).isInline
  );
const adj = (h: InputHost, p: Point, fwd: boolean): Point | null => {
  const path = [...p.path];
  while (path.length) {
    path[path.length - 1] += fwd ? 1 : -1;
    const n = (path.at(-1) ?? 0) < 0 ? null : at(h, path);
    if (n) {
      return fwd
        ? isTextNode(n)
          ? { offset: 0, path }
          : firstLeaf(n.children, path)
        : findLastLeafPoint(n, path);
    }
    path.pop();
  }
  return null;
};
const isSetRoot = (h: InputHost) =>
  getAttr(h.e, 'data-editor-root-structure') === 'set';
const focused = (h: InputHost) => getActiveElement(h.d) === h.e;
const selOf = (h: InputHost): TextSelection | null => {
  const s = uSel(h);
  return s?.kind === 'text' && selectionRoot(s) === h.r ? s : null;
};
const activeSel = (h: InputHost) => selOf(h) ?? readSelection(h);
const toDom = (h: InputHost, p: Point) =>
  toDOMPoint(h.v, p, null, (i) => blk(h, i));
const repair = (h: InputHost, i: number) => {
  const b = blk(h, i);
  if (b) h.o.repairBlock(i, b);
};
const leafMarks = (n: Descendant | null | undefined) => {
  const m = isTextNode(n) ? rawLeafMarks(n) : null;
  return m && Object.keys(m).length ? m : null;
};
const hasAnc = (h: InputHost, p: Point, checkRo: boolean) => {
  for (let i = 1; i <= p.path.length; i += 1) {
    const n = at(h, p.path.slice(0, i));
    if (isElementNode(n) && (checkRo ? isRoNode(h, n) : sc(h).isVoid(n))) {
      return true;
    }
  }
  return false;
};
const locked = (h: InputHost, s: TextSelection) =>
  hasAnc(h, s.anchor, true) || (!isCol(s) && hasAnc(h, s.focus, true));
const voidCaret = (h: InputHost, s: EditorSelection | null | undefined) =>
  Boolean(s?.kind === 'text' && isCol(s) && hasAnc(h, s.focus, false));
const inlineAt = (h: InputHost, p: Point) => {
  const n = at(h, parentOf(p.path));
  return isElementNode(n) && sc(h).isInline(n);
};
const projectedSel = (h: InputHost) => {
  const e = h.u as {
    __externalTextHeldSelection?: boolean;
    __projectedViewSelection?: unknown;
  };
  return Boolean(
    e.__externalTextHeldSelection ||
    e.__projectedViewSelection ||
    (unwrapParentEditor(h.u) as { __projectedViewSelection?: unknown })
      .__projectedViewSelection
  );
};
const isForeign = (h: InputHost, target: EventTarget | null) => {
  if (h.s.contains(target)) return true;
  const m =
    target !== h.e
      ? elOf(target)?.closest?.('input,textarea,select,[data-foreign-surface]')
      : null;
  return Boolean(m && m !== h.e && h.e.contains(m));
};
const foreignEv = (h: InputHost, ev: Event) => isForeign(h, evTarget(ev));
const inEditable = (h: InputHost, node: Node | null) =>
  Boolean(
    node &&
    h.e.contains(node) &&
    !isInsideNestedEditorRoot(h.e, node) &&
    (!h.s.contains(node) || isOwnedBlockVoidContentNode(h.e, node, h.s))
  );
const targetPoints = (
  h: InputHost,
  ev: InputEvent
): readonly [Point, Point] | null => {
  try {
    const t = ev.getTargetRanges?.()[0];
    if (
      !t ||
      !inEditable(h, t.startContainer) ||
      !inEditable(h, t.endContainer)
    ) {
      return null;
    }
    const a = fromDom(h, t.startContainer, t.startOffset);
    const b = fromDom(h, t.endContainer, t.endOffset);
    return a && b ? [a, b] : null;
  } catch {
    return null;
  }
};
const expandAtomic = (h: InputHost, s: TextSelection | null) =>
  s && !isCol(s) ? (decoDel(h, s, true, false) ?? s) : s;
const ptrPressed = (h: InputHost) =>
  h.pf === 1 ||
  Boolean(h.tr?.isPointerPressed()) ||
  Boolean(h.p?.isPointerPressed());
const pinEdge = (h: InputHost, s: TextSelection | null) => {
  h.pn = s && !ptrPressed(h) && isCol(s) ? s.focus : null;
};
const clearKey = (h: InputHost) => {
  clearTimeout(h.tm);
  h.un = false;
  h.pd = undefined;
};
const clearNodeIme = (h: InputHost) => {
  const host = h.ih;
  if (!host) return;
  if (h.hd) {
    for (const el of h.hd) el.style.opacity = '';
    h.hd = undefined;
  }
  h.ih = null;
  host.remove();
};
const clearEditableSel = (h: InputHost) => {
  clearNodeIme(h);
  const dom = domSel(h);
  if (dom?.anchorNode && inEditable(h, dom.anchorNode)) clearDOMSelection(dom);
};
const canReplaceNode = (
  h: InputHost,
  sel: Extract<EditorSelection, { kind: 'node' }>
) =>
  Boolean(
    sel.paths.length &&
    selectionRoot(sel) === h.r &&
    !h.ro &&
    !isSetRoot(h) &&
    !h.o.nodeSelectionFocus &&
    !sel.paths.some((p) => hasAnc(h, { offset: 0, path: p }, true))
  );
const remInline = (h: InputHost, tx: Transaction, p: Path, fb: Point) => {
  const [par, idx] = parentAndIndex(p);
  setPt(
    h,
    tx,
    removeInlineAndMergeSiblings({ root: h.r }, tx, par, idx, fb, true)
  );
};
const matchesRuleTrigger = (
  trigger: unknown,
  data: string | null,
  force = false
) =>
  data === null ||
  force ||
  trigger === undefined ||
  trigger instanceof RegExp ||
  (isString(trigger)
    ? trigger === data
    : Array.isArray(trigger) && trigger.includes(data));

// Model editing helpers (internal to InputHost)
const isJoinable = (h: InputHost, p: Path, tx: Transaction): boolean => {
  const schema = sc(h);
  const n = txNode(h, tx, p);
  if (!isElementNode(n) || schema.isVoid(n) || schema.isObject(n)) return false;
  const spec = schema.element(n.type);
  return (
    !spec?.isolating &&
    !spec?.behavior?.isolating &&
    !isRoNode(h, n) &&
    n.children.every(
      (c) =>
        isTextNode(c) ||
        (isElementNode(c) && isInlineTypeName(c.type, schema.isInline))
    )
  );
};
const canJoin = (h: InputHost, a: Path, b: Path, tx: Transaction) =>
  a.length === b.length &&
  pathEquals(parentOf(a), parentOf(b)) &&
  isJoinable(h, a, tx) &&
  isJoinable(h, b, tx);

const joinBoundary = (
  h: InputHost,
  left: Point,
  right: Point,
  leaf: TextNode,
  fwd: boolean,
  origin: string
) => {
  const schema = sc(h);
  const lp = bp(h, left.path);
  const rp = bp(h, right.path);
  const tail = at(h, lp);
  const after = at(h, rp);
  const nested = lp.length > 1 && rp.length === 1 && lp[0] + 1 === rp[0];
  if (!nested && !pathEquals(parentOf(lp), parentOf(rp))) return;
  const cell =
    nested &&
    isElementNode(tail) &&
    schema.element(tail.type)?.structure?.role === 'cell';
  const rl = !nested && fwd ? at(h, right.path) : null;
  const nl =
    isTextNode(rl) &&
    !right.offset &&
    isElementNode(tail) &&
    isElementNode(after) &&
    !schema.element(tail.type)?.isolating &&
    !schema.element(after.type)?.isolating
      ? rl.text.indexOf('\n')
      : -1;
  txSync(
    h,
    (tx) => {
      if (cell) {
        if (
          !fwd &&
          isElementNode(after) &&
          after.children.length === 1 &&
          !leaf.text
        ) {
          dropAt(h, tx, [rp[0]]);
        }
      } else if (nl >= 0 && isTextNode(rl)) {
        if (nl) textInsertAt(tx, left, rl.text.slice(0, nl), h.r);
        textDeleteAt(tx, { offset: 0, path: right.path }, nl + 1, h.r);
      } else if (nested) {
        if (!isJoinable(h, lp, tx) || !isJoinable(h, rp, tx)) return;
        const dest = nextSiblingPath(lp);
        tx.moveNode(rp, dest, h.r);
        tx.joinNodes(dest, h.r);
      } else if (canJoin(h, lp, rp, tx)) {
        tx.joinNodes(rp, h.r);
      } else return;
      setPt(h, tx, left);
    },
    origin,
    cell
  );
};

const applyInputRules = (
  h: InputHost,
  point: Point,
  trigger: 'beforeInsert' | 'break' | 'insert' | 'paste' = 'insert',
  text = ''
): boolean => {
  const rules = facet(h.u, inputRuleFacet);
  if (!rules.length) return false;
  const leaf = at(h, point.path);
  if (!isTextNode(leaf)) return false;
  const src =
    trigger === 'insert' || trigger === 'break'
      ? leaf.text.slice(0, point.offset)
      : text;
  for (const r of rules) {
    if (r.match && r.run && (r.on ?? 'insert') === trigger) {
      const m = src.match(r.match);
      if (m && r.run(h.u, m, point)) return true;
    }
  }
  return false;
};

const splitBlockAt = (
  h: InputHost,
  tx: Transaction,
  pt: Point,
  resetSplit = true
): Point => {
  const target = bp(h, pt.path, tx);
  const before = resetSplit ? txNode(h, tx, target) : null;
  tx.splitNode(pt.path, pt.offset, undefined, h.r);
  for (let d = pt.path.length - 1; d > target.length; d -= 1) {
    tx.splitNode(pt.path.slice(0, d - 1), pt.path[d - 1] + 1, undefined, h.r);
  }
  const nextPath = nextSiblingPath(target);
  const nextBlock = txNode(h, tx, nextPath);
  const sr =
    isElementNode(before) && isElementNode(nextBlock)
      ? sc(h).element(before.type)?.splitReset
      : undefined;
  if (sr && isElementNode(nextBlock)) {
    const nextType = isString(sr) ? sr : paraType(h);
    if (nextBlock.type !== nextType) {
      const clear: Record<string, unknown> = { type: nextType };
      for (const k in nextBlock) {
        if (k !== 'type' && k !== 'children' && k !== 'id') {
          clear[k] = undefined;
        }
      }
      tx.setNodeProps(nextPath, clear, h.r);
    }
  }
  return (
    firstBlockLeaf(txNode(h, tx, nextPath), nextPath) ?? {
      offset: 0,
      path: [...nextPath, 0],
    }
  );
};

const insertParaAt = (h: InputHost, tx: Transaction, path: Path, text = '') => {
  const [par, idx] = parentAndIndex(path);
  tx.insertNodes(par, idx, [makePara(h, text)], h.r);
  setPt(h, tx, { offset: text.length, path: [...path, 0] });
};

const removeNodeSelInTx = (
  h: InputHost,
  tx: Transaction,
  paths: readonly Path[],
  text?: string
) => {
  const sorted = paths
    .filter((p) => p.length)
    .sort((a, b) => pathCompare(b, a));
  const first = sorted.at(-1);
  if (!first) return;
  for (const p of sorted) dropAt(h, tx, p);
  if (text !== undefined) {
    insertParaAt(h, tx, first, text);
    return;
  }
  const rem = tx.children(h.r);
  if (rem.length) {
    const idx = Math.min(first[0], rem.length - 1);
    const pt = firstBlockLeaf(rem[idx], [idx]);
    if (pt) setPt(h, tx, pt);
  } else if (sc(h).rootMin !== 0) {
    insertParaAt(h, tx, [0]);
  }
};

const eraseRange = (
  h: InputHost,
  tx: Transaction,
  sel: TextSelection,
  mode: 'delete' | 'replace'
): Point => {
  const schema = sc(h);
  const [a, b] = orderedSelectionPoints(sel);
  const samePath = pathEquals(a.path, b.path);
  const read = (p: Path) => txNode(h, tx, p);
  const rem = (p: Path, i: number, n: number) => tx.removeNodes(p, i, n, h.r);
  const del = (p: Point, n: number) => textDeleteAt(tx, p, n, h.r);
  if (!samePath) {
    const tablePt = feats(h).table?.deleteSelectedTableRange(tx, a, b, mode, {
      comparePoints,
      editor: h.u,
      erase: (t, s, m = 'delete') => eraseRange(h, t, s, m),
      findFirstLeafPath,
      findLastLeafPoint,
      getBlockElement: h.v.getBlockElement,
      isInlineTypeName,
      root: h.r,
    });
    if (tablePt) {
      clearEditableSel(h);
      return tablePt;
    }
  }
  const kids = tx.children(h.r);
  const last = kids.length - 1;
  const atStart =
    !schema.rootConstraint?.prefix.length && !a.offset && zeroRest(a.path);
  if (atStart) {
    const first = kids[0];
    if (
      !a.path[0] &&
      (mode === 'delete' || !samePath) &&
      first &&
      kids[last] &&
      (last > 0 ||
        !samePath ||
        !isElementNode(first) ||
        !/^p(?:aragraph)?$/.test(first.type)) &&
      !comparePoints(b, findLastLeafPoint(kids[last], [last]))
    ) {
      rem([], 0, kids.length);
      const id =
        isElementNode(first) && first.type === paraType(h) && isString(first.id)
          ? first.id
          : undefined;
      tx.insertNodes([], 0, [makePara(h, '', id)], h.r);
      return { offset: 0, path: [0, 0] };
    }
    if (
      mode === 'delete' &&
      a.path[0] === b.path[0] &&
      a.path[1] !== b.path[1] &&
      kids.length > 1 &&
      !comparePoints(b, findLastLeafPoint(kids[a.path[0]], [a.path[0]]))
    ) {
      dropAt(h, tx, [a.path[0]]);
      const idx = Math.min(a.path[0], last - 1);
      const pt = firstBlockLeaf(tx.children(h.r)[idx], [idx]);
      if (pt) return pt;
    }
  }
  if (samePath) {
    const [parent, i] = parentAndIndex(a.path);
    const leaf = read(a.path);
    if (!isTextNode(leaf)) return a;
    const container = read(parent);
    const full = !a.offset && b.offset === leaf.text.length;
    if (
      mode === 'delete' &&
      full &&
      isElementNode(container) &&
      (isTextNode(container.children[i - 1]) ||
        isTextNode(container.children[i + 1]))
    ) {
      return removeInlineAndMergeSiblings(
        { root: h.r },
        tx,
        parent,
        i,
        a,
        true
      );
    }
    if (b.offset > a.offset) del(a, b.offset - a.offset);
    if (
      mode === 'delete' &&
      !full &&
      isElementNode(container) &&
      isInlineTypeName(container.type, schema.isInline) &&
      !isCol(selOf(h) ?? rng(h, a))
    ) {
      if (!a.offset && !i) return adj(h, a, false) ?? a;
      if (
        b.offset === leaf.text.length &&
        i === container.children.length - 1
      ) {
        return adj(h, b, true) ?? a;
      }
    }
    return a;
  }
  const start = read(a.path);
  const startBlock = a.path.length === 2 ? read([a.path[0]]) : null;
  if (
    atStart &&
    b.path[0] > a.path[0] &&
    !b.offset &&
    zeroRest(b.path) &&
    !a.path[1] &&
    isTextNode(start) &&
    isElementNode(startBlock)
  ) {
    if (start.text.length) del(a, start.text.length);
    if (startBlock.children.length > 1) {
      rem([a.path[0]], 1, startBlock.children.length - 1);
    }
    if (b.path[0] > a.path[0] + 1) {
      rem([], a.path[0] + 1, b.path[0] - a.path[0] - 1);
    }
    return a;
  }
  if (!isTextNode(start)) return a;
  if (b.offset) del({ offset: 0, path: b.path }, b.offset);
  if (start.text.length > a.offset) del(a, start.text.length - a.offset);
  let common = 0;
  while (
    common < a.path.length &&
    common < b.path.length &&
    a.path[common] === b.path[common]
  ) {
    common += 1;
  }
  for (let i = b.path.length - 1; i > common; i -= 1) {
    if (b.path[i]) rem(b.path.slice(0, i), 0, b.path[i]);
  }
  for (let i = a.path.length - 1; i > common; i -= 1) {
    const p = a.path.slice(0, i);
    const n = read(p);
    const cnt = isElementNode(n) ? n.children.length - a.path[i] - 1 : 0;
    if (cnt > 0) rem(p, a.path[i] + 1, cnt);
  }
  const gap = b.path[common] - a.path[common] - 1;
  if (gap > 0) rem(a.path.slice(0, common), a.path[common] + 1, gap);
  const left = bp(h, a.path, tx);
  const nextRight = nextSiblingPath(left);
  if (left.length === common + 1) {
    if (canJoin(h, left, nextRight, tx)) tx.joinNodes(nextRight, h.r);
    else if (isVoid(h, read(nextRight))) dropAt(h, tx, nextRight);
    else if (isVoid(h, read(left))) {
      dropAt(h, tx, left);
      return firstBlockLeaf(read(left), left) ?? a;
    }
  }
  const sib = nextSiblingPath(a.path);
  const before = read(a.path);
  const after = read(sib);
  if (
    isTextNode(before) &&
    isTextNode(after) &&
    sameTextLeafMarks(before, after) &&
    !tx.tags.has?.(DEFER_COMPOSITION_MERGE_TAG)
  ) {
    tx.joinNodes(sib, h.r);
  }
  return a;
};

// Lazy DOM selection observer backed by createDOMObserver (zero mount allocation)
const getObs = (h: InputHost): DOMObserver => {
  if (!h.ob) {
    const ob = createDOMObserver();
    if (!(h.z & 1)) ob.connect(h.e);
    h.ob = ob;
  }
  return h.ob;
};
const writeDomSel = (
  h: InputHost,
  aN: Node,
  aO: number,
  fN: Node,
  fO: number,
  opts?: Parameters<DOMObserver['writeSelection']>[4]
) => {
  if (h.z & 1) return false;
  h.ws = true;
  try {
    return getObs(h).writeSelection(aN, aO, fN, fO, {
      ...opts,
      foreignSurfaces: opts?.foreignSurfaces ?? h.s,
    });
  } finally {
    h.ws = false;
  }
};
const readSelection = (
  h: InputHost,
  pts = getObs(h).sample()
): TextSelection | null => {
  if (!pts || !inEditable(h, pts.anchor[0]) || !inEditable(h, pts.focus[0])) {
    return null;
  }
  const [[aN, aO], [fN, fO]] = [pts.anchor, pts.focus];
  const a = fromDom(h, aN, aO);
  const same = aN === fN && aO === fO;
  const b = same ? a : fromDom(h, fN, fO);
  if (!a || !b) return null;
  if (isSetRoot(h) && a.path[0] !== b.path[0]) {
    const i = a.path[0];
    const m = blk(h, i);
    return isElementNode(m)
      ? rng(
          h,
          a,
          i < b.path[0] ? findLastLeafPoint(m, [i]) : firstLeaf(m.children, [i])
        )
      : null;
  }
  if (same) {
    const assoc = getRecordedSelectionAssoc(getTreeForEditable(h.e));
    if (assoc !== undefined) return rng(h, { ...a, assoc });
  }
  return rng(h, a, b);
};
const commitSel = (
  h: InputHost,
  next: EditorSelection | null,
  syncForce?: boolean,
  origin = 'dom:selection'
) => {
  h.u.tx((tx) => tx.setSelection(next), { origin, save: false });
  if (syncForce !== undefined) syncSel(h, syncForce);
};
const txSync = (
  h: InputHost,
  fn: (tx: Transaction) => void,
  origin: string,
  force?: boolean
) => {
  h.ds = false;
  const c = h.u.tx(fn, { origin });
  if (c && (!h.ds || force)) syncSel(h, force);
  return !!c;
};
const semTx = (
  h: InputHost,
  fn: (tx: Transaction) => void,
  origin: string,
  merge?: boolean
) => {
  h.ds = false;
  const c = h.u.tx(fn, { merge, origin, tags: ['semantic-command'] });
  if (!h.ds && !h.cm) syncSel(h);
  return c;
};

// IME / composition state machine
const inNodeIme = (h: InputHost) => {
  const dom = h.ih?.isConnected ? domSel(h) : null;
  return Boolean(dom?.isCollapsed && h.ih?.contains(dom.anchorNode));
};
const parkNodeIme = (h: InputHost) => {
  const dom = domSel(h);
  if (
    dom?.rangeCount &&
    dom.anchorNode?.isConnected &&
    !inEditable(h, dom.anchorNode)
  ) {
    return;
  }
  let host = h.ih;
  if (host?.parentNode !== h.e || host.textContent) {
    host?.remove();
    host = h.d.createElement('span');
    host.setAttribute('data-editor-root-chrome-ignore', 'true');
    host.setAttribute('data-editor-node-selection-ime', 'true');
    host.appendChild(h.d.createElement('br'));
    h.e.appendChild(host);
    h.ih = host;
  }
  host.style.cssText = `${IME_STYLE}top:0;opacity:0`;
  if (!inNodeIme(h) && !writeDomSel(h, host, 0, host, 0, { force: true })) {
    clearNodeIme(h);
  }
};
const setLease = (
  h: InputHost,
  active: boolean,
  point: Point | null = null,
  mode: 'node' | 'text' = 'text'
) => {
  if (!active && !h.ls) return;
  h.cb = '';
  h.cd = '';
  if (active) {
    h.cj = null;
    h.cv = false;
  }
  setCompositionLease(
    (h.ls ??= createCompositionLease()),
    h.v,
    active,
    point,
    mode
  );
};
const resetAll = (h: InputHost) => {
  clearKey(h);
  h.wn = null;
  h.cj = null;
  h.cp = null;
  h.ni = null;
  h.pn = null;
  h.nd = undefined;
  h.dr = undefined;
  h.cb = '';
  h.cd = '';
  h.cv = false;
  h.pf = 0;
  h.cf?.clear();
  clearNodeIme(h);
  restoreUnlockedInlineVoids(h.e);
  setLease(h, false);
};
const noteRejected = (h: InputHost, event?: InputEvent) => {
  if (h.ls?.active) return;
  if (!h.cj) h.cj = new Set();
  const rej = h.cj;
  const cur = selOf(h);
  if (cur && voidCaret(h, cur)) {
    h.cv = true;
    rej.add(cur.focus.path[0]);
  }
  rej.add(readSelection(h)?.anchor.path[0] ?? 0);
  const tp = event && targetPoints(h, event);
  if (tp) rej.add(tp[0].path[0]).add(tp[1].path[0]);
};
const finishRejected = (h: InputHost, force = false, restore = true) => {
  const blocks = h.cj;
  const vc = h.cv;
  if (!blocks && !force) return;
  h.cj = null;
  h.cv = false;
  const cur = selOf(h);
  const pt = readSelection(h)?.anchor;
  const targets = blocks ?? new Set<number>();
  if (pt) targets.add(pt.path[0]);
  if (vc && cur && voidCaret(h, cur)) targets.add(cur.focus.path[0]);
  targets.forEach((i) => repair(h, i));
  if (isNodeSel(uSel(h))) clearEditableSel(h);
  else if (restore && vc && cur && voidCaret(h, cur)) syncSel(h, true, cur);
};
const startComp = (h: InputHost, event: Event) => {
  h.wn = null;
  if (h.ro || h.ls?.active) return;
  const curSel = uSel(h);
  if (curSel?.kind === 'node') {
    if (!canReplaceNode(h, curSel)) {
      noteRejected(h, event as InputEvent);
      return;
    }
    const idx = curSel.paths[0]?.[0] ?? 0;
    if (h.z & 8) scrollVv(h);
    setLease(h, true, { offset: 0, path: [idx, 0] }, 'node');
    if (inNodeIme(h) && h.ih) {
      const r = bel(h, idx)?.getBoundingClientRect();
      h.ih.style.cssText = `${IME_STYLE}left:${r?.left ?? 0}px;top:${r?.top ?? 0}px`;
      for (const p of curSel.paths) {
        const b = p.length === 1 ? bel(h, p[0]) : null;
        if (b) {
          b.style.opacity = '0';
          (h.hd ??= []).push(b);
        }
      }
    }
    return;
  }
  const current = selOf(h);
  if (voidCaret(h, current)) {
    noteRejected(h, event as InputEvent);
    return;
  }
  h.cp = current && !isCol(current) ? current : null;
  h.cr = Boolean(
    h.cp &&
    event.isTrusted &&
    !pathEquals(h.cp.anchor.path, h.cp.focus.path) &&
    runEdit(h, h.cp, '', 'input:compositionStart')
  );
  if (h.cr) h.cp = null;
  const p = activeSel(h)?.focus ?? firstBlockLeaf(blk(h, 0), [0]);
  if (!p) return;
  if (h.z & 8) scrollVv(h);
  setLease(h, true, p, 'text');
};
const endComp = (h: InputHost, extra: number[], commit?: () => void) => {
  const stale = new Set([...(h.cf ?? []), ...extra]);
  resetAll(h);
  h.ce = Date.now();
  commit?.();
  stale.forEach((i) => repair(h, i));
  syncSel(h, true);
};
const finishComp = (h: InputHost, event: Event) => {
  if (!h.ls?.active) {
    if (h.cj || uSel(h)?.kind === 'node') finishRejected(h, true);
    return;
  }
  const raw = (event as CompositionEvent).data;
  const data = raw === '' ? (h.cd ?? '') : (raw ?? h.cb ?? '');
  const current = uSel(h);
  const sp = h.ls.startPoint;
  const sel = h.cp ?? (sp ? rng(h, sp) : selOf(h));
  h.cp = null;
  h.ct = data;
  const bi = h.ls.blockIndex;
  endComp(
    h,
    [
      bi >= 0 ? bi : (sel?.focus.path[0] ?? -1),
      readSelection(h)?.anchor.path[0] ?? -1,
    ],
    data
      ? current?.kind === 'node'
        ? () =>
            handleSpecialEdit(h, event, current, null, 'compositionEnd', data)
        : sel
          ? () => runInsert(h, sel, data, 'input:compositionEnd')
          : undefined
      : undefined
  );
};

// Selection sync & import
const isInlinePeer = (h: InputHost, p: Point, other: Point) => {
  const leaf = at(h, p.path);
  if (!isTextNode(leaf)) return false;
  const pBp = bp(h, p.path);
  const pIn = inlineAt(h, p);
  for (const fwd of [false, true]) {
    if (p.offset !== (fwd ? leaf.text.length : 0)) continue;
    const n = adj(h, p, fwd);
    if (
      n &&
      !comparePoints(n, other) &&
      pathEquals(bp(h, n.path), pBp) &&
      !pathEquals(parentOf(n.path), parentOf(p.path)) &&
      (pIn || inlineAt(h, n))
    ) {
      return true;
    }
  }
  return false;
};
const syncSel = (
  h: InputHost,
  force?: boolean | 'repaint',
  override?: TextSelection | null
) => {
  if (h.z & 1 || h.ls?.active || projectedSel(h)) return;
  const current = override ?? uSel(h);
  if (h.cj) {
    if (current?.kind === 'node' || (h.cv && voidCaret(h, current))) return;
    finishRejected(h);
  }
  if (isObjSel(current)) {
    h.ss = null;
    if (selectionRoot(current) !== h.r) return;
    if (!(h.z & 2)) h.wake();
    const node = isNodeSel(current);
    const focus = node ? nodeFocusTarget(h.e, h.o.nodeSelectionFocus) : null;
    const active = getActiveElement(h.d);
    if (
      focus?.isConnected &&
      focus !== active &&
      !ptrPressed(h) &&
      isIdleEl(active, h.d)
    ) {
      focus.focus({ preventScroll: true });
    }
    if (node && canReplaceNode(h, current) && focused(h) && !ptrPressed(h)) {
      parkNodeIme(h);
    } else clearEditableSel(h);
    return;
  }
  clearNodeIme(h);
  const sel = override ?? selOf(h);
  if (!sel || (!force && !h.ro && !focused(h))) return;
  const a = toDom(h, sel.anchor);
  const b = isCol(sel) ? a : toDom(h, sel.focus);
  if (!a || !b) return;
  if (
    writeDomSel(h, a[0], a[1], b[0], b[1], {
      assoc: sel.focus.assoc,
      backward: comparePoints(sel.anchor, sel.focus) > 0,
      force,
    })
  ) {
    h.an = a[0];
  }
  h.ss = sel;
  pinEdge(h, sel);
};
const canImport = (
  h: InputHost,
  active = getActiveElement(h.d),
  liveDom = domSel(h)
) =>
  !isForeign(h, active) &&
  (isIdleEl(active, h.d) ||
    isEditableActiveTarget(h.e, active, h.s) ||
    !liveDom?.isCollapsed) &&
  !projectedSel(h) &&
  !isVirtualHideSuppressed(h.e);
const importSel = (h: InputHost, force?: boolean | Event) => {
  if (h.ws || h.ls?.active || h.cj || h.z & 1) return;
  const active = getActiveElement(h.d);
  const liveDom = domSel(h);
  restoreUnlockedInlineVoids(
    h.e,
    liveDom?.isCollapsed ? null : liveDom?.anchorNode,
    liveDom?.isCollapsed ? null : liveDom?.focusNode
  );
  if (!canImport(h, active, liveDom)) return;
  h.p?.observeSelection();
  if (
    (
      h.e as HTMLElement & {
        __edShouldGuardProjectedSelection?: (s: Selection | null) => boolean;
      }
    ).__edShouldGuardProjectedSelection?.(liveDom)
  ) {
    return;
  }
  const obs = getObs(h);
  const pts = obs.sample();
  if (pts && obs.isSpuriousFocusReset(pts)) {
    syncSel(h, true);
    return;
  }
  const prev = selOf(h);
  const changed = obs.readSelection(pts);
  if (force !== true && prev && prev === h.ss && pts && !changed) return;
  const next = readSelection(h, pts);
  if (next && !(h.z & 2)) h.wake();
  if (
    !h.ro &&
    isIdleEl(active, h.d) &&
    h.u.lastCommit()?.docChanged &&
    !ptrPressed(h) &&
    prev &&
    !isCol(prev) &&
    next &&
    isCol(next)
  ) {
    return;
  }
  if (
    !next &&
    h.ro &&
    prev &&
    !isCol(prev) &&
    !liveDom?.rangeCount &&
    !h.p?.hasPeers()
  ) {
    commitSel(h, null);
  }
  const obj = isObjSel(uSel(h));
  if (
    obj &&
    !ptrPressed(h) &&
    (typeof force !== 'object' || force.isTrusted) &&
    next &&
    isCol(next)
  ) {
    syncSel(h);
  }
  if (!next || obj) return;
  if (
    h.pn &&
    !ptrPressed(h) &&
    prev &&
    isCol(prev) &&
    !comparePoints(prev.focus, h.pn) &&
    isCol(next) &&
    isInlinePeer(h, prev.focus, next.focus)
  ) {
    return;
  }
  const apply = () => {
    if (
      !prev ||
      comparePoints(prev.anchor, next.anchor) ||
      comparePoints(prev.focus, next.focus)
    ) {
      commitSel(h, next);
    }
    h.ss = selOf(h);
  };
  if (h.p) h.p.importSelection(next, apply);
  else apply();
};

// Editing commands & transactions
const applyTextInTx = (
  h: InputHost,
  tx: Transaction,
  sel: TextSelection,
  text: string,
  origin: string,
  collapsed: boolean,
  typing: boolean,
  initialMarks: Record<string, unknown> | null
) => {
  const f = feats(h);
  if (f.applyModelEdit?.(h.u, tx, sel, text, origin, h.r)) return;
  let marks = initialMarks;
  let pt = collapsed
    ? sel.anchor
    : eraseRange(h, tx, sel, text ? 'replace' : 'delete');
  if (
    collapsed &&
    typing &&
    f.insertTextExitingInlineLink?.(tx, pt, text, getCtx(h))
  ) {
    return;
  }
  if (typing && !collapsed && !marks) marks = leafMarks(txNode(h, tx, pt.path));
  const lines =
    origin === 'input:insertLineBreak' || typing
      ? [text]
      : text.replaceAll('\r\n', '\n').split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    if (i) {
      const leaf = txNode(h, tx, pt.path);
      if (
        origin === 'input:insertParagraph' &&
        isTextNode(leaf) &&
        leaf.text[pt.offset] === '\n'
      ) {
        textDeleteAt(tx, pt, 1, h.r);
      }
      pt = splitBlockAt(h, tx, pt);
      if (i === 1 && lines.length > 2 && origin !== 'input:insertParagraph') {
        const bPath = parentOf(pt.path);
        const block = txNode(h, tx, bPath);
        const nextLeaf = txNode(h, tx, pt.path);
        const pType = paraType(h);
        if (
          !pt.offset &&
          !pt.path.at(-1) &&
          isElementNode(block) &&
          block.type === pType &&
          Object.keys(block).every(
            (k) => k === 'type' || k === 'children' || k === 'id'
          ) &&
          isTextNode(nextLeaf) &&
          Object.keys(nextLeaf).length === 1
        ) {
          const [par, idx] = parentAndIndex(bPath);
          const mid = lines.slice(1, -1);
          tx.insertNodes(
            par,
            idx,
            mid.map((t) => ({ children: [{ text: t }], type: pType })),
            h.r
          );
          pt = { offset: 0, path: [...par, idx + mid.length, 0] };
          i = lines.length - 1;
        }
      }
      setPt(h, tx, pt);
    }
    if (lines[i]) {
      pt = insertMarkedText(tx, pt, lines[i], marks, h.r);
      marks = null;
    }
  }
  if (!text || text === '\n') {
    setPt(h, tx, pt);
    const active = txNode(h, tx, pt.path);
    const carry = leafMarks(at(h, sel.anchor.path));
    if (carry) {
      if (!text && h.z & 4 && !pathEquals(sel.anchor.path, pt.path)) {
        tx.setStoredMarks(carry);
      } else if (isTextNode(active) && !active.text) {
        tx.setLeafMarks(
          pt.path,
          Object.fromEntries(Object.keys(carry).map((k) => [k, undefined])),
          h.r
        );
        tx.setStoredMarks(carry);
      }
    }
    if (initialMarks && text === '\n') tx.setStoredMarks(initialMarks);
  }
};
const runEdit = (
  h: InputHost,
  rawSel: TextSelection,
  text: string,
  origin: string,
  provisional = false
): boolean => {
  const collapsed = isCol(rawSel);
  const sel = expandAtomic(h, rawSel) ?? rawSel;
  if (h.ro || h.z & 1 || locked(h, sel) || (text && voidCaret(h, sel))) {
    return false;
  }
  const typing =
    origin === 'input:insertText' || origin === 'input:compositionEnd';
  if (
    typing &&
    collapsed &&
    applyInputRules(h, sel.focus, 'beforeInsert', text)
  ) {
    syncSel(h);
    return true;
  }
  const initialMarks =
    typing || text === '\n'
      ? (EDITOR_INTERNALS.get(unwrapParentEditor(h.u))?.getStoredMarks?.() ??
        null)
      : null;
  let nested = 0;
  const committed = semTx(
    h,
    (tx) => {
      const n0 = tx.steps.length;
      try {
        if (h.ls?.active) tx.tags.add(DEFER_COMPOSITION_MERGE_TAG);
        if (origin === 'clipboard:paste') tx.tags.add('paste');
        applyTextInTx(
          h,
          tx,
          sel,
          text,
          origin,
          collapsed,
          typing,
          initialMarks
        );
      } finally {
        nested = tx.steps.length - n0;
      }
    },
    origin === 'input:compositionStart' ? 'input:compositionEnd' : origin,
    origin === 'input:compositionEnd'
      ? h.cr
      : origin === 'input:insertText' && collapsed
        ? undefined
        : false
  );
  if (h.z & 4 && typing) scrollVv(h);
  if (h.ic) return true;
  if (provisional && committed) {
    const s = h.u.getSession();
    const v = h.u.state.docVersion;
    const cancel = () => {
      if (s === h.u.getSession() && h.u.state.docVersion === v) {
        h.u.applySteps(invertSteps(committed.steps), {
          origin: 'clipboard:cancel',
          save: false,
        });
      }
    };
    h.rc = cancel;
    queueMicrotask(() => {
      if (h.rc === cancel) h.rc = undefined;
    });
  }
  const caret = selOf(h)?.focus;
  if (committed && caret && typing) applyInputRules(h, caret, 'insert', text);
  return Boolean(committed || nested > 0);
};
const runCommand = (
  h: InputHost,
  name: string,
  input: unknown,
  origin: string,
  next: (value: unknown, tx?: Transaction, cmd?: Command<any, any>) => unknown
) => {
  const { builtinCommands, commandOverrides } = h.u.state.plugins;
  const cmd = builtinCommands?.get(name);
  if (!cmd || !hasCommandOverrides(commandOverrides, cmd)) return next(input);
  const committed = semTx(
    h,
    (tx) => {
      h.ic = true;
      try {
        runCommandWithBase(
          tx,
          cmd as any,
          input as any,
          commandOverrides,
          (t, val) => {
            next(val, t, cmd);
            return true;
          }
        );
      } finally {
        h.ic = false;
      }
    },
    origin,
    origin === 'input:compositionEnd' ? h.cr : undefined
  );
  const pt = selOf(h)?.focus;
  if (committed && pt && name === 'insertText' && !h.cm) {
    applyInputRules(h, pt, 'insert', '');
  }
  return !!committed;
};
const runInputSurface = (
  h: InputHost,
  targetSel: TextSelection,
  origin: string,
  merge: boolean | undefined,
  text: string | null,
  force = false
): boolean | null => {
  if (!isCol(targetSel)) return null;
  const rules = facet(h.u, inputRuleFacet);
  const isBreak = text === null;
  const targetName = isBreak ? 'insertBreak' : 'insertText';
  if (
    !rules.some(
      ({ target, trigger }) =>
        target === targetName && matchesRuleTrigger(trigger, text, force)
    )
  ) {
    return null;
  }
  const builtin = h.u.state.plugins.builtinCommands?.get(targetName);
  const dispatchFn = (rules.find((r: any) => isFunction(r.dispatch)) as any)
    ?.dispatch;
  if (!builtin && !dispatchFn) return null;
  return !!semTx(
    h,
    (tx) => {
      const cur = selOf(h);
      if (
        force ||
        !cur ||
        !isCol(cur) ||
        comparePoints(targetSel.focus, cur.focus)
      ) {
        tx.setSelection(targetSel);
      }
      if (builtin) {
        tx.run(builtin, isBreak ? { root: h.r } : { text });
        return;
      }
      const rt = getSurfaceRuntime(h.u);
      if (rt) {
        dispatchFn(rt, tx, targetName, text ?? '', (rep: unknown) => {
          if (isBreak) {
            setPt(h, tx, splitBlockAt(h, tx, targetSel.focus, false));
            return;
          }
          const val = isString(rep) ? rep : (text ?? '');
          if (!val) return;
          const s = tx.selection();
          const t = s?.kind === 'text' ? s : targetSel;
          applyTextInTx(h, tx, t, val, origin, isCol(t), false, null);
        });
      }
    },
    origin,
    merge
  );
};
const runInsert = (
  h: InputHost,
  sel: TextSelection,
  text: string,
  origin = 'input:insertText',
  witnessFast = false
) => {
  const comp = origin === 'input:compositionEnd';
  let targetSel = sel;
  if (!witnessFast) {
    const pt =
      comp && facet(h.u, inputRuleFacet).length && isCol(sel)
        ? feats(h).compositionPoint?.(h.u, sel.focus, text, h.r)
        : null;
    if (pt) targetSel = rng(h, pt);
    const handled = runInputSurface(
      h,
      targetSel,
      origin,
      comp ? h.cr : undefined,
      text,
      comp
    );
    if (handled !== null) return handled;
  }
  return runCommand(h, 'insertText', { text }, origin, (value) => {
    const rec = isObj(value)
      ? (value as { at?: unknown; text?: string })
      : undefined;
    const ra = rec?.at;
    const nextText = isString(value) ? value : (rec?.text ?? text);
    if (witnessFast && ra === undefined && nextText === text) {
      return Boolean(
        semTx(
          h,
          (tx) => {
            tx.insertText(sel.focus.path, sel.focus.offset, text, h.r);
            setPt(h, tx, {
              offset: sel.focus.offset + text.length,
              path: sel.focus.path,
            });
          },
          origin
        )
      );
    }
    return runEdit(
      h,
      isRangeLike(ra) ? ra : isPointLike(ra) ? rng(h, ra) : targetSel,
      nextText,
      origin
    );
  });
};
const removeDefault = (
  h: InputHost,
  sel: TextSelection,
  type: string
): void => {
  const fwd = type.endsWith('Forward');
  const word = type.startsWith('deleteWord');
  const origin = `input:${type}`;
  if (!isCol(sel)) {
    runEdit(h, sel, '', origin);
    return;
  }
  if (type === 'deleteByCut' || type === 'deleteByDrag') return;
  let p = sel.focus;
  let leaf = at(h, p.path);
  if (!isTextNode(leaf)) return;
  const schema = sc(h);
  const dropInline = (path: Path) =>
    txSync(h, (tx) => remInline(h, tx, path, p), origin);
  if (fwd ? p.offset === leaf.text.length : !p.offset) {
    const owner = parentOf(p.path);
    const ownerNode = at(h, owner);
    if (
      !leaf.text &&
      isElementNode(ownerNode) &&
      schema.isInline(ownerNode) &&
      !hasAnc(h, p, false)
    ) {
      dropInline(owner);
      return;
    }
    const other = adj(h, p, fwd);
    const otherBlk = other ? bel(h, other.path[0]) : null;
    if (
      !other ||
      (p.path[0] !== other.path[0] &&
        otherBlk &&
        (otherBlk.matches(COV) || otherBlk.querySelector(COV)))
    ) {
      return;
    }
    const parent = parentOf(other.path);
    const node = at(h, parent);
    if (
      isElementNode(node) &&
      schema.isInline(node) &&
      (schema.isVoid(node) || isRoNode(h, node))
    ) {
      if (!hasAnc(h, p, true)) dropInline(parent);
      return;
    }
    if (hasAnc(h, other, true)) return;
    if (hasAnc(h, other, false) && other.path.length === 2) {
      const block = at(h, [p.path[0]]);
      const empty = !leaf.text;
      txSync(
        h,
        (tx) => {
          if (
            empty &&
            p.path.length === 2 &&
            isElementNode(block) &&
            block.children.length === 1
          ) {
            dropAt(h, tx, [p.path[0]]);
            setPt(h, tx, {
              offset: 0,
              path: [Math.min(p.path[0], other.path[0]), 0],
            });
          } else {
            tx.setSelection(
              isObjectBlock(h.u, node) ? objSel(h, parent) : rng(h, other)
            );
          }
        },
        origin
      );
      return;
    }
    if (!pathEquals(bp(h, other.path), bp(h, p.path))) {
      const [l, r] = fwd ? [p, other] : [other, p];
      joinBoundary(h, l, r, leaf, fwd, origin);
      return;
    }
    p = other;
    leaf = at(h, p.path);
    if (!isTextNode(leaf)) return;
  }
  const target = decoDel(h, rng(h, p), fwd, word);
  if (target) {
    runEdit(h, target, '', origin);
    return;
  }
  let off = word
    ? wordDeleteOffset(leaf.text, p.offset, fwd)
    : p.offset + (fwd ? 1 : -1) * codePointStep(leaf.text, p.offset, fwd);
  if (type.includes('Line')) {
    const [s, e] = lineBounds(leaf.text, p.offset);
    if ((fwd ? e : s) !== p.offset) off = fwd ? e : s;
  }
  runEdit(h, rng(h, p, { offset: off, path: p.path }), '', origin);
};
const runRemove = (h: InputHost, sel: TextSelection, type: string) => {
  const fwd = type.endsWith('Forward');
  const init = {
    at: isCol(sel) ? undefined : sel,
    direction: fwd ? ('forward' as const) : ('backward' as const),
    unit: type.includes('Word')
      ? ('word' as const)
      : type.includes('Line')
        ? ('line' as const)
        : ('character' as const),
  };
  return runCommand(h, 'delete', init, `input:${type}`, (val, tx, cmd) => {
    const r = isObj(val) ? (val as Record<string, any>) : null;
    if (
      !r ||
      !tx ||
      r === init ||
      (r.at === init.at &&
        (r.unit ?? init.unit) === init.unit &&
        (r.distance ?? 1) === 1 &&
        (r.direction ?? init.direction) === init.direction &&
        (r.reverse ?? !fwd) === !fwd &&
        r.offset === undefined &&
        r.length === undefined &&
        (r.root ?? h.r) === h.r)
    ) {
      removeDefault(h, sel, type);
      return;
    }
    if (!tx.selection() && r.at === undefined) tx.setSelection(sel);
    cmd?.run(tx, r);
  });
};
const runInsertBreak = (
  h: InputHost,
  sel: TextSelection,
  soft: boolean,
  ev: Event
) => {
  prevent(ev);
  if (soft && !h.r && h.u.state.plugins.pluginKeys.has('singleLine')) return;
  const origin = soft ? 'input:insertLineBreak' : 'input:insertParagraph';
  if (!soft) {
    if (
      !locked(h, sel) &&
      runInputSurface(h, sel, origin, false, null) !== null
    ) {
      return;
    }
    if (applyInputRules(h, sel.focus, 'break', '\n')) return;
  }
  runCommand(
    h,
    soft ? 'insertSoftBreak' : 'insertBreak',
    optRoot(h.r),
    origin,
    (val, tx, cmd) => {
      const rec =
        !soft && isObj(val)
          ? (val as { at?: unknown; root?: string; splitReset?: unknown })
          : undefined;
      if (
        tx &&
        rec &&
        (rec.at !== undefined ||
          rec.splitReset !== undefined ||
          (rec.root !== undefined && rec.root !== h.r))
      ) {
        cmd?.run(tx, rec);
        return;
      }
      runEdit(h, sel, '\n', origin);
    }
  );
};
const handleSpecialEdit = (
  h: InputHost,
  ev: Event,
  current: EditorSelection | null,
  sel: TextSelection | null,
  type: string,
  text = '',
  fromKey = false
) => {
  prevent(ev);
  const origin = `input:${type}`;
  const back = type.endsWith('Backward');
  const run = (tx: Transaction) => {
    if (feats(h).applyModelEdit?.(h.u, tx, current, text, origin, h.r)) return;
    if (current?.kind === 'node') {
      const rep =
        text &&
        canReplaceNode(h, current) &&
        !(ev as InputEvent).isComposing &&
        (type === 'insertText' ||
          type === 'insertReplacementText' ||
          type === 'compositionEnd');
      if (!rep && (text || !fromKey)) return;
      const cmd = h.u.state.plugins.builtinCommands?.get(
        rep ? 'replaceSlice' : 'removeNodes'
      );
      if (cmd) {
        (tx.run as (c: unknown, i: unknown) => unknown)(
          cmd,
          rep
            ? { root: h.r, slice: { content: [makePara(h, text)] } }
            : { options: { at: current } }
        );
      } else {
        removeNodeSelInTx(h, tx, current.paths, rep ? text : undefined);
      }
      return;
    }
    if (!fromKey || !sel) return;
    const path = parentOf(sel.focus.path);
    if (path.length > 1) remInline(h, tx, path, sel.focus);
    else {
      const pt = adj(h, sel.focus, !back) ?? adj(h, sel.focus, back);
      dropAt(h, tx, [path[0]]);
      if (pt) {
        setPt(h, tx, {
          ...pt,
          path: [
            pt.path[0] - Number(pt.path[0] > path[0]),
            ...pt.path.slice(1),
          ],
        });
      }
    }
  };
  if (fromKey || current?.kind === 'node') txSync(h, run, origin);
  else h.u.tx(run, { origin });
};
const runHistory = (h: InputHost, redo: boolean) =>
  Boolean(replayHistory(h.u, redo) && (syncSel(h), true));

// Quill-style plain-text character-data witness
const tryArmWitness = (h: InputHost, ev: InputEvent, data: string): boolean => {
  const sel = selOf(h);
  if (
    !ev.isTrusted ||
    !ev.cancelable ||
    h.ro ||
    h.u.state.readOnly ||
    h.ls?.active ||
    h.cj ||
    !PLAIN_RE.test(data) ||
    !sel ||
    !isCol(sel) ||
    projectedSel(h) ||
    unwrapParentEditor(h.u) !== h.u
  ) {
    return false;
  }
  const { offset: off, path } = sel.focus;
  if (path.length !== 2 || path[1]) return false;
  const intl = EDITOR_INTERNALS.get(h.u);
  const f = feats(h);
  if (
    f.applyModelEdit ||
    f.requireModelInput?.(h.u) ||
    intl?.admissionChecks.size ||
    ((intl?.getHookMask?.() ?? 0) & HOOK_BEFORE_COMMIT) !== 0 ||
    intl?.getStoredMarks?.() ||
    facet(h.u, inputRuleFacet).some((r) =>
      r.match
        ? (r.on ?? 'insert') !== 'break' && r.on !== 'paste'
        : r.target === 'insertText' && matchesRuleTrigger(r.trigger, data)
    )
  ) {
    return false;
  }
  const bi = path[0];
  const block = blk(h, bi);
  const leaf =
    isElementNode(block) &&
    block.children.length === 1 &&
    !sc(h).isVoid(block) &&
    !isRoNode(h, block)
      ? block.children[0]
      : null;
  const el = bel(h, bi);
  const dom = domSel(h);
  const tn = dom?.anchorNode;
  const par = tn?.parentElement;
  const tr = ev.getTargetRanges?.()[0];
  if (
    !isTextNode(leaf) ||
    !leaf.text ||
    leafMarks(leaf) ||
    !el ||
    !dom?.isCollapsed ||
    dom.anchorOffset !== off ||
    !isTextDOM(tn) ||
    !par ||
    par.childNodes.length !== 1 ||
    !el.contains(par) ||
    tn.data !== leaf.text ||
    getDeco()?.slice(tn) ||
    (tn !== el.__edTextNode &&
      (getAttr(par, 'data-editor-string') !== 'true' ||
        hasAttr(par, 'data-editor-length'))) ||
    (tr &&
      (!tr.collapsed || tr.startContainer !== tn || tr.startOffset !== off))
  ) {
    return false;
  }
  h.wn = {
    data,
    exp: leaf.text.slice(0, off) + data + leaf.text.slice(off),
    sel,
    tn,
  };
  return true;
};

const isSameBlockOrAndroid = (
  h: InputHost,
  sel: TextSelection,
  tp: readonly [Point, Point],
  matchAnchor = false
) =>
  pathEquals(bp(h, tp[0].path), bp(h, tp[1].path)) ||
  (Boolean(h.z & 4) &&
    !h.u.lastCommit()?.docChanged &&
    (!matchAnchor || !comparePoints(tp[0], sel.anchor)));

// Native DOM event handlers
const onBeforeInput: EvFn = (h, raw) => {
  const ev = raw as InputEvent;
  const type = ev.inputType;
  h.wn = null;
  if (dp(ev) || foreignEv(h, ev)) return;
  if (
    type === 'insertText' &&
    isString(ev.data) &&
    !ev.isComposing &&
    !h.ct &&
    !h.p &&
    tryArmWitness(h, ev, ev.data)
  ) {
    return;
  }
  const isComp = type.includes('Composition');
  if (!ev.isComposing && type && !isComp) {
    if (h.ls?.active) endComp(h, [h.ls.blockIndex]);
    if (h.cj) finishRejected(h);
  }
  if (type === 'insertFromPaste' && h.tr) {
    prevent(ev);
    if (ev.isTrusted) h.tr.onBeforePaste?.();
    return;
  }
  const current = uSel(h);
  const terminal = h.ct;
  h.ct = null;
  if (!h.ls?.active && !isNodeSel(current)) h.p?.claim();
  if (!h.ro && !h.ls?.active && isNodeSel(current) && isComp) {
    startComp(h, ev);
    if (!h.ls?.active) {
      prevent(ev);
      return;
    }
  }
  if (
    h.ro ||
    (current?.kind === 'text' && locked(h, current)) ||
    (!h.ls?.active &&
      (type === 'insertFromComposition' ||
        (!type && terminal && ev.data === terminal)))
  ) {
    prevent(ev);
    return;
  }
  if (type === 'historyUndo' || type === 'historyRedo') {
    prevent(ev);
    runHistory(h, type === 'historyRedo');
    return;
  }
  if (!h.ls?.active) {
    const active = focused(h);
    const nonVoid =
      current?.kind === 'text' && !hasAnc(h, current.focus, false);
    if (
      !h.v.isVirtualized &&
      h.e.isConnected &&
      (h.an || active) &&
      nonVoid &&
      !domSel(h)?.rangeCount
    ) {
      return;
    }
    if (
      active &&
      !EDITOR_INTERNALS.get(h.u)?.getStoredMarks?.() &&
      !feats(h).requireModelInput?.(h.u) &&
      (!current || nonVoid)
    ) {
      importSel(h);
    }
  }
  const sel = activeSel(h);
  if (
    voidCaret(h, sel) &&
    (isComp || /^insert(?!Paragraph$|LineBreak$)/.test(type))
  ) {
    prevent(ev);
    if (isComp) noteRejected(h, ev);
    return;
  }
  if (type === 'insertCompositionText' || type === 'deleteCompositionText') {
    if (!h.ls?.active) setLease(h, true, sel?.focus ?? null);
    h.cb = type.startsWith('d') ? '' : (ev.data ?? '');
    return;
  }
  if (h.ls?.active) {
    if (
      (type === 'insertFromComposition' || type === 'insertText') &&
      ev.data != null
    ) {
      h.cb = ev.data;
      h.cd = ev.data;
    }
    return;
  }
  if (!sel || (current && current.kind !== 'text')) {
    if (
      (feats(h).applyModelEdit || current?.kind === 'node') &&
      /^(?:delete|insert)/.test(type)
    ) {
      handleSpecialEdit(h, ev, current, null, type, ev.data ?? '');
    }
    return;
  }
  if (type === 'insertText' && !ev.cancelable) {
    h.ni = sel;
    return;
  }
  const collapsed = isCol(sel);
  if (type.startsWith('delete')) {
    const tp =
      collapsed && !h.un && /^delete(?:Content|Word)|Line/.test(type)
        ? targetPoints(h, ev)
        : null;
    const r =
      tp &&
      comparePoints(tp[0], tp[1]) &&
      !(
        tp[0].path.length !== tp[1].path.length &&
        type.startsWith('deleteContent')
      ) &&
      isSameBlockOrAndroid(h, sel, tp, true)
        ? rng(h, tp[0], tp[1])
        : null;
    const target =
      r && !locked(h, r) ? deletionTarget(r, type, (p) => at(h, p)) : null;
    prevent(ev);
    if (target) {
      if (ev.cancelable) runRemove(h, target, type);
      else h.nd = () => runRemove(h, target, type);
    } else if (
      h.un &&
      (type === 'deleteContentBackward' || type === 'deleteWordBackward')
    ) {
      clearKey(h);
      h.pd = () => {
        clearKey(h);
        if (!(h.z & 1) && !h.ro && selOf(h) === sel) runRemove(h, sel, type);
      };
      h.tm = setTimeout(h.pd, 80);
    } else runRemove(h, sel, type);
  } else if (type.startsWith('insert')) {
    if (type === 'insertParagraph' || type === 'insertLineBreak') {
      runInsertBreak(h, sel, type === 'insertLineBreak', ev);
      return;
    }
    prevent(ev);
    if (type === 'insertTranspose' && collapsed) {
      const { offset, path } = sel.focus;
      const leaf = at(h, path);
      if (!isTextNode(leaf) || offset < 1 || leaf.text.length < 2) return;
      const step = (o: number, f: boolean) => codePointStep(leaf.text, o, f);
      const end = Math.min(offset + step(offset, true), leaf.text.length);
      const mid = end - step(end, false);
      const start = mid - step(mid, false);
      runEdit(
        h,
        rng(h, { offset: start, path }, { offset: end, path }),
        leaf.text.slice(mid, end) + leaf.text.slice(start, mid),
        'input:insertTranspose'
      );
      return;
    }
    const rep = type === 'insertReplacementText';
    const data = rep
      ? (ev.data ?? ev.dataTransfer?.getData('text/plain') ?? '')
      : ev.data;
    if (!rep && !data) return;
    const tp = targetPoints(h, ev);
    const replace =
      tp &&
      (rep ||
        (isSameBlockOrAndroid(h, sel, tp) &&
          collapsed &&
          (comparePoints(tp[0], tp[1]) ||
            (pathEquals(tp[0].path, sel.focus.path) && !ev.isTrusted))))
        ? rng(h, tp[0], tp[1])
        : sel;
    if (rep) {
      if (!runEdit(h, replace, data as string, 'dom:autocorrect')) {
        repair(h, replace.focus.path[0] ?? 0);
      }
    } else runInsert(h, replace, data as string);
  }
};

const onInput: EvFn = (h, ev) => {
  if (foreignEv(h, ev)) return;
  const w = h.wn;
  if (w) {
    h.wn = null;
    const { offset: off, path } = w.sel.focus;
    const bi = path[0];
    const dom = domSel(h);
    const nextOff = off + w.data.length;
    const sameDom = () => w.tn.isConnected && w.tn.data === w.exp;
    const matched =
      sameDom() &&
      bel(h, bi)?.contains(w.tn) &&
      dom?.isCollapsed &&
      dom.anchorNode === w.tn &&
      dom.anchorOffset === nextOff;
    if (matched) {
      h.cm = true;
      let ok = false;
      try {
        ok = Boolean(runInsert(h, w.sel, w.data, 'input:insertText', true));
      } finally {
        h.cm = false;
      }
      const curLeaf = at(h, path);
      const curSel = selOf(h);
      if (ok && isTextNode(curLeaf) && curLeaf.text === w.exp && sameDom()) {
        if (
          curSel &&
          isCol(curSel) &&
          pathEquals(curSel.focus.path, path) &&
          curSel.focus.offset === nextOff
        ) {
          h.ss = curSel;
          h.an = w.tn;
          pinEdge(h, curSel);
          getObs(h).readSelection({
            anchor: [w.tn, nextOff],
            focus: [w.tn, nextOff],
          });
          if (h.z & 4) scrollVv(h);
        } else syncSel(h, true);
        return;
      }
      if (ok && !sameDom()) return;
    }
    repair(h, bi);
    if (!matched) {
      const fb = (ev as InputEvent).data || w.data;
      if (fb) runInsert(h, w.sel, fb);
    }
    syncSel(h, true);
    return;
  }
  if (h.cj) {
    noteRejected(h);
    const cur = h.cv ? selOf(h) : null;
    if (cur && voidCaret(h, cur)) {
      h.cj.forEach((i) => repair(h, i));
      const p = toDom(h, cur.anchor);
      if (p) writeDomSel(h, p[0], p[1], p[0], p[1], { force: true });
    }
    return;
  }
  if (h.ls?.active) {
    if (uSel(h)?.kind === 'node') return;
    const dom = domSel(h);
    const tn = dom?.anchorNode;
    if (isTextDOM(tn) && dom?.isCollapsed && h.cb && inEditable(h, tn)) {
      const val = tn.nodeValue ?? '';
      const sb = getDeco()?.slice(tn);
      const i =
        Math.max(0, (h.ls.startPoint?.offset ?? 0) - (sb?.[0] ?? 0)) +
        Number(val.startsWith('\uFEFF'));
      const end = i + h.cb.length;
      if (dom.anchorOffset !== end && val.startsWith(h.cb, i)) {
        writeDOMSelectionPoints(dom, tn, end, tn, end, {
          collapseWhenEqual: true,
        });
      }
    }
    return;
  }
  if (h.nd) {
    const fn = h.nd;
    h.nd = undefined;
    fn();
    return;
  }
  const pending = h.ni;
  h.ni = null;
  const { data, inputType, isComposing, isTrusted } = ev as InputEvent;
  if (pending) {
    h.cm = true;
    try {
      if (
        !data ||
        !runInsert(h, pending, data) ||
        feats(h).requireModelInput?.(h.u)
      ) {
        repair(h, pending.focus.path[0]);
      }
    } finally {
      h.cm = false;
    }
    return;
  }
  const sel = selOf(h);
  if (sel && voidCaret(h, sel)) {
    if (isComposing) noteRejected(h, ev as InputEvent);
    else {
      repair(h, sel.focus.path[0]);
      syncSel(h, true);
    }
    return;
  }
  const det = (el: HTMLElement | null | false) =>
    Boolean(el && !h.e.contains(el));
  if (
    blockCount(h.u, h.r) > 0 &&
    (det(sel && bel(h, sel.focus.path[0])) ||
      det(bel(h, 0)) ||
      (h.v.getMountedCount() > 0 && !h.e.childElementCount))
  ) {
    h.v.mountAll(
      childrenGet(h.u, h.r),
      (n) => nodeKey(h.u, n, h.r) ?? (0 as unknown as NodeKey),
      chunksGet(h.u, h.r)
    );
    if (!h.ro && sel && !isComposing) {
      if (inputType.startsWith('delete')) runRemove(h, sel, inputType);
      else if (inputType === 'insertText' && data) {
        runEdit(h, sel, data, 'input:insertText');
      }
    }
    syncSel(h, true);
    return;
  }
  if (!sel || isComposing || inputType !== 'insertText' || !data) return;
  const dom = domSel(h);
  const leaf = at(h, sel.focus.path);
  const li = (dom?.focusOffset ?? 0) - data.length;
  const sb = getDeco()?.slice(dom?.focusNode);
  const raw = isTextNode(leaf) ? leaf.text.slice(sb?.[0] ?? 0, sb?.[1]) : null;
  if (
    isTrusted ||
    (raw !== null &&
      li >= 0 &&
      dom?.focusNode?.nodeValue === raw.slice(0, li) + data + raw.slice(li))
  ) {
    const ok = runEdit(
      h,
      isTrusted ? sel : rng(h, { ...sel.focus, offset: (sb?.[0] ?? 0) + li }),
      data,
      'input:insertText'
    );
    if (!ok || !isTrusted) {
      repair(h, sel.focus.path[0]);
      syncSel(h);
    }
  }
};

const onKeyDown: EvFn = (h, raw) => {
  const ev = raw as KeyboardEvent;
  const { altKey, ctrlKey, isTrusted, key, metaKey, shiftKey } = ev;
  const keyLower = key?.toLowerCase() ?? '';
  h.wn = null;
  const plain = !altKey && !metaKey && !ctrlKey;
  const charKey = isString(key) && key.length === 1;
  const composingKey = isComposingKeyEvent(ev);
  const foreign = isForeign(h, evTarget(ev));
  const apple = usesAppleDOMHotkeys(ev);
  h.pp =
    !foreign &&
    shiftKey &&
    metaKey === apple &&
    ctrlKey === !apple &&
    !isAltGraphEvent(ev) &&
    (keyLower === 'v' || ev.code?.toLowerCase() === 'keyv');
  const isNavKey = /^(Arrow|Home|End)/.test(key);
  if (!foreign) {
    if (!composingKey) {
      if (h.ls?.active && isTrusted) endComp(h, [h.ls.blockIndex]);
      finishRejected(h);
      if (canImport(h) && getObs(h).readSelection()) importSel(h, true);
    }
    if (
      h.z & 16 &&
      key === 'Enter' &&
      plain &&
      !shiftKey &&
      Date.now() - (h.ce ?? 0) < 100
    ) {
      h.ce = 0;
      prevent(ev);
      return;
    }
    if (!h.ls?.active && !dp(ev)) h.p?.claim();
    if (
      runEditableKeyDownHandler(h.e, ev, h.u, h.ro, Boolean(h.ls?.active)) ||
      (h.z & 8 && shiftKey && plain && charKey)
    ) {
      return;
    }
    if (isNavKey) {
      h.pn = null;
      h.p?.openKeyGesture();
    }
    if (h.z & 4 && key === 'Control') h.cu = true;
    h.un = Boolean(h.z & 4 && (ctrlKey || h.cu) && key === 'Unidentified');
  }
  const redo = historyKey(ev);
  if (
    !h.ro &&
    redo !== undefined &&
    (!foreign || (!dp(ev) && !h.ls?.active)) &&
    (h.z & 4 || runHistory(h, redo))
  ) {
    prevent(ev);
    return;
  }
  if (foreign) return;
  const lineKey =
    ctrlKey &&
    !metaKey &&
    !altKey &&
    !(h.z & 4) &&
    (keyLower === 'a' || keyLower === 'e') &&
    apple;
  const setRoot = isSetRoot(h);
  if (!lineKey && (ctrlKey || metaKey) && !altKey && keyLower === 'a') {
    const blocks = childrenGet(h.u, h.r);
    const idx = setRoot ? activeSel(h)?.focus.path[0] : undefined;
    const last = idx === undefined ? blocks.at(-1) : blocks[idx];
    if (!last) return;
    prevent(ev);
    commitSel(
      h,
      rng(
        h,
        idx === undefined ? firstLeaf(blocks) : firstLeaf(last.children, [idx]),
        findLastLeafPoint(last, [idx ?? blocks.length - 1])
      ),
      true,
      'input:selectAll'
    );
    return;
  }
  const cur = uSel(h);
  const horiz = key === 'ArrowRight' || key === 'ArrowLeft';
  const sel =
    isTrusted && cur?.kind === 'text' && horiz && !projectedSel(h)
      ? (readSelection(h) ?? selOf(h))
      : activeSel(h);
  const back = key === 'Backspace';
  const del = key === 'Delete';
  const delType = del ? 'deleteContentForward' : 'deleteContentBackward';
  const voidFocus = !!(sel && hasAnc(h, sel.focus, false));
  const collapsed = !!(sel && isCol(sel));
  if (back || del) {
    if (h.ro || (sel && locked(h, sel))) {
      prevent(ev);
      return;
    }
    if (cur?.kind === 'node' || (collapsed && voidFocus)) {
      handleSpecialEdit(h, ev, cur, sel, delType, '', true);
      return;
    }
  }
  if (
    !h.ro &&
    cur?.kind === 'node' &&
    !setRoot &&
    plain &&
    !composingKey &&
    charKey
  ) {
    if (!inNodeIme(h)) {
      handleSpecialEdit(h, ev, cur, sel, 'insertText', key, true);
    }
    return;
  }
  const f = feats(h);
  const objArrow = () =>
    f.objectArrow?.(getCtx(h), ev, cur, sel, (p) => bp(h, p));
  if (!sel) {
    objArrow();
    return;
  }
  if (!h.ro && !metaKey && !altKey) {
    if (
      key === 'Enter' &&
      !ctrlKey &&
      sel.focus.path.length === 2 &&
      voidFocus
    ) {
      prevent(ev);
      txSync(
        h,
        (tx) => insertParaAt(h, tx, [sel.focus.path[0] + 1]),
        'input:insertParagraph',
        true
      );
      return;
    }
    if (ctrlKey && key === 'o') {
      prevent(ev);
      h.u.tx(
        (tx) => {
          runEdit(h, sel, '\n', 'input:insertParagraph');
          tx.setSelection(sel);
        },
        { origin: 'input:insertParagraph' }
      );
      return;
    }
  }
  if (f.table?.handleTableKeyDown(getCtx(h), ev) || objArrow()) return;
  const navCommit = (pt: Point) =>
    commitSel(
      h,
      rng(h, shiftKey ? sel.anchor : pt, pt),
      true,
      'input:navigation'
    );
  const navDir = plain && horiz ? key : null;
  if (navDir !== h.nv) {
    h.nv = navDir;
    h.n1 = null;
    h.n2 = null;
  }
  if (isNavKey && !setRoot && (shiftKey || collapsed)) {
    if (
      !h.ls?.active &&
      !ev.isComposing &&
      focused(h) &&
      !domSel(h)?.rangeCount &&
      !projectedSel(h)
    ) {
      syncSel(h, true);
    }
    let next = navigationPoint(
      h.u,
      ev,
      sel.focus,
      (p, fwd) => adj(h, p, fwd),
      h.r,
      h.v.navigateVertical,
      (x, y) => posAtCoords(h.e, (i) => blk(h, i), x, y),
      h.v.getBlockElement,
      (p) => toDom(h, p)
    );
    if (next && navDir) {
      next = resolveBounceFreeMotion(sel.focus, next, h.n2 ?? null, () =>
        adj(h, sel.focus, navDir === 'ArrowRight')
      );
      h.n2 = h.n1;
      h.n1 = sel.focus;
    }
    if (next) {
      prevent(ev);
      const win = h.d.defaultView;
      if (
        shiftKey &&
        collapsed &&
        win &&
        !h.e.dispatchEvent(
          new win.Event('selectstart', { bubbles: true, cancelable: true })
        )
      ) {
        return;
      }
      navCommit(next);
      return;
    }
  } else if (!setRoot && plain && (key === 'ArrowDown' || key === 'ArrowUp')) {
    const [s0, s1] = orderedSelectionPoints(sel);
    const down = key === 'ArrowDown';
    (
      h.e as HTMLElement & { readonly __edWidgetHooks?: WidgetHoleHooks }
    ).__edWidgetHooks?.syncStaticWidgetNav?.(
      h.e,
      h.v.getBlockElement,
      (down ? s1 : s0).path[0],
      down ? 1 : -1
    );
  }
  if (metaKey && !h.ro && (del || back)) {
    prevent(ev);
    const dom = domSel(h);
    if (dom && collapsed) {
      modifyDOMSelection(
        dom,
        'extend',
        del ? 'forward' : 'backward',
        'lineboundary'
      );
    }
    runRemove(
      h,
      readSelection(h) ?? sel,
      del ? 'deleteSoftLineForward' : 'deleteSoftLineBackward'
    );
    return;
  }
  if (lineKey || key === 'Home' || key === 'End') {
    h.pn = null;
    prevent(ev);
    const edge = lineEdge(
      h.u,
      domSel(h),
      sel.focus,
      bel(h, sel.focus.path[0]),
      key === 'End' || keyLower === 'e',
      (p, fwd) => adj(h, p, fwd),
      (p) => bp(h, p),
      h.r
    );
    if (edge) navCommit(edge);
    else importSel(h);
    return;
  }
  if (!h.ro && plain) {
    const desktop = !(h.z & 8) && !h.ls?.active && !composingKey;
    if (
      key === 'Enter' &&
      (desktop ? shiftKey || !voidFocus : !isTrusted && !voidFocus)
    ) {
      runInsertBreak(h, sel, shiftKey, ev);
    } else if (back || del) {
      let struct = false;
      if (desktop && !shiftKey) {
        if (!collapsed) struct = true;
        else {
          const p = sel.focus;
          const leaf = at(h, p.path);
          if (!isTextNode(leaf)) struct = true;
          else if (p.offset === (del ? leaf.text.length : 0)) {
            const other = adj(h, p, del);
            struct =
              !other ||
              !pathEquals(bp(h, other.path), bp(h, p.path)) ||
              voidFocus ||
              hasAnc(h, other, false) ||
              inlineAt(h, p) ||
              inlineAt(h, other);
          }
        }
      }
      if (struct || (!isTrusted && !voidFocus)) {
        prevent(ev);
        runRemove(h, sel, delType);
      }
    }
  }
};
const onKeyUp: EvFn = (h, ev) => {
  const ke = ev as KeyboardEvent;
  const k = uSel(h)?.kind;
  const isArrow = isString(ke.key) && ke.key.startsWith('Arrow');
  if (k === 'grid' || (k === 'node' && isArrow)) syncSel(h);
  else if (ke.shiftKey && isArrow) importSel(h);
  const redo =
    h.z & 4 && !h.ls?.active && !h.ro
      ? historyKey(ke, Boolean(h.cu || h.pd))
      : undefined;
  if (ke.key === 'Control') h.cu = false;
  if (redo !== undefined) {
    clearKey(h);
    runHistory(h, redo);
  } else if (h.pd && ke.key === 'Backspace') h.pd();
};

const getCtx = (h: InputHost): TransferMount & Record<string, unknown> =>
  (h.cx ??= {
    commitCollapsedSelection: (tx: Transaction, pt: Point) => setPt(h, tx, pt),
    compLease: {
      get active() {
        return Boolean(h.ls?.active);
      },
    },
    deleteSelectionInTx: (
      tx: Transaction,
      sel: TextSelection,
      mode: 'delete' | 'replace' = 'delete'
    ) => eraseRange(h, tx, sel, mode),
    edit: (s: TextSelection, t: string, o: string, p?: boolean) =>
      runEdit(h, s, t, o, p),
    editable: h.e,
    editor: h.u,
    findEnclosingBlockEl,
    foreignSurfaces: h.s,
    getActiveSelection: () => activeSel(h),
    getSelectionClaims: () => h.p?.claims ?? null,
    getSelectionForEditable,
    get getUploadSubmitFn() {
      return feats(h).getUploadSubmitFn;
    },
    inEditable: (n: Node) => inEditable(h, n),
    isCollapsedSelection: isCol,
    isDestroyed: () => Boolean(h.z & 1),
    isForeign: (t: EventTarget | null) => isForeign(h, t),
    isInsideNestedEditorRoot,
    isReadOnly: () => h.ro,
    isSchemaInline: (t: string) => sc(h).isInline(t),
    onSelectionChange: (ev?: Event) => importSel(h, ev),
    options: h.o,
    range: (a: Point, b?: Point) => rng(h, a, b),
    readDOMSelectionRange,
    readNode: (p: Path) => at(h, p),
    root: h.r,
    runInputRules: (pt, tr, tx) => applyInputRules(h, pt, tr, tx),
    setCachedDomSel: (n: Node | null) => {
      h.an = n;
    },
    slotView: h.v,
    syncSelectionToDOM: h.syncSelectionToDOM,
    takePlainPasteShortcut: () => {
      const a = Boolean(h.pp);
      h.pp = false;
      return a;
    },
    toDOMPoint,
  });

const clearPtrOp = (h: InputHost) => {
  h.da = null;
  h.tc = null;
  h.mo?.();
  h.mo = undefined;
};
const evIdx = (h: InputHost, ev: Event) => {
  const t = evTarget(ev);
  return isNode(t) ? findEnclosingBlockEl(h.e, t)?.__edBlockIdx : undefined;
};
const hitCoords = (h: InputHost, e: MouseEvent) =>
  posAtCoords(h.e, (i) => blk(h, i), e.clientX, e.clientY);

const onWinPtr = (h: InputHost, ev: Event, hit: boolean) => {
  const t = evTarget(ev);
  const inside = hit && isNode(t) && inEditable(h, t);
  const touch = (ev as PointerEvent).pointerType === 'touch';
  if (ev.type === 'pointerdown') {
    if (inside) {
      h.pn = null;
      h.wn = null;
      finishRejected(h, false, false);
    }
    h.pf = inside ? (touch ? 2 : 1) : 0;
    return;
  }
  if (h.da) clearPtrOp(h);
  const activeHit = ev.type !== 'pointercancel' && inside;
  h.pf = activeHit && touch && h.pf === 2 ? 1 : 0;
  if (
    activeHit &&
    ev.isTrusted &&
    !dp(ev) &&
    !projectedSel(h) &&
    !feats(h).mountPointer &&
    uSel(h)?.kind !== 'node'
  ) {
    importSel(h);
    const s = selOf(h);
    if (
      s &&
      voidCaret(h, s) &&
      inlineAt(h, s.focus) &&
      !elOf(t)?.closest?.('[data-editor-void]')
    ) {
      const after = adj(h, s.focus, true);
      if (after?.path[0] === s.focus.path[0]) commitSel(h, rng(h, after), true);
    }
  }
};
const onDocMouseUp = (h: InputHost, ev: Event) => {
  const pt = h.tc;
  if (pt) clearPtrOp(h);
  const me = ev as MouseEvent;
  const dom = domSel(h);
  if (
    !pt ||
    dp(ev) ||
    h.ls?.active ||
    me.button ||
    me.detail < 3 ||
    (!h.ro && !focused(h)) ||
    (dom && !dom.isCollapsed)
  ) {
    return;
  }
  const leaf = at(h, pt.path);
  let sel: TextSelection | null = null;
  if (isTextNode(leaf) && leaf.text.includes('\n')) {
    const [s, e] = lineBounds(
      leaf.text,
      clampOffset(pt.offset, leaf.text.length)
    );
    sel = rng(h, { offset: s, path: pt.path }, { offset: e, path: pt.path });
  } else {
    const p = bp(h, pt.path);
    const block = at(h, p);
    const schema = sc(h);
    if (isElementNode(block) && !schema.isVoid(block)) {
      const nbp = nextSiblingPath(p);
      const nb = at(h, nbp);
      const ns =
        isElementNode(nb) &&
        !schema.isVoid(nb) &&
        !schema.element(nb.type)?.isolating
          ? firstLeaf(nb.children, nbp)
          : null;
      sel = rng(
        h,
        firstLeaf(block.children, p),
        ns && pathEquals(bp(h, ns.path), nbp) ? ns : findLastLeafPoint(block, p)
      );
    }
  }
  if (sel && !isCol(sel)) commitSel(h, sel, true);
};
const onDocPtrMove = (h: InputHost, ev: Event) => {
  if (!h.da) return;
  const pe = ev as PointerEvent;
  if (projectedSel(h) || !(pe.buttons & 1)) {
    clearPtrOp(h);
    return;
  }
  const t = evTarget(ev);
  if (
    (isNode(t) && !inEditable(h, t)) ||
    Math.max(
      Math.abs(pe.clientX - (h.dx ?? 0)),
      Math.abs(pe.clientY - (h.dy ?? 0))
    ) < 3
  ) {
    return;
  }
  const f = hitCoords(h, pe);
  if (f) commitSel(h, rng(h, h.da, f), true);
};
const onFocus: EvFn = (h) => {
  getObs(h).noteFocus();
  const pressed = ptrPressed(h);
  h.pf = 0;
  if (pressed) return;
  const shown = readSelection(h);
  if (shown && !isCol(shown)) importSel(h);
  else syncSel(h, true, h.p?.parkedText() ?? null);
};
const onBlur: EvFn = (h) => {
  h.wn = null;
  h.pf = 0;
  clearPtrOp(h);
  restoreUnlockedInlineVoids(h.e);
  finishRejected(h, false, false);
  if (!h.ls?.active) clearNodeIme(h);
};
const onClick: EvFn = (h, ev) => {
  h.pf = 0;
  const target = evTarget(ev);
  if (isForeign(h, target)) return;
  if (!dp(ev)) {
    if (ev.isTrusted) {
      if (feats(h).requireModelInput?.(h.u)) importSel(h);
      if (
        !h.ro &&
        !h.ls?.active &&
        focused(h) &&
        !domSel(h)?.rangeCount &&
        !uSel(h)
      ) {
        const pt =
          hitCoords(h, ev as MouseEvent) ?? firstBlockLeaf(blk(h, 0), [0]);
        if (pt) commitSel(h, rng(h, pt), true);
      }
    }
    if (
      isNodeSel(uSel(h)) &&
      !elOf(target)?.closest?.(
        'button,[contenteditable="false"],[data-editor-void]'
      )
    ) {
      const next = readSelection(h);
      if (next && !hasAnc(h, next.focus, false)) commitSel(h, next);
    }
  }
  if (!h.o.onSemanticClick) return;
  for (let el = elOf(target); el && el !== h.e; el = el.parentElement) {
    for (const attrName of SEMANTIC_ATTRS) {
      const attrValue = getAttr(el, attrName);
      if (attrValue != null) {
        h.o.onSemanticClick({
          attrName,
          attrValue,
          element: el,
          event: ev as MouseEvent,
        });
        return;
      }
    }
  }
};
const onMouseDown: EvFn = (h, ev) => {
  if (h.tc) clearPtrOp(h);
  finishRejected(h, false, false);
  if (dp(ev) || h.ls?.active) return;
  const f = feats(h);
  if (!f.mountPointer) h.p?.onMouseDown();
  f.handleCodeBlockPointerDown?.(getCtx(h), ev, ev as MouseEvent);
  const me = ev as MouseEvent;
  const tEl = elOf(evTarget(ev));
  if (
    !dp(ev) &&
    !me.button &&
    me.detail >= 3 &&
    !(me.shiftKey || me.ctrlKey || me.metaKey || me.altKey) &&
    tEl?.isContentEditable &&
    inEditable(h, tEl)
  ) {
    const pt = hitCoords(h, me);
    if (pt) {
      clearPtrOp(h);
      h.tc = pt;
      h.mo = h.w.on('mouseup', (e) => onDocMouseUp(h, e));
    }
  }
};
const onPointerDown: EvFn = (h, ev) => {
  const target = evTarget(ev);
  const pe = ev as PointerEvent;
  if (
    dp(ev) ||
    pe.button ||
    isForeign(h, target) ||
    feats(h).mountPointer ||
    isSetRoot(h)
  ) {
    return;
  }
  h.p?.onPointerDown();
  const i = evIdx(h, ev);
  const tEl = elOf(target);
  if (i != null && !tEl?.closest?.('[data-widget-content]')) {
    const node = blk(h, i);
    if (isElementNode(node)) {
      if (isObjectBlock(h.u, node)) {
        commitSel(h, objSel(h, [i]));
        return;
      }
      if (sc(h).isVoid(node)) {
        if (!h.ro) {
          prevent(ev);
          h.e.focus({ preventScroll: true });
        }
        commitSel(
          h,
          rng(h, firstLeaf(node.children, [i])),
          h.ro ? undefined : true
        );
        return;
      }
    }
  }
  const chrome = tEl?.closest(
    'button,[data-editor-drag-handle],[draggable="true"]'
  );
  let anchor: Point | null = null;
  if (
    !(
      (tEl &&
        (!tEl.isContentEditable ||
          (chrome && chrome !== h.e && h.e.contains(chrome)))) ||
      pe.shiftKey ||
      pe.detail > 1 ||
      pe.pointerType === 'touch' ||
      projectedSel(h) ||
      h.e.querySelector(SET_OR_NESTED_SEL)
    )
  ) {
    const pt = hitCoords(h, pe);
    const sel = selOf(h);
    const [s0, s1] = sel && !isCol(sel) ? orderedSelectionPoints(sel) : [];
    if (
      pt &&
      !hasAnc(h, pt, false) &&
      !(s0 && s1 && comparePoints(pt, s0) >= 0 && comparePoints(pt, s1) <= 0)
    ) {
      anchor = pt;
    }
  }
  h.da = anchor;
  h.dx = pe.clientX;
  h.dy = pe.clientY;
  if (anchor) {
    h.mo?.();
    h.mo = h.w.on('pointermove', (e) => onDocPtrMove(h, e));
  }
};
const onDragStart: EvFn = (h, ev) => {
  if (h.da && !dp(ev)) prevent(ev);
  else if (h.o.dragRuntime || facet(h.u, slotFacet).has('dragRuntime')) {
    h.o.dragSession?.handleDragStart(ev as DragEvent);
  } else if (!h.ro) h.dr = evIdx(h, ev);
};
const onDragOver: EvFn = (h, ev) => {
  if (
    h.dr !== undefined ||
    (!h.ro &&
      !foreignEv(h, ev) &&
      (ev as DragEvent).dataTransfer?.types.includes('Files') &&
      feats(h).getUploadSubmitFn?.(h.u))
  ) {
    prevent(ev);
  }
};
const onDrop: EvFn = (h, ev) => {
  const from = h.dr;
  h.dr = undefined;
  if (h.ro || dp(ev) || foreignEv(h, ev)) return;
  const drag = ev as DragEvent;
  if (
    drag.dataTransfer?.files?.length &&
    feats(h).handleDroppedFilesUpload?.(
      getCtx(h),
      ev,
      drag,
      drag,
      drag.dataTransfer.files
    )
  ) {
    return;
  }
  const to = evIdx(h, ev);
  if (from !== undefined && to !== undefined && from !== to) {
    prevent(ev);
    h.u.tx((tx) => tx.moveNode([from], [from < to ? to - 1 : to], h.r), {
      origin: 'input:drop',
    });
  }
};
const onPaste: EvFn = (h, ev) => {
  if (dp(ev) || foreignEv(h, ev)) return;
  const data = (ev as ClipboardEvent).clipboardData;
  if (!data) return;
  if (h.pp) {
    h.pp = false;
    markPlainTextPaste(data);
  }
  prevent(ev);
  if (h.ro) return;
  const rawSel = activeSel(h);
  const sel = expandAtomic(h, rawSel);
  const f = feats(h);
  if (f.writeClipboardSelection && sel && sel !== rawSel) {
    commitSel(h, sel, undefined, 'input:atomic-expand');
  }
  const upload =
    !isPlainTextPaste(data) && data.files?.length && f.getUploadSubmitFn?.(h.u);
  const inserted = !!(upload
    ? upload(data.files, { replaceEmpty: true })
    : runCommand(h, 'insertData', data, 'clipboard:paste', (dt: any) => {
        const txt = dt?.getData
          ? String(dt.getData('text/plain') ?? '')
          : isString(dt?.text)
            ? dt.text
            : '';
        if (!txt) return false;
        if (!sel && !blockCount(h.u, h.r)) {
          return h.u.tx(
            (tx) => {
              tx.tags.add('paste');
              insertParaAt(h, tx, [0], txt);
            },
            { merge: false, origin: 'clipboard:paste' }
          );
        }
        if (
          sel &&
          !isPlainTextPaste(dt) &&
          applyInputRules(h, sel.focus, 'paste', txt)
        ) {
          return true;
        }
        return (
          sel &&
          runEdit(
            h,
            sel,
            txt,
            'clipboard:paste',
            !isCol(sel) && !dt?.types && !!dt?.getData?.('text/html')
          )
        );
      }));
  h.o.onPasteResult?.({ diagnostics: [], inserted });
  syncSel(h);
};
const onCopyCut: EvFn = (h, ev) => {
  const data = (ev as ClipboardEvent).clipboardData;
  const current = uSel(h);
  const rawSel = activeSel(h);
  const nodeSel =
    current?.kind === 'node' && current.paths.length ? current : null;
  if (
    !data ||
    dp(ev) ||
    foreignEv(h, ev) ||
    (!nodeSel && (!rawSel || isCol(rawSel)))
  ) {
    return;
  }
  prevent(ev);
  const kept = nodeSel
    ? nodeSel.paths.filter(
        (p) => !(p.length === 1 && isExcludedCopyBlock(h.u, h.r, p[0]))
      )
    : null;
  if (kept && !kept.length) return;
  const sel = nodeSel ? rawSel : expandAtomic(h, rawSel);
  const writeCb = feats(h).writeClipboardSelection;
  if (writeCb) {
    const filtered =
      nodeSel && kept && kept.length !== nodeSel.paths.length
        ? { ...nodeSel, paths: kept }
        : null;
    const nextSel = filtered ?? (sel && sel !== rawSel ? sel : null);
    if (nextSel) commitSel(h, nextSel, undefined, 'input:clipboard-scope');
    writeCb(h.u, data);
    if (filtered && nodeSel && ev.type !== 'cut') {
      commitSel(h, nodeSel, undefined, 'input:clipboard-scope');
    }
  } else {
    let text = '';
    if (kept) text = kept.map((p) => collectNodeText(at(h, p))).join('\n');
    else if (sel) {
      const [a, b] = orderedSelectionPoints(sel);
      for (
        let cur: Point | null = a, prev = a.path[0];
        cur;
        cur = adj(h, cur, true)
      ) {
        if (cur.path[0] > prev) {
          text += '\n'.repeat(cur.path[0] - prev);
          prev = cur.path[0];
        }
        const leaf = at(h, cur.path);
        const end = pathEquals(cur.path, b.path);
        if (isTextNode(leaf)) {
          text += leaf.text.slice(
            cur === a ? a.offset : 0,
            end ? b.offset : undefined
          );
        }
        if (end) break;
      }
    }
    data.setData('text/plain', text);
  }
  if (ev.type === 'cut' && !h.ro) {
    if (kept) {
      txSync(h, (tx) => removeNodeSelInTx(h, tx, kept), 'clipboard:cut');
    } else if (sel) runEdit(h, sel, '', 'clipboard:cut');
  }
};

const WAKE_MAP: Record<string, EvFn> = {
  beforeinput: onBeforeInput,
  click: onClick,
  compositionend: finishComp,
  compositionstart: startComp,
  copy: onCopyCut,
  cut: onCopyCut,
  dragover: onDragOver,
  dragstart: onDragStart,
  drop: onDrop,
  focus: onFocus,
  input: onInput,
  keydown: onKeyDown,
  mousedown: onMouseDown,
  paste: onPaste,
  pointerdown: onPointerDown,
};
const ACTIVE_MAP: Record<string, EvFn> = {
  blur: onBlur,
  compositionupdate: (h, ev) => {
    if (h.cj) noteRejected(h);
    else h.cb = (ev as CompositionEvent).data;
  },
  dragend: (h) => {
    h.dr = undefined;
  },
  keyup: onKeyUp,
};

const stageListeners = (h: InputHost): Listener[] => {
  const run: EventListener = (ev) => {
    h.dispatch(ev);
  };
  return [...Object.keys(WAKE_MAP), ...Object.keys(ACTIVE_MAP)].map(
    (ev): Listener => [h.e, ev, run]
  );
};
const syncStages = (h: InputHost): void => {
  const s1 = h.o.stages;
  const has = Boolean(s1?.length || feats(h).stages.length);
  if (has) {
    if (!h.sb) {
      if (h.z & 64) {
        toggleMap(h.e, h, WAKE_MAP, false);
        if (h.z & 2) toggleMap(h.e, h, ACTIVE_MAP, false);
        h.z &= ~64;
      }
      h.sb = bindEditorStages(h.u, h.e, () => stageListeners(h), h.s, s1 ?? []);
    } else {
      h.sb.update(s1 ?? []);
    }
    return;
  }
  if (h.sb) {
    h.sb.destroy();
    h.sb = undefined;
  }
  if (!(h.z & 64) && !(h.z & 1)) {
    toggleMap(h.e, h, WAKE_MAP, true);
    if (h.z & 2) toggleMap(h.e, h, ACTIVE_MAP, true);
    h.z |= 64;
  }
};
const unmountTransfer = (h: InputHost) => {
  if (h.to) {
    for (const off of h.to) off();
    h.to = undefined;
  }
  h.te = undefined;
  h.tr?.destroy();
  h.tr = undefined;
};
const wakeFor = (h: InputHost, ev: Event) => {
  if (!(h.z & 2)) {
    const isDown = ev.type === 'pointerdown';
    if (h.wake(isDown) && isDown) onWinPtr(h, ev, true);
  }
};
const runCap = (h: InputHost, ev: Event) => {
  if (h.z & 1) return;
  wakeFor(h, ev);
  const fns = h.te?.get(`+${ev.type}`);
  if (fns) for (const fn of fns) fn(ev);
};
const mountTransfer = (h: InputHost) => {
  unmountTransfer(h);
  const cb = feats(h).mountClipboard;
  if (!cb) return;
  const tr = cb(getCtx(h));
  h.tr = tr;
  const offs: Array<() => void> = [];
  for (const [target, event, fn, cap] of tr.listeners) {
    if (target === h.e) {
      getOrInit((h.te ??= new Map()), cap ? `+${event}` : event, () => []).push(
        fn
      );
      if (cap) {
        if (event !== 'pointerdown') {
          if (!h.cap) h.cap = { handleEvent: (ev) => runCap(h, ev) };
          const capL = h.cap;
          listen(h.e, event, capL, true, true);
          offs.push(() => listen(h.e, event, capL, false, true));
        }
      } else if (!(event in WAKE_MAP) && !(event in ACTIVE_MAP)) {
        listen(h.e, event, h, true);
        offs.push(() => listen(h.e, event, h, false));
      }
    } else if (target === h.d && !cap) {
      offs.push(h.w.on(event, fn));
    } else {
      listen(target, event, fn, true, Boolean(cap));
      offs.push(() => listen(target, event, fn, false, Boolean(cap)));
    }
  }
  if (offs.length) h.to = offs;
};
const syncPtrCap = (h: InputHost) => {
  const need = Boolean(feats(h).mountPointer);
  if (need === Boolean(h.z & 32)) return;
  if (need) {
    listen(
      h.e,
      'pointerdown',
      (h.cap ??= { handleEvent: (ev) => runCap(h, ev) }),
      true,
      true
    );
    h.z |= 32;
  } else if (h.cap) {
    listen(h.e, 'pointerdown', h.cap, false, true);
    h.z &= ~32;
  }
};

/** Compact class-based input host with shared prototype methods and lazy first-event wake. */
export class InputHost
  implements DispatcherTarget, InputControllerHandle, EventListenerObject
{
  declare readonly e: HTMLElement;
  declare readonly u: Editor;
  declare readonly v: MountedBlockSlotView;
  declare readonly s: ForeignSurfaceRegistry;
  declare readonly d: Document;
  declare readonly r: string | undefined;
  declare readonly w: HostDispatcher;
  declare o: ControllerOptions;
  declare ro: boolean;
  declare z: number;
  declare p?: ReturnType<
    NonNullable<MountOptions['peerViews']>['createController']
  >;
  declare readonly isComposing: () => boolean;
  declare readonly deferComp: (i: number) => void;
  declare readonly syncSelectionToDOM: InputControllerHandle['syncSelectionToDOM'];
  // Lazy optional runtime state (allocated on wake/interaction, zero constructor cost)
  declare an?: Node | null;
  declare cap?: EventListenerObject;
  declare cb?: string;
  declare cd?: string;
  declare ce?: number;
  declare cf?: Set<number>;
  declare cj?: Set<number> | null;
  declare cm?: boolean;
  declare cp?: TextSelection | null;
  declare cr?: boolean;
  declare ct?: string | null;
  declare cu?: boolean;
  declare cv?: boolean;
  declare cx?: TransferMount & Record<string, unknown>;
  declare da?: Point | null;
  declare dr?: number;
  declare ds?: boolean;
  declare dx?: number;
  declare dy?: number;
  declare hd?: HTMLElement[];
  declare ic?: boolean;
  declare ih?: HTMLSpanElement | null;
  declare kb?: ReturnType<typeof watchKeyboard>;
  declare ls?: CompositionLeaseState;
  declare mo?: () => void;
  declare n1?: Point | null;
  declare n2?: Point | null;
  declare nd?: () => void;
  declare ni?: TextSelection | null;
  declare nv?: 'ArrowLeft' | 'ArrowRight' | null;
  declare ob?: DOMObserver;
  declare pd?: () => void;
  declare pf?: 0 | 1 | 2;
  declare pn?: Point | null;
  declare pp?: boolean;
  declare rc?: () => void;
  declare sb?: ReturnType<typeof bindEditorStages>;
  declare ss?: TextSelection | null;
  declare tc?: Point | null;
  declare te?: Map<string, EventListener[]>;
  declare tm?: ReturnType<typeof setTimeout>;
  declare to?: Array<() => void>;
  declare tr?: Transfer;
  declare un?: boolean;
  declare wn?: Witness | null;
  declare ws?: boolean;

  constructor(
    editable: HTMLElement,
    editor: Editor,
    slotView: MountedBlockSlotView,
    foreignSurfaces: ForeignSurfaceRegistry,
    options: ControllerOptions
  ) {
    const doc = editable.ownerDocument;
    this.e = editable;
    this.u = editor;
    this.v = slotView;
    this.s = foreignSurfaces;
    this.d = doc;
    this.r = normalizeRoot(options.root ?? editor?.state.root);
    this.o = options;
    this.ro = options.readOnly === true;
    this.z = uaFlags(doc);
    this.isComposing = () => Boolean(this.ls?.active);
    this.deferComp = (i) => {
      if (this.ls?.active) (this.cf ??= new Set()).add(i);
    };
    this.syncSelectionToDOM = (_t, f, o) => syncSel(this, f, o);
    if (options.peerViews) {
      this.p = options.peerViews.createController({
        editable,
        editor,
        isExternalPointerPressed: () => ptrPressed(this),
        readSelection: () => readSelection(this),
        selection: () => selOf(this),
        sync: this.syncSelectionToDOM,
      });
    }
    this.w = getDocumentHostDispatcher(doc);
    this.w.add(this, Boolean(this.p));
    syncStages(this);
    syncPtrCap(this);
    const sel = editor.state.selection;
    if (sel?.kind === 'node' || sel?.kind === 'grid') this.wake();
  }

  get editable(): HTMLElement {
    return this.e;
  }
  _ptr(ev: Event, hit: boolean): void {
    onWinPtr(this, ev, hit);
  }
  isReadOnly(): boolean {
    return this.ro;
  }
  focus(): void {
    this.e.focus();
  }

  wake(asPtr?: boolean): boolean {
    if (this.z & 3) return false;
    this.z |= 2;
    if (this.z & 64) toggleMap(this.e, this, ACTIVE_MAP, true);
    if (!this.kb) this.kb = watchKeyboard(this.e, this.o.scrollContainer);
    const firstWin = this.w.wp(asPtr ? this : undefined);
    mountTransfer(this);
    return firstWin;
  }

  dispatch(ev: Event): boolean {
    if (this.z & 1) return false;
    wakeFor(this, ev);
    const { type } = ev;
    const trFns = this.te?.get(type);
    if (trFns) {
      for (const fn of trFns) fn(ev);
      return true;
    }
    const fn = WAKE_MAP[type] ?? ACTIVE_MAP[type];
    if (!fn) return false;
    fn(this, ev);
    return true;
  }

  handleEvent(ev: Event): boolean {
    if (this.z & 1) return false;
    const { type } = ev;
    if (ev.target !== this.e) {
      if (isInsideNestedEditorRoot(this.e, ev.target)) return false;
      const isKey = type === 'keydown';
      if (isKey || type.startsWith('composition')) {
        const el = elOf(ev.target);
        const foreign = this.s.contains(ev.target);
        const source =
          el === this.d.activeElement ? getActiveElement(this.d) : el;
        if (
          (foreign && foreign.kind !== 'foreign-widget') ||
          source?.closest('input,textarea,select') ||
          ((foreign ||
            source?.closest('button') ||
            (isKey && el && isInsideNonEditableDescendant(this.e, el))) &&
            (!isKey ||
              historyKey(ev as KeyboardEvent) === undefined ||
              (source as HTMLElement | null)?.isContentEditable))
        ) {
          return false;
        }
      }
    }
    return this.dispatch(ev);
  }

  destroy(): void {
    if (this.z & 1) return;
    this.z |= 1;
    if (this.sb) {
      this.sb.destroy();
      this.sb = undefined;
    }
    if (this.z & 64) {
      toggleMap(this.e, this, WAKE_MAP, false);
      if (this.z & 2) toggleMap(this.e, this, ACTIVE_MAP, false);
      this.z &= ~64;
    }
    if (this.z & 2) {
      clearPtrOp(this);
      unmountTransfer(this);
      resetAll(this);
    }
    this.kb?.destroy();
    this.kb = undefined;
    this.ob?.disconnect();
    if (this.z & 32 && this.cap) {
      listen(this.e, 'pointerdown', this.cap, false, true);
      this.z &= ~32;
    }
    this.w.del(this);
    this.p?.destroy();
    forgetDOMSelectionRecordWithin(getTreeForEditable(this.e), this.e);
  }

  _doc(ev: Event): void {
    if (ev.type === 'keydown') {
      this.pf = 0;
      if (
        this.ro &&
        (ev.target === this.d || isIdleEl(ev.target, this.d)) &&
        readSelection(this)
      ) {
        this.wake();
        onKeyDown(this, ev);
      }
    } else importSel(this, ev);
  }

  get observer(): DOMObserver {
    return getObs(this);
  }

  beforeCommit(): DOMSyncTrack {
    this.ni = null;
    this.nd = undefined;
    if (!this.cm) this.wn = null;
    this.p?.beforeCommit();
    return { node: this.an ?? null, structural: false, written: false };
  }

  afterCommit(
    commit: Commit,
    track: DOMSyncTrack,
    structureChanged: boolean,
    isLocal: boolean,
    focusedNow: boolean
  ): boolean {
    if (commit.kitChanged) {
      syncStages(this);
      syncPtrCap(this);
      if (this.z & 2) mountTransfer(this);
    }
    if (this.ls?.active) {
      this.cp = mapCompositionCommit(
        this.ls,
        this.cp ?? null,
        commit,
        this.r,
        (a, f) => rng(this, a, f)
      );
      const target = this.ls.blockIndex;
      this.cf?.delete(target);
      const stale = this.cf?.size ? [...this.cf] : null;
      this.cf?.clear();
      if (target < 0 || !this.v.isPinned?.(target, 'composition') || stale) {
        syncCompositionPin(this.v, target);
      }
      if (stale) for (const i of stale) repair(this, i);
    }
    const origin = commit.meta.origin ?? '';
    if (origin !== 'dom:selection' && this.z & 2) pinEdge(this, selOf(this));
    const baseShouldSync =
      (commit.selectionChanged || structureChanged) &&
      origin !== 'dom:selection' &&
      origin !== 'footnote:focus-definition' &&
      (isLocal || structureChanged || !isVirtualHideSuppressed(this.e));
    const nativeNoSync =
      Boolean(this.cm) &&
      !commit.sessionSwapped &&
      !commit.kitChanged &&
      commit.docChanged &&
      commit.steps.length > 0 &&
      commit.steps.every(
        (s) => s.kind === 'spliceText' || s.kind === 'setSelection'
      ) &&
      !track.written &&
      !track.structural;
    if (this.p) {
      this.ds = true;
      return this.p.afterCommit(
        commit,
        track,
        structureChanged,
        baseShouldSync,
        nativeNoSync,
        focusedNow
      );
    }
    if (!baseShouldSync) return false;
    this.ds = true;
    if (!nativeNoSync) syncSel(this, false);
    return true;
  }

  onFocusIn(): void {
    const woke = !(this.z & 2);
    this.wake();
    if (woke) {
      const fns = this.te?.get('focusin');
      if (fns) {
        const ev = new (this.d.defaultView?.Event ?? Event)('focusin');
        for (const fn of fns) fn(ev);
      }
    }
    scrollVv(this);
    if (!ptrPressed(this) && this.p?.claim(false)) syncSel(this, true);
  }

  onSessionSwapped(): void {
    resetAll(this);
    this.tr?.onSessionSwapped();
  }

  syncView(focusedNow: boolean): boolean {
    return this.p ? this.p.sync(focusedNow) : (syncSel(this), true);
  }

  updateHandlers(patch: Partial<MountOptions>): void {
    this.o = { ...this.o, ...patch };
    if ('stages' in patch) syncStages(this);
  }

  updateReadOnly(next: boolean): void {
    this.ro = next;
    if (next) {
      this.rc?.();
      this.rc = undefined;
      resetAll(this);
    }
  }
}
