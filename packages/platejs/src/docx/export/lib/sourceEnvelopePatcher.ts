import type { BoundedDocxPackage } from '../../internal/docxPackage';
import { decodeXml } from '../../internal/packageParts';
import {
  dequal,
  type EditorDocumentValue,
} from '../../internal/plateAdapter.internal';
import type { DocxSourceLease } from '../../internal/source';
import {
  hashDocxBlock,
  type DocxSourceBodyUnit,
} from '../../internal/sourceEnvelope';
import type { DocxComment, DocxDiagnostic } from '../../internal/types';
import {
  isWordElement,
  parseXmlTree,
  WORD_MAIN_NAMESPACE,
  wordChild,
  wordElements,
  xmlAppendChild,
  xmlChildElements,
  xmlCloneElement,
  xmlCreateElement,
  type XmlElement,
} from '../../internal/xmlTree';
import type { CompiledDocxDocument } from './compileAst';
import type { BuiltOoxmlPackage } from './ooxmlBuilder';
import { unionRootNamespaces } from './opcRelationships.internal';
import {
  appendZeroBlockCarrierElements,
  buildDirtyUnitElements,
  commentsOverlappingRange,
  computeDocxIdSeeds,
  indexGeneratedBlocksAndReviewBookmarks,
  normalizeCommentForUnit,
  paragraphPropsEqual,
  patchParagraphRunsInPlace,
  trySpliceCleanSourceUnit,
} from './sourceEnvelopeSeeds.internal';
import { finalizePatchedDocxPackage } from './sourcePackageFinalize.internal';
import { sanitizeNonReviewElement } from './sourceXmlReviewStrip.internal';
import { patchSectionLayoutOverrides } from './sourceXmlSanitize.internal';

export { computeDocxIdSeeds };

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
