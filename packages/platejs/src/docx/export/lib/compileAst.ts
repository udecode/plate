import type { Editor } from '../../../core';
import { docxLossyContent } from '../../internal/diagnostics';
import {
  type CompiledEditorSchema,
  type EditorDocumentValue,
  MAIN_ROOT_KEY,
} from '../../internal/plateAdapter.internal';
import { filterAuthoredReviewRecords } from '../../internal/reviewPart';
import type { DocxComment, DocxDiagnostic } from '../../internal/types';
import { collectQuoteDiagnostics } from './compileAstResolve';
import {
  anchorCommentsOnAst,
  attachReviewBindings,
  stripDroppedReviewRecords,
} from './compileAstReview';
import {
  buildScopedReviewRecords,
  collectChangeIdsDeep,
} from './compileAstReviewRecords';
import type {
  PendingBlock,
  PendingCompiledDocx,
  StoryCompileResult,
  TextSpanRecord,
} from './compileAstTypes';
import { collectDocxFormats } from './compileFormatRegistry';
import { compileStorySync } from './compileStorySync';
import type { ReviewProjection } from './reviewProjection';
import type { DocxExportStyles } from './styles';

export { resolveCompiledDocxDocument } from './compileAstResolve';
export {
  isQuoteParagraphBlock,
  type CompiledBlock,
  type CompiledComment,
  type CompiledDocxDocument,
  type CompiledFootnote,
  type CompiledInline,
  type CompiledParagraph,
  type CompiledTable,
  type CompiledTableRow,
  type DocxListItem,
  type PendingCompiledDocx,
} from './compileAstTypes';

/**
 * Compile one captured document and its comment bodies synchronously through
 * plugin `formats.docx` encoders, returning an immutable pending IR holding no
 * editor reference.
 */
export const compileDocxAstSync = (
  editor: Editor,
  {
    comments,
    detachedSchema,
    document,
    review,
    storyRoots,
    styles,
  }: Readonly<{
    comments: readonly DocxComment[];
    detachedSchema?: CompiledEditorSchema;
    document: EditorDocumentValue;
    review: ReviewProjection | undefined;
    storyRoots?: ReadonlySet<string>;
    styles?: DocxExportStyles;
  }>
): PendingCompiledDocx => {
  const formats = collectDocxFormats(editor);
  const diagnostics: DocxDiagnostic[] = [...(review?.diagnostics ?? [])];
  const sharedOrderCounter = { value: 0 };
  const mainStory = compileStorySync(
    editor,
    document,
    'body',
    formats,
    styles,
    review,
    diagnostics,
    detachedSchema,
    MAIN_ROOT_KEY,
    sharedOrderCounter
  );
  const pendingStoryRoots = new Map<string, StoryCompileResult>();
  const renderedRoots = new Set<string>(mainStory.renderedRoots);
  const allCommentBlocks: PendingBlock[] = [...mainStory.blocks];
  const allTextSpans: TextSpanRecord[] = [...mainStory.textSpans];

  if (storyRoots && storyRoots.size > 0 && document.roots) {
    for (const rootKey of storyRoots) {
      if (!Object.hasOwn(document.roots, rootKey)) continue;
      const rootNodes = document.roots[rootKey];

      if (!rootNodes) continue;
      const story = compileStorySync(
        editor,
        { children: rootNodes },
        `story:${rootKey}`,
        formats,
        styles,
        review,
        diagnostics,
        detachedSchema,
        rootKey,
        sharedOrderCounter
      );

      pendingStoryRoots.set(rootKey, story);
      renderedRoots.add(rootKey);
      for (const nestedRoot of story.renderedRoots) {
        renderedRoots.add(nestedRoot);
      }
      allCommentBlocks.push(...story.blocks);
      allTextSpans.push(...story.textSpans);
    }
  }
  const quoteDiagnostics: DocxDiagnostic[] = [
    ...collectQuoteDiagnostics(mainStory.blocks),
    ...[
      ...new Set(mainStory.footnotes.map((footnote) => footnote.blocks)),
    ].flatMap((blocks) => collectQuoteDiagnostics(blocks)),
  ];
  const anchoredComments = anchorCommentsOnAst(
    allCommentBlocks,
    allTextSpans,
    comments,
    diagnostics
  );
  const droppedReviewPropertyKeys = new Set<string>([
    ...formats.markDropped.keys(),
    ...formats.propertyDropped.map((entry) => entry.property),
  ]);
  const reviewBindings = attachReviewBindings(
    review,
    mainStory.mainBlockRecords,
    diagnostics,
    droppedReviewPropertyKeys
  );
  const anchoredIds = new Set(
    anchoredComments.map((entry) => entry.comment.id)
  );
  const pendingCommentStories = anchoredComments.map((entry) => {
    const story = compileStorySync(
      editor,
      { children: entry.comment.body },
      `comment:${entry.comment.id}`,
      formats,
      styles,
      undefined,
      diagnostics,
      detachedSchema
    );

    quoteDiagnostics.push(
      ...collectQuoteDiagnostics(story.blocks, entry.comment.id)
    );

    return {
      ...entry,
      story,
    };
  });

  // Comments with a target that failed anchoring still report quote-structure
  // losses on their bodies when their body compiles; a throwing encoder on a
  // discarded comment never aborts the export.
  for (const comment of comments) {
    if (!comment.target || anchoredIds.has(comment.id)) continue;
    try {
      const unanchoredStory = compileStorySync(
        editor,
        { children: comment.body },
        `comment:${comment.id}`,
        formats,
        styles,
        undefined,
        [],
        detachedSchema
      );

      quoteDiagnostics.push(
        ...collectQuoteDiagnostics(unanchoredStory.blocks, comment.id)
      );
    } catch {
      // Discarded comments already carry a comment-range warning.
    }
  }

  if (review && pendingStoryRoots.size > 0 && review.stored.roots) {
    const mainChanges = new Set<string>();
    const storyChanges = new Set<string>();

    collectChangeIdsDeep(review.stored.children, mainChanges);
    for (const rootKey of pendingStoryRoots.keys()) {
      const rootNodes = Object.hasOwn(review.stored.roots, rootKey)
        ? review.stored.roots[rootKey]
        : undefined;

      if (rootNodes) collectChangeIdsDeep(rootNodes, storyChanges);
    }
    for (const changeId of storyChanges) {
      if (mainChanges.has(changeId)) {
        diagnostics.push(
          docxLossyContent({
            feature: 'tracked-revision',
            message:
              'A tracked change spanning both the main document body and a header or footer exports as separate Word revisions.',
          })
        );
        break;
      }
    }
  }

  const rawReviewRecords = stripDroppedReviewRecords(
    filterAuthoredReviewRecords(review?.stored.records),
    droppedReviewPropertyKeys
  );
  const reviewRecords = buildScopedReviewRecords(
    rawReviewRecords,
    reviewBindings
  );

  return Object.freeze({
    diagnostics,
    mainStory,
    pendingCommentStories,
    pendingStoryRoots,
    quoteDiagnostics,
    renderedRoots,
    reviewBindings,
    reviewRecords,
  });
};
