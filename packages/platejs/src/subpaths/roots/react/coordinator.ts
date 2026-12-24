import {
  type Commit,
  type Descendant,
  DOMHostPort,
  type DOMHostPortApi,
  type Editor,
  HistoryReplayPort,
  isElementNode,
  isTextNode,
  mapSelection,
  type Path,
  pathCompare,
  pathEquals,
  type Point,
  type Selection,
  type Transaction,
  blockAt,
  childrenGet,
  DeleteSlice,
  writeClipboardSelection,
  writeClipboardSlice,
  InsertBreak,
  nodeGet,
  pointsEnd,
  pointsStart,
  selectionGet,
  selectionSetNodes,
  textDelete,
  textInsertAt,
  valueGet,
  nodesReplaceChildren,
} from '../../../core';
import { EDITOR_INTERNALS } from '../../../core/commit-pipeline';
import { MountedSurfacesPlugin } from '../../../core/input-surfaces';
import { asObject } from '../../../core/plugin-utils';
import {
  getBlockBoundaryPointInEditor as blkEdge,
  getFirstChildRootOfElement as firstChild,
  getRootBoundaryPointInEditor as rootEdge,
} from '../../../core/verbs/roots';
import { isComposingKeyEvent } from '../../../dom/composing-key';
import {
  comparePoints as cmpPt,
  selectionRoot,
} from '../../../dom/input-helpers';
import { fromDOMPoint as fromDom } from '../../../dom/input/controller';
import { isObjectBlock, isSetSlot } from '../../../dom/input/object-selection';
import { wordDeleteOffset } from '../../../dom/motion';
import {
  caretPointFromCoords as caretAt,
  posAtCoords,
} from '../../../dom/pointer';
import { toDOMPoint as toDom } from '../../../dom/reconciler';
import * as N from '../../../dom/roots/normalize';
import * as S from '../../../dom/roots/state';
import {
  adjustVirtualHideSuppress,
  getCaretViewportRect as caretRect,
  readDOMSelectionRange as readRange,
  writeDOMSelectionPoints as writeDomPts,
  writeDOMSelectionRange as writeDomRange,
  writeEditableDOMSelection as writeEdSel,
} from '../../../dom/selection-writes';
import type { MountedEditorHandle } from '../../../dom/types';

export interface CrossRootControllerOptions {
  readonly editor: Editor;
  readonly hadOwnFocus?: () => boolean;
  readonly handle: MountedEditorHandle;
  readonly isReadOnly: () => boolean;
  readonly isTargetWithinThisEditable: (t: EventTarget | null) => boolean;
  readonly nested?: boolean;
  readonly pointerDownInEditableRef?: { current: boolean };
  readonly port: DOMHostPortApi;
  readonly root?: string;
  readonly setSuppressProjectedSelChange?: (next: boolean) => void;
}
type CopyRec = S.FocusedContentRootCopyRecord;
type DirKey = 'ArrowDown' | 'ArrowLeft' | 'ArrowRight' | 'ArrowUp';
type Ed = Editor;
type El = HTMLElement;
type Ep = S.ProjectedViewSelectionEndpoint;
type Owner = S.ProjectedViewSelectionOwner;
type Sel = Selection;
type Vs = S.ProjectedViewSelection;
type Hit = {
  editable: El;
  endpoint: Ep;
  fromChrome?: boolean;
  isRightOfLine?: boolean;
};
type Drag = {
  anchor: Hit;
  pending: Hit | null;
  started: boolean;
  x: number;
  y: number;
};
type SupRec = {
  ac: AbortController | null;
  d: number;
  prev: boolean | undefined;
  t: ReturnType<typeof setTimeout> | null;
  tok: number;
};

const INTERACTIVE =
  'button,input,textarea,select,a,[role="button"],[data-foreign-surface]';
const OWNER_SEL = '[data-editor-node="element"],[data-widget-key]';
const TEXT_SEL =
  '[data-editor-node="text"],[data-editor-string],[data-editor-leaf]';
const SKIP_SEL =
  '[data-foreign-surface],[data-editor-hidden-slot="true"],[data-editor-zero-width]';
const NESTED_EV = [
  ['keydown', 'keyDown', '1'],
  ['mousedown', 'mouseDownCapture', '1'],
  ['click', 'click', '0'],
  ['mousemove', 'mouseMove', '0'],
  ['mouseleave', 'mouseLeave', '0'],
] as const;

const PENDING_FOCUS =
  /*#__PURE__*/
  new WeakMap<Ed, CopyRec & { rootKey: string; targetEl: El | null }>();
const RANGE_BY_EL =
  /*#__PURE__*/
  new WeakMap<El, (ev: unknown) => unknown>();
const SUP =
  /*#__PURE__*/
  new WeakMap<El, SupRec>();
let supFocusRestore = false;

const mOf = S.unwrapParentEditor;
const rProj = S.readProjectedViewSelection;
const wProj = N.writeProjectedViewSelection;
const wSel = N.writeSelectionToMountedEditable;
const mEl = N.getMountedRootEditable;
const pEl = N.getPreferredMountedRootEditable;
const fOwner = N.findChildRootOwnerInEditor;
const recFocus = N.recordFocusedRootEditable;
const rView = N.getMountedRootView;
const blkRects = N.collectBlockTextClientRects;
const docSel = S.getDocumentSelection;
const ownFoc = S.isOwnFocusedEditable;
const tElOf = S.getEventTargetElement;

const isSetEl = (el: El | null) =>
  el?.getAttribute('data-editor-root-structure') === 'set';
const hasClosestWithin = (
  rootEl: Element,
  target: Element | null,
  selector: string
) => {
  const match = target?.closest(selector);
  return Boolean(match && match !== rootEl && rootEl.contains(match));
};
const nearEd = (t: EventTarget | null) =>
  tElOf(t)?.closest<El>('[data-editor="true"]') ?? null;
const selKeyOf = (s: Sel | null | undefined) =>
  s ? (selectionRoot(s) ?? 'main') : null;
const getSaRoot = (e: Ed) =>
  (mOf(e) as { __modelOwnedSelectAllRoot?: string | null })
    .__modelOwnedSelectAllRoot ?? null;
const setSaRoot = (e: Ed, k: string | null) => {
  Object.assign(mOf(e), { __modelOwnedSelectAllRoot: k });
};
const epIdx = (ep: Ep, fb = 0) =>
  ep.owner ? (ep.owner.ownerPath[0] ?? fb) : (ep.point.path[0] ?? fb);
const blkAt = (ed: Ed, r?: string) => (i: number) => blockAt(ed, i, r);
const blkElOf = (el: El, i: number) =>
  S.MOUNTED_HANDLE_BY_EDITABLE.get(el)?.getBlockElement(i) ??
  (el.children.item(i) as El | null);
const foc = (t: El, ps = true) => t.focus({ preventScroll: ps });
const mkSel = (anchor: Point, focus: Point, r?: string): Sel => ({
  anchor,
  focus,
  kind: 'text',
  ...(r !== undefined ? { root: r } : {}),
});
const setSel = (ed: Ed, s: Sel, origin = 'input:crossRootMove') =>
  ed.tx((tx) => tx.setSelection(s), { origin, save: false });
const collapsedSel = (pt: Point, r?: string): Sel => {
  const p = r !== undefined ? { ...pt, root: r } : pt;
  return mkSel(p, p, r);
};
const sameOwner = (a: Owner | undefined, b: Owner | null | undefined) => {
  if (!a || !b || a.childRoot !== b.childRoot || a.ownerRoot !== b.ownerRoot) {
    return false;
  }
  return (
    pathEquals(a.ownerPath, b.ownerPath) &&
    (!a.slot || !b.slot || a.slot === b.slot)
  );
};
const spanOf = (vs: Vs) => {
  const oKey =
    vs.anchor.owner?.ownerRoot ??
    vs.focus.owner?.ownerRoot ??
    vs.anchor.point.root ??
    vs.focus.point.root ??
    'main';
  const sEp = vs.segments.backward ? vs.focus : vs.anchor;
  const eEp = vs.segments.backward ? vs.anchor : vs.focus;
  return { eEp, oKey, oR: N.nk(oKey), sEp };
};
const onEv = (
  t: EventTarget | null | undefined,
  names: readonly string[],
  fn: EventListener,
  o: AddEventListenerOptions
) => {
  for (const n of names) t?.addEventListener(n, fn, o);
};
const claimEv = (ev: Event) => {
  // native-override: cross-root selection and navigation span separate editing hosts via model
  ev.preventDefault();
  ev.stopImmediatePropagation();
};
const epOf = (owner: Owner | null, point: Point, r?: string): Ep =>
  owner ? { owner, point: { ...point, root: r } } : { point };

const isSetBlk = (
  ed: Ed,
  blk: Descendant | null,
  ck: string,
  o?: Partial<Owner> | null
) => {
  if (blk && isElementNode(blk)) {
    const slots = Object.entries(
      ed.kit.schema.getElementContentRoots(blk.type)
    );
    if (
      slots.some(
        ([s, sp]) =>
          isSetSlot(sp) && (!blk.childRoots || blk.childRoots[s] === ck)
      )
    ) {
      return true;
    }
  }
  return isSetEl(mEl(ed, ck, o));
};
const flowChild = (ed: Ed, blk: Descendant | null | undefined) => {
  const ck = blk ? firstChild(blk) : null;
  return ck && !isSetBlk(ed, blk ?? null, ck) ? ck : null;
};

function rootLeaves(ed: Ed, r: string | undefined) {
  const out: Array<{ path: Path; text: string }> = [];
  const walk = (ns: readonly Descendant[], pre: Path) => {
    for (let i = 0; i < ns.length; i += 1) {
      const n = ns[i];
      const p = [...pre, i];
      if (isTextNode(n)) out.push({ path: p, text: n.text });
      else if (isElementNode(n)) walk(n.children, p);
    }
  };
  walk(childrenGet(ed, r), []);
  return out;
}

function hasFlowInSpan(
  ed: Ed,
  r: string | undefined,
  a: number,
  b: number,
  excl = false
) {
  const lo = Math.min(a, b) + (excl ? 1 : 0);
  const hi = Math.max(a, b) - (excl ? 1 : 0);
  const tEd = N.edFor(ed, r);
  for (let i = lo; i <= hi; i += 1) {
    if (flowChild(ed, blockAt(tEd, i, r))) return true;
  }
  return false;
}
const hasFlow = (ed: Ed, r: string | undefined) =>
  hasFlowInSpan(ed, r, 0, childrenGet(N.edFor(ed, r), r).length - 1);

function extractText(ed: Ed, vs: Vs) {
  const { eEp, oR, sEp } = spanOf(vs);
  const sI = epIdx(sEp);
  const eI = epIdx(eEp);
  const oEd = N.edFor(ed, oR);
  const parts: string[] = [];
  for (let i = sI; i <= eI; i += 1) {
    const blk = blockAt(oEd, i, oR);
    if (!blk) continue;
    const ch = flowChild(ed, blk);
    const tEd = ch ? N.edFor(ed, ch) : oEd;
    const tR = ch ?? oR;
    const ptOf = (ep: Ep, edge: 'end' | 'start', at: number) =>
      ch
        ? ep.owner?.ownerPath[0] === i
          ? ep.point
          : rootEdge(tEd, ch, edge)
        : !ep.owner && i === at
          ? ep.point
          : blkEdge(oEd, i, oR, edge);
    const a = ptOf(sEp, 'start', sI);
    const b = ptOf(eEp, 'end', eI);
    if (!a || !b || cmpPt(a, b) >= 0) continue;
    let out = '';
    let last: number | null = null;
    for (const lf of rootLeaves(tEd, tR)) {
      const cs = pathCompare(lf.path, a.path);
      const ce = pathCompare(lf.path, b.path);
      if (cs < 0 || ce > 0) continue;
      const bi = lf.path[0] ?? 0;
      if (last !== null && bi !== last) out += '\n';
      last = bi;
      out += lf.text.slice(cs ? 0 : a.offset, ce ? lf.text.length : b.offset);
    }
    if (out.length) parts.push(out);
  }
  return parts.join('\n');
}

function replaceInTx(ed: Ed, txEd: Ed, tx: Transaction, vs: Vs, ins: string) {
  const { eEp, oKey, oR, sEp } = spanOf(vs);
  const del = (
    a: Point | null | undefined,
    f: Point | null | undefined,
    r?: string
  ) => {
    if (a && f && cmpPt(a, f) < 0) {
      textDelete(tx, { at: { anchor: a, focus: f }, root: r });
    }
  };
  const sO = sEp.owner;
  const eO = eEp.owner;
  let land = sEp.point;
  if (sO && eO && sameOwner(sO, eO)) {
    del(sEp.point, eEp.point, sO.childRoot);
  } else {
    if (sO) {
      const ck = sO.childRoot;
      const cEnd = pointsEnd(tx, [], ck);
      if (!eO && cEnd && cmpPt(sEp.point, cEnd) < 0) {
        txEd.update((t) => {
          t.run(DeleteSlice, { at: mkSel(sEp.point, cEnd, ck), root: ck });
        });
        const c = tx.selection();
        if (c?.kind === 'text' && c.root === ck) land = c.anchor;
      } else del(sEp.point, cEnd, ck);
    }
    const lo = sO ? (sO.ownerPath[0] ?? 0) + 1 : (sEp.point.path[0] ?? 0);
    const hi = eO ? (eO.ownerPath[0] ?? 0) - 1 : (eEp.point.path[0] ?? 0);
    if (sO && eO) {
      for (let bi = hi; bi >= lo; bi -= 1) {
        const ch = flowChild(ed, tx.children(oR)[bi]);
        if (ch) del(pointsStart(tx, [], ch), pointsEnd(tx, [], ch), ch);
        else {
          nodesReplaceChildren(tx, [], {
            at: [],
            count: 1,
            index: bi,
            root: oR,
          });
        }
      }
    } else if (lo <= hi) {
      const ranges: Array<{ anchor: Point; focus: Point }> = [];
      let seg: Point | null = null;
      const push = (end: Point | null | undefined) => {
        if (seg && end && cmpPt(seg, end) < 0) {
          ranges.push({ anchor: seg, focus: end });
        }
        seg = null;
      };
      for (let bi = lo; bi <= hi; bi += 1) {
        const ch = flowChild(ed, tx.children(oR)[bi]);
        if (ch) {
          push(seg ? pointsEnd(tx, [bi - 1], oR) : null);
          del(pointsStart(tx, [], ch), pointsEnd(tx, [], ch), ch);
        } else if (!seg) {
          seg =
            !sO && bi === lo ? sEp.point : (pointsStart(tx, [bi], oR) ?? null);
        }
      }
      push(eO ? pointsEnd(tx, [hi], oR) : eEp.point);
      for (let i = ranges.length - 1; i >= 0; i -= 1) {
        textDelete(tx, { at: ranges[i], root: oR });
      }
    }
    if (eO) del(pointsStart(tx, [], eO.childRoot), eEp.point, eO.childRoot);
  }
  const rKey = sO ? sO.childRoot : oKey;
  const r = N.nk(rKey);
  if (ins.length) {
    textInsertAt(tx, { offset: land.offset, path: land.path }, ins, r);
  }
  tx.setSelection(
    collapsedSel({ offset: land.offset + ins.length, path: land.path }, r)
  );
  return { owner: sO ?? null, rootKey: rKey };
}

function caretClientRect(el: El): DOMRect | null {
  const doc = el.ownerDocument;
  const sel = docSel(doc);
  if (sel?.rangeCount && sel.focusNode && el.contains(sel.focusNode)) {
    try {
      let n: Node = sel.focusNode;
      let off = sel.focusOffset;
      if (n.nodeType === 1) {
        const cnt = n.childNodes.length;
        const ch = n.childNodes[off < cnt ? off : Math.max(0, cnt - 1)] ?? null;
        let res = ch?.nodeType === 3 ? (ch as globalThis.Text) : null;
        if (ch && !res) {
          const w = doc.createTreeWalker(ch, NodeFilter.SHOW_TEXT);
          for (let x = w.nextNode(); x; x = w.nextNode()) {
            res = x as globalThis.Text;
            if (off < cnt) break;
          }
        }
        if (res) {
          n = res;
          off = off >= cnt ? res.data.length : 0;
        }
      }
      const r = doc.createRange();
      r.setStart(n, off);
      r.collapse(true);
      const rc = r.getClientRects()[0] ?? r.getBoundingClientRect();
      if (rc && (rc.height > 0 || rc.width > 0)) return rc;
    } catch {
      // fall back to viewport caret rect
    }
  }
  return caretRect(el);
}

const atVertEdge = (el: El | null, c: DOMRect | null, bot: boolean) => {
  const rs = el && c ? blkRects(el) : [];
  if (!rs.length || !c) return true;
  const b = bot
    ? Math.max(...rs.map((r) => r.bottom))
    : Math.min(...rs.map((r) => r.top));
  return bot ? c.bottom >= b - 4 : c.top <= b + 4;
};

function colPt(
  el: El,
  e: Ed,
  r: string | undefined,
  idx: number,
  x: number,
  fromBot: boolean
) {
  const norm = N.nk(r);
  const ed = N.edFor(e, norm);
  const fb = () => blkEdge(ed, idx, norm, fromBot ? 'end' : 'start');
  const ch = blkElOf(el, idx);
  const rs = ch ? blkRects(ch) : [];
  if (!rs.length) return fb();
  const edge = fromBot
    ? Math.max(...rs.map((a) => a.bottom))
    : Math.min(...rs.map((a) => a.top));
  const row = rs.filter(
    (a) => Math.abs((fromBot ? a.bottom : a.top) - edge) <= 6
  );
  if (!row.length) return fb();
  const minL = Math.min(...row.map((a) => a.left));
  const maxR = Math.max(...row.map((a) => a.right));
  const midY =
    (Math.min(...row.map((a) => a.top)) +
      Math.max(...row.map((a) => a.bottom))) /
    2;
  const cx = Math.max(minL + 1, Math.min(x, maxR - 1));
  const pt = posAtCoords(el, blkAt(ed, norm), cx, midY, fromDom, idx);
  return pt && pt.path[0] === idx ? pt : fb();
}

function rightOfLine(el: El, x: number, y: number) {
  for (const ch of Array.from(el.children)) {
    if (!(ch instanceof HTMLElement)) continue;
    const r = ch.getBoundingClientRect();
    if ((!r.height && !r.width) || y < r.top - 4 || y > r.bottom + 4) continue;
    const rs = blkRects(ch);
    if (!rs.length) return false;
    const { line } = N.lineAtY(rs, y, (b) => b, 8);
    return x > Math.max(...line.map((b) => b.right)) + 4;
  }
  return false;
}

function supVirtualHide(els: readonly El[], ms = 80): () => void {
  const stop = (s: SupRec) => {
    if (s.t !== null) clearTimeout(s.t);
    s.ac?.abort();
    s.t = null;
    s.ac = null;
  };
  const list = els.map((el) => {
    const s = S.initW(SUP, el, () => ({
      ac: null,
      d: 0,
      prev: false,
      t: null,
      tok: 0,
    }));
    stop(s);
    if (!s.prev) {
      adjustVirtualHideSuppress(el, 1);
      s.prev = true;
    }
    s.d += 1;
    s.tok += 1;
    return { el, s };
  });
  let rel = false;
  return () => {
    if (rel) return;
    rel = true;
    for (const { el, s } of list) {
      s.d -= 1;
      if (s.d > 0) continue;
      s.tok += 1;
      const { tok } = s;
      const done = () => {
        if (s.tok !== tok) return;
        stop(s);
        if (s.prev) {
          s.prev = false;
          adjustVirtualHideSuppress(el, -1);
        }
        SUP.delete(el);
      };
      s.ac = new AbortController();
      onEv(el, ['keydown', 'pointerdown'], done, {
        capture: true,
        once: true,
        signal: s.ac.signal,
      });
      s.t = setTimeout(done, ms);
    }
  };
}

function createOverlay(e: Ed, el: El, vk: string, nr: string | undefined) {
  const wraps: El[] = [];
  let savedCaret: string | null = null;
  const ok = (
    a: Point | null,
    b: Point | null
  ): readonly [Point, Point] | null =>
    a && b && cmpPt(a, b) < 0 ? [a, b] : null;
  const rPt = (end: boolean) =>
    end ? N.getRootLastPoint(e, nr) : N.getRootFirstPoint(e, nr);
  const clear = () => {
    if (savedCaret !== null) {
      el.style.caretColor = savedCaret;
      savedCaret = null;
    }
    const s = docSel(el.ownerDocument);
    const saved =
      s?.rangeCount &&
      s.anchorNode &&
      s.focusNode &&
      wraps.some((w) => w.contains(s.anchorNode) || w.contains(s.focusNode))
        ? ([s.anchorNode, s.anchorOffset, s.focusNode, s.focusOffset] as const)
        : null;
    const parents = new Set<Node>();
    for (const w of wraps) {
      if (!w.parentNode) continue;
      parents.add(w.parentNode);
      while (w.firstChild) w.before(w.firstChild);
      w.remove();
    }
    wraps.length = 0;
    if (saved && s && saved[0].isConnected && saved[2].isConnected) {
      try {
        writeDomPts(s, saved[0], saved[1], saved[2], saved[3]);
      } catch {
        // Ignore selection restore failures in detached documents.
      }
    }
    for (const p of parents) {
      const edHost = p as El & { __edTextNode?: globalThis.Text };
      if (edHost.__edTextNode) edHost.__edTextNode = undefined;
      const inS =
        (s?.anchorNode && p.contains(s.anchorNode)) ||
        (s?.focusNode && p.contains(s.focusNode));
      if (p.isConnected && !inS) p.normalize();
    }
  };
  const sync = () => {
    clear();
    const vs = rProj(e);
    if (vs) {
      N.setProjMarker(e, vs);
      setSaRoot(e, null);
    } else if (!getSaRoot(e)) N.setProjMarker(e, null);
    const myId = nr !== undefined ? fOwner(e, nr, el) : null;
    const sa = getSaRoot(e);
    let hide = false;
    let range: readonly [Point, Point] | null = null;
    if (!vs) {
      if (sa && (vk === sa || (nr !== undefined && myId?.ownerRoot === sa))) {
        hide = true;
        range = ok(rPt(false), rPt(true));
      }
    } else if (vs.viewportBacked) {
      if (N.nk(vs.anchor.point.root) === nr) {
        hide = true;
        const { anchor: a, focus: f } = vs;
        const c = cmpPt(a.point, f.point);
        if (c) range = c < 0 ? [a.point, f.point] : [f.point, a.point];
      }
    } else if (N.cmpEp(vs.anchor, vs.focus)) {
      hide = true;
      const { eEp, oKey, oR, sEp } = spanOf(vs);
      if (vk === oKey) {
        const sO = sEp.owner?.ownerRoot === vk ? sEp.owner : null;
        const eO = eEp.owner?.ownerRoot === vk ? eEp.owner : null;
        const p1 = sO
          ? N.getBlockFirstPoint(e, (sO.ownerPath[0] ?? 0) + 1, oR)
          : sEp.point;
        const p2 = eO
          ? N.getBlockLastPoint(e, (eO.ownerPath[0] ?? 0) - 1, oR)
          : eEp.point;
        range = ok(p1, p2);
      } else if (nr !== undefined && myId) {
        const isS = sameOwner(sEp.owner, myId);
        const isE = sameOwner(eEp.owner, myId);
        const myI = myId.ownerPath[0] ?? -1;
        const mid =
          myId.ownerRoot === oKey &&
          myI > epIdx(sEp, -1) &&
          myI < epIdx(eEp, -1);
        if (isS || isE || mid) {
          range = ok(isS ? sEp.point : rPt(false), isE ? eEp.point : rPt(true));
        }
      }
    }
    if (hide) {
      savedCaret ??= el.style.caretColor;
      el.style.caretColor = 'transparent';
    }
    if (!range) return;
    const [sPt, ePt] = range;
    const blocks = N.mountedBlocks(el);
    const lastBlk = blocks.at(-1);
    if (!lastBlk) return;
    const minI = blocks[0].idx;
    const maxI = lastBlk.idx;
    if ((ePt.path[0] ?? 0) < minI || (sPt.path[0] ?? 0) > maxI) return;
    const sv = N.blockSlotView(
      el,
      S.MOUNTED_HANDLE_BY_EDITABLE.get(el),
      blocks
    );
    const blk = blkAt(N.edFor(e, nr), nr);
    const a =
      (sPt.path[0] ?? 0) < minI
        ? ([el, 0] as const)
        : toDom(sv, sPt, null, blk);
    const f =
      (ePt.path[0] ?? 0) > maxI
        ? ([el, el.childNodes.length] as const)
        : toDom(sv, ePt, null, blk);
    if (!a || !f || !el.contains(a[0]) || !el.contains(f[0])) return;
    const doc = el.ownerDocument;
    const domR = doc.createRange();
    try {
      domR.setStart(a[0], a[1]);
      domR.setEnd(f[0], f[1]);
    } catch {
      return;
    }
    const slices: Array<{ hi: number; lo: number; tn: globalThis.Text }> = [];
    const tw = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let c = tw.nextNode(); c; c = tw.nextNode()) {
      const tn = c as globalThis.Text;
      if (!tn.data.length || !domR.intersectsNode(tn)) continue;
      const p = tn.parentElement;
      if (p) {
        const ce = p.closest('[contenteditable="false"]');
        const bad =
          p.closest('[data-editor="true"]') !== el ||
          hasClosestWithin(el, p, SKIP_SEL);
        if (bad || (ce && ce !== el && el.contains(ce))) continue;
      }
      const lo = tn === domR.startContainer ? domR.startOffset : 0;
      const hi = tn === domR.endContainer ? domR.endOffset : tn.data.length;
      if (hi > lo) slices.push({ hi, lo, tn });
    }
    const ds = {
      editorString: 'true',
      editorViewSelection: 'true',
      editorViewSelWrap: 'true',
    };
    const st = { backgroundColor: 'Highlight', color: 'HighlightText' };
    for (const { hi, lo, tn } of slices) {
      const host: (El & { __edTextNode?: globalThis.Text }) | null =
        tn.parentElement;
      if (host && host.__edTextNode === tn) host.__edTextNode = undefined;
      if (hi < tn.data.length) tn.splitText(hi);
      const tgt = lo > 0 ? tn.splitText(lo) : tn;
      const wrap = doc.createElement('span');
      Object.assign(wrap.dataset, ds);
      Object.assign(wrap.style, st);
      tgt.parentNode?.insertBefore(wrap, tgt);
      wrap.appendChild(tgt);
      wraps.push(wrap);
    }
  };
  return { clear, sync };
}

function attachNestedPluginEvents(el: El, rv: Ed) {
  type Fn = (c: { api: unknown; editor: Ed; event: Event }) => unknown;
  type Src = { base?: unknown; spec?: { on?: Record<string, unknown> } };
  const ac = new AbortController();
  for (const [t, hName, cap] of NESTED_EV) {
    const fn = (ev: Event) => {
      const plugins = rv.kit?.pluginsOrdered;
      if (!plugins?.length || !S.descOwned(el, ev.target)) return;
      if (t === 'keydown' && ev.defaultPrevented) return;
      let stopped = false;
      const capT = ev.currentTarget;
      const was = ev.defaultPrevented;
      const synth = new Proxy(ev, {
        get(tgt, p) {
          if (p === 'currentTarget') return tgt.currentTarget ?? capT;
          if (p === 'nativeEvent') return ev;
          if (p === 'persist') return () => {};
          if (p === 'isDefaultPrevented') return () => ev.defaultPrevented;
          if (p === 'isPropagationStopped') return () => stopped;
          if (p === 'preventDefault') {
            // native-override: forward synthetic preventDefault from nested plugin handler to native event
            return () => ev.preventDefault();
          }
          if (p === 'stopPropagation') {
            return () => {
              stopped = true;
              ev.stopPropagation();
            };
          }
          const v = Reflect.get(tgt, p, tgt);
          return typeof v === 'function' ? v.bind(tgt) : v;
        },
      });
      for (const entry of plugins) {
        const list = new Set<Fn>();
        const add = (m?: Record<string, unknown>) => {
          const raw = m?.[hName];
          for (const x of Array.isArray(raw) ? raw : [raw]) {
            if (typeof x === 'function') list.add(x as Fn);
          }
        };
        add((entry.options as { on?: Record<string, unknown> })?.on);
        const seen = new Set<unknown>();
        for (
          let cur = entry.handle as Src | undefined;
          cur && !seen.has(cur);
          cur = cur.base as Src
        ) {
          seen.add(cur);
          add(cur.spec?.on);
        }
        if (!list.size) continue;
        const { api } = rv._resolvePlugin(entry.key, entry.handle);
        for (const h of list) {
          if (h({ api, editor: rv, event: synth }) === true) {
            // native-override: nested plugin handler returned true to claim event and cancel default behavior
            ev.preventDefault();
            if (hName === 'keyDown' && (ev as KeyboardEvent).key === 'Escape') {
              ev.stopPropagation();
            }
            return;
          }
          if (stopped || (!was && ev.defaultPrevented)) return;
        }
      }
    };
    el.addEventListener(t, fn, { capture: cap === '1', signal: ac.signal });
  }
  return () => ac.abort();
}

function focusWrite(ed: Ed, tEd: Ed, k: string, t: El, s: Sel) {
  recFocus(ed, k, t);
  supFocusRestore = true;
  try {
    foc(t);
  } finally {
    supFocusRestore = false;
  }
  wSel(tEd, k, t, s);
}

function focusRoot(
  ed: Ed,
  k: string,
  pt: Point,
  o?: Partial<Owner> | null,
  explicit?: El | null
) {
  const r = N.nk(k);
  const tEl = explicit ?? pEl(ed, k, o);
  const s = collapsedSel(pt, r);
  const tEd = N.edFor(ed, r);
  setSel(tEd, s);
  if (tEl) focusWrite(ed, tEd, k, tEl, s);
}

function findFlowSlot(el: El, target: Element | null) {
  for (
    let o = target?.closest<El>(OWNER_SEL) ?? null;
    o && o !== el && el.contains(o);
    o = o.parentElement?.closest(OWNER_SEL) ?? null
  ) {
    const sw = o.querySelector<El>('[data-editor-content-root-key]');
    const co = sw?.parentElement?.closest<El>(OWNER_SEL);
    const host = sw && (co === o || (co && o.contains(co))) ? sw : o;
    const sEd = host.querySelector<El>('[data-editor="true"]');
    const sk =
      sw?.getAttribute('data-editor-content-root-key') ??
      (sEd ? N.rootKeyOf(sEd) : null);
    if (sEd && sk && sk !== 'main' && !isSetEl(sEd)) return { sEd, sk, sw };
  }
  return null;
}

const slotPtByY = (
  ed: Ed,
  s: { sEd: El; sk: string },
  x: number,
  y: number
) => {
  const r = s.sEd.getBoundingClientRect();
  if (y > r.bottom) return N.getRootLastPoint(ed, s.sk);
  if (y < r.top) return N.getRootFirstPoint(ed, s.sk);
  return N.resolveLineEdgePointInEditable(ed, s.sk, s.sEd, x, y);
};

function focusPort(
  ed: Ed,
  el: El,
  vk: string,
  port: DOMHostPortApi,
  origFocus: DOMHostPortApi['focus'],
  o?: { preventScroll?: boolean; root?: string }
) {
  const ps = o?.preventScroll ?? true;
  const curSel = selectionGet(ed);
  const selKey = selKeyOf(curSel);
  const tKey =
    (typeof o?.root === 'string' ? o.root : undefined) ?? selKey ?? vk;
  const tEd = tKey === vk ? el : mEl(ed, tKey);
  const tSel =
    curSel && selKey === tKey ? curSel : S.getSavedRootSelection(ed, tKey);
  const isNode = curSel?.kind === 'node' && selKey === tKey;
  const setEmpty =
    tEd && isSetEl(tEd) && (curSel?.kind !== 'text' || selKey !== tKey);
  if (tEd && (isNode || setEmpty)) {
    const nsf = S.NODE_SELECTION_FOCUS_BY_EDITABLE.get(tEd)?.();
    if (nsf?.isConnected) {
      foc(nsf, ps);
      const a = el.ownerDocument.activeElement;
      recFocus(ed, tKey, tEd);
      S.notifyRootFocusListeners(ed);
      return a === nsf || nsf.contains(a);
    }
  }
  const multi = tKey !== vk || S.getMountedRootKeys(ed).size > 1 || isSetEl(el);
  const rel = multi
    ? supVirtualHide(tEd && tEd !== el ? [tEd, el] : [tEd ?? el])
    : () => {};
  try {
    let ok = false;
    if (tKey !== vk) {
      const tp = rView(ed, tKey)?.getPort(DOMHostPort);
      if (tp && tp !== port && typeof tp.focus === 'function') {
        ok = tp.focus({ preventScroll: ps });
      } else if (tEd?.isConnected) {
        foc(tEd, ps);
        ok = el.ownerDocument.activeElement === tEd;
      }
    } else ok = origFocus(o);
    if (tEd?.isConnected) {
      recFocus(ed, tKey, tEd);
      S.notifyRootFocusListeners(ed);
      if (multi && tSel?.kind === 'text') wSel(ed, tKey, tEd, tSel);
    }
    return ok;
  } finally {
    rel();
  }
}

/** Coordinates cross-root focus, projected selection, keyboard/pointer navigation, clipboard, and history restoration. */
export function attachCrossRootController(
  opts: CrossRootControllerOptions
): () => void {
  const {
    editor: ed,
    hadOwnFocus,
    handle: h,
    isReadOnly: ro,
    port,
    root: nr,
  } = opts;
  const within = opts.isTargetWithinThisEditable;
  const ptrRef = opts.pointerDownInEditableRef ?? { current: false };
  const sup = opts.setSuppressProjectedSelChange ?? (() => {});
  const isNested = opts.nested ?? nr !== undefined;
  const model = mOf(ed);
  const el = h.dom;
  const doc = el.ownerDocument;
  const vk = nr ?? 'main';
  const unregisterRoot = S.registerMountedRootEditable(ed, vk, h);
  if (!ed.kit.surfaces.editor) model.attach([MountedSurfacesPlugin]);
  let disposed = false;
  let focused = ownFoc(el);
  let savedSel: Sel | null = null;
  let offEv: (() => void) | undefined;
  let drag: Drag | null = null;
  const ov = createOverlay(ed, el, vk, nr);
  const clear = () => S.clearModelSel(ed, el, sup);
  const owned = (t: EventTarget | null) => S.isEventOwnedByEditable(el, t);
  const edOf = (r?: string) => N.edFor(ed, r);
  const bEdge = (r: string | undefined, i: number, end: boolean) =>
    blkEdge(edOf(r), i, r, end ? 'end' : 'start');
  const defer = (fn: () => void) =>
    queueMicrotask(() => {
      if (!disposed) fn();
    });
  const projectFocus = (anchor: Ep, focus: Ep, preferredX?: number) => {
    const backward = N.cmpEp(anchor, focus) > 0;
    wProj(ed, {
      anchor,
      focus,
      ...(preferredX !== undefined ? { preferredX } : {}),
      segments: { backward },
    });
    clear();
  };
  const collapseTo = (ep: Ep, oKey: string, expEl?: El | null) => {
    wProj(ed, null);
    focusRoot(
      ed,
      ep.owner?.childRoot ?? oKey,
      ep.point,
      ep.owner ?? null,
      expEl
    );
  };
  const selectAllVs = (): Vs | null => {
    const f = N.getRootFirstPoint(edOf(nr), nr);
    const l = N.getRootLastPoint(edOf(nr), nr);
    if (!f || !l) return null;
    const wr = (p: Point) => (nr !== undefined ? { ...p, root: nr } : p);
    return {
      anchor: { point: wr(f) },
      focus: { point: wr(l) },
      segments: { backward: false },
    };
  };
  const selectSetOwner = (idx: number, anchor?: Point) => {
    if (anchor) {
      const adj = anchor.path[0];
      if (Math.abs(adj - idx) !== 1) return false;
      const b = bEdge(nr, adj, adj < idx);
      if (!b || cmpPt(anchor, b) !== 0) return false;
    }
    ed.tx((tx) => selectionSetNodes(tx, [[idx]], { root: nr }), {
      origin: 'input:crossRootMove',
      save: false,
    });
    return true;
  };
  const replaceProjected = (
    vs: Vs,
    ins: string,
    meta?: Parameters<Ed['tx']>[1]
  ) => {
    if (vs.viewportBacked) return;
    const txEd = N.multiEd(ed);
    const undo = () => {
      S.RESTORED_VER.set(model, model.state.version);
      wProj(ed, vs);
      clear();
      ov.sync();
    };
    const redo = () => {
      wProj(ed, null);
      ov.sync();
    };
    model
      .getPort(HistoryReplayPort)
      ?.recordEffect?.('crossRootViewSelection', undo, redo);
    let res: { owner: Owner | null; rootKey: string } = {
      owner: null,
      rootKey: vk,
    };
    txEd.tx(
      (tx) => {
        res = replaceInTx(ed, txEd, tx, vs, ins);
      },
      meta ?? { origin: 'input:crossRootReplace' }
    );
    wProj(ed, null);
    if (meta?.origin === 'input:crossRootEnter') {
      txEd.update({ merge: true, origin: meta.origin }, (tx) => {
        tx.run(InsertBreak, { root: res.rootKey });
      });
    }
    const fEl = mEl(ed, res.rootKey, res.owner);
    if (fEl) {
      if (doc.activeElement !== fEl) foc(fEl);
      wSel(txEd, res.rootKey, fEl, selectionGet(txEd));
    }
  };
  const seedClip = () => {
    const dom = docSel(doc);
    if (!dom || (dom.rangeCount && !dom.isCollapsed)) return;
    sup(true);
    try {
      const r = doc.createRange();
      const w = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let n = w.nextNode();
      while (n && (!(n as globalThis.Text).data.length || !owned(n))) {
        n = w.nextNode();
      }
      if (n) {
        r.setStart(n, 0);
        r.setEnd(n, 1);
      } else r.selectNodeContents(el);
      writeDomRange(dom, r);
    } catch {
      // ignore detached editable
    } finally {
      sup(false);
    }
  };
  const resolveHit = (x: number, y: number): Hit | null => {
    const hitEl = doc.elementFromPoint?.(x, y) ?? null;
    const hit = caretAt(doc, x, y, el);
    const dn = hit?.node ?? null;
    const dOff = hit?.offset ?? 0;
    const hitEd = nearEd(hitEl) ?? nearEd(dn);
    const isOuter = (bi: number) => {
      const b = blockAt(ed, bi, nr);
      return !b || !firstChild(b);
    };
    const mk = (editable: El, pt: Point, owner?: Owner, ch?: boolean): Hit => ({
      editable,
      endpoint: epOf(owner ?? null, pt, owner?.childRoot),
      ...(ch
        ? { fromChrome: true }
        : { isRightOfLine: rightOfLine(editable, x, y) }),
    });
    const hitChild = (cEd: El, useDn: boolean) => {
      const ck = N.rootKeyOf(cEd);
      const o = ck !== 'main' ? fOwner(ed, ck, cEd) : null;
      if (!o) return null;
      const pDom =
        useDn && dn && cEd.contains(dn)
          ? fromDom(cEd, blkAt(ed, ck), dn, dOff)
          : null;
      const pt = pDom ?? N.resolveLineEdgePointInEditable(ed, ck, cEd, x, y);
      return pt ? mk(cEd, pt, o) : null;
    };
    if (hitEd && hitEd !== el && el.contains(hitEd) && !isSetEl(hitEd)) {
      const r = hitChild(hitEd, true);
      if (r) return r;
    }
    const slot = hitEl instanceof Element ? findFlowSlot(el, hitEl) : null;
    if (slot && !slot.sEd.contains(hitEl)) {
      const o = fOwner(ed, slot.sk, slot.sEd);
      if (o && y < slot.sEd.getBoundingClientRect().top) {
        for (let bi = (o.ownerPath[0] ?? 0) - 1; bi >= 0; bi -= 1) {
          if (!isOuter(bi)) continue;
          const prev = bEdge(nr, bi, true);
          if (prev) return mk(el, prev, undefined, true);
        }
      }
      const pt = o ? slotPtByY(ed, slot, x, y) : null;
      if (o && pt) return mk(slot.sEd, pt, o, true);
    }
    if (dn && el.contains(dn) && owned(dn)) {
      const pt = fromDom(el, blkAt(ed, nr), dn, dOff);
      if (pt && isOuter(pt.path[0] ?? 0)) return mk(el, pt);
    }
    const childs = Array.from(
      el.querySelectorAll<El>('[data-editor="true"]')
    ).filter((c) => !isSetEl(c));
    const bestC = N.nearestByY(childs, y, (c) => c.getBoundingClientRect());
    const outers = N.mountedBlocks(el).filter((b) => isOuter(b.idx));
    const bestO = N.nearestByY(outers, y, (b) => b.el.getBoundingClientRect());
    if (bestC.item && bestC.dist < bestO.dist) {
      const r = hitChild(bestC.item, false);
      if (r) return r;
    }
    if (bestO.item) {
      const r = bestO.item.el.getBoundingClientRect();
      const bi = bestO.item.idx;
      const pt =
        x <= r.left + 2
          ? bEdge(nr, bi, false)
          : colPt(el, ed, vk, bi, x, y > r.top + r.height / 2);
      if (pt) return mk(el, pt);
    }
    return null;
  };
  const resolveLocalRange = (orig: (e: unknown) => unknown, raw: unknown) => {
    const ev = raw as { clientX?: unknown; clientY?: unknown } | null;
    const x = ev?.clientX as number;
    const y = ev?.clientY as number;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return orig(raw);
    const blk = blkAt(ed, nr);
    const toR = (pt: Point) => collapsedSel(pt, nr);
    const edge = () => N.resolveLineEdgePointInEditable(ed, vk, el, x, y);
    const hit = caretAt(doc, x, y, el);
    if (hit && el.contains(hit.node)) {
      const iv = tElOf(hit.node)?.closest<El>(
        '[data-editor-inline="true"][data-editor-void="true"]'
      );
      if (iv && el.contains(iv)) {
        const vr = iv.getBoundingClientRect();
        if (x >= vr.left + vr.width / 2 && iv.nextSibling) {
          const np = fromDom(el, blk, iv.nextSibling, 0);
          if (np) return toR(np);
        }
      }
      const pt = fromDom(el, blk, hit.node, hit.offset);
      if (pt) {
        const bEl = h.getBlockElement(pt.path[0]);
        const b = blk(pt.path[0]);
        if (bEl && b && isElementNode(b) && !ed.kit.schema.isVoid(b.type)) {
          const rs = blkRects(bEl).filter(
            (r) => y >= r.top - 4 && y <= r.bottom + 4
          );
          if (rs.length && x >= Math.max(...rs.map((r) => r.right)) - 1) {
            return toR(edge() ?? pt);
          }
        }
        return toR(pt);
      }
    }
    const ePt = edge();
    return ePt ? toR(ePt) : orig(raw);
  };
  const stepEndpoint = (
    epIn: Ep,
    oKey: string,
    key: DirKey,
    o?: {
      el?: El;
      fromNative?: boolean;
      prefX?: number;
      shift?: boolean;
      word?: boolean;
    }
  ): { ep: Ep; targetEl?: El | null } | null => {
    const back = key === 'ArrowLeft' || key === 'ArrowUp';
    const vert = key === 'ArrowDown' || key === 'ArrowUp';
    const delta = back ? -1 : 1;
    const outer = N.nk(oKey);
    const fn = Boolean(o?.fromNative);
    const sh = Boolean(o?.shift);
    const px = o?.prefX;
    const txt = (r: string | undefined, pt: Point) => {
      const n = nodeGet(edOf(r), pt.path, r);
      return n && isTextNode(n) ? n.text : '';
    };
    const mk = (pt: Point, t?: Owner, tEl?: El | null) => ({
      ep: epOf(t ?? null, pt, t?.childRoot ?? outer),
      targetEl: tEl,
    });
    if (o?.word && !fn) {
      const curR = epIn.owner?.childRoot ?? outer;
      const atE =
        epIn.point.offset === (back ? 0 : txt(curR, epIn.point).length);
      const base = atE ? stepEndpoint(epIn, oKey, key) : { ep: epIn };
      if (!base) return null;
      const bR = base.ep.owner?.childRoot ?? outer;
      const offset = wordDeleteOffset(
        txt(bR, base.ep.point),
        base.ep.point.offset,
        !back
      );
      return { ep: { ...base.ep, point: { ...base.ep.point, offset } } };
    }
    const { owner, point } = epIn;
    const root = owner?.childRoot ?? outer;
    const idx = point.path[0];
    if (!vert && !fn) {
      const offset = point.offset + delta;
      if (offset >= 0 && offset <= txt(root, point).length) {
        return mk({ offset, path: point.path }, owner);
      }
      if (owner) {
        const lfs = rootLeaves(edOf(root), root);
        const cur = lfs.findIndex((l) => pathEquals(l.path, point.path));
        const nxt = cur !== -1 ? lfs[cur + delta] : undefined;
        if (nxt) {
          return mk(
            { offset: back ? nxt.text.length : 0, path: nxt.path },
            owner
          );
        }
      }
    }
    let target: Owner | undefined = owner;
    let tRoot: string | undefined = root;
    let block = idx + delta;
    let exitEl: El | null = o?.el ?? null;
    let entering = false;
    let first = true;
    while (true) {
      const node = block >= 0 ? blockAt(edOf(tRoot), block, tRoot) : null;
      const ck = flowChild(ed, node);
      if (ck) {
        entering = true;
        target = {
          childRoot: ck,
          ownerPath: [block],
          ownerRoot: tRoot ?? 'main',
        };
        tRoot = ck;
        block = back ? childrenGet(edOf(ck), ck).length - 1 : 0;
        break;
      }
      if (node && (!first || !owner || (vert && !fn))) break;
      first = false;
      if (!target) {
        if (vert && !fn) {
          const edge = bEdge(root, idx, !back);
          if (edge && cmpPt(point, edge) !== 0) return mk(edge, owner);
        }
        return null;
      }
      const par =
        exitEl?.parentElement?.closest<El>('[data-editor="true"]') ?? null;
      exitEl =
        par && N.rootKeyOf(par) === target.ownerRoot
          ? par
          : mEl(ed, target.ownerRoot);
      tRoot = N.nk(target.ownerRoot);
      block = target.ownerPath[0] + delta;
      target =
        tRoot !== undefined
          ? (fOwner(ed, tRoot, exitEl) ?? undefined)
          : undefined;
    }
    const tKey = tRoot ?? 'main';
    const tEl = target ? mEl(ed, tKey, target) : (exitEl ?? mEl(ed, tKey));
    const start = bEdge(tRoot, block, back && (fn || !vert));
    if (!start) return null;
    const text = txt(tRoot, start);
    let pt = start;
    if (o?.word) {
      pt = { ...start, offset: wordDeleteOffset(text, start.offset, !back) };
    } else if (vert && tEl && px !== undefined) {
      pt = colPt(tEl, ed, tRoot, block, px, back) ?? start;
    } else if (fn && sh) {
      pt = {
        ...start,
        offset: Math.max(0, Math.min(text.length, start.offset + delta)),
      };
    } else if (vert && !fn) {
      pt = { offset: Math.min(point.offset, text.length), path: start.path };
    }
    if (fn && sh && !entering && vert && text.length && !cmpPt(start, pt)) {
      pt = back ? (bEdge(tRoot, block, false) ?? pt) : { ...start, offset: 1 };
    }
    return mk(pt, target, tEl);
  };
  const metaJump = (anchor: Ep, up: boolean, shift: boolean) => {
    const docEdge = rootEdge(edOf(undefined), 'main', up ? 'start' : 'end');
    if (!docEdge) return;
    if (shift) projectFocus(anchor, { point: docEdge });
    else collapseTo({ point: docEdge }, 'main');
  };
  const handleKeyDown = (raw: Event) => {
    if (raw.defaultPrevented) return;
    const ev = raw as KeyboardEvent;
    if (!ev.key || port.isComposing() || isComposingKeyEvent(ev)) return;
    if (tElOf(raw.target)?.closest('[data-foreign-surface="external-text"]')) {
      return;
    }
    const { altKey, ctrlKey, key, metaKey, shiftKey } = ev;
    const lo = key.toLowerCase();
    const mod = metaKey || ctrlKey;
    const vert = key === 'ArrowUp' || key === 'ArrowDown';
    const horiz = key === 'ArrowLeft' || key === 'ArrowRight';
    const isArrow = vert || horiz;
    const back = key === 'ArrowLeft' || key === 'ArrowUp';
    const tgt = ev.target;
    const fromEmptySet =
      isArrow &&
      tgt instanceof HTMLElement &&
      tgt.dataset.editorRootStructure === 'set' &&
      !tgt.hasChildNodes() &&
      owned(tgt.parentElement);
    if (!fromEmptySet && !owned(tgt)) return;

    if (key === 'Delete' || key === 'Backspace' || (mod && lo === 'x')) {
      const cur = selectionGet(ed);
      if (cur?.kind === 'text' && (cur.root ?? 'main') === vk) {
        const idx = cur.focus.path[0];
        const node = blockAt(ed, idx, nr);
        const ck = node && firstChild(node);
        if (ck && isSetBlk(ed, node, ck)) selectSetOwner(idx, cur.anchor);
      }
    }
    if (isSetEl(el)) {
      if (!/^(Arrow(Left|Right|Up|Down)|Home|End|PageUp|PageDown)$/.test(key)) {
        return;
      }
      const dom = docSel(doc);
      const fn = dom?.focusNode;
      if (!fn || !el.contains(fn)) return;
      if (
        !dom.isCollapsed &&
        !shiftKey &&
        /^(Arrow(Left|Right)|Home|End)$/.test(key)
      ) {
        return;
      }
      const pt = fromDom(el, blkAt(ed, nr), fn, dom.focusOffset);
      if (!pt) return;
      const end = /Right|Down|End/.test(key);
      const edge = bEdge(nr, pt.path[0], end);
      const vEdge =
        vert &&
        atVertEdge(h.getBlockElement(pt.path[0]), caretClientRect(el), end);
      if (edge && (!cmpPt(pt, edge) || vEdge)) claimEv(ev);
      return;
    }

    const curVs = rProj(ed);
    if (
      (curVs || getSaRoot(ed) === vk) &&
      mod &&
      !altKey &&
      /^[cxv]$/.test(lo)
    ) {
      seedClip();
      if (lo === 'c' && curVs?.viewportBacked) {
        defer(() => {
          if (rProj(ed)?.viewportBacked) clear();
        });
      }
      return;
    }
    const isMetaV = metaKey && !ctrlKey && !altKey && vert;
    const isWordA = horiz && altKey !== ctrlKey && !metaKey;

    if (curVs && !curVs.viewportBacked) {
      const { anchor: anc, focus: focEp } = curVs;
      const { eEp, oKey, oR, sEp } = spanOf(curVs);
      if (isMetaV) {
        claimEv(ev);
        metaJump(anc, key === 'ArrowUp', shiftKey);
        return;
      }
      const lineKey =
        (metaKey && horiz) || (!metaKey && (key === 'End' || key === 'Home'));
      if (shiftKey && !altKey && !ctrlKey && lineKey) {
        claimEv(ev);
        const fO = focEp.owner;
        const edge = bEdge(
          fO?.childRoot ?? oR,
          focEp.point.path[0] ?? 0,
          key === 'ArrowRight' || key === 'End'
        );
        if (edge) projectFocus(anc, epOf(fO ?? null, edge, fO?.childRoot));
        return;
      }
      if (!isWordA && (mod || altKey)) return;
      const isEdit =
        key === 'Backspace' ||
        key === 'Delete' ||
        key === 'Enter' ||
        key.length === 1;
      if (!isWordA && !ro() && isEdit) {
        claimEv(ev);
        const meta =
          key === 'Enter' ? { origin: 'input:crossRootEnter' } : undefined;
        replaceProjected(curVs, key.length === 1 ? key : '', meta);
        return;
      }
      if (!isArrow) return;
      claimEv(ev);
      if (!shiftKey) {
        collapseTo(back ? sEp : eEp, oKey);
        return;
      }
      const prefX = !isWordA && vert ? curVs.preferredX : undefined;
      const stepped = stepEndpoint(focEp, oKey, key, {
        prefX,
        word: isWordA,
      });
      if (!stepped) {
        clear();
        return;
      }
      const nxt = stepped.ep;
      const aO = anc.owner;
      const nO = nxt.owner;
      const cmp = N.cmpEp(anc, nxt);
      const pref = prefX !== undefined ? { preferredX: prefX } : {};
      const cand: Vs = {
        anchor: anc,
        focus: nxt,
        ...pref,
        segments: { backward: cmp > 0 },
      };
      const cross =
        Boolean(aO) !== Boolean(nO) || (Boolean(aO) && !sameOwner(aO, nO));
      if (!cmp || (cross && !extractText(ed, cand).length)) {
        wProj(ed, {
          anchor: anc,
          focus: anc,
          ...pref,
          segments: { backward: false },
        });
        focusRoot(ed, aO?.childRoot ?? oKey, anc.point, aO);
        return;
      }
      if (
        !aO &&
        !nO &&
        !hasFlowInSpan(ed, oR, anc.point.path[0] ?? 0, nxt.point.path[0] ?? 0)
      ) {
        wProj(ed, null);
        setSel(edOf(oR), mkSel(anc.point, nxt.point, oR));
        return;
      }
      projectFocus(anc, nxt, prefX);
      return;
    }

    if (
      mod &&
      !altKey &&
      !shiftKey &&
      lo === 'a' &&
      nr === undefined &&
      hasFlow(ed, nr)
    ) {
      const curSel = selectionGet(ed);
      const sa =
        !curSel || N.nk(selectionRoot(curSel)) === nr ? selectAllVs() : null;
      if (sa) {
        claimEv(ev);
        setSaRoot(ed, vk);
        N.setProjMarker(ed, {
          anchor: sa.anchor,
          focus: sa.focus,
          modelOwned: true,
        });
        setSel(ed, mkSel(sa.anchor.point, sa.focus.point), 'input:selectAll');
        clear();
        S.notifySetSafe(S.getViewSelectionBus().get(model)?.listeners);
        defer(() => {
          if (getSaRoot(ed)) clear();
        });
        return;
      }
    }
    if (!isArrow || ((mod || altKey) && !isMetaV && !isWordA)) return;

    const fCopy = nr === undefined ? N.getFocusedContentRootCopy(ed) : null;
    const childView = fCopy?.childRoot ? rView(ed, fCopy.childRoot) : null;
    const sel =
      selectionGet(ed) ?? (childView ? selectionGet(childView) : null);
    if (sel?.kind !== 'text') return;
    const selRoot = N.nk(sel.root);
    let aRoot: string | undefined = nr;
    let aEl: El = el;
    if (selRoot !== nr) {
      if (nr !== undefined || selRoot === undefined) return;
      const cEl = pEl(ed, selRoot, fCopy?.childRoot === selRoot ? fCopy : null);
      if (!cEl || !el.contains(cEl)) return;
      aRoot = selRoot;
      aEl = cEl;
    }
    const aOwner = aRoot !== undefined ? fOwner(ed, aRoot, aEl) : null;
    const anchorEp = epOf(aOwner, sel.anchor, aRoot);
    if (isMetaV) {
      const hasSc = (k: string) =>
        Boolean(
          ed.kit.shortcuts.get(k)?.length ||
          ed._runtimeShortcuts?.get(k)?.length
        );
      if (
        shiftKey &&
        (hasSc(`Mod+Shift+${key}`) || hasSc(`Meta+Shift+${key}`))
      ) {
        return;
      }
      const oNorm = N.nk(aOwner?.ownerRoot);
      const oBlk = aOwner
        ? nodeGet(edOf(oNorm), aOwner.ownerPath, oNorm)
        : null;
      const inFlow =
        aOwner &&
        aRoot !== undefined &&
        !isSetEl(aEl) &&
        !isSetBlk(ed, oBlk, aRoot, aOwner);
      if (!inFlow && !(aRoot === undefined && hasFlow(ed, undefined))) return;
      claimEv(ev);
      metaJump(anchorEp, key === 'ArrowUp', shiftKey);
      return;
    }

    const aKey = aRoot ?? 'main';
    const delta = back ? -1 : 1;
    const idx = sel.focus.path[0];
    const aEd = edOf(aRoot);
    const edge = bEdge(aRoot, idx, !back);
    if (!edge) return;
    const curBlk = blockAt(aEd, idx, aRoot);
    const curC = curBlk && firstChild(curBlk);
    const onSet = Boolean(curC && isSetBlk(ed, curBlk, curC));
    const caret = vert ? caretClientRect(aEl) : null;
    const atEdge = vert
      ? atVertEdge(blkElOf(aEl, idx), caret, !back)
      : cmpPt(sel.focus, edge) === 0;
    if (!onSet && !atEdge) return;

    const adj = idx + delta;
    const sib = adj < 0 ? null : blockAt(aEd, adj, aRoot);
    const ck = sib ? firstChild(sib) : null;
    const tOwn = ck
      ? { childRoot: ck, ownerPath: [adj], ownerRoot: aKey }
      : null;
    const enteringSet = Boolean(ck && isSetBlk(ed, sib, ck, tOwn));
    if (enteringSet || (onSet && sib && !ck)) {
      const focus = bEdge(aRoot, adj, back && !enteringSet);
      if (!focus) return;
      claimEv(ev);
      if (
        enteringSet &&
        !shiftKey &&
        aEl === el &&
        sib &&
        isObjectBlock(ed, sib)
      ) {
        selectSetOwner(adj);
        return;
      }
      setSel(aEd, mkSel(shiftKey ? sel.anchor : focus, focus, aRoot));
      const slotEl = enteringSet && !shiftKey && ck ? mEl(ed, ck, tOwn) : null;
      if (slotEl && !slotEl.hasChildNodes()) {
        foc(slotEl);
        writeEdSel(slotEl, slotEl, 0, slotEl, 0);
      } else {
        if (fromEmptySet && doc.activeElement !== aEl) foc(aEl);
        wSel(aEd, aKey, aEl, selectionGet(aEd));
      }
      return;
    }
    if (!ck && (sib || !aOwner)) return;
    const stepO = {
      el: aEl,
      fromNative: true,
      prefX: caret?.left,
      shift: shiftKey,
      word: isWordA,
    };
    const stepped = stepEndpoint(
      epOf(aOwner, sel.focus, aRoot),
      aOwner?.ownerRoot ?? aKey,
      key,
      stepO
    );
    if (!stepped) {
      // native-override: prevent caret from escaping outermost cross-root editable boundary
      ev.preventDefault();
      return;
    }
    claimEv(ev);
    if (!shiftKey) {
      const { ep } = stepped;
      focusRoot(
        ed,
        ep.owner?.childRoot ?? ep.point.root ?? 'main',
        ep.point,
        ep.owner,
        stepped.targetEl
      );
    } else projectFocus(anchorEp, stepped.ep, caret?.left);
  };
  const restoreFocusForCommit = (
    k: string,
    forkMap: ReadonlyMap<string, string>
  ) => {
    const prefByR = S.LAST_BY_ROOT.get(model)?.get(k) ?? null;
    const fc = N.getFocusedContentRootCopy(ed) ?? null;
    const rem = (x?: string) =>
      x !== undefined ? (forkMap.get(x) ?? x) : undefined;
    let prefO: CopyRec | null = null;
    if (fc) {
      const remO = rem(fc.ownerRoot);
      if (fc.childRoot === k) {
        prefO = remO !== fc.ownerRoot ? { ...fc, ownerRoot: remO } : fc;
      } else if (rem(fc.childRoot) === k && !prefByR?.isConnected) {
        prefO = { ...fc, childRoot: k, ownerRoot: remO };
      }
    }
    if (prefByR?.isConnected && !N.matchesOwner(ed, prefByR, k)) {
      PENDING_FOCUS.set(model, { ...prefO, rootKey: k, targetEl: prefByR });
      return;
    }
    const tEl = pEl(ed, k, prefO);
    if (!tEl?.isConnected || !N.matchesOwner(ed, tEl, k, prefO)) {
      PENDING_FOCUS.set(model, { ...prefO, rootKey: k, targetEl: null });
      return;
    }
    PENDING_FOCUS.delete(model);
    const tEd = rView(ed, k) ?? model;
    const apply = () => {
      if (disposed || !tEl.isConnected) return;
      const lat = selectionGet(tEd);
      if (lat && selKeyOf(lat) === k) focusWrite(ed, tEd, k, tEl, lat);
    };
    apply();
    defer(() => {
      if (tEl.isConnected) apply();
      else if (selectionGet(model)) restoreFocusForCommit(k, forkMap);
    });
  };
  const handleCrossRootCommit = (commit: Commit, localSel: Sel | null) => {
    const selNow =
      localSel ??
      (commit.selectionAfter?.kind === 'text' ? commit.selectionAfter : null);
    const origin = commit.meta?.origin ?? '';
    const isHist = origin === 'history:undo' || origin === 'history:redo';
    const isRest =
      origin === 'history:undo' && S.RESTORED_VER.get(model) === commit.version;
    const mutated = commit.selectionChanged || commit.docChanged;
    if (mutated && origin !== 'input:selectAll' && getSaRoot(ed)) {
      setSaRoot(ed, null);
      if (!isRest) wProj(ed, null);
      ov.sync();
    }
    const curVs = rProj(ed);
    const keepProj =
      origin === 'input:shiftClick' ||
      origin === 'input:selectAll' ||
      origin.startsWith('input:crossRoot');
    if (
      commit.selectionChanged &&
      !isRest &&
      curVs &&
      !curVs.viewportBacked &&
      !keepProj
    ) {
      wProj(ed, null);
    }
    const selKey = selKeyOf(selNow);
    if (selKey === vk && selNow?.kind === 'node' && isSetEl(el)) clear();
    const created = new Set<string>();
    const deleted = new Set<string>();
    const forkMap = new Map<string, string>();
    let touchesView = false;
    for (const step of commit.steps) {
      if (step.kind === 'rootOp') {
        (step.op === 'create' ? created : deleted).add(step.root);
      } else if (step.kind === 'setProps') {
        const pR = asObject(step.prev?.childRoots);
        const nR = asObject(step.next?.childRoots);
        if (pR && nR) {
          for (const [sn, nv] of Object.entries(nR)) {
            const pv = Object.hasOwn(pR, sn) ? pR[sn] : undefined;
            if (typeof pv === 'string' && typeof nv === 'string' && pv !== nv) {
              forkMap.set(pv, nv);
            }
          }
        }
      }
      if (step.kind !== 'setSelection' && step.kind !== 'setMeta') {
        const rec = step as unknown as { name?: string; root?: string };
        const rawR = rec.root ?? rec.name;
        if ((typeof rawR === 'string' && rawR.length ? rawR : 'main') === vk) {
          touchesView = true;
        }
      }
    }
    if (created.size === 1 && deleted.size === 1) {
      const [cr] = created;
      const [dl] = deleted;
      if (!forkMap.has(dl)) forkMap.set(dl, cr);
    }
    if (isHist && selKey && selKey !== vk && ownFoc(el)) {
      const isChild =
        el.hasAttribute('data-editor-owner-root') ||
        Boolean(fOwner(ed, vk, el));
      const ownedJump =
        selKey !== 'main'
          ? Boolean(fOwner(ed, selKey))
          : vk !== 'main' && isChild;
      if (ownedJump && selNow) restoreFocusForCommit(selKey, forkMap);
      else if (!touchesView) {
        const cl = N.clampSelectionToRoot(
          ed,
          vk,
          S.getSavedRootSelection(ed, vk)
        );
        if (cl) {
          setSel(ed, cl, 'history:preserve-root-selection');
          wSel(ed, vk, el, cl);
        }
      }
    } else if (
      (created.size || deleted.size) &&
      nr === undefined &&
      selNow &&
      selKey &&
      selKey !== 'main'
    ) {
      const a0 = doc.activeElement;
      if (
        !a0?.closest(`${INTERACTIVE},[role="application"]`) ||
        created.has(selKey)
      ) {
        defer(() => {
          const lat = selectionGet(model);
          if (!lat || selKeyOf(lat) !== selKey) return;
          const a = doc.activeElement;
          const onTgt =
            a instanceof HTMLElement &&
            a.getAttribute('data-editor') === 'true' &&
            N.rootKeyOf(a) === selKey;
          if (!onTgt) restoreFocusForCommit(selKey, forkMap);
        });
      }
    } else if (mutated && selNow && selKey === vk) {
      S.saveRootSelection(ed, vk, selNow);
    }
    return selNow;
  };
  const onClip = (kind: 'copy' | 'cut' | 'paste', raw: Event) => {
    if (
      raw.defaultPrevented ||
      !owned(raw.target) ||
      (kind !== 'copy' && ro())
    ) {
      return;
    }
    const ev = raw as ClipboardEvent;
    const vs = rProj(ed);
    const cd = ev.clipboardData;
    if (kind === 'paste') {
      if (!vs || vs.viewportBacked) return;
      // native-override: cross-root projected view selection spans separate roots so model owns paste replacement
      ev.preventDefault();
      replaceProjected(vs, cd?.getData('text/plain') ?? '', {
        origin: 'input:paste',
        tags: ['paste'],
      });
      return;
    }
    const sa =
      (!vs || vs.viewportBacked) && getSaRoot(ed) === vk ? selectAllVs() : null;
    const active = vs && !vs.viewportBacked ? vs : sa;
    if (!active) return;
    // native-override: cross-root projected view selection spans separate roots with no native range
    ev.preventDefault();
    if (cd) {
      if (sa) writeClipboardSelection(ed, cd);
      else {
        const text = extractText(ed, active);
        const content = text
          .split('\n')
          .map((l) => ({ children: [{ text: l }], type: 'paragraph' }));
        const pay = {
          formats: { 'text/plain': text },
          slice: { content, openEnd: 1, openStart: 1 },
          text,
        };
        writeClipboardSlice(ed, cd, pay);
      }
    }
    if (kind === 'copy') {
      defer(() => {
        if (rProj(ed) || getSaRoot(ed)) clear();
      });
    } else if (sa) {
      setSaRoot(ed, null);
      wProj(ed, null);
      ed.tx(
        (tx) =>
          textDelete(tx, {
            at: { anchor: sa.anchor.point, focus: sa.focus.point },
            root: nr,
          }),
        {
          origin: 'input:cut',
        }
      );
      ov.sync();
      if (doc.activeElement !== el) foc(el);
      wSel(ed, vk, el, selectionGet(ed));
    } else replaceProjected(active, '', { origin: 'input:cut' });
  };
  const onBeforeInput = (raw: Event) => {
    if (raw.defaultPrevented || ro() || !owned(raw.target)) return;
    const vs = rProj(ed);
    if (!vs || vs.viewportBacked) return;
    const ev = raw as InputEvent;
    const t = ev.inputType;
    const enter = t === 'insertParagraph';
    if (!enter && t !== 'insertText' && !t.startsWith('delete')) return;
    claimEv(ev);
    const ins =
      t === 'insertText' && typeof ev.data === 'string' ? ev.data : '';
    replaceProjected(
      vs,
      ins,
      enter ? { origin: 'input:crossRootEnter' } : undefined
    );
  };
  const focusChrome = (ev: MouseEvent, t: Element | null) => {
    if (
      ev.defaultPrevented ||
      ro() ||
      !t ||
      !el.contains(t) ||
      nearEd(t) !== el ||
      t.closest(TEXT_SEL)
    ) {
      return;
    }
    const slot = findFlowSlot(el, t);
    if (
      !slot?.sw ||
      !slot.sEd.isContentEditable ||
      slot.sEd.closest('[data-board]')
    ) {
      return;
    }
    // native-override: focus nested flow content root editable when clicking its outer owner chrome
    ev.preventDefault();
    foc(slot.sEd);
    const pt = slotPtByY(ed, slot, ev.clientX, ev.clientY);
    recFocus(ed, slot.sk, slot.sEd);
    if (!pt) return;
    const norm = N.nk(slot.sk);
    const next = collapsedSel(pt, norm);
    const tEd = edOf(norm);
    setSel(tEd, next, 'input:content-root-chrome');
    S.saveRootSelection(ed, slot.sk, next);
    wSel(tEd, slot.sk, slot.sEd, next);
  };
  const onDown = (raw: Event) => {
    const ev = raw as MouseEvent;
    if (ev.defaultPrevented || ev.button !== 0) return;
    const t = tElOf(ev.target);
    if (hasClosestWithin(el, t, INTERACTIVE)) return;
    const hasSet =
      owned(ev.target) &&
      Boolean(el.querySelector('[data-editor-root-structure="set"]'));
    const hit =
      nr === undefined && (hasFlow(ed, nr) || hasSet)
        ? resolveHit(ev.clientX, ev.clientY)
        : null;
    if (!hit) {
      focusChrome(ev, t);
      return;
    }
    if (!ev.shiftKey || ev.altKey || ev.ctrlKey || ev.metaKey) {
      if (getSaRoot(ed)) {
        setSaRoot(ed, null);
        wProj(ed, null);
      } else if (rProj(ed)) {
        wProj(ed, null);
      }
      drag = {
        anchor: hit,
        pending: null,
        started: false,
        x: ev.clientX,
        y: ev.clientY,
      };
      focusChrome(ev, t);
      return;
    }
    const isDir = Boolean(t?.closest(TEXT_SEL));
    const isRight = !isDir && Boolean(hit.isRightOfLine);
    const actEd =
      nearEd(doc.activeElement) ??
      N.getLastFocusedRootEditable(ed)?.editable ??
      null;
    if (isRight && actEd && actEd !== hit.editable) {
      // native-override: collapse selection on Shift+click past line end in another root via model
      ev.preventDefault();
      collapseTo(hit.endpoint, vk, hit.editable);
      drag = null;
      return;
    }
    const prev =
      hit.editable === el && (isDir || isRight) ? selectionGet(ed) : null;
    const prevIdx = prev?.kind === 'text' ? (prev.anchor.path[0] ?? 0) : -1;
    const hitIdx = hit.endpoint.point.path[0] ?? 0;
    const cross =
      prev?.kind === 'text' &&
      (prev.root ?? 'main') === 'main' &&
      hasFlowInSpan(ed, nr, prevIdx, hitIdx, true);
    if (cross) {
      // native-override: handle Shift+click across synced block holder via model
      ev.preventDefault();
      if (isDir) {
        projectFocus({ point: prev.anchor }, { point: hit.endpoint.point });
        setSel(ed, mkSel(prev.anchor, hit.endpoint.point), 'input:shiftClick');
        clear();
      }
      drag = {
        anchor: { editable: el, endpoint: { point: prev.anchor } },
        pending: isRight ? hit : null,
        started: isDir,
        x: ev.clientX,
        y: ev.clientY,
      };
    }
    focusChrome(ev, t);
  };
  const onMove = (raw: Event) => {
    if (!drag) return;
    const ev = raw as PointerEvent;
    if (ev.buttons === 0) {
      drag = null;
      return;
    }
    const { anchor, started } = drag;
    if (!started && Math.hypot(ev.clientX - drag.x, ev.clientY - drag.y) < 4) {
      return;
    }
    const cur = resolveHit(ev.clientX, ev.clientY);
    if (!cur) return;
    const aIdx = anchor.endpoint.point.path[0] ?? 0;
    const cIdx = cur.endpoint.point.path[0] ?? 0;
    const spans =
      anchor.editable === el &&
      cur.editable === el &&
      hasFlowInSpan(ed, nr, aIdx, cIdx, true);
    if (!started && anchor.editable === cur.editable && !spans) return;
    drag.started = true;
    // native-override: replace native drag selection with projected cross-root selection during pointer drag
    ev.preventDefault();
    projectFocus(anchor.endpoint, cur.endpoint);
  };
  const finishDrag = (ev: Event) => {
    const d = drag;
    if (!d) return;
    drag = null;
    if (ev.type === 'pointerup' && d.anchor.editable === el && !d.started) {
      const ch = tElOf(ev.target)?.closest<El>(
        '[data-editor-root-structure="set"]'
      );
      const k = ch ? N.rootKeyOf(ch) : null;
      const o =
        ch && k && k !== 'main' && el.contains(ch)
          ? N.readOwner(ed, ch, k)
          : null;
      if (
        o?.ownerRoot === vk &&
        selectSetOwner(o.ownerPath[0], d.anchor.endpoint.point)
      ) {
        return;
      }
    }
    if (d.pending && !d.started) {
      collapseTo(d.pending.endpoint, vk, d.pending.editable);
    } else if (d.started) {
      clear();
      defer(() => {
        if (rProj(ed)) clear();
      });
    }
  };
  const onSelChange = (raw: Event) => {
    const lPt = (n: Node, o: number) => fromDom(el, blkAt(ed, nr), n, o);
    if (isSetEl(el)) {
      const dom = docSel(doc);
      const aN = dom?.anchorNode;
      if (!dom || !aN || dom.isCollapsed || !el.contains(aN) || !owned(aN)) {
        return;
      }
      const a = lPt(aN, dom.anchorOffset);
      if (!a || h.getBlockElement(a.path[0])?.contains(dom.focusNode)) return;
      const r = readRange(dom);
      if (!r) return;
      const f = bEdge(
        nr,
        a.path[0],
        r.startContainer === aN && r.startOffset === dom.anchorOffset
      );
      if (f) wSel(ed, vk, el, mkSel(a, f, nr));
      return;
    }
    if (nr !== undefined) return;
    if (drag?.started) {
      clear();
      raw.stopImmediatePropagation();
      return;
    }
    const s = doc.getSelection();
    const aN = s?.anchorNode;
    const fN = s?.focusNode;
    if (!s || !aN || !fN || !el.contains(aN) || !el.contains(fN)) return;
    const aEd = nearEd(aN);
    const fEd = nearEd(fN);
    if (!aEd || !fEd || isSetEl(aEd) || (aEd !== el && fEd !== el)) return;
    if (aEd === fEd) {
      if (aEd !== el) return;
      const fEl = tElOf(fN);
      if (fEl?.closest('[data-editor-spacer="true"]')) return;
      const setEl = fEl
        ?.closest<El>('[data-widget-portal="true"]')
        ?.querySelector<El>('[data-editor-root-structure="set"]');
      if (!setEl || !el.contains(setEl)) return;
      const ck = N.rootKeyOf(setEl);
      if (ck === 'main') return;
      const outPt = lPt(aN, s.anchorOffset);
      if (!outPt) return;
      const o = fOwner(ed, ck, setEl);
      const lift = o
        ? bEdge(nr, o.ownerPath[0], outPt.path[0] <= o.ownerPath[0])
        : null;
      if (lift) {
        const next = mkSel(outPt, lift, nr);
        if (!N.sameRootSel(selectionGet(ed), next, vk)) {
          setSel(ed, next, 'input:prose-to-set-lift');
        }
        wSel(ed, vk, el, next);
      }
      return;
    }
    const aOut = aEd === el;
    const cEl = aOut ? fEd : aEd;
    const ck = N.rootKeyOf(cEl);
    if (ck === 'main') return;
    const outPt = lPt(aOut ? aN : fN, aOut ? s.anchorOffset : s.focusOffset);
    const o = outPt ? fOwner(ed, ck, cEl) : null;
    if (!outPt || !o) return;
    if (aOut && isSetEl(cEl)) {
      const lift = bEdge(nr, o.ownerPath[0], outPt.path[0] <= o.ownerPath[0]);
      if (lift) {
        const next = mkSel(outPt, lift, nr);
        setSel(ed, next, 'input:prose-to-set-lift');
        wSel(ed, vk, el, next);
      }
      return;
    }
    const cPt = fromDom(
      cEl,
      blkAt(ed, ck),
      aOut ? fN : aN,
      aOut ? s.focusOffset : s.anchorOffset
    );
    if (!cPt) return;
    const chEp = epOf(o, cPt, ck);
    projectFocus(
      aOut ? { point: outPt } : chEp,
      aOut ? chEp : { point: outPt }
    );
    raw.stopImmediatePropagation();
  };
  const attachRootEvents = () => {
    const ac = new AbortController();
    const unsubOv = S.subProj(ed, ov.sync);
    const win = doc.defaultView;
    const cap = { capture: true, signal: ac.signal };
    for (const k of ['copy', 'cut', 'paste'] as const) {
      el.addEventListener(k, (e) => onClip(k, e), cap);
    }
    el.addEventListener('keydown', handleKeyDown, cap);
    el.addEventListener('beforeinput', onBeforeInput, cap);
    el.addEventListener('mousedown', onDown, cap);
    win?.addEventListener('pointermove', onMove, cap);
    onEv(win, ['pointerup', 'pointercancel'], finishDrag, cap);
    win?.addEventListener('blur', finishDrag, { signal: ac.signal });
    doc.addEventListener('selectionchange', onSelChange, cap);
    if (rProj(ed) || getSaRoot(ed)) ov.sync();

    const { findEventRange, resolveEventRange } = port;
    const resLocal = (raw: unknown) => resolveLocalRange(findEventRange, raw);
    RANGE_BY_EL.set(el, resLocal);
    const del = (orig: (e: unknown) => unknown, raw: unknown) => {
      const tEd = nearEd(
        (raw as { target?: EventTarget | null } | null)?.target ?? null
      );
      const r = tEd && tEd !== el ? RANGE_BY_EL.get(tEd) : undefined;
      return r ? r(raw) : orig(raw);
    };
    Object.assign(port, {
      findEventRange: (e: unknown) => del(findEventRange, e),
      resolveEventRange: (e: unknown) => del(resolveEventRange, e),
    });
    const pend = PENDING_FOCUS.get(model);
    if (
      pend?.rootKey === vk &&
      (pend.targetEl ? pend.targetEl === el : N.matchesOwner(ed, el, vk, pend))
    ) {
      PENDING_FOCUS.delete(model);
      defer(() => {
        if (!el.isConnected) return;
        const lat = selectionGet(ed);
        if (lat && selKeyOf(lat) === vk) focusWrite(ed, ed, vk, el, lat);
      });
    }
    return () => {
      ac.abort();
      ov.clear();
      unsubOv();
      Object.assign(port, { findEventRange, resolveEventRange });
      if (RANGE_BY_EL.get(el) === resLocal) RANGE_BY_EL.delete(el);
    };
  };
  const shouldAct = () =>
    nr !== undefined ||
    Boolean(EDITOR_INTERNALS.get(ed)?.isView) ||
    Object.keys(valueGet(ed).roots ?? {}).length > 0 ||
    S.getMountedRootKeys(ed).size > 1 ||
    rProj(ed) !== null;
  const activate = () => {
    if (!offEv && !disposed) offEv = attachRootEvents();
  };
  if (shouldAct()) activate();
  const unsubR = S.subscribeMountedRoots(ed, () => {
    if (!offEv && shouldAct()) activate();
  });
  const unsubP = S.subProj(ed, () => {
    if (!offEv && rProj(ed)) activate();
  });

  const onFocus = () => {
    if (!ownFoc(el)) return;
    focused = true;
    recFocus(ed, vk, el);
    const cur = selectionGet(ed);
    if (supFocusRestore) {
      if (cur && selKeyOf(cur) === vk) savedSel = cur;
      return;
    }
    if (ptrRef.current) return;
    const shared = (S.ROOT_ELS.get(model)?.get(vk)?.size ?? 0) > 1;
    if (shared && savedSel?.kind === 'text') {
      const cl = N.clampSelectionToRoot(ed, vk, savedSel);
      if (cl?.kind === 'text') {
        if (!N.sameRootSel(cur, cl, vk)) {
          setSel(ed, cl, 'dom:view-focus-restore');
        }
        wSel(ed, vk, el, cl);
        savedSel = cl;
        return;
      }
    }
    if (cur?.kind !== 'text' || (cur.root ?? 'main') !== vk) return;
    const exp = cmpPt(cur.anchor, cur.focus) !== 0;
    if (S.hasDOMSelectionInEl(el, exp)) return;
    if (!offEv && !shared) return h.syncSelectionToDOM?.();
    wSel(ed, vk, el, cur);
    if (exp) {
      defer(() => {
        if (!ownFoc(el)) return;
        const lat = selectionGet(ed);
        const isExp =
          lat?.kind === 'text' &&
          (lat.root ?? 'main') === vk &&
          cmpPt(lat.anchor, lat.focus) !== 0;
        if (isExp && !S.hasDOMSelectionInEl(el, true)) wSel(ed, vk, el, lat);
      });
    }
  };
  const onBlur = () => {
    focused = false;
    const s = selectionGet(ed);
    if (s && selKeyOf(s) === vk) {
      S.saveRootSelection(ed, vk, s);
      savedSel = s;
    }
  };
  let upAc: AbortController | null = null;
  const setDocUp = (on: boolean) => {
    if (ptrRef.current === on) return;
    ptrRef.current = on;
    upAc?.abort();
    upAc = on ? new AbortController() : null;
    if (upAc) {
      onEv(
        doc,
        ['pointerup', 'pointercancel', 'mouseup'],
        () => setDocUp(false),
        { capture: true, signal: upAc.signal }
      );
    }
  };
  const onDownPtr = (raw: Event) => {
    const ev = raw as MouseEvent;
    if (ev.target instanceof HTMLElement && ev.target.tagName === 'BUTTON') {
      for (let x: El | null = ev.target; x && x !== el; x = x.parentElement) {
        if (x.getAttribute('data-widget-content') === 'true') break;
        if (x.getAttribute('data-widget-portal') === 'true') return;
      }
    }
    const tEl = tElOf(ev.target);
    const plainDown =
      ev.type === 'pointerdown' &&
      !ev.shiftKey &&
      owned(ev.target) &&
      !hasClosestWithin(el, tEl, INTERACTIVE) &&
      !(tEl && S.isInsideNonEditableDescendant(el, tEl));
    if (plainDown) recFocus(ed, vk, el);
    if (within(ev.target)) setDocUp(true);
  };

  const origFocus = port.focus;
  if (isNested || !EDITOR_INTERNALS.get(ed)?.parentEditor) {
    Object.assign(port, {
      focus: (o?: { preventScroll?: boolean; root?: string }) =>
        focusPort(ed, el, vk, port, origFocus, o),
    });
  }

  const elAc = new AbortController();
  const sig = { signal: elAc.signal };
  el.addEventListener('focus', onFocus, sig);
  el.addEventListener('blur', onBlur, sig);
  onEv(el, ['pointerdown', 'mousedown'], onDownPtr, {
    capture: true,
    signal: elAc.signal,
  });
  if (nr !== undefined) {
    onEv(el, ['paste', 'drop', 'beforeinput'], (e) => e.stopPropagation(), sig);
  }
  if (focused) {
    recFocus(ed, vk, el);
    if (isNested) h.syncSelectionToDOM?.();
  }
  const offNested = isNested ? attachNestedPluginEvents(el, ed) : undefined;

  const unsubCommit = ed.subscribeCommit((commit: Commit) => {
    const localSel = selectionGet(ed);
    const needsAct =
      !offEv &&
      (commit.steps.some((s) => s.kind === 'rootOp') ||
        (localSel && selKeyOf(localSel) !== vk) ||
        (commit.sessionSwapped && shouldAct()));
    if (needsAct) activate();
    const selNow = offEv ? handleCrossRootCommit(commit, localSel) : localSel;
    const isOwn = Boolean(selNow && selKeyOf(selNow) === vk);
    if (
      !offEv &&
      (commit.selectionChanged || commit.docChanged) &&
      isOwn &&
      selNow
    ) {
      S.saveRootSelection(ed, vk, selNow);
    }
    if (ownFoc(el)) {
      if (isOwn) savedSel = selNow;
    } else if (commit.docChanged && savedSel?.kind === 'text') {
      let reb: Sel | null = savedSel;
      for (const s of commit.steps) if (reb) reb = mapSelection(reb, s);
      if (reb?.kind === 'text') savedSel = reb;
    }
    const o = commit.meta?.origin;
    if (
      (o !== 'history:undo' && o !== 'history:redo') ||
      ro() ||
      !localSel ||
      selKeyOf(localSel) !== vk
    ) {
      return;
    }
    const cur = doc.activeElement;
    const btn =
      isNested && localSel.kind === 'text'
        ? cur
            ?.closest('button,[role="button"]')
            ?.closest<El>('[data-editor="true"]')
        : null;
    const lost =
      (hadOwnFocus?.() ?? focused) &&
      (cur === doc.body || cur === doc.documentElement);
    const fromBtn = Boolean(
      btn &&
      N.getLastFocusedRootEditable(ed)?.editable === el &&
      S.ROOT_ELS.get(model)?.get(vk)?.has(btn)
    );
    if (lost || S.isFocusedSpacerIn(el, cur) || fromBtn) {
      savedSel = localSel;
      focusWrite(ed, ed, vk, el, localSel);
    }
  });

  return () => {
    disposed = true;
    unsubCommit();
    Object.assign(port, { focus: origFocus });
    elAc.abort();
    setDocUp(false);
    unsubR();
    unsubP();
    offEv?.();
    offNested?.();
    unregisterRoot();
  };
}
