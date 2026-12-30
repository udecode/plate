import {
  type Editor,
  type ElementNode,
  hasPlugin,
  insertBlocks,
  isElementNode,
  type NodeKey,
  replace,
} from '../../core';
import { canonicalJson } from '../../internal/engine-kit';
import { parseMarkdown } from '../../markdown';
import { normalizeEscapedAIEditNewlines } from './aiEditNewlines.internal';
import { landAIOutput } from './aiOutputLanding.internal';
import {
  findDisallowedRemoteMediaUrls,
  findDisallowedRemoteMediaUrlsInMarkdown,
} from './aiPolicy.internal';
import {
  blockAtPath,
  type IndexPath as Path,
  normalizeRoot,
  pathIsAncestor,
  plainTextOfNode,
} from './aiTree.internal';
import {
  findTextOccurrence,
  isCodeBlockElement,
  serializeBlockMarkdown,
  serializeBlocksMarkdown,
  stripInsertedBlockMeta,
} from './editorAgentBlocks.internal';
import type { EditorAgentRuntimeContext } from './editorAgentContext.internal';
import type { EditDelivery } from './editorAgentDispatcher.internal';
import {
  type EditPrepContext,
  guardRemoteMediaUrls,
  type OuterEditPolicy,
  parseGuardedMarkdown,
  type PreparedEdit,
  type PrepStepResult,
  resolveStructuredBlockProps,
  validateBlockTargetForEdit,
  type ValidatedTarget,
} from './editorAgentEditValidate.internal';
import type { EditorToolErrorResult } from './editorAgentTypes.internal';
import {
  isSuggestEditMode,
  RESERVED_STRUCTURED_BLOCK_KEYS,
} from './editorToolSchema.internal';

const canPlaceBlocksAtTarget = (
  editor: Editor,
  blocks: readonly ElementNode[],
  target: ValidatedTarget,
  mode: 'insert_after' | 'insert_before' | 'replace',
  root?: string
): boolean => {
  const normalizedRoot = normalizeRoot(root);
  for (const b of blocks) {
    if (!editor.state.schema.nodes[b.type]) return false;
  }
  return editor.can((tx) => {
    const live = blockAtPath(tx, target.path, normalizedRoot);
    if (!live) {
      tx.refuse('missing-node');
      return;
    }
    if (mode === 'replace') {
      replace(tx, live.at, live.end + 1, live.root, blocks, 'precise');
    } else {
      insertBlocks(
        tx,
        blocks,
        live.key,
        mode === 'insert_before' ? 'before' : 'after'
      );
    }
  });
};

const prepareInsertEdit = (
  prep: EditPrepContext,
  target: ValidatedTarget,
  rawItem: Readonly<Record<string, unknown>>,
  mode: 'insert_after' | 'insert_before',
  blockId: string
): PrepStepResult => {
  const { ctx, preRevision } = prep;

  if (rawItem.block !== undefined) {
    const rawBlock = rawItem.block as Readonly<{
      input: unknown;
      type: string;
    }>;
    const resolved = resolveStructuredBlockProps(prep, rawBlock);
    if (!resolved.ok) return resolved;

    const isVoid = Boolean(ctx.editor.state.schema.nodes[rawBlock.type]?.void);
    const builtElement: ElementNode = {
      ...resolved.stripped,
      children: isVoid ? [] : [{ text: '' }],
      type: rawBlock.type,
    };
    const urlErr = guardRemoteMediaUrls(
      ctx,
      findDisallowedRemoteMediaUrls([builtElement], ctx.allowRemoteMediaUrl),
      preRevision
    );
    if (urlErr) return { error: urlErr, ok: false };
    if (
      !canPlaceBlocksAtTarget(
        ctx.editor,
        [builtElement],
        target,
        mode,
        ctx.pinnedRoot
      )
    ) {
      return {
        error: ctx.makeError(
          'invalid',
          `Inserted block "${rawBlock.type}" cannot be placed at block "${blockId}".`,
          preRevision
        ),
        ok: false,
      };
    }
    return {
      edit: {
        blockId: target.blockId,
        blocks: [builtElement],
        key: target.key,
        kind: mode,
        path: target.path,
      },
      ok: true,
    };
  }

  const guarded = parseGuardedMarkdown(
    prep,
    normalizeEscapedAIEditNewlines(rawItem.markdown as string),
    'MarkdownPlugin is required for Markdown block edits.',
    'Failed to parse inserted Markdown.',
    'Inserted Markdown produced no block elements.'
  );
  if (!guarded.ok) return guarded;
  const landed = landAIOutput(ctx.editor, ctx.editor, guarded.elements, {
    block: target.node,
    kind: 'kept',
  }).map(stripInsertedBlockMeta);

  if (
    !canPlaceBlocksAtTarget(ctx.editor, landed, target, mode, ctx.pinnedRoot)
  ) {
    return {
      error: ctx.makeError(
        'invalid',
        `Inserted blocks cannot be placed at block "${blockId}".`,
        preRevision
      ),
      ok: false,
    };
  }
  return {
    edit: {
      blockId: target.blockId,
      blocks: landed,
      key: target.key,
      kind: mode,
      path: target.path,
    },
    ok: true,
  };
};

const prepareCellEdit = (
  prep: EditPrepContext,
  target: ValidatedTarget,
  rawItem: Readonly<Record<string, unknown>>,
  blockId: string
): PrepStepResult => {
  const { ctx, preRevision } = prep;
  if (typeof rawItem.markdown !== 'string') {
    return {
      error: ctx.makeError(
        'invalid',
        `Table cell "${blockId}" requires string markdown.`,
        preRevision
      ),
      ok: false,
    };
  }
  const cellBlocks = target.proposed.children.filter(
    (item): item is ElementNode => isElementNode(item)
  );
  const sourceCheck = serializeBlocksMarkdown(
    ctx.editor,
    cellBlocks,
    ctx.lensOption,
    ctx.pinnedRoot
  );
  if (sourceCheck.omittedTextMark) {
    return {
      error: ctx.makeError(
        'invalid',
        `Block "${blockId}" contains text mark "${sourceCheck.omittedTextMark}" that Markdown cannot preserve.`,
        preRevision
      ),
      ok: false,
    };
  }
  const guarded = parseGuardedMarkdown(
    prep,
    normalizeEscapedAIEditNewlines(rawItem.markdown),
    'MarkdownPlugin is required to edit table cells.',
    'Failed to parse cell Markdown.'
  );
  if (!guarded.ok) return guarded;
  const firstExisting = target.node.children.find((item): item is ElementNode =>
    isElementNode(item)
  );
  return {
    edit: {
      blockId: target.blockId,
      children: landAIOutput(ctx.editor, ctx.editor, guarded.elements, {
        block: firstExisting,
        kind: 'replaced',
      }),
      key: target.key,
      kind: 'cell',
      path: target.path,
    },
    ok: true,
  };
};

const prepareStructuredBlockEdit = (
  prep: EditPrepContext,
  target: ValidatedTarget,
  rawBlock: Readonly<{ input: unknown; type: string }>,
  blockId: string
): PrepStepResult => {
  const { ctx, preRevision, rawItemCount } = prep;
  const resolved = resolveStructuredBlockProps(prep, rawBlock, target.proposed);
  if (!resolved.ok) return resolved;

  const { isSameTypePatch, stripped } = resolved;
  if (isSameTypePatch) {
    const currentRecord = target.node as Readonly<Record<string, unknown>>;
    const setProps: Record<string, unknown> = {};
    const unsetKeys: string[] = [];

    for (const [key, value] of Object.entries(stripped)) {
      if (
        !Object.hasOwn(currentRecord, key) ||
        canonicalJson(currentRecord[key]) !== canonicalJson(value)
      ) {
        setProps[key] = value;
      }
    }
    for (const key of Object.keys(currentRecord)) {
      if (
        !RESERVED_STRUCTURED_BLOCK_KEYS.has(key) &&
        !Object.hasOwn(stripped, key)
      ) {
        unsetKeys.push(key);
      }
    }
    const urlErr = guardRemoteMediaUrls(
      ctx,
      findDisallowedRemoteMediaUrls(
        [
          {
            ...stripped,
            children: target.node.children,
            type: target.node.type,
          },
        ],
        ctx.allowRemoteMediaUrl
      ),
      preRevision
    );
    if (urlErr) return { error: urlErr, ok: false };
    if (Object.keys(setProps).length === 0 && unsetKeys.length === 0) {
      return rawItemCount === 1
        ? {
            error: ctx.makeError(
              'unchanged',
              'Edit produced no changes.',
              preRevision
            ),
            ok: false,
          }
        : { edit: null, ok: true };
    }
    return {
      edit: {
        blockId: target.blockId,
        key: target.key,
        kind: 'patch_block',
        path: target.path,
        setProps,
        unsetKeys,
      },
      ok: true,
    };
  }

  const isVoid = Boolean(ctx.editor.state.schema.nodes[rawBlock.type]?.void);
  const builtElement: ElementNode = {
    ...stripped,
    children: isVoid ? [] : [{ text: '' }],
    type: rawBlock.type,
  };
  const urlErr = guardRemoteMediaUrls(
    ctx,
    findDisallowedRemoteMediaUrls([builtElement], ctx.allowRemoteMediaUrl),
    preRevision
  );
  if (urlErr) return { error: urlErr, ok: false };
  if (
    !canPlaceBlocksAtTarget(
      ctx.editor,
      [builtElement],
      target,
      'replace',
      ctx.pinnedRoot
    )
  ) {
    return {
      error: ctx.makeError(
        'invalid',
        `Replacement block "${rawBlock.type}" cannot be placed at block "${blockId}".`,
        preRevision
      ),
      ok: false,
    };
  }
  return {
    edit: {
      block: builtElement,
      blockId: target.blockId,
      key: target.key,
      kind: 'replace_block',
      path: target.path,
    },
    ok: true,
  };
};

const prepareRangeReplaceEdit = (
  prep: EditPrepContext,
  target: ValidatedTarget,
  rawItem: Readonly<Record<string, unknown>>,
  codeBlock: boolean
): PrepStepResult => {
  const { ctx, preRevision, rawItemCount } = prep;
  const oldText = rawItem.oldText as string;
  const newText = codeBlock
    ? (rawItem.newText as string)
    : normalizeEscapedAIEditNewlines(rawItem.newText as string);
  const occurrence = rawItem.occurrence as number | undefined;

  if (oldText === newText) {
    return rawItemCount === 1
      ? {
          error: ctx.makeError(
            'unchanged',
            'Edit produced no changes.',
            preRevision
          ),
          ok: false,
        }
      : { edit: null, ok: true };
  }

  const rawUrlErr = guardRemoteMediaUrls(
    ctx,
    findDisallowedRemoteMediaUrlsInMarkdown(newText, ctx.allowRemoteMediaUrl),
    preRevision
  );
  if (rawUrlErr) return { error: rawUrlErr, ok: false };

  const fullText = plainTextOfNode(target.proposed);
  const matched = findTextOccurrence(fullText, oldText, occurrence);
  if (!matched.ok) {
    return {
      error: ctx.makeError('invalid', matched.reason, preRevision),
      ok: false,
    };
  }

  if (
    !codeBlock &&
    newText.includes('\n') &&
    hasPlugin(ctx.editor, 'markdown')
  ) {
    const sourceSerialization = serializeBlockMarkdown(
      ctx.editor,
      target.proposed,
      ctx.lensOption,
      ctx.pinnedRoot
    );
    if (!sourceSerialization.omittedTextMark) {
      const mdMatch = findTextOccurrence(
        sourceSerialization.markdown,
        oldText,
        occurrence
      );
      const replacedMarkdown = mdMatch.ok
        ? `${sourceSerialization.markdown.slice(0, mdMatch.start)}${newText}${sourceSerialization.markdown.slice(mdMatch.end)}`
        : `${fullText.slice(0, matched.start)}${newText}${fullText.slice(matched.end)}`;
      const parsed = parseMarkdown(replacedMarkdown, ctx.editor, {
        lossPolicy: 'allow',
        mode: 'slice',
      });
      if (parsed.ok) {
        const nodeErr = guardRemoteMediaUrls(
          ctx,
          findDisallowedRemoteMediaUrls(
            parsed.slice.content,
            ctx.allowRemoteMediaUrl
          ),
          preRevision
        );
        if (nodeErr) return { error: nodeErr, ok: false };
        const answerElements = parsed.slice.content.filter(
          (item): item is ElementNode => isElementNode(item)
        );
        if (answerElements.length > 0) {
          const firstElement = answerElements[0];
          if (
            answerElements.length > 1 &&
            firstElement &&
            firstElement.type === target.proposed.type &&
            plainTextOfNode(firstElement) === fullText
          ) {
            const trailing = landAIOutput(
              ctx.editor,
              ctx.editor,
              answerElements.slice(1),
              { block: target.node, kind: 'kept' }
            ).map(stripInsertedBlockMeta);
            if (
              trailing.length > 0 &&
              canPlaceBlocksAtTarget(
                ctx.editor,
                trailing,
                target,
                'insert_after',
                ctx.pinnedRoot
              )
            ) {
              return {
                edit: {
                  blockId: target.blockId,
                  blocks: trailing,
                  key: target.key,
                  kind: 'insert_after',
                  path: target.path,
                },
                ok: true,
              };
            }
          }
          const reparsed = parseMarkdown(
            sourceSerialization.markdown,
            ctx.editor,
            { lossPolicy: 'allow', mode: 'slice' }
          );
          return {
            edit: {
              answerElements,
              blockId: target.blockId,
              codeBlock: false,
              key: target.key,
              kind: 'replace',
              path: target.path,
              proposed: target.proposed,
              roundTrip:
                reparsed.ok &&
                reparsed.slice.content.every((n) => isElementNode(n))
                  ? reparsed.slice.content
                  : null,
            },
            ok: true,
          };
        }
      }
    }
  }

  return {
    edit: {
      blockId: target.blockId,
      codeBlock,
      fullText,
      key: target.key,
      kind: 'range',
      matchedEnd: matched.end,
      matchedStart: matched.start,
      newText,
      oldText,
      path: target.path,
      proposed: target.proposed,
    },
    ok: true,
  };
};

const prepareMarkdownReplaceEdit = (
  prep: EditPrepContext,
  target: ValidatedTarget,
  rawItem: Readonly<Record<string, unknown>>,
  blockId: string,
  codeBlock: boolean
): PrepStepResult => {
  const { ctx, preRevision } = prep;
  const sourceSerialization = serializeBlockMarkdown(
    ctx.editor,
    target.proposed,
    ctx.lensOption,
    ctx.pinnedRoot
  );
  if (sourceSerialization.omittedTextMark) {
    return {
      error: ctx.makeError(
        'invalid',
        `Block "${blockId}" contains text mark "${sourceSerialization.omittedTextMark}" that Markdown cannot preserve.`,
        preRevision
      ),
      ok: false,
    };
  }
  const guarded = parseGuardedMarkdown(
    prep,
    normalizeEscapedAIEditNewlines(rawItem.markdown as string),
    'MarkdownPlugin is required for Markdown block edits.',
    'Failed to parse replacement Markdown.',
    'Replacement Markdown produced no block elements.'
  );
  if (!guarded.ok) return guarded;

  const reparsed = parseMarkdown(sourceSerialization.markdown, ctx.editor, {
    lossPolicy: 'allow',
    mode: 'slice',
  });
  return {
    edit: {
      answerElements: guarded.elements,
      blockId: target.blockId,
      codeBlock,
      key: target.key,
      kind: 'replace',
      path: target.path,
      proposed: target.proposed,
      roundTrip:
        reparsed.ok && reparsed.slice.content.every((n) => isElementNode(n))
          ? reparsed.slice.content
          : null,
    },
    ok: true,
  };
};

export const prepareEdits = (
  ctx: EditorAgentRuntimeContext,
  input: Readonly<Record<string, unknown>>,
  preRevision: string,
  effectiveDelivery: EditDelivery,
  outerPolicy?: OuterEditPolicy
):
  | EditorToolErrorResult
  | Readonly<{
      ok: true;
      preparedEdits: readonly PreparedEdit[];
      proposeOptions:
        | Readonly<{ data: Readonly<{ reason: string }> }>
        | undefined;
    }> => {
  if (effectiveDelivery === 'suggest' && !hasPlugin(ctx.editor, 'authored')) {
    return ctx.makeError(
      'denied',
      'AuthoredPlugin is required to suggest edits.',
      preRevision
    );
  }
  if (ctx.editor.readOnly) {
    return ctx.makeError('locked', 'Editor is read-only.', preRevision);
  }

  const reason =
    typeof input.reason === 'string' && input.reason.trim().length > 0
      ? input.reason
      : undefined;
  const proposeOptions = reason ? { data: { reason } } : undefined;
  const rawItems: ReadonlyArray<Readonly<Record<string, unknown>>> =
    Array.isArray(input.edits)
      ? (input.edits as ReadonlyArray<Readonly<Record<string, unknown>>>)
      : [input];

  const prep: EditPrepContext = {
    ctx,
    preRevision,
    rawItemCount: rawItems.length,
  };
  const preparedEdits: PreparedEdit[] = [];
  const seenAnchorKeys = new Set<NodeKey>();
  const seenDestructiveKeys = new Set<NodeKey>();
  const targetPaths: Array<Readonly<{ blockId: string; path: Path }>> = [];

  for (const rawItem of rawItems) {
    const blockId = rawItem.blockId as string;
    const expectedRevision = rawItem.expectedRevision as string;
    const mode = isSuggestEditMode(rawItem.mode) ? rawItem.mode : 'replace';
    const isInsert = mode === 'insert_before' || mode === 'insert_after';

    const target = validateBlockTargetForEdit(
      ctx,
      blockId,
      expectedRevision,
      mode,
      preRevision,
      effectiveDelivery,
      outerPolicy
    );
    if (!target.ok) return target.error;

    if (!isInsert && seenDestructiveKeys.has(target.key)) {
      return ctx.makeError(
        'invalid',
        `Duplicate target block "${blockId}" in edits.`,
        preRevision
      );
    }
    if (!seenAnchorKeys.has(target.key)) {
      for (const existing of targetPaths) {
        if (
          pathIsAncestor(existing.path, target.path) ||
          pathIsAncestor(target.path, existing.path)
        ) {
          return ctx.makeError(
            'invalid',
            `Overlapping ancestor/descendant targets "${existing.blockId}" and "${blockId}" in edits.`,
            preRevision
          );
        }
      }
      seenAnchorKeys.add(target.key);
      targetPaths.push({ blockId: target.blockId, path: target.path });
    }
    if (!isInsert) seenDestructiveKeys.add(target.key);

    if (mode === 'delete') {
      preparedEdits.push({
        blockId: target.blockId,
        key: target.key,
        kind: 'delete',
        path: target.path,
      });
      continue;
    }

    let step: PrepStepResult;
    if (isInsert) {
      step = prepareInsertEdit(prep, target, rawItem, mode, blockId);
    } else if (target.isCell) {
      step = prepareCellEdit(prep, target, rawItem, blockId);
    } else if (rawItem.block !== undefined) {
      step = prepareStructuredBlockEdit(
        prep,
        target,
        rawItem.block as Readonly<{ input: unknown; type: string }>,
        blockId
      );
    } else {
      const codeBlock = isCodeBlockElement(ctx.editor, target.node);
      step =
        typeof rawItem.oldText === 'string' &&
        typeof rawItem.newText === 'string'
          ? prepareRangeReplaceEdit(prep, target, rawItem, codeBlock)
          : prepareMarkdownReplaceEdit(
              prep,
              target,
              rawItem,
              blockId,
              codeBlock
            );
    }

    if (!step.ok) return step.error;
    if (step.edit) preparedEdits.push(step.edit);
  }

  if (preparedEdits.length === 0) {
    return ctx.makeError('unchanged', 'Edit produced no changes.', preRevision);
  }

  return { ok: true, preparedEdits, proposeOptions };
};
