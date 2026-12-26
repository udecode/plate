import {
  type Descendant,
  type DocumentValue,
  type Editor,
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  type Path,
  pathEquals,
  pathIsAncestor,
  type Range,
  selectionRoot,
} from '../../core';
import { isNextSiblingPath, isPathPrefix } from '../node-helpers';
import { readPreAuthoredView } from '../pre-view';
import {
  buildLeafSpanIndex,
  type DocLeafSpan,
  leafSpansTouch,
  resolveNodeLeafRange,
} from '../review/groups';
import {
  collectAllInlineAuthored,
  type CollectedInlineAuthoredEntry,
} from '../review/inline';
import type { AuthoredChange, AuthoredChangePart } from '../types';
import { classifyGridChange } from './inspect-grid';
import {
  canonicalPropKey,
  effectivePropDiff,
  writesNothing,
} from './inspect-grid-helpers';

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

const isPathCoveredBy = (
  items: ReadonlyArray<{ readonly path: Path; readonly root?: string }>,
  root: string | undefined,
  path: Path
): boolean => items.some((c) => c.root === root && isPathPrefix(c.path, path));

function unmarkedNode(node: Descendant): Descendant {
  const { authored: _a, ...rest } = node as Descendant & { authored?: unknown };
  return isTextNode(node)
    ? rest
    : { ...rest, children: node.children.map(unmarkedNode) };
}

function createContentRunAccumulator(
  parts: AuthoredChangePart[],
  leafSpanByKey: ReadonlyMap<string, DocLeafSpan>,
  deletedInlinePaths: ReadonlyArray<{
    readonly path: Path;
    readonly root?: string;
  }>
) {
  const contentItemsTouch = (
    left: ContentItem,
    right: ContentItem
  ): boolean => {
    if (left.root !== right.root) return false;
    if (left.isRecord && right.isRecord) return true;
    return (
      pathEquals(left.path, right.path) ||
      isNextSiblingPath(left.path, right.path) ||
      leafSpansTouch(
        leafSpanByKey,
        left.root,
        left.path,
        right.root,
        right.path
      )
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
      !isPathCoveredBy(
        deletedInlinePaths,
        openRun.first.root,
        openRun.first.path
      )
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
      openRun.range = { anchor: openRun.range.anchor, focus: item.range.focus };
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
) {
  const moveGroups = new Map<string, MoveBucket>();
  for (const entry of list) {
    if (writesNothing(entry) || !entry.move) continue;
    if (entry.kind !== 'delete' && entry.kind !== 'insert') continue;
    if (hasCoveredAncestor(entry.root, entry.kind, entry.path)) continue;
    const bucket = moveGroups.get(entry.move) ?? { from: [], to: [] };
    const side = entry.kind === 'delete' ? bucket.from : bucket.to;
    if (isPathCoveredBy(side, entry.root, entry.path)) continue;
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
  const rangeOf = (e: CollectedInlineAuthoredEntry) =>
    resolveNodeLeafRange(e.node, e.path, e.root);
  const [firstFrom] = bucket.from;
  const [firstTo] = bucket.to;
  const sourceId =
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
  const unit = isTextNode(firstFrom.node)
    ? ('text' as const)
    : isElementNode(parentNode) && parentNode.children.some(isTextNode)
      ? ('inline' as const)
      : ('block' as const);
  return {
    content: {
      content: bucket.from
        .map((occ) => occ.node)
        .filter((n): n is Descendant => n !== undefined)
        .map(unmarkedNode),
    },
    fromPath: firstFrom.path,
    fromRange: {
      anchor: rangeOf(firstFrom).anchor,
      focus: rangeOf(bucket.from.at(-1) ?? firstFrom).focus,
    },
    fromRoot: firstFrom.root ?? 'main',
    kind: 'move',
    moveId,
    ...(sourceId !== undefined ? { sourceId } : {}),
    toPath: firstTo.path,
    toRange: {
      anchor: rangeOf(firstTo).anchor,
      focus: rangeOf(bucket.to.at(-1) ?? firstTo).focus,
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
  ): boolean => isPathCoveredBy(seenCoverage[action], root, path);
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
            for (const act of gridActions) markSeen(gridPart.root, act, mp);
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
          const contentNode =
            typeof entry.text === 'string' && entry.text.length > 0
              ? { text: entry.text }
              : isElementNode(entry.node)
                ? (markSeen(entry.root, entry.kind, entry.path),
                  unmarkedNode(entry.node))
                : null;
          if (contentNode) {
            pushContentItem({
              contentNode,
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
      const itemRoot = selectionRoot(range);
      const targetNode =
        !(typeof change.text === 'string' && change.text.length > 0) &&
        change.path
          ? getNodeAtDoc(preDoc, change.path, itemRoot)
          : null;
      const contentNode =
        typeof change.text === 'string' && change.text.length > 0
          ? { text: change.text }
          : targetNode
            ? unmarkedNode(targetNode)
            : null;
      if (contentNode) {
        pushContentItem({
          contentNode,
          isRecord: true,
          kind: change.kind,
          path: itemPath,
          range,
          ...(itemRoot !== undefined ? { root: itemRoot } : {}),
        });
      }
    }
    flushContentRun();
  }

  return parts;
}
