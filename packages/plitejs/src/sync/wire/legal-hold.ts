import { canonicalJsonString } from '../../core/canonical-digest';
import {
  DEFAULT_SENSITIVITY_LATTICE,
  type SensitivityLabel,
  type SensitivityLattice,
} from '../../core/sensitivity';
import {
  type DidKey,
  didKeyOf,
  encodeInjectiveFields,
  isValidDidKey,
  sha256HexBytes,
  signEd25519Bytes,
  type SigningInput,
  verifyEd25519ByDid,
} from './did-key';
import { hasLoneSurrogate, isPlainObject } from './json';

const DOMAIN_LEGAL_HOLD_HASH = 'editor-legal-hold-v1:hash';
const DOMAIN_LEGAL_HOLD_SIG = 'editor-legal-hold-v1:sig';
const DOMAIN_LEGAL_HOLD_RELEASE_HASH = 'editor-legal-hold-v1:release-hash';
const DOMAIN_LEGAL_HOLD_RELEASE_SIG = 'editor-legal-hold-v1:release-sig';

const MAX_ID_LENGTH = 256;
const MAX_REASON_LENGTH = 1024;
const MAX_SCOPE_ITEMS = 1024;
const MAX_RELEASE_AUTHORITIES = 64;

/** Legal hold enforcement mode (`'compliance'` WORM cannot be released early; `'governance'` requires signed release). */
export type LegalHoldMode = 'compliance' | 'governance';

/** Target scope covered by a WORM `LegalHold`. */
export type LegalHoldScope = Readonly<{
  blobUris?: readonly string[];
  docIds?: readonly string[];
  epochIds?: readonly string[];
  minSensitivity?: SensitivityLabel;
  rooms?: readonly string[];
  workspaceId?: string;
}>;

/** Signed WORM legal hold creation record (`sequence: 1`). */
export type LegalHoldRecord = Readonly<{
  holdHash: string;
  holdId: string;
  issuedAt: number;
  issuer: DidKey;
  kind: 'legal-hold';
  matterId: string;
  mode: LegalHoldMode;
  reason?: string;
  releaseAuthorities?: readonly DidKey[];
  retainUntil: number | 'indefinite';
  scope: LegalHoldScope;
  sequence: 1;
  signature: string;
  version: 1;
}>;

/** Signed monotonic WORM legal hold extension record (`sequence >= 2`, chained to `previousHoldHash`). */
export type LegalHoldExtensionRecord = Readonly<{
  extendedAt: number;
  holdHash: string;
  holdId: string;
  issuedAt: number;
  issuer: DidKey;
  kind: 'legal-hold-extension';
  matterId: string;
  mode: LegalHoldMode;
  previousHoldHash: string;
  reason?: string;
  releaseAuthorities?: readonly DidKey[];
  retainUntil: number | 'indefinite';
  scope: LegalHoldScope;
  sequence: number;
  signature: string;
  version: 1;
}>;

/** Signed litigation hold release record (`'governance'` mode only, pinned to latest `holdHash`). */
export type LegalHoldReleaseRecord = Readonly<{
  holdHash: string;
  holdId: string;
  kind: 'legal-hold-release';
  reason: string;
  releasedAt: number;
  releaseHash: string;
  signature: string;
  signer: DidKey;
  version: 1;
}>;

/** Any active hold record (`LegalHoldRecord` or `LegalHoldExtensionRecord`). */
export type ActiveLegalHoldRecord = LegalHoldRecord | LegalHoldExtensionRecord;

/** Any WORM legal hold lifecycle record accepted by `applyHoldRecord()`. */
export type HoldLedgerRecord =
  | LegalHoldExtensionRecord
  | LegalHoldRecord
  | LegalHoldReleaseRecord;

/** Options for `issueLegalHold`. */
export type IssueLegalHoldOptions = Readonly<{
  holdId: string;
  issuedAt?: number;
  issuer: SigningInput;
  matterId: string;
  mode: LegalHoldMode;
  reason?: string;
  releaseAuthorities?: readonly DidKey[];
  retainUntil: number | 'indefinite';
  scope: LegalHoldScope;
  sensitivityLattice?: SensitivityLattice;
}>;

/** Options for `extendLegalHold`. */
export type ExtendLegalHoldOptions = Readonly<{
  extendedAt?: number;
  hold: ActiveLegalHoldRecord;
  /** Optional upgrade from `'governance'` to `'compliance'` (never downgrades `'compliance'` -> `'governance'`). */
  mode?: LegalHoldMode;
  reason?: string;
  /** Optional additional scope merged monotonically with `hold.scope`. */
  scope?: LegalHoldScope;
  /** Optional monotonic retention extension (`> hold.retainUntil` or `'indefinite'`). */
  retainUntil: number | 'indefinite';
  sensitivityLattice?: SensitivityLattice;
  signer: SigningInput;
}>;

/** Options for `releaseLegalHold`. */
export type ReleaseLegalHoldOptions = Readonly<{
  hold: ActiveLegalHoldRecord;
  reason: string;
  releasedAt?: number;
  signer: SigningInput;
}>;

/** Verification result for `verifyLegalHold` / `verifyLegalHoldRelease`. */
export type VerifyLegalHoldResult =
  | Readonly<{ ok: true }>
  | Readonly<{
      code:
        | 'invalid-format'
        | 'invalid-signature'
        | 'untrusted-issuer'
        | 'worm-violation';
      ok: false;
      reason: string;
    }>;

/** Target descriptor evaluated against active legal holds. */
export type LegalHoldTarget = Readonly<{
  blobUri?: string;
  /** Explicit blob URIs known to be covered by active doc-scoped holds (when `undefined` and a doc hold exists, blob target fails closed). */
  docHoldBlobUris?: ReadonlySet<string> | null;
  docId?: string;
  epochId?: string;
  room?: string;
  sensitivity?: SensitivityLabel;
  workspaceId?: string;
}>;

/** Evaluation outcome of active WORM legal holds against a target. */
export type LegalHoldEvaluation = Readonly<{
  blockingHoldIds: readonly string[];
  held: boolean;
  reason?: string;
}>;

const isSafeId = (value: unknown, maxLen = MAX_ID_LENGTH): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= maxLen &&
  !value.includes('\0') &&
  !hasLoneSurrogate(value);

const isPositiveTimestamp = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

const normalizeStringList = (
  value: unknown,
  label: string
): readonly string[] | undefined => {
  if (value === undefined) return undefined;
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.length > MAX_SCOPE_ITEMS
  ) {
    throw new TypeError(
      `${label} must be a non-empty array of up to ${MAX_SCOPE_ITEMS} identifiers.`
    );
  }
  const set = new Set<string>();

  for (const item of value) {
    if (!isSafeId(item)) {
      throw new TypeError(`${label} contains invalid identifier.`);
    }
    set.add(item);
  }

  return Object.freeze([...set].sort());
};

/** Validates and canonicalizes a `LegalHoldScope`. */
const normalizeLegalHoldScope = (
  raw: unknown,
  lattice: SensitivityLattice = DEFAULT_SENSITIVITY_LATTICE
): LegalHoldScope => {
  if (!isPlainObject(raw) || Object.getOwnPropertySymbols(raw).length > 0) {
    throw new TypeError('LegalHoldScope must be a plain object.');
  }
  for (const key of Object.keys(raw)) {
    if (
      key !== 'blobUris' &&
      key !== 'docIds' &&
      key !== 'epochIds' &&
      key !== 'minSensitivity' &&
      key !== 'rooms' &&
      key !== 'workspaceId'
    ) {
      throw new TypeError(`Unknown LegalHoldScope property "${key}".`);
    }
  }

  const blobUris = normalizeStringList(raw.blobUris, 'scope.blobUris');
  const docIds = normalizeStringList(raw.docIds, 'scope.docIds');
  const epochIds = normalizeStringList(raw.epochIds, 'scope.epochIds');
  const rooms = normalizeStringList(raw.rooms, 'scope.rooms');
  let workspaceId: string | undefined;

  if (raw.workspaceId !== undefined) {
    if (!isSafeId(raw.workspaceId)) {
      throw new TypeError('scope.workspaceId must be a valid identifier.');
    }
    ({ workspaceId } = raw);
  }

  let minSensitivity: SensitivityLabel | undefined;

  if (raw.minSensitivity !== undefined) {
    minSensitivity = lattice.normalize(raw.minSensitivity);
  }

  if (
    !blobUris &&
    !docIds &&
    !epochIds &&
    !rooms &&
    !workspaceId &&
    !minSensitivity
  ) {
    throw new TypeError('LegalHoldScope must specify at least one target.');
  }

  return Object.freeze({
    ...(blobUris ? { blobUris } : {}),
    ...(docIds ? { docIds } : {}),
    ...(epochIds ? { epochIds } : {}),
    ...(minSensitivity ? { minSensitivity } : {}),
    ...(rooms ? { rooms } : {}),
    ...(workspaceId ? { workspaceId } : {}),
  });
};

const mergeScopesMonotonic = (
  prev: LegalHoldScope,
  add: LegalHoldScope | undefined,
  lattice: SensitivityLattice
): LegalHoldScope => {
  if (!add) return prev;
  const mergeLists = (
    a: readonly string[] | undefined,
    b: readonly string[] | undefined
  ): readonly string[] | undefined => {
    if (!a && !b) return undefined;

    return Object.freeze([...new Set([...(a ?? []), ...(b ?? [])])].sort());
  };

  if (
    prev.workspaceId &&
    add.workspaceId &&
    prev.workspaceId !== add.workspaceId
  ) {
    throw new Error('Cannot change workspaceId on an existing LegalHold.');
  }

  let { minSensitivity } = prev;

  if (add.minSensitivity) {
    if (
      !minSensitivity ||
      lattice.dominates(minSensitivity, add.minSensitivity)
    ) {
      ({ minSensitivity } = add);
    } else if (!lattice.equals(minSensitivity, add.minSensitivity)) {
      throw new Error(
        'Cannot raise minSensitivity (which narrows coverage) on an existing LegalHold.'
      );
    }
  }

  const blobUris = mergeLists(prev.blobUris, add.blobUris);
  const docIds = mergeLists(prev.docIds, add.docIds);
  const epochIds = mergeLists(prev.epochIds, add.epochIds);
  const rooms = mergeLists(prev.rooms, add.rooms);
  const workspaceId = prev.workspaceId ?? add.workspaceId;

  return Object.freeze({
    ...(blobUris ? { blobUris } : {}),
    ...(docIds ? { docIds } : {}),
    ...(epochIds ? { epochIds } : {}),
    ...(minSensitivity ? { minSensitivity } : {}),
    ...(rooms ? { rooms } : {}),
    ...(workspaceId ? { workspaceId } : {}),
  });
};

export const isScopeSuperset = (
  prev: LegalHoldScope,
  next: LegalHoldScope,
  lattice: SensitivityLattice
): boolean => {
  const listSuperset = (
    a: readonly string[] | undefined,
    b: readonly string[] | undefined
  ): boolean => {
    if (!a) return true;
    if (!b) return false;
    const set = new Set(b);

    return a.every((x) => set.has(x));
  };

  if (!listSuperset(prev.blobUris, next.blobUris)) return false;
  if (!listSuperset(prev.docIds, next.docIds)) return false;
  if (!listSuperset(prev.epochIds, next.epochIds)) return false;
  if (!listSuperset(prev.rooms, next.rooms)) return false;
  if (prev.workspaceId && next.workspaceId !== prev.workspaceId) return false;
  if (prev.minSensitivity) {
    if (!next.minSensitivity) return true;
    try {
      // Lowering minSensitivity widens coverage; raising it narrows coverage (forbidden).
      if (!lattice.dominates(prev.minSensitivity, next.minSensitivity)) {
        return false;
      }
    } catch {
      return false;
    }
  }

  return true;
};

export const isRetainUntilExtended = (
  prev: number | 'indefinite',
  next: number | 'indefinite'
): boolean => {
  if (prev === 'indefinite') return next === 'indefinite';
  if (next === 'indefinite') return true;

  return next >= prev;
};

const computeHoldHash = async (
  unsigned:
    | Omit<LegalHoldRecord, 'holdHash' | 'signature'>
    | Omit<LegalHoldExtensionRecord, 'holdHash' | 'signature'>
): Promise<string> =>
  sha256HexBytes(
    encodeInjectiveFields([
      DOMAIN_LEGAL_HOLD_HASH,
      canonicalJsonString(unsigned),
    ])
  );

const holdSignatureBytes = (holdHash: string): Uint8Array<ArrayBuffer> =>
  encodeInjectiveFields([DOMAIN_LEGAL_HOLD_SIG, holdHash]);

const computeReleaseHash = async (
  unsigned: Omit<LegalHoldReleaseRecord, 'releaseHash' | 'signature'>
): Promise<string> =>
  sha256HexBytes(
    encodeInjectiveFields([
      DOMAIN_LEGAL_HOLD_RELEASE_HASH,
      canonicalJsonString(unsigned),
    ])
  );

const releaseSignatureBytes = (releaseHash: string): Uint8Array<ArrayBuffer> =>
  encodeInjectiveFields([DOMAIN_LEGAL_HOLD_RELEASE_SIG, releaseHash]);

/** Issue and Ed25519-sign a new WORM `LegalHoldRecord` (`sequence: 1`). */
export const issueLegalHold = async (
  options: IssueLegalHoldOptions
): Promise<LegalHoldRecord> => {
  if (!isSafeId(options.holdId)) {
    throw new TypeError('issueLegalHold requires a valid holdId.');
  }
  if (!isSafeId(options.matterId)) {
    throw new TypeError('issueLegalHold requires a valid matterId.');
  }
  if (options.mode !== 'compliance' && options.mode !== 'governance') {
    throw new TypeError(
      'issueLegalHold mode must be "compliance" or "governance".'
    );
  }
  const issuedAt = options.issuedAt ?? Date.now();

  if (!isPositiveTimestamp(issuedAt)) {
    throw new TypeError(
      'issueLegalHold issuedAt must be a positive timestamp.'
    );
  }
  if (
    options.retainUntil !== 'indefinite' &&
    (!isPositiveTimestamp(options.retainUntil) ||
      options.retainUntil < issuedAt)
  ) {
    throw new TypeError(
      'issueLegalHold retainUntil must be "indefinite" or a timestamp >= issuedAt.'
    );
  }
  if (
    options.reason !== undefined &&
    !isSafeId(options.reason, MAX_REASON_LENGTH)
  ) {
    throw new TypeError('issueLegalHold reason is invalid.');
  }

  const lattice = options.sensitivityLattice ?? DEFAULT_SENSITIVITY_LATTICE;
  const scope = normalizeLegalHoldScope(options.scope, lattice);
  const issuer = didKeyOf(options.issuer);

  let releaseAuthorities: readonly DidKey[] | undefined;

  if (options.mode === 'governance') {
    const rawAuth = options.releaseAuthorities ?? [issuer];

    if (
      !Array.isArray(rawAuth) ||
      rawAuth.length === 0 ||
      rawAuth.length > MAX_RELEASE_AUTHORITIES
    ) {
      throw new TypeError(
        'governance legal holds require 1..64 valid releaseAuthorities.'
      );
    }
    const set = new Set<DidKey>();

    for (const did of rawAuth) {
      if (!isValidDidKey(did)) {
        throw new TypeError(`Invalid release authority DID "${String(did)}".`);
      }
      set.add(did);
    }
    releaseAuthorities = Object.freeze([...set].sort());
  } else if (
    options.releaseAuthorities !== undefined &&
    options.releaseAuthorities.length > 0
  ) {
    throw new TypeError(
      'compliance WORM legal holds cannot declare releaseAuthorities (cannot be released early).'
    );
  }

  const unsigned: Omit<LegalHoldRecord, 'holdHash' | 'signature'> = {
    holdId: options.holdId,
    issuedAt,
    issuer,
    kind: 'legal-hold',
    matterId: options.matterId,
    mode: options.mode,
    ...(options.reason !== undefined ? { reason: options.reason } : {}),
    ...(releaseAuthorities ? { releaseAuthorities } : {}),
    retainUntil: options.retainUntil,
    scope,
    sequence: 1,
    version: 1,
  };

  const holdHash = await computeHoldHash(unsigned);
  const signature = await signEd25519Bytes(
    options.issuer,
    holdSignatureBytes(holdHash)
  );

  return Object.freeze({
    ...unsigned,
    holdHash,
    signature,
  });
};

/** Extend an existing WORM `LegalHold` monotonically (cannot shorten `retainUntil`, shrink `scope`, or downgrade `'compliance'`). */
export const extendLegalHold = async (
  options: ExtendLegalHoldOptions
): Promise<LegalHoldExtensionRecord> => {
  const { hold } = options;
  const lattice = options.sensitivityLattice ?? DEFAULT_SENSITIVITY_LATTICE;
  const extendedAt = options.extendedAt ?? Date.now();

  if (!isPositiveTimestamp(extendedAt)) {
    throw new TypeError(
      'extendLegalHold extendedAt must be a positive timestamp.'
    );
  }
  const nextMode = options.mode ?? hold.mode;

  if (hold.mode === 'compliance' && nextMode !== 'compliance') {
    throw new Error(
      'WORM violation: cannot downgrade a compliance legal hold to governance.'
    );
  }
  if (
    options.retainUntil !== 'indefinite' &&
    !isPositiveTimestamp(options.retainUntil)
  ) {
    throw new TypeError(
      'extendLegalHold retainUntil must be "indefinite" or a positive timestamp.'
    );
  }
  if (!isRetainUntilExtended(hold.retainUntil, options.retainUntil)) {
    throw new Error(
      'WORM violation: cannot shorten retainUntil on an existing legal hold.'
    );
  }

  const mergedScope = options.scope
    ? mergeScopesMonotonic(
        hold.scope,
        normalizeLegalHoldScope(options.scope, lattice),
        lattice
      )
    : hold.scope;
  const issuer = didKeyOf(options.signer);
  const releaseAuthorities =
    nextMode === 'compliance' ? undefined : hold.releaseAuthorities;

  const unsigned: Omit<LegalHoldExtensionRecord, 'holdHash' | 'signature'> = {
    extendedAt,
    holdId: hold.holdId,
    issuedAt: hold.issuedAt,
    issuer,
    kind: 'legal-hold-extension',
    matterId: hold.matterId,
    mode: nextMode,
    previousHoldHash: hold.holdHash,
    ...(options.reason !== undefined ? { reason: options.reason } : {}),
    ...(releaseAuthorities ? { releaseAuthorities } : {}),
    retainUntil: options.retainUntil,
    scope: mergedScope,
    sequence: hold.sequence + 1,
    version: 1,
  };

  const holdHash = await computeHoldHash(unsigned);
  const signature = await signEd25519Bytes(
    options.signer,
    holdSignatureBytes(holdHash)
  );

  return Object.freeze({
    ...unsigned,
    holdHash,
    signature,
  });
};

/** Sign a `LegalHoldReleaseRecord` for a `'governance'` mode hold (refuses `'compliance'` mode WORM holds). */
export const releaseLegalHold = async (
  options: ReleaseLegalHoldOptions
): Promise<LegalHoldReleaseRecord> => {
  const { hold } = options;

  if (hold.mode === 'compliance') {
    throw new Error(
      'WORM violation: compliance legal holds cannot be released prior to retainUntil.'
    );
  }
  if (!isSafeId(options.reason, MAX_REASON_LENGTH)) {
    throw new TypeError('releaseLegalHold requires a non-empty reason.');
  }
  const releasedAt = options.releasedAt ?? Date.now();

  if (!isPositiveTimestamp(releasedAt)) {
    throw new TypeError(
      'releaseLegalHold releasedAt must be a positive timestamp.'
    );
  }
  const signer = didKeyOf(options.signer);

  if (!hold.releaseAuthorities || !hold.releaseAuthorities.includes(signer)) {
    throw new Error(
      `Signer "${signer}" is not an authorized releaseAuthority for hold "${hold.holdId}".`
    );
  }

  const unsigned: Omit<LegalHoldReleaseRecord, 'releaseHash' | 'signature'> = {
    holdHash: hold.holdHash,
    holdId: hold.holdId,
    kind: 'legal-hold-release',
    reason: options.reason,
    releasedAt,
    signer,
    version: 1,
  };

  const releaseHash = await computeReleaseHash(unsigned);
  const signature = await signEd25519Bytes(
    options.signer,
    releaseSignatureBytes(releaseHash)
  );

  return Object.freeze({
    ...unsigned,
    releaseHash,
    signature,
  });
};

/** Verify cryptographic integrity and trust-root authorization of a `LegalHoldRecord` or `LegalHoldExtensionRecord`. */
export const verifyLegalHold = async (
  record: unknown,
  options?: Readonly<{
    sensitivityLattice?: SensitivityLattice;
    trustRoots?: Iterable<DidKey>;
  }>
): Promise<VerifyLegalHoldResult> => {
  if (!isPlainObject(record) || record.version !== 1) {
    return Object.freeze({
      code: 'invalid-format',
      ok: false,
      reason: 'LegalHold must be a version 1 plain object.',
    });
  }
  if (record.kind !== 'legal-hold' && record.kind !== 'legal-hold-extension') {
    return Object.freeze({
      code: 'invalid-format',
      ok: false,
      reason: `Unexpected hold record kind "${String(record.kind)}".`,
    });
  }
  if (
    !isSafeId(record.holdId) ||
    !isSafeId(record.matterId) ||
    !isValidDidKey(record.issuer) ||
    !isPositiveTimestamp(record.issuedAt) ||
    typeof record.holdHash !== 'string' ||
    typeof record.signature !== 'string' ||
    (record.mode !== 'compliance' && record.mode !== 'governance')
  ) {
    return Object.freeze({
      code: 'invalid-format',
      ok: false,
      reason:
        'LegalHold is missing required fields or has malformed identifiers.',
    });
  }
  if (
    record.retainUntil !== 'indefinite' &&
    (!isPositiveTimestamp(record.retainUntil) ||
      record.retainUntil < record.issuedAt)
  ) {
    return Object.freeze({
      code: 'invalid-format',
      ok: false,
      reason: 'LegalHold retainUntil is invalid.',
    });
  }
  if (record.kind === 'legal-hold') {
    if (record.sequence !== 1) {
      return Object.freeze({
        code: 'invalid-format',
        ok: false,
        reason: 'Initial LegalHold must have sequence 1.',
      });
    }
  } else if (
    typeof record.sequence !== 'number' ||
    !Number.isSafeInteger(record.sequence) ||
    record.sequence < 2 ||
    typeof record.previousHoldHash !== 'string' ||
    record.previousHoldHash.length !== 64 ||
    !isPositiveTimestamp(record.extendedAt)
  ) {
    return Object.freeze({
      code: 'invalid-format',
      ok: false,
      reason:
        'LegalHoldExtension requires sequence >= 2, previousHoldHash, and extendedAt.',
    });
  }

  const lattice = options?.sensitivityLattice ?? DEFAULT_SENSITIVITY_LATTICE;

  try {
    normalizeLegalHoldScope(record.scope, lattice);
  } catch (error) {
    return Object.freeze({
      code: 'invalid-format',
      ok: false,
      reason: error instanceof Error ? error.message : 'Invalid hold scope.',
    });
  }

  if (record.mode === 'compliance' && record.releaseAuthorities !== undefined) {
    return Object.freeze({
      code: 'worm-violation',
      ok: false,
      reason: 'compliance WORM holds cannot carry releaseAuthorities.',
    });
  }
  if (
    record.mode === 'governance' &&
    (!Array.isArray(record.releaseAuthorities) ||
      record.releaseAuthorities.length === 0 ||
      record.releaseAuthorities.some((d) => !isValidDidKey(d)))
  ) {
    return Object.freeze({
      code: 'invalid-format',
      ok: false,
      reason: 'governance holds must declare valid releaseAuthorities.',
    });
  }

  if (options?.trustRoots !== undefined) {
    const trusted = new Set(options.trustRoots);

    if (!trusted.has(record.issuer)) {
      return Object.freeze({
        code: 'untrusted-issuer',
        ok: false,
        reason: `LegalHold issuer "${record.issuer}" is not in trustRoots.`,
      });
    }
  }

  const { holdHash, signature, ...unsigned } = record;
  const expectedHash = await computeHoldHash(
    unsigned as Omit<LegalHoldRecord, 'holdHash' | 'signature'>
  );

  if (expectedHash !== holdHash) {
    return Object.freeze({
      code: 'invalid-signature',
      ok: false,
      reason: 'LegalHold holdHash does not match canonical record contents.',
    });
  }

  const validSig = await verifyEd25519ByDid(
    record.issuer,
    signature,
    holdSignatureBytes(holdHash)
  );

  if (!validSig) {
    return Object.freeze({
      code: 'invalid-signature',
      ok: false,
      reason: 'LegalHold Ed25519 signature verification failed.',
    });
  }

  return Object.freeze({ ok: true });
};

/** Verify cryptographic integrity of a `LegalHoldReleaseRecord` against the latest `ActiveLegalHoldRecord`. */
export const verifyLegalHoldRelease = async (
  release: unknown,
  latestHold: ActiveLegalHoldRecord
): Promise<VerifyLegalHoldResult> => {
  if (
    !isPlainObject(release) ||
    release.version !== 1 ||
    release.kind !== 'legal-hold-release' ||
    !isSafeId(release.holdId) ||
    typeof release.holdHash !== 'string' ||
    !isSafeId(release.reason, MAX_REASON_LENGTH) ||
    !isPositiveTimestamp(release.releasedAt) ||
    !isValidDidKey(release.signer) ||
    typeof release.releaseHash !== 'string' ||
    typeof release.signature !== 'string'
  ) {
    return Object.freeze({
      code: 'invalid-format',
      ok: false,
      reason: 'Malformed LegalHoldReleaseRecord.',
    });
  }
  if (latestHold.mode === 'compliance') {
    return Object.freeze({
      code: 'worm-violation',
      ok: false,
      reason: 'Cannot release a compliance WORM legal hold.',
    });
  }
  if (release.holdId !== latestHold.holdId) {
    return Object.freeze({
      code: 'worm-violation',
      ok: false,
      reason: 'Release holdId does not match target hold.',
    });
  }
  if (release.holdHash !== latestHold.holdHash) {
    return Object.freeze({
      code: 'worm-violation',
      ok: false,
      reason: 'Release holdHash must pin the latest extended holdHash.',
    });
  }
  if (
    !latestHold.releaseAuthorities ||
    !latestHold.releaseAuthorities.includes(release.signer)
  ) {
    return Object.freeze({
      code: 'untrusted-issuer',
      ok: false,
      reason: `Release signer "${release.signer}" is not authorized for hold "${latestHold.holdId}".`,
    });
  }

  const { releaseHash, signature, ...unsigned } = release;
  const expectedHash = await computeReleaseHash(
    unsigned as Omit<LegalHoldReleaseRecord, 'releaseHash' | 'signature'>
  );

  if (expectedHash !== releaseHash) {
    return Object.freeze({
      code: 'invalid-signature',
      ok: false,
      reason: 'LegalHoldRelease releaseHash mismatch.',
    });
  }

  const validSig = await verifyEd25519ByDid(
    release.signer,
    signature,
    releaseSignatureBytes(releaseHash)
  );

  if (!validSig) {
    return Object.freeze({
      code: 'invalid-signature',
      ok: false,
      reason: 'LegalHoldRelease Ed25519 signature verification failed.',
    });
  }

  return Object.freeze({ ok: true });
};
