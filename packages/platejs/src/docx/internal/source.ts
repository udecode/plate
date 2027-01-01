import type { DocumentJSON } from '../../core';
import { decideUrl } from './docxCodec';
import type { BoundedDocxPackage } from './docxPackage';
import {
  contentTypeFor,
  DocxParts,
  readContentTypes,
  readRelationships,
  relationshipPartFor,
} from './packageParts';
import { isCustomXmlItem, REVIEW_PART_NAMESPACE } from './reviewPart';
import {
  collectHiddenStyleInfo,
  type DocxSourceEnvelope,
  elementHasHiddenText,
} from './sourceEnvelope';
import type { DocxComment, DocxImportLimits } from './types';
import { cloneJson } from './units';
import * as X from './xmlTree';

export { collectHiddenStyleInfo, elementHasHiddenText };

export type DocxSourceViolation = Readonly<{
  detail?: string;
  feature:
    | 'active-content'
    | 'external-relationship'
    | 'field-instruction'
    | 'main-document'
    | 'markup'
    | 'part'
    | 'processing-instruction'
    | 'raster'
    | 'relationship'
    | 'resource-url'
    | 'zip-metadata';
  part: string;
}>;
export type SourceViolationInit = Omit<DocxSourceViolation, 'part'>;

const VIOLATION_PHRASES: Readonly<
  Record<DocxSourceViolation['feature'], string>
> = {
  'active-content': 'contains active content',
  'external-relationship': 'references an external resource',
  'field-instruction': 'contains an unrecognized field',
  'main-document': 'does not declare a single main document',
  markup: 'contains unrecognized markup',
  part: 'is not a recognized passive part',
  'processing-instruction': 'contains an XML processing instruction',
  raster: 'does not match its declared image type',
  relationship: 'declares an unrecognized relationship',
  'resource-url': 'names a resource by URL',
  'zip-metadata': 'contains uninspected ZIP metadata',
};

export const describeDocxSourceViolation = ({
  detail,
  feature,
  part,
}: DocxSourceViolation) =>
  `${part} ${VIOLATION_PHRASES[feature]}${detail ? ` (${detail})` : ''}`;

const violation = (
  part: string,
  { detail, feature }: SourceViolationInit
): DocxSourceViolation =>
  Object.freeze({ ...(detail ? { detail } : {}), feature, part });

const ascii = (v: string) => Array.from(v, (c) => c.charCodeAt(0));
const hasBytes = (b: Uint8Array, off: number, exp: readonly number[]) =>
  exp.every((v, i) => b[off + i] === v);

const RASTER_SIGNATURES = new Map<string, (b: Uint8Array) => boolean>([
  [
    'image/avif',
    (b) =>
      hasBytes(b, 4, ascii('ftyp')) &&
      (hasBytes(b, 8, ascii('avif')) || hasBytes(b, 8, ascii('avis'))),
  ],
  ['image/bmp', (b) => hasBytes(b, 0, ascii('BM'))],
  [
    'image/gif',
    (b) => hasBytes(b, 0, ascii('GIF87a')) || hasBytes(b, 0, ascii('GIF89a')),
  ],
  ['image/jpeg', (b) => hasBytes(b, 0, [0xff, 0xd8, 0xff])],
  [
    'image/png',
    (b) => hasBytes(b, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  ],
  [
    'image/webp',
    (b) => hasBytes(b, 0, ascii('RIFF')) && hasBytes(b, 8, ascii('WEBP')),
  ],
]);
const RASTER_TYPES = [...RASTER_SIGNATURES.keys()];
export const detectRasterType = (bytes: Uint8Array) =>
  RASTER_TYPES.find((t) => RASTER_SIGNATURES.get(t)?.(bytes)) ?? null;

const DOCX_HYPERLINK_SCHEMES = ['http', 'https', 'mailto', 'tel'] as const;
export const isDocxHyperlinkTarget = (target: string) => {
  const d = decideUrl('navigation', target, {
    allowedSchemes: DOCX_HYPERLINK_SCHEMES,
  });
  return d.ok && /^[a-z][a-z\d+.-]*:/iu.test(d.url);
};

const OOX_S = 'http://schemas.openxmlformats.org';
const ST_S = 'http://purl.oclc.org/ooxml';
const MS = 'http://schemas.microsoft.com/office';
const DRAWINGML = `${OOX_S}/drawingml/2006/main`;
const STRICT_DRAWINGML = `${ST_S}/drawingml/main`;
const CHART = `${OOX_S}/drawingml/2006/chart`;
const STRICT_CHART = `${ST_S}/drawingml/chart`;
const OFFICE = 'urn:schemas-microsoft-com:office:office';
const VML = 'urn:schemas-microsoft-com:vml';
const VML_WORD = 'urn:schemas-microsoft-com:office:word';
const REL_NS = X.RELATIONSHIPS_NAMESPACE;
const HYPERLINK = `${REL_NS}/hyperlink`;
const PKG_REL = `${OOX_S}/package/2006/relationships`;
const OOX = 'application/vnd.openxmlformats-officedocument';
const WORDML = `${OOX}.wordprocessingml`;
const MAIN_DOC = `${WORDML}.document.main+xml`;
const CHART_CT = `${OOX}.drawingml.chart+xml`;
const DIAG_CT = `${OOX}.drawingml.diagramData+xml`;
const OFFICE_DOC = `${REL_NS}/officeDocument`;
const REL_CT = 'application/vnd.openxmlformats-package.relationships+xml';
const CXML_CT = 'application/xml';

const PASSIVE_NAMESPACES = new Set([
  ...'chart chartDrawing diagram lockedCanvas main picture wordprocessingDrawing'
    .split(' ')
    .flatMap((s) => [`${ST_S}/drawingml/${s}`, `${OOX_S}/drawingml/2006/${s}`]),
  ...'customProperties customXml docPropsVTypes extendedProperties math'
    .split(' ')
    .map((s) => `${ST_S}/officeDocument/${s}`),
  ...'custom-properties customXml docPropsVTypes extended-properties math'
    .split(' ')
    .map((s) => `${OOX_S}/officeDocument/2006/${s}`),
  ...'content-types metadata/core-properties relationships'
    .split(' ')
    .map((s) => `${OOX_S}/package/2006/${s}`),
  `${OOX_S}/markup-compatibility/2006`,
  X.NS.cr,
  X.NS.oel,
  X.NS.rd,
  X.STRICT_WORD_MAIN_NAMESPACE,
  X.WORD_MAIN_NAMESPACE,
  'http://purl.org/dc/dcmitype/',
  'http://purl.org/dc/elements/1.1/',
  'http://purl.org/dc/terms/',
  ...'drawing/2010/main drawing/2010/picture drawing/2012/chart drawing/2012/chartStyle drawing/2014/chartex thememl/2012/main word/2010/wordml word/2010/wordprocessingCanvas word/2010/wordprocessingDrawing word/2010/wordprocessingGroup word/2010/wordprocessingInk word/2010/wordprocessingShape word/2012/wordml word/2015/wordml/symex word/2016/wordml/cid word/2018/wordml word/2018/wordml/cex word/2020/wordml/sdtdatahash word/2023/wordml/word16du'
    .split(' ')
    .map((s) => `${MS}/${s}`),
  OFFICE,
  VML,
  VML_WORD,
]);
const REVIEW_NS = new Set([REVIEW_PART_NAMESPACE]);

const ACTIVE_ELEMENTS = new Map<string, ReadonlySet<string>>([
  [CHART, new Set(['externalData'])],
  [
    DRAWINGML,
    new Set('audioFile quickTimeFile videoFile wavAudioFile'.split(' ')),
  ],
  [OFFICE, new Set(['OLEObject'])],
  [
    X.WORD_MAIN_NAMESPACE,
    new Set(
      'altChunk attachedSchema attachedTemplate control entryMacro exitMacro ffData fldData frameset mailMerge movie object saveThroughXslt subDoc'.split(
        ' '
      )
    ),
  ],
]);
const VML_NS = new Set([OFFICE, VML, VML_WORD]);
const VML_URL_ATTRS = new Set(['althref', 'href', 'src']);
const RECOGNIZED_FIELDS = new Set(
  'AUTHOR CREATEDATE DATE DOCPROPERTY EQ FILENAME HYPERLINK MERGEFIELD NUMPAGES PAGE PAGEREF PRINTDATE REF SAVEDATE SECTION SECTIONPAGES SEQ STYLEREF SUBJECT SYMBOL TIME TITLE TOC'.split(
    ' '
  )
);

const canonicalNs = (u: string) =>
  u === X.STRICT_WORD_MAIN_NAMESPACE
    ? X.WORD_MAIN_NAMESPACE
    : u === STRICT_DRAWINGML
      ? DRAWINGML
      : u === STRICT_CHART
        ? CHART
        : u;

const tokenizeFieldArgs = (input: string): readonly string[] | null => {
  const tokens: string[] = [];
  for (let i = 0; i < input.length;) {
    while (i < input.length && /\s/u.test(input[i])) i += 1;
    if (i >= input.length) break;
    if (input[i] === '"') {
      i += 1;
      let tok = '';
      let closed = false;
      while (i < input.length) {
        const ch = input[i];
        if (ch === '\\' && i + 1 < input.length) {
          tok += input[i + 1];
          i += 2;
        } else if (ch === '"') {
          closed = true;
          i += 1;
          break;
        } else {
          tok += ch;
          i += 1;
        }
      }
      if (!closed) return null;
      tokens.push(tok);
    } else {
      const start = i;
      while (i < input.length && !/\s/u.test(input[i])) i += 1;
      tokens.push(input.slice(start, i));
    }
  }
  return tokens;
};

const isAllowedHyperlinkField = (rest: string): boolean => {
  const tokens = tokenizeFieldArgs(rest);
  if (!tokens?.length) return false;
  let target: string | null = null;
  let hasAnchor = false;
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (t.startsWith('\\')) {
      const f = t.toLowerCase();
      if (f === '\\l') {
        i += 1;
        if (i >= tokens.length) return false;
        hasAnchor = true;
      } else if (f === '\\o' || f === '\\t' || f === '\\*') {
        i += 1;
        if (i >= tokens.length) return false;
      } else if (f !== '\\m' && f !== '\\n' && f !== '\\h') return false;
      continue;
    }
    if (target !== null) return false;
    target = t;
  }
  return target !== null ? isDocxHyperlinkTarget(target) : hasAnchor;
};

const checkFieldInstruction = (instr: string): SourceViolationInit | null => {
  const norm = instr.trim();
  const m = /^([A-Za-z_][A-Za-z0-9_]*)(?:[\s\u00A0]+([\s\S]*))?$/u.exec(norm);
  if (!m) {
    return {
      detail: norm.split(/\s+/u, 1)[0] || 'empty',
      feature: 'field-instruction',
    };
  }
  const name = m[1].toUpperCase();
  if (!RECOGNIZED_FIELDS.has(name)) {
    return { detail: name, feature: 'field-instruction' };
  }
  if (name === 'HYPERLINK' && !isAllowedHyperlinkField(m[2] ?? '')) {
    return { detail: 'HYPERLINK', feature: 'field-instruction' };
  }
  return null;
};

const tagWordAttr = (tag: X.XmlTag, local: string) =>
  Object.values(tag.attributes).find(
    (a) => X.isWordNamespace(a.uri) && a.local === local
  )?.value;

export const createDocxMarkupInspector = (part: string) => {
  const isReview = isCustomXmlItem(part);
  const namespaces = isReview ? REVIEW_NS : PASSIVE_NAMESPACES;
  let first: DocxSourceViolation | null = null;
  let reviewElements = 0;
  const nonHyperlinkRelIds = new Set<string>();
  const fields: Array<{ instruction: string; open: boolean }> = [];
  let instrDepth = 0;
  const fail = (init: SourceViolationInit) => {
    first ??= violation(part, init);
  };
  const checkInstr = (s: string) => {
    const issue = checkFieldInstruction(s);
    if (issue) fail(issue);
  };
  return {
    close(tag: X.XmlTag) {
      if (
        instrDepth > 0 &&
        X.isWordNamespace(tag.uri) &&
        (tag.local === 'instrText' || tag.local === 'delInstrText')
      ) {
        instrDepth -= 1;
      }
    },
    comment() {
      if (isReview) fail({ detail: 'comment', feature: 'markup' });
    },
    finish() {
      if (fields.length > 0) fail({ feature: 'field-instruction' });
      return first;
    },
    nonHyperlinkRelIds: (): ReadonlySet<string> => nonHyperlinkRelIds,
    open(tag: X.XmlTag) {
      const isHlink =
        (X.isWordNamespace(tag.uri) && tag.local === 'hyperlink') ||
        ((tag.uri === DRAWINGML || tag.uri === STRICT_DRAWINGML) &&
          (tag.local === 'hlinkClick' || tag.local === 'hlinkHover'));
      for (const a of Object.values(tag.attributes)) {
        if (X.isRelationshipNamespace(a.uri)) {
          if (a.local === 'link') {
            fail({ detail: tag.local, feature: 'resource-url' });
          }
          if (!isHlink && a.value) nonHyperlinkRelIds.add(a.value);
        }
      }
      if (first) return;
      if (!namespaces.has(tag.uri)) {
        fail({ detail: tag.uri || tag.name, feature: 'markup' });
        return;
      }
      if (isReview) {
        reviewElements += 1;
        const hasExtra = Object.values(tag.attributes).some(
          (a) =>
            a.uri !== X.XMLNS_NAMESPACE &&
            a.name !== 'xmlns' &&
            a.prefix !== 'xmlns'
        );
        if (reviewElements > 1 || tag.local !== 'review' || hasExtra) {
          fail({ detail: tag.local, feature: 'markup' });
        }
        return;
      }
      if (ACTIVE_ELEMENTS.get(canonicalNs(tag.uri))?.has(tag.local)) {
        fail({ detail: tag.local, feature: 'active-content' });
        return;
      }
      if (
        VML_NS.has(tag.uri) &&
        Object.values(tag.attributes).some(
          (a) => a.uri !== X.XMLNS_NAMESPACE && VML_URL_ATTRS.has(a.local)
        )
      ) {
        fail({ detail: tag.local, feature: 'resource-url' });
        return;
      }
      if (!X.isWordNamespace(tag.uri)) return;
      if (tag.local === 'fldSimple') {
        checkInstr(tagWordAttr(tag, 'instr') ?? '');
      } else if (tag.local === 'fldChar') {
        const type = tagWordAttr(tag, 'fldCharType');
        const top = fields.at(-1);
        if (type === 'begin') fields.push({ instruction: '', open: true });
        else if (type === 'separate' && top?.open) {
          top.open = false;
          checkInstr(top.instruction);
        } else if (type === 'end' && top) {
          fields.pop();
          if (top.open) checkInstr(top.instruction);
        } else fail({ feature: 'field-instruction' });
      } else if (tag.local === 'instrText' || tag.local === 'delInstrText') {
        if (fields.at(-1)?.open) instrDepth += 1;
        else fail({ feature: 'field-instruction' });
      }
    },
    processingInstruction() {
      fail({ feature: 'processing-instruction' });
    },
    text(text: string) {
      const top = fields.at(-1);
      if (instrDepth > 0 && top?.open) top.instruction += text;
    },
  };
};

type RelVocab = ReadonlyMap<string, readonly string[]>;
type RootPartOnEdit = 'carry' | 'drop' | 'regenerate';
type MainPartOnEdit = 'body' | 'drop' | 'header-footer' | 'regenerate';

const ROOT_ENTRIES: ReadonlyArray<
  readonly [string, readonly string[], RootPartOnEdit]
> = [
  [`${REL_NS}/custom-properties`, [`${OOX}.custom-properties+xml`], 'carry'],
  [`${REL_NS}/extended-properties`, [`${OOX}.extended-properties+xml`], 'drop'],
  [OFFICE_DOC, [MAIN_DOC], 'regenerate'],
  [
    `${PKG_REL}/metadata/core-properties`,
    ['application/vnd.openxmlformats-package.core-properties+xml'],
    'drop',
  ],
  [`${PKG_REL}/metadata/thumbnail`, RASTER_TYPES, 'drop'],
];
const ROOT_ON_EDIT = new Map(ROOT_ENTRIES.map(([t, , a]) => [t, a]));
const PACKAGE_VOCAB: RelVocab = new Map(ROOT_ENTRIES.map(([t, c]) => [t, c]));
const canonicalRelType = (t: string) =>
  t.startsWith(`${X.STRICT_RELATIONSHIPS_NAMESPACE}/`)
    ? `${REL_NS}/${t.slice(X.STRICT_RELATIONSHIPS_NAMESPACE.length + 1)}`
    : t;
export const docxRootPartOnEdit = (type: string) =>
  ROOT_ON_EDIT.get(canonicalRelType(type));

const CONTENT_VOCAB: RelVocab = new Map([
  [HYPERLINK, []],
  [`${REL_NS}/image`, RASTER_TYPES],
]);
const CHART_VOCAB: RelVocab = new Map([
  ...CONTENT_VOCAB,
  [
    `${MS}/2011/relationships/chartStyle`,
    ['application/vnd.ms-office.chartstyle+xml'],
  ],
  [
    `${MS}/2011/relationships/chartColorStyle`,
    ['application/vnd.ms-office.chartcolorstyle+xml'],
  ],
]);
const CIDS_CTS = [
  `${WORDML}.commentsIds+xml`,
  'application/vnd.ms-word.commentsIds+xml',
];
const MAIN_ENTRIES: ReadonlyArray<
  readonly [string, readonly string[], MainPartOnEdit]
> = [
  [HYPERLINK, [], 'body'],
  [`${REL_NS}/image`, RASTER_TYPES, 'body'],
  [`${REL_NS}/chart`, [CHART_CT], 'body'],
  [`${REL_NS}/diagramColors`, [`${OOX}.drawingml.diagramColors+xml`], 'body'],
  [`${REL_NS}/diagramData`, [DIAG_CT], 'body'],
  [`${REL_NS}/diagramLayout`, [`${OOX}.drawingml.diagramLayout+xml`], 'body'],
  [
    `${REL_NS}/diagramQuickStyle`,
    [`${OOX}.drawingml.diagramStyle+xml`],
    'body',
  ],
  [`${REL_NS}/customXml`, [CXML_CT], 'regenerate'],
  [`${REL_NS}/theme`, [`${OOX}.theme+xml`], 'regenerate'],
  ...(
    [
      ['comments', 'regenerate'],
      ['fontTable', 'regenerate'],
      ['footnotes', 'regenerate'],
      ['numbering', 'regenerate'],
      ['settings', 'regenerate'],
      ['styles', 'regenerate'],
      ['webSettings', 'regenerate'],
      ['endnotes', 'drop'],
      ['footer', 'header-footer'],
      ['header', 'header-footer'],
    ] as const
  ).map(
    ([n, a]) =>
      [`${REL_NS}/${n}`, [`${WORDML}.${n}+xml`], a] as readonly [
        string,
        readonly string[],
        MainPartOnEdit,
      ]
  ),
  [
    `${MS}/2007/relationships/stylesWithEffects`,
    ['application/vnd.ms-word.stylesWithEffects+xml'],
    'regenerate',
  ],
  [
    `${MS}/2011/relationships/commentsExtended`,
    [
      `${WORDML}.commentsExtended+xml`,
      'application/vnd.ms-word.commentsExtended+xml',
    ],
    'regenerate',
  ],
  [`${MS}/2011/relationships/people`, [`${WORDML}.people+xml`], 'regenerate'],
  [`${MS}/2016/09/relationships/commentsIds`, CIDS_CTS, 'regenerate'],
  [
    `${MS}/2018/08/relationships/commentsExtensible`,
    [`${WORDML}.commentsExtensible+xml`],
    'regenerate',
  ],
];
const MAIN_ON_EDIT = new Map(MAIN_ENTRIES.map(([t, , a]) => [t, a]));
const MAIN_VOCAB: RelVocab = new Map(MAIN_ENTRIES.map(([t, c]) => [t, c]));
export const docxMainPartOnEdit = (type: string) =>
  MAIN_ON_EDIT.get(canonicalRelType(type));

const RELS_BY_OWNER: ReadonlyMap<string, RelVocab> = new Map([
  [MAIN_DOC, MAIN_VOCAB],
  [CHART_CT, CHART_VOCAB],
  [DIAG_CT, CONTENT_VOCAB],
  [
    CXML_CT,
    new Map([[`${REL_NS}/customXmlProps`, [`${OOX}.customXmlProperties+xml`]]]),
  ],
  ...['comments', 'endnotes', 'footer', 'footnotes', 'header'].map(
    (p) => [`${WORDML}.${p}+xml`, CONTENT_VOCAB] as const
  ),
]);
const NO_RELS: RelVocab = new Map();
const parseOrNull = <T>(fn: () => T): T | null => {
  try {
    return fn();
  } catch {
    return null;
  }
};

export const findDocxSourceViolations = (
  pkg: BoundedDocxPackage
): readonly DocxSourceViolation[] => {
  if (pkg.sourceViolations?.length) return pkg.sourceViolations;
  const violations: DocxSourceViolation[] = [];
  if (pkg.hasUninspectedZipMetadata) {
    violations.push(
      violation(pkg.mainDocumentPart, { feature: 'zip-metadata' })
    );
  }
  const ctSource = pkg.entries.get('[Content_Types].xml');
  const contentTypes =
    ctSource &&
    parseOrNull(() =>
      readContentTypes(
        ctSource,
        pkg.entries instanceof DocxParts
          ? pkg.entries.cachedXml(ctSource)
          : undefined
      )
    );
  if (!contentTypes) {
    return Object.freeze([
      ...violations,
      violation('[Content_Types].xml', { feature: 'part' }),
    ]);
  }
  const reached = new Set(['[Content_Types].xml']);
  const owners: Array<Readonly<{ part: string; vocabulary: RelVocab }>> = [
    { part: '', vocabulary: PACKAGE_VOCAB },
  ];
  let mainDocs = 0;
  let reviewCustomXml = 0;
  const rootRelCounts = new Map<string, number>();

  for (const owner of owners) {
    const relsPart = relationshipPartFor(owner.part);
    if (!pkg.entries.has(relsPart)) continue;
    reached.add(relsPart);
    if (contentTypeFor(contentTypes, relsPart) !== REL_CT) {
      violations.push(violation(relsPart, { feature: 'part' }));
    }
    const rels = parseOrNull(() => readRelationships(pkg.entries, owner.part));
    if (!rels) {
      violations.push(violation(relsPart, { feature: 'part' }));
      continue;
    }
    for (const rel of rels) {
      const cType = canonicalRelType(rel.type);
      const detail = cType.split('/').at(-1) ?? cType;
      const targetTypes = owner.vocabulary.get(cType);
      if (rel.external) {
        if (
          !targetTypes ||
          cType !== HYPERLINK ||
          !isDocxHyperlinkTarget(rel.target) ||
          pkg.xmlNonHyperlinkRelIds.get(owner.part)?.has(rel.id)
        ) {
          violations.push(
            violation(relsPart, { detail, feature: 'external-relationship' })
          );
        }
        continue;
      }
      const target = rel.targetPart;
      if (!targetTypes || !target || !pkg.entries.has(target)) {
        violations.push(
          violation(relsPart, { detail, feature: 'relationship' })
        );
        continue;
      }
      const ct = contentTypeFor(contentTypes, target);
      if (!ct || !targetTypes.includes(ct)) {
        violations.push(violation(target, { detail: ct, feature: 'part' }));
        continue;
      }
      if (cType === `${REL_NS}/customXml`) {
        if (!isCustomXmlItem(target)) {
          violations.push(violation(target, { detail: ct, feature: 'part' }));
          continue;
        }
        reviewCustomXml += 1;
        if (reviewCustomXml > 1) {
          violations.push(
            violation(relsPart, { detail, feature: 'relationship' })
          );
        }
      }
      if (cType === OFFICE_DOC) mainDocs += 1;
      else if (owner.part === '') {
        const count = (rootRelCounts.get(cType) ?? 0) + 1;
        rootRelCounts.set(cType, count);
        if (count > 1) {
          violations.push(
            violation(relsPart, { detail, feature: 'relationship' })
          );
        }
      }
      const raster = RASTER_SIGNATURES.get(ct);
      if (raster && !raster(pkg.entries.get(target) ?? new Uint8Array())) {
        violations.push(violation(target, { feature: 'raster' }));
      }
      if (!reached.has(target)) {
        reached.add(target);
        owners.push({
          part: target,
          vocabulary: RELS_BY_OWNER.get(ct) ?? NO_RELS,
        });
      }
    }
  }
  if (mainDocs !== 1) {
    violations.push(violation('_rels/.rels', { feature: 'main-document' }));
  }
  for (const part of pkg.entries.keys()) {
    const ct = contentTypeFor(contentTypes, part);
    const markup = pkg.xmlVocabulary.get(part);
    if (!reached.has(part)) {
      violations.push(violation(part, { detail: ct, feature: 'part' }));
    } else if (markup) violations.push(markup);
    else if (
      !RASTER_SIGNATURES.has(ct ?? '') &&
      (markup === undefined ||
        !(
          part.toLowerCase().endsWith('.xml') ||
          part.toLowerCase().endsWith('.rels')
        ))
    ) {
      violations.push(violation(part, { detail: ct, feature: 'part' }));
    }
  }
  return Object.freeze(violations);
};

export const isHiddenWordProperty = (local: string): boolean =>
  local === 'vanish' || local === 'webHidden';

type DocxSourceInput = Readonly<{
  blob: Blob;
  comments: readonly DocxComment[];
  document: DocumentJSON;
  envelope?: DocxSourceEnvelope;
  hasRevisions: boolean;
  limits: DocxImportLimits;
  schemaFingerprint: string;
}>;

export type DocxSourceLease = Readonly<DocxSourceInput>;

const sourceStates = new WeakMap<
  DocxSource,
  { lease: DocxSourceLease | null }
>();
let constructDocxSource: (input: DocxSourceInput) => DocxSource;

const cloneFrozen = <T>(value: T): T => {
  const clone = cloneJson(value);
  const freeze = (v: unknown): void => {
    if (v === null || typeof v !== 'object' || Object.isFrozen(v)) return;
    for (const k of Reflect.ownKeys(v)) freeze(Reflect.get(v, k));
    Object.freeze(v);
  };
  freeze(clone);
  return clone;
};

/** Opaque handle to a validated source DOCX archive retained for source-preserving re-export. */
export class DocxSource {
  private constructor() {}

  static {
    constructDocxSource = (input) => {
      const source = new DocxSource();
      sourceStates.set(source, {
        lease: Object.freeze({
          blob: input.blob,
          comments: cloneFrozen(input.comments),
          document: cloneFrozen(input.document),
          ...(input.envelope ? { envelope: input.envelope } : {}),
          hasRevisions: input.hasRevisions,
          limits: cloneFrozen(input.limits),
          schemaFingerprint: input.schemaFingerprint,
        }),
      });
      return Object.freeze(source);
    };
  }

  dispose(): void {
    const state = sourceStates.get(this);
    if (state) state.lease = null;
  }
}

export const retainDocxSource = (
  pkg: BoundedDocxPackage,
  correspondence: Omit<DocxSourceInput, 'blob'>
):
  | Readonly<{ source: DocxSource; violation: null }>
  | Readonly<{ source: null; violation: DocxSourceViolation }> => {
  const [first] = findDocxSourceViolations(pkg);
  return first
    ? Object.freeze({ source: null, violation: first })
    : Object.freeze({
        source: constructDocxSource({ ...correspondence, blob: pkg.source }),
        violation: null,
      });
};

export const acquireDocxSource = (
  source: DocxSource
):
  | Readonly<{ lease: DocxSourceLease; ok: true }>
  | Readonly<{ ok: false; reason: 'disposed' | 'invalid' }> => {
  const state = sourceStates.get(source);
  if (!state) return Object.freeze({ ok: false, reason: 'invalid' });
  if (!state.lease) return Object.freeze({ ok: false, reason: 'disposed' });
  return Object.freeze({ lease: state.lease, ok: true });
};
