import {
  type CapabilityRevocation,
  type CapabilityToken,
  verifyCapability,
} from '../wire/capability';
import {
  type DidKey,
  encodeInjectiveFields,
  type SigningInput,
} from '../wire/did-key';
import {
  createHashChain,
  type HashChainDigest,
  verifyHashChain,
} from '../wire/hash-chain';
import {
  type CommitProvenance,
  type OplogBaseAttestation,
  type ProvenanceAttributionSummary,
  verifyBaseAttestation,
  verifyOplogEntryHash,
} from '../wire/provenance';
import { sha256HexSync } from '../wire/sha256';
import {
  type Frontiers,
  formatOpId,
  type OpId,
  versionVectorContains,
} from './coordinates';
import type { OplogEntry } from './oplog-format';

const DOMAIN_OPLOG_AUDIT_GENESIS = 'oplog-audit-v1:genesis';
const OPLOG_AUDIT_CHAIN_DOMAIN = 'oplog-audit';

/** Per-entry verification status returned by `LocalOplog.verifyProvenance` and `verifyOplogAuditChain`. */
export type OplogEntryProvenanceStatus = Readonly<{
  capabilityCid?: string;
  capabilityStatus?: 'expired' | 'invalid' | 'missing' | 'revoked' | 'valid';
  entryId: OpId;
  provenance?: CommitProvenance;
  reason?: string;
  signer?: DidKey;
  status: 'invalid' | 'unsigned' | 'verified';
}>;

/** Result of verifying signatures, Merkle-DAG `depHashes`, provenance, and capabilities over an oplog. */
export type OplogProvenanceVerification = Readonly<{
  attribution: ProvenanceAttributionSummary;
  entries: readonly OplogEntryProvenanceStatus[];
  merkleIntact: boolean;
  ok: boolean;
}>;

/** Options for `LocalOplog.verifyProvenance`. */
export type VerifyOplogProvenanceOptions = Readonly<{
  /** Optional extra capabilities supplementing those persisted inside the oplog. */
  capabilities?: Iterable<CapabilityToken>;
  /** Trusted root `did:key`s for verifying capability chains attached to signed commits. */
  capabilityTrustRoots?: Iterable<DidKey>;
  /** Whether to reject expired capabilities against `now` (defaults to `false` for historical verification). */
  checkExpiration?: boolean;
  /** Evaluation timestamp (ms) when `checkExpiration: true`. */
  now?: number;
  /** Whether to reject entries whose authorizing capability was revoked without a causal cutoff (defaults to `true`). */
  rejectRevoked?: boolean;
  /** When `true`, unsigned entries fail `ok` (defaults to `false`). */
  requireSigned?: boolean;
  /** Target resource string for capability resource matching (defaults to `docId`). */
  resource?: string;
  /** Convergent G-Set revocations checked against capability chains. */
  revocations?: Iterable<CapabilityRevocation>;
  /** Optional direct trusted signer allowlist (authorizes commits signed by these DIDs without a capability chain). */
  trustedSigners?: Iterable<DidKey>;
}>;

/** Self-contained verifiable `HashChainDigest` audit export for a `LocalOplog`. */
export type OplogAuditChain = Readonly<{
  baseAttestation?: OplogBaseAttestation;
  baseHash: string;
  capabilities: readonly CapabilityToken[];
  chain: HashChainDigest<OplogEntry>;
  docId: string;
  documentDigest: string;
  schema: string;
  shallowRoot?: Frontiers;
  shallowRootHashes?: readonly string[];
  version: 1;
}>;

/** Options for `LocalOplog.exportAuditChain`. */
export type ExportOplogAuditChainOptions = Readonly<{
  /** Optional Ed25519 signer sealing the exported audit chain digest. */
  signer?: SigningInput;
}>;

/** Options for `verifyOplogAuditChain`. */
export type VerifyOplogAuditChainOptions = VerifyOplogProvenanceOptions &
  Readonly<{
    expectedBaseHash?: string;
    expectedDocumentDigest?: string;
    expectedHeadHash?: string;
    expectedSealSigner?: DidKey;
    requireBaseAttestation?: boolean;
    requireSeal?: boolean;
  }>;

/** Result of `verifyOplogAuditChain`. */
export type VerifyOplogAuditChainResult =
  | Readonly<{
      baseAttestedBy?: DidKey;
      count: number;
      headHash: string;
      ok: true;
      provenance: OplogProvenanceVerification;
      sealedBy?: DidKey;
    }>
  | Readonly<{
      brokenAtSeq?: number;
      ok: false;
      provenance?: OplogProvenanceVerification;
      reason: string;
    }>;

/** Computes the deterministic anchored `genesisHash` for an `OplogAuditChain`. */
const computeOplogAuditGenesisHash = (
  params: Readonly<{
    baseHash: string;
    docId: string;
    documentDigest: string;
    schema: string;
    shallowRoot?: Frontiers;
    shallowRootHashes?: readonly string[];
  }>
): string =>
  sha256HexSync(
    encodeInjectiveFields([
      DOMAIN_OPLOG_AUDIT_GENESIS,
      params.docId,
      params.schema,
      params.baseHash,
      params.shallowRoot ? params.shallowRoot.map(formatOpId).join(',') : '',
      params.shallowRootHashes ? params.shallowRootHashes.join(',') : '',
      params.documentDigest,
    ])
  );

/** Verifies signatures, Merkle-DAG `depHashes`, provenance, and capability authorization across ordered entries. */
export const verifyOplogEntriesProvenance = async (
  params: Readonly<{
    capabilities?: ReadonlyMap<string, CapabilityToken>;
    docId: string;
    entries: readonly OplogEntry[];
    options?: VerifyOplogProvenanceOptions;
    schema: string;
    shallowRoot?: Frontiers | null;
    shallowRootHashes?: readonly string[] | null;
  }>
): Promise<OplogProvenanceVerification> => {
  const opts = params.options ?? {};
  const capMap = new Map<string, CapabilityToken>();

  if (params.capabilities) {
    for (const [cid, token] of params.capabilities) {
      capMap.set(cid, token);
    }
  }
  if (opts.capabilities) {
    for (const token of opts.capabilities) {
      capMap.set(token.cid, token);
    }
  }

  const trustedSigners = opts.trustedSigners
    ? new Set(opts.trustedSigners)
    : null;
  const capabilityTrustRoots = opts.capabilityTrustRoots
    ? [...opts.capabilityTrustRoots]
    : null;
  const resource = opts.resource ?? params.docId;
  const checkExpiration = opts.checkExpiration ?? false;
  const rejectRevoked = opts.rejectRevoked ?? true;
  const requireSigned = opts.requireSigned ?? false;

  const entryById = new Map<string, OplogEntry>();

  for (const entry of params.entries) {
    entryById.set(formatOpId(entry.id), entry);
  }

  const shallowHashByOpId = new Map<string, string>();

  if (params.shallowRoot && params.shallowRootHashes) {
    for (let i = 0; i < params.shallowRoot.length; i += 1) {
      const hash = params.shallowRootHashes[i];

      if (hash) {
        shallowHashByOpId.set(formatOpId(params.shallowRoot[i]), hash);
      }
    }
  }

  // Cache capability verifications per CID so 100 entries under one capability verify the chain once.
  const capVerifyCache = new Map<string, ReturnType<typeof verifyCapability>>();
  const getCapVerify = (token: CapabilityToken) => {
    const cached = capVerifyCache.get(token.cid);

    if (cached) return cached;
    const promise = verifyCapability(token, {
      checkExpiration,
      now: opts.now,
      resource,
      revocations: opts.revocations,
      trustRoots: capabilityTrustRoots ?? [],
    });

    capVerifyCache.set(token.cid, promise);

    return promise;
  };

  let merkleIntact = true;

  const perEntryResults = await Promise.all(
    params.entries.map(async (entry): Promise<OplogEntryProvenanceStatus> => {
      // 1. Verify Merkle-DAG `depHashes` against present parents and shallow-root anchors.
      if (entry.depHashes !== undefined) {
        if (entry.depHashes.length !== entry.deps.length) {
          merkleIntact = false;

          return Object.freeze({
            ...(entry.capabilityCid !== undefined
              ? { capabilityCid: entry.capabilityCid }
              : {}),
            entryId: entry.id,
            ...(entry.provenance !== undefined
              ? { provenance: entry.provenance }
              : {}),
            reason: `depHashes length mismatch for ${formatOpId(entry.id)}.`,
            ...(entry.signer !== undefined ? { signer: entry.signer } : {}),
            status: 'invalid' as const,
          });
        }
        for (let i = 0; i < entry.deps.length; i += 1) {
          const depKey = formatOpId(entry.deps[i]);
          const expectedHash = entry.depHashes[i];
          const presentParent = entryById.get(depKey);

          if (presentParent) {
            if (presentParent.contentHash !== expectedHash) {
              merkleIntact = false;

              return Object.freeze({
                ...(entry.capabilityCid !== undefined
                  ? { capabilityCid: entry.capabilityCid }
                  : {}),
                entryId: entry.id,
                ...(entry.provenance !== undefined
                  ? { provenance: entry.provenance }
                  : {}),
                reason: `Merkle parent hash mismatch for ${formatOpId(entry.id)} -> ${depKey}.`,
                ...(entry.signer !== undefined ? { signer: entry.signer } : {}),
                status: 'invalid' as const,
              });
            }
          } else {
            const shallowHash = shallowHashByOpId.get(depKey);

            if (shallowHash !== undefined && shallowHash !== expectedHash) {
              merkleIntact = false;

              return Object.freeze({
                ...(entry.capabilityCid !== undefined
                  ? { capabilityCid: entry.capabilityCid }
                  : {}),
                entryId: entry.id,
                ...(entry.provenance !== undefined
                  ? { provenance: entry.provenance }
                  : {}),
                reason: `Shallow-root parent hash mismatch for ${formatOpId(entry.id)} -> ${depKey}.`,
                ...(entry.signer !== undefined ? { signer: entry.signer } : {}),
                status: 'invalid' as const,
              });
            }
          }
        }
      }

      if (entry.signer === undefined || entry.signature === undefined) {
        if (entry.signer !== undefined || entry.signature !== undefined) {
          return Object.freeze({
            entryId: entry.id,
            ...(entry.provenance !== undefined
              ? { provenance: entry.provenance }
              : {}),
            reason: `Incomplete signature fields on ${formatOpId(entry.id)}.`,
            status: 'invalid' as const,
          });
        }

        return Object.freeze({
          entryId: entry.id,
          ...(entry.provenance !== undefined
            ? { provenance: entry.provenance }
            : {}),
          status: 'unsigned' as const,
        });
      }

      const effectiveSchema = entry.schema ?? params.schema;
      const sigOk = await verifyOplogEntryHash({
        capabilityCid: entry.capabilityCid,
        contentHash: entry.contentHash,
        docId: params.docId,
        schema: effectiveSchema,
        signature: entry.signature,
        signer: entry.signer,
      });

      if (!sigOk) {
        return Object.freeze({
          ...(entry.capabilityCid !== undefined
            ? { capabilityCid: entry.capabilityCid }
            : {}),
          entryId: entry.id,
          ...(entry.provenance !== undefined
            ? { provenance: entry.provenance }
            : {}),
          reason: `Invalid Ed25519 signature on ${formatOpId(entry.id)}.`,
          signer: entry.signer,
          status: 'invalid' as const,
        });
      }

      const directlyTrusted =
        trustedSigners !== null && trustedSigners.has(entry.signer);
      let capabilityStatus:
        | 'expired'
        | 'invalid'
        | 'missing'
        | 'revoked'
        | 'valid'
        | undefined;

      if (entry.capabilityCid !== undefined && capabilityTrustRoots !== null) {
        const capToken = capMap.get(entry.capabilityCid);

        if (!capToken) {
          capabilityStatus = 'missing';
          if (!directlyTrusted) {
            return Object.freeze({
              capabilityCid: entry.capabilityCid,
              capabilityStatus,
              entryId: entry.id,
              ...(entry.provenance !== undefined
                ? { provenance: entry.provenance }
                : {}),
              reason: `Missing CapabilityToken ${entry.capabilityCid} for ${formatOpId(entry.id)}.`,
              signer: entry.signer,
              status: 'invalid' as const,
            });
          }
        } else {
          const capRes = await getCapVerify(capToken);

          if (!capRes.ok) {
            capabilityStatus =
              capRes.code === 'revoked'
                ? 'revoked'
                : capRes.code === 'expired'
                  ? 'expired'
                  : 'invalid';

            const allowNonFatal = capRes.code === 'revoked' && !rejectRevoked;

            if (!directlyTrusted && !allowNonFatal) {
              return Object.freeze({
                capabilityCid: entry.capabilityCid,
                capabilityStatus,
                entryId: entry.id,
                ...(entry.provenance !== undefined
                  ? { provenance: entry.provenance }
                  : {}),
                reason: capRes.reason,
                signer: entry.signer,
                status: 'invalid' as const,
              });
            }
          } else {
            const { verified } = capRes;

            if (verified.audience !== entry.signer) {
              return Object.freeze({
                capabilityCid: entry.capabilityCid,
                capabilityStatus: 'invalid' as const,
                entryId: entry.id,
                ...(entry.provenance !== undefined
                  ? { provenance: entry.provenance }
                  : {}),
                reason: `Capability audience (${verified.audience}) does not match entry signer (${entry.signer}).`,
                signer: entry.signer,
                status: 'invalid' as const,
              });
            }
            if (verified.scope.access === 'read') {
              return Object.freeze({
                capabilityCid: entry.capabilityCid,
                capabilityStatus: 'invalid' as const,
                entryId: entry.id,
                ...(entry.provenance !== undefined
                  ? { provenance: entry.provenance }
                  : {}),
                reason: 'Read-only capability cannot authorize an oplog write.',
                signer: entry.signer,
                status: 'invalid' as const,
              });
            }
            if (
              verified.scope.allowedActorKinds !== undefined &&
              entry.provenance !== undefined &&
              !verified.scope.allowedActorKinds.includes(
                entry.provenance.actorKind
              )
            ) {
              return Object.freeze({
                capabilityCid: entry.capabilityCid,
                capabilityStatus: 'invalid' as const,
                entryId: entry.id,
                provenance: entry.provenance,
                reason: `Capability does not permit actorKind "${entry.provenance.actorKind}".`,
                signer: entry.signer,
                status: 'invalid' as const,
              });
            }
            // Enforce causal revocation cutoffs (`#25` precedent): ops past cutoff are revoked.
            for (const revCutoff of verified.revocationCutoffs) {
              if (!versionVectorContains(revCutoff.cutoff, entry.id)) {
                capabilityStatus = 'revoked';
                if (!directlyTrusted && rejectRevoked) {
                  return Object.freeze({
                    capabilityCid: entry.capabilityCid,
                    capabilityStatus,
                    entryId: entry.id,
                    ...(entry.provenance !== undefined
                      ? { provenance: entry.provenance }
                      : {}),
                    reason: `Entry ${formatOpId(entry.id)} exceeds causal revocation cutoff for capability ${revCutoff.cid}.`,
                    signer: entry.signer,
                    status: 'invalid' as const,
                  });
                }
              }
            }
            capabilityStatus ??= 'valid';
          }
        }
      } else if (
        !directlyTrusted &&
        (trustedSigners !== null || capabilityTrustRoots !== null)
      ) {
        return Object.freeze({
          ...(entry.capabilityCid !== undefined
            ? { capabilityCid: entry.capabilityCid }
            : {}),
          entryId: entry.id,
          ...(entry.provenance !== undefined
            ? { provenance: entry.provenance }
            : {}),
          reason: `Signer ${entry.signer} is neither directly trusted nor authorized by a verified capability.`,
          signer: entry.signer,
          status: 'invalid' as const,
        });
      }

      return Object.freeze({
        ...(entry.capabilityCid !== undefined
          ? { capabilityCid: entry.capabilityCid }
          : {}),
        ...(capabilityStatus !== undefined ? { capabilityStatus } : {}),
        entryId: entry.id,
        ...(entry.provenance !== undefined
          ? { provenance: entry.provenance }
          : {}),
        signer: entry.signer,
        status: 'verified' as const,
      });
    })
  );

  let invalid = 0;
  let unverified = 0;
  let verifiedAgent = 0;
  let verifiedHuman = 0;
  let verifiedSystem = 0;
  let verifiedTool = 0;

  for (const res of perEntryResults) {
    if (res.status === 'invalid') {
      invalid += 1;
    } else if (res.status === 'unsigned') {
      unverified += 1;
    } else {
      switch (res.provenance?.actorKind) {
        case 'agent': {
          verifiedAgent += 1;
          break;
        }
        case 'human': {
          verifiedHuman += 1;
          break;
        }
        case 'system': {
          verifiedSystem += 1;
          break;
        }
        case 'tool': {
          verifiedTool += 1;
          break;
        }
        default: {
          // Signed commit without explicit actorKind still counts as verified provenance, not unverified.
          break;
        }
      }
    }
  }

  const ok =
    merkleIntact && invalid === 0 && (!requireSigned || unverified === 0);

  return Object.freeze({
    attribution: Object.freeze({
      invalid,
      unverified,
      verifiedAgent,
      verifiedHuman,
      verifiedSystem,
      verifiedTool,
    }),
    entries: Object.freeze(perEntryResults),
    merkleIntact,
    ok,
  });
};

/** Builds an `OplogAuditChain` over topologically ordered `LocalOplog` entries. */
export const buildOplogAuditChain = async (
  params: Readonly<{
    baseAttestation?: OplogBaseAttestation;
    baseHash: string;
    capabilities: readonly CapabilityToken[];
    docId: string;
    documentDigest: string;
    entries: readonly OplogEntry[];
    schema: string;
    shallowRoot?: Frontiers | null;
    shallowRootHashes?: readonly string[] | null;
    signer?: SigningInput;
  }>
): Promise<OplogAuditChain> => {
  const shallowRoot = params.shallowRoot ?? undefined;
  const shallowRootHashes = params.shallowRootHashes ?? undefined;
  const genesisHash = computeOplogAuditGenesisHash({
    baseHash: params.baseHash,
    docId: params.docId,
    documentDigest: params.documentDigest,
    schema: params.schema,
    shallowRoot,
    shallowRootHashes,
  });
  const builder = createHashChain<OplogEntry>({
    domain: OPLOG_AUDIT_CHAIN_DOMAIN,
    genesisHash,
    subjectId: params.docId,
  });

  for (const entry of params.entries) {
    await builder.append(entry);
  }

  const chain = params.signer
    ? await builder.seal(params.signer)
    : builder.snapshot();

  return Object.freeze({
    ...(params.baseAttestation !== undefined
      ? { baseAttestation: params.baseAttestation }
      : {}),
    baseHash: params.baseHash,
    capabilities: Object.freeze([...params.capabilities]),
    chain,
    docId: params.docId,
    documentDigest: params.documentDigest,
    schema: params.schema,
    ...(shallowRoot !== undefined ? { shallowRoot } : {}),
    ...(shallowRootHashes !== undefined ? { shallowRootHashes } : {}),
    version: 1 as const,
  });
};

/**
 * Verifies an exported `OplogAuditChain` end-to-end:
 * 1. Anchored `genesisHash` over `(docId, schema, baseHash, shallowRoot, shallowRootHashes, documentDigest)`.
 * 2. SHA-256 `HashChainDigest` continuity, `expectedHeadHash`, and Ed25519 `seal`.
 * 3. Optional `baseAttestation` Ed25519 signature.
 * 4. Every embedded `OplogEntry`'s Ed25519 signature, Merkle-DAG `depHashes`,
 *    C2PA provenance assertion, and attached `CapabilityToken` chain.
 */
export const verifyOplogAuditChain = async (
  audit: OplogAuditChain,
  options: VerifyOplogAuditChainOptions = {}
): Promise<VerifyOplogAuditChainResult> => {
  if (!audit || audit.version !== 1 || !audit.chain) {
    return Object.freeze({
      ok: false as const,
      reason: 'Malformed OplogAuditChain envelope.',
    });
  }
  if (
    options.expectedBaseHash !== undefined &&
    audit.baseHash !== options.expectedBaseHash
  ) {
    return Object.freeze({
      ok: false as const,
      reason: 'OplogAuditChain baseHash mismatch.',
    });
  }
  if (
    options.expectedDocumentDigest !== undefined &&
    audit.documentDigest !== options.expectedDocumentDigest
  ) {
    return Object.freeze({
      ok: false as const,
      reason: 'OplogAuditChain documentDigest mismatch.',
    });
  }

  const expectedGenesisHash = computeOplogAuditGenesisHash({
    baseHash: audit.baseHash,
    docId: audit.docId,
    documentDigest: audit.documentDigest,
    schema: audit.schema,
    shallowRoot: audit.shallowRoot,
    shallowRootHashes: audit.shallowRootHashes,
  });
  const chainResult = await verifyHashChain(audit.chain, {
    expectedDomain: OPLOG_AUDIT_CHAIN_DOMAIN,
    expectedGenesisHash,
    expectedHeadHash: options.expectedHeadHash,
    expectedSealSigner: options.expectedSealSigner,
    expectedSubjectId: audit.docId,
    requireSeal: options.requireSeal,
  });

  if (!chainResult.ok) {
    return Object.freeze({
      ...(chainResult.brokenAtSeq !== undefined
        ? { brokenAtSeq: chainResult.brokenAtSeq }
        : {}),
      ok: false as const,
      reason: chainResult.reason,
    });
  }

  let baseAttestedBy: DidKey | undefined;

  if (audit.baseAttestation !== undefined) {
    if (
      audit.baseAttestation.baseHash !== audit.baseHash ||
      audit.baseAttestation.schema !== audit.schema
    ) {
      return Object.freeze({
        ok: false as const,
        reason: 'baseAttestation does not match audit baseHash or schema.',
      });
    }
    const baseOk = await verifyBaseAttestation(
      audit.docId,
      audit.baseAttestation
    );

    if (!baseOk) {
      return Object.freeze({
        ok: false as const,
        reason: 'Invalid Ed25519 signature on OplogAuditChain baseAttestation.',
      });
    }
    baseAttestedBy = audit.baseAttestation.signer;
  } else if (options.requireBaseAttestation) {
    return Object.freeze({
      ok: false as const,
      reason: 'OplogAuditChain is missing required baseAttestation.',
    });
  }

  const capMap = new Map<string, CapabilityToken>();

  for (const cap of audit.capabilities) {
    capMap.set(cap.cid, cap);
  }
  const entries = audit.chain.links.map((link) => link.payload);
  const provenance = await verifyOplogEntriesProvenance({
    capabilities: capMap,
    docId: audit.docId,
    entries,
    options,
    schema: audit.schema,
    shallowRoot: audit.shallowRoot,
    shallowRootHashes: audit.shallowRootHashes,
  });

  if (!provenance.ok) {
    const firstInvalid = provenance.entries.find(
      (e) => e.status !== 'verified'
    );

    return Object.freeze({
      ok: false as const,
      provenance,
      reason:
        firstInvalid?.reason ??
        'OplogAuditChain provenance verification failed.',
    });
  }

  return Object.freeze({
    ...(baseAttestedBy !== undefined ? { baseAttestedBy } : {}),
    count: chainResult.count,
    headHash: chainResult.headHash,
    ok: true as const,
    provenance,
    ...(chainResult.sealedBy !== undefined
      ? { sealedBy: chainResult.sealedBy }
      : {}),
  });
};
