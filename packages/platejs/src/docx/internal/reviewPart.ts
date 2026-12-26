import type { EditorDocumentRecords, Value } from './plateAdapter.internal';

export {
  reviewBindingBookmarks,
  reviewBindingFingerprints,
  reviewPackageKeys,
} from './reviewBookmarks.internal';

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
