import {
  type Descendant,
  type DocumentValue,
  type ElementNode,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
} from '../../core';
import {
  getAuthoredEntries,
  getMarkAuthor,
  getMarkChangeId,
  isTableCellElement,
  isTableElement,
  isTableRowElement,
} from '../node-helpers';

export const collectDecisionBlockers = (
  doc: DocumentValue,
  actionForMark: (mark: Record<string, unknown>) => 'accept' | 'reject' | null,
  decidedIds: ReadonlySet<string>,
  pendingOrder: ReadonlyMap<string, number>
): readonly string[] => {
  const rootNames: Array<string | undefined> = [undefined];
  if (doc.roots) {
    for (const rk of Object.keys(doc.roots)) {
      if (isSafeObjectKey(rk) && Object.hasOwn(doc.roots, rk)) {
        rootNames.push(rk);
      }
    }
  }
  const rootList = (root: string | undefined): readonly Descendant[] =>
    root && doc.roots && Object.hasOwn(doc.roots, root)
      ? (doc.roots[root] ?? [])
      : doc.children;

  const decidingAuthors = new Set<string>();
  type SourceLineInfo = {
    readonly index: number;
    readonly node: ElementNode;
    readonly parentChildren: readonly Descendant[];
    readonly parentMarkIds: ReadonlySet<string>;
  };
  const sourceLinesByKey = new Map<string, SourceLineInfo>();

  const indexTree = (
    nodes: readonly Descendant[],
    parentMarkIds: ReadonlySet<string>
  ) => {
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      if (!node) continue;
      const entries = getAuthoredEntries(node);
      const ownIds = new Set<string>();
      for (const m of entries) {
        const cid = getMarkChangeId(m);
        if (cid) ownIds.add(cid);
        if (actionForMark(m) !== null) {
          const author = getMarkAuthor(m);
          if (author) decidingAuthors.add(author);
        }
        if (
          isElementNode(node) &&
          m.kind === 'end' &&
          typeof m.key === 'string' &&
          !sourceLinesByKey.has(m.key)
        ) {
          sourceLinesByKey.set(m.key, {
            index: i,
            node,
            parentChildren: nodes,
            parentMarkIds,
          });
        }
      }
      if (isElementNode(node)) {
        indexTree(node.children, ownIds);
      }
    }
  };

  for (const rk of rootNames) {
    indexTree(rootList(rk), new Set());
  }

  const blockerSet = new Set<string>();
  const addBlocker = (mark: Record<string, unknown>) => {
    const cid = getMarkChangeId(mark);
    if (!cid || decidedIds.has(cid)) return;
    if (actionForMark(mark) !== null) return;
    blockerSet.add(cid);
  };

  const isGridNode = (node: Descendant): boolean =>
    isTableElement(node) || isTableRowElement(node) || isTableCellElement(node);

  const collectInnerBlockers = (
    node: Descendant,
    ancestorRemovingIds: ReadonlySet<string>,
    inGrid: boolean,
    outerAcceptDelete: boolean
  ) => {
    const entries = getAuthoredEntries(node);
    const independentlyRemoved = entries.some((m) => {
      const act = actionForMark(m);
      if (
        !(
          (act === 'accept' && m.kind === 'delete') ||
          (act === 'reject' && m.kind === 'insert')
        )
      ) {
        return false;
      }
      const cid = getMarkChangeId(m);
      return cid !== null && !ancestorRemovingIds.has(cid);
    });
    if (!independentlyRemoved) {
      for (const m of entries) {
        if (actionForMark(m) !== null) continue;
        if (inGrid) {
          if (m.cut !== undefined) {
            addBlocker(m);
          }
          continue;
        }
        if (
          m.kind === 'insert' ||
          (m.kind === 'delete' && !(outerAcceptDelete && isTextNode(node))) ||
          m.cut !== undefined
        ) {
          addBlocker(m);
        }
      }
    }
    if (isElementNode(node)) {
      const nextGrid = inGrid || isGridNode(node);
      for (const child of node.children) {
        collectInnerBlockers(
          child,
          ancestorRemovingIds,
          nextGrid,
          outerAcceptDelete
        );
      }
    }
  };

  const visitLevel = (
    nodes: readonly Descendant[],
    parentMarkIds: ReadonlySet<string>
  ) => {
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      if (!node) continue;
      const entries = getAuthoredEntries(node);
      const ownIds = new Set<string>();
      const removingIds = new Set<string>();
      let removedByAcceptDelete = false;
      let removedByRejectInsert = false;
      let unwrappedLine = false;
      const isTextBlockNode =
        isElementNode(node) &&
        (node.children.length === 0 ||
          node.children.some((ch) => isTextNode(ch)));

      for (const m of entries) {
        const cid = getMarkChangeId(m);
        if (cid) ownIds.add(cid);
        const act = actionForMark(m);
        if (act === 'accept' && m.kind === 'delete') {
          removedByAcceptDelete = true;
          if (cid) removingIds.add(cid);
        } else if (act === 'reject' && m.kind === 'insert') {
          removedByRejectInsert = true;
          if (cid) removingIds.add(cid);
        } else if (isTextBlockNode && act === 'accept' && m.kind === 'unwrap') {
          unwrappedLine = true;
          if (cid) removingIds.add(cid);
        }
      }

      const ownRemoved = removedByAcceptDelete || removedByRejectInsert;

      if (isElementNode(node) && (ownRemoved || unwrappedLine)) {
        const inGrid = isGridNode(node);
        for (const child of node.children) {
          collectInnerBlockers(
            child,
            removingIds,
            inGrid,
            removedByAcceptDelete
          );
        }
        for (const m of entries) {
          if (actionForMark(m) !== null) continue;
          if (m.cut !== undefined) {
            addBlocker(m);
          } else if (removedByAcceptDelete && m.kind === 'end') {
            addBlocker(m);
          }
        }
      } else if (isTextNode(node) && ownRemoved) {
        for (const m of entries) {
          if (actionForMark(m) !== null) continue;
          if (m.cut !== undefined) {
            addBlocker(m);
          } else if (m.kind === 'insert' && node.text.length > 0) {
            const author = getMarkAuthor(m);
            if (author && decidingAuthors.has(author)) {
              addBlocker(m);
            }
          }
        }
      }

      if (isElementNode(node)) {
        // Accepting a join on the next sibling after a block holding a pending split `end`
        // removes the break that split created, so it waits on the split.
        const nextSib = nodes[i + 1];
        if (nextSib && isElementNode(nextSib)) {
          const nextAcceptsJoin = getAuthoredEntries(nextSib).some((jm) => {
            if (jm.kind !== 'join' || actionForMark(jm) !== 'accept') {
              return false;
            }
            const jCid = getMarkChangeId(jm);
            return jCid === null || !parentMarkIds.has(jCid);
          });
          if (nextAcceptsJoin) {
            for (const m of entries) {
              if (m.kind === 'end' && actionForMark(m) === null) {
                addBlocker(m);
              }
            }
          }
        }

        // Rejecting a keyed split waits on any pending deletion of its source line
        // and any pending whole-line insert/delete on the sibling right after its source line.
        for (const m of entries) {
          if (
            m.kind === 'split' &&
            m.cut === undefined &&
            typeof m.key === 'string' &&
            actionForMark(m) === 'reject'
          ) {
            const splitCid = getMarkChangeId(m);
            const sourceLine = sourceLinesByKey.get(m.key);
            if (!sourceLine) continue;
            for (const sm of getAuthoredEntries(sourceLine.node)) {
              if (sm.kind === 'delete' && actionForMark(sm) === null) {
                addBlocker(sm);
              }
            }
            const afterSource = sourceLine.parentChildren[sourceLine.index + 1];
            if (afterSource && isElementNode(afterSource)) {
              for (const am of getAuthoredEntries(afterSource)) {
                if (am.kind !== 'insert' && am.kind !== 'delete') continue;
                const amCid = getMarkChangeId(am);
                if (
                  amCid &&
                  amCid !== splitCid &&
                  !sourceLine.parentMarkIds.has(amCid) &&
                  actionForMark(am) === null
                ) {
                  addBlocker(am);
                }
              }
            }
          }
        }

        if (!ownRemoved) {
          visitLevel(node.children, ownIds);
        }
      }
    }
  };

  for (const rk of rootNames) {
    visitLevel(rootList(rk), new Set());
  }

  if (blockerSet.size === 0) return [];
  return [...blockerSet].sort((left, right) => {
    const lo = pendingOrder.get(left) ?? Number.MAX_SAFE_INTEGER;
    const ro = pendingOrder.get(right) ?? Number.MAX_SAFE_INTEGER;
    if (lo !== ro) return lo - ro;
    return left < right ? -1 : left > right ? 1 : 0;
  });
};
