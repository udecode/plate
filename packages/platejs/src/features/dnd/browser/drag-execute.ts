import {
  blockCount,
  type Descendant,
  type Editor,
  type ElementNode,
  getNodeAt,
  isElementNode,
  nodeGet,
  nodesInsert,
  nodesMove,
  nodesReplaceChildren,
  type Path,
  pathCompare,
  pathEquals,
  type Selection,
  transferCopy,
  transferMove,
} from '../../../core';
import { getRawSession } from '../../../core/commit-pipeline';
import type { ResolvedBlockDropTarget } from '../../../dom/drag-registry';
import { findLastLeafPoint } from '../../../dom/input-helpers';
import {
  blockNodeSel,
  cloneNodeClean,
  COLUMN_GROUP_TYPES,
  elAt,
  findBlockPathByKey,
  holdsBlockChildren,
  isSameDoc,
  isVoidBlockNode,
  rebaseCopiedListNodes,
  remapMovedPaths,
  resolveColumnContext,
  resolveColumnGroupType,
  type ResolvedNodeEntry,
  shiftPathAt,
  shiftPaths,
  siblingsAt,
  syncDroppedListIds,
  TABLE_ROW_TYPES,
  type Tx,
} from './drag-drop-adapters';

function buildPostDropSelection(
  editor: Editor,
  landedPaths: readonly Path[],
  lastNode: Descendant,
  root: string | undefined,
  collapseIndependent = false
): Selection {
  const lastPath = landedPaths.at(-1);
  if (
    !collapseIndependent ||
    !lastPath ||
    isVoidBlockNode(editor, lastNode) ||
    (isElementNode(lastNode) && holdsBlockChildren(editor, lastNode))
  ) {
    return blockNodeSel(landedPaths, root);
  }
  const caret = findLastLeafPoint(lastNode, lastPath);
  return {
    anchor: caret,
    focus: caret,
    kind: 'text',
    ...(root !== undefined && { root }),
  };
}

function repairEmptiedContainer(
  tx: Tx,
  editor: Editor,
  parentPath: Path,
  root: string | undefined,
  trackedPaths?: Path[]
): void {
  if (!parentPath.length) return;
  const currentParent = getNodeAt(tx.children(root), parentPath);
  if (
    !currentParent ||
    !isElementNode(currentParent) ||
    isVoidBlockNode(editor, currentParent) ||
    currentParent.children.length > 0
  ) {
    return;
  }

  if (currentParent.type === 'column' && parentPath.length >= 2) {
    const groupPath = parentPath.slice(0, -1);
    const colIdx = parentPath.at(-1);
    const groupNode = getNodeAt(tx.children(root), groupPath);
    if (
      colIdx !== undefined &&
      groupNode &&
      isElementNode(groupNode) &&
      COLUMN_GROUP_TYPES.has(groupNode.type)
    ) {
      if (groupNode.children.length <= 2) {
        const groupParentPath = groupPath.slice(0, -1);
        const groupIdx = groupPath.at(-1);
        if (groupIdx === undefined) return;
        const remaining = groupNode.children.flatMap((sib, i) =>
          i === colIdx
            ? []
            : isElementNode(sib) && sib.type === 'column'
              ? sib.children.map((ch) => cloneNodeClean(ch))
              : [cloneNodeClean(sib)]
        );
        nodesReplaceChildren(tx, [], {
          at: groupParentPath,
          count: 1,
          index: groupIdx,
          root,
        });
        shiftPaths(trackedPaths, groupPath, -1);
        if (remaining.length) {
          nodesInsert(tx, remaining, {
            at: [...groupParentPath, groupIdx],
            root,
          });
          for (let k = 0; k < remaining.length; k += 1) {
            shiftPaths(trackedPaths, [...groupParentPath, groupIdx + k], 1);
          }
        }
        return;
      }
      nodesReplaceChildren(tx, [], {
        at: groupPath,
        count: 1,
        index: colIdx,
        root,
      });
      shiftPaths(trackedPaths, parentPath, -1);
      return;
    }
  }

  const defaultChild = editor.state.schema.createDefaultChild?.(currentParent);
  nodesInsert(
    tx,
    [
      isElementNode(defaultChild)
        ? defaultChild
        : { children: [{ text: '' }], type: 'paragraph' },
    ],
    { at: [...parentPath, 0], root }
  );
}

function executeSideDrop(
  sourceEditor: Editor,
  sourceEntries: readonly ResolvedNodeEntry[],
  sourceRoot: string | undefined,
  target: ResolvedBlockDropTarget
): boolean {
  const { editor: targetEditor, root: targetRoot } = target.targetView;
  const { side } = target;
  if (!side || !sourceEntries.length) return false;
  const groupType = resolveColumnGroupType(targetEditor, targetRoot);
  if (!groupType) return false;

  const sameDoc = isSameDoc(sourceEditor, targetEditor, sourceRoot, targetRoot);
  const removeSources = (tx: Tx, tracked: Path[]) => {
    if (!sameDoc) return;
    for (const entry of [...sourceEntries].sort((a, b) =>
      pathCompare(b.path, a.path)
    )) {
      const parentPath = entry.path.slice(0, -1);
      const idx = entry.path.at(-1);
      if (idx === undefined) continue;
      nodesReplaceChildren(tx, [], {
        at: parentPath,
        count: 1,
        index: idx,
        root: sourceRoot,
      });
      shiftPaths(tracked, entry.path, -1);
      repairEmptiedContainer(tx, targetEditor, parentPath, sourceRoot, tracked);
    }
  };
  const payloadClones = sourceEntries.map((e) =>
    cloneNodeClean(e.node, !sameDoc)
  );
  const lastPayload = payloadClones.at(-1);
  if (!lastPayload) return false;

  const runSideTx = (fn: (tx: Tx) => Path[]) =>
    targetEditor.tx(
      (tx) =>
        tx.setSelection(
          buildPostDropSelection(targetEditor, fn(tx), lastPayload, targetRoot)
        ),
      { merge: false, origin: 'dom:drag-drop' }
    ) !== null;

  if (target.targetPath.length === 1) {
    const targetBlock = elAt(targetEditor, target.targetPath, targetRoot);
    if (!targetBlock) return false;
    const cols: ElementNode[] = [
      { children: [cloneNodeClean(targetBlock)], type: 'column', width: 50 },
      { children: payloadClones, type: 'column', width: 50 },
    ];
    if (side === 'start') cols.reverse();
    const payloadColIdx = side === 'start' ? 0 : 1;
    return runSideTx((tx) => {
      const tracked = [target.targetPath.slice()];
      removeSources(tx, tracked);
      const destIdx = tracked[0][0] ?? 0;
      nodesReplaceChildren(tx, [], {
        at: [],
        count: 1,
        index: destIdx,
        root: targetRoot,
      });
      nodesInsert(tx, [{ children: cols, type: groupType }], {
        at: [destIdx],
        root: targetRoot,
      });
      return payloadClones.map((_, i) => [destIdx, payloadColIdx, i]);
    });
  }

  const colCtx = resolveColumnContext(
    targetEditor,
    target.targetPath,
    targetRoot
  );
  if (!colCtx) return false;
  const { colIdx, groupPath } = colCtx;
  return runSideTx((tx) => {
    const tracked: Path[] = [
      groupPath.slice(),
      [...groupPath, side === 'start' ? colIdx : colIdx + 1],
    ];
    removeSources(tx, tracked);
    const adjGroupPath = tracked[0];
    const liveGroup = getNodeAt(tx.children(targetRoot), adjGroupPath);
    const currentCols =
      liveGroup && isElementNode(liveGroup) ? liveGroup.children.length : 2;
    const adjIdx = Math.max(
      0,
      Math.min(tracked[1].at(-1) ?? currentCols, currentCols)
    );
    nodesInsert(
      tx,
      [
        {
          children: payloadClones,
          type: 'column',
          width: Math.round((100 / (currentCols + 1)) * 100) / 100,
        },
      ],
      { at: [...adjGroupPath, adjIdx], root: targetRoot }
    );
    return payloadClones.map((_, i) => [...adjGroupPath, adjIdx, i]);
  });
}

export function executeBlockDrop(params: {
  readonly isCopy: boolean;
  readonly sourceEditor: Editor;
  readonly sourceRoot: string | undefined;
  readonly target: ResolvedBlockDropTarget;
  readonly topSources: readonly ResolvedNodeEntry[];
}): void {
  const { isCopy, sourceEditor, sourceRoot, target, topSources } = params;
  const { editor: targetEditor, root: targetRoot } = target.targetView;
  const logicalEdge = target.dropEdge ?? target.edge;
  const sameSession =
    getRawSession(sourceEditor) === getRawSession(targetEditor);
  const sameDoc = sameSession && sourceRoot === targetRoot;
  const focusDropTarget = () => {
    target.targetView.editable.focus({ preventScroll: true });
    target.targetView.syncSelectionToDOM();
  };
  const invokeTransfer = (op: 'copy' | 'move'): string | null => {
    const payload = {
      from: sourceEditor,
      nodes: topSources.map((e) => e.key),
      ...(targetRoot !== undefined && { root: targetRoot }),
      to: { edge: logicalEdge, key: target.key, path: target.targetPath },
    };
    const res = (
      op === 'copy'
        ? transferCopy(targetEditor, payload)
        : transferMove(targetEditor, payload)
    ) as { readonly status?: unknown } | null | undefined;
    return res && typeof res === 'object' && 'status' in res
      ? typeof res.status === 'string'
        ? res.status
        : ''
      : null;
  };

  if (!isCopy && target.side) {
    if (executeSideDrop(sourceEditor, topSources, sourceRoot, target)) {
      focusDropTarget();
    }
    return;
  }

  const destParentPath =
    logicalEdge === 'inside'
      ? target.targetPath
      : target.targetPath.slice(0, -1);
  const destSiblings = siblingsAt(targetEditor, destParentPath, targetRoot);
  const destSiblingsCount = destParentPath.length
    ? destSiblings.length
    : blockCount(targetEditor, targetRoot);
  const rawInsertIdx =
    logicalEdge === 'inside'
      ? destSiblingsCount
      : (target.targetPath.at(-1) ?? 0) + (logicalEdge === 'after' ? 1 : 0);
  const insertIdx = Math.max(0, Math.min(rawInsertIdx, destSiblingsCount));

  if (isCopy) {
    const status = sameDoc ? invokeTransfer('copy') : null;
    if (status === 'refused') return;
    if (status === 'copied' || status === 'moved') {
      focusDropTarget();
      return;
    }
    const clonedNodes = rebaseCopiedListNodes(
      topSources.map((e) => cloneNodeClean(e.node, true, true)),
      destSiblings,
      insertIdx
    );
    targetEditor.tx(
      (tx) => {
        nodesInsert(tx, clonedNodes, {
          at: [...destParentPath, insertIdx],
          root: targetRoot,
        });
        const lastNode = clonedNodes.at(-1);
        if (lastNode) {
          tx.setSelection(
            buildPostDropSelection(
              targetEditor,
              clonedNodes.map((_, i) => [...destParentPath, insertIdx + i]),
              lastNode,
              targetRoot,
              !sameSession
            )
          );
        }
      },
      { merge: false, origin: 'dom:drag-drop' }
    );
    focusDropTarget();
    return;
  }

  const wouldAncestorShift =
    sameDoc &&
    topSources.some(
      (e) =>
        !pathEquals(shiftPathAt(destParentPath, e.path, -1), destParentPath)
    );
  const leavesEmptyContainer =
    sameDoc &&
    topSources.some((entry) => {
      if (entry.path.length <= 1) return false;
      const pPath = entry.path.slice(0, -1);
      const pNode = elAt(sourceEditor, pPath, sourceRoot);
      return Boolean(
        pNode &&
        topSources.filter(
          (o) =>
            o.path.length === entry.path.length &&
            pathEquals(o.path.slice(0, -1), pPath)
        ).length >= pNode.children.length
      );
    });

  if (sameDoc && !wouldAncestorShift && !leavesEmptyContainer) {
    const status = invokeTransfer('move');
    if (status === 'refused') return;
    if (status === 'moved') {
      const landedPaths = topSources
        .map((e) => findBlockPathByKey(targetEditor, e.key, targetRoot))
        .filter((p): p is Path => p !== null);
      if (landedPaths.length) {
        syncDroppedListIds(targetEditor, landedPaths, targetRoot);
        const lastPath = landedPaths.at(-1);
        const lastNode =
          (lastPath ? nodeGet(targetEditor, lastPath, targetRoot) : null) ??
          topSources.at(-1)?.node;
        if (lastNode) {
          targetEditor.tx(
            (tx) =>
              tx.setSelection(
                buildPostDropSelection(
                  targetEditor,
                  landedPaths,
                  lastNode,
                  targetRoot
                )
              ),
            { merge: false, origin: 'dom:drag-drop', save: false }
          );
        }
      }
      focusDropTarget();
      return;
    }
  }

  if (topSources.some((entry) => TABLE_ROW_TYPES.has(entry.node.type))) {
    return;
  }

  if (!sameSession) return;
  const currentPaths = topSources.map((e) => e.path.slice());
  let nextDest: Path = [...destParentPath, insertIdx];
  const moves: Array<{ from: Path; to: Path }> = [];
  for (let i = 0; i < currentPaths.length; i += 1) {
    const from = currentPaths[i];
    const to = sameDoc ? shiftPathAt(nextDest, from, -1) : nextDest.slice();
    if (!sameDoc || !pathEquals(from, to)) {
      moves.push({ from, to });
      if (sameDoc) remapMovedPaths(currentPaths, from, to, i + 1);
    }
    nextDest = [...to.slice(0, -1), (to.at(-1) ?? 0) + 1];
  }
  if (!moves.length) return;
  const sourceParents = sameDoc
    ? topSources.map((e) => e.path.slice(0, -1)).filter((p) => p.length)
    : [];
  const finalLanded: Path[] = [];
  targetEditor.tx(
    (tx) => {
      const landed: Path[] = [];
      const trackedParents = sourceParents.map((p) => p.slice());
      for (const step of moves) {
        nodesMove(tx, {
          adjusted: true,
          at: step.from,
          fromRoot: sourceRoot,
          to: step.to,
          toRoot: targetRoot,
        });
        if (sameDoc) {
          remapMovedPaths(landed, step.from, step.to);
          remapMovedPaths(trackedParents, step.from, step.to);
        }
        landed.push(step.to.slice());
      }
      for (const parentPath of trackedParents) {
        repairEmptiedContainer(
          tx,
          targetEditor,
          parentPath,
          sourceRoot,
          landed
        );
      }
      finalLanded.push(...landed);
      const lastNode = topSources.at(-1)?.node;
      if (lastNode) {
        tx.setSelection(
          buildPostDropSelection(targetEditor, landed, lastNode, targetRoot)
        );
      }
    },
    { merge: false, origin: 'dom:drag-drop' }
  );
  syncDroppedListIds(targetEditor, finalLanded, targetRoot);
  focusDropTarget();
}
