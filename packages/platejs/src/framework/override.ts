import {
  type Descendant,
  type Editor,
  type EditorRead,
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  type Path,
  pathEquals,
  type Point,
  type TextSelection,
  type Transaction,
  type CompiledPluginEntry,
} from '../core';
import type { PluginCorrectionEntry } from '../core/commit-pipeline';
import { getEditorPluginRuntime } from '../core/editor-plugins';
import { createCoreEditorView } from '../view/editor-view';
import type { RootPluginSpecBase } from './plugin-definition';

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
}

function rules(entry?: CompiledPluginEntry): Rules | undefined {
  return entry?.options.rules ?? entry?.handle.spec.rules;
}

function isEmpty(tx: Transaction, node: Descendant): boolean {
  return isTextNode(node)
    ? !node.text
    : !tx.schema.isVoid(node.type) &&
        node.children.every((child) => isEmpty(tx, child));
}

function element(tx: Transaction, path: Path, root?: string) {
  const node = getNodeAtDoc(tx.value(), path, root);
  return node && isElementNode(node) ? node : undefined;
}

function select(tx: Transaction, path: Path, root?: string, end = false) {
  const pt: Point | undefined = end
    ? tx.points.end(path, root)
    : tx.points.start(path, root);
  if (pt) tx.setSelection({ kind: 'text', anchor: pt, focus: pt, root });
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
  const collapsed =
    pathEquals(anchor.path, focus.path) && anchor.offset === focus.offset;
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
  if (
    sel?.kind !== 'text' ||
    input?.at ||
    !pathEquals(sel.anchor.path, sel.focus.path) ||
    sel.anchor.offset !== sel.focus.offset
  ) {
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
  if (
    !edge ||
    !pathEquals(anchor.path, edge.path) ||
    anchor.offset !== edge.offset
  ) {
    return next();
  }
  if (root && ownerSlot(editor, root)?.locked) return false;
  if (tx.schema.isVoid(block.type)) return next();
  let other = adjacent(tx, path, root, forward);
  if (!other) return next();
  const runtime = getEditorPluginRuntime(editor);
  const candidate = other.node;
  const selectable = () =>
    tx.schema.getElementBehavior(candidate.type).selectable;
  const canSelect =
    runtime?.runWithReadMiddleware(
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
    tx.removeNodes(parent, index, 1, root);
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
      other.node.type === 'paragraph' ||
      decision(editor, other.node, other.path, 'merge', root) === true)
  ) {
    return next();
  }
  if (
    !keep &&
    element(tx, parent, root)?.type === 'blockquote' &&
    !isEmpty(tx, block)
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
