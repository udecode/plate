import {
  type Descendant,
  facet,
  inputRuleFacet,
  isElementNode,
  isTextNode,
  pathEquals,
  type Point,
  type Selection as EditorSelection,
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
import { isFunction, isObj, isString } from '../../core/plugin-utils';
import { invertSteps } from '../../core/steps';
import { isPointLike, isRangeLike } from '../../core/tx-delete';
import { extractLeafMarks as extractRawLeafMarks } from '../../core/tx-utils';
import { DEFER_COMPOSITION_MERGE_TAG } from '../ime-runtime';
import {
  codePointStep,
  comparePoints,
  isCollapsedSelection,
  lineBounds,
} from '../input-helpers';
import { wordDeleteOffset } from '../motion';
import { replayHistory } from './android';
import * as C from './core.internal';
import type { InputCore } from './core.internal';
import { insertMarkedText } from './marks';
import {
  dropNodeAt,
  eraseModelRange,
  joinBlockBoundary,
  makeParagraphNode,
  paraTypeFor,
  parentOf,
  removeNodeSelectionInTx,
  splitModelBlockAt,
  txNodeAt,
} from './model-edit';
import { isObjectBlock } from './object-selection';
import { getDeco } from './points';

const COV = '[data-editor-dom-coverage-boundary]';

const extractLeafMarks = (node: Descendant | null | undefined) => {
  const m = isTextNode(node) ? extractRawLeafMarks(node) : null;
  return m && Object.keys(m).length ? m : null;
};

const semOpts = (origin: string, merge?: boolean) => ({
  merge,
  origin,
  tags: ['semantic-command'],
});

const PLAIN_BLOCK_KEYS = new Set(['children', 'id', 'type']);

/**
 * Inserts middle lines as plain paragraphs in one batch step. Splitting once
 * per line makes corrections remap every earlier line (cubic in line count).
 */
const insertWholeLines = (
  c: InputCore,
  tx: Transaction,
  pt: Point,
  lines: readonly string[]
): Point | null => {
  const blockPath = parentOf(pt.path);
  const block = txNodeAt(tx, blockPath, c.r);
  const leaf = txNodeAt(tx, pt.path, c.r);
  const paraType = paraTypeFor(c.ed);
  if (
    pt.offset ||
    pt.path.at(-1) ||
    !isElementNode(block) ||
    block.type !== paraType ||
    Object.keys(block).some((key) => !PLAIN_BLOCK_KEYS.has(key)) ||
    !isTextNode(leaf) ||
    Object.keys(leaf).length !== 1
  ) {
    return null;
  }
  const parent = parentOf(blockPath);
  const index = blockPath.at(-1) ?? 0;
  tx.insertNodes(
    parent,
    index,
    lines.map((text) => ({ children: [{ text }], type: paraType })),
    c.r
  );
  return { offset: 0, path: [...parent, index + lines.length, 0] };
};

const isBreakOrigin = (origin: string) => origin === 'input:insertLineBreak';

const applyTextInTx = (
  c: InputCore,
  tx: Transaction,
  sel: TextSelection,
  text: string,
  origin: string,
  collapsed: boolean,
  typing: boolean,
  initialMarks: Record<string, unknown> | null
) => {
  if (C.feats(c).applyModelEdit?.(c.ed, tx, sel, text, origin, c.r)) return;
  let marks = initialMarks;
  let pt = collapsed
    ? sel.anchor
    : eraseModelRange(
        c.ed,
        c.r,
        tx,
        sel,
        text ? 'replace' : 'delete',
        C.eraseEnvOf(c)
      );
  if (
    collapsed &&
    typing &&
    C.feats(c).insertTextExitingInlineLink?.(tx, pt, text, c.ctx)
  ) {
    return;
  }
  if (typing && !collapsed && !marks) {
    marks = extractLeafMarks(txNodeAt(tx, pt.path, c.r));
  }
  const lines =
    isBreakOrigin(origin) || typing
      ? [text]
      : text.replaceAll('\r\n', '\n').split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    if (i) {
      const leaf = txNodeAt(tx, pt.path, c.r);
      if (
        origin === 'input:insertParagraph' &&
        isTextNode(leaf) &&
        leaf.text[pt.offset] === '\n'
      ) {
        textDeleteAt(tx, pt, 1, c.r);
      }
      pt = splitModelBlockAt(c.ed, c.r, tx, pt);
      if (i === 1 && lines.length > 2 && origin !== 'input:insertParagraph') {
        const last = insertWholeLines(c, tx, pt, lines.slice(1, -1));
        if (last) {
          pt = last;
          i = lines.length - 1;
        }
      }
      C.setCaret(c, tx, pt);
    }
    const line = lines[i];
    if (line) {
      const activeMarks = marks;
      marks = null;
      pt = insertMarkedText(tx, pt, line, activeMarks, c.r);
    }
  }
  if (!text || text === '\n') {
    C.setCaret(c, tx, pt);
    const active = txNodeAt(tx, pt.path, c.r);
    const carry = extractLeafMarks(c.at(sel.anchor.path));
    if (carry) {
      if (!text && c.android && !pathEquals(sel.anchor.path, pt.path)) {
        tx.setStoredMarks(carry);
      } else if (isTextNode(active) && !active.text) {
        tx.setLeafMarks(
          pt.path,
          Object.fromEntries(Object.keys(carry).map((k) => [k, undefined])),
          c.r
        );
        tx.setStoredMarks(carry);
      }
    }
    if (initialMarks && text === '\n') tx.setStoredMarks(initialMarks);
  }
};

export function runEdit(
  c: InputCore,
  rawSel: TextSelection,
  text: string,
  origin: string,
  provisional = false
): boolean {
  const collapsed = isCollapsedSelection(rawSel);
  const sel = C.expandAtomicSel(c, rawSel) ?? rawSel;
  if (c.ro || c.dead || C.locked(c, sel) || (text && C.isVoidCaret(c, sel))) {
    return false;
  }
  const typing =
    origin === 'input:insertText' || origin === 'input:compositionEnd';
  if (typing && collapsed && C.applyRules(c, sel.focus, 'beforeInsert', text)) {
    c.sync();
    return true;
  }
  const initialMarks =
    typing || text === '\n'
      ? (EDITOR_INTERNALS.get(unwrapParentEditor(c.ed))?.getStoredMarks?.() ??
        null)
      : null;
  let nestedSteps = 0;
  const committed = c.ed.tx(
    (tx) => {
      const beforeSteps = tx.steps.length;
      try {
        if (c.lease.active) tx.tags.add(DEFER_COMPOSITION_MERGE_TAG);
        if (origin === 'clipboard:paste') tx.tags.add('paste');
        applyTextInTx(
          c,
          tx,
          sel,
          text,
          origin,
          collapsed,
          typing,
          initialMarks
        );
      } finally {
        nestedSteps = tx.steps.length - beforeSteps;
      }
    },
    semOpts(
      origin === 'input:compositionStart' ? 'input:compositionEnd' : origin,
      origin === 'input:compositionEnd'
        ? c.cRep
        : origin === 'input:insertText' && collapsed
          ? undefined
          : false
    )
  );
  if (c.android && typing) c.kb?.reveal();
  if (c.inCmd) return true;
  if (provisional && committed) {
    const session = c.ed.getSession();
    const version = c.ed.state.docVersion;
    const cancel = () => {
      if (session === c.ed.getSession() && c.ed.state.docVersion === version) {
        c.ed.applySteps(invertSteps(committed.steps), {
          origin: 'clipboard:cancel',
          save: false,
        });
      }
    };
    c.cancelRep = cancel;
    queueMicrotask(() => {
      if (c.cancelRep === cancel) c.cancelRep = undefined;
    });
  }
  const caret = C.selection(c)?.focus;
  if (committed && caret && typing) C.applyRules(c, caret, 'insert', text);
  c.sync();
  return Boolean(committed || nestedSteps > 0);
}

export function runCommand(
  c: InputCore,
  name: string,
  input: unknown,
  origin: string,
  next: (value: unknown, tx?: Transaction) => unknown
) {
  const { commandOverrides } = c.ed.state.plugins;
  const cmd = C.builtinCmd(c, name);
  if (!cmd || !hasCommandOverrides(commandOverrides, cmd)) return next(input);
  const committed = c.ed.tx(
    (tx) => {
      c.inCmd = true;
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
        c.inCmd = false;
      }
    },
    semOpts(origin, origin === 'input:compositionEnd' ? c.cRep : undefined)
  );
  const pt = C.selection(c)?.focus;
  if (committed && pt && name === 'insertText') {
    C.applyRules(c, pt, 'insert', '');
  }
  c.sync();
  return !!committed;
}

const runInputSurface = (
  c: InputCore,
  at: TextSelection,
  origin: string,
  merge: boolean | undefined,
  text: string | null,
  force = false
): boolean | null => {
  if (!isCollapsedSelection(at)) return null;
  const inputRules = facet(c.ed, inputRuleFacet);
  const isBreak = text === null;
  const targetName = isBreak ? 'insertBreak' : 'insertText';
  if (
    !inputRules.some(
      ({ target, trigger }) =>
        target === targetName &&
        (isBreak ||
          force ||
          trigger === undefined ||
          trigger instanceof RegExp ||
          (isString(trigger) ? trigger === text : trigger.includes(text)))
    )
  ) {
    return null;
  }
  const builtin = C.builtinCmd(c, targetName);
  const dispatchFn = (
    inputRules.find((r: any) => isFunction(r.dispatch)) as any
  )?.dispatch;
  if (!builtin && !dispatchFn) return null;
  const committed = c.ed.tx(
    (tx) => {
      const cur = C.selection(c);
      if (
        force ||
        !cur ||
        !isCollapsedSelection(cur) ||
        comparePoints(at.focus, cur.focus)
      ) {
        tx.setSelection(at);
      }
      if (builtin) {
        tx.run(builtin, isBreak ? { root: c.r } : { text });
        return;
      }
      const rt = getSurfaceRuntime(c.ed);
      if (rt) {
        dispatchFn(rt, tx, targetName, text ?? '', (rep: unknown) => {
          if (isBreak) {
            C.setCaret(
              c,
              tx,
              splitModelBlockAt(c.ed, c.r, tx, at.focus, false)
            );
            return;
          }
          const val = isString(rep) ? rep : (text ?? '');
          if (!val) return;
          const s = tx.selection();
          const target = s?.kind === 'text' ? s : at;
          applyTextInTx(
            c,
            tx,
            target,
            val,
            origin,
            isCollapsedSelection(target),
            false,
            null
          );
        });
      }
    },
    semOpts(origin, merge)
  );
  c.sync();
  return !!committed;
};

export function runInsert(
  c: InputCore,
  sel: TextSelection,
  text: string,
  origin = 'input:insertText'
) {
  const composing = origin === 'input:compositionEnd';
  const pt =
    composing && facet(c.ed, inputRuleFacet).length && isCollapsedSelection(sel)
      ? C.feats(c).compositionPoint?.(c.ed, sel.focus, text, c.r)
      : null;
  const at = pt ? c.rng(pt) : sel;
  const handled = runInputSurface(
    c,
    at,
    origin,
    composing ? c.cRep : undefined,
    text,
    composing
  );
  if (handled !== null) return handled;
  return runCommand(c, 'insertText', { text }, origin, (value) => {
    const rec = isObj(value)
      ? (value as { at?: unknown; text?: string })
      : undefined;
    const ra = rec?.at;
    const targetAt = isRangeLike(ra)
      ? (ra as TextSelection)
      : isPointLike(ra)
        ? c.rng(ra)
        : at;
    return runEdit(
      c,
      targetAt,
      isString(value) ? value : (rec?.text ?? text),
      origin
    );
  });
}

const removeDefault = (
  c: InputCore,
  sel: TextSelection,
  type: string
): void => {
  const forward = type.endsWith('Forward');
  const word = type.startsWith('deleteWord');
  const origin = `input:${type}`;
  if (!isCollapsedSelection(sel)) {
    runEdit(c, sel, '', origin);
    return;
  }
  if (type === 'deleteByCut' || type === 'deleteByDrag') return;
  let p = sel.focus;
  let curLeaf = c.at(p.path);
  if (!isTextNode(curLeaf)) return;
  if (forward ? p.offset === curLeaf.text.length : !p.offset) {
    const ownerPath = parentOf(p.path);
    if (!curLeaf.text && C.isInline(c, c.at(ownerPath)) && !C.voidAt(c, p)) {
      C.txSync(c, (tx) => C.removeInlineAt(c, tx, ownerPath, p), origin);
      return;
    }
    const other = c.adj(p, forward);
    const otherBlk = other ? c.sv.getBlockElement(other.path[0]) : null;
    if (
      !other ||
      (p.path[0] !== other.path[0] &&
        otherBlk &&
        (otherBlk.matches(COV) || otherBlk.querySelector(COV)))
    ) {
      return;
    }
    const parent = parentOf(other.path);
    const node = c.at(parent);
    if (C.isInline(c, node) && (C.isVoid(c, node) || C.isReadOnlyEl(c, node))) {
      if (!C.isLocked(c, p)) {
        C.txSync(c, (tx) => C.removeInlineAt(c, tx, parent, p), origin);
      }
      return;
    }
    if (C.isLocked(c, other)) return;
    if (C.voidAt(c, other) && other.path.length === 2) {
      const block = c.at([p.path[0]]);
      C.txSync(
        c,
        (tx) => {
          if (
            isTextNode(curLeaf) &&
            !curLeaf.text &&
            p.path.length === 2 &&
            isElementNode(block) &&
            block.children.length === 1
          ) {
            dropNodeAt(tx, [p.path[0]], c.r);
            C.setCaret(c, tx, {
              offset: 0,
              path: [Math.min(p.path[0], other.path[0]), 0],
            });
          } else {
            tx.setSelection(
              isObjectBlock(c.ed, node) ? C.objectSel(c, parent) : c.rng(other)
            );
          }
        },
        origin
      );
      return;
    }
    if (!pathEquals(c.bp(other.path), c.bp(p.path))) {
      const [left, right] = forward ? [p, other] : [other, p];
      joinBlockBoundary(
        c.ed,
        c.r,
        left,
        right,
        curLeaf,
        forward,
        origin,
        c.rng,
        (fn, orig, opts) => C.txSync(c, fn, orig, opts)
      );
      return;
    }
    p = other;
    curLeaf = c.at(p.path);
    if (!isTextNode(curLeaf)) return;
  }
  const target = getDeco()?.del(
    c.sv.getBlockElement,
    c.blk,
    c.rng(p),
    forward,
    word
  );
  if (target) {
    runEdit(c, target, '', origin);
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
  runEdit(c, c.rng(p, { offset, path: p.path }), '', origin);
};

export function runRemove(c: InputCore, sel: TextSelection, type: string) {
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
  return runCommand(c, 'delete', init, `input:${type}`, (value, tx) => {
    const r = isObj(value) ? (value as Record<string, any>) : null;
    const isDefault =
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
        (r.root ?? c.r) === c.r);
    if (isDefault) {
      removeDefault(c, sel, type);
      return;
    }
    if (!tx.selection() && r.at === undefined) tx.setSelection(sel);
    C.builtinCmd(c, 'delete')?.run(tx, r);
  });
}

export function runInsertBreak(
  c: InputCore,
  sel: TextSelection,
  soft: boolean,
  ev: Event
) {
  C.prevent(ev);
  if (soft && !c.r && c.ed.state.plugins.pluginKeys.has('singleLine')) return;
  const origin = soft ? 'input:insertLineBreak' : 'input:insertParagraph';
  if (!soft) {
    if (
      !C.locked(c, sel) &&
      runInputSurface(c, sel, origin, false, null) !== null
    ) {
      return;
    }
    if (C.applyRules(c, sel.focus, 'break', '\n')) return;
  }
  runCommand(
    c,
    soft ? 'insertSoftBreak' : 'insertBreak',
    c.r !== undefined ? { root: c.r } : {},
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
          (rec.root !== undefined && rec.root !== c.r))
      ) {
        C.builtinCmd(c, 'insertBreak')?.run(tx, rec);
        return;
      }
      runEdit(c, sel, '\n', origin);
    }
  );
}

export function handleSpecialEdit(
  c: InputCore,
  event: Event,
  current: EditorSelection | null,
  sel: TextSelection | null,
  type: string,
  text = '',
  fromKey = false
) {
  C.prevent(event);
  const origin = `input:${type}`;
  const back = type.endsWith('Backward');
  const run = (tx: Transaction) => {
    if (C.feats(c).applyModelEdit?.(c.ed, tx, current, text, origin, c.r)) {
      return;
    }
    if (current?.kind === 'node') {
      const rep =
        text &&
        C.canReplaceNode(c, current) &&
        !(event as InputEvent).isComposing &&
        (type === 'insertText' ||
          type === 'insertReplacementText' ||
          type === 'compositionEnd');
      if (!rep && (text || !fromKey)) return;
      const cmd = C.builtinCmd(c, rep ? 'replaceSlice' : 'removeNodes');
      if (cmd) {
        (tx.run as (cmdArg: unknown, i: unknown) => unknown)(
          cmd,
          rep
            ? { root: c.r, slice: { content: [makeParagraphNode(c.ed, text)] } }
            : { options: { at: current } }
        );
      } else {
        removeNodeSelectionInTx(
          c.ed,
          c.r,
          tx,
          current.paths,
          c.rng,
          rep ? text : undefined
        );
      }
      return;
    }
    if (!fromKey || !sel) return;
    const path = parentOf(sel.focus.path);
    if (path.length > 1) C.removeInlineAt(c, tx, path, sel.focus);
    else {
      const pt = c.adj(sel.focus, !back) ?? c.adj(sel.focus, back);
      dropNodeAt(tx, [path[0]], c.r);
      if (pt) {
        C.setCaret(c, tx, {
          ...pt,
          path: [
            pt.path[0] - Number(pt.path[0] > path[0]),
            ...pt.path.slice(1),
          ],
        });
      }
    }
  };
  if (fromKey || current?.kind === 'node') C.txSync(c, run, origin);
  else c.ed.tx(run, { origin });
}

export const isStructuralDeleteBoundary = (
  c: InputCore,
  sel: TextSelection,
  forward: boolean
) => {
  if (!isCollapsedSelection(sel)) return true;
  const p = sel.focus;
  const leaf = c.at(p.path);
  if (!isTextNode(leaf)) return true;
  if (p.offset !== (forward ? leaf.text.length : 0)) return false;
  const other = c.adj(p, forward);
  return (
    !other ||
    !pathEquals(c.bp(other.path), c.bp(p.path)) ||
    C.voidAt(c, p) ||
    C.voidAt(c, other) ||
    C.inlineAt(c, p) ||
    C.inlineAt(c, other)
  );
};

export const runHistory = (c: InputCore, redo: boolean) => {
  if (!replayHistory(c.ed, redo)) return false;
  c.sync();
  return true;
};
