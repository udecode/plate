import type { BoundedDocxPackage } from '../../internal/docxPackage';
import {
  contentTypeFor,
  decodeXml,
  readContentTypes,
  readRelationships,
  relationshipPartFor,
  type DocxContentTypeIndex,
} from '../../internal/packageParts';
import {
  docxRootPartOnEdit,
  isDocxHyperlinkTarget,
} from '../../internal/sourceEligibility';
import {
  collectHiddenStyleInfo,
  type DocxHiddenStyleInfo,
} from '../../internal/sourceEnvelope';
import type { DocxDiagnostic } from '../../internal/types';
import {
  isWordElement,
  parseXmlTree,
  serializeXmlTree,
  wordAttr,
  wordElements,
  XMLNS_NAMESPACE,
  xmlAttr,
  xmlChildElements,
  xmlCreateElement,
  xmlGetAttribute,
  xmlRemoveNode,
  type XmlDocument,
  type XmlElement,
} from '../../internal/xmlTree';
import type { CompiledDocxDocument } from './compileAst';
import { FOOTER_FILE_NAME, type BuiltOoxmlPackage } from './ooxmlBuilder';
import {
  activeClaim,
  activePart,
  appendRelationshipElement,
  attachFinalReviewPart,
  buildPrunedContentTypesXml,
  collectMainPartsMatching,
  collectTransitiveSourceParts,
  collectUsedRelationshipIds,
  commitTransitiveParts,
  createOmissionDiagnoser,
  CUSTOM_PROPERTIES_RELATIONSHIP,
  encodeXml,
  HYPERLINK_RELATIONSHIP,
  nextRelationshipId,
  PACKAGE_RELATIONSHIPS_NAMESPACE,
  relativeTargetFrom,
  sanitizeCustomPropertiesXml,
} from './opcPackageAssembly';
import {
  applyGeneratedFooterToSection,
  collectBookmarkNamesFromElement,
  collectEndnoteIdsFromElement,
  collectRelIdsFromElement,
  mergeFontTableXml,
  mergeNumberingXml,
  mergeStylesXml,
  sanitizeNonReviewElement,
  STORY_XML_CONTENT_TYPE_PATTERN,
  stripCommentAnchorsFromStory,
} from './sourceXmlSanitize.internal';

const relTypeLocal = (type: string): string => {
  const slash = type.lastIndexOf('/');

  return slash !== -1
    ? type.slice(slash + 1).toLowerCase()
    : type.toLowerCase();
};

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

const copyTransitiveSourcePart = (
  startPart: string,
  sourceEntries: ReadonlyMap<string, Uint8Array>,
  sourceContentTypes: DocxContentTypeIndex,
  finalEntries: Map<string, Uint8Array>,
  copiedParts: Set<string>,
  copiedContentTypes: Map<string, string>,
  options: Readonly<{
    hiddenStyles?: DocxHiddenStyleInfo;
    projection: 'accepted' | 'proposed' | 'review';
    sanitizeStoryXml: boolean;
  }>
) => {
  const result = collectTransitiveSourceParts(
    startPart,
    sourceEntries,
    sourceContentTypes,
    copiedParts,
    {
      missingContentTypeReason: 'unreachable',
      transformPart: options.sanitizeStoryXml
        ? (_part, rawBytes, ct) => {
            if (!STORY_XML_CONTENT_TYPE_PATTERN.test(ct)) return rawBytes;
            try {
              const storyDoc = parseXmlTree(decodeXml(rawBytes));
              let mutated = stripCommentAnchorsFromStory(storyDoc.root);

              if (options.projection !== 'review') {
                sanitizeNonReviewElement(
                  storyDoc.root,
                  options.projection,
                  options.hiddenStyles
                );
                mutated = true;
              }

              return mutated
                ? encodeXml(serializeXmlTree(storyDoc, true))
                : rawBytes;
            } catch {
              return null;
            }
          }
        : undefined,
    }
  );

  if (!result.ok) return result;
  commitTransitiveParts(result, finalEntries, copiedParts, copiedContentTypes);

  return { ok: true as const };
};

export type FinalizePatchedPackageInput = Readonly<{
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

  const hiddenStyles = collectHiddenStyleInfo(sourcePackage);
  // Start assembling the final entries map.
  const sourceContentTypes = readContentTypes(sourceCtBytes);
  const generatedContentTypes = readContentTypes(generatedCtBytes);
  const finalEntries = new Map<string, Uint8Array>();
  const copiedParts = new Set<string>();
  const copiedContentTypes = new Map<string, string>();
  const { diagnose, diagnostics } = createOmissionDiagnoser();

  // Copy core generated entries that always come from the current export (docProps/core, comments, footnotes, people, media, footerGenerated).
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

  // Check if generated footer name collides with any source part; rename if needed.
  let activeFooterPart = generatedFooterRel?.targetPart;
  let activeFooterTarget = generatedFooterRel?.target;

  if (activeFooterPart && sourcePackage.entries.has(activeFooterPart)) {
    const taken = new Set(
      [...sourcePackage.entries.keys(), ...built.entries.keys()].map((k) =>
        k.toLowerCase()
      )
    );
    let idx = 1;

    while (taken.has(`word/${FOOTER_FILE_NAME}${idx}.xml`.toLowerCase())) {
      idx += 1;
    }
    activeFooterTarget = `${FOOTER_FILE_NAME}${idx}.xml`;
    activeFooterPart = `word/${activeFooterTarget}`;
  }

  // Preserve source settings.xml (or generated) and check evenAndOddHeaders before wiring pageNumber footer.
  const sourceMainRels = readRelationships(
    sourcePackage.entries,
    sourceMainPart
  );
  const sourceSettingsRel = sourceMainRels.find(
    (rel) => !rel.external && relTypeLocal(rel.type) === 'settings'
  );
  const sourceSettingsBytes = sourceSettingsRel?.targetPart
    ? sourcePackage.entries.get(sourceSettingsRel.targetPart)
    : undefined;
  const evenAndOdd = Boolean(
    sourceSettingsBytes &&
    wordElements(
      parseXmlTree(decodeXml(sourceSettingsBytes)),
      'evenAndOddHeaders'
    ).length > 0
  );

  // Wire pageNumber footer onto final section before scanning surviving r:ids.
  const displacedFooterParts = new Set<string>();

  if (hasPageNumberOption && generatedFooterRel && activeFooterPart) {
    const displacedIds = applyGeneratedFooterToSection(
      finalSectPr,
      generatedFooterRel.id,
      evenAndOdd
    );
    const sourceRelById = new Map(sourceMainRels.map((rel) => [rel.id, rel]));

    for (const id of displacedIds) {
      const displacedRel = sourceRelById.get(id);

      if (displacedRel?.targetPart) {
        displacedFooterParts.add(displacedRel.targetPart);
      }
    }
  }

  const survivingDocRelIds = collectRelIdsFromElement(sourceDoc.root);
  const survivingBookmarks = collectBookmarkNamesFromElement(sourceDoc.root);
  const survivingEndnoteIds = collectEndnoteIdsFromElement(sourceDoc.root);

  // Build merged word/_rels/document.xml.rels.
  const finalDocRelsDoc: XmlDocument = {
    root: xmlCreateElement('Relationships', PACKAGE_RELATIONSHIPS_NAMESPACE, [
      xmlAttr('xmlns', PACKAGE_RELATIONSHIPS_NAMESPACE, XMLNS_NAMESPACE),
    ]),
  };
  const usedDocRelIds = new Set<string>();
  const keptCoreRelTypes = new Set<string>();
  let keptSettingsPart: string | null = null;

  // 1. Keep core preserved source parts & referenced source sub-parts (headers, footers, charts, diagrams, images, hyperlinks, endnotes).
  for (const rel of sourceMainRels) {
    const kind = relTypeLocal(rel.type);

    if (REGENERATED_REL_TYPES.has(kind)) continue;

    if (kind === 'endnotes') {
      if (survivingEndnoteIds.size === 0 || !rel.targetPart) continue;
      const rawEndnotes = sourcePackage.entries.get(rel.targetPart);

      if (!rawEndnotes) continue;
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
      if (projection !== 'review') {
        sanitizeNonReviewElement(endnotesDoc.root, projection, hiddenStyles);
      }
      const endnotePart = rel.targetPart;
      const endnoteCt = contentTypeFor(sourceContentTypes, endnotePart);

      if (!endnoteCt || activeClaim(endnoteCt)) continue;
      finalEntries.set(
        endnotePart,
        encodeXml(serializeXmlTree(endnotesDoc, true))
      );
      copiedParts.add(endnotePart.toLowerCase());
      copiedContentTypes.set(endnotePart, endnoteCt);

      // Filter endnotes.xml.rels to r:ids referenced by surviving endnotes.
      const endnoteRelIds = collectRelIdsFromElement(endnotesDoc.root);
      const sourceEndnoteRels = readRelationships(
        sourcePackage.entries,
        endnotePart
      );
      const endnoteRelsPart = relationshipPartFor(endnotePart);

      if (sourceEndnoteRels.length > 0 && endnoteRelIds.size > 0) {
        const filteredEndnoteRelsDoc: XmlDocument = {
          root: xmlCreateElement(
            'Relationships',
            PACKAGE_RELATIONSHIPS_NAMESPACE,
            [xmlAttr('xmlns', PACKAGE_RELATIONSHIPS_NAMESPACE, XMLNS_NAMESPACE)]
          ),
        };
        let keptAnyEndnoteRel = false;

        for (const eRel of sourceEndnoteRels) {
          if (!endnoteRelIds.has(eRel.id)) continue;
          if (eRel.external) {
            if (
              eRel.type === HYPERLINK_RELATIONSHIP &&
              isDocxHyperlinkTarget(eRel.target)
            ) {
              appendRelationshipElement(filteredEndnoteRelsDoc.root, {
                id: eRel.id,
                target: eRel.target,
                targetMode: 'External',
                type: eRel.type,
              });
              keptAnyEndnoteRel = true;
            }
            continue;
          }
          if (!eRel.targetPart) continue;
          const copied = copyTransitiveSourcePart(
            eRel.targetPart,
            sourcePackage.entries,
            sourceContentTypes,
            finalEntries,
            copiedParts,
            copiedContentTypes,
            { projection, sanitizeStoryXml: false }
          );

          if (copied.ok) {
            appendRelationshipElement(filteredEndnoteRelsDoc.root, {
              id: eRel.id,
              target: eRel.target,
              type: eRel.type,
            });
            keptAnyEndnoteRel = true;
          }
        }
        if (keptAnyEndnoteRel) {
          finalEntries.set(
            endnoteRelsPart,
            encodeXml(serializeXmlTree(filteredEndnoteRelsDoc, true))
          );
          copiedParts.add(endnoteRelsPart.toLowerCase());
        }
      }

      usedDocRelIds.add(rel.id);
      appendRelationshipElement(finalDocRelsDoc.root, {
        id: rel.id,
        target: relativeTargetFrom('word/document.xml', endnotePart),
        type: rel.type,
      });
      continue;
    }

    if (PRESERVED_CORE_REL_TYPES.has(kind)) {
      if (rel.external || !rel.targetPart) continue;
      const srcBytes = sourcePackage.entries.get(rel.targetPart);

      if (!srcBytes) continue;
      const ct = contentTypeFor(sourceContentTypes, rel.targetPart);

      if (!ct || activePart(rel.targetPart) || activeClaim(ct)) continue;

      let mergedBytes: Uint8Array | null = srcBytes;

      if (kind === 'styles') {
        const genStyles = built.entries.get('word/styles.xml');

        if (genStyles) {
          mergedBytes = mergeStylesXml(
            srcBytes,
            genStyles,
            projection !== 'review'
          );
        }
      } else if (kind === 'numbering') {
        const genNum = built.entries.get('word/numbering.xml');

        if (genNum) mergedBytes = mergeNumberingXml(srcBytes, genNum);
      } else if (kind === 'fonttable') {
        const genFonts = built.entries.get('word/fontTable.xml');

        if (genFonts) mergedBytes = mergeFontTableXml(srcBytes, genFonts);
      }
      if (mergedBytes === null) return null;

      // Copy transitive sub-parts (e.g., theme/_rels/theme1.xml.rels) if any.
      const subRelsPart = relationshipPartFor(rel.targetPart);
      const hasSubRels = sourcePackage.entries.has(subRelsPart);

      if (hasSubRels) {
        const copiedSub = copyTransitiveSourcePart(
          rel.targetPart,
          sourcePackage.entries,
          sourceContentTypes,
          finalEntries,
          copiedParts,
          copiedContentTypes,
          { projection, sanitizeStoryXml: false }
        );

        if (!copiedSub.ok) {
          diagnose(copiedSub.part, copiedSub.reason);
          continue;
        }
      }

      const canonicalCorePath: Readonly<Record<string, string>> = {
        fonttable: 'word/fontTable.xml',
        numbering: 'word/numbering.xml',
        settings: 'word/settings.xml',
        styles: 'word/styles.xml',
        websettings: 'word/webSettings.xml',
      };
      const destPart =
        !hasSubRels && canonicalCorePath[kind]
          ? canonicalCorePath[kind]
          : rel.targetPart;

      finalEntries.set(destPart, mergedBytes);
      copiedParts.add(rel.targetPart.toLowerCase());
      copiedParts.add(destPart.toLowerCase());
      copiedContentTypes.set(destPart, ct);
      usedDocRelIds.add(rel.id);
      keptCoreRelTypes.add(kind);
      if (kind === 'settings') keptSettingsPart = destPart;
      appendRelationshipElement(finalDocRelsDoc.root, {
        id: rel.id,
        target: relativeTargetFrom('word/document.xml', destPart),
        type: rel.type,
      });
      continue;
    }

    // Any other source document relationship (header, footer, image, chart, diagram, hyperlink) is kept iff referenced in final document.xml.
    if (!survivingDocRelIds.has(rel.id)) continue;

    if (rel.external) {
      if (
        rel.type === HYPERLINK_RELATIONSHIP &&
        isDocxHyperlinkTarget(rel.target)
      ) {
        usedDocRelIds.add(rel.id);
        appendRelationshipElement(finalDocRelsDoc.root, {
          id: rel.id,
          target: rel.target,
          targetMode: 'External',
          type: rel.type,
        });
      } else {
        diagnose(rel.target, 'external-relationship');
      }
      continue;
    }

    if (!rel.targetPart) {
      diagnose(rel.target, 'unreachable');
      continue;
    }

    const copied = copyTransitiveSourcePart(
      rel.targetPart,
      sourcePackage.entries,
      sourceContentTypes,
      finalEntries,
      copiedParts,
      copiedContentTypes,
      { hiddenStyles, projection, sanitizeStoryXml: true }
    );

    if (!copied.ok) {
      diagnose(copied.part, copied.reason);
      continue;
    }

    usedDocRelIds.add(rel.id);
    appendRelationshipElement(finalDocRelsDoc.root, {
      id: rel.id,
      target: relativeTargetFrom('word/document.xml', rel.targetPart),
      type: rel.type,
    });
  }

  // 2. Add generated document relationships (new images, hyperlinks, comments*, footnotes, people, footerGenerated, and any core part missing in source).
  for (const rel of generatedDocRels) {
    const kind = relTypeLocal(rel.type);

    if (PRESERVED_CORE_REL_TYPES.has(kind) && keptCoreRelTypes.has(kind)) {
      continue;
    }
    if (kind === 'customxml') continue;

    // Only include generated hyperlinks/images/headers/footers that are actually referenced in final document.xml!
    if (
      (kind === 'hyperlink' ||
        kind === 'image' ||
        kind === 'header' ||
        kind === 'footer') &&
      !survivingDocRelIds.has(rel.id)
    ) {
      continue;
    }

    const finalId = usedDocRelIds.has(rel.id)
      ? nextRelationshipId(usedDocRelIds, 'rIdGen')
      : rel.id;

    usedDocRelIds.add(finalId);

    if (rel.external) {
      appendRelationshipElement(finalDocRelsDoc.root, {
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
    const genBytes = built.entries.get(rel.targetPart);

    if (!genBytes) continue;
    if (
      (kind === 'header' || kind === 'footer') &&
      copiedParts.has(targetPath.toLowerCase())
    ) {
      continue;
    }
    finalEntries.set(targetPath, genBytes);
    const genCt = contentTypeFor(generatedContentTypes, rel.targetPart);

    if (genCt) copiedContentTypes.set(targetPath, genCt);

    // Copy sub-rels for comments.xml / footnotes.xml if present.
    const genSubRelsPart = relationshipPartFor(rel.targetPart);
    const genSubRelsBytes = built.entries.get(genSubRelsPart);

    if (genSubRelsBytes) {
      finalEntries.set(genSubRelsPart, genSubRelsBytes);
      for (const subRel of readRelationships(built.entries, rel.targetPart)) {
        if (!subRel.external && subRel.targetPart) {
          const subBytes = built.entries.get(subRel.targetPart);

          if (subBytes) {
            finalEntries.set(subRel.targetPart, subBytes);
            const subCt = contentTypeFor(
              generatedContentTypes,
              subRel.targetPart
            );

            if (subCt) copiedContentTypes.set(subRel.targetPart, subCt);
          }
        }
      }
    }

    appendRelationshipElement(finalDocRelsDoc.root, {
      id: finalId,
      target: relTarget,
      type: rel.type,
    });
  }

  // Strip dangling <w:footnotePr> / <w:endnotePr> from preserved settings.xml when
  // the corresponding footnotes.xml / endnotes.xml part is absent in the final package.
  if (keptSettingsPart) {
    const finalRelTypes = new Set(
      xmlChildElements(finalDocRelsDoc.root)
        .filter((el) => el.local === 'Relationship')
        .map((el) => relTypeLocal(xmlGetAttribute(el, 'Type') ?? ''))
    );
    const hasFootnotesPart = finalRelTypes.has('footnotes');
    const hasEndnotesPart = finalRelTypes.has('endnotes');

    if (!(hasFootnotesPart && hasEndnotesPart)) {
      const settingsBytes = finalEntries.get(keptSettingsPart);

      if (settingsBytes) {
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
      }
    }
  }

  // Always write regenerated docProps/core.xml (onEdit: 'drop', zero author PII leak).
  const coreBytes = built.entries.get('docProps/core.xml');

  if (coreBytes) {
    finalEntries.set('docProps/core.xml', coreBytes);
  }

  // Carry safe root relationships (e.g. docProps/custom.xml with surviving bookmark check).
  const rootRelsDoc = parseXmlTree(decodeXml(generatedRootRelsBytes));
  const usedRootRelIds = collectUsedRelationshipIds(rootRelsDoc);
  const regeneratedRootParts = new Set<string>([
    '[Content_Types].xml',
    '_rels/.rels',
    sourceMainPart,
    relationshipPartFor(sourceMainPart),
  ]);
  const droppedRootParts = new Set<string>();

  for (const rel of readRelationships(sourcePackage.entries, '')) {
    const part = rel.targetPart;
    const onEdit = docxRootPartOnEdit(rel.type);

    if (!(part && onEdit)) continue;
    if (onEdit === 'drop') {
      droppedRootParts.add(part);
      continue;
    }
    if (onEdit === 'regenerate') {
      regeneratedRootParts.add(part);
      continue;
    }
    if (rel.type === CUSTOM_PROPERTIES_RELATIONSHIP) {
      const rawCustom = sourcePackage.entries.get(part);

      if (!rawCustom) continue;
      const sanitized = sanitizeCustomPropertiesXml(
        rawCustom,
        survivingBookmarks
      );

      if (sanitized === null) {
        droppedRootParts.add(part);
        continue;
      }
      const ct = contentTypeFor(sourceContentTypes, part);

      if (!ct || activeClaim(ct)) continue;
      finalEntries.set(part, sanitized);
      copiedParts.add(part.toLowerCase());
      copiedContentTypes.set(part, ct);
      appendRelationshipElement(rootRelsDoc.root, {
        id: nextRelationshipId(usedRootRelIds, 'rIdSource'),
        target: rel.target,
        type: rel.type,
      });
      continue;
    }
    const copied = copyTransitiveSourcePart(
      part,
      sourcePackage.entries,
      sourceContentTypes,
      finalEntries,
      copiedParts,
      copiedContentTypes,
      { projection, sanitizeStoryXml: false }
    );

    if (!copied.ok) {
      diagnose(copied.part, copied.reason);
      continue;
    }
    appendRelationshipElement(rootRelsDoc.root, {
      id: nextRelationshipId(usedRootRelIds, 'rIdSource'),
      target: rel.target,
      type: rel.type,
    });
  }

  // Write patched word/document.xml and word/_rels/document.xml.rels before final review fingerprinting.
  finalEntries.set(
    'word/document.xml',
    encodeXml(serializeXmlTree(sourceDoc, true))
  );
  finalEntries.set(
    'word/_rels/document.xml.rels',
    encodeXml(serializeXmlTree(finalDocRelsDoc, true))
  );
  finalEntries.set(
    '_rels/.rels',
    encodeXml(serializeXmlTree(rootRelsDoc, true))
  );

  // Compute and attach customXml/item1.xml fingerprints LAST over the exact final merged package.
  attachFinalReviewPart(finalEntries, compiled, {
    copiedContentTypes,
    docRelsDoc: finalDocRelsDoc,
    usedDocRelIds,
  });

  // Build pruned [Content_Types].xml covering every part in finalEntries and zero orphaned overrides.
  finalEntries.set(
    '[Content_Types].xml',
    buildPrunedContentTypesXml(
      finalEntries,
      generatedContentTypes,
      sourceContentTypes,
      copiedContentTypes
    )
  );

  // Report diagnostics for any omitted source parts (consistent with sourcePreservation diagnostics).
  const finalPartKeys = new Set(
    [...finalEntries.keys()].map((part) => part.toLowerCase())
  );
  const regeneratedMainParts = collectMainPartsMatching(
    sourcePackage.entries,
    sourceMainPart,
    (relType) => REGENERATED_REL_TYPES.has(relTypeLocal(relType)),
    { includeChildRels: true }
  );

  for (const part of displacedFooterParts) {
    if (!finalPartKeys.has(part.toLowerCase())) {
      diagnose(part, 'conflict');
    }
  }

  for (const part of sourcePackage.entries.keys()) {
    const lower = part.toLowerCase();

    if (
      copiedParts.has(lower) ||
      finalPartKeys.has(lower) ||
      regeneratedRootParts.has(part) ||
      regeneratedMainParts.has(part) ||
      displacedFooterParts.has(part)
    ) {
      continue;
    }
    diagnose(
      part,
      droppedRootParts.has(part) || /^word\/endnotes\.xml$/i.test(part)
        ? 'invalidated'
        : activePart(part)
          ? 'active-content'
          : 'unreachable'
    );
  }
  if (droppedRootParts.has('docProps/core.xml')) {
    diagnose('docProps/core.xml', 'invalidated');
  }

  return Object.freeze({
    diagnostics: Object.freeze(diagnostics),
    entries: finalEntries,
  });
};
