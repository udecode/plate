import type { BlobHash, BlobUri } from './types';

const BLOB_HASH_RE = /^[0-9a-f]{64}$/;
const BLOB_URI_RE = /^blob:([0-9a-f]{64})$/;
const BLOB_URI_GLOBAL_RE = /\bblob:[0-9a-f]{64}\b/g;

/** Runtime type guard for a branded 64-character lowercase hex SHA-256 `BlobHash`. */
export const isBlobHash = (value: unknown): value is BlobHash =>
  typeof value === 'string' && BLOB_HASH_RE.test(value);

/** Parses a lowercase 64-character hex SHA-256 digest into a `BlobHash`, or returns `null`. */
export const parseBlobHash = (value: string): BlobHash | null =>
  isBlobHash(value) ? value : null;

/**
 * Runtime type guard for a canonical `blob:<sha256>` `BlobUri`.
 * Strictly disjoint from browser `URL.createObjectURL` strings (`blob:<origin>/<uuid>` and `blob:null/<uuid>`).
 */
export const isBlobUri = (value: unknown): value is BlobUri =>
  typeof value === 'string' && BLOB_URI_RE.test(value);

/** Parses a canonical `blob:<sha256>` string into a `BlobUri`, or returns `null`. */
export const parseBlobUri = (value: string): BlobUri | null =>
  isBlobUri(value) ? value : null;

/** Formats a validated `BlobHash` as its canonical `blob:<sha256>` `BlobUri`. */
export const formatBlobUri = (hash: BlobHash): BlobUri =>
  `blob:${hash}` as BlobUri;

/** Extracts the branded 64-char SHA-256 `BlobHash` from a canonical `BlobUri`. */
export const blobHashFromUri = (uri: BlobUri): BlobHash =>
  uri.slice(5) as BlobHash;

/** Extracts all canonical `blob:<sha256>` URIs occurring in an arbitrary string. */
export const extractBlobUrisFromText = (
  text: string,
  into: Set<BlobUri>
): void => {
  if (!text.includes('blob:')) return;

  BLOB_URI_GLOBAL_RE.lastIndex = 0;
  let match = BLOB_URI_GLOBAL_RE.exec(text);

  while (match !== null) {
    into.add(match[0] as BlobUri);
    match = BLOB_URI_GLOBAL_RE.exec(text);
  }
};

const hasBytesAt = (
  bytes: Uint8Array,
  offset: number,
  signature: readonly number[]
): boolean => {
  if (bytes.byteLength < offset + signature.length) return false;
  for (let i = 0; i < signature.length; i += 1) {
    if (bytes[offset + i] !== signature[i]) return false;
  }

  return true;
};

/**
 * Sniffs raw bytes against an explicit safe non-script media/document MIME allowlist.
 * Never returns active script-bearing types such as `text/html`, `image/svg+xml`, or `application/xhtml+xml`.
 */
export const sniffSafeBlobMimeType = (bytes: Uint8Array): string => {
  if (bytes.byteLength < 4) return 'application/octet-stream';

  // PNG
  if (hasBytesAt(bytes, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return 'image/png';
  }
  // JPEG
  if (hasBytesAt(bytes, 0, [0xff, 0xd8, 0xff])) {
    return 'image/jpeg';
  }
  // GIF87a / GIF89a
  if (
    hasBytesAt(bytes, 0, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) ||
    hasBytesAt(bytes, 0, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61])
  ) {
    return 'image/gif';
  }
  // RIFF -> WEBP or WAV
  if (
    hasBytesAt(bytes, 0, [0x52, 0x49, 0x46, 0x46]) &&
    bytes.byteLength >= 12
  ) {
    if (hasBytesAt(bytes, 8, [0x57, 0x45, 0x42, 0x50])) return 'image/webp';
    if (hasBytesAt(bytes, 8, [0x57, 0x41, 0x56, 0x45])) return 'audio/wav';
  }
  // BMP
  if (hasBytesAt(bytes, 0, [0x42, 0x4d])) {
    return 'image/bmp';
  }
  // PDF
  if (hasBytesAt(bytes, 0, [0x25, 0x50, 0x44, 0x46, 0x2d])) {
    return 'application/pdf';
  }
  // ISO BMFF (`ftyp` at offset 4) -> AVIF or MP4
  if (
    hasBytesAt(bytes, 4, [0x66, 0x74, 0x79, 0x70]) &&
    bytes.byteLength >= 12
  ) {
    if (
      hasBytesAt(bytes, 8, [0x61, 0x76, 0x69, 0x66]) ||
      hasBytesAt(bytes, 8, [0x61, 0x76, 0x69, 0x73])
    ) {
      return 'image/avif';
    }
    if (
      hasBytesAt(bytes, 8, [0x6d, 0x70, 0x34, 0x31]) ||
      hasBytesAt(bytes, 8, [0x6d, 0x70, 0x34, 0x32]) ||
      hasBytesAt(bytes, 8, [0x69, 0x73, 0x6f, 0x6d]) ||
      hasBytesAt(bytes, 8, [0x69, 0x73, 0x6f, 0x32]) ||
      hasBytesAt(bytes, 8, [0x4d, 0x34, 0x41, 0x20])
    ) {
      return 'video/mp4';
    }
  }
  // EBML / WebM
  if (hasBytesAt(bytes, 0, [0x1a, 0x45, 0xdf, 0xa3])) {
    return 'video/webm';
  }
  // Ogg
  if (hasBytesAt(bytes, 0, [0x4f, 0x67, 0x67, 0x53])) {
    return 'audio/ogg';
  }
  // FLAC
  if (hasBytesAt(bytes, 0, [0x66, 0x4c, 0x61, 0x43])) {
    return 'audio/flac';
  }
  // MP3 (ID3 tag or MPEG frame sync)
  if (
    hasBytesAt(bytes, 0, [0x49, 0x44, 0x33]) ||
    (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)
  ) {
    return 'audio/mpeg';
  }

  return 'application/octet-stream';
};
