import {
  docxLossyContent,
  docxPropertyDropped,
} from '../../internal/diagnostics';
import type { BoundedDocxPackage } from '../../internal/docxPackage';
import type { DocxContentTypeIndex } from '../../internal/packageParts';
import type { Value } from '../../internal/plateAdapter.internal';
import type {
  createDocxNumberingResolver,
  readDocxNumbering,
} from '../../internal/readDocxNumbering';
import type {
  DocxDiagnostic,
  DocxErrorDiagnostic,
  DocxImportLimits,
} from '../../internal/types';
import type { XmlDocument, XmlElement } from '../../internal/xmlTree';
import { failed } from './importDocxHelpers.internal';
import type {
  DocxImportFailure,
  DocxImportTarget,
  DroppedPropertiesMap,
} from './importDocxTypes.internal';
import type { readPartImages, ResolvedDocxParts } from './opcRelationships';
import { readWordStory } from './readWordDocument';
import type { DocxImportImageBudget } from './readWordTypes';
import type { DecodedStoryResult } from './reviewRestore';
import type { WordStyleIndex } from './wordStyles';

export type DocxPackageDecodeContext<V extends Value> = Readonly<{
  consumedInventoryByPart: Map<string, Set<number>>;
  diagnostics: DocxDiagnostic[];
  limits: DocxImportLimits;
  numberingDoc: XmlDocument | undefined;
  numberingResolver: ReturnType<typeof createDocxNumberingResolver>;
  parts: ResolvedDocxParts;
  pkg: BoundedDocxPackage;
  revisionBudget: { count: number; limitHit: boolean };
  styleIndex: WordStyleIndex;
  stylesDoc: XmlDocument | undefined;
  target: DocxImportTarget<V>;
}>;

export const emitDroppedProperties = (
  diagnostics: DocxDiagnostic[],
  dropped: DroppedPropertiesMap,
  part: string
): void => {
  for (const [feature, { count, message }] of dropped) {
    diagnostics.push(docxPropertyDropped({ count, feature, message, part }));
  }
};

export type SecondaryStoryDecodeOptions = Readonly<{
  allowImages?: boolean;
  allowReviewMode?: boolean;
  contentTypes?: DocxContentTypeIndex;
  droppedProperties?: DroppedPropertiesMap;
  element: XmlElement;
  flattenedRevisionMessage: string;
  flushDroppedProperties?: boolean;
  hyperlinks: ReadonlyMap<string, string>;
  imageBudget?: DocxImportImageBudget;
  images?: ReturnType<typeof readPartImages>;
  isCommentsStory?: boolean;
  numbering: ReturnType<typeof readDocxNumbering>;
  part: string;
}>;

export type SecondaryStoryDecodeResult =
  | Readonly<{ failure: DocxImportFailure; ok: false }>
  | Readonly<{
      decoded: DecodedStoryResult;
      droppedProperties: DroppedPropertiesMap;
      ok: true;
      usedReviewMode: boolean;
    }>;

export const decodeSecondaryWordStory = <V extends Value>(
  pkgCtx: DocxPackageDecodeContext<V>,
  input: SecondaryStoryDecodeOptions
): SecondaryStoryDecodeResult => {
  const {
    consumedInventoryByPart,
    diagnostics,
    limits,
    numberingResolver,
    pkg,
    revisionBudget,
    styleIndex,
    target,
  } = pkgCtx;
  const {
    allowImages = false,
    allowReviewMode = false,
    contentTypes,
    element,
    flattenedRevisionMessage,
    flushDroppedProperties = false,
    hyperlinks,
    imageBudget,
    images,
    isCommentsStory = false,
    numbering,
    part,
  } = input;

  const story = readWordStory(element, {
    ...(allowImages ? { allowImages: true, entries: pkg.entries } : {}),
    ...(contentTypes ? { contentTypes } : {}),
    hyperlinks,
    ...(imageBudget ? { imageBudget } : {}),
    ...(images ? { images } : {}),
    limits,
    numbering,
    part,
    preserveMentions: target.hasMention,
    preserveTableStyles: target.hasTable,
    preserveWordFields: target.hasWordField,
    resolveListItem: numberingResolver.forProperties,
    revisionBudget,
    styles: styleIndex,
  });

  let consumed = consumedInventoryByPart.get(part);

  if (!consumed && story.consumedInventoryStarts.size > 0) {
    consumed = new Set();
    consumedInventoryByPart.set(part, consumed);
  }
  if (consumed) {
    for (const start of story.consumedInventoryStarts) {
      consumed.add(start);
    }
  }

  const storyError = story.diagnostics.find(
    (diagnostic): diagnostic is DocxErrorDiagnostic =>
      diagnostic.severity === 'error'
  );

  if (storyError) {
    return {
      failure: failed(
        storyError,
        [...diagnostics, ...story.diagnostics].filter(
          (diagnostic) => diagnostic !== storyError
        )
      ),
      ok: false,
    };
  }

  diagnostics.push(...story.diagnostics);

  const usedReviewMode = Boolean(
    allowReviewMode && story.revisions.length > 0 && target.hasAuthored
  );

  if (story.revisions.length > 0 && !usedReviewMode) {
    diagnostics.push(
      docxLossyContent({
        feature: 'tracked-revision',
        message: flattenedRevisionMessage,
        part,
      })
    );
  }

  const dropped: DroppedPropertiesMap =
    input.droppedProperties ??
    new Map<string, { count: number; message: string }>();

  for (const [feature, count] of story.droppedProperties) {
    const existing = dropped.get(feature);

    dropped.set(feature, {
      count: (existing?.count ?? 0) + count,
      message: existing?.message ?? `DOCX ${feature} formatting was omitted.`,
    });
  }

  if (!consumed) {
    consumed = new Set();
    consumedInventoryByPart.set(part, consumed);
  }

  const decoded = target.decodeStory(story.blocks, {
    consumedInventoryStarts: consumed,
    diagnostics,
    droppedProperties: dropped,
    ...(isCommentsStory ? { isCommentsStory: true } : {}),
    mode: usedReviewMode ? 'review' : 'proposed',
    part,
    revisions: story.revisions,
    selectedRevisionIds: new Set(story.revisions.map((r) => r.id)),
  });

  if (flushDroppedProperties) {
    emitDroppedProperties(diagnostics, dropped, part);
  }

  return {
    decoded,
    droppedProperties: dropped,
    ok: true,
    usedReviewMode,
  };
};
