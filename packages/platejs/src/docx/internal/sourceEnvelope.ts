import { type Descendant, isElementNode } from '../../core';
import type { BoundedDocxPackage } from './docxPackage';
import {
  decodeXml,
  DocxParts,
  parseOptionalXml,
  readRelationships,
} from './packageParts';
import type { EditorDocumentValue } from './plateAdapter.internal';
import { fnv1a64Hex } from './units';
import * as X from './xmlTree';

export const REVIEW_BOOKMARK_PREFIX = '_ReviewBlock';

export type DocxRawBodySpan = Readonly<{
  blockEnd: number;
  blockStart: number;
  xmlEnd: number;
  xmlStart: number;
}>;
export type DocxHiddenFlags = Readonly<{ vanish: boolean; webHidden: boolean }>;
type PartialHiddenFlags = Readonly<{ vanish?: boolean; webHidden?: boolean }>;
export type DocxHiddenStyleInfo = Readonly<{
  charOverridesById: ReadonlyMap<string, PartialHiddenFlags>;
  defaultCharacterOverrides: PartialHiddenFlags;
  defaultParagraphHidden: DocxHiddenFlags;
  docDefaultHidden: DocxHiddenFlags;
  styleHiddenById: ReadonlyMap<string, DocxHiddenFlags>;
}>;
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
export type DocxSourceEnvelope = Readonly<{
  bodyUnits: readonly DocxSourceBodyUnit[];
  finalSectPrXml: string | null;
  isStrict: boolean;
  maxIds: Readonly<{
    abstractNumId: number;
    bookmarkId: number;
    commentId: number;
    docPrId: number;
    footnoteId: number;
    numId: number;
    revisionId: number;
  }>;
  revisionAuthorNames: Readonly<Record<string, string>>;
  revisionAuthors: readonly string[];
  sectionCount: number;
}>;

const EMPTY_PARTIAL: PartialHiddenFlags = Object.freeze({});
const NO_HIDDEN: DocxHiddenFlags = Object.freeze({
  vanish: false,
  webHidden: false,
});
const isToggleOn = (v: string | undefined) => !X.isToggleDisabled(v);

const rPrHiddenFlags = (rPr: X.XmlElement | undefined): PartialHiddenFlags => {
  if (!rPr) return EMPTY_PARTIAL;
  const v = X.wordChild(rPr, 'vanish');
  const w = X.wordChild(rPr, 'webHidden');
  return {
    ...(v !== undefined ? { vanish: isToggleOn(X.wordAttr(v, 'val')) } : {}),
    ...(w !== undefined ? { webHidden: isToggleOn(X.wordAttr(w, 'val')) } : {}),
  };
};
const mergeHidden = (
  base: DocxHiddenFlags,
  ov: PartialHiddenFlags
): DocxHiddenFlags => ({
  vanish: ov.vanish ?? base.vanish,
  webHidden: ov.webHidden ?? base.webHidden,
});

export const collectHiddenStyleInfo = (
  pkg: BoundedDocxPackage
): DocxHiddenStyleInfo => {
  const empty = (): DocxHiddenStyleInfo => ({
    charOverridesById: new Map(),
    defaultCharacterOverrides: EMPTY_PARTIAL,
    defaultParagraphHidden: NO_HIDDEN,
    docDefaultHidden: NO_HIDDEN,
    styleHiddenById: new Map(),
  });
  let stylesPart: string | null | undefined;
  try {
    stylesPart = readRelationships(pkg.entries, pkg.mainDocumentPart).find(
      (r) =>
        !r.external && r.targetPart && r.type.toLowerCase().endsWith('/styles')
    )?.targetPart;
  } catch {
    /* ignore malformed rels */
  }
  const doc = parseOptionalXml(pkg.entries, stylesPart ?? 'word/styles.xml');
  if (!doc) return empty();
  const docDefaultHidden = mergeHidden(
    NO_HIDDEN,
    rPrHiddenFlags(
      X.wordChild(
        X.wordChild(X.wordChild(doc.root, 'docDefaults'), 'rPrDefault'),
        'rPr'
      )
    )
  );
  const styleById = new Map<
    string,
    Readonly<{ basedOn?: string; own: PartialHiddenFlags }>
  >();
  let defParaId: string | undefined;
  let defCharId: string | undefined;
  for (const child of X.xmlChildElements(doc.root)) {
    if (!X.isWordElement(child, 'style')) continue;
    const id = X.wordAttr(child, 'styleId');
    if (!id) continue;
    styleById.set(id, {
      basedOn: X.wordValue(child, 'basedOn'),
      own: rPrHiddenFlags(X.wordChild(child, 'rPr')),
    });
    const defAttr = X.wordAttr(child, 'default');
    if (defAttr !== undefined && isToggleOn(defAttr)) {
      const st = X.wordAttr(child, 'type')?.toLowerCase();
      if (st === 'paragraph' && !defParaId) defParaId = id;
      else if (st === 'character' && !defCharId) defCharId = id;
    }
  }
  const overrides = new Map<string, PartialHiddenFlags>();
  const resolveOv = (id: string, visiting: Set<string>): PartialHiddenFlags => {
    const cached = overrides.get(id);
    if (cached) return cached;
    if (visiting.has(id)) return EMPTY_PARTIAL;
    visiting.add(id);
    const e = styleById.get(id);
    const base = e?.basedOn ? resolveOv(e.basedOn, visiting) : EMPTY_PARTIAL;
    const merged: PartialHiddenFlags = e
      ? {
          ...(e.own.vanish !== undefined
            ? { vanish: e.own.vanish }
            : base.vanish !== undefined
              ? { vanish: base.vanish }
              : {}),
          ...(e.own.webHidden !== undefined
            ? { webHidden: e.own.webHidden }
            : base.webHidden !== undefined
              ? { webHidden: base.webHidden }
              : {}),
        }
      : base;
    visiting.delete(id);
    overrides.set(id, merged);
    return merged;
  };
  const styleHiddenById = new Map<string, DocxHiddenFlags>();
  for (const id of styleById.keys()) {
    styleHiddenById.set(
      id,
      mergeHidden(docDefaultHidden, resolveOv(id, new Set()))
    );
  }
  return {
    charOverridesById: overrides,
    defaultCharacterOverrides: defCharId
      ? (overrides.get(defCharId) ?? EMPTY_PARTIAL)
      : EMPTY_PARTIAL,
    defaultParagraphHidden: defParaId
      ? (styleHiddenById.get(defParaId) ?? docDefaultHidden)
      : docDefaultHidden,
    docDefaultHidden,
    styleHiddenById,
  };
};

export const resolveRunHiddenFlags = (
  paraFlags: DocxHiddenFlags,
  rPr: X.XmlElement | undefined,
  hiddenStyles: DocxHiddenStyleInfo
): DocxHiddenFlags => {
  const rStyleId = X.wordValue(rPr, 'rStyle');
  const charOv = rStyleId
    ? (hiddenStyles.charOverridesById.get(rStyleId) ??
      hiddenStyles.defaultCharacterOverrides)
    : hiddenStyles.defaultCharacterOverrides;
  return mergeHidden(mergeHidden(paraFlags, charOv), rPrHiddenFlags(rPr));
};

const HIDDEN_RUN_CONTENT = new Set(
  'br cr delText drawing pict sym t tab'.split(' ')
);
const OPAQUE_WORD = new Set(
  'customXml drawing endnoteReference fldChar fldSimple object pict sdt smartTag sym txbxContent'.split(
    ' '
  )
);
const REVISION_WORD = new Set(
  'del delInstrText delText ins moveFrom moveFromRangeEnd moveFromRangeStart moveTo moveToRangeEnd moveToRangeStart'.split(
    ' '
  )
);
const COMMENT_WORD = new Set(
  'commentRangeEnd commentRangeStart commentReference'.split(' ')
);
const PAIRED_RANGES = [
  ['bookmarkStart', 'bookmarkEnd'],
  ['commentRangeStart', 'commentRangeEnd'],
  ['moveFromRangeStart', 'moveFromRangeEnd'],
  ['moveToRangeStart', 'moveToRangeEnd'],
  ['permStart', 'permEnd'],
] as const;

export const elementHasHiddenText = (
  root: X.XmlElement,
  hiddenStyles: DocxHiddenStyleInfo
): boolean => {
  const walk = (el: X.XmlElement, inh: DocxHiddenFlags): boolean => {
    if (X.isWordElement(el, 'p')) {
      const id = X.wordValue(X.wordChild(el, 'pPr'), 'pStyle');
      const pFlags = id
        ? (hiddenStyles.styleHiddenById.get(id) ??
          hiddenStyles.defaultParagraphHidden)
        : hiddenStyles.defaultParagraphHidden;
      return X.xmlChildElements(el).some((c) => walk(c, pFlags));
    }
    if (X.isWordElement(el, 'r')) {
      const rPr = X.wordChild(el, 'rPr');
      const eff = resolveRunHiddenFlags(inh, rPr, hiddenStyles);
      if (
        (eff.vanish || eff.webHidden) &&
        X.xmlElements(el).some(
          (d) => X.isWordElement(d) && HIDDEN_RUN_CONTENT.has(d.local)
        )
      ) {
        return true;
      }
      return X.xmlChildElements(el).some((c) => c !== rPr && walk(c, inh));
    }
    if (
      (X.isWordElement(el, 'vanish') || X.isWordElement(el, 'webHidden')) &&
      isToggleOn(X.wordAttr(el, 'val'))
    ) {
      return true;
    }
    return X.xmlChildElements(el).some((c) => walk(c, inh));
  };
  return walk(root, hiddenStyles.defaultParagraphHidden);
};

const parseNonNegInt = (v: string | undefined) => {
  if (!v || !/^\d+$/u.test(v)) return null;
  const n = Number.parseInt(v, 10);
  return Number.isSafeInteger(n) ? n : null;
};

export const coalescePairedBodySpans = (
  bodyChildren: readonly X.XmlElement[],
  spans: readonly DocxRawBodySpan[]
): readonly DocxRawBodySpan[] => {
  if (spans.length <= 1) return spans;
  const openSets = PAIRED_RANGES.map(() => new Set<string>());
  let fieldDepth = 0;
  const openAfter = new Array<boolean>(bodyChildren.length).fill(false);
  for (let i = 0; i < bodyChildren.length; i += 1) {
    for (const el of X.xmlElements(bodyChildren[i])) {
      if (!X.isWordElement(el)) continue;
      if (el.local === 'fldChar') {
        const t = X.wordAttr(el, 'fldCharType');
        if (t === 'begin') fieldDepth += 1;
        else if (t === 'end' && fieldDepth > 0) fieldDepth -= 1;
        continue;
      }
      for (let r = 0; r < PAIRED_RANGES.length; r += 1) {
        const [startTag, endTag] = PAIRED_RANGES[r];
        if (el.local === startTag) {
          const id = X.wordAttr(el, 'id');
          if (
            id &&
            (r > 0 ||
              !(X.wordAttr(el, 'name') ?? '').startsWith(
                REVIEW_BOOKMARK_PREFIX
              ))
          ) {
            openSets[r].add(id);
          }
          break;
        }
        if (el.local === endTag) {
          const id = X.wordAttr(el, 'id');
          if (id) openSets[r].delete(id);
          break;
        }
      }
    }
    openAfter[i] = fieldDepth > 0 || openSets.some((s) => s.size > 0);
  }
  const merged: DocxRawBodySpan[] = [];
  for (const span of spans) {
    const prev = merged.at(-1);
    if (
      prev &&
      prev.xmlEnd > 0 &&
      prev.xmlEnd <= bodyChildren.length &&
      openAfter[prev.xmlEnd - 1]
    ) {
      merged[merged.length - 1] = Object.freeze({
        blockEnd: Math.max(prev.blockEnd, span.blockEnd),
        blockStart: Math.min(prev.blockStart, span.blockStart),
        xmlEnd: Math.max(prev.xmlEnd, span.xmlEnd),
        xmlStart: Math.min(prev.xmlStart, span.xmlStart),
      });
    } else merged.push(span);
  }
  return Object.freeze(merged);
};

const inspectXmlSlice = (
  elements: readonly X.XmlElement[],
  hiddenStyles: DocxHiddenStyleInfo
) => {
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
    if (elementHasHiddenText(root, hiddenStyles)) hasHiddenText = true;
    if (X.isWordElement(root, 'p')) {
      const sectPr = X.wordChild(X.wordChild(root, 'pPr'), 'sectPr');
      if (sectPr) {
        trailingSectPrXml = X.serializeXmlTree({ root: sectPr }, false);
      }
    }
    for (const el of X.xmlElements(root)) {
      for (const a of el.attributes) {
        if (X.isRelationshipNamespace(a.uri) && a.value) relIds.add(a.value);
      }
      if (el.local === 'AlternateContent') hasOpaqueContent = true;
      if (!X.isWordElement(el, el.local)) continue;
      if (REVISION_WORD.has(el.local) || el.local.endsWith('Change')) {
        hasRevisions = true;
      }
      if (COMMENT_WORD.has(el.local)) hasComments = true;
      if (OPAQUE_WORD.has(el.local)) hasOpaqueContent = true;
      if (
        (el.local === 'vanish' || el.local === 'webHidden') &&
        isToggleOn(X.wordAttr(el, 'val'))
      ) {
        hasHiddenText = true;
      }
      const id = X.wordAttr(el, 'id');
      if (el.local === 'bookmarkStart') {
        const name = X.wordAttr(el, 'name') ?? '';
        if (id && !name.startsWith(REVIEW_BOOKMARK_PREFIX)) {
          bookmarkIds.add(id);
          if (name) bookmarkNames.add(name);
        }
      } else if (el.local === 'endnoteReference' && id) endnoteIds.add(id);
      else if (el.local === 'footnoteReference' && id) footnoteIds.add(id);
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

const scanPackageIds = (pkg: BoundedDocxPackage) => {
  const max = {
    abstractNumId: 0,
    bookmarkId: 0,
    commentId: 0,
    docPrId: 0,
    footnoteId: 0,
    numId: 0,
    revisionId: 0,
  };
  const bump = (k: keyof typeof max, raw: string | undefined) => {
    const n = parseNonNegInt(raw);
    if (n !== null && n > max[k]) max[k] = n;
  };
  const revisionAuthors = new Set<string>();
  const parts = pkg.entries instanceof DocxParts ? pkg.entries : undefined;
  for (const [partName, bytes] of pkg.entries) {
    if (
      !partName.toLowerCase().endsWith('.xml') ||
      partName === '[Content_Types].xml'
    ) {
      continue;
    }
    let doc = parts?.cachedXml(bytes);
    if (!doc) {
      try {
        doc = X.parseXmlTree(decodeXml(bytes));
      } catch {
        continue;
      }
    }
    for (const el of X.xmlElements(doc)) {
      if (el.local === 'docPr' || el.local === 'cNvPr') {
        bump('docPrId', el.attributes.find((a) => a.local === 'id')?.value);
        continue;
      }
      if (!X.isWordElement(el, el.local)) continue;
      if (el.local === 'bookmarkStart' || el.local === 'bookmarkEnd') {
        bump('bookmarkId', X.wordAttr(el, 'id'));
      } else if (el.local === 'comment' || COMMENT_WORD.has(el.local)) {
        bump('commentId', X.wordAttr(el, 'id'));
      } else if (el.local === 'footnote' || el.local === 'footnoteReference') {
        bump('footnoteId', X.wordAttr(el, 'id'));
      } else if (el.local === 'abstractNum') {
        bump('abstractNumId', X.wordAttr(el, 'abstractNumId'));
      } else if (el.local === 'num' || el.local === 'numId') {
        bump('numId', X.wordAttr(el, 'numId') ?? X.wordAttr(el, 'val'));
      } else if (REVISION_WORD.has(el.local) || el.local.endsWith('Change')) {
        bump('revisionId', X.wordAttr(el, 'id'));
        const author = X.wordAttr(el, 'author');
        if (author) revisionAuthors.add(author);
      }
    }
  }
  return Object.freeze({
    maxIds: Object.freeze(max),
    revisionAuthors: Object.freeze([...revisionAuthors]),
  });
};

export const collectStoredAuthorIds = (
  stored: EditorDocumentValue
): ReadonlySet<string> => {
  const authors = new Set<string>();
  const visit = (nodes: readonly Descendant[]) => {
    for (const node of nodes) {
      const raw = (node as Record<string, unknown>).authored;
      if (Array.isArray(raw)) {
        for (const m of raw) {
          if (
            m &&
            typeof m === 'object' &&
            typeof (m as Record<string, unknown>).author === 'string'
          ) {
            authors.add((m as Record<string, unknown>).author as string);
          }
        }
      }
      if (isElementNode(node)) visit(node.children);
    }
  };
  visit(stored.children);
  for (const nodes of Object.values(stored.roots ?? {})) visit(nodes);
  return authors;
};

const canonicalJson = (v: unknown): string =>
  v === null
    ? 'null'
    : v === undefined
      ? 'undefined'
      : Array.isArray(v)
        ? `[${v.map(canonicalJson).join(',')}]`
        : typeof v === 'object'
          ? `{${Object.keys(v as Record<string, unknown>)
              .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
              .sort()
              .map(
                (k) =>
                  `${JSON.stringify(k)}:${canonicalJson((v as Record<string, unknown>)[k])}`
              )
              .join(',')}}`
          : `${typeof v}:${JSON.stringify(v)}`;

export const hashDocxBlock = (value: unknown): string =>
  fnv1a64Hex(canonicalJson(value));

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
  bodyElement: X.XmlElement;
  documentRoot: X.XmlElement;
  expectedBodyNodeCount: number;
  footnoteDefCount: number;
  pkg: BoundedDocxPackage;
  resolveBaselineAuthorName?: (userId: string) => string;
  resultDocument: EditorDocumentValue;
  spans: readonly DocxRawBodySpan[];
}>): DocxSourceEnvelope => {
  const resultChildren = resultDocument.children;
  const isStrict = documentRoot.uri === X.STRICT_WORD_MAIN_NAMESPACE;
  const allBodyChildren = X.xmlChildElements(bodyElement);
  const lastChild = allBodyChildren.at(-1);
  const hasFinalSectPr = Boolean(
    lastChild && X.isWordElement(lastChild, 'sectPr')
  );
  const contentChildren = hasFinalSectPr
    ? allBodyChildren.slice(0, -1)
    : allBodyChildren;
  const finalSectPrXml =
    hasFinalSectPr && lastChild
      ? X.serializeXmlTree({ root: lastChild }, false)
      : null;
  let sectionCount = hasFinalSectPr ? 1 : 0;
  for (const c of contentChildren) {
    if (
      X.isWordElement(c, 'p') &&
      X.wordChild(X.wordChild(c, 'pPr'), 'sectPr')
    ) {
      sectionCount += 1;
    }
  }
  const { maxIds, revisionAuthors } = scanPackageIds(pkg);
  const authorNames: Record<string, string> = {};
  for (const id of collectStoredAuthorIds(resultDocument)) {
    authorNames[id] = resolveBaselineAuthorName
      ? resolveBaselineAuthorName(id)
      : id;
  }
  const revisionAuthorNames = Object.freeze(authorNames);
  const hiddenStyles = collectHiddenStyleInfo(pkg);
  const make = (bodyUnits: readonly DocxSourceBodyUnit[]) =>
    Object.freeze({
      bodyUnits: Object.freeze(bodyUnits),
      finalSectPrXml,
      isStrict,
      maxIds,
      revisionAuthorNames,
      revisionAuthors,
      sectionCount,
    });
  if (
    expectedBodyNodeCount <= 0 ||
    resultChildren.length !== expectedBodyNodeCount + footnoteDefCount
  ) {
    return make([]);
  }
  const seenIds = new Set<string>();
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
      return make([]);
    }
    const blockIds: string[] = [];
    const blockHashes: string[] = [];
    for (let idx = span.blockStart; idx < span.blockEnd; idx += 1) {
      const node = resultChildren[idx] as Record<string, unknown> | undefined;
      const id =
        typeof node?.id === 'string' && node.id.length > 0 ? node.id : null;
      if (!id || seenIds.has(id)) return make([]);
      seenIds.add(id);
      blockIds.push(id);
      blockHashes.push(hashDocxBlock(node));
    }
    const slice = contentChildren.slice(span.xmlStart, span.xmlEnd);
    const inspected = inspectXmlSlice(slice, hiddenStyles);
    const singleNode =
      blockIds.length === 1
        ? (resultChildren[span.blockStart] as Record<string, unknown>)
        : undefined;
    const singleType =
      typeof singleNode?.type === 'string' ? singleNode.type : '';
    units.push(
      Object.freeze({
        ...inspected,
        blockHashes: Object.freeze(blockHashes),
        blockIds: Object.freeze(blockIds),
        patchableParagraph: Boolean(
          slice.length === 1 &&
          X.isWordElement(slice[0], 'p') &&
          blockIds.length === 1 &&
          !inspected.hasHiddenText &&
          !inspected.hasOpaqueContent &&
          !inspected.hasComments &&
          (singleType === 'paragraph' ||
            singleType === 'p' ||
            singleType === 'heading' ||
            /^h[1-6]$/u.test(singleType))
        ),
        xmlEnd: span.xmlEnd,
        xmlStart: span.xmlStart,
      })
    );
  }
  return make(units);
};
