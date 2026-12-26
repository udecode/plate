import * as C from '../../core';
import { isObj } from '../../core/plugin-utils';
import { optRoot } from '../../core/tx-utils';
import * as IH from '../input-helpers';
import { wordDeleteOffset } from '../motion';
import * as H from './host-accessors';
import * as EO from './host-edit-ops';
import * as ME from './host-model-edit';
import * as HS from './host-selection';
import { isObjectBlock } from './object-selection';

const removeDefault = (h: H.Host, sel: C.TextSelection, type: string): void => {
  const fwd = type.endsWith('Forward');
  const word = type.startsWith('deleteWord');
  const origin = `input:${type}`;
  if (!IH.isCollapsedSelection(sel)) {
    EO.runEdit(h, sel, '', origin);
    return;
  }
  if (type === 'deleteByCut' || type === 'deleteByDrag') return;
  let p = sel.focus;
  let leaf = H.at(h, p.path);
  if (!C.isTextNode(leaf)) return;
  const schema = H.sc(h);
  const dropInline = (path: C.Path) =>
    HS.txSync(h, (tx) => H.remInline(h, tx, path, p), origin);
  if (fwd ? p.offset === leaf.text.length : !p.offset) {
    const owner = H.parentOf(p.path);
    const ownerNode = H.at(h, owner);
    if (
      !leaf.text &&
      C.isElementNode(ownerNode) &&
      schema.isInline(ownerNode) &&
      !H.hasAnc(h, p, false)
    ) {
      dropInline(owner);
      return;
    }
    const other = H.adj(h, p, fwd);
    const otherBlk = other ? H.bel(h, other.path[0]) : null;
    if (
      !other ||
      (p.path[0] !== other.path[0] &&
        otherBlk &&
        (otherBlk.matches('[data-editor-dom-coverage-boundary]') ||
          otherBlk.querySelector('[data-editor-dom-coverage-boundary]')))
    ) {
      return;
    }
    const parent = H.parentOf(other.path);
    const node = H.at(h, parent);
    if (
      C.isElementNode(node) &&
      schema.isInline(node) &&
      (schema.isVoid(node) || H.isRoNode(h, node))
    ) {
      if (!H.hasAnc(h, p, true)) dropInline(parent);
      return;
    }
    if (H.hasAnc(h, other, true)) return;
    if (H.hasAnc(h, other, false) && other.path.length === 2) {
      const block = H.at(h, [p.path[0]]);
      const empty = !leaf.text;
      HS.txSync(
        h,
        (tx) => {
          if (
            empty &&
            p.path.length === 2 &&
            C.isElementNode(block) &&
            block.children.length === 1
          ) {
            H.dropAt(h, tx, [p.path[0]]);
            H.setPt(h, tx, {
              offset: 0,
              path: [Math.min(p.path[0], other.path[0]), 0],
            });
          } else {
            tx.setSelection(
              isObjectBlock(h.u, node) ? H.objSel(h, parent) : H.rng(h, other)
            );
          }
        },
        origin
      );
      return;
    }
    if (!C.pathEquals(H.bp(h, other.path), H.bp(h, p.path))) {
      const [l, r] = fwd ? [p, other] : [other, p];
      ME.joinBoundary(h, l, r, leaf, fwd, origin);
      return;
    }
    p = other;
    leaf = H.at(h, p.path);
    if (!C.isTextNode(leaf)) return;
  }
  const target = H.decoDel(h, H.rng(h, p), fwd, word);
  if (target) {
    EO.runEdit(h, target, '', origin);
    return;
  }
  let off = word
    ? wordDeleteOffset(leaf.text, p.offset, fwd)
    : p.offset + (fwd ? 1 : -1) * IH.codePointStep(leaf.text, p.offset, fwd);
  if (type.includes('Line')) {
    const [s, e] = IH.lineBounds(leaf.text, p.offset);
    if ((fwd ? e : s) !== p.offset) off = fwd ? e : s;
  }
  EO.runEdit(h, H.rng(h, p, { offset: off, path: p.path }), '', origin);
};

export const runRemove = (h: H.Host, sel: C.TextSelection, type: string) => {
  const fwd = type.endsWith('Forward');
  const init = {
    at: IH.isCollapsedSelection(sel) ? undefined : sel,
    direction: fwd ? ('forward' as const) : ('backward' as const),
    unit: type.includes('Word')
      ? ('word' as const)
      : type.includes('Line')
        ? ('line' as const)
        : ('character' as const),
  };
  return EO.runCommand(h, 'delete', init, `input:${type}`, (val, tx, cmd) => {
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

export const runInsertBreak = (
  h: H.Host,
  sel: C.TextSelection,
  soft: boolean,
  ev: Event
) => {
  H.prevent(ev);
  if (soft && !h.r && h.u.state.plugins.pluginKeys.has('singleLine')) return;
  const origin = soft ? 'input:insertLineBreak' : 'input:insertParagraph';
  if (!soft) {
    if (
      !H.locked(h, sel) &&
      EO.runInputSurface(h, sel, origin, false, null) !== null
    ) {
      return;
    }
    if (ME.applyInputRules(h, sel.focus, 'break', '\n')) return;
  }
  EO.runCommand(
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
      EO.runEdit(h, sel, '\n', origin);
    }
  );
};

export const handleSpecialEdit = (
  h: H.Host,
  ev: Event,
  current: C.Selection | null,
  sel: C.TextSelection | null,
  type: string,
  text = '',
  fromKey = false
) => {
  H.prevent(ev);
  const origin = `input:${type}`;
  const back = type.endsWith('Backward');
  const run = (tx: C.Transaction) => {
    if (H.feats(h).applyModelEdit?.(h.u, tx, current, text, origin, h.r)) {
      return;
    }
    if (current?.kind === 'node') {
      const rep =
        text &&
        H.canReplaceNode(h, current) &&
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
            ? { root: h.r, slice: { content: [H.makePara(h, text)] } }
            : { options: { at: current } }
        );
      } else {
        ME.removeNodeSelInTx(h, tx, current.paths, rep ? text : undefined);
      }
      return;
    }
    if (!fromKey || !sel) return;
    const path = H.parentOf(sel.focus.path);
    if (path.length > 1) H.remInline(h, tx, path, sel.focus);
    else {
      const pt = H.adj(h, sel.focus, !back) ?? H.adj(h, sel.focus, back);
      H.dropAt(h, tx, [path[0]]);
      if (pt) {
        H.setPt(h, tx, {
          ...pt,
          path: [
            pt.path[0] - Number(pt.path[0] > path[0]),
            ...pt.path.slice(1),
          ],
        });
      }
    }
  };
  if (fromKey || current?.kind === 'node') HS.txSync(h, run, origin);
  else h.u.tx(run, { origin });
};

export const startComp = (h: H.Host, event: Event) => {
  h.wn = null;
  if (h.ro || h.ls?.active) return;
  const curSel = H.uSel(h);
  if (curSel?.kind === 'node') {
    if (!H.canReplaceNode(h, curSel)) {
      HS.noteRejected(h, event as InputEvent);
      return;
    }
    const idx = curSel.paths[0]?.[0] ?? 0;
    if (h.z & 8) H.scrollVv(h);
    HS.setLease(h, true, { offset: 0, path: [idx, 0] }, 'node');
    if (HS.inNodeIme(h) && h.ih) {
      const r = H.bel(h, idx)?.getBoundingClientRect();
      h.ih.style.cssText = `${H.IME_STYLE}left:${r?.left ?? 0}px;top:${r?.top ?? 0}px`;
      for (const p of curSel.paths) {
        const b = p.length === 1 ? H.bel(h, p[0]) : null;
        if (b) {
          b.style.opacity = '0';
          (h.hd ??= []).push(b);
        }
      }
    }
    return;
  }
  const current = H.selOf(h);
  if (H.voidCaret(h, current)) {
    HS.noteRejected(h, event as InputEvent);
    return;
  }
  h.cp = current && !IH.isCollapsedSelection(current) ? current : null;
  h.cr = Boolean(
    h.cp &&
    event.isTrusted &&
    !C.pathEquals(h.cp.anchor.path, h.cp.focus.path) &&
    EO.runEdit(h, h.cp, '', 'input:compositionStart')
  );
  if (h.cr) h.cp = null;
  const p = H.activeSel(h)?.focus ?? H.firstBlockLeaf(H.blk(h, 0), [0]);
  if (!p) return;
  if (h.z & 8) H.scrollVv(h);
  HS.setLease(h, true, p, 'text');
};

export const endComp = (h: H.Host, extra: number[], commit?: () => void) => {
  const stale = new Set([...(h.cf ?? []), ...extra]);
  HS.resetAll(h);
  h.ce = Date.now();
  commit?.();
  stale.forEach((i) => H.repair(h, i));
  HS.syncSel(h, true);
};

export const finishComp = (h: H.Host, event: Event) => {
  if (!h.ls?.active) {
    if (h.cj || H.uSel(h)?.kind === 'node') HS.finishRejected(h, true);
    return;
  }
  const raw = (event as CompositionEvent).data;
  const data = raw === '' ? (h.cd ?? '') : (raw ?? h.cb ?? '');
  const current = H.uSel(h);
  const sp = h.ls.startPoint;
  const sel = h.cp ?? (sp ? H.rng(h, sp) : H.selOf(h));
  h.cp = null;
  h.ct = data;
  const bi = h.ls.blockIndex;
  endComp(
    h,
    [
      bi >= 0 ? bi : (sel?.focus.path[0] ?? -1),
      H.readSelection(h)?.anchor.path[0] ?? -1,
    ],
    data
      ? current?.kind === 'node'
        ? () =>
            handleSpecialEdit(h, event, current, null, 'compositionEnd', data)
        : sel
          ? () => EO.runInsert(h, sel, data, 'input:compositionEnd')
          : undefined
      : undefined
  );
};
