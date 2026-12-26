import {
  resolveRunHiddenFlags,
  REVIEW_BOOKMARK_PREFIX,
  type DocxHiddenFlags,
  type DocxHiddenStyleInfo,
} from '../../internal/sourceEnvelope';
import {
  isRelationshipNamespace,
  isToggleDisabled,
  isWordElement,
  WORD_MAIN_NAMESPACE,
  wordAttr,
  wordChild,
  xmlAttr,
  xmlChildElements,
  xmlElements,
  xmlInsertBefore,
  xmlRemoveNode,
  xmlSetAttribute,
  type XmlElement,
} from '../../internal/xmlTree';

export const STORY_XML_CONTENT_TYPE_PATTERN =
  /wordprocessingml\.(?:header|footer|endnotes|footnotes|comments)\+xml$/i;

const COMMENT_ANCHOR_LOCALS = new Set([
  'commentRangeStart',
  'commentRangeEnd',
  'commentReference',
]);
const MOVE_RANGE_LOCALS = new Set([
  'moveFromRangeStart',
  'moveFromRangeEnd',
  'moveToRangeStart',
  'moveToRangeEnd',
]);

const EMPTY_HIDDEN_STYLE_INFO: DocxHiddenStyleInfo = Object.freeze({
  charOverridesById: new Map(),
  defaultCharacterOverrides: Object.freeze({}),
  defaultParagraphHidden: Object.freeze({ vanish: false, webHidden: false }),
  docDefaultHidden: Object.freeze({ vanish: false, webHidden: false }),
  styleHiddenById: new Map(),
});

const collectWordAttrSet = (
  root: XmlElement,
  locals: ReadonlySet<string>,
  attr: string,
  filter?: (value: string, el: XmlElement) => boolean
): Set<string> => {
  const values = new Set<string>();

  for (const el of xmlElements(root)) {
    if (!locals.has(el.local) || !isWordElement(el, el.local)) continue;
    const value = wordAttr(el, attr);

    if (value && (!filter || filter(value, el))) values.add(value);
  }

  return values;
};

const forEachMatchingWordElement = (
  root: XmlElement,
  locals: ReadonlySet<string>,
  visit: (el: XmlElement) => boolean | void
): boolean => {
  for (const el of xmlElements(root)) {
    if (
      locals.has(el.local) &&
      isWordElement(el, el.local) &&
      visit(el) === false
    ) {
      return false;
    }
  }

  return true;
};

const BOOKMARK_START_LOCAL = new Set(['bookmarkStart']);
const BOOKMARK_LOCALS = new Set(['bookmarkStart', 'bookmarkEnd']);
const ENDNOTE_REF_LOCAL = new Set(['endnoteReference']);

export const stripReviewBookmarksFromElement = (root: XmlElement): void => {
  const reviewIds = collectWordAttrSet(
    root,
    BOOKMARK_START_LOCAL,
    'id',
    (_id, el) => (wordAttr(el, 'name') ?? '').startsWith(REVIEW_BOOKMARK_PREFIX)
  );

  if (reviewIds.size === 0) return;

  const toRemove: XmlElement[] = [];

  forEachMatchingWordElement(root, BOOKMARK_LOCALS, (el) => {
    if (reviewIds.has(wordAttr(el, 'id') ?? '')) toRemove.push(el);
  });
  for (const el of toRemove) xmlRemoveNode(el);
};

export const remapCommentIdsInElement = (
  root: XmlElement,
  idMap: ReadonlyMap<string, number>
): boolean =>
  forEachMatchingWordElement(root, COMMENT_ANCHOR_LOCALS, (el) => {
    const rawId = wordAttr(el, 'id');
    const mapped = rawId ? idMap.get(rawId) : undefined;

    if (mapped === undefined) return false;
    xmlSetAttribute(
      el,
      xmlAttr(
        `${el.prefix || 'w'}:id`,
        String(mapped),
        el.uri || WORD_MAIN_NAMESPACE
      )
    );

    return true;
  });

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
        COMMENT_ANCHOR_LOCALS.has(child.local) &&
        isWordElement(child, child.local)
      ) {
        xmlRemoveNode(child);
        changed = true;
        continue;
      }
      if (isWordElement(child, 'r')) {
        const nonPr = xmlChildElements(child).filter(
          (grandChild) => !isWordElement(grandChild, 'rPr')
        );

        if (
          nonPr.length > 0 &&
          nonPr.every((grandChild) =>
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
        const { local } = child;

        if (local.endsWith('Change') || MOVE_RANGE_LOCALS.has(local)) {
          xmlRemoveNode(child);
          continue;
        }
        if (local === 'p') {
          // ECMA-376 §17.3.1.29: w:pPr/w:rPr formats only the paragraph mark, not runs.
          const pStyleId = wordAttr(
            wordChild(wordChild(child, 'pPr'), 'pStyle'),
            'val'
          );
          const paraFlags = pStyleId
            ? (hiddenStyles.styleHiddenById.get(pStyleId) ??
              hiddenStyles.defaultParagraphHidden)
            : hiddenStyles.defaultParagraphHidden;

          walk(child, paraFlags);
          continue;
        }
        if (local === 'r') {
          const effective = resolveRunHiddenFlags(
            inheritedFlags,
            wordChild(child, 'rPr'),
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
          (local === 'vanish' || local === 'webHidden') &&
          !isToggleDisabled(wordAttr(child, 'val'))
        ) {
          xmlRemoveNode(child);
          continue;
        }
        if (local === 'del' || local === 'moveFrom') {
          if (projection === 'proposed') {
            xmlRemoveNode(child);
          } else {
            walk(child, inheritedFlags);
            for (const desc of xmlElements(child)) {
              if (isWordElement(desc, 'delText')) renameWordElement(desc, 't');
              else if (isWordElement(desc, 'delInstrText')) {
                renameWordElement(desc, 'instrText');
              }
            }
            unwrapElementIntoParent(child);
          }
          continue;
        }
        if (local === 'ins' || local === 'moveTo') {
          if (projection === 'accepted') {
            xmlRemoveNode(child);
          } else {
            walk(child, inheritedFlags);
            unwrapElementIntoParent(child);
          }
          continue;
        }
        if (local === 'delText' || local === 'delInstrText') {
          if (projection === 'proposed') xmlRemoveNode(child);
          else {
            renameWordElement(child, local === 'delText' ? 't' : 'instrText');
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
      if (isRelationshipNamespace(attr.uri) && attr.value) ids.add(attr.value);
    }
  }

  return ids;
};

export const collectBookmarkNamesFromElement = (
  root: XmlElement
): Set<string> =>
  collectWordAttrSet(
    root,
    BOOKMARK_START_LOCAL,
    'name',
    (name) => !name.startsWith(REVIEW_BOOKMARK_PREFIX)
  );

export const collectEndnoteIdsFromElement = (root: XmlElement): Set<string> =>
  collectWordAttrSet(root, ENDNOTE_REF_LOCAL, 'id');
