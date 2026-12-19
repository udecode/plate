import {
  cloneValue,
  type Descendant,
  type DocumentValue,
  type Editor,
  type ElementNode,
  getPlainText,
  isElementNode,
  isTextNode,
  type Point,
  type Range,
} from '../../core';
import {
  importDocxXml,
  parseBoundedXml,
  parseWordParagraph,
  sanitizeDocxImageUrl,
  sanitizeDocxNavigationUrl,
  type XmlNode,
} from '../runtime';
import {
  createRetainedDocxSource,
  type DocxComment,
  type DocxCommentAuthor,
  type DocxCommentReaction,
  type DocxCommentUser,
  type DocxDiagnostic,
  type DocxErrorDiagnostic,
  type DocxImportLimits,
  type DocxPageLineNumbersConfig,
  type DocxPageWatermarkConfig,
  DocxSource,
  type DocxSourceLocation,
  type DocxWarningDiagnostic,
} from '../types';
import { readZipArchive } from '../zip';

export {
  type DocxComment,
  type DocxCommentAuthor,
  type DocxCommentReaction,
  type DocxCommentUser,
  type DocxDiagnostic,
  type DocxErrorDiagnostic,
  type DocxImportLimits,
  DocxSource,
  type DocxSourceLocation,
  type DocxWarningDiagnostic,
};

/** Structural content-addressed blob sink satisfied by `BlobStore`. */
export type DocxBlobSink = Readonly<{
  put: (
    bytes: Uint8Array,
    options?: Readonly<{ signal?: AbortSignal }>
  ) => Promise<Readonly<{ uri: string }>>;
}>;

/** View-level page chrome read from Word section and header markup. */
export type DocxImportPageChrome = Readonly<{
  lineNumbers?: DocxPageLineNumbersConfig;
  watermark?: DocxPageWatermarkConfig;
}>;

/** Options for importing a bounded DOCX package. */
export type DocxImportOptions<TRetainSource extends boolean = false> =
  Readonly<{
    allowRemoteImages?: boolean;
    blobInlineThresholdBytes?: number;
    blobs?: DocxBlobSink;
    getAuthor?: (userId: string) => DocxCommentAuthor | null | undefined;
    limits?: Partial<DocxImportLimits>;
    lossPolicy?: 'allow' | 'reject';
    plugins?: readonly unknown[];
    schema?: unknown;
    signal?: AbortSignal;
  }> &
    ([TRetainSource] extends [true]
      ? Readonly<{ retainSource: true }>
      : Readonly<{ retainSource?: TRetainSource }>);

type DocxImportFailure = Readonly<{
  diagnostics: readonly [DocxErrorDiagnostic, ...DocxDiagnostic[]];
  ok: false;
}>;

type DocxImportSuccess<TRetainSource extends boolean> = Readonly<{
  comments: readonly DocxComment[];
  diagnostics: readonly DocxWarningDiagnostic[];
  document: DocumentValue;
  ok: true;
  pageChrome?: DocxImportPageChrome;
  value: readonly Descendant[];
}> &
  (TRetainSource extends true ? Readonly<{ source: DocxSource | null }> : {});

/** Discriminated result returned by `importDocx`. */
export type DocxImportResult<TRetainSource extends boolean = false> =
  | DocxImportFailure
  | DocxImportSuccess<TRetainSource>;

type DocxCommentDataValue =
  | boolean
  | null
  | number
  | string
  | DocxCommentDataList
  | DocxCommentData;

interface DocxCommentDataList extends ReadonlyArray<DocxCommentDataValue> {}

interface DocxCommentData {
  readonly [key: string]: DocxCommentDataValue | undefined;
}

type DocxCommentRemoteUpsert = Readonly<{
  anchor?: Readonly<{
    end: Readonly<{ elementId: string; offset: number }>;
    quote: Readonly<{ exact: string; prefix?: string; suffix?: string }>;
    revision?: string;
    root?: string;
    start: Readonly<{ elementId: string; offset: number }>;
  }>;
  mutationId?: string;
  thread: Readonly<{
    authorId?: string;
    body?: string;
    createdAt: string;
    data?: DocxCommentData;
    excerpt: string;
    id: string;
    messages: ReadonlyArray<
      Readonly<{
        body: readonly Descendant[];
        createdAt: string;
        data?: DocxCommentData;
        editedAt?: string;
        id: string;
        userId: string;
      }>
    >;
    resolution: Readonly<{
      resolvedAt: string | null;
      userId: string | null;
    }> | null;
    resolved?: boolean;
    target:
      | Readonly<{ type: 'range' }>
      | Readonly<{
          id: string;
          incarnation?: string;
          members?: ReadonlyArray<
            Readonly<{ id: string; incarnations?: readonly string[] }>
          >;
          type: 'change';
        }>;
    userId: string;
    version?: number;
  }>;
}>;

/** Result of adapting imported `DocxComment[]` into `CommentsPlugin` remote upserts. */
export type ImportedDocxComments = Readonly<{
  imported: number;
  originals: ReadonlyMap<string, DocxComment>;
  skipped: number;
  upserts: readonly DocxCommentRemoteUpsert[];
  users: Readonly<Record<string, DocxCommentUser>>;
}>;

function isLiveEditor(value: unknown): value is Editor {
  return (
    typeof value === 'object' &&
    value !== null &&
    'read' in value &&
    typeof (value as Editor).read?.value === 'function'
  );
}

function commentHasContent(comment: DocxComment): boolean {
  return getPlainText(comment.body).trim().length > 0;
}

function hashAuthorFallback(name: string): string {
  let h = 0x81_1c_9d_c5;
  for (let i = 0; i < name.length; i += 1) {
    h = Math.imul(h ^ name.charCodeAt(i), 0x01_00_01_93) >>> 0;
  }
  return `u-${h.toString(16).padStart(8, '0')}`;
}

function formatWordCommentUser(comment: DocxComment): DocxCommentUser {
  const name = comment.author?.name?.trim() || 'Unknown';
  const slug = name
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
  const idPart =
    slug || (name === 'Unknown' ? 'unknown' : hashAuthorFallback(name));
  return Object.freeze({
    id: `word:${idPart}`,
    name,
  });
}

function toCommentReactionData(
  reactions: readonly DocxCommentReaction[] | undefined
): DocxCommentData | undefined {
  if (!reactions || reactions.length === 0) return undefined;
  return Object.freeze({
    reactions: Object.freeze(
      reactions.map((reaction) =>
        Object.freeze({
          ...(reaction.author
            ? {
                author: Object.freeze({
                  ...(reaction.author.initials
                    ? { initials: reaction.author.initials }
                    : {}),
                  name: reaction.author.name,
                }),
              }
            : {}),
          ...(reaction.createdAt ? { createdAt: reaction.createdAt } : {}),
          emoji: reaction.emoji,
          ...(reaction.userId ? { userId: reaction.userId } : {}),
        })
      )
    ),
  });
}

function encodeRangeAnchor(
  children: readonly Descendant[],
  range: Range
): {
  readonly anchor: NonNullable<DocxCommentRemoteUpsert['anchor']>;
  readonly excerpt: string;
} | null {
  const toEndpoint = (
    point: Point
  ): {
    readonly blockIdx: number;
    readonly elementId: string;
    readonly offset: number;
  } | null => {
    if (!Array.isArray(point.path) || point.path.length === 0) return null;
    const blockIdx = point.path[0];
    if (
      !Number.isSafeInteger(blockIdx) ||
      blockIdx < 0 ||
      blockIdx >= children.length
    ) {
      return null;
    }
    const block = children[blockIdx];
    const elementId =
      isElementNode(block) &&
      typeof block.id === 'string' &&
      block.id.length > 0
        ? block.id
        : `block-${blockIdx}`;
    if (!isElementNode(block)) {
      const len = isTextNode(block) ? block.text.length : 0;
      const offset = Math.max(0, Math.min(Math.floor(point.offset), len));
      return { blockIdx, elementId, offset };
    }
    let offsetSum = 0;
    const rest = point.path.slice(1);
    const walk = (
      nodes: readonly Descendant[],
      target: readonly number[]
    ): boolean => {
      for (let i = 0; i < nodes.length; i += 1) {
        const node = nodes[i];
        if (target.length === 1 && i === target[0]) {
          if (isTextNode(node)) {
            offsetSum += Math.max(
              0,
              Math.min(Math.floor(point.offset), node.text.length)
            );
            return true;
          }
          if (isElementNode(node)) {
            const len = getPlainText(node.children).length;
            offsetSum += Math.max(0, Math.min(Math.floor(point.offset), len));
            return true;
          }
        }
        if (target.length > 1 && i === target[0] && isElementNode(node)) {
          return walk(node.children, target.slice(1));
        }
        offsetSum += getPlainText([node]).length;
      }
      return false;
    };
    if (rest.length === 0) {
      const len = getPlainText(block.children).length;
      return {
        blockIdx,
        elementId,
        offset: Math.max(0, Math.min(Math.floor(point.offset), len)),
      };
    }
    if (!walk(block.children, rest)) {
      const len = getPlainText(block.children).length;
      return { blockIdx, elementId, offset: Math.min(offsetSum, len) };
    }
    return { blockIdx, elementId, offset: offsetSum };
  };

  const a = toEndpoint(range.anchor);
  const f = toEndpoint(range.focus);
  if (!a || !f) return null;
  const ordered =
    a.blockIdx < f.blockIdx ||
    (a.blockIdx === f.blockIdx && a.offset <= f.offset);
  const start = ordered ? a : f;
  const end = ordered ? f : a;

  let exact = '';
  if (start.blockIdx === end.blockIdx) {
    exact = getPlainText([children[start.blockIdx]]).slice(
      start.offset,
      end.offset
    );
  } else {
    const parts: string[] = [];
    for (let b = start.blockIdx; b <= end.blockIdx; b += 1) {
      const text = getPlainText([children[b]]);
      if (b === start.blockIdx) parts.push(text.slice(start.offset));
      else if (b === end.blockIdx) parts.push(text.slice(0, end.offset));
      else parts.push(text);
    }
    exact = parts.join('\n');
  }

  return {
    anchor: Object.freeze({
      end: Object.freeze({ elementId: end.elementId, offset: end.offset }),
      quote: Object.freeze({ exact }),
      start: Object.freeze({
        elementId: start.elementId,
        offset: start.offset,
      }),
    }),
    excerpt: exact,
  };
}

/** Convert imported `DocxComment[]` records into anchor-resolved remote upserts. */
export function fromDocxComments(
  editor: Editor,
  source: readonly DocxComment[]
): ImportedDocxComments;
export function fromDocxComments(
  source: readonly DocxComment[]
): ImportedDocxComments;
export function fromDocxComments(
  editorOrSource: Editor | readonly DocxComment[],
  maybeSource?: readonly DocxComment[]
): ImportedDocxComments {
  const editor = Array.isArray(editorOrSource)
    ? null
    : isLiveEditor(editorOrSource)
      ? editorOrSource
      : null;
  const source: readonly DocxComment[] = Array.isArray(editorOrSource)
    ? editorOrSource
    : (maybeSource ?? []);

  if (source.length === 0) {
    return Object.freeze({
      imported: 0,
      originals: new Map(),
      skipped: 0,
      upserts: Object.freeze([]),
      users: Object.freeze({}),
    });
  }

  const importedAt = new Date().toISOString();
  const normalizeTimestamp = (value: string | null) =>
    value &&
    /^\d{4}-\d{2}-\d{2}T/.test(value) &&
    Number.isFinite(Date.parse(value))
      ? value
      : importedAt;

  const byId = new Map<string, DocxComment>();
  const sourceIndexById = new Map<string, number>();
  source.forEach((comment, index) => {
    if (comment && typeof comment.id === 'string' && !byId.has(comment.id)) {
      byId.set(comment.id, comment);
      sourceIndexById.set(comment.id, index);
    }
  });

  const rootOf = (comment: DocxComment): DocxComment => {
    let current = comment;
    const path: DocxComment[] = [comment];
    const indexById = new Map<string, number>([[comment.id, 0]]);
    while (current.parentId) {
      const parent = byId.get(current.parentId);
      if (!parent) break;
      const cycleStart = indexById.get(parent.id);
      if (cycleStart !== undefined) {
        // Canonical deterministic root for cycles: smallest source index in the cycle.
        let best = path[cycleStart];
        let bestIdx = sourceIndexById.get(best.id) ?? Number.MAX_SAFE_INTEGER;
        for (let k = cycleStart + 1; k < path.length; k += 1) {
          const cand = path[k];
          const candIdx =
            sourceIndexById.get(cand.id) ?? Number.MAX_SAFE_INTEGER;
          if (candIdx < bestIdx) {
            best = cand;
            bestIdx = candIdx;
          }
        }
        return best;
      }
      indexById.set(parent.id, path.length);
      path.push(parent);
      current = parent;
    }
    return current;
  };

  const groups = new Map<string, DocxComment[]>();
  byId.forEach((comment) => {
    const root = rootOf(comment);
    const group = groups.get(root.id) ?? [];
    group.push(comment);
    groups.set(root.id, group);
  });

  const docChildren = editor ? editor.read.value().children : null;
  const users: Record<string, DocxCommentUser> = {};
  const upserts: DocxCommentRemoteUpsert[] = [];
  const originalEntries: Array<{
    readonly comment: DocxComment;
    readonly key: string;
    readonly order: number;
  }> = [];
  let imported = 0;

  const registerUser = (comment: DocxComment): string => {
    const user = formatWordCommentUser(comment);
    users[user.id] ??= user;
    return user.id;
  };

  groups.forEach((group, rootId) => {
    const root = byId.get(rootId) ?? group[0];
    const target = root.target ?? group.find((c) => c.target)?.target ?? null;
    const seenMessageIds = new Set<string>();
    const kept = [root, ...group.filter((c) => c !== root)].filter((c) => {
      if (seenMessageIds.has(c.id) || !commentHasContent(c)) return false;
      seenMessageIds.add(c.id);
      return true;
    });
    if (kept.length === 0) return;

    let encodedAnchor: DocxCommentRemoteUpsert['anchor'] | undefined;
    let excerpt = '';
    if (editor && docChildren) {
      if (!target?.range) return;
      let resolvedRange: Range | null = target.range;
      try {
        const anchorHandle = editor.anchor(target.range, {
          association: 'inward',
          deletion: 'nearest',
        });
        try {
          resolvedRange =
            (anchorHandle.resolve() as Range | null) ?? target.range;
        } finally {
          anchorHandle.release();
        }
      } catch {
        resolvedRange = target.range;
      }
      if (!resolvedRange) return;
      const encoded = encodeRangeAnchor(docChildren, resolvedRange);
      if (!encoded) return;
      const { anchor: nextAnchor, excerpt: nextExcerpt } = encoded;
      encodedAnchor = nextAnchor;
      excerpt = nextExcerpt;
    }

    const messages = kept.map((comment) => {
      const data = toCommentReactionData(comment.reactions);
      return Object.freeze({
        body: cloneValue(comment.body),
        createdAt: normalizeTimestamp(comment.createdAt),
        ...(data ? { data } : {}),
        id: `word:${comment.id}`,
        userId: registerUser(comment),
      });
    });
    const primary = kept[0];
    const { createdAt, userId } = messages[0];
    const id = `word:${root.id}`;
    const resolved = root.resolved === true || primary.resolved === true;
    const thread: DocxCommentRemoteUpsert['thread'] = Object.freeze({
      authorId: userId,
      body: getPlainText(primary.body),
      createdAt,
      excerpt,
      id,
      messages: Object.freeze(messages),
      resolution: resolved
        ? Object.freeze({ resolvedAt: null, userId: null })
        : null,
      resolved,
      target: Object.freeze({ type: 'range' as const }),
      userId,
    });

    kept.forEach((comment, idx) => {
      originalEntries.push({
        comment,
        key: `${id}:${messages[idx].id}`,
        order: sourceIndexById.get(comment.id) ?? Number.MAX_SAFE_INTEGER,
      });
    });
    upserts.push(
      Object.freeze({
        ...(encodedAnchor ? { anchor: encodedAnchor } : {}),
        thread,
      })
    );
    imported += messages.length;
  });

  originalEntries.sort((a, b) => a.order - b.order);
  const originals = new Map<string, DocxComment>(
    originalEntries.map(({ comment, key }) => [key, comment])
  );

  return Object.freeze({
    imported,
    originals,
    skipped: Math.max(0, source.length - imported),
    upserts: Object.freeze(upserts),
    users: Object.freeze(users),
  });
}

const DEFAULT_DOCX_IMPORT_LIMITS: DocxImportLimits & {
  readonly maxCompressionRatio: number;
} = Object.freeze({
  maxComments: 5000,
  maxCompressionRatio: 100,
  maxEntries: 2000,
  maxEntryBytes: 10 * 1024 * 1024,
  maxExpandedBytes: 50 * 1024 * 1024,
  maxImageBytes: 10 * 1024 * 1024,
  maxInputBytes: 25 * 1024 * 1024,
  maxRelationships: 5000,
  maxRevisions: 10_000,
  maxTotalImageBytes: 25 * 1024 * 1024,
  maxXmlDepth: 64,
  maxXmlNodes: 100_000,
});

const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: false });
const UTF16LE_DECODER = new TextDecoder('utf-16le', { fatal: false });
const UTF16BE_DECODER = new TextDecoder('utf-16be', { fatal: false });
const ARCHIVE_RATIO_MIN_BYTES = 4096;

const HYPERLINK_REL_TYPES = new Set([
  'http://purl.oclc.org/ooxml/officeDocument/relationships/hyperlink',
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink',
]);
const IMAGE_REL_TYPES = new Set([
  'http://purl.oclc.org/ooxml/officeDocument/relationships/image',
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image',
]);
const COMMENTS_REL_TYPES = new Set([
  'http://purl.oclc.org/ooxml/officeDocument/relationships/comments',
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments',
]);
const COMMENTS_EXTENDED_REL_TYPES = new Set([
  'http://schemas.microsoft.com/office/2011/relationships/commentsExtended',
]);
const HEADER_REL_TYPES = new Set([
  'http://purl.oclc.org/ooxml/officeDocument/relationships/header',
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/header',
]);
const FOOTER_REL_TYPES = new Set([
  'http://purl.oclc.org/ooxml/officeDocument/relationships/footer',
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer',
]);
const STYLES_REL_TYPES = new Set([
  'http://purl.oclc.org/ooxml/officeDocument/relationships/styles',
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles',
]);

const INVISIBLE_STORY_PARAGRAPH_CHILDREN = new Set([
  'bookmarkEnd',
  'bookmarkStart',
  'commentRangeEnd',
  'commentRangeStart',
  'permEnd',
  'permStart',
  'pPr',
  'proofErr',
]);

function collectPluginKeys(plugins: readonly unknown[]): ReadonlySet<string> {
  const keys = new Set<string>();
  const visited = new Set<unknown>();
  const visit = (item: unknown): void => {
    if (!item || typeof item !== 'object' || visited.has(item)) return;
    visited.add(item);
    if (Array.isArray(item)) {
      for (const child of item) visit(child);
      return;
    }
    const rec = item as {
      readonly dependencies?: readonly unknown[];
      readonly handle?: unknown;
      readonly key?: unknown;
      readonly plugins?: readonly unknown[];
      readonly spec?: {
        readonly dependencies?: readonly unknown[];
      };
    };
    if (typeof rec.key === 'string') keys.add(rec.key);
    if (rec.handle) visit(rec.handle);
    if (Array.isArray(rec.plugins)) visit(rec.plugins);
    if (Array.isArray(rec.dependencies)) visit(rec.dependencies);
    if (Array.isArray(rec.spec?.dependencies)) visit(rec.spec.dependencies);
  };
  visit(plugins);
  return keys;
}

function findDirectChild(
  node: XmlNode | undefined,
  name: string
): XmlNode | undefined {
  if (!node) return undefined;
  for (const child of node.children) {
    if (typeof child !== 'string' && child.name === name) return child;
  }
  return undefined;
}

function paragraphPropsDraw(pPr: XmlNode | undefined): boolean {
  if (!pPr) return false;
  return Boolean(
    findDirectChild(pPr, 'numPr') ||
    findDirectChild(pPr, 'pBdr') ||
    findDirectChild(pPr, 'shd')
  );
}

function createStyleDrawChecker(
  stylesRoot: XmlNode | undefined
): (styleId: string | undefined) => boolean {
  if (!stylesRoot) return () => false;
  const docDefaults = findDirectChild(stylesRoot, 'docDefaults');
  const docDefaultsPPr = findDirectChild(
    findDirectChild(docDefaults, 'pPrDefault'),
    'pPr'
  );
  if (paragraphPropsDraw(docDefaultsPPr)) return () => true;

  const styles = new Map<
    string,
    { readonly basedOn?: string; readonly pPr?: XmlNode }
  >();
  let defaultParagraphStyleId: string | undefined;

  for (const child of stylesRoot.children) {
    if (typeof child === 'string' || child.name !== 'style') continue;
    const type = child.attrs['w:type'] ?? child.attrs.type ?? 'paragraph';
    if (type !== 'paragraph') continue;
    const styleId = child.attrs['w:styleId'] ?? child.attrs.styleId;
    if (!styleId) continue;
    const basedOnEl = findDirectChild(child, 'basedOn');
    const basedOn = basedOnEl?.attrs['w:val'] ?? basedOnEl?.attrs.val;
    const pPr = findDirectChild(child, 'pPr');
    styles.set(styleId, { basedOn, pPr });
    const isDefault = child.attrs['w:default'] ?? child.attrs.default;
    if (isDefault === '1' || isDefault === 'true') {
      defaultParagraphStyleId = styleId;
    }
  }

  const cache = new Map<string, boolean>();
  return (styleId: string | undefined): boolean => {
    const targetId = styleId ?? defaultParagraphStyleId;
    if (!targetId) return false;
    const cached = cache.get(targetId);
    if (cached !== undefined) return cached;
    let current: string | undefined = targetId;
    const seen = new Set<string>();
    let draws = false;
    while (current && !seen.has(current)) {
      seen.add(current);
      const entry = styles.get(current);
      if (!entry) {
        draws = true;
        break;
      }
      if (paragraphPropsDraw(entry.pPr)) {
        draws = true;
        break;
      }
      current = entry.basedOn;
    }
    cache.set(targetId, draws);
    return draws;
  };
}

function isEmptyWordStory(
  story: XmlNode,
  mayParagraphDraw: (styleId: string | undefined) => boolean
): boolean {
  for (const child of story.children) {
    if (typeof child === 'string') {
      if (child.trim().length > 0) return false;
      continue;
    }
    if (child.name !== 'p') return false;
    const pPr = findDirectChild(child, 'pPr');
    const pStyle = findDirectChild(pPr, 'pStyle');
    const styleId = pStyle?.attrs['w:val'] ?? pStyle?.attrs.val;
    if (paragraphPropsDraw(pPr) || mayParagraphDraw(styleId)) {
      return false;
    }
    for (const pChild of child.children) {
      if (typeof pChild === 'string') {
        if (pChild.trim().length > 0) return false;
        continue;
      }
      if (INVISIBLE_STORY_PARAGRAPH_CHILDREN.has(pChild.name)) continue;
      if (pChild.name !== 'r') return false;
      for (const runChild of pChild.children) {
        if (typeof runChild === 'string') {
          if (runChild.trim().length > 0) return false;
          continue;
        }
        if (runChild.name === 'rPr') continue;
        if (
          runChild.name === 't' &&
          runChild.children.every(
            (part) => typeof part === 'string' && part === ''
          )
        ) {
          continue;
        }
        return false;
      }
    }
  }
  return true;
}

function decodeXmlBytes(bytes: Uint8Array): string {
  if (bytes.byteLength >= 2) {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) {
      return UTF16LE_DECODER.decode(bytes.subarray(2));
    }
    if (bytes[0] === 0xfe && bytes[1] === 0xff) {
      return UTF16BE_DECODER.decode(bytes.subarray(2));
    }
  }
  if (
    bytes.byteLength >= 3 &&
    bytes[0] === 0xef &&
    bytes[1] === 0xbb &&
    bytes[2] === 0xbf
  ) {
    return UTF8_DECODER.decode(bytes.subarray(3));
  }
  return UTF8_DECODER.decode(bytes);
}

async function readSourceBytes(
  source: ArrayBuffer | Blob | string | Uint8Array,
  maxInputBytes: number
): Promise<
  | { readonly bytes: Uint8Array; readonly ok: true }
  | { readonly actual: number; readonly ok: false }
> {
  if (typeof source === 'string') {
    const encoded = UTF8_ENCODER.encode(source);
    if (encoded.byteLength > maxInputBytes) {
      return { actual: encoded.byteLength, ok: false };
    }
    return { bytes: encoded, ok: true };
  }
  if (source instanceof Uint8Array) {
    if (source.byteLength > maxInputBytes) {
      return { actual: source.byteLength, ok: false };
    }
    return { bytes: source, ok: true };
  }
  if (source instanceof ArrayBuffer) {
    if (source.byteLength > maxInputBytes) {
      return { actual: source.byteLength, ok: false };
    }
    return { bytes: new Uint8Array(source), ok: true };
  }
  if (typeof source.size === 'number' && source.size > maxInputBytes) {
    return { actual: source.size, ok: false };
  }
  const buf = await source.arrayBuffer();
  if (buf.byteLength > maxInputBytes) {
    return { actual: buf.byteLength, ok: false };
  }
  return { bytes: new Uint8Array(buf), ok: true };
}

function failImport(diagnostic: DocxErrorDiagnostic): DocxImportFailure {
  return Object.freeze({
    diagnostics: Object.freeze([diagnostic] as const),
    ok: false as const,
  });
}

function resolveLimit(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.floor(value));
}

function resolveRatioLimit(
  value: number | undefined,
  fallback: number
): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(1, Math.floor(value));
}

const BASE64_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function encodeBase64(bytes: Uint8Array): string {
  let out = '';
  const n = bytes.length;
  for (let i = 0; i < n; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < n;
    const has2 = i + 2 < n;
    const b1 = has1 ? bytes[i + 1] : 0;
    const b2 = has2 ? bytes[i + 2] : 0;
    const trip = (b0 << 16) | (b1 << 8) | b2;
    out += BASE64_ALPHABET[(trip >>> 18) & 63];
    out += BASE64_ALPHABET[(trip >>> 12) & 63];
    out += has1 ? BASE64_ALPHABET[(trip >>> 6) & 63] : '=';
    out += has2 ? BASE64_ALPHABET[trip & 63] : '=';
  }
  return out;
}

function inferSafeRasterImageMimeType(path: string): string | null {
  const lower = path.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.avif')) return 'image/avif';
  if (lower.endsWith('.bmp')) return 'image/bmp';
  if (lower.endsWith('.ico')) return 'image/x-icon';
  return null;
}

function sniffSafeRasterImageMimeType(bytes: Uint8Array): string | null {
  const n = bytes.byteLength;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    n >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  // JPEG: FF D8 FF + valid marker byte (at least 4 bytes)
  if (
    n >= 4 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff &&
    bytes[3] >= 0xc0 &&
    bytes[3] !== 0xff
  ) {
    return 'image/jpeg';
  }
  // GIF87a / GIF89a
  if (
    n >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return 'image/gif';
  }
  // WebP: RIFF <size> WEBP + VP8 / VP8L / VP8X chunk header
  if (
    n >= 20 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    const riffSize =
      (bytes[4] | (bytes[5] << 8) | (bytes[6] << 16) | (bytes[7] << 24)) >>> 0;
    const isWebpChunk =
      bytes[12] === 0x56 &&
      bytes[13] === 0x50 &&
      bytes[14] === 0x38 &&
      (bytes[15] === 0x20 || bytes[15] === 0x4c || bytes[15] === 0x58);
    if (isWebpChunk && riffSize >= 12 && riffSize + 8 <= n) {
      return 'image/webp';
    }
  }
  // AVIF: ISOBMFF ftyp box (size >= 16, <= n, 4-byte aligned) with avif|avis major/compatible brand
  if (
    n >= 16 &&
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  ) {
    const rawBoxSize =
      ((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) >>> 0;
    if (rawBoxSize >= 16 && rawBoxSize <= n && rawBoxSize % 4 === 0) {
      const isAvifBrand = (off: number) =>
        bytes[off] === 0x61 &&
        bytes[off + 1] === 0x76 &&
        bytes[off + 2] === 0x69 &&
        (bytes[off + 3] === 0x66 || bytes[off + 3] === 0x73);
      if (isAvifBrand(8)) {
        return 'image/avif';
      }
      const isMifMajor =
        bytes[8] === 0x6d &&
        (bytes[9] === 0x69 || bytes[9] === 0x73) &&
        bytes[10] === 0x66 &&
        bytes[11] === 0x31;
      if (isMifMajor && rawBoxSize >= 20) {
        const boxEnd = Math.min(rawBoxSize, 512);
        for (let off = 16; off + 4 <= boxEnd; off += 4) {
          if (isAvifBrand(off)) return 'image/avif';
        }
      }
    }
  }
  // BMP: BM + 14-byte BITMAPFILEHEADER + valid DIB header size and pixel offset bounds
  if (n >= 26 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    const bfSize =
      (bytes[2] | (bytes[3] << 8) | (bytes[4] << 16) | (bytes[5] << 24)) >>> 0;
    const bfOffBits =
      (bytes[10] | (bytes[11] << 8) | (bytes[12] << 16) | (bytes[13] << 24)) >>>
      0;
    const dibSize =
      (bytes[14] | (bytes[15] << 8) | (bytes[16] << 16) | (bytes[17] << 24)) >>>
      0;
    const headerEnd = 14 + dibSize;
    if (
      (dibSize === 12 ||
        dibSize === 40 ||
        dibSize === 52 ||
        dibSize === 56 ||
        dibSize === 108 ||
        dibSize === 124) &&
      bfOffBits >= headerEnd &&
      bfOffBits <= n &&
      (bfSize === 0 || (bfSize >= bfOffBits && bfSize <= n))
    ) {
      return 'image/bmp';
    }
  }
  // ICO: 00 00 01 00 + non-zero image count + valid directory entry table and payload bounds
  if (
    n >= 22 &&
    bytes[0] === 0x00 &&
    bytes[1] === 0x00 &&
    bytes[2] === 0x01 &&
    bytes[3] === 0x00
  ) {
    const imageCount = bytes[4] | (bytes[5] << 8);
    const dirEnd = 6 + imageCount * 16;
    if (imageCount > 0 && n > dirEnd) {
      let validIco = true;
      for (let i = 0; i < imageCount; i += 1) {
        const entryOff = 6 + i * 16;
        const imgSize =
          (bytes[entryOff + 8] |
            (bytes[entryOff + 9] << 8) |
            (bytes[entryOff + 10] << 16) |
            (bytes[entryOff + 11] << 24)) >>>
          0;
        const imgOff =
          (bytes[entryOff + 12] |
            (bytes[entryOff + 13] << 8) |
            (bytes[entryOff + 14] << 16) |
            (bytes[entryOff + 15] << 24)) >>>
          0;
        if (imgSize === 0 || imgOff < dirEnd || imgOff + imgSize > n) {
          validIco = false;
          break;
        }
      }
      if (validIco) return 'image/x-icon';
    }
  }
  return null;
}

function resolveWordPartPath(target: string): string | null {
  const trimmed = target.trim().replaceAll('\\', '/');
  if (!trimmed) return null;
  const segments = trimmed.startsWith('/')
    ? trimmed.slice(1).split('/')
    : ['word', ...trimmed.split('/')];
  const resolved: string[] = [];
  for (const seg of segments) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (resolved.length === 0) return null;
      resolved.pop();
    } else {
      resolved.push(seg);
    }
  }
  return resolved.length > 0 ? resolved.join('/') : null;
}

interface ParsedRelationship {
  readonly id: string;
  readonly target: string;
  readonly targetMode?: string;
  readonly type: string;
}

function parseDocumentRels(
  relsXml: string,
  maxRelationships: number,
  maxXmlDepth: number,
  maxXmlNodes: number
):
  | { readonly ok: true; readonly rels: readonly ParsedRelationship[] }
  | { readonly error: DocxErrorDiagnostic; readonly ok: false } {
  const parsed = parseBoundedXml(relsXml, maxXmlDepth, maxXmlNodes);
  if (!parsed.ok) {
    if (parsed.code === 'limit-exceeded') {
      return {
        error: {
          actual: parsed.actual,
          code: 'limit-exceeded',
          limit: parsed.limit,
          maximum: parsed.maximum,
          message: parsed.message,
          severity: 'error',
        },
        ok: false,
      };
    }
    return {
      error: {
        code: parsed.code,
        message: parsed.message,
        part: 'word/_rels/document.xml.rels',
        severity: 'error',
      },
      ok: false,
    };
  }
  const rels: ParsedRelationship[] = [];
  for (const child of parsed.root.children) {
    if (typeof child === 'string' || child.name !== 'Relationship') continue;
    const id = child.attrs.Id;
    const target = child.attrs.Target;
    const type = child.attrs.Type ?? '';
    if (!id || !target) continue;
    rels.push({
      id,
      target,
      ...(child.attrs.TargetMode ? { targetMode: child.attrs.TargetMode } : {}),
      type,
    });
    if (rels.length > maxRelationships) {
      return {
        error: {
          actual: rels.length,
          code: 'limit-exceeded',
          limit: 'maxRelationships',
          maximum: maxRelationships,
          message: `DOCX relationship count (${rels.length}) exceeds maxRelationships (${maxRelationships}).`,
          severity: 'error',
        },
        ok: false,
      };
    }
  }
  return { ok: true, rels };
}

function collectCommentParaIds(commentEl: XmlNode): string[] {
  const ids: string[] = [];
  for (const child of commentEl.children) {
    if (typeof child !== 'string' && child.name === 'p') {
      const pid = child.attrs['w14:paraId'] ?? child.attrs.paraId;
      if (pid) ids.push(pid);
    }
  }
  return ids;
}

function parseCommentsExtended(
  extXml: string,
  partPath: string,
  maxXmlDepth: number,
  maxXmlNodes: number
):
  | {
      readonly map: ReadonlyMap<
        string,
        { readonly done: boolean; readonly parentParaId: string | null }
      >;
      readonly ok: true;
    }
  | { readonly error: DocxErrorDiagnostic; readonly ok: false } {
  const parsed = parseBoundedXml(extXml, maxXmlDepth, maxXmlNodes);
  if (!parsed.ok) {
    if (parsed.code === 'limit-exceeded') {
      return {
        error: {
          actual: parsed.actual,
          code: 'limit-exceeded',
          limit: parsed.limit,
          maximum: parsed.maximum,
          message: parsed.message,
          severity: 'error',
        },
        ok: false,
      };
    }
    return {
      error: {
        code: parsed.code,
        message: parsed.message,
        part: partPath,
        severity: 'error',
      },
      ok: false,
    };
  }
  const map = new Map<
    string,
    { readonly done: boolean; readonly parentParaId: string | null }
  >();
  for (const child of parsed.root.children) {
    if (typeof child === 'string' || child.name !== 'commentEx') continue;
    const paraId = child.attrs['w15:paraId'] ?? child.attrs.paraId;
    if (!paraId) continue;
    const doneVal = child.attrs['w15:done'] ?? child.attrs.done;
    const parentParaId =
      child.attrs['w15:paraIdParent'] ?? child.attrs.paraIdParent ?? null;
    map.set(paraId, {
      done: doneVal === '1' || doneVal === 'true',
      parentParaId,
    });
  }
  return { map, ok: true };
}

function parseWordCommentsPart(
  commentsXml: string,
  commentsExtMap: ReadonlyMap<
    string,
    { readonly done: boolean; readonly parentParaId: string | null }
  >,
  commentRanges: ReadonlyMap<string, Range>,
  maxComments: number,
  maxXmlDepth: number,
  maxXmlNodes: number
):
  | { readonly comments: readonly DocxComment[]; readonly ok: true }
  | { readonly error: DocxErrorDiagnostic; readonly ok: false } {
  const parsed = parseBoundedXml(commentsXml, maxXmlDepth, maxXmlNodes);
  if (!parsed.ok) {
    if (parsed.code === 'limit-exceeded') {
      return {
        error: {
          actual: parsed.actual,
          code: 'limit-exceeded',
          limit: parsed.limit,
          maximum: parsed.maximum,
          message: parsed.message,
          severity: 'error',
        },
        ok: false,
      };
    }
    return {
      error: {
        code: parsed.code,
        message: parsed.message,
        part: 'word/comments.xml',
        severity: 'error',
      },
      ok: false,
    };
  }

  const rawEntries: Array<{
    readonly author: DocxCommentAuthor | null;
    readonly body: readonly Descendant[];
    readonly createdAt: string | null;
    readonly id: string;
    readonly paraIds: readonly string[];
  }> = [];
  const idByParaId = new Map<string, string>();

  for (const child of parsed.root.children) {
    if (typeof child === 'string' || child.name !== 'comment') continue;
    const id = child.attrs['w:id'] ?? child.attrs.id;
    if (!id) continue;
    if (rawEntries.length >= maxComments) {
      return {
        error: {
          actual: rawEntries.length + 1,
          code: 'limit-exceeded',
          limit: 'maxComments',
          maximum: maxComments,
          message: `DOCX comment count (${rawEntries.length + 1}) exceeds maxComments (${maxComments}).`,
          severity: 'error',
        },
        ok: false,
      };
    }
    const authorName = (child.attrs['w:author'] ?? child.attrs.author)?.trim();
    const initials = (
      child.attrs['w:initials'] ?? child.attrs.initials
    )?.trim();
    const author: DocxCommentAuthor | null = authorName
      ? Object.freeze({
          ...(initials ? { initials } : {}),
          name: authorName,
        })
      : null;
    const bodyBlocks: ElementNode[] = [];
    for (const sub of child.children) {
      if (typeof sub !== 'string' && sub.name === 'p') {
        bodyBlocks.push(parseWordParagraph(sub));
      }
    }
    const paraIds = collectCommentParaIds(child);
    for (const pid of paraIds) {
      idByParaId.set(pid, id);
    }
    rawEntries.push({
      author,
      body:
        bodyBlocks.length > 0
          ? bodyBlocks
          : [{ children: [{ text: '' }], type: 'paragraph' }],
      createdAt: (child.attrs['w:date'] ?? child.attrs.date)?.trim() || null,
      id,
      paraIds,
    });
  }

  const comments: DocxComment[] = rawEntries.map((entry) => {
    // Word keys w15:commentEx on the last <w:p>'s w14:paraId; check last-to-first.
    let ext:
      | { readonly done: boolean; readonly parentParaId: string | null }
      | undefined;
    for (let k = entry.paraIds.length - 1; k >= 0; k -= 1) {
      const candidate = commentsExtMap.get(entry.paraIds[k]);
      if (candidate) {
        ext = candidate;
        break;
      }
    }
    const parentId = ext?.parentParaId
      ? (idByParaId.get(ext.parentParaId) ?? null)
      : null;
    const range = commentRanges.get(entry.id) ?? null;
    return Object.freeze({
      author: entry.author,
      body: Object.freeze(entry.body),
      createdAt: entry.createdAt,
      durableId: null,
      id: entry.id,
      parentId,
      resolved: ext ? ext.done : null,
      target: range ? Object.freeze({ range }) : null,
    });
  });

  return { comments: Object.freeze(comments), ok: true };
}

type PendingDocxImage =
  | Readonly<{ kind: 'external'; url: string }>
  | Readonly<{
      bytes: Uint8Array;
      kind: 'internal';
      mime: string;
      part: string;
    }>;

const IMAGE_SENTINEL_PREFIX = '\0docx-img:';

async function resolveDeferredImagesInNodes(
  nodes: readonly Descendant[],
  pendingImages: ReadonlyMap<string, PendingDocxImage>,
  resolvedCache: Map<string, string>,
  inlineThreshold: number,
  blobs?: DocxBlobSink,
  signal?: AbortSignal
): Promise<void> {
  for (const node of nodes) {
    if (!isElementNode(node)) continue;
    if (
      (node.type === 'image' || node.type === 'img') &&
      typeof node.url === 'string' &&
      node.url.startsWith(IMAGE_SENTINEL_PREFIX)
    ) {
      const rId = node.url.slice(IMAGE_SENTINEL_PREFIX.length);
      let finalUrl = resolvedCache.get(rId);
      if (finalUrl === undefined) {
        const pending = pendingImages.get(rId);
        if (pending) {
          if (pending.kind === 'external') {
            finalUrl = pending.url;
          } else if (
            blobs &&
            (inlineThreshold === 0 ||
              pending.bytes.byteLength > inlineThreshold)
          ) {
            if (signal?.aborted) {
              throw signal.reason ?? new Error('DOCX import aborted.');
            }
            const putRes = await blobs.put(pending.bytes, {
              ...(signal ? { signal } : {}),
            });
            if (
              !putRes ||
              typeof putRes.uri !== 'string' ||
              !/^blob:[0-9a-f]{64}$/u.test(putRes.uri)
            ) {
              throw new Error(
                `Invalid non-canonical blob URI returned by blobs.put(): "${String(putRes?.uri)}"`
              );
            }
            finalUrl = putRes.uri;
          } else {
            finalUrl = `data:${pending.mime};base64,${encodeBase64(pending.bytes)}`;
          }
          resolvedCache.set(rId, finalUrl);
        }
      }
      if (finalUrl !== undefined) {
        (node as unknown as { url: string }).url = finalUrl;
      }
    }
    if (node.children.length > 0) {
      await resolveDeferredImagesInNodes(
        node.children,
        pendingImages,
        resolvedCache,
        inlineThreshold,
        blobs,
        signal
      );
    }
  }
}

/** Import a bounded DOCX OPC ZIP package into a Plate document value. */
export async function importDocx<const TRetainSource extends boolean = false>(
  source: ArrayBuffer | Blob | string | Uint8Array,
  options?: DocxImportOptions<TRetainSource>
): Promise<DocxImportResult<TRetainSource>> {
  if (options?.signal?.aborted) {
    throw options.signal.reason ?? new Error('DOCX import aborted.');
  }

  const maxInputBytes = resolveLimit(
    options?.limits?.maxInputBytes,
    DEFAULT_DOCX_IMPORT_LIMITS.maxInputBytes
  );
  const maxEntries = resolveLimit(
    options?.limits?.maxEntries,
    DEFAULT_DOCX_IMPORT_LIMITS.maxEntries
  );
  const maxEntryBytes = resolveLimit(
    options?.limits?.maxEntryBytes,
    DEFAULT_DOCX_IMPORT_LIMITS.maxEntryBytes
  );
  const maxExpandedBytes = resolveLimit(
    options?.limits?.maxExpandedBytes,
    DEFAULT_DOCX_IMPORT_LIMITS.maxExpandedBytes
  );
  const maxCompressionRatio = resolveRatioLimit(
    options?.limits?.maxCompressionRatio,
    DEFAULT_DOCX_IMPORT_LIMITS.maxCompressionRatio
  );
  const maxXmlDepth = resolveLimit(
    options?.limits?.maxXmlDepth,
    DEFAULT_DOCX_IMPORT_LIMITS.maxXmlDepth
  );
  const maxXmlNodes = resolveLimit(
    options?.limits?.maxXmlNodes,
    DEFAULT_DOCX_IMPORT_LIMITS.maxXmlNodes
  );
  const maxRelationships = resolveLimit(
    options?.limits?.maxRelationships,
    DEFAULT_DOCX_IMPORT_LIMITS.maxRelationships
  );
  const maxComments = resolveLimit(
    options?.limits?.maxComments,
    DEFAULT_DOCX_IMPORT_LIMITS.maxComments
  );
  const maxImageBytes = resolveLimit(
    options?.limits?.maxImageBytes,
    DEFAULT_DOCX_IMPORT_LIMITS.maxImageBytes
  );
  const maxTotalImageBytes = resolveLimit(
    options?.limits?.maxTotalImageBytes,
    DEFAULT_DOCX_IMPORT_LIMITS.maxTotalImageBytes
  );

  const raw = await readSourceBytes(source, maxInputBytes);
  if (!raw.ok) {
    return failImport({
      actual: raw.actual,
      code: 'limit-exceeded',
      limit: 'maxInputBytes',
      maximum: maxInputBytes,
      message: `DOCX input size (${raw.actual} bytes) exceeds maxInputBytes (${maxInputBytes}).`,
      severity: 'error',
    });
  }

  const archive = await readZipArchive(raw.bytes, {
    maxCompressionRatio,
    maxEntries,
    maxEntryBytes,
    maxExpandedBytes,
    maxInputBytes,
  });

  if (!archive.ok) {
    const err = archive.error;
    if (err.code === 'limit-exceeded') {
      return failImport({
        actual: err.actual,
        code: 'limit-exceeded',
        limit: err.limit,
        maximum: err.maximum,
        message: err.message,
        severity: 'error',
      });
    }
    return failImport({
      code: err.code,
      message: err.message,
      ...(err.part ? { part: err.part } : {}),
      severity: 'error',
    });
  }

  if (
    archive.totalExpandedBytes > ARCHIVE_RATIO_MIN_BYTES &&
    (raw.bytes.byteLength === 0 ||
      archive.totalExpandedBytes / raw.bytes.byteLength > maxCompressionRatio)
  ) {
    const overallRatio =
      raw.bytes.byteLength === 0
        ? archive.totalExpandedBytes
        : archive.totalExpandedBytes / raw.bytes.byteLength;
    return failImport({
      actual: Math.ceil(overallRatio),
      code: 'limit-exceeded',
      limit: 'maxCompressionRatio',
      maximum: maxCompressionRatio,
      message: `DOCX overall archive expansion ratio (${overallRatio.toFixed(1)}x) exceeds maxCompressionRatio (${maxCompressionRatio}x).`,
      severity: 'error',
    });
  }

  const docEntry = archive.entries.get('word/document.xml');
  if (!docEntry) {
    return failImport({
      code: 'invalid-package',
      message: 'DOCX package is missing required part "word/document.xml".',
      part: 'word/document.xml',
      severity: 'error',
    });
  }

  const lossPolicy = options?.lossPolicy ?? 'allow';
  const allowRemoteImages = options?.allowRemoteImages === true;
  const warnings: DocxWarningDiagnostic[] = [];
  const links = new Map<string, string>();
  const pendingImages = new Map<string, PendingDocxImage>();
  const placeholderImages = new Map<string, string>();
  const omittedImages = new Set<string>();
  const headerParts: string[] = [];
  const footerParts: string[] = [];
  let stylesPartPath = 'word/styles.xml';
  let commentsPartPath = 'word/comments.xml';
  let commentsExtPartPath = 'word/commentsExtended.xml';

  const relsEntry = archive.entries.get('word/_rels/document.xml.rels');
  if (relsEntry) {
    const relsRes = parseDocumentRels(
      decodeXmlBytes(relsEntry),
      maxRelationships,
      maxXmlDepth,
      maxXmlNodes
    );
    if (!relsRes.ok) return failImport(relsRes.error);

    let totalImageBytes = 0;

    for (const rel of relsRes.rels) {
      if (HYPERLINK_REL_TYPES.has(rel.type)) {
        const safe = sanitizeDocxNavigationUrl(rel.target);
        if (safe) {
          links.set(rel.id, safe);
        } else {
          warnings.push({
            code: 'resource-omitted',
            feature: 'hyperlink',
            impact: 'lossy',
            message: `Omitted unsafe DOCX hyperlink target for relationship "${rel.id}".`,
            part: 'word/_rels/document.xml.rels',
            severity: 'warning',
            sourceId: rel.id,
          });
        }
      } else if (IMAGE_REL_TYPES.has(rel.type)) {
        if (rel.targetMode?.toLowerCase() === 'external') {
          const candidate =
            allowRemoteImages && /^https?:\/\//i.test(rel.target.trim())
              ? sanitizeDocxImageUrl(rel.target, { allowExternal: true })
              : null;
          const safe =
            candidate && /^https?:\/\//i.test(candidate) ? candidate : null;
          if (safe) {
            pendingImages.set(rel.id, { kind: 'external', url: safe });
            placeholderImages.set(rel.id, `${IMAGE_SENTINEL_PREFIX}${rel.id}`);
          } else {
            omittedImages.add(rel.id);
            warnings.push({
              code: 'resource-omitted',
              feature: 'external-image',
              impact: 'lossy',
              message: `Omitted external DOCX image relationship "${rel.id}".`,
              part: 'word/_rels/document.xml.rels',
              severity: 'warning',
              sourceId: rel.id,
            });
          }
          continue;
        }
        const resolvedPart = resolveWordPartPath(rel.target);
        if (!resolvedPart) continue;
        const imgBytes = archive.entries.get(resolvedPart);
        if (!imgBytes) continue;
        if (imgBytes.byteLength > maxImageBytes) {
          return failImport({
            actual: imgBytes.byteLength,
            code: 'limit-exceeded',
            limit: 'maxImageBytes',
            maximum: maxImageBytes,
            message: `DOCX image "${resolvedPart}" (${imgBytes.byteLength} bytes) exceeds maxImageBytes (${maxImageBytes}).`,
            severity: 'error',
          });
        }
        totalImageBytes += imgBytes.byteLength;
        if (totalImageBytes > maxTotalImageBytes) {
          return failImport({
            actual: totalImageBytes,
            code: 'limit-exceeded',
            limit: 'maxTotalImageBytes',
            maximum: maxTotalImageBytes,
            message: `DOCX total image size (${totalImageBytes} bytes) exceeds maxTotalImageBytes (${maxTotalImageBytes}).`,
            severity: 'error',
          });
        }
        const extMime = inferSafeRasterImageMimeType(resolvedPart);
        const sniffedMime = extMime
          ? sniffSafeRasterImageMimeType(imgBytes)
          : null;
        const mime =
          sniffedMime && sniffedMime === extMime ? sniffedMime : null;
        if (!mime) {
          omittedImages.add(rel.id);
          warnings.push({
            code: 'resource-omitted',
            feature: 'image',
            impact: 'lossy',
            message: `Omitted unsupported or non-raster DOCX image "${resolvedPart}".`,
            part: resolvedPart,
            severity: 'warning',
            sourceId: rel.id,
          });
          continue;
        }
        pendingImages.set(rel.id, {
          bytes: imgBytes,
          kind: 'internal',
          mime,
          part: resolvedPart,
        });
        placeholderImages.set(rel.id, `${IMAGE_SENTINEL_PREFIX}${rel.id}`);
      } else if (COMMENTS_REL_TYPES.has(rel.type)) {
        const resolvedPart = resolveWordPartPath(rel.target);
        if (resolvedPart) commentsPartPath = resolvedPart;
      } else if (COMMENTS_EXTENDED_REL_TYPES.has(rel.type)) {
        const resolvedPart = resolveWordPartPath(rel.target);
        if (resolvedPart) commentsExtPartPath = resolvedPart;
      } else if (HEADER_REL_TYPES.has(rel.type)) {
        const resolvedPart = resolveWordPartPath(rel.target);
        if (resolvedPart) headerParts.push(resolvedPart);
      } else if (FOOTER_REL_TYPES.has(rel.type)) {
        const resolvedPart = resolveWordPartPath(rel.target);
        if (resolvedPart) footerParts.push(resolvedPart);
      } else if (STYLES_REL_TYPES.has(rel.type)) {
        const resolvedPart = resolveWordPartPath(rel.target);
        if (resolvedPart) stylesPartPath = resolvedPart;
      }
    }
  }

  if (headerParts.length > 0 || footerParts.length > 0) {
    let mayParagraphDraw: (styleId: string | undefined) => boolean = () =>
      false;
    const stylesEntry = archive.entries.get(stylesPartPath);
    if (stylesEntry) {
      const stylesParsed = parseBoundedXml(
        decodeXmlBytes(stylesEntry),
        maxXmlDepth,
        maxXmlNodes
      );
      if (stylesParsed.ok) {
        mayParagraphDraw = createStyleDrawChecker(stylesParsed.root);
      } else if (stylesParsed.code === 'limit-exceeded') {
        return failImport({
          actual: stylesParsed.actual,
          code: 'limit-exceeded',
          limit: stylesParsed.limit,
          maximum: stylesParsed.maximum,
          message: stylesParsed.message,
          severity: 'error',
        });
      } else {
        mayParagraphDraw = () => true;
      }
    }

    const inspectStoryParts = (
      partNames: readonly string[],
      feature: 'footer' | 'header'
    ): DocxErrorDiagnostic | null => {
      for (const partPath of partNames) {
        const partBytes = archive.entries.get(partPath);
        let nonEmpty = !partBytes;
        if (partBytes) {
          const parsedPart = parseBoundedXml(
            decodeXmlBytes(partBytes),
            maxXmlDepth,
            maxXmlNodes
          );
          if (!parsedPart.ok) {
            if (parsedPart.code === 'limit-exceeded') {
              return {
                actual: parsedPart.actual,
                code: 'limit-exceeded',
                limit: parsedPart.limit,
                maximum: parsedPart.maximum,
                message: parsedPart.message,
                severity: 'error',
              };
            }
            nonEmpty = true;
          } else {
            nonEmpty = !isEmptyWordStory(parsedPart.root, mayParagraphDraw);
          }
        }
        if (nonEmpty) {
          warnings.push({
            action: 'dropped',
            code: 'unsupported-content',
            feature,
            impact: 'lossy',
            message: `DOCX ${feature} content is not mapped into the main document.`,
            part: partPath,
            severity: 'warning',
          });
          return null;
        }
      }
      return null;
    };

    const headerErr = inspectStoryParts(headerParts, 'header');
    if (headerErr) return failImport(headerErr);
    const footerErr = inspectStoryParts(footerParts, 'footer');
    if (footerErr) return failImport(footerErr);
  }

  const preserveSuggestions =
    options?.plugins === undefined
      ? true
      : collectPluginKeys(options.plugins).has('authored');

  const xml = decodeXmlBytes(docEntry);
  const parsed = importDocxXml(
    xml,
    { maxXmlDepth, maxXmlNodes },
    {
      images: placeholderImages,
      links,
      omittedImages,
      onLossy: (event) => {
        if (event.kind === 'property-dropped') {
          warnings.push({
            code: 'property-dropped',
            count: 1,
            feature: event.feature,
            impact: 'lossy',
            message: event.message,
            part: 'word/document.xml',
            severity: 'warning',
          });
        } else {
          warnings.push({
            action: event.action ?? 'dropped',
            code: 'unsupported-content',
            feature: event.feature,
            impact: 'lossy',
            message: event.message,
            part: 'word/document.xml',
            severity: 'warning',
          });
        }
      },
      preserveSuggestions,
    }
  );
  if (!parsed.ok) {
    if (parsed.code === 'limit-exceeded') {
      return failImport({
        actual: parsed.actual,
        code: 'limit-exceeded',
        limit: parsed.limit,
        maximum: parsed.maximum,
        message: parsed.message,
        severity: 'error',
      });
    }
    return failImport({
      code: parsed.code,
      message: parsed.message,
      part: 'word/document.xml',
      severity: 'error',
    });
  }

  let comments: readonly DocxComment[] = Object.freeze([]);
  const commentsEntry = archive.entries.get(commentsPartPath);
  if (commentsEntry) {
    const extEntry = archive.entries.get(commentsExtPartPath);
    let extMap: ReadonlyMap<
      string,
      { readonly done: boolean; readonly parentParaId: string | null }
    > = new Map();
    if (extEntry) {
      const extRes = parseCommentsExtended(
        decodeXmlBytes(extEntry),
        commentsExtPartPath,
        maxXmlDepth,
        maxXmlNodes
      );
      if (!extRes.ok) return failImport(extRes.error);
      extMap = extRes.map;
    }
    const commentsRes = parseWordCommentsPart(
      decodeXmlBytes(commentsEntry),
      extMap,
      parsed.commentRanges,
      maxComments,
      maxXmlDepth,
      maxXmlNodes
    );
    if (!commentsRes.ok) return failImport(commentsRes.error);
    ({ comments } = commentsRes);
  }

  if (lossPolicy === 'reject' && warnings.length > 0) {
    const firstErr: DocxErrorDiagnostic = {
      code: 'lossy-content',
      impact: 'lossy',
      message: warnings[0].message,
      severity: 'error',
    };
    return Object.freeze({
      diagnostics: Object.freeze([firstErr, ...warnings] as const),
      ok: false as const,
    });
  }

  if (pendingImages.size > 0) {
    const inlineThreshold = options?.blobInlineThresholdBytes ?? 0;
    try {
      await resolveDeferredImagesInNodes(
        parsed.value,
        pendingImages,
        new Map(),
        inlineThreshold,
        options?.blobs,
        options?.signal
      );
    } catch (error) {
      return Object.freeze({
        diagnostics: Object.freeze([
          {
            code: 'invalid-blob-uri',
            impact: 'error' as const,
            message:
              error instanceof Error
                ? error.message
                : 'Invalid blob URI returned during DOCX import.',
            severity: 'error' as const,
          },
        ] as unknown as readonly [DocxErrorDiagnostic, ...DocxDiagnostic[]]),
        ok: false as const,
      });
    }
  }

  const records: Record<
    string,
    Record<string, Readonly<Record<string, unknown>>>
  > = {};
  if (parsed.suggestions && Object.keys(parsed.suggestions).length > 0) {
    records.suggestions = parsed.suggestions;
  }
  if (parsed.pageSettings) {
    records['shared-state'] = {
      'layout.page': { value: parsed.pageSettings },
    };
  }

  const importedDoc: DocumentValue = {
    children: parsed.value,
    ...(Object.keys(records).length > 0 ? { records } : {}),
  };

  let retainedSource: DocxSource | null = null;
  if (options?.retainSource) {
    const rawCopy = new Uint8Array(raw.bytes.byteLength);
    rawCopy.set(raw.bytes);
    const entriesCopy = new Map<string, Uint8Array>();
    for (const [entryName, entryBytes] of archive.entries) {
      const copy = new Uint8Array(entryBytes.byteLength);
      copy.set(entryBytes);
      entriesCopy.set(entryName, copy);
    }
    retainedSource = createRetainedDocxSource({
      comments,
      document: cloneValue(importedDoc),
      documentXml: xml,
      entries: entriesCopy,
      ...(parsed.pageSettings !== undefined
        ? { pageSettings: cloneValue(parsed.pageSettings) }
        : {}),
      rawBytes: rawCopy,
    });
  }

  const base = {
    comments,
    diagnostics: Object.freeze(warnings),
    document: importedDoc,
    ok: true as const,
    value: parsed.value,
    ...(options?.retainSource ? { source: retainedSource } : {}),
  };

  return Object.freeze(base);
}
