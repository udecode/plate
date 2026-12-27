import type { DocxDiagnostic } from './types';
import {
  el,
  NS,
  xmlDocument,
  STRICT_RELATIONSHIPS_NAMESPACE,
  RELATIONSHIPS_NAMESPACE,
  XMLNS_NAMESPACE,
  parseXmlTree,
  xmlAppendChild,
  xmlAttr,
  xmlCreateElement,
  xmlElements,
  xmlGetAttribute,
  xmlSetAttribute,
  type XmlDocument,
  type XmlElement,
} from './xmlTree';

export type DocxRelationship = Readonly<{
  external: boolean;
  id: string;
  target: string;
  targetPart: string | null;
  type: string;
}>;

export type DocxContentTypeIndex = Readonly<{
  defaults: ReadonlyMap<string, string>;
  document: XmlDocument;
  overrides: ReadonlyMap<string, string>;
}>;

const xmlTextDecoder = new TextDecoder();
const xmlTextEncoder = new TextEncoder();

export const decodeXml = (source: Uint8Array) => xmlTextDecoder.decode(source);

export const encodeXml = (source: string) => xmlTextEncoder.encode(source);

export const relationshipPartFor = (part: string) => {
  if (part === '') return '_rels/.rels';
  const separator = part.lastIndexOf('/');
  const directory = separator === -1 ? '' : part.slice(0, separator + 1);
  const filename = part.slice(separator + 1);

  return `${directory}_rels/${filename}.rels`;
};

const resolveTarget = (owner: string, target: string): string | null => {
  if (
    target.includes('\\') ||
    /%(?:00|2f|5c)/i.test(target) ||
    target.includes('?') ||
    target.includes('#')
  ) {
    return null;
  }
  let decoded: string;

  try {
    decoded = decodeURIComponent(target);
  } catch {
    return null;
  }
  const path = decoded.startsWith('/') ? [] : owner.split('/').slice(0, -1);

  for (const segment of decoded.replace(/^\/+/, '').split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      if (path.length === 0) return null;
      path.pop();
    } else {
      path.push(segment);
    }
  }

  return path.length > 0 ? path.join('/') : null;
};

export const findEntryKey = (
  entries: ReadonlyMap<string, Uint8Array>,
  target: string
): string | undefined => {
  if (entries.has(target)) return target;
  const lower = target.toLowerCase();
  for (const key of entries.keys()) {
    if (key.toLowerCase() === lower) return key;
  }
  return undefined;
};

export const getEntryCaseInsensitive = (
  entries: ReadonlyMap<string, Uint8Array>,
  target: string
): Uint8Array | undefined => {
  const direct = entries.get(target);
  if (direct !== undefined) return direct;
  const key = findEntryKey(entries, target);
  return key !== undefined ? entries.get(key) : undefined;
};

/** Read the relationships a part owns; the package root is the empty part. */
export const readRelationships = (
  entries: ReadonlyMap<string, Uint8Array>,
  owner: string
): readonly DocxRelationship[] => {
  const source = getEntryCaseInsensitive(entries, relationshipPartFor(owner));

  if (!source) return Object.freeze([]);
  return entries instanceof DocxParts
    ? entries.relationships(owner, source)
    : parseRelationships(owner, source);
};
const parseRelationships = (owner: string, source: Uint8Array) => {
  const document = parseXmlTree(decodeXml(source));

  return Object.freeze(
    xmlElements(document)
      .filter((element) => element.local === 'Relationship')
      .map((element) => {
        const target = xmlGetAttribute(element, 'Target') ?? '';
        const external =
          xmlGetAttribute(element, 'TargetMode')?.toLowerCase() === 'external';

        return Object.freeze({
          external,
          id: xmlGetAttribute(element, 'Id') ?? '',
          target,
          targetPart: external ? null : resolveTarget(owner, target),
          type: xmlGetAttribute(element, 'Type') ?? '',
        });
      })
  );
};

export const readContentTypes = (source: Uint8Array): DocxContentTypeIndex => {
  const document = parseXmlTree(decodeXml(source));
  const defaults = new Map<string, string>();
  const overrides = new Map<string, string>();

  for (const element of xmlElements(document)) {
    const contentType = xmlGetAttribute(element, 'ContentType');

    if (!contentType) continue;
    if (element.local === 'Default') {
      const extension = xmlGetAttribute(element, 'Extension');

      if (extension) defaults.set(extension.toLowerCase(), contentType);
    } else if (element.local === 'Override') {
      const part = xmlGetAttribute(element, 'PartName')?.replace(/^\//, '');

      if (part) overrides.set(part.toLowerCase(), contentType);
    }
  }

  return Object.freeze({ defaults, document, overrides });
};

export const contentTypeFor = (index: DocxContentTypeIndex, part: string) => {
  const override = index.overrides.get(part.toLowerCase());

  if (override) return override;
  const extension = part.includes('.') ? part.split('.').at(-1) : undefined;

  return extension ? index.defaults.get(extension.toLowerCase()) : undefined;
};
export const PACKAGE_RELATIONSHIPS_NAMESPACE =
  'http://schemas.openxmlformats.org/package/2006/relationships';
export const HYPERLINK_RELATIONSHIP = `${RELATIONSHIPS_NAMESPACE}/hyperlink`;
export const CUSTOM_PROPERTIES_RELATIONSHIP = `${RELATIONSHIPS_NAMESPACE}/custom-properties`;

export const relTypeLocal = (type: string): string => {
  const slash = type.lastIndexOf('/');

  return slash !== -1
    ? type.slice(slash + 1).toLowerCase()
    : type.toLowerCase();
};

export const activePart = (part: string): boolean =>
  /(?:^|\/)(?:_xmlsignatures|activex|controls|embeddings)(?:\/|$)/i.test(
    part
  ) || /(?:vbaproject|oleobject|macros?)(?:\.|\/|$)/i.test(part);

export const activeClaim = (value: string): boolean =>
  /(?:digital-signature|vbaproject|macroenabled|activex|oleobject|\/control(?:s|\/|$))/i.test(
    value
  );

type OmissionReason = Extract<
  DocxDiagnostic,
  { code: 'source-part-omitted' }
>['reason'];

const omissionDiagnostic = (
  part: string,
  reason: OmissionReason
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

export const sourceUnavailableOverlayDiagnostic = (): DocxDiagnostic => ({
  code: 'source-unavailable',
  message:
    'The retained DOCX source could not be safely overlaid; the document was generated from editor content.',
  reason: 'invalid',
  severity: 'warning',
});

export const createOmissionDiagnoser = (): Readonly<{
  diagnose: (part: string, reason: OmissionReason) => void;
  diagnostics: DocxDiagnostic[];
}> => {
  const diagnostics: DocxDiagnostic[] = [];
  const diagnosed = new Set<string>();

  return {
    diagnose: (part, reason) => {
      const key = `${reason}:${part}`;

      if (diagnosed.has(key)) return;
      diagnosed.add(key);
      diagnostics.push(omissionDiagnostic(part, reason));
    },
    diagnostics,
  };
};

export const collectUsedRelationshipIds = (
  document: XmlDocument
): Set<string> =>
  new Set(
    xmlElements(document)
      .filter((element) => element.local === 'Relationship')
      .map((element) => xmlGetAttribute(element, 'Id'))
      .filter((id): id is string => Boolean(id))
  );

export const nextRelationshipId = (
  usedIds: Set<string>,
  prefix = 'rIdSource'
): string => {
  let index = 1;

  while (usedIds.has(`${prefix}${index}`)) index += 1;
  const id = `${prefix}${index}`;

  usedIds.add(id);

  return id;
};

export const nextDocumentRelationshipId = (
  document: XmlDocument,
  prefix = 'rIdSource'
): string => nextRelationshipId(collectUsedRelationshipIds(document), prefix);

export const relativeTargetFrom = (
  fromPart: string,
  targetPart: string
): string => {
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

export const appendRelationshipElement = (
  root: XmlElement,
  rel: Readonly<{
    id: string;
    target: string;
    targetMode?: 'External' | 'Internal';
    type: string;
  }>
): void => {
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

export const unionRootNamespaces = (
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
export const parseOptionalXml = (
  entries: ReadonlyMap<string, Uint8Array>,
  part: string | undefined
): XmlDocument | undefined => {
  if (!part) return undefined;
  const bytes = getEntryCaseInsensitive(entries, part);

  if (!bytes) return undefined;
  try {
    return parseXmlTree(decodeXml(bytes));
  } catch {
    return undefined;
  }
};

const officeExtensions: Readonly<Record<string, string>> = {
  commentsExtended: '2011',
  commentsExtensible: '2018/08',
  commentsIds: '2016/09',
  people: '2011',
};
const officeType = (part: string) =>
  officeExtensions[part]
    ? `http://schemas.microsoft.com/office/${officeExtensions[part]}/relationships/${part}`
    : `${RELATIONSHIPS_NAMESPACE}/${part}`;

const matchesType = (type: string, part: string) =>
  type === officeType(part) ||
  (!officeExtensions[part] &&
    type === `${STRICT_RELATIONSHIPS_NAMESPACE}/${part}`) ||
  (part === 'commentsIds' &&
    type ===
      'http://schemas.microsoft.com/office/2016/relationships/commentsIds');

export type ResolvedDocxParts = ReturnType<typeof resolveDocxPackageParts>;

const safeReadRelationships = (
  entries: ReadonlyMap<string, Uint8Array>,
  owner: string
) => {
  try {
    return readRelationships(entries, owner);
  } catch {
    return [];
  }
};

export const resolveDocxPackageParts = (
  entries: ReadonlyMap<string, Uint8Array>,
  preferredMainPart?: string
) => {
  const first = (
    rels: readonly DocxRelationship[],
    name: string,
    fallback: string
  ) => {
    const target = rels.find(
      (r) => r.targetPart && matchesType(r.type, name)
    )?.targetPart;
    return (
      (target ? findEntryKey(entries, target) : undefined) ??
      findEntryKey(entries, fallback)
    );
  };
  const mainDocumentPart =
    (preferredMainPart
      ? findEntryKey(entries, preferredMainPart)
      : undefined) ??
    first(
      safeReadRelationships(entries, ''),
      'officeDocument',
      'word/document.xml'
    ) ??
    'word/document.xml';
  const rels = safeReadRelationships(entries, mainDocumentPart);
  const all = (name: string) => {
    const parts = new Set<string>();
    for (const rel of rels) {
      if (!rel.targetPart || !matchesType(rel.type, name)) continue;
      const key = findEntryKey(entries, rel.targetPart);
      if (key) parts.add(key);
    }
    return parts;
  };
  const headers = all('header');
  const footers = all('footer');
  // Inspect orphaned stories too. A malformed package can omit their relationships.
  for (const path of entries.keys()) {
    const lower = path.toLowerCase();
    if (lower.includes('/_rels/')) continue;
    if (lower.startsWith('word/header')) headers.add(path);
    else if (lower.startsWith('word/footer')) footers.add(path);
  }
  const part = (name: string) => first(rels, name, `word/${name}.xml`);
  return Object.freeze({
    commentsExtendedPart: part('commentsExtended'),
    commentsExtensiblePart: part('commentsExtensible'),
    commentsIdsPart: part('commentsIds'),
    commentsPart: part('comments'),
    endnotesPart: part('endnotes'),
    footnotesPart: part('footnotes'),
    numberingPart: part('numbering'),
    peoplePart: part('people'),
    stylesPart: part('styles'),
    mainDocumentPart,
    customXmlParts: Object.freeze([...all('customXml')]),
    footerParts: Object.freeze([...footers]),
    headerParts: Object.freeze([...headers]),
  });
};

export type PartImageRelationship = Readonly<{
  external: boolean;
  targetPart?: string;
}>;

export const storyRelationships = (
  entries: ReadonlyMap<string, Uint8Array>,
  part: string
) => {
  const hyperlinks = new Map<string, string>();
  const images = new Map<string, PartImageRelationship>();
  for (const {
    external,
    id,
    target,
    targetPart,
    type,
  } of safeReadRelationships(entries, part)) {
    if (!id) continue;
    if (matchesType(type, 'hyperlink') && target) hyperlinks.set(id, target);
    if (matchesType(type, 'image')) {
      images.set(
        id,
        Object.freeze({ external, ...(targetPart ? { targetPart } : {}) })
      );
    }
  }
  return { hyperlinks, images };
};
export const readPartHyperlinks = (
  entries: ReadonlyMap<string, Uint8Array>,
  part: string
) => storyRelationships(entries, part).hyperlinks;

type RelationshipEntry = Readonly<{
  id: string;
  target: string;
  targetMode?: 'External' | 'Internal';
  type: string;
}>;

export const buildRelationshipsXml = (
  rels: readonly RelationshipEntry[]
): string =>
  xmlDocument(
    el(
      'Relationships',
      { xmlns: PACKAGE_RELATIONSHIPS_NAMESPACE },
      rels.map((rel) =>
        el('Relationship', {
          Id: rel.id,
          Target: rel.target,
          TargetMode: rel.targetMode,
          Type: rel.type,
        })
      )
    )
  );

type ContentTypeOverride = Readonly<{
  contentType: string;
  partName: string;
}>;

const wordType = (part: string) =>
  `application/vnd.openxmlformats-officedocument.wordprocessingml.${part}+xml`;
const relationshipType =
  'application/vnd.openxmlformats-package.relationships+xml';
const fixedOverrides = () => [
  ['/_rels/.rels', relationshipType],
  ['/word/_rels/document.xml.rels', relationshipType],
  ['/word/document.xml', wordType('document.main')],
  ['/word/styles.xml', wordType('styles')],
  ['/word/numbering.xml', wordType('numbering')],
  [
    '/word/theme/theme1.xml',
    'application/vnd.openxmlformats-officedocument.theme+xml',
  ],
  ['/word/fontTable.xml', wordType('fontTable')],
  [
    '/docProps/core.xml',
    'application/vnd.openxmlformats-package.core-properties+xml',
  ],
  ['/word/settings.xml', wordType('settings')],
  ['/word/webSettings.xml', wordType('webSettings')],
];
const buildContentTypesXml = (extra: readonly ContentTypeOverride[]) =>
  xmlDocument(
    el(
      'Types',
      { xmlns: 'http://schemas.openxmlformats.org/package/2006/content-types' },
      [
        ...Object.entries({
          rels: relationshipType,
          bmp: 'image/bmp',
          gif: 'image/gif',
          jpeg: 'image/jpeg',
          png: 'image/png',
          xml: 'application/xml',
        }).map(([Extension, ContentType]) =>
          el('Default', { ContentType, Extension })
        ),
        ...fixedOverrides().map(([PartName, ContentType]) =>
          el('Override', { ContentType, PartName })
        ),
        ...extra.map(({ contentType, partName }) =>
          el('Override', { PartName: partName, ContentType: contentType })
        ),
      ]
    )
  );

export const createPartRelationships = (
  seeds?: Readonly<{
    commentRelIdOffset?: number;
    footnoteRelIdOffset?: number;
    partRelIdOffsets?: ReadonlyMap<string, number>;
    relIdOffset?: number;
  }>
) => {
  const documentRels: RelationshipEntry[] = [
    'numbering',
    'styles',
    'settings',
    'webSettings',
    'fontTable',
    'theme',
  ].map((name, i) => ({
    id: `rId${i + 1}`,
    target: name === 'theme' ? 'theme/theme1.xml' : `${name}.xml`,
    type: officeType(name),
  }));
  const commentRels: RelationshipEntry[] = [];
  const footnoteRels: RelationshipEntry[] = [];
  const partRels = new Map<string, RelationshipEntry[]>();
  const extraOverrides: ContentTypeOverride[] = [];
  const owners = new Map<string, RelationshipEntry[]>([
    ['document', documentRels],
    ['comments', commentRels],
    ['footnotes', footnoteRels],
  ]);
  const offsets = new Map([
    ['document', Math.max(6, seeds?.relIdOffset ?? 6)],
    ['comments', Math.max(0, seeds?.commentRelIdOffset ?? 0)],
    ['footnotes', Math.max(0, seeds?.footnoteRelIdOffset ?? 0)],
  ]);
  const addRel = (
    owner: string,
    type: string,
    target: string,
    targetMode?: 'External' | 'Internal'
  ) => {
    let list = owners.get(owner) ?? partRels.get(owner);
    if (!list) {
      list = [];
      partRels.set(owner, list);
    }
    const offset =
      offsets.get(owner) ??
      Math.max(0, seeds?.partRelIdOffsets?.get(owner.toLowerCase()) ?? 0);
    offsets.set(owner, offset + 1);
    const id = `rId${offset + 1}`;
    list.push({ id, target, targetMode, type });
    return id;
  };
  const registerWordType = (name: string, target: string) => {
    extraOverrides.push({
      contentType: wordType(name),
      partName: `/word/${target}`,
    });
  };
  const registerPageStory = (kind: 'header' | 'footer', target: string) => {
    registerWordType(kind, target);
    return addRel('document', officeType(kind), target, 'Internal');
  };
  const registerDocPart = (
    name:
      | 'comments'
      | 'commentsExtended'
      | 'commentsExtensible'
      | 'commentsIds'
      | 'footnotes'
      | 'people'
  ) => {
    const target = `${name}.xml`;
    documentRels.push({
      id: `rId${name[0].toUpperCase()}${name.slice(1)}`,
      target,
      type: officeType(name),
    });
    registerWordType(name, target);
  };
  return {
    addRel,
    commentRels,
    documentRels,
    extraOverrides,
    footnoteRels,
    partRels,
    registerDocPart,
    registerPageStory,
    registerWordType,
  };
};

export class DocxParts extends Map<string, Uint8Array> {
  readonly #relationships = new Map<
    string,
    { bytes: Uint8Array; rels: readonly DocxRelationship[] }
  >();
  relationships(owner: string, bytes: Uint8Array) {
    const cached = this.#relationships.get(owner);
    if (cached?.bytes === bytes) return cached.rels;
    const rels = parseRelationships(owner, bytes);
    this.#relationships.set(owner, { bytes, rels });
    return rels;
  }

  addPackageRoot(overrides: readonly ContentTypeOverride[]) {
    this.addXml('[Content_Types].xml', buildContentTypesXml(overrides));
    this.addRelationships('', [
      {
        id: 'rId1',
        target: 'word/document.xml',
        type: NS.officeDocumentRelation,
      },
      {
        id: 'rId2',
        target: 'docProps/core.xml',
        type: NS.corePropertiesRelation,
      },
    ]);
  }
  addStory(
    path: string,
    xml: string | undefined,
    rels: readonly RelationshipEntry[]
  ) {
    if (xml === undefined) return;
    this.addXml(path, xml);
    if (xml) this.addRelationships(path, rels);
  }
  addXml(path: string, xml: string | undefined) {
    if (xml !== undefined) this.set(path, encodeXml(xml));
  }
  addRelationships(owner: string, rels: readonly RelationshipEntry[]) {
    if (rels.length) {
      this.addXml(relationshipPartFor(owner), buildRelationshipsXml(rels));
    }
  }
}
