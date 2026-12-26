import { decodeXml } from '../../internal/packageParts';
import {
  resolveRunHiddenFlags,
  type DocxHiddenFlags,
  type DocxHiddenStyleInfo,
} from '../../internal/sourceEnvelope';
import {
  isRelationshipNamespace,
  isToggleDisabled,
  isWordElement,
  parseXmlTree,
  serializeXmlTree,
  WORD_MAIN_NAMESPACE,
  wordAttr,
  wordChild,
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
  type XmlElement,
} from '../../internal/xmlTree';
import {
  encodeXml,
  OFFICE_RELATIONSHIPS_NAMESPACE,
  unionRootNamespaces,
} from './opcPackageAssembly';

const REVIEW_BOOKMARK_PREFIX = '_ReviewBlock';

export const STORY_XML_CONTENT_TYPE_PATTERN =
  /wordprocessingml\.(?:header|footer|endnotes|footnotes|comments)\+xml$/i;

const EMPTY_HIDDEN_STYLE_INFO: DocxHiddenStyleInfo = Object.freeze({
  charOverridesById: new Map(),
  defaultCharacterOverrides: Object.freeze({}),
  defaultParagraphHidden: Object.freeze({ vanish: false, webHidden: false }),
  docDefaultHidden: Object.freeze({ vanish: false, webHidden: false }),
  styleHiddenById: new Map(),
});

export const stripReviewBookmarksFromElement = (root: XmlElement): void => {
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

export const remapCommentIdsInElement = (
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

export const collectRelIdsFromElement = (root: XmlElement): Set<string> => {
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

export const collectBookmarkNamesFromElement = (
  root: XmlElement
): Set<string> => {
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

export const collectEndnoteIdsFromElement = (root: XmlElement): Set<string> => {
  const ids = new Set<string>();

  for (const el of xmlElements(root)) {
    if (isWordElement(el, 'endnoteReference')) {
      const id = wordAttr(el, 'id');

      if (id) ids.add(id);
    }
  }

  return ids;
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

export const mergeStylesXml = (
  sourceBytes: Uint8Array,
  generatedBytes: Uint8Array,
  stripHidden: boolean
): Uint8Array | null => {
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
  let appended = false;

  for (const child of xmlChildElements(generatedDoc.root)) {
    if (!isWordElement(child, 'style')) continue;
    const styleId = wordAttr(child, 'styleId');

    if (!styleId || existingIds.has(styleId)) continue;
    existingIds.add(styleId);
    xmlAppendChild(sourceDoc.root, xmlCloneElement(child));
    appended = true;
    changed = true;
  }
  if (appended && !unionRootNamespaces(sourceDoc.root, generatedDoc.root)) {
    return null;
  }

  return changed ? encodeXml(serializeXmlTree(sourceDoc, true)) : sourceBytes;
};

export const mergeNumberingXml = (
  sourceBytes: Uint8Array,
  generatedBytes: Uint8Array
): Uint8Array | null => {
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
  if (added && !unionRootNamespaces(sourceDoc.root, generatedDoc.root)) {
    return null;
  }

  return added ? encodeXml(serializeXmlTree(sourceDoc, true)) : sourceBytes;
};

export const mergeFontTableXml = (
  sourceBytes: Uint8Array,
  generatedBytes: Uint8Array
): Uint8Array | null => {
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
  if (added && !unionRootNamespaces(sourceDoc.root, generatedDoc.root)) {
    return null;
  }

  return added ? encodeXml(serializeXmlTree(sourceDoc, true)) : sourceBytes;
};

export const attachSectPrToElements = (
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

export const patchSectionLayoutOverrides = (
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

export const applyGeneratedFooterToSection = (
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
