import {
  decodeXml,
  encodeXml,
  readRelationships,
  type DocxContentTypeIndex,
  type DocxRelationship,
} from '../../internal/packageParts';
import {
  docxRootPartOnEdit,
  isDocxHyperlinkTarget,
} from '../../internal/sourceEligibility';
import type { DocxHiddenStyleInfo } from '../../internal/sourceEnvelope';
import {
  parseXmlTree,
  serializeXmlTree,
  type XmlDocument,
  type XmlElement,
} from '../../internal/xmlTree';
import { FOOTER_FILE_NAME } from './ooxmlPageContext.internal';
import {
  collectTransitiveSourceParts,
  commitTransitiveParts,
  sanitizeCustomPropertiesXml,
} from './opcPackageAssembly';
import {
  activePart,
  appendRelationshipElement,
  collectUsedRelationshipIds,
  CUSTOM_PROPERTIES_RELATIONSHIP,
  HYPERLINK_RELATIONSHIP,
  nextRelationshipId,
  relativeTargetFrom,
  type createOmissionDiagnoser,
} from './opcRelationships.internal';
import {
  sanitizeNonReviewElement,
  STORY_XML_CONTENT_TYPE_PATTERN,
  stripCommentAnchorsFromStory,
} from './sourceXmlReviewStrip.internal';

export type OmissionDiagnose = ReturnType<
  typeof createOmissionDiagnoser
>['diagnose'];

export type SourceCopyContext = Readonly<{
  copiedContentTypes: Map<string, string>;
  copiedParts: Set<string>;
  diagnose: OmissionDiagnose;
  finalEntries: Map<string, Uint8Array>;
  hiddenStyles: DocxHiddenStyleInfo;
  projection: 'accepted' | 'proposed' | 'review';
  sourceContentTypes: DocxContentTypeIndex;
  sourceEntries: ReadonlyMap<string, Uint8Array>;
}>;

/**
 * Find a free `footerGenerated<N>.xml` target when `word/footerGenerated.xml`
 * collides (case-insensitively) with any entry in `sourceEntries`.
 */
export const resolveNonCollidingFooterTarget = (
  sourceEntries: ReadonlyMap<string, Uint8Array>,
  generatedEntries: ReadonlyMap<string, Uint8Array>,
  footerPartPath = `word/${FOOTER_FILE_NAME}.xml`
): string | null => {
  const sourceNames = new Set(
    [...sourceEntries.keys()].map((name) => name.toLowerCase())
  );

  if (!sourceNames.has(footerPartPath.toLowerCase())) return null;
  const taken = new Set([
    ...sourceNames,
    ...[...generatedEntries.keys()].map((name) => name.toLowerCase()),
  ]);
  let index = 1;

  while (taken.has(`word/${FOOTER_FILE_NAME}${index}.xml`.toLowerCase())) {
    index += 1;
  }

  return `${FOOTER_FILE_NAME}${index}.xml`;
};

export const yieldFooterNameToSource = (
  sourceEntries: ReadonlyMap<string, Uint8Array>,
  generatedEntries: Map<string, Uint8Array>
): void => {
  const from = `${FOOTER_FILE_NAME}.xml`;

  if (!generatedEntries.has(`word/${from}`)) return;
  const to = resolveNonCollidingFooterTarget(
    sourceEntries,
    generatedEntries,
    `word/${from}`
  );

  if (!to) return;
  const rename = (part: string, find: string, replace: string) => {
    const source = decodeXml(generatedEntries.get(part) ?? new Uint8Array());

    if (source.split(find).length !== 2) {
      throw new Error(`Generated DOCX part ${part} must name ${from} once.`);
    }
    generatedEntries.set(part, encodeXml(source.replace(find, replace)));
  };

  rename('word/_rels/document.xml.rels', `Target="${from}"`, `Target="${to}"`);
  rename(
    '[Content_Types].xml',
    `PartName="/word/${from}"`,
    `PartName="/word/${to}"`
  );
  const value = generatedEntries.get(`word/${from}`) ?? new Uint8Array();

  generatedEntries.delete(`word/${from}`);
  generatedEntries.set(`word/${to}`, value);
};

export const copyTransitiveSourcePart = (
  startPart: string,
  sourceEntries: ReadonlyMap<string, Uint8Array>,
  sourceContentTypes: DocxContentTypeIndex,
  targetEntries: Map<string, Uint8Array>,
  copiedParts: Set<string>,
  copiedContentTypes: Map<string, string>,
  options: Readonly<{
    generatedContentTypes?: DocxContentTypeIndex;
    generatedParts?: ReadonlySet<string>;
    hiddenStyles?: DocxHiddenStyleInfo;
    missingContentTypeReason?: 'conflict' | 'unreachable';
    overrides?: ReadonlyMap<string, Uint8Array>;
    projection?: 'accepted' | 'proposed' | 'review';
    sanitizeStoryXml: boolean;
  }>
) => {
  const result = collectTransitiveSourceParts(
    startPart,
    sourceEntries,
    sourceContentTypes,
    copiedParts,
    {
      generatedContentTypes: options.generatedContentTypes,
      generatedParts: options.generatedParts,
      missingContentTypeReason:
        options.missingContentTypeReason ?? 'unreachable',
      transformPart: options.sanitizeStoryXml
        ? (_part, rawBytes, ct) => {
            if (!STORY_XML_CONTENT_TYPE_PATTERN.test(ct)) return rawBytes;
            try {
              const storyDoc = parseXmlTree(decodeXml(rawBytes));
              let mutated = stripCommentAnchorsFromStory(storyDoc.root);

              if (options.projection && options.projection !== 'review') {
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
              return options.projection && options.projection !== 'review'
                ? null
                : rawBytes;
            }
          }
        : undefined,
    }
  );

  if (!result.ok) return result;
  commitTransitiveParts(
    result,
    targetEntries,
    copiedParts,
    copiedContentTypes,
    options.overrides
  );

  return { ok: true as const };
};

export const copySourceRelationship = (
  ctx: SourceCopyContext,
  rel: DocxRelationship,
  relsRoot: XmlElement,
  options: Readonly<{
    diagnose?: boolean;
    sanitizeStoryXml: boolean;
    targetFrom?: string;
    usedRelIds?: Set<string>;
  }>
): boolean => {
  const report = options.diagnose ? ctx.diagnose : undefined;

  if (rel.external) {
    if (
      rel.type === HYPERLINK_RELATIONSHIP &&
      isDocxHyperlinkTarget(rel.target)
    ) {
      options.usedRelIds?.add(rel.id);
      appendRelationshipElement(relsRoot, {
        id: rel.id,
        target: rel.target,
        targetMode: 'External',
        type: rel.type,
      });

      return true;
    }
    report?.(rel.target, 'external-relationship');

    return false;
  }

  if (!rel.targetPart) {
    report?.(rel.target, 'unreachable');

    return false;
  }

  const copied = copyTransitiveSourcePart(
    rel.targetPart,
    ctx.sourceEntries,
    ctx.sourceContentTypes,
    ctx.finalEntries,
    ctx.copiedParts,
    ctx.copiedContentTypes,
    {
      hiddenStyles: ctx.hiddenStyles,
      projection: ctx.projection,
      sanitizeStoryXml: options.sanitizeStoryXml,
    }
  );

  if (!copied.ok) {
    report?.(copied.part, copied.reason);

    return false;
  }

  options.usedRelIds?.add(rel.id);
  appendRelationshipElement(relsRoot, {
    id: rel.id,
    target: options.targetFrom
      ? relativeTargetFrom(options.targetFrom, rel.targetPart)
      : rel.target,
    type: rel.type,
  });

  return true;
};

export const carrySafeRootParts = ({
  copiedContentTypes,
  copiedParts,
  diagnose,
  droppedRootParts,
  finalEntries,
  generatedContentTypes,
  generatedParts,
  missingContentTypeReason,
  regeneratedRootParts,
  rootRelsDoc,
  sourceContentTypes,
  sourceEntries,
  strictAdmit,
  survivingBookmarks,
}: Readonly<{
  copiedContentTypes: Map<string, string>;
  copiedParts: Set<string>;
  diagnose: OmissionDiagnose;
  droppedRootParts: Set<string>;
  finalEntries: Map<string, Uint8Array>;
  generatedContentTypes?: DocxContentTypeIndex;
  generatedParts?: ReadonlySet<string>;
  missingContentTypeReason: 'conflict' | 'unreachable';
  regeneratedRootParts: Set<string>;
  rootRelsDoc: XmlDocument;
  sourceContentTypes: DocxContentTypeIndex;
  sourceEntries: ReadonlyMap<string, Uint8Array>;
  strictAdmit: boolean;
  survivingBookmarks?: ReadonlySet<string>;
}>): void => {
  if (rootRelsDoc.root.local !== 'Relationships') {
    throw new Error('DOCX relationship part has an invalid root.');
  }
  const usedRootRelIds = collectUsedRelationshipIds(rootRelsDoc);

  for (const relationship of readRelationships(sourceEntries, '')) {
    const part = relationship.targetPart;
    const onEdit = docxRootPartOnEdit(relationship.type);

    if (!(part && onEdit)) {
      if (strictAdmit) {
        throw new Error(
          `Retained DOCX root relationship ${relationship.id} was not admitted.`
        );
      }
      continue;
    }
    if (onEdit === 'drop') {
      droppedRootParts.add(part);
      continue;
    }
    if (onEdit === 'regenerate') {
      regeneratedRootParts.add(part);
      continue;
    }

    const candidate = collectTransitiveSourceParts(
      part,
      sourceEntries,
      sourceContentTypes,
      copiedParts,
      {
        generatedContentTypes,
        generatedParts,
        missingContentTypeReason,
      }
    );

    if (!candidate.ok) {
      if (strictAdmit || relationship.type !== CUSTOM_PROPERTIES_RELATIONSHIP) {
        diagnose(candidate.part, candidate.reason);
      }
      continue;
    }

    let partOverrides: Map<string, Uint8Array> | undefined;

    if (relationship.type === CUSTOM_PROPERTIES_RELATIONSHIP) {
      const rawBytes = sourceEntries.get(part);

      if (rawBytes) {
        const sanitized = sanitizeCustomPropertiesXml(
          rawBytes,
          survivingBookmarks
        );

        if (sanitized === null) {
          droppedRootParts.add(part);
          continue;
        }
        if (sanitized !== rawBytes) {
          partOverrides = new Map([[part, sanitized]]);
        }
      }
    }

    commitTransitiveParts(
      candidate,
      finalEntries,
      copiedParts,
      copiedContentTypes,
      partOverrides
    );
    appendRelationshipElement(rootRelsDoc.root, {
      id: nextRelationshipId(usedRootRelIds, 'rIdSource'),
      target: relationship.target,
      type: relationship.type,
    });
  }
};

type ReportOmittedSourcePartsOptions = Readonly<{
  copiedParts: ReadonlySet<string>;
  diagnose: OmissionDiagnose;
  displacedParts?: ReadonlySet<string>;
  droppedMainParts?: ReadonlySet<string>;
  droppedRootParts: ReadonlySet<string>;
  finalPartKeys?: ReadonlySet<string>;
  regeneratedMainParts: ReadonlySet<string>;
  regeneratedRootParts: ReadonlySet<string>;
  reportDroppedCore?: boolean;
  sourceEntries: ReadonlyMap<string, Uint8Array>;
  treatEndnotesAsInvalidated?: boolean;
}>;

export const finalizePreservedPackageTail = (
  entries: Map<string, Uint8Array>,
  options: ReportOmittedSourcePartsOptions &
    Readonly<{
      buildContentTypes: () => Uint8Array;
      docRelsDoc?: XmlDocument | null;
      includeFinalPartKeys?: boolean;
      rootRelsDoc: XmlDocument;
      xmlDeclaration?: boolean;
    }>
): void => {
  const decl = options.xmlDeclaration ?? false;

  entries.set(
    '_rels/.rels',
    encodeXml(serializeXmlTree(options.rootRelsDoc, decl))
  );
  if (options.docRelsDoc) {
    entries.set(
      'word/_rels/document.xml.rels',
      encodeXml(serializeXmlTree(options.docRelsDoc, decl))
    );
  }
  entries.set('[Content_Types].xml', options.buildContentTypes());
  reportOmittedSourceParts({
    ...options,
    ...(options.includeFinalPartKeys
      ? {
          finalPartKeys: new Set(
            [...entries.keys()].map((part) => part.toLowerCase())
          ),
        }
      : {}),
  });
};

const reportOmittedSourceParts = ({
  copiedParts,
  diagnose,
  displacedParts,
  droppedMainParts,
  droppedRootParts,
  finalPartKeys,
  regeneratedMainParts,
  regeneratedRootParts,
  reportDroppedCore,
  sourceEntries,
  treatEndnotesAsInvalidated,
}: ReportOmittedSourcePartsOptions): void => {
  if (displacedParts && finalPartKeys) {
    for (const part of displacedParts) {
      if (!finalPartKeys.has(part.toLowerCase())) {
        diagnose(part, 'conflict');
      }
    }
  }

  for (const part of sourceEntries.keys()) {
    const lower = part.toLowerCase();

    if (
      copiedParts.has(lower) ||
      finalPartKeys?.has(lower) ||
      regeneratedRootParts.has(part) ||
      regeneratedMainParts.has(part) ||
      displacedParts?.has(part)
    ) {
      continue;
    }
    const isInvalidated =
      droppedRootParts.has(part) ||
      Boolean(droppedMainParts?.has(part)) ||
      (Boolean(treatEndnotesAsInvalidated) &&
        /^word\/endnotes\.xml$/i.test(part));

    diagnose(
      part,
      isInvalidated
        ? 'invalidated'
        : activePart(part)
          ? 'active-content'
          : 'unreachable'
    );
  }

  if (reportDroppedCore && droppedRootParts.has('docProps/core.xml')) {
    diagnose('docProps/core.xml', 'invalidated');
  }
};
