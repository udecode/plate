import { ElementApi, type Descendant } from '../../core';
import type { BoundedDocxPackage } from './docxPackage';
import { decodeXml, readRelationships } from './packageParts';
import type { EditorDocumentValue } from './plateAdapter.internal';
import {
  isToggleDisabled,
  isWordElement,
  parseXmlTree,
  serializeXmlTree,
  wordAttr,
  wordChild,
  xmlChildElements,
  xmlElements,
  type XmlElement,
} from './xmlTree';

const STRICT_WORD_NAMESPACE =
  'http://purl.oclc.org/ooxml/wordprocessingml/main';
const OFFICE_RELATIONSHIPS_NS =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const STRICT_RELATIONSHIPS_NS =
  'http://purl.oclc.org/ooxml/officeDocument/relationships';
const REVIEW_BOOKMARK_PREFIX = '_ReviewBlock';

/** Raw mapping from direct `<w:body>` XML child indices to top-level block indices. */
export type DocxRawBodySpan = Readonly<{
  blockEnd: number;
  blockStart: number;
  xmlEnd: number;
  xmlStart: number;
}>;

/** Immutable provenance metadata for one atomic `<w:body>` XML child group. */
export type DocxSourceBodyUnit = Readonly<{
  blockHashes: readonly string[];
  blockIds: readonly string[];
  bookmarkIds: readonly string[];
  bookmarkNames: readonly string[];
  endnoteIds: readonly string[];
  footnoteIds: readonly string[];
  hasComments: boolean;
  hasHiddenText: boolean;
  hasOpaqueContent: boolean;
  hasRevisions: boolean;
  patchableParagraph: boolean;
  relIds: readonly string[];
  trailingSectPrXml: string | null;
  xmlEnd: number;
  xmlStart: number;
}>;

/** Maximum numeric IDs observed across retained source package parts. */
type DocxSourceMaxIds = Readonly<{
  abstractNumId: number;
  bookmarkId: number;
  commentId: number;
  docPrId: number;
  footnoteId: number;
  numId: number;
  revisionId: number;
}>;

/** Private OOXML structural envelope captured on `importDocx(..., { retainSource: true })`. */
export type DocxSourceEnvelope = Readonly<{
  bodyUnits: readonly DocxSourceBodyUnit[];
  finalSectPrXml: string | null;
  isStrict: boolean;
  maxIds: DocxSourceMaxIds;
  revisionAuthorNames: Readonly<Record<string, string>>;
  revisionAuthors: readonly string[];
  sectionCount: number;
}>;

export const collectStoredAuthorIds = (
  stored: EditorDocumentValue
): ReadonlySet<string> => {
  const authors = new Set<string>();
  const visit = (nodes: readonly Descendant[]) => {
    for (const node of nodes) {
      const record = node as Record<string, unknown>;

      if (Array.isArray(record.authored)) {
        for (const member of record.authored) {
          if (
            member &&
            typeof member === 'object' &&
            typeof (member as Record<string, unknown>).author === 'string'
          ) {
            authors.add((member as Record<string, unknown>).author as string);
          }
        }
      }
      if (ElementApi.isElement(node)) {
        visit(node.children);
      }
    }
  };

  visit(stored.children);
  for (const nodes of Object.values(stored.roots ?? {})) {
    visit(nodes);
  }

  return authors;
};

const canonicalJson = (value: unknown): string => {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort();

    return `{${keys
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
      .join(',')}}`;
  }

  return `${typeof value}:${JSON.stringify(value)}`;
};

/** Deterministic FNV-1a-64 hash over a canonicalized Plate node value. */
export const hashDocxBlock = (value: unknown): string => {
  const text = canonicalJson(value);
  let hi = 0xcb_f2_9c_e4;
  let lo = 0x84_22_23_25;

  for (let i = 0; i < text.length; i += 1) {
    lo = (lo ^ text.charCodeAt(i)) >>> 0;
    const loProd = lo * 0x01_b3;
    const carry = Math.floor(loProd / 0x1_00_00_00_00);

    hi = (Math.imul(hi, 0x01_b3) + Math.imul(lo, 0x01_00) + carry) >>> 0;
    lo = loProd >>> 0;
  }

  return `${hi.toString(16).padStart(8, '0')}${lo.toString(16).padStart(8, '0')}`;
};

const isToggleEnabled = (value: string | undefined): boolean =>
  !isToggleDisabled(value);

export type DocxHiddenFlags = Readonly<{
  vanish: boolean;
  webHidden: boolean;
}>;

type PartialHiddenFlags = Readonly<{
  vanish?: boolean;
  webHidden?: boolean;
}>;

const rPrHiddenFlags = (rPr: XmlElement | undefined): PartialHiddenFlags => {
  if (!rPr) return {};
  const vanishEl = wordChild(rPr, 'vanish');
  const webHiddenEl = wordChild(rPr, 'webHidden');

  return {
    ...(vanishEl !== undefined
      ? { vanish: isToggleEnabled(wordAttr(vanishEl, 'val')) }
      : {}),
    ...(webHiddenEl !== undefined
      ? { webHidden: isToggleEnabled(wordAttr(webHiddenEl, 'val')) }
      : {}),
  };
};

const mergeHiddenFlags = (
  base: DocxHiddenFlags,
  override: PartialHiddenFlags
): DocxHiddenFlags => ({
  vanish: override.vanish ?? base.vanish,
  webHidden: override.webHidden ?? base.webHidden,
});

export type DocxHiddenStyleInfo = Readonly<{
  charOverridesById: ReadonlyMap<string, PartialHiddenFlags>;
  defaultCharacterOverrides: PartialHiddenFlags;
  defaultParagraphHidden: DocxHiddenFlags;
  docDefaultHidden: DocxHiddenFlags;
  styleHiddenById: ReadonlyMap<string, DocxHiddenFlags>;
}>;

const EMPTY_PARTIAL_HIDDEN_FLAGS: PartialHiddenFlags = Object.freeze({});

const NO_HIDDEN_FLAGS: DocxHiddenFlags = Object.freeze({
  vanish: false,
  webHidden: false,
});

const STYLES_REL_SUFFIX = '/styles';

/** Resolve `docDefaults`, default paragraph/character styles, and `styles.xml` `basedOn` chains independently for `w:vanish` and `w:webHidden`. */
export const collectHiddenStyleInfo = (
  pkg: BoundedDocxPackage
): DocxHiddenStyleInfo => {
  let stylesPart: string | undefined;

  try {
    for (const rel of readRelationships(pkg.entries, pkg.mainDocumentPart)) {
      if (
        !rel.external &&
        rel.targetPart &&
        rel.type.toLowerCase().endsWith(STYLES_REL_SUFFIX)
      ) {
        stylesPart = rel.targetPart;
        break;
      }
    }
  } catch {
    // Ignore malformed rels.
  }

  const stylesBytes =
    (stylesPart ? pkg.entries.get(stylesPart) : undefined) ??
    pkg.entries.get('word/styles.xml');

  if (!stylesBytes) {
    return {
      charOverridesById: new Map(),
      defaultCharacterOverrides: EMPTY_PARTIAL_HIDDEN_FLAGS,
      defaultParagraphHidden: NO_HIDDEN_FLAGS,
      docDefaultHidden: NO_HIDDEN_FLAGS,
      styleHiddenById: new Map(),
    };
  }

  let doc: ReturnType<typeof parseXmlTree>;

  try {
    doc = parseXmlTree(decodeXml(stylesBytes));
  } catch {
    return {
      charOverridesById: new Map(),
      defaultCharacterOverrides: EMPTY_PARTIAL_HIDDEN_FLAGS,
      defaultParagraphHidden: NO_HIDDEN_FLAGS,
      docDefaultHidden: NO_HIDDEN_FLAGS,
      styleHiddenById: new Map(),
    };
  }

  const docDefaults = wordChild(doc.root, 'docDefaults');
  const rPrDefault = wordChild(docDefaults, 'rPrDefault');
  const docDefaultHidden = mergeHiddenFlags(
    NO_HIDDEN_FLAGS,
    rPrHiddenFlags(wordChild(rPrDefault, 'rPr'))
  );

  const styleById = new Map<
    string,
    Readonly<{ basedOn?: string; ownFlags: PartialHiddenFlags }>
  >();
  let defaultParagraphStyleId: string | undefined;
  let defaultCharacterStyleId: string | undefined;

  for (const child of xmlChildElements(doc.root)) {
    if (!isWordElement(child, 'style')) continue;
    const id = wordAttr(child, 'styleId');

    if (!id) continue;
    const basedOn = wordAttr(wordChild(child, 'basedOn'), 'val');
    const ownFlags = rPrHiddenFlags(wordChild(child, 'rPr'));

    styleById.set(id, { basedOn, ownFlags });

    const defaultAttr = wordAttr(child, 'default');
    const isDefault = defaultAttr !== undefined && isToggleEnabled(defaultAttr);

    if (isDefault) {
      const styleType = wordAttr(child, 'type')?.toLowerCase();

      if (styleType === 'paragraph' && !defaultParagraphStyleId) {
        defaultParagraphStyleId = id;
      } else if (styleType === 'character' && !defaultCharacterStyleId) {
        defaultCharacterStyleId = id;
      }
    }
  }

  const resolvedOverrides = new Map<string, PartialHiddenFlags>();
  const resolveStyleOverrides = (
    id: string,
    visiting: Set<string>
  ): PartialHiddenFlags => {
    const cached = resolvedOverrides.get(id);

    if (cached) return cached;
    if (visiting.has(id)) return EMPTY_PARTIAL_HIDDEN_FLAGS;
    visiting.add(id);

    const entry = styleById.get(id);
    const base = entry?.basedOn
      ? resolveStyleOverrides(entry.basedOn, visiting)
      : EMPTY_PARTIAL_HIDDEN_FLAGS;
    const merged: PartialHiddenFlags = entry
      ? {
          ...(entry.ownFlags.vanish !== undefined
            ? { vanish: entry.ownFlags.vanish }
            : base.vanish !== undefined
              ? { vanish: base.vanish }
              : {}),
          ...(entry.ownFlags.webHidden !== undefined
            ? { webHidden: entry.ownFlags.webHidden }
            : base.webHidden !== undefined
              ? { webHidden: base.webHidden }
              : {}),
        }
      : base;

    visiting.delete(id);
    resolvedOverrides.set(id, merged);

    return merged;
  };

  const resolved = new Map<string, DocxHiddenFlags>();

  for (const id of styleById.keys()) {
    const overrides = resolveStyleOverrides(id, new Set());

    resolved.set(id, mergeHiddenFlags(docDefaultHidden, overrides));
  }

  const defaultParagraphHidden = defaultParagraphStyleId
    ? (resolved.get(defaultParagraphStyleId) ?? docDefaultHidden)
    : docDefaultHidden;
  const defaultCharacterOverrides = defaultCharacterStyleId
    ? (resolvedOverrides.get(defaultCharacterStyleId) ??
      EMPTY_PARTIAL_HIDDEN_FLAGS)
    : EMPTY_PARTIAL_HIDDEN_FLAGS;

  return {
    charOverridesById: resolvedOverrides,
    defaultCharacterOverrides,
    defaultParagraphHidden,
    docDefaultHidden,
    styleHiddenById: resolved,
  };
};

/** Resolve effective `{ vanish, webHidden }` for a run given its enclosing paragraph style and run properties. */
export const resolveRunHiddenFlags = (
  paraStyleFlags: DocxHiddenFlags,
  rPr: XmlElement | undefined,
  hiddenStyles: DocxHiddenStyleInfo
): DocxHiddenFlags => {
  const rStyleId = wordAttr(wordChild(rPr, 'rStyle'), 'val');
  const charOverrides = rStyleId
    ? (hiddenStyles.charOverridesById.get(rStyleId) ??
      hiddenStyles.defaultCharacterOverrides)
    : hiddenStyles.defaultCharacterOverrides;
  const afterCharStyle = mergeHiddenFlags(paraStyleFlags, charOverrides);

  return mergeHiddenFlags(afterCharStyle, rPrHiddenFlags(rPr));
};

/** Return true if any run or element inside `root` uses direct or style-inherited `w:vanish`/`w:webHidden`. */
export const elementHasHiddenText = (
  root: XmlElement,
  hiddenStyles: DocxHiddenStyleInfo
): boolean => {
  const walk = (el: XmlElement, inheritedFlags: DocxHiddenFlags): boolean => {
    if (isWordElement(el, 'p')) {
      // ECMA-376 §17.3.1.29: w:pPr/w:rPr formats only the paragraph mark glyph, not runs.
      const pPr = wordChild(el, 'pPr');
      const pStyleId = wordAttr(wordChild(pPr, 'pStyle'), 'val');
      const paraFlags = pStyleId
        ? (hiddenStyles.styleHiddenById.get(pStyleId) ??
          hiddenStyles.defaultParagraphHidden)
        : hiddenStyles.defaultParagraphHidden;

      for (const child of xmlChildElements(el)) {
        if (walk(child, paraFlags)) return true;
      }

      return false;
    }

    if (isWordElement(el, 'r')) {
      const rPr = wordChild(el, 'rPr');
      const effective = resolveRunHiddenFlags(
        inheritedFlags,
        rPr,
        hiddenStyles
      );

      if (effective.vanish || effective.webHidden) {
        for (const desc of xmlElements(el)) {
          if (
            isWordElement(desc, 't') ||
            isWordElement(desc, 'delText') ||
            isWordElement(desc, 'tab') ||
            isWordElement(desc, 'br') ||
            isWordElement(desc, 'cr') ||
            isWordElement(desc, 'sym') ||
            isWordElement(desc, 'drawing') ||
            isWordElement(desc, 'pict')
          ) {
            return true;
          }
        }
      }

      // Still descend into children (e.g. drawing/pict text boxes with nested w:p).
      for (const child of xmlChildElements(el)) {
        if (child === rPr) continue;
        if (walk(child, inheritedFlags)) return true;
      }

      return false;
    }

    if (
      (isWordElement(el, 'vanish') || isWordElement(el, 'webHidden')) &&
      !isToggleDisabled(wordAttr(el, 'val'))
    ) {
      return true;
    }

    for (const child of xmlChildElements(el)) {
      if (walk(child, inheritedFlags)) return true;
    }

    return false;
  };

  return walk(root, hiddenStyles.defaultParagraphHidden);
};

const parseNonNegativeInt = (value: string | undefined): number | null => {
  if (!value || !/^\d+$/u.test(value)) return null;
  const parsed = Number.parseInt(value, 10);

  return Number.isSafeInteger(parsed) ? parsed : null;
};

/**
 * Coalesce adjacent raw body spans whenever a paired OOXML range (bookmark,
 * comment range, move range, permission range, or complex field) stays open
 * across the boundary between two spans.
 */
export const coalescePairedBodySpans = (
  bodyChildren: readonly XmlElement[],
  spans: readonly DocxRawBodySpan[]
): readonly DocxRawBodySpan[] => {
  if (spans.length <= 1) return spans;

  const openBookmarks = new Set<string>();
  const openComments = new Set<string>();
  const openMoveFrom = new Set<string>();
  const openMoveTo = new Set<string>();
  const openPerms = new Set<string>();
  let fieldDepth = 0;

  const openAfterChild = new Array<boolean>(bodyChildren.length).fill(false);

  for (let childIdx = 0; childIdx < bodyChildren.length; childIdx += 1) {
    const child = bodyChildren[childIdx];

    for (const el of xmlElements(child)) {
      if (isWordElement(el, 'bookmarkStart')) {
        const id = wordAttr(el, 'id');
        const name = wordAttr(el, 'name') ?? '';

        if (id && !name.startsWith(REVIEW_BOOKMARK_PREFIX)) {
          openBookmarks.add(id);
        }
      } else if (isWordElement(el, 'bookmarkEnd')) {
        const id = wordAttr(el, 'id');

        if (id) openBookmarks.delete(id);
      } else if (isWordElement(el, 'commentRangeStart')) {
        const id = wordAttr(el, 'id');

        if (id) openComments.add(id);
      } else if (isWordElement(el, 'commentRangeEnd')) {
        const id = wordAttr(el, 'id');

        if (id) openComments.delete(id);
      } else if (isWordElement(el, 'moveFromRangeStart')) {
        const id = wordAttr(el, 'id');

        if (id) openMoveFrom.add(id);
      } else if (isWordElement(el, 'moveFromRangeEnd')) {
        const id = wordAttr(el, 'id');

        if (id) openMoveFrom.delete(id);
      } else if (isWordElement(el, 'moveToRangeStart')) {
        const id = wordAttr(el, 'id');

        if (id) openMoveTo.add(id);
      } else if (isWordElement(el, 'moveToRangeEnd')) {
        const id = wordAttr(el, 'id');

        if (id) openMoveTo.delete(id);
      } else if (isWordElement(el, 'permStart')) {
        const id = wordAttr(el, 'id');

        if (id) openPerms.add(id);
      } else if (isWordElement(el, 'permEnd')) {
        const id = wordAttr(el, 'id');

        if (id) openPerms.delete(id);
      } else if (isWordElement(el, 'fldChar')) {
        const type = wordAttr(el, 'fldCharType');

        if (type === 'begin') fieldDepth += 1;
        else if (type === 'end' && fieldDepth > 0) fieldDepth -= 1;
      }
    }

    openAfterChild[childIdx] =
      openBookmarks.size > 0 ||
      openComments.size > 0 ||
      openMoveFrom.size > 0 ||
      openMoveTo.size > 0 ||
      openPerms.size > 0 ||
      fieldDepth > 0;
  }

  const merged: DocxRawBodySpan[] = [];

  for (const span of spans) {
    const prev = merged.at(-1);

    if (
      prev &&
      prev.xmlEnd > 0 &&
      prev.xmlEnd <= bodyChildren.length &&
      openAfterChild[prev.xmlEnd - 1]
    ) {
      merged[merged.length - 1] = Object.freeze({
        blockEnd: Math.max(prev.blockEnd, span.blockEnd),
        blockStart: Math.min(prev.blockStart, span.blockStart),
        xmlEnd: Math.max(prev.xmlEnd, span.xmlEnd),
        xmlStart: Math.min(prev.xmlStart, span.xmlStart),
      });
    } else {
      merged.push(span);
    }
  }

  return Object.freeze(merged);
};

const OPAQUE_WORD_ELEMENTS = new Set([
  'customXml',
  'drawing',
  'endnoteReference',
  'fldChar',
  'fldSimple',
  'object',
  'pict',
  'sdt',
  'smartTag',
  'sym',
  'txbxContent',
]);

const REVISION_WORD_ELEMENTS = new Set([
  'del',
  'delInstrText',
  'delText',
  'ins',
  'moveFrom',
  'moveFromRangeEnd',
  'moveFromRangeStart',
  'moveTo',
  'moveToRangeEnd',
  'moveToRangeStart',
]);

const COMMENT_WORD_ELEMENTS = new Set([
  'commentRangeEnd',
  'commentRangeStart',
  'commentReference',
]);

const inspectXmlSlice = (
  elements: readonly XmlElement[],
  hiddenStyles: DocxHiddenStyleInfo
): Readonly<{
  bookmarkIds: readonly string[];
  bookmarkNames: readonly string[];
  endnoteIds: readonly string[];
  footnoteIds: readonly string[];
  hasComments: boolean;
  hasHiddenText: boolean;
  hasOpaqueContent: boolean;
  hasRevisions: boolean;
  relIds: readonly string[];
  trailingSectPrXml: string | null;
}> => {
  const bookmarkIds = new Set<string>();
  const bookmarkNames = new Set<string>();
  const endnoteIds = new Set<string>();
  const footnoteIds = new Set<string>();
  const relIds = new Set<string>();
  let hasComments = false;
  let hasHiddenText = false;
  let hasOpaqueContent = false;
  let hasRevisions = false;
  let trailingSectPrXml: string | null = null;

  for (const root of elements) {
    if (elementHasHiddenText(root, hiddenStyles)) {
      hasHiddenText = true;
    }
    if (isWordElement(root, 'p')) {
      const pPr = wordChild(root, 'pPr');
      const sectPr = wordChild(pPr, 'sectPr');

      if (sectPr) {
        trailingSectPrXml = serializeXmlTree({ root: sectPr }, false);
      }
    }

    for (const el of xmlElements(root)) {
      for (const attr of el.attributes) {
        if (
          (attr.uri === OFFICE_RELATIONSHIPS_NS ||
            attr.uri === STRICT_RELATIONSHIPS_NS) &&
          attr.value
        ) {
          relIds.add(attr.value);
        }
      }

      if (el.local === 'AlternateContent') {
        hasOpaqueContent = true;
      }

      if (!isWordElement(el, el.local)) continue;

      if (REVISION_WORD_ELEMENTS.has(el.local) || el.local.endsWith('Change')) {
        hasRevisions = true;
      }
      if (COMMENT_WORD_ELEMENTS.has(el.local)) {
        hasComments = true;
      }
      if (OPAQUE_WORD_ELEMENTS.has(el.local)) {
        hasOpaqueContent = true;
      }
      if (
        (el.local === 'vanish' || el.local === 'webHidden') &&
        !isToggleDisabled(wordAttr(el, 'val'))
      ) {
        hasHiddenText = true;
      }
      if (el.local === 'bookmarkStart') {
        const id = wordAttr(el, 'id');
        const name = wordAttr(el, 'name') ?? '';

        if (id && !name.startsWith(REVIEW_BOOKMARK_PREFIX)) {
          bookmarkIds.add(id);
          if (name) bookmarkNames.add(name);
        }
      } else if (el.local === 'endnoteReference') {
        const id = wordAttr(el, 'id');

        if (id) endnoteIds.add(id);
      } else if (el.local === 'footnoteReference') {
        const id = wordAttr(el, 'id');

        if (id) footnoteIds.add(id);
      }
    }
  }

  return Object.freeze({
    bookmarkIds: Object.freeze([...bookmarkIds]),
    bookmarkNames: Object.freeze([...bookmarkNames]),
    endnoteIds: Object.freeze([...endnoteIds]),
    footnoteIds: Object.freeze([...footnoteIds]),
    hasComments,
    hasHiddenText,
    hasOpaqueContent,
    hasRevisions,
    relIds: Object.freeze([...relIds]),
    trailingSectPrXml,
  });
};

const scanPackageIds = (
  pkg: BoundedDocxPackage
): Readonly<{
  maxIds: DocxSourceMaxIds;
  revisionAuthors: readonly string[];
}> => {
  let abstractNumId = 0;
  let bookmarkId = 0;
  let commentId = 0;
  let docPrId = 0;
  let footnoteId = 0;
  let numId = 0;
  let revisionId = 0;
  const revisionAuthors = new Set<string>();

  for (const [partName, bytes] of pkg.entries) {
    if (!partName.toLowerCase().endsWith('.xml')) continue;
    if (partName === '[Content_Types].xml') continue;
    let doc: ReturnType<typeof parseXmlTree>;

    try {
      doc = parseXmlTree(decodeXml(bytes));
    } catch {
      continue;
    }
    for (const el of xmlElements(doc)) {
      if (el.local === 'docPr' || el.local === 'cNvPr') {
        const id = parseNonNegativeInt(
          el.attributes.find((attr) => attr.local === 'id')?.value
        );

        if (id !== null && id > docPrId) docPrId = id;
        continue;
      }
      if (!isWordElement(el, el.local)) continue;
      if (el.local === 'bookmarkStart' || el.local === 'bookmarkEnd') {
        const id = parseNonNegativeInt(wordAttr(el, 'id'));

        if (id !== null && id > bookmarkId) bookmarkId = id;
      } else if (
        el.local === 'comment' ||
        el.local === 'commentRangeStart' ||
        el.local === 'commentRangeEnd' ||
        el.local === 'commentReference'
      ) {
        const id = parseNonNegativeInt(wordAttr(el, 'id'));

        if (id !== null && id > commentId) commentId = id;
      } else if (el.local === 'footnote' || el.local === 'footnoteReference') {
        const id = parseNonNegativeInt(wordAttr(el, 'id'));

        if (id !== null && id > footnoteId) footnoteId = id;
      } else if (el.local === 'abstractNum') {
        const id = parseNonNegativeInt(wordAttr(el, 'abstractNumId'));

        if (id !== null && id > abstractNumId) abstractNumId = id;
      } else if (el.local === 'num' || el.local === 'numId') {
        const id = parseNonNegativeInt(
          wordAttr(el, 'numId') ?? wordAttr(el, 'val')
        );

        if (id !== null && id > numId) numId = id;
      } else if (
        REVISION_WORD_ELEMENTS.has(el.local) ||
        el.local.endsWith('Change')
      ) {
        const id = parseNonNegativeInt(wordAttr(el, 'id'));

        if (id !== null && id > revisionId) revisionId = id;
        const author = wordAttr(el, 'author');

        if (author) revisionAuthors.add(author);
      }
    }
  }

  return Object.freeze({
    maxIds: Object.freeze({
      abstractNumId,
      bookmarkId,
      commentId,
      docPrId,
      footnoteId,
      numId,
      revisionId,
    }),
    revisionAuthors: Object.freeze([...revisionAuthors]),
  });
};

/**
 * Build the immutable OOXML structural envelope for a retained `DocxSource`.
 * Fails closed (`bodyUnits: []`) whenever post-fit `resultChildren` lengths or
 * minted element IDs cannot establish exact correspondence.
 */
export const buildDocxSourceEnvelope = ({
  bodyElement,
  documentRoot,
  expectedBodyNodeCount,
  footnoteDefCount,
  pkg,
  resolveBaselineAuthorName,
  resultDocument,
  spans,
}: Readonly<{
  bodyElement: XmlElement;
  documentRoot: XmlElement;
  expectedBodyNodeCount: number;
  footnoteDefCount: number;
  pkg: BoundedDocxPackage;
  resolveBaselineAuthorName?: (userId: string) => string;
  resultDocument: EditorDocumentValue;
  spans: readonly DocxRawBodySpan[];
}>): DocxSourceEnvelope => {
  const resultChildren = resultDocument.children;
  const isStrict = documentRoot.uri === STRICT_WORD_NAMESPACE;
  const allBodyChildren = xmlChildElements(bodyElement);
  const lastChild = allBodyChildren.at(-1);
  const hasFinalSectPr = Boolean(
    lastChild && isWordElement(lastChild, 'sectPr')
  );
  const contentChildren = hasFinalSectPr
    ? allBodyChildren.slice(0, -1)
    : allBodyChildren;
  const finalSectPrXml =
    hasFinalSectPr && lastChild
      ? serializeXmlTree({ root: lastChild }, false)
      : null;

  let sectionCount = hasFinalSectPr ? 1 : 0;

  for (const child of contentChildren) {
    if (isWordElement(child, 'p')) {
      const pPr = wordChild(child, 'pPr');

      if (wordChild(pPr, 'sectPr')) sectionCount += 1;
    }
  }

  const { maxIds, revisionAuthors } = scanPackageIds(pkg);
  const revisionAuthorNamesMap: Record<string, string> = {};

  for (const authorId of collectStoredAuthorIds(resultDocument)) {
    revisionAuthorNamesMap[authorId] = resolveBaselineAuthorName
      ? resolveBaselineAuthorName(authorId)
      : authorId;
  }
  const revisionAuthorNames = Object.freeze(revisionAuthorNamesMap);
  const hiddenStyles = collectHiddenStyleInfo(pkg);
  const emptyEnvelope = (): DocxSourceEnvelope =>
    Object.freeze({
      bodyUnits: Object.freeze([]),
      finalSectPrXml,
      isStrict,
      maxIds,
      revisionAuthorNames,
      revisionAuthors,
      sectionCount,
    });

  const canAlign =
    expectedBodyNodeCount > 0 &&
    resultChildren.length === expectedBodyNodeCount + footnoteDefCount;

  if (!canAlign) return emptyEnvelope();

  const seenBlockIds = new Set<string>();
  const units: DocxSourceBodyUnit[] = [];

  for (const span of spans) {
    if (
      span.xmlStart < 0 ||
      span.xmlEnd > contentChildren.length ||
      span.xmlStart > span.xmlEnd ||
      span.blockStart < 0 ||
      span.blockEnd > expectedBodyNodeCount ||
      span.blockStart > span.blockEnd
    ) {
      return emptyEnvelope();
    }

    const blockIds: string[] = [];
    const blockHashes: string[] = [];

    for (let idx = span.blockStart; idx < span.blockEnd; idx += 1) {
      const node = resultChildren[idx] as Record<string, unknown> | undefined;
      const id =
        typeof node?.id === 'string' && node.id.length > 0 ? node.id : null;

      if (!id || seenBlockIds.has(id)) {
        return emptyEnvelope();
      }
      seenBlockIds.add(id);
      blockIds.push(id);
      blockHashes.push(hashDocxBlock(node));
    }

    const slice = contentChildren.slice(span.xmlStart, span.xmlEnd);
    const inspected = inspectXmlSlice(slice, hiddenStyles);
    const singleElement = slice.length === 1 ? slice[0] : undefined;
    const singleNode =
      blockIds.length === 1
        ? (resultChildren[span.blockStart] as Record<string, unknown>)
        : undefined;
    const singleNodeType =
      typeof singleNode?.type === 'string' ? singleNode.type : '';
    const patchableParagraph = Boolean(
      singleElement &&
      isWordElement(singleElement, 'p') &&
      blockIds.length === 1 &&
      !inspected.hasHiddenText &&
      !inspected.hasOpaqueContent &&
      !inspected.hasComments &&
      (singleNodeType === 'paragraph' ||
        singleNodeType === 'p' ||
        singleNodeType === 'heading' ||
        /^h[1-6]$/u.test(singleNodeType))
    );

    units.push(
      Object.freeze({
        blockHashes: Object.freeze(blockHashes),
        blockIds: Object.freeze(blockIds),
        bookmarkIds: inspected.bookmarkIds,
        bookmarkNames: inspected.bookmarkNames,
        endnoteIds: inspected.endnoteIds,
        footnoteIds: inspected.footnoteIds,
        hasComments: inspected.hasComments,
        hasHiddenText: inspected.hasHiddenText,
        hasOpaqueContent: inspected.hasOpaqueContent,
        hasRevisions: inspected.hasRevisions,
        patchableParagraph,
        relIds: inspected.relIds,
        trailingSectPrXml: inspected.trailingSectPrXml,
        xmlEnd: span.xmlEnd,
        xmlStart: span.xmlStart,
      })
    );
  }

  return Object.freeze({
    bodyUnits: Object.freeze(units),
    finalSectPrXml,
    isStrict,
    maxIds,
    revisionAuthorNames,
    revisionAuthors,
    sectionCount,
  });
};
