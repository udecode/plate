import { canonicalJsonString } from '../../core/canonical-digest';
import {
  DEFAULT_SENSITIVITY_LATTICE,
  type SensitivityLabel,
  type SensitivityLattice,
} from '../../core/sensitivity';
import {
  type ErasureCertificate,
  verifyErasureCertificate,
} from './crypto-shred';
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
import {
  createHashChain,
  type HashChainDigest,
  verifyHashChain,
} from './hash-chain';
import { hasLoneSurrogate, isPlainObject } from './json';
import type {
  ActiveLegalHoldRecord,
  HoldLedgerRecord,
  LegalHoldTarget,
} from './legal-hold';
import {
  holdScopeCoversTarget,
  type MaterializedHoldState,
  validateHoldTransition,
} from './legal-hold-eval';

const DOMAIN_COMPLIANCE_LEDGER = 'compliance-ledger-v1';
const DOMAIN_EDISCOVERY_HASH = 'editor-ediscovery-v1:hash';
const DOMAIN_EDISCOVERY_SIG = 'editor-ediscovery-v1:sig';

/** Any compliance lifecycle event recorded in one contiguous hash-chained `ComplianceLedger`. */
export type ComplianceLedgerEntry = ErasureCertificate | HoldLedgerRecord;

/** Contiguous `#30` `HashChainDigest` over WORM holds, extensions, releases, and erasure certificates. */
export type ComplianceLedger = HashChainDigest<ComplianceLedgerEntry>;

/** Spoliation violation detected during compliance ledger or e-discovery manifest verification. */
export type SpoliationConflict = Readonly<{
  certificateId: string;
  holdId: string;
  kind: 'ledger-order-spoliation' | 'wall-clock-spoliation';
  reason: string;
}>;

/** Result of `verifyComplianceLedger`. */
export type VerifyComplianceLedgerResult =
  | Readonly<{
      activeHoldIds: readonly string[];
      erasureCertificates: readonly ErasureCertificate[];
      holds: ReadonlyMap<string, MaterializedHoldState>;
      ok: true;
      spoliationConflicts: readonly [];
    }>
  | Readonly<{
      code:
        | 'chain-invalid'
        | 'hold-invalid'
        | 'missing-known-hold'
        | 'spoliation-conflict'
        | 'untrusted-erasure';
      ok: false;
      reason: string;
      spoliationConflicts?: readonly SpoliationConflict[];
    }>;

/** Document entry attested inside an `EDiscoveryManifest`. */
export type EDiscoveryDocumentEntry = Readonly<{
  auditHeadHash?: string;
  canonicalDocumentDigest?: string;
  docId: string;
  maxSensitivity?: SensitivityLabel;
  roomVersion?: number;
}>;

/** Blob entry attested inside an `EDiscoveryManifest`. */
export type EDiscoveryBlobEntry = Readonly<{
  blobUri: string;
  encrypted: boolean;
  epochId?: string;
  erasureCertificateId?: string;
  hash: string;
  sensitivity?: SensitivityLabel;
  size: number;
  status: 'crypto-shredded' | 'present';
}>;

/** Self-contained, Ed25519-sealed verifiable e-discovery production manifest. */
export type EDiscoveryManifest = Readonly<{
  blobs: readonly EDiscoveryBlobEntry[];
  caseRef?: string;
  complianceLedger: ComplianceLedger;
  documents: readonly EDiscoveryDocumentEntry[];
  exportedAt: number;
  exporter: DidKey;
  manifestHash: string;
  matterId: string;
  signature: string;
  version: 1;
}>;

/** Options for `createEDiscoveryManifest`. */
export type CreateEDiscoveryManifestOptions = Readonly<{
  blobs?: readonly EDiscoveryBlobEntry[];
  caseRef?: string;
  complianceLedger: ComplianceLedger;
  documents: readonly EDiscoveryDocumentEntry[];
  exportedAt?: number;
  matterId: string;
  signer: SigningInput;
}>;

/** Options for `verifyEDiscoveryManifest`. */
export type VerifyEDiscoveryManifestOptions = Readonly<{
  erasureTrustRoots?: Iterable<DidKey>;
  expectedLedgerHeadHash?: string;
  expectedManifestHash?: string;
  expectedSealSigner?: DidKey;
  holdTrustRoots?: Iterable<DidKey>;
  /** Independently obtained holds that MUST appear in the manifest's compliance ledger (detects omission). */
  knownHolds?: Iterable<ActiveLegalHoldRecord>;
  sensitivityLattice?: SensitivityLattice;
}>;

/** Verification result for `verifyEDiscoveryManifest`. */
export type VerifyEDiscoveryManifestResult =
  | Readonly<{
      activeHoldIds: readonly string[];
      erasureCount: number;
      manifestHash: string;
      ok: true;
      spoliationConflicts: readonly [];
    }>
  | Readonly<{
      code:
        | 'chain-invalid'
        | 'head-mismatch'
        | 'hold-invalid'
        | 'invalid-format'
        | 'invalid-signature'
        | 'missing-known-hold'
        | 'spoliation-conflict'
        | 'untrusted-erasure'
        | 'untrusted-signer';
      ok: false;
      reason: string;
      spoliationConflicts?: readonly SpoliationConflict[];
    }>;

/** Extract the authoritative timestamp carried by a `ComplianceLedgerEntry`. */
export const complianceEntryTimestamp = (
  entry: ComplianceLedgerEntry
): number => {
  switch (entry.kind) {
    case 'legal-hold': {
      return entry.issuedAt;
    }
    case 'legal-hold-extension': {
      return entry.extendedAt;
    }
    case 'legal-hold-release': {
      return entry.releasedAt;
    }
    case 'erasure-certificate': {
      return entry.erasedAt;
    }
    default: {
      return 0;
    }
  }
};

/** Materialize the latest per-`holdId` state map from an ordered compliance ledger entry list. */
export const materializeHoldStates = (
  entries: readonly ComplianceLedgerEntry[]
): ReadonlyMap<string, MaterializedHoldState> => {
  const holds = new Map<string, MaterializedHoldState>();

  for (const entry of entries) {
    if (entry.kind === 'legal-hold' || entry.kind === 'legal-hold-extension') {
      const prev = holds.get(entry.holdId);

      if (prev && prev.latest.holdHash === entry.holdHash) {
        continue;
      }
      holds.set(entry.holdId, Object.freeze({ latest: entry }));
    } else if (entry.kind === 'legal-hold-release') {
      const prev = holds.get(entry.holdId);

      if (prev) {
        holds.set(
          entry.holdId,
          Object.freeze({ latest: prev.latest, release: entry })
        );
      }
    }
  }

  return holds;
};

/** Build a contiguous `ComplianceLedger` (`HashChainDigest`) over ordered compliance events. */
export const buildComplianceLedger = async (
  subjectId: string,
  entries: readonly ComplianceLedgerEntry[],
  signer?: SigningInput
): Promise<ComplianceLedger> => {
  const chain = createHashChain<ComplianceLedgerEntry>({
    domain: DOMAIN_COMPLIANCE_LEDGER,
    subjectId,
  });

  for (const entry of entries) {
    await chain.append(entry);
  }

  return signer ? chain.seal(signer) : chain.snapshot();
};

const erasureTargetsFromCertificate = (
  cert: ErasureCertificate
): readonly LegalHoldTarget[] => {
  const targets: LegalHoldTarget[] = [];

  if (cert.target.docId || cert.target.room || cert.target.blobUri) {
    targets.push({
      ...(cert.target.blobUri ? { blobUri: cert.target.blobUri } : {}),
      ...(cert.target.docId ? { docId: cert.target.docId } : {}),
      ...(cert.target.room ? { room: cert.target.room } : {}),
    });
  }
  for (const epochId of cert.shreddedEpochIds) {
    targets.push({
      ...(cert.target.docId ? { docId: cert.target.docId } : {}),
      epochId,
    });
  }
  for (const blobUri of cert.shreddedBlobUris) {
    targets.push({
      blobUri,
      ...(cert.target.docId ? { docId: cert.target.docId } : {}),
    });
  }

  return targets;
};

/**
 * Offline-verify a `ComplianceLedger`:
 * 1. Verifies `#30` `HashChainDigest` integrity and optional `expectedHeadHash`.
 * 2. Replays every `LegalHold`, `LegalHoldExtension`, and `LegalHoldRelease` validating all WORM transitions.
 * 3. Verifies every `ErasureCertificate` signature & trust roots.
 * 4. Checks both **ledger-order spoliation** (was a covering hold active in the ledger when the cert was appended?)
 *    AND **wall-clock spoliation** (did `cert.erasedAt` overlap any covering hold's active window?).
 * 5. Verifies every independently supplied `knownHolds` record is present in the ledger (catching omission).
 */
export const verifyComplianceLedger = async (
  ledger: ComplianceLedger,
  options?: Readonly<{
    erasureTrustRoots?: Iterable<DidKey>;
    expectedHeadHash?: string;
    holdTrustRoots?: Iterable<DidKey>;
    knownHolds?: Iterable<ActiveLegalHoldRecord>;
    sensitivityLattice?: SensitivityLattice;
  }>
): Promise<VerifyComplianceLedgerResult> => {
  const lattice = options?.sensitivityLattice ?? DEFAULT_SENSITIVITY_LATTICE;
  const chainCheck = await verifyHashChain(ledger, {
    expectedDomain: DOMAIN_COMPLIANCE_LEDGER,
    ...(options?.expectedHeadHash
      ? { expectedHeadHash: options.expectedHeadHash }
      : {}),
  });

  if (!chainCheck.ok) {
    return Object.freeze({
      code: 'chain-invalid',
      ok: false,
      reason: `ComplianceLedger hash chain invalid: ${chainCheck.reason}`,
    });
  }

  const holds = new Map<string, MaterializedHoldState>();
  const seenHoldHashes = new Set<string>();
  const erasureCertificates: ErasureCertificate[] = [];
  const spoliationConflicts: SpoliationConflict[] = [];

  for (const link of ledger.links) {
    const entry = link.payload;

    if (
      entry.kind === 'legal-hold' ||
      entry.kind === 'legal-hold-extension' ||
      entry.kind === 'legal-hold-release'
    ) {
      const transition = await validateHoldTransition(
        holds.get(entry.holdId),
        entry,
        {
          sensitivityLattice: lattice,
          ...(options?.holdTrustRoots
            ? { trustRoots: options.holdTrustRoots }
            : {}),
        }
      );

      if (!transition.ok) {
        return Object.freeze({
          code: 'hold-invalid',
          ok: false,
          reason: transition.reason,
        });
      }
      holds.set(entry.holdId, transition.next);
      if (entry.kind !== 'legal-hold-release') {
        seenHoldHashes.add(entry.holdHash);
      }
      continue;
    }

    if (entry.kind === 'erasure-certificate') {
      const certCheck = await verifyErasureCertificate(entry, {
        ...(options?.erasureTrustRoots
          ? { trustRoots: options.erasureTrustRoots }
          : {}),
      });

      if (!certCheck.ok) {
        return Object.freeze({
          code: 'untrusted-erasure',
          ok: false,
          reason: certCheck.reason,
        });
      }
      erasureCertificates.push(entry);

      // Ledger-order spoliation check: at the moment this certificate was appended,
      // was ANY covering hold currently active (unreleased and not yet expired)?
      const targets = erasureTargetsFromCertificate(entry);

      for (const state of holds.values()) {
        if (state.release) continue;
        const { latest } = state;
        const expiredAtEra =
          latest.retainUntil !== 'indefinite' &&
          entry.erasedAt >= latest.retainUntil;

        if (expiredAtEra) continue;
        if (
          targets.some((t) => holdScopeCoversTarget(latest.scope, t, lattice))
        ) {
          spoliationConflicts.push(
            Object.freeze({
              certificateId: entry.certificateId,
              holdId: latest.holdId,
              kind: 'ledger-order-spoliation',
              reason: `ErasureCertificate "${entry.certificateId}" was recorded while covering hold "${latest.holdId}" was active in the ledger.`,
            })
          );
        }
      }
      continue;
    }

    return Object.freeze({
      code: 'chain-invalid',
      ok: false,
      reason: `Unknown ComplianceLedger entry kind "${String((entry as { kind?: unknown }).kind)}".`,
    });
  }

  // Wall-clock overlap check (also catches backdated/reordered holds & certificates).
  for (const cert of erasureCertificates) {
    const targets = erasureTargetsFromCertificate(cert);

    for (const state of holds.values()) {
      const { latest, release } = state;
      const withinStart = cert.erasedAt >= latest.issuedAt;
      const withinRelease = !release || cert.erasedAt < release.releasedAt;
      const withinRetain =
        latest.retainUntil === 'indefinite' ||
        cert.erasedAt < latest.retainUntil;

      if (
        withinStart &&
        withinRelease &&
        withinRetain &&
        targets.some((t) => holdScopeCoversTarget(latest.scope, t, lattice))
      ) {
        const alreadyRecorded = spoliationConflicts.some(
          (c) =>
            c.certificateId === cert.certificateId &&
            c.holdId === latest.holdId &&
            c.kind === 'ledger-order-spoliation'
        );

        if (!alreadyRecorded) {
          spoliationConflicts.push(
            Object.freeze({
              certificateId: cert.certificateId,
              holdId: latest.holdId,
              kind: 'wall-clock-spoliation',
              reason: `ErasureCertificate "${cert.certificateId}" timestamp (${cert.erasedAt}) overlaps active window of hold "${latest.holdId}".`,
            })
          );
        }
      }
    }
  }

  if (options?.knownHolds !== undefined) {
    for (const known of options.knownHolds) {
      if (!seenHoldHashes.has(known.holdHash)) {
        return Object.freeze({
          code: 'missing-known-hold',
          ok: false,
          reason: `ComplianceLedger omits independently anchored hold "${known.holdId}" (${known.holdHash}).`,
        });
      }
    }
  }

  const firstConflict = spoliationConflicts[0];

  if (firstConflict) {
    return Object.freeze({
      code: 'spoliation-conflict',
      ok: false,
      reason: firstConflict.reason,
      spoliationConflicts: Object.freeze(spoliationConflicts),
    });
  }

  const activeHoldIds = [...holds.values()]
    .filter((s) => !s.release)
    .map((s) => s.latest.holdId)
    .sort();

  return Object.freeze({
    activeHoldIds: Object.freeze(activeHoldIds),
    erasureCertificates: Object.freeze(erasureCertificates),
    holds,
    ok: true,
    spoliationConflicts: Object.freeze([] as const),
  });
};

const computeManifestHash = async (
  unsigned: Omit<EDiscoveryManifest, 'manifestHash' | 'signature'>
): Promise<string> =>
  sha256HexBytes(
    encodeInjectiveFields([
      DOMAIN_EDISCOVERY_HASH,
      canonicalJsonString(unsigned),
    ])
  );

const manifestSignatureBytes = (
  manifestHash: string
): Uint8Array<ArrayBuffer> =>
  encodeInjectiveFields([DOMAIN_EDISCOVERY_SIG, manifestHash]);

/** Build and Ed25519-seal a verifiable `EDiscoveryManifest` production bundle. */
export const createEDiscoveryManifest = async (
  options: CreateEDiscoveryManifestOptions
): Promise<EDiscoveryManifest> => {
  if (
    typeof options.matterId !== 'string' ||
    options.matterId.length === 0 ||
    hasLoneSurrogate(options.matterId)
  ) {
    throw new TypeError(
      'createEDiscoveryManifest requires a non-empty matterId.'
    );
  }
  const exportedAt = options.exportedAt ?? Date.now();
  const exporter = didKeyOf(options.signer);

  const documents = Object.freeze(
    [...options.documents]
      .sort((a, b) => (a.docId < b.docId ? -1 : a.docId > b.docId ? 1 : 0))
      .map((d) => Object.freeze({ ...d }))
  );
  const blobs = Object.freeze(
    [...(options.blobs ?? [])]
      .sort((a, b) =>
        a.blobUri < b.blobUri ? -1 : a.blobUri > b.blobUri ? 1 : 0
      )
      .map((b) => Object.freeze({ ...b }))
  );

  const unsigned: Omit<EDiscoveryManifest, 'manifestHash' | 'signature'> = {
    blobs,
    ...(options.caseRef ? { caseRef: options.caseRef } : {}),
    complianceLedger: options.complianceLedger,
    documents,
    exportedAt,
    exporter,
    matterId: options.matterId,
    version: 1,
  };

  const manifestHash = await computeManifestHash(unsigned);
  const signature = await signEd25519Bytes(
    options.signer,
    manifestSignatureBytes(manifestHash)
  );

  return Object.freeze({
    ...unsigned,
    manifestHash,
    signature,
  });
};

/** Offline-verify an `EDiscoveryManifest`, its seal, its full `ComplianceLedger`, known holds, and spoliation checks. */
export const verifyEDiscoveryManifest = async (
  manifest: unknown,
  options?: VerifyEDiscoveryManifestOptions
): Promise<VerifyEDiscoveryManifestResult> => {
  if (
    !isPlainObject(manifest) ||
    manifest.version !== 1 ||
    typeof manifest.matterId !== 'string' ||
    manifest.matterId.length === 0 ||
    !isValidDidKey(manifest.exporter) ||
    typeof manifest.exportedAt !== 'number' ||
    typeof manifest.manifestHash !== 'string' ||
    typeof manifest.signature !== 'string' ||
    !Array.isArray(manifest.documents) ||
    !Array.isArray(manifest.blobs) ||
    !isPlainObject(manifest.complianceLedger)
  ) {
    return Object.freeze({
      code: 'invalid-format',
      ok: false,
      reason: 'Malformed EDiscoveryManifest.',
    });
  }

  if (
    options?.expectedSealSigner !== undefined &&
    manifest.exporter !== options.expectedSealSigner
  ) {
    return Object.freeze({
      code: 'untrusted-signer',
      ok: false,
      reason: `Manifest exporter "${manifest.exporter}" does not match expectedSealSigner "${options.expectedSealSigner}".`,
    });
  }

  const { manifestHash, signature, ...unsigned } = manifest;
  const expectedHash = await computeManifestHash(
    unsigned as Omit<EDiscoveryManifest, 'manifestHash' | 'signature'>
  );

  if (expectedHash !== manifestHash) {
    return Object.freeze({
      code: 'invalid-signature',
      ok: false,
      reason:
        'EDiscoveryManifest manifestHash does not match canonical contents.',
    });
  }
  if (
    options?.expectedManifestHash !== undefined &&
    manifestHash !== options.expectedManifestHash
  ) {
    return Object.freeze({
      code: 'head-mismatch',
      ok: false,
      reason: 'EDiscoveryManifest hash does not match expectedManifestHash.',
    });
  }

  const validSig = await verifyEd25519ByDid(
    manifest.exporter,
    signature,
    manifestSignatureBytes(manifestHash)
  );

  if (!validSig) {
    return Object.freeze({
      code: 'invalid-signature',
      ok: false,
      reason: 'EDiscoveryManifest Ed25519 signature verification failed.',
    });
  }

  const ledgerCheck = await verifyComplianceLedger(
    manifest.complianceLedger as ComplianceLedger,
    {
      ...(options?.erasureTrustRoots
        ? { erasureTrustRoots: options.erasureTrustRoots }
        : {}),
      ...(options?.expectedLedgerHeadHash
        ? { expectedHeadHash: options.expectedLedgerHeadHash }
        : {}),
      ...(options?.holdTrustRoots
        ? { holdTrustRoots: options.holdTrustRoots }
        : {}),
      ...(options?.knownHolds ? { knownHolds: options.knownHolds } : {}),
      ...(options?.sensitivityLattice
        ? { sensitivityLattice: options.sensitivityLattice }
        : {}),
    }
  );

  if (!ledgerCheck.ok) {
    return Object.freeze({
      code: ledgerCheck.code,
      ok: false,
      reason: ledgerCheck.reason,
      ...(ledgerCheck.spoliationConflicts
        ? { spoliationConflicts: ledgerCheck.spoliationConflicts }
        : {}),
    });
  }

  // Verify every shredded blob entry references a verified certificate in the ledger.
  const verifiedCertIds = new Set(
    ledgerCheck.erasureCertificates.map((c) => c.certificateId)
  );

  for (const blob of manifest.blobs as readonly EDiscoveryBlobEntry[]) {
    if (
      blob.status === 'crypto-shredded' &&
      (!blob.erasureCertificateId ||
        !verifiedCertIds.has(blob.erasureCertificateId))
    ) {
      return Object.freeze({
        code: 'chain-invalid',
        ok: false,
        reason: `Shredded blob "${blob.blobUri}" lacks a matching verified ErasureCertificate in the ComplianceLedger.`,
      });
    }
  }

  return Object.freeze({
    activeHoldIds: ledgerCheck.activeHoldIds,
    erasureCount: ledgerCheck.erasureCertificates.length,
    manifestHash,
    ok: true,
    spoliationConflicts: Object.freeze([] as const),
  });
};
