import { isPlainObject } from '../../sync/wire/json';
import { sha256HexSync } from '../../sync/wire/sha256';
import {
  type FileSystemAdapter,
  normalizeVaultPath,
  type VaultPath,
} from './fs-adapter';

const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });

/** Canonical vault lock path shared by every workspace authority. */
export const CANONICAL_AUTHORITY_LOCK_PATH = normalizeVaultPath(
  '.workspace/authority.lock'
) as VaultPath;

const DEFAULT_LEASE_MS = 30_000;

/** Classification of a conflicting external sync engine or lock artifact. */
export type ForeignSyncSentinelKind =
  | 'custom'
  | 'foreign-lock'
  | 'icloud-conflict'
  | 'obsidian-relay'
  | 'obsidian-sync'
  | 'peerdraft';

/** Detected conflicting sync sentinel inside a vault folder. */
export type ForeignSyncSentinel = Readonly<{
  kind: ForeignSyncSentinelKind;
  label: string;
  path: VaultPath;
}>;

/** Persisted single-authority lease stored at `CANONICAL_AUTHORITY_LOCK_PATH`. */
export type FolderAuthorityLease = Readonly<{
  acquiredAt: number;
  authorityId: string;
  engine: 'workspace';
  heartbeatAt: number;
  holderLabel?: string;
  leaseMs: number;
  /** Unique fencing token minted per lock acquisition to prevent same-ID stale clobber. */
  leaseToken: string;
  version: 1;
}>;

/** Structured conflict describing why folder authority could not be acquired or retained. */
export type FolderAuthorityConflict =
  | Readonly<{
      holder: FolderAuthorityLease;
      kind: 'already-locked';
      lockPath: VaultPath;
    }>
  | Readonly<{
      kind: 'foreign-sync-detected';
      sentinels: readonly [ForeignSyncSentinel, ...ForeignSyncSentinel[]];
    }>;

/** Options for acquiring the canonical single-authority folder lock. */
export type FolderAuthorityAcquireOptions = Readonly<{
  authorityId?: string;
  /** Optional additional sentinel scanner for custom sync engines. */
  detectForeignSync?: (
    fs: FileSystemAdapter
  ) => Promise<readonly ForeignSyncSentinel[]>;
  /** Optional custom sentinel file paths to treat as foreign sync authorities. */
  foreignSentinelPaths?: ReadonlyArray<
    Readonly<{
      kind: ForeignSyncSentinelKind;
      label: string;
      path: string;
    }>
  >;
  holderLabel?: string;
  /** Positive integer lease duration in milliseconds (default `30_000`). */
  leaseMs?: number;
  /** Clock provider for deterministic testing (defaults to `Date.now`). */
  now?: () => number;
  /** Allow reclaiming an expired lease whose `now() - heartbeatAt >= leaseMs` (default `true`). */
  stealStale?: boolean;
}>;

/** Result of `lock.verify()` or `lock.renew()`. */
export type FolderAuthorityCheckResult =
  | Readonly<{ lease: FolderAuthorityLease; ok: true }>
  | Readonly<{
      conflict: FolderAuthorityConflict | null;
      ok: false;
      reason: 'authority-lost' | 'foreign-sync-detected' | 'released';
    }>;

/** Result of `acquireFolderAuthorityLock`. */
export type FolderAuthorityAcquireResult =
  | Readonly<{ lock: FolderAuthorityLock; ok: true }>
  | Readonly<{ conflict: FolderAuthorityConflict; ok: false }>;

/** Options for `lock.verify()`. */
export type FolderAuthorityVerifyOptions = Readonly<{
  /** Skip full directory sentinel scan during batched vault loops (default `false`). */
  skipSentinelScan?: boolean;
}>;

/** Options for `lock.renew()`. */
export type FolderAuthorityRenewOptions = Readonly<{
  /**
   * When `true`, allows atomically reclaiming an expired lease ONLY if the lock file
   * on disk still holds this exact lock's `authorityId` and `leaseToken` (uncontested
   * idle/sleep expiry with zero foreign sync sentinels).
   */
  reclaimUncontested?: boolean;
}>;

/** Exclusive single-authority folder lease preventing double-coverage corruption. */
export type FolderAuthorityLock = Readonly<{
  readonly authorityId: string;
  /** True when the underlying `FileSystemAdapter` supports atomic lock CAS primitives. */
  readonly atomic: boolean;
  isHeld: () => boolean;
  lease: () => FolderAuthorityLease | null;
  readonly lockPath: VaultPath;
  release: () => Promise<void>;
  renew: (
    options?: FolderAuthorityRenewOptions
  ) => Promise<FolderAuthorityCheckResult>;
  verify: (
    options?: FolderAuthorityVerifyOptions
  ) => Promise<FolderAuthorityCheckResult>;
}>;

const DEFAULT_SENTINEL_PATHS: ReadonlyArray<
  Readonly<{
    kind: ForeignSyncSentinelKind;
    label: string;
    path: VaultPath;
  }>
> = Object.freeze([
  {
    kind: 'obsidian-relay',
    label: 'Obsidian Relay plugin configuration',
    path: normalizeVaultPath('.obsidian/plugins/relay/data.json') as VaultPath,
  },
  {
    kind: 'obsidian-sync',
    label: 'Obsidian Sync configuration',
    path: normalizeVaultPath('.obsidian/sync.json') as VaultPath,
  },
  {
    kind: 'peerdraft',
    label: 'Peerdraft Obsidian plugin configuration',
    path: normalizeVaultPath(
      '.obsidian/plugins/peerdraft/data.json'
    ) as VaultPath,
  },
  {
    kind: 'peerdraft',
    label: 'Peerdraft vault configuration',
    path: normalizeVaultPath('.peerdraft.json') as VaultPath,
  },
]);

const lockFsRegistry = new WeakMap<FolderAuthorityLock, FileSystemAdapter>();

/** Internal guard verifying that an injected `FolderAuthorityLock` belongs to `fs`. */
export const isLockBoundToFileSystem = (
  lock: FolderAuthorityLock,
  fs: FileSystemAdapter
): boolean => lockFsRegistry.get(lock) === fs;

const generateRandomHex = (byteLength: number): string => {
  const bytes = new Uint8Array(byteLength);

  crypto.getRandomValues(bytes);
  let hex = '';

  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, '0');
  }

  return hex;
};

const generateAuthorityId = (): string => `auth-${generateRandomHex(12)}`;

const generateLeaseToken = (): string => `lease-${generateRandomHex(12)}`;

const parseLeaseBytes = (
  bytes: Uint8Array
):
  | Readonly<{ lease: FolderAuthorityLease; ok: true }>
  | Readonly<{ ok: false }> => {
  try {
    const raw = JSON.parse(UTF8_DECODER.decode(bytes)) as unknown;

    if (!isPlainObject(raw)) return { ok: false };
    if (
      raw.version !== 1 ||
      raw.engine !== 'workspace' ||
      typeof raw.authorityId !== 'string' ||
      raw.authorityId.length === 0 ||
      typeof raw.acquiredAt !== 'number' ||
      !Number.isFinite(raw.acquiredAt) ||
      typeof raw.heartbeatAt !== 'number' ||
      !Number.isFinite(raw.heartbeatAt) ||
      typeof raw.leaseMs !== 'number' ||
      !Number.isSafeInteger(raw.leaseMs) ||
      raw.leaseMs <= 0 ||
      typeof raw.leaseToken !== 'string' ||
      raw.leaseToken.length === 0
    ) {
      return { ok: false };
    }
    if (raw.holderLabel !== undefined && typeof raw.holderLabel !== 'string') {
      return { ok: false };
    }

    return {
      lease: Object.freeze({
        acquiredAt: raw.acquiredAt,
        authorityId: raw.authorityId,
        engine: 'workspace',
        heartbeatAt: raw.heartbeatAt,
        ...(raw.holderLabel !== undefined
          ? { holderLabel: raw.holderLabel }
          : {}),
        leaseMs: raw.leaseMs,
        leaseToken: raw.leaseToken,
        version: 1,
      }),
      ok: true,
    };
  } catch {
    return { ok: false };
  }
};

const encodeLease = (lease: FolderAuthorityLease): Uint8Array =>
  UTF8_ENCODER.encode(`${JSON.stringify(lease, null, 2)}\n`);

const detectConflictStubSentinels = async (
  fs: FileSystemAdapter
): Promise<ForeignSyncSentinel[]> => {
  const found: ForeignSyncSentinel[] = [];
  const entries = await fs.listFiles();

  for (const entry of entries) {
    if (entry.kind !== 'file') continue;
    const base = entry.path.split('/').at(-1) ?? entry.path;

    // Detect active foreign sync conflict artifacts without mistaking macOS evicted
    // `.file.md.icloud` placeholders (handled safely as present by the bridge) for double-coverage.
    if (
      base.startsWith('.com.apple.bird.') ||
      base.includes('.sync-conflict-') ||
      base.toLowerCase().includes('conflicted copy')
    ) {
      found.push(
        Object.freeze({
          kind: 'icloud-conflict',
          label: `External cloud sync conflict artifact (${base})`,
          path: entry.path,
        })
      );
    }
  }

  return found;
};

const scanForeignSentinels = async (
  fs: FileSystemAdapter,
  options?: FolderAuthorityAcquireOptions
): Promise<ForeignSyncSentinel[]> => {
  const sentinels: ForeignSyncSentinel[] = [];
  const sentinelSpecs = [
    ...DEFAULT_SENTINEL_PATHS,
    ...(options?.foreignSentinelPaths ?? []).flatMap((item) => {
      const normalized = normalizeVaultPath(item.path);

      return normalized
        ? [{ kind: item.kind, label: item.label, path: normalized }]
        : [];
    }),
  ];

  for (const spec of sentinelSpecs) {
    const existing = await fs.stat(spec.path);

    if (existing !== null) {
      sentinels.push(
        Object.freeze({
          kind: spec.kind,
          label: spec.label,
          path: spec.path,
        })
      );
    }
  }

  const conflictStubs = await detectConflictStubSentinels(fs);

  sentinels.push(...conflictStubs);

  if (options?.detectForeignSync) {
    const custom = await options.detectForeignSync(fs);

    for (const item of custom) {
      sentinels.push(Object.freeze({ ...item }));
    }
  }

  return sentinels;
};

const makeForeignConflict = (
  sentinels: readonly [ForeignSyncSentinel, ...ForeignSyncSentinel[]]
): FolderAuthorityConflict => {
  const [first, ...rest] = sentinels;
  const tuple: readonly [ForeignSyncSentinel, ...ForeignSyncSentinel[]] =
    Object.freeze([first, ...rest] as const);

  return Object.freeze({
    kind: 'foreign-sync-detected',
    sentinels: tuple,
  });
};

/**
 * Acquires the canonical single-authority folder lock (`CANONICAL_AUTHORITY_LOCK_PATH`),
 * failing closed on active foreign sync engines, corrupt lock files, or live leases.
 */
export const acquireFolderAuthorityLock = async (
  fs: FileSystemAdapter,
  options?: FolderAuthorityAcquireOptions
): Promise<FolderAuthorityAcquireResult> => {
  const leaseMs = options?.leaseMs ?? DEFAULT_LEASE_MS;

  if (!Number.isSafeInteger(leaseMs) || leaseMs <= 0) {
    throw new RangeError(
      `FolderAuthorityLock leaseMs must be a positive safe integer, received ${String(leaseMs)}.`
    );
  }

  const now = options?.now ?? (() => Date.now());
  const stealStale = options?.stealStale ?? true;
  const authorityId = options?.authorityId?.trim() || generateAuthorityId();
  const leaseToken = generateLeaseToken();
  const lockPath = CANONICAL_AUTHORITY_LOCK_PATH;
  const atomic =
    typeof fs.createFileExclusive === 'function' &&
    typeof fs.writeFileIfMatch === 'function';

  let sentinels: ForeignSyncSentinel[];

  try {
    sentinels = await scanForeignSentinels(fs, options);
  } catch {
    return Object.freeze({
      conflict: makeForeignConflict([
        Object.freeze({
          kind: 'foreign-lock',
          label: 'Failed to scan vault directory for foreign sync sentinels',
          path: lockPath,
        }),
      ]),
      ok: false,
    });
  }

  if (sentinels.length > 0) {
    return Object.freeze({
      conflict: makeForeignConflict(
        sentinels as [ForeignSyncSentinel, ...ForeignSyncSentinel[]]
      ),
      ok: false,
    });
  }

  const timestamp = now();
  const nextLease: FolderAuthorityLease = Object.freeze({
    acquiredAt: timestamp,
    authorityId,
    engine: 'workspace',
    heartbeatAt: timestamp,
    ...(options?.holderLabel !== undefined
      ? { holderLabel: options.holderLabel }
      : {}),
    leaseMs,
    leaseToken,
    version: 1,
  });
  const encodedNext = encodeLease(nextLease);

  const existingBytes = await fs.readFile(lockPath);

  if (existingBytes === null) {
    if (fs.createFileExclusive) {
      const created = await fs.createFileExclusive(lockPath, encodedNext);

      if (!created) {
        const racedBytes = await fs.readFile(lockPath);
        const racedParsed = racedBytes ? parseLeaseBytes(racedBytes) : null;

        if (racedParsed?.ok) {
          return Object.freeze({
            conflict: Object.freeze({
              holder: racedParsed.lease,
              kind: 'already-locked',
              lockPath,
            }),
            ok: false,
          });
        }

        return Object.freeze({
          conflict: makeForeignConflict([
            Object.freeze({
              kind: 'foreign-lock',
              label: 'Corrupt or unrecognized authority lock file',
              path: lockPath,
            }),
          ]),
          ok: false,
        });
      }
    } else {
      const tmpPath = normalizeVaultPath(
        `.workspace/.authority.${authorityId}.tmp`
      ) as VaultPath;

      await fs.writeFile(tmpPath, encodedNext);
      await fs.rename(tmpPath, lockPath);
    }
  } else {
    const parsed = parseLeaseBytes(existingBytes);

    if (!parsed.ok) {
      // Fail closed on corrupt or foreign lock files.
      return Object.freeze({
        conflict: makeForeignConflict([
          Object.freeze({
            kind: 'foreign-lock',
            label: 'Corrupt or unrecognized authority lock file',
            path: lockPath,
          }),
        ]),
        ok: false,
      });
    }

    const existingLease = parsed.lease;
    const isExpired =
      timestamp - existingLease.heartbeatAt >= existingLease.leaseMs;

    if (!stealStale || !isExpired) {
      return Object.freeze({
        conflict: Object.freeze({
          holder: existingLease,
          kind: 'already-locked',
          lockPath,
        }),
        ok: false,
      });
    }

    const expectedSha = sha256HexSync(existingBytes);

    if (fs.writeFileIfMatch) {
      const swapped = await fs.writeFileIfMatch(
        lockPath,
        encodedNext,
        expectedSha
      );

      if (!swapped) {
        const racedBytes = await fs.readFile(lockPath);
        const racedParsed = racedBytes ? parseLeaseBytes(racedBytes) : null;

        return Object.freeze({
          conflict: racedParsed?.ok
            ? Object.freeze({
                holder: racedParsed.lease,
                kind: 'already-locked',
                lockPath,
              })
            : makeForeignConflict([
                Object.freeze({
                  kind: 'foreign-lock',
                  label: 'Authority lock changed concurrently during acquire',
                  path: lockPath,
                }),
              ]),
          ok: false,
        });
      }
    } else {
      const tmpPath = normalizeVaultPath(
        `.workspace/.authority.${authorityId}.tmp`
      ) as VaultPath;

      await fs.writeFile(tmpPath, encodedNext);
      await fs.rename(tmpPath, lockPath);
    }
  }

  // Read-back confirmation catches non-CAS adapters where another writer raced.
  const confirmBytes = await fs.readFile(lockPath);
  const confirmParsed = confirmBytes ? parseLeaseBytes(confirmBytes) : null;

  if (
    !confirmParsed?.ok ||
    confirmParsed.lease.authorityId !== authorityId ||
    confirmParsed.lease.leaseToken !== leaseToken
  ) {
    return Object.freeze({
      conflict: confirmParsed?.ok
        ? Object.freeze({
            holder: confirmParsed.lease,
            kind: 'already-locked',
            lockPath,
          })
        : makeForeignConflict([
            Object.freeze({
              kind: 'foreign-lock',
              label: 'Authority lock verification failed after acquire',
              path: lockPath,
            }),
          ]),
      ok: false,
    });
  }

  let held = true;
  let currentLease: FolderAuthorityLease | null = confirmParsed.lease;
  let currentSha = sha256HexSync(confirmBytes as Uint8Array);
  let pendingRenew: Promise<FolderAuthorityCheckResult> | null = null;
  let pendingRelease: Promise<void> | null = null;
  let explicitlyReleased = false;

  const releasedResult: FolderAuthorityCheckResult = Object.freeze({
    conflict: null,
    ok: false,
    reason: 'released',
  });

  const isReleased = () => explicitlyReleased;

  const verify = async (
    verifyOptions?: FolderAuthorityVerifyOptions
  ): Promise<FolderAuthorityCheckResult> => {
    if (isReleased() || !held || !currentLease) {
      return releasedResult;
    }

    if (!verifyOptions?.skipSentinelScan) {
      let liveSentinels: ForeignSyncSentinel[];

      try {
        liveSentinels = await scanForeignSentinels(fs, options);
      } catch {
        held = false;
        currentLease = null;

        return Object.freeze({
          conflict: makeForeignConflict([
            Object.freeze({
              kind: 'foreign-lock',
              label: 'Failed to scan vault directory during lease verification',
              path: lockPath,
            }),
          ]),
          ok: false,
          reason: 'authority-lost',
        });
      }

      if (liveSentinels.length > 0) {
        held = false;
        currentLease = null;

        return Object.freeze({
          conflict: makeForeignConflict(
            liveSentinels as [ForeignSyncSentinel, ...ForeignSyncSentinel[]]
          ),
          ok: false,
          reason: 'foreign-sync-detected',
        });
      }
    }

    const diskBytes = await fs.readFile(lockPath);

    if (diskBytes === null) {
      held = false;
      currentLease = null;

      return Object.freeze({
        conflict: null,
        ok: false,
        reason: 'authority-lost',
      });
    }

    const parsed = parseLeaseBytes(diskBytes);

    if (!parsed.ok) {
      held = false;
      currentLease = null;

      return Object.freeze({
        conflict: makeForeignConflict([
          Object.freeze({
            kind: 'foreign-lock',
            label: 'Corrupt or unrecognized authority lock file',
            path: lockPath,
          }),
        ]),
        ok: false,
        reason: 'authority-lost',
      });
    }

    if (
      parsed.lease.authorityId !== authorityId ||
      parsed.lease.leaseToken !== leaseToken
    ) {
      held = false;
      currentLease = null;

      return Object.freeze({
        conflict: Object.freeze({
          holder: parsed.lease,
          kind: 'already-locked',
          lockPath,
        }),
        ok: false,
        reason: 'authority-lost',
      });
    }

    if (now() - parsed.lease.heartbeatAt >= parsed.lease.leaseMs) {
      held = false;
      currentLease = null;

      return Object.freeze({
        conflict: null,
        ok: false,
        reason: 'authority-lost',
      });
    }

    if (isReleased()) {
      return releasedResult;
    }

    currentLease = parsed.lease;
    currentSha = sha256HexSync(diskBytes);

    return Object.freeze({ lease: parsed.lease, ok: true });
  };

  const renew = (
    renewOptions?: FolderAuthorityRenewOptions
  ): Promise<FolderAuthorityCheckResult> => {
    if (isReleased()) return Promise.resolve(releasedResult);
    // Coalesce concurrent renewals into one single-flight CAS write so parallel
    // `reconcileFile` calls on different paths never race and self-invalidate the lock.
    if (pendingRenew) return pendingRenew;

    let run: Promise<FolderAuthorityCheckResult> | null = null;

    run = (async (): Promise<FolderAuthorityCheckResult> => {
      try {
        let baseLease: FolderAuthorityLease;
        let expectedSha = currentSha;

        const check = await verify({ skipSentinelScan: true });

        if (isReleased()) return releasedResult;

        if (check.ok) {
          baseLease = check.lease;
          expectedSha = currentSha;
        } else if (renewOptions?.reclaimUncontested && !isReleased()) {
          // Reclaim ONLY if nobody else took over the lock AND no foreign sync sentinels exist.
          let liveSentinels: ForeignSyncSentinel[];

          try {
            liveSentinels = await scanForeignSentinels(fs, options);
          } catch {
            return check;
          }
          if (isReleased()) return releasedResult;
          if (liveSentinels.length > 0) {
            return Object.freeze({
              conflict: makeForeignConflict(
                liveSentinels as [ForeignSyncSentinel, ...ForeignSyncSentinel[]]
              ),
              ok: false,
              reason: 'foreign-sync-detected',
            });
          }
          const diskBytes = await fs.readFile(lockPath);

          if (isReleased()) return releasedResult;
          if (!diskBytes) return check;
          const parsed = parseLeaseBytes(diskBytes);

          if (
            !parsed.ok ||
            parsed.lease.authorityId !== authorityId ||
            parsed.lease.leaseToken !== leaseToken
          ) {
            return check;
          }
          baseLease = parsed.lease;
          expectedSha = sha256HexSync(diskBytes);
        } else {
          return check;
        }

        if (isReleased()) return releasedResult;

        const renewed: FolderAuthorityLease = Object.freeze({
          ...baseLease,
          heartbeatAt: now(),
        });
        const encoded = encodeLease(renewed);

        if (fs.writeFileIfMatch) {
          const ok = await fs.writeFileIfMatch(lockPath, encoded, expectedSha);

          if (isReleased()) return releasedResult;

          if (!ok) {
            held = false;
            currentLease = null;

            return Object.freeze({
              conflict: null,
              ok: false,
              reason: 'authority-lost',
            });
          }
        } else {
          const tmpPath = normalizeVaultPath(
            `.workspace/.authority.${authorityId}.${leaseToken}.tmp`
          ) as VaultPath;

          await fs.writeFile(tmpPath, encoded);
          if (isReleased()) {
            await fs.deleteFile(tmpPath).catch(() => {});

            return releasedResult;
          }
          await fs.rename(tmpPath, lockPath);
          if (isReleased()) return releasedResult;
        }

        held = true;
        currentLease = renewed;
        currentSha = sha256HexSync(encoded);

        return Object.freeze({ lease: renewed, ok: true });
      } finally {
        if (pendingRenew === run) {
          pendingRenew = null;
        }
      }
    })();

    pendingRenew = run;

    return run;
  };

  const release = (): Promise<void> => {
    if (pendingRelease) return pendingRelease;

    const inflightRenew = pendingRenew;
    const shouldRelease = held || inflightRenew !== null;

    explicitlyReleased = true;
    held = false;
    currentLease = null;

    if (!shouldRelease) return Promise.resolve();

    pendingRelease = (async (): Promise<void> => {
      if (inflightRenew) {
        await inflightRenew.catch(() => {});
      }

      const diskBytes = await fs.readFile(lockPath);

      if (!diskBytes) return;
      const parsed = parseLeaseBytes(diskBytes);

      if (
        !parsed.ok ||
        parsed.lease.authorityId !== authorityId ||
        parsed.lease.leaseToken !== leaseToken
      ) {
        // Never delete another holder's lock file after losing authority.
        return;
      }

      const diskSha = sha256HexSync(diskBytes);

      if (fs.deleteFileIfMatch) {
        await fs.deleteFileIfMatch(lockPath, diskSha);
      } else {
        await fs.deleteFile(lockPath);
      }
    })();

    return pendingRelease;
  };

  const lock: FolderAuthorityLock = Object.freeze({
    atomic,
    authorityId,
    isHeld: () => held,
    lease: () => currentLease,
    lockPath,
    release,
    renew,
    verify,
  });

  lockFsRegistry.set(lock, fs);

  return Object.freeze({ lock, ok: true });
};
