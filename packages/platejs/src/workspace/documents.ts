import { type DocId, isValidDocId } from './types';

/** Canonical `doc://` URL string identifying a workspace document or block. */
export type DocUrl = `doc://${string}`;

/** Parsed components of a `doc://` URL including document ID, root, and block ID. */
export interface ParsedDocUrl {
  readonly blockId?: string;
  readonly id: DocId;
  readonly root?: string;
}

/** Formats a document ID or parsed target into a canonical `doc://` URL. */
export function formatDocUrl(target: DocId | ParsedDocUrl | string): DocUrl {
  if (typeof target === 'string') {
    if (target.startsWith('doc://')) {
      return target as DocUrl;
    }
    return `doc://${encodeURIComponent(target)}`;
  }
  let url = `doc://${target.id}`;
  if (target.root !== undefined) {
    url += `?root=${encodeURIComponent(target.root)}`;
  }
  if (target.blockId !== undefined) {
    url += `#${encodeURIComponent(target.blockId)}`;
  }
  return url as DocUrl;
}

/** Parses a `doc://` URL into its validated document ID, root, and block ID. */
export function parseDocUrl(url: string): ParsedDocUrl | null {
  if (typeof url !== 'string' || !url.startsWith('doc://')) return null;
  const rest = url.slice('doc://'.length);
  if (rest.length === 0) return null;
  let beforeHash = rest;
  let blockId: string | undefined;
  const hashIdx = rest.indexOf('#');
  if (hashIdx !== -1) {
    beforeHash = rest.slice(0, hashIdx);
    const rawBlock = rest.slice(hashIdx + 1);
    if (!rawBlock) return null;
    try {
      blockId = decodeURIComponent(rawBlock);
    } catch {
      return null;
    }
  }
  let rawId = beforeHash;
  let root: string | undefined;
  const qIdx = beforeHash.indexOf('?');
  if (qIdx !== -1) {
    rawId = beforeHash.slice(0, qIdx);
    const rawQuery = beforeHash.slice(qIdx + 1);
    if (!rawQuery.startsWith('root=')) return null;
    try {
      root = decodeURIComponent(rawQuery.slice('root='.length));
    } catch {
      return null;
    }
  }
  let decodedId = rawId;
  try {
    decodedId = decodeURIComponent(rawId);
  } catch {
    return null;
  }
  if (!isValidDocId(decodedId)) return null;
  return Object.freeze({
    id: decodedId,
    ...(root !== undefined ? { root } : {}),
    ...(blockId !== undefined ? { blockId } : {}),
  });
}

/** Type guard checking whether a value is a valid `doc://` URL. */
export function isDocUrl(value: unknown): value is DocUrl {
  return typeof value === 'string' && parseDocUrl(value) !== null;
}
