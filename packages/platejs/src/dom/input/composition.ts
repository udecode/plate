import { pathEquals, type Point } from '../../core';
import { setCompositionLease, syncCompositionPin } from '../ime-runtime';
import { isCollapsedSelection } from '../input-helpers';
import { restoreUnlockedInlineVoids } from '../selection-writes';
import * as C from './core.internal';
import type { InputCore } from './core.internal';
import { handleSpecialEdit, runEdit, runInsert } from './edit-ops';
import { firstBlockLeaf } from './model-edit';

const IME_HOST_STYLE = 'position:fixed;pointer-events:none;';

export const inNodeIme = (c: InputCore) => {
  const dom = c.imeHost?.isConnected ? C.domSel(c) : null;
  return Boolean(dom?.isCollapsed && c.imeHost?.contains(dom.anchorNode));
};

export const parkNodeIme = (c: InputCore) => {
  const dom = C.domSel(c);
  if (
    dom?.rangeCount &&
    dom.anchorNode?.isConnected &&
    !C.inEditable(c, dom.anchorNode)
  ) {
    return;
  }
  let host = c.imeHost;
  if (host?.parentNode !== c.el || host.textContent) {
    host?.remove();
    host = c.doc.createElement('span');
    host.setAttribute('data-editor-root-chrome-ignore', 'true');
    host.setAttribute('data-editor-node-selection-ime', 'true');
    host.appendChild(c.doc.createElement('br'));
    c.el.appendChild(host);
    c.imeHost = host;
  }
  host.style.cssText = `${IME_HOST_STYLE}top:0;opacity:0`;
  if (
    host &&
    !inNodeIme(c) &&
    !C.writeDomSel(c, host, 0, host, 0, { force: true })
  ) {
    C.clearNodeIme(c);
  }
};

export const setLease = (
  c: InputCore,
  active: boolean,
  point: Point | null = null,
  mode: 'node' | 'text' = 'text'
) => {
  c.cBuf = '';
  c.cData = '';
  if (active) {
    c.cRej = null;
    c.cRejVoid = false;
  }
  setCompositionLease(c.lease, c.sv, active, point, mode);
};

export const resetAll = (c: InputCore) => {
  C.clearKey(c);
  c.cDef.clear();
  c.cRej = null;
  c.cRejVoid = false;
  c.cPend = null;
  c.cBuf = '';
  c.cData = '';
  C.clearNodeIme(c);
  c.nIns = null;
  c.nDel = undefined;
  c.dragSrc = undefined;
  c.pFoc = 0;
  c.pin = null;
  restoreUnlockedInlineVoids(c.el);
  setLease(c, false);
};

export const noteRejected = (c: InputCore, event?: InputEvent) => {
  if (c.lease.active) return;
  c.lease.phase = 'rejected';
  c.cRej ??= new Set();
  const cur = C.selection(c);
  if (cur && C.isVoidCaret(c, cur)) {
    c.cRejVoid = true;
    c.cRej.add(cur.focus.path[0]);
  }
  c.cRej.add(C.readSelection(c)?.anchor.path[0] ?? 0);
  const tp = event && C.targetPoints(c, event);
  if (tp) c.cRej.add(tp[0].path[0]).add(tp[1].path[0]);
};

export const finishRejected = (c: InputCore, force = false, restore = true) => {
  const blocks = c.cRej;
  const vc = c.cRejVoid;
  if (!blocks && !force) return;
  c.cRej = null;
  c.cRejVoid = false;
  if (!c.lease.active) c.lease.phase = 'idle';
  const cur = C.selection(c);
  const pt = C.readSelection(c)?.anchor;
  const targets = blocks ?? new Set<number>();
  if (pt) targets.add(pt.path[0]);
  if (vc && cur && C.isVoidCaret(c, cur)) targets.add(cur.focus.path[0]);
  targets.forEach((i) => C.repair(c, i));
  if (c.ed.state.selection?.kind === 'node') C.clearEditableSel(c);
  else if (restore && vc && cur && C.isVoidCaret(c, cur)) {
    c.sync(undefined, true, cur);
  }
};

export const startComposition = (c: InputCore, event: Event) => {
  if (c.ro || c.lease.active) return;
  const currentSel = c.ed.state.selection;
  if (currentSel?.kind === 'node') {
    if (!C.canReplaceNode(c, currentSel)) {
      noteRejected(c, event as InputEvent);
      return;
    }
    const idx = currentSel.paths[0]?.[0] ?? 0;
    if (c.mobile) c.kb?.reveal();
    setLease(c, true, { offset: 0, path: [idx, 0] }, 'node');
    if (inNodeIme(c) && c.imeHost) {
      const r = c.sv.getBlockElement(idx)?.getBoundingClientRect();
      c.imeHost.style.cssText = `${IME_HOST_STYLE}left:${r?.left ?? 0}px;top:${r?.top ?? 0}px`;
      for (const p of currentSel.paths) {
        const b = p.length === 1 ? c.sv.getBlockElement(p[0]) : null;
        if (b) {
          b.style.opacity = '0';
          c.imeHid.push(b);
        }
      }
    }
    return;
  }
  const current = C.selection(c);
  if (C.isVoidCaret(c, current)) {
    noteRejected(c, event as InputEvent);
    return;
  }
  c.cPend = current && !isCollapsedSelection(current) ? current : null;
  c.cRep = Boolean(
    c.cPend &&
    event.isTrusted &&
    !pathEquals(c.cPend.anchor.path, c.cPend.focus.path) &&
    runEdit(c, c.cPend, '', 'input:compositionStart')
  );
  if (c.cRep) c.cPend = null;
  const p = C.activeSel(c)?.focus ?? firstBlockLeaf(c.blk(0), [0]);
  if (!p) return;
  if (c.mobile) c.kb?.reveal();
  setLease(c, true, p, 'text');
};

export const endComp = (c: InputCore, extra: number[], commit?: () => void) => {
  const stale = new Set([...c.cDef, ...extra]);
  resetAll(c);
  c.cEnd = Date.now();
  commit?.();
  stale.forEach((i) => C.repair(c, i));
  c.sync(undefined, true);
};

export const finishComp = (c: InputCore, event: Event) => {
  if (!c.lease.active) {
    if (c.cRej || c.ed.state.selection?.kind === 'node') {
      finishRejected(c, true);
    }
    return;
  }
  const rawData = (event as CompositionEvent).data;
  const data = rawData === '' ? c.cData : (rawData ?? c.cBuf);
  const current = c.ed.state.selection;
  const sel =
    c.cPend ??
    (c.lease.startPoint ? c.rng(c.lease.startPoint) : C.selection(c));
  c.cPend = null;
  c.cTerm = data;
  endComp(
    c,
    [
      c.lease.blockIndex >= 0 ? c.lease.blockIndex : (sel?.focus.path[0] ?? -1),
      C.readSelection(c)?.anchor.path[0] ?? -1,
    ],
    data
      ? current?.kind === 'node'
        ? () =>
            handleSpecialEdit(c, event, current, null, 'compositionEnd', data)
        : sel
          ? () => runInsert(c, sel, data, 'input:compositionEnd')
          : undefined
      : undefined
  );
};

export const onCompUpdate = (c: InputCore, ev: Event) => {
  if (c.cRej) noteRejected(c);
  else c.cBuf = (ev as CompositionEvent).data;
};

export const afterCommitComp = (c: InputCore) => {
  if (!c.lease.active) return;
  const target = c.lease.blockIndex;
  c.cDef.delete(target);
  const stale = [...c.cDef];
  c.cDef.clear();
  if (target < 0 || !c.sv.isPinned?.(target, 'composition') || stale.length) {
    syncCompositionPin(c.sv, target);
  }
  stale.forEach((i) => C.repair(c, i));
};
