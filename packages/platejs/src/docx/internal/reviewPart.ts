import type { Value, EditorDocumentRecords } from './plateAdapter.internal';
import { readDocxNumbering } from './readDocxNumbering';
import {
  isMathNamespace,
  isRelationshipNamespace,
  isWordElement,
  wordAttr,
  wordChild,
  xmlChildElements,
  xmlElements,
  xmlGetAttribute,
  xmlNextElementSibling,
  xmlTextContent,
  type XmlDocument,
  type XmlElement,
} from './xmlTree';

/** Root namespace of the custom XML data item that holds the part. */
export const REVIEW_PART_NAMESPACE = 'urn:platejs:docx:review:1';

const AUTHORED_REVIEW_RECORD_SETS: ReadonlySet<string> = new Set([
  'authored-contexts',
  'authored-events',
  'authored-landed',
  'authored-meta',
  'authored-reserves',
  'authored-verdicts',
]);

export const filterAuthoredReviewRecords = (
  records: EditorDocumentRecords | undefined
): EditorDocumentRecords | undefined => {
  if (!records) return undefined;
  const filtered: Record<string, EditorDocumentRecords[string]> = {};
  let hasEntries = false;

  for (const [key, value] of Object.entries(records)) {
    if (!AUTHORED_REVIEW_RECORD_SETS.has(key)) continue;
    filtered[key] = value;
    hasEntries = true;
  }

  return hasEntries ? filtered : undefined;
};

export const isCustomXmlItem = (part: string) =>
  /^customXml\/item\d+\.xml$/.test(part);

/**
 * The stored top-level blocks that hold review marks, each bound to the
 * bookmark around its rendering, and the document's review records.
 */
export type ReviewPart = Readonly<{
  bindings: readonly ReviewPartBinding[];
  records?: EditorDocumentRecords;
  version: 1;
}>;

export type ReviewPartBinding = Readonly<{
  fingerprint: string;
  name: string;
  nodes: Value;
}>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isElementList = (value: unknown): value is Value =>
  Array.isArray(value) &&
  value.every((node) => isRecord(node) && Array.isArray(node.children));

const isRecords = (value: unknown): value is EditorDocumentRecords =>
  isRecord(value) &&
  Object.entries(value).every(
    ([key, set]) =>
      AUTHORED_REVIEW_RECORD_SETS.has(key) &&
      isRecord(set) &&
      Object.values(set).every(
        (entry) =>
          isRecord(entry) ||
          (key === 'authored-verdicts' &&
            (entry === 'accepted' || entry === 'rejected'))
      )
  );

const REVIEW_ROOT_KEYS = new Set(['bindings', 'records', 'version']);
const REVIEW_BINDING_KEYS = new Set(['fingerprint', 'name', 'nodes']);

const hasOnlyKeys = (
  record: Record<string, unknown>,
  allowed: ReadonlySet<string>
): boolean => Object.keys(record).every((key) => allowed.has(key));

const isBinding = (value: unknown): value is ReviewPartBinding =>
  isRecord(value) &&
  hasOnlyKeys(value, REVIEW_BINDING_KEYS) &&
  typeof value.name === 'string' &&
  typeof value.fingerprint === 'string' &&
  isElementList(value.nodes) &&
  value.nodes.length > 0;

export const parseReviewPart = (source: string): ReviewPart | null => {
  let value: unknown;

  try {
    value = JSON.parse(source);
  } catch {
    return null;
  }
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, REVIEW_ROOT_KEYS) ||
    value.version !== 1 ||
    !Array.isArray(value.bindings) ||
    !value.bindings.every(isBinding) ||
    new Set(value.bindings.map(({ name }) => name)).size !==
      value.bindings.length ||
    (value.records !== undefined && !isRecords(value.records))
  ) {
    return null;
  }

  return Object.freeze({
    bindings: Object.freeze(value.bindings),
    ...(value.records === undefined ? {} : { records: value.records }),
    version: 1,
  });
};

const wordAttribute = (element: XmlElement, name: string): string | null =>
  wordAttr(element, name) ?? null;

const isWord = (element: XmlElement, ...names: string[]) =>
  isWordElement(element) && names.includes(element.local);

const W16DU_NS =
  'http://schemas.microsoft.com/office/word/2023/wordml/word16du';

// Word truncates revision dates to minute precision when it saves and writes UTC in w16du:dateUtc.
const revisionKey = (element: XmlElement) => {
  const rawDate =
    xmlGetAttribute(element, 'dateUtc', W16DU_NS) ??
    wordAttribute(element, 'date') ??
    '';
  const time = Date.parse(rawDate);
  const date = Number.isFinite(time)
    ? new Date(Math.floor(time / 60_000) * 60_000).toISOString()
    : '';

  return `${element.local} ${wordAttribute(element, 'author') ?? ''} ${date}`;
};

const CONTENT_REVISIONS = ['del', 'ins', 'moveFrom', 'moveTo'];

const childOf = (element: XmlElement | null | undefined, name: string) =>
  wordChild(element ?? undefined, name);

const FINGERPRINTED_RUN_PROPERTIES = [
  'b',
  'caps',
  'color',
  'dstrike',
  'highlight',
  'i',
  'rStyle',
  'shd',
  'smallCaps',
  'strike',
  'sz',
  'u',
  'vertAlign',
];
const FINGERPRINTED_PARAGRAPH_PROPERTIES = ['ind', 'jc', 'pStyle'];
const TOGGLES = new Set(['b', 'caps', 'dstrike', 'i', 'smallCaps', 'strike']);
const OFF = new Set(['0', 'false', 'off']);
const UNSET = new Set(['auto', 'none']);

// Word writes `left` and `right` for what a newer schema calls `start` and
// `end`.
const INDENTS = [
  ['start', 'left'],
  ['end', 'right'],
  ['firstLine'],
  ['hanging'],
];

const valueOf = (element: XmlElement, name: string) => {
  if (name === 'ind') {
    return INDENTS.flatMap(([side, ...aliases]) => {
      const value = [side, ...aliases]
        .map((attribute) => wordAttribute(element, attribute))
        .find((found) => found !== null);

      return value === undefined ? [] : [`${side}:${value}`];
    }).join(';');
  }

  return wordAttribute(element, name === 'shd' ? 'fill' : 'val');
};

const formatOf = (
  properties: XmlElement | undefined,
  names: readonly string[]
) =>
  names
    .flatMap((name) => {
      const element = childOf(properties, name);

      if (!element) return [];

      const value = valueOf(element, name)?.toLowerCase() ?? null;

      if (TOGGLES.has(name)) {
        return value !== null && OFF.has(value) ? [] : [name];
      }
      if (value !== null && UNSET.has(value)) return [];

      return [value === null ? name : `${name}=${value}`];
    })
    .join(',');

const paragraphMark = (paragraph: XmlElement) => {
  const properties = childOf(paragraph, 'pPr');
  const marks = xmlChildElements(childOf(properties, 'rPr')).filter((child) =>
    isWord(child, ...CONTENT_REVISIONS)
  );
  const change = childOf(properties, 'pPrChange');

  return [...marks, ...(change ? [change] : [])].map(revisionKey).join('/');
};

const runOf = (element: XmlElement) => {
  for (
    let ancestor: XmlElement | null = element;
    ancestor;
    ancestor = ancestor.parent
  ) {
    if (isWord(ancestor, 'r')) return ancestor;
  }

  return element;
};

const fnv1a64Hex = (value: string | Uint8Array) => {
  let high = 0xcb_f2_9c_e4;
  let low = 0x84_22_23_25;

  for (let index = 0; index < value.length; index++) {
    low =
      (low ^
        (typeof value === 'string'
          ? value.charCodeAt(index)
          : value[index])) >>>
      0;

    const lowProduct = low * 0x01_b3;
    const carry = Math.floor(lowProduct / 0x1_00_00_00_00);

    high = (Math.imul(high, 0x01_b3) + Math.imul(low, 0x01_00) + carry) >>> 0;
    low = lowProduct >>> 0;
  }

  return `${high.toString(16).padStart(8, '0')}${low
    .toString(16)
    .padStart(8, '0')}`;
};

type RelationshipKey = (id: string) => string;

const relationshipIdsOf = (element: XmlElement) =>
  element.attributes.flatMap((attribute) =>
    isRelationshipNamespace(attribute.uri) ? [attribute.value] : []
  );

const packagePathOf = (target: string, basePart = 'word/document.xml') => {
  const slash = basePart.lastIndexOf('/');
  const baseDir = slash !== -1 ? basePart.slice(0, slash + 1) : '';

  try {
    return decodeURIComponent(
      new URL(target, `file:///${baseDir}`).pathname.slice(1)
    );
  } catch {
    return undefined;
  }
};

const relationshipKeys = (
  relationships: XmlDocument | undefined,
  part: (path: string) => Uint8Array | undefined,
  mainDocumentPart = 'word/document.xml'
): RelationshipKey => {
  const targets = new Map(
    (relationships
      ? xmlElements(relationships).filter(
          (element) => element.local === 'Relationship'
        )
      : []
    ).map(
      (relationship) =>
        [
          xmlGetAttribute(relationship, 'Id') ?? '',
          {
            external:
              xmlGetAttribute(relationship, 'TargetMode')?.toLowerCase() ===
              'external',
            target: xmlGetAttribute(relationship, 'Target') ?? '',
          },
        ] as const
    )
  );
  const keys = new Map<string, string>();

  return (id) => {
    let key = keys.get(id);

    if (key === undefined) {
      const { external = true, target = '' } = targets.get(id) ?? {};
      const path = external
        ? undefined
        : packagePathOf(target, mainDocumentPart);
      const bytes = path === undefined ? undefined : part(path);

      key = bytes ? fnv1a64Hex(bytes) : target;
      keys.set(id, key);
    }

    return key;
  };
};

type ReviewPackageKeys = Readonly<{
  listItem: (paragraph: XmlElement) => string;
  relationship: RelationshipKey;
}>;

export const reviewPackageKeys = (
  document: XmlDocument,
  parts: Readonly<{
    numbering?: XmlDocument;
    relationships?: XmlDocument;
    styles?: XmlDocument;
  }>,
  part: (path: string) => Uint8Array | undefined,
  mainDocumentPart = 'word/document.xml'
): ReviewPackageKeys => {
  const items = readDocxNumbering(document, parts);

  return {
    listItem: (paragraph) => {
      const item = items.get(paragraph);

      if (!item) return '';

      const { listId: _listId, ...list } = item;

      return JSON.stringify(list);
    },
    relationship: relationshipKeys(parts.relationships, part, mainDocumentPart),
  };
};

const stackOf = (
  run: XmlElement,
  stacks: Map<XmlElement, string>,
  relationship: RelationshipKey
) => {
  let stack = stacks.get(run);

  if (stack === undefined) {
    const keys: string[] = [];

    for (let ancestor = run.parent; ancestor; ancestor = ancestor.parent) {
      if (isWord(ancestor, ...CONTENT_REVISIONS)) {
        keys.unshift(revisionKey(ancestor));
      } else if (isWord(ancestor, 'hyperlink')) {
        keys.unshift(
          `link ${relationshipIdsOf(ancestor).map(relationship).join(' ')}#${wordAttribute(ancestor, 'anchor') ?? ''}`
        );
      }
    }
    const properties = childOf(run, 'rPr');
    const change = childOf(properties, 'rPrChange');

    if (change) keys.push(revisionKey(change));
    keys.push(formatOf(properties, FINGERPRINTED_RUN_PROPERTIES));
    stack = keys.join('/');
    stacks.set(run, stack);
  }

  return stack;
};

const objectKeysOf = (element: XmlElement, relationship: RelationshipKey) =>
  xmlElements(element)
    .flatMap((part) => [
      ...relationshipIdsOf(part).map(relationship),
      ...(part.local === 'docPr'
        ? [
            xmlGetAttribute(part, 'descr') ?? '',
            xmlGetAttribute(part, 'title') ?? '',
          ]
        : []),
    ])
    .join(' ');

const fingerprintOf = (
  blocks: readonly XmlElement[],
  { listItem, relationship }: ReviewPackageKeys
) => {
  const tokens: string[] = [];
  const stacks = new Map<XmlElement, string>();
  let last: string | null = null;
  const text = (element: XmlElement, value: string) => {
    const stack = stackOf(runOf(element), stacks, relationship);

    if (stack === last) {
      tokens[tokens.length - 1] += value;
    } else {
      tokens.push(stack, value);
      last = stack;
    }
  };
  const boundary = (token: string) => {
    tokens.push(token);
    last = null;
  };

  for (const block of blocks) {
    for (const element of xmlElements(block)) {
      const inRun = element.parent ? isWord(element.parent, 'r') : false;

      if (isMathNamespace(element.uri) && element.local === 't') {
        text(element, xmlTextContent(element));
      } else if (isWord(element, 't', 'delText')) {
        text(element, xmlTextContent(element));
      } else if (inRun && isWord(element, 'tab')) {
        text(element, '\t');
      } else if (inRun && isWord(element, 'br', 'cr')) {
        text(element, '\n');
      } else if (inRun && isWord(element, 'drawing', 'object', 'pict')) {
        text(element, `\uFFFC${objectKeysOf(element, relationship)}`);
      } else if (isWord(element, 'p')) {
        boundary(
          `p ${paragraphMark(element)} ${formatOf(childOf(element, 'pPr'), FINGERPRINTED_PARAGRAPH_PROPERTIES)} ${listItem(element)}`
        );
      } else if (isWord(element, 'tbl', 'tc', 'tr')) {
        boundary(element.local);
      }
    }
  }

  return fnv1a64Hex(JSON.stringify(tokens));
};

export type ReviewBindingBookmark = { end?: XmlElement; start: XmlElement };

/** The first bookmark of each name in `names`, with its end once found. */
export const reviewBindingBookmarks = (
  document: XmlDocument,
  names: ReadonlySet<string>
) => {
  const bookmarks = new Map<string, ReviewBindingBookmark>();
  const nameById = new Map<string, string>();

  for (const element of xmlElements(document)) {
    const id = wordAttribute(element, 'id') ?? '';

    if (isWord(element, 'bookmarkStart')) {
      const name = wordAttribute(element, 'name') ?? '';

      if (names.has(name) && !bookmarks.has(name)) {
        bookmarks.set(name, { start: element });
        nameById.set(id, name);
      }
    } else if (isWord(element, 'bookmarkEnd')) {
      const bookmark = bookmarks.get(nameById.get(id) ?? '');

      if (bookmark && !bookmark.end) bookmark.end = element;
    }
  }

  return bookmarks;
};

/**
 * Hash every top-level block each bookmark touches, leaving out what Word
 * renumbers or adds when it saves: ids, run boundaries, proofing marks,
 * bookmarks, comment anchors and run properties such as fonts, languages and
 * complex-script copies. Word also renames media parts, so a relationship
 * counts by its external address or by the bytes of the part it names.
 */
export const reviewBindingFingerprints = (
  bookmarks: ReadonlyMap<string, ReviewBindingBookmark>,
  keys: ReviewPackageKeys
) => {
  const topLevelBlockOf = (element: XmlElement) => {
    let block = element;

    while (block.parent && !isWord(block.parent, 'body')) {
      block = block.parent;
    }

    return block;
  };
  const fingerprints = new Map<string, string>();

  for (const [name, { end, start }] of bookmarks) {
    if (!end) continue;

    const last = topLevelBlockOf(end);
    const blocks: XmlElement[] = [];

    for (
      let block: XmlElement | null = topLevelBlockOf(start);
      block;
      block = xmlNextElementSibling(block)
    ) {
      blocks.push(block);
      if (block === last) break;
    }
    if (blocks.at(-1) !== last) continue;
    fingerprints.set(name, fingerprintOf(blocks, keys));
  }

  return fingerprints;
};
