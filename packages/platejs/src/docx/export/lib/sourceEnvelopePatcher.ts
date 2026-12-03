import { dequal } from 'dequal';

import type { EditorDocumentValue } from '../../../core';
import type { BoundedDocxPackage } from '../../internal/docxPackage';
import {
  contentTypeFor,
  decodeXml,
  readContentTypes,
  readRelationships,
  relationshipPartFor,
  type DocxContentTypeIndex,
} from '../../internal/packageParts';
import type { DocxSourceLease } from '../../internal/source';
import {
  docxRootPartOnEdit,
  isDocxHyperlinkTarget,
} from '../../internal/sourceEligibility';
import {
  collectHiddenStyleInfo,
  hashDocxBlock,
  resolveRunHiddenFlags,
  type DocxHiddenFlags,
  type DocxHiddenStyleInfo,
  type DocxSourceBodyUnit,
  type DocxSourceEnvelope,
} from '../../internal/sourceEnvelope';
import type { DocxComment, DocxDiagnostic } from '../../internal/types';
import {
  isRelationshipNamespace,
  isWordElement,
  parseXmlTree,
  serializeXmlTree,
  WORD_MAIN_NAMESPACE,
  wordAttr,
  wordChild,
  wordElements,
  XMLNS_NAMESPACE,
  xmlAppendChild,
  xmlAttr,
  xmlChildElements,
  xmlCloneElement,
  xmlCreateElement,
  xmlElements,
  xmlGetAttribute,
  xmlInsertBefore,
  xmlRemoveNode,
  xmlSetAttribute,
  type XmlDocument,
  type XmlElement,
} from '../../internal/xmlTree';
import type { CompiledDocxDocument } from './compileAst';
import {
  buildFinalReviewPartEntries,
  FOOTER_FILE_NAME,
  type BuildOoxmlIdSeeds,
  type BuiltOoxmlPackage,
} from './ooxmlBuilder';

const PACKAGE_RELATIONSHIPS_NAMESPACE =
  'http://schemas.openxmlformats.org/package/2006/relationships';
const OFFICE_RELATIONSHIPS_NAMESPACE =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const HYPERLINK_RELATIONSHIP = `${OFFICE_RELATIONSHIPS_NAMESPACE}/hyperlink`;
const CUSTOM_PROPERTIES_RELATIONSHIP = `${OFFICE_RELATIONSHIPS_NAMESPACE}/custom-properties`;
const CUSTOM_XML_RELATIONSHIP = `${OFFICE_RELATIONSHIPS_NAMESPACE}/customXml`;
const REVIEW_BOOKMARK_PREFIX = '_ReviewBlock';

const encodeXml = (source: string) => new TextEncoder().encode(source);

const activePart = (part: string) =>
  /(?:^|\/)(?:_xmlsignatures|activex|controls|embeddings)(?:\/|$)/i.test(
    part
  ) || /(?:vbaproject|oleobject|macros?)(?:\.|\/|$)/i.test(part);

const activeClaim = (value: string) =>
  /(?:digital-signature|vbaproject|macroenabled|activex|oleobject|\/control(?:s|\/|$))/i.test(
    value
  );

const isToggleDisabled = (value: string | undefined): boolean =>
  value === '0' ||
  value?.toLowerCase() === 'false' ||
  value?.toLowerCase() === 'off';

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

/** Compute disjoint ID seeds strictly above all numeric IDs in a retained source package. */
export const computeDocxIdSeeds = (
  sourcePackage: BoundedDocxPackage,
  envelope: DocxSourceEnvelope
): BuildOoxmlIdSeeds => {
  let maxRelNum = 6;

  for (const rel of readRelationships(
    sourcePackage.entries,
    sourcePackage.mainDocumentPart
  )) {
    const match = /^rId(\d+)$/i.exec(rel.id);

    if (match) {
      const parsed = Number.parseInt(match[1], 10);

      if (Number.isSafeInteger(parsed) && parsed > maxRelNum) {
        maxRelNum = parsed;
      }
    }
  }

  const maxAnnotationId = Math.max(
    envelope.maxIds.bookmarkId,
    envelope.maxIds.commentId,
    envelope.maxIds.revisionId
  );

  return Object.freeze({
    abstractNumId: envelope.maxIds.abstractNumId,
    bookmarkId: maxAnnotationId,
    docPrId: envelope.maxIds.docPrId,
    mediaPaths: new Set(
      [...sourcePackage.entries.keys()].map((part) => part.toLowerCase())
    ),
    numId: envelope.maxIds.numId,
    relIdOffset: maxRelNum,
    revisionId: maxAnnotationId,
  });
};

const omissionDiagnostic = (
  part: string,
  reason: Extract<DocxDiagnostic, { code: 'source-part-omitted' }>['reason']
): DocxDiagnostic => ({
  code: 'source-part-omitted',
  message: `Source part ${part} was omitted because ${
    {
      'active-content': 'it contains or reaches active content',
      conflict: 'the generated package owns the same part',
      'external-relationship': 'it reaches an external relationship',
      invalidated: 'export regenerated the document without it',
      'multiple-sections':
        'header and footer ownership is ambiguous across multiple sections',
      unreachable: 'it is not reachable from a preserved relationship',
    }[reason]
  }.`,
  part,
  reason,
  severity: 'warning',
});

const nextRelationshipId = (
  usedIds: Set<string>,
  prefix = 'rIdSource'
): string => {
  let index = 1;

  while (usedIds.has(`${prefix}${index}`)) index += 1;
  const id = `${prefix}${index}`;

  usedIds.add(id);

  return id;
};

const relativeTargetFrom = (fromPart: string, targetPart: string): string => {
  const fromDir = fromPart.includes('/')
    ? fromPart.slice(0, fromPart.lastIndexOf('/')).split('/')
    : [];
  const toParts = targetPart.split('/');
  let shared = 0;

  while (
    shared < fromDir.length &&
    shared < toParts.length - 1 &&
    fromDir[shared] === toParts[shared]
  ) {
    shared += 1;
  }
  const ups = new Array<string>(fromDir.length - shared).fill('..');

  return [...ups, ...toParts.slice(shared)].join('/');
};

const appendRelationshipElement = (
  root: XmlElement,
  rel: Readonly<{
    id: string;
    target: string;
    targetMode?: 'External' | 'Internal';
    type: string;
  }>
) => {
  const attrs = [
    xmlAttr('Id', rel.id),
    xmlAttr('Type', rel.type),
    xmlAttr('Target', rel.target),
    ...(rel.targetMode ? [xmlAttr('TargetMode', rel.targetMode)] : []),
  ];

  xmlAppendChild(
    root,
    xmlCreateElement(
      'Relationship',
      root.uri || PACKAGE_RELATIONSHIPS_NAMESPACE,
      attrs
    )
  );
};

const stripReviewBookmarksFromElement = (root: XmlElement): void => {
  const reviewIds = new Set<string>();

  for (const el of xmlElements(root)) {
    if (isWordElement(el, 'bookmarkStart')) {
      const name = wordAttr(el, 'name') ?? '';
      const id = wordAttr(el, 'id');

      if (id && name.startsWith(REVIEW_BOOKMARK_PREFIX)) {
        reviewIds.add(id);
      }
    }
  }
  if (reviewIds.size === 0) return;

  const toRemove: XmlElement[] = [];

  for (const el of xmlElements(root)) {
    if (
      (isWordElement(el, 'bookmarkStart') ||
        isWordElement(el, 'bookmarkEnd')) &&
      reviewIds.has(wordAttr(el, 'id') ?? '')
    ) {
      toRemove.push(el);
    }
  }
  for (const el of toRemove) {
    xmlRemoveNode(el);
  }
};

const remapCommentIdsInElement = (
  root: XmlElement,
  idMap: ReadonlyMap<string, number>
): boolean => {
  for (const el of xmlElements(root)) {
    if (
      isWordElement(el, 'commentRangeStart') ||
      isWordElement(el, 'commentRangeEnd') ||
      isWordElement(el, 'commentReference')
    ) {
      const rawId = wordAttr(el, 'id');

      if (!rawId) return false;
      const mapped = idMap.get(rawId);

      if (mapped === undefined) return false;
      const prefix = el.prefix || 'w';

      xmlSetAttribute(
        el,
        xmlAttr(`${prefix}:id`, String(mapped), el.uri || WORD_MAIN_NAMESPACE)
      );
    }
  }

  return true;
};

const unwrapElementIntoParent = (el: XmlElement): void => {
  const { parent } = el;

  if (!parent) return;
  for (const child of [...el.children]) {
    xmlInsertBefore(parent, child, el);
  }
  xmlRemoveNode(el);
};

const renameWordElement = (el: XmlElement, newLocal: string): void => {
  el.local = newLocal;
  el.name = el.prefix ? `${el.prefix}:${newLocal}` : newLocal;
};

const STORY_XML_CONTENT_TYPE_PATTERN =
  /wordprocessingml\.(?:header|footer|endnotes|footnotes|comments)\+xml$/i;

const EMPTY_HIDDEN_STYLE_INFO: DocxHiddenStyleInfo = Object.freeze({
  charOverridesById: new Map(),
  defaultCharacterOverrides: Object.freeze({}),
  defaultParagraphHidden: Object.freeze({ vanish: false, webHidden: false }),
  docDefaultHidden: Object.freeze({ vanish: false, webHidden: false }),
  styleHiddenById: new Map(),
});

/**
 * Strip stale comment range markers and comment references from a raw-copied
 * source story XML part (`header*`, `footer*`, `endnotes`) when `comments.xml`
 * is regenerated or omitted.
 */
export const stripCommentAnchorsFromStory = (root: XmlElement): boolean => {
  let changed = false;

  const walk = (node: XmlElement): void => {
    for (const child of [...xmlChildElements(node)]) {
      if (
        isWordElement(child, 'commentRangeStart') ||
        isWordElement(child, 'commentRangeEnd') ||
        isWordElement(child, 'commentReference')
      ) {
        xmlRemoveNode(child);
        changed = true;
        continue;
      }
      if (isWordElement(child, 'r')) {
        const nonPrChildren = xmlChildElements(child).filter(
          (grandChild) => !isWordElement(grandChild, 'rPr')
        );

        if (
          nonPrChildren.length > 0 &&
          nonPrChildren.every((grandChild) =>
            isWordElement(grandChild, 'commentReference')
          )
        ) {
          xmlRemoveNode(child);
          changed = true;
          continue;
        }
      }
      walk(child);
    }
  };

  walk(root);

  return changed;
};

/**
 * Strip tracked revisions and hidden text (direct or style-inherited) from a
 * preserved story XML tree (`header*`, `footer*`, `endnotes`, or `<w:sectPr>`)
 * for `accepted` / `proposed` non-review exports.
 */
export const sanitizeNonReviewElement = (
  root: XmlElement,
  projection: 'accepted' | 'proposed',
  hiddenStyles: DocxHiddenStyleInfo = EMPTY_HIDDEN_STYLE_INFO
): void => {
  const walk = (node: XmlElement, inheritedFlags: DocxHiddenFlags): void => {
    for (const child of [...xmlChildElements(node)]) {
      if (isWordElement(child, child.local)) {
        if (child.local.endsWith('Change')) {
          xmlRemoveNode(child);
          continue;
        }
        if (
          child.local === 'moveFromRangeStart' ||
          child.local === 'moveFromRangeEnd' ||
          child.local === 'moveToRangeStart' ||
          child.local === 'moveToRangeEnd'
        ) {
          xmlRemoveNode(child);
          continue;
        }
        if (child.local === 'p') {
          // ECMA-376 §17.3.1.29: w:pPr/w:rPr formats only the paragraph mark, not runs.
          const pPr = wordChild(child, 'pPr');
          const pStyleId = wordAttr(wordChild(pPr, 'pStyle'), 'val');
          const paraFlags = pStyleId
            ? (hiddenStyles.styleHiddenById.get(pStyleId) ??
              hiddenStyles.defaultParagraphHidden)
            : hiddenStyles.defaultParagraphHidden;

          walk(child, paraFlags);
          continue;
        }
        if (child.local === 'r') {
          const rPr = wordChild(child, 'rPr');
          const effective = resolveRunHiddenFlags(
            inheritedFlags,
            rPr,
            hiddenStyles
          );

          if (effective.vanish || effective.webHidden) {
            xmlRemoveNode(child);
            continue;
          }
          walk(child, inheritedFlags);
          continue;
        }
        if (
          (child.local === 'vanish' || child.local === 'webHidden') &&
          !isToggleDisabled(wordAttr(child, 'val'))
        ) {
          xmlRemoveNode(child);
          continue;
        }
        if (child.local === 'del' || child.local === 'moveFrom') {
          if (projection === 'proposed') {
            xmlRemoveNode(child);
          } else {
            walk(child, inheritedFlags);
            for (const desc of xmlElements(child)) {
              if (isWordElement(desc, 'delText')) {
                renameWordElement(desc, 't');
              } else if (isWordElement(desc, 'delInstrText')) {
                renameWordElement(desc, 'instrText');
              }
            }
            unwrapElementIntoParent(child);
          }
          continue;
        }
        if (child.local === 'ins' || child.local === 'moveTo') {
          if (projection === 'accepted') {
            xmlRemoveNode(child);
          } else {
            walk(child, inheritedFlags);
            unwrapElementIntoParent(child);
          }
          continue;
        }
        if (child.local === 'delText' || child.local === 'delInstrText') {
          if (projection === 'proposed') {
            xmlRemoveNode(child);
          } else {
            renameWordElement(
              child,
              child.local === 'delText' ? 't' : 'instrText'
            );
          }
          continue;
        }
      }
      walk(child, inheritedFlags);
    }
  };

  walk(root, hiddenStyles.defaultParagraphHidden);
};

const paragraphPropsEqual = (
  baseline: Record<string, unknown> | undefined,
  current: Record<string, unknown> | undefined
): boolean => {
  if (!(baseline && current)) return false;
  const strip = (node: Record<string, unknown>) => {
    const out: Record<string, unknown> = {};

    for (const [key, value] of Object.entries(node)) {
      if (key === 'children' || key === 'id' || value === undefined) continue;
      out[key] = value;
    }

    return out;
  };

  return dequal(strip(baseline), strip(current));
};

const collectRelIdsFromElement = (root: XmlElement): Set<string> => {
  const ids = new Set<string>();

  for (const el of xmlElements(root)) {
    for (const attr of el.attributes) {
      if (isRelationshipNamespace(attr.uri) && attr.value) {
        ids.add(attr.value);
      }
    }
  }

  return ids;
};

const collectBookmarkNamesFromElement = (root: XmlElement): Set<string> => {
  const names = new Set<string>();

  for (const el of xmlElements(root)) {
    if (isWordElement(el, 'bookmarkStart')) {
      const name = wordAttr(el, 'name');

      if (name && !name.startsWith(REVIEW_BOOKMARK_PREFIX)) {
        names.add(name);
      }
    }
  }

  return names;
};

const collectEndnoteIdsFromElement = (root: XmlElement): Set<string> => {
  const ids = new Set<string>();

  for (const el of xmlElements(root)) {
    if (isWordElement(el, 'endnoteReference')) {
      const id = wordAttr(el, 'id');

      if (id) ids.add(id);
    }
  }

  return ids;
};

const unionRootNamespaces = (
  sourceRoot: XmlElement,
  generatedRoot: XmlElement
): boolean => {
  const sourceXmlns = new Map<string, string>();

  for (const attr of sourceRoot.attributes) {
    if (attr.uri === XMLNS_NAMESPACE) {
      sourceXmlns.set(attr.name, attr.value);
    }
  }
  for (const attr of generatedRoot.attributes) {
    if (attr.uri !== XMLNS_NAMESPACE) continue;
    const existing = sourceXmlns.get(attr.name);

    if (existing !== undefined) {
      if (existing !== attr.value) return false;
      continue;
    }
    xmlSetAttribute(sourceRoot, { ...attr });
    sourceXmlns.set(attr.name, attr.value);
  }

  return true;
};

const stripHiddenStyleProps = (el: XmlElement): boolean => {
  let stripped = false;

  for (let i = el.children.length - 1; i >= 0; i -= 1) {
    const child = el.children[i];

    if (typeof child === 'string' || !('local' in child)) continue;
    if (isWordElement(child, 'vanish') || isWordElement(child, 'webHidden')) {
      el.children.splice(i, 1);
      stripped = true;
    } else if (stripHiddenStyleProps(child)) {
      stripped = true;
    }
  }

  return stripped;
};

const mergeStylesXml = (
  sourceBytes: Uint8Array,
  generatedBytes: Uint8Array,
  stripHidden: boolean
): Uint8Array => {
  const sourceDoc = parseXmlTree(decodeXml(sourceBytes));
  const generatedDoc = parseXmlTree(decodeXml(generatedBytes));
  const existingIds = new Set<string>();

  for (const child of xmlChildElements(sourceDoc.root)) {
    if (isWordElement(child, 'style')) {
      const styleId = wordAttr(child, 'styleId');

      if (styleId) existingIds.add(styleId);
    }
  }
  let changed = stripHidden && stripHiddenStyleProps(sourceDoc.root);

  for (const child of xmlChildElements(generatedDoc.root)) {
    if (!isWordElement(child, 'style')) continue;
    const styleId = wordAttr(child, 'styleId');

    if (!styleId || existingIds.has(styleId)) continue;
    existingIds.add(styleId);
    xmlAppendChild(sourceDoc.root, xmlCloneElement(child));
    changed = true;
  }

  return changed ? encodeXml(serializeXmlTree(sourceDoc, true)) : sourceBytes;
};

const mergeNumberingXml = (
  sourceBytes: Uint8Array,
  generatedBytes: Uint8Array
): Uint8Array => {
  const sourceDoc = parseXmlTree(decodeXml(sourceBytes));
  const generatedDoc = parseXmlTree(decodeXml(generatedBytes));
  const existingAbstract = new Set<string>();
  const existingNum = new Set<string>();

  for (const child of xmlChildElements(sourceDoc.root)) {
    if (isWordElement(child, 'abstractNum')) {
      const id = wordAttr(child, 'abstractNumId');

      if (id) existingAbstract.add(id);
    } else if (isWordElement(child, 'num')) {
      const id = wordAttr(child, 'numId');

      if (id) existingNum.add(id);
    }
  }

  const firstNum = xmlChildElements(sourceDoc.root).find((child) =>
    isWordElement(child, 'num')
  );
  let added = false;

  for (const child of xmlChildElements(generatedDoc.root)) {
    if (isWordElement(child, 'abstractNum')) {
      const id = wordAttr(child, 'abstractNumId');

      if (!id || existingAbstract.has(id)) continue;
      existingAbstract.add(id);
      const clone = xmlCloneElement(child);

      if (firstNum) {
        xmlInsertBefore(sourceDoc.root, clone, firstNum);
      } else {
        xmlAppendChild(sourceDoc.root, clone);
      }
      added = true;
    }
  }

  for (const child of xmlChildElements(generatedDoc.root)) {
    if (isWordElement(child, 'num')) {
      const id = wordAttr(child, 'numId');

      if (!id || existingNum.has(id)) continue;
      existingNum.add(id);
      xmlAppendChild(sourceDoc.root, xmlCloneElement(child));
      added = true;
    }
  }

  return added ? encodeXml(serializeXmlTree(sourceDoc, true)) : sourceBytes;
};

const mergeFontTableXml = (
  sourceBytes: Uint8Array,
  generatedBytes: Uint8Array
): Uint8Array => {
  const sourceDoc = parseXmlTree(decodeXml(sourceBytes));
  const generatedDoc = parseXmlTree(decodeXml(generatedBytes));
  const existingFonts = new Set<string>();

  for (const child of xmlChildElements(sourceDoc.root)) {
    if (isWordElement(child, 'font')) {
      const name = wordAttr(child, 'name');

      if (name) existingFonts.add(name.toLowerCase());
    }
  }
  let added = false;

  for (const child of xmlChildElements(generatedDoc.root)) {
    if (!isWordElement(child, 'font')) continue;
    const name = wordAttr(child, 'name');

    if (!name || existingFonts.has(name.toLowerCase())) continue;
    existingFonts.add(name.toLowerCase());
    xmlAppendChild(sourceDoc.root, xmlCloneElement(child));
    added = true;
  }

  return added ? encodeXml(serializeXmlTree(sourceDoc, true)) : sourceBytes;
};

const sanitizeCustomPropertiesWithBookmarks = (
  bytes: Uint8Array,
  survivingBookmarks: ReadonlySet<string>
): Uint8Array | null => {
  const doc = parseXmlTree(decodeXml(bytes));
  const props = xmlChildElements(doc.root).filter(
    (element) => element.local === 'property'
  );
  let removedAny = false;
  const kept: XmlElement[] = [];

  for (const prop of props) {
    const linkTarget = xmlGetAttribute(prop, 'linkTarget');

    if (linkTarget !== undefined && !survivingBookmarks.has(linkTarget)) {
      xmlRemoveNode(prop);
      removedAny = true;
    } else {
      kept.push(prop);
    }
  }
  if (!removedAny) return bytes;
  if (kept.length === 0) return null;
  kept.forEach((prop, index) => {
    xmlSetAttribute(prop, xmlAttr('pid', String(index + 2)));
  });

  return encodeXml(serializeXmlTree(doc, true));
};

const attachSectPrToElements = (
  elements: XmlElement[],
  sectPr: XmlElement
): void => {
  const last = elements.at(-1);

  if (last && isWordElement(last, 'p')) {
    let pPr = wordChild(last, 'pPr');

    if (!pPr) {
      pPr = xmlCreateElement('w:pPr', WORD_MAIN_NAMESPACE);
      xmlInsertBefore(last, pPr, last.children[0] ?? null);
    }
    const existingSectPr = wordChild(pPr, 'sectPr');

    if (existingSectPr) xmlRemoveNode(existingSectPr);
    xmlAppendChild(pPr, xmlCloneElement(sectPr));

    return;
  }
  const carrier = xmlCreateElement(
    'w:p',
    WORD_MAIN_NAMESPACE,
    [],
    [
      xmlCreateElement(
        'w:pPr',
        WORD_MAIN_NAMESPACE,
        [],
        [xmlCloneElement(sectPr)]
      ),
    ]
  );

  elements.push(carrier);
};

const patchSectionLayoutOverrides = (
  sectPr: XmlElement,
  generatedSectPr: XmlElement,
  overrides: Readonly<{
    margins: boolean;
    pageSizeOrOrientation: boolean;
  }>
): void => {
  if (overrides.pageSizeOrOrientation) {
    const genPgSz = wordChild(generatedSectPr, 'pgSz');

    if (genPgSz) {
      const existing = wordChild(sectPr, 'pgSz');
      const clone = xmlCloneElement(genPgSz);

      if (existing) {
        xmlInsertBefore(sectPr, clone, existing);
        xmlRemoveNode(existing);
      } else {
        const pgMar = wordChild(sectPr, 'pgMar');

        if (pgMar) xmlInsertBefore(sectPr, clone, pgMar);
        else xmlAppendChild(sectPr, clone);
      }
    }
  }
  if (overrides.margins) {
    const genPgMar = wordChild(generatedSectPr, 'pgMar');

    if (genPgMar) {
      const existing = wordChild(sectPr, 'pgMar');
      const clone = xmlCloneElement(genPgMar);

      if (existing) {
        xmlInsertBefore(sectPr, clone, existing);
        xmlRemoveNode(existing);
      } else {
        const pgSz = wordChild(sectPr, 'pgSz');
        const nextSibling = pgSz
          ? (sectPr.children[sectPr.children.indexOf(pgSz) + 1] ?? null)
          : null;

        xmlInsertBefore(sectPr, clone, nextSibling);
      }
    }
  }
};

const applyGeneratedFooterToSection = (
  section: XmlElement,
  footerRelId: string,
  evenAndOdd: boolean
): readonly string[] => {
  const isFooterRef = (el: XmlElement) => isWordElement(el, 'footerReference');
  const typeOf = (el: XmlElement) => wordAttr(el, 'type') ?? 'default';
  const displacedRelIds: string[] = [];

  for (const existing of xmlChildElements(section).filter(isFooterRef)) {
    if (typeOf(existing) === 'default') {
      const displacedId =
        xmlGetAttribute(existing, 'id', OFFICE_RELATIONSHIPS_NAMESPACE) ??
        xmlGetAttribute(existing, 'id');

      if (displacedId) displacedRelIds.push(displacedId);
      xmlRemoveNode(existing);
    }
  }
  const slots = new Set(
    xmlChildElements(section).filter(isFooterRef).map(typeOf)
  );
  const titlePage = xmlChildElements(section).some((el) =>
    isWordElement(el, 'titlePg')
  );
  const neededTypes = [
    'default',
    ...(titlePage && !slots.has('first') ? ['first'] : []),
    ...(evenAndOdd && !slots.has('even') ? ['even'] : []),
  ];

  for (const type of neededTypes.reverse()) {
    const ref = xmlCreateElement('w:footerReference', WORD_MAIN_NAMESPACE, [
      xmlAttr('w:type', type, WORD_MAIN_NAMESPACE),
      xmlAttr('r:id', footerRelId, OFFICE_RELATIONSHIPS_NAMESPACE),
    ]);

    xmlInsertBefore(section, ref, section.children[0] ?? null);
  }

  return displacedRelIds;
};

const commentsOverlappingRange = (
  comments: readonly DocxComment[],
  fromIdx: number,
  toIdxExclusive: number
): readonly DocxComment[] =>
  comments.filter((comment) => {
    const range = comment.target?.range;

    if (!range) return false;
    const startIdx = range.anchor.path[0] ?? -1;
    const endIdx = range.focus.path[0] ?? -1;
    const lo = Math.min(startIdx, endIdx);
    const hi = Math.max(startIdx, endIdx);

    return hi >= fromIdx && lo < toIdxExclusive;
  });

const normalizeCommentForUnit = (
  comment: DocxComment,
  unitStartIdx: number
) => ({
  author: comment.author,
  body: comment.body,
  createdAt: comment.createdAt,
  durableId: comment.durableId,
  id: comment.id,
  parentId: comment.parentId,
  ...(comment.reactions ? { reactions: comment.reactions } : {}),
  resolved: comment.resolved,
  target: comment.target
    ? {
        anchor: {
          offset: comment.target.range.anchor.offset,
          path: [
            (comment.target.range.anchor.path[0] ?? 0) - unitStartIdx,
            ...comment.target.range.anchor.path.slice(1),
          ],
        },
        focus: {
          offset: comment.target.range.focus.offset,
          path: [
            (comment.target.range.focus.path[0] ?? 0) - unitStartIdx,
            ...comment.target.range.focus.path.slice(1),
          ],
        },
      }
    : null,
});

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
):
  | Readonly<{ ok: true }>
  | Readonly<{
      ok: false;
      part: string;
      reason: 'active-content' | 'external-relationship' | 'unreachable';
    }> => {
  const queue = [startPart];
  const stagedParts = new Map<string, Uint8Array>();
  const stagedContentTypes = new Map<string, string>();
  const visited = new Set<string>();

  while (queue.length > 0) {
    const part = queue.shift();

    if (!part) break;
    const key = part.toLowerCase();

    if (visited.has(key) || copiedParts.has(key)) continue;
    visited.add(key);

    const rawBytes = sourceEntries.get(part);

    if (!rawBytes) return { ok: false, part, reason: 'unreachable' };
    if (activePart(part)) return { ok: false, part, reason: 'active-content' };
    const ct = contentTypeFor(sourceContentTypes, part);

    if (!ct) return { ok: false, part, reason: 'unreachable' };
    if (activeClaim(ct)) return { ok: false, part, reason: 'active-content' };

    let finalBytes = rawBytes;

    if (options.sanitizeStoryXml && STORY_XML_CONTENT_TYPE_PATTERN.test(ct)) {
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
        if (mutated) {
          finalBytes = encodeXml(serializeXmlTree(storyDoc, true));
        }
      } catch {
        return { ok: false, part, reason: 'unreachable' };
      }
    }

    stagedParts.set(part, finalBytes);
    stagedContentTypes.set(part, ct);

    const relsPart = relationshipPartFor(part);
    const relsBytes = sourceEntries.get(relsPart);

    if (relsBytes) {
      if (activePart(relsPart)) {
        return { ok: false, part: relsPart, reason: 'active-content' };
      }
      const relsCt = contentTypeFor(sourceContentTypes, relsPart);

      if (!relsCt) return { ok: false, part: relsPart, reason: 'unreachable' };
      stagedParts.set(relsPart, relsBytes);
      stagedContentTypes.set(relsPart, relsCt);
    }

    for (const rel of readRelationships(sourceEntries, part)) {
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
      if (!rel.targetPart) {
        return { ok: false, part, reason: 'unreachable' };
      }
      queue.push(rel.targetPart);
    }
  }

  for (const [part, bytes] of stagedParts) {
    finalEntries.set(part, bytes);
    copiedParts.add(part.toLowerCase());
  }
  for (const [part, ct] of stagedContentTypes) {
    copiedContentTypes.set(part, ct);
  }

  return { ok: true };
};

export type EnvelopePatchContext = Readonly<{
  built: BuiltOoxmlPackage;
  compiled: CompiledDocxDocument;
  currentComments: readonly DocxComment[];
  currentDocument: EditorDocumentValue;
  dirtyRevisionAuthors?: boolean;
  hasCommentsOption: boolean;
  hasMarginsOption: boolean;
  hasPageNumberOption: boolean;
  hasPageSizeOrOrientationOption: boolean;
  projection: 'accepted' | 'proposed' | 'review';
  sourcePackage: BoundedDocxPackage;
}>;

/**
 * Attempt atomic M-to-N OOXML envelope patching on a Transitional retained source.
 * Returns `null` when the source cannot safely be envelope-patched so the caller
 * falls back cleanly to standard overlay/regeneration.
 */
export const tryPatchDocxEnvelope = (
  lease: DocxSourceLease,
  ctx: EnvelopePatchContext
): Readonly<{
  diagnostics: readonly DocxDiagnostic[];
  entries: Map<string, Uint8Array>;
}> | null => {
  const { envelope } = lease;

  if (!envelope || envelope.isStrict || envelope.bodyUnits.length === 0) {
    return null;
  }

  const {
    built,
    compiled,
    currentComments,
    currentDocument,
    dirtyRevisionAuthors = false,
    hasCommentsOption,
    hasMarginsOption,
    hasPageNumberOption,
    hasPageSizeOrOrientationOption,
    projection,
    sourcePackage,
  } = ctx;

  const sourceMainPart = sourcePackage.mainDocumentPart;
  const sourceDocBytes = sourcePackage.entries.get(sourceMainPart);
  const generatedDocBytes = built.entries.get('word/document.xml');
  const sourceCtBytes = sourcePackage.entries.get('[Content_Types].xml');
  const generatedCtBytes = built.entries.get('[Content_Types].xml');
  const generatedRootRelsBytes = built.entries.get('_rels/.rels');
  const generatedDocRelsBytes = built.entries.get(
    'word/_rels/document.xml.rels'
  );

  if (
    !(
      sourceDocBytes &&
      generatedDocBytes &&
      sourceCtBytes &&
      generatedCtBytes &&
      generatedRootRelsBytes &&
      generatedDocRelsBytes
    )
  ) {
    return null;
  }

  const sourceDoc = parseXmlTree(decodeXml(sourceDocBytes));
  const generatedDoc = parseXmlTree(decodeXml(generatedDocBytes));
  const sourceBody = wordChild(sourceDoc.root, 'body');
  const generatedBody = wordChild(generatedDoc.root, 'body');

  if (!(sourceBody && generatedBody)) return null;

  const sourceBodyChildren = xmlChildElements(sourceBody);
  const lastSourceChild = sourceBodyChildren.at(-1);
  const hasFinalSourceSectPr = Boolean(
    lastSourceChild && isWordElement(lastSourceChild, 'sectPr')
  );
  const sourceContentChildren = hasFinalSourceSectPr
    ? sourceBodyChildren.slice(0, -1)
    : sourceBodyChildren;

  // Bare <w:sectPr> siblings inside <w:body> are malformed OOXML; fail closed.
  if (sourceContentChildren.some((child) => isWordElement(child, 'sectPr'))) {
    return null;
  }

  if (!unionRootNamespaces(sourceDoc.root, generatedDoc.root)) {
    return null;
  }

  const generatedBodyChildren = xmlChildElements(generatedBody);
  const generatedFinalSectPr = generatedBodyChildren.findLast((child) =>
    isWordElement(child, 'sectPr')
  );
  const generatedContentChildren = generatedBodyChildren.filter(
    (child) => !isWordElement(child, 'sectPr')
  );

  if (!generatedFinalSectPr) return null;

  // Group generated XML children by top-level currentDocument.children index.
  const generatedByMainIdx = new Map<number, XmlElement[]>();

  for (let k = 0; k < generatedContentChildren.length; k += 1) {
    const mainIdx = built.bodyChildMainBlockIndices[k];

    if (mainIdx === null || mainIdx === undefined) continue;
    let list = generatedByMainIdx.get(mainIdx);

    if (!list) {
      list = [];
      generatedByMainIdx.set(mainIdx, list);
    }
    list.push(generatedContentChildren[k]);
  }

  // Group compiled review block markers by top-level mainBlockIndex.
  const reviewStartsByMainIdx = new Map<number, string[]>();
  const reviewEndsByMainIdx = new Map<number, string[]>();

  for (const block of compiled.blocks) {
    if (block.mainBlockIndex === undefined) continue;
    if (block.reviewBlockStart?.length) {
      const existing = reviewStartsByMainIdx.get(block.mainBlockIndex) ?? [];

      existing.push(...block.reviewBlockStart);
      reviewStartsByMainIdx.set(block.mainBlockIndex, existing);
    }
    if (block.reviewBlockEnd?.length) {
      const existing = reviewEndsByMainIdx.get(block.mainBlockIndex) ?? [];

      existing.push(...block.reviewBlockEnd);
      reviewEndsByMainIdx.set(block.mainBlockIndex, existing);
    }
  }

  const baselineById = new Map<
    string,
    Readonly<{ index: number; node: Record<string, unknown> }>
  >();

  lease.document.children.forEach((child, index) => {
    const rec = child as Record<string, unknown>;

    if (typeof rec.id === 'string' && rec.id.length > 0) {
      baselineById.set(rec.id, { index, node: rec });
    }
  });

  const unitByFirstBlockId = new Map<string, DocxSourceBodyUnit>();
  const zeroBlockCarriers: DocxSourceBodyUnit[] = [];

  for (const unit of envelope.bodyUnits) {
    if (unit.blockIds.length === 0) {
      zeroBlockCarriers.push(unit);
    } else {
      unitByFirstBlockId.set(unit.blockIds[0], unit);
    }
  }

  const compiledCommentIdBySourceId = new Map<string, number>();

  for (const item of compiled.comments) {
    compiledCommentIdBySourceId.set(item.comment.id, item.id);
  }
  const compiledFootnoteIds = new Set(
    compiled.footnotes.map((fn) => String(fn.id))
  );

  let nextReviewBookmarkId = built.nextBookmarkId;
  const reviewBookmarkIdByName = new Map<string, number>();
  const allocateReviewBookmarkId = (name: string): number => {
    let id = reviewBookmarkIdByName.get(name);

    if (id === undefined) {
      id = nextReviewBookmarkId;
      nextReviewBookmarkId += 1;
      reviewBookmarkIdByName.set(name, id);
    }

    return id;
  };

  const patchedBodyElements: XmlElement[] = [];
  const consumedUnits = new Set<DocxSourceBodyUnit>();
  const emittedCarriers = new Set<DocxSourceBodyUnit>();
  let lastMatchedXmlEnd = 0;
  let hadSurvivingBefore = false;

  const emitZeroBlockCarrier = (carrier: DocxSourceBodyUnit): void => {
    emittedCarriers.add(carrier);
    if (carrier.trailingSectPrXml) {
      if (
        carrier.hasHiddenText ||
        (projection !== 'review' && carrier.hasRevisions)
      ) {
        const sectPr = parseXmlTree(carrier.trailingSectPrXml).root;

        if (projection !== 'review') {
          sanitizeNonReviewElement(sectPr, projection);
        }
        patchedBodyElements.push(
          xmlCreateElement(
            'w:p',
            WORD_MAIN_NAMESPACE,
            [],
            [xmlCreateElement('w:pPr', WORD_MAIN_NAMESPACE, [], [sectPr])]
          )
        );

        return;
      }
      for (const srcEl of sourceContentChildren.slice(
        carrier.xmlStart,
        carrier.xmlEnd
      )) {
        const clone = xmlCloneElement(srcEl);

        stripReviewBookmarksFromElement(clone);
        patchedBodyElements.push(clone);
      }

      return;
    }

    if (
      carrier.hasHiddenText ||
      (projection !== 'review' && carrier.hasRevisions)
    ) {
      return;
    }
    for (const srcEl of sourceContentChildren.slice(
      carrier.xmlStart,
      carrier.xmlEnd
    )) {
      const clone = xmlCloneElement(srcEl);

      stripReviewBookmarksFromElement(clone);
      patchedBodyElements.push(clone);
    }
  };

  const flushCarriersUpTo = (xmlBoundary: number, hasFollowing: boolean) => {
    for (const carrier of zeroBlockCarriers) {
      if (emittedCarriers.has(carrier)) continue;
      if (carrier.xmlStart < lastMatchedXmlEnd) continue;
      if (carrier.xmlEnd > xmlBoundary) continue;
      if (carrier.trailingSectPrXml) {
        if (hadSurvivingBefore) emitZeroBlockCarrier(carrier);
      } else if (hadSurvivingBefore && hasFollowing) {
        emitZeroBlockCarrier(carrier);
      }
    }
  };

  const currentChildren = currentDocument.children;
  let i = 0;

  while (i < currentChildren.length) {
    const rawNode = currentChildren[i] as Record<string, unknown>;
    const generatedForI = generatedByMainIdx.get(i);

    // Skip footnoteDefinition blocks or any top-level block that produced no body XML.
    if (rawNode.type === 'footnoteDefinition' && !generatedForI) {
      i += 1;
      continue;
    }

    const nodeId = typeof rawNode.id === 'string' ? rawNode.id : null;
    const candidateUnit = nodeId ? unitByFirstBlockId.get(nodeId) : undefined;

    if (candidateUnit && !consumedUnits.has(candidateUnit)) {
      const unitLen = candidateUnit.blockIds.length;
      const contiguousMatch =
        i + unitLen <= currentChildren.length &&
        candidateUnit.blockIds.every((expectedId, k) => {
          const item = currentChildren[i + k] as Record<string, unknown>;

          return item.id === expectedId;
        });

      if (contiguousMatch) {
        flushCarriersUpTo(candidateUnit.xmlStart, true);
        consumedUnits.add(candidateUnit);

        const disclosureBlocked =
          candidateUnit.hasHiddenText ||
          (projection !== 'review' && candidateUnit.hasRevisions) ||
          (dirtyRevisionAuthors && candidateUnit.hasRevisions);

        const hashesClean = candidateUnit.blockIds.every((_id, k) => {
          const item = currentChildren[i + k];

          return hashDocxBlock(item) === candidateUnit.blockHashes[k];
        });

        const baselineFirst = baselineById.get(candidateUnit.blockIds[0]);
        const currentUnitComments = commentsOverlappingRange(
          currentComments,
          i,
          i + unitLen
        );
        const baselineUnitComments = baselineFirst
          ? commentsOverlappingRange(
              lease.comments,
              baselineFirst.index,
              baselineFirst.index + unitLen
            )
          : [];
        const commentsClean = candidateUnit.hasComments
          ? hasCommentsOption &&
            baselineFirst !== undefined &&
            dequal(
              currentUnitComments.map((c) => normalizeCommentForUnit(c, i)),
              baselineUnitComments.map((c) =>
                normalizeCommentForUnit(c, baselineFirst.index)
              )
            ) &&
            currentUnitComments.every((c) =>
              compiledCommentIdBySourceId.has(c.id)
            )
          : currentUnitComments.length === 0;

        const footnotesClean = candidateUnit.footnoteIds.every((fnId) =>
          compiledFootnoteIds.has(fnId)
        );

        const unitHasMultiBlockReviewBookmarks =
          unitLen > 1 &&
          candidateUnit.blockIds.some(
            (_id, k) =>
              (reviewStartsByMainIdx.get(i + k)?.length ?? 0) > 0 ||
              (reviewEndsByMainIdx.get(i + k)?.length ?? 0) > 0
          );

        if (
          hashesClean &&
          !disclosureBlocked &&
          commentsClean &&
          footnotesClean &&
          !unitHasMultiBlockReviewBookmarks
        ) {
          // Clean atomic unit: splice source XML directly.
          const clones = sourceContentChildren
            .slice(candidateUnit.xmlStart, candidateUnit.xmlEnd)
            .map((el) => xmlCloneElement(el));
          let commentRemapOk = true;

          for (const clone of clones) {
            stripReviewBookmarksFromElement(clone);
            if (
              candidateUnit.hasComments &&
              !remapCommentIdsInElement(clone, compiledCommentIdBySourceId)
            ) {
              commentRemapOk = false;
            }
          }

          if (commentRemapOk) {
            const reviewStarts = reviewStartsByMainIdx.get(i) ?? [];
            const reviewEnds = reviewEndsByMainIdx.get(i) ?? [];

            for (const name of reviewStarts) {
              patchedBodyElements.push(
                xmlCreateElement('w:bookmarkStart', WORD_MAIN_NAMESPACE, [
                  xmlAttr(
                    'w:id',
                    String(allocateReviewBookmarkId(name)),
                    WORD_MAIN_NAMESPACE
                  ),
                  xmlAttr('w:name', name, WORD_MAIN_NAMESPACE),
                ])
              );
            }
            patchedBodyElements.push(...clones);
            for (const name of reviewEnds) {
              patchedBodyElements.push(
                xmlCreateElement('w:bookmarkEnd', WORD_MAIN_NAMESPACE, [
                  xmlAttr(
                    'w:id',
                    String(allocateReviewBookmarkId(name)),
                    WORD_MAIN_NAMESPACE
                  ),
                ])
              );
            }
            lastMatchedXmlEnd = Math.max(
              lastMatchedXmlEnd,
              candidateUnit.xmlEnd
            );
            hadSurvivingBefore = true;
            i += unitLen;
            continue;
          }
        }

        // In-place <w:p> run patching for modified single-paragraph clause.
        if (
          candidateUnit.patchableParagraph &&
          unitLen === 1 &&
          !disclosureBlocked &&
          generatedForI?.length === 1 &&
          isWordElement(generatedForI[0], 'p') &&
          paragraphPropsEqual(baselineFirst?.node, rawNode)
        ) {
          const srcP = xmlCloneElement(
            sourceContentChildren[candidateUnit.xmlStart]
          );
          const genP = generatedForI[0];
          const srcPPr = wordChild(srcP, 'pPr');

          if (srcPPr && projection !== 'review') {
            sanitizeNonReviewElement(srcPPr, projection);
          }
          for (const child of [...srcP.children]) {
            if (child !== srcPPr) {
              srcP.children.splice(srcP.children.indexOf(child), 1);
            }
          }
          for (const child of genP.children) {
            if (child.kind === 'element' && isWordElement(child, 'pPr')) {
              continue;
            }
            if (child.kind === 'element') {
              xmlAppendChild(srcP, xmlCloneElement(child));
            }
          }
          patchedBodyElements.push(srcP);
          lastMatchedXmlEnd = Math.max(lastMatchedXmlEnd, candidateUnit.xmlEnd);
          hadSurvivingBefore = true;
          i += 1;
          continue;
        }

        // Dirty unit: emit generated XML for every block in this unit, preserving trailing sectPr.
        const emittedForUnit: XmlElement[] = [];

        for (let k = 0; k < unitLen; k += 1) {
          for (const genEl of generatedByMainIdx.get(i + k) ?? []) {
            emittedForUnit.push(xmlCloneElement(genEl));
          }
        }
        if (candidateUnit.trailingSectPrXml) {
          const sectPr = parseXmlTree(candidateUnit.trailingSectPrXml).root;

          if (projection !== 'review') {
            sanitizeNonReviewElement(sectPr, projection);
          }
          attachSectPrToElements(emittedForUnit, sectPr);
        }
        patchedBodyElements.push(...emittedForUnit);
        lastMatchedXmlEnd = Math.max(lastMatchedXmlEnd, candidateUnit.xmlEnd);
        hadSurvivingBefore = true;
        i += unitLen;
        continue;
      }
    }

    // Inserted or detached block (no matching source unit).
    for (const genEl of generatedForI ?? []) {
      patchedBodyElements.push(xmlCloneElement(genEl));
    }
    if ((generatedForI?.length ?? 0) > 0) {
      hadSurvivingBefore = true;
    }
    i += 1;
  }

  // Flush any trailing 0-block section-break carrier after the final surviving block.
  flushCarriersUpTo(sourceContentChildren.length, false);

  if (patchedBodyElements.length === 0) {
    patchedBodyElements.push(xmlCreateElement('w:p', WORD_MAIN_NAMESPACE));
  }

  // Final <w:sectPr>: preserve source final sectPr when available.
  const finalSectPr =
    hasFinalSourceSectPr && lastSourceChild
      ? xmlCloneElement(lastSourceChild)
      : xmlCloneElement(generatedFinalSectPr);

  if (projection !== 'review') {
    sanitizeNonReviewElement(finalSectPr, projection);
  }
  patchedBodyElements.push(finalSectPr);

  // Replace <w:body> children cleanly.
  sourceBody.children.length = 0;
  for (const el of patchedBodyElements) {
    xmlAppendChild(sourceBody, el);
  }

  // Apply explicit layout overrides (pageSize / margins / orientation) onto preserved sections.
  if (hasPageSizeOrOrientationOption || hasMarginsOption) {
    for (const sectPr of wordElements(sourceDoc, 'sectPr')) {
      patchSectionLayoutOverrides(sectPr, generatedFinalSectPr, {
        margins: hasMarginsOption,
        pageSizeOrOrientation: hasPageSizeOrOrientationOption,
      });
    }
  }

  const hiddenStyles = collectHiddenStyleInfo(sourcePackage);
  // Start assembling the final entries map.
  const sourceContentTypes = readContentTypes(sourceCtBytes);
  const generatedContentTypes = readContentTypes(generatedCtBytes);
  const finalEntries = new Map<string, Uint8Array>();
  const copiedParts = new Set<string>();
  const copiedContentTypes = new Map<string, string>();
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

      let mergedBytes = srcBytes;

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
  const usedRootRelIds = new Set(
    xmlElements(rootRelsDoc)
      .filter((el) => el.local === 'Relationship')
      .map((el) => xmlGetAttribute(el, 'Id'))
      .filter((id): id is string => Boolean(id))
  );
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
      const sanitized = sanitizeCustomPropertiesWithBookmarks(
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

  // Compute and attach customXml/item1.xml fingerprints LAST over the exact final merged package!
  const finalReview = buildFinalReviewPartEntries(
    finalEntries,
    'word/document.xml',
    compiled.reviewBindings,
    compiled.reviewRecords
  );

  if (finalReview) {
    finalEntries.set('customXml/item1.xml', encodeXml(finalReview.itemXml));
    finalEntries.set(
      'customXml/itemProps1.xml',
      encodeXml(finalReview.itemPropsXml)
    );
    finalEntries.set(
      'customXml/_rels/item1.xml.rels',
      encodeXml(finalReview.itemRelsXml)
    );
    copiedContentTypes.set(
      'customXml/itemProps1.xml',
      'application/vnd.openxmlformats-officedocument.customXmlProperties+xml'
    );
    appendRelationshipElement(finalDocRelsDoc.root, {
      id: nextRelationshipId(usedDocRelIds, 'rIdReview'),
      target: '../customXml/item1.xml',
      type: CUSTOM_XML_RELATIONSHIP,
    });
    finalEntries.set(
      'word/_rels/document.xml.rels',
      encodeXml(serializeXmlTree(finalDocRelsDoc, true))
    );
  }

  // Build pruned [Content_Types].xml covering every part in finalEntries and zero orphaned overrides.
  const finalCtDoc: XmlDocument = {
    root: xmlCreateElement('Types', generatedContentTypes.document.root.uri, [
      xmlAttr(
        'xmlns',
        generatedContentTypes.document.root.uri,
        XMLNS_NAMESPACE
      ),
    ]),
  };
  const defaults = new Map<string, string>(generatedContentTypes.defaults);

  for (const part of finalEntries.keys()) {
    const dot = part.lastIndexOf('.');

    if (dot === -1) continue;
    const ext = part.slice(dot + 1).toLowerCase();

    if (!defaults.has(ext)) {
      const srcDef = sourceContentTypes.defaults.get(ext);

      if (srcDef && !activeClaim(srcDef)) defaults.set(ext, srcDef);
    }
  }
  for (const [ext, ct] of defaults) {
    xmlAppendChild(
      finalCtDoc.root,
      xmlCreateElement('Default', finalCtDoc.root.uri, [
        xmlAttr('Extension', ext),
        xmlAttr('ContentType', ct),
      ])
    );
  }
  for (const part of finalEntries.keys()) {
    if (part === '[Content_Types].xml') continue;
    const overrideCt =
      copiedContentTypes.get(part) ??
      generatedContentTypes.overrides.get(part.toLowerCase()) ??
      sourceContentTypes.overrides.get(part.toLowerCase());
    const dot = part.lastIndexOf('.');
    const ext = dot !== -1 ? part.slice(dot + 1).toLowerCase() : '';
    const defaultCt = ext ? defaults.get(ext) : undefined;

    if (overrideCt && overrideCt !== defaultCt) {
      xmlAppendChild(
        finalCtDoc.root,
        xmlCreateElement('Override', finalCtDoc.root.uri, [
          xmlAttr('PartName', `/${part}`),
          xmlAttr('ContentType', overrideCt),
        ])
      );
    }
  }
  finalEntries.set(
    '[Content_Types].xml',
    encodeXml(serializeXmlTree(finalCtDoc, true))
  );

  // Report diagnostics for any omitted source parts (consistent with sourcePreservation diagnostics).
  const finalPartKeys = new Set(
    [...finalEntries.keys()].map((part) => part.toLowerCase())
  );
  const regeneratedMainParts = new Set<string>();
  const queueRegen: string[] = [];

  for (const rel of sourceMainRels) {
    if (rel.targetPart && REGENERATED_REL_TYPES.has(relTypeLocal(rel.type))) {
      queueRegen.push(rel.targetPart);
    }
  }
  while (queueRegen.length > 0) {
    const part = queueRegen.shift();

    if (!part || regeneratedMainParts.has(part)) continue;
    regeneratedMainParts.add(part);
    const subRels = relationshipPartFor(part);

    if (sourcePackage.entries.has(subRels)) {
      regeneratedMainParts.add(subRels);
      for (const childRel of readRelationships(sourcePackage.entries, part)) {
        if (!childRel.external && childRel.targetPart) {
          queueRegen.push(childRel.targetPart);
        }
      }
    }
  }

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
