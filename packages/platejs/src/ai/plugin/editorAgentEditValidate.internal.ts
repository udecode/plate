import {
  type Editor,
  type ElementNode,
  hasPlugin,
  isElementNode,
  type NodeKey,
} from '../../core';
import { parseMarkdown } from '../../markdown';
import {
  isEditorBranch,
  isLensPathPrunedContainer,
} from './aiDraftRuntime.internal';
import {
  findDisallowedRemoteMediaUrls,
  findDisallowedRemoteMediaUrlsInMarkdown,
  findDisallowedRemoteMediaUrlsInStructuredBlock,
} from './aiPolicy.internal';
import {
  blockAtPath,
  type IndexPath as Path,
  normalizeRoot,
} from './aiTree.internal';
import {
  findBlockById,
  getProposedBlock,
  isCodeLineElement,
  isTableCellElement,
  isTableRowElement,
  listAuthoredChangesAtPath,
  resolveBlockId,
  stripReservedBlockProps,
} from './editorAgentBlocks.internal';
import type { EditorAgentRuntimeContext } from './editorAgentContext.internal';
import type { EditDelivery } from './editorAgentDispatcher.internal';
import type {
  EditorBlockToolWriteContext,
  EditorToolErrorResult,
} from './editorAgentTypes.internal';
import {
  isPlainRecord,
  type SuggestEditMode,
} from './editorToolSchema.internal';
import {
  isAIParentPathNonWritable,
  isAIPathNonWritable,
} from './lockedContext.internal';

type Value = readonly ElementNode[];

export type ValidatedTarget = Readonly<{
  blockId: string;
  isCell: boolean;
  key: NodeKey;
  node: ElementNode;
  ok: true;
  path: Path;
  proposed: ElementNode;
}>;

export type PreparedEdit =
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

export type EditPrepContext = Readonly<{
  ctx: EditorAgentRuntimeContext;
  preRevision: string;
  rawItemCount: number;
}>;

export type PrepStepResult =
  | Readonly<{ edit: PreparedEdit | null; ok: true }>
  | Readonly<{ error: EditorToolErrorResult; ok: false }>;

export const guardRemoteMediaUrls = (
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

export type OuterEditPolicy = Readonly<{
  delivery: EditDelivery;
  editor: Editor;
  lensOption?: EditorAgentRuntimeContext['lensOption'];
  pinnedRoot: EditorAgentRuntimeContext['pinnedRoot'];
}>;

export const validateBlockTargetForEdit = (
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
    lensOption,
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

  const normalizedRoot = normalizeRoot(pinnedRoot);
  const entry = findBlockById(editor, blockId, normalizedRoot, lensOption);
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
    isCodeLineElement(editor, node, path, normalizedRoot) ||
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
  const policyLens = outerPolicy?.lensOption ?? lensOption;
  const outerEntry = outerPolicy
    ? findBlockById(
        outerPolicy.editor,
        blockId,
        outerPolicy.pinnedRoot,
        policyLens
      )
    : null;
  const policyPath = outerEntry?.[1] ?? path;
  const policyRoot = outerPolicy ? outerPolicy.pinnedRoot : pinnedRoot;
  const policyDelivery = outerPolicy?.delivery ?? effectiveDelivery;

  const isInsert = mode === 'insert_before' || mode === 'insert_after';
  if (isInsert) {
    if (isAIParentPathNonWritable(editor, path, normalizedRoot)) {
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
    if (
      isLensPathPrunedContainer(policyHost, policyPath, policyRoot, policyLens)
    ) {
      return {
        error: makeError(
          'denied',
          `Block "${blockId}" contains hidden content and cannot be edited.`,
          preRevision
        ),
        ok: false,
      };
    }
    if (isAIPathNonWritable(editor, path, normalizedRoot)) {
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

  const revMatches =
    readBlockRevision(node, blockId) === expectedRevision ||
    (outerEntry !== null &&
      readBlockRevision(outerEntry[0], blockId) === expectedRevision);
  if (!revMatches) {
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
    hasPlugin(policyHost, 'authored');

  if (shouldCheckPending) {
    const pendingAtPath = listAuthoredChangesAtPath(
      policyHost,
      policyPath,
      policyRoot
    );
    const ownerOf = (c: (typeof pendingAtPath)[number]) =>
      typeof c.data.authorId === 'string' ? c.data.authorId : c.author;
    const foreignPending = pendingAtPath.find(
      (pending) => ownerOf(pending) !== authorId && pending.author !== authorId
    );
    if (foreignPending) {
      return {
        error: makeError(
          'conflict',
          `Block "${blockId}" has a pending suggestion from another author (${ownerOf(foreignPending)}).`,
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

  const proposed = getProposedBlock(
    editor,
    node,
    path,
    pinnedRoot,
    undefined,
    lensOption
  );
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

  const blk = blockAtPath(editor, path, normalizedRoot);
  if (!blk) {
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
    blockId: resolveBlockId(editor, node, path, normalizedRoot),
    isCell,
    key: blk.key,
    node,
    ok: true,
    path,
    proposed,
  };
};

export const parseGuardedMarkdown = (
  prep: EditPrepContext,
  markdown: string,
  missingPluginMessage: string,
  parseFailMessage: string,
  emptyMessage?: string
):
  | Readonly<{ elements: readonly ElementNode[]; ok: true }>
  | Readonly<{ error: EditorToolErrorResult; ok: false }> => {
  const { ctx, preRevision } = prep;
  if (!hasPlugin(ctx.editor, 'markdown')) {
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

  const parsed = parseMarkdown(markdown, ctx.editor, {
    lossPolicy: 'allow',
    mode: 'slice',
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
    isElementNode(item)
  );
  if (emptyMessage && elements.length === 0) {
    return {
      error: ctx.makeError('invalid', emptyMessage, preRevision),
      ok: false,
    };
  }

  return { elements, ok: true };
};

export const resolveStructuredBlockProps = (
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
    read: ctx.editor.state,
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
