import {
  aesGcmHkdf,
  decodeAeadParams,
  encodeInjectiveFields,
  isAllZero,
  randomBytes,
  signEd25519,
  toBase64Url,
  toBytes,
  verifyEd25519,
} from './crypto';
import {
  isNonNegInt,
  isObj,
  resolveScopeGraph,
  unwrapEpochKey,
} from './epochs';
import { collectAncestorEpochIds } from './ratchet-geometry';
import type {
  DeviceIdentity,
  E2eeEpochMember,
  EncryptedEnvelope,
  EnvelopeBase,
  EnvelopeKind,
  KeyEpochId,
  KeyEpochRecord,
  UnreadableEnvelopeReason,
  VerifiedKeyEpochGraph,
} from './types';

const DOMAIN = 'doc-envelope-v3';
const DOMAIN_SIG = 'doc-envelope-sig-v3';
const KINDS = new Set<unknown>(['inc', 'signal', 'snap', 'snap-chunk']);
const TEXTS = [
  'ciphertext',
  'docId',
  'epochId',
  'iv',
  'salt',
  'sig',
  'spaceId',
  'writerDeviceId',
] as const;

const isBase = (value: unknown): value is EnvelopeBase =>
  isObj(value) &&
  isNonNegInt(value.revision) &&
  typeof value.digest === 'string';
/** Whether something from outside has the form of an envelope. Its version can still be another one. */
export const isEnvelope = (value: unknown): value is EncryptedEnvelope =>
  isObj(value) &&
  KINDS.has(value.kind) &&
  TEXTS.every((key) => typeof value[key] === 'string' && value[key] !== '') &&
  (value.base === undefined || isBase(value.base));

type Unsigned = Omit<EncryptedEnvelope, 'sig'>;
const contextOf = (envelope: Omit<Unsigned, 'ciphertext'>) =>
  encodeInjectiveFields([
    DOMAIN,
    envelope.spaceId,
    envelope.docId,
    envelope.epochId,
    envelope.kind,
    envelope.writerDeviceId,
  ]);
const signedPart = (envelope: Unsigned) =>
  encodeInjectiveFields([
    DOMAIN_SIG,
    envelope.spaceId,
    envelope.docId,
    envelope.epochId,
    envelope.kind,
    envelope.writerDeviceId,
    envelope.base ? String(envelope.base.revision) : '',
    envelope.base?.digest ?? '',
    envelope.salt,
    envelope.iv,
    envelope.ciphertext,
  ]);

/** Seals and signs bytes for the members of an epoch. */
export async function encryptEnvelope({
  base,
  docId,
  epochId,
  epochKey,
  identity,
  kind,
  plaintext,
  spaceId,
}: Readonly<{
  base?: EnvelopeBase | undefined;
  docId: string;
  epochId: KeyEpochId;
  epochKey: CryptoKey;
  identity: DeviceIdentity;
  kind: EnvelopeKind;
  plaintext: Uint8Array;
  spaceId: string;
}>): Promise<EncryptedEnvelope> {
  const iv = randomBytes(12);
  const salt = randomBytes(16);
  if (isAllZero(salt)) salt[0] = 1;
  const open = {
    ...(base && { base: { digest: base.digest, revision: base.revision } }),
    docId,
    epochId,
    iv: toBase64Url(iv),
    kind,
    salt: toBase64Url(salt),
    spaceId,
    version: 3 as const,
    writerDeviceId: identity.deviceId,
  };
  const sealed = await aesGcmHkdf(
    'encrypt',
    epochKey,
    contextOf(open),
    salt,
    iv,
    toBytes(plaintext)
  );
  const unsigned = { ...open, ciphertext: toBase64Url(sealed) };
  const { privateKey } = identity.signingKeyPair;
  return {
    ...unsigned,
    sig: await signEd25519(privateKey, signedPart(unsigned)),
  };
}

/** The last number in the log that an envelope of this writer and this epoch can have. */
function lastNumber(
  writer: string,
  { epochId }: KeyEpochRecord,
  graph: VerifiedKeyEpochGraph
): number {
  const { convergedMembers, epochs, excludedEpochIds, membersByEpochId } =
    graph;
  const byId = new Map(epochs.map((epoch) => [epoch.epochId, epoch]));
  const ancestors = collectAncestorEpochIds([epochId], byId);
  const canWrite = (members: readonly E2eeEpochMember[] = []) =>
    members.some(
      ({ deviceId, role }) => deviceId === writer && role !== 'read'
    );
  const couldWriteIn = (id: KeyEpochId) => canWrite(membersByEpochId.get(id));

  let last = Number.POSITIVE_INFINITY;
  for (const { epochId: id, ops, parentEpochIds, revokedCutoff } of epochs) {
    if (ancestors.has(id) || excludedEpochIds.has(id) || couldWriteIn(id)) {
      continue;
    }
    const isNamed = ops.some(
      (op) =>
        (op.kind === 'revoke' && op.deviceId === writer) ||
        (op.kind === 'set-role' && op.deviceId === writer && op.role === 'read')
    );
    const parents = parentEpochIds.filter(
      (parent) => !excludedEpochIds.has(parent)
    );
    // The epoch after which this device could not write any more. Those that follow say nothing new.
    if (isNamed || (parents.length && parents.every(couldWriteIn))) {
      const cutoff =
        revokedCutoff && Object.hasOwn(revokedCutoff, writer)
          ? revokedCutoff[writer]
          : 0;
      last = Math.min(last, cutoff ?? 0);
    }
  }
  return last === Number.POSITIVE_INFINITY && !canWrite(convergedMembers)
    ? 0
    : last;
}

type Refusal<Reason extends UnreadableEnvelopeReason> = Readonly<{
  ok: false;
  reason: Reason;
}>;
const refuse = <Reason extends UnreadableEnvelopeReason>(reason: Reason) => ({
  ok: false as const,
  reason,
});
/** Checks who wrote an envelope, and that they could at the time. It needs no key, so a relay can do it too. */
export async function verifyEnvelope(
  envelope: EncryptedEnvelope,
  graph: VerifiedKeyEpochGraph
): Promise<
  | Readonly<{
      epoch: KeyEpochRecord;
      /** The last number in the log that it can have. */
      last: number;
      ok: true;
      sealed: ReturnType<typeof decodeAeadParams>;
    }>
  | Refusal<
      | 'invalid-signature'
      | 'key-pending'
      | 'unauthorized'
      | 'unsupported-version'
    >
> {
  if (envelope.version !== 3) return refuse('unsupported-version');
  const { epochId, sig, writerDeviceId } = envelope;
  const epoch = graph.epochs.find((each) => each.epochId === epochId);
  if (!epoch) return refuse('key-pending');
  const writer = graph.membersByEpochId
    .get(epochId)
    ?.find(({ deviceId }) => deviceId === writerDeviceId);
  if (
    graph.excludedEpochIds.has(epochId) ||
    !writer ||
    writer.role === 'read'
  ) {
    return refuse('unauthorized');
  }
  let sealed: ReturnType<typeof decodeAeadParams>;
  try {
    sealed = decodeAeadParams(envelope.iv, envelope.salt, envelope.ciphertext);
  } catch {
    return refuse('invalid-signature');
  }
  const { signingPublicKey } = writer;
  if (!(await verifyEd25519(signingPublicKey, sig, signedPart(envelope)))) {
    return refuse('invalid-signature');
  }
  const last = lastNumber(writerDeviceId, epoch, graph);
  return { epoch, last, ok: true, sealed };
}

/** Opens an envelope, if this device has the key and its writer could write at the time. */
export async function decryptEnvelope(
  options: Readonly<{
    envelope: EncryptedEnvelope;
    /** Saves the work of finding it, for a caller that keeps it. */
    epochKey?: CryptoKey | undefined;
    epochs?: readonly KeyEpochRecord[];
    expectedDocId: string;
    expectedSpaceId: string;
    identity: DeviceIdentity;
    /** Its number in the log. An envelope of a device that cannot write any more needs one. */
    seq?: number | undefined;
    trustedGenesisEpochId?: KeyEpochId;
    verifiedGraph?: VerifiedKeyEpochGraph;
  }>
): Promise<
  | Readonly<{ ok: true; plaintext: Uint8Array }>
  | Refusal<UnreadableEnvelopeReason>
> {
  const { envelope, expectedDocId, expectedSpaceId, identity } = options;
  if (
    envelope.docId !== expectedDocId ||
    envelope.spaceId !== expectedSpaceId
  ) {
    return refuse('unauthorized');
  }
  const [isKnown, graph] = await resolveScopeGraph(
    expectedSpaceId,
    expectedDocId,
    options.verifiedGraph,
    options.epochs,
    options.trustedGenesisEpochId
  );
  if (!isKnown) return refuse(graph);
  const checked = await verifyEnvelope(envelope, graph);
  if (!checked.ok) return checked;
  const { epoch, last, sealed } = checked;
  if ((options.seq ?? Number.POSITIVE_INFINITY) > last) {
    return refuse('stale-epoch');
  }
  let { epochKey } = options;
  if (!epochKey) {
    const found = await unwrapEpochKey(epoch, identity, {
      expectedDocId,
      expectedSpaceId,
      verifiedGraph: graph,
    });
    if (!found.ok) return refuse(found.reason);
    ({ epochKey } = found);
  }
  const [iv, salt, ciphertext] = sealed;
  try {
    const plaintext = await aesGcmHkdf(
      'decrypt',
      epochKey,
      contextOf(envelope),
      salt,
      iv,
      ciphertext
    );
    return { ok: true, plaintext };
  } catch {
    return refuse('invalid-ciphertext');
  }
}
