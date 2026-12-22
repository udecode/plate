import { type AuthoredChange, AuthoredPlugin } from '../../authored';
import {
  AuthoredPolicyPort,
  cloneValue,
  type Descendant,
  type DocumentValue as EditorDocumentValue,
  type Editor,
  type ElementNode,
  ElementApi,
  NodeApi,
  type NodeKey,
  type Path,
  PathApi,
  sameValue,
  type Transaction as EditorUpdateTransaction,
} from '../../core';
import { getBranchSourceMeta } from '../../core/commit-pipeline';
import { ContentSlice } from '../../core/tree-api';
import { EditorLensError } from '../../lens';
import { MarkdownPlugin } from '../../markdown';
import {
  createCoreBranch,
  type EditorBranch,
  EditorRefusalError,
  evaluateMutationBudget,
  getBranchBaseDoc,
  isEditorBranch,
  isLensPathPrunedContainer,
  isRefusalLikeError,
} from './aiDraftRuntime.internal';
import { normalizeEscapedAIEditNewlines } from './aiEditNewlines.internal';
import {
  applyMinimalTextBlockEdits,
  extractCopiedBlockProps,
  landAIOutput,
  suggestionBlocks,
  textEdits,
} from './aiOutputLanding.internal';
import {
  findDisallowedRemoteMediaUrls,
  findDisallowedRemoteMediaUrlsInMarkdown,
  findDisallowedRemoteMediaUrlsInStructuredBlock,
} from './aiPolicy.internal';
import { type BranchDiffOp, diffBlockSegment } from './branch-diff';
import {
  AI_EDIT_TARGET_MISSING_REFUSAL,
  DEFAULT_LIST_LIMIT,
  findBlockById,
  findTextOccurrence,
  getBlockRevision,
  getProposedBlock,
  isChangeVisible,
  isCodeBlockElement,
  isCodeLineElement,
  isLockRefusalRecord,
  isTableCellElement,
  isTableRowElement,
  listAuthoredChangesAtPath,
  resolveBlockId,
  resolveOffsetToLeafPoint,
  serializeBlockMarkdown,
  serializeBlocksMarkdown,
  stripInsertedBlockMeta,
  stripReservedBlockProps,
  summarizeAuthoredChange,
} from './editorAgentBlocks.internal';
import {
  createEditorAgentContext,
  type EditorAgentRuntimeContext,
} from './editorAgentContext.internal';
import {
  canonicalJson,
  type EditDelivery,
} from './editorAgentDispatcher.internal';
import type {
  EditorBlockToolWriteContext,
  EditorCommitBranchOptions,
  EditorSuggestionsListResult,
  EditorToolErrorCode,
  EditorToolErrorResult,
  EditorWriteReceipt,
} from './editorAgentTypes.internal';
import {
  isPlainRecord,
  isSuggestEditMode,
  parseCursorIndex,
  RESERVED_STRUCTURED_BLOCK_KEYS,
  type SuggestEditMode,
} from './editorToolSchema.internal';
import {
  isAIParentPathNonWritable,
  isAIPathNonWritable,
} from './lockedContext.internal';

type Value = readonly ElementNode[];

type ValidatedTarget = Readonly<{
  blockId: string;
  isCell: boolean;
  key: NodeKey;
  node: ElementNode;
  ok: true;
  path: Path;
  proposed: ElementNode;
}>;

type PreparedEdit =
  | Readonly<{
      blockId: string;
      children: Value;
      key: NodeKey;
      kind: 'cell';
      path: Path;
    }>
  | Readonly<{
      blockId: string;
      key: NodeKey;
      kind: 'delete';
      path: Path;
    }>
  | Readonly<{
      blockId: string;
      blocks: readonly ElementNode[];
      key: NodeKey;
      kind: 'insert_after' | 'insert_before';
      path: Path;
    }>
  | Readonly<{
      blockId: string;
      codeBlock: boolean;
      fullText: string;
      key: NodeKey;
      kind: 'range';
      matchedEnd: number;
      matchedStart: number;
      newText: string;
      oldText: string;
      path: Path;
      proposed: ElementNode;
    }>
  | Readonly<{
      blockId: string;
      key: NodeKey;
      kind: 'patch_block';
      path: Path;
      setProps: Readonly<Record<string, unknown>>;
      unsetKeys: readonly string[];
    }>
  | Readonly<{
      block: ElementNode;
      blockId: string;
      key: NodeKey;
      kind: 'replace_block';
      path: Path;
    }>
  | Readonly<{
      answerElements: readonly ElementNode[];
      blockId: string;
      codeBlock: boolean;
      key: NodeKey;
      kind: 'replace';
      path: Path;
      proposed: ElementNode;
      roundTrip: readonly ElementNode[] | null;
    }>;

type EditPrepContext = Readonly<{
  ctx: EditorAgentRuntimeContext;
  preRevision: string;
  rawItemCount: number;
  targetView: Editor;
}>;

type PrepStepResult =
  | Readonly<{ edit: PreparedEdit | null; ok: true }>
  | Readonly<{ error: EditorToolErrorResult; ok: false }>;

const guardRemoteMediaUrls = (
  ctx: EditorAgentRuntimeContext,
  disallowed: readonly string[],
  preRevision: string
): EditorToolErrorResult | null =>
  disallowed.length > 0
    ? ctx.makeError(
        'denied',
        `Remote media URL is not allowed: ${disallowed[0]}.`,
        preRevision
      )
    : null;

type OuterEditPolicy = Readonly<{
  delivery: EditDelivery;
  editor: Editor;
  pinnedRoot: EditorAgentRuntimeContext['pinnedRoot'];
}>;

const validateBlockTargetForEdit = (
  ctx: EditorAgentRuntimeContext,
  blockId: string,
  expectedRevision: string,
  mode: SuggestEditMode,
  preRevision: string,
  effectiveDelivery: EditDelivery,
  outerPolicy?: OuterEditPolicy
): ValidatedTarget | Readonly<{ error: EditorToolErrorResult; ok: false }> => {
  const {
    authorId,
    editor,
    isRootHidden,
    makeError,
    pinnedRoot,
    readBlockRevision,
  } = ctx;

  if (isRootHidden) {
    return {
      error: makeError(
        'not_found',
        `Block "${blockId}" was not found.`,
        preRevision
      ),
      ok: false,
    };
  }

  const entry = findBlockById(editor, blockId);
  if (!entry) {
    return {
      error: makeError(
        'not_found',
        `Block "${blockId}" was not found.`,
        preRevision
      ),
      ok: false,
    };
  }

  const [node, path] = entry;
  const isCell = isTableCellElement(editor, node);
  if (
    isTableRowElement(editor, node) ||
    isCodeLineElement(editor, node, path) ||
    (mode !== 'replace' && isCell)
  ) {
    return {
      error: makeError(
        'invalid',
        `Mode "${mode}" is not supported on block "${blockId}" (${node.type}).`,
        preRevision
      ),
      ok: false,
    };
  }

  const policyHost = outerPolicy?.editor ?? editor;
  const policyPath = outerPolicy
    ? (findBlockById(outerPolicy.editor, blockId)?.[1] ?? path)
    : path;
  const policyRoot = outerPolicy ? outerPolicy.pinnedRoot : pinnedRoot;
  const policyDelivery = outerPolicy?.delivery ?? effectiveDelivery;

  const isInsert = mode === 'insert_before' || mode === 'insert_after';
  if (isInsert) {
    if (isAIParentPathNonWritable(editor, path)) {
      return {
        error: makeError(
          'locked',
          `Parent container of block "${blockId}" is locked.`,
          preRevision
        ),
        ok: false,
      };
    }
  } else {
    if (isLensPathPrunedContainer(policyHost, policyPath, policyRoot)) {
      return {
        error: makeError(
          'denied',
          `Block "${blockId}" contains hidden content and cannot be edited.`,
          preRevision
        ),
        ok: false,
      };
    }
    if (isAIPathNonWritable(editor, path)) {
      return {
        error: makeError(
          'locked',
          `Block "${blockId}" is locked and cannot be edited.`,
          preRevision
        ),
        ok: false,
      };
    }
  }

  if (readBlockRevision(node, blockId) !== expectedRevision) {
    return {
      error: makeError(
        'stale',
        `Block "${blockId}" changed since it was read.`,
        preRevision
      ),
      ok: false,
    };
  }

  const shouldCheckPending =
    !isInsert &&
    !(policyDelivery === 'direct' && isEditorBranch(policyHost)) &&
    policyHost.plugin(AuthoredPlugin).installed;

  if (shouldCheckPending) {
    const pendingAtPath = listAuthoredChangesAtPath(
      policyHost,
      policyPath,
      ctx.pinnedRoot
    );
    const foreignPending = pendingAtPath.find(
      (pending) => pending.authorId !== authorId
    );
    if (foreignPending) {
      return {
        error: makeError(
          'conflict',
          `Block "${blockId}" has a pending suggestion from another author (${foreignPending.authorId}).`,
          preRevision
        ),
        ok: false,
      };
    }
    const [ownPending] = pendingAtPath;
    if (ownPending) {
      return {
        error: makeError(
          'conflict',
          `Block "${blockId}" already has your pending suggestion (${ownPending.id}); withdraw it first before suggesting another edit.`,
          preRevision
        ),
        ok: false,
      };
    }
  }

  const proposed = getProposedBlock(editor, node, path, pinnedRoot);
  if (!proposed) {
    return {
      error: makeError(
        'not_found',
        `Block "${blockId}" was not found.`,
        preRevision
      ),
      ok: false,
    };
  }

  const key = editor.key(node);
  if (!key) {
    return {
      error: makeError(
        'not_found',
        `Block "${blockId}" is no longer mounted.`,
        preRevision
      ),
      ok: false,
    };
  }

  return {
    blockId: resolveBlockId(editor, node),
    isCell,
    key,
    node,
    ok: true,
    path,
    proposed,
  };
};

const parseGuardedMarkdown = (
  prep: EditPrepContext,
  markdown: string,
  missingPluginMessage: string,
  parseFailMessage: string,
  emptyMessage?: string
):
  | Readonly<{ elements: readonly ElementNode[]; ok: true }>
  | Readonly<{ error: EditorToolErrorResult; ok: false }> => {
  const { ctx, preRevision } = prep;
  const markdownPlugin = ctx.editor.plugin(MarkdownPlugin);
  if (!markdownPlugin.installed) {
    return {
      error: ctx.makeError('denied', missingPluginMessage, preRevision),
      ok: false,
    };
  }
  const rawErr = guardRemoteMediaUrls(
    ctx,
    findDisallowedRemoteMediaUrlsInMarkdown(markdown, ctx.allowRemoteMediaUrl),
    preRevision
  );
  if (rawErr) return { error: rawErr, ok: false };

  const parsed = markdownPlugin.api.parseSlice(markdown, {
    lossPolicy: 'allow',
  });
  if (!parsed.ok) {
    return {
      error: ctx.makeError(
        'invalid',
        parsed.diagnostics[0]?.message ?? parseFailMessage,
        preRevision
      ),
      ok: false,
    };
  }
  const nodeErr = guardRemoteMediaUrls(
    ctx,
    findDisallowedRemoteMediaUrls(
      parsed.slice.content,
      ctx.allowRemoteMediaUrl
    ),
    preRevision
  );
  if (nodeErr) return { error: nodeErr, ok: false };

  const elements = parsed.slice.content.filter((item): item is ElementNode =>
    ElementApi.isElement(item)
  );
  if (emptyMessage && elements.length === 0) {
    return {
      error: ctx.makeError('invalid', emptyMessage, preRevision),
      ok: false,
    };
  }

  return { elements, ok: true };
};

const resolveStructuredBlockProps = (
  prep: EditPrepContext,
  rawBlock: Readonly<{ input: unknown; type: string }>,
  patchTarget?: ElementNode
):
  | Readonly<{
      isSameTypePatch: boolean;
      ok: true;
      stripped: Record<string, unknown>;
    }>
  | Readonly<{ error: EditorToolErrorResult; ok: false }> => {
  const { ctx, preRevision } = prep;
  const adapter = ctx.blockAdapters?.[rawBlock.type];
  if (!adapter) {
    return {
      error: ctx.makeError(
        'invalid',
        `Block type "${rawBlock.type}" is not registered.`,
        preRevision
      ),
      ok: false,
    };
  }

  const remoteMediaGuard = { deniedUrl: null as string | null };
  const writeCtx: EditorBlockToolWriteContext = Object.freeze({
    allowRemoteMediaUrl: (url) => {
      const allowed = Boolean(ctx.allowRemoteMediaUrl?.(url));
      if (!allowed && remoteMediaGuard.deniedUrl === null) {
        remoteMediaGuard.deniedUrl = url;
      }
      return allowed;
    },
    read: ctx.editor.read,
  });
  const patchHandler =
    patchTarget && patchTarget.type === rawBlock.type
      ? adapter.patch
      : undefined;
  const isSameTypePatch = patchHandler !== undefined;
  let nextProps: Readonly<Record<string, unknown>> | null = null;

  try {
    nextProps =
      patchHandler && patchTarget
        ? patchHandler(patchTarget, rawBlock.input, writeCtx)
        : adapter.build(rawBlock.input, writeCtx);
  } catch {
    nextProps = null;
  }

  if (!nextProps || !isPlainRecord(nextProps)) {
    if (remoteMediaGuard.deniedUrl !== null) {
      return {
        error: ctx.makeError(
          'denied',
          `Remote media URL is not allowed: ${remoteMediaGuard.deniedUrl}.`,
          preRevision
        ),
        ok: false,
      };
    }
    return {
      error: ctx.makeError(
        'invalid',
        `Block "${rawBlock.type}" ${isSameTypePatch ? 'patch' : 'build'} rejected the provided input.`,
        preRevision
      ),
      ok: false,
    };
  }

  const stripped = stripReservedBlockProps(nextProps);
  const structuredErr = guardRemoteMediaUrls(
    ctx,
    findDisallowedRemoteMediaUrlsInStructuredBlock(
      stripped,
      ctx.allowRemoteMediaUrl
    ),
    preRevision
  );
  if (structuredErr) return { error: structuredErr, ok: false };

  return { isSameTypePatch, ok: true, stripped };
};

const prepareInsertEdit = (
  prep: EditPrepContext,
  target: ValidatedTarget,
  rawItem: Readonly<Record<string, unknown>>,
  mode: 'insert_after' | 'insert_before',
  blockId: string
): PrepStepResult => {
  const { ctx, preRevision, targetView } = prep;
  const insertPath =
    mode === 'insert_before' ? target.path : PathApi.next(target.path);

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
      !ctx.editor.read.schema.canPlace([builtElement], {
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
  const landed = landAIOutput(ctx.editor, targetView.read, guarded.elements, {
    block: target.node,
    kind: 'kept',
  }).map(stripInsertedBlockMeta);

  if (
    !ctx.editor.read.schema.canPlace(landed, {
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
    (item): item is ElementNode => ElementApi.isElement(item)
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
    ElementApi.isElement(item)
  );
  return {
    edit: {
      blockId: target.blockId,
      children: landAIOutput(ctx.editor, targetView.read, guarded.elements, {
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
    !ctx.editor.read.schema.canPlace([builtElement], {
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

  const fullText = NodeApi.string(target.proposed);
  const matched = findTextOccurrence(fullText, oldText, occurrence);
  if (!matched.ok) {
    return {
      error: ctx.makeError('invalid', matched.reason, preRevision),
      ok: false,
    };
  }

  const markdownPlugin = ctx.editor.plugin(MarkdownPlugin);
  if (!codeBlock && newText.includes('\n') && markdownPlugin.installed) {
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
      const parsed = markdownPlugin.api.parseSlice(replacedMarkdown, {
        lossPolicy: 'allow',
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
          (item): item is ElementNode => ElementApi.isElement(item)
        );
        if (answerElements.length > 0) {
          const firstElement = answerElements[0];
          if (
            answerElements.length > 1 &&
            firstElement &&
            firstElement.type === target.proposed.type &&
            NodeApi.string(firstElement) === fullText
          ) {
            const trailing = landAIOutput(
              ctx.editor,
              targetView.read,
              answerElements.slice(1),
              { block: target.node, kind: 'kept' }
            ).map(stripInsertedBlockMeta);
            if (
              trailing.length > 0 &&
              ctx.editor.read.schema.canPlace(trailing, {
                at: PathApi.next(target.path),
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
          const reparsed = markdownPlugin.api.parseSlice(
            sourceSerialization.markdown,
            { lossPolicy: 'allow' }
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
                reparsed.ok && ElementApi.isElementList(reparsed.slice.content)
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

  const reparsed = ctx.editor
    .plugin(MarkdownPlugin)
    .api.parseSlice(sourceSerialization.markdown, { lossPolicy: 'allow' });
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
        reparsed.ok && ElementApi.isElementList(reparsed.slice.content)
          ? reparsed.slice.content
          : null,
    },
    ok: true,
  };
};

const prepareEdits = (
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
  if (ctx.editor.read.view.isReadOnly()) {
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
          PathApi.isAncestor(existing.path, target.path) ||
          PathApi.isAncestor(target.path, existing.path)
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
  const liveEntry = tx.nodes.get(edit.key);

  if (!liveEntry || !ElementApi.isElement(liveEntry[0])) {
    throw new EditorRefusalError(
      { reason: AI_EDIT_TARGET_MISSING_REFUSAL },
      'Edit target block is no longer present.'
    );
  }

  const [currentNode, currentPath] = liveEntry;

  if (edit.kind === 'delete') {
    tx.nodes.remove({ at: currentPath });
    recordAffected(edit.blockId);
    return;
  }

  if (edit.kind === 'insert_before' || edit.kind === 'insert_after') {
    const priorAfterCount =
      edit.kind === 'insert_after'
        ? (insertedAfterCount.get(edit.key) ?? 0)
        : 0;
    const parentPath = PathApi.parent(currentPath);
    const anchorIndex = currentPath.at(-1) ?? 0;
    const startIndex =
      edit.kind === 'insert_before'
        ? anchorIndex
        : anchorIndex + 1 + priorAfterCount;
    const insertPath: Path = [...parentPath, startIndex];
    const nodesToInsert = cloneValue([...edit.blocks]).map((n) =>
      ElementApi.isElement(n) ? ensureElementId(n) : n
    );

    tx.nodes.insert(nodesToInsert, { at: insertPath });
    if (edit.kind === 'insert_after') {
      insertedAfterCount.set(edit.key, priorAfterCount + nodesToInsert.length);
    }
    for (let index = 0; index < nodesToInsert.length; index += 1) {
      const insertedEntry = tx.nodes.get([...parentPath, startIndex + index]);
      if (insertedEntry && ElementApi.isElement(insertedEntry[0])) {
        recordAffected(resolveBlockId(editor, insertedEntry[0]));
      }
    }
    return;
  }

  if (edit.kind === 'cell') {
    tx.nodes.replaceChildren(cloneValue(edit.children), { at: currentPath });
    recordAffected(edit.blockId);
    return;
  }

  if (edit.kind === 'range') {
    if (edit.codeBlock) {
      const nextCodeText = `${edit.fullText.slice(0, edit.matchedStart)}${edit.newText}${edit.fullText.slice(edit.matchedEnd)}`;
      tx.nodes.replaceChildren([{ text: nextCodeText }], { at: currentPath });
    } else if (
      (ctx.ephemeral ||
        Boolean(
          (
            editor.kit.pluginsByKey.get('sync') as
              | { readonly options?: { readonly transport?: unknown } }
              | undefined
          )?.options?.transport
        )) &&
      effectiveDelivery === 'suggest' &&
      currentNode.children.length === 1 &&
      typeof (currentNode.children[0] as { text?: unknown }).text ===
        'string' &&
      edit.matchedEnd < edit.fullText.length
    ) {
      const leafPath = [...currentPath, 0];
      const suffix = edit.fullText.slice(edit.matchedEnd);
      tx.text.delete({
        at: {
          anchor: { offset: edit.matchedStart, path: leafPath },
          focus: { offset: edit.fullText.length, path: leafPath },
        },
      });
      tx.text.insert(`${edit.newText}${suffix}`, {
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
        if (span.to > span.from) {
          tx.text.delete({ at: { anchor: startPoint, focus: endPoint } });
        }
        if (span.text) {
          tx.text.insert(span.text, { at: startPoint });
        }
      }
    }
    recordAffected(edit.blockId);
    return;
  }

  if (edit.kind === 'patch_block') {
    if (Object.keys(edit.setProps).length > 0) {
      tx.nodes.set(cloneValue(edit.setProps), { at: currentPath });
    }
    if (edit.unsetKeys.length > 0) {
      tx.nodes.unset([...edit.unsetKeys], { at: currentPath });
    }
    recordAffected(edit.blockId);
    return;
  }

  if (edit.kind === 'replace_block') {
    const nextBlock = ensureElementId(cloneValue(edit.block));
    tx.nodes.replace([nextBlock], { at: currentPath });
    const replacedEntry = tx.nodes.get(currentPath);
    const replacedId =
      replacedEntry && ElementApi.isElement(replacedEntry[0])
        ? resolveBlockId(editor, replacedEntry[0])
        : edit.blockId;
    recordAffected(replacedId);
    return;
  }

  if (edit.kind !== 'replace') return;

  const [parsedCode] = edit.answerElements;
  if (edit.codeBlock && edit.answerElements.length === 1 && parsedCode) {
    const parsedProps = extractCopiedBlockProps(parsedCode, editor.read.schema);
    const nextCodeText = NodeApi.string(parsedCode);
    const nextBlock: ElementNode = {
      ...extractCopiedBlockProps(currentNode, editor.read.schema, {
        preserveIdentity: true,
      }),
      ...parsedProps,
      children: [{ text: nextCodeText }],
      type: currentNode.type,
    };
    if (
      NodeApi.string(nextBlock) !== NodeApi.string(edit.proposed) ||
      canonicalJson(nextBlock) !== canonicalJson(edit.proposed)
    ) {
      const propUpdates: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(parsedProps)) {
        if (!sameValue((currentNode as Record<string, unknown>)[key], value)) {
          propUpdates[key] = value;
        }
      }
      if (Object.keys(propUpdates).length > 0) {
        tx.nodes.set(propUpdates, { at: currentPath });
      }
      if (nextCodeText !== NodeApi.string(edit.proposed)) {
        tx.nodes.replaceChildren([{ text: nextCodeText }], { at: currentPath });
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
    (ctx.ephemeral || editor.kit.pluginsByKey.has('sync')) &&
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
        tx.text.delete({
          at: {
            anchor: { offset: prefix, path: leafPath },
            focus: { offset: beforeText.length, path: leafPath },
          },
        });
      }
      if (prefix < afterText.length) {
        tx.text.insert(afterText.slice(prefix), {
          at: { offset: prefix, path: leafPath },
        });
      }
      minimal = true;
    } else {
      minimal = false;
    }
  } else {
    minimal = applyMinimalTextBlockEdits(
      tx,
      [edit.proposed],
      [currentPath],
      fitted
    );
  }
  if (minimal === null) {
    const anchor = tx.points.start(currentPath);
    const focus = tx.points.end(currentPath);
    const sameInlineBlock =
      fitted.length === 1 &&
      fitted[0].type === currentNode.type &&
      !editor.read.schema.isVoid(currentNode) &&
      fitted[0].children.every(
        (child) =>
          !ElementApi.isElement(child) || editor.read.schema.isInline(child)
      );
    if (anchor && focus && !editor.read.schema.isVoid(currentNode)) {
      tx.slice.replace(
        ContentSlice.fromJSON({
          content: cloneValue(fitted),
          openEnd: sameInlineBlock ? 1 : 0,
          openStart: sameInlineBlock ? 1 : 0,
        }),
        { at: { anchor, focus } }
      );
      if (sameInlineBlock) {
        const nextProps = extractCopiedBlockProps(
          fitted[0],
          editor.read.schema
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
          tx.nodes.set(propUpdates, { at: currentPath });
        }
      }
    } else {
      tx.nodes.replace(cloneValue(fitted), { at: currentPath });
    }
    const afterEntry = tx.nodes.get(currentPath);
    if (
      afterEntry &&
      ElementApi.isElement(afterEntry[0]) &&
      typeof (afterEntry[0] as Record<string, unknown>).id !== 'string' &&
      typeof (currentNode as Record<string, unknown>).id === 'string'
    ) {
      tx.nodes.set(
        { id: (currentNode as Record<string, unknown>).id },
        { at: currentPath }
      );
    }
    recordAffected(edit.blockId);
  } else if (minimal) {
    recordAffected(edit.blockId);
  }
};

const commitPreparedEdits = (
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
        return prepared.targetView.update.result((tx) => {
          const changeId =
            effectiveDelivery === 'suggest'
              ? tx.plugin(AuthoredPlugin).propose(prepared.proposeOptions)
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
    if (!ElementApi.isElement(child)) continue;
    const { id } = child as Readonly<{ id?: unknown }>;
    if (typeof id === 'string' && id.length > 0) {
      nodes.set(id, child);
      topIds.push(id);
    }
    const cellIds: string[] = [];
    for (const row of child.children) {
      if (!ElementApi.isElement(row) || !isTableRowElement(editor, row)) {
        continue;
      }
      for (const cell of row.children) {
        if (!ElementApi.isElement(cell) || !isTableCellElement(editor, cell)) {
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
      !ElementApi.isElement(bRow) ||
      !ElementApi.isElement(aRow) ||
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

  const preRevision = String(confinedEditor.read.revision());
  if (editor.read.view.isReadOnly()) {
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

  const targetRoot = confinedEditor.read.view.root();
  const beforeChildren = readDocRootChildren(
    confinedEditor.read.value(),
    targetRoot
  );
  const sourceMeta = getBranchSourceMeta(branch);
  const branchDiff =
    typeof branch.diff === 'function'
      ? (branch.diff() as {
          base: EditorDocumentValue;
          change: Record<string, number>;
          empty: boolean;
          head: EditorDocumentValue;
          parentChanged: boolean;
        })
      : (() => {
          const base =
            getBranchBaseDoc(branch) ??
            (
              sourceMeta as
                | { readonly baseValue?: EditorDocumentValue }
                | undefined
            )?.baseValue ??
            confinedEditor.read.value();
          const head = branch.read.value();
          const live = confinedEditor.read.value();
          return {
            base,
            change: {},
            empty: sameValue(base, head),
            head,
            parentChanged: !sameValue(base, live),
          };
        })();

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
      after: branch.read.value(),
      before: confinedEditor.read.value(),
      schema: confinedEditor.read.schema,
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

  const mergeResult =
    typeof branch.merge === 'function'
      ? (branch.merge({
          ...(delivery === 'suggest'
            ? {
                proposal: options.reason
                  ? { data: { reason: options.reason } }
                  : {},
              }
            : {}),
          target: mergeTarget,
        }) as {
          changeId?: string;
          document: EditorDocumentValue;
          reason?: string;
          status: 'blocked' | 'conflict' | 'merged' | 'unchanged';
        })
      : (() => {
          if (branchDiff.empty) {
            return {
              document: confinedEditor.read.value(),
              status: 'unchanged' as const,
            };
          }
          const baseChildren = readDocRootChildren(branchDiff.base, targetRoot);
          const stagedChildren = readDocRootChildren(
            branchDiff.head,
            targetRoot
          );
          const segEntries = baseChildren.map((node, rawIndex) => ({
            blockId:
              ElementApi.isElement(node) && typeof node.id === 'string'
                ? node.id
                : `#${rawIndex}`,
            projectedNode: node,
            rawIndex,
          }));
          const ops: BranchDiffOp[] = [];
          diffBlockSegment({
            allocateInsertBlockId: (node) =>
              ElementApi.isElement(node) &&
              typeof node.id === 'string' &&
              node.id.length > 0
                ? node.id
                : (ensureElementId(cloneValue(node) as ElementNode)
                    .id as string),
            onAffected: () => {},
            ops,
            segBranch: stagedChildren,
            segEntries,
            segmentInsertRawIndex: baseChildren.length,
            validateEntry: () => null,
          });
          if (ops.length === 0) {
            return {
              document: confinedEditor.read.value(),
              status: 'unchanged' as const,
            };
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
              return (
                mergeTarget.update.result as unknown as <T>(
                  meta: Record<string, unknown>,
                  fn: (tx: EditorUpdateTransaction) => T
                ) => {
                  readonly commit?: {
                    readonly after?: EditorDocumentValue;
                    readonly revision?: number | string;
                  } | null;
                  readonly refusal?: unknown;
                  readonly status: 'applied' | 'refused' | 'unchanged';
                  readonly value: T;
                }
              )(mergeMeta, (tx) => {
                const changeId =
                  delivery === 'suggest'
                    ? tx
                        .plugin(AuthoredPlugin)
                        .propose(
                          options.reason
                            ? { data: { reason: options.reason } }
                            : undefined
                        )
                    : undefined;
                const findLivePathByBlockId = (
                  blockId: string
                ): readonly [ElementNode, Path] | null => {
                  const liveChildren = readDocRootChildren(
                    tx.getValue(),
                    targetRoot
                  );
                  const search = (
                    nodes: readonly Descendant[],
                    prefix: Path
                  ): readonly [ElementNode, Path] | null => {
                    for (let i = 0; i < nodes.length; i += 1) {
                      const ch = nodes[i];
                      if (!ElementApi.isElement(ch)) continue;
                      const p = [...prefix, i];
                      if (ch.id === blockId) return [ch, p];
                      const nested = search(ch.children, p);
                      if (nested) return nested;
                    }
                    return null;
                  };
                  return search(liveChildren, []);
                };

                // Apply deletes in reverse order, replaces in-place, inserts at anchors
                const deletes = ops
                  .filter((o) => o.kind === 'delete')
                  .sort((a, b) => b.rawIndex - a.rawIndex);
                const replaces = ops.filter((o) => o.kind === 'replace');
                const inserts = ops.filter((o) => o.kind === 'insert');

                for (const op of replaces) {
                  const live = findLivePathByBlockId(op.blockId);
                  if (!live) {
                    throw new EditorRefusalError(
                      { reason: 'conflict' },
                      'Conflict'
                    );
                  }
                  const nextEl = cloneValue(op.node) as ElementNode;
                  const minimal = applyMinimalTextBlockEdits(
                    tx,
                    [live[0]],
                    [live[1]],
                    [nextEl]
                  );
                  if (minimal === null) {
                    tx.nodes.replace([nextEl], { at: live[1] });
                  }
                }
                for (const op of deletes) {
                  const live = findLivePathByBlockId(op.blockId);
                  if (!live) {
                    throw new EditorRefusalError(
                      { reason: 'conflict' },
                      'Conflict'
                    );
                  }
                  tx.nodes.remove({ at: live[1] });
                }
                for (const op of inserts) {
                  const liveCount = readDocRootChildren(
                    tx.getValue(),
                    targetRoot
                  ).length;
                  let insertAt: Path = [liveCount];
                  if (op.anchorAfterBlockId) {
                    const anchor = findLivePathByBlockId(op.anchorAfterBlockId);
                    if (anchor) insertAt = PathApi.next(anchor[1]);
                  } else if (op.anchorBeforeBlockId) {
                    const anchor = findLivePathByBlockId(
                      op.anchorBeforeBlockId
                    );
                    if (anchor) insertAt = anchor[1];
                  }
                  tx.nodes.insert(cloneValue([...op.nodes]), {
                    at: insertAt,
                  });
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
                document: confinedEditor.read.value(),
                status: 'conflict' as const,
              };
            }
            return {
              document: confinedEditor.read.value(),
              reason: ref?.reason ?? 'refused',
              status: 'blocked' as const,
            };
          }
          if (updateRes.status === 'unchanged') {
            return {
              document: confinedEditor.read.value(),
              status: 'unchanged' as const,
            };
          }
          const landedDoc =
            updateRes.commit?.after ??
            updateRes.value.landedDocument ??
            confinedEditor.read.value();
          const commitRev =
            updateRes.commit?.revision !== undefined
              ? String(updateRes.commit.revision)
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
            confinedEditor.read.children()
          ).nodes.keys()
        );
        return rawLandedChildren.filter(
          (node) =>
            !ElementApi.isElement(node) ||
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
      String(confinedEditor.read.revision()),
    preRevision,
  });
};

export const runEdit = (
  ctx: EditorAgentRuntimeContext,
  input: Readonly<Record<string, unknown>>,
  preRevision: string,
  effectiveDelivery: EditDelivery
): EditorWriteReceipt => {
  const {
    allowRemoteMediaUrl,
    authorId,
    blockAdapters,
    budget,
    confinedEditor,
    editor,
    makeError,
  } = ctx;

  // Single-execution budgeted path: apply once onto an isolated branch, evaluate
  // MutationBudget on the branch diff, and merge through commitEditorBranch.
  if (budget !== undefined && confinedEditor) {
    if (effectiveDelivery === 'suggest' && !ctx.getProposeView()) {
      return makeError(
        'denied',
        'AuthoredPlugin is required to suggest edits.',
        preRevision
      );
    }
    if (editor.read.view.isReadOnly()) {
      return makeError('locked', 'Editor is read-only.', preRevision);
    }

    const branch = createCoreBranch(confinedEditor);
    try {
      const branchCtx = createEditorAgentContext(
        branch,
        {
          access: 'edit',
          ...(allowRemoteMediaUrl ? { allowRemoteMediaUrl } : {}),
          authorId,
          ...(blockAdapters !== undefined ? { blocks: blockAdapters } : {}),
          lens: 'allow-all',
        },
        { ephemeral: true }
      );
      const prepared = prepareEdits(
        branchCtx,
        input,
        branchCtx.readCurrentRevision(),
        'direct',
        {
          delivery: effectiveDelivery,
          editor,
          pinnedRoot: ctx.pinnedRoot,
        }
      );
      if (!prepared.ok) {
        return makeError(
          prepared.code,
          prepared.reason,
          preRevision,
          prepared.policyCode
        );
      }

      const staged = commitPreparedEdits(
        branchCtx,
        prepared,
        branchCtx.readCurrentRevision(),
        'direct'
      );
      if (!staged.ok) {
        return makeError(
          staged.code,
          staged.reason,
          preRevision,
          staged.policyCode
        );
      }

      const reason =
        typeof input.reason === 'string' && input.reason.trim().length > 0
          ? input.reason
          : undefined;
      return commitEditorBranch(ctx, branch, {
        delivery: effectiveDelivery,
        ...(reason ? { reason } : {}),
      });
    } finally {
      branch.destroy();
    }
  }

  const prepared = prepareEdits(ctx, input, preRevision, effectiveDelivery);
  if (!prepared.ok) return prepared;
  return commitPreparedEdits(ctx, prepared, preRevision, effectiveDelivery);
};

export const runListSuggestions = (
  ctx: EditorAgentRuntimeContext,
  input: Readonly<Record<string, unknown>>,
  preRevision: string
): EditorSuggestionsListResult => {
  const { editor, isRootHidden, pinnedRoot, readCurrentRevision } = ctx;
  if (isRootHidden || !editor.plugin(AuthoredPlugin).installed) {
    return Object.freeze({
      code: 'ok',
      kind: 'suggestions',
      more: 0,
      nextCursor: null,
      ok: true,
      postRevision: readCurrentRevision(),
      preRevision,
      suggestions: Object.freeze([]),
    });
  }

  const filterAuthorId = input.authorId as string | undefined;
  const startIndex = parseCursorIndex(input.cursor) ?? 0;
  const limit = (input.limit as number | undefined) ?? DEFAULT_LIST_LIMIT;
  const authored = editor.plugin(AuthoredPlugin);
  const allVisible: AuthoredChange[] = [];
  let pageCursor: string | undefined;

  for (;;) {
    const page = authored.read.changes({
      ...(filterAuthorId !== undefined ? { authorId: filterAuthorId } : {}),
      ...(pageCursor !== undefined ? { cursor: pageCursor } : {}),
      limit: 200,
    });
    for (const change of page.items) {
      if (isChangeVisible(change, pinnedRoot, editor)) allVisible.push(change);
    }
    if (!page.cursor) break;
    pageCursor = page.cursor;
  }

  const slice = allVisible.slice(startIndex, startIndex + limit);
  const suggestions = slice.map((change) => {
    const reason =
      typeof change.data?.reason === 'string' ? change.data.reason : undefined;
    return Object.freeze({
      authorId: change.authorId,
      changeId: change.id,
      ...(reason !== undefined ? { reason } : {}),
      revision: String(change.revision),
      summary: summarizeAuthoredChange(editor, change),
    });
  });
  const more = Math.max(0, allVisible.length - (startIndex + slice.length));

  return Object.freeze({
    code: 'ok',
    kind: 'suggestions',
    more,
    nextCursor: more > 0 ? String(startIndex + slice.length) : null,
    ok: true,
    postRevision: readCurrentRevision(),
    preRevision,
    suggestions: Object.freeze(suggestions),
  });
};

export const runWithdrawSuggestion = (
  ctx: EditorAgentRuntimeContext,
  input: Readonly<Record<string, unknown>>,
  preRevision: string
): EditorWriteReceipt => {
  const {
    authorId,
    editor,
    getProposeView,
    isRootHidden,
    makeError,
    pinnedRoot,
    readCurrentRevision,
  } = ctx;

  const proposeView = getProposeView();
  if (!proposeView) {
    return makeError(
      'denied',
      'AuthoredPlugin is required to withdraw suggestions.',
      preRevision
    );
  }
  if (editor.read.view.isReadOnly()) {
    return makeError('locked', 'Editor is read-only.', preRevision);
  }

  const changeId = input.changeId as string;
  const expectedRevision = input.expectedRevision as string;
  if (isRootHidden) {
    return makeError(
      'not_found',
      `Suggestion "${changeId}" was not found.`,
      preRevision
    );
  }

  const authored = editor.plugin(AuthoredPlugin);
  const change = authored.read.change(changeId);
  if (!change || !isChangeVisible(change, pinnedRoot, editor)) {
    return makeError(
      'not_found',
      `Suggestion "${changeId}" was not found.`,
      preRevision
    );
  }
  if (change.authorId !== authorId) {
    return makeError(
      'denied',
      `Cannot withdraw suggestion "${changeId}" owned by "${change.authorId}".`,
      preRevision
    );
  }
  if (
    expectedRevision !== preRevision &&
    expectedRevision !== String(change.revision)
  ) {
    return makeError(
      'stale',
      `Suggestion "${changeId}" changed since it was read.`,
      preRevision
    );
  }

  const affectedBlockIds: string[] = [];
  for (const range of change.ranges) {
    for (const [node, path] of editor.read.nodes.blocks({ at: range })) {
      if (isAIPathNonWritable(editor, path)) {
        return makeError(
          'locked',
          `Block containing suggestion "${changeId}" is locked.`,
          preRevision
        );
      }
      const touching = listAuthoredChangesAtPath(editor, path, ctx.pinnedRoot);
      if (touching.some((other) => other.authorId !== authorId)) {
        return makeError(
          'conflict',
          `Suggestion "${changeId}" overlaps another author's pending change.`,
          preRevision
        );
      }
      const id = resolveBlockId(editor, node);
      if (id && !affectedBlockIds.includes(id)) affectedBlockIds.push(id);
    }
  }

  const authoredPort = editor.getPort(AuthoredPolicyPort) as
    | { readonly withAuthor?: <R>(id: string, cb: () => R) => R }
    | undefined;
  const runWithdraw = () =>
    proposeView.update.result((tx) =>
      tx.plugin(AuthoredPlugin).withdraw([change])
    );
  const updateResult =
    typeof authoredPort?.withAuthor === 'function'
      ? authoredPort.withAuthor(ctx.authorId, runWithdraw)
      : runWithdraw();
  if (updateResult.status === 'unchanged') {
    return makeError(
      'unchanged',
      `Suggestion "${changeId}" produced no changes when withdrawn.`,
      preRevision
    );
  }
  if (updateResult.status === 'refused' || !updateResult.value) {
    return makeError(
      'denied',
      `Withdrawal of suggestion "${changeId}" was refused.`,
      preRevision
    );
  }
  const authoredResult = updateResult.value;
  if (authoredResult.status !== 'applied') {
    const mappedCode: EditorToolErrorCode =
      authoredResult.status === 'stale'
        ? 'stale'
        : authoredResult.status === 'blocked'
          ? 'conflict'
          : authoredResult.status === 'unchanged'
            ? 'unchanged'
            : 'denied';
    return makeError(
      mappedCode,
      `Could not withdraw suggestion "${changeId}" (${authoredResult.status}).`,
      preRevision
    );
  }

  return Object.freeze({
    affectedBlockIds: Object.freeze(affectedBlockIds),
    changeId,
    code: 'applied',
    kind: 'write',
    ok: true,
    postRevision: readCurrentRevision(),
    preRevision,
  });
};
