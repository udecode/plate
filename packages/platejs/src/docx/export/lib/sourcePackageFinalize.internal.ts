import type { BoundedDocxPackage } from '../../internal/docxPackage';
import {
  contentTypeFor,
  decodeXml,
  encodeXml,
  readRelationships,
  relationshipPartFor,
  type DocxContentTypeIndex,
  type DocxRelationship,
  activeClaim,
  activePart,
  appendRelationshipElement,
  nextRelationshipId,
  relativeTargetFrom,
  relTypeLocal,
  readContentTypes,
  createOmissionDiagnoser,
} from '../../internal/packageParts';
import { collectHiddenStyleInfo } from '../../internal/sourceEnvelope';
import type { DocxDiagnostic } from '../../internal/types';
import {
  isWordElement,
  parseXmlTree,
  serializeXmlTree,
  wordAttr,
  xmlChildElements,
  xmlGetAttribute,
  xmlRemoveNode,
  type XmlDocument,
  type XmlElement,
} from '../../internal/xmlTree';
import type { CompiledDocxDocument } from './compileAst';
import type { BuiltOoxmlPackage } from './ooxmlBuilder';
import { FOOTER_FILE_NAME } from './ooxmlPageContext.internal';
import {
  createRelationshipsDoc,
  attachFinalReviewPart,
  buildPrunedContentTypesXml,
  collectMainPartsMatching,
} from './opcPackageAssembly';
import {
  copySourceRelationship,
  copyTransitiveSourcePart,
  type SourceCopyContext,
  carrySafeRootParts,
  finalizePreservedPackageTail,
  resolveNonCollidingFooterTarget,
} from './sourceOpcShared.internal';
import {
  collectRelIdsFromElement,
  sanitizeNonReviewElement,
  mergeFontTableXml,
  mergeNumberingXml,
  mergeStylesXml,
  collectBookmarkNamesFromElement,
  collectEndnoteIdsFromElement,
  applyGeneratedFooterToSection,
  sourceHasEvenAndOddHeaders,
} from './sourceXmlSanitize.internal';

const PRESERVED_CORE_REL_TYPES = new Set([
  'fonttable',
  'numbering',
  'settings',
  'styles',
  'styleswitheffects',
  'theme',
  'websettings',
]);

const REGENERATED_REL_TYPES = new Set([
  'comments',
  'commentsextended',
  'commentsextensible',
  'commentsids',
  'customxml',
  'footnotes',
  'people',
]);

const CANONICAL_CORE_PATH: Readonly<Record<string, string>> = {
  fonttable: 'word/fontTable.xml',
  numbering: 'word/numbering.xml',
  settings: 'word/settings.xml',
  styles: 'word/styles.xml',
  websettings: 'word/webSettings.xml',
};

const SURVIVING_DOC_REL_KINDS = new Set([
  'footer',
  'header',
  'hyperlink',
  'image',
]);

type DocFinalizeState = SourceCopyContext &
  Readonly<{
    finalDocRelsDoc: XmlDocument;
    usedDocRelIds: Set<string>;
  }>;

const mergeCorePartBytes = (
  kind: string,
  srcBytes: Uint8Array,
  builtEntries: ReadonlyMap<string, Uint8Array>,
  projection: 'accepted' | 'proposed' | 'review'
): Uint8Array | null => {
  const canonical = CANONICAL_CORE_PATH[kind];
  const genBytes = canonical ? builtEntries.get(canonical) : undefined;

  if (!genBytes) return srcBytes;
  if (kind === 'styles') {
    return mergeStylesXml(srcBytes, genBytes, projection !== 'review');
  }
  if (kind === 'numbering') return mergeNumberingXml(srcBytes, genBytes);
  if (kind === 'fonttable') return mergeFontTableXml(srcBytes, genBytes);

  return srcBytes;
};

const copyFilteredEndnotesPart = (
  ctx: DocFinalizeState,
  rel: DocxRelationship,
  survivingEndnoteIds: ReadonlySet<string>
): void => {
  if (survivingEndnoteIds.size === 0 || !rel.targetPart) return;
  const endnotePart = rel.targetPart;
  const rawEndnotes = ctx.sourceEntries.get(endnotePart);

  if (!rawEndnotes) return;
  const endnotesDoc = parseXmlTree(decodeXml(rawEndnotes));

  for (const child of [...xmlChildElements(endnotesDoc.root)]) {
    if (!isWordElement(child, 'endnote')) continue;
    const idStr = wordAttr(child, 'id');
    const idNum = idStr ? Number.parseInt(idStr, 10) : Number.NaN;

    if (
      idStr &&
      Number.isFinite(idNum) &&
      idNum > 0 &&
      !survivingEndnoteIds.has(idStr)
    ) {
      xmlRemoveNode(child);
    }
  }
  if (ctx.projection !== 'review') {
    sanitizeNonReviewElement(
      endnotesDoc.root,
      ctx.projection,
      ctx.hiddenStyles
    );
  }
  const endnoteCt = contentTypeFor(ctx.sourceContentTypes, endnotePart);

  if (!endnoteCt || activeClaim(endnoteCt)) return;
  ctx.finalEntries.set(
    endnotePart,
    encodeXml(serializeXmlTree(endnotesDoc, true))
  );
  ctx.copiedParts.add(endnotePart.toLowerCase());
  ctx.copiedContentTypes.set(endnotePart, endnoteCt);

  const endnoteRelIds = collectRelIdsFromElement(endnotesDoc.root);
  const sourceEndnoteRels = readRelationships(ctx.sourceEntries, endnotePart);

  if (sourceEndnoteRels.length > 0 && endnoteRelIds.size > 0) {
    const filteredEndnoteRelsDoc = createRelationshipsDoc();
    let keptAnyEndnoteRel = false;

    for (const eRel of sourceEndnoteRels) {
      if (!endnoteRelIds.has(eRel.id)) continue;
      if (
        copySourceRelationship(ctx, eRel, filteredEndnoteRelsDoc.root, {
          sanitizeStoryXml: false,
        })
      ) {
        keptAnyEndnoteRel = true;
      }
    }
    if (keptAnyEndnoteRel) {
      const endnoteRelsPart = relationshipPartFor(endnotePart);

      ctx.finalEntries.set(
        endnoteRelsPart,
        encodeXml(serializeXmlTree(filteredEndnoteRelsDoc, true))
      );
      ctx.copiedParts.add(endnoteRelsPart.toLowerCase());
    }
  }

  ctx.usedDocRelIds.add(rel.id);
  appendRelationshipElement(ctx.finalDocRelsDoc.root, {
    id: rel.id,
    target: relativeTargetFrom('word/document.xml', endnotePart),
    type: rel.type,
  });
};

const copyPreservedCorePart = (
  ctx: DocFinalizeState,
  rel: DocxRelationship,
  kind: string,
  builtEntries: ReadonlyMap<string, Uint8Array>,
  keptCoreRelTypes: Set<string>
): Readonly<{ failed: boolean; settingsPart?: string }> => {
  if (rel.external || !rel.targetPart) return { failed: false };
  const srcBytes = ctx.sourceEntries.get(rel.targetPart);

  if (!srcBytes) return { failed: false };
  const ct = contentTypeFor(ctx.sourceContentTypes, rel.targetPart);

  if (!ct || activePart(rel.targetPart) || activeClaim(ct)) {
    return { failed: false };
  }

  const mergedBytes = mergeCorePartBytes(
    kind,
    srcBytes,
    builtEntries,
    ctx.projection
  );

  if (mergedBytes === null) return { failed: true };

  const hasSubRels = ctx.sourceEntries.has(relationshipPartFor(rel.targetPart));

  if (hasSubRels) {
    const copiedSub = copyTransitiveSourcePart(
      rel.targetPart,
      ctx.sourceEntries,
      ctx.sourceContentTypes,
      ctx.finalEntries,
      ctx.copiedParts,
      ctx.copiedContentTypes,
      { projection: ctx.projection, sanitizeStoryXml: false }
    );

    if (!copiedSub.ok) {
      ctx.diagnose(copiedSub.part, copiedSub.reason);

      return { failed: false };
    }
  }

  const destPart =
    !hasSubRels && CANONICAL_CORE_PATH[kind]
      ? CANONICAL_CORE_PATH[kind]
      : rel.targetPart;

  ctx.finalEntries.set(destPart, mergedBytes);
  ctx.copiedParts.add(rel.targetPart.toLowerCase());
  ctx.copiedParts.add(destPart.toLowerCase());
  ctx.copiedContentTypes.set(destPart, ct);
  ctx.usedDocRelIds.add(rel.id);
  keptCoreRelTypes.add(kind);
  appendRelationshipElement(ctx.finalDocRelsDoc.root, {
    id: rel.id,
    target: relativeTargetFrom('word/document.xml', destPart),
    type: rel.type,
  });

  return {
    failed: false,
    ...(kind === 'settings' ? { settingsPart: destPart } : {}),
  };
};

const copyGeneratedDocRels = (
  ctx: DocFinalizeState,
  options: Readonly<{
    activeFooterPart: string | null | undefined;
    activeFooterTarget: string | undefined;
    builtEntries: ReadonlyMap<string, Uint8Array>;
    generatedContentTypes: DocxContentTypeIndex;
    generatedDocRels: readonly DocxRelationship[];
    generatedFooterRel: DocxRelationship | undefined;
    keptCoreRelTypes: ReadonlySet<string>;
    survivingDocRelIds: ReadonlySet<string>;
  }>
): void => {
  const {
    activeFooterPart,
    activeFooterTarget,
    builtEntries,
    generatedContentTypes,
    generatedDocRels,
    generatedFooterRel,
    keptCoreRelTypes,
    survivingDocRelIds,
  } = options;
  const copyBuiltPart = (srcPath: string, destPath = srcPath): boolean => {
    const bytes = builtEntries.get(srcPath);

    if (!bytes) return false;
    ctx.finalEntries.set(destPath, bytes);
    const ct = contentTypeFor(generatedContentTypes, srcPath);

    if (ct) ctx.copiedContentTypes.set(destPath, ct);

    return true;
  };

  for (const rel of generatedDocRels) {
    const kind = relTypeLocal(rel.type);

    if (
      (PRESERVED_CORE_REL_TYPES.has(kind) && keptCoreRelTypes.has(kind)) ||
      kind === 'customxml' ||
      (SURVIVING_DOC_REL_KINDS.has(kind) && !survivingDocRelIds.has(rel.id))
    ) {
      continue;
    }

    const finalId = ctx.usedDocRelIds.has(rel.id)
      ? nextRelationshipId(ctx.usedDocRelIds, 'rIdGen')
      : rel.id;

    ctx.usedDocRelIds.add(finalId);

    if (rel.external) {
      appendRelationshipElement(ctx.finalDocRelsDoc.root, {
        id: finalId,
        target: rel.target,
        targetMode: 'External',
        type: rel.type,
      });
      continue;
    }

    if (!rel.targetPart) continue;
    const isRenamedFooter = Boolean(
      generatedFooterRel &&
      rel.id === generatedFooterRel.id &&
      activeFooterPart &&
      activeFooterTarget
    );
    const targetPath =
      isRenamedFooter && activeFooterPart ? activeFooterPart : rel.targetPart;
    const relTarget =
      isRenamedFooter && activeFooterTarget ? activeFooterTarget : rel.target;

    if (
      (kind === 'header' || kind === 'footer') &&
      ctx.copiedParts.has(targetPath.toLowerCase())
    ) {
      continue;
    }
    if (!copyBuiltPart(rel.targetPart, targetPath)) continue;

    const genSubRelsPart = relationshipPartFor(rel.targetPart);
    const genSubRelsBytes = builtEntries.get(genSubRelsPart);

    if (genSubRelsBytes) {
      ctx.finalEntries.set(genSubRelsPart, genSubRelsBytes);
      for (const subRel of readRelationships(builtEntries, rel.targetPart)) {
        if (!subRel.external && subRel.targetPart) {
          copyBuiltPart(subRel.targetPart);
        }
      }
    }

    appendRelationshipElement(ctx.finalDocRelsDoc.root, {
      id: finalId,
      target: relTarget,
      type: rel.type,
    });
  }
};

const pruneDanglingNotePrFromSettings = (
  keptSettingsPart: string,
  finalDocRelsDoc: XmlDocument,
  finalEntries: Map<string, Uint8Array>
): void => {
  const finalRelTypes = new Set(
    xmlChildElements(finalDocRelsDoc.root)
      .filter((el) => el.local === 'Relationship')
      .map((el) => relTypeLocal(xmlGetAttribute(el, 'Type') ?? ''))
  );
  const hasFootnotesPart = finalRelTypes.has('footnotes');
  const hasEndnotesPart = finalRelTypes.has('endnotes');

  if (hasFootnotesPart && hasEndnotesPart) return;
  const settingsBytes = finalEntries.get(keptSettingsPart);

  if (!settingsBytes) return;
  const settingsDoc = parseXmlTree(decodeXml(settingsBytes));
  let mutated = false;

  for (const child of [...xmlChildElements(settingsDoc.root)]) {
    if (
      (!hasFootnotesPart && isWordElement(child, 'footnotePr')) ||
      (!hasEndnotesPart && isWordElement(child, 'endnotePr'))
    ) {
      xmlRemoveNode(child);
      mutated = true;
    }
  }
  if (mutated) {
    finalEntries.set(
      keptSettingsPart,
      encodeXml(serializeXmlTree(settingsDoc, true))
    );
  }
};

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
