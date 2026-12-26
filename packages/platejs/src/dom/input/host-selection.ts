import * as C from '../../core';
import { isIdleEl } from '../dom-tree';
import { isEditableActiveTarget } from '../editing-host';
import { createCompositionLease, setCompositionLease } from '../ime-runtime';
import * as IH from '../input-helpers';
import { getActiveElement } from '../platform';
import * as SW from '../selection-writes';
import * as H from './host-accessors';

export const commitSel = (
  h: H.Host,
  next: C.Selection | null,
  syncForce?: boolean,
  origin = 'dom:selection'
) => {
  h.u.tx((tx) => tx.setSelection(next), { origin, save: false });
  if (syncForce !== undefined) syncSel(h, syncForce);
};

export const txSync = (
  h: H.Host,
  fn: (tx: C.Transaction) => void,
  origin: string,
  force?: boolean
) => {
  h.ds = false;
  const c = h.u.tx(fn, { origin });
  if (c && (!h.ds || force)) syncSel(h, force);
  return !!c;
};

export const semTx = (
  h: H.Host,
  fn: (tx: C.Transaction) => void,
  origin: string,
  merge?: boolean
) => {
  h.ds = false;
  const c = h.u.tx(fn, { merge, origin, tags: ['semantic-command'] });
  if (!h.ds && !h.cm) syncSel(h);
  return c;
};

export const inNodeIme = (h: H.Host) => {
  const dom = h.ih?.isConnected ? H.domSel(h) : null;
  return Boolean(dom?.isCollapsed && h.ih?.contains(dom.anchorNode));
};

const parkNodeIme = (h: H.Host) => {
  const dom = H.domSel(h);
  if (
    dom?.rangeCount &&
    dom.anchorNode?.isConnected &&
    !H.inEditable(h, dom.anchorNode)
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
  host.style.cssText = `${H.IME_STYLE}top:0;opacity:0`;
  if (!inNodeIme(h) && !H.writeDomSel(h, host, 0, host, 0, { force: true })) {
    H.clearNodeIme(h);
  }
};

export const setLease = (
  h: H.Host,
  active: boolean,
  point: C.Point | null = null,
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

export const resetAll = (h: H.Host) => {
  H.clearKey(h);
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
  H.clearNodeIme(h);
  SW.restoreUnlockedInlineVoids(h.e);
  setLease(h, false);
};

export const noteRejected = (h: H.Host, event?: InputEvent) => {
  if (h.ls?.active) return;
  if (!h.cj) h.cj = new Set();
  const rej = h.cj;
  const cur = H.selOf(h);
  if (cur && H.voidCaret(h, cur)) {
    h.cv = true;
    rej.add(cur.focus.path[0]);
  }
  rej.add(H.readSelection(h)?.anchor.path[0] ?? 0);
  const tp = event && H.targetPoints(h, event);
  if (tp) rej.add(tp[0].path[0]).add(tp[1].path[0]);
};

export const finishRejected = (h: H.Host, force = false, restore = true) => {
  const blocks = h.cj;
  const vc = h.cv;
  if (!blocks && !force) return;
  h.cj = null;
  h.cv = false;
  const cur = H.selOf(h);
  const pt = H.readSelection(h)?.anchor;
  const targets = blocks ?? new Set<number>();
  if (pt) targets.add(pt.path[0]);
  if (vc && cur && H.voidCaret(h, cur)) targets.add(cur.focus.path[0]);
  targets.forEach((i) => H.repair(h, i));
  if (H.isNodeSel(H.uSel(h))) H.clearEditableSel(h);
  else if (restore && vc && cur && H.voidCaret(h, cur)) syncSel(h, true, cur);
};

const isInlinePeer = (h: H.Host, p: C.Point, other: C.Point) => {
  const leaf = H.at(h, p.path);
  if (!C.isTextNode(leaf)) return false;
  const pBp = H.bp(h, p.path);
  const pIn = H.inlineAt(h, p);
  for (const fwd of [false, true]) {
    if (p.offset !== (fwd ? leaf.text.length : 0)) continue;
    const n = H.adj(h, p, fwd);
    if (
      n &&
      !IH.comparePoints(n, other) &&
      C.pathEquals(H.bp(h, n.path), pBp) &&
      !C.pathEquals(H.parentOf(n.path), H.parentOf(p.path)) &&
      (pIn || H.inlineAt(h, n))
    ) {
      return true;
    }
  }
  return false;
};

export const syncSel = (
  h: H.Host,
  force?: boolean | 'repaint',
  override?: C.TextSelection | null
) => {
  if (h.z & 1 || h.ls?.active || H.projectedSel(h)) return;
  const current = override ?? H.uSel(h);
  if (h.cj) {
    if (current?.kind === 'node' || (h.cv && H.voidCaret(h, current))) return;
    finishRejected(h);
  }
  if (current?.kind === 'node' || current?.kind === 'grid') {
    h.ss = null;
    if (IH.selectionRoot(current) !== h.r) return;
    if (!(h.z & 2)) h.wake();
    const node = H.isNodeSel(current);
    const focus = node ? IH.nodeFocusTarget(h.e, h.o.nodeSelectionFocus) : null;
    const active = getActiveElement(h.d);
    if (
      focus?.isConnected &&
      focus !== active &&
      !H.ptrPressed(h) &&
      isIdleEl(active, h.d)
    ) {
      focus.focus({ preventScroll: true });
    }
    if (
      node &&
      H.canReplaceNode(h, current) &&
      H.focused(h) &&
      !H.ptrPressed(h)
    ) {
      parkNodeIme(h);
    } else H.clearEditableSel(h);
    return;
  }
  H.clearNodeIme(h);
  const sel = override ?? H.selOf(h);
  if (!sel || (!force && !h.ro && !H.focused(h))) return;
  const a = H.toDom(h, sel.anchor);
  const b = IH.isCollapsedSelection(sel) ? a : H.toDom(h, sel.focus);
  if (!a || !b) return;
  if (
    H.writeDomSel(h, a[0], a[1], b[0], b[1], {
      assoc: sel.focus.assoc,
      backward: IH.comparePoints(sel.anchor, sel.focus) > 0,
      force,
    })
  ) {
    h.an = a[0];
  }
  h.ss = sel;
  H.pinEdge(h, sel);
};

export const canImport = (
  h: H.Host,
  active = getActiveElement(h.d),
  liveDom = H.domSel(h)
) =>
  !H.isForeign(h, active) &&
  (isIdleEl(active, h.d) ||
    isEditableActiveTarget(h.e, active, h.s) ||
    !liveDom?.isCollapsed) &&
  !H.projectedSel(h) &&
  !SW.isVirtualHideSuppressed(h.e);

export const importSel = (h: H.Host, force?: boolean | Event) => {
  if (h.ws || h.ls?.active || h.cj || h.z & 1) return;
  const active = getActiveElement(h.d);
  const liveDom = H.domSel(h);
  SW.restoreUnlockedInlineVoids(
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
  const obs = H.getObs(h);
  const pts = obs.sample();
  if (pts && obs.isSpuriousFocusReset(pts)) {
    syncSel(h, true);
    return;
  }
  const prev = H.selOf(h);
  const changed = obs.readSelection(pts);
  if (force !== true && prev && prev === h.ss && pts && !changed) return;
  const next = H.readSelection(h, pts);
  if (next && !(h.z & 2)) h.wake();
  if (
    !h.ro &&
    isIdleEl(active, h.d) &&
    h.u.lastCommit()?.docChanged &&
    !H.ptrPressed(h) &&
    prev &&
    !IH.isCollapsedSelection(prev) &&
    next &&
    IH.isCollapsedSelection(next)
  ) {
    return;
  }
  if (
    !next &&
    h.ro &&
    prev &&
    !IH.isCollapsedSelection(prev) &&
    !liveDom?.rangeCount &&
    !h.p?.hasPeers()
  ) {
    commitSel(h, null);
  }
  const curSel = H.uSel(h);
  const obj = curSel?.kind === 'node' || curSel?.kind === 'grid';
  if (
    obj &&
    !H.ptrPressed(h) &&
    (typeof force !== 'object' || force.isTrusted) &&
    next &&
    IH.isCollapsedSelection(next)
  ) {
    syncSel(h);
  }
  if (!next || obj) return;
  if (
    h.pn &&
    !H.ptrPressed(h) &&
    prev &&
    IH.isCollapsedSelection(prev) &&
    !IH.comparePoints(prev.focus, h.pn) &&
    IH.isCollapsedSelection(next) &&
    isInlinePeer(h, prev.focus, next.focus)
  ) {
    return;
  }
  const apply = () => {
    if (
      !prev ||
      IH.comparePoints(prev.anchor, next.anchor) ||
      IH.comparePoints(prev.focus, next.focus)
    ) {
      commitSel(h, next);
    }
    h.ss = H.selOf(h);
  };
  if (h.p) h.p.importSelection(next, apply);
  else apply();
};
