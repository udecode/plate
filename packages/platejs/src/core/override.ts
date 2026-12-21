import { hasSameLeafMarks, pathEquals } from './clone';
import type { PluginCorrectionEntry } from './commit-pipeline';
import { getEditorPluginRuntime } from './editor-plugins';
import type { Editor, EditorRead } from './editor-types';
import type { RootPluginSpecBase } from './plugin-definition';
import type { CompiledPluginEntry } from './plugins';
import { createCoreEditorView } from './scope';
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
) {
  if (runtime) targets.set(editor, runtime);
  else targets.delete(editor);
}

interface RuleContext {
  node: ElementNode;
  path: Path;
  read: Record<string, unknown>;
  state: EditorRead;
}

type Removal = boolean | ((ctx: RuleContext) => boolean | undefined);
interface Rules {
  break?: { splitReset?: boolean; empty?: string; emptyLineEnd?: string };
  merge?: { removeEmpty?: Removal };
  normalize?: { removeEmpty?: Removal };
  selection?: { affinity?: string };
}

const samePoint = (a: Point, b: Point) =>
  a.offset === b.offset && pathEquals(a.path, b.path);

const rules = (entry?: CompiledPluginEntry): Rules | undefined =>
  entry?.options.rules ?? entry?.handle.spec.rules;

const isEmpty = (tx: Transaction, node: Descendant): boolean =>
  isTextNode(node)
    ? !node.text
    : !tx.schema.isVoid(node.type) &&
      node.children.every((child) => isEmpty(tx, child));

const element = (tx: Transaction, path: Path, root?: string) => {
  const node = getNodeAtDoc(tx.value(), path, root);
  return node && isElementNode(node) ? node : undefined;
};

const textAt = (tx: Transaction, path: Path, root?: string) => {
  const node = getNodeAtDoc(tx.value(), path, root);
  return node && isTextNode(node) ? node : undefined;
};

const selectPt = (tx: Transaction, pt: Point, root?: string) =>
  tx.setSelection({ anchor: pt, focus: pt, kind: 'text', root });

function select(tx: Transaction, path: Path, root?: string, end = false) {
  const pt: Point | undefined = end
    ? tx.points.end(path, root)
    : tx.points.start(path, root);
  if (pt) selectPt(tx, pt, root);
}

function ownerSlot(editor: Editor, root: string) {
  const owner = editor.read.roots().find((r) => r.root === root)?.owners[0];
  if (!owner) return undefined;
  const node = editor.read.node(owner.path, owner.root);
  if (!node || !isElementNode(node)) return undefined;
  const slot = editor.kit.schema.getElementContentRoots(node.type)[
    owner.slot
  ] as
    | { content?: { prefix?: readonly unknown[] }; prefix?: readonly unknown[] }
    | undefined;
  return {
    locked: editor.kit.schema.getElementBehavior(node.type).readOnly,
    prefix: slot?.content?.prefix ?? slot?.prefix,
  };
}

type Entry = readonly [ElementNode, Path];
export function joinKeepsPrefixOccupant(
  editor: Editor,
  left: Entry,
  right: Entry,
  state: EditorRead,
  root = state.view.root()
) {
  const [, path] = left;
  if (
    path.length !== 1 ||
    right[1].length !== 1 ||
    path[0] + 1 !== right[1][0]
  ) {
    return false;
  }
  return !!(
    root
      ? ownerSlot(editor, root)?.prefix
      : editor.kit.schema.rootConstraint?.prefix
  )?.[path[0]];
}

function decision(
  editor: Editor,
  node: ElementNode,
  path: Path,
  kind: 'merge' | 'normalize',
  root?: string
) {
  for (const entry of editor.kit.pluginsOrdered) {
    const rule = rules(entry)?.[kind]?.removeEmpty;
    if (rule === undefined) continue;
    if (typeof rule === 'boolean') {
      if ((entry.elementType ?? entry.key) === node.type) return rule;
      continue;
    }
    const view =
      root && editor.read.view.root() !== root
        ? createCoreEditorView(editor, { root })
        : undefined;
    const scoped = view ?? editor;
    try {
      const result = rule({
        node,
        path,
        state: scoped.read,
        read: scoped.plugin(entry.handle).read,
      });
      if (result !== undefined) return result;
    } finally {
      view?.destroy();
    }
  }
  return undefined;
}

export const removeEmpty: NonNullable<PluginCorrectionEntry['correct']> = ({
  editor,
  tx,
  path,
  node,
  root,
}) => {
  if (
    !isElementNode(node) ||
    !rules(editor.kit.pluginsByKey.get(node.type))?.normalize?.removeEmpty ||
    !isEmpty(tx, node)
  ) {
    return;
  }
  if (decision(editor, node, path, 'normalize', root)) {
    tx.nodes.remove({ at: path, root });
  }
};

type Command = Parameters<
  Parameters<NonNullable<RootPluginSpecBase['commands']>>[0]['around']
>[1];

const insertBreak: Command = ({ editor, tx, next, input }) => {
  if (editor.kit.pluginsByKey.has('singleLine')) return false;
  const target = targets.get(editor)?.resolveImplicitTarget();
  if (target) {
    tx.setSelection({
      ...target,
      kind: 'text',
      root: target.root ?? editor.read.view.root(),
    });
  }
  if (editor.kit.pluginsByKey.has('singleBlock')) {
    tx.text.insert('\n');
    return true;
  }
  const sel = tx.selection();
  if (sel?.kind !== 'text') return next();
  const { root, anchor, focus } = sel;
  const path = anchor.path.slice(0, -1);
  const block = element(tx, path, root);
  if (!block) return next();
  const policy = rules(editor.kit.pluginsByKey.get(block.type))?.break;
  const parentPath = path.slice(0, -1);
  const parent = element(tx, parentPath, root);
  const parentDef = parent && tx.schema.nodes.get(parent.type);
  const collapsed = samePoint(anchor, focus);
  const index = path.at(-1) ?? 0;
  if (collapsed && policy?.empty === 'reset' && isEmpty(tx, block)) {
    return tx.blocks.reset({ at: path, root });
  }
  if (collapsed && policy?.emptyLineEnd === 'deleteExit') {
    const leaf = getNodeAtDoc(tx.value(), anchor.path, root);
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
      tx.deleteText(anchor.path, anchor.offset - 1, 1, root);
      tx.insertNodes(parentPath, index + 1, [child], root);
      select(tx, [...parentPath, index + 1], root);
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
};

function adjacent(
  tx: Transaction,
  path: Path,
  root: string | undefined,
  forward: boolean
) {
  for (let n = path.length - 1; n >= 0; n--) {
    const dest = [...path.slice(0, n), path[n] + (forward ? 1 : -1)];
    let node = element(tx, dest, root);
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

const deleteAtEdge: Command = ({ editor, tx, input, next }) => {
  const sel = tx.selection();
  if (sel?.kind !== 'text' || input?.at || !samePoint(sel.anchor, sel.focus)) {
    return next();
  }
  const { anchor, root } = sel;
  const forward = input?.direction === 'forward';
  const path = anchor.path.slice(0, -1);
  const block = element(tx, path, root);
  if (!block || tx.schema.isInline(block.type)) return next();
  const parent = path.slice(0, -1);
  const index = path.at(-1) ?? 0;
  const edge = forward
    ? tx.points.end(path, root)
    : tx.points.start(path, root);
  if (!edge || !samePoint(anchor, edge)) {
    return next();
  }
  if (root && ownerSlot(editor, root)?.locked) return false;
  if (tx.schema.isVoid(block.type)) return next();
  let other = adjacent(tx, path, root, forward);
  if (!other) return next();
  const candidate = other.node;
  const selectable = () =>
    tx.schema.getElementBehavior(candidate.type).selectable;
  const canSelect =
    getEditorPluginRuntime(editor)?.runWithReadMiddleware(
      'nodes.isSelectable',
      { element: other.node },
      selectable,
      editor
    ) ?? selectable();
  if (!canSelect) {
    tx.removeNodes(other.path.slice(0, -1), other.path.at(-1) ?? 0, 1, root);
    if (forward || tx.schema.isVoid(other.node.type)) return true;
    path[path.length - 1] -= 1;
    other = adjacent(tx, path, root, false);
    if (!other) return true;
  }
  if (tx.schema.isVoid(other.node.type)) {
    if (!forward && isEmpty(tx, block)) {
      tx.removeNodes(parent, path.at(-1) ?? 0, 1, root);
    }
    select(tx, other.path, root);
    return true;
  }
  if (
    !forward &&
    index > 0 &&
    isEmpty(tx, block) &&
    element(tx, parent, root)?.type === 'blockquote'
  ) {
    tx.removeNodes(parent, path.at(-1) ?? 0, 1, root);
    select(tx, other.path, root, true);
    return true;
  }
  if (
    forward ||
    !isEmpty(tx, other.node) ||
    !pathEquals(parent, other.path.slice(0, -1))
  ) {
    return next();
  }
  const keep = joinKeepsPrefixOccupant(
    editor,
    [other.node, other.path],
    [block, path],
    editor.read,
    root
  );
  if (
    !keep &&
    (block.type === 'heading' ||
      (decision(editor, other.node, other.path, 'merge', root) ??
        (other.node.type === 'paragraph' || other.node.type === 'heading')) ||
      (element(tx, parent, root)?.type === 'blockquote' && !isEmpty(tx, block)))
  ) {
    return next();
  }
  tx.removeNodes(parent, path.at(-1) ?? 0, 1, root);
  tx.removeNodes(other.path, 0, other.node.children.length, root);
  tx.insertNodes(other.path, 0, block.children, root);
  select(tx, other.path, root);
  return true;
};

export const overrideCommands: NonNullable<RootPluginSpecBase['commands']> = ({
  around,
}) => [around('delete', deleteAtEdge), around('insertBreak', insertBreak)];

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

export const affinityCommands: NonNullable<RootPluginSpecBase['commands']> = ({
  around,
  editor,
}) => {
  const modes = new Map<string, string>();
  for (const entry of editor.kit.pluginsOrdered) {
    const mode = rules(entry)?.selection?.affinity;
    if (mode) modes.set(entry.key, mode);
  }
  const has = (leaf: TextNode | undefined, mode: string) =>
    !!leaf && Object.keys(leaf).some((k) => modes.get(k) === mode);
  const stripModes = (leaf: TextNode, both: boolean) => {
    const kept = leafMarks(leaf);
    for (const k of Object.keys(kept)) {
      const m = modes.get(k);
      if (m === 'hard' || (both && m === 'outward')) delete kept[k];
    }
    return kept;
  };
  return [
    around('initializeSelection', ({ next, tx }) => {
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
    around('moveSelection', ({ input, next, tx }) => {
      const at = caret(tx);
      if (
        !at ||
        input?.edge ||
        (input?.distance ?? 1) !== 1 ||
        (input?.unit ?? 'character') !== 'character'
      ) {
        return next();
      }
      const reverse = !!input?.reverse;
      if (at.offset !== (reverse ? 0 : at.leaf.text.length)) return next();
      const other = textAt(tx, sibling(at.path, reverse ? -1 : 1), at.root);
      const hard = has(at.leaf, 'hard');
      if (
        other &&
        (hard || has(other, 'hard')) &&
        !hasSameLeafMarks(at.leaf, other)
      ) {
        return next({ ...input, unit: 'offset' });
      }
      if (
        !other &&
        hard &&
        Object.keys(editor.read.marks() ?? {}).some(
          (k) => modes.get(k) === 'hard'
        )
      ) {
        tx.setStoredMarks(stripModes(at.leaf, false));
        return true;
      }
      const result = next();
      const moved = caret(tx);
      if (
        !other &&
        moved &&
        !pathEquals(moved.path, at.path) &&
        has(moved.leaf, 'directional')
      ) {
        tx.setStoredMarks(leafMarks(at.leaf));
      }
      return result;
    }),
    around('insertText', ({ next, tx }) => {
      const at = caret(tx);
      if (!at || at.offset !== at.leaf.text.length || !modes.size) {
        return next();
      }
      const kept = { ...editor.read.marks() };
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
    ...['delete', 'deleteSlice'].map((name) =>
      around(name, ({ input, next, tx }) => {
        const before = tx.selection();
        const prior =
          before?.kind === 'text'
            ? textAt(tx, before.anchor.path, before.root)
            : undefined;
        const result = next();
        const at = caret(tx);
        if (
          !at ||
          before?.kind !== 'text' ||
          (input?.at &&
            ![input.at.anchor, input.at.focus].some(
              (pt) => pt && samePoint(pt, before.focus)
            ))
        ) {
          return result;
        }
        if (
          prior?.text &&
          before.anchor.offset !== before.focus.offset &&
          (has(prior, 'hard') || has(prior, 'outward')) &&
          !hasSameLeafMarks(prior, at.leaf)
        ) {
          tx.setStoredMarks(stripModes(prior, true));
        } else if (
          !at.leaf.text &&
          (has(at.leaf, 'hard') || has(at.leaf, 'outward'))
        ) {
          const kept = stripModes(at.leaf, true);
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
          has(at.leaf, 'directional') &&
          input?.direction === 'backward'
        ) {
          const leftPath = sibling(at.path, -1);
          const left = textAt(tx, leftPath, at.root);
          if (left) {
            selectPt(tx, { offset: left.text.length, path: leftPath }, at.root);
            tx.setStoredMarks(leafMarks(at.leaf));
          }
        }
        return result;
      })
    ),
  ];
};
