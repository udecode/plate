import { canonicalJsonString } from '../../core/canonical-digest';
import {
  type DidKey,
  didKeyOf,
  encodeInjectiveFields,
  isValidDidKey,
  signEd25519Bytes,
  type SigningInput,
  verifyEd25519ByDid,
} from './did-key';
import { isPlainObject } from './json';
import { sha256HexSync } from './sha256';

const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;
const ZERO_GENESIS_HASH = '0'.repeat(64);
const DOMAIN_LINK = 'sync-hash-chain-v1:link';
const DOMAIN_LINK_SEAL = 'sync-hash-chain-v1:link-seal';
const DOMAIN_CHAIN_SEAL = 'sync-hash-chain-v1:seal';

/** Domain-separated Ed25519 seal over a `HashChainDigest` or `HashChainLink`. */
export type HashChainSeal = Readonly<{
  algorithm: 'Ed25519';
  signer: DidKey;
  value: string;
}>;

/** One link inside a deterministic SHA-256 `HashChainDigest`. */
export type HashChainLink<TPayload = unknown> = Readonly<{
  entryHash: string;
  payload: TPayload;
  payloadHash: string;
  prevHash: string;
  seal?: HashChainSeal;
  seq: number;
}>;

/** Verifiable deterministic SHA-256 hash chain for audit and discovery exports. */
export type HashChainDigest<TPayload = unknown> = Readonly<{
  count: number;
  domain: string;
  genesisHash: string;
  headHash: string;
  links: ReadonlyArray<HashChainLink<TPayload>>;
  seal?: HashChainSeal;
  subjectId: string;
  version: 1;
}>;

/** Options for `createHashChain`. */
export type CreateHashChainOptions = Readonly<{
  domain: string;
  genesisHash?: string;
  subjectId: string;
}>;

/** Streaming builder producing deterministic, optionally Ed25519-sealed `HashChainDigest` values. */
export type HashChainBuilder<TPayload = unknown> = Readonly<{
  append: (
    payload: TPayload,
    options?: Readonly<{ signer?: SigningInput }>
  ) => Promise<HashChainLink<TPayload>>;
  headHash: () => string;
  length: () => number;
  seal: (signer: SigningInput) => Promise<HashChainDigest<TPayload>>;
  snapshot: () => HashChainDigest<TPayload>;
}>;

/** Options for `verifyHashChain`. */
export type VerifyHashChainOptions = Readonly<{
  expectedDomain?: string;
  expectedGenesisHash?: string;
  expectedHeadHash?: string;
  expectedSealSigner?: DidKey;
  expectedSubjectId?: string;
  requireSeal?: boolean;
}>;

/** Discriminated verification result returned by `verifyHashChain`. */
export type HashChainVerificationResult =
  | Readonly<{
      count: number;
      genesisHash: string;
      headHash: string;
      ok: true;
      sealedBy?: DidKey;
    }>
  | Readonly<{
      brokenAtSeq?: number;
      ok: false;
      reason: string;
    }>;

const computeLinkHash = (
  domain: string,
  subjectId: string,
  seq: number,
  prevHash: string,
  payloadHash: string
): string =>
  sha256HexSync(
    encodeInjectiveFields([
      DOMAIN_LINK,
      domain,
      subjectId,
      String(seq),
      prevHash,
      payloadHash,
    ])
  );

const linkSealPayload = (
  domain: string,
  subjectId: string,
  seq: number,
  entryHash: string,
  signer: DidKey
): Uint8Array<ArrayBuffer> =>
  encodeInjectiveFields([
    DOMAIN_LINK_SEAL,
    domain,
    subjectId,
    String(seq),
    entryHash,
    signer,
  ]);

const chainSealPayload = (
  domain: string,
  subjectId: string,
  genesisHash: string,
  headHash: string,
  count: number,
  signer: DidKey
): Uint8Array<ArrayBuffer> =>
  encodeInjectiveFields([
    DOMAIN_CHAIN_SEAL,
    domain,
    subjectId,
    genesisHash,
    headHash,
    String(count),
    signer,
  ]);

const isValidSealShape = (value: unknown): value is HashChainSeal =>
  isPlainObject(value) &&
  value.algorithm === 'Ed25519' &&
  isValidDidKey(value.signer) &&
  typeof value.value === 'string' &&
  value.value.length > 0;

/**
 * Creates a serialized streaming SHA-256 hash-chain builder for verifiable audit
 * exports over oplogs, sync settlements, or arbitrary canonical payloads.
 */
export const createHashChain = <TPayload = unknown>(
  options: CreateHashChainOptions
): HashChainBuilder<TPayload> => {
  if (
    typeof options.domain !== 'string' ||
    options.domain.length === 0 ||
    options.domain.includes('\0')
  ) {
    throw new TypeError('HashChain domain must be a non-empty string.');
  }
  if (
    typeof options.subjectId !== 'string' ||
    options.subjectId.length === 0 ||
    options.subjectId.includes('\0')
  ) {
    throw new TypeError('HashChain subjectId must be a non-empty string.');
  }
  const genesisHash = options.genesisHash ?? ZERO_GENESIS_HASH;

  if (!SHA256_HEX_PATTERN.test(genesisHash)) {
    throw new TypeError('HashChain genesisHash must be a 64-char hex SHA-256.');
  }

  const links: Array<HashChainLink<TPayload>> = [];
  let head = genesisHash;
  let queue: Promise<void> = Promise.resolve();

  const enqueue = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work, work);

    queue = next.then(
      () => undefined,
      () => undefined
    );

    return next;
  };

  const snapshot = (): HashChainDigest<TPayload> =>
    Object.freeze({
      count: links.length,
      domain: options.domain,
      genesisHash,
      headHash: head,
      links: Object.freeze([...links]),
      subjectId: options.subjectId,
      version: 1 as const,
    });

  return Object.freeze({
    append: (payload, appendOptions) =>
      enqueue(async () => {
        const seq = links.length + 1;
        const prevHash = head;
        const payloadHash = sha256HexSync(canonicalJsonString(payload));
        const entryHash = computeLinkHash(
          options.domain,
          options.subjectId,
          seq,
          prevHash,
          payloadHash
        );
        let seal: HashChainSeal | undefined;

        if (appendOptions?.signer) {
          const signerDid = didKeyOf(appendOptions.signer);
          const value = await signEd25519Bytes(
            appendOptions.signer,
            linkSealPayload(
              options.domain,
              options.subjectId,
              seq,
              entryHash,
              signerDid
            )
          );

          seal = Object.freeze({
            algorithm: 'Ed25519' as const,
            signer: signerDid,
            value,
          });
        }

        const link: HashChainLink<TPayload> = Object.freeze({
          entryHash,
          payload,
          payloadHash,
          prevHash,
          ...(seal ? { seal } : {}),
          seq,
        });

        links.push(link);
        head = entryHash;

        return link;
      }),
    headHash: () => head,
    length: () => links.length,
    seal: (signer) =>
      enqueue(async () => {
        const snap = snapshot();
        const signerDid = didKeyOf(signer);
        const value = await signEd25519Bytes(
          signer,
          chainSealPayload(
            snap.domain,
            snap.subjectId,
            snap.genesisHash,
            snap.headHash,
            snap.count,
            signerDid
          )
        );

        return Object.freeze({
          ...snap,
          seal: Object.freeze({
            algorithm: 'Ed25519' as const,
            signer: signerDid,
            value,
          }),
        });
      }),
    snapshot,
  });
};

/**
 * Verifies every link hash, contiguous sequence number, payload digest, head
 * anchor, and optional Ed25519 link/chain seals in a `HashChainDigest`.
 */
export const verifyHashChain = async <TPayload = unknown>(
  chain: HashChainDigest<TPayload>,
  options: VerifyHashChainOptions = {}
): Promise<HashChainVerificationResult> => {
  if (
    !isPlainObject(chain) ||
    chain.version !== 1 ||
    typeof chain.domain !== 'string' ||
    chain.domain.length === 0 ||
    typeof chain.subjectId !== 'string' ||
    chain.subjectId.length === 0 ||
    typeof chain.genesisHash !== 'string' ||
    !SHA256_HEX_PATTERN.test(chain.genesisHash) ||
    typeof chain.headHash !== 'string' ||
    !SHA256_HEX_PATTERN.test(chain.headHash) ||
    !Array.isArray(chain.links) ||
    typeof chain.count !== 'number' ||
    !Number.isSafeInteger(chain.count) ||
    chain.count !== chain.links.length
  ) {
    return Object.freeze({
      ok: false as const,
      reason: 'Malformed HashChainDigest structure.',
    });
  }

  if (
    options.expectedDomain !== undefined &&
    chain.domain !== options.expectedDomain
  ) {
    return Object.freeze({
      ok: false as const,
      reason: `HashChain domain mismatch: expected "${options.expectedDomain}", got "${chain.domain}".`,
    });
  }
  if (
    options.expectedSubjectId !== undefined &&
    chain.subjectId !== options.expectedSubjectId
  ) {
    return Object.freeze({
      ok: false as const,
      reason: `HashChain subjectId mismatch: expected "${options.expectedSubjectId}", got "${chain.subjectId}".`,
    });
  }
  if (
    options.expectedGenesisHash !== undefined &&
    chain.genesisHash !== options.expectedGenesisHash
  ) {
    return Object.freeze({
      ok: false as const,
      reason: 'HashChain genesisHash mismatch.',
    });
  }

  let expectedPrev = chain.genesisHash;
  const linkSealChecks: Array<Readonly<{ ok: Promise<boolean>; seq: number }>> =
    [];

  for (let i = 0; i < chain.links.length; i += 1) {
    const link = chain.links[i] as unknown;
    const expectedSeq = i + 1;

    if (
      !isPlainObject(link) ||
      link.seq !== expectedSeq ||
      typeof link.prevHash !== 'string' ||
      typeof link.payloadHash !== 'string' ||
      typeof link.entryHash !== 'string'
    ) {
      return Object.freeze({
        brokenAtSeq: expectedSeq,
        ok: false as const,
        reason: `Malformed link at seq ${expectedSeq}.`,
      });
    }
    if (link.prevHash !== expectedPrev) {
      return Object.freeze({
        brokenAtSeq: expectedSeq,
        ok: false as const,
        reason: `Broken prevHash linkage at seq ${expectedSeq}.`,
      });
    }

    let computedPayloadHash: string;

    try {
      computedPayloadHash = sha256HexSync(canonicalJsonString(link.payload));
    } catch {
      return Object.freeze({
        brokenAtSeq: expectedSeq,
        ok: false as const,
        reason: `Non-canonical payload at seq ${expectedSeq}.`,
      });
    }

    if (computedPayloadHash !== link.payloadHash) {
      return Object.freeze({
        brokenAtSeq: expectedSeq,
        ok: false as const,
        reason: `Payload hash mismatch at seq ${expectedSeq}.`,
      });
    }

    const computedEntryHash = computeLinkHash(
      chain.domain,
      chain.subjectId,
      expectedSeq,
      expectedPrev,
      computedPayloadHash
    );

    if (computedEntryHash !== link.entryHash) {
      return Object.freeze({
        brokenAtSeq: expectedSeq,
        ok: false as const,
        reason: `Entry hash mismatch at seq ${expectedSeq}.`,
      });
    }

    if (link.seal !== undefined) {
      if (!isValidSealShape(link.seal)) {
        return Object.freeze({
          brokenAtSeq: expectedSeq,
          ok: false as const,
          reason: `Malformed link seal at seq ${expectedSeq}.`,
        });
      }
      linkSealChecks.push({
        ok: verifyEd25519ByDid(
          link.seal.signer,
          link.seal.value,
          linkSealPayload(
            chain.domain,
            chain.subjectId,
            expectedSeq,
            computedEntryHash,
            link.seal.signer
          )
        ),
        seq: expectedSeq,
      });
    }

    expectedPrev = computedEntryHash;
  }

  if (expectedPrev !== chain.headHash) {
    return Object.freeze({
      brokenAtSeq: chain.links.length,
      ok: false as const,
      reason: 'HashChain headHash does not match the last link entryHash.',
    });
  }
  if (
    options.expectedHeadHash !== undefined &&
    chain.headHash !== options.expectedHeadHash
  ) {
    return Object.freeze({
      ok: false as const,
      reason: 'HashChain headHash does not match expectedHeadHash.',
    });
  }

  if (linkSealChecks.length > 0) {
    const verified = await Promise.all(linkSealChecks.map((check) => check.ok));

    for (let i = 0; i < verified.length; i += 1) {
      if (!verified[i]) {
        return Object.freeze({
          brokenAtSeq: linkSealChecks[i].seq,
          ok: false as const,
          reason: `Invalid link seal signature at seq ${linkSealChecks[i].seq}.`,
        });
      }
    }
  }

  let sealedBy: DidKey | undefined;

  if (chain.seal !== undefined) {
    if (!isValidSealShape(chain.seal)) {
      return Object.freeze({
        ok: false as const,
        reason: 'Malformed HashChain seal.',
      });
    }
    const sealOk = await verifyEd25519ByDid(
      chain.seal.signer,
      chain.seal.value,
      chainSealPayload(
        chain.domain,
        chain.subjectId,
        chain.genesisHash,
        chain.headHash,
        chain.count,
        chain.seal.signer
      )
    );

    if (!sealOk) {
      return Object.freeze({
        ok: false as const,
        reason: 'Invalid HashChain seal signature.',
      });
    }
    sealedBy = chain.seal.signer;
  } else if (options.requireSeal || options.expectedSealSigner !== undefined) {
    return Object.freeze({
      ok: false as const,
      reason: 'HashChain is missing required Ed25519 seal.',
    });
  }

  if (
    options.expectedSealSigner !== undefined &&
    sealedBy !== options.expectedSealSigner
  ) {
    return Object.freeze({
      ok: false as const,
      reason: `HashChain seal signer mismatch: expected ${options.expectedSealSigner}, got ${sealedBy}.`,
    });
  }

  return Object.freeze({
    count: chain.count,
    genesisHash: chain.genesisHash,
    headHash: chain.headHash,
    ok: true as const,
    ...(sealedBy !== undefined ? { sealedBy } : {}),
  });
};
