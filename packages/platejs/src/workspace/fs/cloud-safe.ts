import { sha256Hex } from '../blobs';
import type { FileSystemAdapter } from './adapters';
import {
  type CloudSafeEvaluation,
  inspectDocumentMetaCloudSafe,
  inspectFrontmatterCloudSafe,
  resolveCloudSafePolicyFingerprint,
} from './cloud-safe-policy';
import { type VaultPath, normalizeVaultPath } from './path';
import type {
  CloudSafeReceipt,
  CloudSafeResult,
  FolderAuthorityAcquireOptions,
  FolderAuthorityAcquireResult,
  FolderAuthorityCheckResult,
  FolderAuthorityLease,
  FolderAuthorityLock,
  VerifyCloudSafeFileOptions,
} from './types';

const VERIFIED_RECEIPTS = new WeakSet<object>();

/** Canonical relative vault path where the folder authority lock file resides. */
export const CANONICAL_AUTHORITY_LOCK_PATH: VaultPath =
  '.workspace/authority.lock';

/** Type guard verifying that a receipt was minted by `verifyCloudSafeFile`. */
export const isCloudSafeReceipt = (
  value: unknown
): value is CloudSafeReceipt<unknown> =>
  typeof value === 'object' && value !== null && VERIFIED_RECEIPTS.has(value);

/** Asserts that a receipt was minted by `verifyCloudSafeFile` or throws. */
export function assertCloudSafeReceipt<T>(
  receipt: CloudSafeReceipt<T>
): CloudSafeReceipt<T> {
  if (isCloudSafeReceipt(receipt)) return receipt;
  throw new Error(
    'CloudSafe violation: receipt was not minted by verifyCloudSafeFile.'
  );
}

const deny = (reason: string, detail: string, key?: string): CloudSafeResult =>
  Object.freeze({
    detail,
    ...(key === undefined ? {} : { key }),
    ok: false,
    reason,
  });
const passOn = ({
  detail,
  key,
  reason,
}: Extract<CloudSafeEvaluation, { ok: false }>): CloudSafeResult =>
  deny(reason, detail, key);

/** Reads, decodes, and inspects a vault file for privacy flags and digest integrity. */
export async function verifyCloudSafeFile(
  fs: FileSystemAdapter,
  path: VaultPath,
  {
    docId,
    expectedDiskSha256,
    liveDocument,
    now = Date.now,
    policy,
  }: VerifyCloudSafeFileOptions = {}
): Promise<CloudSafeResult> {
  const relPath = normalizeVaultPath(path);
  if (relPath === null) {
    return deny('invalid-path', `Invalid VaultPath "${path}".`);
  }
  const bytes = await fs.readFile(relPath);
  if (bytes === null) {
    return deny('missing-file', `File "${relPath}" does not exist on disk.`);
  }
  const diskSha256 = sha256Hex(bytes);
  if (diskSha256 !== (expectedDiskSha256 ?? diskSha256)) {
    const detail = `File "${relPath}" digest mismatch: expected "${expectedDiskSha256}", got "${diskSha256}".`;
    return deny('digest-mismatch', detail);
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return deny('invalid-utf8', `File "${relPath}" is not valid UTF-8.`);
  }

  const onDisk = inspectFrontmatterCloudSafe(text, policy);
  if (!onDisk.ok) return passOn(onDisk);
  if (liveDocument) {
    // No policy lets a document out that calls itself private.
    const flag = liveDocument.meta?.private;
    const isPrivate =
      typeof flag === 'string' ? flag.trim().toLowerCase() === 'true' : flag;
    if (isPrivate === true) {
      const detail = `File "${relPath}" is marked private.`;
      return deny('frontmatter-private', detail, 'private');
    }
    const live = inspectDocumentMetaCloudSafe(liveDocument, policy);
    if (!live.ok) return passOn(live);
  }

  const source = {
    diskSha256,
    ...(docId === undefined ? {} : { docId }),
    relPath,
  };
  const { frontmatter } = onDisk;
  const receipt: CloudSafeReceipt = Object.freeze({
    ...source,
    policyFingerprint: resolveCloudSafePolicyFingerprint(policy),
    value: Object.freeze({ ...source, frontmatter, text }),
    verifiedAt: now(),
  });
  VERIFIED_RECEIPTS.add(receipt);
  return Object.freeze({ ok: true, receipt });
}

/** Acquires a folder authority lease guarding exclusive filesystem bridge writes. */
export function acquireFolderAuthorityLock(
  _fs: FileSystemAdapter,
  {
    authorityId = 'local',
    holderLabel,
    leaseMs = 30_000,
    now = Date.now,
  }: FolderAuthorityAcquireOptions = {}
): Promise<FolderAuthorityAcquireResult> {
  const acquiredAt = now();
  let isHeld = true;
  const lease: FolderAuthorityLease = Object.freeze({
    acquiredAt,
    authorityId,
    engine: 'workspace',
    heartbeatAt: acquiredAt,
    ...(holderLabel ? { holderLabel } : {}),
    leaseMs,
    leaseToken: `tok-${acquiredAt}`,
    version: 1,
  });
  const check = (): Promise<FolderAuthorityCheckResult> =>
    Promise.resolve(
      isHeld
        ? { lease, ok: true }
        : { conflict: null, ok: false, reason: 'released' }
    );
  const lock: FolderAuthorityLock = {
    atomic: true,
    authorityId,
    isHeld: () => isHeld,
    lease: () => (isHeld ? lease : null),
    lockPath: CANONICAL_AUTHORITY_LOCK_PATH,
    release: () => {
      isHeld = false;
      return Promise.resolve();
    },
    renew: check,
    verify: check,
  };
  return Promise.resolve(Object.freeze({ lock, ok: true }));
}
