import {
  blockCount,
  childrenGet,
  chunksGet,
  isTextNode,
  type NodeKey,
  nodeKey,
  pathEquals,
  type Point,
} from '../../core';
import { EDITOR_INTERNALS } from '../../core/commit-pipeline';
import { isTextDOM } from '../dom-tree';
import {
  codePointStep,
  comparePoints,
  isCollapsedSelection,
} from '../input-helpers';
import { deletionTarget } from '../motion';
import { writeDOMSelectionPoints } from '../selection-writes';
import {
  endComp,
  finishRejected,
  noteRejected,
  setLease,
  startComposition,
} from './composition';
import * as C from './core.internal';
import type { InputCore } from './core.internal';
import {
  handleSpecialEdit,
  runEdit,
  runHistory,
  runInsert,
  runInsertBreak,
  runRemove,
} from './edit-ops';
import { getDeco } from './points';

export function handleBeforeInput(c: InputCore, raw: Event) {
  const event = raw as InputEvent;
  const type = event.inputType;
  if (event.defaultPrevented || C.isForeignEv(c, event)) return;
  if (!event.isComposing && type && !type.includes('Composition')) {
    if (c.lease.active) endComp(c, [c.lease.blockIndex]);
    if (c.cRej) finishRejected(c);
  }
  if (type === 'insertFromPaste' && c.tr) {
    C.prevent(event);
    if (event.isTrusted) c.tr.onBeforePaste?.();
    return;
  }
  const current = c.ed.state.selection;
  const terminal = c.cTerm;
  c.cTerm = null;
  if (!c.lease.active && current?.kind !== 'node') c.peers?.claim();
  if (
    !c.ro &&
    !c.lease.active &&
    current?.kind === 'node' &&
    type.includes('Composition')
  ) {
    startComposition(c, event);
    if (!c.lease.active) {
      C.prevent(event);
      return;
    }
  }
  if (
    c.ro ||
    (current?.kind === 'text' && C.locked(c, current)) ||
    (!c.lease.active &&
      (type === 'insertFromComposition' ||
        (!type && terminal && event.data === terminal)))
  ) {
    C.prevent(event);
    return;
  }
  if (type === 'historyUndo' || type === 'historyRedo') {
    C.prevent(event);
    runHistory(c, type === 'historyRedo');
    return;
  }
  if (!c.lease.active) {
    const active = C.isFocused(c);
    const nonVoid = current?.kind === 'text' && !C.voidAt(c, current.focus);
    if (
      !c.sv.isVirtualized &&
      c.el.isConnected &&
      (c.anc || active) &&
      nonVoid &&
      !C.domSel(c)?.rangeCount
    ) {
      return;
    }
    if (
      active &&
      !EDITOR_INTERNALS.get(c.ed)?.getStoredMarks?.() &&
      !C.feats(c).requireModelInput?.(c.ed) &&
      (!current || nonVoid)
    ) {
      c.imp();
    }
  }
  const sel = C.activeSel(c);
  if (
    C.isVoidCaret(c, sel) &&
    (type.includes('Composition') ||
      /^insert(?!Paragraph$|LineBreak$)/.test(type))
  ) {
    C.prevent(event);
    if (type.includes('Composition')) noteRejected(c, event);
    return;
  }
  if (type === 'insertCompositionText' || type === 'deleteCompositionText') {
    if (!c.lease.active) setLease(c, true, sel?.focus ?? null);
    c.cBuf = type.startsWith('d') ? '' : (event.data ?? '');
    return;
  }
  if (c.lease.active) {
    if (
      (type === 'insertFromComposition' || type === 'insertText') &&
      event.data != null
    ) {
      c.cBuf = event.data;
      c.cData = event.data;
    }
    return;
  }
  if (!sel || (current && current.kind !== 'text')) {
    if (
      (C.feats(c).applyModelEdit || current?.kind === 'node') &&
      /^(?:delete|insert)/.test(type)
    ) {
      handleSpecialEdit(c, event, current, null, type, event.data ?? '');
    }
    return;
  }
  if (type === 'insertText' && !event.cancelable) {
    c.nIns = sel;
    return;
  }
  const sameBlock = (tp: readonly [Point, Point], matchAnchor = false) =>
    pathEquals(c.bp(tp[0].path), c.bp(tp[1].path)) ||
    (c.android &&
      !c.ed.lastCommit()?.docChanged &&
      (!matchAnchor || !comparePoints(tp[0], sel.anchor)));
  const collapsed = isCollapsedSelection(sel);
  if (type.startsWith('delete')) {
    const tp =
      collapsed && !c.unid && /^delete(?:Content|Word)|Line/.test(type)
        ? C.targetPoints(c, event)
        : null;
    const r =
      tp &&
      comparePoints(tp[0], tp[1]) &&
      !(
        tp[0].path.length !== tp[1].path.length &&
        type.startsWith('deleteContent')
      ) &&
      sameBlock(tp, true)
        ? c.rng(tp[0], tp[1])
        : null;
    const target = r && !C.locked(c, r) ? deletionTarget(r, type, c.at) : null;
    C.prevent(event);
    if (target) {
      if (event.cancelable) runRemove(c, target, type);
      else c.nDel = () => runRemove(c, target, type);
    } else if (
      c.unid &&
      (type === 'deleteContentBackward' || type === 'deleteWordBackward')
    ) {
      C.clearKey(c);
      c.pDel = () => {
        C.clearKey(c);
        if (!c.dead && !c.ro && C.selection(c) === sel) runRemove(c, sel, type);
      };
      c.tmr = setTimeout(c.pDel, 80);
    } else runRemove(c, sel, type);
  } else if (type.startsWith('insert')) {
    if (type === 'insertParagraph' || type === 'insertLineBreak') {
      runInsertBreak(c, sel, type === 'insertLineBreak', event);
    } else {
      C.prevent(event);
      if (type === 'insertTranspose' && collapsed) {
        const { offset, path } = sel.focus;
        const leaf = c.at(path);
        if (!isTextNode(leaf) || offset < 1 || leaf.text.length < 2) return;
        const end = Math.min(
          offset + codePointStep(leaf.text, offset, true),
          leaf.text.length
        );
        const mid = end - codePointStep(leaf.text, end, false);
        const start = mid - codePointStep(leaf.text, mid, false);
        runEdit(
          c,
          c.rng({ offset: start, path }, { offset: end, path }),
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
      const tp = C.targetPoints(c, event);
      const replace =
        tp &&
        (rep ||
          (sameBlock(tp) &&
            collapsed &&
            (comparePoints(tp[0], tp[1]) ||
              (pathEquals(tp[0].path, sel.focus.path) && !event.isTrusted))))
          ? c.rng(tp[0], tp[1])
          : sel;
      if (rep) {
        if (!runEdit(c, replace, text, 'dom:autocorrect')) {
          C.repair(c, replace.focus.path[0] ?? 0);
        }
      } else runInsert(c, replace, text);
    }
  }
}

export function handleInput(c: InputCore, ev: Event) {
  if (C.isForeignEv(c, ev)) return;
  if (c.cRej) {
    noteRejected(c);
    const cur = c.cRejVoid ? C.selection(c) : null;
    if (cur && C.isVoidCaret(c, cur)) {
      c.cRej.forEach((i) => C.repair(c, i));
      const a = C.toDom(c, cur.anchor);
      if (a) C.writeDomSel(c, a[0], a[1], a[0], a[1], { force: true });
    }
    return;
  }
  if (c.lease.active) {
    if (c.ed.state.selection?.kind === 'node') return;
    const dom = C.domSel(c);
    const tn = dom?.anchorNode;
    if (isTextDOM(tn) && dom?.isCollapsed && c.cBuf && C.inEditable(c, tn)) {
      const val = tn.nodeValue ?? '';
      const sb = getDeco()?.slice(tn);
      const i =
        Math.max(0, (c.lease.startPoint?.offset ?? 0) - (sb?.[0] ?? 0)) +
        Number(val.startsWith('\uFEFF'));
      const end = i + c.cBuf.length;
      if (dom.anchorOffset !== end && val.startsWith(c.cBuf, i)) {
        writeDOMSelectionPoints(dom, tn, end, tn, end, {
          collapseWhenEqual: true,
        });
      }
    }
    return;
  }
  if (c.nDel) {
    const fn = c.nDel;
    c.nDel = undefined;
    fn();
    return;
  }
  const pending = c.nIns;
  c.nIns = null;
  const { data, inputType, isComposing, isTrusted } = ev as InputEvent;
  if (pending) {
    c.commNat = true;
    try {
      if (
        !data ||
        !runInsert(c, pending, data) ||
        C.feats(c).requireModelInput?.(c.ed)
      ) {
        C.repair(c, pending.focus.path[0]);
      }
    } finally {
      c.commNat = false;
    }
    return;
  }
  const sel = C.selection(c);
  if (sel && C.isVoidCaret(c, sel)) {
    if (isComposing) {
      noteRejected(c, ev as InputEvent);
      return;
    }
    C.repair(c, sel.focus.path[0]);
    c.sync(undefined, true);
    return;
  }
  const detached = (el: HTMLElement | null | false) =>
    Boolean(el && !c.el.contains(el));
  if (
    blockCount(c.ed, c.r) > 0 &&
    (detached(sel && c.sv.getBlockElement(sel.focus.path[0])) ||
      detached(c.sv.getBlockElement(0)) ||
      (c.sv.getMountedCount() > 0 && !c.el.childElementCount))
  ) {
    c.sv.mountAll(
      childrenGet(c.ed, c.r),
      (n) => nodeKey(c.ed, n, c.r) ?? (0 as unknown as NodeKey),
      chunksGet(c.ed, c.r)
    );
    if (!c.ro && sel && !isComposing) {
      if (inputType.startsWith('delete')) runRemove(c, sel, inputType);
      else if (inputType === 'insertText' && data) {
        runEdit(c, sel, data, 'input:insertText');
      }
    }
    c.sync(undefined, true);
    return;
  }
  if (!sel || isComposing || inputType !== 'insertText' || !data) return;
  const dom = C.domSel(c);
  const leaf = c.at(sel.focus.path);
  const li = (dom?.focusOffset ?? 0) - data.length;
  const sb = getDeco()?.slice(dom?.focusNode);
  const raw = isTextNode(leaf) ? leaf.text.slice(sb?.[0] ?? 0, sb?.[1]) : null;
  if (
    isTrusted ||
    (raw !== null &&
      li >= 0 &&
      dom?.focusNode?.nodeValue === raw.slice(0, li) + data + raw.slice(li))
  ) {
    const applied = runEdit(
      c,
      isTrusted ? sel : c.rng({ ...sel.focus, offset: (sb?.[0] ?? 0) + li }),
      data,
      'input:insertText'
    );
    if (!applied || !isTrusted) {
      C.repair(c, sel.focus.path[0]);
      c.sync();
    }
  }
}
