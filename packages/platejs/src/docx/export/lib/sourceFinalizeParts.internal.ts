import {
  contentTypeFor,
  decodeXml,
  encodeXml,
  readRelationships,
  relationshipPartFor,
  type DocxContentTypeIndex,
  type DocxRelationship,
} from '../../internal/packageParts';
import {
  isWordElement,
  parseXmlTree,
  serializeXmlTree,
  wordAttr,
  xmlChildElements,
  xmlGetAttribute,
  xmlRemoveNode,
  type XmlDocument,
} from '../../internal/xmlTree';
import { createRelationshipsDoc } from './opcPackageAssembly';
import {
  activeClaim,
  activePart,
  appendRelationshipElement,
  nextRelationshipId,
  relativeTargetFrom,
  relTypeLocal,
} from './opcRelationships.internal';
import {
  copySourceRelationship,
  copyTransitiveSourcePart,
  type SourceCopyContext,
} from './sourceOpcShared.internal';
import {
  collectRelIdsFromElement,
  sanitizeNonReviewElement,
} from './sourceXmlReviewStrip.internal';
import {
  mergeFontTableXml,
  mergeNumberingXml,
  mergeStylesXml,
} from './sourceXmlSanitize.internal';

export const PRESERVED_CORE_REL_TYPES = new Set([
  'fonttable',
  'numbering',
  'settings',
  'styles',
  'styleswitheffects',
  'theme',
  'websettings',
]);

export const REGENERATED_REL_TYPES = new Set([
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

export type DocFinalizeState = SourceCopyContext &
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

export const copyFilteredEndnotesPart = (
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

export const copyPreservedCorePart = (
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

export const copyGeneratedDocRels = (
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

export const pruneDanglingNotePrFromSettings = (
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
