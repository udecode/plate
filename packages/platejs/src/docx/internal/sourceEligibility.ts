import type { BoundedDocxPackage } from './docxPackage';
import { decideUrl } from './listAndTableHelpers.internal';
import {
  contentTypeFor,
  readContentTypes,
  readRelationships,
  relationshipPartFor,
} from './packageParts';
import { isCustomXmlItem, REVIEW_PART_NAMESPACE } from './reviewPart';
import type { SaxesTagNS } from './xmlParser.internal';

/** One reason a package cannot back exact source reuse. */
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

/** Describe a violation as "<part> <reason> (<detail>)" for diagnostics. */
export const describeDocxSourceViolation = ({
  detail,
  feature,
  part,
}: DocxSourceViolation) =>
  `${part} ${VIOLATION_PHRASES[feature]}${detail ? ` (${detail})` : ''}`;

const WORD = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const STRICT_WORD = 'http://purl.oclc.org/ooxml/wordprocessingml/main';
const DRAWINGML = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const STRICT_DRAWINGML = 'http://purl.oclc.org/ooxml/drawingml/main';
const CHART = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
const STRICT_CHART = 'http://purl.oclc.org/ooxml/drawingml/chart';
const RELATIONSHIPS_NS =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const STRICT_RELATIONSHIPS_NS =
  'http://purl.oclc.org/ooxml/officeDocument/relationships';
const OFFICE = 'urn:schemas-microsoft-com:office:office';
const VML = 'urn:schemas-microsoft-com:vml';
const VML_WORD = 'urn:schemas-microsoft-com:office:word';
const XMLNS = 'http://www.w3.org/2000/xmlns/';
const CUSTOM_XML =
  'http://schemas.openxmlformats.org/officeDocument/2006/customXml';
const STRICT_CUSTOM_XML = 'http://purl.oclc.org/ooxml/officeDocument/customXml';
const CUSTOM_XML_ITEM = 'application/xml';

const isWordNamespace = (uri: string) => uri === WORD || uri === STRICT_WORD;
const isDrawingMlNamespace = (uri: string) =>
  uri === DRAWINGML || uri === STRICT_DRAWINGML;
const canonicalNamespace = (uri: string): string => {
  if (uri === STRICT_WORD) return WORD;
  if (uri === STRICT_DRAWINGML) return DRAWINGML;
  if (uri === STRICT_CHART) return CHART;

  return uri;
};

// Passive Transitional, Strict OOXML, modern Word 365, and DrawingML/Chart/Diagram
// namespaces. Active/executable elements inside them remain blocked by ACTIVE_ELEMENTS.
const PASSIVE_NAMESPACES: ReadonlySet<string> = new Set([
  'http://purl.oclc.org/ooxml/drawingml/chart',
  'http://purl.oclc.org/ooxml/drawingml/chartDrawing',
  'http://purl.oclc.org/ooxml/drawingml/diagram',
  'http://purl.oclc.org/ooxml/drawingml/lockedCanvas',
  'http://purl.oclc.org/ooxml/drawingml/main',
  'http://purl.oclc.org/ooxml/drawingml/picture',
  'http://purl.oclc.org/ooxml/drawingml/wordprocessingDrawing',
  'http://purl.oclc.org/ooxml/officeDocument/customProperties',
  STRICT_CUSTOM_XML,
  'http://purl.oclc.org/ooxml/officeDocument/docPropsVTypes',
  'http://purl.oclc.org/ooxml/officeDocument/extendedProperties',
  'http://purl.oclc.org/ooxml/officeDocument/math',
  STRICT_WORD,
  'http://purl.org/dc/dcmitype/',
  'http://purl.org/dc/elements/1.1/',
  'http://purl.org/dc/terms/',
  'http://schemas.microsoft.com/office/drawing/2010/main',
  'http://schemas.microsoft.com/office/drawing/2010/picture',
  'http://schemas.microsoft.com/office/drawing/2012/chart',
  'http://schemas.microsoft.com/office/drawing/2012/chartStyle',
  'http://schemas.microsoft.com/office/drawing/2014/chartex',
  'http://schemas.microsoft.com/office/thememl/2012/main',
  'http://schemas.microsoft.com/office/word/2010/wordml',
  'http://schemas.microsoft.com/office/word/2010/wordprocessingCanvas',
  'http://schemas.microsoft.com/office/word/2010/wordprocessingDrawing',
  'http://schemas.microsoft.com/office/word/2010/wordprocessingGroup',
  'http://schemas.microsoft.com/office/word/2010/wordprocessingInk',
  'http://schemas.microsoft.com/office/word/2010/wordprocessingShape',
  'http://schemas.microsoft.com/office/word/2012/wordml',
  'http://schemas.microsoft.com/office/word/2015/wordml/symex',
  'http://schemas.microsoft.com/office/word/2016/wordml/cid',
  'http://schemas.microsoft.com/office/word/2018/wordml',
  'http://schemas.microsoft.com/office/word/2018/wordml/cex',
  'http://schemas.microsoft.com/office/word/2020/wordml/sdtdatahash',
  'http://schemas.microsoft.com/office/word/2023/wordml/word16du',
  CHART,
  'http://schemas.openxmlformats.org/drawingml/2006/chartDrawing',
  'http://schemas.openxmlformats.org/drawingml/2006/diagram',
  'http://schemas.openxmlformats.org/drawingml/2006/lockedCanvas',
  DRAWINGML,
  'http://schemas.openxmlformats.org/drawingml/2006/picture',
  'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing',
  'http://schemas.openxmlformats.org/markup-compatibility/2006',
  'http://schemas.openxmlformats.org/officeDocument/2006/custom-properties',
  CUSTOM_XML,
  'http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes',
  'http://schemas.openxmlformats.org/officeDocument/2006/extended-properties',
  'http://schemas.openxmlformats.org/officeDocument/2006/math',
  'http://schemas.openxmlformats.org/package/2006/content-types',
  'http://schemas.openxmlformats.org/package/2006/metadata/core-properties',
  'http://schemas.openxmlformats.org/package/2006/relationships',
  OFFICE,
  VML,
  VML_WORD,
  WORD,
]);
const REVIEW_PART_NAMESPACES: ReadonlySet<string> = new Set([
  REVIEW_PART_NAMESPACE,
]);

// Elements that embed, fetch or run content even when their relationship is
// also refused: OLE and ActiveX objects, imported chunks, external templates and
// schemas, subdocuments, frames, mail-merge data, XSLT, and chart embedded workbooks.
const ACTIVE_ELEMENTS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  [CHART, new Set(['externalData'])],
  [
    DRAWINGML,
    new Set(['audioFile', 'quickTimeFile', 'videoFile', 'wavAudioFile']),
  ],
  [OFFICE, new Set(['OLEObject'])],
  [
    WORD,
    new Set([
      'altChunk',
      'attachedSchema',
      'attachedTemplate',
      'control',
      'entryMacro',
      'exitMacro',
      'ffData',
      'fldData',
      'frameset',
      'mailMerge',
      'movie',
      'object',
      'saveThroughXslt',
      'subDoc',
    ]),
  ],
]);

// Legacy VML can name a destination directly instead of by relationship.
const VML_NAMESPACES: ReadonlySet<string> = new Set([OFFICE, VML, VML_WORD]);
const VML_URL_ATTRIBUTES: ReadonlySet<string> = new Set([
  'althref',
  'href',
  'src',
]);

// Allowlist of passive Word field instructions (matched case-insensitively on
// every frame of the complex-field stack). HYPERLINK also validates its target.
const RECOGNIZED_FIELDS: ReadonlySet<string> = new Set([
  'AUTHOR',
  'CREATEDATE',
  'DATE',
  'DOCPROPERTY',
  'EQ',
  'FILENAME',
  'HYPERLINK',
  'MERGEFIELD',
  'NUMPAGES',
  'PAGE',
  'PAGEREF',
  'PRINTDATE',
  'REF',
  'SAVEDATE',
  'SECTION',
  'SECTIONPAGES',
  'SEQ',
  'STYLEREF',
  'SUBJECT',
  'SYMBOL',
  'TIME',
  'TITLE',
  'TOC',
]);

const tokenizeFieldArgs = (input: string): readonly string[] | null => {
  const tokens: string[] = [];
  let index = 0;

  while (index < input.length) {
    while (index < input.length && /\s/u.test(input[index])) index += 1;
    if (index >= input.length) break;
    if (input[index] === '"') {
      index += 1;
      let token = '';
      let closed = false;

      while (index < input.length) {
        const ch = input[index];

        if (ch === '\\' && index + 1 < input.length) {
          token += input[index + 1];
          index += 2;
        } else if (ch === '"') {
          closed = true;
          index += 1;
          break;
        } else {
          token += ch;
          index += 1;
        }
      }
      if (!closed) return null;
      tokens.push(token);
    } else {
      const start = index;

      while (index < input.length && !/\s/u.test(input[index])) index += 1;
      tokens.push(input.slice(start, index));
    }
  }

  return tokens;
};

const isAllowedHyperlinkField = (rest: string): boolean => {
  const tokens = tokenizeFieldArgs(rest);

  if (!tokens || tokens.length === 0) return false;
  let target: string | null = null;
  let hasBookmarkAnchor = false;

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];

    if (token.startsWith('\\')) {
      const flag = token.toLowerCase();

      if (flag === '\\l') {
        if (i + 1 >= tokens.length) return false;
        hasBookmarkAnchor = true;
        i += 1;
      } else if (flag === '\\o' || flag === '\\t' || flag === '\\*') {
        if (i + 1 >= tokens.length) return false;
        i += 1;
      } else if (flag === '\\m' || flag === '\\n' || flag === '\\h') {
        continue;
      } else {
        return false;
      }
      continue;
    }
    if (target !== null) return false;
    target = token;
  }

  if (target !== null) {
    const decision = decideUrl('navigation', target, {
      allowedSchemes: ['http', 'https', 'mailto', 'tel'],
    });

    return decision.ok && /^[a-z][a-z\d+.-]*:/iu.test(decision.url);
  }

  return hasBookmarkAnchor;
};

const checkFieldInstruction = (
  instruction: string
): SourceViolationInit | null => {
  const normalized = instruction.trim();
  const match = /^([A-Za-z_][A-Za-z0-9_]*)(?:[\s\u00A0]+([\s\S]*))?$/u.exec(
    normalized
  );

  if (!match) {
    return {
      detail: normalized.split(/\s+/u, 1)[0] || 'empty',
      feature: 'field-instruction',
    };
  }
  const name = match[1].toUpperCase();
  const rest = match[2] ?? '';

  if (!RECOGNIZED_FIELDS.has(name)) {
    return { detail: name, feature: 'field-instruction' };
  }
  if (name === 'HYPERLINK' && !isAllowedHyperlinkField(rest)) {
    return { detail: 'HYPERLINK', feature: 'field-instruction' };
  }

  return null;
};

const ascii = (value: string) =>
  Array.from(value, (character) => character.charCodeAt(0));

const hasBytes = (
  bytes: Uint8Array,
  offset: number,
  expected: readonly number[]
) => expected.every((value, index) => bytes[offset + index] === value);

const RASTER_SIGNATURES: ReadonlyMap<string, (bytes: Uint8Array) => boolean> =
  new Map([
    [
      'image/avif',
      (bytes) =>
        hasBytes(bytes, 4, ascii('ftyp')) &&
        (hasBytes(bytes, 8, ascii('avif')) ||
          hasBytes(bytes, 8, ascii('avis'))),
    ],
    ['image/bmp', (bytes) => hasBytes(bytes, 0, ascii('BM'))],
    [
      'image/gif',
      (bytes) =>
        hasBytes(bytes, 0, ascii('GIF87a')) ||
        hasBytes(bytes, 0, ascii('GIF89a')),
    ],
    ['image/jpeg', (bytes) => hasBytes(bytes, 0, [0xff, 0xd8, 0xff])],
    [
      'image/png',
      (bytes) =>
        hasBytes(bytes, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    ],
    [
      'image/webp',
      (bytes) =>
        hasBytes(bytes, 0, ascii('RIFF')) && hasBytes(bytes, 8, ascii('WEBP')),
    ],
  ]);

const RASTER_TYPES = [...RASTER_SIGNATURES.keys()];

/** The raster type whose signature `bytes` carry, or null. */
export const detectRasterType = (bytes: Uint8Array) =>
  RASTER_TYPES.find((type) => RASTER_SIGNATURES.get(type)?.(bytes)) ?? null;

const DOCX_HYPERLINK_SCHEMES = ['http', 'https', 'mailto', 'tel'] as const;

/**
 * Word opens a hyperlink target without a document base, so the target must be
 * absolute and use an explicit passive navigation scheme.
 */
export const isDocxHyperlinkTarget = (target: string) => {
  const decision = decideUrl('navigation', target, {
    allowedSchemes: DOCX_HYPERLINK_SCHEMES,
  });

  return decision.ok && /^[a-z][a-z\d+.-]*:/iu.test(decision.url);
};

const OFFICE_RELATIONSHIPS =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const HYPERLINK = `${OFFICE_RELATIONSHIPS}/hyperlink`;
const PACKAGE_RELATIONSHIPS =
  'http://schemas.openxmlformats.org/package/2006/relationships';
const WORDML = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const MAIN_DOCUMENT = `${WORDML}.document.main+xml`;
const OFFICE_DOCUMENT = `${OFFICE_RELATIONSHIPS}/officeDocument`;
const RELATIONSHIPS_CONTENT_TYPE =
  'application/vnd.openxmlformats-package.relationships+xml';

/**
 * Content types each relationship type may target from one owner. External
 * targets are only hyperlinks, checked by `isDocxHyperlinkTarget`.
 */
type RelationshipVocabulary = ReadonlyMap<string, readonly string[]>;

/**
 * What a source-aware export does with a retained root part once it
 * regenerates the document: `carry` copies a part independent of the body,
 * `drop` omits a part and reports it unless a kept header or footer still
 * carries it, and `regenerate` marks the main document, whose rewrite
 * `source-rewritten` reports.
 */
type RootPartOnEdit = 'carry' | 'drop' | 'regenerate';

const ROOT_PARTS: ReadonlyMap<
  string,
  Readonly<{ contentTypes: readonly string[]; onEdit: RootPartOnEdit }>
> = new Map([
  [
    `${OFFICE_RELATIONSHIPS}/custom-properties`,
    {
      contentTypes: [
        'application/vnd.openxmlformats-officedocument.custom-properties+xml',
      ],
      onEdit: 'carry',
    },
  ],
  [
    `${OFFICE_RELATIONSHIPS}/extended-properties`,
    {
      contentTypes: [
        'application/vnd.openxmlformats-officedocument.extended-properties+xml',
      ],
      onEdit: 'drop',
    },
  ],
  [OFFICE_DOCUMENT, { contentTypes: [MAIN_DOCUMENT], onEdit: 'regenerate' }],
  [
    `${PACKAGE_RELATIONSHIPS}/metadata/core-properties`,
    {
      contentTypes: [
        'application/vnd.openxmlformats-package.core-properties+xml',
      ],
      onEdit: 'drop',
    },
  ],
  [
    `${PACKAGE_RELATIONSHIPS}/metadata/thumbnail`,
    { contentTypes: RASTER_TYPES, onEdit: 'drop' },
  ],
]);

const PACKAGE_VOCABULARY: RelationshipVocabulary = new Map(
  Array.from(ROOT_PARTS, ([type, { contentTypes }]) => [type, contentTypes])
);

const canonicalRelationshipType = (type: string): string =>
  type.startsWith(`${STRICT_RELATIONSHIPS_NS}/`)
    ? `${OFFICE_RELATIONSHIPS}/${type.slice(STRICT_RELATIONSHIPS_NS.length + 1)}`
    : type;

export const docxRootPartOnEdit = (type: string): RootPartOnEdit | undefined =>
  ROOT_PARTS.get(canonicalRelationshipType(type))?.onEdit;

const CONTENT_VOCABULARY: RelationshipVocabulary = new Map([
  [HYPERLINK, []],
  [`${OFFICE_RELATIONSHIPS}/image`, RASTER_TYPES],
]);

const CHART_CONTENT_TYPE =
  'application/vnd.openxmlformats-officedocument.drawingml.chart+xml';
const CHART_STYLE_CONTENT_TYPE = 'application/vnd.ms-office.chartstyle+xml';
const CHART_COLOR_STYLE_CONTENT_TYPE =
  'application/vnd.ms-office.chartcolorstyle+xml';
const DIAGRAM_DATA_CONTENT_TYPE =
  'application/vnd.openxmlformats-officedocument.drawingml.diagramData+xml';
const DIAGRAM_LAYOUT_CONTENT_TYPE =
  'application/vnd.openxmlformats-officedocument.drawingml.diagramLayout+xml';
const DIAGRAM_STYLE_CONTENT_TYPE =
  'application/vnd.openxmlformats-officedocument.drawingml.diagramStyle+xml';
const DIAGRAM_COLORS_CONTENT_TYPE =
  'application/vnd.openxmlformats-officedocument.drawingml.diagramColors+xml';

const CHART_VOCABULARY: RelationshipVocabulary = new Map([
  [HYPERLINK, []],
  [`${OFFICE_RELATIONSHIPS}/image`, RASTER_TYPES],
  [
    'http://schemas.microsoft.com/office/2011/relationships/chartStyle',
    [CHART_STYLE_CONTENT_TYPE],
  ],
  [
    'http://schemas.microsoft.com/office/2011/relationships/chartColorStyle',
    [CHART_COLOR_STYLE_CONTENT_TYPE],
  ],
]);

/**
 * What a source-aware export does with a retained main-document relationship
 * part once it regenerates the document: `regenerate` marks parts export owns
 * and rebuilds (not reported as dropped), `header-footer` marks parts carried
 * through section header/footer overlay, `body` marks body-level targets such
 * as hyperlinks/images, and `drop` marks unmodeled parts reported as dropped.
 */
export type MainPartOnEdit = 'body' | 'drop' | 'header-footer' | 'regenerate';

const MAIN_DOCUMENT_PARTS: ReadonlyMap<
  string,
  Readonly<{ contentTypes: readonly string[]; onEdit: MainPartOnEdit }>
> = new Map([
  [HYPERLINK, { contentTypes: [], onEdit: 'body' }],
  [
    `${OFFICE_RELATIONSHIPS}/image`,
    { contentTypes: RASTER_TYPES, onEdit: 'body' },
  ],
  [
    `${OFFICE_RELATIONSHIPS}/chart`,
    { contentTypes: [CHART_CONTENT_TYPE], onEdit: 'body' },
  ],
  [
    `${OFFICE_RELATIONSHIPS}/diagramColors`,
    { contentTypes: [DIAGRAM_COLORS_CONTENT_TYPE], onEdit: 'body' },
  ],
  [
    `${OFFICE_RELATIONSHIPS}/diagramData`,
    { contentTypes: [DIAGRAM_DATA_CONTENT_TYPE], onEdit: 'body' },
  ],
  [
    `${OFFICE_RELATIONSHIPS}/diagramLayout`,
    { contentTypes: [DIAGRAM_LAYOUT_CONTENT_TYPE], onEdit: 'body' },
  ],
  [
    `${OFFICE_RELATIONSHIPS}/diagramQuickStyle`,
    { contentTypes: [DIAGRAM_STYLE_CONTENT_TYPE], onEdit: 'body' },
  ],
  [
    `${OFFICE_RELATIONSHIPS}/comments`,
    { contentTypes: [`${WORDML}.comments+xml`], onEdit: 'regenerate' },
  ],
  [
    `${OFFICE_RELATIONSHIPS}/customXml`,
    { contentTypes: [CUSTOM_XML_ITEM], onEdit: 'regenerate' },
  ],
  [
    `${OFFICE_RELATIONSHIPS}/endnotes`,
    { contentTypes: [`${WORDML}.endnotes+xml`], onEdit: 'drop' },
  ],
  [
    `${OFFICE_RELATIONSHIPS}/fontTable`,
    { contentTypes: [`${WORDML}.fontTable+xml`], onEdit: 'regenerate' },
  ],
  [
    `${OFFICE_RELATIONSHIPS}/footer`,
    { contentTypes: [`${WORDML}.footer+xml`], onEdit: 'header-footer' },
  ],
  [
    `${OFFICE_RELATIONSHIPS}/footnotes`,
    { contentTypes: [`${WORDML}.footnotes+xml`], onEdit: 'regenerate' },
  ],
  [
    `${OFFICE_RELATIONSHIPS}/header`,
    { contentTypes: [`${WORDML}.header+xml`], onEdit: 'header-footer' },
  ],
  [
    `${OFFICE_RELATIONSHIPS}/numbering`,
    { contentTypes: [`${WORDML}.numbering+xml`], onEdit: 'regenerate' },
  ],
  [
    `${OFFICE_RELATIONSHIPS}/settings`,
    { contentTypes: [`${WORDML}.settings+xml`], onEdit: 'regenerate' },
  ],
  [
    `${OFFICE_RELATIONSHIPS}/styles`,
    { contentTypes: [`${WORDML}.styles+xml`], onEdit: 'regenerate' },
  ],
  [
    `${OFFICE_RELATIONSHIPS}/theme`,
    {
      contentTypes: ['application/vnd.openxmlformats-officedocument.theme+xml'],
      onEdit: 'regenerate',
    },
  ],
  [
    `${OFFICE_RELATIONSHIPS}/webSettings`,
    { contentTypes: [`${WORDML}.webSettings+xml`], onEdit: 'regenerate' },
  ],
  [
    'http://schemas.microsoft.com/office/2007/relationships/stylesWithEffects',
    {
      contentTypes: ['application/vnd.ms-word.stylesWithEffects+xml'],
      onEdit: 'regenerate',
    },
  ],
  // The comment family in both the writer's and Word's spellings.
  [
    'http://schemas.microsoft.com/office/2011/relationships/commentsExtended',
    {
      contentTypes: [
        `${WORDML}.commentsExtended+xml`,
        'application/vnd.ms-word.commentsExtended+xml',
      ],
      onEdit: 'regenerate',
    },
  ],
  [
    'http://schemas.microsoft.com/office/2011/relationships/people',
    { contentTypes: [`${WORDML}.people+xml`], onEdit: 'regenerate' },
  ],
  [
    'http://schemas.microsoft.com/office/2016/09/relationships/commentsIds',
    {
      contentTypes: [
        `${WORDML}.commentsIds+xml`,
        'application/vnd.ms-word.commentsIds+xml',
      ],
      onEdit: 'regenerate',
    },
  ],
  [
    'http://schemas.microsoft.com/office/2016/relationships/commentsIds',
    {
      contentTypes: [
        `${WORDML}.commentsIds+xml`,
        'application/vnd.ms-word.commentsIds+xml',
      ],
      onEdit: 'regenerate',
    },
  ],
  [
    'http://schemas.microsoft.com/office/2018/08/relationships/commentsExtensible',
    {
      contentTypes: [`${WORDML}.commentsExtensible+xml`],
      onEdit: 'regenerate',
    },
  ],
]);

const MAIN_DOCUMENT_VOCABULARY: RelationshipVocabulary = new Map(
  Array.from(MAIN_DOCUMENT_PARTS, ([type, { contentTypes }]) => [
    type,
    contentTypes,
  ])
);

export const docxMainPartOnEdit = (type: string): MainPartOnEdit | undefined =>
  MAIN_DOCUMENT_PARTS.get(canonicalRelationshipType(type))?.onEdit;

const RELATIONSHIPS_BY_OWNER: ReadonlyMap<string, RelationshipVocabulary> =
  new Map([
    [MAIN_DOCUMENT, MAIN_DOCUMENT_VOCABULARY],
    [CHART_CONTENT_TYPE, CHART_VOCABULARY],
    [DIAGRAM_DATA_CONTENT_TYPE, CONTENT_VOCABULARY],
    [
      CUSTOM_XML_ITEM,
      new Map([
        [
          `${OFFICE_RELATIONSHIPS}/customXmlProps`,
          [
            'application/vnd.openxmlformats-officedocument.customXmlProperties+xml',
          ],
        ],
      ]),
    ],
    [`${WORDML}.comments+xml`, CONTENT_VOCABULARY],
    [`${WORDML}.endnotes+xml`, CONTENT_VOCABULARY],
    [`${WORDML}.footer+xml`, CONTENT_VOCABULARY],
    [`${WORDML}.footnotes+xml`, CONTENT_VOCABULARY],
    [`${WORDML}.header+xml`, CONTENT_VOCABULARY],
  ]);

const NO_RELATIONSHIPS: RelationshipVocabulary = new Map();

type SourceViolationInit = Omit<DocxSourceViolation, 'part'>;

const violation = (
  part: string,
  { detail, feature }: SourceViolationInit
): DocxSourceViolation =>
  Object.freeze({ ...(detail ? { detail } : {}), feature, part });

const relationshipName = (type: string) => type.split('/').at(-1) ?? type;

// XML the bounded reader admitted can still fail DOM parsing; that part is
// unverified rather than an import failure.
const parseOrNull = <T>(parse: () => T): T | null => {
  try {
    return parse();
  } catch {
    return null;
  }
};

const wordAttribute = (tag: SaxesTagNS, local: string) =>
  Object.values(tag.attributes).find(
    (attribute) => isWordNamespace(attribute.uri) && attribute.local === local
  )?.value;

/** Collects the first non-passive markup of one XML part during its SAX pass. */
export const createDocxMarkupInspector = (part: string) => {
  const isReviewPart = isCustomXmlItem(part);
  const namespaces = isReviewPart ? REVIEW_PART_NAMESPACES : PASSIVE_NAMESPACES;
  let first: DocxSourceViolation | null = null;
  let reviewElements = 0;
  const nonHyperlinkRelIds = new Set<string>();
  // Complex fields nest; each frame collects its own instruction text.
  const fields: Array<{ instruction: string; open: boolean }> = [];
  let instructionDepth = 0;
  const fail = (init: SourceViolationInit) => {
    first ??= violation(part, init);
  };
  const checkInstruction = (instruction: string) => {
    const issue = checkFieldInstruction(instruction);

    if (issue) fail(issue);
  };
  const openField = (tag: SaxesTagNS) => {
    const type = wordAttribute(tag, 'fldCharType');
    const field = fields.at(-1);

    if (type === 'begin') {
      fields.push({ instruction: '', open: true });
    } else if (type === 'separate' && field?.open) {
      field.open = false;
      checkInstruction(field.instruction);
    } else if (type === 'end' && field) {
      fields.pop();
      if (field.open) checkInstruction(field.instruction);
    } else {
      fail({ feature: 'field-instruction' });
    }
  };

  return {
    close(tag: SaxesTagNS) {
      if (
        instructionDepth > 0 &&
        isWordNamespace(tag.uri) &&
        (tag.local === 'instrText' || tag.local === 'delInstrText')
      ) {
        instructionDepth -= 1;
      }
    },
    comment() {
      if (isReviewPart) {
        fail({ detail: 'comment', feature: 'markup' });
      }
    },
    finish() {
      if (fields.length > 0) fail({ feature: 'field-instruction' });

      return first;
    },
    nonHyperlinkRelIds(): ReadonlySet<string> {
      return nonHyperlinkRelIds;
    },
    open(tag: SaxesTagNS) {
      const isAllowedHyperlinkElement =
        (isWordNamespace(tag.uri) && tag.local === 'hyperlink') ||
        (isDrawingMlNamespace(tag.uri) &&
          (tag.local === 'hlinkClick' || tag.local === 'hlinkHover'));

      for (const attribute of Object.values(tag.attributes)) {
        if (
          attribute.uri === RELATIONSHIPS_NS ||
          attribute.uri === STRICT_RELATIONSHIPS_NS
        ) {
          if (attribute.local === 'link') {
            fail({ detail: tag.local, feature: 'resource-url' });
          }
          if (!isAllowedHyperlinkElement && attribute.value) {
            nonHyperlinkRelIds.add(attribute.value);
          }
        }
      }
      if (first) return;
      if (!namespaces.has(tag.uri)) {
        fail({ detail: tag.uri || tag.name, feature: 'markup' });

        return;
      }
      if (isReviewPart) {
        reviewElements += 1;
        const hasExtraAttr = Object.values(tag.attributes).some(
          (attribute) =>
            attribute.uri !== XMLNS &&
            attribute.name !== 'xmlns' &&
            attribute.prefix !== 'xmlns'
        );

        if (reviewElements > 1 || tag.local !== 'review' || hasExtraAttr) {
          fail({ detail: tag.local, feature: 'markup' });
        }

        return;
      }
      if (ACTIVE_ELEMENTS.get(canonicalNamespace(tag.uri))?.has(tag.local)) {
        fail({ detail: tag.local, feature: 'active-content' });

        return;
      }
      if (
        VML_NAMESPACES.has(tag.uri) &&
        Object.values(tag.attributes).some(
          (attribute) =>
            attribute.uri !== XMLNS && VML_URL_ATTRIBUTES.has(attribute.local)
        )
      ) {
        fail({ detail: tag.local, feature: 'resource-url' });

        return;
      }
      if (!isWordNamespace(tag.uri)) return;
      if (tag.local === 'fldSimple') {
        checkInstruction(wordAttribute(tag, 'instr') ?? '');
      } else if (tag.local === 'fldChar') {
        openField(tag);
      } else if (tag.local === 'instrText' || tag.local === 'delInstrText') {
        if (fields.at(-1)?.open) instructionDepth += 1;
        else fail({ feature: 'field-instruction' });
      }
    },
    processingInstruction() {
      fail({ feature: 'processing-instruction' });
    },
    text(text: string) {
      const field = fields.at(-1);

      if (instructionDepth > 0 && field?.open) field.instruction += text;
    },
  };
};

/**
 * Check that every package part, content type, relationship and inspected
 * markup belongs to the closed passive vocabulary exact reuse admits.
 */
export const findDocxSourceViolations = (
  pkg: BoundedDocxPackage
): readonly DocxSourceViolation[] => {
  const violations: DocxSourceViolation[] = [];

  if (pkg.hasUninspectedZipMetadata) {
    violations.push(
      violation(pkg.mainDocumentPart, { feature: 'zip-metadata' })
    );
  }
  const contentTypesSource = pkg.entries.get('[Content_Types].xml');
  const contentTypes =
    contentTypesSource &&
    parseOrNull(() => readContentTypes(contentTypesSource));

  if (!contentTypes) {
    return Object.freeze([
      ...violations,
      violation('[Content_Types].xml', { feature: 'part' }),
    ]);
  }
  const reached = new Set(['[Content_Types].xml']);
  const owners: Array<
    Readonly<{ part: string; vocabulary: RelationshipVocabulary }>
  > = [{ part: '', vocabulary: PACKAGE_VOCABULARY }];
  let mainDocuments = 0;
  let reviewCustomXmlParts = 0;
  const rootRelationshipCounts = new Map<string, number>();

  for (const owner of owners) {
    const relationshipsPart = relationshipPartFor(owner.part);

    if (!pkg.entries.has(relationshipsPart)) continue;
    reached.add(relationshipsPart);
    if (
      contentTypeFor(contentTypes, relationshipsPart) !==
      RELATIONSHIPS_CONTENT_TYPE
    ) {
      violations.push(violation(relationshipsPart, { feature: 'part' }));
    }
    const relationships = parseOrNull(() =>
      readRelationships(pkg.entries, owner.part)
    );

    if (!relationships) {
      violations.push(violation(relationshipsPart, { feature: 'part' }));
      continue;
    }
    for (const relationship of relationships) {
      const canonicalType = canonicalRelationshipType(relationship.type);
      const detail = relationshipName(canonicalType);
      const targetTypes = owner.vocabulary.get(canonicalType);

      if (relationship.external) {
        const nonHyperlinkIds = pkg.xmlNonHyperlinkRelIds.get(owner.part);

        if (
          !targetTypes ||
          canonicalType !== HYPERLINK ||
          !isDocxHyperlinkTarget(relationship.target) ||
          nonHyperlinkIds?.has(relationship.id)
        ) {
          violations.push(
            violation(relationshipsPart, {
              detail,
              feature: 'external-relationship',
            })
          );
        }
        continue;
      }
      const target = relationship.targetPart;

      if (!targetTypes || !target || !pkg.entries.has(target)) {
        violations.push(
          violation(relationshipsPart, { detail, feature: 'relationship' })
        );
        continue;
      }
      const contentType = contentTypeFor(contentTypes, target);

      if (!contentType || !targetTypes.includes(contentType)) {
        violations.push(
          violation(target, { detail: contentType, feature: 'part' })
        );
        continue;
      }
      if (canonicalType === `${OFFICE_RELATIONSHIPS}/customXml`) {
        if (!isCustomXmlItem(target)) {
          violations.push(
            violation(target, { detail: contentType, feature: 'part' })
          );
          continue;
        }
        reviewCustomXmlParts += 1;
        if (reviewCustomXmlParts > 1) {
          violations.push(
            violation(relationshipsPart, { detail, feature: 'relationship' })
          );
        }
      }
      if (canonicalType === OFFICE_DOCUMENT) {
        mainDocuments += 1;
      } else if (owner.part === '') {
        const count = (rootRelationshipCounts.get(canonicalType) ?? 0) + 1;

        rootRelationshipCounts.set(canonicalType, count);
        if (count > 1) {
          violations.push(
            violation(relationshipsPart, { detail, feature: 'relationship' })
          );
        }
      }
      const raster = RASTER_SIGNATURES.get(contentType);

      if (raster && !raster(pkg.entries.get(target) ?? new Uint8Array())) {
        violations.push(violation(target, { feature: 'raster' }));
      }
      if (reached.has(target)) continue;
      reached.add(target);
      owners.push({
        part: target,
        vocabulary: RELATIONSHIPS_BY_OWNER.get(contentType) ?? NO_RELATIONSHIPS,
      });
    }
  }
  if (mainDocuments !== 1) {
    violations.push(violation('_rels/.rels', { feature: 'main-document' }));
  }

  for (const part of pkg.entries.keys()) {
    const contentType = contentTypeFor(contentTypes, part);
    const markup = pkg.xmlVocabulary.get(part);

    if (!reached.has(part)) {
      violations.push(
        violation(part, { detail: contentType, feature: 'part' })
      );
    } else if (markup) {
      violations.push(markup);
    } else if (
      !RASTER_SIGNATURES.has(contentType ?? '') &&
      (markup === undefined ||
        !(
          part.toLowerCase().endsWith('.xml') ||
          part.toLowerCase().endsWith('.rels')
        ))
    ) {
      // An XML part must be both inspected and stored under an .xml or .rels name.
      violations.push(
        violation(part, { detail: contentType, feature: 'part' })
      );
    }
  }

  return Object.freeze(violations);
};
