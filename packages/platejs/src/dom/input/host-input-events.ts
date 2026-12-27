import * as C from '../../core';
import { EDITOR_INTERNALS } from '../../core/commit-pipeline';
import { isString } from '../../core/plugin-utils';
import { isTextDOM } from '../dom-tree';
import * as IH from '../input-helpers';
import { deletionTarget } from '../motion';
import { writeDOMSelectionPoints } from '../selection-writes';
import * as H from './host-accessors';
import * as DC from './host-delete-comp';
import * as EO from './host-edit-ops';
import * as HS from './host-selection';
import { getDeco } from './points';

export const onBeforeInput: H.EvFn = (h, raw) => {
  const ev = raw as InputEvent;
  const type = ev.inputType;
  h.wn = null;
  if (H.dp(ev) || H.foreignEv(h, ev)) return;
  if (
    type === 'insertText' &&
    isString(ev.data) &&
    !ev.isComposing &&
    !h.ct &&
    !h.p &&
    EO.tryArmWitness(h, ev, ev.data)
  ) {
    return;
  }
  const isComp = type.includes('Composition');
  if (!ev.isComposing && type && !isComp) {
    if (h.ls?.active) DC.endComp(h, [h.ls.blockIndex]);
    if (h.cj) HS.finishRejected(h);
  }
  if (type === 'insertFromPaste' && h.tr) {
    H.prevent(ev);
    if (ev.isTrusted) h.tr.onBeforePaste?.();
    return;
  }
  const current = H.uSel(h);
  const terminal = h.ct;
  h.ct = null;
  if (!h.ls?.active && !H.isNodeSel(current)) h.p?.claim();
  if (!h.ro && !h.ls?.active && H.isNodeSel(current) && isComp) {
    DC.startComp(h, ev);
    if (!h.ls?.active) {
      H.prevent(ev);
      return;
    }
  }
  if (
    h.ro ||
    (current?.kind === 'text' && H.locked(h, current)) ||
    (!h.ls?.active &&
      (type === 'insertFromComposition' ||
        (!type && terminal && ev.data === terminal)))
  ) {
    H.prevent(ev);
    return;
  }
  if (type === 'historyUndo' || type === 'historyRedo') {
    H.prevent(ev);
    EO.runHistory(h, type === 'historyRedo');
    return;
  }
  if (!h.ls?.active) {
    const active = H.focused(h);
    const nonVoid =
      current?.kind === 'text' && !H.hasAnc(h, current.focus, false);
    if (
      !h.v.isVirtualized &&
      h.e.isConnected &&
      (h.an || active) &&
      nonVoid &&
      !H.domSel(h)?.rangeCount
    ) {
      return;
    }
    if (
      active &&
      !EDITOR_INTERNALS.get(h.u)?.getStoredMarks?.() &&
      !H.feats(h).requireModelInput?.(h.u) &&
      (!current || nonVoid)
    ) {
      HS.importSel(h);
    }
  }
  const sel = H.activeSel(h);
  if (
    H.voidCaret(h, sel) &&
    (isComp || /^insert(?!Paragraph$|LineBreak$)/.test(type))
  ) {
    H.prevent(ev);
    if (isComp) HS.noteRejected(h, ev);
    return;
  }
  if (type === 'insertCompositionText' || type === 'deleteCompositionText') {
    if (!h.ls?.active) HS.setLease(h, true, sel?.focus ?? null);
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
      (H.feats(h).applyModelEdit || current?.kind === 'node') &&
      /^(?:delete|insert)/.test(type)
    ) {
      DC.handleSpecialEdit(h, ev, current, null, type, ev.data ?? '');
    }
    return;
  }
  if (type === 'insertText' && !ev.cancelable) {
    h.ni = sel;
    return;
  }
  const collapsed = IH.isCollapsedSelection(sel);
  if (type.startsWith('delete')) {
    const tp =
      collapsed && !h.un && /^delete(?:Content|Word)|Line/.test(type)
        ? H.targetPoints(h, ev)
        : null;
    const r =
      tp &&
      IH.comparePoints(tp[0], tp[1]) &&
      !(
        tp[0].path.length !== tp[1].path.length &&
        type.startsWith('deleteContent')
      ) &&
      EO.isSameBlockOrAndroid(h, sel, tp, true)
        ? H.rng(h, tp[0], tp[1])
        : null;
    const target =
      r && !H.locked(h, r) ? deletionTarget(r, type, (p) => H.at(h, p)) : null;
    H.prevent(ev);
    if (target) {
      if (ev.cancelable) DC.runRemove(h, target, type);
      else h.nd = () => DC.runRemove(h, target, type);
    } else if (
      h.un &&
      (type === 'deleteContentBackward' || type === 'deleteWordBackward')
    ) {
      H.clearKey(h);
      h.pd = () => {
        H.clearKey(h);
        if (!(h.z & 1) && !h.ro && H.selOf(h) === sel) {
          DC.runRemove(h, sel, type);
        }
      };
      h.tm = setTimeout(h.pd, 80);
    } else DC.runRemove(h, sel, type);
  } else if (type.startsWith('insert')) {
    if (type === 'insertParagraph' || type === 'insertLineBreak') {
      DC.runInsertBreak(h, sel, type === 'insertLineBreak', ev);
      return;
    }
    H.prevent(ev);
    if (type === 'insertTranspose' && collapsed) {
      const { offset, path } = sel.focus;
      const leaf = H.at(h, path);
      if (!C.isTextNode(leaf) || offset < 1 || leaf.text.length < 2) return;
      const step = (o: number, f: boolean) => IH.codePointStep(leaf.text, o, f);
      const end = Math.min(offset + step(offset, true), leaf.text.length);
      const mid = end - step(end, false);
      const start = mid - step(mid, false);
      EO.runEdit(
        h,
        H.rng(h, { offset: start, path }, { offset: end, path }),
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
    const tp = H.targetPoints(h, ev);
    const replace =
      tp &&
      (rep ||
        (EO.isSameBlockOrAndroid(h, sel, tp) &&
          collapsed &&
          (IH.comparePoints(tp[0], tp[1]) ||
            (C.pathEquals(tp[0].path, sel.focus.path) && !ev.isTrusted))))
        ? H.rng(h, tp[0], tp[1])
        : sel;
    if (rep) {
      if (!EO.runEdit(h, replace, data as string, 'dom:autocorrect')) {
        H.repair(h, replace.focus.path[0] ?? 0);
      }
    } else {
      EO.runInsert(
        h,
        replace,
        data as string,
        type === 'insertText' ? undefined : type
      );
    }
  }
};

export const onInput: H.EvFn = (h, ev) => {
  if (H.foreignEv(h, ev)) return;
  const w = h.wn;
  if (w) {
    h.wn = null;
    const { offset: off, path } = w.sel.focus;
    const bi = path[0];
    const dom = H.domSel(h);
    const nextOff = off + w.data.length;
    const sameDom = () => w.tn.isConnected && w.tn.data === w.exp;
    const matched =
      sameDom() &&
      H.bel(h, bi)?.contains(w.tn) &&
      dom?.isCollapsed &&
      dom.anchorNode === w.tn &&
      dom.anchorOffset === nextOff;
    if (matched) {
      h.cm = true;
      let ok = false;
      try {
        ok = Boolean(EO.runInsert(h, w.sel, w.data, 'input:insertText', true));
      } finally {
        h.cm = false;
      }
      const curLeaf = H.at(h, path);
      const curSel = H.selOf(h);
      if (ok && C.isTextNode(curLeaf) && curLeaf.text === w.exp && sameDom()) {
        if (
          curSel &&
          IH.isCollapsedSelection(curSel) &&
          C.pathEquals(curSel.focus.path, path) &&
          curSel.focus.offset === nextOff
        ) {
          h.ss = curSel;
          h.an = w.tn;
          H.pinEdge(h, curSel);
          H.getObs(h).readSelection({
            anchor: [w.tn, nextOff],
            focus: [w.tn, nextOff],
          });
          if (h.z & 4) H.scrollVv(h);
        } else HS.syncSel(h, true);
        return;
      }
      if (ok && !sameDom()) return;
    }
    H.repair(h, bi);
    if (!matched) {
      const fb = (ev as InputEvent).data || w.data;
      if (fb) EO.runInsert(h, w.sel, fb);
    }
    HS.syncSel(h, true);
    return;
  }
  if (h.cj) {
    HS.noteRejected(h);
    const cur = h.cv ? H.selOf(h) : null;
    if (cur && H.voidCaret(h, cur)) {
      h.cj.forEach((i) => H.repair(h, i));
      const p = H.toDom(h, cur.anchor);
      if (p) H.writeDomSel(h, p[0], p[1], p[0], p[1], { force: true });
    }
    return;
  }
  if (h.ls?.active) {
    if (H.uSel(h)?.kind === 'node') return;
    const dom = H.domSel(h);
    const tn = dom?.anchorNode;
    if (isTextDOM(tn) && dom?.isCollapsed && h.cb && H.inEditable(h, tn)) {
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
        !EO.runInsert(h, pending, data) ||
        H.feats(h).requireModelInput?.(h.u)
      ) {
        H.repair(h, pending.focus.path[0]);
      }
    } finally {
      h.cm = false;
    }
    return;
  }
  const sel = H.selOf(h);
  if (sel && H.voidCaret(h, sel)) {
    if (isComposing) HS.noteRejected(h, ev as InputEvent);
    else {
      H.repair(h, sel.focus.path[0]);
      HS.syncSel(h, true);
    }
    return;
  }
  const det = (el: HTMLElement | null | false) =>
    Boolean(el && !h.e.contains(el));
  if (
    C.blockCount(h.u, h.r) > 0 &&
    (det(sel && H.bel(h, sel.focus.path[0])) ||
      det(H.bel(h, 0)) ||
      (h.v.getMountedCount() > 0 && !h.e.childElementCount))
  ) {
    h.v.mountAll(
      C.childrenGet(h.u, h.r),
      (n) => C.nodeKey(h.u, n, h.r) ?? (0 as unknown as C.NodeKey),
      C.chunksGet(h.u, h.r)
    );
    if (!h.ro && sel && !isComposing) {
      if (inputType.startsWith('delete')) DC.runRemove(h, sel, inputType);
      else if (inputType === 'insertText' && data) {
        EO.runEdit(h, sel, data, 'input:insertText');
      }
    }
    HS.syncSel(h, true);
    return;
  }
  if (!sel || isComposing || inputType !== 'insertText' || !data) return;
  const dom = H.domSel(h);
  const leaf = H.at(h, sel.focus.path);
  const li = (dom?.focusOffset ?? 0) - data.length;
  const sb = getDeco()?.slice(dom?.focusNode);
  const raw = C.isTextNode(leaf)
    ? leaf.text.slice(sb?.[0] ?? 0, sb?.[1])
    : null;
  if (
    isTrusted ||
    (raw !== null &&
      li >= 0 &&
      dom?.focusNode?.nodeValue === raw.slice(0, li) + data + raw.slice(li))
  ) {
    const ok = EO.runEdit(
      h,
      isTrusted ? sel : H.rng(h, { ...sel.focus, offset: (sb?.[0] ?? 0) + li }),
      data,
      'input:insertText'
    );
    if (!ok || !isTrusted) {
      H.repair(h, sel.focus.path[0]);
      HS.syncSel(h);
    }
  }
};
