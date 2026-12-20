import {
  type Editor,
  getNodeAtDoc,
  isTextNode,
  pathEquals,
  type Path,
  type Transaction,
  type Point,
  type TextNode,
} from '../core';
import { hasSameLeafMarks } from '../core/clone';
import type { RootPluginSpecBase } from './plugin-definition';

function textAt(tx: Transaction, path: Path, root?: string) {
  const node = getNodeAtDoc(tx.value(), path, root);
  return node && isTextNode(node) ? node : undefined;
}

const sibling = (path: Path, direction: number) => [
  ...path.slice(0, -1),
  (path.at(-1) ?? 0) + direction,
];

function caret(tx: Transaction) {
  const sel = tx.selection();
  if (
    sel?.kind !== 'text' ||
    !pathEquals(sel.anchor.path, sel.focus.path) ||
    sel.anchor.offset !== sel.focus.offset
  ) {
    return undefined;
  }
  const leaf = textAt(tx, sel.focus.path, sel.root);
  if (leaf) {
    return {
      leaf,
      path: sel.focus.path,
      offset: sel.focus.offset,
      root: sel.root,
    };
  }
  return undefined;
}

function select(tx: Transaction, point: Point, root?: string) {
  tx.setSelection({ kind: 'text', anchor: point, focus: point, root });
}

function marks(leaf: TextNode): Record<string, unknown> {
  const { text: _text, ...rest } = leaf;
  return rest;
}

function affinityModes(editor: Editor) {
  const modes = new Map<string, string>();
  for (const { key, options, handle } of editor.kit.pluginsOrdered) {
    const rules: { selection?: { affinity?: string } } | undefined =
      options.rules ?? handle.spec.rules;
    const mode = rules?.selection?.affinity;
    if (mode) modes.set(key, mode);
  }
  return modes;
}

export const affinityCommands: NonNullable<RootPluginSpecBase['commands']> = ({
  editor,
  around,
}) => {
  const modes = affinityModes(editor);
  const has = (leaf: TextNode | undefined, mode: string) =>
    !!leaf && Object.keys(leaf).some((key) => modes.get(key) === mode);
  const withoutEdges = (leaf: TextNode) => {
    const kept = marks(leaf);
    for (const key of Object.keys(kept)) {
      const mode = modes.get(key);
      if (mode === 'hard' || mode === 'outward') delete kept[key];
    }
    return kept;
  };
  return [
    around('initializeSelection', ({ tx, next }) => {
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
    around('moveSelection', ({ tx, input, next }) => {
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
      const path = sibling(at.path, reverse ? -1 : 1);
      const other = textAt(tx, path, at.root);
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
          (key) => modes.get(key) === 'hard'
        )
      ) {
        const kept = marks(at.leaf);
        for (const key of Object.keys(kept)) {
          if (modes.get(key) === 'hard') delete kept[key];
        }
        tx.setStoredMarks(kept);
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
        tx.setStoredMarks(marks(at.leaf));
      }
      return result;
    }),
    around('insertText', ({ tx, next }) => {
      const at = caret(tx);
      if (!at || at.offset !== at.leaf.text.length || !modes.size) {
        return next();
      }
      const active = editor.read.marks();
      const kept = { ...active };
      const nextPath = sibling(at.path, 1);
      const right = textAt(tx, nextPath, at.root);

      for (const key of Object.keys(kept)) {
        if (modes.get(key) === 'outward' && right?.[key] !== kept[key]) {
          delete kept[key];
        }
      }
      if (
        right &&
        hasSameLeafMarks(right, { ...kept, text: '' }) &&
        !hasSameLeafMarks(right, at.leaf)
      ) {
        select(tx, { offset: 0, path: nextPath }, at.root);
      } else if (!hasSameLeafMarks(at.leaf, { ...kept, text: '' })) {
        tx.setStoredMarks(kept);
      }
      return next();
    }),
    ...['delete', 'deleteSlice'].map((name) =>
      around(name, ({ tx, next, input }) => {
        const before = tx.selection();
        const prior =
          before?.kind === 'text' &&
          textAt(tx, before.anchor.path, before.root);
        const result = next();
        const at = caret(tx);
        if (
          !at ||
          before?.kind !== 'text' ||
          (input?.at &&
            ![input.at.anchor, input.at.focus].some(
              (pt) =>
                pt &&
                pathEquals(pt.path, before.focus.path) &&
                pt.offset === before.focus.offset
            ))
        ) {
          return result;
        }
        if (
          prior &&
          prior.text &&
          before.anchor.offset !== before.focus.offset &&
          (has(prior, 'hard') || has(prior, 'outward')) &&
          !hasSameLeafMarks(prior, at.leaf)
        ) {
          const kept = withoutEdges(prior);
          tx.setStoredMarks(kept);
        } else if (
          !at.leaf.text &&
          (has(at.leaf, 'hard') || has(at.leaf, 'outward'))
        ) {
          const kept = withoutEdges(at.leaf);
          const right = textAt(tx, sibling(at.path, 1), at.root);
          if (right && hasSameLeafMarks(right, { ...kept, text: '' })) {
            tx.removeNodes(
              at.path.slice(0, -1),
              at.path.at(-1) ?? 0,
              1,
              at.root
            );
            select(tx, { path: at.path, offset: 0 }, at.root);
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
            select(tx, { path: leftPath, offset: left.text.length }, at.root);
            tx.setStoredMarks(marks(at.leaf));
          }
        }
        return result;
      })
    ),
  ];
};
