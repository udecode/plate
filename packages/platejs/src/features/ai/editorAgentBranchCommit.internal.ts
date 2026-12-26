import { authoredPropose } from '../../authored';
import {
  AuthoredPolicyPort,
  cloneValue,
  type Descendant,
  type DocumentValue as EditorDocumentValue,
  type Editor,
  type ElementNode,
  type Path,
  sameValue,
  isElementNode,
  pathNext,
  childrenGet,
  nodesInsert,
  nodesRemove,
  nodesReplace,
  updateResult as runUpdateResult,
  valueGet,
} from '../../core';
import { getBranchSourceMeta } from '../../core/commit-pipeline';
import { diffDocumentBlocks } from '../../diff';
import {
  type EditorBranch,
  EditorRefusalError,
  evaluateMutationBudget,
  getBranchBaseDoc,
  isRefusalLikeError,
} from './aiDraftRuntime.internal';
import { applyMinimalTextBlockEdits } from './aiOutputLanding.internal';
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

const readDocRootChildren = (
  doc: EditorDocumentValue,
  root: string | undefined
): readonly Descendant[] => {
  if (!root || root === 'main') return doc.children;
  return doc.roots && Object.hasOwn(doc.roots, root)
    ? (doc.roots[root] ?? [])
    : [];
};

const collectAddressableBlocks = (
  editor: Editor,
  children: readonly Descendant[]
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
  beforeChildren: readonly Descendant[],
  afterChildren: readonly Descendant[]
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
        if (!bCell || !sameValue(bCell, aCell)) {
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
      (!beforeNode || !sameValue(beforeNode, afterNode)) &&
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
    blockAdapters,
    budget,
    confinedEditor,
    editor,
    isRootHidden,
    makeError,
  } = ctx;

  if (isRootHidden || !confinedEditor) {
    return makeError(
      'denied',
      'Target root is hidden by the active lens.',
      '0'
    );
  }

  const preRevision = String(confinedEditor.state.version);
  if (editor.state.readOnly) {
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

  for (const [blockId, expectedRevision] of Object.entries(
    options.expectedRevisions ?? {}
  )) {
    const entry = findBlockById(confinedEditor, blockId);
    const liveRevision = entry
      ? getBlockRevision(confinedEditor, entry[0], blockId, blockAdapters)
      : null;
    if (liveRevision === null || liveRevision !== expectedRevision) {
      return makeError(
        'stale',
        `Block "${blockId}" changed before approval.`,
        preRevision
      );
    }
  }

  const targetRoot = confinedEditor.state.root;
  const beforeChildren = readDocRootChildren(
    valueGet(confinedEditor),
    targetRoot
  );
  const sourceMeta = getBranchSourceMeta(branch);
  const baseDoc =
    getBranchBaseDoc(branch) ??
    (sourceMeta as { readonly baseValue?: EditorDocumentValue } | undefined)
      ?.baseValue ??
    valueGet(confinedEditor);
  const headDoc = valueGet(branch);
  const liveDoc = valueGet(confinedEditor);
  const branchDiff = {
    base: baseDoc,
    change: {} as Record<string, number>,
    empty: sameValue(baseDoc, headDoc),
    head: headDoc,
    parentChanged: !sameValue(baseDoc, liveDoc),
  };

  if (!branchDiff.empty && branchDiff.parentChanged) {
    const baseChildren = readDocRootChildren(branchDiff.base, targetRoot);
    const stagedChildren = readDocRootChildren(branchDiff.head, targetRoot);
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
      if (!liveNode || !sameValue(baseNode, liveNode)) {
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
      after: valueGet(branch),
      before: valueGet(confinedEditor),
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

  const mergeTarget =
    delivery === 'suggest' ? ctx.getProposeView() : ctx.getDirectEditView();
  if (!mergeTarget) {
    return makeError(
      'denied',
      'AuthoredPlugin is required to suggest edits.',
      preRevision
    );
  }

  const mergeResult = (() => {
    if (branchDiff.empty) {
      return {
        document: valueGet(confinedEditor),
        status: 'unchanged' as const,
      };
    }
    const baseChildren = readDocRootChildren(branchDiff.base, targetRoot);
    const stagedChildren = readDocRootChildren(branchDiff.head, targetRoot);
    const hunks = diffDocumentBlocks(baseChildren, stagedChildren);
    if (hunks.length === 0) {
      return {
        document: valueGet(confinedEditor),
        status: 'unchanged' as const,
      };
    }
    const idOf = (node: Descendant | undefined): string | null =>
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
      readonly nodes: Descendant[];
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
    const authoredPort = editor.getPort(AuthoredPolicyPort) as
      | { readonly withAuthor?: <R>(id: string, cb: () => R) => R }
      | undefined;
    const runMerge = () => {
      try {
        const mergeMeta = {
          actor: ctx.authorId,
          author: ctx.authorId,
        } as Record<string, unknown>;
        return runUpdateResult(mergeTarget, mergeMeta, (tx) => {
          const changeId =
            delivery === 'suggest'
              ? authoredPropose(
                  mergeTarget,
                  options.reason
                    ? { data: { reason: options.reason } }
                    : undefined
                )
              : undefined;
          const findLivePathByBlockId = (
            blockId: string
          ): readonly [ElementNode, Path] | null => {
            const liveChildren = readDocRootChildren(tx.getValue(), targetRoot);
            const search = (
              nodes: readonly Descendant[],
              prefix: Path
            ): readonly [ElementNode, Path] | null => {
              for (let i = 0; i < nodes.length; i += 1) {
                const ch = nodes[i];
                if (!isElementNode(ch)) continue;
                const p = [...prefix, i];
                if (ch.id === blockId) return [ch, p];
                const nested = search(ch.children, p);
                if (nested) return nested;
              }
              return null;
            };
            return search(liveChildren, []);
          };

          for (const h of replaces) {
            const blockId = idOf(h.beforeNode);
            const live = blockId ? findLivePathByBlockId(blockId) : null;
            if (!live || !h.afterNode) {
              throw new EditorRefusalError({ reason: 'conflict' }, 'Conflict');
            }
            const nextEl = cloneValue(h.afterNode) as ElementNode;
            const minimal = applyMinimalTextBlockEdits(tx, [live[1]], [nextEl]);
            if (minimal === null) {
              nodesReplace(tx, [nextEl], { at: live[1] });
            }
          }
          for (const h of deletes) {
            const blockId = idOf(h.beforeNode);
            const live = blockId ? findLivePathByBlockId(blockId) : null;
            if (!live) {
              throw new EditorRefusalError({ reason: 'conflict' }, 'Conflict');
            }
            nodesRemove(tx, { at: live[1] });
          }
          for (const grp of insertGroups) {
            const liveCount = readDocRootChildren(
              tx.getValue(),
              targetRoot
            ).length;
            let insertAt: Path = [liveCount];
            if (grp.anchorAfterBlockId) {
              const anchor = findLivePathByBlockId(grp.anchorAfterBlockId);
              if (anchor) insertAt = pathNext(anchor[1]);
            } else if (grp.anchorBeforeBlockId) {
              const anchor = findLivePathByBlockId(grp.anchorBeforeBlockId);
              if (anchor) insertAt = anchor[1];
            }
            nodesInsert(tx, cloneValue(grp.nodes), { at: insertAt });
          }
          return {
            changeId,
            landedDocument: cloneValue(tx.getValue()),
          };
        });
      } catch (error) {
        if (isRefusalLikeError(error)) {
          return { refusal: error.refusal, status: 'refused' as const };
        }
        throw error;
      }
    };
    const updateRes =
      typeof authoredPort?.withAuthor === 'function'
        ? authoredPort.withAuthor(ctx.authorId, runMerge)
        : runMerge();
    if (updateRes.status === 'refused') {
      const ref = updateRes.refusal as { reason?: string } | undefined;
      if (ref?.reason === 'conflict') {
        return {
          document: valueGet(confinedEditor),
          status: 'conflict' as const,
        };
      }
      return {
        document: valueGet(confinedEditor),
        reason: ref?.reason ?? 'refused',
        status: 'blocked' as const,
      };
    }
    if (updateRes.status === 'unchanged') {
      return {
        document: valueGet(confinedEditor),
        status: 'unchanged' as const,
      };
    }
    const landedDoc =
      updateRes.commit?.after ??
      updateRes.value.landedDocument ??
      valueGet(confinedEditor);
    const commitRev =
      updateRes.commit?.version !== undefined
        ? String(updateRes.commit.version)
        : String(Number(preRevision) + 1);
    return {
      changeId: updateRes.value.changeId,
      document: landedDoc,
      postRevision: commitRev,
      status: 'merged' as const,
    };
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

  // Always read landed children through a lens-confined view so hidden blocks
  // never appear in `affectedBlockIds` or `blockRevisions`.
  const rawLandedChildren = readDocRootChildren(
    mergeResult.document,
    targetRoot
  );
  const landedChildren = ctx.hasLens
    ? (() => {
        const visibleIds = new Set(
          collectAddressableBlocks(
            confinedEditor,
            childrenGet(confinedEditor)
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
      const entry = findBlockById(confinedEditor, id);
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
      (mergeResult as { readonly postRevision?: string }).postRevision ??
      String(confinedEditor.state.version),
    preRevision,
  });
};
