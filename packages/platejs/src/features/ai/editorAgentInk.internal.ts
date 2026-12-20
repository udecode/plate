import { AuthoredPlugin } from '../../authored';
import {
  type Descendant,
  type Editor,
  type ElementNode,
  ElementApi,
  type Path,
  TextApi,
} from '../../core';
import type {
  BaseInkPlugin,
  InkDigitizedMeta,
  InkMark,
  InkPassage,
  InkPassageSvg,
  InkPassageSvgSuggestion,
} from '../ink';
import {
  isEditorDraftView,
  isLensPathPrunedContainer,
  isRefusalLikeError,
  readShownPreview,
} from './aiDraftRuntime.internal';
import {
  DEFAULT_INK_MAX_SIDE,
  findBlockById,
  isLockRefusalRecord,
  MAX_INK_PASSAGES,
} from './editorAgentBlocks.internal';
import type { EditorAgentRuntimeContext } from './editorAgentContext.internal';
import type {
  EditorInkPassage,
  EditorInkPassageImage,
  EditorReadInkResult,
  EditorToolErrorResult,
  EditorWriteReceipt,
} from './editorAgentTypes.internal';
import {
  isPlainRecord,
  MAX_INK_MAX_SIDE,
  MIN_INK_MAX_SIDE,
} from './editorToolSchema.internal';
import { isAIPathNonWritable } from './lockedContext.internal';

const getInstalledInkHandle = (
  editor: Editor
): typeof BaseInkPlugin | undefined =>
  editor.kit.pluginsByKey.get('ink')?.handle as
    | typeof BaseInkPlugin
    | undefined;

const getInstalledInk = (editor: Editor) => {
  const handle = getInstalledInkHandle(editor);

  if (!handle) return undefined;

  const ink = editor.plugin(handle);

  return ink.installed ? ink : undefined;
};

const isInkBlockVisible = (
  ctx: EditorAgentRuntimeContext,
  _node: ElementNode,
  path: Path
): boolean =>
  !ctx.isRootHidden &&
  !isLensPathPrunedContainer(ctx.editor, path, ctx.pinnedRoot);

const inspectInkMarkBlocks = (
  ctx: EditorAgentRuntimeContext,
  mark: InkMark
): ReadonlyArray<
  Readonly<{
    blockId: string;
    node: ElementNode;
    nonWritable: boolean;
    path: Path;
  }>
> | null => {
  const { editor } = ctx;
  const ink = getInstalledInk(editor);

  if (!ink) return null;
  const resolved: Array<
    Readonly<{
      blockId: string;
      node: ElementNode;
      nonWritable: boolean;
      path: Path;
    }>
  > = [];
  const seenBlocks = new Set<string>();

  if (mark.blocks.length === 0) return null;

  for (const block of mark.blocks) {
    const saved = ink.read.copy(block.copy);

    if (!saved) return null;

    const entry = findBlockById(editor, saved.block);

    if (!entry) return null;

    const [node, path] = entry;

    if (!isInkBlockVisible(ctx, node, path)) return null;

    if (!seenBlocks.has(saved.block)) {
      seenBlocks.add(saved.block);
      resolved.push({
        blockId: saved.block,
        node,
        nonWritable: isAIPathNonWritable(editor, path),
        path,
      });
    }
  }

  return resolved;
};

const extractPassageSuggestions = (
  ctx: EditorAgentRuntimeContext,
  blockNode: ElementNode,
  passage: InkPassage
): readonly InkPassageSvgSuggestion[] => {
  const { editor } = ctx;
  const authored = editor.plugin(AuthoredPlugin);

  if (!authored.installed) return [];

  const passageStart = passage.start;
  const passageEnd = passage.start + passage.text.length;
  const raw: Array<{
    end: number;
    kind: 'delete' | 'insert';
    start: number;
  }> = [];
  let offset = 0;

  const pushSuggestion = (
    start: number,
    end: number,
    kind: 'delete' | 'insert'
  ) => {
    const lo = Math.max(start, passageStart);
    const hi = Math.min(end, passageEnd);

    if (hi <= lo) return;

    const prev = raw.at(-1);

    if (prev && prev.kind === kind && prev.end === lo) {
      prev.end = hi;
    } else {
      raw.push({ end: hi, kind, start: lo });
    }
  };

  const reviewKindOf = (node: unknown): 'delete' | 'insert' | null => {
    const review = authored.read.reviewOf(node);
    let kind: 'delete' | 'insert' | null = null;

    for (const mark of review.marks) {
      if (mark.kind === 'delete') return 'delete';
      if (mark.kind === 'insert') kind = 'insert';
    }

    return kind;
  };

  const mergeSuggestionKind = (
    inherited: 'delete' | 'insert' | null,
    own: 'delete' | 'insert' | null
  ): 'delete' | 'insert' | null => {
    if (inherited === 'delete' || own === 'delete') return 'delete';
    if (inherited === 'insert' || own === 'insert') return 'insert';

    return null;
  };

  const walk = (
    node: Descendant,
    inheritedKind: 'delete' | 'insert' | null
  ) => {
    const effectiveKind = mergeSuggestionKind(
      inheritedKind,
      reviewKindOf(node)
    );

    if (TextApi.isText(node)) {
      const len = node.text.length;

      if (len > 0) {
        if (effectiveKind) {
          pushSuggestion(offset, offset + len, effectiveKind);
        }
        offset += len;
      }

      return;
    }

    if (!ElementApi.isElement(node)) return;

    for (const child of node.children) {
      if (
        ElementApi.isElement(child) &&
        editor.read.schema.isInline(child) &&
        editor.read.schema.isVoid(child)
      ) {
        const voidKind = mergeSuggestionKind(
          effectiveKind,
          reviewKindOf(child)
        );

        if (voidKind) pushSuggestion(offset, offset + 1, voidKind);
        offset += 1;
      } else {
        walk(child, effectiveKind);
      }
    }
  };

  walk(blockNode, null);

  return Object.freeze(raw.map((item) => Object.freeze(item)));
};

const prepareReadInkSync = (
  ctx: EditorAgentRuntimeContext,
  input: Readonly<Record<string, unknown>>,
  preRevision: string
):
  | EditorToolErrorResult
  | Readonly<{
      capped: ReadonlyArray<
        Readonly<{
          node: ElementNode;
          passage: InkPassage;
          priorMarkIds: readonly string[];
          revision: string;
          suggestions: readonly InkPassageSvgSuggestion[];
        }>
      >;
      includeImages: boolean;
      maxSide: number;
      more: number;
      priorMarkIds: readonly string[];
      truncated: boolean;
    }> => {
  const { editor, isRootHidden, makeError, readBlockRevision } = ctx;
  const ink = getInstalledInk(editor);

  if (!ink) {
    return makeError(
      'denied',
      'BaseInkPlugin is required to read handwritten ink.',
      preRevision
    );
  }

  if (isRootHidden) {
    return {
      capped: [],
      includeImages: false,
      maxSide: DEFAULT_INK_MAX_SIDE,
      more: 0,
      priorMarkIds: [],
      truncated: false,
    };
  }

  const roundId = typeof input.roundId === 'string' ? input.roundId : undefined;
  const authorFilter =
    typeof input.author === 'string' ? input.author : undefined;
  const includePrior = input.includePrior === true;

  let requestedIds: string[];

  if (roundId !== undefined) {
    const round = ink.read.round(roundId);

    if (!round) {
      return makeError(
        'not_found',
        `Ink round "${roundId}" was not found.`,
        preRevision
      );
    }

    if (Array.isArray(input.markIds)) {
      const roundSet = new Set(round.markIds);

      requestedIds = [...new Set(input.markIds as string[])].filter((id) =>
        roundSet.has(id)
      );
    } else {
      requestedIds = [...round.markIds];
    }
  } else if (Array.isArray(input.markIds)) {
    requestedIds = [...new Set(input.markIds as string[])];
  } else {
    requestedIds = ink.read.shownMarks().map((mark) => mark.id);
  }

  const activeMarkIds: string[] = [];
  const activeMarkIdSet = new Set<string>();
  const activeBlockIds = new Set<string>();

  for (const markId of requestedIds) {
    const mark = ink.read.mark(markId);

    if (!mark) continue;
    if (authorFilter !== undefined && mark.author !== authorFilter) continue;

    const inspected = inspectInkMarkBlocks(ctx, mark);

    if (!inspected) continue;

    activeMarkIds.push(mark.id);
    activeMarkIdSet.add(mark.id);
    for (const block of inspected) {
      activeBlockIds.add(block.blockId);
    }
  }

  const priorMarkIds: string[] = [];
  const priorMarkIdSet = new Set<string>();

  if (includePrior && activeBlockIds.size > 0) {
    for (const mark of ink.read.marks()) {
      if (activeMarkIdSet.has(mark.id)) continue;
      if (ink.read.digitized(mark.id) === undefined) continue;
      if (authorFilter !== undefined && mark.author !== authorFilter) {
        continue;
      }

      const inspected = inspectInkMarkBlocks(ctx, mark);

      if (!inspected) continue;
      if (!inspected.some((item) => activeBlockIds.has(item.blockId))) {
        continue;
      }

      priorMarkIds.push(mark.id);
      priorMarkIdSet.add(mark.id);
    }
  }

  const passageInputIds =
    priorMarkIds.length > 0
      ? [...activeMarkIds, ...priorMarkIds]
      : activeMarkIds;
  const rawPassages =
    activeMarkIds.length > 0 ? ink.read.passages(passageInputIds) : [];
  const visiblePassages: Array<
    Readonly<{
      node: ElementNode;
      passage: InkPassage;
      passagePriorMarkIds: readonly string[];
      revision: string;
    }>
  > = [];

  for (const passage of rawPassages) {
    if (!passage.marks.some((mark) => activeMarkIdSet.has(mark.id))) {
      continue;
    }

    const entry = findBlockById(editor, passage.block);

    if (!entry) continue;

    const [node, path] = entry;

    if (!isInkBlockVisible(ctx, node, path)) continue;

    const passagePriorMarkIds =
      priorMarkIdSet.size > 0
        ? passage.marks
            .map((mark) => mark.id)
            .filter((id) => priorMarkIdSet.has(id))
        : [];

    visiblePassages.push({
      node,
      passage,
      passagePriorMarkIds,
      revision: readBlockRevision(node, passage.block),
    });
  }

  const truncated = visiblePassages.length > MAX_INK_PASSAGES;
  const cappedRaw = truncated
    ? visiblePassages.slice(0, MAX_INK_PASSAGES)
    : visiblePassages;
  const includeImages = input.includeImages !== false;
  const maxSide =
    typeof input.maxSide === 'number'
      ? Math.min(MAX_INK_MAX_SIDE, Math.max(MIN_INK_MAX_SIDE, input.maxSide))
      : DEFAULT_INK_MAX_SIDE;

  const capped = cappedRaw.map((item) => ({
    node: item.node,
    passage: item.passage,
    priorMarkIds: item.passagePriorMarkIds,
    revision: item.revision,
    suggestions: extractPassageSuggestions(ctx, item.node, item.passage),
  }));

  return {
    capped,
    includeImages,
    maxSide,
    more: Math.max(0, visiblePassages.length - capped.length),
    priorMarkIds,
    truncated,
  };
};

const finalizeReadInkResult = (
  ctx: EditorAgentRuntimeContext,
  prepared: Exclude<
    ReturnType<typeof prepareReadInkSync>,
    EditorToolErrorResult
  >,
  preRevision: string,
  renderedImages?: ReadonlyArray<EditorInkPassageImage | null>
): EditorReadInkResult => {
  const { editor, readBlockRevision, readCurrentRevision } = ctx;
  const ink = getInstalledInk(editor);
  const renderPassageSvg = (
    ink?.read as
      | {
          readonly renderPassageSvg?: (
            passage: InkPassage,
            options?: Readonly<{
              maxSide?: number;
              priorMarkIds?: readonly string[];
              suggestions?: readonly InkPassageSvgSuggestion[];
            }>
          ) => InkPassageSvg | null;
        }
      | undefined
  )?.renderPassageSvg;
  const passages: EditorInkPassage[] = prepared.capped.map((item, index) => {
    const image = renderedImages ? (renderedImages[index] ?? null) : undefined;
    const svg =
      image === null || image === undefined
        ? (renderPassageSvg?.(item.passage, {
            maxSide: prepared.maxSide,
            ...(item.priorMarkIds.length > 0
              ? { priorMarkIds: item.priorMarkIds }
              : {}),
            ...(item.suggestions.length > 0
              ? { suggestions: item.suggestions }
              : {}),
          }) ?? null)
        : undefined;

    return Object.freeze({
      blockId: item.passage.block,
      clusters: item.passage.clusters,
      copy: item.passage.copy,
      ...(image !== undefined ? { image } : {}),
      marks: item.passage.marks,
      ...(item.priorMarkIds.length > 0
        ? { priorMarkIds: Object.freeze(item.priorMarkIds) }
        : {}),
      revision: item.revision,
      start: item.passage.start,
      ...(item.suggestions.length > 0 ? { suggestions: item.suggestions } : {}),
      ...(svg !== undefined ? { svg } : {}),
      text: item.passage.text,
      words: item.passage.words,
    });
  });

  const blockRevisions: Record<string, string> = {};

  for (const passage of passages) {
    blockRevisions[passage.blockId] = passage.revision;
    for (const entry of passage.marks) {
      const mark = ink?.read.mark(entry.id);

      if (!mark) continue;

      const inspected = inspectInkMarkBlocks(ctx, mark);

      if (!inspected) continue;
      for (const block of inspected) {
        if (!(block.blockId in blockRevisions)) {
          blockRevisions[block.blockId] = readBlockRevision(
            block.node,
            block.blockId
          );
        }
      }
    }
  }

  return Object.freeze({
    blockRevisions: Object.freeze(blockRevisions),
    code: 'ok',
    kind: 'ink',
    more: prepared.more,
    ok: true,
    passages: Object.freeze(passages),
    postRevision: readCurrentRevision(),
    preRevision,
    truncated: prepared.truncated,
  });
};

export const runReadInkSync = (
  ctx: EditorAgentRuntimeContext,
  input: Readonly<Record<string, unknown>>,
  preRevision: string
): EditorReadInkResult => {
  const prepared = prepareReadInkSync(ctx, input, preRevision);

  if ('ok' in prepared) return prepared;

  return finalizeReadInkResult(ctx, prepared, preRevision);
};

export const runReadInk = async (
  ctx: EditorAgentRuntimeContext,
  input: Readonly<Record<string, unknown>>,
  preRevision: string,
  signal?: AbortSignal
): Promise<EditorReadInkResult> => {
  const { isDisposed, makeError, renderInkImages } = ctx;
  const prepared = prepareReadInkSync(ctx, input, preRevision);

  if ('ok' in prepared) return prepared;

  let renderedImages: ReadonlyArray<EditorInkPassageImage | null> | undefined;

  if (prepared.includeImages && renderInkImages && prepared.capped.length > 0) {
    renderedImages = await renderInkImages(
      prepared.capped.map((item) => item.passage),
      {
        maxSide: prepared.maxSide,
        ...(prepared.priorMarkIds.length > 0
          ? { priorMarkIds: prepared.priorMarkIds }
          : {}),
      }
    );

    if (isDisposed() || signal?.aborted) {
      return makeError('aborted', 'Tool execution was aborted.', preRevision);
    }
  }

  return finalizeReadInkResult(ctx, prepared, preRevision, renderedImages);
};

export const validateInkMarkTargets = (
  ctx: EditorAgentRuntimeContext,
  markIds: readonly string[],
  preRevision: string
):
  | Readonly<{
      affectedBlockIds: readonly string[];
      ok: true;
      touchedBlocks: ReadonlyMap<string, ElementNode>;
    }>
  | EditorToolErrorResult => {
  const { editor, makeError } = ctx;
  const ink = getInstalledInk(editor);

  if (!ink) {
    return makeError(
      'denied',
      'BaseInkPlugin is required to update ink digitization state.',
      preRevision
    );
  }

  if (editor.read.view.isReadOnly()) {
    return makeError('locked', 'Editor is read-only.', preRevision);
  }

  if (readShownPreview(editor) !== undefined) {
    return makeError(
      'locked',
      'Cannot modify ink while previewing authored changes.',
      preRevision
    );
  }

  if (isEditorDraftView(editor)) {
    return makeError(
      'locked',
      'Cannot modify ink inside a draft view.',
      preRevision
    );
  }

  const affectedBlockIds: string[] = [];
  const seenBlocks = new Set<string>();
  const touchedBlocks = new Map<string, ElementNode>();

  for (const markId of markIds) {
    const mark = ink.read.mark(markId);

    if (!mark) {
      return makeError(
        'not_found',
        `Ink mark "${markId}" was not found.`,
        preRevision
      );
    }

    const inspected = inspectInkMarkBlocks(ctx, mark);

    if (!inspected) {
      return makeError(
        'not_found',
        `Ink mark "${markId}" was not found.`,
        preRevision
      );
    }

    for (const item of inspected) {
      if (item.nonWritable) {
        return makeError(
          'locked',
          `Block "${item.blockId}" is locked and its ink cannot be modified.`,
          preRevision
        );
      }

      if (!seenBlocks.has(item.blockId)) {
        seenBlocks.add(item.blockId);
        affectedBlockIds.push(item.blockId);
        touchedBlocks.set(item.blockId, item.node);
      }
    }
  }

  return { affectedBlockIds, ok: true, touchedBlocks };
};

export const runSetInkDigitized = (
  ctx: EditorAgentRuntimeContext,
  input: Readonly<Record<string, unknown>>,
  preRevision: string
): EditorWriteReceipt => {
  const {
    authorId,
    editor,
    makeError,
    readBlockRevision,
    readCurrentRevision,
  } = ctx;

  const markIds = [...new Set(input.markIds as string[])];
  const digitized = input.digitized !== false;
  const expectedRevisions = isPlainRecord(input.expectedRevisions)
    ? (input.expectedRevisions as Readonly<Record<string, string>>)
    : undefined;
  const validated = validateInkMarkTargets(ctx, markIds, preRevision);

  if (!validated.ok) return validated;

  const { affectedBlockIds, touchedBlocks } = validated;

  if (expectedRevisions) {
    for (const blockId of touchedBlocks.keys()) {
      if (!Object.hasOwn(expectedRevisions, blockId)) {
        return makeError(
          'stale',
          `Missing expected revision for block "${blockId}".`,
          preRevision
        );
      }
    }

    for (const [blockId, expectedRevision] of Object.entries(
      expectedRevisions
    )) {
      let node = touchedBlocks.get(blockId);

      if (!node) {
        const entry = findBlockById(editor, blockId);

        if (!entry || !isInkBlockVisible(ctx, entry[0], entry[1])) {
          return makeError(
            'stale',
            `Block "${blockId}" is no longer visible at revision "${expectedRevision}".`,
            preRevision
          );
        }
        [node] = entry;
      }

      const currentRevision = readBlockRevision(node, blockId);

      if (currentRevision !== expectedRevision) {
        return makeError(
          'stale',
          `Block "${blockId}" changed since revision "${expectedRevision}" (current "${currentRevision}").`,
          preRevision
        );
      }
    }
  }

  const roundId =
    typeof input.roundId === 'string' && input.roundId.length > 0
      ? input.roundId
      : undefined;
  const changeIds = Array.isArray(input.changeIds)
    ? [...new Set(input.changeIds as string[])]
    : undefined;
  const threadIds = Array.isArray(input.threadIds)
    ? [...new Set(input.threadIds as string[])]
    : undefined;
  if (
    digitized &&
    changeIds &&
    changeIds.length > 0 &&
    (!threadIds || threadIds.length === 0) &&
    editor.plugin(AuthoredPlugin).installed &&
    changeIds.every(
      (cid) => editor.plugin(AuthoredPlugin).read.outcome(cid) === 'rejected'
    )
  ) {
    return makeError(
      'stale',
      'Cannot digitize ink against already-rejected changeIds.',
      preRevision
    );
  }

  const digitizedValue: boolean | InkDigitizedMeta = digitized
    ? {
        at: Date.now(),
        by: authorId,
        ...(changeIds && changeIds.length > 0 ? { changeIds } : {}),
        ...(roundId !== undefined ? { roundId } : {}),
        ...(threadIds && threadIds.length > 0 ? { threadIds } : {}),
      }
    : false;

  const inkHandle = getInstalledInkHandle(editor);
  let updateResult: ReturnType<Editor['update']['result']>;
  try {
    updateResult = editor.update.result((tx) => {
      tx.history.skip();
      if (inkHandle) {
        tx.plugin(inkHandle).setDigitized(markIds, digitizedValue);
      }
    });
  } catch (error) {
    if (isRefusalLikeError(error)) {
      updateResult = {
        refusal: error.refusal,
        status: 'refused',
      };
    } else {
      throw error;
    }
  }

  if (updateResult.status === 'refused') {
    if (isLockRefusalRecord(updateResult.refusal)) {
      return makeError('locked', 'A target block is locked.', preRevision);
    }

    return makeError(
      'denied',
      'Ink update was refused by editor policy.',
      preRevision
    );
  }

  return Object.freeze({
    affectedBlockIds: Object.freeze(affectedBlockIds),
    code: 'applied',
    digitized,
    kind: 'write',
    markIds: Object.freeze(markIds),
    ok: true,
    postRevision: readCurrentRevision(),
    preRevision,
  });
};
