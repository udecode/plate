import { hasSameLeafMarks, pathEquals } from './clone';
import { override } from './command';
import * as C from './commands';
import type { Editor } from './editor-types';
import { facet, provide } from './facet';
import {
  correctionFacet,
  editingRuleFacet,
  nodeSelectableFacet,
  runReadHooks,
  slotFacet,
} from './facets';
import { isEmptyNode as isNodeEmpty } from './node-query';
import { definePlugin } from './plugin';
import { isObj } from './plugin-utils';
import * as QN from './queries/nodes';
import { readStateOf } from './reader';
import { createView } from './scope';
import { getNodeAtDoc } from './steps';
import { RTL_RE } from './text-direction';
import { pointEquals } from './tree';
import type { Transaction } from './tx-types';
import {
  type Descendant,
  type ElementNode,
  isElementNode as isEl,
  isTextNode as isTxt,
  type Path,
  type Point,
  type Selection,
  type TextNode,
  type TextSelection,
} from './types';
import { blocksReset } from './verbs/blocks';
import { nodesRemove } from './verbs/remove';
import { textInsert } from './verbs/text';
import { textDeleteAt } from './verbs/text-at';

interface TargetRuntime {
  resolveImplicitTarget(): TextSelection | null;
}
type Tx = Transaction;
type P = Path;
type E = ElementNode;
type Txt = TextNode;

const { keys } = Object;
const targets = new WeakMap<Editor, TargetRuntime>();
/** Resolves an implicit command target in the invoking view. */
export function setEditorTargetRuntime(
  editor: Editor,
  runtime: TargetRuntime | null
): void {
  if (runtime) targets.set(editor, runtime);
  else targets.delete(editor);
}

const isEmpty = (tx: Tx, n: Descendant) =>
  isNodeEmpty(n, (e) => tx.schema.isVoid(e.type));
const elAt = (tx: Tx, p: P, r?: string) => {
  const n = getNodeAtDoc(tx.getValue(), p, r);
  return isEl(n) ? n : undefined;
};
const txtAt = (tx: Tx, p: P, r?: string) => {
  const n = getNodeAtDoc(tx.getValue(), p, r);
  return isTxt(n) ? n : undefined;
};
const isCaret = (s: Selection | null): s is TextSelection =>
  s?.kind === 'text' && pointEquals(s.anchor, s.focus);
const selPt = (tx: Tx, pt: Point, root?: string) =>
  tx.setSelection({ anchor: pt, focus: pt, kind: 'text', root });
const selEdge = (tx: Tx, p: P, r?: string, end = false) => {
  const pt = (end ? QN.pointsEnd : QN.pointsStart)(tx, p, r);
  if (pt) selPt(tx, pt, r);
};
const sib = (p: P, d: number) => [...p.slice(0, -1), (p.at(-1) ?? 0) + d];
const dropAt = (tx: Tx, p: P, r?: string) =>
  tx.removeNodes(p.slice(0, -1), p.at(-1) ?? 0, 1, r);
const rulesOf = (x: Editor | Tx) => facet(x, editingRuleFacet);

function ownerSlot(ed: Editor, root: string) {
  const o = QN.rootsGet(ed).find((r) => r.root === root)?.owners[0];
  const n = o ? QN.nodeGet(ed, o.path, o.root) : null;
  if (!o || !isEl(n)) return undefined;
  const { schema } = readStateOf(ed);
  const slot = schema.getElementContentRoots(n.type)[o.slot] as
    | { content?: { prefix?: readonly unknown[] }; prefix?: readonly unknown[] }
    | undefined;
  return {
    locked: schema.getElementBehavior(n.type).readOnly,
    prefix: slot?.content?.prefix ?? slot?.prefix,
  };
}

/** Returns whether joining `left` and `right` keeps a schema prefix occupant at `left`'s slot. */
export function joinKeepsPrefixOccupant(
  ed: Editor,
  left: readonly [E, P],
  right: readonly [E, P],
  root = readStateOf(ed).root
): boolean {
  const [, p] = left;
  return (
    p.length === 1 &&
    right[1].length === 1 &&
    p[0] + 1 === right[1][0] &&
    Boolean(
      (root
        ? ownerSlot(ed, root)?.prefix
        : readStateOf(ed).schema.rootConstraint?.prefix)?.[p[0]]
    )
  );
}

function ruleDecision(
  ed: Editor,
  node: E,
  path: P,
  kind: 'merge' | 'normalize',
  root?: string
) {
  for (const e of rulesOf(ed)) {
    const rule = e[kind]?.removeEmpty;
    if (rule === undefined) continue;
    if (typeof rule === 'boolean') {
      if ((e.type ?? e.pluginKey) === node.type) return rule;
      continue;
    }
    const view =
      root && readStateOf(ed).root !== root
        ? createView(ed, { root })
        : undefined;
    try {
      const res = rule({ editor: view ?? ed, node, path, root });
      if (res !== undefined) return res;
    } finally {
      view?.destroy();
    }
  }
  return undefined;
}

function adjacent(tx: Tx, path: P, root: string | undefined, fwd: boolean) {
  const { schema } = tx;
  for (let n = path.length - 1; n >= 0; n -= 1) {
    const dest = [...path.slice(0, n), path[n] + (fwd ? 1 : -1)];
    const found = elAt(tx, dest, root);
    if (!found) continue;
    let node: ElementNode = found;
    for (;;) {
      const def = schema.nodes.get(node.type);
      if (def?.readOnly || def?.isolating) return undefined;
      if (schema.isVoid(node.type) || !node.children.length) break;
      const i: number = fwd ? 0 : node.children.length - 1;
      const ch: Descendant = node.children[i];
      if (!isEl(ch) || schema.isInline(ch.type)) break;
      dest.push(i);
      node = ch;
    }
    return { node, path: dest };
  }
  return undefined;
}

function caret(tx: Tx) {
  const s = tx.selection();
  if (!isCaret(s)) return undefined;
  const leaf = txtAt(tx, s.focus.path, s.root);
  return leaf
    ? { leaf, offset: s.focus.offset, path: s.focus.path, root: s.root }
    : undefined;
}

const leafMarks = ({ text: _t, ...rest }: Txt): Record<string, unknown> => rest;
const modesOf = (x: Editor | Tx) =>
  new Map(
    rulesOf(x).flatMap((r) =>
      r.selection?.affinity
        ? [[r.pluginKey, r.selection.affinity] as const]
        : []
    )
  );
const hasMode = (
  m: ReadonlyMap<string, string>,
  obj: object | null | undefined,
  ...ms: string[]
) =>
  Boolean(
    obj &&
    keys(obj).some(
      (k) => (obj as Record<string, unknown>)[k] && ms.includes(m.get(k) ?? '')
    )
  );
const stripModes = (
  m: ReadonlyMap<string, string>,
  leaf: Txt,
  both: boolean
) => {
  const kept = leafMarks(leaf);
  for (const k of keys(kept)) {
    const v = m.get(k);
    if (v === 'hard' || (both && v === 'outward')) delete kept[k];
  }
  return kept;
};

const affinityHandler = (op: 0 | 1 | 2, ...args: any[]): boolean => {
  if (op === 0) {
    const [ed, leaf, other] = args as [
      Editor,
      TextNode,
      Descendant | null | undefined,
    ];
    const m = modesOf(ed);
    return Boolean(
      m.size &&
      other &&
      isTxt(other) &&
      !hasSameLeafMarks(leaf, other) &&
      (hasMode(m, leaf, 'hard') || hasMode(m, other, 'hard'))
    );
  }
  if (op === 1) {
    const [ed, fp, leaf, kind, data] = args as [
      Editor,
      Point,
      Descendant | null | undefined,
      'delete' | 'insert',
      string,
    ];
    const m = modesOf(ed);
    if (!m.size || !leaf || !isTxt(leaf)) return false;
    if (kind === 'insert') {
      return fp.offset === leaf.text.length && hasMode(m, leaf, 'outward');
    }
    if (data !== 'deleteContentBackward' || (fp.path.at(-1) ?? 0) === 0) {
      return false;
    }
    const lo = leaf.text.charCodeAt(fp.offset - 1);
    const step = fp.offset >= 2 && lo >= 0xdc_00 && lo <= 0xdf_ff ? 2 : 1;
    return fp.offset === step && hasMode(m, leaf, 'directional');
  }
  const [ctx, cur, rawSel, navDir, adjPt, navCommit] = args as [
    {
      readonly editor: Editor;
      readonly readNode: (path: Path) => Descendant | null | undefined;
      readonly syncSelectionToDOM: (track?: undefined, force?: boolean) => void;
    },
    Selection | null,
    TextSelection,
    string,
    (p: Point, forward: boolean) => Point | null,
    (pt: Point) => void,
  ];
  const rev = navDir === 'ArrowLeft';
  const ed = ctx.editor;
  const { storedMarks } = ed.state;
  const m = modesOf(ed);
  if (!m.size) return false;
  let sel = rawSel;
  if (
    cur?.kind === 'text' &&
    pointEquals(cur.anchor, cur.focus) &&
    !pointEquals(cur.focus, rawSel.focus)
  ) {
    const cLeaf = ctx.readNode(cur.focus.path);
    const rLeaf = ctx.readNode(rawSel.focus.path);
    if (
      cLeaf &&
      isTxt(cLeaf) &&
      rLeaf &&
      isTxt(rLeaf) &&
      ((cur.focus.offset === 0 &&
        pointEquals(adjPt(cur.focus, false) ?? cur.focus, rawSel.focus)) ||
        (cur.focus.offset === cLeaf.text.length &&
          pointEquals(adjPt(cur.focus, true) ?? cur.focus, rawSel.focus))) &&
      !hasSameLeafMarks(cLeaf, rLeaf) &&
      (hasMode(m, cLeaf, 'hard') || hasMode(m, rLeaf, 'hard'))
    ) {
      sel = cur;
    }
  }
  const pt = sel.focus;
  const leaf = ctx.readNode(pt.path);
  if (!leaf || !isTxt(leaf) || RTL_RE.test(leaf.text)) return false;
  const hard = hasMode(m, leaf, 'hard');
  const other = ctx.readNode(sib(pt.path, rev ? -1 : 1));
  const otherText = other && isTxt(other) ? other : null;
  const runMove = () => {
    ed.tx(
      (tx) => {
        const tc = tx.selection();
        if (
          tc?.kind !== 'text' ||
          !pointEquals(tc.anchor, tc.focus) ||
          !pointEquals(pt, tc.focus)
        ) {
          tx.setSelection(sel);
        }
        tx.run(C.MoveSelection, {
          distance: 1,
          reverse: rev,
          unit: 'character',
        });
      },
      { origin: 'input:navigation', save: false, tags: ['semantic-command'] }
    );
    ctx.syncSelectionToDOM(undefined, true);
    return true;
  };
  if (pt.offset === (rev ? 0 : leaf.text.length)) {
    if (
      (otherText &&
        (hard || hasMode(m, otherText, 'hard')) &&
        !hasSameLeafMarks(leaf, otherText)) ||
      (!other && hard)
    ) {
      return runMove();
    }
    if (!other) {
      const adj = adjPt(pt, !rev);
      const adjLeaf =
        adj && !pathEquals(adj.path, pt.path) ? ctx.readNode(adj.path) : null;
      if (adjLeaf && isTxt(adjLeaf) && hasMode(m, adjLeaf, 'directional')) {
        return runMove();
      }
    }
    return false;
  }
  if (
    hard &&
    pt.offset === (rev ? leaf.text.length : 0) &&
    !ctx.readNode(sib(pt.path, rev ? 1 : -1)) &&
    !hasMode(m, storedMarks ?? leaf, 'hard')
  ) {
    return runMove();
  }
  if (!rev && otherText && !hasSameLeafMarks(leaf, otherText)) {
    const ch = leaf.text.charCodeAt(pt.offset);
    const step = ch >= 0xd8_00 && ch <= 0xdb_ff ? 2 : 1;
    if (
      pt.offset + step === leaf.text.length &&
      (hard ||
        hasMode(m, otherText, 'hard') ||
        hasMode(m, leaf, 'directional') ||
        hasMode(m, otherText, 'directional'))
    ) {
      navCommit({ offset: leaf.text.length, path: pt.path });
      return true;
    }
  }
  return false;
};

/** Applies mark boundary rules to arrow movement, typing, and deletion. */
export const AffinityPlugin =
  /*#__PURE__*/
  definePlugin({
    build: () => [
      provide(slotFacet, {
        component: [{ feature: 'affinity', intent: affinityHandler }],
        name: 'inputStages',
        pluginKey: 'affinity',
      }),
      override(C.InitializeSelection, ({ next, tx }) => {
        const res = next();
        const at = caret(tx);
        if (at && at.offset === at.leaf.text.length) {
          const p = sib(at.path, 1);
          const right = txtAt(tx, p, at.root);
          if (right && hasSameLeafMarks(at.leaf, right)) {
            tx.joinNodes(p, at.root);
          }
        }
        return res;
      }),
      override(C.MoveSelection, ({ input, next, tx }) => {
        const at = caret(tx);
        const {
          distance = 1,
          edge,
          reverse: rev,
          unit = 'character',
        } = input ?? {};
        if (!at || edge || distance !== 1 || unit !== 'character') {
          return next();
        }
        const m = modesOf(tx);
        if (!m.size) return next();
        const hard = hasMode(m, at.leaf, 'hard');
        if (at.offset !== (rev ? 0 : at.leaf.text.length)) {
          if (
            hard &&
            at.offset === (rev ? at.leaf.text.length : 0) &&
            !txtAt(tx, sib(at.path, rev ? 1 : -1), at.root) &&
            !hasMode(m, QN.marksGet(tx) ?? undefined, 'hard')
          ) {
            tx.setStoredMarks(null);
            return true;
          }
          return next();
        }
        const other = txtAt(tx, sib(at.path, rev ? -1 : 1), at.root);
        if (
          other &&
          (hard || hasMode(m, other, 'hard')) &&
          !hasSameLeafMarks(at.leaf, other)
        ) {
          return next({ ...input, unit: 'offset' });
        }
        if (!other && hard) {
          const curMarks = QN.marksGet(tx);
          if (hasMode(m, curMarks ?? undefined, 'hard')) {
            tx.setStoredMarks(stripModes(m, at.leaf, false));
            return true;
          }
          const res = next();
          const moved = caret(tx);
          if (
            moved &&
            pathEquals(moved.path, at.path) &&
            moved.offset === at.offset &&
            curMarks
          ) {
            tx.setStoredMarks(curMarks);
          }
          return res;
        }
        const res = next();
        const moved = caret(tx);
        if (
          !other &&
          moved &&
          !pathEquals(moved.path, at.path) &&
          hasMode(m, moved.leaf, 'directional')
        ) {
          tx.setStoredMarks(leafMarks(at.leaf));
        }
        return res;
      }),
      override(C.InsertText, ({ next, tx }) => {
        const at = caret(tx);
        const m = modesOf(tx);
        if (!at || at.offset !== at.leaf.text.length || !m.size) return next();
        const kept = { ...QN.marksGet(tx) };
        const np = sib(at.path, 1);
        const right = txtAt(tx, np, at.root);
        for (const k of keys(kept)) {
          if (m.get(k) === 'outward' && right?.[k] !== kept[k]) delete kept[k];
        }
        const probe = { ...kept, text: '' };
        if (
          right &&
          hasSameLeafMarks(right, probe) &&
          !hasSameLeafMarks(right, at.leaf)
        ) {
          selPt(tx, { offset: 0, path: np }, at.root);
        } else if (!hasSameLeafMarks(at.leaf, probe)) tx.setStoredMarks(kept);
        return next();
      }),
      ...[C.Delete, C.DeleteSlice].map((cmd) =>
        override(cmd as any, ({ input, next, tx }) => {
          const before = tx.selection();
          const prior =
            before?.kind === 'text'
              ? txtAt(tx, before.anchor.path, before.root)
              : undefined;
          const res = next();
          const at = caret(tx);
          const rec = isObj(input) ? input : undefined;
          const atArg = isObj(rec?.at) ? rec.at : undefined;
          if (
            !at ||
            before?.kind !== 'text' ||
            (atArg &&
              ![atArg.anchor, atArg.focus].some(
                (pt: unknown) =>
                  isObj(pt) && pointEquals(pt as unknown as Point, before.focus)
              ))
          ) {
            return res;
          }
          const m = modesOf(tx);
          if (
            prior?.text &&
            before.anchor.offset !== before.focus.offset &&
            hasMode(m, prior, 'hard', 'outward') &&
            !hasSameLeafMarks(prior, at.leaf)
          ) {
            tx.setStoredMarks(stripModes(m, prior, true));
          } else if (!at.leaf.text && hasMode(m, at.leaf, 'hard', 'outward')) {
            const kept = stripModes(m, at.leaf, true);
            const right = txtAt(tx, sib(at.path, 1), at.root);
            if (right && hasSameLeafMarks(right, { ...kept, text: '' })) {
              dropAt(tx, at.path, at.root);
              selPt(tx, { offset: 0, path: at.path }, at.root);
            }
            tx.setStoredMarks(kept);
          } else if (
            !at.offset &&
            hasMode(m, at.leaf, 'directional') &&
            rec?.direction === 'backward'
          ) {
            const lp = sib(at.path, -1);
            const left = txtAt(tx, lp, at.root);
            if (left) {
              selPt(tx, { offset: left.text.length, path: lp }, at.root);
              tx.setStoredMarks(leafMarks(at.leaf));
            }
          }
          return res;
        })
      ),
    ],
    key: 'affinity',
  });

/** Applies block editing rules to Enter, deletion, and empty-node normalization. */
export const OverridePlugin =
  /*#__PURE__*/
  definePlugin({
    build: () => [
      override(C.InsertBreak, ({ input, next, tx }) => {
        const rules = rulesOf(tx);
        if (rules.some((r) => r.singleLine)) return false;
        const { editor: ed, root: sRoot } = readStateOf(tx);
        const t = ed ? targets.get(ed)?.resolveImplicitTarget() : null;
        if (t) tx.setSelection({ ...t, kind: 'text', root: t.root ?? sRoot });
        if (rules.some((r) => r.singleBlock)) {
          textInsert(tx, '\n');
          return true;
        }
        const sel = tx.selection();
        if (sel?.kind !== 'text') return next();
        const { anchor, focus, root } = sel;
        const path = anchor.path.slice(0, -1);
        const blk = elAt(tx, path, root);
        if (!blk) return next();
        const { schema } = tx;
        const policy = rules.find(
          (r) => (r.type ?? r.pluginKey) === blk.type && r.break
        )?.break;
        const pPath = path.slice(0, -1);
        const parent = elAt(tx, pPath, root);
        const pDef = parent && schema.nodes.get(parent.type);
        const collapsed = pointEquals(anchor, focus);
        if (collapsed && policy?.empty === 'reset' && isEmpty(tx, blk)) {
          return blocksReset(tx, { at: path, root });
        }
        if (collapsed && policy?.emptyLineEnd === 'deleteExit') {
          const leaf = txtAt(tx, anchor.path, root);
          if (leaf?.text.endsWith('\n') && anchor.offset === leaf.text.length) {
            const max = parent ? pDef?.contentMax : schema.rootMax;
            const child = schema.createDefaultChild(parent?.type);
            if (
              (max !== undefined &&
                (parent?.children ?? tx.children(root)).length >= max) ||
              !isEl(child) ||
              !schema.canInsert(parent?.type ?? 'root', child.type, root)
            ) {
              return false;
            }
            const idx = (path.at(-1) ?? 0) + 1;
            textDeleteAt(
              tx,
              { offset: anchor.offset - 1, path: anchor.path },
              1,
              root
            );
            tx.insertNodes(pPath, idx, [child], root);
            selEdge(tx, [...pPath, idx], root);
            return true;
          }
        }
        return !(policy?.splitReset ?? blk.type === 'heading') ||
          (pDef?.contentMin === 0 && !pDef.defaultChild)
          ? next()
          : next({ ...input, splitReset: { unset: ['level'] } });
      }),
      override(C.Delete, ({ input, next, tx }) => {
        const sel = tx.selection();
        if (!isCaret(sel) || input?.at) return next();
        const { anchor, root } = sel;
        const { schema } = tx;
        const fwd = input?.direction === 'forward';
        const path = anchor.path.slice(0, -1);
        const blk = elAt(tx, path, root);
        if (!blk || schema.isInline(blk.type)) return next();
        const idx = path.at(-1) ?? 0;
        const edge = (fwd ? QN.pointsEnd : QN.pointsStart)(tx, path, root);
        if (!edge || !pointEquals(anchor, edge)) return next();
        const ed = readStateOf(tx).editor;
        if (root && ed && ownerSlot(ed, root)?.locked) return false;
        if (schema.isVoid(blk.type)) return next();
        let other = adjacent(tx, path, root, fwd);
        if (!other) return next();
        const cand = other.node;
        const base = () => schema.getElementBehavior(cand.type).selectable;
        const ok = ed
          ? runReadHooks(
              facet(tx, nodeSelectableFacet),
              ed,
              { element: cand },
              base
            )
          : base();
        if (!ok) {
          dropAt(tx, other.path, root);
          if (fwd || schema.isVoid(other.node.type)) return true;
          path[path.length - 1] -= 1;
          other = adjacent(tx, path, root, false);
          if (!other) return true;
        }
        const parent = path.slice(0, -1);
        if (schema.isVoid(other.node.type)) {
          if (!fwd && isEmpty(tx, blk)) dropAt(tx, path, root);
          selEdge(tx, other.path, root);
          return true;
        }
        if (
          !fwd &&
          idx > 0 &&
          isEmpty(tx, blk) &&
          elAt(tx, parent, root)?.type === 'blockquote'
        ) {
          dropAt(tx, path, root);
          selEdge(tx, other.path, root, true);
          return true;
        }
        if (
          fwd ||
          !isEmpty(tx, other.node) ||
          !pathEquals(parent, other.path.slice(0, -1))
        ) {
          return next();
        }
        const keep = ed
          ? joinKeepsPrefixOccupant(
              ed,
              [other.node, other.path],
              [blk, path],
              root
            )
          : false;
        const dec = ed
          ? ruleDecision(ed, other.node, other.path, 'merge', root)
          : undefined;
        if (
          !keep &&
          (blk.type === 'heading' ||
            (dec ??
              (other.node.type === 'paragraph' ||
                other.node.type === 'heading')) ||
            (elAt(tx, parent, root)?.type === 'blockquote' &&
              !isEmpty(tx, blk)))
        ) {
          return next();
        }
        dropAt(tx, path, root);
        tx.removeNodes(other.path, 0, other.node.children.length, root);
        tx.insertNodes(other.path, 0, blk.children, root);
        selEdge(tx, other.path, root);
        return true;
      }),
      provide(correctionFacet, {
        correct: ({ editor, node, path, root, tx }) => {
          if (
            isEl(node) &&
            isEmpty(tx, node) &&
            rulesOf(editor).some(
              (r) =>
                (r.type ?? r.pluginKey) === node.type &&
                r.normalize?.removeEmpty
            ) &&
            ruleDecision(editor, node, path, 'normalize', root)
          ) {
            nodesRemove(tx, { at: path, root });
          }
        },
        pluginKey: 'override',
      }),
    ],
    key: 'override',
  });
