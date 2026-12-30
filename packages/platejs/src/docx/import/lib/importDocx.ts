import type { DocumentJSON, Json, NodeJSON, Plugin } from '../../../core';
import { abortReason, throwIfDocxAborted } from '../../internal/abort';
import {
  docxLossyContent,
  docxUnsupportedContent,
  partitionErrorFirstDiagnostics,
  resolveLossPolicy,
} from '../../internal/diagnostics';
import {
  compileDocxTarget,
  fitDocxDocument,
  hasTypeOrPlugin,
} from '../../internal/docxCodec';
import {
  type DocxCommentUser,
  fromDocxComments,
  type ImportedDocxComments,
} from '../../internal/docxComments';
import {
  DocxPackageError,
  readBoundedDocxPackage,
  resolveDocxImportLimits,
} from '../../internal/docxPackage';
import { readDocxNumbering } from '../../internal/numbering';
import {
  parseOptionalXml,
  readContentTypes,
  readRelationships,
  storyRelationships,
} from '../../internal/packageParts';
import {
  buildPageSettingsFromWordSections,
  encodeDocumentPageSettingsRecord,
  PAGE_SETTINGS_FIELD_KEY,
  type PageLineNumbersConfig,
  type PageWatermarkConfig,
  type ParsedWordSection,
  parseWordSectionProperties,
  SHARED_STATE_RECORD_SET,
} from '../../internal/pageLayout';
import { computeReviewLayoutMap } from '../../internal/reviewPart';
import {
  describeDocxSourceViolation,
  DocxSource,
  retainDocxSource,
} from '../../internal/source';
import { buildDocxSourceEnvelope } from '../../internal/sourceEnvelope';
import type {
  DocxComment,
  DocxDiagnostic,
  DocxErrorDiagnostic,
  DocxImportLimits,
  DocxWarningDiagnostic,
} from '../../internal/types';
import {
  createWordStyleIndex,
  readCommentMetadata,
  readWatermarkFromHeader,
} from '../../internal/wordStyles';
import {
  isMathNamespace,
  isWordElement,
  wordAttr,
  wordChild,
  xmlChildElements,
  type XmlElement,
  xmlElements,
  xmlTextContent,
} from '../../internal/xmlTree';
import {
  createDocxImportImageBudget,
  type DocxImportBlobOffload,
  decodeWordStory,
} from './decodeStory';
import {
  buildReviewProposalRecords,
  mergeReviewRecords,
  type RawReviewEvent,
  readVerifiedReviewSidecar,
} from './reviewImport';

export { DocxSource, fromDocxComments };
export type {
  DocxComment,
  DocxCommentUser,
  DocxDiagnostic,
  DocxErrorDiagnostic,
  DocxImportLimits,
  DocxWarningDiagnostic,
  ImportedDocxComments,
};

/** Async blob sink invoked when an imported image exceeds `blobInlineThresholdBytes`. */
export type DocxBlobSink = (
  input: Readonly<{ bytes: Uint8Array; mimeType: string; part: string }>,
  options?: Readonly<{ signal?: AbortSignal }>
) => Promise<string>;

/** Page chrome metadata extracted from a `.docx` package during import. */
export type DocxImportPageChrome = Readonly<{
  lineNumbers?: PageLineNumbersConfig;
  watermark?: PageWatermarkConfig;
}>;

/** Options for importing a DOCX binary into a Plate DocumentJSON. */
export type DocxImportOptions<TRetainSource extends boolean = false> =
  Readonly<{
    blobInlineThresholdBytes?: number;
    blobs?: DocxBlobSink;
    getAuthor?: (
      userId: string
    ) => Readonly<{ initials?: string; name: string }> | null | undefined;
    limits?: Partial<DocxImportLimits>;
    lossPolicy?: 'allow' | 'reject';
    plugins: readonly Plugin[];
    signal?: AbortSignal;
  }> &
    ([TRetainSource] extends [true]
      ? Readonly<{ retainSource: true }>
      : Readonly<{ retainSource?: TRetainSource }>);

/** Successful DOCX import outcome containing the Plate document, comments, and warnings. */
export type DocxImportSuccess<TRetainSource extends boolean = false> =
  Readonly<{
    comments: readonly DocxComment[];
    diagnostics: readonly DocxWarningDiagnostic[];
    document: DocumentJSON;
    ok: true;
    pageChrome?: DocxImportPageChrome;
  }> &
    (true extends TRetainSource
      ? Readonly<{ source: DocxSource | null }>
      : Readonly<{ source?: never }>);

/** Failed DOCX import outcome containing fatal diagnostics. */
export type DocxImportFailure = Readonly<{
  diagnostics: readonly [DocxErrorDiagnostic, ...DocxDiagnostic[]];
  ok: false;
}>;

/** Result of importing a DOCX binary into a Plate DocumentJSON. */
export type DocxImportResult<TRetainSource extends boolean = false> =
  | DocxImportFailure
  | DocxImportSuccess<TRetainSource>;

const createAbortError = () => {
  const err = new Error('The operation was aborted.');
  err.name = 'AbortError';
  return err;
};

const failedImport = (
  diagnostic: DocxErrorDiagnostic,
  diagnostics: readonly DocxDiagnostic[] = []
): DocxImportFailure =>
  Object.freeze({
    diagnostics:
      partitionErrorFirstDiagnostics([diagnostic, ...diagnostics]) ??
      Object.freeze([diagnostic]),
    ok: false,
  });

const isEmptyHeaderFooterStory = (root: XmlElement): boolean => {
  for (const el of xmlElements(root)) {
    if (isMathNamespace(el.uri)) return false;
    if (!isWordElement(el)) continue;
    if (
      (el.local === 't' ||
        el.local === 'delText' ||
        el.local === 'instrText') &&
      xmlTextContent(el).length > 0
    ) {
      return false;
    }
    if (
      el.local === 'drawing' ||
      el.local === 'pict' ||
      el.local === 'object' ||
      el.local === 'tbl' ||
      el.local === 'txbxContent' ||
      el.local === 'fldSimple' ||
      el.local === 'fldChar' ||
      el.local === 'sym'
    ) {
      return false;
    }
    if (el.local === 'shd') {
      const fill = wordAttr(el, 'fill')?.trim().toLowerCase();
      const val = wordAttr(el, 'val')?.trim().toLowerCase();
      const themeFill = wordAttr(el, 'themeFill')?.trim();
      if (
        (fill && fill !== 'auto' && fill !== 'none') ||
        Boolean(themeFill) ||
        (val && val !== 'nil' && val !== 'none' && val !== 'clear')
      ) {
        return false;
      }
    }
    if (el.local === 'pBdr') {
      for (const side of xmlChildElements(el)) {
        const val = wordAttr(side, 'val')?.trim().toLowerCase();
        if (val && val !== 'none' && val !== 'nil') return false;
      }
    }
  }
  return true;
};

const isImportContentLoss = (d: DocxDiagnostic): boolean =>
  d.code === 'lossy-content' ||
  (d.code === 'resource-omitted' && d.impact === 'lossy') ||
  (d.code === 'unsupported-content' && d.impact === 'lossy') ||
  (d.code === 'schema-repair' && d.impact === 'lossy');

const replacePlaceholders = (
  nodes: readonly NodeJSON[],
  map: ReadonlyMap<string, string>
): readonly NodeJSON[] =>
  nodes.map((node) => {
    if (!('children' in node) || !Array.isArray(node.children)) return node;
    const url = typeof node.url === 'string' ? map.get(node.url) : undefined;
    const children = replacePlaceholders(node.children, map);
    return url !== undefined || children !== node.children
      ? ({
          ...node,
          ...(url !== undefined ? { url } : {}),
          children,
        } as NodeJSON)
      : node;
  });

/** Imports a `.docx` binary into a Plate DocumentJSON with comments, layout, and Model B review records. */
export async function importDocx<TRetainSource extends boolean = false>(
  input: ArrayBuffer | Blob | Uint8Array,
  options: DocxImportOptions<TRetainSource>
): Promise<DocxImportResult<TRetainSource>> {
  if (!options || !Array.isArray(options.plugins)) {
    throw new TypeError('DOCX import requires a plugins array.');
  }
  const lossPolicy = resolveLossPolicy(options.lossPolicy);
  const limits = resolveDocxImportLimits(options.limits);
  const { signal } = options;

  if (signal?.aborted) {
    throw abortReason(signal, createAbortError);
  }

  let pkg;
  try {
    pkg = await readBoundedDocxPackage(input, limits, signal, createAbortError);
  } catch (error) {
    if (signal?.aborted) throw abortReason(signal, createAbortError);
    if (error instanceof DocxPackageError) {
      return failedImport(error.diagnostic);
    }
    return failedImport({
      code: 'invalid-package',
      message: 'DOCX package could not be read.',
      severity: 'error',
    });
  }

  throwIfDocxAborted(signal, createAbortError);

  const target = compileDocxTarget(options.plugins);
  const mainDoc = parseOptionalXml(pkg.entries, pkg.mainDocumentPart);
  const bodyEl = mainDoc ? wordChild(mainDoc.root, 'body') : undefined;
  if (!mainDoc || !bodyEl) {
    return failedImport({
      code: 'invalid-package',
      message: 'DOCX package is missing word/document.xml body.',
      part: pkg.mainDocumentPart,
      severity: 'error',
    });
  }

  const ctBytes = pkg.entries.get('[Content_Types].xml');
  const contentTypes = ctBytes ? readContentTypes(ctBytes) : null;
  const stylesDoc = parseOptionalXml(pkg.entries, 'word/styles.xml') ?? null;
  const numberingDoc = parseOptionalXml(pkg.entries, 'word/numbering.xml');
  const styles = createWordStyleIndex(stylesDoc);
  const numbering = readDocxNumbering(mainDoc, {
    numbering: numberingDoc,
    styles: stylesDoc ?? undefined,
  });
  const mainRels = storyRelationships(pkg.entries, pkg.mainDocumentPart);

  const diagnostics: DocxDiagnostic[] = [];
  const footnoteRefs = new Set<string>();
  const reviewEvents: RawReviewEvent[] = [];
  const reportedLostBreakRevIds = new Set<string>();
  const revisionCount = { count: 0 };

  const blobOffload: DocxImportBlobOffload | undefined = options.blobs
    ? {
        inlineThresholdBytes: options.blobInlineThresholdBytes ?? 64 * 1024,
        inlineTotalBytes: 0,
        maxInlineTotalBytes: limits.maxTotalImageBytes,
        nonce: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`,
        offloadedParts: new Map(),
      }
    : undefined;
  const imageBudget = createDocxImportImageBudget(blobOffload);

  const baseCtx = {
    contentTypes,
    diagnostics,
    entries: pkg.entries,
    footnoteRefs,
    getAuthor: options.getAuthor,
    imageBudget,
    limits,
    numbering,
    reportedLostBreakRevIds,
    reviewEvents,
    revisionCount,
    styles,
    target,
  };
  const decodePart = (
    el: XmlElement,
    partName: string,
    rootName: string,
    rels: ReturnType<typeof storyRelationships>
  ) =>
    decodeWordStory(el, {
      ...baseCtx,
      imagesByRelId: rels.images,
      linksByRelId: rels.hyperlinks,
      partName,
      rootName,
    });

  const mainDecoded = await decodePart(
    bodyEl,
    pkg.mainDocumentPart,
    'main',
    mainRels
  );

  if (revisionCount.count > limits.maxRevisions) {
    return failedImport({
      actual: revisionCount.count,
      code: 'limit-exceeded',
      limit: 'maxRevisions',
      maximum: limits.maxRevisions,
      message: 'DOCX exceeds maxRevisions.',
      severity: 'error',
    });
  }

  const extraBlocks: NodeJSON[] = [];
  const fnDefType = hasTypeOrPlugin(
    target,
    'footnoteDefinition',
    'footnote_definition'
  );
  if (fnDefType && footnoteRefs.size > 0) {
    const resolvedFnIds = new Set<string>();
    const fnDoc = parseOptionalXml(pkg.entries, 'word/footnotes.xml');
    if (fnDoc) {
      const fnRels = storyRelationships(pkg.entries, 'word/footnotes.xml');
      for (const fnEl of xmlChildElements(fnDoc.root)) {
        if (!isWordElement(fnEl, 'footnote')) continue;
        const fid = wordAttr(fnEl, 'id');
        if (!fid || !footnoteRefs.has(fid)) {
          for (const el of xmlElements(fnEl)) {
            if (isWordElement(el, 'fldSimple')) {
              const instr = (wordAttr(el, 'instr') ?? '').trim();
              if (instr) {
                diagnostics.push(
                  docxUnsupportedContent({
                    action: 'dropped',
                    feature: 'field',
                    impact: 'lossy',
                    message: `Unsupported DOCX field "${instr}" inside footnote was dropped.`,
                    part: 'word/footnotes.xml',
                  })
                );
              }
            }
          }
          continue;
        }
        resolvedFnIds.add(fid);
        const fnDecoded = await decodePart(
          fnEl,
          'word/footnotes.xml',
          `footnote:${fid}`,
          fnRels
        );
        extraBlocks.push({
          children: fnDecoded.nodes,
          ref: fid,
          type: fnDefType,
        });
      }
    }
    for (const fid of footnoteRefs) {
      if (!resolvedFnIds.has(fid)) {
        diagnostics.push(
          docxUnsupportedContent({
            action: 'dropped',
            feature: 'footnote',
            impact: 'lossy',
            message: `DOCX footnote reference "${fid}" could not be resolved.`,
            part: pkg.mainDocumentPart,
          })
        );
      }
    }
  }

  let commentMeta;
  try {
    commentMeta = readCommentMetadata(pkg.entries, limits);
  } catch (error) {
    if (error instanceof DocxPackageError) {
      return failedImport(error.diagnostic);
    }
    throw error;
  }

  const comments: DocxComment[] = [];
  const commentsDoc = parseOptionalXml(pkg.entries, 'word/comments.xml');
  if (commentsDoc && commentMeta.size > 0) {
    const cRels = storyRelationships(pkg.entries, 'word/comments.xml');
    for (const cEl of xmlChildElements(commentsDoc.root)) {
      if (!isWordElement(cEl, 'comment')) continue;
      const cid = wordAttr(cEl, 'id');
      const meta = cid ? commentMeta.get(cid) : undefined;
      if (!cid || !meta) continue;
      const cDecoded = await decodePart(
        cEl,
        'word/comments.xml',
        `comment:${cid}`,
        cRels
      );
      const range = mainDecoded.commentRanges.get(cid);
      comments.push(
        Object.freeze({
          ...meta,
          body: cDecoded.nodes,
          target: range ? Object.freeze({ range }) : null,
        })
      );
    }
  }

  const mainRelTargets = new Map<string, string>();
  for (const rel of readRelationships(pkg.entries, pkg.mainDocumentPart)) {
    if (!rel.external && rel.targetPart) {
      mainRelTargets.set(rel.id, rel.targetPart);
    }
  }
  const sections: ParsedWordSection[] = [];
  const pushSection = (el: XmlElement, afterBlockIndex?: number) => {
    const sec = parseWordSectionProperties(el, mainRelTargets, afterBlockIndex);
    sections.push(sec);
    for (const u of sec.unsupportedFeatures) {
      if (u.feature === 'section-properties-change') {
        diagnostics.push(
          docxLossyContent({
            feature: u.feature,
            message: u.message,
            part: pkg.mainDocumentPart,
          })
        );
      }
    }
  };
  const bodyKids = xmlChildElements(bodyEl);
  let lastBodyBlockIdx = 0;
  for (let xmlIdx = 0; xmlIdx < bodyKids.length; xmlIdx += 1) {
    const child = bodyKids[xmlIdx];
    const spanForXml = mainDecoded.bodySpans.find(
      (s) => s.xmlStart <= xmlIdx && xmlIdx < s.xmlEnd
    );
    if (spanForXml && spanForXml.blockEnd > 0) {
      lastBodyBlockIdx = spanForXml.blockEnd - 1;
    }
    if (isWordElement(child, 'sectPr')) {
      pushSection(child);
    } else {
      for (const el of xmlElements(child)) {
        if (isWordElement(el, 'sectPr')) {
          pushSection(el, lastBodyBlockIdx);
        }
      }
    }
  }

  const hasPageLayout =
    target.compiled.keys.has('pagination') ||
    target.compiled.keys.has('pageChrome') ||
    target.compiled.keys.has('sectionBreak') ||
    target.schema.nodes.has('sectionBreak') ||
    (Object.hasOwn(target.schema.roots, 'header:*') &&
      Object.hasOwn(target.schema.roots, 'footer:*'));

  const roots: Record<string, readonly NodeJSON[]> = {};
  const rootByPart = new Map<string, string>();
  const reportedUnmappedParts = new Set<string>();
  let watermark: PageWatermarkConfig | undefined;
  let lineNumbers: PageLineNumbersConfig | undefined;

  for (let secIdx = 0; secIdx < sections.length; secIdx += 1) {
    const sec = sections[secIdx];
    if (!lineNumbers && sec.lineNumbers) ({ lineNumbers } = sec);
    for (const [kind, parts] of [
      ['header', sec.headerParts],
      ['footer', sec.footerParts],
    ] as const) {
      for (const slot of ['default', 'first', 'even'] as const) {
        const part = parts[slot];
        if (!part || rootByPart.has(part)) continue;
        const xml = parseOptionalXml(pkg.entries, part);
        if (!hasPageLayout) {
          if (
            !reportedUnmappedParts.has(part) &&
            (!xml || !isEmptyHeaderFooterStory(xml.root))
          ) {
            reportedUnmappedParts.add(part);
            diagnostics.push(
              docxUnsupportedContent({
                action: 'dropped',
                feature: kind,
                impact: 'lossy',
                message: `DOCX ${kind} content is not mapped into the main document.`,
                part,
              })
            );
          }
          continue;
        }
        if (!xml) continue;
        if (kind === 'header' && !watermark) {
          watermark = readWatermarkFromHeader(xml);
        }
        const rootKey = `${kind}:s${secIdx}:${slot}`;
        rootByPart.set(part, rootKey);
        const decoded = await decodePart(
          xml.root,
          part,
          rootKey,
          storyRelationships(pkg.entries, part)
        );
        roots[rootKey] = decoded.nodes;
      }
    }
  }

  // Offload large images to caller's blob sink
  const placeholderUrls = new Map<string, string>();
  if (blobOffload && options.blobs && blobOffload.offloadedParts.size > 0) {
    for (const [part, item] of blobOffload.offloadedParts) {
      throwIfDocxAborted(signal, createAbortError);
      const uploaded = await options.blobs(
        { bytes: item.bytes, mimeType: item.mimeType, part },
        { signal }
      );
      placeholderUrls.set(item.placeholder, uploaded);
    }
  }

  const rawChildren = [...mainDecoded.nodes, ...extraBlocks];
  const children =
    placeholderUrls.size > 0
      ? replacePlaceholders(rawChildren, placeholderUrls)
      : rawChildren;
  const resolvedRoots =
    Object.keys(roots).length > 0
      ? Object.fromEntries(
          Object.entries(roots).map(([k, v]) => [
            k,
            placeholderUrls.size > 0
              ? replacePlaceholders(v, placeholderUrls)
              : v,
          ])
        )
      : undefined;

  const settingsDoc = parseOptionalXml(pkg.entries, 'word/settings.xml');
  const evenAndOdd = Boolean(
    settingsDoc && wordChild(settingsDoc.root, 'evenAndOddHeaders')
  );
  const pageSettings = hasPageLayout
    ? buildPageSettingsFromWordSections(sections, rootByPart, evenAndOdd)
    : null;
  const records: Record<
    string,
    Readonly<Record<string, Readonly<Record<string, Json>>>>
  > = {};
  if (pageSettings) {
    records[SHARED_STATE_RECORD_SET] = {
      [PAGE_SETTINGS_FIELD_KEY]: encodeDocumentPageSettingsRecord(pageSettings),
    };
  }

  let document: DocumentJSON = fitDocxDocument(
    {
      children,
      ...(Object.keys(records).length > 0 ? { records } : {}),
      ...(resolvedRoots ? { roots: resolvedRoots } : {}),
    },
    target,
    { mintIds: Boolean(options.retainSource) }
  );

  const resolveAuthorName = options.getAuthor
    ? (userId: string) => options.getAuthor?.(userId)?.name?.trim() || userId
    : undefined;

  // Attach canonical Model B review records + optional verified sidecar records
  let sidecarRejectedPart: string | null = null;
  if (target.hasReview) {
    const reviewRecords = buildReviewProposalRecords(reviewEvents);
    const sidecar = readVerifiedReviewSidecar(
      pkg.entries,
      pkg.mainDocumentPart,
      mainDoc,
      document.children,
      revisionCount.count,
      resolveAuthorName,
      computeReviewLayoutMap(document, target.schema)
    );
    if (sidecar.diagnosticMessage) {
      sidecarRejectedPart = sidecar.part ?? pkg.mainDocumentPart;
      diagnostics.push(
        docxLossyContent({
          feature: 'authored-review',
          message: sidecar.diagnosticMessage,
          ...(sidecar.part ? { part: sidecar.part } : {}),
        })
      );
    }
    document = mergeReviewRecords(
      document,
      reviewRecords,
      sidecar.verified ? sidecar.records : undefined
    );
  }

  // Optional source retention
  let retainedSource: DocxSource | null | undefined;
  if (options.retainSource) {
    if (sidecarRejectedPart) {
      retainedSource = null;
      diagnostics.push({
        code: 'source-unavailable',
        message:
          'Source DOCX cannot be retained because its authored review sidecar failed verification.',
        part: sidecarRejectedPart,
        reason: 'ineligible',
        severity: 'warning',
      });
    } else {
      const envelope = buildDocxSourceEnvelope({
        bodyElement: bodyEl,
        documentRoot: mainDoc.root,
        expectedBodyNodeCount: mainDecoded.nodes.length,
        footnoteDefCount: extraBlocks.length,
        pkg,
        ...(resolveAuthorName
          ? { resolveBaselineAuthorName: resolveAuthorName }
          : {}),
        resultDocument: document,
        spans: mainDecoded.bodySpans,
      });
      const retained = retainDocxSource(pkg, {
        comments,
        document,
        envelope,
        hasRevisions: revisionCount.count > 0 || reviewEvents.length > 0,
        limits,
        schemaFingerprint: target.fingerprint,
      });
      if (retained.source) {
        retainedSource = retained.source;
      } else {
        retainedSource = null;
        diagnostics.push({
          code: 'source-unavailable',
          message: `Source DOCX cannot be retained because ${describeDocxSourceViolation(retained.violation)}.`,
          part: retained.violation.part,
          reason: 'ineligible',
          severity: 'warning',
        });
      }
    }
  }

  // Aggregate property-dropped diagnostics per (part, feature) and apply lossPolicy
  const aggregatedDiagnostics: DocxDiagnostic[] = [];
  const droppedIdx = new Map<string, number>();
  for (const d of diagnostics) {
    if (d.code === 'property-dropped') {
      const k = `${d.part ?? ''}\0${d.feature}`;
      const existing = droppedIdx.get(k);
      if (existing !== undefined) {
        const prev = aggregatedDiagnostics[existing] as Extract<
          DocxDiagnostic,
          { code: 'property-dropped' }
        >;
        aggregatedDiagnostics[existing] = Object.freeze({
          ...prev,
          count: prev.count + d.count,
        });
      } else {
        droppedIdx.set(k, aggregatedDiagnostics.length);
        aggregatedDiagnostics.push(d);
      }
    } else {
      aggregatedDiagnostics.push(d);
    }
  }
  const finalDiagnostics = aggregatedDiagnostics.map((d) =>
    lossPolicy === 'reject' &&
    d.severity === 'warning' &&
    isImportContentLoss(d)
      ? (Object.freeze({ ...d, severity: 'error' as const }) as DocxDiagnostic)
      : d
  );
  const failed = partitionErrorFirstDiagnostics(finalDiagnostics);
  if (failed) {
    return Object.freeze({ diagnostics: failed, ok: false });
  }

  const pageChrome: DocxImportPageChrome | undefined =
    lineNumbers || watermark
      ? Object.freeze({
          ...(lineNumbers ? { lineNumbers } : {}),
          ...(watermark ? { watermark } : {}),
        })
      : undefined;

  return Object.freeze({
    comments: Object.freeze(comments),
    diagnostics: Object.freeze(
      finalDiagnostics as readonly DocxWarningDiagnostic[]
    ),
    document,
    ok: true,
    ...(pageChrome ? { pageChrome } : {}),
    ...(options.retainSource ? { source: retainedSource ?? null } : {}),
  });
}
