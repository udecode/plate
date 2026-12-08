import {
  type DidKey,
  encodeInjectiveFields,
  isValidDidKey,
  signEd25519Bytes,
  type SigningInput,
  verifyEd25519ByDid,
} from './did-key';
import { isPlainObject } from './json';

const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;
const PROVENANCE_ACTOR_KINDS = new Set<ProvenanceActorKind>([
  'agent',
  'human',
  'system',
  'tool',
]);
const PROVENANCE_KEYS = new Set([
  'actions',
  'actorKind',
  'assertionHash',
  'ingredients',
  'model',
  'tool',
]);
const MAX_PROVENANCE_LIST = 32;
const MAX_PROVENANCE_STRING = 256;
const DOMAIN_ENTRY_SIG = 'sync-provenance-v1:entry';
const DOMAIN_BASE_ATTESTATION = 'sync-provenance-v1:base-attestation';

/** Actor category for C2PA-shaped commit provenance assertions. */
export type ProvenanceActorKind = 'agent' | 'human' | 'system' | 'tool';

/** C2PA-shaped provenance assertion authenticated inside `OplogEntry.contentHash`. */
export type CommitProvenance = Readonly<{
  actions?: readonly string[];
  actorKind: ProvenanceActorKind;
  assertionHash?: string;
  ingredients?: readonly string[];
  model?: string;
  tool?: string;
}>;

/** Signed attestation binding a snapshot or shallow checkpoint base to a trusted principal. */
export type OplogBaseAttestation = Readonly<{
  baseHash: string;
  capabilityCid?: string;
  schema: string;
  shallowBaseVvHash?: string;
  shallowRecordCrdtHash?: string;
  shallowRootHashes?: readonly string[];
  signature: string;
  signer: DidKey;
  version: 1;
}>;

/** Verified human-vs-AI provenance count breakdown (counts verified entries separately from unverified/invalid). */
export type ProvenanceAttributionSummary = Readonly<{
  invalid: number;
  unverified: number;
  verifiedAgent: number;
  verifiedHuman: number;
  verifiedSystem: number;
  verifiedTool: number;
}>;

const isBoundedNonEmptyString = (
  value: unknown,
  maxLength = MAX_PROVENANCE_STRING
): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= maxLength &&
  !value.includes('\0');

/** Runtime type guard for `ProvenanceActorKind`. */
export const isValidProvenanceActorKind = (
  value: unknown
): value is ProvenanceActorKind =>
  typeof value === 'string' &&
  PROVENANCE_ACTOR_KINDS.has(value as ProvenanceActorKind);

/** Validates and freezes a `CommitProvenance` assertion, or returns `null`. */
export const normalizeCommitProvenance = (
  value: unknown
): CommitProvenance | null => {
  if (!isPlainObject(value) || Object.getOwnPropertySymbols(value).length > 0) {
    return null;
  }
  for (const key of Object.keys(value)) {
    if (!PROVENANCE_KEYS.has(key)) return null;
  }
  if (!isValidProvenanceActorKind(value.actorKind)) return null;

  let actions: readonly string[] | undefined;

  if (value.actions !== undefined) {
    if (
      !Array.isArray(value.actions) ||
      value.actions.length === 0 ||
      value.actions.length > MAX_PROVENANCE_LIST
    ) {
      return null;
    }
    const list: string[] = [];
    const seen = new Set<string>();

    for (const item of value.actions) {
      if (!isBoundedNonEmptyString(item, 128) || seen.has(item)) return null;
      seen.add(item);
      list.push(item);
    }
    actions = Object.freeze(list);
  }

  let assertionHash: string | undefined;

  if (value.assertionHash !== undefined) {
    if (
      typeof value.assertionHash !== 'string' ||
      !SHA256_HEX_PATTERN.test(value.assertionHash)
    ) {
      return null;
    }
    ({ assertionHash } = value);
  }

  let ingredients: readonly string[] | undefined;

  if (value.ingredients !== undefined) {
    if (
      !Array.isArray(value.ingredients) ||
      value.ingredients.length === 0 ||
      value.ingredients.length > MAX_PROVENANCE_LIST
    ) {
      return null;
    }
    const list: string[] = [];
    const seen = new Set<string>();

    for (const item of value.ingredients) {
      if (!isBoundedNonEmptyString(item) || seen.has(item)) return null;
      seen.add(item);
      list.push(item);
    }
    ingredients = Object.freeze(list);
  }

  let model: string | undefined;

  if (value.model !== undefined) {
    if (!isBoundedNonEmptyString(value.model)) return null;
    ({ model } = value);
  }

  let tool: string | undefined;

  if (value.tool !== undefined) {
    if (!isBoundedNonEmptyString(value.tool)) return null;
    ({ tool } = value);
  }

  return Object.freeze({
    ...(actions !== undefined ? { actions } : {}),
    actorKind: value.actorKind,
    ...(assertionHash !== undefined ? { assertionHash } : {}),
    ...(ingredients !== undefined ? { ingredients } : {}),
    ...(model !== undefined ? { model } : {}),
    ...(tool !== undefined ? { tool } : {}),
  });
};

/** Domain-separated payload signed for one `OplogEntry`. */
const oplogEntrySignaturePayload = (
  docId: string,
  schema: string,
  contentHash: string,
  signer: DidKey,
  capabilityCid?: string
): Uint8Array<ArrayBuffer> =>
  encodeInjectiveFields([
    DOMAIN_ENTRY_SIG,
    docId,
    schema,
    contentHash,
    signer,
    capabilityCid ?? '',
  ]);

/** Signs an `OplogEntry`'s canonical content hash, document ID, schema, signer, and capability CID. */
export const signOplogEntryHash = (
  signer: SigningInput,
  params: Readonly<{
    capabilityCid?: string;
    contentHash: string;
    docId: string;
    schema: string;
    signerDid: DidKey;
  }>
): Promise<string> =>
  signEd25519Bytes(
    signer,
    oplogEntrySignaturePayload(
      params.docId,
      params.schema,
      params.contentHash,
      params.signerDid,
      params.capabilityCid
    )
  );

/** Verifies an `OplogEntry`'s Ed25519 signature. */
export const verifyOplogEntryHash = (
  params: Readonly<{
    capabilityCid?: string;
    contentHash: string;
    docId: string;
    schema: string;
    signature: string;
    signer: DidKey;
  }>
): Promise<boolean> =>
  verifyEd25519ByDid(
    params.signer,
    params.signature,
    oplogEntrySignaturePayload(
      params.docId,
      params.schema,
      params.contentHash,
      params.signer,
      params.capabilityCid
    )
  );

/** Domain-separated payload signed for a snapshot / shallow-snapshot base attestation. */
const baseAttestationPayload = (
  docId: string,
  attestation: Omit<OplogBaseAttestation, 'signature'>
): Uint8Array<ArrayBuffer> =>
  encodeInjectiveFields([
    DOMAIN_BASE_ATTESTATION,
    docId,
    attestation.schema,
    attestation.baseHash,
    attestation.signer,
    attestation.capabilityCid ?? '',
    attestation.shallowBaseVvHash ?? '',
    attestation.shallowRecordCrdtHash ?? '',
    (attestation.shallowRootHashes ?? []).join(','),
  ]);

/** Validates and freezes a wire `OplogBaseAttestation`, or returns `null`. */
export const normalizeBaseAttestation = (
  value: unknown
): OplogBaseAttestation | null => {
  if (!isPlainObject(value) || value.version !== 1) return null;
  if (
    typeof value.baseHash !== 'string' ||
    !SHA256_HEX_PATTERN.test(value.baseHash) ||
    typeof value.schema !== 'string' ||
    value.schema.length === 0 ||
    !isValidDidKey(value.signer) ||
    typeof value.signature !== 'string' ||
    value.signature.length === 0
  ) {
    return null;
  }
  if (
    value.capabilityCid !== undefined &&
    (typeof value.capabilityCid !== 'string' ||
      !SHA256_HEX_PATTERN.test(value.capabilityCid))
  ) {
    return null;
  }
  if (
    value.shallowBaseVvHash !== undefined &&
    (typeof value.shallowBaseVvHash !== 'string' ||
      !SHA256_HEX_PATTERN.test(value.shallowBaseVvHash))
  ) {
    return null;
  }
  if (
    value.shallowRecordCrdtHash !== undefined &&
    (typeof value.shallowRecordCrdtHash !== 'string' ||
      !SHA256_HEX_PATTERN.test(value.shallowRecordCrdtHash))
  ) {
    return null;
  }
  let shallowRootHashes: readonly string[] | undefined;

  if (value.shallowRootHashes !== undefined) {
    if (
      !Array.isArray(value.shallowRootHashes) ||
      !value.shallowRootHashes.every(
        (h): h is string => typeof h === 'string' && SHA256_HEX_PATTERN.test(h)
      )
    ) {
      return null;
    }
    shallowRootHashes = Object.freeze([...value.shallowRootHashes]);
  }

  return Object.freeze({
    baseHash: value.baseHash,
    ...(value.capabilityCid !== undefined
      ? { capabilityCid: value.capabilityCid }
      : {}),
    schema: value.schema,
    ...(value.shallowBaseVvHash !== undefined
      ? { shallowBaseVvHash: value.shallowBaseVvHash }
      : {}),
    ...(value.shallowRecordCrdtHash !== undefined
      ? { shallowRecordCrdtHash: value.shallowRecordCrdtHash }
      : {}),
    ...(shallowRootHashes !== undefined ? { shallowRootHashes } : {}),
    signature: value.signature,
    signer: value.signer,
    version: 1 as const,
  });
};

/** Signs a snapshot / shallow-snapshot base attestation. */
export const signBaseAttestation = async (
  signer: SigningInput,
  docId: string,
  unsigned: Omit<OplogBaseAttestation, 'signature' | 'version'>
): Promise<OplogBaseAttestation> => {
  const body = { ...unsigned, version: 1 as const };
  const signature = await signEd25519Bytes(
    signer,
    baseAttestationPayload(docId, body)
  );

  return Object.freeze({
    ...body,
    signature,
  });
};

/** Verifies a snapshot / shallow-snapshot base attestation signature. */
export const verifyBaseAttestation = (
  docId: string,
  attestation: OplogBaseAttestation
): Promise<boolean> => {
  const { signature, ...unsigned } = attestation;

  return verifyEd25519ByDid(
    attestation.signer,
    signature,
    baseAttestationPayload(docId, unsigned)
  );
};
