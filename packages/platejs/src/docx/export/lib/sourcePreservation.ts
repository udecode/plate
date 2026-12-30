import type { DocumentJSON, EditorSchema } from '../../../core';
import { selectionRoot } from '../../../core/tree-selection';
import { throwIfDocxAborted } from '../../internal/abort';
import type { DocxDoc } from '../../internal/docxCodec';
import {
  type BoundedDocxPackage,
  DocxPackageError,
  readBoundedDocxPackage,
  readRawZipEntries,
  writeDocxPackage,
} from '../../internal/docxPackage';
import {
  activeClaim,
  activePart,
  appendRelationshipElement,
  collectUsedRelationshipIds,
  contentTypeFor,
  createOmissionDiagnoser,
  CUSTOM_PROPERTIES_RELATIONSHIP,
  decodeXml,
  type DocxContentTypeIndex,
  type DocxRelationship,
  encodeXml,
  getEntryCaseInsensitive,
  HYPERLINK_RELATIONSHIP,
  nextDocumentRelationshipId,
  nextRelationshipId,
  readContentTypes,
  readRelationships,
  relationshipPartFor,
  relativeTargetFrom,
  sourceUnavailableOverlayDiagnostic,
} from '../../internal/packageParts';
import {
  type Margins,
  type PageLineNumbersConfig,
  type PageSettings,
  type PageSize,
  type PageWatermarkConfig,
  readDocumentPageSettings,
  resolveDocxPageSettingsForNodes,
} from '../../internal/pageLayout';
import {
  acquireDocxSource,
  docxMainPartOnEdit,
  docxRootPartOnEdit,
  type DocxSource,
  type DocxSourceLease,
  isDocxHyperlinkTarget,
} from '../../internal/source';
import {
  collectHiddenStyleInfo,
  type DocxHiddenStyleInfo,
} from '../../internal/sourceEnvelope';
import type { DocxComment, DocxDiagnostic } from '../../internal/types';
import { deepEqual } from '../../internal/units';
import type { DocxExportStyles } from '../../internal/wordStyles';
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
  type XmlDocument,
  type XmlElement,
  xmlElements,
  xmlGetAttribute,
  xmlInsertBefore,
  xmlRemoveNode,
  xmlSetAttribute,
} from '../../internal/xmlTree';
import type { DocxInkPassage } from './docxInk.internal';
import {
  buildFinalReviewPartEntries,
  buildOoxmlEntries,
  buildOoxmlPackage,
  type BuiltOoxmlPackage,
} from './ooxmlBuilder';
import { OUTPUT_LIMITS } from './outputSafety';
import { tryPatchDocxEnvelope } from './sourcePatcher.internal';
import {
  applyGeneratedFooterToSection,
  collectMainPartsMatching,
  computeDocxIdSeeds,
  copyEvenOddFlag,
  copyTitlePageFlag,
  finalizePreservedPackageTail,
  sanitizeNonReviewElement,
  stripCommentAnchorsFromStory,
  yieldFooterNameToSource,
} from './sourceXmlHelpers.internal';

const STORY_XML_CT =
  /wordprocessingml\.(?:header|footer|endnotes|footnotes|comments)\+xml$/i;
const CUSTOM_XML_REL = `${RELATIONSHIPS_NAMESPACE}/customXml`;
const CUSTOM_XML_PROPS_CT =
  'application/vnd.openxmlformats-officedocument.customXmlProperties+xml';
type OmissionDiagnose = ReturnType<typeof createOmissionDiagnoser>['diagnose'];
type FailureReason =
  | 'active-content'
  | 'conflict'
  | 'external-relationship'
  | 'unreachable';
type TransitiveCopyResult =
  | {
      contentTypes: ReadonlyMap<string, string>;
      ok: true;
      parts: ReadonlyMap<string, Uint8Array>;
    }
  | { ok: false; part: string; reason: FailureReason };

export type SourceExportOptionsSnapshot = Readonly<{
  fontFamily?: string;
  lineNumbers?: PageLineNumbersConfig;
  margins?: Margins;
  orientation?: 'landscape' | 'portrait';
  pageNumber?: boolean;
  pageSize?: PageSize;
  projection: 'accepted' | 'proposed' | 'review';
  signal?: AbortSignal;
  styles?: DocxExportStyles;
  title?: string;
  watermark?: PageWatermarkConfig;
}>;

const stripIds = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(stripIds);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (k !== 'id' && v !== undefined) out[k] = stripIds(v);
    }
    return out;
  }
  return value;
};

const stripDocForCompare = (doc: DocumentJSON): unknown => {
  const { records, ...rest } = doc;
  if (!records) return stripIds(rest);
  const kept: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(records)) {
    if (!k.startsWith('comment-')) kept[k] = v;
  }
  return stripIds(
    Object.keys(kept).length > 0 ? { ...rest, records: kept } : rest
  );
};

const sanitizeCustomPropertiesXml = (
  bytes: Uint8Array,
  survivingBookmarks?: ReadonlySet<string>
): Uint8Array | null => {
  const doc = parseXmlTree(decodeXml(bytes));
  const kept: XmlElement[] = [];
  let removed = false;
  for (const prop of xmlChildElements(doc.root)) {
    if (prop.local !== 'property') continue;
    const lt = xmlGetAttribute(prop, 'linkTarget');
    if (
      lt !== undefined &&
      (!survivingBookmarks || !survivingBookmarks.has(lt))
    ) {
      xmlRemoveNode(prop);
      removed = true;
    } else kept.push(prop);
  }
  if (!removed) return bytes;
  if (kept.length === 0) return null;
  kept.forEach((p, i) => xmlSetAttribute(p, xmlAttr('pid', String(i + 2))));
  return encodeXml(serializeXmlTree(doc, true));
};

const collectTransitiveSourceParts = (
  startPart: string,
  src: ReadonlyMap<string, Uint8Array>,
  srcCt: DocxContentTypeIndex,
  copied: ReadonlySet<string>,
  opts: {
    generatedContentTypes?: DocxContentTypeIndex;
    generatedParts?: ReadonlySet<string>;
    missingContentTypeReason: 'conflict' | 'unreachable';
    transformPart?: (
      part: string,
      rawBytes: Uint8Array,
      ct: string
    ) => Uint8Array | null;
  }
): TransitiveCopyResult => {
  const queue = [startPart];
  const parts = new Map<string, Uint8Array>();
  const contentTypes = new Map<string, string>();
  const visited = new Set<string>();
  const check = (
    partPath: string,
    checkOv: boolean
  ):
    | { ct: string; ok: true }
    | { ok: false; part: string; reason: FailureReason } => {
    const key = partPath.toLowerCase();
    if (activePart(partPath)) {
      return { ok: false, part: partPath, reason: 'active-content' };
    }
    if (opts.generatedParts?.has(key)) {
      return { ok: false, part: partPath, reason: 'conflict' };
    }
    const ct = contentTypeFor(srcCt, partPath);
    if (!ct) {
      return {
        ok: false,
        part: partPath,
        reason: opts.missingContentTypeReason,
      };
    }
    if (checkOv) {
      if (activeClaim(ct)) {
        return { ok: false, part: partPath, reason: 'active-content' };
      }
      const gCt = opts.generatedContentTypes?.overrides.get(key);
      if (gCt !== undefined && gCt !== ct) {
        return { ok: false, part: partPath, reason: 'conflict' };
      }
    }
    return { ct, ok: true };
  };
  while (queue.length > 0) {
    const part = queue.shift();
    if (!part) continue;
    const key = part.toLowerCase();
    if (visited.has(key) || copied.has(key)) continue;
    visited.add(key);
    const raw = getEntryCaseInsensitive(src, part);
    if (!raw) return { ok: false, part, reason: 'unreachable' };
    const checked = check(part, true);
    if (!checked.ok) return checked;
    const finalBytes = opts.transformPart
      ? opts.transformPart(part, raw, checked.ct)
      : raw;
    if (finalBytes === null) return { ok: false, part, reason: 'unreachable' };
    parts.set(part, finalBytes);
    contentTypes.set(part, checked.ct);
    const relsPart = relationshipPartFor(part);
    const relsBytes = getEntryCaseInsensitive(src, relsPart);
    if (relsBytes) {
      const cr = check(relsPart, false);
      if (!cr.ok) return cr;
      parts.set(relsPart, relsBytes);
      contentTypes.set(relsPart, cr.ct);
    }
    for (const rel of readRelationships(src, part)) {
      if (rel.external) {
        if (
          rel.type === HYPERLINK_RELATIONSHIP &&
          isDocxHyperlinkTarget(rel.target)
        ) {
          continue;
        }
        return { ok: false, part, reason: 'external-relationship' };
      }
      if (activeClaim(rel.type)) {
        return { ok: false, part, reason: 'active-content' };
      }
      if (!rel.targetPart) return { ok: false, part, reason: 'unreachable' };
      queue.push(rel.targetPart);
    }
  }
  return { contentTypes, ok: true, parts };
};

const commitTransitiveParts = (
  res: Extract<TransitiveCopyResult, { ok: true }>,
  target: Map<string, Uint8Array>,
  copiedParts: Set<string>,
  copiedCt: Map<string, string>,
  overrides?: ReadonlyMap<string, Uint8Array>
) => {
  for (const [p, b] of res.parts) {
    target.set(p, overrides?.get(p) ?? b);
    copiedParts.add(p.toLowerCase());
  }
  for (const [p, ct] of res.contentTypes) copiedCt.set(p, ct);
};

export const copyTransitiveSourcePart = (
  startPart: string,
  src: ReadonlyMap<string, Uint8Array>,
  srcCt: DocxContentTypeIndex,
  target: Map<string, Uint8Array>,
  copiedParts: Set<string>,
  copiedCt: Map<string, string>,
  opts: {
    generatedContentTypes?: DocxContentTypeIndex;
    generatedParts?: ReadonlySet<string>;
    hiddenStyles?: DocxHiddenStyleInfo;
    missingContentTypeReason?: 'conflict' | 'unreachable';
    overrides?: ReadonlyMap<string, Uint8Array>;
    projection?: 'accepted' | 'proposed' | 'review';
    sanitizeStoryXml: boolean;
  }
) => {
  const res = collectTransitiveSourceParts(startPart, src, srcCt, copiedParts, {
    generatedContentTypes: opts.generatedContentTypes,
    generatedParts: opts.generatedParts,
    missingContentTypeReason: opts.missingContentTypeReason ?? 'unreachable',
    transformPart: opts.sanitizeStoryXml
      ? (_p, raw, ct) => {
          if (!STORY_XML_CT.test(ct)) return raw;
          try {
            const doc = parseXmlTree(decodeXml(raw));
            let mut = stripCommentAnchorsFromStory(doc.root);
            if (opts.projection && opts.projection !== 'review') {
              sanitizeNonReviewElement(
                doc.root,
                opts.projection,
                opts.hiddenStyles
              );
              mut = true;
            }
            return mut ? encodeXml(serializeXmlTree(doc, true)) : raw;
          } catch {
            return opts.projection && opts.projection !== 'review' ? null : raw;
          }
        }
      : undefined,
  });
  if (!res.ok) return res;
  commitTransitiveParts(res, target, copiedParts, copiedCt, opts.overrides);
  return { ok: true as const };
};

export const carrySafeRootParts = (opts: {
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
}) => {
  if (opts.rootRelsDoc.root.local !== 'Relationships') {
    throw new Error('DOCX relationship part has an invalid root.');
  }
  const usedIds = collectUsedRelationshipIds(opts.rootRelsDoc);
  for (const rel of readRelationships(opts.sourceEntries, '')) {
    const part = rel.targetPart;
    const onEdit = docxRootPartOnEdit(rel.type);
    if (!(part && onEdit)) {
      if (opts.strictAdmit) {
        throw new Error(
          `Retained DOCX root relationship ${rel.id} was not admitted.`
        );
      }
      continue;
    }
    if (onEdit === 'drop') {
      opts.droppedRootParts.add(part);
      continue;
    }
    if (onEdit === 'regenerate') {
      opts.regeneratedRootParts.add(part);
      continue;
    }
    const cand = collectTransitiveSourceParts(
      part,
      opts.sourceEntries,
      opts.sourceContentTypes,
      opts.copiedParts,
      {
        generatedContentTypes: opts.generatedContentTypes,
        generatedParts: opts.generatedParts,
        missingContentTypeReason: opts.missingContentTypeReason,
      }
    );
    if (!cand.ok) {
      if (opts.strictAdmit || rel.type !== CUSTOM_PROPERTIES_RELATIONSHIP) {
        opts.diagnose(cand.part, cand.reason);
      }
      continue;
    }
    let overrides: Map<string, Uint8Array> | undefined;
    if (rel.type === CUSTOM_PROPERTIES_RELATIONSHIP) {
      const raw = opts.sourceEntries.get(part);
      if (raw) {
        const sanitized = sanitizeCustomPropertiesXml(
          raw,
          opts.survivingBookmarks
        );
        if (sanitized === null) {
          opts.droppedRootParts.add(part);
          continue;
        }
        if (sanitized !== raw) overrides = new Map([[part, sanitized]]);
      }
    }
    commitTransitiveParts(
      cand,
      opts.finalEntries,
      opts.copiedParts,
      opts.copiedContentTypes,
      overrides
    );
    appendRelationshipElement(opts.rootRelsDoc.root, {
      id: nextRelationshipId(usedIds, 'rIdSource'),
      target: rel.target,
      type: rel.type,
    });
  }
};

export const attachFinalReviewPart = (
  entries: Map<string, Uint8Array>,
  compiled: DocxDoc,
  opts?: {
    copiedContentTypes?: Map<string, string>;
    docRelsDoc?: XmlDocument;
    usedDocRelIds?: Set<string>;
  }
): boolean => {
  if (compiled.reviewRecords === undefined) return false;
  const restored = buildFinalReviewPartEntries(
    entries,
    'word/document.xml',
    compiled.reviewRecords,
    compiled.reviewLayout
  );
  if (!restored) return false;
  entries.set('customXml/item1.xml', encodeXml(restored.itemXml));
  entries.set('customXml/itemProps1.xml', encodeXml(restored.itemPropsXml));
  entries.set(
    'customXml/_rels/item1.xml.rels',
    encodeXml(restored.itemRelsXml)
  );
  const ensureChild = (
    partPath: string,
    existing: XmlDocument | undefined,
    local: string,
    attr: string,
    val: string,
    append: (d: XmlDocument) => void
  ) => {
    const bytes = existing ? undefined : entries.get(partPath);
    const doc = existing ?? (bytes ? parseXmlTree(decodeXml(bytes)) : null);
    if (
      !doc ||
      xmlElements(doc).some(
        (e) => e.local === local && xmlGetAttribute(e, attr) === val
      )
    ) {
      return;
    }
    append(doc);
    entries.set(partPath, encodeXml(serializeXmlTree(doc, true)));
  };
  ensureChild(
    'word/_rels/document.xml.rels',
    opts?.docRelsDoc,
    'Relationship',
    'Target',
    '../customXml/item1.xml',
    (doc) => {
      appendRelationshipElement(doc.root, {
        id: opts?.usedDocRelIds
          ? nextRelationshipId(opts.usedDocRelIds, 'rIdReview')
          : nextDocumentRelationshipId(doc, 'rIdReview'),
        target: '../customXml/item1.xml',
        type: CUSTOM_XML_REL,
      });
    }
  );
  if (opts?.copiedContentTypes) {
    opts.copiedContentTypes.set(
      'customXml/itemProps1.xml',
      CUSTOM_XML_PROPS_CT
    );
  } else {
    ensureChild(
      '[Content_Types].xml',
      undefined,
      'Override',
      'PartName',
      '/customXml/itemProps1.xml',
      (doc) => {
        xmlAppendChild(
          doc.root,
          xmlCreateElement('Override', doc.root.uri, [
            xmlAttr('PartName', '/customXml/itemProps1.xml'),
            xmlAttr('ContentType', CUSTOM_XML_PROPS_CT),
          ])
        );
      }
    );
  }
  return true;
};

export type ResolvedSourceExport =
  | Readonly<{
      blob: Blob;
      diagnostics: readonly DocxDiagnostic[];
      kind: 'exact';
    }>
  | Readonly<{
      diagnostics: readonly DocxDiagnostic[];
      dirtyRevisionAuthors: boolean;
      kind: 'rewrite';
      lease?: DocxSourceLease;
    }>;

const OMITTED_COMMENTS_DIAG: DocxDiagnostic = {
  code: 'source-part-omitted',
  message:
    'Source comments were omitted because regenerated output requires the current comment set.',
  part: 'word/comments.xml',
  reason: 'invalidated',
  severity: 'warning',
};

const unavailDiag = (
  reason: 'disposed' | 'invalid' | 'schema-mismatch'
): DocxDiagnostic => ({
  code: 'source-unavailable',
  message: `The retained DOCX source is ${reason === 'schema-mismatch' ? 'bound to a different editor schema' : reason}; the document will be generated from editor content.`,
  reason,
  severity: 'warning',
});

export const resolveSourceExport = (
  source: DocxSource | undefined,
  schemaFingerprint: string,
  stored: DocumentJSON,
  projectedDocument: DocumentJSON,
  hasLiveProposals: boolean,
  comments: readonly DocxComment[],
  hasCommentsOption: boolean,
  options: SourceExportOptionsSnapshot,
  hasInkPassages = false,
  resolvedRevisionAuthors?: ReadonlyMap<string, string>
): ResolvedSourceExport => {
  if (!source) {
    return { diagnostics: [], dirtyRevisionAuthors: false, kind: 'rewrite' };
  }
  const acq = acquireDocxSource(source);
  if (!acq.ok) {
    return {
      diagnostics: [unavailDiag(acq.reason)],
      dirtyRevisionAuthors: false,
      kind: 'rewrite',
    };
  }
  const { lease } = acq;
  const omitted =
    !hasCommentsOption && lease.comments.length > 0
      ? [OMITTED_COMMENTS_DIAG]
      : [];
  if (lease.schemaFingerprint !== schemaFingerprint) {
    return {
      diagnostics: [unavailDiag('schema-mismatch'), ...omitted],
      dirtyRevisionAuthors: false,
      kind: 'rewrite',
    };
  }

  const reasons: Array<
    Extract<DocxDiagnostic, { code: 'source-rewritten' }>['reason']
  > = [];
  const hasDisclosureRisk =
    lease.hasRevisions || Boolean(lease.envelope?.hasPackageDisclosureRisk);
  if (options.projection !== 'review' && hasDisclosureRisk) {
    reasons.push('projection-changed');
  }
  const docSame =
    !hasLiveProposals &&
    deepEqual(stripDocForCompare(lease.document), stripDocForCompare(stored)) &&
    deepEqual(
      stripDocForCompare(lease.document),
      stripDocForCompare(projectedDocument)
    );
  if (!docSame) reasons.push('document-changed');
  if (hasCommentsOption && !deepEqual(comments, lease.comments)) {
    reasons.push('comments-changed');
  }

  let dirtyRevisionAuthors = false;
  if (resolvedRevisionAuthors && resolvedRevisionAuthors.size > 0) {
    const baseline = lease.envelope?.revisionAuthorNames;
    if (!baseline) dirtyRevisionAuthors = true;
    else {
      for (const [id, name] of resolvedRevisionAuthors) {
        if (Object.hasOwn(baseline, id) && baseline[id] !== name) {
          dirtyRevisionAuthors = true;
          break;
        }
      }
    }
  }
  if (
    dirtyRevisionAuthors ||
    hasInkPassages ||
    options.title !== undefined ||
    options.margins !== undefined ||
    options.orientation !== undefined ||
    options.pageNumber ||
    options.lineNumbers?.enabled ||
    (options.watermark?.enabled && options.watermark.text.trim()) ||
    options.pageSize !== undefined ||
    options.styles !== undefined ||
    options.fontFamily !== undefined
  ) {
    reasons.push('output-options-changed');
  }

  if (reasons.length === 0) {
    return { blob: lease.blob, diagnostics: [], kind: 'exact' };
  }

  const reasonMsg: Record<(typeof reasons)[number], string> = {
    'comments-changed': 'the comment set changed',
    'document-changed': 'the editor document changed',
    'output-options-changed': 'package output options were supplied',
    'projection-changed': 'the export projection is not review',
  };
  return {
    diagnostics: [
      ...reasons.map((reason) => ({
        code: 'source-rewritten' as const,
        message: `The retained DOCX source cannot be returned unchanged because ${reasonMsg[reason]}.`,
        reason,
        severity: 'warning' as const,
      })),
      ...omitted,
    ],
    dirtyRevisionAuthors,
    kind: 'rewrite',
    lease,
  };
};

const isHfRoot = (k: string) =>
  k.startsWith('header:') || k.startsWith('footer:');
const hasStoryRootChanges = (
  curr?: Readonly<Record<string, readonly unknown[]>>,
  base?: Readonly<Record<string, readonly unknown[]>>
) =>
  [
    ...new Set([
      ...Object.keys(curr ?? {}).filter(isHfRoot),
      ...Object.keys(base ?? {}).filter(isHfRoot),
    ]),
  ].some(
    (k) =>
      !deepEqual(
        curr && Object.hasOwn(curr, k) ? stripIds(curr[k]) : null,
        base && Object.hasOwn(base, k) ? stripIds(base[k]) : null
      )
  );

const relAttr = (el: XmlElement, local: string) =>
  xmlGetAttribute(el, local, RELATIONSHIPS_NAMESPACE) ??
  xmlGetAttribute(el, local);

const writeValidatedBlob = async (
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

export const buildRetainedSourceDocx = async (
  input: Readonly<{
    comments: readonly DocxComment[];
    compiled: DocxDoc;
    currentDocument: DocumentJSON;
    dirtyRevisionAuthors: boolean;
    hasCommentsOption: boolean;
    inkPassages: readonly DocxInkPassage[];
    lease: DocxSourceLease;
    options: SourceExportOptionsSnapshot;
    pageSettings: PageSettings | null;
    schema: EditorSchema;
    stored: DocumentJSON;
  }>
): Promise<
  Readonly<{ blob: Blob; diagnostics: readonly DocxDiagnostic[] }>
> => {
  const {
    comments,
    compiled,
    currentDocument,
    dirtyRevisionAuthors,
    hasCommentsOption,
    inkPassages,
    lease,
    options,
    pageSettings,
    schema,
    stored,
  } = input;
  const ooxmlOpts = {
    fontFamily: options.fontFamily,
    lineNumbers: options.lineNumbers,
    margins: options.margins,
    orientation: options.orientation,
    pageNumber: options.pageNumber,
    ...(pageSettings ? { pageSettings } : {}),
    pageSize: options.pageSize,
    signal: options.signal,
    styles: options.styles,
    title: options.title,
    watermark: options.watermark,
  };
  const hasStyleOverride =
    options.styles !== undefined || options.fontFamily !== undefined;
  const storedPs = resolveDocxPageSettingsForNodes(
    stored.children,
    readDocumentPageSettings(stored)
  );
  const basePs = resolveDocxPageSettingsForNodes(
    lease.document.children,
    readDocumentPageSettings(lease.document)
  );
  const hasStoryComment = comments.some((c) => {
    try {
      const root = c.target ? selectionRoot(c.target.range) : null;
      return typeof root === 'string' && isHfRoot(root);
    } catch {
      return false;
    }
  });
  const hasLayoutOrStoryEdit =
    !deepEqual(storedPs ?? null, basePs ?? null) ||
    hasStoryRootChanges(stored.roots, lease.document.roots) ||
    hasStoryComment ||
    inkPassages.length > 0 ||
    options.lineNumbers !== undefined ||
    options.watermark !== undefined;

  if (
    lease.envelope &&
    !lease.envelope.isStrict &&
    lease.envelope.bodyUnits.length > 0 &&
    !hasStyleOverride &&
    !hasLayoutOrStoryEdit
  ) {
    let sourcePackage: BoundedDocxPackage;
    try {
      sourcePackage = await readBoundedDocxPackage(
        lease.blob,
        lease.limits,
        options.signal
      );
    } catch {
      const entries = buildOoxmlEntries(compiled, ooxmlOpts);
      const blob = await writeDocxPackage(entries, { signal: options.signal });
      return { blob, diagnostics: [sourceUnavailableOverlayDiagnostic()] };
    }
    throwIfDocxAborted(options.signal);
    const built = buildOoxmlPackage(compiled, {
      ...ooxmlOpts,
      idSeeds: computeDocxIdSeeds(sourcePackage, lease.envelope),
      skipReviewPart: true,
    });
    throwIfDocxAborted(options.signal);
    return preserveDocxSource(built.entries, lease, options.signal, {
      built,
      compiled,
      currentComments: comments,
      currentDocument,
      dirtyRevisionAuthors,
      hasCommentsOption,
      hasMarginsOption: options.margins !== undefined,
      hasPageNumberOption: Boolean(options.pageNumber),
      hasPageSizeOrOrientationOption:
        options.pageSize !== undefined || options.orientation !== undefined,
      hasStyleOverride,
      projection: options.projection,
      schema,
      sourcePackage,
    });
  }
  const entries = buildOoxmlEntries(compiled, ooxmlOpts);
  throwIfDocxAborted(options.signal);
  return preserveDocxSource(entries, lease, options.signal, {
    projection: options.projection,
    skipHeaderFooterPreservation: hasLayoutOrStoryEdit,
  });
};

const preserveDocxSource = async (
  generated: Blob | ReadonlyMap<string, Uint8Array>,
  source: DocxSourceLease,
  signal?: AbortSignal,
  options?: {
    built?: BuiltOoxmlPackage;
    compiled?: DocxDoc;
    currentComments?: readonly DocxComment[];
    currentDocument?: DocumentJSON;
    dirtyRevisionAuthors?: boolean;
    hasCommentsOption?: boolean;
    hasMarginsOption?: boolean;
    hasPageNumberOption?: boolean;
    hasPageSizeOrOrientationOption?: boolean;
    hasStyleOverride?: boolean;
    projection?: 'accepted' | 'proposed' | 'review';
    schema?: EditorSchema;
    skipHeaderFooterPreservation?: boolean;
    sourcePackage?: BoundedDocxPackage;
  }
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
  let sourcePackage: BoundedDocxPackage;
  let generatedEntries: Map<string, Uint8Array>;
  try {
    [sourcePackage, generatedEntries] = await Promise.all([
      options?.sourcePackage
        ? Promise.resolve(options.sourcePackage)
        : readBoundedDocxPackage(source.blob, source.limits, signal),
      generated instanceof Blob
        ? readRawZipEntries(generated, signal)
        : Promise.resolve(new Map(generated)),
    ]);
  } catch {
    if (signal?.aborted) throwIfDocxAborted(signal);
    return {
      blob: await fallbackBlob(),
      diagnostics: [sourceUnavailableOverlayDiagnostic()],
    };
  }
  throwIfDocxAborted(signal);

  if (
    options?.built &&
    options.compiled &&
    options.currentDocument &&
    options.projection &&
    options.schema &&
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
      schema: options.schema,
      sourcePackage,
    });
    if (patched) {
      const patchedBlob = await writeValidatedBlob(patched.entries, signal);
      if (patchedBlob) {
        return { blob: patchedBlob, diagnostics: patched.diagnostics };
      }
    }
    if (attachFinalReviewPart(generatedEntries, options.compiled)) {
      fallbackEntries = new Map(generatedEntries);
    }
  }
  yieldFooterNameToSource(sourcePackage.entries, generatedEntries);
  throwIfDocxAborted(signal);

  const srcCtBytes = sourcePackage.entries.get('[Content_Types].xml');
  const genCtBytes = generatedEntries.get('[Content_Types].xml');
  const genRootRelsBytes = generatedEntries.get('_rels/.rels');
  if (!(srcCtBytes && genCtBytes && genRootRelsBytes)) {
    return {
      blob: await fallbackBlob(),
      diagnostics: [sourceUnavailableOverlayDiagnostic()],
    };
  }

  const srcCt = readContentTypes(srcCtBytes);
  const genCt = readContentTypes(genCtBytes);
  const genParts = new Set(
    [...generatedEntries.keys()].map((p) => p.toLowerCase())
  );
  const copiedParts = new Set<string>();
  const copiedCt = new Map<string, string>();
  const replacements = new Map<string, Uint8Array>();
  const { diagnose, diagnostics } = createOmissionDiagnoser();
  const genRootRelsDoc = parseXmlTree(decodeXml(genRootRelsBytes));
  const regenRoot = new Set<string>();
  const droppedRoot = new Set<string>();

  carrySafeRootParts({
    copiedContentTypes: copiedCt,
    copiedParts,
    diagnose,
    droppedRootParts: droppedRoot,
    finalEntries: generatedEntries,
    generatedContentTypes: genCt,
    generatedParts: genParts,
    missingContentTypeReason: 'conflict',
    regeneratedRootParts: regenRoot,
    rootRelsDoc: genRootRelsDoc,
    sourceContentTypes: srcCt,
    sourceEntries: sourcePackage.entries,
    strictAdmit: true,
  });

  const srcMain = sourcePackage.mainDocumentPart;
  const srcDocBytes = sourcePackage.entries.get(srcMain);
  const genDocBytes = generatedEntries.get('word/document.xml');
  const srcDocRelsBytes = sourcePackage.entries.get(
    relationshipPartFor(srcMain)
  );
  const genDocRelsBytes = generatedEntries.get('word/_rels/document.xml.rels');
  const genDocRelsDoc = genDocRelsBytes
    ? parseXmlTree(decodeXml(genDocRelsBytes))
    : null;

  if (
    !options?.skipHeaderFooterPreservation &&
    srcDocBytes &&
    genDocBytes &&
    srcDocRelsBytes &&
    genDocRelsDoc
  ) {
    const srcDoc = parseXmlTree(decodeXml(srcDocBytes));
    const genDoc = parseXmlTree(decodeXml(genDocBytes));
    const srcSecs = wordElements(srcDoc, 'sectPr');
    const genSecs = wordElements(genDoc, 'sectPr');
    const hfRels = readRelationships(sourcePackage.entries, srcMain).filter(
      (r) => /\/(?:header|footer)$/.test(r.type)
    );

    if (srcSecs.length !== 1 || genSecs.length !== 1) {
      for (const rel of hfRels) {
        diagnose(rel.targetPart ?? rel.target, 'multiple-sections');
      }
    } else {
      const relById = new Map<string, DocxRelationship>(
        hfRels.map((r) => [r.id, r])
      );
      const isRef = (el: XmlElement) =>
        (el.uri === WORD_MAIN_NAMESPACE || el.uri === '') &&
        (el.local === 'headerReference' || el.local === 'footerReference');
      const slotOf = (r: XmlElement) =>
        `${r.local} ${wordAttr(r, 'type') ?? 'default'}`;
      const genSlots = new Set(
        xmlChildElements(genSecs[0]).filter(isRef).map(slotOf)
      );
      const genFooter = xmlChildElements(genSecs[0]).find(
        (e) => isRef(e) && slotOf(e) === 'footerReference default'
      );
      const hiddenStyles =
        options?.projection && options.projection !== 'review'
          ? collectHiddenStyleInfo(sourcePackage)
          : undefined;
      const accepted: XmlElement[] = [];
      const displaced = new Set<string>();

      for (const ref of xmlChildElements(srcSecs[0]).filter(isRef)) {
        const srcId = relAttr(ref, 'id');
        const rel = srcId ? relById.get(srcId) : undefined;
        if (!rel?.targetPart) {
          diagnose(rel?.target ?? srcId ?? srcMain, 'unreachable');
          continue;
        }
        if (genSlots.has(slotOf(ref))) {
          displaced.add(rel.targetPart);
          continue;
        }
        const copied = copyTransitiveSourcePart(
          rel.targetPart,
          sourcePackage.entries,
          srcCt,
          generatedEntries,
          copiedParts,
          copiedCt,
          {
            generatedContentTypes: genCt,
            generatedParts: genParts,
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
        if (genDocRelsDoc.root.local !== 'Relationships') {
          throw new Error('DOCX relationship part has an invalid root.');
        }
        const id = nextDocumentRelationshipId(genDocRelsDoc, 'rIdSource');
        appendRelationshipElement(genDocRelsDoc.root, {
          id,
          target: relativeTargetFrom('word/document.xml', rel.targetPart),
          type: rel.type,
        });
        const refType = wordAttr(ref, 'type');
        accepted.push(
          xmlCreateElement(`w:${ref.local}`, WORD_MAIN_NAMESPACE, [
            ...(refType
              ? [xmlAttr('w:type', refType, WORD_MAIN_NAMESPACE)]
              : []),
            xmlAttr('r:id', id, RELATIONSHIPS_NAMESPACE),
          ])
        );
      }

      for (const part of displaced) {
        if (!copiedParts.has(part.toLowerCase())) diagnose(part, 'conflict');
      }
      for (const ref of accepted.reverse()) {
        xmlInsertBefore(genSecs[0], ref, genSecs[0].children[0] ?? null);
      }
      if (accepted.length > 0) {
        copyTitlePageFlag(srcSecs[0], genSecs[0]);
        const evenOdd = copyEvenOddFlag(
          sourcePackage.entries,
          srcMain,
          generatedEntries,
          replacements
        );
        if (genFooter) {
          const id = relAttr(genFooter, 'id');
          if (!id) throw new Error('Generated DOCX footer has no r:id.');
          applyGeneratedFooterToSection(genSecs[0], id, evenOdd);
        }
        replacements.set(
          'word/document.xml',
          encodeXml(serializeXmlTree(genDoc))
        );
      }
    }
  }

  for (const [part, ct] of copiedCt) {
    if (contentTypeFor(genCt, part) === ct) continue;
    xmlAppendChild(
      genCt.document.root,
      xmlCreateElement('Override', genCt.document.root.uri, [
        xmlAttr('PartName', `/${part}`),
        xmlAttr('ContentType', ct),
      ])
    );
  }
  for (const [p, v] of replacements) generatedEntries.set(p, v);

  const mainParts = (disp: 'drop' | 'regenerate') =>
    collectMainPartsMatching(
      sourcePackage.entries,
      srcMain,
      (rt) => docxMainPartOnEdit(rt) === disp,
      {
        includeChildRels: disp === 'regenerate',
        seedCoreParts: disp === 'regenerate',
      }
    );
  finalizePreservedPackageTail(generatedEntries, {
    buildContentTypes: () => encodeXml(serializeXmlTree(genCt.document)),
    copiedParts,
    diagnose,
    docRelsDoc: genDocRelsDoc,
    droppedMainParts: mainParts('drop'),
    droppedRootParts: droppedRoot,
    regeneratedMainParts: mainParts('regenerate'),
    regeneratedRootParts: regenRoot,
    rootRelsDoc: genRootRelsDoc,
    sourceEntries: sourcePackage.entries,
  });

  const blob = await writeValidatedBlob(generatedEntries, signal);
  return blob
    ? { blob, diagnostics }
    : {
        blob: await fallbackBlob(),
        diagnostics: [sourceUnavailableOverlayDiagnostic()],
      };
};
