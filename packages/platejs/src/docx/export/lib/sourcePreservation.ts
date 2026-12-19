import { throwIfDocxAborted } from '../../internal/abort';
import {
  DocxPackageError,
  readBoundedDocxPackage,
  readRawZipEntries,
  writeDocxPackage,
  type BoundedDocxPackage,
} from '../../internal/docxPackage';
import {
  contentTypeFor,
  decodeXml,
  readContentTypes,
  readRelationships,
  relationshipPartFor,
  type DocxRelationship,
} from '../../internal/packageParts';
import type { EditorDocumentValue } from '../../internal/plateAdapter.internal';
import type { DocxSourceLease } from '../../internal/source';
import {
  docxMainPartOnEdit,
  docxRootPartOnEdit,
} from '../../internal/sourceEligibility';
import { collectHiddenStyleInfo } from '../../internal/sourceEnvelope';
import type { DocxComment, DocxDiagnostic } from '../../internal/types';
import {
  parseXmlTree,
  serializeXmlTree,
  wordAttr,
  wordElements,
  xmlAppendChild,
  xmlAttr,
  xmlChildElements,
  xmlCloneElement,
  xmlCreateElement,
  xmlGetAttribute,
  xmlInsertBefore,
  type XmlDocument,
  type XmlElement,
} from '../../internal/xmlTree';
import type { CompiledDocxDocument } from './compileAst';
import { FOOTER_FILE_NAME, type BuiltOoxmlPackage } from './ooxmlBuilder';
import {
  activePart,
  appendRelationshipElement,
  attachFinalReviewPart,
  collectTransitiveSourceParts,
  commitTransitiveParts,
  CUSTOM_PROPERTIES_RELATIONSHIP,
  encodeXml,
  nextDocumentRelationshipId,
  OFFICE_RELATIONSHIPS_NAMESPACE,
  omissionDiagnostic,
  relativeTargetFrom,
  sanitizeCustomPropertiesXml,
  sourceUnavailableOverlayDiagnostic,
  WORD_NAMESPACE,
} from './opcPackageAssembly';
import { OUTPUT_LIMITS } from './outputSafety';
import {
  sanitizeNonReviewElement,
  stripCommentAnchorsFromStory,
  tryPatchDocxEnvelope,
} from './sourceEnvelopePatcher';

const appendDocRelationship = (
  document: XmlDocument,
  relationship: DocxRelationship,
  id: string,
  targetOverride?: string
) => {
  if (document.root.local !== 'Relationships') {
    throw new Error('DOCX relationship part has an invalid root.');
  }
  appendRelationshipElement(document.root, {
    id,
    target: targetOverride ?? relationship.target,
    type: relationship.type,
  });
};

const relAttr = (element: XmlElement, local: string) =>
  xmlGetAttribute(element, local, OFFICE_RELATIONSHIPS_NAMESPACE) ??
  xmlGetAttribute(element, local);

const copyTitlePageFlag = (
  sourceSection: XmlElement,
  generatedSection: XmlElement
) => {
  const sourceFlag = xmlChildElements(sourceSection).find(
    (element) => element.local === 'titlePg'
  );

  if (
    !sourceFlag ||
    xmlChildElements(generatedSection).some(
      (element) => element.local === 'titlePg'
    )
  ) {
    return;
  }
  const clone = xmlCloneElement(sourceFlag);
  const following = xmlChildElements(generatedSection).find((element) =>
    [
      'bidi',
      'docGrid',
      'printerSettings',
      'rtlGutter',
      'textDirection',
    ].includes(element.local)
  );

  if (following) {
    xmlInsertBefore(generatedSection, clone, following);
  } else {
    xmlAppendChild(generatedSection, clone);
  }
};

const copyEvenOddFlag = (
  sourceEntries: ReadonlyMap<string, Uint8Array>,
  sourceMainPart: string,
  generatedEntries: ReadonlyMap<string, Uint8Array>,
  replacements: Map<string, Uint8Array>
) => {
  const settingsRel = readRelationships(sourceEntries, sourceMainPart).find(
    (rel) => !rel.external && /\/settings$/i.test(rel.type)
  );
  const sourceSettingsPart = settingsRel?.targetPart ?? 'word/settings.xml';
  const source = sourceEntries.get(sourceSettingsPart);
  const generated = generatedEntries.get('word/settings.xml');

  if (!(source && generated)) return false;
  const sourceDocument = parseXmlTree(decodeXml(source));

  if (wordElements(sourceDocument, 'evenAndOddHeaders').length === 0) {
    return false;
  }
  const generatedDocument = parseXmlTree(decodeXml(generated));

  if (wordElements(generatedDocument, 'evenAndOddHeaders').length > 0) {
    return true;
  }
  const flag = xmlCreateElement('w:evenAndOddHeaders', WORD_NAMESPACE);
  const anchor = xmlChildElements(generatedDocument.root).find(
    (el) =>
      el.local === 'compat' ||
      el.local === 'decimalSymbol' ||
      el.local === 'listSeparator'
  );

  if (anchor) {
    xmlInsertBefore(generatedDocument.root, flag, anchor);
  } else {
    xmlAppendChild(generatedDocument.root, flag);
  }
  replacements.set(
    'word/settings.xml',
    encodeXml(serializeXmlTree(generatedDocument))
  );

  return true;
};

const collectMainPartsByDisposition = (
  sourceEntries: ReadonlyMap<string, Uint8Array>,
  sourceMainPart: string,
  disposition: 'drop' | 'regenerate'
): Set<string> => {
  const collected = new Set<string>(
    disposition === 'regenerate'
      ? [
          '[Content_Types].xml',
          '_rels/.rels',
          sourceMainPart,
          relationshipPartFor(sourceMainPart),
        ]
      : []
  );

  const queue: string[] = [];

  for (const rel of readRelationships(sourceEntries, sourceMainPart)) {
    if (!rel.targetPart) continue;
    if (docxMainPartOnEdit(rel.type) === disposition) {
      queue.push(rel.targetPart);
    }
  }

  while (queue.length > 0) {
    const part = queue.shift();

    if (!part || collected.has(part)) continue;
    collected.add(part);
    const relsPart = relationshipPartFor(part);

    if (sourceEntries.has(relsPart)) {
      collected.add(relsPart);
      if (disposition === 'regenerate') {
        for (const childRel of readRelationships(sourceEntries, part)) {
          if (!childRel.external && childRel.targetPart) {
            queue.push(childRel.targetPart);
          }
        }
      }
    }
  }

  return collected;
};

const yieldFooterNameToSource = (
  sourceEntries: ReadonlyMap<string, Uint8Array>,
  generatedEntries: Map<string, Uint8Array>
) => {
  const from = `${FOOTER_FILE_NAME}.xml`;
  // Package part names match without regard to case.
  const sourceNames = new Set(
    [...sourceEntries.keys()].map((name) => name.toLowerCase())
  );
  const taken = new Set([
    ...sourceNames,
    ...[...generatedEntries.keys()].map((name) => name.toLowerCase()),
  ]);

  if (
    !(
      generatedEntries.has(`word/${from}`) &&
      sourceNames.has(`word/${from}`.toLowerCase())
    )
  ) {
    return;
  }
  let index = 1;

  while (taken.has(`word/${FOOTER_FILE_NAME}${index}.xml`.toLowerCase())) {
    index += 1;
  }
  const to = `${FOOTER_FILE_NAME}${index}.xml`;
  const rename = (part: string, find: string, replace: string) => {
    const source = decodeXml(generatedEntries.get(part) ?? new Uint8Array());

    if (source.split(find).length !== 2) {
      throw new Error(`Generated DOCX part ${part} must name ${from} once.`);
    }
    const value = encodeXml(source.replace(find, replace));

    generatedEntries.set(part, value);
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

export type PreserveDocxSourceOptions = Readonly<{
  built?: BuiltOoxmlPackage;
  compiled?: CompiledDocxDocument;
  currentComments?: readonly DocxComment[];
  currentDocument?: EditorDocumentValue;
  dirtyRevisionAuthors?: boolean;
  hasCommentsOption?: boolean;
  hasMarginsOption?: boolean;
  hasPageNumberOption?: boolean;
  hasPageSizeOrOrientationOption?: boolean;
  hasStyleOverride?: boolean;
  projection?: 'accepted' | 'proposed' | 'review';
  skipHeaderFooterPreservation?: boolean;
  sourcePackage?: BoundedDocxPackage;
}>;

export const preserveDocxSource = async (
  generated: Blob | ReadonlyMap<string, Uint8Array>,
  source: DocxSourceLease,
  signal?: AbortSignal,
  options?: PreserveDocxSourceOptions
): Promise<
  Readonly<{ blob: Blob; diagnostics: readonly DocxDiagnostic[] }>
> => {
  throwIfDocxAborted(signal);
  let fallbackEntries: ReadonlyMap<string, Uint8Array> | null = null;
  const fallbackBlob = async () =>
    fallbackEntries
      ? writeDocxPackage(fallbackEntries, { signal })
      : generated instanceof Blob
        ? generated
        : writeDocxPackage(generated, { signal });
  const [sourcePackage, generatedEntries] = await Promise.all([
    options?.sourcePackage
      ? Promise.resolve(options.sourcePackage)
      : readBoundedDocxPackage(source.blob, source.limits, signal),
    generated instanceof Blob
      ? readRawZipEntries(generated, signal)
      : Promise.resolve(new Map(generated)),
  ]);
  throwIfDocxAborted(signal);

  if (
    options?.built &&
    options.compiled &&
    options.currentDocument &&
    options.projection &&
    !options.hasStyleOverride
  ) {
    const patched = tryPatchDocxEnvelope(source, {
      built: options.built,
      compiled: options.compiled,
      currentComments: options.currentComments ?? [],
      currentDocument: options.currentDocument,
      dirtyRevisionAuthors: options.dirtyRevisionAuthors,
      hasCommentsOption: options.hasCommentsOption ?? false,
      hasMarginsOption: options.hasMarginsOption ?? false,
      hasPageNumberOption: options.hasPageNumberOption ?? false,
      hasPageSizeOrOrientationOption:
        options.hasPageSizeOrOrientationOption ?? false,
      projection: options.projection,
      sourcePackage,
    });

    if (patched) {
      throwIfDocxAborted(signal);
      const patchedBlob = await writeDocxPackage(patched.entries, { signal });

      throwIfDocxAborted(signal);
      try {
        await readBoundedDocxPackage(patchedBlob, OUTPUT_LIMITS, signal);
        throwIfDocxAborted(signal);

        return Object.freeze({
          blob: patchedBlob,
          diagnostics: patched.diagnostics,
        });
      } catch (error) {
        if (signal?.aborted) throwIfDocxAborted(signal);
        if (!(error instanceof DocxPackageError)) throw error;
      }
    }

    // Envelope patching declined or failed validation while skipReviewPart was set;
    // restore the generated review part before legacy overlay or clean fallback.
    if (attachFinalReviewPart(generatedEntries, options.compiled)) {
      fallbackEntries = new Map(generatedEntries);
    }
  }
  yieldFooterNameToSource(sourcePackage.entries, generatedEntries);
  throwIfDocxAborted(signal);
  const sourceContentTypesSource = sourcePackage.entries.get(
    '[Content_Types].xml'
  );
  const generatedContentTypesSource = generatedEntries.get(
    '[Content_Types].xml'
  );
  const generatedRootRelationshipsSource = generatedEntries.get('_rels/.rels');

  if (
    !(
      sourceContentTypesSource &&
      generatedContentTypesSource &&
      generatedRootRelationshipsSource
    )
  ) {
    return Object.freeze({
      blob: await fallbackBlob(),
      diagnostics: Object.freeze([sourceUnavailableOverlayDiagnostic()]),
    });
  }
  const sourceContentTypes = readContentTypes(sourceContentTypesSource);
  const generatedContentTypes = readContentTypes(generatedContentTypesSource);
  const generatedParts = new Set(
    [...generatedEntries.keys()].map((part) => part.toLowerCase())
  );
  const copiedParts = new Set<string>();
  const copiedContentTypes = new Map<string, string>();
  const replacements = new Map<string, Uint8Array>();
  const diagnostics: DocxDiagnostic[] = [];
  const diagnosed = new Set<string>();
  const diagnose = (
    part: string,
    reason: Extract<DocxDiagnostic, { code: 'source-part-omitted' }>['reason']
  ) => {
    const key = `${reason}:${part}`;

    if (diagnosed.has(key)) return;
    diagnosed.add(key);
    diagnostics.push(omissionDiagnostic(part, reason));
  };
  const collectOverlayCandidate = (start: string) =>
    collectTransitiveSourceParts(
      start,
      sourcePackage.entries,
      sourceContentTypes,
      copiedParts,
      {
        generatedContentTypes,
        generatedParts,
        missingContentTypeReason: 'conflict',
      }
    );

  const generatedRootRelationships = parseXmlTree(
    decodeXml(generatedRootRelationshipsSource)
  );
  const regeneratedRootParts = new Set<string>();
  const droppedRootParts = new Set<string>();

  for (const relationship of readRelationships(sourcePackage.entries, '')) {
    const part = relationship.targetPart;
    const onEdit = docxRootPartOnEdit(relationship.type);

    if (!(part && onEdit)) {
      throw new Error(
        `Retained DOCX root relationship ${relationship.id} was not admitted.`
      );
    }
    switch (onEdit) {
      case 'carry': {
        const candidate = collectOverlayCandidate(part);

        if (!candidate.ok) {
          diagnose(candidate.part, candidate.reason);
          break;
        }
        let partOverrides: Map<string, Uint8Array> | undefined;

        if (relationship.type === CUSTOM_PROPERTIES_RELATIONSHIP) {
          const rawBytes = sourcePackage.entries.get(part);

          if (rawBytes) {
            const sanitized = sanitizeCustomPropertiesXml(rawBytes);

            if (sanitized === null) {
              droppedRootParts.add(part);
              break;
            }
            if (sanitized !== rawBytes) {
              partOverrides = new Map([[part, sanitized]]);
            }
          }
        }
        commitTransitiveParts(
          candidate,
          generatedEntries,
          copiedParts,
          copiedContentTypes,
          partOverrides
        );
        appendDocRelationship(
          generatedRootRelationships,
          relationship,
          nextDocumentRelationshipId(generatedRootRelationships, 'rIdSource')
        );
        break;
      }
      case 'drop': {
        droppedRootParts.add(part);
        break;
      }
      case 'regenerate': {
        regeneratedRootParts.add(part);
        break;
      }
    }
  }

  const sourceMainPart = sourcePackage.mainDocumentPart;
  const sourceMainRelsPart = relationshipPartFor(sourceMainPart);
  const sourceDocumentSource = sourcePackage.entries.get(sourceMainPart);
  const generatedDocumentSource = generatedEntries.get('word/document.xml');
  const sourceDocumentRelationshipsSource =
    sourcePackage.entries.get(sourceMainRelsPart);
  const generatedDocumentRelationshipsSource = generatedEntries.get(
    'word/_rels/document.xml.rels'
  );
  const generatedDocumentRelationships = generatedDocumentRelationshipsSource
    ? parseXmlTree(decodeXml(generatedDocumentRelationshipsSource))
    : null;

  if (
    !options?.skipHeaderFooterPreservation &&
    sourceDocumentSource &&
    generatedDocumentSource &&
    sourceDocumentRelationshipsSource &&
    generatedDocumentRelationships
  ) {
    const sourceDocument = parseXmlTree(decodeXml(sourceDocumentSource));
    const generatedDocument = parseXmlTree(decodeXml(generatedDocumentSource));
    const sourceSections = wordElements(sourceDocument, 'sectPr');
    const generatedSections = wordElements(generatedDocument, 'sectPr');
    const headerFooterRelationships = readRelationships(
      sourcePackage.entries,
      sourceMainPart
    ).filter((relationship) => /\/(?:header|footer)$/.test(relationship.type));

    if (sourceSections.length !== 1 || generatedSections.length !== 1) {
      for (const relationship of headerFooterRelationships) {
        diagnose(
          relationship.targetPart ?? relationship.target,
          'multiple-sections'
        );
      }
    } else {
      const relationshipById = new Map(
        headerFooterRelationships.map((relationship) => [
          relationship.id,
          relationship,
        ])
      );
      const acceptedReferences: XmlElement[] = [];
      const isReference = (element: XmlElement) =>
        (element.uri === WORD_NAMESPACE || element.uri === '') &&
        (element.local === 'headerReference' ||
          element.local === 'footerReference');
      const slotOf = (reference: XmlElement) =>
        `${reference.local} ${wordAttr(reference, 'type') ?? 'default'}`;
      // A section holds one header and one footer of each type, so a
      // generated footer, such as the page-number one, keeps its slot.
      const generatedSlots = new Set(
        xmlChildElements(generatedSections[0]).filter(isReference).map(slotOf)
      );
      const displacedParts = new Set<string>();
      const generatedFooter = xmlChildElements(generatedSections[0]).find(
        (element) =>
          isReference(element) && slotOf(element) === 'footerReference default'
      );

      for (const reference of xmlChildElements(sourceSections[0]).filter(
        isReference
      )) {
        const sourceId = relAttr(reference, 'id');
        const relationship = sourceId
          ? relationshipById.get(sourceId)
          : undefined;

        if (!relationship?.targetPart) {
          diagnose(
            relationship?.target ?? sourceId ?? sourceMainPart,
            'unreachable'
          );
          continue;
        }
        if (generatedSlots.has(slotOf(reference))) {
          displacedParts.add(relationship.targetPart);
          continue;
        }
        const candidate = collectOverlayCandidate(relationship.targetPart);

        if (!candidate.ok) {
          diagnose(candidate.part, candidate.reason);
          continue;
        }
        let headerFooterOverrides: Map<string, Uint8Array> | undefined;
        const rawHeaderFooterBytes = sourcePackage.entries.get(
          relationship.targetPart
        );

        if (rawHeaderFooterBytes) {
          try {
            const storyDoc = parseXmlTree(decodeXml(rawHeaderFooterBytes));
            let mutated = stripCommentAnchorsFromStory(storyDoc.root);

            if (options?.projection && options.projection !== 'review') {
              sanitizeNonReviewElement(
                storyDoc.root,
                options.projection,
                collectHiddenStyleInfo(sourcePackage)
              );
              mutated = true;
            }
            if (mutated) {
              headerFooterOverrides = new Map([
                [
                  relationship.targetPart,
                  encodeXml(serializeXmlTree(storyDoc, true)),
                ],
              ]);
            }
          } catch {
            if (options?.projection && options.projection !== 'review') {
              diagnose(relationship.targetPart, 'unreachable');
              continue;
            }
          }
        }
        commitTransitiveParts(
          candidate,
          generatedEntries,
          copiedParts,
          copiedContentTypes,
          headerFooterOverrides
        );
        const id = nextDocumentRelationshipId(
          generatedDocumentRelationships,
          'rIdSource'
        );

        appendDocRelationship(
          generatedDocumentRelationships,
          relationship,
          id,
          relativeTargetFrom('word/document.xml', relationship.targetPart)
        );
        const referenceType = wordAttr(reference, 'type');
        const clone = xmlCreateElement(`w:${reference.local}`, WORD_NAMESPACE, [
          ...(referenceType
            ? [xmlAttr('w:type', referenceType, WORD_NAMESPACE)]
            : []),
          xmlAttr('r:id', id, OFFICE_RELATIONSHIPS_NAMESPACE),
        ]);

        acceptedReferences.push(clone);
      }

      for (const part of displacedParts) {
        if (!copiedParts.has(part.toLowerCase())) diagnose(part, 'conflict');
      }
      for (const reference of acceptedReferences.reverse()) {
        xmlInsertBefore(
          generatedSections[0],
          reference,
          generatedSections[0].children[0] ?? null
        );
      }
      if (acceptedReferences.length > 0) {
        copyTitlePageFlag(sourceSections[0], generatedSections[0]);
        const evenAndOdd = copyEvenOddFlag(
          sourcePackage.entries,
          sourceMainPart,
          generatedEntries,
          replacements
        );

        if (generatedFooter) {
          const section = generatedSections[0];
          const slots = new Set(
            xmlChildElements(section).filter(isReference).map(slotOf)
          );
          const titlePage = xmlChildElements(section).some(
            (element) => element.local === 'titlePg'
          );

          // With titlePg or evenAndOddHeaders on, Word shows the first-page or
          // even-page footer instead of the default one, so a slot the source
          // leaves empty also gets the generated footer.
          for (const type of [
            ...(titlePage ? ['first'] : []),
            ...(evenAndOdd ? ['even'] : []),
          ]) {
            if (slots.has(`footerReference ${type}`)) continue;
            const id = relAttr(generatedFooter, 'id');

            if (!id) throw new Error('Generated DOCX footer has no r:id.');
            const reference = xmlCreateElement(
              'w:footerReference',
              WORD_NAMESPACE,
              [
                xmlAttr('w:type', type, WORD_NAMESPACE),
                xmlAttr('r:id', id, OFFICE_RELATIONSHIPS_NAMESPACE),
              ]
            );

            xmlInsertBefore(section, reference, generatedFooter);
          }
        }
        replacements.set(
          'word/document.xml',
          encodeXml(serializeXmlTree(generatedDocument))
        );
      }
    }
  }

  for (const [part, contentType] of copiedContentTypes) {
    if (contentTypeFor(generatedContentTypes, part) === contentType) continue;
    const override = xmlCreateElement(
      'Override',
      generatedContentTypes.document.root.uri,
      [xmlAttr('PartName', `/${part}`), xmlAttr('ContentType', contentType)]
    );

    xmlAppendChild(generatedContentTypes.document.root, override);
  }

  replacements.set(
    '_rels/.rels',
    encodeXml(serializeXmlTree(generatedRootRelationships))
  );
  if (generatedDocumentRelationships) {
    replacements.set(
      'word/_rels/document.xml.rels',
      encodeXml(serializeXmlTree(generatedDocumentRelationships))
    );
  }
  replacements.set(
    '[Content_Types].xml',
    encodeXml(serializeXmlTree(generatedContentTypes.document))
  );
  for (const [part, value] of replacements) generatedEntries.set(part, value);

  const regeneratedMainParts = collectMainPartsByDisposition(
    sourcePackage.entries,
    sourceMainPart,
    'regenerate'
  );
  const droppedMainParts = collectMainPartsByDisposition(
    sourcePackage.entries,
    sourceMainPart,
    'drop'
  );

  for (const part of sourcePackage.entries.keys()) {
    if (
      copiedParts.has(part.toLowerCase()) ||
      regeneratedRootParts.has(part) ||
      regeneratedMainParts.has(part)
    ) {
      continue;
    }
    diagnose(
      part,
      droppedRootParts.has(part) || droppedMainParts.has(part)
        ? 'invalidated'
        : activePart(part)
          ? 'active-content'
          : 'unreachable'
    );
  }

  throwIfDocxAborted(signal);
  const blob = await writeDocxPackage(generatedEntries, { signal });
  throwIfDocxAborted(signal);

  try {
    await readBoundedDocxPackage(blob, OUTPUT_LIMITS, signal);
    throwIfDocxAborted(signal);
  } catch (error) {
    if (signal?.aborted) throwIfDocxAborted(signal);
    if (!(error instanceof DocxPackageError)) throw error;

    return Object.freeze({
      blob: await fallbackBlob(),
      diagnostics: Object.freeze([sourceUnavailableOverlayDiagnostic()]),
    });
  }

  return Object.freeze({
    blob,
    diagnostics: Object.freeze(diagnostics),
  });
};
