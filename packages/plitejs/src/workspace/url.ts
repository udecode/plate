import { WorkspaceError } from './errors';
import type { DocId, DocUrl, ParsedDocUrl } from './types';

const DOC_URL_PREFIX = 'doc://';
const DOC_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const FORBIDDEN_SEGMENT_CHAR = /[\s/?#]/;
const FORBIDDEN_DOC_IDS = new Set([
  '.',
  '..',
  '__proto__',
  'constructor',
  'prototype',
]);

/** Type guard verifying that `value` is a valid canonical workspace `DocId`. */
export const isValidDocId = (value: unknown): value is DocId =>
  typeof value === 'string' &&
  DOC_ID_PATTERN.test(value) &&
  !FORBIDDEN_DOC_IDS.has(value);

/** Parses and validates a raw string into a branded `DocId`, or returns `null`. */
export const parseDocId = (value: string): DocId | null =>
  isValidDocId(value) ? value : null;

const hasControlChar = (value: string): boolean => {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);

    if (code <= 0x1f || code === 0x7f) return true;
  }

  return false;
};

const isValidAnchorSegment = (value: string): boolean =>
  value.length > 0 &&
  value.length <= 256 &&
  !hasControlChar(value) &&
  !FORBIDDEN_SEGMENT_CHAR.test(value) &&
  !FORBIDDEN_DOC_IDS.has(value);

const decodeComponentStrict = (raw: string): string | null => {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
};

/**
 * Parses a canonical `doc://<id>[?root=<root>][#<blockId>]` URL.
 * Returns `null` for any non-canonical, malformed, or path-traversing input.
 */
export const parseDocUrl = (input: string): ParsedDocUrl | null => {
  if (typeof input !== 'string' || !input.startsWith(DOC_URL_PREFIX)) {
    return null;
  }

  const rest = input.slice(DOC_URL_PREFIX.length);

  if (rest.length === 0) return null;

  let beforeHash = rest;
  let blockId: string | undefined;
  const hashIndex = rest.indexOf('#');

  if (hashIndex !== -1) {
    beforeHash = rest.slice(0, hashIndex);
    const rawBlock = rest.slice(hashIndex + 1);

    if (rawBlock.length === 0 || rawBlock.includes('#')) return null;
    const decodedBlock = decodeComponentStrict(rawBlock);

    if (decodedBlock === null || !isValidAnchorSegment(decodedBlock)) {
      return null;
    }
    blockId = decodedBlock;
  }

  let rawId = beforeHash;
  let root: string | undefined;
  const queryIndex = beforeHash.indexOf('?');

  if (queryIndex !== -1) {
    rawId = beforeHash.slice(0, queryIndex);
    const rawQuery = beforeHash.slice(queryIndex + 1);

    if (
      rawQuery.length === 0 ||
      rawQuery.includes('?') ||
      rawQuery.includes('&')
    ) {
      return null;
    }
    if (!rawQuery.startsWith('root=')) return null;

    const rawRoot = rawQuery.slice('root='.length);

    if (rawRoot.length === 0) return null;
    const decodedRoot = decodeComponentStrict(rawRoot);

    if (decodedRoot === null || !isValidAnchorSegment(decodedRoot)) {
      return null;
    }
    root = decodedRoot;
  }

  if (rawId.includes('/') || !isValidDocId(rawId)) return null;

  return Object.freeze({
    id: rawId,
    ...(root !== undefined ? { root } : {}),
    ...(blockId !== undefined ? { blockId } : {}),
  });
};

/** Type guard verifying that `value` is a valid canonical `doc://...` `DocUrl`. */
export const isDocUrl = (value: unknown): value is DocUrl =>
  typeof value === 'string' && parseDocUrl(value) !== null;

/**
 * Formats a `DocId`, existing `DocUrl`, or `ParsedDocUrl` into a canonical
 * `doc://<id>[?root=<root>][#<blockId>]` URL.
 */
export const formatDocUrl = (target: DocId | DocUrl | ParsedDocUrl): DocUrl => {
  let parsed: ParsedDocUrl;

  if (typeof target === 'string') {
    if (target.startsWith(DOC_URL_PREFIX)) {
      const existing = parseDocUrl(target);

      if (!existing) {
        throw new WorkspaceError(
          'invalid-url',
          `Invalid workspace document URL: "${target}".`
        );
      }
      parsed = existing;
    } else {
      if (!isValidDocId(target)) {
        throw new WorkspaceError(
          'invalid-doc-id',
          `Invalid workspace document ID: "${target}".`
        );
      }
      parsed = { id: target };
    }
  } else {
    if (!isValidDocId(target.id)) {
      throw new WorkspaceError(
        'invalid-doc-id',
        `Invalid workspace document ID: "${String(target.id)}".`
      );
    }
    if (target.root !== undefined && !isValidAnchorSegment(target.root)) {
      throw new WorkspaceError(
        'invalid-url',
        `Invalid workspace document URL root: "${target.root}".`,
        { docId: target.id }
      );
    }
    if (target.blockId !== undefined && !isValidAnchorSegment(target.blockId)) {
      throw new WorkspaceError(
        'invalid-url',
        `Invalid workspace document URL block anchor: "${target.blockId}".`,
        { docId: target.id }
      );
    }
    parsed = target;
  }

  let url = `${DOC_URL_PREFIX}${parsed.id}`;

  if (parsed.root !== undefined) {
    url += `?root=${encodeURIComponent(parsed.root)}`;
  }
  if (parsed.blockId !== undefined) {
    url += `#${encodeURIComponent(parsed.blockId)}`;
  }

  return url as DocUrl;
};

/** Resolves a `DocId | DocUrl` input into its canonical validated `DocId`. */
export const resolveDocIdInput = (idOrUrl: DocId | DocUrl): DocId => {
  if (typeof idOrUrl !== 'string') {
    throw new WorkspaceError(
      'invalid-doc-id',
      'Workspace document reference must be a string.'
    );
  }
  if (idOrUrl.startsWith(DOC_URL_PREFIX)) {
    const parsed = parseDocUrl(idOrUrl);

    if (!parsed) {
      throw new WorkspaceError(
        'invalid-url',
        `Invalid workspace document URL: "${idOrUrl}".`
      );
    }

    return parsed.id;
  }
  if (!isValidDocId(idOrUrl)) {
    throw new WorkspaceError(
      'invalid-doc-id',
      `Invalid workspace document ID: "${idOrUrl}".`
    );
  }

  return idOrUrl;
};
