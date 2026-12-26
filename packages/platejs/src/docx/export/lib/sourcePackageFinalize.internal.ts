import type { BoundedDocxPackage } from '../../internal/docxPackage';
import {
  decodeXml,
  encodeXml,
  readContentTypes,
  readRelationships,
  relationshipPartFor,
} from '../../internal/packageParts';
import { collectHiddenStyleInfo } from '../../internal/sourceEnvelope';
import type { DocxDiagnostic } from '../../internal/types';
import {
  parseXmlTree,
  serializeXmlTree,
  type XmlDocument,
  type XmlElement,
} from '../../internal/xmlTree';
import type { CompiledDocxDocument } from './compileAst';
import type { BuiltOoxmlPackage } from './ooxmlBuilder';
import { FOOTER_FILE_NAME } from './ooxmlPageContext.internal';
import {
  attachFinalReviewPart,
  buildPrunedContentTypesXml,
  collectMainPartsMatching,
  createRelationshipsDoc,
} from './opcPackageAssembly';
import {
  createOmissionDiagnoser,
  relTypeLocal,
} from './opcRelationships.internal';
import {
  copyFilteredEndnotesPart,
  copyGeneratedDocRels,
  copyPreservedCorePart,
  PRESERVED_CORE_REL_TYPES,
  pruneDanglingNotePrFromSettings,
  REGENERATED_REL_TYPES,
  type DocFinalizeState,
} from './sourceFinalizeParts.internal';
import {
  carrySafeRootParts,
  copySourceRelationship,
  finalizePreservedPackageTail,
  resolveNonCollidingFooterTarget,
} from './sourceOpcShared.internal';
import {
  collectBookmarkNamesFromElement,
  collectEndnoteIdsFromElement,
  collectRelIdsFromElement,
} from './sourceXmlReviewStrip.internal';
import {
  applyGeneratedFooterToSection,
  sourceHasEvenAndOddHeaders,
} from './sourceXmlSanitize.internal';

type FinalizePatchedPackageInput = Readonly<{
  built: BuiltOoxmlPackage;
  compiled: CompiledDocxDocument;
  finalSectPr: XmlElement;
  generatedCtBytes: Uint8Array;
  generatedRootRelsBytes: Uint8Array;
  hasPageNumberOption: boolean;
  projection: 'accepted' | 'proposed' | 'review';
  sourceCtBytes: Uint8Array;
  sourceDoc: XmlDocument;
  sourceMainPart: string;
  sourcePackage: BoundedDocxPackage;
}>;

export const finalizePatchedDocxPackage = (
  input: FinalizePatchedPackageInput
): Readonly<{
  diagnostics: readonly DocxDiagnostic[];
  entries: Map<string, Uint8Array>;
}> | null => {
  const {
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
  } = input;

  const sourceContentTypes = readContentTypes(sourceCtBytes);
  const generatedContentTypes = readContentTypes(generatedCtBytes);
  const { diagnose, diagnostics } = createOmissionDiagnoser();
  const ctx: DocFinalizeState = {
    copiedContentTypes: new Map<string, string>(),
    copiedParts: new Set<string>(),
    diagnose,
    finalDocRelsDoc: createRelationshipsDoc(),
    finalEntries: new Map<string, Uint8Array>(),
    hiddenStyles: collectHiddenStyleInfo(sourcePackage),
    projection,
    sourceContentTypes,
    sourceEntries: sourcePackage.entries,
    usedDocRelIds: new Set<string>(),
  };

  const generatedDocRels = readRelationships(
    built.entries,
    'word/document.xml'
  );
  const generatedFooterRel = generatedDocRels.find(
    (rel) =>
      !rel.external &&
      relTypeLocal(rel.type) === 'footer' &&
      rel.targetPart?.toLowerCase().includes(FOOTER_FILE_NAME.toLowerCase())
  );

  let activeFooterPart = generatedFooterRel?.targetPart;
  let activeFooterTarget = generatedFooterRel?.target;

  if (activeFooterPart) {
    const renamed = resolveNonCollidingFooterTarget(
      sourcePackage.entries,
      built.entries,
      activeFooterPart
    );

    if (renamed) {
      activeFooterTarget = renamed;
      activeFooterPart = `word/${renamed}`;
    }
  }

  const sourceMainRels = readRelationships(
    sourcePackage.entries,
    sourceMainPart
  );
  const displacedFooterParts = new Set<string>();

  if (hasPageNumberOption && generatedFooterRel && activeFooterPart) {
    const displacedIds = applyGeneratedFooterToSection(
      finalSectPr,
      generatedFooterRel.id,
      sourceHasEvenAndOddHeaders(sourcePackage.entries, sourceMainPart)
    );
    const sourceRelById = new Map(sourceMainRels.map((rel) => [rel.id, rel]));

    for (const id of displacedIds) {
      const targetPart = sourceRelById.get(id)?.targetPart;

      if (targetPart) displacedFooterParts.add(targetPart);
    }
  }

  const survivingDocRelIds = collectRelIdsFromElement(sourceDoc.root);
  const survivingBookmarks = collectBookmarkNamesFromElement(sourceDoc.root);
  const survivingEndnoteIds = collectEndnoteIdsFromElement(sourceDoc.root);
  const keptCoreRelTypes = new Set<string>();
  let keptSettingsPart: string | null = null;

  for (const rel of sourceMainRels) {
    const kind = relTypeLocal(rel.type);

    if (REGENERATED_REL_TYPES.has(kind)) continue;
    if (kind === 'endnotes') {
      copyFilteredEndnotesPart(ctx, rel, survivingEndnoteIds);
      continue;
    }
    if (PRESERVED_CORE_REL_TYPES.has(kind)) {
      const coreResult = copyPreservedCorePart(
        ctx,
        rel,
        kind,
        built.entries,
        keptCoreRelTypes
      );

      if (coreResult.failed) return null;
      if (coreResult.settingsPart) keptSettingsPart = coreResult.settingsPart;
      continue;
    }
    if (!survivingDocRelIds.has(rel.id)) continue;

    copySourceRelationship(ctx, rel, ctx.finalDocRelsDoc.root, {
      diagnose: true,
      sanitizeStoryXml: true,
      targetFrom: 'word/document.xml',
      usedRelIds: ctx.usedDocRelIds,
    });
  }

  copyGeneratedDocRels(ctx, {
    activeFooterPart,
    activeFooterTarget,
    builtEntries: built.entries,
    generatedContentTypes,
    generatedDocRels,
    generatedFooterRel,
    keptCoreRelTypes,
    survivingDocRelIds,
  });

  if (keptSettingsPart) {
    pruneDanglingNotePrFromSettings(
      keptSettingsPart,
      ctx.finalDocRelsDoc,
      ctx.finalEntries
    );
  }

  const coreBytes = built.entries.get('docProps/core.xml');

  if (coreBytes) ctx.finalEntries.set('docProps/core.xml', coreBytes);

  const rootRelsDoc = parseXmlTree(decodeXml(generatedRootRelsBytes));
  const regeneratedRootParts = new Set<string>([
    '[Content_Types].xml',
    '_rels/.rels',
    sourceMainPart,
    relationshipPartFor(sourceMainPart),
  ]);
  const droppedRootParts = new Set<string>();

  carrySafeRootParts({
    copiedContentTypes: ctx.copiedContentTypes,
    copiedParts: ctx.copiedParts,
    diagnose,
    droppedRootParts,
    finalEntries: ctx.finalEntries,
    missingContentTypeReason: 'unreachable',
    regeneratedRootParts,
    rootRelsDoc,
    sourceContentTypes,
    sourceEntries: sourcePackage.entries,
    strictAdmit: false,
    survivingBookmarks,
  });

  ctx.finalEntries.set(
    'word/document.xml',
    encodeXml(serializeXmlTree(sourceDoc, true))
  );
  ctx.finalEntries.set(
    'word/_rels/document.xml.rels',
    encodeXml(serializeXmlTree(ctx.finalDocRelsDoc, true))
  );
  attachFinalReviewPart(ctx.finalEntries, compiled, {
    copiedContentTypes: ctx.copiedContentTypes,
    docRelsDoc: ctx.finalDocRelsDoc,
    usedDocRelIds: ctx.usedDocRelIds,
  });

  finalizePreservedPackageTail(ctx.finalEntries, {
    buildContentTypes: () =>
      buildPrunedContentTypesXml(
        ctx.finalEntries,
        generatedContentTypes,
        sourceContentTypes,
        ctx.copiedContentTypes
      ),
    copiedParts: ctx.copiedParts,
    diagnose,
    displacedParts: displacedFooterParts,
    droppedRootParts,
    includeFinalPartKeys: true,
    regeneratedMainParts: collectMainPartsMatching(
      sourcePackage.entries,
      sourceMainPart,
      (relType) => REGENERATED_REL_TYPES.has(relTypeLocal(relType)),
      { includeChildRels: true }
    ),
    regeneratedRootParts,
    reportDroppedCore: true,
    rootRelsDoc,
    sourceEntries: sourcePackage.entries,
    treatEndnotesAsInvalidated: true,
    xmlDeclaration: true,
  });

  return Object.freeze({
    diagnostics: Object.freeze(diagnostics),
    entries: ctx.finalEntries,
  });
};
