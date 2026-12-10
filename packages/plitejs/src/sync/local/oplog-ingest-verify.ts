import { hasAuthoredRuntime } from '../../core/authored-runtime';
import { canonicalJsonString } from '../../core/canonical-digest';
import { isEditorLens } from '../../core/lens';
import { readDocumentSensitivity } from '../../core/sensitivity-document';
import type { EditorLens } from '../../interfaces/lens';
import { type CapabilityToken, verifyCapability } from '../wire/capability';
import { capabilityScopeToLens, composeLenses } from '../wire/capability-lens';
import { verifyBaseAttestation } from '../wire/provenance';
import { sha256HexSync } from '../wire/sha256';
import { verifyOplogEntriesProvenance } from './audit';
import { formatOpId } from './coordinates';
import {
  computeBaseDocumentHash,
  type OplogEntry,
  type OplogWirePayload,
} from './oplog-format';
import type { OplogIngestDeps } from './oplog-ingest';
import type { OplogImportOptions, OplogImportResult } from './oplog-types';

export const createOplogIngestVerifier = (
  deps: OplogIngestDeps,
  ingestDecodedPayloadsSync: (
    decodedPayloads: readonly OplogWirePayload[],
    importOptions?: OplogImportOptions,
    candidateCapabilities?: ReadonlyMap<string, CapabilityToken>,
    incomingMaskedKeys?: ReadonlySet<string>
  ) => OplogImportResult
) => {
  const {
    authorityOwner,
    capabilityResource,
    configuredCapabilityTrustRoots,
    configuredRevocations,
    configuredTrustedSigners,
    defaultSignaturePolicy,
    docId,
    drainPendingSignatures,
    getSchemaFingerprint,
    isAcceptedSchemaFingerprint,
    isEntryRevokedUnder,
    resolveOfflineLens,
    sensitivityLattice,
    setActiveMaterializeCapLenses,
    state,
  } = deps;

  const ingestDecodedPayloads = async (
    decodedPayloads: readonly OplogWirePayload[],
    importOptions: OplogImportOptions = {}
  ): Promise<OplogImportResult> => {
    await drainPendingSignatures();
    const policy = importOptions.signaturePolicy ?? defaultSignaturePolicy;
    const candidateCapabilities = new Map<string, CapabilityToken>(
      state.knownCapabilities
    );
    const incomingMaskedKeys = new Set<string>();

    for (const payload of decodedPayloads) {
      if (payload.capabilities) {
        for (const cap of payload.capabilities) {
          candidateCapabilities.set(cap.cid, cap);
        }
      }
    }
    if (importOptions.capabilities) {
      for (const cap of importOptions.capabilities) {
        candidateCapabilities.set(cap.cid, cap);
      }
    }

    const mergedRevocations = [
      ...configuredRevocations,
      ...(importOptions.revocations ? [...importOptions.revocations] : []),
    ];
    const materializationCapLenses = new Map<string, EditorLens>();

    if (policy !== 'accept-all') {
      const incomingEntries: OplogEntry[] = [];
      let incomingShallowRoot = state.shallowRootState;
      let incomingShallowRootHashes = state.shallowRootHashesState;

      for (const payload of decodedPayloads) {
        if (payload.docId !== docId) {
          return Object.freeze({
            message: `Oplog docId mismatch: expected "${docId}", received "${payload.docId}".`,
            status: 'invalid',
          });
        }
        if (payload.shallowRoot && payload.shallowRootHashes) {
          incomingShallowRoot = payload.shallowRoot;
          incomingShallowRootHashes = payload.shallowRootHashes;
        }
        if (
          policy === 'require-valid' &&
          (payload.mode === 'snapshot' ||
            payload.mode === 'shallow-snapshot') &&
          payload.baseDocument !== undefined
        ) {
          const att = payload.baseAttestation;

          if (!att) {
            return Object.freeze({
              message:
                'Snapshot base adoption under require-valid requires a signed baseAttestation.',
              status: 'invalid',
            });
          }
          const attSchemaMatches =
            att.schema === payload.schema ||
            (isAcceptedSchemaFingerprint(att.schema) &&
              isAcceptedSchemaFingerprint(payload.schema));

          if (
            att.baseHash !== computeBaseDocumentHash(payload.baseDocument) ||
            !attSchemaMatches
          ) {
            return Object.freeze({
              message:
                'Snapshot baseAttestation does not match payload baseDocument or schema.',
              status: 'invalid',
            });
          }
          if (
            payload.shallowBaseVv &&
            att.shallowBaseVvHash !==
              sha256HexSync(canonicalJsonString(payload.shallowBaseVv))
          ) {
            return Object.freeze({
              message:
                'Shallow snapshot baseAttestation shallowBaseVvHash mismatch.',
              status: 'invalid',
            });
          }
          if (
            payload.shallowRecordCrdt &&
            att.shallowRecordCrdtHash !==
              sha256HexSync(canonicalJsonString(payload.shallowRecordCrdt))
          ) {
            return Object.freeze({
              message:
                'Shallow snapshot baseAttestation shallowRecordCrdtHash mismatch.',
              status: 'invalid',
            });
          }
          const attOk = await verifyBaseAttestation(docId, att);

          if (!attOk) {
            return Object.freeze({
              message: 'Invalid Ed25519 signature on snapshot baseAttestation.',
              status: 'invalid',
            });
          }
          const trustedSignerOk =
            configuredTrustedSigners?.includes(att.signer) ?? false;

          if (
            !trustedSignerOk &&
            (configuredTrustedSigners !== undefined ||
              configuredCapabilityTrustRoots !== undefined)
          ) {
            const attCap = att.capabilityCid
              ? candidateCapabilities.get(att.capabilityCid)
              : undefined;

            if (!attCap || !configuredCapabilityTrustRoots) {
              return Object.freeze({
                message: `Snapshot baseAttestation signer ${att.signer} is not authorized.`,
                status: 'invalid',
              });
            }
            const attCapRes = await verifyCapability(attCap, {
              checkExpiration: false,
              resource: capabilityResource,
              revocations: mergedRevocations,
              sensitivityLattice,
              trustRoots: configuredCapabilityTrustRoots,
            });

            if (
              !attCapRes.ok ||
              attCapRes.verified.audience !== att.signer ||
              attCapRes.verified.scope.access !== 'edit'
            ) {
              return Object.freeze({
                message:
                  'Snapshot baseAttestation capability verification failed.',
                status: 'invalid',
              });
            }
            if (
              attCapRes.verified.scope.clearance !== undefined &&
              payload.baseDocument !== undefined
            ) {
              const baseSens = readDocumentSensitivity(payload.baseDocument, {
                lattice: sensitivityLattice,
              }).maxLabel;

              if (
                !sensitivityLattice.dominates(
                  attCapRes.verified.scope.clearance,
                  baseSens
                )
              ) {
                return Object.freeze({
                  message:
                    'Snapshot baseAttestation signer clearance does not dominate baseDocument sensitivity.',
                  status: 'invalid',
                });
              }
            }
          }
        }
        for (const entry of payload.entries) {
          incomingEntries.push(
            entry.schema !== undefined
              ? entry
              : Object.freeze({ ...entry, schema: payload.schema })
          );
        }
        if (payload.pending) {
          for (const entry of payload.pending) {
            incomingEntries.push(
              entry.schema !== undefined
                ? entry
                : Object.freeze({ ...entry, schema: payload.schema })
            );
          }
        }
      }

      if (incomingEntries.length > 0) {
        const verificationPool: OplogEntry[] = [
          ...state.readyEntries.values(),
          ...incomingEntries,
        ];
        const provRes = await verifyOplogEntriesProvenance({
          capabilities: candidateCapabilities,
          docId,
          entries: verificationPool,
          options: {
            capabilityTrustRoots: configuredCapabilityTrustRoots,
            checkExpiration: false,
            rejectRevoked: true,
            requireSigned: policy === 'require-valid',
            resource: capabilityResource,
            revocations: mergedRevocations,
            trustedSigners: configuredTrustedSigners,
          },
          schema: getSchemaFingerprint(),
          shallowRoot: incomingShallowRoot,
          shallowRootHashes: incomingShallowRootHashes,
        });

        const incomingKeySet = new Set(
          incomingEntries.map((entry) => formatOpId(entry.id))
        );

        for (const entryStatus of provRes.entries) {
          const entryKey = formatOpId(entryStatus.entryId);

          if (!incomingKeySet.has(entryKey)) continue;
          if (entryStatus.status === 'invalid') {
            if (
              importOptions.maskRevoked === true &&
              entryStatus.capabilityStatus === 'revoked'
            ) {
              incomingMaskedKeys.add(entryKey);
              continue;
            }

            return Object.freeze({
              message:
                entryStatus.reason ??
                `Invalid provenance or signature on ${entryKey}.`,
              status: 'invalid',
            });
          }
          if (policy === 'require-valid' && entryStatus.status === 'unsigned') {
            return Object.freeze({
              message: `Unsigned entry ${entryKey} rejected by signaturePolicy "require-valid".`,
              status: 'invalid',
            });
          }
        }

        if (mergedRevocations.length > 0) {
          for (const entry of incomingEntries) {
            const entryKey = formatOpId(entry.id);

            if (incomingMaskedKeys.has(entryKey)) continue;
            if (
              await isEntryRevokedUnder(
                entry,
                mergedRevocations,
                candidateCapabilities
              )
            ) {
              if (importOptions.maskRevoked === true) {
                incomingMaskedKeys.add(entryKey);
              } else {
                return Object.freeze({
                  message: `Entry ${entryKey} violates a verified capability revocation cutoff.`,
                  status: 'invalid',
                });
              }
            }
          }
        }

        // Compile structural capability lenses for causal confinement during materialization.
        for (const entry of incomingEntries) {
          if (
            entry.capabilityCid === undefined ||
            materializationCapLenses.has(entry.capabilityCid)
          ) {
            continue;
          }
          const capToken = candidateCapabilities.get(entry.capabilityCid);

          if (!capToken) continue;
          if (
            capToken.scope.access === 'suggest' &&
            !hasAuthoredRuntime(authorityOwner)
          ) {
            return Object.freeze({
              message: `Capability ${capToken.cid} grants "suggest" only, which requires an authored runtime for offline verification.`,
              status: 'invalid',
            });
          }

          let namedLens: EditorLens | null = null;

          if (capToken.scope.lens !== undefined) {
            const resolved = resolveOfflineLens?.(capToken.scope.lens) ?? null;

            if (
              !resolved ||
              !isEditorLens(resolved) ||
              resolved.name !== capToken.scope.lens
            ) {
              return Object.freeze({
                message: `Capability ${capToken.cid} requires named lens "${capToken.scope.lens}", which is not configured.`,
                status: 'invalid',
              });
            }
            namedLens = resolved;
          }

          const scopeLens = capabilityScopeToLens(
            capToken.scope,
            capToken.scope.access,
            { sensitivityLattice }
          );
          const combined =
            namedLens && scopeLens
              ? composeLenses(namedLens, scopeLens)
              : (scopeLens ?? namedLens);

          if (combined) {
            materializationCapLenses.set(entry.capabilityCid, combined);
          }
        }
      }
    }

    setActiveMaterializeCapLenses(
      materializationCapLenses.size > 0 ? materializationCapLenses : null
    );
    try {
      return ingestDecodedPayloadsSync(
        decodedPayloads,
        importOptions,
        candidateCapabilities,
        incomingMaskedKeys
      );
    } finally {
      setActiveMaterializeCapLenses(null);
    }
  };

  return ingestDecodedPayloads;
};
