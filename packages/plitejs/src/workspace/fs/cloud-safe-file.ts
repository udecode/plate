import type { EditorDocumentValue } from '../../interfaces/editor';
import type { EditorJsonValue } from '../../interfaces/json';
import { sha256HexSync } from '../../sync/wire/sha256';
import {
  type CloudSafeDenialReason,
  type CloudSafePolicy,
  deepFreeze,
  inspectDocumentMetaCloudSafe,
  inspectFrontmatterCloudSafe,
  resolveCloudSafePolicyFingerprint,
} from '../frontmatter-cloud-safe';
import type { DocId } from '../types';
import type { FileSystemAdapter, VaultPath } from './fs-adapter';

const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });

/** Immutable verified disk payload carried inside a `CloudSafeReceipt`. */
export type CloudSafeFilePayload = Readonly<{
  diskSha256: string;
  docId?: DocId;
  frontmatter: Readonly<Record<string, EditorJsonValue>> | null;
  relPath: VaultPath;
  text: string;
}>;

/**
 * Unforgeable runtime-verified CloudSafe authorization receipt.
 * Backed by a module-private `WeakSet` so object spreads (`{ ...receipt, value: evil }`)
 * or structural casts cannot pass `isCloudSafeReceipt` or `assertCloudSafeReceipt`.
 */
export interface CloudSafeReceipt<T> {
  readonly diskSha256: string;
  readonly docId?: DocId;
  readonly policyFingerprint: string;
  readonly relPath: VaultPath;
  readonly value: Readonly<T>;
  readonly verifiedAt: number;
}

/** Result returned by `verifyCloudSafeFile` and `bridge.checkCloudSafe`. */
export type CloudSafeResult<T> =
  | Readonly<{ ok: true; receipt: CloudSafeReceipt<T> }>
  | Readonly<{
      detail: string;
      key?: string;
      ok: false;
      reason: CloudSafeDenialReason;
    }>;

/** Options for `verifyCloudSafeFile`. */
export type VerifyCloudSafeFileOptions = Readonly<{
  docId?: DocId;
  expectedDiskSha256?: string;
  /** Live in-memory document checked alongside disk; denies if EITHER denies. */
  liveDocument?: EditorDocumentValue;
  now?: () => number;
  policy?: CloudSafePolicy;
}>;

const verifiedReceipts = new WeakSet<object>();

const mintCloudSafeReceipt = <T>(
  params: Readonly<{
    diskSha256: string;
    docId?: DocId;
    policyFingerprint: string;
    relPath: VaultPath;
    value: T;
    verifiedAt: number;
  }>
): CloudSafeReceipt<T> => {
  const receipt: CloudSafeReceipt<T> = Object.freeze({
    diskSha256: params.diskSha256,
    ...(params.docId !== undefined ? { docId: params.docId } : {}),
    policyFingerprint: params.policyFingerprint,
    relPath: params.relPath,
    value: deepFreeze(params.value),
    verifiedAt: params.verifiedAt,
  });

  verifiedReceipts.add(receipt);

  return receipt;
};

/** True only for genuine, un-cloned `CloudSafeReceipt` instances minted by `verifyCloudSafeFile`. */
export const isCloudSafeReceipt = (
  value: unknown
): value is CloudSafeReceipt<unknown> =>
  typeof value === 'object' && value !== null && verifiedReceipts.has(value);

/**
 * Runtime send-time guard: asserts `receipt` is a genuine unforgeable `CloudSafeReceipt`
 * and (when `expectedPolicy` is provided) matches the current policy fingerprint.
 */
export const assertCloudSafeReceipt = <T>(
  receipt: CloudSafeReceipt<T>,
  expectedPolicy?: CloudSafePolicy,
  expectedDiskSha256?: string
): CloudSafeReceipt<T> => {
  if (!isCloudSafeReceipt(receipt)) {
    throw new Error(
      'CloudSafe violation: receipt was not minted by verifyCloudSafeFile (cloned or forged).'
    );
  }
  if (
    expectedPolicy !== undefined &&
    receipt.policyFingerprint !==
      resolveCloudSafePolicyFingerprint(expectedPolicy)
  ) {
    throw new Error(
      'CloudSafe violation: receipt policy fingerprint does not match current send policy.'
    );
  }
  if (
    expectedDiskSha256 !== undefined &&
    receipt.diskSha256 !== expectedDiskSha256
  ) {
    throw new Error(
      'CloudSafe violation: receipt diskSha256 does not match current file digest.'
    );
  }

  return receipt;
};

/**
 * Performs a fresh disk re-read of `relPath`, hashes raw bytes before fatal UTF-8 decode,
 * evaluates both disk frontmatter and optional live document frontmatter fail-closed,
 * and mints an unforgeable `CloudSafeReceipt<CloudSafeFilePayload>`.
 */
export const verifyCloudSafeFile = async (
  fs: FileSystemAdapter,
  relPath: VaultPath,
  options?: VerifyCloudSafeFileOptions
): Promise<CloudSafeResult<CloudSafeFilePayload>> => {
  const rawBytes = await fs.readFile(relPath);

  if (rawBytes === null) {
    return Object.freeze({
      detail: `File "${relPath}" does not exist on disk.`,
      ok: false,
      reason: 'missing-file',
    });
  }

  const diskSha256 = sha256HexSync(rawBytes);

  if (
    options?.expectedDiskSha256 !== undefined &&
    diskSha256 !== options.expectedDiskSha256
  ) {
    return Object.freeze({
      detail: `Disk SHA-256 mismatch for "${relPath}" (expected ${options.expectedDiskSha256}, actual ${diskSha256}).`,
      ok: false,
      reason: 'disk-hash-mismatch',
    });
  }

  const diskEval = inspectFrontmatterCloudSafe(rawBytes, options?.policy);

  if (!diskEval.ok) {
    return diskEval;
  }

  if (options?.liveDocument !== undefined) {
    const liveEval = inspectDocumentMetaCloudSafe(
      options.liveDocument,
      options.policy
    );

    if (!liveEval.ok) {
      return liveEval;
    }
  }

  let text: string;

  try {
    text = UTF8_DECODER.decode(rawBytes);
  } catch {
    return Object.freeze({
      detail: `File "${relPath}" is not valid UTF-8.`,
      ok: false,
      reason: 'frontmatter-malformed',
    });
  }

  const payload: CloudSafeFilePayload = {
    diskSha256,
    ...(options?.docId !== undefined ? { docId: options.docId } : {}),
    frontmatter: diskEval.frontmatter,
    relPath,
    text,
  };

  return Object.freeze({
    ok: true,
    receipt: mintCloudSafeReceipt({
      diskSha256,
      docId: options?.docId,
      policyFingerprint: resolveCloudSafePolicyFingerprint(options?.policy),
      relPath,
      value: payload,
      verifiedAt: (options?.now ?? Date.now)(),
    }),
  });
};
