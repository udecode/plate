import type { DocxDiagnostic } from './types';
import {
  el,
  NS,
  parseXmlTree,
  RELATIONSHIPS_NAMESPACE,
  STRICT_RELATIONSHIPS_NAMESPACE,
  xmlAppendChild,
  xmlAttr,
  xmlCreateElement,
  xmlDocument,
  xmlElements,
  xmlGetAttribute,
  XMLNS_NAMESPACE,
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

const xmlDecoder = new TextDecoder();
const xmlEncoder = new TextEncoder();

export const decodeXml = (source: Uint8Array) => xmlDecoder.decode(source);
export const encodeXml = (source: string) => xmlEncoder.encode(source);

export const relationshipPartFor = (part: string) => {
  if (part === '') return '_rels/.rels';
  const sep = part.lastIndexOf('/');
  return `${sep === -1 ? '' : part.slice(0, sep + 1)}_rels/${part.slice(sep + 1)}.rels`;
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
  for (const seg of decoded.replace(/^\/+/, '').split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (path.length === 0) return null;
      path.pop();
    } else path.push(seg);
  }
  return path.length > 0 ? path.join('/') : null;
};

export const findEntryKey = (
  entries: ReadonlyMap<string, Uint8Array>,
  target: string
): string | undefined => {
  if (entries.has(target)) return target;
  const lower = target.toLowerCase();
  for (const key of entries.keys()) if (key.toLowerCase() === lower) return key;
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

const parseRelationships = (
  owner: string,
  source: Uint8Array,
  cachedDoc?: XmlDocument
) =>
  Object.freeze(
    xmlElements(cachedDoc ?? parseXmlTree(decodeXml(source)))
      .filter((e) => e.local === 'Relationship')
      .map((e) => {
        const target = xmlGetAttribute(e, 'Target') ?? '';
        const external =
          xmlGetAttribute(e, 'TargetMode')?.toLowerCase() === 'external';
        return Object.freeze({
          external,
          id: xmlGetAttribute(e, 'Id') ?? '',
          target,
          targetPart: external ? null : resolveTarget(owner, target),
          type: xmlGetAttribute(e, 'Type') ?? '',
        });
      })
  );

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

export const readContentTypes = (
  source: Uint8Array,
  cachedDoc?: XmlDocument
): DocxContentTypeIndex => {
  const document = cachedDoc ?? parseXmlTree(decodeXml(source));
  const defaults = new Map<string, string>();
  const overrides = new Map<string, string>();
  for (const e of xmlElements(document)) {
    const ct = xmlGetAttribute(e, 'ContentType');
    if (!ct) continue;
    if (e.local === 'Default') {
      const ext = xmlGetAttribute(e, 'Extension');
      if (ext) defaults.set(ext.toLowerCase(), ct);
    } else if (e.local === 'Override') {
      const part = xmlGetAttribute(e, 'PartName')?.replace(/^\//, '');
      if (part) overrides.set(part.toLowerCase(), ct);
    }
  }
  return Object.freeze({ defaults, document, overrides });
};

export const contentTypeFor = (index: DocxContentTypeIndex, part: string) => {
  const override = index.overrides.get(part.toLowerCase());
  if (override) return override;
  const ext = part.includes('.') ? part.split('.').at(-1) : undefined;
  return ext ? index.defaults.get(ext.toLowerCase()) : undefined;
};

export const PACKAGE_RELATIONSHIPS_NAMESPACE =
  'http://schemas.openxmlformats.org/package/2006/relationships';
export const HYPERLINK_RELATIONSHIP = `${RELATIONSHIPS_NAMESPACE}/hyperlink`;
export const CUSTOM_PROPERTIES_RELATIONSHIP = `${RELATIONSHIPS_NAMESPACE}/custom-properties`;

export const relTypeLocal = (type: string) => {
  const slash = type.lastIndexOf('/');
  return (slash !== -1 ? type.slice(slash + 1) : type).toLowerCase();
};

export const activePart = (part: string) =>
  /(?:^|\/)(?:_xmlsignatures|activex|controls|embeddings)(?:\/|$)/i.test(
    part
  ) || /(?:vbaproject|oleobject|macros?)(?:\.|\/|$)/i.test(part);

export const activeClaim = (value: string) =>
  /(?:digital-signature|vbaproject|macroenabled|activex|oleobject|\/control(?:s|\/|$))/i.test(
    value
  );

type OmissionReason = Extract<
  DocxDiagnostic,
  { code: 'source-part-omitted' }
>['reason'];

const OMISSION_TEXT: Readonly<Record<OmissionReason, string>> = {
  'active-content': 'it contains or reaches active content',
  conflict: 'the generated package owns the same part',
  'external-relationship': 'it reaches an external relationship',
  invalidated: 'export regenerated the document without it',
  'multiple-sections':
    'header and footer ownership is ambiguous across multiple sections',
  unreachable: 'it is not reachable from a preserved relationship',
};

export const sourceUnavailableOverlayDiagnostic = (): DocxDiagnostic => ({
  code: 'source-unavailable',
  message:
    'The retained DOCX source could not be safely overlaid; the document was generated from editor content.',
  reason: 'invalid',
  severity: 'warning',
});

export const createOmissionDiagnoser = () => {
  const diagnostics: DocxDiagnostic[] = [];
  const seen = new Set<string>();
  return {
    diagnose: (part: string, reason: OmissionReason) => {
      const key = `${reason}:${part}`;
      if (seen.has(key)) return;
      seen.add(key);
      diagnostics.push({
        code: 'source-part-omitted',
        message: `Source part ${part} was omitted because ${OMISSION_TEXT[reason]}.`,
        part,
        reason,
        severity: 'warning',
      });
    },
    diagnostics,
  };
};

export const collectUsedRelationshipIds = (doc: XmlDocument): Set<string> =>
  new Set(
    xmlElements(doc)
      .filter((e) => e.local === 'Relationship')
      .map((e) => xmlGetAttribute(e, 'Id'))
      .filter((id): id is string => Boolean(id))
  );

export const nextRelationshipId = (
  usedIds: Set<string>,
  prefix = 'rIdSource'
): string => {
  let i = 1;
  while (usedIds.has(`${prefix}${i}`)) i += 1;
  const id = `${prefix}${i}`;
  usedIds.add(id);
  return id;
};

export const nextDocumentRelationshipId = (
  doc: XmlDocument,
  prefix = 'rIdSource'
) => nextRelationshipId(collectUsedRelationshipIds(doc), prefix);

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
  return [
    ...new Array<string>(fromDir.length - shared).fill('..'),
    ...toParts.slice(shared),
  ].join('/');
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
  xmlAppendChild(
    root,
    xmlCreateElement(
      'Relationship',
      root.uri || PACKAGE_RELATIONSHIPS_NAMESPACE,
      [
        xmlAttr('Id', rel.id),
        xmlAttr('Type', rel.type),
        xmlAttr('Target', rel.target),
        ...(rel.targetMode ? [xmlAttr('TargetMode', rel.targetMode)] : []),
      ]
    )
  );
};

export const unionRootNamespaces = (
  sourceRoot: XmlElement,
  generatedRoot: XmlElement
): boolean => {
  const sourceXmlns = new Map<string, string>();
  for (const a of sourceRoot.attributes) {
    if (a.uri === XMLNS_NAMESPACE) sourceXmlns.set(a.name, a.value);
  }
  for (const a of generatedRoot.attributes) {
    if (a.uri !== XMLNS_NAMESPACE) continue;
    const existing = sourceXmlns.get(a.name);
    if (existing !== undefined) {
      if (existing !== a.value) return false;
      continue;
    }
    xmlSetAttribute(sourceRoot, { ...a });
    sourceXmlns.set(a.name, a.value);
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
  if (entries instanceof DocxParts) {
    const cached = entries.cachedXml(bytes);
    if (cached) return cached;
  }
  try {
    const doc = parseXmlTree(decodeXml(bytes));
    if (entries instanceof DocxParts) entries.cacheXml(bytes, doc);
    return doc;
  } catch {
    return undefined;
  }
};

const OFFICE_EXT: Readonly<Record<string, string>> = {
  commentsExtended: '2011',
  commentsExtensible: '2018/08',
  commentsIds: '2016/09',
  people: '2011',
};
const officeType = (part: string) =>
  OFFICE_EXT[part]
    ? `http://schemas.microsoft.com/office/${OFFICE_EXT[part]}/relationships/${part}`
    : `${RELATIONSHIPS_NAMESPACE}/${part}`;

const matchesType = (type: string, part: string) =>
  type === officeType(part) ||
  (!OFFICE_EXT[part] && type === `${STRICT_RELATIONSHIPS_NAMESPACE}/${part}`) ||
  (part === 'commentsIds' &&
    type ===
      'http://schemas.microsoft.com/office/2016/relationships/commentsIds');

const safeReadRels = (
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
    first(safeReadRels(entries, ''), 'officeDocument', 'word/document.xml') ??
    'word/document.xml';
  const rels = safeReadRels(entries, mainDocumentPart);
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
    customXmlParts: Object.freeze([...all('customXml')]),
    endnotesPart: part('endnotes'),
    footerParts: Object.freeze([...footers]),
    footnotesPart: part('footnotes'),
    headerParts: Object.freeze([...headers]),
    mainDocumentPart,
    numberingPart: part('numbering'),
    peoplePart: part('people'),
    stylesPart: part('styles'),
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
  for (const { external, id, target, targetPart, type } of safeReadRels(
    entries,
    part
  )) {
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

type RelEntry = Readonly<{
  id: string;
  target: string;
  targetMode?: 'External' | 'Internal';
  type: string;
}>;

export const buildRelationshipsXml = (rels: readonly RelEntry[]): string =>
  xmlDocument(
    el(
      'Relationships',
      { xmlns: PACKAGE_RELATIONSHIPS_NAMESPACE },
      rels.map((r) =>
        el('Relationship', {
          Id: r.id,
          Target: r.target,
          TargetMode: r.targetMode,
          Type: r.type,
        })
      )
    )
  );

type CtOverride = Readonly<{ contentType: string; partName: string }>;
const WORD_CT =
  'application/vnd.openxmlformats-officedocument.wordprocessingml';
const wordType = (p: string) => `${WORD_CT}.${p}+xml`;
const REL_TYPE = 'application/vnd.openxmlformats-package.relationships+xml';
const FIXED_CT_XML =
  `<Default ContentType="${REL_TYPE}" Extension="rels"/>` +
  '<Default ContentType="image/bmp" Extension="bmp"/>' +
  '<Default ContentType="image/gif" Extension="gif"/>' +
  '<Default ContentType="image/jpeg" Extension="jpeg"/>' +
  '<Default ContentType="image/png" Extension="png"/>' +
  '<Default ContentType="application/xml" Extension="xml"/>' +
  `<Override ContentType="${REL_TYPE}" PartName="/_rels/.rels"/>` +
  `<Override ContentType="${REL_TYPE}" PartName="/word/_rels/document.xml.rels"/>` +
  `<Override ContentType="${WORD_CT}.document.main+xml" PartName="/word/document.xml"/>` +
  `<Override ContentType="${WORD_CT}.styles+xml" PartName="/word/styles.xml"/>` +
  `<Override ContentType="${WORD_CT}.numbering+xml" PartName="/word/numbering.xml"/>` +
  '<Override ContentType="application/vnd.openxmlformats-officedocument.theme+xml" PartName="/word/theme/theme1.xml"/>' +
  `<Override ContentType="${WORD_CT}.fontTable+xml" PartName="/word/fontTable.xml"/>` +
  '<Override ContentType="application/vnd.openxmlformats-package.core-properties+xml" PartName="/docProps/core.xml"/>' +
  `<Override ContentType="${WORD_CT}.settings+xml" PartName="/word/settings.xml"/>` +
  `<Override ContentType="${WORD_CT}.webSettings+xml" PartName="/word/webSettings.xml"/>`;

const buildContentTypesXml = (extra: readonly CtOverride[]) =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">${FIXED_CT_XML}${extra
    .map(
      ({ contentType, partName }) =>
        el('Override', { PartName: partName, ContentType: contentType }).xml
    )
    .join('')}</Types>`;

export const createPartRelationships = (
  seeds?: Readonly<{
    commentRelIdOffset?: number;
    footnoteRelIdOffset?: number;
    partRelIdOffsets?: ReadonlyMap<string, number>;
    relIdOffset?: number;
  }>
) => {
  const documentRels: RelEntry[] = [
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
  const commentRels: RelEntry[] = [];
  const footnoteRels: RelEntry[] = [];
  const partRels = new Map<string, RelEntry[]>();
  const extraOverrides: CtOverride[] = [];
  const owners = new Map<string, RelEntry[]>([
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
  return {
    addRel,
    commentRels,
    documentRels,
    extraOverrides,
    footnoteRels,
    partRels,
    registerDocPart: (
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
    },
    registerPageStory: (kind: 'footer' | 'header', target: string) => {
      registerWordType(kind, target);
      return addRel('document', officeType(kind), target, 'Internal');
    },
    registerWordType,
  };
};

export class DocxParts extends Map<string, Uint8Array> {
  readonly #rels = new Map<
    string,
    { bytes: Uint8Array; rels: readonly DocxRelationship[] }
  >();
  readonly #xml = new WeakMap<Uint8Array, XmlDocument>();
  cacheXml(bytes: Uint8Array, doc: XmlDocument) {
    this.#xml.set(bytes, doc);
  }
  cachedXml(bytes: Uint8Array) {
    return this.#xml.get(bytes);
  }
  relationships(owner: string, bytes: Uint8Array) {
    const cached = this.#rels.get(owner);
    if (cached?.bytes === bytes) return cached.rels;
    const rels = parseRelationships(owner, bytes, this.#xml.get(bytes));
    this.#rels.set(owner, { bytes, rels });
    return rels;
  }
  addPackageRoot(overrides: readonly CtOverride[]) {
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
  addStory(path: string, xml: string | undefined, rels: readonly RelEntry[]) {
    if (xml === undefined) return;
    this.addXml(path, xml);
    if (xml) this.addRelationships(path, rels);
  }
  addXml(path: string, xml: string | undefined) {
    if (xml !== undefined) this.set(path, encodeXml(xml));
  }
  addRelationships(owner: string, rels: readonly RelEntry[]) {
    if (rels.length) {
      this.addXml(relationshipPartFor(owner), buildRelationshipsXml(rels));
    }
  }
}
