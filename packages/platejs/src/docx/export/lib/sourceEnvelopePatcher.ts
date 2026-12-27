import type { BoundedDocxPackage } from '../../internal/docxPackage';
import {
  readRelationships,
  decodeXml,
  unionRootNamespaces,
} from '../../internal/packageParts';
import {
  dequal,
  type EditorDocumentValue,
} from '../../internal/plateAdapter.internal';
import type { DocxSourceLease } from '../../internal/source';
import {
  type DocxSourceBodyUnit,
  type DocxSourceEnvelope,
  hashDocxBlock,
} from '../../internal/sourceEnvelope';
import type { DocxComment, DocxDiagnostic } from '../../internal/types';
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
  wordElements,
  xmlChildElements,
} from '../../internal/xmlTree';
import type { CompiledDocxDocument } from './compileAst';
import type { BuiltOoxmlPackage } from './ooxmlBuilder';
import type { BuildOoxmlIdSeeds } from './ooxmlContext.internal';
import { finalizePatchedDocxPackage } from './sourcePackageFinalize.internal';
import {
  remapCommentIdsInElement,
  sanitizeNonReviewElement,
  stripReviewBookmarksFromElement,
  attachSectPrToElements,
  patchSectionLayoutOverrides,
} from './sourceXmlSanitize.internal';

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

const paragraphPropsEqual = (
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

const commentsOverlappingRange = (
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

const normalizeCommentForUnit = (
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

const indexGeneratedBlocksAndReviewBookmarks = (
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

const appendZeroBlockCarrierElements = (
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

const trySpliceCleanSourceUnit = (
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

const patchParagraphRunsInPlace = (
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

const buildDirtyUnitElements = (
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

type EnvelopePatchContext = Readonly<{
  built: BuiltOoxmlPackage;
  compiled: CompiledDocxDocument;
  currentComments: readonly DocxComment[];
  currentDocument: EditorDocumentValue;
  dirtyRevisionAuthors?: boolean;
  hasCommentsOption: boolean;
  hasMarginsOption: boolean;
  hasPageNumberOption: boolean;
  hasPageSizeOrOrientationOption: boolean;
  projection: 'accepted' | 'proposed' | 'review';
  sourcePackage: BoundedDocxPackage;
}>;

/**
 * Attempt atomic M-to-N OOXML envelope patching on a Transitional retained source.
 * Returns `null` when the source cannot safely be envelope-patched so the caller
 * falls back cleanly to standard overlay/regeneration.
 */
export const tryPatchDocxEnvelope = (
  lease: DocxSourceLease,
  ctx: EnvelopePatchContext
): Readonly<{
  diagnostics: readonly DocxDiagnostic[];
  entries: Map<string, Uint8Array>;
}> | null => {
  const { envelope } = lease;

  if (!envelope || envelope.isStrict || envelope.bodyUnits.length === 0) {
    return null;
  }

  const {
    built,
    compiled,
    currentComments,
    currentDocument,
    dirtyRevisionAuthors = false,
    hasCommentsOption,
    hasMarginsOption,
    hasPageNumberOption,
    hasPageSizeOrOrientationOption,
    projection,
    sourcePackage,
  } = ctx;

  const sourceMainPart = sourcePackage.mainDocumentPart;
  const sourceDocBytes = sourcePackage.entries.get(sourceMainPart);
  const generatedDocBytes = built.entries.get('word/document.xml');
  const sourceCtBytes = sourcePackage.entries.get('[Content_Types].xml');
  const generatedCtBytes = built.entries.get('[Content_Types].xml');
  const generatedRootRelsBytes = built.entries.get('_rels/.rels');
  const generatedDocRelsBytes = built.entries.get(
    'word/_rels/document.xml.rels'
  );

  if (
    !(
      sourceDocBytes &&
      generatedDocBytes &&
      sourceCtBytes &&
      generatedCtBytes &&
      generatedRootRelsBytes &&
      generatedDocRelsBytes
    )
  ) {
    return null;
  }

  const sourceDoc = parseXmlTree(decodeXml(sourceDocBytes));
  const generatedDoc = parseXmlTree(decodeXml(generatedDocBytes));
  const sourceBody = wordChild(sourceDoc.root, 'body');
  const generatedBody = wordChild(generatedDoc.root, 'body');

  if (!(sourceBody && generatedBody)) return null;

  const sourceBodyChildren = xmlChildElements(sourceBody);
  const lastSourceChild = sourceBodyChildren.at(-1);
  const hasFinalSourceSectPr = Boolean(
    lastSourceChild && isWordElement(lastSourceChild, 'sectPr')
  );
  const sourceContentChildren = hasFinalSourceSectPr
    ? sourceBodyChildren.slice(0, -1)
    : sourceBodyChildren;

  if (sourceContentChildren.some((child) => isWordElement(child, 'sectPr'))) {
    return null;
  }

  if (!unionRootNamespaces(sourceDoc.root, generatedDoc.root)) {
    return null;
  }

  const generatedBodyChildren = xmlChildElements(generatedBody);
  const generatedFinalSectPr = generatedBodyChildren.findLast((child) =>
    isWordElement(child, 'sectPr')
  );
  const generatedContentChildren = generatedBodyChildren.filter(
    (child) => !isWordElement(child, 'sectPr')
  );

  if (!generatedFinalSectPr) return null;

  const { generatedByMainIdx, reviewEndsByMainIdx, reviewStartsByMainIdx } =
    indexGeneratedBlocksAndReviewBookmarks(
      generatedContentChildren,
      built,
      compiled
    );

  const baselineById = new Map<
    string,
    Readonly<{ index: number; node: Record<string, unknown> }>
  >();

  lease.document.children.forEach((child, index) => {
    const rec = child as Record<string, unknown>;

    if (typeof rec.id === 'string' && rec.id.length > 0) {
      baselineById.set(rec.id, { index, node: rec });
    }
  });

  const unitByFirstBlockId = new Map<string, DocxSourceBodyUnit>();
  const zeroBlockCarriers: DocxSourceBodyUnit[] = [];

  for (const unit of envelope.bodyUnits) {
    if (unit.blockIds.length === 0) {
      zeroBlockCarriers.push(unit);
    } else {
      unitByFirstBlockId.set(unit.blockIds[0], unit);
    }
  }

  const compiledCommentIdBySourceId = new Map<string, number>();

  for (const item of compiled.comments) {
    compiledCommentIdBySourceId.set(item.comment.id, item.id);
  }
  const footnoteIdOffset = envelope.maxIds.footnoteId;
  const compiledFootnoteIds = new Set(
    compiled.footnotes.map((fn) => String(fn.id + footnoteIdOffset))
  );

  let nextReviewBookmarkId = built.nextBookmarkId;
  const reviewBookmarkIdByName = new Map<string, number>();
  const allocateReviewBookmarkId = (name: string): number => {
    let id = reviewBookmarkIdByName.get(name);

    if (id === undefined) {
      id = nextReviewBookmarkId;
      nextReviewBookmarkId += 1;
      reviewBookmarkIdByName.set(name, id);
    }

    return id;
  };

  const patchedBodyElements: XmlElement[] = [];
  const consumedUnits = new Set<DocxSourceBodyUnit>();
  const emittedCarriers = new Set<DocxSourceBodyUnit>();
  let lastMatchedXmlEnd = 0;
  let hadSurvivingBefore = false;
  let carrierCursor = 0;

  const flushCarriersUpTo = (xmlBoundary: number, hasFollowing: boolean) => {
    while (
      carrierCursor < zeroBlockCarriers.length &&
      zeroBlockCarriers[carrierCursor].xmlStart < lastMatchedXmlEnd
    ) {
      carrierCursor += 1;
    }
    while (carrierCursor < zeroBlockCarriers.length) {
      const carrier = zeroBlockCarriers[carrierCursor];

      if (carrier.xmlEnd > xmlBoundary) break;
      carrierCursor += 1;
      if (emittedCarriers.has(carrier)) continue;
      if (carrier.trailingSectPrXml) {
        if (hadSurvivingBefore) {
          emittedCarriers.add(carrier);
          appendZeroBlockCarrierElements(
            carrier,
            sourceContentChildren,
            projection,
            patchedBodyElements
          );
        }
      } else if (hadSurvivingBefore && hasFollowing) {
        emittedCarriers.add(carrier);
        appendZeroBlockCarrierElements(
          carrier,
          sourceContentChildren,
          projection,
          patchedBodyElements
        );
      }
    }
  };

  const currentChildren = currentDocument.children;
  let i = 0;

  while (i < currentChildren.length) {
    const rawNode = currentChildren[i] as Record<string, unknown>;
    const generatedForI = generatedByMainIdx.get(i);

    if (rawNode.type === 'footnoteDefinition' && !generatedForI) {
      i += 1;
      continue;
    }

    const nodeId = typeof rawNode.id === 'string' ? rawNode.id : null;
    const candidateUnit = nodeId ? unitByFirstBlockId.get(nodeId) : undefined;

    if (candidateUnit && !consumedUnits.has(candidateUnit)) {
      const unitLen = candidateUnit.blockIds.length;
      const contiguousMatch =
        i + unitLen <= currentChildren.length &&
        candidateUnit.blockIds.every((expectedId, k) => {
          const item = currentChildren[i + k] as Record<string, unknown>;

          return item.id === expectedId;
        });

      if (contiguousMatch) {
        flushCarriersUpTo(candidateUnit.xmlStart, true);
        consumedUnits.add(candidateUnit);

        const disclosureBlocked =
          candidateUnit.hasHiddenText ||
          (projection !== 'review' && candidateUnit.hasRevisions) ||
          (dirtyRevisionAuthors && candidateUnit.hasRevisions);

        const hashesClean = candidateUnit.blockIds.every(
          (_id, k) =>
            hashDocxBlock(currentChildren[i + k]) ===
            candidateUnit.blockHashes[k]
        );

        const baselineFirst = baselineById.get(candidateUnit.blockIds[0]);
        const currentUnitComments = commentsOverlappingRange(
          currentComments,
          i,
          i + unitLen
        );
        const baselineUnitComments = baselineFirst
          ? commentsOverlappingRange(
              lease.comments,
              baselineFirst.index,
              baselineFirst.index + unitLen
            )
          : [];
        const commentsClean = candidateUnit.hasComments
          ? hasCommentsOption &&
            baselineFirst !== undefined &&
            dequal(
              currentUnitComments.map((c) => normalizeCommentForUnit(c, i)),
              baselineUnitComments.map((c) =>
                normalizeCommentForUnit(c, baselineFirst.index)
              )
            ) &&
            currentUnitComments.every((c) =>
              compiledCommentIdBySourceId.has(c.id)
            )
          : currentUnitComments.length === 0;

        const footnotesClean = candidateUnit.footnoteIds.every((fnId) =>
          compiledFootnoteIds.has(fnId)
        );

        const unitHasMultiBlockReviewBookmarks =
          unitLen > 1 &&
          candidateUnit.blockIds.some(
            (_id, k) =>
              (reviewStartsByMainIdx.get(i + k)?.length ?? 0) > 0 ||
              (reviewEndsByMainIdx.get(i + k)?.length ?? 0) > 0
          );

        if (
          hashesClean &&
          !disclosureBlocked &&
          commentsClean &&
          footnotesClean &&
          !unitHasMultiBlockReviewBookmarks &&
          trySpliceCleanSourceUnit(
            candidateUnit,
            sourceContentChildren,
            compiledCommentIdBySourceId,
            reviewStartsByMainIdx.get(i) ?? [],
            reviewEndsByMainIdx.get(i) ?? [],
            allocateReviewBookmarkId,
            patchedBodyElements
          )
        ) {
          lastMatchedXmlEnd = Math.max(lastMatchedXmlEnd, candidateUnit.xmlEnd);
          hadSurvivingBefore = true;
          i += unitLen;
          continue;
        }

        if (
          candidateUnit.patchableParagraph &&
          unitLen === 1 &&
          !disclosureBlocked &&
          generatedForI?.length === 1 &&
          isWordElement(generatedForI[0], 'p') &&
          paragraphPropsEqual(baselineFirst?.node, rawNode)
        ) {
          patchedBodyElements.push(
            patchParagraphRunsInPlace(
              sourceContentChildren[candidateUnit.xmlStart],
              generatedForI[0],
              projection
            )
          );
          lastMatchedXmlEnd = Math.max(lastMatchedXmlEnd, candidateUnit.xmlEnd);
          hadSurvivingBefore = true;
          i += 1;
          continue;
        }

        patchedBodyElements.push(
          ...buildDirtyUnitElements(
            candidateUnit,
            i,
            generatedByMainIdx,
            projection
          )
        );
        lastMatchedXmlEnd = Math.max(lastMatchedXmlEnd, candidateUnit.xmlEnd);
        hadSurvivingBefore = true;
        i += unitLen;
        continue;
      }
    }

    for (const genEl of generatedForI ?? []) {
      patchedBodyElements.push(xmlCloneElement(genEl));
    }
    if ((generatedForI?.length ?? 0) > 0) {
      hadSurvivingBefore = true;
    }
    i += 1;
  }

  flushCarriersUpTo(sourceContentChildren.length, false);

  if (patchedBodyElements.length === 0) {
    patchedBodyElements.push(xmlCreateElement('w:p', WORD_MAIN_NAMESPACE));
  }

  const finalSectPr =
    hasFinalSourceSectPr && lastSourceChild
      ? xmlCloneElement(lastSourceChild)
      : xmlCloneElement(generatedFinalSectPr);

  if (projection !== 'review') {
    sanitizeNonReviewElement(finalSectPr, projection);
  }
  patchedBodyElements.push(finalSectPr);

  sourceBody.children.length = 0;
  for (const el of patchedBodyElements) {
    xmlAppendChild(sourceBody, el);
  }

  if (hasPageSizeOrOrientationOption || hasMarginsOption) {
    for (const sectPr of wordElements(sourceDoc, 'sectPr')) {
      patchSectionLayoutOverrides(sectPr, generatedFinalSectPr, {
        margins: hasMarginsOption,
        pageSizeOrOrientation: hasPageSizeOrOrientationOption,
      });
    }
  }

  return finalizePatchedDocxPackage({
    built,
    compiled,
    finalSectPr,
    generatedCtBytes,
    generatedRootRelsBytes,
    hasPageNumberOption,
    projection,
    sourceCtBytes,
    sourceDoc,
    sourceMainPart,
    sourcePackage,
  });
};
