import {
  parseXmlTree,
  xmlElements,
  xmlGetAttribute,
  type XmlDocument,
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
