import type { BoundedDocxPackage } from '../../internal/docxPackage';
import {
  activeClaim,
  activePart,
  type createOmissionDiagnoser,
  decodeXml,
  type DocxContentTypeIndex,
  encodeXml,
  PACKAGE_RELATIONSHIPS_NAMESPACE,
  readRelationships,
  relationshipPartFor,
  relTypeLocal,
  unionRootNamespaces,
} from '../../internal/packageParts';
import {
  type DocxHiddenFlags,
  type DocxHiddenStyleInfo,
  type DocxSourceEnvelope,
  resolveRunHiddenFlags,
  REVIEW_BOOKMARK_PREFIX,
} from '../../internal/sourceEnvelope';
import * as X from '../../internal/xmlTree';
import { type BuildOoxmlIdSeeds, FOOTER_FILE_NAME } from './ooxmlBuilder';

const COMMENT_LOCALS = new Set([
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
const TITLE_PG_FOLLOWING = new Set([
  'bidi',
  'docGrid',
  'printerSettings',
  'rtlGutter',
  'textDirection',
]);
const EVEN_ODD_ANCHORS = new Set(['compat', 'decimalSymbol', 'listSeparator']);
const EMPTY_HIDDEN: DocxHiddenStyleInfo = {
  charOverridesById: new Map(),
  defaultCharacterOverrides: {},
  defaultParagraphHidden: { vanish: false, webHidden: false },
  docDefaultHidden: { vanish: false, webHidden: false },
  styleHiddenById: new Map(),
};

const isHiddenWordProperty = (local: string) =>
  local === 'vanish' || local === 'webHidden';

export const collectWordAttr = (
  root: X.XmlElement,
  local: string,
  attr: string,
  filter?: (v: string, el: X.XmlElement) => boolean
) => {
  const out = new Set<string>();
  for (const el of X.xmlElements(root)) {
    if (!X.isWordElement(el, local)) continue;
    const v = X.wordAttr(el, attr);
    if (v && (!filter || filter(v, el))) out.add(v);
  }
  return out;
};

export const stripReviewBookmarks = (root: X.XmlElement) => {
  const ids = collectWordAttr(root, 'bookmarkStart', 'id', (_id, el) =>
    (X.wordAttr(el, 'name') ?? '').startsWith(REVIEW_BOOKMARK_PREFIX)
  );
  if (!ids.size) return;
  for (const el of X.xmlElements(root)) {
    if (
      (X.isWordElement(el, 'bookmarkStart') ||
        X.isWordElement(el, 'bookmarkEnd')) &&
      ids.has(X.wordAttr(el, 'id') ?? '')
    ) {
      X.xmlRemoveNode(el);
    }
  }
};

export const remapCommentIds = (
  root: X.XmlElement,
  idMap: ReadonlyMap<string, number>
) => {
  for (const el of X.xmlElements(root)) {
    if (!COMMENT_LOCALS.has(el.local) || !X.isWordElement(el, el.local)) {
      continue;
    }
    const rawId = X.wordAttr(el, 'id');
    const mapped = rawId ? idMap.get(rawId) : undefined;
    if (mapped === undefined) return false;
    X.xmlSetAttribute(
      el,
      X.xmlAttr(
        `${el.prefix || 'w'}:id`,
        String(mapped),
        el.uri || X.WORD_MAIN_NAMESPACE
      )
    );
  }
  return true;
};

const renameWordEl = (el: X.XmlElement, local: string) => {
  el.local = local;
  el.name = el.prefix ? `${el.prefix}:${local}` : local;
};

const unwrapEl = (el: X.XmlElement) => {
  if (!el.parent) return;
  for (const g of [...el.children]) X.xmlInsertBefore(el.parent, g, el);
  X.xmlRemoveNode(el);
};

export const stripCommentAnchorsFromStory = (root: X.XmlElement): boolean => {
  let changed = false;
  const walk = (node: X.XmlElement) => {
    for (const c of [...X.xmlChildElements(node)]) {
      if (COMMENT_LOCALS.has(c.local) && X.isWordElement(c, c.local)) {
        X.xmlRemoveNode(c);
        changed = true;
      } else if (
        X.isWordElement(c, 'r') &&
        (() => {
          const nonPr = X.xmlChildElements(c).filter(
            (g) => !X.isWordElement(g, 'rPr')
          );
          return (
            nonPr.length > 0 &&
            nonPr.every((g) => X.isWordElement(g, 'commentReference'))
          );
        })()
      ) {
        X.xmlRemoveNode(c);
        changed = true;
      } else walk(c);
    }
  };
  walk(root);
  return changed;
};

export const sanitizeNonReviewElement = (
  root: X.XmlElement,
  proj: 'accepted' | 'proposed',
  hidden: DocxHiddenStyleInfo = EMPTY_HIDDEN
) => {
  const walk = (node: X.XmlElement, inh: DocxHiddenFlags) => {
    for (const c of [...X.xmlChildElements(node)]) {
      if (X.isWordElement(c)) {
        const { local } = c;
        if (local.endsWith('Change') || MOVE_RANGE_LOCALS.has(local)) {
          X.xmlRemoveNode(c);
          continue;
        }
        if (local === 'p') {
          const id = X.wordAttr(
            X.wordChild(X.wordChild(c, 'pPr'), 'pStyle'),
            'val'
          );
          walk(
            c,
            id
              ? (hidden.styleHiddenById.get(id) ??
                  hidden.defaultParagraphHidden)
              : hidden.defaultParagraphHidden
          );
          continue;
        }
        if (local === 'r') {
          const eff = resolveRunHiddenFlags(inh, X.wordChild(c, 'rPr'), hidden);
          if (eff.vanish || eff.webHidden) X.xmlRemoveNode(c);
          else walk(c, inh);
          continue;
        }
        if (
          isHiddenWordProperty(local) &&
          !X.isToggleDisabled(X.wordAttr(c, 'val'))
        ) {
          X.xmlRemoveNode(c);
          continue;
        }
        if (local === 'del' || local === 'moveFrom') {
          if (proj === 'proposed') X.xmlRemoveNode(c);
          else {
            walk(c, inh);
            for (const d of X.xmlElements(c)) {
              if (X.isWordElement(d, 'delText')) renameWordEl(d, 't');
              else if (X.isWordElement(d, 'delInstrText')) {
                renameWordEl(d, 'instrText');
              }
            }
            unwrapEl(c);
          }
          continue;
        }
        if (local === 'ins' || local === 'moveTo') {
          if (proj === 'accepted') X.xmlRemoveNode(c);
          else {
            walk(c, inh);
            unwrapEl(c);
          }
          continue;
        }
        if (local === 'delText' || local === 'delInstrText') {
          if (proj === 'proposed') X.xmlRemoveNode(c);
          else renameWordEl(c, local === 'delText' ? 't' : 'instrText');
          continue;
        }
      }
      walk(c, inh);
    }
  };
  walk(root, hidden.defaultParagraphHidden);
};

export const stripHiddenStyleProps = (el: X.XmlElement): boolean => {
  let stripped = false;
  for (let i = el.children.length - 1; i >= 0; i -= 1) {
    const c = el.children[i];
    if (c.kind !== 'element') continue;
    if (isHiddenWordProperty(c.local) && X.isWordElement(c)) {
      el.children.splice(i, 1);
      stripped = true;
    } else if (stripHiddenStyleProps(c)) stripped = true;
  }
  return stripped;
};

export const mergeXmlEntries = (
  srcBytes: Uint8Array,
  genBytes: Uint8Array,
  rules: ReadonlyArray<{
    attr: string;
    ci?: boolean;
    insertBefore?: string;
    local: string;
  }>,
  preMutate?: (root: X.XmlElement) => boolean
): Uint8Array | null => {
  const srcDoc = X.parseXmlTree(decodeXml(srcBytes));
  const genDoc = X.parseXmlTree(decodeXml(genBytes));
  const norm = (v: string, ci?: boolean) => (ci ? v.toLowerCase() : v);
  const existing = rules.map((r) => {
    const s = new Set<string>();
    for (const c of X.xmlChildElements(srcDoc.root)) {
      if (X.isWordElement(c, r.local)) {
        const k = X.wordAttr(c, r.attr);
        if (k) s.add(norm(k, r.ci));
      }
    }
    return s;
  });
  let changed = preMutate ? preMutate(srcDoc.root) : false;
  let appended = false;
  rules.forEach((r, idx) => {
    const seen = existing[idx];
    const anchor = r.insertBefore
      ? (X.xmlChildElements(srcDoc.root).find((c) =>
          X.isWordElement(c, r.insertBefore)
        ) ?? null)
      : null;
    for (const c of X.xmlChildElements(genDoc.root)) {
      if (!X.isWordElement(c, r.local)) continue;
      const raw = X.wordAttr(c, r.attr);
      if (!raw) continue;
      const k = norm(raw, r.ci);
      if (seen.has(k)) continue;
      seen.add(k);
      X.xmlInsertBefore(srcDoc.root, X.xmlCloneElement(c), anchor);
      appended = true;
      changed = true;
    }
  });
  if (appended && !unionRootNamespaces(srcDoc.root, genDoc.root)) return null;
  return changed ? encodeXml(X.serializeXmlTree(srcDoc, true)) : srcBytes;
};

export const sourceHasEvenAndOddHeaders = (
  src: ReadonlyMap<string, Uint8Array>,
  mainPart: string,
  fallback?: string
): boolean => {
  const target =
    readRelationships(src, mainPart).find(
      (r) => !r.external && relTypeLocal(r.type) === 'settings'
    )?.targetPart ?? fallback;
  const bytes = target ? src.get(target) : undefined;
  return Boolean(
    bytes &&
    X.wordElements(X.parseXmlTree(decodeXml(bytes)), 'evenAndOddHeaders')
      .length > 0
  );
};

export const copyTitlePageFlag = (
  srcSec: X.XmlElement,
  genSec: X.XmlElement
) => {
  const flag = X.xmlChildElements(srcSec).find((e) => e.local === 'titlePg');
  if (!flag || X.xmlChildElements(genSec).some((e) => e.local === 'titlePg')) {
    return;
  }
  X.xmlInsertBefore(
    genSec,
    X.xmlCloneElement(flag),
    X.xmlChildElements(genSec).find((e) => TITLE_PG_FOLLOWING.has(e.local)) ??
      null
  );
};

export const copyEvenOddFlag = (
  src: ReadonlyMap<string, Uint8Array>,
  mainPart: string,
  gen: ReadonlyMap<string, Uint8Array>,
  replacements: Map<string, Uint8Array>
) => {
  if (!sourceHasEvenAndOddHeaders(src, mainPart, 'word/settings.xml')) {
    return false;
  }
  const genBytes = gen.get('word/settings.xml');
  if (!genBytes) return false;
  const doc = X.parseXmlTree(decodeXml(genBytes));
  if (X.wordElements(doc, 'evenAndOddHeaders').length > 0) return true;
  X.xmlInsertBefore(
    doc.root,
    X.xmlCreateElement('w:evenAndOddHeaders', X.WORD_MAIN_NAMESPACE),
    X.xmlChildElements(doc.root).find((e) => EVEN_ODD_ANCHORS.has(e.local)) ??
      null
  );
  replacements.set('word/settings.xml', encodeXml(X.serializeXmlTree(doc)));
  return true;
};

export const applyGeneratedFooterToSection = (
  section: X.XmlElement,
  footerRelId: string,
  evenAndOdd: boolean
): readonly string[] => {
  const typeOf = (e: X.XmlElement) => X.wordAttr(e, 'type') ?? 'default';
  const displaced: string[] = [];
  for (const existing of X.xmlChildElements(section).filter((e) =>
    X.isWordElement(e, 'footerReference')
  )) {
    if (typeOf(existing) === 'default') {
      const id =
        X.xmlGetAttribute(existing, 'id', X.RELATIONSHIPS_NAMESPACE) ??
        X.xmlGetAttribute(existing, 'id');
      if (id) displaced.push(id);
      X.xmlRemoveNode(existing);
    }
  }
  const slots = new Set(
    X.xmlChildElements(section)
      .filter((e) => X.isWordElement(e, 'footerReference'))
      .map(typeOf)
  );
  const needed = [
    'default',
    ...(X.xmlChildElements(section).some((e) =>
      X.isWordElement(e, 'titlePg')
    ) && !slots.has('first')
      ? ['first']
      : []),
    ...(evenAndOdd && !slots.has('even') ? ['even'] : []),
  ];
  for (const type of needed.reverse()) {
    X.xmlInsertBefore(
      section,
      X.xmlCreateElement('w:footerReference', X.WORD_MAIN_NAMESPACE, [
        X.xmlAttr('w:type', type, X.WORD_MAIN_NAMESPACE),
        X.xmlAttr('r:id', footerRelId, X.RELATIONSHIPS_NAMESPACE),
      ]),
      section.children[0] ?? null
    );
  }
  return displaced;
};

export const resolveNonCollidingFooterTarget = (
  src: ReadonlyMap<string, Uint8Array>,
  gen: ReadonlyMap<string, Uint8Array>,
  path = `word/${FOOTER_FILE_NAME}.xml`
) => {
  const srcNames = new Set([...src.keys()].map((n) => n.toLowerCase()));
  if (!srcNames.has(path.toLowerCase())) return null;
  const taken = new Set([
    ...srcNames,
    ...[...gen.keys()].map((n) => n.toLowerCase()),
  ]);
  let idx = 1;
  while (taken.has(`word/${FOOTER_FILE_NAME}${idx}.xml`.toLowerCase())) {
    idx += 1;
  }
  return `${FOOTER_FILE_NAME}${idx}.xml`;
};

export const yieldFooterNameToSource = (
  src: ReadonlyMap<string, Uint8Array>,
  gen: Map<string, Uint8Array>
) => {
  const from = `${FOOTER_FILE_NAME}.xml`;
  if (!gen.has(`word/${from}`)) return;
  const to = resolveNonCollidingFooterTarget(src, gen, `word/${from}`);
  if (!to) return;
  for (const [part, find, rep] of [
    ['word/_rels/document.xml.rels', `Target="${from}"`, `Target="${to}"`],
    [
      '[Content_Types].xml',
      `PartName="/word/${from}"`,
      `PartName="/word/${to}"`,
    ],
  ] as const) {
    const text = decodeXml(gen.get(part) ?? new Uint8Array());
    if (text.split(find).length !== 2) {
      throw new Error(`Generated DOCX part ${part} must name ${from} once.`);
    }
    gen.set(part, encodeXml(text.replace(find, rep)));
  }
  const val = gen.get(`word/${from}`) ?? new Uint8Array();
  gen.delete(`word/${from}`);
  gen.set(`word/${to}`, val);
};

export const computeDocxIdSeeds = (
  pkg: BoundedDocxPackage,
  env: DocxSourceEnvelope
): BuildOoxmlIdSeeds => {
  const maxRel = (part: string, floor: number) => {
    let max = floor;
    for (const rel of readRelationships(pkg.entries, part)) {
      const m = /^rId(\d+)$/i.exec(rel.id);
      if (m) max = Math.max(max, Number.parseInt(m[1], 10));
    }
    return max;
  };
  const partRelIdOffsets = new Map<string, number>();
  let commentRelIdOffset = 0;
  let footnoteRelIdOffset = 0;
  for (const part of pkg.entries.keys()) {
    const low = part.toLowerCase();
    if (!low.startsWith('word/') || low.includes('/_rels/')) continue;
    const m = maxRel(part, 0);
    if (!m) continue;
    if (low === 'word/comments.xml') {
      commentRelIdOffset = Math.max(commentRelIdOffset, m);
    } else if (low === 'word/footnotes.xml') {
      footnoteRelIdOffset = Math.max(footnoteRelIdOffset, m);
    } else if (low !== pkg.mainDocumentPart.toLowerCase()) {
      partRelIdOffsets.set(low, Math.max(partRelIdOffsets.get(low) ?? 0, m));
    }
  }
  const maxAnn = Math.max(
    env.maxIds.bookmarkId,
    env.maxIds.commentId,
    env.maxIds.revisionId
  );
  return {
    abstractNumId: env.maxIds.abstractNumId,
    bookmarkId: maxAnn,
    commentRelIdOffset,
    docPrId: env.maxIds.docPrId,
    footnoteId: env.maxIds.footnoteId,
    footnoteRelIdOffset,
    mediaPaths: new Set([...pkg.entries.keys()].map((p) => p.toLowerCase())),
    numId: env.maxIds.numId,
    partRelIdOffsets,
    relIdOffset: maxRel(pkg.mainDocumentPart, 6),
    revisionId: maxAnn,
  };
};

type OmissionDiagnose = ReturnType<typeof createOmissionDiagnoser>['diagnose'];

export const createRelationshipsDoc = (): X.XmlDocument => ({
  root: X.xmlCreateElement('Relationships', PACKAGE_RELATIONSHIPS_NAMESPACE, [
    X.xmlAttr('xmlns', PACKAGE_RELATIONSHIPS_NAMESPACE, X.XMLNS_NAMESPACE),
  ]),
});

export const collectMainPartsMatching = (
  src: ReadonlyMap<string, Uint8Array>,
  mainPart: string,
  matches: (rt: string) => boolean,
  opts?: { includeChildRels?: boolean; seedCoreParts?: boolean }
) => {
  const out = new Set<string>(
    opts?.seedCoreParts
      ? [
          '[Content_Types].xml',
          '_rels/.rels',
          mainPart,
          relationshipPartFor(mainPart),
        ]
      : []
  );
  const queue: string[] = [];
  for (const r of readRelationships(src, mainPart)) {
    if (r.targetPart && matches(r.type)) queue.push(r.targetPart);
  }
  while (queue.length > 0) {
    const p = queue.shift();
    if (!p || out.has(p)) continue;
    out.add(p);
    const rp = relationshipPartFor(p);
    if (src.has(rp)) {
      out.add(rp);
      if (opts?.includeChildRels) {
        for (const r of readRelationships(src, p)) {
          if (!r.external && r.targetPart) queue.push(r.targetPart);
        }
      }
    }
  }
  return out;
};

const partExt = (p: string) => {
  const d = p.lastIndexOf('.');
  return d === -1 ? '' : p.slice(d + 1).toLowerCase();
};

export const buildPrunedContentTypesXml = (
  finalEntries: ReadonlyMap<string, Uint8Array>,
  genCt: DocxContentTypeIndex,
  srcCt: DocxContentTypeIndex,
  copiedCt: ReadonlyMap<string, string>
) => {
  const defaults = new Map(genCt.defaults);
  for (const part of finalEntries.keys()) {
    const ext = partExt(part);
    if (ext && !defaults.has(ext)) {
      const sd = srcCt.defaults.get(ext);
      if (sd && !activeClaim(sd)) defaults.set(ext, sd);
    }
  }
  let xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="${X.escapeXmlAttr(genCt.document.root.uri)}">`;
  for (const [ext, ct] of defaults) {
    xml += `<Default Extension="${X.escapeXmlAttr(ext)}" ContentType="${X.escapeXmlAttr(ct)}"/>`;
  }
  for (const part of finalEntries.keys()) {
    if (part === '[Content_Types].xml') continue;
    const ov =
      copiedCt.get(part) ??
      genCt.overrides.get(part.toLowerCase()) ??
      srcCt.overrides.get(part.toLowerCase());
    const ext = partExt(part);
    if (ov && ov !== (ext ? defaults.get(ext) : undefined)) {
      xml += `<Override PartName="/${X.escapeXmlAttr(part)}" ContentType="${X.escapeXmlAttr(ov)}"/>`;
    }
  }
  return encodeXml(`${xml}</Types>`);
};

export const finalizePreservedPackageTail = (
  entries: Map<string, Uint8Array>,
  opts: {
    buildContentTypes: () => Uint8Array;
    copiedParts: ReadonlySet<string>;
    diagnose: OmissionDiagnose;
    displacedParts?: ReadonlySet<string>;
    docRelsDoc?: X.XmlDocument | null;
    droppedMainParts?: ReadonlySet<string>;
    droppedRootParts: ReadonlySet<string>;
    includeFinalPartKeys?: boolean;
    regeneratedMainParts: ReadonlySet<string>;
    regeneratedRootParts: ReadonlySet<string>;
    reportDroppedCore?: boolean;
    rootRelsDoc: X.XmlDocument;
    sourceEntries: ReadonlyMap<string, Uint8Array>;
    treatEndnotesAsInvalidated?: boolean;
    xmlDeclaration?: boolean;
  }
) => {
  const decl = opts.xmlDeclaration ?? false;
  entries.set(
    '_rels/.rels',
    encodeXml(X.serializeXmlTree(opts.rootRelsDoc, decl))
  );
  if (opts.docRelsDoc) {
    entries.set(
      'word/_rels/document.xml.rels',
      encodeXml(X.serializeXmlTree(opts.docRelsDoc, decl))
    );
  }
  entries.set('[Content_Types].xml', opts.buildContentTypes());
  const finalKeys = opts.includeFinalPartKeys
    ? new Set([...entries.keys()].map((p) => p.toLowerCase()))
    : undefined;
  if (opts.displacedParts && finalKeys) {
    for (const p of opts.displacedParts) {
      if (!finalKeys.has(p.toLowerCase())) opts.diagnose(p, 'conflict');
    }
  }
  for (const p of opts.sourceEntries.keys()) {
    const low = p.toLowerCase();
    if (
      opts.copiedParts.has(low) ||
      finalKeys?.has(low) ||
      opts.regeneratedRootParts.has(p) ||
      opts.regeneratedMainParts.has(p) ||
      opts.displacedParts?.has(p)
    ) {
      continue;
    }
    const inv =
      opts.droppedRootParts.has(p) ||
      Boolean(opts.droppedMainParts?.has(p)) ||
      (Boolean(opts.treatEndnotesAsInvalidated) &&
        /^word\/endnotes\.xml$/i.test(p));
    opts.diagnose(
      p,
      inv ? 'invalidated' : activePart(p) ? 'active-content' : 'unreachable'
    );
  }
  if (
    opts.reportDroppedCore &&
    opts.droppedRootParts.has('docProps/core.xml')
  ) {
    opts.diagnose('docProps/core.xml', 'invalidated');
  }
};
