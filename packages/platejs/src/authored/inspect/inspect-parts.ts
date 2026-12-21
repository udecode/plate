import {
  type Descendant,
  type DocumentValue,
  type Editor,
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  type Path,
  pathEquals,
  pathIsAncestor,
  type Range,
  SelectionApi,
  type TextNode,
} from '../../core';
import { readPreAuthoredView } from '../pre-view';
import { resolveNodeLeafRange } from '../review/groups';
import {
  collectAllInlineAuthored,
  type CollectedInlineAuthoredEntry,
} from '../review/inline';
import type { AuthoredChange, AuthoredChangePart } from '../types';
import { classifyGridChange } from './inspect-grid';
import {
  canonicalPropKey,
  effectivePropDiff,
  isNextSiblingPath,
  writesNothing,
} from './inspect-grid-helpers';

type LeafSpan = {
  readonly edgeFirstPath: Path;
  readonly edgeLastPath: Path;
  readonly first: number;
  readonly last: number;
};

type ContentItem = {
  readonly contentNode: Descendant;
  readonly isRecord: boolean;
  readonly kind: 'delete' | 'insert';
  readonly path: Path;
  readonly range: Range;
  readonly root?: string;
};

type MoveBucket = {
  from: CollectedInlineAuthoredEntry[];
  to: CollectedInlineAuthoredEntry[];
};

function unmarkedNode(node: Descendant): Descendant {
  if (isTextNode(node)) {
    const { authored: _a, ...rest } = node as TextNode & {
      authored?: unknown;
    };
    return rest;
  }
  const { authored: _a, ...rest } = node as ElementNode & {
    authored?: unknown;
  };
  return {
    ...rest,
    children: node.children.map(unmarkedNode),
  };
}

function buildLeafSpanIndex(preDoc: DocumentValue): Map<string, LeafSpan> {
  const leafSpanByKey = new Map<string, LeafSpan>();
  const indexRootLeaves = (nodes: readonly Descendant[], root?: string) => {
    let units = 0;
    const walk = (
      node: Descendant,
      path: Path
    ): { readonly edgeFirstPath: Path; readonly edgeLastPath: Path } => {
      const start = units;
      let edgeFirstPath = path;
      let edgeLastPath = path;
      if (isTextNode(node)) {
        if (node.text.length > 0) units += 1;
      } else {
        let sawFirst = false;
        for (let i = 0; i < node.children.length; i += 1) {
          const child = node.children[i];
          if (!child) continue;
          const sub = walk(child, [...path, i]);
          if (!sawFirst) {
            ({ edgeFirstPath } = sub);
            sawFirst = true;
          }
          ({ edgeLastPath } = sub);
        }
        if (units === start) units += 1;
      }
      leafSpanByKey.set(`${root ?? ''}:${path.join(',')}`, {
        edgeFirstPath,
        edgeLastPath,
        first: start,
        last: units - 1,
      });
      return { edgeFirstPath, edgeLastPath };
    };
    for (let i = 0; i < nodes.length; i += 1) {
      const block = nodes[i];
      if (block) walk(block, [i]);
    }
  };
  indexRootLeaves(preDoc.children);
  if (preDoc.roots) {
    for (const rk of Object.keys(preDoc.roots)) {
      if (!isSafeObjectKey(rk) || !Object.hasOwn(preDoc.roots, rk)) continue;
      const rNodes = preDoc.roots[rk];
      if (Array.isArray(rNodes)) indexRootLeaves(rNodes, rk);
    }
  }
  return leafSpanByKey;
}

function createContentRunAccumulator(
  parts: AuthoredChangePart[],
  leafSpanByKey: ReadonlyMap<string, LeafSpan>,
  deletedInlinePaths: ReadonlyArray<{
    readonly path: Path;
    readonly root?: string;
  }>
) {
  const isPathDeleted = (path: Path, root?: string): boolean =>
    deletedInlinePaths.some(
      (d) =>
        d.root === root &&
        (pathEquals(d.path, path) || pathIsAncestor(d.path, path))
    );

  const contentItemsTouch = (
    left: ContentItem,
    right: ContentItem
  ): boolean => {
    if (left.root !== right.root) return false;
    if (left.isRecord && right.isRecord) return true;
    if (
      pathEquals(left.path, right.path) ||
      isNextSiblingPath(left.path, right.path)
    ) {
      return true;
    }
    const lSpan = leafSpanByKey.get(
      `${left.root ?? ''}:${left.path.join(',')}`
    );
    const rSpan = leafSpanByKey.get(
      `${right.root ?? ''}:${right.path.join(',')}`
    );
    if (!lSpan || !rSpan || rSpan.first !== lSpan.last + 1) return false;
    const endParent = lSpan.edgeLastPath.slice(0, -1);
    const startParent = rSpan.edgeFirstPath.slice(0, -1);
    return (
      (startParent.length > 0 &&
        (pathEquals(startParent, lSpan.edgeLastPath) ||
          pathIsAncestor(startParent, lSpan.edgeLastPath))) ||
      (endParent.length > 0 &&
        (pathEquals(endParent, rSpan.edgeFirstPath) ||
          pathIsAncestor(endParent, rSpan.edgeFirstPath)))
    );
  };

  const contentItemsApart = (left: ContentItem, right: ContentItem): boolean =>
    (left.isRecord && right.isRecord) ||
    (!pathEquals(left.path, right.path) &&
      !pathIsAncestor(left.path, right.path) &&
      !pathIsAncestor(right.path, left.path));

  let lastDeleteEnd: ContentItem | null = null;
  let openRun: {
    action: 'delete' | 'insert';
    first: ContentItem;
    last: ContentItem;
    nodes: Descendant[];
    range: Range;
  } | null = null;

  const flushContentRun = () => {
    if (!openRun) return;
    const prevPart = parts.at(-1);
    if (
      openRun.action === 'insert' &&
      prevPart?.kind === 'content' &&
      prevPart.action === 'delete' &&
      lastDeleteEnd &&
      contentItemsTouch(lastDeleteEnd, openRun.first) &&
      contentItemsApart(lastDeleteEnd, openRun.first) &&
      !isPathDeleted(openRun.first.path, openRun.first.root)
    ) {
      parts[parts.length - 1] = {
        action: 'replace',
        after: { content: openRun.nodes },
        before: prevPart.before,
        kind: 'content',
        range: {
          anchor: prevPart.range.anchor,
          focus: openRun.range.focus,
        },
      };
    } else {
      parts.push({
        action: openRun.action,
        after: openRun.action === 'insert' ? { content: openRun.nodes } : null,
        before: openRun.action === 'delete' ? { content: openRun.nodes } : null,
        kind: 'content',
        range: openRun.range,
      });
    }
    lastDeleteEnd = openRun.action === 'delete' ? openRun.last : null;
    openRun = null;
  };

  const pushContentItem = (item: ContentItem) => {
    if (
      openRun &&
      openRun.action === item.kind &&
      contentItemsTouch(openRun.last, item)
    ) {
      openRun.nodes.push(item.contentNode);
      openRun.last = item;
      openRun.range = {
        anchor: openRun.range.anchor,
        focus: item.range.focus,
      };
    } else {
      flushContentRun();
      openRun = {
        action: item.kind,
        first: item,
        last: item,
        nodes: [item.contentNode],
        range: item.range,
      };
    }
  };

  return { flushContentRun, pushContentItem };
}

function collectPairedMoveGroups(
  list: readonly CollectedInlineAuthoredEntry[],
  hasCoveredAncestor: (
    root: string | undefined,
    action: 'delete' | 'insert',
    path: Path
  ) => boolean
): {
  readonly moveGroups: Map<string, MoveBucket>;
  readonly pairedMoveIds: Set<string>;
} {
  const moveGroups = new Map<string, MoveBucket>();
  for (const entry of list) {
    if (writesNothing(entry) || !entry.move) continue;
    if (entry.kind !== 'delete' && entry.kind !== 'insert') continue;
    if (hasCoveredAncestor(entry.root, entry.kind, entry.path)) continue;
    const bucket = moveGroups.get(entry.move) ?? { from: [], to: [] };
    const side = entry.kind === 'delete' ? bucket.from : bucket.to;
    if (
      side.some(
        (prev) =>
          prev.root === entry.root &&
          (pathEquals(prev.path, entry.path) ||
            pathIsAncestor(prev.path, entry.path))
      )
    ) {
      continue;
    }
    side.push(entry);
    moveGroups.set(entry.move, bucket);
  }
  const pairedMoveIds = new Set<string>();
  for (const [moveId, bucket] of moveGroups) {
    if (bucket.from.length > 0 && bucket.to.length > 0) {
      pairedMoveIds.add(moveId);
    } else {
      moveGroups.delete(moveId);
    }
  }
  return { moveGroups, pairedMoveIds };
}

function buildMovePart(
  preDoc: DocumentValue,
  moveId: string,
  bucket: MoveBucket,
  markSeen: (
    root: string | undefined,
    action: 'delete' | 'insert',
    path: Path
  ) => void
): AuthoredChangePart {
  for (const f of bucket.from) markSeen(f.root, 'delete', f.path);
  for (const t of bucket.to) markSeen(t.root, 'insert', t.path);
  const firstFrom = bucket.from[0];
  const lastFrom = bucket.from.at(-1) ?? firstFrom;
  const firstTo = bucket.to[0];
  const lastTo = bucket.to.at(-1) ?? firstTo;
  const firstFromRange = resolveNodeLeafRange(
    firstFrom.node,
    firstFrom.path,
    firstFrom.root
  );
  const lastFromRange = resolveNodeLeafRange(
    lastFrom.node,
    lastFrom.path,
    lastFrom.root
  );
  const firstToRange = resolveNodeLeafRange(
    firstTo.node,
    firstTo.path,
    firstTo.root
  );
  const lastToRange = resolveNodeLeafRange(
    lastTo.node,
    lastTo.path,
    lastTo.root
  );
  const sourceId =
    firstFrom.node &&
    isElementNode(firstFrom.node) &&
    typeof firstFrom.node.id === 'string' &&
    firstFrom.node.id.length > 0
      ? firstFrom.node.id
      : undefined;
  const parentPath = firstFrom.path.slice(0, -1);
  const parentNode =
    parentPath.length > 0
      ? getNodeAtDoc(preDoc, parentPath, firstFrom.root)
      : null;
  const unit =
    firstFrom.node && isTextNode(firstFrom.node)
      ? ('text' as const)
      : parentNode &&
          isElementNode(parentNode) &&
          parentNode.children.some(isTextNode)
        ? ('inline' as const)
        : ('block' as const);
  const moveNodes = bucket.from
    .map((occ) => occ.node)
    .filter((n): n is Descendant => n !== undefined)
    .map(unmarkedNode);
  return {
    content: { content: moveNodes },
    fromPath: firstFrom.path,
    fromRange: {
      anchor: firstFromRange.anchor,
      focus: lastFromRange.focus,
    },
    fromRoot: firstFrom.root ?? 'main',
    kind: 'move',
    moveId,
    ...(sourceId !== undefined ? { sourceId } : {}),
    toPath: firstTo.path,
    toRange: {
      anchor: firstToRange.anchor,
      focus: lastToRange.focus,
    },
    toRoot: firstTo.root ?? 'main',
    unit,
  };
}

export function inspectAuthoredParts(
  editor: Editor,
  scope: 'change' | 'group',
  limited: readonly AuthoredChange[]
): AuthoredChangePart[] {
  const { preView } = readPreAuthoredView(editor);
  const preDoc: DocumentValue = {
    children: preView.children,
    ...(Object.keys(preView.roots).length > 0 ? { roots: preView.roots } : {}),
  };
  const limitedChangeIds = new Set(limited.map((c) => c.id));
  const allInlineEntries = collectAllInlineAuthored(preDoc).filter((e) =>
    limitedChangeIds.has(e.id)
  );
  const inlineByChangeId = new Map<string, CollectedInlineAuthoredEntry[]>();
  for (const entry of allInlineEntries) {
    const list = inlineByChangeId.get(entry.id);
    if (list) list.push(entry);
    else inlineByChangeId.set(entry.id, [entry]);
  }

  const leafSpanByKey = buildLeafSpanIndex(preDoc);
  const seenCoverage: Record<
    'delete' | 'insert',
    Array<{ readonly path: Path; readonly root?: string }>
  > = { delete: [], insert: [] };
  const hasCoveredAncestor = (
    root: string | undefined,
    action: 'delete' | 'insert',
    path: Path
  ): boolean =>
    seenCoverage[action].some(
      (c) =>
        c.root === root &&
        (pathEquals(c.path, path) || pathIsAncestor(c.path, path))
    );
  const markSeen = (
    root: string | undefined,
    action: 'delete' | 'insert',
    path: Path
  ) => {
    seenCoverage[action].push({
      path,
      ...(root !== undefined ? { root } : {}),
    });
  };

  const deletedInlinePaths = allInlineEntries
    .filter((e) => e.kind === 'delete')
    .map((e) => ({ path: e.path, root: e.root }));
  const parts: AuthoredChangePart[] = [];
  const shownProps = new Set<string>();
  const { flushContentRun, pushContentItem } = createContentRunAccumulator(
    parts,
    leafSpanByKey,
    deletedInlinePaths
  );

  for (const change of limited) {
    const list = inlineByChangeId.get(change.id);
    if (list && list.length > 0) {
      const gridPart = classifyGridChange(preDoc, list);
      if (gridPart) {
        flushContentRun();
        const gridActions: ReadonlyArray<'delete' | 'insert'> =
          gridPart.part.action === 'delete' || gridPart.part.action === 'insert'
            ? [gridPart.part.action]
            : ['delete', 'insert'];
        const uncovered = gridPart.memberPaths.filter((mp) =>
          gridActions.some((act) => !hasCoveredAncestor(gridPart.root, act, mp))
        );
        if (uncovered.length > 0) {
          for (const mp of uncovered) {
            for (const act of gridActions) {
              markSeen(gridPart.root, act, mp);
            }
          }
          parts.push(gridPart.part);
        }
        continue;
      }

      const { moveGroups, pairedMoveIds } = collectPairedMoveGroups(
        list,
        hasCoveredAncestor
      );
      const emittedMoves = new Set<string>();

      for (const entry of list) {
        if (writesNothing(entry)) continue;
        if (
          (entry.kind === 'insert' || entry.kind === 'delete') &&
          hasCoveredAncestor(entry.root, entry.kind, entry.path)
        ) {
          continue;
        }
        if (entry.move && pairedMoveIds.has(entry.move)) {
          if (!emittedMoves.has(entry.move)) {
            emittedMoves.add(entry.move);
            flushContentRun();
            const bucket = moveGroups.get(entry.move);
            if (bucket && bucket.from.length > 0 && bucket.to.length > 0) {
              parts.push(buildMovePart(preDoc, entry.move, bucket, markSeen));
            }
          }
          continue;
        }

        const range = resolveNodeLeafRange(entry.node, entry.path, entry.root);
        if (entry.kind === 'insert' || entry.kind === 'delete') {
          if (typeof entry.text === 'string' && entry.text.length > 0) {
            pushContentItem({
              contentNode: { text: entry.text },
              isRecord: false,
              kind: entry.kind,
              path: entry.path,
              range,
              ...(entry.root !== undefined ? { root: entry.root } : {}),
            });
          } else if (entry.node && isElementNode(entry.node)) {
            markSeen(entry.root, entry.kind, entry.path);
            pushContentItem({
              contentNode: unmarkedNode(entry.node),
              isRecord: false,
              kind: entry.kind,
              path: entry.path,
              range,
              ...(entry.root !== undefined ? { root: entry.root } : {}),
            });
          }
        } else if (entry.kind === 'format' || entry.kind === 'update') {
          flushContentRun();
          const diff = effectivePropDiff(entry);
          if (diff) {
            const key = canonicalPropKey(diff.before, diff.after);
            if (scope === 'change' || !shownProps.has(key)) {
              shownProps.add(key);
              parts.push({
                after: diff.after,
                before: diff.before,
                kind: 'properties',
                nodeKind: isTextNode(entry.node) ? 'text' : 'element',
                path: entry.path,
              });
            }
          }
        } else if (entry.kind === 'split' || entry.kind === 'join') {
          flushContentRun();
          parts.push({
            action: entry.kind,
            at: {
              offset: 0,
              path: entry.path,
              ...(entry.root !== undefined ? { root: entry.root } : {}),
            },
            kind: 'boundary',
          });
        } else if (entry.kind === 'wrap' || entry.kind === 'unwrap') {
          flushContentRun();
          parts.push({
            action: entry.kind,
            kind: 'enclosure',
            path: entry.path,
            type: entry.nodeType ?? 'blockquote',
          });
        }
      }
      flushContentRun();
      continue;
    }

    const range: Range = change.ranges[0] ?? {
      anchor: { offset: 0, path: change.path ?? [0, 0] },
      focus: {
        offset: change.text?.length ?? 0,
        path: change.path ?? [0, 0],
      },
    };
    if (change.kind === 'insert' || change.kind === 'delete') {
      const itemPath = change.path ?? [0, 0];
      const itemRoot = SelectionApi.root(range);
      if (typeof change.text === 'string' && change.text.length > 0) {
        pushContentItem({
          contentNode: { text: change.text },
          isRecord: true,
          kind: change.kind,
          path: itemPath,
          range,
          ...(itemRoot !== undefined ? { root: itemRoot } : {}),
        });
      } else if (change.path) {
        const targetNode = getNodeAtDoc(preDoc, change.path, itemRoot);
        if (targetNode) {
          pushContentItem({
            contentNode: unmarkedNode(targetNode),
            isRecord: true,
            kind: change.kind,
            path: itemPath,
            range,
            ...(itemRoot !== undefined ? { root: itemRoot } : {}),
          });
        }
      }
    }
    flushContentRun();
  }

  return parts;
}
