import {
  hasDocumentEnvelope,
  isPersistedDocument,
} from '../../framework/document-envelope.internal';
import type { PersistedDocument, Value } from '../root';
import {
  deriveDocumentValue,
  readAttachedDocumentRecords,
} from './document-records';

/** Options configuring `isSafeImportLinkUrl`. */
export type SafeImportLinkUrlOptions = Readonly<{
  /** Pathname prefixes rejected on parsed URLs (for example `['/api/files']`). */
  blockedPathPrefixes?: readonly string[];
}>;

/** Options configuring `isSafeImportMediaUrl`. */
export type SafeImportMediaUrlOptions = Readonly<{
  /** Allow `http:` URLs in addition to `https:` (default `false`). */
  allowHttp?: boolean;
  /** Optional host/origin allowlist check invoked after scheme and path checks pass. */
  allowUrl?: (trimmedUrl: string) => boolean;
  /** Pathname prefixes rejected on parsed URLs (for example `['/api/files']`). */
  blockedPathPrefixes?: readonly string[];
}>;

/** Options configuring `sanitizeImportDocument`. */
export type SanitizeImportDocumentOptions = Readonly<{
  /** Node types dropped completely during import (case-insensitive). */
  blockedNodeTypes?: Iterable<string>;
  /** Pathname prefixes rejected by the default link and media URL validators. */
  blockedPathPrefixes?: readonly string[];
  /** Node types dropped if all of their children are stripped (case-insensitive). */
  dropWhenEmptyNodeTypes?: Iterable<string>;
  /** Optional map remapping local document IDs on element `documentId` (and `/<id>` `ref` when `remapSlashRefs` is enabled). */
  idMap?: ReadonlyMap<string, string>;
  /** Custom validator for hyperlink and bookmark URLs. */
  isAllowedLinkUrl?: (url: string) => boolean;
  /** Custom validator for media URLs (`img`, `video`, `audio`, `file`, `embed`, text-mark media fields). */
  isAllowedMediaUrl?: (url: string) => boolean;
  /** Custom predicate identifying media elements whose disallowed URLs drop the entire node. */
  isMediaElement?: (node: Readonly<Record<string, unknown>>) => boolean;
  /** Maximum AST nesting depth before deeper children are pruned (default `32`). */
  maxDepth?: number;
  /** Maximum nesting depth when sanitizing `document.records` (default `16`). */
  maxRecordDepth?: number;
  /** Element fields checked on media nodes (defaults to `['url', 'src', 'mediaUrl', 'poster']`). */
  mediaUrlFields?: readonly string[];
  /** Node types whose invalid `url` strips only the `url` field instead of dropping the node. */
  optionalLinkUrlNodeTypes?: Iterable<string>;
  /** When `true`, preserves and sanitizes `document.roots` and `document.records` on persisted envelopes (default `false`). */
  preserveExtendedEnvelope?: boolean;
  /** When `true`, remaps leading `/<id>` `ref` strings using `idMap` (default `false`). */
  remapSlashRefs?: boolean;
  /** Optional sanitizer for string `icon` fields on elements. */
  sanitizeIcon?: (icon: string) => string | null;
  /** Optional sanitizer for optional URL fields (`image`, `favicon`, `logo`, `coverImage`, `backgroundImage`). */
  sanitizeOptionalUrl?: (url: string) => string | null;
}>;

/** Result returned by `sanitizeImportDocument`. */
export type SanitizeImportDocumentResult = Readonly<{
  /** Sanitized `PersistedDocument` envelope or `Value` array, or `null` if the input is not a valid document. */
  document: PersistedDocument | Value | null;
  /** `true` when at least one unsafe or disallowed media URL was stripped or dropped. */
  strippedMedia: boolean;
}>;

const ALLOWED_LINK_PROTOCOL_RE = /^(?:https?|mailto):/iu;
const UNSAFE_LOCAL_SCHEME_RE = /^(?:data|blob|javascript|vbscript):/iu;
const DEFAULT_MAX_AST_DEPTH = 32;
const DEFAULT_MAX_RECORD_DEPTH = 16;

const DEFAULT_MEDIA_URL_FIELDS = ['url', 'src', 'mediaUrl', 'poster'] as const;
const DEFAULT_MEDIA_NODE_TYPES = new Set([
  'audio',
  'embed',
  'file',
  'image',
  'img',
  'media',
  'media_embed',
  'video',
]);
const LINK_NODE_TYPES = new Set(['a', 'link']);
const BOOKMARK_NODE_TYPES = new Set(['bookmark', 'web_bookmark']);
const CONTAINER_NODE_TYPES = new Set([
  'blockquote',
  'callout',
  'column',
  'table_cell',
  'tablecell',
  'tableheadercell',
  'td',
  'th',
]);
const OPTIONAL_URL_FIELDS = [
  'image',
  'favicon',
  'logo',
  'coverImage',
  'backgroundImage',
] as const;
const TEXT_LINK_URL_FIELDS = ['url', 'href'] as const;
const TEXT_MEDIA_URL_FIELDS = [
  'src',
  'mediaUrl',
  'poster',
  'image',
  'coverImage',
  'backgroundImage',
] as const;

const emptyParagraph = () => ({ children: [{ text: '' }], type: 'paragraph' });

const isRecordObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const hasBlockedPathPrefix = (
  pathname: string,
  blockedPathPrefixes: readonly string[] | undefined
): boolean => {
  if (!blockedPathPrefixes || blockedPathPrefixes.length === 0) return false;
  for (const prefix of blockedPathPrefixes) {
    const normalized = prefix.endsWith('/') ? prefix.slice(0, -1) : prefix;
    if (
      normalized.length > 0 &&
      (pathname === normalized || pathname.startsWith(`${normalized}/`))
    ) {
      return true;
    }
  }
  return false;
};

const defaultIsMediaElement = (
  node: Readonly<Record<string, unknown>>
): boolean => {
  const type = typeof node.type === 'string' ? node.type.toLowerCase() : '';
  if (LINK_NODE_TYPES.has(type)) return false;
  return (
    DEFAULT_MEDIA_NODE_TYPES.has(type) ||
    typeof node.src === 'string' ||
    typeof node.mediaUrl === 'string' ||
    typeof node.poster === 'string'
  );
};

const toLowercaseSet = (values: Iterable<string> | undefined): Set<string> => {
  const set = new Set<string>();
  if (!values) return set;
  for (const value of values) set.add(value.toLowerCase());
  return set;
};

/**
 * Validates that a link or bookmark URL uses `http:`, `https:`, or `mailto:`
 * and avoids any configured blocked pathname prefixes.
 */
export const isSafeImportLinkUrl = (
  rawUrl: string,
  options?: SafeImportLinkUrlOptions
): boolean => {
  const trimmed = rawUrl.trim();
  if (!ALLOWED_LINK_PROTOCOL_RE.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return !hasBlockedPathPrefix(parsed.pathname, options?.blockedPathPrefixes);
  } catch {
    return false;
  }
};

/**
 * Validates a media URL for local-to-cloud import, rejecting `data:`, `blob:`,
 * `javascript:`, `vbscript:`, protocol-relative URLs, embedded credentials,
 * non-HTTPS schemes (unless `allowHttp` is set), and blocked pathname prefixes.
 */
export const isSafeImportMediaUrl = (
  rawUrl: string,
  options?: SafeImportMediaUrlOptions
): boolean => {
  const trimmed = rawUrl.trim();
  if (
    !trimmed ||
    trimmed.startsWith('//') ||
    UNSAFE_LOCAL_SCHEME_RE.test(trimmed)
  ) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password) return false;
    const allowedProtocol =
      parsed.protocol === 'https:' ||
      (Boolean(options?.allowHttp) && parsed.protocol === 'http:');
    if (!allowedProtocol) return false;
    if (hasBlockedPathPrefix(parsed.pathname, options?.blockedPathPrefixes)) {
      return false;
    }
  } catch {
    return false;
  }
  return options?.allowUrl ? options.allowUrl(trimmed) : true;
};

const sanitizeRecordValue = (
  value: unknown,
  depth: number,
  maxDepth: number,
  blockedPathPrefixes: readonly string[] | undefined,
  stats: { strippedMedia: boolean }
): unknown => {
  if (depth > maxDepth) return undefined;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (
      UNSAFE_LOCAL_SCHEME_RE.test(trimmed) ||
      hasBlockedPathPrefix(trimmed.split(/[?#]/, 1)[0], blockedPathPrefixes)
    ) {
      stats.strippedMedia = true;
      return undefined;
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value
      .map((item) =>
        sanitizeRecordValue(
          item,
          depth + 1,
          maxDepth,
          blockedPathPrefixes,
          stats
        )
      )
      .filter((item) => item !== undefined);
  }
  if (isRecordObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const cleaned = sanitizeRecordValue(
        v,
        depth + 1,
        maxDepth,
        blockedPathPrefixes,
        stats
      );
      if (cleaned !== undefined) {
        Object.defineProperty(out, k, {
          configurable: true,
          enumerable: true,
          value: cleaned,
          writable: true,
        });
      }
    }
    return out;
  }
  return value;
};

/**
 * Sanitizes a raw Plate `Value` array or `PersistedDocument` envelope with
 * bounded recursion depth, stripping unsafe `data:`/`blob:`/`javascript:` media
 * URLs, unwrapping invalid links, refilling empty containers, and remapping IDs.
 */
export const sanitizeImportDocument = (
  raw: unknown,
  options: SanitizeImportDocumentOptions = {}
): SanitizeImportDocumentResult => {
  const stats = { strippedMedia: false };
  const blockedNodeTypes = toLowercaseSet(options.blockedNodeTypes);
  const dropWhenEmptyNodeTypes = toLowercaseSet(options.dropWhenEmptyNodeTypes);
  const optionalLinkUrlNodeTypes = toLowercaseSet(
    options.optionalLinkUrlNodeTypes
  );
  const maxDepth = Math.max(0, options.maxDepth ?? DEFAULT_MAX_AST_DEPTH);
  const maxRecordDepth = Math.max(
    0,
    options.maxRecordDepth ?? DEFAULT_MAX_RECORD_DEPTH
  );
  const mediaUrlFields = options.mediaUrlFields ?? DEFAULT_MEDIA_URL_FIELDS;
  const isMediaElement = options.isMediaElement ?? defaultIsMediaElement;
  const isAllowedLinkUrl =
    options.isAllowedLinkUrl ??
    ((url: string) =>
      isSafeImportLinkUrl(url, {
        blockedPathPrefixes: options.blockedPathPrefixes,
      }));
  const isAllowedMediaUrl =
    options.isAllowedMediaUrl ??
    ((url: string) =>
      isSafeImportMediaUrl(url, {
        blockedPathPrefixes: options.blockedPathPrefixes,
      }));
  const { idMap } = options;

  const sanitizeTextNode = (
    node: Record<string, unknown>
  ): Record<string, unknown> => {
    const next: Record<string, unknown> = { ...node };
    for (const field of TEXT_LINK_URL_FIELDS) {
      const value = next[field];
      if (typeof value === 'string' && !isAllowedLinkUrl(value)) {
        delete next[field];
      }
    }
    for (const field of TEXT_MEDIA_URL_FIELDS) {
      const value = next[field];
      if (typeof value === 'string' && !isAllowedMediaUrl(value)) {
        stats.strippedMedia = true;
        delete next[field];
      }
    }
    return next;
  };

  const sanitizeNodeList = (
    nodes: readonly unknown[],
    depth: number
  ): unknown[] => {
    if (depth > maxDepth) return [];
    const out: unknown[] = [];

    for (const item of nodes) {
      if (!isRecordObject(item)) continue;

      if (typeof item.text === 'string') {
        out.push(sanitizeTextNode(item));
        continue;
      }

      const type = typeof item.type === 'string' ? item.type.toLowerCase() : '';
      if (blockedNodeTypes.has(type)) continue;

      if (isMediaElement(item)) {
        let hasDisallowed = false;
        for (const field of mediaUrlFields) {
          const value = item[field];
          if (typeof value === 'string' && !isAllowedMediaUrl(value)) {
            stats.strippedMedia = true;
            hasDisallowed = true;
            break;
          }
        }
        if (hasDisallowed) continue;
      }

      const rawChildren = Array.isArray(item.children) ? item.children : null;
      const sanitizedChildren = rawChildren
        ? sanitizeNodeList(rawChildren, depth + 1)
        : null;

      if (LINK_NODE_TYPES.has(type)) {
        const url = typeof item.url === 'string' ? item.url.trim() : '';
        if (!url || !isAllowedLinkUrl(url)) {
          if (sanitizedChildren) out.push(...sanitizedChildren);
          continue;
        }
      }

      const next: Record<string, unknown> = { ...item };
      if (!LINK_NODE_TYPES.has(type) && typeof next.url === 'string') {
        const trimmed = next.url.trim();
        if (BOOKMARK_NODE_TYPES.has(type)) {
          if (!isAllowedLinkUrl(trimmed)) continue;
        } else if (optionalLinkUrlNodeTypes.has(type)) {
          if (!isAllowedLinkUrl(trimmed)) delete next.url;
        } else if (!isAllowedMediaUrl(trimmed)) {
          stats.strippedMedia = true;
          delete next.url;
        }
      }

      for (const field of OPTIONAL_URL_FIELDS) {
        const value = next[field];
        if (typeof value !== 'string') continue;
        if (options.sanitizeOptionalUrl) {
          const sanitized = options.sanitizeOptionalUrl(value);
          if (sanitized === null && value.trim().length > 0) {
            stats.strippedMedia = true;
          }
          if (sanitized === null) delete next[field];
          else next[field] = sanitized;
        } else if (isAllowedMediaUrl(value)) {
          next[field] = value.trim();
        } else {
          stats.strippedMedia = true;
          delete next[field];
        }
      }

      if (typeof next.icon === 'string' && options.sanitizeIcon) {
        next.icon = options.sanitizeIcon(next.icon);
      }

      if (idMap) {
        if (typeof next.documentId === 'string' && idMap.has(next.documentId)) {
          next.documentId = idMap.get(next.documentId);
        }
        if (
          options.remapSlashRefs &&
          typeof next.ref === 'string' &&
          next.ref.startsWith('/') &&
          idMap.has(next.ref.slice(1))
        ) {
          next.ref = `/${idMap.get(next.ref.slice(1))}`;
        }
      }

      if (sanitizedChildren !== null) {
        if (
          sanitizedChildren.length === 0 &&
          dropWhenEmptyNodeTypes.has(type)
        ) {
          continue;
        }
        next.children =
          sanitizedChildren.length > 0
            ? sanitizedChildren
            : CONTAINER_NODE_TYPES.has(type)
              ? [emptyParagraph()]
              : [{ text: '' }];
      }

      out.push(next);
    }

    return out;
  };

  if (Array.isArray(raw)) {
    const cleaned = sanitizeNodeList(raw, 0);
    return {
      document: (cleaned.length > 0 ? cleaned : [emptyParagraph()]) as Value,
      strippedMedia: stats.strippedMedia,
    };
  }

  // Guest exports can predate versioned shared-state registers. Validate the
  // envelope before cleaning their record maps, never by opening an editor.
  const acceptsEnvelope = options.preserveExtendedEnvelope
    ? hasDocumentEnvelope
    : isPersistedDocument;
  if (!acceptsEnvelope(raw)) {
    return { document: null, strippedMedia: false };
  }

  const cleanedChildren = sanitizeNodeList(raw.document.children, 0);
  const children = (
    cleanedChildren.length > 0 ? cleanedChildren : [emptyParagraph()]
  ) as Value;

  if (!options.preserveExtendedEnvelope) {
    return {
      document: {
        ...raw,
        document: { children },
      },
      strippedMedia: stats.strippedMedia,
    };
  }

  const rawRoots = raw.document.roots;
  const sanitizedRoots =
    rawRoots && isRecordObject(rawRoots)
      ? Object.fromEntries(
          Object.entries(rawRoots).map(([key, nodes]) => {
            const cleaned = Array.isArray(nodes)
              ? sanitizeNodeList(nodes, 0)
              : [];
            return [
              key,
              (cleaned.length > 0 ? cleaned : [emptyParagraph()]) as Value,
            ];
          })
        )
      : undefined;

  const rawRecords = readAttachedDocumentRecords(raw.document);
  const sanitizedRecords =
    rawRecords && isRecordObject(rawRecords)
      ? (sanitizeRecordValue(
          rawRecords,
          0,
          maxRecordDepth,
          options.blockedPathPrefixes,
          stats
        ) as typeof raw.document.records)
      : undefined;

  return {
    document: {
      ...raw,
      document: deriveDocumentValue(raw.document, {
        children,
        records: sanitizedRecords,
        ...(sanitizedRoots ? { roots: sanitizedRoots } : {}),
      }),
    },
    strippedMedia: stats.strippedMedia,
  };
};
