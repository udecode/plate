import { authoredPropose } from '../../authored';
import {
  AuthoredPolicyPort,
  cloneValue,
  contentSliceFromJSON,
  type Editor,
  type ElementNode,
  hasPlugin,
  type NodeKey,
  type Path,
  pluginOptions,
  sameValue,
  type Transaction as EditorUpdateTransaction,
  isElementNode,
  nodeText,
  pathParent,
  nodesGet,
  nodesInsert,
  nodesRemove,
  nodesReplace,
  nodesReplaceChildren,
  nodesSet,
  nodesUnset,
  pointsEnd,
  pointsStart,
  sliceReplace,
  textDelete,
  textInsert,
  updateResult as runUpdateResult,
} from '../../core';
import { EditorLensError } from '../../lens';
import {
  EditorRefusalError,
  isRefusalLikeError,
} from './aiDraftRuntime.internal';
import {
  applyMinimalTextBlockEdits,
  extractCopiedBlockProps,
  suggestionBlocks,
  textEdits,
} from './aiOutputLanding.internal';
import {
  AI_EDIT_TARGET_MISSING_REFUSAL,
  findBlockById,
  isLockRefusalRecord,
  resolveBlockId,
  resolveOffsetToLeafPoint,
} from './editorAgentBlocks.internal';
import type { EditorAgentRuntimeContext } from './editorAgentContext.internal';
import {
  canonicalJson,
  type EditDelivery,
} from './editorAgentDispatcher.internal';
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

const applyPreparedEditItem = (
  ctx: EditorAgentRuntimeContext,
  tx: EditorUpdateTransaction,
  edit: PreparedEdit,
  recordAffected: (id: string) => void,
  insertedAfterCount: Map<NodeKey, number>,
  effectiveDelivery: EditDelivery
): void => {
  const { editor } = ctx;
  const liveEntry = nodesGet(tx, edit.key);

  if (!liveEntry || !isElementNode(liveEntry[0])) {
    throw new EditorRefusalError(
      { reason: AI_EDIT_TARGET_MISSING_REFUSAL },
      'Edit target block is no longer present.'
    );
  }

  const [currentNode, currentPath] = liveEntry;

  if (edit.kind === 'delete') {
    nodesRemove(tx, { at: currentPath });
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
    const insertPath: Path = [...parentPath, startIndex];
    const nodesToInsert = cloneValue([...edit.blocks]).map((n) =>
      isElementNode(n) ? ensureElementId(n) : n
    );

    nodesInsert(tx, nodesToInsert, { at: insertPath });
    if (edit.kind === 'insert_after') {
      insertedAfterCount.set(edit.key, priorAfterCount + nodesToInsert.length);
    }
    for (let index = 0; index < nodesToInsert.length; index += 1) {
      const insertedEntry = nodesGet(tx, [...parentPath, startIndex + index]);
      if (insertedEntry && isElementNode(insertedEntry[0])) {
        recordAffected(resolveBlockId(editor, insertedEntry[0]));
      }
    }
    return;
  }

  if (edit.kind === 'cell') {
    nodesReplaceChildren(tx, cloneValue(edit.children), { at: currentPath });
    recordAffected(edit.blockId);
    return;
  }

  if (edit.kind === 'range') {
    if (edit.codeBlock) {
      const nextCodeText = `${edit.fullText.slice(0, edit.matchedStart)}${edit.newText}${edit.fullText.slice(edit.matchedEnd)}`;
      nodesReplaceChildren(tx, [{ text: nextCodeText }], { at: currentPath });
    } else if (
      (ctx.ephemeral ||
        Boolean(
          pluginOptions<{ readonly transport?: unknown }>(editor, 'sync')
            ?.transport
        )) &&
      effectiveDelivery === 'suggest' &&
      currentNode.children.length === 1 &&
      typeof (currentNode.children[0] as { text?: unknown }).text ===
        'string' &&
      edit.matchedEnd < edit.fullText.length
    ) {
      const leafPath = [...currentPath, 0];
      const suffix = edit.fullText.slice(edit.matchedEnd);
      textDelete(tx, {
        at: {
          anchor: { offset: edit.matchedStart, path: leafPath },
          focus: { offset: edit.fullText.length, path: leafPath },
        },
      });
      textInsert(tx, `${edit.newText}${suffix}`, {
        at: { offset: edit.matchedStart, path: leafPath },
      });
    } else {
      const spanEdits = textEdits(edit.oldText, edit.newText);
      for (const span of spanEdits.toReversed()) {
        const absoluteFrom = edit.matchedStart + span.from;
        const absoluteTo = edit.matchedStart + span.to;
        const isPureInsert = span.from === span.to;
        const startPoint = resolveOffsetToLeafPoint(
          editor,
          currentNode,
          currentPath,
          absoluteFrom,
          isPureInsert && span.from > 0 ? 'end' : 'start'
        );
        const endPoint = resolveOffsetToLeafPoint(
          editor,
          currentNode,
          currentPath,
          absoluteTo,
          'end'
        );
        if (!startPoint || !endPoint) continue;
        if (span.to > span.from && span.text) {
          textInsert(tx, span.text, { at: endPoint });
          textDelete(tx, { at: { anchor: startPoint, focus: endPoint } });
        } else {
          if (span.to > span.from) {
            textDelete(tx, { at: { anchor: startPoint, focus: endPoint } });
          }
          if (span.text) {
            textInsert(tx, span.text, { at: startPoint });
          }
        }
      }
    }
    recordAffected(edit.blockId);
    return;
  }

  if (edit.kind === 'patch_block') {
    if (Object.keys(edit.setProps).length > 0) {
      nodesSet(tx, cloneValue(edit.setProps), { at: currentPath });
    }
    if (edit.unsetKeys.length > 0) {
      nodesUnset(tx, [...edit.unsetKeys], { at: currentPath });
    }
    recordAffected(edit.blockId);
    return;
  }

  if (edit.kind === 'replace_block') {
    const nextBlock = ensureElementId(cloneValue(edit.block));
    nodesReplace(tx, [nextBlock], { at: currentPath });
    const replacedEntry = nodesGet(tx, currentPath);
    const replacedId =
      replacedEntry && isElementNode(replacedEntry[0])
        ? resolveBlockId(editor, replacedEntry[0])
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
    const nextCodeText = nodeText(parsedCode);
    const nextBlock: ElementNode = {
      ...extractCopiedBlockProps(currentNode, editor.state.schema, {
        preserveIdentity: true,
      }),
      ...parsedProps,
      children: [{ text: nextCodeText }],
      type: currentNode.type,
    };
    if (
      nodeText(nextBlock) !== nodeText(edit.proposed) ||
      canonicalJson(nextBlock) !== canonicalJson(edit.proposed)
    ) {
      const propUpdates: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(parsedProps)) {
        if (!sameValue((currentNode as Record<string, unknown>)[key], value)) {
          propUpdates[key] = value;
        }
      }
      if (Object.keys(propUpdates).length > 0) {
        nodesSet(tx, propUpdates, { at: currentPath });
      }
      if (nextCodeText !== nodeText(edit.proposed)) {
        nodesReplaceChildren(tx, [{ text: nextCodeText }], { at: currentPath });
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
  let minimal: boolean | null = null;
  if (
    (ctx.ephemeral || hasPlugin(editor, 'sync')) &&
    effectiveDelivery === 'suggest' &&
    fitted.length === 1 &&
    currentNode.children.length === 1 &&
    fitted[0].children.length === 1 &&
    typeof (currentNode.children[0] as { text?: unknown }).text === 'string' &&
    typeof (fitted[0].children[0] as { text?: unknown }).text === 'string' &&
    currentNode.type === fitted[0].type
  ) {
    const beforeLeaf = currentNode.children[0] as { text: string };
    const afterLeaf = fitted[0].children[0] as { text: string };
    const beforeText = beforeLeaf.text;
    const afterText = afterLeaf.text;
    if (beforeText !== afterText) {
      let prefix = 0;
      while (
        prefix < beforeText.length &&
        prefix < afterText.length &&
        beforeText[prefix] === afterText[prefix]
      ) {
        prefix += 1;
      }
      const leafPath = [...currentPath, 0];
      if (prefix < beforeText.length) {
        textDelete(tx, {
          at: {
            anchor: { offset: prefix, path: leafPath },
            focus: { offset: beforeText.length, path: leafPath },
          },
        });
      }
      if (prefix < afterText.length) {
        textInsert(tx, afterText.slice(prefix), {
          at: { offset: prefix, path: leafPath },
        });
      }
      minimal = true;
    } else {
      minimal = false;
    }
  } else {
    minimal = applyMinimalTextBlockEdits(tx, [currentPath], fitted);
  }
  if (minimal === null) {
    const anchor = pointsStart(tx, currentPath);
    const focus = pointsEnd(tx, currentPath);
    const sameInlineBlock =
      fitted.length === 1 &&
      fitted[0].type === currentNode.type &&
      !editor.state.schema.isVoid(currentNode) &&
      fitted[0].children.every(
        (child) => !isElementNode(child) || editor.state.schema.isInline(child)
      );
    if (anchor && focus && !editor.state.schema.isVoid(currentNode)) {
      sliceReplace(
        tx,
        contentSliceFromJSON({
          content: cloneValue(fitted),
          openEnd: sameInlineBlock ? 1 : 0,
          openStart: sameInlineBlock ? 1 : 0,
        }),
        { at: { anchor, focus } }
      );
      if (sameInlineBlock) {
        const nextProps = extractCopiedBlockProps(
          fitted[0],
          editor.state.schema
        );
        const propUpdates: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(nextProps)) {
          if (
            !sameValue((currentNode as Record<string, unknown>)[key], value)
          ) {
            propUpdates[key] = value;
          }
        }
        if (Object.keys(propUpdates).length > 0) {
          nodesSet(tx, propUpdates, { at: currentPath });
        }
      }
    } else {
      nodesReplace(tx, cloneValue(fitted), { at: currentPath });
    }
    const afterEntry = nodesGet(tx, currentPath);
    if (
      afterEntry &&
      isElementNode(afterEntry[0]) &&
      typeof (afterEntry[0] as Record<string, unknown>).id !== 'string' &&
      typeof (currentNode as Record<string, unknown>).id === 'string'
    ) {
      nodesSet(
        tx,
        { id: (currentNode as Record<string, unknown>).id },
        { at: currentPath }
      );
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
    targetView: Editor;
  }>,
  preRevision: string,
  effectiveDelivery: EditDelivery
): EditorWriteReceipt => {
  const {
    authorId,
    editor,
    makeError,
    readBlockRevision,
    readCurrentRevision,
  } = ctx;
  const runCommit = () => {
    const authoredPort = editor.getPort(AuthoredPolicyPort) as
      | { readonly withAuthor?: <R>(id: string, cb: () => R) => R }
      | undefined;
    const exec = () => {
      try {
        return runUpdateResult(prepared.targetView, (tx) => {
          const changeId =
            effectiveDelivery === 'suggest'
              ? authoredPropose(prepared.targetView, prepared.proposeOptions)
              : undefined;
          const affectedBlockIds: string[] = [];
          const seenAffected = new Set<string>();
          const recordAffected = (id: string) => {
            if (id && !seenAffected.has(id)) {
              seenAffected.add(id);
              affectedBlockIds.push(id);
            }
          };

          const insertedAfterCount = new Map<NodeKey, number>();
          const insertIndices: number[] = [];
          const mutateIndices: number[] = [];
          for (
            let index = 0;
            index < prepared.preparedEdits.length;
            index += 1
          ) {
            const edit = prepared.preparedEdits[index];
            if (!edit) continue;
            if (edit.kind === 'insert_before' || edit.kind === 'insert_after') {
              insertIndices.push(index);
            } else {
              mutateIndices.push(index);
            }
          }
          // Apply sibling insertions before in-place replace/delete so same-anchor
          // inserts keep their anchor NodeKey live and land outside replaced blocks.
          for (const index of [...insertIndices, ...mutateIndices]) {
            const edit = prepared.preparedEdits[index];
            if (!edit) continue;
            applyPreparedEditItem(
              ctx,
              tx,
              edit,
              recordAffected,
              insertedAfterCount,
              effectiveDelivery
            );
          }
          return { affectedBlockIds, changeId };
        });
      } catch (error) {
        if (isRefusalLikeError(error)) {
          return {
            refusal: error.refusal,
            status: 'refused' as const,
          };
        }
        throw error;
      }
    };
    return typeof authoredPort?.withAuthor === 'function'
      ? authoredPort.withAuthor(authorId, exec)
      : exec();
  };

  let updateResult: ReturnType<typeof runCommit>;
  try {
    updateResult = runCommit();
  } catch (error) {
    if (error instanceof EditorLensError) {
      return makeError('denied', error.message, preRevision);
    }
    throw error;
  }

  if (updateResult.status === 'unchanged') {
    return makeError('unchanged', 'Edit produced no changes.', preRevision);
  }
  if (updateResult.status === 'refused') {
    const refusalReason =
      updateResult.refusal &&
      typeof updateResult.refusal === 'object' &&
      'reason' in updateResult.refusal
        ? (updateResult.refusal as { reason?: unknown }).reason
        : undefined;
    if (refusalReason === AI_EDIT_TARGET_MISSING_REFUSAL) {
      return makeError(
        'stale',
        'A target block changed or was removed during edit.',
        preRevision
      );
    }
    if (isLockRefusalRecord(updateResult.refusal)) {
      return makeError('locked', 'A target block is locked.', preRevision);
    }
    return makeError(
      'denied',
      effectiveDelivery === 'direct'
        ? 'Edit was refused by editor policy.'
        : 'Suggested edit was refused by editor policy.',
      preRevision
    );
  }

  const blockRevisions: Record<string, string> = {};
  for (const affectedBlockId of updateResult.value.affectedBlockIds) {
    const entry = findBlockById(editor, affectedBlockId);
    if (entry) {
      blockRevisions[affectedBlockId] = readBlockRevision(
        entry[0],
        affectedBlockId
      );
    }
  }

  return Object.freeze({
    affectedBlockIds: Object.freeze(updateResult.value.affectedBlockIds),
    blockRevisions: Object.freeze(blockRevisions),
    ...(updateResult.value.changeId !== undefined
      ? { changeId: updateResult.value.changeId }
      : {}),
    code: 'applied',
    delivery: effectiveDelivery,
    kind: 'write',
    ok: true,
    postRevision: readCurrentRevision(),
    preRevision,
  });
};
