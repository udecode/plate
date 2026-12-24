import { authoredReviewOf } from '../../authored';
import {
  CommentsPort,
  type Descendant,
  type ElementNode,
  type Path,
  type Range,
  isElementNode,
  isTextNode,
  nodeText,
  pathEquals,
  rangeEdges,
  rangeIsCollapsed,
  selectionRoot as plateSelectionRoot,
  blockAt,
  blockCount as plateBlockCount,
  childrenGet,
  nodesBlock,
  nodesBlocks,
  nodesEntries,
  selectionGet,
  selectionNodeEntries,
  textString,
} from '../../core';
import { isLensPathPrunedContainer } from './aiDraftRuntime.internal';
import {
  type AIContextRecordRef,
  collectRecordRefsFromVisibleBlock,
} from './aiRecords.internal';
import {
  COMMENTS_PLUGIN_HANDLE,
  createProposedBlockContext,
  DEFAULT_FIND_LIMIT,
  DEFAULT_MAX_CHARS,
  DEFAULT_OUTLINE_LIMIT,
  DEFAULT_READ_LIMIT,
  FIND_EXCERPT_RADIUS,
  findBlockById,
  getProposedBlock,
  inspectCommentThreadVisibility,
  isBlockPotentiallyDirty,
  isRangeTouchingPath,
  type ProposedBlockContext,
  resolveBlockId,
  resolveHeadingLevel,
  safeReadBlockData,
  serializeBlockMarkdown,
} from './editorAgentBlocks.internal';
import type { EditorAgentRuntimeContext } from './editorAgentContext.internal';
import type {
  CommentAttachment,
  CommentThread,
  EditorFindResult,
  EditorReadBlock,
  EditorReadResult,
  EditorReadSelection,
} from './editorAgentTypes.internal';
import { parseCursorIndex } from './editorToolSchema.internal';
import { isAIPathNonWritable } from './lockedContext.internal';

const readVisibleSelection = (
  ctx: EditorAgentRuntimeContext,
  proposedContext: ProposedBlockContext,
  maxChars: number
): Readonly<{
  selection: EditorReadSelection | null;
  truncated: boolean;
}> => {
  const { editor, pinnedRoot } = ctx;
  const selectedNodes = selectionNodeEntries(editor);

  if (selectedNodes.length > 0) {
    const rawSelection = selectionGet(editor);
    const selectionRoot =
      (rawSelection ? plateSelectionRoot(rawSelection) : editor.state.root) ??
      'main';

    if (selectionRoot !== (pinnedRoot ?? 'main')) {
      return { selection: null, truncated: false };
    }

    const blockIds: string[] = [];
    const textParts: string[] = [];
    let totalChars = 0;
    let truncated = false;
    const seen = new Set<string>();

    for (const [node, path] of selectedNodes) {
      if (!isElementNode(node)) continue;
      if (isLensPathPrunedContainer(editor, path, pinnedRoot)) {
        return { selection: null, truncated: false };
      }

      const proposed = getProposedBlock(
        editor,
        node,
        path,
        pinnedRoot,
        proposedContext
      );

      if (!proposed) continue;

      const blockId = resolveBlockId(editor, node);

      if (blockId && !seen.has(blockId)) {
        seen.add(blockId);
        blockIds.push(blockId);
      }

      const part = nodeText(proposed);

      if (part.length > 0) {
        const remaining = Math.max(0, maxChars - totalChars);

        if (remaining === 0) {
          truncated = true;
        } else {
          const slice = part.slice(0, remaining);

          if (slice.length < part.length) truncated = true;
          textParts.push(slice);
          totalChars += slice.length;
        }
      }
    }

    if (blockIds.length === 0) {
      return { selection: null, truncated: false };
    }

    const text = textParts.join('\n');

    return {
      selection: Object.freeze({
        blockIds: Object.freeze(blockIds),
        collapsed: false,
        ...(text.length > 0 ? { text } : {}),
      }),
      truncated,
    };
  }

  const selection = selectionGet(editor);

  if (!selection) return { selection: null, truncated: false };

  const selectionRoot = plateSelectionRoot(selection) ?? 'main';

  if (selectionRoot !== (pinnedRoot ?? 'main')) {
    return { selection: null, truncated: false };
  }

  const selectedBlocks = [...nodesBlocks(editor, { at: selection })];

  if (selectedBlocks.length === 0) {
    return { selection: null, truncated: false };
  }

  const blockIds: string[] = [];
  const seen = new Set<string>();
  let anyDirty = false;

  for (const [node, path] of selectedBlocks) {
    if (isLensPathPrunedContainer(editor, path, pinnedRoot)) {
      return { selection: null, truncated: false };
    }

    if (isBlockPotentiallyDirty(node, path, proposedContext)) {
      anyDirty = true;
    }

    const blockId = resolveBlockId(editor, node);

    if (blockId && !seen.has(blockId)) {
      seen.add(blockId);
      blockIds.push(blockId);
    }
  }

  const collapsed = rangeIsCollapsed(selection);

  if (collapsed) {
    return {
      selection: Object.freeze({
        blockIds: Object.freeze(blockIds),
        collapsed: true,
      }),
      truncated: false,
    };
  }

  let rawText = '';

  if (!anyDirty) {
    rawText = textString(editor, selection);
  } else {
    const hasAuthored = editor.kit.pluginsByKey.has('authored');
    const [start, end] = rangeEdges(selection);
    const parts: string[] = [];
    let lastBlockPath: Path | null = null;

    for (const [textNode, textPath] of nodesEntries(editor, {
      at: selection,
      match: isTextNode,
    })) {
      if (hasAuthored) {
        let deleted = false;

        for (const [levelNode] of nodesEntries(editor, {
          at: textPath,
        })) {
          const review = authoredReviewOf(editor, levelNode);

          if (
            review.hidden ||
            review.marks.some((mark) => mark.kind === 'delete')
          ) {
            deleted = true;
            break;
          }
        }

        if (deleted) continue;
      }

      const blockPath =
        nodesBlock(editor, { at: textPath })?.[1] ?? textPath.slice(0, -1);

      if (lastBlockPath && !pathEquals(lastBlockPath, blockPath)) {
        parts.push('\n');
      }
      lastBlockPath = blockPath;

      const sliceStart = pathEquals(textPath, start.path) ? start.offset : 0;
      const sliceEnd = pathEquals(textPath, end.path)
        ? end.offset
        : textNode.text.length;

      parts.push(textNode.text.slice(sliceStart, sliceEnd));
    }

    rawText = parts.join('');
  }

  const truncated = rawText.length > maxChars;
  const text = truncated ? rawText.slice(0, maxChars) : rawText;

  return {
    selection: Object.freeze({
      blockIds: Object.freeze(blockIds),
      collapsed: false,
      text,
    }),
    truncated,
  };
};

const createOpenCommentsCounter = (
  ctx: EditorAgentRuntimeContext
): ((path: Path) => number) | null => {
  const { commentsEnabled, editor, hasLens, pinnedRoot } = ctx;
  if (!commentsEnabled) return null;

  const commentsPlugin = editor.plugin(COMMENTS_PLUGIN_HANDLE);
  const commentsPort = editor.getPort(CommentsPort);

  if (!commentsPlugin.installed || !commentsPort) return null;

  const visibilityCache = new Map<string, boolean>();
  const openChangeThreads: Array<
    Readonly<{ id: string; ranges: readonly Range[] }>
  > = [];

  for (const thread of commentsPort.getThreads(
    editor
  ) as readonly CommentThread[]) {
    if (thread.resolution !== null || thread.target.type !== 'change') {
      continue;
    }

    const attachment = commentsPort.attachment(editor, thread.id) as
      | CommentAttachment
      | null
      | undefined;

    if (
      !attachment ||
      attachment.type !== 'change' ||
      attachment.ranges.length === 0
    ) {
      continue;
    }

    const visibility = inspectCommentThreadVisibility(
      editor,
      thread,
      attachment,
      hasLens,
      pinnedRoot
    );

    visibilityCache.set(thread.id, visibility.visible);
    if (visibility.visible) {
      openChangeThreads.push({ id: thread.id, ranges: attachment.ranges });
    }
  }

  const isVisibleOpenRangeThread = (threadId: string): boolean => {
    const cached = visibilityCache.get(threadId);

    if (cached !== undefined) return cached;

    const thread = commentsPort.getThread(editor, threadId) as
      | CommentThread
      | undefined;

    if (!thread || thread.resolution !== null) {
      visibilityCache.set(threadId, false);

      return false;
    }

    const attachment = commentsPort.attachment(editor, threadId) as
      | CommentAttachment
      | null
      | undefined;
    const { visible } = inspectCommentThreadVisibility(
      editor,
      thread,
      attachment,
      hasLens,
      pinnedRoot
    );

    visibilityCache.set(threadId, visible);

    return visible;
  };

  return (path: Path): number => {
    const matchingIds = new Set<string>();

    for (const id of commentsPort.idsAt(editor, path)) {
      if (isVisibleOpenRangeThread(id)) {
        matchingIds.add(id);
      }
    }

    for (const item of openChangeThreads) {
      if (
        item.ranges.some((range) =>
          isRangeTouchingPath(range, path, pinnedRoot)
        )
      ) {
        matchingIds.add(item.id);
      }
    }

    return matchingIds.size;
  };
};

export const runRead = (
  ctx: EditorAgentRuntimeContext,
  input: Readonly<Record<string, unknown>>,
  preRevision: string
): EditorReadResult => {
  const {
    blockAdapters,
    editor,
    isRootHidden,
    makeError,
    pinnedRoot,
    readBlockRevision,
    readCurrentRevision,
    recordProviders,
  } = ctx;

  const outline = input.outline === true;
  const includeSelection = input.includeSelection === true;
  const limit =
    (input.limit as number | undefined) ??
    (outline ? DEFAULT_OUTLINE_LIMIT : DEFAULT_READ_LIMIT);
  const maxChars = (input.maxChars as number | undefined) ?? DEFAULT_MAX_CHARS;
  const offset = (input.offset as number | undefined) ?? 0;
  const blockIds = input.blockIds as readonly string[] | undefined;
  const hasRecordProviders = Boolean(
    recordProviders && recordProviders.length > 0
  );

  const makeReadResult = (
    blocks: readonly EditorReadBlock[],
    more: number,
    nextCursor: string | null,
    blocksTruncated: boolean,
    selectionInfo: Readonly<{
      selection: EditorReadSelection | null;
      truncated: boolean;
    }> | null,
    recordRefs?: readonly AIContextRecordRef[]
  ): EditorReadResult =>
    Object.freeze({
      blocks: Object.freeze(blocks),
      code: 'ok',
      kind: 'read',
      more,
      nextCursor,
      ok: true,
      postRevision: readCurrentRevision(),
      preRevision,
      ...(hasRecordProviders && recordRefs !== undefined
        ? { recordRefs: Object.freeze(recordRefs) }
        : {}),
      ...(selectionInfo ? { selection: selectionInfo.selection } : {}),
      truncated: blocksTruncated || (selectionInfo?.truncated ?? false),
    });

  if (isRootHidden) {
    if (blockIds && blockIds.length > 0) {
      return makeError(
        'not_found',
        `Block "${blockIds[0]}" was not found.`,
        preRevision
      );
    }

    return makeReadResult(
      [],
      0,
      null,
      false,
      includeSelection ? { selection: null, truncated: false } : null,
      []
    );
  }

  const proposedContext = createProposedBlockContext(editor, pinnedRoot);
  const selectionInfo = includeSelection
    ? readVisibleSelection(ctx, proposedContext, maxChars)
    : null;
  const countOpenComments = createOpenCommentsCounter(ctx);
  const collectedRecordRefs: AIContextRecordRef[] = [];
  const seenRecordRefKeys = new Set<string>();
  const blocks: EditorReadBlock[] = [];
  let totalChars = 0;
  let blocksTruncated = false;

  const tryPushBlock = (params: {
    allowData: boolean;
    collectNode?: ElementNode;
    fullMarkdown: string;
    id: string;
    level?: number;
    nodeForData?: ElementNode;
    path: Path;
    revision: string;
    sliceOffset?: number;
    type: string;
  }): 'added' | 'added_truncated' | 'full' => {
    const sliceStart =
      params.sliceOffset !== undefined && blocks.length === 0
        ? params.sliceOffset
        : 0;
    const slicedSource =
      sliceStart > 0
        ? params.fullMarkdown.slice(sliceStart)
        : params.fullMarkdown;
    const projectedData =
      params.allowData && params.nodeForData
        ? safeReadBlockData(editor, params.nodeForData, blockAdapters)
        : undefined;
    const dataChars = projectedData ? JSON.stringify(projectedData).length : 0;

    if (
      blocks.length > 0 &&
      totalChars + slicedSource.length + dataChars > maxChars
    ) {
      blocksTruncated = true;

      return 'full';
    }

    let markdown = slicedSource;
    let truncatedHere = false;

    if (totalChars + markdown.length > maxChars) {
      markdown = markdown.slice(0, Math.max(0, maxChars - totalChars));
      truncatedHere = true;
    }

    let includedData = projectedData ?? undefined;

    if (
      includedData !== undefined &&
      totalChars + markdown.length + dataChars > maxChars
    ) {
      includedData = undefined;
      truncatedHere = true;
    }

    if (truncatedHere) blocksTruncated = true;
    totalChars += markdown.length + (includedData ? dataChars : 0);

    if (params.collectNode && hasRecordProviders && recordProviders) {
      collectRecordRefsFromVisibleBlock(
        editor,
        params.collectNode,
        params.path,
        params.id,
        recordProviders,
        resolveBlockId,
        seenRecordRefKeys,
        collectedRecordRefs
      );
    }

    const openComments = countOpenComments ? countOpenComments(params.path) : 0;

    blocks.push(
      Object.freeze({
        ...(includedData !== undefined ? { data: includedData } : {}),
        id: params.id,
        ...(params.level !== undefined ? { level: params.level } : {}),
        locked: isAIPathNonWritable(editor, params.path),
        markdown,
        ...(openComments > 0 ? { openComments } : {}),
        revision: params.revision,
        type: params.type,
      })
    );

    return truncatedHere ? 'added_truncated' : 'added';
  };

  if (outline) {
    const startIndex = parseCursorIndex(input.cursor) ?? 0;
    let visibleCount = 0;
    let nextVisibleCursor = startIndex;
    let pageDone = false;

    const walkOutline = (nodes: readonly Descendant[], parentPath: Path) => {
      for (let index = 0; index < nodes.length; index += 1) {
        const child = nodes[index];

        if (!child || !isElementNode(child)) continue;
        if (editor.state.schema.isInline(child)) continue;

        const path: Path = [...parentPath, index];
        const dirty = isBlockPotentiallyDirty(child, path, proposedContext);
        const staticLevel = dirty
          ? undefined
          : resolveHeadingLevel(editor, child);
        const recurse = () => {
          if (
            !editor.state.schema.isVoid(child) &&
            child.children.some((item) => isElementNode(item))
          ) {
            walkOutline(child.children, path);
          }
        };

        if (!dirty && staticLevel === undefined) {
          recurse();
          continue;
        }

        const proposed = dirty
          ? getProposedBlock(editor, child, path, pinnedRoot, proposedContext)
          : child;

        if (!proposed) continue;

        const level = resolveHeadingLevel(editor, proposed);

        if (level !== undefined) {
          const visibleIndex = visibleCount;

          visibleCount += 1;
          if (visibleIndex >= startIndex && !pageDone) {
            if (blocks.length >= limit) {
              pageDone = true;
              nextVisibleCursor = visibleIndex;
            } else {
              const blockId = resolveBlockId(editor, child);
              const status = tryPushBlock({
                allowData: false,
                fullMarkdown: serializeBlockMarkdown(editor, proposed).markdown,
                id: blockId,
                level,
                path,
                revision: readBlockRevision(child, blockId),
                type: proposed.type,
              });

              if (status === 'full') {
                pageDone = true;
                nextVisibleCursor = visibleIndex;
              } else {
                nextVisibleCursor = visibleIndex + 1;
                if (status === 'added_truncated' || blocks.length >= limit) {
                  pageDone = true;
                }
              }
            }
          }
        }

        recurse();
      }
    };

    walkOutline(childrenGet(editor), []);
    const more = Math.max(0, visibleCount - nextVisibleCursor);

    return makeReadResult(
      blocks,
      more,
      more > 0 ? String(nextVisibleCursor) : null,
      blocksTruncated,
      selectionInfo
    );
  }

  if (blockIds) {
    for (const blockId of blockIds) {
      const entry = findBlockById(editor, blockId);
      const proposed = entry
        ? getProposedBlock(
            editor,
            entry[0],
            entry[1],
            pinnedRoot,
            proposedContext
          )
        : null;

      if (!entry || !proposed) {
        return makeError(
          'not_found',
          `Block "${blockId}" was not found.`,
          preRevision
        );
      }

      const [node, path] = entry;
      const remainingBudget = Math.max(0, maxChars - totalChars);

      if (remainingBudget === 0 && blocks.length > 0) {
        blocksTruncated = true;
        break;
      }

      const fullMarkdown = serializeBlockMarkdown(editor, proposed).markdown;
      const projectedData = safeReadBlockData(editor, proposed, blockAdapters);
      const dataChars = projectedData
        ? JSON.stringify(projectedData).length
        : 0;
      const sliceStart = blocks.length === 0 ? offset : 0;
      const sliced = fullMarkdown.slice(
        sliceStart,
        sliceStart + remainingBudget
      );

      if (sliceStart + sliced.length < fullMarkdown.length) {
        blocksTruncated = true;
      }

      let includedData = projectedData ?? undefined;

      if (
        includedData !== undefined &&
        totalChars + sliced.length + dataChars > maxChars
      ) {
        if (blocks.length > 0) {
          blocksTruncated = true;
          break;
        }
        includedData = undefined;
        blocksTruncated = true;
      }

      totalChars += sliced.length + (includedData ? dataChars : 0);
      const resolvedBlockId = resolveBlockId(editor, node);

      if (hasRecordProviders && recordProviders) {
        collectRecordRefsFromVisibleBlock(
          editor,
          proposed,
          path,
          resolvedBlockId,
          recordProviders,
          resolveBlockId,
          seenRecordRefKeys,
          collectedRecordRefs
        );
      }

      const openComments = countOpenComments ? countOpenComments(path) : 0;

      blocks.push(
        Object.freeze({
          ...(includedData !== undefined ? { data: includedData } : {}),
          id: resolvedBlockId,
          locked: isAIPathNonWritable(editor, path),
          markdown: sliced,
          ...(openComments > 0 ? { openComments } : {}),
          revision: readBlockRevision(node, blockId),
          type: node.type,
        })
      );
    }

    return makeReadResult(
      blocks,
      Math.max(0, blockIds.length - blocks.length),
      null,
      blocksTruncated,
      selectionInfo,
      collectedRecordRefs
    );
  }

  const startIndex = parseCursorIndex(input.cursor) ?? 0;
  const blockCount = plateBlockCount(editor);

  if (proposedContext.dirtyTopLevelIndices === null) {
    let nextIndex = Math.min(startIndex, blockCount);

    for (; nextIndex < blockCount; nextIndex += 1) {
      if (blocks.length >= limit) break;
      const child = blockAt(editor, nextIndex);

      if (!child || !isElementNode(child)) continue;

      const blockId = resolveBlockId(editor, child);
      const status = tryPushBlock({
        allowData: true,
        collectNode: child,
        fullMarkdown: serializeBlockMarkdown(editor, child).markdown,
        id: blockId,
        nodeForData: child,
        path: [nextIndex],
        revision: readBlockRevision(child, blockId),
        sliceOffset: offset,
        type: child.type,
      });

      if (status === 'full') break;
      if (status === 'added_truncated') {
        nextIndex += 1;
        break;
      }
    }

    const more = Math.max(0, blockCount - nextIndex);

    return makeReadResult(
      blocks,
      more,
      more > 0 ? String(nextIndex) : null,
      blocksTruncated,
      selectionInfo,
      collectedRecordRefs
    );
  }

  let visibleCount = 0;
  let nextVisibleCursor = startIndex;
  let pageDone = false;

  for (let index = 0; index < blockCount; index += 1) {
    const child = blockAt(editor, index);

    if (!child || !isElementNode(child)) continue;

    const path: Path = [index];
    const proposed = getProposedBlock(
      editor,
      child,
      path,
      pinnedRoot,
      proposedContext
    );

    if (!proposed) continue;

    const visibleIndex = visibleCount;

    visibleCount += 1;

    if (visibleIndex < startIndex || pageDone) {
      if (pageDone) {
        let remaining = blockCount - (index + 1);
        const dirty = proposedContext.dirtyTopLevelIndices;

        if (dirty) {
          for (const dirtyIndex of dirty) {
            if (dirtyIndex <= index || dirtyIndex >= blockCount) {
              continue;
            }
            const dirtyChild = blockAt(editor, dirtyIndex);

            if (
              !dirtyChild ||
              !isElementNode(dirtyChild) ||
              !getProposedBlock(
                editor,
                dirtyChild,
                [dirtyIndex],
                pinnedRoot,
                proposedContext
              )
            ) {
              remaining -= 1;
            }
          }
        }
        visibleCount += Math.max(0, remaining);
        break;
      }
      continue;
    }

    if (blocks.length >= limit) {
      pageDone = true;
      nextVisibleCursor = visibleIndex;
      continue;
    }

    const blockId = resolveBlockId(editor, child);
    const status = tryPushBlock({
      allowData: true,
      collectNode: proposed,
      fullMarkdown: serializeBlockMarkdown(editor, proposed).markdown,
      id: blockId,
      nodeForData: proposed,
      path,
      revision: readBlockRevision(child, blockId),
      sliceOffset: offset,
      type: child.type,
    });

    if (status === 'full') {
      pageDone = true;
      nextVisibleCursor = visibleIndex;
    } else {
      nextVisibleCursor = visibleIndex + 1;
      if (status === 'added_truncated' || blocks.length >= limit) {
        pageDone = true;
      }
    }
  }

  const more = Math.max(0, visibleCount - nextVisibleCursor);

  return makeReadResult(
    blocks,
    more,
    more > 0 ? String(nextVisibleCursor) : null,
    blocksTruncated,
    selectionInfo,
    collectedRecordRefs
  );
};

export const runFind = (
  ctx: EditorAgentRuntimeContext,
  input: Readonly<Record<string, unknown>>,
  preRevision: string
): EditorFindResult => {
  const {
    editor,
    isRootHidden,
    pinnedRoot,
    readBlockRevision,
    readCurrentRevision,
  } = ctx;

  if (isRootHidden) {
    return Object.freeze({
      code: 'ok',
      kind: 'find',
      matches: Object.freeze([]),
      ok: true,
      postRevision: readCurrentRevision(),
      preRevision,
      truncated: false,
    });
  }

  const query = input.query as string;
  const limit = (input.limit as number | undefined) ?? DEFAULT_FIND_LIMIT;
  const lowerQuery = query.toLowerCase();
  const isReadOnly = editor.state.readOnly;
  const blockCount = plateBlockCount(editor);
  const proposedContext = createProposedBlockContext(editor, pinnedRoot);
  const matches: Array<
    Readonly<{
      blockId: string;
      excerpt: string;
      revision: string;
      writable: boolean;
    }>
  > = [];
  let truncated = false;

  for (let index = 0; index < blockCount; index += 1) {
    const child = blockAt(editor, index);

    if (!child || !isElementNode(child)) continue;

    const path: Path = [index];

    const proposed = getProposedBlock(
      editor,
      child,
      path,
      pinnedRoot,
      proposedContext
    );

    if (!proposed) continue;

    const text = nodeText(proposed);
    const hitIndex = text.toLowerCase().indexOf(lowerQuery);

    if (hitIndex === -1) continue;

    if (matches.length >= limit) {
      truncated = true;
      break;
    }

    const excerptStart = Math.max(0, hitIndex - FIND_EXCERPT_RADIUS);
    const excerptEnd = Math.min(
      text.length,
      hitIndex + query.length + FIND_EXCERPT_RADIUS
    );
    const blockId = resolveBlockId(editor, child);

    matches.push(
      Object.freeze({
        blockId,
        excerpt: text.slice(excerptStart, excerptEnd),
        revision: readBlockRevision(child, blockId),
        writable: !isReadOnly && !isAIPathNonWritable(editor, path),
      })
    );
  }

  return Object.freeze({
    code: 'ok',
    kind: 'find',
    matches: Object.freeze(matches),
    ok: true,
    postRevision: readCurrentRevision(),
    preRevision,
    truncated,
  });
};
