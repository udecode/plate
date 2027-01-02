import {
  base64UrlToBytes,
  isAllZero,
  sha256Hex,
  encodeInjectiveFields,
  bytesToBase64Url,
  randomBytes,
  signEd25519,
  verifyEd25519,
  importX25519PublicKey,
  timingSafeEqualStrings,
  hexToBytes,
  hkdfDeriveBits,
  TEXT_ENCODER,
} from './crypto';

/** Maximum lifetime in milliseconds (5 minutes) permitted for a signed device pairing offer. */
export const MAX_PAIRING_TTL_MS = 5 * 60 * 1000;

/** Public identity keys and metadata advertised by a device participating in E2EE pairing. */
export interface E2eePublicDeviceDescriptor {
  readonly agreementPublicKey: string;
  readonly deviceId: string;
  readonly label?: string;
  readonly signingPublicKey: string;
}

/** Time-bounded, Ed25519-signed pairing offer encoding space, manifest hash, and QR URI. */
export interface PairingOffer {
  readonly createdAt: number;
  readonly docManifestHash: string;
  readonly expiresAt: number;
  readonly initiator: E2eePublicDeviceDescriptor;
  readonly mailboxId: string;
  readonly nonce: string;
  readonly qrUri: string;
  readonly sig: string;
  readonly spaceId: string;
  readonly version: 1;
}

/** Signed SHA-256 commitment sent by the responder before seeing the initiator's ephemeral key. */
export interface PairingCommitment {
  readonly commitmentSha256: string;
  readonly createdAt: number;
  readonly nonce: string;
  readonly responder: E2eePublicDeviceDescriptor;
  readonly sig: string;
  readonly spaceId: string;
  readonly version: 1;
}

/** Signed ephemeral X25519 public key reveal exchanged during commit-then-reveal pairing. */
export interface PairingReveal {
  readonly ephemeralPublicKey: string;
  readonly nonce: string;
  readonly role: 'initiator' | 'responder';
  readonly senderDeviceId: string;
  readonly sig: string;
  readonly spaceId: string;
  readonly version: 1;
}

/** Single emoji symbol and accessible label from the 64-entry SAS verification table. */
export interface SasEmoji {
  readonly emoji: string;
  readonly label: string;
}

/** Out-of-band Short Authentication String outputs bound to a verified pairing transcript. */
export interface PairingSasResult {
  readonly digits: string;
  readonly emojis: readonly SasEmoji[];
  readonly transcriptSha256: string;
}

/** Matrix-aligned 64-entry emoji table indexed by 6-bit slices of the derived SAS bytes. */
export const SAS_EMOJI_TABLE: readonly SasEmoji[] = [
  { emoji: '🐶', label: 'Dog' },
  { emoji: '🐱', label: 'Cat' },
  { emoji: '🦁', label: 'Lion' },
  { emoji: '🐎', label: 'Horse' },
  { emoji: '🦄', label: 'Unicorn' },
  { emoji: '🐷', label: 'Pig' },
  { emoji: '🐘', label: 'Elephant' },
  { emoji: '🐇', label: 'Rabbit' },
  { emoji: '🐼', label: 'Panda' },
  { emoji: '🐓', label: 'Rooster' },
  { emoji: '🐧', label: 'Penguin' },
  { emoji: '🐢', label: 'Turtle' },
  { emoji: '🐟', label: 'Fish' },
  { emoji: '🐙', label: 'Octopus' },
  { emoji: '🦋', label: 'Butterfly' },
  { emoji: '🌷', label: 'Flower' },
  { emoji: '🌳', label: 'Tree' },
  { emoji: '🌵', label: 'Cactus' },
  { emoji: '🍄', label: 'Mushroom' },
  { emoji: '🌏', label: 'Globe' },
  { emoji: '🌙', label: 'Moon' },
  { emoji: '☁️', label: 'Cloud' },
  { emoji: '🔥', label: 'Fire' },
  { emoji: '🍌', label: 'Banana' },
  { emoji: '🍎', label: 'Apple' },
  { emoji: '🍓', label: 'Strawberry' },
  { emoji: '🌽', label: 'Corn' },
  { emoji: '🍕', label: 'Pizza' },
  { emoji: '🎂', label: 'Cake' },
  { emoji: '❤️', label: 'Heart' },
  { emoji: '😀', label: 'Smiley' },
  { emoji: '🤖', label: 'Robot' },
  { emoji: '🎩', label: 'Hat' },
  { emoji: '👓', label: 'Glasses' },
  { emoji: '🔧', label: 'Spanner' },
  { emoji: '🎅', label: 'Santa' },
  { emoji: '👍', label: 'Thumbs Up' },
  { emoji: '☂️', label: 'Umbrella' },
  { emoji: '⌛', label: 'Hourglass' },
  { emoji: '⏰', label: 'Clock' },
  { emoji: '🎁', label: 'Gift' },
  { emoji: '💡', label: 'Light Bulb' },
  { emoji: '📕', label: 'Book' },
  { emoji: '✏️', label: 'Pencil' },
  { emoji: '📎', label: 'Paperclip' },
  { emoji: '✂️', label: 'Scissors' },
  { emoji: '🔒', label: 'Lock' },
  { emoji: '🔑', label: 'Key' },
  { emoji: '🔨', label: 'Hammer' },
  { emoji: '☎️', label: 'Telephone' },
  { emoji: '🏁', label: 'Flag' },
  { emoji: '🚂', label: 'Train' },
  { emoji: '🚲', label: 'Bicycle' },
  { emoji: '✈️', label: 'Aeroplane' },
  { emoji: '🚀', label: 'Rocket' },
  { emoji: '🏆', label: 'Trophy' },
  { emoji: '⚽', label: 'Ball' },
  { emoji: '🎸', label: 'Guitar' },
  { emoji: '🎺', label: 'Trumpet' },
  { emoji: '🔔', label: 'Bell' },
  { emoji: '⚓', label: 'Anchor' },
  { emoji: '🎧', label: 'Headphones' },
  { emoji: '📁', label: 'Folder' },
  { emoji: '📌', label: 'Pin' },
];

function isValidDeviceDescriptor(device: E2eePublicDeviceDescriptor): boolean {
  if (
    !device ||
    typeof device.deviceId !== 'string' ||
    device.deviceId.length === 0 ||
    device.deviceId.includes('|')
  ) {
    return false;
  }
  const sign = base64UrlToBytes(device.signingPublicKey);
  const agree = base64UrlToBytes(device.agreementPublicKey);
  return (
    sign !== null &&
    sign.byteLength === 32 &&
    agree !== null &&
    agree.byteLength === 32 &&
    !isAllZero(agree)
  );
}

/** Computes a deterministic SHA-256 digest over a deduplicated, sorted set of document IDs. */
export async function computeDocManifestHash(
  docIds: readonly string[]
): Promise<string> {
  const sorted = [...new Set(docIds.filter((id) => id.length > 0))].sort();
  if (sorted.length === 0) {
    throw new Error('At least one non-empty docId is required');
  }
  return sha256Hex(encodeInjectiveFields(['e2ee-doc-manifest-v1', ...sorted]));
}

/** Derives an opaque rendezvous mailbox identifier from a base64url pairing secret. */
export async function derivePairingMailboxId(
  pairingSecret: string
): Promise<string> {
  const raw = base64UrlToBytes(pairingSecret);
  if (!raw || raw.byteLength < 16) {
    throw new Error(
      'pairingSecret must be at least 16 base64url-encoded bytes'
    );
  }
  return sha256Hex(
    encodeInjectiveFields(['e2ee-pair-mailbox-v1', pairingSecret])
  );
}

function encodePairingOfferForSig(fields: {
  createdAt: number;
  docManifestHash: string;
  expiresAt: number;
  initiator: E2eePublicDeviceDescriptor;
  mailboxId: string;
  nonce: string;
  spaceId: string;
}): Uint8Array {
  return encodeInjectiveFields([
    'e2ee-pair-offer-v1',
    fields.spaceId,
    fields.docManifestHash,
    fields.mailboxId,
    fields.nonce,
    fields.initiator.deviceId,
    fields.initiator.signingPublicKey,
    fields.initiator.agreementPublicKey,
    String(fields.createdAt),
    String(fields.expiresAt),
  ]);
}

/** Creates an Ed25519-signed pairing offer and compact QR URI bound to a space and doc manifest. */
export async function createPairingOffer(options: {
  docIds: readonly string[];
  initiator: E2eePublicDeviceDescriptor;
  initiatorSigningPrivateKey: CryptoKey;
  nonce?: string;
  nowMs?: number;
  pairingSecret?: string;
  spaceId: string;
  ttlMs?: number;
}): Promise<Readonly<{ offer: PairingOffer; pairingSecret: string }>> {
  if (!options.spaceId || options.spaceId.includes('|')) {
    throw new Error('Invalid spaceId for pairing offer');
  }
  if (!isValidDeviceDescriptor(options.initiator)) {
    throw new Error('Invalid initiator device descriptor');
  }
  const ttlMs = options.ttlMs ?? MAX_PAIRING_TTL_MS;
  if (!Number.isInteger(ttlMs) || ttlMs < 1000 || ttlMs > MAX_PAIRING_TTL_MS) {
    throw new Error(
      `Pairing TTL must be between 1000 and ${MAX_PAIRING_TTL_MS} ms`
    );
  }
  const createdAt = options.nowMs ?? Date.now();
  const expiresAt = createdAt + ttlMs;
  const nonce = options.nonce ?? bytesToBase64Url(randomBytes(16));
  if ((base64UrlToBytes(nonce)?.byteLength ?? 0) < 16) {
    throw new Error('Pairing nonce must be at least 16 base64url bytes');
  }
  const pairingSecret =
    options.pairingSecret ?? bytesToBase64Url(randomBytes(32));
  const [mailboxId, docManifestHash] = await Promise.all([
    derivePairingMailboxId(pairingSecret),
    computeDocManifestHash(options.docIds),
  ]);
  const sig = await signEd25519(
    options.initiatorSigningPrivateKey,
    encodePairingOfferForSig({
      createdAt,
      docManifestHash,
      expiresAt,
      initiator: options.initiator,
      mailboxId,
      nonce,
      spaceId: options.spaceId,
    })
  );
  // Fixed-size compact pipe-delimited URI (fits well within QR Version 12-14 EC-M)
  const qrUri = [
    'e2ee-pair:1',
    options.spaceId,
    pairingSecret,
    nonce,
    docManifestHash,
    options.initiator.deviceId,
    options.initiator.signingPublicKey,
    options.initiator.agreementPublicKey,
    String(createdAt),
    String(expiresAt),
    sig,
  ].join('|');

  return {
    offer: {
      createdAt,
      docManifestHash,
      expiresAt,
      initiator: {
        agreementPublicKey: options.initiator.agreementPublicKey,
        deviceId: options.initiator.deviceId,
        label: options.initiator.label,
        signingPublicKey: options.initiator.signingPublicKey,
      },
      mailboxId,
      nonce,
      qrUri,
      sig,
      spaceId: options.spaceId,
      version: 1,
    },
    pairingSecret,
  };
}

/** Parses a compact QR pairing URI or JSON offer, checking fields, expiry, and Ed25519 signature. */
export async function parseAndVerifyPairingOffer(
  raw: string,
  nowMs: number = Date.now()
): Promise<
  | Readonly<{ offer: PairingOffer; ok: true; pairingSecret?: string }>
  | Readonly<{
      ok: false;
      reason:
        | 'expired'
        | 'invalid-field'
        | 'invalid-format'
        | 'invalid-signature';
    }>
> {
  const trimmed = raw.trim();
  let offer: PairingOffer;
  let pairingSecret: string | undefined;

  if (trimmed.startsWith('e2ee-pair:1|')) {
    const parts = trimmed.split('|');
    if (parts.length !== 11) {
      return { ok: false, reason: 'invalid-format' };
    }
    const [
      ,
      spaceId,
      secret,
      nonce,
      docManifestHash,
      deviceId,
      signingPublicKey,
      agreementPublicKey,
      createdAtRaw,
      expiresAtRaw,
      sig,
    ] = parts as [
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      string,
    ];
    const createdAt = Number(createdAtRaw);
    const expiresAt = Number(expiresAtRaw);
    if (
      !Number.isSafeInteger(createdAt) ||
      !Number.isSafeInteger(expiresAt) ||
      !spaceId ||
      !/^[0-9a-f]{64}$/.test(docManifestHash) ||
      (base64UrlToBytes(secret)?.byteLength ?? 0) < 16
    ) {
      return { ok: false, reason: 'invalid-field' };
    }
    const mailboxId = await derivePairingMailboxId(secret);
    pairingSecret = secret;
    offer = {
      createdAt,
      docManifestHash,
      expiresAt,
      initiator: { agreementPublicKey, deviceId, signingPublicKey },
      mailboxId,
      nonce,
      qrUri: trimmed,
      sig,
      spaceId,
      version: 1,
    };
  } else {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return { ok: false, reason: 'invalid-format' };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, reason: 'invalid-format' };
    }
    const rec = parsed as Record<string, unknown>;
    if (
      rec.version !== 1 ||
      typeof rec.spaceId !== 'string' ||
      rec.spaceId.length === 0 ||
      rec.spaceId.includes('|') ||
      typeof rec.docManifestHash !== 'string' ||
      typeof rec.mailboxId !== 'string' ||
      typeof rec.nonce !== 'string' ||
      typeof rec.sig !== 'string' ||
      typeof rec.createdAt !== 'number' ||
      typeof rec.expiresAt !== 'number' ||
      !rec.initiator ||
      typeof rec.initiator !== 'object'
    ) {
      return { ok: false, reason: 'invalid-field' };
    }
    offer = rec as unknown as PairingOffer;
  }

  if (
    !isValidDeviceDescriptor(offer.initiator) ||
    !/^[0-9a-f]{64}$/.test(offer.docManifestHash) ||
    !/^[0-9a-f]{64}$/.test(offer.mailboxId) ||
    (base64UrlToBytes(offer.nonce)?.byteLength ?? 0) < 16 ||
    offer.expiresAt <= offer.createdAt ||
    offer.expiresAt - offer.createdAt > MAX_PAIRING_TTL_MS
  ) {
    return { ok: false, reason: 'invalid-field' };
  }
  if (nowMs >= offer.expiresAt) {
    return { ok: false, reason: 'expired' };
  }
  const sigOk = await verifyEd25519(
    offer.initiator.signingPublicKey,
    encodePairingOfferForSig(offer),
    offer.sig
  );
  if (!sigOk) {
    return { ok: false, reason: 'invalid-signature' };
  }
  return pairingSecret
    ? { offer, ok: true, pairingSecret }
    : { offer, ok: true };
}

/** Generates a single-use non-extractable X25519 key pair for pairing or asymmetric wrapping. */
export async function generateEphemeralPairingKeyPair(): Promise<
  Readonly<{ privateKey: CryptoKey; publicKey: string }>
> {
  const kp = await crypto.subtle.generateKey('X25519', false, ['deriveBits']);
  if (!('publicKey' in kp)) {
    throw new Error('Expected X25519 key pair');
  }
  const rawPub = new Uint8Array(
    await crypto.subtle.exportKey('raw', kp.publicKey)
  );
  return {
    privateKey: kp.privateKey,
    publicKey: bytesToBase64Url(rawPub),
  };
}

async function computePairingCommitmentDigest(fields: {
  nonce: string;
  responder: E2eePublicDeviceDescriptor;
  responderEphemeralPublicKey: string;
  spaceId: string;
}): Promise<string> {
  return sha256Hex(
    encodeInjectiveFields([
      'e2ee-pair-commit-v1',
      fields.spaceId,
      fields.nonce,
      fields.responder.deviceId,
      fields.responder.signingPublicKey,
      fields.responder.agreementPublicKey,
      fields.responderEphemeralPublicKey,
    ])
  );
}

function encodePairingCommitmentForSig(fields: {
  commitmentSha256: string;
  createdAt: number;
  nonce: string;
  responder: E2eePublicDeviceDescriptor;
  spaceId: string;
}): Uint8Array {
  return encodeInjectiveFields([
    'e2ee-pair-commit-sig-v1',
    fields.spaceId,
    fields.nonce,
    fields.responder.deviceId,
    fields.responder.signingPublicKey,
    fields.responder.agreementPublicKey,
    fields.commitmentSha256,
    String(fields.createdAt),
  ]);
}

/** Signs the responder's SHA-256 commitment to its ephemeral X25519 public key. */
export async function createPairingCommitment(options: {
  nowMs?: number;
  offer: PairingOffer;
  responder: E2eePublicDeviceDescriptor;
  responderEphemeralPublicKey: string;
  responderSigningPrivateKey: CryptoKey;
}): Promise<PairingCommitment> {
  if (!isValidDeviceDescriptor(options.responder)) {
    throw new Error('Invalid responder device descriptor');
  }
  if (
    (base64UrlToBytes(options.responderEphemeralPublicKey)?.byteLength ?? 0) !==
    32
  ) {
    throw new Error('Invalid responder ephemeral X25519 public key');
  }
  const createdAt = options.nowMs ?? Date.now();
  const commitmentSha256 = await computePairingCommitmentDigest({
    nonce: options.offer.nonce,
    responder: options.responder,
    responderEphemeralPublicKey: options.responderEphemeralPublicKey,
    spaceId: options.offer.spaceId,
  });
  const sig = await signEd25519(
    options.responderSigningPrivateKey,
    encodePairingCommitmentForSig({
      commitmentSha256,
      createdAt,
      nonce: options.offer.nonce,
      responder: options.responder,
      spaceId: options.offer.spaceId,
    })
  );
  return {
    commitmentSha256,
    createdAt,
    nonce: options.offer.nonce,
    responder: {
      agreementPublicKey: options.responder.agreementPublicKey,
      deviceId: options.responder.deviceId,
      label: options.responder.label,
      signingPublicKey: options.responder.signingPublicKey,
    },
    sig,
    spaceId: options.offer.spaceId,
    version: 1,
  };
}

function encodePairingRevealForSig(fields: {
  ephemeralPublicKey: string;
  nonce: string;
  role: 'initiator' | 'responder';
  senderDeviceId: string;
  spaceId: string;
}): Uint8Array {
  return encodeInjectiveFields([
    'e2ee-pair-reveal-v1',
    fields.role,
    fields.spaceId,
    fields.nonce,
    fields.senderDeviceId,
    fields.ephemeralPublicKey,
  ]);
}

/** Signs an initiator or responder ephemeral X25519 public key reveal for the pairing transcript. */
export async function createPairingReveal(options: {
  ephemeralPublicKey: string;
  nonce: string;
  role: 'initiator' | 'responder';
  senderDeviceId: string;
  signingPrivateKey: CryptoKey;
  spaceId: string;
}): Promise<PairingReveal> {
  if ((base64UrlToBytes(options.ephemeralPublicKey)?.byteLength ?? 0) !== 32) {
    throw new Error('Invalid ephemeral X25519 public key');
  }
  const sig = await signEd25519(
    options.signingPrivateKey,
    encodePairingRevealForSig(options)
  );
  return {
    ephemeralPublicKey: options.ephemeralPublicKey,
    nonce: options.nonce,
    role: options.role,
    senderDeviceId: options.senderDeviceId,
    sig,
    spaceId: options.spaceId,
    version: 1,
  };
}

/** Computes a 32-byte X25519 shared secret and rejects invalid or low-order all-zero outputs. */
export async function deriveEphemeralSharedSecret(
  localEphemeralPrivateKey: CryptoKey,
  remoteEphemeralPublicKey: string
): Promise<Uint8Array> {
  const remoteKey = await importX25519PublicKey(remoteEphemeralPublicKey);
  if (!remoteKey) {
    throw new Error('Invalid remote ephemeral X25519 public key');
  }
  const bits = await crypto.subtle.deriveBits(
    { name: 'X25519', public: remoteKey },
    localEphemeralPrivateKey,
    256
  );
  const secret = new Uint8Array(bits);
  if (secret.byteLength !== 32 || isAllZero(secret)) {
    throw new Error('Invalid low-order X25519 shared secret');
  }
  return secret;
}

/**
 * Verifies reflection, signatures, and commit-then-reveal binding across the full
 * pairing transcript, then derives the 7-emoji and 6-digit SAS values via HKDF-SHA256.
 */
export async function derivePairingSas(options: {
  commitment: PairingCommitment;
  initiatorReveal: PairingReveal;
  offer: PairingOffer;
  responderReveal: PairingReveal;
  sharedSecret: Uint8Array;
}): Promise<
  | Readonly<{ ok: true; sas: PairingSasResult }>
  | Readonly<{
      ok: false;
      reason:
        | 'commitment-mismatch'
        | 'invalid-signature'
        | 'mismatched-transcript'
        | 'reflection';
    }>
> {
  const { commitment, initiatorReveal, offer, responderReveal, sharedSecret } =
    options;

  if (
    sharedSecret.byteLength !== 32 ||
    isAllZero(sharedSecret) ||
    !isValidDeviceDescriptor(offer.initiator) ||
    !isValidDeviceDescriptor(commitment.responder)
  ) {
    return { ok: false, reason: 'mismatched-transcript' };
  }

  // Reject self-reflection (same deviceId, identity key, or ephemeral key)
  if (
    offer.initiator.deviceId === commitment.responder.deviceId ||
    offer.initiator.signingPublicKey ===
      commitment.responder.signingPublicKey ||
    offer.initiator.agreementPublicKey ===
      commitment.responder.agreementPublicKey ||
    initiatorReveal.ephemeralPublicKey === responderReveal.ephemeralPublicKey
  ) {
    return { ok: false, reason: 'reflection' };
  }

  // Verify transcript coherence
  if (
    commitment.spaceId !== offer.spaceId ||
    commitment.nonce !== offer.nonce ||
    initiatorReveal.role !== 'initiator' ||
    responderReveal.role !== 'responder' ||
    initiatorReveal.spaceId !== offer.spaceId ||
    responderReveal.spaceId !== offer.spaceId ||
    initiatorReveal.nonce !== offer.nonce ||
    responderReveal.nonce !== offer.nonce ||
    initiatorReveal.senderDeviceId !== offer.initiator.deviceId ||
    responderReveal.senderDeviceId !== commitment.responder.deviceId
  ) {
    return { ok: false, reason: 'mismatched-transcript' };
  }

  // Verify all 4 Ed25519 signatures over canonical payloads
  const [offerSigOk, commitSigOk, initRevealSigOk, respRevealSigOk] =
    await Promise.all([
      verifyEd25519(
        offer.initiator.signingPublicKey,
        encodePairingOfferForSig(offer),
        offer.sig
      ),
      verifyEd25519(
        commitment.responder.signingPublicKey,
        encodePairingCommitmentForSig(commitment),
        commitment.sig
      ),
      verifyEd25519(
        offer.initiator.signingPublicKey,
        encodePairingRevealForSig(initiatorReveal),
        initiatorReveal.sig
      ),
      verifyEd25519(
        commitment.responder.signingPublicKey,
        encodePairingRevealForSig(responderReveal),
        responderReveal.sig
      ),
    ]);

  if (!offerSigOk || !commitSigOk || !initRevealSigOk || !respRevealSigOk) {
    return { ok: false, reason: 'invalid-signature' };
  }

  // Verify commit-then-reveal binding (responder committed before seeing initiator's ephemeral key)
  const expectedCommitment = await computePairingCommitmentDigest({
    nonce: offer.nonce,
    responder: commitment.responder,
    responderEphemeralPublicKey: responderReveal.ephemeralPublicKey,
    spaceId: offer.spaceId,
  });
  if (
    !timingSafeEqualStrings(expectedCommitment, commitment.commitmentSha256)
  ) {
    return { ok: false, reason: 'commitment-mismatch' };
  }

  // Transcript preserves distinct initiator vs responder roles and excludes mutable label
  const transcriptBytes = encodeInjectiveFields([
    'e2ee-pair-sas-transcript-v1',
    offer.spaceId,
    offer.docManifestHash,
    offer.nonce,
    offer.initiator.deviceId,
    offer.initiator.signingPublicKey,
    offer.initiator.agreementPublicKey,
    initiatorReveal.ephemeralPublicKey,
    commitment.responder.deviceId,
    commitment.responder.signingPublicKey,
    commitment.responder.agreementPublicKey,
    responderReveal.ephemeralPublicKey,
  ]);
  const transcriptSha256 = await sha256Hex(transcriptBytes);
  const transcriptHashBytes = hexToBytes(transcriptSha256);
  if (!transcriptHashBytes) {
    return { ok: false, reason: 'mismatched-transcript' };
  }
  // 9 bytes: 42 bits (7 emojis) + 20 bits (6 digits) + 10 spare
  const sasBytes = await hkdfDeriveBits(
    sharedSecret,
    transcriptHashBytes,
    TEXT_ENCODER.encode('e2ee-sas-v1'),
    72
  );

  // Extract 7 x 6-bit indices (42 bits) -> 7 Matrix-aligned emojis
  const emojis: SasEmoji[] = [];
  let bitPos = 0;
  for (let i = 0; i < 7; i++) {
    let val = 0;
    for (let b = 0; b < 6; b++) {
      const byteIdx = Math.floor(bitPos / 8);
      const shift = 7 - (bitPos % 8);
      val = (val << 1) | ((sasBytes[byteIdx] >>> shift) & 1);
      bitPos += 1;
    }
    emojis.push(SAS_EMOJI_TABLE[val]);
  }
  const rawNum =
    ((sasBytes[5] & 0x03) << 18) |
    (sasBytes[6] << 10) |
    (sasBytes[7] << 2) |
    (sasBytes[8] >>> 6);
  const sixDigits = String(rawNum % 1_000_000).padStart(6, '0');
  const digits = `${sixDigits.slice(0, 3)}-${sixDigits.slice(3)}`;

  return {
    ok: true,
    sas: { digits, emojis, transcriptSha256 },
  };
}
