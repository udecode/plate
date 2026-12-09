import { computeThreeWayBranchMerge } from '../../core/branch-merge';
import {
  canonicalDocumentDigest,
  canonicalJsonString,
} from '../../core/canonical-digest';
import {
  DocumentChange,
  type DocumentChangeJson,
  documentChangeBetween,
  getV4RecordSteps,
} from '../../core/change/document-change';
import { cloneJson, isRecord } from '../../core/change/json';
import type { JsonEditorValue } from '../../core/change/tokens';
import { gridSchemaSpecOf } from '../../core/change/v4/grid';
import { getEditorRuntimeOwner } from '../../core/editor-runtime';
import { getCompiledEditorSchema } from '../../core/plugin-registry';
import {
  applyRecordCrdtOp,
  compareRecordStamp,
  observeRecordSetRemovals,
  type RecordCrdtState,
  type RecordStamp,
} from '../../core/record-crdt';
import { getValueRecords, showValueRecords } from '../../core/record-store';
import {
  registerSetValuedResolver,
  schemaSetValuedResolver,
} from '../../core/schema-compiler';
import {
  isSchemaLensGraph,
  isSchemaLensWrapperId,
  SchemaLensError,
  translateDocumentWithSchemaLens,
  translateRecordCrdtStateWithSchemaLens,
} from '../../core/schema-lens';
import { computeEditorWireSchemaFingerprint } from '../../core/schema-wire-fingerprint';
import { DEFAULT_SENSITIVITY_LATTICE } from '../../core/sensitivity';
import { readDocumentSensitivity } from '../../core/sensitivity-document';
import { createEditor } from '../../create-editor';
import type { EditorDocumentValue } from '../../interfaces/editor';
import type { EditorLens } from '../../interfaces/lens';
import type { EditorSchemaIdentity } from '../../interfaces/schema';
import {
  getAttachedTelemetrySink,
  registerTelemetryHost,
} from '../../telemetry/internal';
import { TelemetryOp } from '../../telemetry/types';
import {
  type CapabilityRevocation,
  type CapabilityToken,
  verifyCapability,
} from '../wire/capability';
import {
  appendChunkedComplianceEntry,
  evaluateDualClockLegalHolds,
  loadChunkedComplianceLedger,
} from '../wire/compliance-ledger';
import {
  computeDestroyedKeyDigest,
  type ErasureCertificate,
  issueErasureCertificate,
  type ShreddedEntryHeader,
  verifyErasureCertificate,
} from '../wire/crypto-shred';
import { type DidKey, didKeyOf } from '../wire/did-key';
import {
  buildComplianceLedger,
  type ComplianceLedgerEntry,
  complianceEntryTimestamp,
  createEDiscoveryManifest,
  materializeHoldStates,
  type SpoliationConflict,
} from '../wire/ediscovery';
import { validateHoldTransition } from '../wire/legal-hold-eval';
import { rebaseOver, SYNC_REBASE } from '../wire/protocol';
import {
  type CommitProvenance,
  normalizeCommitProvenance,
  type OplogBaseAttestation,
  signBaseAttestation,
  signOplogEntryHash,
} from '../wire/provenance';
import { sha256HexSync } from '../wire/sha256';
import type { StorageChunk, StorageKey } from '../wire/storage-adapter';
import { buildOplogAuditChain, verifyOplogEntriesProvenance } from './audit';
import {
  formatOpId,
  type Frontiers,
  generatePeerId,
  normalizeFrontiers,
  normalizeVersionVector,
  type OpId,
  parsePeerId,
  type VersionVector,
  versionVectorContains,
  versionVectorGet,
  versionVectorMerge,
} from './coordinates';
import {
  createShreddableDekSlot,
  decodeJsonBytes,
  decryptEnvelope,
  encodeJsonBytes,
  encryptEnvelope,
  type EncryptedEnvelope,
  envelopeIdOf,
  isShreddableDekSlot,
  isValidKeyEpochId,
  isValidRetentionBucket,
  type KeyEpochId,
  type KeyEpochRecord,
  type ResolveEnvelopeDek,
  sha256HexBytes,
  type ShreddableDekSlot,
  type ShreddableRetentionDek,
  type UnreadableEnvelope,
  unwrapEpochKey,
  unwrapShreddableDekSlot,
  type VerifiedKeyEpochGraph,
  verifyEnvelopeSignature,
  verifyKeyEpochGraph,
  verifyShreddableDekSlotSignature,
} from './crypto';
import { LocalSyncError } from './errors';
import {
  computeBaseDocumentHash,
  computeOplogEntryHash,
  decodeOplogPayload,
  encodeOplogPayload,
  type OplogEntry,
  type OplogEntryOnBehalfOf,
  type OplogWirePayload,
} from './oplog-format';
import {
  applyChangeWithDeterministicSalvage,
  applyMaterializedRecords,
  compareCanonicalEntries,
  extractRecordOpsFromChange,
  isEncryptedEnvelopeShape,
  isPayloadAllowedByRevokedCutoff,
  seedRecordCrdtFromDocument,
} from './oplog-helpers';
import { createOplogHistoryController } from './oplog-history';
import { createOplogIngestController } from './oplog-ingest';
import { createOplogMaterializer } from './oplog-materialize';
import {
  type CreateLocalOplogOptions,
  DEFAULT_NAMESPACE,
  type LocalOplog,
  type OplogCommitOptions,
  type OplogExportMode,
  type OplogIngestState,
  type OplogSignaturePolicy,
  PLAINTEXT_EPOCH_SEGMENT,
} from './oplog-types';

export { isPayloadAllowedByRevokedCutoff } from './oplog-helpers';
export {
  type BlameSpan,
  type BlockBlame,
  type ColdMergeStrategy,
  type CreateLocalOplogOptions,
  type LocalE2eeConfig,
  type LocalOplog,
  type LocalOplogCryptoShredOptions,
  type LocalOplogEDiscoveryOptions,
  type OplogApplyErasureOptions,
  type OplogApplyErasureResult,
  type OplogApplyRevocationsResult,
  type OplogBlameResult,
  type OplogCheckoutResult,
  type OplogCommitOptions,
  type OplogCompactOptions,
  type OplogCompactResult,
  type OplogDiffResult,
  type OplogEntryFilter,
  type OplogExportMode,
  type OplogImportOptions,
  type OplogImportResult,
  type OplogLoadResult,
  type OplogRevertOptions,
  type OplogRevertResult,
  type OplogRevertTarget,
  type OplogSignaturePolicy,
} from './oplog-types';

/**
 * Creates a pure-TypeScript causal `LocalOplog` backed by canonical v4
 * `DocumentChange`, `#1 RecordCrdtState` join-semilattice, Loro 4-mode export,
 * durable pending-dependency queue, proof-of-coverage lock-free compaction, and
 * optional WebCrypto E2EE envelopes.
 */
export const createLocalOplog = (
  options: CreateLocalOplogOptions
): LocalOplog => {
  if (typeof options.docId !== 'string' || options.docId.length === 0) {
    throw new LocalSyncError(
      'invalid-payload',
      'createLocalOplog requires a non-empty docId.'
    );
  }

  const { docId } = options;
  const peerId = options.peerId ?? generatePeerId('p');
  const namespace = options.namespace ?? DEFAULT_NAMESPACE;
  const { schemaLenses, storage } = options;
  const { compactAfterOps } = options;
  const defaultSigner = options.signer;
  const defaultCapability = options.capability;
  const defaultProvenance =
    options.defaultProvenance !== undefined
      ? normalizeCommitProvenance(options.defaultProvenance)
      : undefined;

  if (options.defaultProvenance !== undefined && !defaultProvenance) {
    throw new LocalSyncError(
      'invalid-payload',
      'createLocalOplog defaultProvenance is invalid.'
    );
  }
  const defaultSignaturePolicy: OplogSignaturePolicy =
    options.signaturePolicy ?? 'verify-if-present';
  const configuredTrustedSigners = options.trustedSigners
    ? [...options.trustedSigners]
    : undefined;
  const configuredCapabilityTrustRoots = options.capabilityTrustRoots
    ? [...options.capabilityTrustRoots]
    : undefined;
  const configuredRevocations = options.revocations
    ? [...options.revocations]
    : [];
  const capabilityResource = options.resource ?? docId;
  const resolveOfflineLens = options.resolveLens;
  const sensitivityLattice =
    options.sensitivityLattice ?? DEFAULT_SENSITIVITY_LATTICE;
  const configuredHoldTrustRoots = options.holdTrustRoots
    ? [...options.holdTrustRoots]
    : undefined;
  const configuredErasureTrustRoots = options.erasureTrustRoots
    ? [...options.erasureTrustRoots]
    : undefined;
  const allowLocalComplianceExpiry =
    options.allowLocalComplianceExpiry ?? false;
  const useShreddableDek =
    options.e2ee?.useShreddableDek === true ||
    options.e2ee?.retentionBucket !== undefined;
  const configuredRetentionBucket = options.e2ee?.retentionBucket ?? 'default';

  if (useShreddableDek && !isValidRetentionBucket(configuredRetentionBucket)) {
    throw new LocalSyncError(
      'invalid-payload',
      `Invalid e2ee.retentionBucket "${String(configuredRetentionBucket)}".`
    );
  }

  if (schemaLenses !== undefined && !isSchemaLensGraph(schemaLenses)) {
    throw new LocalSyncError(
      'invalid-payload',
      'createLocalOplog schemaLenses must be created with defineSchemaLensGraph().'
    );
  }

  const authorityCarrier =
    options.editor ??
    (options.createEditor
      ? options.createEditor(options.initialValue)
      : createEditor({
          ...(options.initialValue !== undefined
            ? { initialValue: options.initialValue }
            : {}),
        }));
  const authorityOwner = getEditorRuntimeOwner(authorityCarrier);
  const ownsAuthorityEditor = options.editor === undefined;
  const compiledSchema = getCompiledEditorSchema(authorityOwner);
  const gridSpec = gridSchemaSpecOf(compiledSchema);
  const isSetValued = schemaSetValuedResolver(compiledSchema);
  const schemaApi: Readonly<{
    assertDocument: (doc: EditorDocumentValue) => void;
  }> = authorityOwner.read.schema;
  const validateDocument = (doc: EditorDocumentValue): void => {
    schemaApi.assertDocument(doc);
  };

  const mutableRecordSets = new Set<string>();
  const setFieldsByRecordSet = new Map<string, readonly string[]>();

  for (const [setName, spec] of compiledSchema.recordSets) {
    if (spec.mutable) {
      mutableRecordSets.add(setName);
      const setFields: string[] = [];

      if (spec.fields) {
        for (const [fieldName, fieldSpec] of spec.fields) {
          if (fieldSpec.descriptor.kind === 'set') setFields.push(fieldName);
        }
      }
      if (spec.mixins) {
        for (const mixinFields of spec.mixins.values()) {
          for (const [fieldName, fieldSpec] of mixinFields) {
            if (
              fieldSpec.descriptor.kind === 'set' &&
              !setFields.includes(fieldName)
            ) {
              setFields.push(fieldName);
            }
          }
        }
      }
      setFieldsByRecordSet.set(setName, Object.freeze(setFields));
    }
  }

  let cachedSchemaFingerprint: string | null = null;
  const getSchemaFingerprint = (): string => {
    if (cachedSchemaFingerprint === null) {
      cachedSchemaFingerprint =
        computeEditorWireSchemaFingerprint(authorityOwner);
    }

    return cachedSchemaFingerprint;
  };
  const resolveSchemaIdInput = (
    input: EditorSchemaIdentity | string
  ): string => {
    const resolved = schemaLenses?.version(input);

    if (resolved) return resolved.schema;
    if (typeof input === 'string') return input;

    const localIdentity = authorityOwner.read.schema.identity();

    if (input.fingerprint === localIdentity.fingerprint) {
      return getSchemaFingerprint();
    }

    return input.fingerprint;
  };
  const translateForeignDoc = (
    doc: EditorDocumentValue,
    fromSchema: string,
    toSchema: string
  ): EditorDocumentValue => {
    if (fromSchema === toSchema) return cloneJson(doc);
    const lens = schemaLenses?.resolve(fromSchema, toSchema) ?? null;

    if (!lens) {
      throw new SchemaLensError(
        'no-path',
        `No schema lens path from "${fromSchema}" to "${toSchema}".`
      );
    }

    return translateDocumentWithSchemaLens(
      doc,
      lens
    ) as unknown as EditorDocumentValue;
  };
  const translateForeignRecordCrdt = (
    state: RecordCrdtState,
    fromSchema: string,
    toSchema: string
  ): RecordCrdtState => {
    if (fromSchema === toSchema) return cloneJson(state);
    const lens = schemaLenses?.resolve(fromSchema, toSchema) ?? null;

    if (!lens) {
      throw new SchemaLensError(
        'no-path',
        `No schema lens path from "${fromSchema}" to "${toSchema}".`
      );
    }

    return translateRecordCrdtStateWithSchemaLens(state, lens);
  };

  let initialBaseDocument: EditorDocumentValue;

  try {
    initialBaseDocument = cloneJson(
      options.initialValue ?? authorityOwner.read.value()
    );
    validateDocument(initialBaseDocument);
  } catch (error) {
    if (ownsAuthorityEditor) {
      try {
        authorityOwner.destroy();
      } catch {
        // Ignore teardown error after invalid initialValue rejection.
      }
    }
    throw error;
  }
  const state: OplogIngestState = {
    activeConflicts: Object.freeze([]),
    baseDocument: initialBaseDocument,
    currentDocument: cloneJson(initialBaseDocument),
    currentFrontiers: Object.freeze([]),
    currentRecordCrdt: seedRecordCrdtFromDocument(
      initialBaseDocument,
      mutableRecordSets,
      setFieldsByRecordSet
    ),
    currentVv: Object.freeze({}),
    flushedEntryKeys: new Set<string>(),
    flushedPendingKeys: new Set<string>(),
    foreignProvenanceDirty: false,
    hasAuthoritativeBase: false,
    knownCapabilities: new Map<string, CapabilityToken>(),
    knownForeignBaseHashes: new Map<string, Set<string>>(),
    knownForeignWrapperIdsBySchema: new Map<string, Map<string, string>>(),
    lastBaseAttestation: undefined,
    localCounter: 0,
    maxLamport: 0,
    pendingConflictContext: null,
    pendingEntries: new Map<string, OplogEntry>(),
    readyEntries: new Map<string, OplogEntry>(),
    revokedMaskedOpKeys: new Set<string>(),
    shallowBaseVvState: Object.freeze({}),
    shallowLamportFloorState: 0,
    shallowRecordCrdtState: null,
    shallowRootHashesState: null,
    shallowRootState: null,
  };

  if (defaultCapability) {
    state.knownCapabilities.set(defaultCapability.cid, defaultCapability);
  }

  const rootIssuerOfToken = (token: CapabilityToken): DidKey => {
    let cur: CapabilityToken = token;

    while (cur.proof) cur = cur.proof;

    return cur.issuer;
  };

  const isEntryRevokedUnder = async (
    entry: OplogEntry,
    revocationsList: readonly CapabilityRevocation[],
    capsMap: ReadonlyMap<string, CapabilityToken>
  ): Promise<boolean> => {
    if (revocationsList.length === 0) return false;
    const cidsToCheck: string[] = [];

    if (entry.capabilityCid) cidsToCheck.push(entry.capabilityCid);
    if (
      entry.onBehalfOf?.capabilityCid &&
      entry.onBehalfOf.capabilityCid !== entry.capabilityCid
    ) {
      cidsToCheck.push(entry.onBehalfOf.capabilityCid);
    }

    for (const cid of cidsToCheck) {
      const token = capsMap.get(cid);

      if (!token) continue;
      const trustRoots = configuredCapabilityTrustRoots ?? [
        rootIssuerOfToken(token),
      ];
      const res = await verifyCapability(token, {
        checkExpiration: false,
        resource: capabilityResource,
        revocations: revocationsList,
        sensitivityLattice,
        trustRoots,
      });

      if (!res.ok && res.code === 'revoked') {
        return true;
      }
      if (res.ok && res.verified.revocationCutoffs.length > 0) {
        for (const revCutoff of res.verified.revocationCutoffs) {
          if (!versionVectorContains(revCutoff.cutoff, entry.id)) {
            return true;
          }
        }
      }
    }

    return false;
  };

  let signingQueue: Promise<void> = Promise.resolve();
  let lastSigningError: Error | null = null;
  const pendingSignKeys = new Set<string>();
  let activeMaterializeCapLenses: ReadonlyMap<string, EditorLens> | null = null;

  const drainPendingSignatures = async (): Promise<void> => {
    await signingQueue;
    if (lastSigningError !== null) {
      const err = lastSigningError;

      lastSigningError = null;
      throw err;
    }
  };

  const collectReferencedCapabilities = (
    entriesList: readonly OplogEntry[],
    extraCid?: string
  ): readonly CapabilityToken[] => {
    const out: CapabilityToken[] = [];
    const seen = new Set<string>();
    const addCid = (cid: string | undefined) => {
      if (!cid || seen.has(cid)) return;
      const cap = state.knownCapabilities.get(cid);

      if (cap) {
        seen.add(cid);
        out.push(cap);
      }
    };

    for (const entry of entriesList) {
      addCid(entry.capabilityCid);
      addCid(entry.onBehalfOf?.capabilityCid);
    }
    addCid(extraCid);

    return Object.freeze(out);
  };

  const resolveDepHashes = (deps: Frontiers): readonly string[] | undefined => {
    if (deps.length === 0) return Object.freeze([]);
    const shallowHashMap = new Map<string, string>();

    if (state.shallowRootState && state.shallowRootHashesState) {
      for (let i = 0; i < state.shallowRootState.length; i += 1) {
        const h = state.shallowRootHashesState[i];

        if (h) shallowHashMap.set(formatOpId(state.shallowRootState[i]), h);
      }
    }
    const hashes: string[] = [];

    for (const dep of deps) {
      const key = formatOpId(dep);
      const present = state.readyEntries.get(key);

      if (present) {
        hashes.push(present.contentHash);
      } else {
        const sh = shallowHashMap.get(key);

        if (!sh) return undefined;
        hashes.push(sh);
      }
    }

    return Object.freeze(hashes);
  };

  const buildBaseAttestationIfSigned = async (
    params: Readonly<{
      baseDoc: EditorDocumentValue;
      schema: string;
      shallowBaseVv?: VersionVector;
      shallowRecordCrdt?: RecordCrdtState | null;
      shallowRootHashes?: readonly string[];
    }>
  ): Promise<OplogBaseAttestation | undefined> => {
    if (!defaultSigner) return state.lastBaseAttestation;
    const signerDid = didKeyOf(defaultSigner);

    return signBaseAttestation(defaultSigner, docId, {
      baseHash: computeBaseDocumentHash(params.baseDoc),
      ...(defaultCapability ? { capabilityCid: defaultCapability.cid } : {}),
      schema: params.schema,
      ...(params.shallowBaseVv
        ? {
            shallowBaseVvHash: sha256HexSync(
              canonicalJsonString(params.shallowBaseVv)
            ),
          }
        : {}),
      ...(params.shallowRecordCrdt
        ? {
            shallowRecordCrdtHash: sha256HexSync(
              canonicalJsonString(params.shallowRecordCrdt)
            ),
          }
        : {}),
      ...(params.shallowRootHashes
        ? { shallowRootHashes: params.shallowRootHashes }
        : {}),
      signer: signerDid,
    });
  };
  const serializeForeignProvenance = (): Readonly<{
    foreignBaseHashes?: Readonly<Record<string, readonly string[]>>;
    foreignWrapperIds?: Readonly<
      Record<string, Readonly<Record<string, string>>>
    >;
  }> => {
    const hashesOut: Record<string, readonly string[]> = {};

    for (const [schemaKey, set] of state.knownForeignBaseHashes) {
      if (set.size > 0) {
        hashesOut[schemaKey] = [...set].sort();
      }
    }
    const wrappersOut: Record<string, Readonly<Record<string, string>>> = {};

    for (const [schemaKey, map] of state.knownForeignWrapperIdsBySchema) {
      if (map.size > 0) {
        wrappersOut[schemaKey] = Object.fromEntries(
          [...map.entries()].sort(([a], [b]) => a.localeCompare(b))
        );
      }
    }

    return {
      ...(Object.keys(hashesOut).length > 0
        ? { foreignBaseHashes: hashesOut }
        : {}),
      ...(Object.keys(wrappersOut).length > 0
        ? { foreignWrapperIds: wrappersOut }
        : {}),
    };
  };
  const recordForeignWrapperPairs = (
    nodes: readonly unknown[],
    out: Map<string, string>
  ): void => {
    for (const item of nodes) {
      if (!isRecord(item) || !Array.isArray(item.children)) continue;
      const parentId = typeof item.id === 'string' ? item.id : '';

      if (parentId.length > 0 && !isSchemaLensWrapperId(parentId)) {
        for (const child of item.children) {
          if (
            isRecord(child) &&
            typeof child.id === 'string' &&
            child.id.length > 0
          ) {
            out.set(child.id, parentId);
          }
        }
      }
      recordForeignWrapperPairs(item.children, out);
    }
  };
  const recordForeignWrapperPairsFromDoc = (
    docVal: EditorDocumentValue,
    schemaKey: string
  ): void => {
    let map = state.knownForeignWrapperIdsBySchema.get(schemaKey);

    if (!map) {
      map = new Map<string, string>();
      state.knownForeignWrapperIdsBySchema.set(schemaKey, map);
    }
    recordForeignWrapperPairs(docVal.children, map);
    if (docVal.roots) {
      for (const rootName of Object.keys(docVal.roots)) {
        if (!Object.hasOwn(docVal.roots, rootName)) continue;
        const list = docVal.roots[rootName];

        if (Array.isArray(list)) recordForeignWrapperPairs(list, map);
      }
    }
  };
  const rewriteWrapperIdsInNodes = (
    nodes: readonly unknown[],
    wrapperMap: ReadonlyMap<string, string>
  ): unknown[] =>
    nodes.map((item) => {
      if (!isRecord(item) || !Array.isArray(item.children)) return item;
      const nextChildren = rewriteWrapperIdsInNodes(item.children, wrapperMap);
      let nextId = item.id;

      if (typeof item.id === 'string' && isSchemaLensWrapperId(item.id)) {
        for (const child of nextChildren) {
          if (isRecord(child) && typeof child.id === 'string') {
            const authoredWrapperId = wrapperMap.get(child.id);

            if (authoredWrapperId !== undefined) {
              nextId = authoredWrapperId;
              break;
            }
          }
        }
      }

      return {
        ...item,
        children: nextChildren,
        ...(nextId !== undefined ? { id: nextId } : {}),
      };
    });
  const rewriteForeignWrapperIdsInDoc = (
    docVal: JsonEditorValue,
    wrapperMap: ReadonlyMap<string, string> | undefined
  ): JsonEditorValue => {
    if (!wrapperMap || wrapperMap.size === 0) return docVal;
    const nextRoots = docVal.roots
      ? Object.fromEntries(
          Object.entries(docVal.roots).map(([rootName, list]) => [
            rootName,
            Array.isArray(list)
              ? rewriteWrapperIdsInNodes(list, wrapperMap)
              : list,
          ])
        )
      : undefined;

    const recordStore = getValueRecords(docVal);

    return showValueRecords(
      {
        ...docVal,
        children: rewriteWrapperIdsInNodes(
          docVal.children,
          wrapperMap
        ) as JsonEditorValue['children'],
        ...(nextRoots !== undefined
          ? { roots: nextRoots as JsonEditorValue['roots'] }
          : {}),
      },
      recordStore
    );
  };
  let opsSinceCompact = 0;
  let flushedBaseDocument = false;
  let destroyed = false;

  let e2eeEpochs: readonly KeyEpochRecord[] = options.e2ee
    ? [...options.e2ee.initialEpochs]
    : [];
  let e2eeVerified = false;
  let e2eeGraph: VerifiedKeyEpochGraph | null = null;
  let activeEpochRecord: KeyEpochRecord | null = null;
  let activeEpochKey: CryptoKey | null = null;

  const complianceLedgerEntries: ComplianceLedgerEntry[] = [];
  let complianceLoaded = false;
  let complianceHighWaterAt = 0;
  const activeDekByEpochBucket = new Map<string, ShreddableRetentionDek>();
  const dekCacheById = new Map<string, ShreddableRetentionDek>();
  const shreddedDekIds = new Set<string>();
  const shreddedBuckets = new Set<string>();
  const shreddedEpochIds = new Set<string>();
  const shreddedDocCertificates = new Map<string, ErasureCertificate>();

  const recordErasureInMemory = (cert: ErasureCertificate): void => {
    shreddedDocCertificates.set(cert.certificateId, cert);
    for (const id of cert.shreddedDekIds) shreddedDekIds.add(id);
    const buckets = cert.target.retentionBuckets;

    if (buckets && buckets.length > 0) {
      for (const bucket of buckets) {
        if (cert.shreddedEpochIds.length > 0) {
          for (const epochId of cert.shreddedEpochIds) {
            shreddedBuckets.add(`${epochId}\u0000${bucket}`);
          }
        } else {
          shreddedBuckets.add(`*\u0000${bucket}`);
        }
      }
    } else if (cert.shreddedEpochIds.length > 0) {
      for (const epochId of cert.shreddedEpochIds) {
        shreddedEpochIds.add(epochId);
      }
    }
  };

  const complianceLedgerPrefix: StorageKey = [
    namespace,
    docId,
    'compliance',
    'ledger',
  ];
  let complianceNextSeq = 1;
  let complianceLoadInFlight: Promise<void> | null = null;
  let complianceTurn: Promise<void> = Promise.resolve();
  const serializeCompliance = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = complianceTurn.then(fn, fn);

    complianceTurn = next.then(
      () => undefined,
      () => undefined
    );

    return next;
  };

  const refreshComplianceFromStorage = async (): Promise<void> => {
    if (!storage) {
      complianceLoaded = true;

      return;
    }
    const { entries, highWater, nextSequence } =
      await loadChunkedComplianceLedger(storage, complianceLedgerPrefix);

    complianceLedgerEntries.length = 0;
    for (const entry of entries) {
      complianceLedgerEntries.push(entry);
      if (entry.kind === 'erasure-certificate') {
        recordErasureInMemory(entry);
      }
    }
    if (highWater > complianceHighWaterAt) {
      complianceHighWaterAt = highWater;
    }
    complianceNextSeq = Math.max(complianceNextSeq, nextSequence);
    complianceLoaded = true;
  };

  const loadComplianceState = async (): Promise<void> => {
    if (complianceLoaded || !storage) {
      complianceLoaded = true;

      return;
    }
    if (!complianceLoadInFlight) {
      complianceLoadInFlight = serializeCompliance(async () => {
        if (complianceLoaded) return;
        await refreshComplianceFromStorage();
      }).finally(() => {
        complianceLoadInFlight = null;
      });
    }

    await complianceLoadInFlight;
  };

  const appendComplianceEntry = async (
    entry: ComplianceLedgerEntry
  ): Promise<void> => {
    const seq = await appendChunkedComplianceEntry(
      storage,
      complianceLedgerPrefix,
      complianceLedgerEntries,
      entry,
      complianceNextSeq
    );

    complianceNextSeq = Math.max(complianceNextSeq, seq + 1);
    const ts = complianceEntryTimestamp(entry);

    if (ts > complianceHighWaterAt) {
      complianceHighWaterAt = ts;
    }
    if (entry.kind === 'erasure-certificate') {
      recordErasureInMemory(entry);
    }
  };

  const evaluateDocHolds = (now?: number, epochIds?: readonly string[]) => {
    const sensitivity = readDocumentSensitivity(state.currentDocument, {
      lattice: sensitivityLattice,
    }).maxLabel;

    return evaluateDualClockLegalHolds(
      complianceLedgerEntries,
      {
        docId,
        ...(epochIds && epochIds.length > 0 ? { epochIds } : {}),
        sensitivity,
      },
      {
        allowLocalComplianceExpiry,
        clientAdvisoryClock: true,
        now: now ?? Date.now(),
        persistedHighWater: complianceHighWaterAt,
        sensitivityLattice,
      }
    );
  };

  const ensureActiveRetentionDek = async (
    ctx: Readonly<{
      epochKey: CryptoKey;
      epochRecord: KeyEpochRecord;
      verifiedGraph: VerifiedKeyEpochGraph;
    }>,
    bucket: string
  ): Promise<ShreddableRetentionDek> => {
    await loadComplianceState();
    const { epochId } = ctx.epochRecord;

    if (
      shreddedEpochIds.has(epochId) ||
      shreddedBuckets.has(`${epochId}\u0000${bucket}`) ||
      shreddedBuckets.has(`*\u0000${bucket}`)
    ) {
      throw new LocalSyncError(
        'crypto-shredded',
        `Retention bucket "${bucket}" in epoch ${epochId} has been cryptographically shredded and cannot accept new writes.`
      );
    }

    const cacheKey = `${epochId}\u0000${bucket}`;
    const existing = activeDekByEpochBucket.get(cacheKey);

    if (existing && !shreddedDekIds.has(existing.dekId)) {
      return existing;
    }

    if (!options.e2ee) {
      throw new LocalSyncError('unauthorized', 'E2EE context unavailable.');
    }

    const created = await createShreddableDekSlot({
      docId,
      epochKey: ctx.epochKey,
      epochRecord: ctx.epochRecord,
      identity: options.e2ee.identity,
      retentionBucket: bucket,
      spaceId: options.e2ee.spaceId,
    });

    if (storage) {
      await storage.save(
        [
          namespace,
          docId,
          'compliance',
          'deks',
          epochId,
          bucket,
          created.dek.dekId,
        ],
        encodeJsonBytes(created.slot)
      );
    }
    activeDekByEpochBucket.set(cacheKey, created.dek);
    dekCacheById.set(
      `${epochId}\u0000${bucket}\u0000${created.dek.dekId}`,
      created.dek
    );

    return created.dek;
  };

  const resolveEnvelopeDek: ResolveEnvelopeDek = async ({
    dekId,
    epochId,
    epochKey,
    retentionBucket,
  }) => {
    await loadComplianceState();
    if (
      shreddedDekIds.has(dekId) ||
      shreddedEpochIds.has(epochId) ||
      shreddedBuckets.has(`${epochId}\u0000${retentionBucket}`) ||
      shreddedBuckets.has(`*\u0000${retentionBucket}`)
    ) {
      return 'shredded';
    }
    const idKey = `${epochId}\u0000${retentionBucket}\u0000${dekId}`;
    const cached = dekCacheById.get(idKey);

    if (cached) return cached.dekKey;
    if (!storage || !options.e2ee) return null;

    const rawBytes = await storage.load([
      namespace,
      docId,
      'compliance',
      'deks',
      epochId,
      retentionBucket,
      dekId,
    ]);

    if (!rawBytes) {
      return shreddedDocCertificates.size > 0 ? 'shredded' : null;
    }
    const parsed = decodeJsonBytes(rawBytes);

    if (!isShreddableDekSlot(parsed)) return null;
    const epochRecord =
      e2eeGraph?.epochs.find((e) => e.epochId === epochId) ??
      e2eeEpochs.find((e) => e.epochId === epochId);

    if (!epochRecord) return null;
    const unwrapped = await unwrapShreddableDekSlot({
      epochKey,
      epochRecord,
      expectedDocId: docId,
      expectedSpaceId: options.e2ee.spaceId,
      ...(e2eeGraph ? { membersOrGraph: e2eeGraph } : {}),
      slot: parsed,
    });

    if (!unwrapped.ok) return null;
    dekCacheById.set(idKey, unwrapped.dek);

    return unwrapped.dek.dekKey;
  };

  const assertAlive = (): void => {
    if (destroyed) {
      throw new LocalSyncError('destroyed', 'LocalOplog has been destroyed.');
    }
  };

  const ensureE2eeReady = async (): Promise<Readonly<{
    epochKey: CryptoKey;
    epochRecord: KeyEpochRecord;
    verifiedGraph: VerifiedKeyEpochGraph;
  }> | null> => {
    if (!options.e2ee) return null;
    if (e2eeVerified && e2eeGraph && activeEpochRecord && activeEpochKey) {
      return {
        epochKey: activeEpochKey,
        epochRecord: activeEpochRecord,
        verifiedGraph: e2eeGraph,
      };
    }

    const verified = await verifyKeyEpochGraph(e2eeEpochs, {
      docId,
      spaceId: options.e2ee.spaceId,
      trustedGenesisEpochId: options.e2ee.trustedGenesisEpochId,
    });

    if (!verified.ok) {
      throw new LocalSyncError('invalid-epoch-chain', verified.message);
    }

    e2eeGraph = verified;
    e2eeEpochs = verified.epochs;
    const writeHead = verified.safeWriteHead;

    if (!writeHead) {
      throw new LocalSyncError(
        'unauthorized',
        'Concurrent key epoch branches have conflicting revocations; merge epochs before writing.'
      );
    }

    const e2eeDeviceId = options.e2ee.identity.deviceId;
    const convergedMember = verified.convergedMembers.find(
      (m) => m.deviceId === e2eeDeviceId
    );

    if (
      !convergedMember ||
      (convergedMember.role !== 'admin' && convergedMember.role !== 'edit')
    ) {
      throw new LocalSyncError(
        'unauthorized',
        `Device "${options.e2ee.identity.deviceId}" lacks write role in converged epoch state.`
      );
    }

    const unwrapped = await unwrapEpochKey(writeHead, options.e2ee.identity, {
      verifiedGraph: verified,
    });

    if (!unwrapped.ok) {
      throw new LocalSyncError(
        'unauthorized',
        `Unable to unwrap active epoch ${writeHead.epochId}: ${unwrapped.reason}`
      );
    }

    activeEpochRecord = writeHead;
    activeEpochKey = unwrapped.epochKey;
    e2eeVerified = true;

    return {
      epochKey: activeEpochKey,
      epochRecord: activeEpochRecord,
      verifiedGraph: verified,
    };
  };

  const {
    collectAncestors,
    computeFrontiersToVv,
    drainPending,
    isDepSatisfied,
    isEntryIncompatibleWithShallowRoot,
    materializeSubset,
    rebuildMaterializedState,
    topologicalOrder,
  } = createOplogMaterializer({
    authorityOwner,
    filterConditionalRecordInverseSteps: (
      invChange,
      entryAfterDoc,
      workingDoc
    ) =>
      filterConditionalRecordInverseSteps(invChange, entryAfterDoc, workingDoc),
    getActiveMaterializeCapLenses: () => activeMaterializeCapLenses,
    getSchemaFingerprint,
    gridSpec,
    isSetValued,
    mutableRecordSets,
    peerId,
    recordForeignWrapperPairs,
    rewriteForeignWrapperIdsInDoc,
    schemaLenses,
    setFieldsByRecordSet,
    state,
    validateDocument,
  });

  const commitInternal = (
    changeInput: DocumentChange | DocumentChangeJson,
    commitOptions?: OplogCommitOptions
  ): OplogEntry => {
    assertAlive();
    const change =
      changeInput instanceof DocumentChange
        ? changeInput
        : DocumentChange.fromJSON(changeInput);
    const changeJson = change.toJSON();
    const effectiveSigner = commitOptions?.signer ?? defaultSigner;
    const effectiveCapability = commitOptions?.capability ?? defaultCapability;
    const rawProvenance = commitOptions?.provenance ?? defaultProvenance;
    let normalizedProvenance: CommitProvenance | undefined;

    if (rawProvenance !== undefined) {
      const checked = normalizeCommitProvenance(rawProvenance);

      if (!checked) {
        throw new LocalSyncError(
          'invalid-payload',
          'Invalid CommitProvenance passed to LocalOplog.commit.'
        );
      }
      normalizedProvenance = checked;
    }

    let signerDid: DidKey | undefined;

    if (effectiveSigner !== undefined) {
      signerDid = didKeyOf(effectiveSigner);
      if (
        effectiveCapability !== undefined &&
        effectiveCapability.audience !== signerDid
      ) {
        throw new LocalSyncError(
          'unauthorized',
          `Commit capability audience (${effectiveCapability.audience}) does not match signer (${signerDid}).`
        );
      }
      if (
        effectiveCapability?.scope.allowedActorKinds !== undefined &&
        normalizedProvenance !== undefined &&
        !effectiveCapability.scope.allowedActorKinds.includes(
          normalizedProvenance.actorKind
        )
      ) {
        throw new LocalSyncError(
          'unauthorized',
          `Commit provenance actorKind "${normalizedProvenance.actorKind}" is not permitted by capability.`
        );
      }
    } else if (effectiveCapability !== undefined) {
      throw new LocalSyncError(
        'unauthorized',
        'Cannot attach a capability without a signer.'
      );
    }

    const nextCounter = state.localCounter + 1;
    const nextLamport = state.maxLamport + 1;
    const id: OpId = Object.freeze({ counter: nextCounter, peer: peerId });
    const deps =
      commitOptions?.deps !== undefined
        ? normalizeFrontiers(commitOptions.deps)
        : state.currentFrontiers;
    const normalizedOnBehalfOf: OplogEntryOnBehalfOf | undefined =
      commitOptions?.onBehalfOf !== undefined
        ? Object.freeze({
            actor: commitOptions.onBehalfOf.actor,
            ...(commitOptions.onBehalfOf.capabilityCid !== undefined
              ? { capabilityCid: commitOptions.onBehalfOf.capabilityCid }
              : {}),
            ...(commitOptions.onBehalfOf.writer !== undefined
              ? { writer: commitOptions.onBehalfOf.writer }
              : {}),
          })
        : undefined;
    const normalizedReverts =
      commitOptions?.reverts && commitOptions.reverts.length > 0
        ? normalizeFrontiers(commitOptions.reverts)
        : undefined;
    const isSignedOrProvenanced =
      signerDid !== undefined || normalizedProvenance !== undefined;
    const depHashes = isSignedOrProvenanced
      ? resolveDepHashes(deps)
      : undefined;
    const entrySchema = isSignedOrProvenanced
      ? getSchemaFingerprint()
      : undefined;
    const observedBySet: Record<
      string,
      Record<
        string,
        Record<string, Record<string, Record<string, RecordStamp>>>
      >
    > = {};

    for (const step of getV4RecordSteps(change)) {
      if (
        step.action !== 'patch' ||
        !step.delta.remove ||
        !mutableRecordSets.has(step.recordSet)
      ) {
        continue;
      }
      const captured = observeRecordSetRemovals(
        state.currentRecordCrdt,
        step.recordSet,
        step.id,
        step.delta.remove
      );

      if (Object.keys(captured).length > 0) {
        observedBySet[step.recordSet] ??= {};
        const setBucket = observedBySet[step.recordSet];
        let perId = setBucket[step.id];

        if (!perId) {
          perId = {};
          setBucket[step.id] = perId;
        }

        for (const [field, byMember] of Object.entries(captured)) {
          let targetMembers = perId[field];

          if (!targetMembers) {
            targetMembers = {};
            perId[field] = targetMembers;
          }

          for (const [memberKey, byWriter] of Object.entries(byMember)) {
            let targetWriters = targetMembers[memberKey];

            if (!targetWriters) {
              targetWriters = {};
              targetMembers[memberKey] = targetWriters;
            }

            for (const [writer, observedStamp] of Object.entries(byWriter)) {
              const existing = targetWriters[writer];

              if (
                !existing ||
                compareRecordStamp(observedStamp, existing) > 0
              ) {
                targetWriters[writer] = observedStamp;
              }
            }
          }
        }
      }
    }

    const observedSetRemovals =
      Object.keys(observedBySet).length > 0
        ? Object.freeze(
            Object.fromEntries(
              Object.entries(observedBySet)
                .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
                .map(([setName, byId]) => [
                  setName,
                  Object.freeze(
                    Object.fromEntries(
                      Object.entries(byId).map(([idKey, byField]) => [
                        idKey,
                        Object.freeze(
                          Object.fromEntries(
                            Object.entries(byField).map(([field, byMember]) => [
                              field,
                              Object.freeze(
                                Object.fromEntries(
                                  Object.entries(byMember).map(
                                    ([memberKey, byWriter]) => [
                                      memberKey,
                                      Object.freeze(byWriter),
                                    ]
                                  )
                                )
                              ),
                            ])
                          )
                        ),
                      ])
                    )
                  ),
                ])
            )
          )
        : undefined;

    const unsigned: Omit<OplogEntry, 'contentHash'> = {
      ...(commitOptions?.author !== undefined
        ? { author: commitOptions.author }
        : {}),
      ...(effectiveCapability !== undefined
        ? { capabilityCid: effectiveCapability.cid }
        : {}),
      change: changeJson,
      ...(depHashes !== undefined ? { depHashes } : {}),
      deps,
      id,
      lamport: nextLamport,
      ...(observedSetRemovals !== undefined ? { observedSetRemovals } : {}),
      ...(normalizedOnBehalfOf !== undefined
        ? { onBehalfOf: normalizedOnBehalfOf }
        : {}),
      ...(commitOptions?.origin !== undefined
        ? { origin: commitOptions.origin }
        : {}),
      ...(normalizedProvenance !== undefined
        ? { provenance: normalizedProvenance }
        : {}),
      ...(normalizedReverts ? { reverts: normalizedReverts } : {}),
      ...(entrySchema !== undefined ? { schema: entrySchema } : {}),
      ...(signerDid !== undefined ? { signer: signerDid } : {}),
      ...(commitOptions?.timestamp !== undefined
        ? { timestamp: commitOptions.timestamp }
        : {}),
      ...(commitOptions?.txId !== undefined
        ? { txId: commitOptions.txId }
        : {}),
      ...(options.e2ee
        ? { writerDeviceId: options.e2ee.identity.deviceId }
        : {}),
    };
    const entry: OplogEntry = Object.freeze({
      ...unsigned,
      contentHash: computeOplogEntryHash(unsigned),
    });

    let nextCrdt = state.currentRecordCrdt;

    for (const recOp of extractRecordOpsFromChange(
      change,
      entry,
      mutableRecordSets,
      setFieldsByRecordSet
    )) {
      nextCrdt = applyRecordCrdtOp(nextCrdt, recOp);
    }
    const applied = applyChangeWithDeterministicSalvage(
      change,
      cloneJson(state.currentDocument)
    );
    const nextDoc = cloneJson(
      applyMaterializedRecords(applied.document, nextCrdt, mutableRecordSets)
    ) as EditorDocumentValue;

    validateDocument(nextDoc);

    const entryKey = formatOpId(id);

    state.localCounter = nextCounter;
    state.maxLamport = nextLamport;
    state.hasAuthoritativeBase = true;
    state.readyEntries.set(entryKey, entry);
    if (effectiveCapability) {
      state.knownCapabilities.set(effectiveCapability.cid, effectiveCapability);
    }
    if (commitOptions?.onBehalfOfCapability) {
      state.knownCapabilities.set(
        commitOptions.onBehalfOfCapability.cid,
        commitOptions.onBehalfOfCapability
      );
    }
    opsSinceCompact += 1;
    if (commitOptions?.deps !== undefined) {
      rebuildMaterializedState();
    } else {
      state.activeConflicts = Object.freeze([]);
      state.pendingConflictContext = null;
      state.currentDocument = nextDoc;
      state.currentRecordCrdt = nextCrdt;
      state.currentFrontiers = Object.freeze([id]);
      state.currentVv = versionVectorMerge(state.currentVv, {
        [peerId]: nextCounter,
      });
    }

    if (effectiveSigner !== undefined && signerDid !== undefined) {
      const boundSigner = effectiveSigner;
      const boundSignerDid = signerDid;
      const boundSchema = entrySchema ?? getSchemaFingerprint();
      const boundCapCid = effectiveCapability?.cid;

      pendingSignKeys.add(entryKey);
      signingQueue = signingQueue
        .then(async () => {
          const current = state.readyEntries.get(entryKey);

          if (!current || current.contentHash !== entry.contentHash) {
            pendingSignKeys.delete(entryKey);

            return;
          }
          const sig = await signOplogEntryHash(boundSigner, {
            capabilityCid: boundCapCid,
            contentHash: entry.contentHash,
            docId,
            schema: boundSchema,
            signerDid: boundSignerDid,
          });
          const latest = state.readyEntries.get(entryKey);

          if (latest && latest.contentHash === entry.contentHash) {
            state.readyEntries.set(
              entryKey,
              Object.freeze({ ...latest, signature: sig })
            );
          }
          pendingSignKeys.delete(entryKey);
        })
        .catch((error: unknown) => {
          pendingSignKeys.delete(entryKey);
          lastSigningError =
            error instanceof Error
              ? error
              : new Error('Failed to sign oplog entry.');
        });
    }

    return entry;
  };

  const commitSignedInternal = async (
    changeInput: DocumentChange | DocumentChangeJson,
    commitOptions?: OplogCommitOptions
  ): Promise<OplogEntry> => {
    assertAlive();
    await drainPendingSignatures();
    const effectiveSigner = commitOptions?.signer ?? defaultSigner;

    if (!effectiveSigner) {
      throw new LocalSyncError(
        'unauthorized',
        'commitSigned requires a signer on createLocalOplog or commit options.'
      );
    }

    const savedCounter = state.localCounter;
    const savedLamport = state.maxLamport;
    const savedHasAuth = state.hasAuthoritativeBase;
    const savedDoc = state.currentDocument;
    const savedCrdt = state.currentRecordCrdt;
    const savedFrontiers = state.currentFrontiers;
    const savedVv = state.currentVv;
    const savedOpsSinceCompact = opsSinceCompact;
    const savedConflicts = state.activeConflicts;
    const savedConflictCtx = state.pendingConflictContext;

    const staged = commitInternal(changeInput, {
      ...commitOptions,
      signer: effectiveSigner,
    });
    const stagedKey = formatOpId(staged.id);

    try {
      await drainPendingSignatures();
    } catch (error) {
      state.readyEntries.delete(stagedKey);
      state.localCounter = savedCounter;
      state.maxLamport = savedLamport;
      state.hasAuthoritativeBase = savedHasAuth;
      state.currentDocument = savedDoc;
      state.currentRecordCrdt = savedCrdt;
      state.currentFrontiers = savedFrontiers;
      state.currentVv = savedVv;
      opsSinceCompact = savedOpsSinceCompact;
      state.activeConflicts = savedConflicts;
      state.pendingConflictContext = savedConflictCtx;
      throw error;
    }

    return state.readyEntries.get(stagedKey) ?? staged;
  };

  const exportPayload = async (mode: OplogExportMode): Promise<Uint8Array> => {
    assertAlive();
    await drainPendingSignatures();
    const schema = getSchemaFingerprint();

    if (mode.mode === 'snapshot') {
      const ordered = topologicalOrder(state.readyEntries);
      const pendingList =
        state.pendingEntries.size > 0
          ? [...state.pendingEntries.values()].sort(compareCanonicalEntries)
          : [];
      const baseAttestation = await buildBaseAttestationIfSigned({
        baseDoc: state.baseDocument,
        schema,
        ...(state.shallowRootState
          ? { shallowBaseVv: state.shallowBaseVvState }
          : {}),
        ...(state.shallowRootState && state.shallowRecordCrdtState
          ? { shallowRecordCrdt: state.shallowRecordCrdtState }
          : {}),
        ...(state.shallowRootHashesState
          ? { shallowRootHashes: state.shallowRootHashesState }
          : {}),
      });
      const capabilities = collectReferencedCapabilities(
        [...ordered, ...pendingList],
        baseAttestation?.capabilityCid
      );

      return encodeOplogPayload({
        ...(baseAttestation ? { baseAttestation } : {}),
        baseDocument: cloneJson(state.baseDocument),
        ...(capabilities.length > 0 ? { capabilities } : {}),
        docId,
        entries: ordered,
        ...serializeForeignProvenance(),
        mode: state.shallowRootState ? 'shallow-snapshot' : 'snapshot',
        ...(pendingList.length > 0 ? { pending: pendingList } : {}),
        schema,
        ...(state.shallowRootState
          ? { shallowBaseVv: state.shallowBaseVvState }
          : {}),
        ...(state.shallowRootState
          ? { shallowLamportFloor: state.shallowLamportFloorState }
          : {}),
        ...(state.shallowRootState && state.shallowRecordCrdtState
          ? { shallowRecordCrdt: cloneJson(state.shallowRecordCrdtState) }
          : {}),
        ...(state.shallowRootState
          ? { shallowRoot: state.shallowRootState }
          : {}),
        ...(state.shallowRootState && state.shallowRootHashesState
          ? { shallowRootHashes: state.shallowRootHashesState }
          : {}),
      });
    }

    if (mode.mode === 'shallow-snapshot') {
      const targetFrontiers = normalizeFrontiers(
        mode.frontiers ?? state.currentFrontiers
      );
      const targetVv = computeFrontiersToVv(targetFrontiers);

      if (targetVv === null) {
        throw new LocalSyncError(
          'shallow-root-mismatch',
          'Requested shallow-snapshot frontiers are unknown or predate current shallowRoot.'
        );
      }

      const ancMap = collectAncestors(
        targetFrontiers.map(formatOpId),
        state.readyEntries
      );
      const materializedAtRoot = materializeSubset(ancMap);
      const postRootEntries = topologicalOrder(state.readyEntries).filter(
        (entry) => !ancMap.has(formatOpId(entry.id))
      );
      const retainedPool = new Map<string, OplogEntry>();

      for (const entry of postRootEntries) {
        retainedPool.set(formatOpId(entry.id), entry);
      }
      for (const entry of state.pendingEntries.values()) {
        if (!versionVectorContains(targetVv, entry.id)) {
          retainedPool.set(formatOpId(entry.id), entry);
        }
      }
      for (const entry of retainedPool.values()) {
        if (
          isEntryIncompatibleWithShallowRoot(
            entry,
            retainedPool,
            targetFrontiers,
            targetVv
          )
        ) {
          throw new LocalSyncError(
            'shallow-root-mismatch',
            'Cannot produce a shallow snapshot while post-root or pending entries depend on pruned pre-root history.'
          );
        }
      }

      let rootLamportFloor = state.shallowLamportFloorState;

      for (const ancEntry of ancMap.values()) {
        if (ancEntry.lamport > rootLamportFloor) {
          rootLamportFloor = ancEntry.lamport;
        }
      }

      const computedShallowRootHashes = resolveDepHashes(targetFrontiers);
      const pendingList =
        state.pendingEntries.size > 0
          ? [...state.pendingEntries.values()].sort(compareCanonicalEntries)
          : [];
      const baseAttestation = await buildBaseAttestationIfSigned({
        baseDoc: materializedAtRoot.document,
        schema,
        shallowBaseVv: targetVv,
        ...(mutableRecordSets.size > 0
          ? { shallowRecordCrdt: materializedAtRoot.recordCrdt }
          : {}),
        ...(computedShallowRootHashes
          ? { shallowRootHashes: computedShallowRootHashes }
          : {}),
      });
      const capabilities = collectReferencedCapabilities(
        [...postRootEntries, ...pendingList],
        baseAttestation?.capabilityCid
      );

      return encodeOplogPayload({
        ...(baseAttestation ? { baseAttestation } : {}),
        baseDocument: cloneJson(materializedAtRoot.document),
        ...(capabilities.length > 0 ? { capabilities } : {}),
        docId,
        entries: postRootEntries,
        mode: 'shallow-snapshot',
        ...(pendingList.length > 0 ? { pending: pendingList } : {}),
        schema,
        shallowBaseVv: targetVv,
        shallowLamportFloor: rootLamportFloor,
        ...(mutableRecordSets.size > 0
          ? { shallowRecordCrdt: cloneJson(materializedAtRoot.recordCrdt) }
          : {}),
        shallowRoot: targetFrontiers,
        ...(computedShallowRootHashes
          ? { shallowRootHashes: computedShallowRootHashes }
          : {}),
      });
    }

    if (mode.mode === 'update') {
      const fromVv = mode.from ? normalizeVersionVector(mode.from) : null;

      if (state.shallowRootState !== null && fromVv !== null) {
        for (const key of Object.keys(state.shallowBaseVvState)) {
          const peer = parsePeerId(key);

          if (!peer) continue;
          const needed = versionVectorGet(state.shallowBaseVvState, peer);
          const remoteHas = versionVectorGet(fromVv, peer);

          if (remoteHas < needed) {
            throw new LocalSyncError(
              'shallow-root-mismatch',
              `Peer version vector for "${peer}" (${remoteHas}) predates shallowRoot (${needed}).`
            );
          }
        }
      }

      const ordered = topologicalOrder(state.readyEntries).filter((entry) => {
        if (fromVv !== null && versionVectorContains(fromVv, entry.id)) {
          return false;
        }
        if (
          mode.flushedOnly === true &&
          !state.flushedEntryKeys.has(formatOpId(entry.id))
        ) {
          return false;
        }

        return true;
      });
      const capabilities = collectReferencedCapabilities(ordered);

      return encodeOplogPayload({
        ...(state.shallowRootState === null
          ? { baseHash: computeBaseDocumentHash(state.baseDocument) }
          : {}),
        ...(capabilities.length > 0 ? { capabilities } : {}),
        docId,
        entries: ordered,
        mode: 'update',
        schema,
      });
    }

    const selected: OplogEntry[] = [];
    const seen = new Set<string>();

    for (const span of mode.spans) {
      if (
        !Number.isSafeInteger(span.counter) ||
        span.counter < 1 ||
        !Number.isSafeInteger(span.len) ||
        span.len < 0
      ) {
        throw new LocalSyncError(
          'invalid-payload',
          `Invalid OpSpan for peer "${span.peer}".`
        );
      }
      for (let offset = 0; offset < span.len; offset += 1) {
        const id: OpId = { counter: span.counter + offset, peer: span.peer };
        const key = formatOpId(id);

        if (seen.has(key)) continue;
        const entry = state.readyEntries.get(key);

        if (entry) {
          seen.add(key);
          selected.push(entry);
        } else if (
          state.shallowRootState !== null &&
          versionVectorContains(state.shallowBaseVvState, id)
        ) {
          throw new LocalSyncError(
            'shallow-root-mismatch',
            `Requested span includes pruned entry ${key} before shallowRoot.`
          );
        }
      }
    }

    selected.sort(compareCanonicalEntries);
    const capabilities = collectReferencedCapabilities(selected);

    return encodeOplogPayload({
      ...(state.shallowRootState === null
        ? { baseHash: computeBaseDocumentHash(state.baseDocument) }
        : {}),
      ...(capabilities.length > 0 ? { capabilities } : {}),
      docId,
      entries: selected,
      mode: 'updates-in-range',
      schema,
    });
  };

  const { ingestDecodedPayloads } = createOplogIngestController({
    authorityOwner,
    capabilityResource,
    collectAncestors,
    commitInternal,
    compiledSchema,
    configuredCapabilityTrustRoots,
    configuredRevocations,
    configuredTrustedSigners,
    defaultSignaturePolicy,
    docId,
    drainPending,
    drainPendingSignatures,
    getSchemaFingerprint,
    gridSpec,
    isDepSatisfied,
    isEntryIncompatibleWithShallowRoot,
    isEntryRevokedUnder,
    isSetValued,
    materializeSubset,
    peerId,
    rebuildMaterializedState,
    recordForeignWrapperPairsFromDoc,
    resolveOfflineLens,
    schemaLenses,
    sensitivityLattice,
    setActiveMaterializeCapLenses: (lenses) => {
      activeMaterializeCapLenses = lenses;
    },
    state,
    translateForeignDoc,
    translateForeignRecordCrdt,
    validateDocument,
  });

  const storagePrefix = (epochSegment: string): StorageKey => [
    namespace,
    docId,
    epochSegment,
  ];

  const writeChunkToStorage = async (
    kind: 'inc' | 'shallow' | 'snap',
    plaintext: Uint8Array,
    writeOptions?: Readonly<{ retentionBucket?: string }>
  ): Promise<StorageKey> => {
    if (!storage) {
      throw new LocalSyncError(
        'storage-error',
        'No StorageAdapter configured on LocalOplog.'
      );
    }

    if (options.e2ee) {
      const ctx = await ensureE2eeReady();

      if (!ctx) {
        throw new LocalSyncError('unauthorized', 'E2EE context unavailable.');
      }

      const dek = useShreddableDek
        ? await ensureActiveRetentionDek(
            ctx,
            writeOptions?.retentionBucket ?? configuredRetentionBucket
          )
        : undefined;
      const envelope = await encryptEnvelope({
        ...(dek ? { dek } : {}),
        docId,
        epochKey: ctx.epochKey,
        epochRecord: ctx.epochRecord,
        identity: options.e2ee.identity,
        kind,
        plaintext,
        spaceId: options.e2ee.spaceId,
      });
      const envId = await envelopeIdOf(envelope);
      const key: StorageKey = Object.freeze([
        ...storagePrefix(ctx.epochRecord.epochId),
        kind,
        envId,
      ]);

      await storage.save(key, encodeJsonBytes(envelope));

      return key;
    }

    const hash = await sha256HexBytes(plaintext);
    const key: StorageKey = Object.freeze([
      ...storagePrefix(PLAINTEXT_EPOCH_SEGMENT),
      kind,
      hash,
    ]);

    await storage.save(key, plaintext);

    return key;
  };

  const decodeStorageChunk = async (
    chunk: StorageChunk,
    verifiedGraph: VerifiedKeyEpochGraph | null
  ): Promise<
    | Readonly<{ ok: true; payload: OplogWirePayload }>
    | Readonly<{
        corrupt?: true;
        ok: false;
        reason?: string;
        unreadable?: UnreadableEnvelope;
      }>
  > => {
    if (options.e2ee) {
      const parsed = decodeJsonBytes(chunk.data);

      if (!isEncryptedEnvelopeShape(parsed)) {
        return {
          corrupt: true,
          ok: false,
          reason: `Corrupt encrypted oplog chunk "${chunk.key.join('/')}".`,
        };
      }

      const envelope = parsed;
      const envId = chunk.key.at(-1) ?? (await envelopeIdOf(envelope));
      const decrypted = await decryptEnvelope({
        allowRevokedWithCutoff: true,
        envelope,
        expectedDocId: docId,
        expectedSpaceId: options.e2ee.spaceId,
        identity: options.e2ee.identity,
        resolveDek: resolveEnvelopeDek,
        ...(verifiedGraph ? { verifiedGraph } : { epochs: e2eeEpochs }),
      });

      if (!decrypted.ok) {
        return {
          ok: false,
          unreadable: Object.freeze({
            docId,
            envelopeId: envId,
            epochId: isValidKeyEpochId(envelope.epochId)
              ? envelope.epochId
              : options.e2ee.trustedGenesisEpochId,
            reason: decrypted.reason,
            writerDeviceId:
              typeof envelope.writerDeviceId === 'string'
                ? envelope.writerDeviceId
                : '',
          }),
        };
      }

      const decoded = await decodeOplogPayload(decrypted.plaintext);

      if (!decoded.ok) {
        return {
          corrupt: true,
          ok: false,
          reason: `Corrupt decrypted oplog payload in chunk "${chunk.key.join('/')}": ${decoded.message}`,
        };
      }

      // Enforce per-peer revokedCutoff across entries, pending, and reject snapshots.
      const { revokedCutoff } = decrypted;

      if (
        revokedCutoff &&
        !isPayloadAllowedByRevokedCutoff(decoded.payload, revokedCutoff)
      ) {
        return {
          ok: false,
          unreadable: Object.freeze({
            docId,
            envelopeId: envId,
            epochId: envelope.epochId,
            reason: 'stale-epoch',
            writerDeviceId: envelope.writerDeviceId,
          }),
        };
      }

      return { ok: true, payload: decoded.payload };
    }

    const decoded = await decodeOplogPayload(chunk.data);

    return decoded.ok
      ? { ok: true, payload: decoded.payload }
      : {
          corrupt: true,
          ok: false,
          reason: `Corrupt oplog chunk "${chunk.key.join('/')}": ${decoded.message}`,
        };
  };

  /**
   * Consistent lock-free read protocol:
   * Lists `'inc'` chunks BEFORE `'snap'`/`'shallow'` chunks so a concurrent compactor
   * (which writes `'snap'` strictly BEFORE deleting covered `'inc'` keys) can never
   * hide an entry from a concurrent reader.
   */
  const scanDocChunksConsistent = async (): Promise<
    readonly StorageChunk[]
  > => {
    if (!storage) return Object.freeze([]);

    const allFirst = await storage.loadRange([namespace, docId]);
    const incChunks: StorageChunk[] = [];
    const seenKeys = new Set<string>();

    for (const chunk of allFirst) {
      const epochSeg = chunk.key[2];

      if (
        epochSeg !== PLAINTEXT_EPOCH_SEGMENT &&
        !isValidKeyEpochId(epochSeg)
      ) {
        continue;
      }
      const kind = chunk.key[3];

      if (kind === 'inc') {
        incChunks.push(chunk);
        seenKeys.add(chunk.key.join('\u0000'));
      }
    }

    // Second pass captures any snapshot written concurrently before inc deletion
    const allSecond = await storage.loadRange([namespace, docId]);
    const snapChunks: StorageChunk[] = [];

    for (const chunk of allSecond) {
      const epochSeg = chunk.key[2];

      if (
        epochSeg !== PLAINTEXT_EPOCH_SEGMENT &&
        !isValidKeyEpochId(epochSeg)
      ) {
        continue;
      }
      const kind = chunk.key[3];

      if (kind === 'snap' || kind === 'shallow') {
        snapChunks.push(chunk);
      } else if (kind === 'inc') {
        const k = chunk.key.join('\u0000');

        if (!seenKeys.has(k)) {
          incChunks.push(chunk);
          seenKeys.add(k);
        }
      }
    }

    return Object.freeze([...snapChunks, ...incChunks]);
  };

  const {
    blame: historyBlame,
    checkout: historyCheckout,
    diff: historyDiff,
    entries: historyEntries,
    filterConditionalRecordInverseSteps,
    revert: historyRevert,
  } = createOplogHistoryController({
    assertAlive,
    collectAncestors,
    commitInternal,
    computeFrontiersToVv,
    gridSpec,
    isSetValued,
    materializeSubset,
    mutableRecordSets,
    state,
    topologicalOrder,
    validateDocument,
  });

  const oplog: LocalOplog = Object.freeze({
    applyErasureCertificate: (certificate, applyOptions) =>
      serializeCompliance(async () => {
        assertAlive();
        await drainPendingSignatures();
        await refreshComplianceFromStorage();

        const effectiveErasureTrustRoots =
          applyOptions?.erasureTrustRoots !== undefined
            ? [...applyOptions.erasureTrustRoots]
            : configuredErasureTrustRoots;
        const verified = await verifyErasureCertificate(certificate, {
          ...(effectiveErasureTrustRoots !== undefined
            ? { trustRoots: effectiveErasureTrustRoots }
            : {}),
        });

        if (!verified.ok) {
          return Object.freeze({
            reason: verified.reason,
            status: 'invalid' as const,
          });
        }

        if (
          (certificate.target.docId === undefined &&
            certificate.target.room === undefined) ||
          (certificate.target.docId !== undefined &&
            certificate.target.docId !== docId) ||
          (certificate.target.room !== undefined &&
            certificate.target.room !== docId)
        ) {
          return Object.freeze({
            reason: `ErasureCertificate "${certificate.certificateId}" does not target document "${docId}".`,
            status: 'invalid' as const,
          });
        }

        const collectMatchingDekChunks = async () => {
          if (!options.e2ee || !storage) {
            return [] as Array<
              Readonly<{ key: StorageKey; slot: ShreddableDekSlot }>
            >;
          }
          const targetDeks = new Set(certificate.shreddedDekIds);
          const targetEpochs = new Set(certificate.shreddedEpochIds);
          const targetBuckets = new Set(certificate.target.retentionBuckets);
          const dekChunks = await storage.loadRange([
            namespace,
            docId,
            'compliance',
            'deks',
          ]);
          const matched: Array<
            Readonly<{ key: StorageKey; slot: ShreddableDekSlot }>
          > = [];

          for (const chunk of dekChunks) {
            const parsed = decodeJsonBytes(chunk.data);

            if (!isShreddableDekSlot(parsed)) continue;
            const matchesDek = targetDeks.has(parsed.dekId);
            const matchesBucket = targetBuckets.has(parsed.retentionBucket);
            const matchesEpoch =
              targetEpochs.has(parsed.epochId) &&
              (targetBuckets.size === 0 || matchesBucket);

            if (
              matchesDek ||
              matchesEpoch ||
              (targetEpochs.size === 0 && matchesBucket)
            ) {
              matched.push({ key: chunk.key, slot: parsed });
            }
          }

          return matched;
        };

        const performErasureCleanup = async (
          matchedDeks: ReadonlyArray<
            Readonly<{ key: StorageKey; slot: ShreddableDekSlot }>
          >
        ): Promise<void> => {
          if (options.e2ee && storage) {
            for (const item of matchedDeks) {
              await storage.remove(item.key);
            }
          } else if (
            !options.e2ee &&
            (applyOptions?.allowPlaintextPurge ?? true) &&
            (certificate.target.scope === undefined ||
              certificate.target.scope === 'document' ||
              certificate.target.scope === 'room')
          ) {
            if (storage) {
              const allChunks = await storage.loadRange([namespace, docId]);

              for (const chunk of allChunks) {
                if (chunk.key[2] !== PLAINTEXT_EPOCH_SEGMENT) continue;
                await storage.remove(chunk.key);
              }
            }
            const emptyDoc = cloneJson(createEditor().read.value());

            state.baseDocument = emptyDoc;
            state.currentDocument = cloneJson(emptyDoc);
            state.readyEntries.clear();
            state.pendingEntries.clear();
            state.revokedMaskedOpKeys.clear();
            state.flushedEntryKeys.clear();
            state.flushedPendingKeys.clear();
            state.shallowRootState = null;
            state.shallowRootHashesState = null;
            state.shallowBaseVvState = Object.freeze({});
            state.shallowLamportFloorState = 0;
            state.shallowRecordCrdtState = null;
            flushedBaseDocument = false;
            state.activeConflicts = Object.freeze([]);
            state.pendingConflictContext = null;
            rebuildMaterializedState();
          }
        };

        const matchedDeks = await collectMatchingDekChunks();
        const alreadyRecorded = complianceLedgerEntries.some(
          (entry) =>
            entry.kind === 'erasure-certificate' &&
            entry.certificateId === certificate.certificateId
        );

        if (alreadyRecorded) {
          // Idempotently finish any chunk/DEK deletion interrupted after cert save.
          await performErasureCleanup(matchedDeks);

          return Object.freeze({ status: 'already-applied' as const });
        }

        const callerNow = applyOptions?.now ?? Date.now();
        const targetEpochIds = [
          ...new Set([
            ...certificate.shreddedEpochIds,
            ...(certificate.target.epochIds ?? []),
            ...matchedDeks.map((item) => item.slot.epochId),
          ]),
        ];
        const holdCheck = evaluateDocHolds(callerNow, targetEpochIds);

        if (holdCheck.held) {
          const blockingHoldIds = Object.freeze([...holdCheck.blockingHoldIds]);
          const conflict: SpoliationConflict = Object.freeze({
            certificateId: certificate.certificateId,
            holdId: blockingHoldIds[0] ?? 'unknown',
            kind: 'wall-clock-spoliation' as const,
            reason: `Inbound erasure certificate "${certificate.certificateId}" blocked by active WORM legal hold(s) [${blockingHoldIds.join(', ')}].`,
          });

          return Object.freeze({
            blockingHoldIds,
            conflict,
            status: 'spoliation-conflict' as const,
          });
        }

        // Persist the WORM certificate before deleting chunks/DEKs so a crash
        // or storage failure never destroys data without an anti-resurrection record.
        await appendComplianceEntry(certificate);
        await performErasureCleanup(matchedDeks);

        return Object.freeze({ status: 'applied' as const });
      }),
    applyHoldRecord: (record, applyOptions) =>
      serializeCompliance(async () => {
        assertAlive();
        await refreshComplianceFromStorage();
        const now = Math.max(
          complianceHighWaterAt,
          applyOptions?.now ?? Date.now()
        );
        const holds = materializeHoldStates(complianceLedgerEntries);
        const effectiveHoldTrustRoots =
          applyOptions?.trustRoots ?? configuredHoldTrustRoots;
        const checked = await validateHoldTransition(
          holds.get(record.holdId),
          record,
          {
            sensitivityLattice,
            ...(effectiveHoldTrustRoots
              ? { trustRoots: effectiveHoldTrustRoots }
              : {}),
          }
        );

        if (!checked.ok) {
          throw new LocalSyncError('worm-violation', checked.reason);
        }
        await appendComplianceEntry(record);
        if (now > complianceHighWaterAt) {
          complianceHighWaterAt = now;
        }

        return buildComplianceLedger(
          docId,
          complianceLedgerEntries,
          defaultSigner
        );
      }),
    applyRevocations: async (revocations, applyOptions) => {
      assertAlive();
      await drainPendingSignatures();

      if (applyOptions?.capabilities) {
        for (const cap of applyOptions.capabilities) {
          state.knownCapabilities.set(cap.cid, cap);
        }
      }

      const existingKeys = new Set(
        configuredRevocations.map(
          (r) => `${r.cid}:${r.issuer}:${r.revokedAt}:${r.signature}`
        )
      );
      let addedCount = 0;

      for (const rev of revocations) {
        const key = `${rev.cid}:${rev.issuer}:${rev.revokedAt}:${rev.signature}`;

        if (existingKeys.has(key)) continue;
        existingKeys.add(key);
        configuredRevocations.push(rev);
        addedCount += 1;
      }

      let maskChanged = false;

      if (configuredRevocations.length > 0) {
        for (const [entryKey, entry] of state.readyEntries) {
          if (state.revokedMaskedOpKeys.has(entryKey)) continue;
          if (
            await isEntryRevokedUnder(
              entry,
              configuredRevocations,
              state.knownCapabilities
            )
          ) {
            state.revokedMaskedOpKeys.add(entryKey);
            maskChanged = true;
          }
        }
      }

      if (maskChanged) {
        rebuildMaterializedState();
      }

      const maskedList = [...state.revokedMaskedOpKeys]
        .map((k) => state.readyEntries.get(k)?.id)
        .filter((id): id is OpId => id !== undefined);

      return Object.freeze({
        addedCount,
        document: cloneJson(state.currentDocument),
        frontiers: state.currentFrontiers,
        maskedOpIds: Object.freeze(maskedList),
      });
    },
    blame: historyBlame,
    checkout: historyCheckout,
    commit: (change, commitOptions) => commitInternal(change, commitOptions),
    commitSigned: commitSignedInternal,
    diff: historyDiff,
    entries: historyEntries,
    revert: historyRevert,
    compact: (compactOptions = {}) =>
      serializeCompliance(async () => {
        const sink = getAttachedTelemetrySink(oplog);
        const startMs = sink ? sink.now() : 0;
        let statusByte: 0 | 1 = 0;

        try {
          assertAlive();
          await drainPendingSignatures();
          await refreshComplianceFromStorage();
          const holdCheck = evaluateDocHolds();

          if (holdCheck.held) {
            throw new LocalSyncError(
              'legal-hold-active',
              `Cannot compact doc "${docId}" while active WORM legal hold(s) [${holdCheck.blockingHoldIds.join(', ')}] are in effect.`
            );
          }
          if (!storage) {
            throw new LocalSyncError(
              'storage-error',
              'Cannot compact LocalOplog without a StorageAdapter.'
            );
          }

          const shallow = compactOptions.shallow === true;

          let verifiedGraph: VerifiedKeyEpochGraph | null = null;

          if (options.e2ee) {
            const ready = await ensureE2eeReady();

            if (!ready) {
              throw new LocalSyncError(
                'invalid-epoch-chain',
                'Active E2EE key epoch is unavailable for compaction.'
              );
            }
            ({ verifiedGraph } = ready);
          }

          // 1. Scan ALL epoch prefixes for this doc so superseded old-epoch chunks are also reclaimed,
          //    while recording full entries, pending, and shallowBaseVv for exact coverage proofs.
          const existingChunks = await storage.loadRange([namespace, docId]);
          const touchedEpochIds = new Set<string>();

          for (const chunk of existingChunks) {
            const epochSeg = chunk.key[2];

            if (isValidKeyEpochId(epochSeg)) {
              touchedEpochIds.add(epochSeg);
            }
          }
          if (touchedEpochIds.size > 0) {
            const epochHoldCheck = evaluateDocHolds(undefined, [
              ...touchedEpochIds,
            ]);

            if (epochHoldCheck.held) {
              throw new LocalSyncError(
                'legal-hold-active',
                `Cannot compact doc "${docId}" while active WORM legal hold(s) [${epochHoldCheck.blockingHoldIds.join(', ')}] are in effect.`
              );
            }
          }
          const loadedEntriesByKey: Array<
            Readonly<{
              entries: readonly OplogEntry[];
              key: StorageKey;
              kind: string;
              pending: readonly OplogEntry[];
              shallowBaseVv: VersionVector | undefined;
            }>
          > = [];

          for (const chunk of existingChunks) {
            const epochSeg = chunk.key[2];

            if (
              epochSeg !== PLAINTEXT_EPOCH_SEGMENT &&
              !isValidKeyEpochId(epochSeg)
            ) {
              continue;
            }
            const kind = chunk.key[3];

            if (kind !== 'inc' && kind !== 'snap' && kind !== 'shallow') {
              continue;
            }
            const decoded = await decodeStorageChunk(chunk, verifiedGraph);

            if (!decoded.ok) continue;
            loadedEntriesByKey.push({
              entries: decoded.payload.entries,
              key: chunk.key,
              kind,
              pending: decoded.payload.pending ?? Object.freeze([]),
              shallowBaseVv: decoded.payload.shallowBaseVv,
            });
          }

          // 2. Capture exact coverage BEFORE any await so concurrent imports during write
          //    can never inflate coverage and delete an uncovered chunk.
          const targetFrontiers = compactOptions.frontiers
            ? normalizeFrontiers(compactOptions.frontiers)
            : state.currentFrontiers;
          const coveredVvBeforeWrite = versionVectorMerge(
            state.shallowBaseVvState,
            state.currentVv
          );
          const coveredPendingKeysBeforeWrite = new Set(
            state.pendingEntries.keys()
          );
          const snapshotBytes = shallow
            ? await exportPayload({
                frontiers: targetFrontiers,
                mode: 'shallow-snapshot',
              })
            : await exportPayload({ mode: 'snapshot' });
          const snapshotKey = await writeChunkToStorage(
            shallow ? 'shallow' : 'snap',
            snapshotBytes
          );

          flushedBaseDocument = true;

          if (shallow) {
            const targetVv = computeFrontiersToVv(targetFrontiers);

            if (targetVv) {
              const ancMap = collectAncestors(
                targetFrontiers.map(formatOpId),
                state.readyEntries
              );
              const materializedAtRoot = materializeSubset(ancMap);
              let nextFloor = state.shallowLamportFloorState;

              for (const ancEntry of ancMap.values()) {
                if (ancEntry.lamport > nextFloor) {
                  nextFloor = ancEntry.lamport;
                }
              }

              const nextShallowRootHashes = resolveDepHashes(targetFrontiers);

              state.baseDocument = cloneJson(materializedAtRoot.document);
              for (const ancKey of ancMap.keys()) {
                state.readyEntries.delete(ancKey);
              }
              state.shallowRootState = targetFrontiers;
              state.shallowRootHashesState = nextShallowRootHashes ?? null;
              state.shallowBaseVvState = versionVectorMerge(
                state.shallowBaseVvState,
                targetVv
              );
              state.shallowLamportFloorState = nextFloor;
              state.shallowRecordCrdtState =
                mutableRecordSets.size > 0
                  ? cloneJson(materializedAtRoot.recordCrdt)
                  : null;
              if (nextFloor > state.maxLamport) state.maxLamport = nextFloor;
              rebuildMaterializedState();
            }
          }

          // 3. Proof-of-coverage deletion: remove ONLY chunks whose entries, pending ops, AND
          //    shallowBaseVv are all non-vacuously proven covered by the newly written snapshot.
          const snapshotKeyStr = snapshotKey.join('\u0000');
          const removedKeys: StorageKey[] = [];

          for (const loaded of loadedEntriesByKey) {
            if (loaded.key.join('\u0000') === snapshotKeyStr) continue;
            const hasAnyContent =
              loaded.entries.length > 0 ||
              loaded.pending.length > 0 ||
              (loaded.shallowBaseVv !== undefined &&
                Object.keys(loaded.shallowBaseVv).length > 0);

            if (!hasAnyContent) continue;

            const entriesCovered = loaded.entries.every((e) =>
              versionVectorContains(coveredVvBeforeWrite, e.id)
            );
            const pendingCovered = loaded.pending.every(
              (p) =>
                versionVectorContains(coveredVvBeforeWrite, p.id) ||
                coveredPendingKeysBeforeWrite.has(formatOpId(p.id))
            );
            const loadedShallowVv = loaded.shallowBaseVv;
            const shallowCovered =
              loadedShallowVv === undefined ||
              Object.keys(loadedShallowVv).every((rawPeer) => {
                const peer = parsePeerId(rawPeer);

                if (!peer) return true;

                return (
                  versionVectorGet(coveredVvBeforeWrite, peer) >=
                  versionVectorGet(loadedShallowVv, peer)
                );
              });

            if (entriesCovered && pendingCovered && shallowCovered) {
              await storage.remove(loaded.key);
              removedKeys.push(loaded.key);
            }
          }

          opsSinceCompact = 0;

          return Object.freeze({
            frontiers: targetFrontiers,
            removedKeys: Object.freeze(removedKeys),
            shallow,
            snapshotKey,
          });
        } catch (error) {
          statusByte = 1;
          throw error;
        } finally {
          if (sink) {
            sink.recordSpanFast(
              TelemetryOp.SyncOplogCompact,
              startMs,
              sink.now(),
              statusByte,
              1,
              0,
              0
            );
          }
        }
      }),
    conflicts: () => state.activeConflicts,
    cryptoShred: (shredOptions) =>
      serializeCompliance(async () => {
        assertAlive();
        await drainPendingSignatures();
        await refreshComplianceFromStorage();

        const callerNow = shredOptions.now ?? Date.now();
        const holdCheck = evaluateDocHolds(callerNow, shredOptions.epochIds);
        const now = holdCheck.effectiveNow;

        if (holdCheck.held) {
          throw new LocalSyncError(
            'legal-hold-active',
            `Cannot erase doc "${docId}" while active WORM legal hold(s) [${holdCheck.blockingHoldIds.join(', ')}] are in effect.`
          );
        }

        const scope = shredOptions.scope ?? 'document';
        const ledgerBefore = await buildComplianceLedger(
          docId,
          complianceLedgerEntries
        );

        const buildShreddedHeaders = (
          entries: readonly OplogEntry[]
        ): readonly ShreddedEntryHeader[] =>
          Object.freeze(
            entries.map((e) =>
              Object.freeze({
                ...(e.capabilityCid !== undefined
                  ? { capabilityCid: e.capabilityCid }
                  : {}),
                contentHash: e.contentHash,
                ...(e.depHashes ? { depHashes: e.depHashes } : {}),
                deps: Object.freeze(e.deps.map(formatOpId)),
                id: formatOpId(e.id),
                ...(e.signature !== undefined
                  ? { signature: e.signature }
                  : {}),
                ...(e.signer !== undefined ? { signer: e.signer } : {}),
              })
            )
          );

        const purgeWarmState = (): void => {
          const emptyDoc = cloneJson(createEditor().read.value());

          state.baseDocument = emptyDoc;
          state.currentDocument = cloneJson(emptyDoc);
          state.readyEntries.clear();
          state.pendingEntries.clear();
          state.flushedEntryKeys.clear();
          state.flushedPendingKeys.clear();
          state.shallowRootState = null;
          state.shallowRootHashesState = null;
          state.shallowBaseVvState = Object.freeze({});
          state.shallowLamportFloorState = 0;
          state.shallowRecordCrdtState = null;
          flushedBaseDocument = false;
          state.activeConflicts = Object.freeze([]);
          state.pendingConflictContext = null;
          rebuildMaterializedState();
        };

        if (!options.e2ee) {
          if (shredOptions.allowPlaintextPurge !== true) {
            throw new LocalSyncError(
              'crypto-shred-requires-dek',
              `Doc "${docId}" is stored in plaintext without shreddable DEKs; pass allowPlaintextPurge: true for storage-purge.`
            );
          }
          const allEntries = topologicalOrder(state.readyEntries);
          const shreddedHeaders = buildShreddedHeaders(allEntries);
          const erasedEnvelopeIds: string[] = [];
          const keysToRemove: StorageKey[] = [];

          if (storage) {
            const allChunks = await storage.loadRange([namespace, docId]);

            for (const chunk of allChunks) {
              if (chunk.key[2] !== PLAINTEXT_EPOCH_SEGMENT) continue;
              const id = chunk.key.at(-1);

              if (id) erasedEnvelopeIds.push(id);
              keysToRemove.push(chunk.key);
            }
          }
          const digest = await computeDestroyedKeyDigest({
            docId,
            erasedEnvelopeIds,
            method: 'storage-purge',
          });

          const cert = await issueErasureCertificate({
            basis: shredOptions.basis ?? 'gdpr-art-17',
            coveredEnvelopeIds: erasedEnvelopeIds,
            destroyedKeyDigests: [digest],
            erasedAt: now,
            ledgerHeadHash: ledgerBefore.headHash,
            method: 'storage-purge',
            ...(shredOptions.reason !== undefined
              ? { reason: shredOptions.reason }
              : {}),
            replicaScope: 'local-replica',
            shreddedEntryHeaders: shreddedHeaders,
            signer: shredOptions.signer,
            target: { docId, scope: 'document' },
          });

          await appendComplianceEntry(cert);

          if (storage) {
            for (const key of keysToRemove) {
              await storage.remove(key);
            }
          }
          purgeWarmState();

          return cert;
        }

        if (!storage) {
          throw new LocalSyncError(
            'storage-error',
            'Cannot cryptoShred an E2EE LocalOplog without a StorageAdapter.'
          );
        }

        const targetEpochFilter = shredOptions.epochIds
          ? new Set(shredOptions.epochIds)
          : null;
        const targetBucketFilter = shredOptions.bucketIds
          ? new Set(shredOptions.bucketIds)
          : null;

        // Scan existing encrypted chunks and DEK slots before destroying keys.
        const allDocChunks = await storage.loadRange([namespace, docId]);
        const encryptedEnvelopes: Array<
          Readonly<{
            envelope: EncryptedEnvelope;
            envelopeId: string;
            key: StorageKey;
          }>
        > = [];

        for (const chunk of allDocChunks) {
          const epochSeg = chunk.key[2];

          if (!isValidKeyEpochId(epochSeg)) continue;
          const kind = chunk.key[3];

          if (kind !== 'inc' && kind !== 'snap' && kind !== 'shallow') continue;
          const parsed = decodeJsonBytes(chunk.data);

          if (isEncryptedEnvelopeShape(parsed)) {
            encryptedEnvelopes.push({
              envelope: parsed,
              envelopeId: chunk.key.at(-1) ?? (await envelopeIdOf(parsed)),
              key: chunk.key,
            });
          }
        }

        const dekChunks = await storage.loadRange([
          namespace,
          docId,
          'compliance',
          'deks',
        ]);
        const dekSlots: Array<
          Readonly<{
            key: StorageKey;
            rawBytes: Uint8Array;
            slot: ShreddableDekSlot;
          }>
        > = [];

        for (const chunk of dekChunks) {
          const parsed = decodeJsonBytes(chunk.data);

          if (isShreddableDekSlot(parsed)) {
            dekSlots.push({
              key: chunk.key,
              rawBytes: chunk.data,
              slot: parsed,
            });
          }
        }

        const hasV1Envelopes = encryptedEnvelopes.some(
          (item) => item.envelope.version === 1
        );

        if (dekSlots.length === 0) {
          if (hasV1Envelopes) {
            throw new LocalSyncError(
              'crypto-shred-requires-dek',
              `Doc "${docId}" contains version 1 epoch-key envelopes without shreddable DEKs; enable e2ee.useShreddableDek to support cryptographic erasure.`
            );
          }
          throw new LocalSyncError(
            'crypto-shred-requires-dek',
            `Doc "${docId}" has no shreddable DEK slots to destroy.`
          );
        }

        const candidateEpochIds = new Set<string>(shredOptions.epochIds);

        for (const { slot } of dekSlots) {
          if (targetEpochFilter && !targetEpochFilter.has(slot.epochId)) {
            continue;
          }
          if (
            targetBucketFilter &&
            !targetBucketFilter.has(slot.retentionBucket)
          ) {
            continue;
          }
          candidateEpochIds.add(slot.epochId);
        }
        if (candidateEpochIds.size > 0) {
          const epochHoldCheck = evaluateDocHolds(callerNow, [
            ...candidateEpochIds,
          ]);

          if (epochHoldCheck.held) {
            throw new LocalSyncError(
              'legal-hold-active',
              `Cannot erase doc "${docId}" while active WORM legal hold(s) [${epochHoldCheck.blockingHoldIds.join(', ')}] are in effect.`
            );
          }
        }

        let survivorDekId: string | null = null;
        let erasedEntries: readonly OplogEntry[] = topologicalOrder(
          state.readyEntries
        );

        if (scope === 'before-frontier') {
          const targetFrontiers = shredOptions.shallowFrontier
            ? normalizeFrontiers(shredOptions.shallowFrontier)
            : state.currentFrontiers;
          const targetVv = computeFrontiersToVv(targetFrontiers);

          if (!targetVv) {
            throw new LocalSyncError(
              'invalid-payload',
              'shallowFrontier is not present in this oplog.'
            );
          }
          const ancMap = collectAncestors(
            targetFrontiers.map(formatOpId),
            state.readyEntries
          );

          erasedEntries = topologicalOrder(ancMap);
          const postCutoverBucket = `${configuredRetentionBucket}-cutover-${now}`;
          const shallowBytes = await exportPayload({
            frontiers: targetFrontiers,
            mode: 'shallow-snapshot',
          });

          await writeChunkToStorage('shallow', shallowBytes, {
            retentionBucket: postCutoverBucket,
          });
          const activeCtx = await ensureE2eeReady();
          const postDek = activeCtx
            ? activeDekByEpochBucket.get(
                `${activeCtx.epochRecord.epochId}\u0000${postCutoverBucket}`
              )
            : undefined;

          survivorDekId = postDek?.dekId ?? null;
        }

        const matchingSlots = dekSlots.filter(({ slot }) => {
          if (survivorDekId && slot.dekId === survivorDekId) return false;
          if (targetEpochFilter && !targetEpochFilter.has(slot.epochId)) {
            return false;
          }
          if (
            targetBucketFilter &&
            !targetBucketFilter.has(slot.retentionBucket)
          ) {
            return false;
          }

          return true;
        });

        if (matchingSlots.length === 0) {
          throw new LocalSyncError(
            'crypto-shred-requires-dek',
            `No matching shreddable DEK slots found for doc "${docId}".`
          );
        }

        const targetDekIdSet = new Set(matchingSlots.map((s) => s.slot.dekId));

        // Fail closed if any surviving snapshot (v1 or another bucket/epoch) still retains erased data!
        for (const item of encryptedEnvelopes) {
          const env = item.envelope;

          if (env.version === 1) {
            throw new LocalSyncError(
              'mixed-bucket-snapshot',
              `Surviving version 1 envelope "${item.envelopeId}" in epoch ${env.epochId} is not protected by a shreddable DEK; selective erasure would leave data recoverable.`
            );
          }
          if (
            scope === 'document' &&
            (env.kind === 'snap' || env.kind === 'shallow') &&
            !targetDekIdSet.has(env.dekId)
          ) {
            throw new LocalSyncError(
              'mixed-bucket-snapshot',
              `Surviving snapshot "${item.envelopeId}" (epoch ${env.epochId}, bucket "${env.retentionBucket}") would retain erased history; shred all covering epochs/buckets or use scope: 'before-frontier'.`
            );
          }
        }

        const destroyedKeyDigests: string[] = [];
        const shreddedSlotDekIds: string[] = [];
        const shreddedSlotBuckets = new Set<string>();
        const shreddedSlotEpochs = new Set<KeyEpochId>();

        for (const entry of matchingSlots) {
          destroyedKeyDigests.push(
            await computeDestroyedKeyDigest({
              dekId: entry.slot.dekId,
              docId: entry.slot.docId,
              epochId: entry.slot.epochId,
              retentionBucket: entry.slot.retentionBucket,
              slotSig: entry.slot.sig,
              spaceId: entry.slot.spaceId,
            })
          );
          shreddedSlotDekIds.push(entry.slot.dekId);
          shreddedSlotBuckets.add(entry.slot.retentionBucket);
          shreddedSlotEpochs.add(entry.slot.epochId);
        }

        const erasedEnvelopeIds = encryptedEnvelopes
          .filter(
            (item) =>
              item.envelope.version === 2 &&
              targetDekIdSet.has(item.envelope.dekId)
          )
          .map((item) => item.envelopeId);

        const shreddedHeaders = buildShreddedHeaders(erasedEntries);
        const beforeFrontierTarget =
          scope === 'before-frontier'
            ? shredOptions.shallowFrontier
              ? normalizeFrontiers(shredOptions.shallowFrontier)
              : state.currentFrontiers
            : null;
        const certFrontiers =
          beforeFrontierTarget && computeFrontiersToVv(beforeFrontierTarget)
            ? beforeFrontierTarget
            : state.shallowRootState;

        const cert = await issueErasureCertificate({
          basis: shredOptions.basis ?? 'gdpr-art-17',
          coveredEnvelopeIds: erasedEnvelopeIds,
          destroyedKeyDigests,
          erasedAt: now,
          ...(scope === 'before-frontier' && certFrontiers
            ? { frontiers: certFrontiers }
            : {}),
          ledgerHeadHash: ledgerBefore.headHash,
          method: 'cryptographic-erasure',
          ...(shredOptions.reason !== undefined
            ? { reason: shredOptions.reason }
            : {}),
          replicaScope: 'local-replica',
          shreddedDekIds: shreddedSlotDekIds,
          shreddedEntryHeaders: shreddedHeaders,
          shreddedEpochIds: [...shreddedSlotEpochs],
          signer: shredOptions.signer,
          target: {
            docId,
            epochIds: [...shreddedSlotEpochs],
            retentionBuckets: [...shreddedSlotBuckets],
            scope,
          },
        });

        await appendComplianceEntry(cert);

        for (const entry of matchingSlots) {
          await storage.remove(entry.key);
          const epochBucketKey = `${entry.slot.epochId}\u0000${entry.slot.retentionBucket}`;
          const activeDek = activeDekByEpochBucket.get(epochBucketKey);

          if (activeDek?.dekId === entry.slot.dekId) {
            activeDekByEpochBucket.delete(epochBucketKey);
          }
          dekCacheById.delete(
            `${entry.slot.epochId}\u0000${entry.slot.retentionBucket}\u0000${entry.slot.dekId}`
          );
        }

        if (scope === 'document' && !targetEpochFilter && !targetBucketFilter) {
          purgeWarmState();
        } else if (beforeFrontierTarget) {
          const targetVv = computeFrontiersToVv(beforeFrontierTarget);

          if (targetVv) {
            const ancMap = collectAncestors(
              beforeFrontierTarget.map(formatOpId),
              state.readyEntries
            );
            const materializedAtRoot = materializeSubset(ancMap);
            let nextFloor = state.shallowLamportFloorState;

            for (const ancEntry of ancMap.values()) {
              if (ancEntry.lamport > nextFloor) nextFloor = ancEntry.lamport;
            }
            const nextShallowRootHashes =
              resolveDepHashes(beforeFrontierTarget);

            state.baseDocument = cloneJson(materializedAtRoot.document);
            for (const ancKey of ancMap.keys()) {
              state.readyEntries.delete(ancKey);
            }
            state.shallowRootState = beforeFrontierTarget;
            state.shallowRootHashesState = nextShallowRootHashes ?? null;
            state.shallowBaseVvState = versionVectorMerge(
              state.shallowBaseVvState,
              targetVv
            );
            state.shallowLamportFloorState = nextFloor;
            state.shallowRecordCrdtState =
              mutableRecordSets.size > 0
                ? cloneJson(materializedAtRoot.recordCrdt)
                : null;
            if (nextFloor > state.maxLamport) state.maxLamport = nextFloor;
            rebuildMaterializedState();
          }
        }

        return cert;
      }),
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      if (ownsAuthorityEditor) {
        authorityOwner.destroy();
      }
    },
    docId,
    document: () => cloneJson(state.currentDocument),
    e2eeEnabled: options.e2ee !== undefined,
    export: async (exportOptions) => {
      const sink = getAttachedTelemetrySink(oplog);
      const startMs = sink ? sink.now() : 0;
      let statusByte: 0 | 1 = 0;

      try {
        return await exportPayload(exportOptions);
      } catch (error) {
        statusByte = 1;
        throw error;
      } finally {
        if (sink) {
          sink.recordSpanFast(
            TelemetryOp.SyncOplogExport,
            startMs,
            sink.now(),
            statusByte,
            1,
            0,
            0
          );
        }
      }
    },
    exportAuditChain: async (exportOptions) => {
      assertAlive();
      await drainPendingSignatures();
      const ordered = topologicalOrder(state.readyEntries);
      const schema = getSchemaFingerprint();
      const baseAttestation = await buildBaseAttestationIfSigned({
        baseDoc: state.baseDocument,
        schema,
        ...(state.shallowRootState
          ? { shallowBaseVv: state.shallowBaseVvState }
          : {}),
        ...(state.shallowRootState && state.shallowRecordCrdtState
          ? { shallowRecordCrdt: state.shallowRecordCrdtState }
          : {}),
        ...(state.shallowRootHashesState
          ? { shallowRootHashes: state.shallowRootHashesState }
          : {}),
      });
      const capabilities = collectReferencedCapabilities(
        ordered,
        baseAttestation?.capabilityCid
      );

      return buildOplogAuditChain({
        baseAttestation,
        baseHash: computeBaseDocumentHash(state.baseDocument),
        capabilities,
        docId,
        documentDigest: canonicalDocumentDigest(state.currentDocument),
        entries: ordered,
        schema,
        shallowRoot: state.shallowRootState,
        shallowRootHashes: state.shallowRootHashesState,
        signer: exportOptions?.signer ?? defaultSigner,
      });
    },
    exportEDiscoveryManifest: async (manifestOptions) => {
      assertAlive();
      await drainPendingSignatures();
      await loadComplianceState();
      const complianceLedger = await buildComplianceLedger(
        docId,
        complianceLedgerEntries,
        manifestOptions.signer
      );
      const includeAudit = manifestOptions.includeAuditChain !== false;
      const includeDoc = manifestOptions.includeDocument !== false;
      const auditChain = includeAudit
        ? await oplog.exportAuditChain({ signer: manifestOptions.signer })
        : undefined;

      return createEDiscoveryManifest({
        ...(manifestOptions.caseRef !== undefined
          ? { caseRef: manifestOptions.caseRef }
          : {}),
        complianceLedger,
        documents: [
          {
            ...(auditChain ? { auditHeadHash: auditChain.chain.headHash } : {}),
            ...(includeDoc
              ? {
                  canonicalDocumentDigest: canonicalDocumentDigest(
                    state.currentDocument
                  ),
                }
              : {}),
            docId,
            maxSensitivity: readDocumentSensitivity(state.currentDocument, {
              lattice: sensitivityLattice,
            }).maxLabel,
          },
        ],
        ...(manifestOptions.now !== undefined
          ? { exportedAt: manifestOptions.now }
          : {}),
        matterId: manifestOptions.matterId ?? docId,
        signer: manifestOptions.signer,
      });
    },
    flush: async () => {
      const sink = getAttachedTelemetrySink(oplog);
      const startMs = sink ? sink.now() : 0;
      let statusByte: 0 | 1 = 0;

      try {
        assertAlive();
        await drainPendingSignatures();
        if (!storage) return null;

        const unflushed = topologicalOrder(state.readyEntries).filter(
          (entry) => !state.flushedEntryKeys.has(formatOpId(entry.id))
        );
        const hasUnflushedPending = [...state.pendingEntries.keys()].some(
          (key) => !state.flushedPendingKeys.has(key)
        );

        if (
          unflushed.length === 0 &&
          !hasUnflushedPending &&
          !state.foreignProvenanceDirty
        ) {
          return null;
        }

        const schema = getSchemaFingerprint();
        const includeBase =
          !flushedBaseDocument && state.shallowRootState === null;
        const flushedPendingList =
          state.pendingEntries.size > 0
            ? [...state.pendingEntries.values()].sort(compareCanonicalEntries)
            : [];
        const capabilities = collectReferencedCapabilities([
          ...unflushed,
          ...flushedPendingList,
        ]);
        const payload = await encodeOplogPayload({
          ...(includeBase
            ? { baseDocument: cloneJson(state.baseDocument) }
            : {}),
          ...(state.shallowRootState === null
            ? { baseHash: computeBaseDocumentHash(state.baseDocument) }
            : {}),
          ...(capabilities.length > 0 ? { capabilities } : {}),
          docId,
          entries: unflushed,
          ...serializeForeignProvenance(),
          mode: 'update',
          ...(flushedPendingList.length > 0
            ? { pending: flushedPendingList }
            : {}),
          schema,
        });
        const key = await writeChunkToStorage('inc', payload);

        if (includeBase) flushedBaseDocument = true;
        state.foreignProvenanceDirty = false;
        for (const entry of unflushed) {
          state.flushedEntryKeys.add(formatOpId(entry.id));
        }
        for (const entry of flushedPendingList) {
          const pendingKey = formatOpId(entry.id);

          if (state.pendingEntries.has(pendingKey)) {
            state.flushedPendingKeys.add(pendingKey);
          } else if (state.readyEntries.has(pendingKey)) {
            state.flushedEntryKeys.add(pendingKey);
          }
        }

        // Never run shallow compaction automatically from compactAfterOps (multi-tab safety)
        if (
          compactAfterOps !== undefined &&
          compactAfterOps > 0 &&
          opsSinceCompact >= compactAfterOps
        ) {
          await loadComplianceState();
          if (!evaluateDocHolds().held) {
            try {
              await oplog.compact({ shallow: false });
            } catch (error) {
              if (
                !(error instanceof LocalSyncError) ||
                error.code !== 'legal-hold-active'
              ) {
                throw error;
              }
            }
          }
        }

        return key;
      } catch (error) {
        statusByte = 1;
        throw error;
      } finally {
        if (sink) {
          sink.recordSpanFast(
            TelemetryOp.SyncOplogFlush,
            startMs,
            sink.now(),
            statusByte,
            1,
            0,
            0
          );
        }
      }
    },
    frontiers: () => state.currentFrontiers,
    frontiersToVersionVector: (frontiers) => computeFrontiersToVv(frontiers),
    importBatch: async (payloads, importOptions) => {
      assertAlive();
      const decoded: OplogWirePayload[] = [];

      for (const bytes of payloads) {
        const res = await decodeOplogPayload(bytes);

        if (!res.ok) {
          return Object.freeze({ message: res.message, status: 'invalid' });
        }
        decoded.push(res.payload);
      }

      return ingestDecodedPayloads(decoded, importOptions);
    },
    listComplianceLedger: async (listOptions) => {
      assertAlive();
      await loadComplianceState();

      return buildComplianceLedger(
        docId,
        complianceLedgerEntries,
        listOptions?.signer ?? defaultSigner
      );
    },
    load: async () => {
      assertAlive();
      await loadComplianceState();
      if (!storage) {
        return Object.freeze({
          appliedCount: 0,
          document: cloneJson(state.currentDocument),
          frontiers: state.currentFrontiers,
          pendingCount: state.pendingEntries.size,
          status: 'empty',
          unreadable: Object.freeze([]),
          versionVector: state.currentVv,
        });
      }

      let verifiedGraph: VerifiedKeyEpochGraph | null = null;

      if (options.e2ee) {
        const storedEpochChunks = await storage.loadRange([
          namespace,
          docId,
          'epochs',
        ]);
        const allEpochs: KeyEpochRecord[] = [...e2eeEpochs];

        for (const chunk of storedEpochChunks) {
          const parsed = decodeJsonBytes(chunk.data);

          if (!isRecord(parsed) || !isValidKeyEpochId(parsed.epochId)) {
            throw new LocalSyncError(
              'invalid-payload',
              `Corrupt key epoch record "${chunk.key.join('/')}" in local oplog storage.`
            );
          }
          allEpochs.push(parsed as unknown as KeyEpochRecord);
        }

        const verified = await verifyKeyEpochGraph(allEpochs, {
          docId,
          spaceId: options.e2ee.spaceId,
          trustedGenesisEpochId: options.e2ee.trustedGenesisEpochId,
        });

        if (!verified.ok) {
          throw new LocalSyncError('invalid-epoch-chain', verified.message);
        }

        e2eeGraph = verified;
        e2eeEpochs = verified.epochs;
        verifiedGraph = verified;
        const writeHead = verified.safeWriteHead;

        if (writeHead) {
          const unwrapped = await unwrapEpochKey(
            writeHead,
            options.e2ee.identity,
            { verifiedGraph: verified }
          );

          if (unwrapped.ok) {
            activeEpochRecord = writeHead;
            activeEpochKey = unwrapped.epochKey;
            e2eeVerified = true;
          } else {
            activeEpochRecord = null;
            activeEpochKey = null;
            e2eeVerified = false;
          }
        } else {
          activeEpochRecord = null;
          activeEpochKey = null;
          e2eeVerified = false;
        }
      }

      const chunks = await scanDocChunksConsistent();

      // If a plaintext document/room storage-purge certificate was durably recorded
      // before an interrupted chunk deletion, finish removing residual plaintext chunks
      // rather than resurrecting purged content on reload.
      if (
        !options.e2ee &&
        complianceLedgerEntries.some(
          (entry) =>
            entry.kind === 'erasure-certificate' &&
            entry.method === 'storage-purge' &&
            (entry.target.scope === undefined ||
              entry.target.scope === 'document' ||
              entry.target.scope === 'room')
        )
      ) {
        const residualPlaintext = chunks.filter(
          (chunk) => chunk.key[2] === PLAINTEXT_EPOCH_SEGMENT
        );

        for (const chunk of residualPlaintext) {
          await storage.remove(chunk.key);
        }

        return Object.freeze({
          appliedCount: 0,
          document: cloneJson(state.currentDocument),
          frontiers: state.currentFrontiers,
          pendingCount: state.pendingEntries.size,
          status: 'empty',
          unreadable: Object.freeze([]),
          versionVector: state.currentVv,
        });
      }

      if (chunks.length === 0) {
        return Object.freeze({
          appliedCount: 0,
          document: cloneJson(state.currentDocument),
          frontiers: state.currentFrontiers,
          pendingCount: state.pendingEntries.size,
          status: 'empty',
          unreadable: Object.freeze([]),
          versionVector: state.currentVv,
        });
      }

      const decodedPayloads: OplogWirePayload[] = [];
      const unreadable: UnreadableEnvelope[] = [];

      for (const chunk of chunks) {
        const res = await decodeStorageChunk(chunk, verifiedGraph);

        if (res.ok) {
          decodedPayloads.push(res.payload);
        } else if (res.corrupt) {
          throw new LocalSyncError(
            'invalid-payload',
            res.reason ?? `Corrupt oplog chunk "${chunk.key.join('/')}".`
          );
        } else if (res.unreadable) {
          unreadable.push(res.unreadable);
        }
      }

      if (decodedPayloads.length === 0) {
        return Object.freeze({
          appliedCount: 0,
          document: cloneJson(state.currentDocument),
          frontiers: state.currentFrontiers,
          pendingCount: state.pendingEntries.size,
          status: 'empty',
          unreadable: Object.freeze(unreadable),
          versionVector: state.currentVv,
        });
      }

      const imported = await ingestDecodedPayloads(decodedPayloads);

      const recordLoadedFlushedState = (): void => {
        for (const payload of decodedPayloads) {
          if (payload.baseDocument !== undefined) {
            flushedBaseDocument = true;
          }
          for (const entry of payload.entries) {
            state.flushedEntryKeys.add(formatOpId(entry.id));
          }
          for (const entry of payload.pending ?? []) {
            const key = formatOpId(entry.id);

            if (state.pendingEntries.has(key)) {
              state.flushedPendingKeys.add(key);
            }
          }
        }
      };

      if (imported.status === 'imported' || imported.status === 'noop') {
        recordLoadedFlushedState();

        return Object.freeze({
          appliedCount:
            imported.status === 'imported' ? imported.appliedCount : 0,
          document: imported.document,
          frontiers: imported.frontiers,
          pendingCount: imported.pendingCount,
          status: 'loaded',
          unreadable: Object.freeze(unreadable),
          versionVector: imported.versionVector,
        });
      }
      if (imported.status === 'pending') {
        recordLoadedFlushedState();

        return Object.freeze({
          document: imported.document,
          frontiers: imported.frontiers,
          missingDeps: imported.missingDeps,
          pendingCount: imported.pendingCount,
          status: 'pending',
          unreadable: Object.freeze(unreadable),
          versionVector: imported.versionVector,
        });
      }
      if (imported.status === 'conflict') {
        recordLoadedFlushedState();

        return Object.freeze({
          conflicts: imported.conflicts,
          document: imported.document,
          frontiers: imported.frontiers,
          mergeBase: imported.mergeBase,
          pendingCount: imported.pendingCount,
          remoteDocument: imported.remoteDocument,
          status: 'conflict',
          unreadable: Object.freeze(unreadable),
          versionVector: imported.versionVector,
        });
      }
      if (imported.status === 'shallow-root-mismatch') {
        return Object.freeze({
          missingFrontiers: imported.missingFrontiers,
          shallowRoot: imported.shallowRoot,
          status: 'shallow-root-mismatch',
          unreadable: Object.freeze(unreadable),
        });
      }
      if (imported.status === 'schema-mismatch') {
        return Object.freeze({
          actualSchema: imported.actualSchema,
          expectedSchema: imported.expectedSchema,
          status: 'schema-mismatch',
          unreadable: Object.freeze(unreadable),
        });
      }

      throw new LocalSyncError('invalid-payload', imported.message);
    },
    mergeCold: ({
      base,
      baseSchema,
      remote,
      remoteSchema,
      resolutions,
      strategy = 'auto',
    }) => {
      assertAlive();
      if (!isRecord(base) || !isRecord(remote)) {
        throw new LocalSyncError(
          'missing-base',
          'mergeCold requires both explicit base and remote documents.'
        );
      }

      const expectedSchema = getSchemaFingerprint();
      let normalizedBase = base;
      let normalizedRemote = remote;

      if (baseSchema !== undefined) {
        const baseSchemaId = resolveSchemaIdInput(baseSchema);

        if (baseSchemaId !== expectedSchema) {
          try {
            normalizedBase = translateForeignDoc(
              base,
              baseSchemaId,
              expectedSchema
            );
          } catch (error) {
            if (error instanceof SchemaLensError) {
              return Object.freeze({
                actualSchema: baseSchemaId,
                expectedSchema,
                status: 'schema-mismatch',
              });
            }
            throw error;
          }
        }
      }

      if (remoteSchema !== undefined) {
        const remoteSchemaId = resolveSchemaIdInput(remoteSchema);

        if (remoteSchemaId !== expectedSchema) {
          try {
            normalizedRemote = translateForeignDoc(
              remote,
              remoteSchemaId,
              expectedSchema
            );
          } catch (error) {
            if (error instanceof SchemaLensError) {
              return Object.freeze({
                actualSchema: remoteSchemaId,
                expectedSchema,
                status: 'schema-mismatch',
              });
            }
            throw error;
          }
        }
      }

      validateDocument(normalizedBase);
      validateDocument(normalizedRemote);

      const localHead = cloneJson(state.currentDocument);
      const localChange = documentChangeBetween(normalizedBase, localHead, {
        isSetValued,
      });
      const remoteChange = documentChangeBetween(
        normalizedBase,
        normalizedRemote,
        { isSetValued }
      );

      if (strategy === 'keep-conflicts') {
        const merged = computeThreeWayBranchMerge({
          base: normalizedBase,
          branchChanges: [remoteChange],
          branchHead: normalizedRemote,
          gridSpec,
          isSetValued,
          parentChanges: [localChange],
          parentHead: localHead,
          resolutions,
          schema: compiledSchema,
          strategy: 'abort',
          validateDocument,
        });

        if (merged.kind === 'conflict') {
          state.activeConflicts = merged.conflicts;
          state.pendingConflictContext = {
            base: cloneJson(normalizedBase),
            conflictMaterializedDoc: cloneJson(state.currentDocument),
            localHead: cloneJson(localHead),
            remoteHead: cloneJson(normalizedRemote),
          };

          return Object.freeze({
            conflicts: merged.conflicts,
            document: cloneJson(state.currentDocument),
            frontiers: state.currentFrontiers,
            mergeBase: cloneJson(normalizedBase),
            pendingCount: state.pendingEntries.size,
            remoteDocument: cloneJson(normalizedRemote),
            status: 'conflict',
            versionVector: state.currentVv,
          });
        }
        if (merged.kind === 'unchanged') {
          return Object.freeze({
            document: cloneJson(state.currentDocument),
            frontiers: state.currentFrontiers,
            pendingCount: state.pendingEntries.size,
            status: 'noop',
            versionVector: state.currentVv,
          });
        }

        const netChange = documentChangeBetween(localHead, merged.document, {
          isSetValued,
        });

        if (netChange.empty) {
          return Object.freeze({
            document: cloneJson(state.currentDocument),
            frontiers: state.currentFrontiers,
            pendingCount: state.pendingEntries.size,
            status: 'noop',
            versionVector: state.currentVv,
          });
        }
        commitInternal(netChange);

        return Object.freeze({
          appliedCount: 1,
          document: cloneJson(state.currentDocument),
          frontiers: state.currentFrontiers,
          pendingCount: state.pendingEntries.size,
          status: 'imported',
          versionVector: state.currentVv,
        });
      }

      // 'auto': preserve both sides of concurrent same-offset inserts via v4 OT rebase
      const rebased = rebaseOver([localChange], remoteChange, normalizedBase, {
        ...SYNC_REBASE,
        ...(gridSpec ? { gridSpec } : {}),
        isSetValued,
      });

      if (rebased.kind === 'rebased' && !rebased.change.empty) {
        commitInternal(rebased.change);

        return Object.freeze({
          appliedCount: 1,
          document: cloneJson(state.currentDocument),
          frontiers: state.currentFrontiers,
          pendingCount: state.pendingEntries.size,
          status: 'imported',
          versionVector: state.currentVv,
        });
      }

      const fallback = computeThreeWayBranchMerge({
        base: normalizedBase,
        branchChanges: [remoteChange],
        branchHead: normalizedRemote,
        gridSpec,
        isSetValued,
        parentChanges: [localChange],
        parentHead: localHead,
        resolutions,
        schema: compiledSchema,
        strategy: 'parent',
        validateDocument,
      });

      if (fallback.kind === 'merged') {
        const net = documentChangeBetween(localHead, fallback.document, {
          isSetValued,
        });

        if (!net.empty) {
          commitInternal(net);

          return Object.freeze({
            appliedCount: 1,
            document: cloneJson(state.currentDocument),
            frontiers: state.currentFrontiers,
            pendingCount: state.pendingEntries.size,
            status: 'imported',
            versionVector: state.currentVv,
          });
        }
      }

      return Object.freeze({
        document: cloneJson(state.currentDocument),
        frontiers: state.currentFrontiers,
        pendingCount: state.pendingEntries.size,
        status: 'noop',
        versionVector: state.currentVv,
      });
    },
    peerId,
    pendingCount: () => state.pendingEntries.size,
    recordCrdtState: () => state.currentRecordCrdt,
    resolveConflicts: (resolutions) => {
      assertAlive();
      if (!state.pendingConflictContext || state.activeConflicts.length === 0) {
        return null;
      }

      const { base, conflictMaterializedDoc, localHead, remoteHead } =
        state.pendingConflictContext;
      const localChange = documentChangeBetween(base, localHead, {
        isSetValued,
      });
      const remoteChange = documentChangeBetween(base, remoteHead, {
        isSetValued,
      });
      const resolved = computeThreeWayBranchMerge({
        base,
        branchChanges: [remoteChange],
        branchHead: remoteHead,
        gridSpec,
        isSetValued,
        parentChanges: [localChange],
        parentHead: localHead,
        resolutions,
        schema: compiledSchema,
        strategy: 'abort',
        validateDocument,
      });

      if (resolved.kind === 'conflict') {
        state.activeConflicts = resolved.conflicts;

        return null;
      }

      const targetDoc =
        resolved.kind === 'merged' ? resolved.document : localHead;
      const resolutionDelta = documentChangeBetween(
        conflictMaterializedDoc,
        targetDoc,
        { isSetValued }
      );
      const laterDelta = documentChangeBetween(
        conflictMaterializedDoc,
        state.currentDocument,
        { isSetValued }
      );
      let net = resolutionDelta;

      if (!laterDelta.empty && !resolutionDelta.empty) {
        const rebased = rebaseOver(
          [laterDelta],
          resolutionDelta,
          conflictMaterializedDoc,
          {
            ...SYNC_REBASE,
            ...(gridSpec ? { gridSpec } : {}),
            isSetValued,
          }
        );

        net =
          rebased.kind === 'rebased'
            ? rebased.change
            : documentChangeBetween(state.currentDocument, targetDoc, {
                isSetValued,
              });
      }

      state.activeConflicts = Object.freeze([]);
      state.pendingConflictContext = null;

      if (net.empty) return null;

      return commitInternal(net);
    },
    rotateEpoch: async (record, rotateOptions) => {
      assertAlive();
      if (!options.e2ee) {
        throw new LocalSyncError(
          'invalid-epoch-chain',
          'Cannot rotateEpoch on a plaintext LocalOplog.'
        );
      }

      const nextEpochs = [...e2eeEpochs, record];
      const verified = await verifyKeyEpochGraph(nextEpochs, {
        docId,
        spaceId: options.e2ee.spaceId,
        trustedGenesisEpochId: options.e2ee.trustedGenesisEpochId,
      });

      if (!verified.ok) {
        throw new LocalSyncError('invalid-epoch-chain', verified.message);
      }

      e2eeGraph = verified;
      e2eeEpochs = verified.epochs;
      const writeHead = verified.safeWriteHead;
      const unwrapped = writeHead
        ? await unwrapEpochKey(writeHead, options.e2ee.identity, {
            verifiedGraph: verified,
          })
        : null;

      if (writeHead && unwrapped?.ok) {
        activeEpochRecord = writeHead;
        activeEpochKey = unwrapped.epochKey;
        e2eeVerified = true;
      } else {
        activeEpochRecord = null;
        activeEpochKey = null;
        e2eeVerified = false;
      }

      if (storage && rotateOptions?.persist !== false) {
        await storage.save(
          [
            namespace,
            docId,
            'epochs',
            String(record.depth).padStart(10, '0'),
            record.epochId,
          ],
          encodeJsonBytes(record)
        );
        // Write a fresh snapshot under the new epoch ONLY when this epoch is the safe write head
        // and the device retains write authority in converged membership.
        const e2eeDeviceId = options.e2ee.identity.deviceId;
        const convergedMember = verified.convergedMembers.find(
          (m) => m.deviceId === e2eeDeviceId
        );

        if (
          writeHead?.epochId === record.epochId &&
          activeEpochKey &&
          unwrapped?.ok &&
          (unwrapped.role === 'admin' || unwrapped.role === 'edit') &&
          convergedMember !== undefined &&
          (convergedMember.role === 'admin' || convergedMember.role === 'edit')
        ) {
          const snap = await exportPayload({ mode: 'snapshot' });

          await writeChunkToStorage('snap', snap);
        }
      }
    },
    exportCapabilities: () =>
      Object.freeze([...state.knownCapabilities.values()]),
    exportEntry: async (opId: OpId) => {
      assertAlive();
      if (options.e2ee !== undefined) return null;
      await drainPendingSignatures();
      const entry = state.readyEntries.get(formatOpId(opId));

      if (!entry) return null;
      const caps = collectReferencedCapabilities([entry]);

      return encodeOplogPayload({
        ...(caps.length > 0 ? { capabilities: caps } : {}),
        docId,
        entries: [entry],
        mode: 'updates-in-range',
        schema: getSchemaFingerprint(),
      });
    },
    exportRevocations: () => Object.freeze([...configuredRevocations]),
    importDekSlot: async (slot: ShreddableDekSlot) => {
      assertAlive();
      if (!options.e2ee || !storage) return false;
      await loadComplianceState();
      if (slot.docId !== docId || slot.spaceId !== options.e2ee.spaceId) {
        return false;
      }
      if (
        shreddedDekIds.has(slot.dekId) ||
        shreddedEpochIds.has(slot.epochId) ||
        shreddedBuckets.has(`${slot.epochId}\u0000${slot.retentionBucket}`) ||
        shreddedBuckets.has(`*\u0000${slot.retentionBucket}`)
      ) {
        return false;
      }
      const key: StorageKey = [
        namespace,
        docId,
        'compliance',
        'deks',
        slot.epochId,
        slot.retentionBucket,
        slot.dekId,
      ];
      const existing = await storage.load(key);

      if (existing) return false;
      const epoch = e2eeEpochs.find((ep) => ep.epochId === slot.epochId);

      if (!epoch) return false;
      const verified = await verifyKeyEpochGraph(e2eeEpochs, {
        docId,
        spaceId: options.e2ee.spaceId,
        trustedGenesisEpochId: options.e2ee.trustedGenesisEpochId,
      });

      if (!verified.ok) return false;
      const sigOk = await verifyShreddableDekSlotSignature(slot, epoch);

      if (!sigOk) return false;
      await storage.save(key, encodeJsonBytes(slot));

      return true;
    },
    importEnvelope: async (envelope: EncryptedEnvelope) => {
      assertAlive();
      if (!options.e2ee || !storage) return false;
      await loadComplianceState();
      if (
        envelope.docId !== docId ||
        envelope.spaceId !== options.e2ee.spaceId
      ) {
        return false;
      }
      if (
        shreddedEpochIds.has(envelope.epochId) ||
        (envelope.version === 2 &&
          (shreddedDekIds.has(envelope.dekId) ||
            shreddedBuckets.has(
              `${envelope.epochId}\u0000${envelope.retentionBucket}`
            ) ||
            shreddedBuckets.has(`*\u0000${envelope.retentionBucket}`)))
      ) {
        return false;
      }
      const envId = await envelopeIdOf(envelope);
      const key: StorageKey = [
        namespace,
        docId,
        envelope.epochId,
        envelope.kind,
        envId,
      ];
      const existing = await storage.load(key);

      if (existing) return false;
      const verified = await verifyKeyEpochGraph(e2eeEpochs, {
        docId,
        spaceId: options.e2ee.spaceId,
        trustedGenesisEpochId: options.e2ee.trustedGenesisEpochId,
      });

      if (!verified.ok) return false;
      const epoch = e2eeEpochs.find((ep) => ep.epochId === envelope.epochId);

      if (!epoch) return false;
      const sigOk = await verifyEnvelopeSignature(envelope, epoch);

      if (!sigOk) return false;
      await storage.save(key, encodeJsonBytes(envelope));

      return true;
    },
    listDekSlots: async () => {
      assertAlive();
      if (!options.e2ee || !storage) return Object.freeze([]);
      await loadComplianceState();
      const chunks = await storage.loadRange([
        namespace,
        docId,
        'compliance',
        'deks',
      ]);
      const out: ShreddableDekSlot[] = [];

      for (const chunk of chunks) {
        const parsed = decodeJsonBytes(chunk.data);

        if (
          isShreddableDekSlot(parsed) &&
          !shreddedDekIds.has(parsed.dekId) &&
          !shreddedEpochIds.has(parsed.epochId) &&
          !shreddedBuckets.has(
            `${parsed.epochId}\u0000${parsed.retentionBucket}`
          ) &&
          !shreddedBuckets.has(`*\u0000${parsed.retentionBucket}`)
        ) {
          out.push(parsed);
        }
      }

      return Object.freeze(out);
    },
    listEnvelopes: async () => {
      assertAlive();
      if (!options.e2ee || !storage) return Object.freeze([]);
      await loadComplianceState();
      const allChunks = await storage.loadRange([namespace, docId]);
      const out: EncryptedEnvelope[] = [];

      for (const chunk of allChunks) {
        const epochSeg = chunk.key[2];

        if (!isValidKeyEpochId(epochSeg)) continue;
        const kind = chunk.key[3];

        if (kind !== 'inc' && kind !== 'snap' && kind !== 'shallow') continue;
        const parsed = decodeJsonBytes(chunk.data);

        if (!isEncryptedEnvelopeShape(parsed)) continue;
        if (
          shreddedEpochIds.has(parsed.epochId) ||
          (parsed.version === 2 &&
            (shreddedDekIds.has(parsed.dekId) ||
              shreddedBuckets.has(
                `${parsed.epochId}\u0000${parsed.retentionBucket}`
              ) ||
              shreddedBuckets.has(`*\u0000${parsed.retentionBucket}`)))
        ) {
          continue;
        }
        out.push(parsed);
      }

      return Object.freeze(out);
    },
    listKeyEpochs: () => Object.freeze([...e2eeEpochs]),
    maskedOpIds: () =>
      Object.freeze(
        [...state.revokedMaskedOpKeys]
          .map((k) => state.readyEntries.get(k)?.id)
          .filter((id): id is OpId => id !== undefined)
      ),
    schemaFingerprint: () => Promise.resolve().then(getSchemaFingerprint),
    shallowRoot: () => state.shallowRootState,
    verifyProvenance: async (verifyOptions) => {
      assertAlive();
      await drainPendingSignatures();
      const ordered = topologicalOrder(state.readyEntries);
      const mergedRevocations = [
        ...configuredRevocations,
        ...(verifyOptions?.revocations ? [...verifyOptions.revocations] : []),
      ];

      return verifyOplogEntriesProvenance({
        capabilities: state.knownCapabilities,
        docId,
        entries: ordered,
        options: {
          capabilities: verifyOptions?.capabilities,
          capabilityTrustRoots:
            verifyOptions?.capabilityTrustRoots ??
            configuredCapabilityTrustRoots,
          checkExpiration: verifyOptions?.checkExpiration,
          now: verifyOptions?.now,
          rejectRevoked: verifyOptions?.rejectRevoked,
          requireSigned: verifyOptions?.requireSigned,
          resource: verifyOptions?.resource ?? capabilityResource,
          revocations: mergedRevocations,
          trustedSigners:
            verifyOptions?.trustedSigners ?? configuredTrustedSigners,
        },
        schema: getSchemaFingerprint(),
        shallowRoot: state.shallowRootState,
        shallowRootHashes: state.shallowRootHashesState,
      });
    },
    versionVector: () => state.currentVv,
  });

  registerSetValuedResolver(oplog, isSetValued);
  registerTelemetryHost(oplog);

  return oplog;
};
