import {
  type Editor,
  pathEquals,
  type Path,
  isElementNode,
  type Transaction,
  type ElementNode,
  type Descendant,
  pathCompare,
  childrenGet,
  nodeGet,
  nodesGet,
  pointsStart,
  selectionGet,
  textString,
  nodesSet,
} from '../../core';
import { getIndentStoreOptions, indentDecrease } from './api';
import { lockedIndentTarget, indentTargetTypes } from './indent-commands';
import { num, resolveIndentOptions } from './indent-options';
import { normalizeElementListKind } from './markers';

export const exitListOnBackwardDelete = (
  editor: Editor,
  tx?: Transaction
): boolean => {
  const sel = selectionGet(editor);
  if (
    !sel ||
    sel.kind !== 'text' ||
    sel.anchor.offset !== 0 ||
    sel.focus.offset !== 0 ||
    !pathEquals(sel.anchor.path, sel.focus.path)
  ) {
    return false;
  }
  const { root } = sel;
  let blockPath: Path = sel.anchor.path.slice(0, -1);
  while (blockPath.length > 1) {
    const candidate = nodeGet(editor, blockPath, root);
    if (
      candidate &&
      isElementNode(candidate) &&
      !editor.state.schema.isInline(candidate.type)
    ) {
      break;
    }
    blockPath = blockPath.slice(0, -1);
  }
  if (blockPath.length === 0 && sel.anchor.path.length > 0) {
    blockPath = [sel.anchor.path[0]];
  }
  if (blockPath.length === 0) return false;
  const startPt = pointsStart(editor, blockPath, root);
  if (
    !startPt ||
    (!pathEquals(startPt.path, sel.anchor.path) &&
      (sel.anchor.path.length === blockPath.length + 1 ||
        textString(editor, {
          anchor: startPt,
          focus: sel.anchor,
          kind: 'text',
          root,
        }) !== ''))
  ) {
    return false;
  }
  const block = nodeGet(editor, blockPath, root);
  if (!block || !isElementNode(block) || !normalizeElementListKind(block)) {
    return false;
  }
  const siblings =
    blockPath.length > 1 ? nodeGet(editor, blockPath.slice(0, -1), root) : null;
  const nodes = isElementNode(siblings)
    ? siblings.children
    : childrenGet(editor, root);
  for (let i = (blockPath.at(-1) ?? 0) + 1; i < nodes.length; i += 1) {
    const child = nodes[i];
    if (!isElementNode(child) || num(child.indent) <= num(block.indent)) break;
    if (lockedIndentTarget(child)) return true;
  }
  return indentDecrease(tx ?? editor, { at: blockPath, root });
};

type BlockRelease = {
  apply: (tx: Transaction) => boolean;
  block: ElementNode;
  container: readonly [ElementNode, Path];
  fit: readonly Descendant[];
};
type ReleaseBlock = (
  tx: Transaction,
  entry: readonly [ElementNode, Path],
  root?: string
) => BlockRelease | null;
export function prepareListReleases(
  editor: Editor,
  tx: Transaction,
  targets: ReadonlyArray<readonly [ElementNode, Path]>,
  root?: string
) {
  const handlers: ReleaseBlock[] = [];
  for (const entry of editor.kit.pluginsOrdered) {
    for (const raw of (
      editor.plugin(entry.handle) as { contributions?: readonly unknown[] }
    ).contributions ?? []) {
      const handler = raw as { point?: { id: string }; value?: ReleaseBlock };
      if (handler.point?.id === 'block-release' && handler.value) {
        handlers.push(handler.value);
      }
    }
  }
  const releases: Array<BlockRelease & { depth: number; count: number }> = [];
  if (!handlers.length) return releases;
  const listTargets = indentTargetTypes(
    editor.kit.pluginsByKey.get('list')?.options ?? {}
  );
  const indentTargets = indentTargetTypes(
    editor.kit.pluginsByKey.get('indent')?.options ?? {}
  );
  const { indentMax } = resolveIndentOptions(getIndentStoreOptions(editor));
  const byParent = new Map<string, BlockRelease[]>();
  for (const entry of [...targets].sort((a, b) => pathCompare(a[1], b[1]))) {
    for (const handler of handlers) {
      const release = handler(tx, entry, root);
      if (!release) continue;
      const {
        block,
        container: [container, path],
        fit,
      } = release;
      if (!listTargets.includes(block.type) || lockedIndentTarget(container)) {
        return null;
      }
      const ancestors = releases.filter(
        (r) =>
          r.container[1].length < path.length &&
          r.container[1].every((v, i) => v === path[i])
      );
      const depth = Math.max(
        1,
        num(block.indent),
        (ancestors.at(-1)?.depth ?? 0) + 1
      );
      if (
        depth > indentMax ||
        fit
          .slice(1)
          .some(
            (n) =>
              !isElementNode(n) ||
              (!indentTargets.includes(n.type) &&
                !listTargets.includes(n.type)) ||
              depth + Math.max(1, num(n.indent)) > indentMax
          )
      ) {
        return null;
      }
      for (const ancestor of ancestors) ancestor.count += fit.length - 1;
      const group = path.slice(0, -1).join(',');
      const entries = byParent.get(group) ?? [];
      entries.push(release);
      byParent.set(group, entries);
      releases.push({ ...release, depth, count: fit.length });
      break;
    }
  }
  for (const group of byParent.values()) {
    const parentPath = group[0].container[1].slice(0, -1);
    const parent = parentPath.length
      ? nodesGet(tx, parentPath, root)?.[0]
      : undefined;
    const children =
      parent && isElementNode(parent) ? parent.children : tx.children(root);
    const fits = group.flatMap((r) => r.fit);
    if (parent && isElementNode(parent)) {
      if (
        !editor.kit.schema.canPlace(fits, {
          parent: { ...parent, children: children.slice(group.length) },
        })
      ) {
        return null;
      }
    } else if (
      fits.some(
        (n) =>
          isElementNode(n) &&
          !editor.kit.schema.allowsElementType('root', n.type)
      ) ||
      children.length - group.length + fits.length >
        (editor.kit.schema.rootMax ?? Infinity)
    ) {
      return null;
    }
  }
  return releases.reverse();
}

export function applyListReleases(
  tx: Transaction,
  releases: NonNullable<ReturnType<typeof prepareListReleases>>,
  listType: string,
  allocateBatchListId: () => string,
  root?: string
) {
  for (const release of releases) {
    const [, path] = release.container;
    if (!release.apply(tx)) {
      throw new Error('Failed to release list item');
    }
    nodesSet(
      tx,
      {
        listType,
        listId: allocateBatchListId(),
        indent: release.depth,
        ...(listType === 'task' ? { checked: false } : {}),
      },
      { at: path, root }
    );
    const parent = path.slice(0, -1);
    const index = path.at(-1) ?? 0;
    for (let i = 1; i < release.count; i++) {
      const childPath = [...parent, index + i];
      const child = nodesGet(tx, childPath, root)?.[0];
      if (child && isElementNode(child)) {
        const original = release.fit[i];
        const depth =
          original && isElementNode(original) && original.type === child.type
            ? release.depth + Math.max(1, num(original.indent))
            : Math.max(release.depth + 1, num(child.indent));
        nodesSet(tx, { indent: depth }, { at: childPath, root });
      }
    }
  }
}
