import type { SaxesTagNS } from 'saxes';

import { decideUrl } from '../../internal/utils/urlPolicy';
import type { BoundedDocxPackage } from './docxPackage';
import {
  contentTypeFor,
  readContentTypes,
  readRelationships,
  relationshipPartFor,
} from './packageParts';
import { isCustomXmlItem, REVIEW_PART_NAMESPACE } from './reviewPart';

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
const DRAWINGML = 'http://schemas.openxmlformats.org/drawingml/2006/main';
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
const CUSTOM_XML_ITEM = 'application/xml';

// Element namespaces of the writer, its comment parts as Word writes them, the
// source-preservation fixtures and the licensed Word corpus. Markup in any other
// namespace is unverified.
const PASSIVE_NAMESPACES: ReadonlySet<string> = new Set([
  'http://purl.org/dc/dcmitype/',
  'http://purl.org/dc/elements/1.1/',
  'http://purl.org/dc/terms/',
  'http://schemas.microsoft.com/office/thememl/2012/main',
  'http://schemas.microsoft.com/office/word/2010/wordml',
  'http://schemas.microsoft.com/office/word/2010/wordprocessingShape',
  'http://schemas.microsoft.com/office/word/2012/wordml',
  'http://schemas.microsoft.com/office/word/2016/wordml/cid',
  'http://schemas.microsoft.com/office/word/2018/wordml/cex',
  'http://schemas.openxmlformats.org/drawingml/2006/main',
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
// schemas, subdocuments, frames, mail-merge data and XSLT. Macro projects are
// parts, so the relationship vocabulary refuses them.
const ACTIVE_ELEMENTS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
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

// The writer's page-number field is the only recognized instruction.
const RECOGNIZED_FIELDS: ReadonlySet<string> = new Set(['PAGE']);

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

/**
 * Word opens a hyperlink target without a document base, so the target must be
 * absolute and meet the shared navigation floor.
 */
export const isDocxHyperlinkTarget = (target: string) => {
  const decision = decideUrl('navigation', target);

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

export const docxRootPartOnEdit = (type: string): RootPartOnEdit | undefined =>
  ROOT_PARTS.get(type)?.onEdit;

const CONTENT_VOCABULARY: RelationshipVocabulary = new Map([
  [HYPERLINK, []],
  [`${OFFICE_RELATIONSHIPS}/image`, RASTER_TYPES],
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
  MAIN_DOCUMENT_PARTS.get(type)?.onEdit;

const RELATIONSHIPS_BY_OWNER: ReadonlyMap<string, RelationshipVocabulary> =
  new Map([
    [MAIN_DOCUMENT, MAIN_DOCUMENT_VOCABULARY],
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
    (attribute) => attribute.uri === WORD && attribute.local === local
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
    const normalized = instruction.trim();

    if (!RECOGNIZED_FIELDS.has(normalized)) {
      fail({
        detail: normalized.split(/\s+/, 1)[0] || 'empty',
        feature: 'field-instruction',
      });
    }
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
        tag.uri === WORD &&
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
        (tag.uri === WORD && tag.local === 'hyperlink') ||
        (tag.uri === DRAWINGML &&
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
      if (ACTIVE_ELEMENTS.get(tag.uri)?.has(tag.local)) {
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
      if (tag.uri !== WORD) return;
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
      const detail = relationshipName(relationship.type);
      const targetTypes = owner.vocabulary.get(relationship.type);

      if (relationship.external) {
        const nonHyperlinkIds = pkg.xmlNonHyperlinkRelIds.get(owner.part);

        if (
          !targetTypes ||
          relationship.type !== HYPERLINK ||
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
      if (relationship.type === `${OFFICE_RELATIONSHIPS}/customXml`) {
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
      if (relationship.type === OFFICE_DOCUMENT) {
        mainDocuments += 1;
      } else if (owner.part === '') {
        const count = (rootRelationshipCounts.get(relationship.type) ?? 0) + 1;

        rootRelationshipCounts.set(relationship.type, count);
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
