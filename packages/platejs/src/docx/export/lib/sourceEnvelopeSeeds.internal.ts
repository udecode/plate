import type { BoundedDocxPackage } from '../../internal/docxPackage';
import { readRelationships } from '../../internal/packageParts';
import { dequal } from '../../internal/plateAdapter.internal';
import type {
  DocxSourceBodyUnit,
  DocxSourceEnvelope,
} from '../../internal/sourceEnvelope';
import type { DocxComment } from '../../internal/types';
import {
  isWordElement,
  parseXmlTree,
  WORD_MAIN_NAMESPACE,
  wordChild,
  xmlAppendChild,
  xmlAttr,
  xmlCloneElement,
  xmlCreateElement,
  type XmlElement,
} from '../../internal/xmlTree';
import type { CompiledDocxDocument } from './compileAst';
import type { BuiltOoxmlPackage } from './ooxmlBuilder';
import type { BuildOoxmlIdSeeds } from './ooxmlContext.internal';
import {
  remapCommentIdsInElement,
  sanitizeNonReviewElement,
  stripReviewBookmarksFromElement,
} from './sourceXmlReviewStrip.internal';
import { attachSectPrToElements } from './sourceXmlSanitize.internal';

/** Compute disjoint ID seeds strictly above all numeric IDs in a retained source package. */
export const computeDocxIdSeeds = (
  sourcePackage: BoundedDocxPackage,
  envelope: DocxSourceEnvelope
): BuildOoxmlIdSeeds => {
  const maxRelNumFor = (partName: string, floor: number): number => {
    let maxNum = floor;

    for (const rel of readRelationships(sourcePackage.entries, partName)) {
      const match = /^rId(\d+)$/i.exec(rel.id);

      if (match) {
        const parsed = Number.parseInt(match[1], 10);

        if (Number.isSafeInteger(parsed) && parsed > maxNum) {
          maxNum = parsed;
        }
      }
    }

    return maxNum;
  };

  const maxRelNum = maxRelNumFor(sourcePackage.mainDocumentPart, 6);
  const partRelIdOffsets = new Map<string, number>();
  let commentRelIdOffset = 0;
  let footnoteRelIdOffset = 0;

  for (const partName of sourcePackage.entries.keys()) {
    const lower = partName.toLowerCase();

    if (!lower.startsWith('word/') || lower.includes('/_rels/')) continue;
    const partMax = maxRelNumFor(partName, 0);

    if (partMax === 0) continue;
    if (lower === 'word/comments.xml') {
      commentRelIdOffset = Math.max(commentRelIdOffset, partMax);
    } else if (lower === 'word/footnotes.xml') {
      footnoteRelIdOffset = Math.max(footnoteRelIdOffset, partMax);
    } else if (lower !== sourcePackage.mainDocumentPart.toLowerCase()) {
      partRelIdOffsets.set(
        lower,
        Math.max(partRelIdOffsets.get(lower) ?? 0, partMax)
      );
    }
  }

  const maxAnnotationId = Math.max(
    envelope.maxIds.bookmarkId,
    envelope.maxIds.commentId,
    envelope.maxIds.revisionId
  );

  return Object.freeze({
    abstractNumId: envelope.maxIds.abstractNumId,
    bookmarkId: maxAnnotationId,
    commentRelIdOffset,
    docPrId: envelope.maxIds.docPrId,
    footnoteId: envelope.maxIds.footnoteId,
    footnoteRelIdOffset,
    mediaPaths: new Set(
      [...sourcePackage.entries.keys()].map((part) => part.toLowerCase())
    ),
    numId: envelope.maxIds.numId,
    partRelIdOffsets,
    relIdOffset: maxRelNum,
    revisionId: maxAnnotationId,
  });
};

export const paragraphPropsEqual = (
  baseline: Record<string, unknown> | undefined,
  current: Record<string, unknown> | undefined
): boolean => {
  if (!(baseline && current)) return false;
  const strip = (node: Record<string, unknown>) => {
    const out: Record<string, unknown> = {};

    for (const [key, value] of Object.entries(node)) {
      if (key === 'children' || key === 'id' || value === undefined) continue;
      out[key] = value;
    }

    return out;
  };

  return dequal(strip(baseline), strip(current));
};

export const commentsOverlappingRange = (
  comments: readonly DocxComment[],
  fromIdx: number,
  toIdxExclusive: number
): readonly DocxComment[] =>
  comments.filter((comment) => {
    const range = comment.target?.range;

    if (!range) return false;
    const startIdx = range.anchor.path[0] ?? -1;
    const endIdx = range.focus.path[0] ?? -1;
    const lo = Math.min(startIdx, endIdx);
    const hi = Math.max(startIdx, endIdx);

    return hi >= fromIdx && lo < toIdxExclusive;
  });

export const normalizeCommentForUnit = (
  comment: DocxComment,
  unitStartIdx: number
) => ({
  author: comment.author,
  body: comment.body,
  createdAt: comment.createdAt,
  durableId: comment.durableId,
  id: comment.id,
  parentId: comment.parentId,
  ...(comment.reactions ? { reactions: comment.reactions } : {}),
  resolved: comment.resolved,
  target: comment.target
    ? {
        anchor: {
          offset: comment.target.range.anchor.offset,
          path: [
            (comment.target.range.anchor.path[0] ?? 0) - unitStartIdx,
            ...comment.target.range.anchor.path.slice(1),
          ],
        },
        focus: {
          offset: comment.target.range.focus.offset,
          path: [
            (comment.target.range.focus.path[0] ?? 0) - unitStartIdx,
            ...comment.target.range.focus.path.slice(1),
          ],
        },
      }
    : null,
});

export const indexGeneratedBlocksAndReviewBookmarks = (
  generatedContentChildren: readonly XmlElement[],
  built: BuiltOoxmlPackage,
  compiled: CompiledDocxDocument
) => {
  const generatedByMainIdx = new Map<number, XmlElement[]>();

  for (let k = 0; k < generatedContentChildren.length; k += 1) {
    const mainIdx = built.bodyChildMainBlockIndices[k];

    if (mainIdx === null || mainIdx === undefined) continue;
    let list = generatedByMainIdx.get(mainIdx);

    if (!list) {
      list = [];
      generatedByMainIdx.set(mainIdx, list);
    }
    list.push(generatedContentChildren[k]);
  }

  const reviewStartsByMainIdx = new Map<number, string[]>();
  const reviewEndsByMainIdx = new Map<number, string[]>();

  for (const block of compiled.blocks) {
    if (block.mainBlockIndex === undefined) continue;
    if (block.reviewBlockStart?.length) {
      const existing = reviewStartsByMainIdx.get(block.mainBlockIndex) ?? [];

      existing.push(...block.reviewBlockStart);
      reviewStartsByMainIdx.set(block.mainBlockIndex, existing);
    }
    if (block.reviewBlockEnd?.length) {
      const existing = reviewEndsByMainIdx.get(block.mainBlockIndex) ?? [];

      existing.push(...block.reviewBlockEnd);
      reviewEndsByMainIdx.set(block.mainBlockIndex, existing);
    }
  }

  return { generatedByMainIdx, reviewEndsByMainIdx, reviewStartsByMainIdx };
};

export const appendZeroBlockCarrierElements = (
  carrier: DocxSourceBodyUnit,
  sourceContentChildren: readonly XmlElement[],
  projection: 'accepted' | 'proposed' | 'review',
  patchedBodyElements: XmlElement[]
): void => {
  const disclosureBlocked =
    carrier.hasHiddenText || (projection !== 'review' && carrier.hasRevisions);

  if (carrier.trailingSectPrXml && disclosureBlocked) {
    const sectPr = parseXmlTree(carrier.trailingSectPrXml).root;

    if (projection !== 'review') {
      sanitizeNonReviewElement(sectPr, projection);
    }
    patchedBodyElements.push(
      xmlCreateElement(
        'w:p',
        WORD_MAIN_NAMESPACE,
        [],
        [xmlCreateElement('w:pPr', WORD_MAIN_NAMESPACE, [], [sectPr])]
      )
    );

    return;
  }

  if (disclosureBlocked) return;

  for (const srcEl of sourceContentChildren.slice(
    carrier.xmlStart,
    carrier.xmlEnd
  )) {
    const clone = xmlCloneElement(srcEl);

    stripReviewBookmarksFromElement(clone);
    patchedBodyElements.push(clone);
  }
};

export const trySpliceCleanSourceUnit = (
  candidateUnit: DocxSourceBodyUnit,
  sourceContentChildren: readonly XmlElement[],
  compiledCommentIdBySourceId: ReadonlyMap<string, number>,
  reviewStarts: readonly string[],
  reviewEnds: readonly string[],
  allocateReviewBookmarkId: (name: string) => number,
  patchedBodyElements: XmlElement[]
): boolean => {
  const clones = sourceContentChildren
    .slice(candidateUnit.xmlStart, candidateUnit.xmlEnd)
    .map((el) => xmlCloneElement(el));

  for (const clone of clones) {
    stripReviewBookmarksFromElement(clone);
    if (
      candidateUnit.hasComments &&
      !remapCommentIdsInElement(clone, compiledCommentIdBySourceId)
    ) {
      return false;
    }
  }
  for (const name of reviewStarts) {
    patchedBodyElements.push(
      xmlCreateElement('w:bookmarkStart', WORD_MAIN_NAMESPACE, [
        xmlAttr(
          'w:id',
          String(allocateReviewBookmarkId(name)),
          WORD_MAIN_NAMESPACE
        ),
        xmlAttr('w:name', name, WORD_MAIN_NAMESPACE),
      ])
    );
  }
  patchedBodyElements.push(...clones);
  for (const name of reviewEnds) {
    patchedBodyElements.push(
      xmlCreateElement('w:bookmarkEnd', WORD_MAIN_NAMESPACE, [
        xmlAttr(
          'w:id',
          String(allocateReviewBookmarkId(name)),
          WORD_MAIN_NAMESPACE
        ),
      ])
    );
  }

  return true;
};

export const patchParagraphRunsInPlace = (
  sourceParagraph: XmlElement,
  generatedParagraph: XmlElement,
  projection: 'accepted' | 'proposed' | 'review'
): XmlElement => {
  const srcP = xmlCloneElement(sourceParagraph);
  const srcPPr = wordChild(srcP, 'pPr');

  if (srcPPr && projection !== 'review') {
    sanitizeNonReviewElement(srcPPr, projection);
  }
  for (const child of [...srcP.children]) {
    if (child !== srcPPr) {
      srcP.children.splice(srcP.children.indexOf(child), 1);
    }
  }
  for (const child of generatedParagraph.children) {
    if (child.kind === 'element' && !isWordElement(child, 'pPr')) {
      xmlAppendChild(srcP, xmlCloneElement(child));
    }
  }

  return srcP;
};

export const buildDirtyUnitElements = (
  candidateUnit: DocxSourceBodyUnit,
  startIdx: number,
  generatedByMainIdx: ReadonlyMap<number, XmlElement[]>,
  projection: 'accepted' | 'proposed' | 'review'
): XmlElement[] => {
  const emitted: XmlElement[] = [];

  for (let k = 0; k < candidateUnit.blockIds.length; k += 1) {
    for (const genEl of generatedByMainIdx.get(startIdx + k) ?? []) {
      emitted.push(xmlCloneElement(genEl));
    }
  }
  if (candidateUnit.trailingSectPrXml) {
    const sectPr = parseXmlTree(candidateUnit.trailingSectPrXml).root;

    if (projection !== 'review') {
      sanitizeNonReviewElement(sectPr, projection);
    }
    attachSectPrToElements(emitted, sectPr);
  }

  return emitted;
};
