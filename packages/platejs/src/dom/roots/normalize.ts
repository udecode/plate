import {
  type Editor,
  isTextNode,
  pathCompare,
  pathEquals,
  type Point,
  type Selection,
  blockAt,
  nodeGet,
  nodeKey,
  nodesPath,
} from '../../core';
import { EDITOR_INTERNALS } from '../../core/commit-pipeline';
import {
  elementReferencesChildRoot as elRefChild,
  findChildRootOwner,
  getBlockBoundaryPointInEditor as blkEdge,
  getRootBoundaryPointInEditor as rootEdge,
} from '../../core/verbs/roots';
import { getMountedViewsForEditor as getViews } from '../drag-registry';
import { isOwnEditableActive } from '../editing-host';
import { comparePoints as cmpPt } from '../input-helpers';
import { fromDOMPoint as fromDom } from '../input/controller';
import { getActiveElement } from '../platform';
import { caretPointFromCoords as caretAt } from '../pointer';
import { toDOMPoint as toDom } from '../reconciler';
import {
  isVirtualHideSuppressed,
  writeDOMSelectionPoints as writeDomPts,
  writeEditableDOMSelection as writeEdSel,
} from '../selection-writes';
import type { MountedBlockSlotView, MountedEditorHandle } from '../types';
import * as S from './state';

type CopyRec = S.FocusedContentRootCopyRecord;
type Ed = Editor;
type El = HTMLElement;
type Ep = S.ProjectedViewSelectionEndpoint;
type Owner = S.ProjectedViewSelectionOwner;
type Sel = Selection;
type Vs = S.ProjectedViewSelection;
type YRect = { bottom: number; height: number; top: number; width: number };

const mOf = S.unwrapParentEditor;
const attr = (el: Element | null | undefined, k: string) =>
  el?.getAttribute(k) ?? null;
export const nk = (r: string | undefined) => (r === 'main' ? undefined : r);
const scRoot = (e: Ed) => nk(EDITOR_INTERNALS.get(e)?.getViewFlags().root);
const actIn = (el: El) =>
  el.isConnected && isOwnEditableActive(el, getActiveElement(el.ownerDocument));

export const edFor = (e: Ed, r: string | undefined) =>
  scRoot(e) !== undefined && scRoot(e) !== nk(r) ? mOf(e) : e;
export const multiEd = (e: Ed) => (scRoot(e) !== undefined ? mOf(e) : e);
export const getRootBoundaryPoint = (e: Ed, k: string, edge: 'end' | 'start') =>
  rootEdge(edFor(e, nk(k)), k, edge);
export const getRootFirstPoint = (e: Ed, r?: string) =>
  getRootBoundaryPoint(e, r ?? 'main', 'start');
export const getRootLastPoint = (e: Ed, r?: string) =>
  getRootBoundaryPoint(e, r ?? 'main', 'end');
export const getBlockFirstPoint = (e: Ed, i: number, r?: string) =>
  blkEdge(edFor(e, r), i, r, 'start');
export const getBlockLastPoint = (e: Ed, i: number, r?: string) =>
  blkEdge(edFor(e, r), i, r, 'end');

export const mountedBlocks = (el: El) => {
  const out: Array<{ el: El; idx: number }> = [];
  let i = 0;
  for (const ch of Array.from(el.children)) {
    if (!(ch instanceof HTMLElement) || ch.style.display === 'none') continue;
    if (
      ch.hasAttribute('data-virtual-spacer') ||
      ch.hasAttribute('data-editor-viewport-boundary')
    ) {
      continue;
    }
    const raw = (ch as El & { __edBlockIdx?: number }).__edBlockIdx;
    out.push({ el: ch, idx: typeof raw === 'number' ? raw : i });
    i += 1;
  }
  return out;
};

export const blockSlotView = (
  el: El,
  h: MountedEditorHandle | undefined,
  blocks?: ReadonlyArray<{ el: El; idx: number }>
) =>
  ({
    getBlockElement: (i: number) =>
      h?.getBlockElement(i) ??
      blocks?.find((b) => b.idx === i)?.el ??
      (el.children[i] as El | undefined) ??
      null,
  }) as unknown as MountedBlockSlotView;

export function clampSelectionToRoot(e: Ed, k: string, sel: Sel | null) {
  if (sel?.kind !== 'text') return null;
  const r = nk(k);
  const ed = edFor(e, r);
  const cl = (p: Point): Point | null => {
    const lf = nodeGet(ed, p.path, r);
    if (!lf || !isTextNode(lf)) return null;
    return {
      offset: Math.max(0, Math.min(p.offset, lf.text.length)),
      path: p.path,
    };
  };
  const a = cl(sel.anchor);
  const f = cl(sel.focus);
  return a && f
    ? { anchor: a, focus: f, kind: 'text' as const, ...(r ? { root: r } : {}) }
    : null;
}

export const getFocusedContentRootCopy = (e: Ed) => {
  const rd = (t: Ed) =>
    (t as { __focusedContentRootCopy?: CopyRec | null })
      .__focusedContentRootCopy;
  return rd(mOf(e)) ?? rd(e);
};

export const cmpEp = (a: Ep, b: Ep) => {
  const ai = a.owner ? (a.owner.ownerPath[0] ?? 0) : (a.point.path[0] ?? 0);
  const bi = b.owner ? (b.owner.ownerPath[0] ?? 0) : (b.point.path[0] ?? 0);
  if (ai !== bi) return ai < bi ? -1 : 1;
  if (Boolean(a.owner) !== Boolean(b.owner)) return a.owner ? 1 : -1;
  const oc =
    a.owner && b.owner ? pathCompare(a.owner.ownerPath, b.owner.ownerPath) : 0;
  return oc || cmpPt(a.point, b.point);
};

export const sameRootSel = (
  a: Sel | null | undefined,
  b: Sel | null | undefined,
  k: string
) => {
  if (a?.kind !== 'text' || b?.kind !== 'text') return false;
  if ((a.root ?? 'main') !== k || (b.root ?? 'main') !== k) return false;
  return !cmpPt(a.anchor, b.anchor) && !cmpPt(a.focus, b.focus);
};

export const nearestByY = <T>(
  items: readonly T[],
  y: number,
  rectOf: (t: T) => YRect
) => {
  let dist = Infinity;
  let item: T | null = null;
  for (const x of items) {
    const r = rectOf(x);
    if (!r.height && !r.width) continue;
    const d = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
    if (d < dist) {
      dist = d;
      item = x;
    }
  }
  return { dist, item };
};

export const lineAtY = <T>(
  items: readonly T[],
  y: number,
  rectOf: (t: T) => DOMRect,
  tol = 4
) => {
  const best = nearestByY(items, y, rectOf).item ?? items[0];
  const r = rectOf(best);
  const midY = (r.top + r.bottom) / 2;
  const line = items.filter((i) => {
    const b = rectOf(i);
    return midY >= b.top - tol && midY <= b.bottom + tol;
  });
  return { line: line.length ? line : [best], midY };
};

function findInAnc<T>(e: Ed, fn: (ed: Ed) => T | undefined) {
  let cur: Ed | undefined = e;
  for (let d = 0; cur && d < 16; d += 1) {
    const hit = fn(cur);
    if (hit !== undefined) return hit;
    const p: Ed | undefined =
      (cur as { editor?: Ed }).editor ??
      EDITOR_INTERNALS.get(cur)?.parentEditor;
    if (!p || p === cur) break;
    cur = p;
  }
  return fn(mOf(e));
}

export const rootKeyOf = (el: El) => {
  const k = 'data-editor-content-root-key';
  return (
    attr(el, 'data-editor-root') ?? attr(el.closest(`[${k}]`), k) ?? 'main'
  );
};

export function readOwner(
  e: Ed,
  el: El | null | undefined,
  ck: string
): Owner | null {
  if (!el) return null;
  const pfx = 'data-editor-content-root-';
  const w = el.closest(`[${pfx}owner-root]`);
  const n = el.parentElement?.closest(
    '[data-editor-node-key],[data-widget-key]'
  );
  const oRoot =
    attr(el, 'data-editor-owner-root') ?? attr(w, `${pfx}owner-root`) ?? 'main';
  const raw =
    attr(el, 'data-editor-owner-path') ??
    attr(el.closest(`[${pfx}owner-path]`), `${pfx}owner-path`);
  let slot =
    attr(el, 'data-editor-owner-slot') ?? attr(w, `${pfx}slot`) ?? undefined;
  const key = attr(n, 'data-editor-node-key') ?? attr(n, 'data-widget-key');
  let path: readonly number[] = (raw ?? '')
    .split(',')
    .map((p) => Number.parseInt(p, 10))
    .filter(Number.isInteger);
  if (key) {
    const oR = nk(oRoot);
    const oEd = edFor(e, oR);
    const same = path.length && String(nodeKey(oEd, path, oR)) === key;
    const live = same ? path : nodesPath(oEd, key, oR);
    const m = live ? elRefChild(nodeGet(oEd, live, oR), ck) : null;
    if (live && m !== null) {
      path = live;
      slot ??= m;
    }
  }
  if (!path.length) return null;
  return {
    childRoot: ck,
    ownerPath: path,
    ownerRoot: oRoot,
    ...(slot ? { slot } : {}),
  };
}

export const findChildRootOwnerInEditor = (e: Ed, ck: string, el?: El | null) =>
  (el && readOwner(e, el, ck)) || findChildRootOwner(multiEd(e), ck);

export function recordFocusedRootEditable(e: Ed, k: string, el: El) {
  const m = mOf(e);
  const rec = { editable: el, rootKey: k };
  S.LAST_FOCUS.set(m, rec);
  if (m !== e) S.LAST_FOCUS.set(e, rec);
  S.initW(S.LAST_BY_ROOT, m, () => new Map()).set(k, el);
  const copy = k === 'main' ? null : findChildRootOwnerInEditor(m, k, el);
  Object.assign(m, { __focusedContentRootCopy: copy });
  if (m !== e) Object.assign(e, { __focusedContentRootCopy: copy });
  S.setLastFocusedModelEditor(m, el.ownerDocument);
}

export const matchesOwner = (e: Ed, el: El, k: string, o?: CopyRec | null) => {
  if (rootKeyOf(el) !== k) return false;
  if (!o?.ownerPath?.length) return true;
  const id = readOwner(e, el, k);
  if (!id || id.ownerRoot !== (o.ownerRoot ?? 'main')) return false;
  return (
    pathEquals(id.ownerPath, o.ownerPath) &&
    (!o.slot || !id.slot || id.slot === o.slot)
  );
};

export function getMountedRootEditable(e: Ed, k: string, o?: CopyRec | null) {
  const set = S.ROOT_ELS.get(mOf(e))?.get(k) ?? S.ROOT_ELS.get(e)?.get(k);
  if (!set?.size) return null;
  let first: El | null = null;
  let last: El | null = null;
  let act: El | null = null;
  for (const el of set) {
    last = el;
    if (!el.isConnected) continue;
    if (o?.ownerPath?.length && matchesOwner(e, el, k, o)) return el;
    if (actIn(el)) {
      if (!o?.ownerPath?.length) return el;
      act ??= el;
    }
    first ??= el;
  }
  return act ?? first ?? last;
}

export const getPreferredMountedRootEditable = (
  e: Ed,
  k: string,
  o?: CopyRec | null
) => {
  const byR = S.LAST_BY_ROOT.get(mOf(e))?.get(k);
  return byR?.isConnected && matchesOwner(e, byR, k, o)
    ? byR
    : getMountedRootEditable(e, k, o);
};

export function getLastFocusedRootEditable(e: Ed) {
  const m = mOf(e);
  const rec = S.LAST_FOCUS.get(m) ?? S.LAST_FOCUS.get(e);
  if (rec?.editable.isConnected) return rec;
  for (const [rootKey, set] of S.ROOT_ELS.get(m) ?? S.ROOT_ELS.get(e) ?? []) {
    for (const el of set) if (actIn(el)) return { editable: el, rootKey };
  }
  return null;
}

export const getMountedRootView = (e: Ed | null | undefined, k: string) =>
  e ? (findInAnc(e, (ed) => S.ROOT_VIEWS.get(ed)?.get(k)) ?? null) : null;
export const getMountedRootViewport = (e: Ed, k: string) =>
  findInAnc(e, (ed) => S.MOUNTED_ROOT_VIEWPORTS.get(ed)?.get(k)?.());

function walkRects(
  rootEl: El,
  skipView: boolean,
  fn: (tn: globalThis.Text, rs: DOMRect[]) => void
) {
  const r = rootEl.ownerDocument.createRange();
  const walk = (n: Node) => {
    if (n.nodeType === 3) {
      const tn = n as globalThis.Text;
      if (!tn.data.length) return;
      r.selectNodeContents(tn);
      const rs = Array.from(r.getClientRects()).filter(
        (x) => x.height > 0 || x.width > 0
      );
      if (rs.length) fn(tn, rs);
      return;
    }
    if (n.nodeType !== 1) return;
    const el = n as El;
    if (el !== rootEl) {
      if (el.getAttribute('data-editor') === 'true') return;
      if (el.hasAttribute('data-foreign-surface')) return;
      if (skipView && el.hasAttribute('data-editor-view-selection')) return;
    }
    for (let c = el.firstChild; c; c = c.nextSibling) walk(c);
  };
  walk(rootEl);
}

export const collectBlockTextClientRects = (el: El) => {
  const out: DOMRect[] = [];
  walkRects(el, false, (_, r) => out.push(...r));
  return out;
};

export function resolveLineEdgePointInEditable(
  e: Ed,
  rk: string,
  el: El,
  x: number,
  y: number
): Point | null {
  const norm = nk(rk);
  const doc = el.ownerDocument;
  const ed = edFor(e, norm);
  type Item = {
    first: DOMRect;
    last: DOMRect;
    rect: DOMRect;
    tn: globalThis.Text;
  };
  const items: Item[] = [];
  walkRects(el, true, (tn, rs) => {
    const first = rs[0];
    const last = rs.at(-1) ?? first;
    for (const rect of rs) items.push({ first, last, rect, tn });
  });
  if (!items.length) {
    const r = el.getBoundingClientRect();
    return getRootBoundaryPoint(
      e,
      rk,
      x <= r.left + r.width / 2 ? 'start' : 'end'
    );
  }
  const { line, midY } = lineAtY(items, y, (i) => i.rect);
  let left = line[0];
  let right = line[0];
  for (const c of line) {
    if (c.rect.left < left.rect.left) left = c;
    if (c.rect.right > right.rect.right) right = c;
  }
  const edgeOff = (it: Item, end: boolean) => {
    const n = it.tn.data.length;
    if (it.rect === (end ? it.last : it.first)) return end ? n : 0;
    const r = doc.createRange();
    for (let i = end ? n - 1 : 0; end ? i >= 0 : i < n; i += end ? -1 : 1) {
      r.setStart(it.tn, i);
      r.setEnd(it.tn, i + 1);
      const b = r.getBoundingClientRect();
      const m = (b.top + b.bottom) / 2;
      if (m >= it.rect.top - 2 && m <= it.rect.bottom + 2) {
        return end ? i + 1 : i;
      }
    }
    return end ? n : 0;
  };
  let dn: Node | null = null;
  let dOff = 0;
  if (x <= left.rect.left || x >= right.rect.right) {
    const end = x >= right.rect.right;
    const it = end ? right : left;
    dn = it.tn;
    dOff = edgeOff(it, end);
  } else {
    const hit = caretAt(doc, x, midY, el);
    if (hit && el.contains(hit.node)) {
      dn = hit.node;
      dOff = hit.offset;
    }
  }
  const blk = (i: number) => blockAt(ed, i, norm);
  const pt = dn && el.contains(dn) ? fromDom(el, blk, dn, dOff) : null;
  return (
    pt ?? getRootBoundaryPoint(e, rk, x <= left.rect.left ? 'start' : 'end')
  );
}

export function setProjMarker(e: Ed, next: unknown) {
  const m = mOf(e);
  Object.assign(m, { __projectedViewSelection: next });
  if (e !== m) Object.assign(e, { __projectedViewSelection: next });
  for (const v of S.ROOT_VIEWS.get(m)?.values() ?? []) {
    if (v !== m) Object.assign(v, { __projectedViewSelection: next });
  }
}

export function writeProjectedViewSelection(e: Ed, next: Vs | null) {
  const entry = S.initW(S.getViewSelectionBus(), mOf(e), () => ({
    listeners: new Set<() => void>(),
    value: null,
  }));
  entry.value = next;
  setProjMarker(e, next);
  S.notifySetSafe(entry.listeners);
}

export function writeSelectionToMountedEditable(
  e: Ed,
  k: string,
  el: El,
  sel: Sel | null
): boolean {
  if (sel?.kind !== 'text' || !el.isConnected || (sel.root ?? 'main') !== k) {
    return false;
  }
  const norm = nk(k);
  const dom = S.getDocumentSelection(el.ownerDocument);
  if (!dom) return false;
  const ed = edFor(e, norm);
  const h = S.MOUNTED_HANDLE_BY_EDITABLE.get(el);
  const eq = sameRootSel(ed.state.selection, sel, k);
  const proj = S.readProjectedViewSelection(ed);
  const sup = isVirtualHideSuppressed(el);
  const bypass = Boolean(sup || (proj && !cmpEp(proj.anchor, proj.focus)));
  if (!bypass) {
    if (typeof h?.syncSelectionToDOM === 'function') {
      h.syncSelectionToDOM(undefined, true, eq ? undefined : sel);
      return true;
    }
    const mv = eq ? getViews(ed).find((v) => v.editable === el) : null;
    if (typeof mv?.syncSelectionToDOM === 'function') {
      (mv.syncSelectionToDOM as (t?: undefined, f?: boolean) => void)(
        undefined,
        true
      );
      return true;
    }
  }
  const sv = blockSlotView(el, h);
  const blk = (i: number) => blockAt(ed, i, norm);
  const a = toDom(sv, sel.anchor, null, blk);
  const f = toDom(sv, sel.focus, null, blk);
  if (!a?.[0].isConnected || !f?.[0].isConnected) return false;
  if (!el.contains(a[0]) || !el.contains(f[0])) return false;
  const backward = cmpPt(sel.anchor, sel.focus) > 0;
  try {
    const opts = {
      backward,
      foreignSurfaces: h?.foreignSurfaces,
      resetRanges: true,
    };
    if (!writeEdSel(el, a[0], a[1], f[0], f[1], opts)) {
      writeDomPts(dom, a[0], a[1], f[0], f[1], {
        backward,
        doc: el.ownerDocument,
      });
    }
    return true;
  } catch {
    return false;
  }
}
