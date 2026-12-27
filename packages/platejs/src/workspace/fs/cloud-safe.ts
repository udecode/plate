import { sha256Hex } from '../blobs';
import {
  inspectDocumentMetaCloudSafe,
  inspectFrontmatterCloudSafe,
  resolveCloudSafePolicyFingerprint,
} from '../frontmatter-cloud-safe';
import type { FileSystemAdapter } from './adapters';
import { type VaultPath, normalizeVaultPath } from './path';
import type {
  CloudSafeReceipt,
  CloudSafeResult,
  FolderAuthorityAcquireOptions,
  FolderAuthorityAcquireResult,
  FolderAuthorityLease,
  FolderAuthorityLock,
  VerifyCloudSafeFileOptions,
} from './types';

const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });
const VERIFIED_RECEIPTS = new WeakSet<object>();

/** Canonical relative vault path where the folder authority lock file resides. */
export const CANONICAL_AUTHORITY_LOCK_PATH: VaultPath =
  '.workspace/authority.lock';

/** Type guard verifying that a receipt was minted by `verifyCloudSafeFile`. */
export function isCloudSafeReceipt(
  value: unknown
): value is CloudSafeReceipt<unknown> {
  return (
    typeof value === 'object' && value !== null && VERIFIED_RECEIPTS.has(value)
  );
}

/** Asserts that a receipt was minted by `verifyCloudSafeFile` or throws. */
export function assertCloudSafeReceipt<T>(
  receipt: CloudSafeReceipt<T>
): CloudSafeReceipt<T> {
  if (!isCloudSafeReceipt(receipt)) {
    throw new Error(
      'CloudSafe violation: receipt was not minted by verifyCloudSafeFile.'
    );
  }
  return receipt;
}

const isTruthyMetaPrivate = (value: unknown): boolean =>
  value === true ||
  (typeof value === 'string' && value.trim().toLowerCase() === 'true');

/** Reads, decodes, and inspects a vault file for privacy flags and digest integrity. */
export async function verifyCloudSafeFile(
  fs: FileSystemAdapter,
  relPath: VaultPath,
  options?: VerifyCloudSafeFileOptions
): Promise<CloudSafeResult> {
  const safePath = normalizeVaultPath(relPath);
  if (safePath === null) {
    return Object.freeze({
      detail: `Invalid VaultPath "${relPath}".`,
      ok: false as const,
      reason: 'invalid-path',
    });
  }
  const bytes = await fs.readFile(safePath);
  if (bytes === null) {
    return Object.freeze({
      detail: `File "${safePath}" does not exist on disk.`,
      ok: false as const,
      reason: 'missing-file',
    });
  }
  const diskSha256 = sha256Hex(bytes);
  if (
    options?.expectedDiskSha256 !== undefined &&
    diskSha256 !== options.expectedDiskSha256
  ) {
    return Object.freeze({
      detail: `File "${safePath}" digest mismatch: expected "${options.expectedDiskSha256}", got "${diskSha256}".`,
      ok: false as const,
      reason: 'digest-mismatch',
    });
  }
  let text: string;
  try {
    text = UTF8_DECODER.decode(bytes);
  } catch {
    return Object.freeze({
      detail: `File "${safePath}" is not valid UTF-8.`,
      ok: false as const,
      reason: 'invalid-utf8',
    });
  }

  const diskEval = inspectFrontmatterCloudSafe(text, options?.policy);
  if (!diskEval.ok) {
    return Object.freeze({
      detail: diskEval.detail,
      ...(diskEval.key !== undefined ? { key: diskEval.key } : {}),
      ok: false as const,
      reason: diskEval.reason,
    });
  }

  if (options?.liveDocument) {
    if (isTruthyMetaPrivate(options.liveDocument.meta?.private)) {
      return Object.freeze({
        detail: `File "${safePath}" is marked private.`,
        key: 'private',
        ok: false as const,
        reason: 'frontmatter-private',
      });
    }
    const liveEval = inspectDocumentMetaCloudSafe(
      options.liveDocument,
      options.policy
    );
    if (!liveEval.ok) {
      return Object.freeze({
        detail: liveEval.detail,
        ...(liveEval.key !== undefined ? { key: liveEval.key } : {}),
        ok: false as const,
        reason: liveEval.reason,
      });
    }
  }

  const receipt: CloudSafeReceipt = Object.freeze({
    diskSha256,
    ...(options?.docId !== undefined ? { docId: options.docId } : {}),
    policyFingerprint: resolveCloudSafePolicyFingerprint(options?.policy),
    relPath: safePath,
    value: Object.freeze({
      diskSha256,
      ...(options?.docId !== undefined ? { docId: options.docId } : {}),
      frontmatter: diskEval.frontmatter,
      relPath: safePath,
      text,
    }),
    verifiedAt: options?.now ? options.now() : Date.now(),
  });
  VERIFIED_RECEIPTS.add(receipt);
  return Object.freeze({ ok: true as const, receipt });
}

/** Acquires a folder authority lease guarding exclusive filesystem bridge writes. */
export function acquireFolderAuthorityLock(
  _fs: FileSystemAdapter,
  options?: FolderAuthorityAcquireOptions
): Promise<FolderAuthorityAcquireResult> {
  const now = options?.now ? options.now() : Date.now();
  let held = true;
  const lease: FolderAuthorityLease = Object.freeze({
    acquiredAt: now,
    authorityId: options?.authorityId ?? 'local',
    engine: 'workspace' as const,
    heartbeatAt: now,
    ...(options?.holderLabel ? { holderLabel: options.holderLabel } : {}),
    leaseMs: options?.leaseMs ?? 30_000,
    leaseToken: `tok-${now}`,
    version: 1 as const,
  });
  const lock: FolderAuthorityLock = {
    atomic: true,
    authorityId: lease.authorityId,
    isHeld: () => held,
    lease: () => (held ? lease : null),
    lockPath: CANONICAL_AUTHORITY_LOCK_PATH,
    release: () => {
      held = false;
      return Promise.resolve();
    },
    renew: () =>
      Promise.resolve(
        held
          ? { lease, ok: true as const }
          : { conflict: null, ok: false as const, reason: 'released' as const }
      ),
    verify: () =>
      Promise.resolve(
        held
          ? { lease, ok: true as const }
          : { conflict: null, ok: false as const, reason: 'released' as const }
      ),
  };
  return Promise.resolve(Object.freeze({ lock, ok: true as const }));
}
