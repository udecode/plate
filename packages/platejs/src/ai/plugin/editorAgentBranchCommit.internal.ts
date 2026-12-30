import {
  authoredChanges,
  authoredPropose,
  projectAuthoredDocument,
} from '../../authored';
import {
  byId,
  type DocumentJSON,
  type Editor,
  elementOf,
  type ElementNode,
  hasPlugin,
  insertBlocks,
  isElementNode,
  type NodeJSON,
  point,
  removeNode,
  replace,
  type Transaction,
  valueOf,
} from '../../core';
import { diffDocumentBlocks } from '../../diff';
import {
  checkLensWriteAllowed,
  type EditorBranch,
  EditorRefusalError,
  evaluateMutationBudget,
  getBranchBaseDoc,
  isRefusalLikeError,
} from './aiDraftRuntime.internal';
import { applyMinimalTextBlockEdits } from './aiOutputLanding.internal';
import {
  cloneJsonValue,
  normalizeRoot,
  pathOfBlock,
  readRootChildrenFromDoc,
  sameJsonValue,
} from './aiTree.internal';
import {
  findBlockById,
  getBlockRevision,
  isTableCellElement,
  isTableRowElement,
} from './editorAgentBlocks.internal';
import type { EditorAgentRuntimeContext } from './editorAgentContext.internal';
import type { EditDelivery } from './editorAgentDispatcher.internal';
import type {
  EditorCommitBranchOptions,
  EditorWriteReceipt,
} from './editorAgentTypes.internal';

const collectAddressableBlocks = (
  editor: Editor,
  children: readonly NodeJSON[]
) => {
  const nodes = new Map<string, ElementNode>();
  const cellsByTable = new Map<string, readonly string[]>();
  const topIds: string[] = [];

  for (const child of children) {
    if (!isElementNode(child)) continue;
    const { id } = child as Readonly<{ id?: unknown }>;
    if (typeof id === 'string' && id.length > 0) {
      nodes.set(id, child);
      topIds.push(id);
    }
    const cellIds: string[] = [];
    for (const row of child.children) {
      if (!isElementNode(row) || !isTableRowElement(editor, row)) {
        continue;
      }
      for (const cell of row.children) {
        if (!isElementNode(cell) || !isTableCellElement(editor, cell)) {
          continue;
        }
        const cellId = (cell as Readonly<{ id?: unknown }>).id;
        if (typeof cellId === 'string' && cellId.length > 0) {
          nodes.set(cellId, cell);
          cellIds.push(cellId);
        }
      }
    }
    if (cellIds.length > 0 && typeof id === 'string' && id.length > 0) {
      cellsByTable.set(id, cellIds);
    }
  }
  return { cellsByTable, nodes, topIds };
};

const sameTableShape = (before: ElementNode, after: ElementNode): boolean => {
  if (
    before.type !== after.type ||
    before.children.length !== after.children.length
  ) {
    return false;
  }
  for (let r = 0; r < before.children.length; r += 1) {
    const bRow = before.children[r];
    const aRow = after.children[r];
    if (
      !isElementNode(bRow) ||
      !isElementNode(aRow) ||
      bRow.children.length !== aRow.children.length
    ) {
      return false;
    }
  }
  return true;
};

const diffAddressableBlockIds = (
  editor: Editor,
  beforeChildren: readonly NodeJSON[],
  afterChildren: readonly NodeJSON[]
) => {
  const before = collectAddressableBlocks(editor, beforeChildren);
  const after = collectAddressableBlocks(editor, afterChildren);
  const changedIds: string[] = [];
  const deletedIds: string[] = [];
  const seen = new Set<string>();

  for (const topId of after.topIds) {
    const afterNode = after.nodes.get(topId);
    const beforeNode = before.nodes.get(topId);
    if (!afterNode) continue;

    const afterCells = after.cellsByTable.get(topId);
    const beforeCells = before.cellsByTable.get(topId);
    if (
      beforeNode &&
      afterCells &&
      beforeCells &&
      sameTableShape(beforeNode, afterNode)
    ) {
      let anyCellDiff = false;
      for (const cellId of afterCells) {
        const aCell = after.nodes.get(cellId);
        const bCell = before.nodes.get(cellId);
        if (!bCell || !sameJsonValue(bCell, aCell)) {
          anyCellDiff = true;
          if (!seen.has(cellId)) {
            seen.add(cellId);
            changedIds.push(cellId);
          }
        }
      }
      if (anyCellDiff) continue;
    }
    if (
      (!beforeNode || !sameJsonValue(beforeNode, afterNode)) &&
      !seen.has(topId)
    ) {
      seen.add(topId);
      changedIds.push(topId);
    }
  }

  for (const topId of before.topIds) {
    if (!after.nodes.has(topId)) deletedIds.push(topId);
  }
  return { changedIds, deletedIds };
};

/**
 * Unified branch-commit primitive used by both `LocalEditorAgent.commitBranch`
 * and single-execution budgeted `runEdit`.
 */
export const commitEditorBranch = (
  ctx: EditorAgentRuntimeContext,
  branch: EditorBranch,
  options: EditorCommitBranchOptions = {}
): EditorWriteReceipt => {
  const {
    access,
    authorId,
    blockAdapters,
    budget,
    confinedEditor,
    editor,
    effectiveLens,
    isRootHidden,
    lensOption,
    makeError,
    pinnedRoot,
  } = ctx;

  if (isRootHidden || !confinedEditor) {
    return makeError(
      'denied',
      'Target root is hidden by the active lens.',
      '0'
    );
  }

  const preRevision = String(confinedEditor.state.version);
  if (editor.readOnly) {
    return makeError('locked', 'Editor is read-only.', preRevision);
  }
  const delivery: EditDelivery =
    options.delivery ?? (access === 'edit' ? 'direct' : 'suggest');
  if (access === 'suggest' && delivery === 'direct') {
    return makeError(
      'denied',
      'Direct edits require access: "edit".',
      preRevision
    );
  }

  const normalizedRoot = normalizeRoot(pinnedRoot);
  const hasPendingAuthored =
    hasPlugin(confinedEditor, 'authored') &&
    authoredChanges(confinedEditor, { state: 'pending' }).length > 0;
  const liveDoc = hasPendingAuthored
    ? projectAuthoredDocument(confinedEditor, 'accepted')
    : valueOf(confinedEditor);
  const beforeChildren = readRootChildrenFromDoc(liveDoc, normalizedRoot);
  const liveAddressable = hasPendingAuthored
    ? collectAddressableBlocks(confinedEditor, beforeChildren)
    : null;

  for (const [blockId, expectedRevision] of Object.entries(
    options.expectedRevisions ?? {}
  )) {
    const entry = findBlockById(
      confinedEditor,
      blockId,
      normalizedRoot,
      lensOption
    );
    const projectedNode = liveAddressable?.nodes.get(blockId) ?? null;
    const projectedByPath =
      !projectedNode && hasPendingAuthored && entry && entry[1].length === 1
        ? beforeChildren[entry[1][0]]
        : undefined;
    const projNode =
      projectedNode ??
      (projectedByPath && isElementNode(projectedByPath)
        ? projectedByPath
        : null);
    const baseRev = entry
      ? getBlockRevision(confinedEditor, entry[0], blockId, blockAdapters)
      : null;
    const projRev = projNode
      ? getBlockRevision(confinedEditor, projNode, blockId, blockAdapters)
      : null;
    if (
      (baseRev === null && projRev === null) ||
      (baseRev !== expectedRevision && projRev !== expectedRevision)
    ) {
      return makeError(
        'stale',
        `Block "${blockId}" changed before approval.`,
        preRevision
      );
    }
  }

  const baseDoc = getBranchBaseDoc(branch) ?? liveDoc;
  const headDoc = valueOf(branch);
  const branchDiff = {
    base: baseDoc,
    change: {} as Record<string, number>,
    empty: sameJsonValue(baseDoc, headDoc),
    head: headDoc,
    parentChanged: !sameJsonValue(baseDoc, liveDoc),
  };

  if (!branchDiff.empty && branchDiff.parentChanged) {
    const baseChildren = readRootChildrenFromDoc(
      branchDiff.base,
      normalizedRoot
    );
    const stagedChildren = readRootChildrenFromDoc(
      branchDiff.head,
      normalizedRoot
    );
    const baseBlocks = collectAddressableBlocks(editor, baseChildren);
    const liveBlocks = collectAddressableBlocks(editor, beforeChildren);
    const touched = diffAddressableBlockIds(
      editor,
      baseChildren,
      stagedChildren
    );
    for (const blockId of [...touched.changedIds, ...touched.deletedIds]) {
      const baseNode = baseBlocks.nodes.get(blockId);
      if (!baseNode) continue;
      const liveNode = liveBlocks.nodes.get(blockId);
      if (!liveNode || !sameJsonValue(baseNode, liveNode)) {
        return makeError(
          'stale',
          `Block "${blockId}" changed before approval.`,
          preRevision
        );
      }
    }
  }

  if (budget !== undefined && !branchDiff.empty) {
    const budgetCheck = evaluateMutationBudget(branchDiff.change, budget, {
      after: headDoc,
      before: liveDoc,
      schema: confinedEditor.state.schema,
    });
    if (!budgetCheck.ok) {
      return makeError(
        'denied',
        `Edit exceeded mutation budget (${budgetCheck.exceeded}: ${budgetCheck.usage[budgetCheck.exceeded]} > ${budgetCheck.limit}).`,
        preRevision,
        `budget-${budgetCheck.exceeded}`
      );
    }
  }

  if (delivery === 'suggest' && !hasPlugin(confinedEditor, 'authored')) {
    return makeError(
      'denied',
      'AuthoredPlugin is required to suggest edits.',
      preRevision
    );
  }

  const mergeResult = (() => {
    if (branchDiff.empty) {
      return {
        document: liveDoc,
        status: 'unchanged' as const,
      };
    }
    const baseChildren = readRootChildrenFromDoc(
      branchDiff.base,
      normalizedRoot
    );
    const stagedChildren = readRootChildrenFromDoc(
      branchDiff.head,
      normalizedRoot
    );
    const hunks = diffDocumentBlocks(baseChildren, stagedChildren);
    if (hunks.length === 0) {
      return {
        document: liveDoc,
        status: 'unchanged' as const,
      };
    }
    const idOf = (node: NodeJSON | undefined): string | null =>
      node &&
      isElementNode(node) &&
      typeof node.id === 'string' &&
      node.id.length > 0
        ? node.id
        : null;
    const removedIndices = new Set(
      hunks.filter((h) => h.kind === 'removed').map((h) => h.beforeIndex)
    );
    const replaces = hunks.filter((h) => h.kind === 'modified');
    const deletes = hunks
      .filter((h) => h.kind === 'removed')
      .sort((a, b) => b.beforeIndex - a.beforeIndex);
    const insertGroups: Array<{
      readonly anchorAfterBlockId?: string;
      readonly anchorBeforeBlockId?: string;
      readonly nodes: NodeJSON[];
    }> = [];
    for (const h of hunks) {
      if (h.kind !== 'added' || !h.afterNode) continue;
      let anchorAfterBlockId: string | undefined;
      for (let i = h.beforeIndex - 1; i >= 0; i -= 1) {
        if (removedIndices.has(i)) continue;
        const id = idOf(baseChildren[i]);
        if (id) {
          anchorAfterBlockId = id;
          break;
        }
      }
      let anchorBeforeBlockId: string | undefined;
      for (let i = h.beforeIndex; i < baseChildren.length; i += 1) {
        if (removedIndices.has(i)) continue;
        const id = idOf(baseChildren[i]);
        if (id) {
          anchorBeforeBlockId = id;
          break;
        }
      }
      const prev = insertGroups.at(-1);
      if (
        prev &&
        prev.anchorAfterBlockId === anchorAfterBlockId &&
        prev.anchorBeforeBlockId === anchorBeforeBlockId
      ) {
        prev.nodes.push(h.afterNode);
      } else {
        insertGroups.push({
          ...(anchorAfterBlockId ? { anchorAfterBlockId } : {}),
          ...(anchorBeforeBlockId ? { anchorBeforeBlockId } : {}),
          nodes: [h.afterNode],
        });
      }
    }

    const applyMerge = (tx: Transaction): DocumentJSON => {
      for (const h of replaces) {
        const blockId = idOf(h.beforeNode);
        const key = blockId ? byId(tx, blockId, normalizedRoot) : null;
        const live = key ? elementOf(tx, key) : null;
        if (!live || !h.afterNode) {
          throw new EditorRefusalError({ reason: 'conflict' }, 'Conflict');
        }
        const livePath = pathOfBlock(tx, live);
        const nextEl = cloneJsonValue(h.afterNode) as ElementNode;
        const minimal = applyMinimalTextBlockEdits(
          tx,
          [livePath],
          [nextEl],
          normalizedRoot
        );
        if (minimal === null) {
          replace(tx, live.at, live.end + 1, live.root, [nextEl]);
        }
      }
      for (const h of deletes) {
        const blockId = idOf(h.beforeNode);
        const key = blockId ? byId(tx, blockId, normalizedRoot) : null;
        if (!key) {
          throw new EditorRefusalError({ reason: 'conflict' }, 'Conflict');
        }
        removeNode(tx, key);
      }
      for (const grp of insertGroups) {
        const toInsert = cloneJsonValue(grp.nodes);
        if (grp.anchorAfterBlockId) {
          const anchorKey = byId(tx, grp.anchorAfterBlockId, normalizedRoot);
          if (anchorKey) {
            insertBlocks(tx, toInsert, anchorKey, 'after');
            continue;
          }
        }
        if (grp.anchorBeforeBlockId) {
          const anchorKey = byId(tx, grp.anchorBeforeBlockId, normalizedRoot);
          if (anchorKey) {
            insertBlocks(tx, toInsert, anchorKey, 'before');
            continue;
          }
        }
        const size = tx.state.doc.size(normalizedRoot);
        insertBlocks(tx, toInsert, point(size, normalizedRoot));
      }
      return valueOf(tx);
    };

    if (effectiveLens) {
      const check = checkLensWriteAllowed(
        confinedEditor,
        effectiveLens,
        (tx) => {
          applyMerge(tx);
        }
      );
      if (!check.allow) {
        return {
          document: liveDoc,
          reason: check.reason ?? 'lens-denied',
          status: 'blocked' as const,
        };
      }
    }

    try {
      if (delivery === 'suggest') {
        const res = authoredPropose(confinedEditor, applyMerge, {
          data: {
            authorId,
            ...(options.reason ? { reason: options.reason } : {}),
          },
          ...(hasPendingAuthored ? { lens: { kind: 'proposed' } } : {}),
        });
        if (res.status === 'refused') {
          return {
            document: liveDoc,
            reason: res.code,
            status: 'blocked' as const,
          };
        }
        if (res.status === 'unchanged') {
          return { document: liveDoc, status: 'unchanged' as const };
        }
        return {
          changeId: res.id,
          document: res.value,
          postRevision: String(res.receipt.after.version),
          status: 'merged' as const,
        };
      }
      const res = confinedEditor.updateResult(applyMerge);
      if (res.status === 'refused') {
        return {
          document: liveDoc,
          reason: res.code,
          status: 'blocked' as const,
        };
      }
      if (res.status === 'unchanged') {
        return { document: liveDoc, status: 'unchanged' as const };
      }
      return {
        document: res.value,
        postRevision: String(res.receipt.after.version),
        status: 'merged' as const,
      };
    } catch (error) {
      if (isRefusalLikeError(error)) {
        const ref = error.refusal as { reason?: string } | undefined;
        if (ref?.reason === 'conflict') {
          return { document: liveDoc, status: 'conflict' as const };
        }
        return {
          document: liveDoc,
          reason: ref?.reason ?? 'refused',
          status: 'blocked' as const,
        };
      }
      throw error;
    }
  })();

  if (mergeResult.status === 'conflict') {
    return makeError(
      'stale',
      'Staged branch conflicted with concurrent document edits.',
      preRevision
    );
  }
  if (mergeResult.status === 'blocked') {
    const code = mergeResult.reason === 'read-only' ? 'locked' : 'denied';
    return makeError(
      code,
      `Merge blocked by target policy (${mergeResult.reason}).`,
      preRevision
    );
  }
  if (mergeResult.status === 'unchanged') {
    return makeError(
      'unchanged',
      'Staged branch produced no changes.',
      preRevision
    );
  }

  const rawLandedChildren = readRootChildrenFromDoc(
    mergeResult.document,
    normalizedRoot
  );
  const landedChildren = effectiveLens
    ? (() => {
        const projectedLive = effectiveLens.projectValue(
          valueOf(confinedEditor)
        );
        const visibleIds = new Set(
          collectAddressableBlocks(
            confinedEditor,
            readRootChildrenFromDoc(projectedLive, normalizedRoot)
          ).nodes.keys()
        );
        return rawLandedChildren.filter(
          (node) =>
            !isElementNode(node) ||
            typeof node.id !== 'string' ||
            visibleIds.has(node.id)
        );
      })()
    : rawLandedChildren;
  const landedDiff = diffAddressableBlockIds(
    confinedEditor,
    beforeChildren,
    landedChildren
  );
  const affectedBlockIds = [...landedDiff.changedIds, ...landedDiff.deletedIds];
  const blockRevisions: Record<string, string> = {};
  const landedMap = collectAddressableBlocks(
    confinedEditor,
    landedChildren
  ).nodes;
  for (const id of landedDiff.changedIds) {
    const landedNode = landedMap.get(id);
    if (landedNode) {
      blockRevisions[id] = getBlockRevision(
        confinedEditor,
        landedNode,
        id,
        blockAdapters
      );
    } else {
      const entry = findBlockById(
        confinedEditor,
        id,
        normalizedRoot,
        lensOption
      );
      if (entry) {
        blockRevisions[id] = getBlockRevision(
          confinedEditor,
          entry[0],
          id,
          blockAdapters
        );
      }
    }
  }

  return Object.freeze({
    affectedBlockIds: Object.freeze(affectedBlockIds),
    blockRevisions: Object.freeze(blockRevisions),
    ...(mergeResult.changeId !== undefined
      ? { changeId: mergeResult.changeId }
      : {}),
    code: 'applied' as const,
    delivery,
    kind: 'write' as const,
    ok: true as const,
    postRevision:
      mergeResult.postRevision ?? String(confinedEditor.state.version),
    preRevision,
  });
};
