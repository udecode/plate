import type { Descendant, Point } from '../../../core';
import { docxLossyContent } from '../../internal/diagnostics';
import { DocxPackageError } from '../../internal/docxPackage';
import { decodeXml, relationshipPartFor } from '../../internal/packageParts';
import {
  normalizeWatermarkConfig,
  type PageWatermarkConfig,
} from '../../internal/pageLayout';
import type { EditorDocumentRecords } from '../../internal/plateAdapter.internal';
import {
  isCustomXmlItem,
  parseReviewPart,
  REVIEW_PART_NAMESPACE,
  reviewBindingBookmarks,
  reviewBindingFingerprints,
  reviewPackageKeys,
  type ReviewPart,
  type ReviewPartBinding,
} from '../../internal/reviewPart';
import type {
  DocxComment,
  DocxCommentReaction,
  DocxDiagnostic,
  DocxImportLimits,
} from '../../internal/types';
import {
  isWordElement,
  parseXmlTree,
  wordAttr,
  XMLNS_NAMESPACE,
  xmlChildElements,
  xmlElements,
  xmlGetAttribute,
  xmlTextContent,
  type XmlDocument,
  type XmlElement,
} from '../../internal/xmlTree';

export type CommentMetadata = Omit<DocxComment, 'body' | 'target'>;

export type DecodedStoryResult = Readonly<{
  bindingIdsByBlock: ReadonlyMap<Descendant, readonly string[]>;
  endpoints: ReadonlyMap<
    string,
    Readonly<{ end?: Point; ref?: Point; start?: Point }>
  >;
  nodeRangeByBlock: ReadonlyArray<Readonly<{ end: number; start: number }>>;
  nodes: readonly Descendant[];
}>;

const VML_NAMESPACE = 'urn:schemas-microsoft-com:vml';
const WORD_WATERMARK_SHAPE_PREFIX = 'PowerPlusWaterMarkObject';

const readVmlOpacity = (raw: string | undefined): number | undefined => {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  // VML fixed-point fractions end in `f` and scale by 65536.
  const value = trimmed.endsWith('f')
    ? Number.parseFloat(trimmed.slice(0, -1)) / 65_536
    : Number.parseFloat(trimmed);

  return Number.isFinite(value) ? value : undefined;
};

export const readWordWatermark = (
  doc: XmlDocument | undefined
): PageWatermarkConfig | undefined => {
  if (!doc) return undefined;
  const shape = xmlElements(doc).find(
    (element) =>
      element.uri === VML_NAMESPACE &&
      element.local === 'shape' &&
      (xmlGetAttribute(element, 'id') ?? '').startsWith(
        WORD_WATERMARK_SHAPE_PREFIX
      )
  );

  if (!shape) return undefined;
  const children = xmlChildElements(shape);
  const textpath = children.find(
    (child) => child.uri === VML_NAMESPACE && child.local === 'textpath'
  );
  const text = xmlGetAttribute(textpath, 'string')?.trim();

  if (!text) return undefined;
  const fill = children.find(
    (child) => child.uri === VML_NAMESPACE && child.local === 'fill'
  );
  const fillColor = xmlGetAttribute(shape, 'fillcolor')?.trim();
  const rotationMatch = /(?:^|;)\s*rotation\s*:\s*(-?[\d.]+)/u.exec(
    xmlGetAttribute(shape, 'style') ?? ''
  );
  const rotation = rotationMatch?.[1] ? Number.parseFloat(rotationMatch[1]) : 0;
  const angleDeg = Number.isFinite(rotation)
    ? ((((rotation + 180) % 360) + 360) % 360) - 180
    : 0;
  const opacity = readVmlOpacity(xmlGetAttribute(fill, 'opacity'));

  return normalizeWatermarkConfig({
    angleDeg,
    ...(fillColor && /^#[\da-f]{6}$/iu.test(fillColor)
      ? { color: fillColor.toLowerCase() }
      : {}),
    enabled: true,
    layout: angleDeg === 0 ? 'banner' : 'diagonal',
    ...(opacity !== undefined ? { opacity } : {}),
    text,
  });
};

export const parseOptionalXml = (
  entries: ReadonlyMap<string, Uint8Array>,
  part: string | undefined
): XmlDocument | undefined => {
  if (!part) return undefined;
  const bytes = entries.get(part);

  if (!bytes) return undefined;
  try {
    return parseXmlTree(decodeXml(bytes));
  } catch {
    return undefined;
  }
};

export const reviewLoss = (message: string, part: string): DocxDiagnostic =>
  docxLossyContent({
    feature: 'authored-review',
    message,
    part,
  });

const readReviewPart = (
  entries: ReadonlyMap<string, Uint8Array>,
  customXmlParts: readonly string[]
): ReviewPart | null | undefined => {
  const candidates = new Set<string>(customXmlParts);

  for (const name of entries.keys()) {
    if (isCustomXmlItem(name)) candidates.add(name);
  }

  let matched: ReviewPart | null | undefined;
  let matchCount = 0;

  for (const part of candidates) {
    const bytes = entries.get(part);
    const doc = parseOptionalXml(entries, part);

    if (!doc || !bytes || doc.root.uri !== REVIEW_PART_NAMESPACE) continue;

    matchCount += 1;
    if (matchCount > 1) return null;
    const hasExtraRootAttr = doc.root.attributes.some(
      (attr) =>
        attr.uri !== XMLNS_NAMESPACE &&
        attr.name !== 'xmlns' &&
        attr.prefix !== 'xmlns'
    );

    if (
      doc.root.local !== 'review' ||
      hasExtraRootAttr ||
      xmlChildElements(doc.root).length > 0 ||
      decodeXml(bytes).includes('<!--')
    ) {
      return null;
    }
    matched = parseReviewPart(xmlTextContent(doc.root));
  }

  return matched;
};

export type VerifiedReviewBindings = Readonly<{
  bindingBookmarks: ReadonlyMap<string, string>;
  bindings: ReadonlyMap<string, ReviewPartBinding>;
  records: EditorDocumentRecords | undefined;
}>;

export const verifyReviewBindings = (
  entries: ReadonlyMap<string, Uint8Array>,
  mainDocumentPart: string,
  mainDoc: XmlDocument,
  numberingDoc: XmlDocument | undefined,
  stylesDoc: XmlDocument | undefined,
  customXmlParts: readonly string[],
  diagnostics: DocxDiagnostic[]
): VerifiedReviewBindings | null => {
  const part = readReviewPart(entries, customXmlParts);

  if (part === undefined) return null;
  if (part === null) {
    diagnostics.push(
      reviewLoss(
        'The DOCX review part cannot be read, so its review facts are lost.',
        mainDocumentPart
      )
    );

    return null;
  }

  const names = new Set(part.bindings.map(({ name }) => name));
  const xmlBookmarks = reviewBindingBookmarks(mainDoc, names);
  const fingerprints = reviewBindingFingerprints(
    xmlBookmarks,
    reviewPackageKeys(
      mainDoc,
      {
        numbering: numberingDoc,
        relationships: parseOptionalXml(
          entries,
          relationshipPartFor(mainDocumentPart)
        ),
        styles: stylesDoc,
      },
      (path) => entries.get(path),
      mainDocumentPart
    )
  );
  const bindingBookmarks = new Map<string, string>();
  const bindings = new Map<string, ReviewPartBinding>();

  part.bindings.forEach((binding, index) => {
    const bookmark = xmlBookmarks.get(binding.name);

    if (
      bookmark?.start &&
      bookmark?.end &&
      fingerprints.get(binding.name) === binding.fingerprint
    ) {
      const id = String(index);

      bindingBookmarks.set(binding.name, id);
      bindings.set(id, binding);
    } else {
      diagnostics.push(
        reviewLoss(
          `The DOCX changed the block that review binding ${binding.name} keeps, so its review facts are lost.`,
          mainDocumentPart
        )
      );
    }
  });

  return {
    bindingBookmarks,
    bindings,
    records: part.records,
  };
};

export const readCommentRecords = (
  entries: ReadonlyMap<string, Uint8Array>,
  commentsPart: string | undefined,
  commentsExtendedPart: string | undefined,
  commentsIdsPart: string | undefined,
  commentsExtensiblePart: string | undefined,
  peoplePart: string | undefined,
  limits: DocxImportLimits
): Readonly<{
  elementsById: ReadonlyMap<string, XmlElement>;
  metadataById: ReadonlyMap<string, CommentMetadata>;
}> => {
  const metadataById = new Map<string, CommentMetadata>();
  const elementsById = new Map<string, XmlElement>();

  if (!commentsPart) return { elementsById, metadataById };
  const commentsDoc = parseOptionalXml(entries, commentsPart);

  if (!commentsDoc) return { elementsById, metadataById };
  const records = xmlElements(commentsDoc).filter((el) =>
    isWordElement(el, 'comment')
  );

  if (records.length > limits.maxComments) {
    throw new DocxPackageError({
      actual: records.length,
      code: 'limit-exceeded',
      limit: 'maxComments',
      maximum: limits.maxComments,
      message: 'DOCX exceeds maxComments.',
      severity: 'error',
    });
  }

  const idByParagraph = new Map<string, string>();
  const paraIdsByCommentId = new Map<string, readonly string[]>();

  for (const record of records) {
    const id = wordAttr(record, 'id');
    const paragraphs = xmlElements(record).filter((el) =>
      isWordElement(el, 'p')
    );
    const paraIds: string[] = [];

    for (const paragraph of paragraphs) {
      const paraId = xmlGetAttribute(paragraph, 'paraId');

      if (paraId) {
        paraIds.push(paraId);
        if (id) idByParagraph.set(paraId, id);
      }
    }

    if (id) {
      elementsById.set(id, record);
      paraIdsByCommentId.set(id, paraIds);
    }
  }

  const extendedByParagraph = new Map<
    string,
    Readonly<{ done: boolean | null; parent: string | null }>
  >();
  const extendedDoc = parseOptionalXml(entries, commentsExtendedPart);

  if (extendedDoc) {
    for (const item of xmlElements(extendedDoc)) {
      if (item.local !== 'commentEx') continue;
      const paraId = xmlGetAttribute(item, 'paraId');

      if (!paraId) continue;
      const done = xmlGetAttribute(item, 'done');

      extendedByParagraph.set(paraId, {
        done: done === undefined ? null : done === '1' || done === 'true',
        parent: xmlGetAttribute(item, 'paraIdParent') ?? null,
      });
    }
  }

  const durableByParagraph = new Map<string, string>();
  const idsDoc = parseOptionalXml(entries, commentsIdsPart);

  if (idsDoc) {
    for (const item of xmlElements(idsDoc)) {
      if (item.local !== 'commentId') continue;
      const paraId = xmlGetAttribute(item, 'paraId');
      const durableId = xmlGetAttribute(item, 'durableId');

      if (paraId && durableId) durableByParagraph.set(paraId, durableId);
    }
  }

  const dateUtcByDurableId = new Map<string, string>();
  const reactionsByDurableId = new Map<
    string,
    readonly DocxCommentReaction[]
  >();
  const extensibleDoc = parseOptionalXml(entries, commentsExtensiblePart);

  if (extensibleDoc) {
    for (const item of xmlElements(extensibleDoc)) {
      if (item.local !== 'commentExtensible') continue;
      const durableId = xmlGetAttribute(item, 'durableId');
      const dateUtc = xmlGetAttribute(item, 'dateUtc');

      if (!durableId) continue;
      const normalizedDurableId = durableId.toUpperCase();

      if (dateUtc) {
        dateUtcByDurableId.set(normalizedDurableId, dateUtc);
      }
      const parsedReactions: DocxCommentReaction[] = [];

      for (const descendant of xmlElements(item)) {
        if (descendant.local !== 'reaction') continue;
        const emoji = xmlGetAttribute(descendant, 'emoji')?.trim();

        if (!emoji) continue;
        const authorName = xmlGetAttribute(descendant, 'author')?.trim();
        const authorInitials = xmlGetAttribute(descendant, 'initials')?.trim();
        const reactionDateRaw = xmlGetAttribute(descendant, 'dateUtc')?.trim();
        const parsedReactionDate = reactionDateRaw
          ? Date.parse(reactionDateRaw)
          : Number.NaN;
        const reactionUserId = xmlGetAttribute(descendant, 'userId')?.trim();

        parsedReactions.push(
          Object.freeze({
            ...(authorName
              ? {
                  author: Object.freeze({
                    ...(authorInitials ? { initials: authorInitials } : {}),
                    name: authorName,
                  }),
                }
              : {}),
            ...(Number.isFinite(parsedReactionDate)
              ? { createdAt: new Date(parsedReactionDate).toISOString() }
              : {}),
            emoji,
            ...(reactionUserId ? { userId: reactionUserId } : {}),
          })
        );
      }
      if (parsedReactions.length > 0) {
        reactionsByDurableId.set(
          normalizedDurableId,
          Object.freeze(parsedReactions)
        );
      }
    }
  }

  const peopleByUserId = new Map<string, string>();
  const peopleDoc = parseOptionalXml(entries, peoplePart);

  if (peopleDoc) {
    for (const person of xmlElements(peopleDoc)) {
      if (person.local !== 'person') continue;
      const authorName = xmlGetAttribute(person, 'author');

      if (!authorName) continue;
      for (const child of xmlChildElements(person)) {
        if (child.local !== 'presenceInfo') continue;
        const userId = xmlGetAttribute(child, 'userId');

        if (userId) peopleByUserId.set(userId, authorName);
      }
    }
  }

  for (const record of records) {
    const id = wordAttr(record, 'id');

    if (!id) continue;
    const paraIds = paraIdsByCommentId.get(id) ?? [];
    const reversedParaIds = [...paraIds].reverse();
    const extension = reversedParaIds
      .map((pid) => extendedByParagraph.get(pid))
      .find((item) => item !== undefined);
    const durableId =
      reversedParaIds
        .map((pid) => durableByParagraph.get(pid))
        .find((item) => item !== undefined) ?? null;
    const rawAuthor = wordAttr(record, 'author');
    const author = rawAuthor
      ? (peopleByUserId.get(rawAuthor) ?? rawAuthor)
      : undefined;
    const initials = wordAttr(record, 'initials');
    const extensibleDateUtc = durableId
      ? dateUtcByDurableId.get(durableId.toUpperCase())
      : undefined;
    const parsedUtcDate = extensibleDateUtc
      ? Date.parse(extensibleDateUtc)
      : Number.NaN;
    const date = wordAttr(record, 'date');
    const parsedFallbackDate = date ? Date.parse(date) : Number.NaN;
    const createdAt = Number.isFinite(parsedUtcDate)
      ? new Date(parsedUtcDate).toISOString()
      : Number.isFinite(parsedFallbackDate)
        ? new Date(parsedFallbackDate).toISOString()
        : null;

    const extensibleReactions = durableId
      ? reactionsByDurableId.get(durableId.toUpperCase())
      : undefined;

    metadataById.set(id, {
      author: author
        ? { ...(initials ? { initials } : {}), name: author }
        : null,
      createdAt,
      durableId,
      id,
      parentId: extension?.parent
        ? (idByParagraph.get(extension.parent) ?? null)
        : null,
      ...(extensibleReactions ? { reactions: extensibleReactions } : {}),
      resolved: extension?.done ?? null,
    });
  }

  return { elementsById, metadataById };
};

export const replacePlaceholderImageUrls = <T>(
  value: T,
  replacements: ReadonlyMap<string, string>,
  seen = new Map<object, unknown>()
): T => {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  const existing = seen.get(value);

  if (existing !== undefined) {
    return existing as T;
  }

  if (Array.isArray(value)) {
    let changed = false;
    const mapped = new Array<unknown>(value.length);

    seen.set(value, mapped);
    for (let i = 0; i < value.length; i += 1) {
      const nextItem = replacePlaceholderImageUrls(
        value[i],
        replacements,
        seen
      );

      mapped[i] = nextItem;
      if (nextItem !== value[i]) changed = true;
    }

    return (changed ? Object.freeze(mapped) : value) as T;
  }

  const record = value as Record<string, unknown>;
  let changed = false;
  const clone: Record<string, unknown> = {};

  seen.set(value, clone);
  for (const key of Object.keys(record)) {
    const prop = record[key];

    if (key === 'url' && typeof prop === 'string') {
      const nextUrl = replacements.get(prop);

      if (nextUrl !== undefined) {
        clone[key] = nextUrl;
        changed = true;
        continue;
      }
    }
    const nextProp = replacePlaceholderImageUrls(prop, replacements, seen);

    clone[key] = nextProp;
    if (nextProp !== prop) changed = true;
  }

  return (changed ? Object.freeze(clone) : value) as T;
};
