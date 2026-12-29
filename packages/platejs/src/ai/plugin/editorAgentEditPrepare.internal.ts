import {
  type Editor,
  EditorMarkdownApiPort,
  type ElementNode,
  hasPlugin,
  type NodeKey,
  type Path,
  isElementList,
  isElementNode,
  nodeText,
  pathIsAncestor,
  pathNext,
  schemaCanPlace,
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

const prepareInsertEdit = (
  prep: EditPrepContext,
  target: ValidatedTarget,
  rawItem: Readonly<Record<string, unknown>>,
  mode: 'insert_after' | 'insert_before',
  blockId: string
): PrepStepResult => {
  const { ctx, preRevision, targetView } = prep;
  const insertPath =
    mode === 'insert_before' ? target.path : pathNext(target.path);

  if (rawItem.block !== undefined) {
    const rawBlock = rawItem.block as Readonly<{
      input: unknown;
      type: string;
    }>;
    const resolved = resolveStructuredBlockProps(prep, rawBlock);
    if (!resolved.ok) return resolved;

    const builtElement: ElementNode = {
      ...resolved.stripped,
      children: [{ text: '' }],
      type: rawBlock.type,
    };
    const urlErr = guardRemoteMediaUrls(
      ctx,
      findDisallowedRemoteMediaUrls([builtElement], ctx.allowRemoteMediaUrl),
      preRevision
    );
    if (urlErr) return { error: urlErr, ok: false };
    if (
      !schemaCanPlace(ctx.editor, [builtElement], {
        at: insertPath,
        ...(ctx.pinnedRoot ? { root: ctx.pinnedRoot } : {}),
      })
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
  const landed = landAIOutput(ctx.editor, targetView, guarded.elements, {
    block: target.node,
    kind: 'kept',
  }).map(stripInsertedBlockMeta);

  if (
    !schemaCanPlace(ctx.editor, landed, {
      at: insertPath,
      ...(ctx.pinnedRoot ? { root: ctx.pinnedRoot } : {}),
    })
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
  const { ctx, preRevision, targetView } = prep;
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
  const sourceCheck = serializeBlocksMarkdown(ctx.editor, cellBlocks);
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
      children: landAIOutput(ctx.editor, targetView, guarded.elements, {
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

  const builtElement: ElementNode = {
    ...stripped,
    children: [{ text: '' }],
    type: rawBlock.type,
  };
  const urlErr = guardRemoteMediaUrls(
    ctx,
    findDisallowedRemoteMediaUrls([builtElement], ctx.allowRemoteMediaUrl),
    preRevision
  );
  if (urlErr) return { error: urlErr, ok: false };
  if (
    !schemaCanPlace(ctx.editor, [builtElement], {
      at: target.path,
      replace: true,
      ...(ctx.pinnedRoot ? { root: ctx.pinnedRoot } : {}),
    })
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
  const { ctx, preRevision, rawItemCount, targetView } = prep;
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

  const fullText = nodeText(target.proposed);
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
    Boolean(
      ctx.editor.getPort(EditorMarkdownApiPort) ||
      hasPlugin(ctx.editor, 'markdown')
    )
  ) {
    const sourceSerialization = serializeBlockMarkdown(
      ctx.editor,
      target.proposed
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
            nodeText(firstElement) === fullText
          ) {
            const trailing = landAIOutput(
              ctx.editor,
              targetView,
              answerElements.slice(1),
              { block: target.node, kind: 'kept' }
            ).map(stripInsertedBlockMeta);
            if (
              trailing.length > 0 &&
              schemaCanPlace(ctx.editor, trailing, {
                at: pathNext(target.path),
                ...(ctx.pinnedRoot ? { root: ctx.pinnedRoot } : {}),
              })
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
                reparsed.ok && isElementList(reparsed.slice.content)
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
    target.proposed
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
        reparsed.ok && isElementList(reparsed.slice.content)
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
      targetView: Editor;
    }> => {
  const targetView =
    effectiveDelivery === 'suggest'
      ? ctx.getProposeView()
      : ctx.getDirectEditView();

  if (!targetView) {
    return ctx.makeError(
      'denied',
      'AuthoredPlugin is required to suggest edits.',
      preRevision
    );
  }
  if (ctx.editor.state.readOnly) {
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
    targetView,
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

  return { ok: true, preparedEdits, proposeOptions, targetView };
};
