import { decideUrl } from './listAndTableHelpers.internal';
import {
  RELATIONSHIPS_NAMESPACE,
  STRICT_RELATIONSHIPS_NAMESPACE,
} from './xmlTree';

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

/** Describe a violation as "<part> <reason> (<detail>)" for diagnostics. */
export const describeDocxSourceViolation = ({
  detail,
  feature,
  part,
}: DocxSourceViolation) =>
  `${part} ${VIOLATION_PHRASES[feature]}${detail ? ` (${detail})` : ''}`;

export const violation = (
  part: string,
  { detail, feature }: SourceViolationInit
): DocxSourceViolation =>
  Object.freeze({ ...(detail ? { detail } : {}), feature, part });

const CUSTOM_XML_ITEM = 'application/xml';

const ascii = (value: string) => Array.from(value, (c) => c.charCodeAt(0));
const hasBytes = (
  bytes: Uint8Array,
  offset: number,
  expected: readonly number[]
) => expected.every((value, index) => bytes[offset + index] === value);

export const RASTER_SIGNATURES: ReadonlyMap<
  string,
  (bytes: Uint8Array) => boolean
> = new Map([
  [
    'image/avif',
    (bytes) =>
      hasBytes(bytes, 4, ascii('ftyp')) &&
      (hasBytes(bytes, 8, ascii('avif')) || hasBytes(bytes, 8, ascii('avis'))),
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

export const HYPERLINK = `${RELATIONSHIPS_NAMESPACE}/hyperlink`;
const PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OOX = 'application/vnd.openxmlformats-officedocument';
const WORDML = `${OOX}.wordprocessingml`;
const MAIN_DOCUMENT = `${WORDML}.document.main+xml`;
const CHART_CT = `${OOX}.drawingml.chart+xml`;
const DIAGRAM_DATA_CT = `${OOX}.drawingml.diagramData+xml`;
export const OFFICE_DOCUMENT = `${RELATIONSHIPS_NAMESPACE}/officeDocument`;
export const RELATIONSHIPS_CONTENT_TYPE =
  'application/vnd.openxmlformats-package.relationships+xml';

export type RelationshipVocabulary = ReadonlyMap<string, readonly string[]>;
type RootPartOnEdit = 'carry' | 'drop' | 'regenerate';
type MainPartOnEdit = 'body' | 'drop' | 'header-footer' | 'regenerate';

const MS_OFFICE_REL = 'http://schemas.microsoft.com/office';

const ROOT_ENTRIES: ReadonlyArray<
  readonly [string, readonly string[], RootPartOnEdit]
> = [
  [
    `${RELATIONSHIPS_NAMESPACE}/custom-properties`,
    [`${OOX}.custom-properties+xml`],
    'carry',
  ],
  [
    `${RELATIONSHIPS_NAMESPACE}/extended-properties`,
    [`${OOX}.extended-properties+xml`],
    'drop',
  ],
  [OFFICE_DOCUMENT, [MAIN_DOCUMENT], 'regenerate'],
  [
    `${PKG_REL}/metadata/core-properties`,
    ['application/vnd.openxmlformats-package.core-properties+xml'],
    'drop',
  ],
  [`${PKG_REL}/metadata/thumbnail`, RASTER_TYPES, 'drop'],
];

const ROOT_ON_EDIT: ReadonlyMap<string, RootPartOnEdit> = new Map(
  ROOT_ENTRIES.map(([type, , action]) => [type, action])
);

export const PACKAGE_VOCABULARY: RelationshipVocabulary = new Map(
  ROOT_ENTRIES.map(([type, cts]) => [type, cts])
);

export const canonicalRelationshipType = (type: string): string =>
  type.startsWith(`${STRICT_RELATIONSHIPS_NAMESPACE}/`)
    ? `${RELATIONSHIPS_NAMESPACE}/${type.slice(STRICT_RELATIONSHIPS_NAMESPACE.length + 1)}`
    : type;

export const docxRootPartOnEdit = (type: string): RootPartOnEdit | undefined =>
  ROOT_ON_EDIT.get(canonicalRelationshipType(type));

const CONTENT_VOCABULARY: RelationshipVocabulary = new Map([
  [HYPERLINK, []],
  [`${RELATIONSHIPS_NAMESPACE}/image`, RASTER_TYPES],
]);

const CHART_VOCABULARY: RelationshipVocabulary = new Map([
  ...CONTENT_VOCABULARY,
  [
    `${MS_OFFICE_REL}/2011/relationships/chartStyle`,
    ['application/vnd.ms-office.chartstyle+xml'],
  ],
  [
    `${MS_OFFICE_REL}/2011/relationships/chartColorStyle`,
    ['application/vnd.ms-office.chartcolorstyle+xml'],
  ],
]);

const COMMENTS_IDS_CTS = [
  `${WORDML}.commentsIds+xml`,
  'application/vnd.ms-word.commentsIds+xml',
];

const MAIN_ENTRIES: ReadonlyArray<
  readonly [string, readonly string[], MainPartOnEdit]
> = [
  [HYPERLINK, [], 'body'],
  [`${RELATIONSHIPS_NAMESPACE}/image`, RASTER_TYPES, 'body'],
  [`${RELATIONSHIPS_NAMESPACE}/chart`, [CHART_CT], 'body'],
  [
    `${RELATIONSHIPS_NAMESPACE}/diagramColors`,
    [`${OOX}.drawingml.diagramColors+xml`],
    'body',
  ],
  [`${RELATIONSHIPS_NAMESPACE}/diagramData`, [DIAGRAM_DATA_CT], 'body'],
  [
    `${RELATIONSHIPS_NAMESPACE}/diagramLayout`,
    [`${OOX}.drawingml.diagramLayout+xml`],
    'body',
  ],
  [
    `${RELATIONSHIPS_NAMESPACE}/diagramQuickStyle`,
    [`${OOX}.drawingml.diagramStyle+xml`],
    'body',
  ],
  [
    `${RELATIONSHIPS_NAMESPACE}/comments`,
    [`${WORDML}.comments+xml`],
    'regenerate',
  ],
  [`${RELATIONSHIPS_NAMESPACE}/customXml`, [CUSTOM_XML_ITEM], 'regenerate'],
  [`${RELATIONSHIPS_NAMESPACE}/endnotes`, [`${WORDML}.endnotes+xml`], 'drop'],
  [
    `${RELATIONSHIPS_NAMESPACE}/fontTable`,
    [`${WORDML}.fontTable+xml`],
    'regenerate',
  ],
  [
    `${RELATIONSHIPS_NAMESPACE}/footer`,
    [`${WORDML}.footer+xml`],
    'header-footer',
  ],
  [
    `${RELATIONSHIPS_NAMESPACE}/footnotes`,
    [`${WORDML}.footnotes+xml`],
    'regenerate',
  ],
  [
    `${RELATIONSHIPS_NAMESPACE}/header`,
    [`${WORDML}.header+xml`],
    'header-footer',
  ],
  [
    `${RELATIONSHIPS_NAMESPACE}/numbering`,
    [`${WORDML}.numbering+xml`],
    'regenerate',
  ],
  [
    `${RELATIONSHIPS_NAMESPACE}/settings`,
    [`${WORDML}.settings+xml`],
    'regenerate',
  ],
  [`${RELATIONSHIPS_NAMESPACE}/styles`, [`${WORDML}.styles+xml`], 'regenerate'],
  [`${RELATIONSHIPS_NAMESPACE}/theme`, [`${OOX}.theme+xml`], 'regenerate'],
  [
    `${RELATIONSHIPS_NAMESPACE}/webSettings`,
    [`${WORDML}.webSettings+xml`],
    'regenerate',
  ],
  [
    `${MS_OFFICE_REL}/2007/relationships/stylesWithEffects`,
    ['application/vnd.ms-word.stylesWithEffects+xml'],
    'regenerate',
  ],
  [
    `${MS_OFFICE_REL}/2011/relationships/commentsExtended`,
    [
      `${WORDML}.commentsExtended+xml`,
      'application/vnd.ms-word.commentsExtended+xml',
    ],
    'regenerate',
  ],
  [
    `${MS_OFFICE_REL}/2011/relationships/people`,
    [`${WORDML}.people+xml`],
    'regenerate',
  ],
  [
    `${MS_OFFICE_REL}/2016/09/relationships/commentsIds`,
    COMMENTS_IDS_CTS,
    'regenerate',
  ],
  [
    `${MS_OFFICE_REL}/2016/relationships/commentsIds`,
    COMMENTS_IDS_CTS,
    'regenerate',
  ],
  [
    `${MS_OFFICE_REL}/2018/08/relationships/commentsExtensible`,
    [`${WORDML}.commentsExtensible+xml`],
    'regenerate',
  ],
];

const MAIN_ON_EDIT: ReadonlyMap<string, MainPartOnEdit> = new Map(
  MAIN_ENTRIES.map(([type, , action]) => [type, action])
);

const MAIN_VOCABULARY: RelationshipVocabulary = new Map(
  MAIN_ENTRIES.map(([type, cts]) => [type, cts])
);

export const docxMainPartOnEdit = (type: string): MainPartOnEdit | undefined =>
  MAIN_ON_EDIT.get(canonicalRelationshipType(type));

export const RELATIONSHIPS_BY_OWNER: ReadonlyMap<
  string,
  RelationshipVocabulary
> = new Map([
  [MAIN_DOCUMENT, MAIN_VOCABULARY],
  [CHART_CT, CHART_VOCABULARY],
  [DIAGRAM_DATA_CT, CONTENT_VOCABULARY],
  [
    CUSTOM_XML_ITEM,
    new Map([
      [
        `${RELATIONSHIPS_NAMESPACE}/customXmlProps`,
        [`${OOX}.customXmlProperties+xml`],
      ],
    ]),
  ],
  [`${WORDML}.comments+xml`, CONTENT_VOCABULARY],
  [`${WORDML}.endnotes+xml`, CONTENT_VOCABULARY],
  [`${WORDML}.footer+xml`, CONTENT_VOCABULARY],
  [`${WORDML}.footnotes+xml`, CONTENT_VOCABULARY],
  [`${WORDML}.header+xml`, CONTENT_VOCABULARY],
]);

export const NO_RELATIONSHIPS: RelationshipVocabulary = new Map();
