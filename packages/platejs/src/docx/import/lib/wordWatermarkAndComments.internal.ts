import { DocxPackageError } from '../../internal/docxPackage';
import {
  decodeXml,
  getEntryCaseInsensitive,
} from '../../internal/packageParts';
import {
  normalizeWatermarkConfig,
  type PageWatermarkConfig,
} from '../../internal/pageLayout';
import type {
  DocxComment,
  DocxCommentReaction,
  DocxImportLimits,
} from '../../internal/types';
import {
  isWordElement,
  parseXmlTree,
  wordAttr,
  xmlChildElements,
  xmlElements,
  xmlGetAttribute,
  type XmlDocument,
  type XmlElement,
} from '../../internal/xmlTree';

export type CommentMetadata = Omit<DocxComment, 'body' | 'target'>;

const VML_NAMESPACE = 'urn:schemas-microsoft-com:vml';
const WORD_WATERMARK_SHAPE_PREFIX = 'PowerPlusWaterMarkObject';

const parseIsoDate = (raw: string | undefined): string | undefined => {
  const parsed = raw ? Date.parse(raw) : Number.NaN;

  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : undefined;
};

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
  const bytes = getEntryCaseInsensitive(entries, part);

  if (!bytes) return undefined;
  try {
    return parseXmlTree(decodeXml(bytes));
  } catch {
    return undefined;
  }
};

const optionalElementsByLocal = (
  entries: ReadonlyMap<string, Uint8Array>,
  part: string | undefined,
  local: string
): XmlElement[] => {
  const doc = parseOptionalXml(entries, part);

  return doc ? xmlElements(doc).filter((el) => el.local === local) : [];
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
    const paraIds: string[] = [];

    for (const el of xmlElements(record)) {
      if (!isWordElement(el, 'p')) continue;
      const paraId = xmlGetAttribute(el, 'paraId');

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

  for (const item of optionalElementsByLocal(
    entries,
    commentsExtendedPart,
    'commentEx'
  )) {
    const paraId = xmlGetAttribute(item, 'paraId');

    if (!paraId) continue;
    const done = xmlGetAttribute(item, 'done');

    extendedByParagraph.set(paraId, {
      done: done === undefined ? null : done === '1' || done === 'true',
      parent: xmlGetAttribute(item, 'paraIdParent') ?? null,
    });
  }

  const durableByParagraph = new Map<string, string>();

  for (const item of optionalElementsByLocal(
    entries,
    commentsIdsPart,
    'commentId'
  )) {
    const paraId = xmlGetAttribute(item, 'paraId');
    const durableId = xmlGetAttribute(item, 'durableId');

    if (paraId && durableId) durableByParagraph.set(paraId, durableId);
  }

  const dateUtcByDurableId = new Map<string, string>();
  const reactionsByDurableId = new Map<
    string,
    readonly DocxCommentReaction[]
  >();

  for (const item of optionalElementsByLocal(
    entries,
    commentsExtensiblePart,
    'commentExtensible'
  )) {
    const durableId = xmlGetAttribute(item, 'durableId');

    if (!durableId) continue;
    const normalizedDurableId = durableId.toUpperCase();
    const dateUtc = xmlGetAttribute(item, 'dateUtc');

    if (dateUtc) dateUtcByDurableId.set(normalizedDurableId, dateUtc);

    const parsedReactions: DocxCommentReaction[] = [];

    for (const descendant of xmlElements(item)) {
      if (descendant.local !== 'reaction') continue;
      const emoji = xmlGetAttribute(descendant, 'emoji')?.trim();

      if (!emoji) continue;
      const authorName = xmlGetAttribute(descendant, 'author')?.trim();
      const authorInitials = xmlGetAttribute(descendant, 'initials')?.trim();
      const createdAt = parseIsoDate(
        xmlGetAttribute(descendant, 'dateUtc')?.trim()
      );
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
          ...(createdAt ? { createdAt } : {}),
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

  const peopleByUserId = new Map<string, string>();

  for (const person of optionalElementsByLocal(entries, peoplePart, 'person')) {
    const authorName = xmlGetAttribute(person, 'author');

    if (!authorName) continue;
    for (const child of xmlChildElements(person)) {
      if (child.local !== 'presenceInfo') continue;
      const userId = xmlGetAttribute(child, 'userId');

      if (userId) peopleByUserId.set(userId, authorName);
    }
  }

  for (const record of records) {
    const id = wordAttr(record, 'id');

    if (!id) continue;
    const reversedParaIds = [...(paraIdsByCommentId.get(id) ?? [])].reverse();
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
    const durableKey = durableId?.toUpperCase();
    const createdAt =
      parseIsoDate(
        durableKey ? dateUtcByDurableId.get(durableKey) : undefined
      ) ??
      parseIsoDate(wordAttr(record, 'date')) ??
      null;
    const extensibleReactions = durableKey
      ? reactionsByDurableId.get(durableKey)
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
