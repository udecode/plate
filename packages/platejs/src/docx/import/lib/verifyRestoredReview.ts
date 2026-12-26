import { projectAuthoredDocument } from '../../../authored/projection-document';
import type { DocxImportNodeKind } from '../../internal/docxMappingTypes.internal';
import {
  type CompiledEditorSchema,
  type createPluginFormatOperationContext,
  type EditorDocumentValue,
  type EditorStateSchemaApi,
  type NativeAuthoredDocumentCapability,
  stripMovedStandingDocument,
  type Value,
} from '../../internal/plateAdapter.internal';
import {
  createReviewNodeAdmitter,
  type ElementDecoderEntry,
} from './verifyReviewAdmission.internal';
import {
  collectAuthoredAuthors,
  collectAuthorEditSegments,
  collectReserveNodes,
  dualSegmentsBacked,
  reserveNodeHasUnbackedContent,
  segmentsOrderedInText,
} from './verifyReviewAuthorSegments.internal';
import { createReviewTreeMatcher } from './verifyReviewMatcher.internal';
import { createReviewTreeNormalizer } from './verifyReviewNormalize';
import {
  admitsZeroRevisionRecords,
  hasPendingMarks,
  verifyReviewRecordInvariants,
} from './verifyReviewRecords.internal';
import { forEachReserveRecordNode } from './verifyReviewShared.internal';

export type { ElementDecoderEntry } from './verifyReviewAdmission.internal';

type FormatOperationContext = ReturnType<
  ReturnType<typeof createPluginFormatOperationContext>
>;

export type VerifyRestoredReviewContext = Readonly<{
  authored: NativeAuthoredDocumentCapability | undefined;
  compiled: CompiledEditorSchema;
  defaultBlockType: string;
  droppedDocxPropertyKeys: ReadonlySet<string>;
  editorSchema: EditorStateSchemaApi;
  elementDecoders: ReadonlyMap<DocxImportNodeKind, ElementDecoderEntry[]>;
  generated: Readonly<{
    element: ReadonlySet<string>;
    text: ReadonlySet<string>;
  }>;
  readFormatContext: (ownerName: string) => FormatOperationContext;
}>;

const verifyReviewAuthorInvariants = <V extends Value>({
  editorSchema,
  hasWordRevisions,
  nativeRawReview,
  nativeReview,
  resolveAuthorName,
  review,
  wordRevisionAuthors,
}: Readonly<{
  editorSchema: EditorStateSchemaApi;
  hasWordRevisions: boolean;
  nativeRawReview: EditorDocumentValue<V>;
  nativeReview: EditorDocumentValue<V>;
  resolveAuthorName: (userId: string) => string;
  review: EditorDocumentValue<V>;
  wordRevisionAuthors: ReadonlySet<string>;
}>): boolean => {
  const reviewAuthorText = collectAuthorEditSegments(
    review.children,
    editorSchema,
    resolveAuthorName
  );

  if (hasWordRevisions) {
    const nativeAuthors = collectAuthoredAuthors(
      nativeRawReview.children,
      new Set()
    );

    for (const author of wordRevisionAuthors) {
      nativeAuthors.add(author);
    }
    const reviewAuthors = collectAuthoredAuthors(
      review.children,
      new Set(['joined', 'moved'])
    );

    for (const author of reviewAuthors) {
      if (!nativeAuthors.has(resolveAuthorName(author))) return false;
    }

    const nativeAuthorText = collectAuthorEditSegments(
      nativeRawReview.children,
      editorSchema
    );
    const segmentPairs: ReadonlyArray<
      readonly [ReadonlyMap<string, string[]>, ReadonlyMap<string, string[]>]
    > = [
      [reviewAuthorText.ins, nativeAuthorText.ins],
      [reviewAuthorText.del, nativeAuthorText.del],
      [reviewAuthorText.dual, nativeAuthorText.dual],
      [reviewAuthorText.formatText, nativeAuthorText.touchedText],
    ];

    for (const [reviewMap, nativeMap] of segmentPairs) {
      for (const [key, segments] of reviewMap) {
        if (
          !segmentsOrderedInText(segments, (nativeMap.get(key) ?? []).join(''))
        ) {
          return false;
        }
      }
    }
    for (const [voidKey, count] of reviewAuthorText.voids) {
      let nativeCount = nativeAuthorText.voids.get(voidKey) ?? 0;

      if (nativeCount < count) {
        const [author, kind, nodeType] = voidKey.split('\0');

        if (kind === 'format') {
          nativeCount += Math.min(
            nativeAuthorText.voids.get(`${author}\0insert\0${nodeType}`) ?? 0,
            nativeAuthorText.voids.get(`${author}\0delete\0${nodeType}`) ?? 0
          );
        }
      }
      if (nativeCount < count) return false;
    }
  }

  const reviewDual = reviewAuthorText.dualContent;
  const nativeDual = collectAuthorEditSegments(
    nativeReview.children,
    editorSchema
  ).dualContent;

  if (
    reviewDual.text.length > nativeDual.text.length ||
    !dualSegmentsBacked(reviewDual.segments, nativeDual.segments) ||
    reviewDual.blocks > nativeDual.blocks
  ) {
    return false;
  }

  return !collectReserveNodes(review.children, review.records).some((node) =>
    reserveNodeHasUnbackedContent(node, editorSchema)
  );
};

export const verifyRestoredReviewDocument = <V extends Value>(
  ctx: VerifyRestoredReviewContext,
  review: EditorDocumentValue<V>,
  proposed: EditorDocumentValue<V>,
  nativeReview: EditorDocumentValue<V>,
  nativeRawReview: EditorDocumentValue<V>,
  wordRevisionAuthors: ReadonlySet<string>,
  hasUnbackedPendingMarks: boolean,
  hasReviewBindings: boolean,
  resolveAuthorName: (userId: string) => string = (userId) => userId
): boolean => {
  const {
    authored,
    compiled,
    defaultBlockType,
    droppedDocxPropertyKeys,
    editorSchema,
    elementDecoders,
    generated,
    readFormatContext,
  } = ctx;

  if (hasUnbackedPendingMarks) return false;

  const project = (
    doc: EditorDocumentValue,
    projection: 'accepted' | 'proposed'
  ) =>
    authored
      ? authored.projectDecided(doc, projection, compiled)
      : projectAuthoredDocument(stripMovedStandingDocument(doc), {
          projection,
        });

  const projectedProposed = project(review, 'proposed');
  const projectedAccepted = project(review, 'accepted');
  const nativeAccepted = project(nativeReview, 'accepted');

  if (!projectedProposed.ok || !projectedAccepted.ok || !nativeAccepted.ok) {
    return false;
  }

  const fittedProposedDoc = editorSchema.fitDocument(
    projectedProposed.document
  );
  const fittedAcceptedDoc = editorSchema.fitDocument(
    projectedAccepted.document
  );
  const fittedNativeAccepted = editorSchema.fitDocument(
    nativeAccepted.document
  ).children;

  const admitsReviewNodes = createReviewNodeAdmitter({
    defaultBlockType,
    droppedDocxPropertyKeys,
    elementDecoders,
    nativeReviewChildren: nativeReview.children,
    readFormatContext,
  });

  if (
    !admitsReviewNodes(review.children) ||
    !admitsReviewNodes(fittedProposedDoc.children) ||
    !admitsReviewNodes(fittedAcceptedDoc.children) ||
    !forEachReserveRecordNode(review.records, (node) =>
      admitsReviewNodes([node])
    )
  ) {
    return false;
  }

  const hasWordRevisions = hasPendingMarks(nativeReview.children);

  if (
    !hasWordRevisions &&
    (hasReviewBindings ||
      hasPendingMarks(review.children) ||
      !admitsZeroRevisionRecords(review.records))
  ) {
    return false;
  }

  if (
    !verifyReviewRecordInvariants(review.children, review.records) ||
    !verifyReviewAuthorInvariants({
      editorSchema,
      hasWordRevisions,
      nativeRawReview,
      nativeReview,
      resolveAuthorName,
      review,
      wordRevisionAuthors,
    })
  ) {
    return false;
  }

  const treesMatch = createReviewTreeMatcher(
    createReviewTreeNormalizer({
      defaultBlockType,
      editorSchema,
      generated,
      imageDecoders: elementDecoders.get('blockImage') ?? [],
    })
  );

  return (
    treesMatch(
      fittedProposedDoc.children,
      proposed.children,
      false,
      hasWordRevisions
    ) &&
    treesMatch(
      fittedAcceptedDoc.children,
      fittedNativeAccepted,
      hasWordRevisions,
      hasWordRevisions
    )
  );
};
