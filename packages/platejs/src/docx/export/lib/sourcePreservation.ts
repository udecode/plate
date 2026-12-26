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
  encodeXml,
  readContentTypes,
  readRelationships,
  relationshipPartFor,
  type DocxRelationship,
} from '../../internal/packageParts';
import type { EditorDocumentValue } from '../../internal/plateAdapter.internal';
import type { DocxSourceLease } from '../../internal/source';
import { docxMainPartOnEdit } from '../../internal/sourceEligibility';
import { collectHiddenStyleInfo } from '../../internal/sourceEnvelope';
import type { DocxComment, DocxDiagnostic } from '../../internal/types';
import {
  parseXmlTree,
  RELATIONSHIPS_NAMESPACE,
  serializeXmlTree,
  WORD_MAIN_NAMESPACE,
  wordAttr,
  wordElements,
  xmlAppendChild,
  xmlAttr,
  xmlChildElements,
  xmlCreateElement,
  xmlGetAttribute,
  xmlInsertBefore,
  type XmlElement,
} from '../../internal/xmlTree';
import type { CompiledDocxDocument } from './compileAst';
import type { BuiltOoxmlPackage } from './ooxmlBuilder';
import {
  attachFinalReviewPart,
  collectMainPartsMatching,
} from './opcPackageAssembly';
import {
  appendRelationshipElement,
  createOmissionDiagnoser,
  nextDocumentRelationshipId,
  relativeTargetFrom,
  sourceUnavailableOverlayDiagnostic,
} from './opcRelationships.internal';
import { OUTPUT_LIMITS } from './outputSafety';
import { tryPatchDocxEnvelope } from './sourceEnvelopePatcher';
import {
  carrySafeRootParts,
  copyTransitiveSourcePart,
  finalizePreservedPackageTail,
  yieldFooterNameToSource,
} from './sourceOpcShared.internal';
import {
  applyGeneratedFooterToSection,
  copyEvenOddFlag,
  copyTitlePageFlag,
} from './sourceXmlSanitize.internal';

const relAttr = (element: XmlElement, local: string) =>
  xmlGetAttribute(element, local, RELATIONSHIPS_NAMESPACE) ??
  xmlGetAttribute(element, local);

const writeValidatedDocxBlob = async (
  entries: ReadonlyMap<string, Uint8Array>,
  signal?: AbortSignal
): Promise<Blob | null> => {
  throwIfDocxAborted(signal);
  const blob = await writeDocxPackage(entries, { signal });

  throwIfDocxAborted(signal);
  try {
    await readBoundedDocxPackage(blob, OUTPUT_LIMITS, signal);
    throwIfDocxAborted(signal);

    return blob;
  } catch (error) {
    if (signal?.aborted) throwIfDocxAborted(signal);
    if (!(error instanceof DocxPackageError)) throw error;

    return null;
  }
};

const collectMainPartsByDisposition = (
  sourceEntries: ReadonlyMap<string, Uint8Array>,
  sourceMainPart: string,
  disposition: 'drop' | 'regenerate'
): Set<string> =>
  collectMainPartsMatching(
    sourceEntries,
    sourceMainPart,
    (relType) => docxMainPartOnEdit(relType) === disposition,
    {
      includeChildRels: disposition === 'regenerate',
      seedCoreParts: disposition === 'regenerate',
    }
  );

type PreserveDocxSourceOptions = Readonly<{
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
      const patchedBlob = await writeValidatedDocxBlob(patched.entries, signal);

      if (patchedBlob) {
        return Object.freeze({
          blob: patchedBlob,
          diagnostics: patched.diagnostics,
        });
      }
    }

    if (attachFinalReviewPart(generatedEntries, options.compiled)) {
      fallbackEntries = new Map(generatedEntries);
    }
  }
  yieldFooterNameToSource(sourcePackage.entries, generatedEntries);
  throwIfDocxAborted(signal);

  const sourceCtSource = sourcePackage.entries.get('[Content_Types].xml');
  const generatedCtSource = generatedEntries.get('[Content_Types].xml');
  const generatedRootRelsSource = generatedEntries.get('_rels/.rels');

  if (!(sourceCtSource && generatedCtSource && generatedRootRelsSource)) {
    return Object.freeze({
      blob: await fallbackBlob(),
      diagnostics: Object.freeze([sourceUnavailableOverlayDiagnostic()]),
    });
  }
  const sourceContentTypes = readContentTypes(sourceCtSource);
  const generatedContentTypes = readContentTypes(generatedCtSource);
  const generatedParts = new Set(
    [...generatedEntries.keys()].map((part) => part.toLowerCase())
  );
  const copiedParts = new Set<string>();
  const copiedContentTypes = new Map<string, string>();
  const replacements = new Map<string, Uint8Array>();
  const { diagnose, diagnostics } = createOmissionDiagnoser();
  const generatedRootRelationships = parseXmlTree(
    decodeXml(generatedRootRelsSource)
  );
  const regeneratedRootParts = new Set<string>();
  const droppedRootParts = new Set<string>();

  carrySafeRootParts({
    copiedContentTypes,
    copiedParts,
    diagnose,
    droppedRootParts,
    finalEntries: generatedEntries,
    generatedContentTypes,
    generatedParts,
    missingContentTypeReason: 'conflict',
    regeneratedRootParts,
    rootRelsDoc: generatedRootRelationships,
    sourceContentTypes,
    sourceEntries: sourcePackage.entries,
    strictAdmit: true,
  });

  const sourceMainPart = sourcePackage.mainDocumentPart;
  const sourceDocumentSource = sourcePackage.entries.get(sourceMainPart);
  const generatedDocumentSource = generatedEntries.get('word/document.xml');
  const sourceDocRelsSource = sourcePackage.entries.get(
    relationshipPartFor(sourceMainPart)
  );
  const generatedDocRelsSource = generatedEntries.get(
    'word/_rels/document.xml.rels'
  );
  const generatedDocumentRelationships = generatedDocRelsSource
    ? parseXmlTree(decodeXml(generatedDocRelsSource))
    : null;

  if (
    !options?.skipHeaderFooterPreservation &&
    sourceDocumentSource &&
    generatedDocumentSource &&
    sourceDocRelsSource &&
    generatedDocumentRelationships
  ) {
    const sourceDoc = parseXmlTree(decodeXml(sourceDocumentSource));
    const generatedDoc = parseXmlTree(decodeXml(generatedDocumentSource));
    const sourceSections = wordElements(sourceDoc, 'sectPr');
    const generatedSections = wordElements(generatedDoc, 'sectPr');
    const hfRels = readRelationships(
      sourcePackage.entries,
      sourceMainPart
    ).filter((rel) => /\/(?:header|footer)$/.test(rel.type));

    if (sourceSections.length !== 1 || generatedSections.length !== 1) {
      for (const rel of hfRels) {
        diagnose(rel.targetPart ?? rel.target, 'multiple-sections');
      }
    } else {
      const relById = new Map<string, DocxRelationship>(
        hfRels.map((rel) => [rel.id, rel])
      );
      const isRef = (el: XmlElement) =>
        (el.uri === WORD_MAIN_NAMESPACE || el.uri === '') &&
        (el.local === 'headerReference' || el.local === 'footerReference');
      const slotOf = (ref: XmlElement) =>
        `${ref.local} ${wordAttr(ref, 'type') ?? 'default'}`;
      const generatedSlots = new Set(
        xmlChildElements(generatedSections[0]).filter(isRef).map(slotOf)
      );
      const generatedFooter = xmlChildElements(generatedSections[0]).find(
        (el) => isRef(el) && slotOf(el) === 'footerReference default'
      );
      const hiddenStyles =
        options?.projection && options.projection !== 'review'
          ? collectHiddenStyleInfo(sourcePackage)
          : undefined;
      const acceptedRefs: XmlElement[] = [];
      const displacedParts = new Set<string>();

      for (const ref of xmlChildElements(sourceSections[0]).filter(isRef)) {
        const sourceId = relAttr(ref, 'id');
        const rel = sourceId ? relById.get(sourceId) : undefined;

        if (!rel?.targetPart) {
          diagnose(rel?.target ?? sourceId ?? sourceMainPart, 'unreachable');
          continue;
        }
        if (generatedSlots.has(slotOf(ref))) {
          displacedParts.add(rel.targetPart);
          continue;
        }
        const copied = copyTransitiveSourcePart(
          rel.targetPart,
          sourcePackage.entries,
          sourceContentTypes,
          generatedEntries,
          copiedParts,
          copiedContentTypes,
          {
            generatedContentTypes,
            generatedParts,
            hiddenStyles,
            missingContentTypeReason: 'conflict',
            projection: options?.projection,
            sanitizeStoryXml: true,
          }
        );

        if (!copied.ok) {
          diagnose(copied.part, copied.reason);
          continue;
        }
        if (generatedDocumentRelationships.root.local !== 'Relationships') {
          throw new Error('DOCX relationship part has an invalid root.');
        }
        const id = nextDocumentRelationshipId(
          generatedDocumentRelationships,
          'rIdSource'
        );

        appendRelationshipElement(generatedDocumentRelationships.root, {
          id,
          target: relativeTargetFrom('word/document.xml', rel.targetPart),
          type: rel.type,
        });
        const refType = wordAttr(ref, 'type');

        acceptedRefs.push(
          xmlCreateElement(`w:${ref.local}`, WORD_MAIN_NAMESPACE, [
            ...(refType
              ? [xmlAttr('w:type', refType, WORD_MAIN_NAMESPACE)]
              : []),
            xmlAttr('r:id', id, RELATIONSHIPS_NAMESPACE),
          ])
        );
      }

      for (const part of displacedParts) {
        if (!copiedParts.has(part.toLowerCase())) diagnose(part, 'conflict');
      }
      for (const ref of acceptedRefs.reverse()) {
        xmlInsertBefore(
          generatedSections[0],
          ref,
          generatedSections[0].children[0] ?? null
        );
      }
      if (acceptedRefs.length > 0) {
        copyTitlePageFlag(sourceSections[0], generatedSections[0]);
        const evenAndOdd = copyEvenOddFlag(
          sourcePackage.entries,
          sourceMainPart,
          generatedEntries,
          replacements
        );

        if (generatedFooter) {
          const id = relAttr(generatedFooter, 'id');

          if (!id) throw new Error('Generated DOCX footer has no r:id.');
          applyGeneratedFooterToSection(generatedSections[0], id, evenAndOdd);
        }
        replacements.set(
          'word/document.xml',
          encodeXml(serializeXmlTree(generatedDoc))
        );
      }
    }
  }

  for (const [part, contentType] of copiedContentTypes) {
    if (contentTypeFor(generatedContentTypes, part) === contentType) continue;
    xmlAppendChild(
      generatedContentTypes.document.root,
      xmlCreateElement('Override', generatedContentTypes.document.root.uri, [
        xmlAttr('PartName', `/${part}`),
        xmlAttr('ContentType', contentType),
      ])
    );
  }

  for (const [part, value] of replacements) generatedEntries.set(part, value);
  finalizePreservedPackageTail(generatedEntries, {
    buildContentTypes: () =>
      encodeXml(serializeXmlTree(generatedContentTypes.document)),
    copiedParts,
    diagnose,
    docRelsDoc: generatedDocumentRelationships,
    droppedMainParts: collectMainPartsByDisposition(
      sourcePackage.entries,
      sourceMainPart,
      'drop'
    ),
    droppedRootParts,
    regeneratedMainParts: collectMainPartsByDisposition(
      sourcePackage.entries,
      sourceMainPart,
      'regenerate'
    ),
    regeneratedRootParts,
    rootRelsDoc: generatedRootRelationships,
    sourceEntries: sourcePackage.entries,
  });

  const blob = await writeValidatedDocxBlob(generatedEntries, signal);

  if (!blob) {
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
