import { hasSameLeafMarks, pathEquals } from './clone';
import { override } from './command';
import {
  Delete,
  DeleteSlice,
  InitializeSelection,
  InsertBreak,
  InsertText,
  MoveSelection,
} from './commands';
import type { Editor } from './editor-types';
import { facet, provide } from './facet';
import {
  correctionFacet,
  editingRuleFacet,
  nodeSelectableFacet,
  runReadHooks,
} from './facets';
import { definePlugin } from './plugin';
import { isObj } from './plugin-utils';
import { nodeGet, rootsGet } from './queries/nodes';
import { pointsEnd, pointsStart } from './queries/points';
import { marksGet } from './queries/selection';
import { readStateOf } from './reader';
import { createView } from './scope';
import { getNodeAtDoc } from './steps';
import type { Transaction } from './tx-types';
import {
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
  type Path,
  type Point,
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

const targets =
  /*#__PURE__*/
  new WeakMap<Editor, TargetRuntime>();

/** Resolves an implicit command target in the invoking view. */
export function setEditorTargetRuntime(
  editor: Editor,
  runtime: TargetRuntime | null
): void {
  if (runtime) targets.set(editor, runtime);
  else targets.delete(editor);
}

const samePoint = (a: Point, b: Point) =>
  a.offset === b.offset && pathEquals(a.path, b.path);

const isEmptyNode = (tx: Transaction, node: Descendant): boolean =>
  isTextNode(node)
    ? !node.text
    : !tx.schema.isVoid(node.type) &&
      node.children.every((child) => isEmptyNode(tx, child));

const elementAt = (tx: Transaction, path: Path, root?: string) => {
  const node = getNodeAtDoc(tx.getValue(), path, root);
  return node && isElementNode(node) ? node : undefined;
};

const textAt = (tx: Transaction, path: Path, root?: string) => {
  const node = getNodeAtDoc(tx.getValue(), path, root);
  return node && isTextNode(node) ? node : undefined;
};

const selectPt = (tx: Transaction, pt: Point, root?: string) =>
  tx.setSelection({ anchor: pt, focus: pt, kind: 'text', root });

function selectEdge(tx: Transaction, path: Path, root?: string, end = false) {
  const pt = end ? pointsEnd(tx, path, root) : pointsStart(tx, path, root);
  if (pt) selectPt(tx, pt, root);
}

function ownerSlot(editor: Editor, root: string) {
  const owner = rootsGet(editor).find((r) => r.root === root)?.owners[0];
  if (!owner) return undefined;
  const node = nodeGet(editor, owner.path, owner.root);
  if (!node || !isElementNode(node)) return undefined;
  const { schema } = readStateOf(editor);
  const slot = schema.getElementContentRoots(node.type)[owner.slot] as
    | { content?: { prefix?: readonly unknown[] }; prefix?: readonly unknown[] }
    | undefined;
  return {
    locked: schema.getElementBehavior(node.type).readOnly,
    prefix: slot?.content?.prefix ?? slot?.prefix,
  };
}

type Entry = readonly [ElementNode, Path];

/** Returns whether joining `left` and `right` keeps a schema prefix occupant at `left`'s slot. */
export function joinKeepsPrefixOccupant(
  editor: Editor,
  left: Entry,
  right: Entry,
  root = readStateOf(editor).root
): boolean {
  const [, path] = left;
  if (
    path.length !== 1 ||
    right[1].length !== 1 ||
    path[0] + 1 !== right[1][0]
  ) {
    return false;
  }
  return Boolean(
    (root
      ? ownerSlot(editor, root)?.prefix
      : readStateOf(editor).schema.rootConstraint?.prefix)?.[path[0]]
  );
}

function ruleDecision(
  editor: Editor,
  node: ElementNode,
  path: Path,
  kind: 'merge' | 'normalize',
  root?: string
): boolean | undefined {
  for (const entry of facet(editor, editingRuleFacet)) {
    const rule = entry[kind]?.removeEmpty;
    if (rule === undefined) continue;
    if (typeof rule === 'boolean') {
      if ((entry.type ?? entry.pluginKey) === node.type) return rule;
      continue;
    }
    const view =
      root && readStateOf(editor).root !== root
        ? createView(editor, { root })
        : undefined;
    const scoped = view ?? editor;
    try {
      const result = rule({ editor: scoped, node, path, root });
      if (result !== undefined) return result;
    } finally {
      view?.destroy();
    }
  }
  return undefined;
}

const findBreakPolicy = (tx: Transaction, blockType: string) => {
  for (const r of facet(tx, editingRuleFacet)) {
    if ((r.type ?? r.pluginKey) === blockType && r.break) return r.break;
  }
  return undefined;
};

const hasSingleLine = (tx: Transaction) =>
  facet(tx, editingRuleFacet).some((r) => r.singleLine);

const hasSingleBlock = (tx: Transaction) =>
  facet(tx, editingRuleFacet).some((r) => r.singleBlock);

function adjacent(
  tx: Transaction,
  path: Path,
  root: string | undefined,
  forward: boolean
) {
  for (let n = path.length - 1; n >= 0; n--) {
    const dest = [...path.slice(0, n), path[n] + (forward ? 1 : -1)];
    let node = elementAt(tx, dest, root);
    if (!node) continue;
    while (node) {
      const def = tx.schema.nodes.get(node.type);
      if (def?.readOnly || def?.isolating) return undefined;
      if (tx.schema.isVoid(node.type) || !node.children.length) break;
      const index: number = forward ? 0 : node.children.length - 1;
      const child: Descendant = node.children[index];
      if (!isElementNode(child) || tx.schema.isInline(child.type)) break;
      dest.push(index);
      node = child;
    }
    return { node, path: dest };
  }
  return undefined;
}

const sibling = (path: Path, dir: number) => [
  ...path.slice(0, -1),
  (path.at(-1) ?? 0) + dir,
];

function caret(tx: Transaction) {
  const sel = tx.selection();
  if (sel?.kind !== 'text' || !samePoint(sel.anchor, sel.focus)) {
    return undefined;
  }
  const leaf = textAt(tx, sel.focus.path, sel.root);
  return leaf
    ? { leaf, offset: sel.focus.offset, path: sel.focus.path, root: sel.root }
    : undefined;
}

const leafMarks = ({ text: _t, ...rest }: TextNode): Record<string, unknown> =>
  rest;

const affinityModesOf = (tx: Transaction) => {
  const modes = new Map<string, string>();
  for (const r of facet(tx, editingRuleFacet)) {
    if (r.selection?.affinity) modes.set(r.pluginKey, r.selection.affinity);
  }
  return modes;
};

const hasAffinityMode = (
  modes: ReadonlyMap<string, string>,
  leaf: TextNode | undefined,
  mode: string
) => Boolean(leaf && Object.keys(leaf).some((k) => modes.get(k) === mode));

const stripAffinityModes = (
  modes: ReadonlyMap<string, string>,
  leaf: TextNode,
  both: boolean
) => {
  const kept = leafMarks(leaf);
  for (const k of Object.keys(kept)) {
    const m = modes.get(k);
    if (m === 'hard' || (both && m === 'outward')) delete kept[k];
  }
  return kept;
};

/** Applies mark boundary rules to arrow movement, typing, and deletion. */
export const AffinityPlugin =
  /*#__PURE__*/
  definePlugin({
    build: () => [
      override(InitializeSelection, ({ next, tx }) => {
        const result = next();
        const at = caret(tx);
        if (at && at.offset === at.leaf.text.length) {
          const path = sibling(at.path, 1);
          const right = textAt(tx, path, at.root);
          if (right && hasSameLeafMarks(at.leaf, right)) {
            tx.joinNodes(path, at.root);
          }
        }
        return result;
      }),
      override(MoveSelection, ({ input, next, tx }) => {
        const at = caret(tx);
        if (
          !at ||
          input?.edge ||
          (input?.distance ?? 1) !== 1 ||
          (input?.unit ?? 'character') !== 'character'
        ) {
          return next();
        }
        const modes = affinityModesOf(tx);
        const reverse = Boolean(input?.reverse);
        if (at.offset !== (reverse ? 0 : at.leaf.text.length)) return next();
        const other = textAt(tx, sibling(at.path, reverse ? -1 : 1), at.root);
        const hard = hasAffinityMode(modes, at.leaf, 'hard');
        if (
          other &&
          (hard || hasAffinityMode(modes, other, 'hard')) &&
          !hasSameLeafMarks(at.leaf, other)
        ) {
          return next({ ...input, unit: 'offset' });
        }
        if (
          !other &&
          hard &&
          Object.keys(marksGet(tx) ?? {}).some((k) => modes.get(k) === 'hard')
        ) {
          tx.setStoredMarks(stripAffinityModes(modes, at.leaf, false));
          return true;
        }
        const result = next();
        const moved = caret(tx);
        if (
          !other &&
          moved &&
          !pathEquals(moved.path, at.path) &&
          hasAffinityMode(modes, moved.leaf, 'directional')
        ) {
          tx.setStoredMarks(leafMarks(at.leaf));
        }
        return result;
      }),
      override(InsertText, ({ next, tx }) => {
        const at = caret(tx);
        const modes = affinityModesOf(tx);
        if (!at || at.offset !== at.leaf.text.length || !modes.size) {
          return next();
        }
        const kept = { ...marksGet(tx) };
        const nextPath = sibling(at.path, 1);
        const right = textAt(tx, nextPath, at.root);
        for (const k of Object.keys(kept)) {
          if (modes.get(k) === 'outward' && right?.[k] !== kept[k]) {
            delete kept[k];
          }
        }
        if (
          right &&
          hasSameLeafMarks(right, { ...kept, text: '' }) &&
          !hasSameLeafMarks(right, at.leaf)
        ) {
          selectPt(tx, { offset: 0, path: nextPath }, at.root);
        } else if (!hasSameLeafMarks(at.leaf, { ...kept, text: '' })) {
          tx.setStoredMarks(kept);
        }
        return next();
      }),
      ...[Delete, DeleteSlice].map((cmd) =>
        override(cmd as any, ({ input, next, tx }) => {
          const before = tx.selection();
          const prior =
            before?.kind === 'text'
              ? textAt(tx, before.anchor.path, before.root)
              : undefined;
          const result = next();
          const at = caret(tx);
          const inputRec = isObj(input) ? input : undefined;
          const atArg = isObj(inputRec?.at) ? inputRec.at : undefined;
          if (
            !at ||
            before?.kind !== 'text' ||
            (atArg &&
              ![atArg.anchor, atArg.focus].some(
                (pt: unknown) =>
                  isObj(pt) && samePoint(pt as unknown as Point, before.focus)
              ))
          ) {
            return result;
          }
          const modes = affinityModesOf(tx);
          const hasHardOrOut = (leaf: TextNode | undefined) =>
            hasAffinityMode(modes, leaf, 'hard') ||
            hasAffinityMode(modes, leaf, 'outward');
          if (
            prior?.text &&
            before.anchor.offset !== before.focus.offset &&
            hasHardOrOut(prior) &&
            !hasSameLeafMarks(prior, at.leaf)
          ) {
            tx.setStoredMarks(stripAffinityModes(modes, prior, true));
          } else if (!at.leaf.text && hasHardOrOut(at.leaf)) {
            const kept = stripAffinityModes(modes, at.leaf, true);
            const right = textAt(tx, sibling(at.path, 1), at.root);
            if (right && hasSameLeafMarks(right, { ...kept, text: '' })) {
              tx.removeNodes(
                at.path.slice(0, -1),
                at.path.at(-1) ?? 0,
                1,
                at.root
              );
              selectPt(tx, { offset: 0, path: at.path }, at.root);
            }
            tx.setStoredMarks(kept);
          } else if (
            !at.offset &&
            hasAffinityMode(modes, at.leaf, 'directional') &&
            inputRec?.direction === 'backward'
          ) {
            const leftPath = sibling(at.path, -1);
            const left = textAt(tx, leftPath, at.root);
            if (left) {
              selectPt(
                tx,
                { offset: left.text.length, path: leftPath },
                at.root
              );
              tx.setStoredMarks(leafMarks(at.leaf));
            }
          }
          return result;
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
      override(InsertBreak, ({ input, next, tx }) => {
        if (hasSingleLine(tx)) return false;
        const ed = readStateOf(tx).editor;
        const target = ed ? targets.get(ed)?.resolveImplicitTarget() : null;
        if (target) {
          tx.setSelection({
            ...target,
            kind: 'text',
            root: target.root ?? readStateOf(tx).root,
          });
        }
        if (hasSingleBlock(tx)) {
          textInsert(tx, '\n');
          return true;
        }
        const sel = tx.selection();
        if (sel?.kind !== 'text') return next();
        const { anchor, focus, root } = sel;
        const path = anchor.path.slice(0, -1);
        const block = elementAt(tx, path, root);
        if (!block) return next();
        const policy = findBreakPolicy(tx, block.type);
        const parentPath = path.slice(0, -1);
        const parent = elementAt(tx, parentPath, root);
        const parentDef = parent && tx.schema.nodes.get(parent.type);
        const collapsed = samePoint(anchor, focus);
        const index = path.at(-1) ?? 0;
        if (collapsed && policy?.empty === 'reset' && isEmptyNode(tx, block)) {
          return blocksReset(tx, { at: path, root });
        }
        if (collapsed && policy?.emptyLineEnd === 'deleteExit') {
          const leaf = getNodeAtDoc(tx.getValue(), anchor.path, root);
          if (
            leaf &&
            isTextNode(leaf) &&
            leaf.text.endsWith('\n') &&
            anchor.offset === leaf.text.length
          ) {
            const max = parent ? parentDef?.contentMax : tx.schema.rootMax;
            if (
              max !== undefined &&
              (parent?.children ?? tx.children(root)).length >= max
            ) {
              return false;
            }
            const child = tx.schema.createDefaultChild(parent?.type);
            if (
              !isElementNode(child) ||
              !tx.schema.canInsert(parent?.type ?? 'root', child.type, root)
            ) {
              return false;
            }
            textDeleteAt(
              tx,
              { offset: anchor.offset - 1, path: anchor.path },
              1,
              root
            );
            tx.insertNodes(parentPath, index + 1, [child], root);
            selectEdge(tx, [...parentPath, index + 1], root);
            return true;
          }
        }
        if (
          !(policy?.splitReset ?? block.type === 'heading') ||
          (parentDef?.contentMin === 0 && !parentDef.defaultChild)
        ) {
          return next();
        }
        return next({ ...input, splitReset: { unset: ['level'] } });
      }),
      override(Delete, ({ input, next, tx }) => {
        const sel = tx.selection();
        if (
          sel?.kind !== 'text' ||
          input?.at ||
          !samePoint(sel.anchor, sel.focus)
        ) {
          return next();
        }
        const { anchor, root } = sel;
        const forward = input?.direction === 'forward';
        const path = anchor.path.slice(0, -1);
        const block = elementAt(tx, path, root);
        if (!block || tx.schema.isInline(block.type)) return next();
        const parent = path.slice(0, -1);
        const index = path.at(-1) ?? 0;
        const edge = forward
          ? pointsEnd(tx, path, root)
          : pointsStart(tx, path, root);
        if (!edge || !samePoint(anchor, edge)) return next();
        const ed = readStateOf(tx).editor;
        if (root && ed && ownerSlot(ed, root)?.locked) return false;
        if (tx.schema.isVoid(block.type)) return next();
        let other = adjacent(tx, path, root, forward);
        if (!other) return next();
        const candidate = other.node;
        const baseSelectable = () =>
          tx.schema.getElementBehavior(candidate.type).selectable;
        const canSelect = ed
          ? runReadHooks(
              facet(tx, nodeSelectableFacet),
              ed,
              { element: candidate },
              baseSelectable
            )
          : baseSelectable();
        if (!canSelect) {
          tx.removeNodes(
            other.path.slice(0, -1),
            other.path.at(-1) ?? 0,
            1,
            root
          );
          if (forward || tx.schema.isVoid(other.node.type)) return true;
          path[path.length - 1] -= 1;
          other = adjacent(tx, path, root, false);
          if (!other) return true;
        }
        const dropBlock = () =>
          tx.removeNodes(parent, path.at(-1) ?? 0, 1, root);
        if (tx.schema.isVoid(other.node.type)) {
          if (!forward && isEmptyNode(tx, block)) dropBlock();
          selectEdge(tx, other.path, root);
          return true;
        }
        if (
          !forward &&
          index > 0 &&
          isEmptyNode(tx, block) &&
          elementAt(tx, parent, root)?.type === 'blockquote'
        ) {
          dropBlock();
          selectEdge(tx, other.path, root, true);
          return true;
        }
        if (
          forward ||
          !isEmptyNode(tx, other.node) ||
          !pathEquals(parent, other.path.slice(0, -1))
        ) {
          return next();
        }
        const keep = ed
          ? joinKeepsPrefixOccupant(
              ed,
              [other.node, other.path],
              [block, path],
              root
            )
          : false;
        if (
          !keep &&
          (block.type === 'heading' ||
            ((ed
              ? ruleDecision(ed, other.node, other.path, 'merge', root)
              : undefined) ??
              (other.node.type === 'paragraph' ||
                other.node.type === 'heading')) ||
            (elementAt(tx, parent, root)?.type === 'blockquote' &&
              !isEmptyNode(tx, block)))
        ) {
          return next();
        }
        dropBlock();
        tx.removeNodes(other.path, 0, other.node.children.length, root);
        tx.insertNodes(other.path, 0, block.children, root);
        selectEdge(tx, other.path, root);
        return true;
      }),
      provide(correctionFacet, {
        correct: ({ editor, node, path, root, tx }) => {
          if (!isElementNode(node) || !isEmptyNode(tx, node)) return;
          const hasRule = facet(editor, editingRuleFacet).some(
            (r) =>
              (r.type ?? r.pluginKey) === node.type && r.normalize?.removeEmpty
          );
          if (!hasRule) return;
          if (ruleDecision(editor, node, path, 'normalize', root)) {
            nodesRemove(tx, { at: path, root });
          }
        },
        pluginKey: 'override',
      }),
    ],
    key: 'override',
  });
