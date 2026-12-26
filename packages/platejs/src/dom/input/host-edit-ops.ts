import * as C from '../../core';
import * as CMD from '../../core/command';
import * as CP from '../../core/commit-pipeline';
import { isFunction, isObj, isString } from '../../core/plugin-utils';
import { HOOK_BEFORE_COMMIT } from '../../core/ports';
import { invertSteps } from '../../core/steps';
import { isPointLike, isRangeLike } from '../../core/tx-delete';
import { parentAndIndex } from '../../core/tx-utils';
import { getAttr, hasAttr, isTextDOM } from '../dom-tree';
import { DEFER_COMPOSITION_MERGE_TAG } from '../ime-runtime';
import * as IH from '../input-helpers';
import { toDOMPoint } from '../reconciler';
import * as SW from '../selection-writes';
import { replayHistory } from './android';
import * as H from './host-accessors';
import { applyInputRules, eraseRange, splitBlockAt } from './host-model-edit';
import { importSel, semTx, syncSel } from './host-selection';
import { insertMarkedText } from './marks';
import { getDeco } from './points';
import type { TransferMount } from './transfer';

export const getCtx = (h: H.Host): TransferMount & Record<string, unknown> =>
  (h.cx ??= {
    commitCollapsedSelection: (tx: C.Transaction, pt: C.Point) =>
      H.setPt(h, tx, pt),
    compLease: {
      get active() {
        return Boolean(h.ls?.active);
      },
    },
    deleteSelectionInTx: (
      tx: C.Transaction,
      sel: C.TextSelection,
      mode: 'delete' | 'replace' = 'delete'
    ) => eraseRange(h, tx, sel, mode),
    edit: (s: C.TextSelection, t: string, o: string, p?: boolean) =>
      runEdit(h, s, t, o, p),
    editable: h.e,
    editor: h.u,
    findEnclosingBlockEl: IH.findEnclosingBlockEl,
    foreignSurfaces: h.s,
    getActiveSelection: () => H.activeSel(h),
    getSelectionClaims: () => h.p?.claims ?? null,
    getSelectionForEditable: SW.getSelectionForEditable,
    get getUploadSubmitFn() {
      return H.feats(h).getUploadSubmitFn;
    },
    inEditable: (n: Node) => H.inEditable(h, n),
    isCollapsedSelection: IH.isCollapsedSelection,
    isDestroyed: () => Boolean(h.z & 1),
    isForeign: (t: EventTarget | null) => H.isForeign(h, t),
    isInsideNestedEditorRoot: IH.isInsideNestedEditorRoot,
    isReadOnly: () => h.ro,
    isSchemaInline: (t: string) => H.sc(h).isInline(t),
    onSelectionChange: (ev?: Event) => importSel(h, ev),
    options: h.o,
    range: (a: C.Point, b?: C.Point) => H.rng(h, a, b),
    readDOMSelectionRange: SW.readDOMSelectionRange,
    readNode: (p: C.Path) => H.at(h, p),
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

const applyTextInTx = (
  h: H.Host,
  tx: C.Transaction,
  sel: C.TextSelection,
  text: string,
  origin: string,
  collapsed: boolean,
  typing: boolean,
  initialMarks: Record<string, unknown> | null
) => {
  const f = H.feats(h);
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
  if (typing && !collapsed && !marks) {
    marks = H.leafMarks(H.txNode(h, tx, pt.path));
  }
  const lines =
    origin === 'input:insertLineBreak' || typing
      ? [text]
      : text.replaceAll('\r\n', '\n').split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    if (i) {
      const leaf = H.txNode(h, tx, pt.path);
      if (
        origin === 'input:insertParagraph' &&
        C.isTextNode(leaf) &&
        leaf.text[pt.offset] === '\n'
      ) {
        C.textDeleteAt(tx, pt, 1, h.r);
      }
      pt = splitBlockAt(h, tx, pt);
      if (i === 1 && lines.length > 2 && origin !== 'input:insertParagraph') {
        const bPath = H.parentOf(pt.path);
        const block = H.txNode(h, tx, bPath);
        const nextLeaf = H.txNode(h, tx, pt.path);
        const pType = H.paraType(h);
        if (
          !pt.offset &&
          !pt.path.at(-1) &&
          C.isElementNode(block) &&
          block.type === pType &&
          Object.keys(block).every(
            (k) => k === 'type' || k === 'children' || k === 'id'
          ) &&
          C.isTextNode(nextLeaf) &&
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
      H.setPt(h, tx, pt);
    }
    if (lines[i]) {
      pt = insertMarkedText(tx, pt, lines[i], marks, h.r);
      marks = null;
    }
  }
  if (!text || text === '\n') {
    H.setPt(h, tx, pt);
    const active = H.txNode(h, tx, pt.path);
    const carry = H.leafMarks(H.at(h, sel.anchor.path));
    if (carry) {
      if (!text && h.z & 4 && !C.pathEquals(sel.anchor.path, pt.path)) {
        tx.setStoredMarks(carry);
      } else if (C.isTextNode(active) && !active.text) {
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

export const runEdit = (
  h: H.Host,
  rawSel: C.TextSelection,
  text: string,
  origin: string,
  provisional = false
): boolean => {
  const collapsed = IH.isCollapsedSelection(rawSel);
  const sel = H.expandAtomic(h, rawSel) ?? rawSel;
  if (h.ro || h.z & 1 || H.locked(h, sel) || (text && H.voidCaret(h, sel))) {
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
      ? (CP.EDITOR_INTERNALS.get(
          CP.unwrapParentEditor(h.u)
        )?.getStoredMarks?.() ?? null)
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
  if (h.z & 4 && typing) H.scrollVv(h);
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
  const caret = H.selOf(h)?.focus;
  if (committed && caret && typing) applyInputRules(h, caret, 'insert', text);
  return Boolean(committed || nested > 0);
};

export const runCommand = (
  h: H.Host,
  name: string,
  input: unknown,
  origin: string,
  next: (
    value: unknown,
    tx?: C.Transaction,
    cmd?: CMD.Command<any, any>
  ) => unknown
) => {
  const { builtinCommands, commandOverrides } = h.u.state.plugins;
  const cmd = builtinCommands?.get(name);
  if (!cmd || !CMD.hasCommandOverrides(commandOverrides, cmd)) {
    return next(input);
  }
  const committed = semTx(
    h,
    (tx) => {
      h.ic = true;
      try {
        CMD.runCommandWithBase(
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
  const pt = H.selOf(h)?.focus;
  if (committed && pt && name === 'insertText' && !h.cm) {
    applyInputRules(h, pt, 'insert', '');
  }
  return !!committed;
};

export const runInputSurface = (
  h: H.Host,
  targetSel: C.TextSelection,
  origin: string,
  merge: boolean | undefined,
  text: string | null,
  force = false
): boolean | null => {
  if (!IH.isCollapsedSelection(targetSel)) return null;
  const rules = C.facet(h.u, C.inputRuleFacet);
  const isBreak = text === null;
  const targetName = isBreak ? 'insertBreak' : 'insertText';
  if (
    !rules.some(
      ({ target, trigger }) =>
        target === targetName && H.matchesRuleTrigger(trigger, text, force)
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
      const cur = H.selOf(h);
      if (
        force ||
        !cur ||
        !IH.isCollapsedSelection(cur) ||
        IH.comparePoints(targetSel.focus, cur.focus)
      ) {
        tx.setSelection(targetSel);
      }
      if (builtin) {
        tx.run(builtin, isBreak ? { root: h.r } : { text });
        return;
      }
      const rt = CP.getSurfaceRuntime(h.u);
      if (rt) {
        dispatchFn(rt, tx, targetName, text ?? '', (rep: unknown) => {
          if (isBreak) {
            H.setPt(h, tx, splitBlockAt(h, tx, targetSel.focus, false));
            return;
          }
          const val = isString(rep) ? rep : (text ?? '');
          if (!val) return;
          const s = tx.selection();
          const t = s?.kind === 'text' ? s : targetSel;
          applyTextInTx(
            h,
            tx,
            t,
            val,
            origin,
            IH.isCollapsedSelection(t),
            false,
            null
          );
        });
      }
    },
    origin,
    merge
  );
};

export const runInsert = (
  h: H.Host,
  sel: C.TextSelection,
  text: string,
  origin = 'input:insertText',
  witnessFast = false
) => {
  const comp = origin === 'input:compositionEnd';
  let targetSel = sel;
  if (!witnessFast) {
    const pt =
      comp &&
      C.facet(h.u, C.inputRuleFacet).length &&
      IH.isCollapsedSelection(sel)
        ? H.feats(h).compositionPoint?.(h.u, sel.focus, text, h.r)
        : null;
    if (pt) targetSel = H.rng(h, pt);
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
            H.setPt(h, tx, {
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
      isRangeLike(ra) ? ra : isPointLike(ra) ? H.rng(h, ra) : targetSel,
      nextText,
      origin
    );
  });
};

export const runHistory = (h: H.Host, redo: boolean) =>
  Boolean(replayHistory(h.u, redo) && (syncSel(h), true));

export const tryArmWitness = (
  h: H.Host,
  ev: InputEvent,
  data: string
): boolean => {
  const sel = H.selOf(h);
  if (
    !ev.isTrusted ||
    !ev.cancelable ||
    h.ro ||
    h.u.state.readOnly ||
    h.ls?.active ||
    h.cj ||
    !/^[\u0020-\u058F]+$/.test(data) ||
    !sel ||
    !IH.isCollapsedSelection(sel) ||
    H.projectedSel(h) ||
    CP.unwrapParentEditor(h.u) !== h.u
  ) {
    return false;
  }
  const { offset: off, path } = sel.focus;
  if (path.length !== 2 || path[1]) return false;
  const intl = CP.EDITOR_INTERNALS.get(h.u);
  const f = H.feats(h);
  if (
    f.applyModelEdit ||
    f.requireModelInput?.(h.u) ||
    intl?.admissionChecks.size ||
    ((intl?.getHookMask?.() ?? 0) & HOOK_BEFORE_COMMIT) !== 0 ||
    intl?.getStoredMarks?.() ||
    C.facet(h.u, C.inputRuleFacet).some((r) =>
      r.match
        ? (r.on ?? 'insert') !== 'break' && r.on !== 'paste'
        : r.target === 'insertText' && H.matchesRuleTrigger(r.trigger, data)
    )
  ) {
    return false;
  }
  const bi = path[0];
  const block = H.blk(h, bi);
  const leaf =
    C.isElementNode(block) &&
    block.children.length === 1 &&
    !H.sc(h).isVoid(block) &&
    !H.isRoNode(h, block)
      ? block.children[0]
      : null;
  const el = H.bel(h, bi);
  const dom = H.domSel(h);
  const tn = dom?.anchorNode;
  const par = tn?.parentElement;
  const tr = ev.getTargetRanges?.()[0];
  if (
    !C.isTextNode(leaf) ||
    !leaf.text ||
    H.leafMarks(leaf) ||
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

export const isSameBlockOrAndroid = (
  h: H.Host,
  sel: C.TextSelection,
  tp: readonly [C.Point, C.Point],
  matchAnchor = false
) =>
  C.pathEquals(H.bp(h, tp[0].path), H.bp(h, tp[1].path)) ||
  (Boolean(h.z & 4) &&
    !h.u.lastCommit()?.docChanged &&
    (!matchAnchor || !IH.comparePoints(tp[0], sel.anchor)));
