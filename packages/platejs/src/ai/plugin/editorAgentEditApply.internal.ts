import { authoredPropose, ledgerOf } from '../../authored';
import {
  byId,
  deleteRange,
  elementOf,
  type ElementNode,
  insertBlocks,
  insertSlice,
  insertText,
  isElementNode,
  type Json,
  type Lens,
  type NodeKey,
  removeNode,
  replace,
  setProps,
  sliceOf,
  span,
  type Transaction,
} from '../../core';
import { canonicalJson } from '../../internal/engine-kit';
import { EditorLensError } from '../../lens';
import {
  checkLensWriteAllowed,
  EditorRefusalError,
} from './aiDraftRuntime.internal';
import {
  applyMinimalTextBlockEdits,
  extractCopiedBlockProps,
  suggestionBlocks,
  textEdits,
} from './aiOutputLanding.internal';
import {
  blockAtPath,
  cloneJsonValue,
  collectTextLeavesWithPositions,
  type IndexPath as Path,
  isInlineElement,
  isVoidElement,
  normalizeRoot,
  pathOfBlock,
  pathParent,
  plainTextOfNode,
  sameJsonValue,
} from './aiTree.internal';
import {
  AI_EDIT_TARGET_MISSING_REFUSAL,
  findBlockById,
  isLockRefusalRecord,
  resolveBlockId,
} from './editorAgentBlocks.internal';
import type { EditorAgentRuntimeContext } from './editorAgentContext.internal';
import type { EditDelivery } from './editorAgentDispatcher.internal';
import type { PreparedEdit } from './editorAgentEditValidate.internal';
import type { EditorWriteReceipt } from './editorAgentTypes.internal';

let generatedBlockIdSeq = 0;

const ensureElementId = (node: ElementNode): ElementNode => {
  if (typeof node.id === 'string' && node.id.length > 0) return node;
  generatedBlockIdSeq += 1;
  return {
    ...node,
    id: `blk_${generatedBlockIdSeq.toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
  };
};

const normalizeVoidChildren = (
  state: Transaction['state'],
  node: ElementNode
): ElementNode => {
  if (isVoidElement(state, node)) {
    return node.children.length === 0 ? node : { ...node, children: [] };
  }
  let changed = false;
  const nextChildren = node.children.map((child) => {
    if (!isElementNode(child)) return child;
    const normalized = normalizeVoidChildren(state, child);
    if (normalized !== child) changed = true;
    return normalized;
  });
  return changed ? { ...node, children: nextChildren } : node;
};

const applyPreparedEditItem = (
  ctx: EditorAgentRuntimeContext,
  tx: Transaction,
  edit: PreparedEdit,
  effectiveDelivery: EditDelivery,
  recordAffected: (id: string) => void,
  insertedAfterCount: Map<NodeKey, number>
): void => {
  const { editor, pinnedRoot } = ctx;
  const normalizedRoot = normalizeRoot(pinnedRoot);
  const resolvedById = byId(tx, edit.blockId, normalizedRoot);
  const liveBlk =
    elementOf(tx, edit.key) ??
    (resolvedById ? elementOf(tx, resolvedById) : null);

  if (!liveBlk) {
    throw new EditorRefusalError(
      { reason: AI_EDIT_TARGET_MISSING_REFUSAL },
      'Edit target block is no longer present.'
    );
  }

  const currentNode = liveBlk.node;
  const currentPath = pathOfBlock(tx, liveBlk);

  if (edit.kind === 'delete') {
    removeNode(tx, liveBlk.key);
    recordAffected(edit.blockId);
    return;
  }

  if (edit.kind === 'insert_before' || edit.kind === 'insert_after') {
    const priorAfterCount =
      edit.kind === 'insert_after'
        ? (insertedAfterCount.get(edit.key) ?? 0)
        : 0;
    const parentPath = pathParent(currentPath);
    const anchorIndex = currentPath.at(-1) ?? 0;
    const startIndex =
      edit.kind === 'insert_before'
        ? anchorIndex
        : anchorIndex + 1 + priorAfterCount;
    const nodesToInsert = cloneJsonValue([...edit.blocks]).map((n) =>
      isElementNode(n) ? normalizeVoidChildren(tx.state, ensureElementId(n)) : n
    );

    if (edit.kind === 'insert_before') {
      insertBlocks(tx, nodesToInsert, liveBlk.key, 'before');
    } else if (priorAfterCount > 0) {
      const lastInsertedPath: Path = [
        ...parentPath,
        anchorIndex + priorAfterCount,
      ];
      const lastInsertedBlk = blockAtPath(tx, lastInsertedPath, normalizedRoot);
      if (lastInsertedBlk) {
        insertBlocks(tx, nodesToInsert, lastInsertedBlk.key, 'after');
      } else {
        insertBlocks(tx, nodesToInsert, liveBlk.key, 'after');
      }
    } else {
      insertBlocks(tx, nodesToInsert, liveBlk.key, 'after');
    }

    if (edit.kind === 'insert_after') {
      insertedAfterCount.set(edit.key, priorAfterCount + nodesToInsert.length);
    }
    for (let index = 0; index < nodesToInsert.length; index += 1) {
      const inserted = blockAtPath(
        tx,
        [...parentPath, startIndex + index],
        normalizedRoot
      );
      if (inserted) {
        recordAffected(
          resolveBlockId(
            editor,
            inserted.node,
            [...parentPath, startIndex + index],
            normalizedRoot
          )
        );
      }
    }
    return;
  }

  if (edit.kind === 'cell') {
    replace(
      tx,
      liveBlk.start,
      liveBlk.end,
      liveBlk.root,
      cloneJsonValue(edit.children)
    );
    recordAffected(edit.blockId);
    return;
  }

  if (edit.kind === 'range') {
    if (edit.codeBlock) {
      const nextCodeText = `${edit.fullText.slice(0, edit.matchedStart)}${edit.newText}${edit.fullText.slice(edit.matchedEnd)}`;
      replace(tx, liveBlk.start, liveBlk.end, liveBlk.root, [
        { text: nextCodeText },
      ]);
    } else {
      const spanEdits = textEdits(edit.oldText, edit.newText);
      const leaves = collectTextLeavesWithPositions(tx.state, liveBlk);
      const resolveOffset = (offset: number): number => {
        const last = leaves.at(-1);
        if (!last) return liveBlk.start;
        const clamped = Math.max(0, Math.min(offset, last.end));
        for (const leaf of leaves) {
          if (clamped >= leaf.start && clamped <= leaf.end) {
            return leaf.pos + (clamped - leaf.start);
          }
        }
        return last.pos + (last.end - last.start);
      };

      for (const s of spanEdits.toReversed()) {
        const fromPos = resolveOffset(edit.matchedStart + s.from);
        const toPos =
          s.to > s.from ? resolveOffset(edit.matchedStart + s.to) : fromPos;
        if (s.text && toPos > fromPos) {
          insertText(tx, s.text, span(fromPos, toPos, liveBlk.root));
        } else if (toPos > fromPos) {
          deleteRange(tx, span(fromPos, toPos, liveBlk.root));
        } else if (s.text) {
          insertText(tx, s.text, span(fromPos, fromPos, liveBlk.root));
        }
      }
    }
    recordAffected(edit.blockId);
    return;
  }

  if (edit.kind === 'patch_block') {
    const propsPatch: Record<string, Json> = {};
    for (const [k, v] of Object.entries(edit.setProps)) {
      propsPatch[k] = cloneJsonValue(v) as Json;
    }
    for (const k of edit.unsetKeys) {
      propsPatch[k] = null;
    }
    if (Object.keys(propsPatch).length > 0) {
      setProps(tx, liveBlk.key, propsPatch);
    }
    recordAffected(edit.blockId);
    return;
  }

  if (edit.kind === 'replace_block') {
    const nextBlock = normalizeVoidChildren(
      tx.state,
      ensureElementId(cloneJsonValue(edit.block))
    );
    replace(tx, liveBlk.at, liveBlk.end + 1, liveBlk.root, [nextBlock]);
    const replaced = blockAtPath(tx, currentPath, normalizedRoot);
    const replacedId = replaced
      ? resolveBlockId(editor, replaced.node, currentPath, normalizedRoot)
      : edit.blockId;
    recordAffected(replacedId);
    return;
  }

  if (edit.kind !== 'replace') return;

  const [parsedCode] = edit.answerElements;
  if (edit.codeBlock && edit.answerElements.length === 1 && parsedCode) {
    const parsedProps = extractCopiedBlockProps(
      parsedCode,
      editor.state.schema
    );
    const nextCodeText = plainTextOfNode(parsedCode);
    const nextBlock: ElementNode = {
      ...extractCopiedBlockProps(currentNode, editor.state.schema, {
        preserveIdentity: true,
      }),
      ...parsedProps,
      children: [{ text: nextCodeText }],
      type: currentNode.type,
    };
    if (
      plainTextOfNode(nextBlock) !== plainTextOfNode(edit.proposed) ||
      canonicalJson(nextBlock) !== canonicalJson(edit.proposed)
    ) {
      const propUpdates: Record<string, Json> = {};
      for (const [key, value] of Object.entries(parsedProps)) {
        if (
          !sameJsonValue((currentNode as Record<string, unknown>)[key], value)
        ) {
          propUpdates[key] = value as Json;
        }
      }
      if (Object.keys(propUpdates).length > 0) {
        setProps(tx, liveBlk.key, propUpdates);
      }
      if (nextCodeText !== plainTextOfNode(edit.proposed)) {
        const refreshed = elementOf(tx, liveBlk.key) ?? liveBlk;
        replace(tx, refreshed.start, refreshed.end, refreshed.root, [
          { text: nextCodeText },
        ]);
      }
      recordAffected(edit.blockId);
    }
    return;
  }

  const fitted = suggestionBlocks(editor, tx, {
    answer: [...edit.answerElements],
    roundTrip: edit.roundTrip ? [...edit.roundTrip] : null,
    source: [edit.proposed],
  });

  const minimal = applyMinimalTextBlockEdits(
    tx,
    [currentPath],
    fitted,
    normalizedRoot
  );

  if (minimal === null) {
    const sameInlineBlock =
      fitted.length === 1 &&
      fitted[0].type === currentNode.type &&
      !isVoidElement(tx.state, currentNode) &&
      fitted[0].children.every(
        (child) => !isElementNode(child) || isInlineElement(tx.state, child)
      );

    if (sameInlineBlock) {
      insertSlice(
        tx,
        sliceOf(cloneJsonValue(fitted), 1, 1),
        span(liveBlk.start, liveBlk.end, liveBlk.root)
      );
      const nextProps = extractCopiedBlockProps(fitted[0], editor.state.schema);
      const propUpdates: Record<string, Json> = {};
      for (const [key, value] of Object.entries(nextProps)) {
        if (
          !sameJsonValue((currentNode as Record<string, unknown>)[key], value)
        ) {
          propUpdates[key] = value as Json;
        }
      }
      if (Object.keys(propUpdates).length > 0) {
        const refreshed = blockAtPath(tx, currentPath, normalizedRoot);
        if (refreshed) setProps(tx, refreshed.key, propUpdates);
      }
    } else {
      const nextNodes = cloneJsonValue(fitted).map((n) =>
        isElementNode(n)
          ? normalizeVoidChildren(tx.state, ensureElementId(n))
          : n
      );
      replace(tx, liveBlk.at, liveBlk.end + 1, liveBlk.root, nextNodes);
    }
    recordAffected(edit.blockId);
  } else if (minimal) {
    recordAffected(edit.blockId);
  }
};

export const commitPreparedEdits = (
  ctx: EditorAgentRuntimeContext,
  prepared: Readonly<{
    preparedEdits: readonly PreparedEdit[];
    proposeOptions:
      | Readonly<{ data: Readonly<{ reason: string }> }>
      | undefined;
  }>,
  preRevision: string,
  effectiveDelivery: EditDelivery,
  proposeLens?: Lens
): EditorWriteReceipt => {
  const {
    authorId,
    editor,
    effectiveLens,
    lensOption,
    makeError,
    pinnedRoot,
    readBlockRevision,
    readCurrentRevision,
  } = ctx;

  const applyAll = (tx: Transaction) => {
    const affectedBlockIds: string[] = [];
    const seenAffected = new Set<string>();
    const recordAffected = (id: string) => {
      if (id && !seenAffected.has(id)) {
        seenAffected.add(id);
        affectedBlockIds.push(id);
      }
    };

    const normalizedRoot = normalizeRoot(pinnedRoot);
    const remappedKeys = new Map<NodeKey, NodeKey>();
    for (const edit of prepared.preparedEdits) {
      if (elementOf(tx, edit.key)) continue;
      const byIdKey = byId(tx, edit.blockId, normalizedRoot);
      const mapped = byIdKey ?? blockAtPath(tx, edit.path, normalizedRoot)?.key;
      if (mapped) remappedKeys.set(edit.key, mapped);
    }
    const editsForTx: readonly PreparedEdit[] =
      remappedKeys.size === 0
        ? prepared.preparedEdits
        : prepared.preparedEdits.map((edit) => {
            const mapped = remappedKeys.get(edit.key);
            return mapped ? { ...edit, key: mapped } : edit;
          });

    const insertedAfterCount = new Map<NodeKey, number>();
    const coalescedInserts: PreparedEdit[] = [];
    const insertGroupByKey = new Map<string, number>();
    const mutateEdits: PreparedEdit[] = [];
    for (const edit of editsForTx) {
      if (edit.kind === 'insert_before' || edit.kind === 'insert_after') {
        const groupKey = `${edit.kind}:${edit.key}`;
        const existingIdx = insertGroupByKey.get(groupKey);
        if (existingIdx !== undefined) {
          const prev = coalescedInserts[existingIdx];
          if (
            prev &&
            (prev.kind === 'insert_before' || prev.kind === 'insert_after')
          ) {
            coalescedInserts[existingIdx] = {
              ...prev,
              blocks: [...prev.blocks, ...edit.blocks],
            };
            continue;
          }
        }
        insertGroupByKey.set(groupKey, coalescedInserts.length);
        coalescedInserts.push(edit);
      } else {
        mutateEdits.push(edit);
      }
    }

    // Coalesce insert_before + replace + insert_after on the same anchor into
    // a single atomic replace so kernel steps never collide at shared boundaries.
    const replacedKeys = new Set<NodeKey>();
    for (const edit of mutateEdits) {
      if (edit.kind === 'replace' && !edit.codeBlock) {
        replacedKeys.add(edit.key);
      }
    }
    const beforeByKey = new Map<NodeKey, readonly ElementNode[]>();
    const afterByKey = new Map<NodeKey, readonly ElementNode[]>();
    const remainingInserts: PreparedEdit[] = [];
    for (const edit of coalescedInserts) {
      if (
        (edit.kind === 'insert_before' || edit.kind === 'insert_after') &&
        replacedKeys.has(edit.key)
      ) {
        if (edit.kind === 'insert_before') {
          beforeByKey.set(edit.key, [
            ...(beforeByKey.get(edit.key) ?? []),
            ...edit.blocks,
          ]);
        } else {
          afterByKey.set(edit.key, [
            ...(afterByKey.get(edit.key) ?? []),
            ...edit.blocks,
          ]);
        }
      } else {
        remainingInserts.push(edit);
      }
    }

    for (const edit of remainingInserts) {
      applyPreparedEditItem(
        ctx,
        tx,
        edit,
        effectiveDelivery,
        recordAffected,
        insertedAfterCount
      );
    }
    for (const edit of mutateEdits) {
      const beforeBlocks = beforeByKey.get(edit.key);
      const afterBlocks = afterByKey.get(edit.key);
      if (
        edit.kind === 'replace' &&
        !edit.codeBlock &&
        (beforeBlocks || afterBlocks)
      ) {
        const resolvedById = byId(tx, edit.blockId, normalizedRoot);
        const liveBlk =
          elementOf(tx, edit.key) ??
          (resolvedById ? elementOf(tx, resolvedById) : null);
        if (!liveBlk) {
          throw new EditorRefusalError(
            { reason: AI_EDIT_TARGET_MISSING_REFUSAL },
            'Edit target block is no longer present.'
          );
        }
        const currentPath = pathOfBlock(tx, liveBlk);
        const parentPath = pathParent(currentPath);
        const anchorIndex = currentPath.at(-1) ?? 0;
        const fitted = suggestionBlocks(editor, tx, {
          answer: [...edit.answerElements],
          roundTrip: edit.roundTrip ? [...edit.roundTrip] : null,
          source: [edit.proposed],
        });
        const combinedNodes = cloneJsonValue([
          ...(beforeBlocks ?? []),
          ...fitted,
          ...(afterBlocks ?? []),
        ]).map((n) =>
          isElementNode(n)
            ? normalizeVoidChildren(tx.state, ensureElementId(n))
            : n
        );
        replace(tx, liveBlk.at, liveBlk.end + 1, liveBlk.root, combinedNodes);
        for (let idx = 0; idx < combinedNodes.length; idx += 1) {
          const placed = blockAtPath(
            tx,
            [...parentPath, anchorIndex + idx],
            normalizedRoot
          );
          if (placed) {
            recordAffected(
              resolveBlockId(
                editor,
                placed.node,
                [...parentPath, anchorIndex + idx],
                normalizedRoot
              )
            );
          }
        }
        continue;
      }
      applyPreparedEditItem(
        ctx,
        tx,
        edit,
        effectiveDelivery,
        recordAffected,
        insertedAfterCount
      );
    }
    return { affectedBlockIds };
  };

  if (effectiveLens) {
    const lensInitialValue = proposeLens
      ? ledgerOf(editor).project(proposeLens).doc.toJSON()
      : undefined;
    const check = checkLensWriteAllowed(
      editor,
      effectiveLens,
      (tx) => {
        applyAll(tx);
      },
      lensInitialValue
    );
    if (!check.allow) {
      return makeError(
        'denied',
        check.reason ?? 'Edit was refused by lens policy.',
        preRevision
      );
    }
  }

  let changeId: string | undefined;
  let affectedBlockIds: string[] = [];
  let status: 'committed' | 'refused' | 'unchanged' = 'unchanged';
  let refusalInfo: unknown;

  try {
    if (effectiveDelivery === 'suggest') {
      const proposeRes = authoredPropose(editor, applyAll, {
        data: {
          authorId,
          ...prepared.proposeOptions?.data,
        },
        ...(proposeLens ? { lens: proposeLens } : {}),
      });
      if (proposeRes.status === 'committed') {
        status = 'committed';
        changeId = proposeRes.id;
        ({ affectedBlockIds } = proposeRes.value);
      } else if (proposeRes.status === 'refused') {
        status = 'refused';
        refusalInfo = proposeRes;
      }
    } else {
      const directRes = editor.updateResult(applyAll);
      if (directRes.status === 'committed') {
        status = 'committed';
        ({ affectedBlockIds } = directRes.value);
      } else if (directRes.status === 'refused') {
        status = 'refused';
        refusalInfo = directRes;
      }
    }
  } catch (error) {
    if (error instanceof EditorLensError) {
      return makeError('denied', error.message, preRevision);
    }
    if (error instanceof EditorRefusalError) {
      status = 'refused';
      refusalInfo = error.refusal;
    } else {
      throw error;
    }
  }

  if (status === 'unchanged') {
    return makeError('unchanged', 'Edit produced no changes.', preRevision);
  }
  if (status === 'refused') {
    const refusalReason =
      refusalInfo && typeof refusalInfo === 'object' && 'reason' in refusalInfo
        ? (refusalInfo as { reason?: unknown }).reason
        : refusalInfo &&
            typeof refusalInfo === 'object' &&
            'code' in refusalInfo
          ? (refusalInfo as { code?: unknown }).code
          : undefined;
    if (refusalReason === AI_EDIT_TARGET_MISSING_REFUSAL) {
      return makeError(
        'stale',
        'A target block changed or was removed during edit.',
        preRevision
      );
    }
    if (isLockRefusalRecord(refusalInfo)) {
      return makeError('locked', 'A target block is locked.', preRevision);
    }
    const reasonText =
      typeof refusalReason === 'string' && refusalReason.length > 0
        ? ` (${refusalReason})`
        : '';
    return makeError(
      'denied',
      effectiveDelivery === 'direct'
        ? `Edit was refused by editor policy${reasonText}.`
        : `Suggested edit was refused by editor policy${reasonText}.`,
      preRevision
    );
  }

  const blockRevisions: Record<string, string> = {};
  const projectedAfter = proposeLens
    ? ledgerOf(editor).project(proposeLens).doc
    : null;
  const revRoot = normalizeRoot(pinnedRoot);
  for (const affectedBlockId of affectedBlockIds) {
    const entry = findBlockById(
      editor,
      affectedBlockId,
      pinnedRoot,
      lensOption
    );
    if (entry) {
      blockRevisions[affectedBlockId] = readBlockRevision(
        entry[0],
        affectedBlockId
      );
    } else if (projectedAfter) {
      const projectedKey = projectedAfter.byId(affectedBlockId, revRoot);
      const projectedNode = projectedKey
        ? projectedAfter.node(projectedKey)?.value
        : undefined;
      if (projectedNode && isElementNode(projectedNode)) {
        blockRevisions[affectedBlockId] = readBlockRevision(
          projectedNode,
          affectedBlockId
        );
      }
    }
  }

  return Object.freeze({
    affectedBlockIds: Object.freeze(affectedBlockIds),
    blockRevisions: Object.freeze(blockRevisions),
    ...(changeId !== undefined ? { changeId } : {}),
    code: 'applied',
    delivery: effectiveDelivery,
    kind: 'write',
    ok: true,
    postRevision: readCurrentRevision(),
    preRevision,
  });
};
