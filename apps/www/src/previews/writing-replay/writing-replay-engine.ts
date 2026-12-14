import type { Value } from 'platejs';

import { hmacSha256Hex, sha256Hex } from './writing-replay-crypto';
import {
  advanceProvenance,
  type AuthorshipOrigin,
  type DocumentProvenance,
  type ReplayAnomalyFlag,
  type ReplayAuthor,
  type ReplayCaret,
} from './writing-replay-provenance';
import {
  buildScriptedEssayFrames,
  SEEDED_ESSAY_TITLE,
  SEEDED_REPLAY_AUTHORS,
} from './writing-replay-seeded';

export { hmacSha256Hex, sha256Hex } from './writing-replay-crypto';
export {
  advanceProvenance,
  type AuthorshipBreakdown,
  type AuthorshipOrigin,
  classifyLiveEdit,
  computeAuthorshipBreakdown,
  type DocumentProvenance,
  PASTE_BURST_CHAR_THRESHOLD,
  type ProvenanceSpan,
  type ReplayAnomalyFlag,
  type ReplayAuthor,
  type ReplayCaret,
} from './writing-replay-provenance';
export {
  LIVE_AI_SAMPLE_CHUNKS,
  LIVE_PASTE_SAMPLE_TEXT,
  SEEDED_REPLAY_AUTHORS,
} from './writing-replay-seeded';

/** One signed, tamper-evident frame in the writing replay timeline. */
export type ReplayEvent = Readonly<{
  activeCaret: ReplayCaret | null;
  authorId: string;
  chainHash: string;
  charDelta: number;
  documentHash: string;
  flag: ReplayAnomalyFlag | null;
  id: string;
  index: number;
  origin: AuthorshipOrigin;
  prevHash: string;
  provenance: DocumentProvenance;
  signature: string;
  summary: string;
  timestampMs: number;
  value: Value;
}>;

/** Result of recomputing every document digest, chain link, and HMAC signature. */
export type ChainVerificationResult =
  | Readonly<{
      checkedCount: number;
      rootHash: string;
      status: 'verified';
    }>
  | Readonly<{
      brokenAtIndex: number;
      checkedCount: number;
      expectedHash: string;
      foundHash: string;
      reason:
        | 'document-tampered'
        | 'hash-mismatch'
        | 'prev-hash-broken'
        | 'signature-mismatch';
      status: 'tampered';
    }>;

/** Complete writing replay session with roster, signing key id, and events. */
export type WritingReplaySession = Readonly<{
  authors: Readonly<Record<string, ReplayAuthor>>;
  documentTitle: string;
  events: readonly ReplayEvent[];
  signingKey: string;
  signingKeyId: string;
}>;

/** Input used to append a new signed frame to an existing replay timeline. */
export type AppendReplayEventInput = Readonly<{
  activeCaret?: ReplayCaret | null;
  authorId: string;
  flag?: ReplayAnomalyFlag | null;
  origin: AuthorshipOrigin;
  signingKey: string;
  summary?: string;
  timestampMs: number;
  value: Value;
}>;

/** Genesis `prevHash` used for the first event in every signed timeline. */
export const GENESIS_HASH = '0'.repeat(64);

/** Default demo signing key identifier displayed in the authorship receipt. */
export const DEFAULT_SIGNING_KEY_ID = 'ed-auth-2026-hmac-sha256';

/** Default deterministic demo signing secret for browser-local receipt verification. */
export const DEFAULT_SIGNING_KEY = 'writing-replay-demo-receipt-key-v1';

/** Computes a deterministic SHA-256 digest of a document value's structure and text. */
export const hashDocumentValue = (value: Value): string =>
  sha256Hex(JSON.stringify(value));

const computeChainHash = (input: {
  authorId: string;
  charDelta: number;
  documentHash: string;
  index: number;
  origin: AuthorshipOrigin;
  prevHash: string;
  timestampMs: number;
}): string =>
  sha256Hex(
    JSON.stringify({
      authorId: input.authorId,
      charDelta: input.charDelta,
      documentHash: input.documentHash,
      index: input.index,
      origin: input.origin,
      prevHash: input.prevHash,
      timestampMs: input.timestampMs,
    })
  );

/** Appends a cryptographically chained and HMAC-signed frame to a timeline. */
export const appendReplayEvent = (
  events: readonly ReplayEvent[],
  input: AppendReplayEventInput
): readonly ReplayEvent[] => {
  const prev = events.at(-1);
  const index = events.length;
  const id = `ev-${String(index + 1).padStart(3, '0')}`;
  const value = structuredClone(input.value);
  const prevValue: Value = prev ? prev.value : [];
  const prevProvenance: DocumentProvenance = prev ? prev.provenance : {};
  const advanced = advanceProvenance({
    authorId: input.authorId,
    eventId: id,
    nextValue: value,
    origin: input.origin,
    prevProvenance,
    prevValue,
  });
  const prevHash = prev ? prev.chainHash : GENESIS_HASH;
  const documentHash = hashDocumentValue(value);
  const chainHash = computeChainHash({
    authorId: input.authorId,
    charDelta: advanced.charDelta,
    documentHash,
    index,
    origin: input.origin,
    prevHash,
    timestampMs: input.timestampMs,
  });
  const signature = hmacSha256Hex(input.signingKey, chainHash);
  const summary =
    input.summary ??
    (input.origin === 'pasted'
      ? `Pasted +${Math.max(0, advanced.charDelta)} chars`
      : input.origin === 'ai'
        ? `AI generated +${Math.max(0, advanced.charDelta)} chars`
        : advanced.charDelta < 0
          ? `Revised (${advanced.charDelta} chars)`
          : `Typed +${advanced.charDelta} chars`);

  const nextEvent: ReplayEvent = {
    activeCaret:
      input.activeCaret !== undefined
        ? input.activeCaret
        : advanced.activeCaret,
    authorId: input.authorId,
    chainHash,
    charDelta: advanced.charDelta,
    documentHash,
    flag: input.flag ?? null,
    id,
    index,
    origin: input.origin,
    prevHash,
    provenance: advanced.provenance,
    signature,
    summary,
    timestampMs: input.timestampMs,
    value,
  };

  return [...events, nextEvent];
};

/** Verifies every document digest, chain link, and HMAC signature in order. */
export const verifyReplayChain = (
  events: readonly ReplayEvent[],
  signingKey: string
): ChainVerificationResult => {
  let expectedPrevHash = GENESIS_HASH;

  for (let index = 0; index < events.length; index += 1) {
    const event = events[index];

    if (event.prevHash !== expectedPrevHash) {
      return {
        brokenAtIndex: index,
        checkedCount: index + 1,
        expectedHash: expectedPrevHash,
        foundHash: event.prevHash,
        reason: 'prev-hash-broken',
        status: 'tampered',
      };
    }

    const expectedDocHash = hashDocumentValue(event.value);

    if (event.documentHash !== expectedDocHash) {
      return {
        brokenAtIndex: index,
        checkedCount: index + 1,
        expectedHash: expectedDocHash,
        foundHash: event.documentHash,
        reason: 'document-tampered',
        status: 'tampered',
      };
    }

    const expectedChainHash = computeChainHash({
      authorId: event.authorId,
      charDelta: event.charDelta,
      documentHash: expectedDocHash,
      index: event.index,
      origin: event.origin,
      prevHash: event.prevHash,
      timestampMs: event.timestampMs,
    });

    if (event.chainHash !== expectedChainHash) {
      return {
        brokenAtIndex: index,
        checkedCount: index + 1,
        expectedHash: expectedChainHash,
        foundHash: event.chainHash,
        reason: 'hash-mismatch',
        status: 'tampered',
      };
    }

    const expectedSignature = hmacSha256Hex(signingKey, event.chainHash);

    if (event.signature !== expectedSignature) {
      return {
        brokenAtIndex: index,
        checkedCount: index + 1,
        expectedHash: expectedSignature,
        foundHash: event.signature,
        reason: 'signature-mismatch',
        status: 'tampered',
      };
    }

    expectedPrevHash = event.chainHash;
  }

  return {
    checkedCount: events.length,
    rootHash: events.at(-1)?.chainHash ?? GENESIS_HASH,
    status: 'verified',
  };
};

/**
 * Returns a copy of `events` with one event's provenance forged to `'typed'`
 * without re-signing so tamper verification catches the forgery immediately.
 */
export const forgeEventOriginForTamperTest = (
  events: readonly ReplayEvent[],
  targetIndex: number
): readonly ReplayEvent[] =>
  events.map((event, index) =>
    index === targetIndex
      ? {
          ...event,
          flag: null,
          origin: 'typed',
          summary: `${event.summary} (forged as typed)`,
        }
      : event
  );

/** Formats elapsed milliseconds as `mm:ss` for the timeline clock. */
export const formatReplayClock = (timestampMs: number): string => {
  const totalSeconds = Math.max(0, Math.floor(timestampMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;

  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
};

/** Formats a 64-character hex digest into a compact monospace fingerprint. */
export const formatShortHash = (hash: string): string =>
  hash.length > 14 ? `${hash.slice(0, 8)}…${hash.slice(-6)}` : hash;

/**
 * Builds the deterministic seeded EdTech essay replay session using the same
 * provenance tracker and HMAC-SHA256 hash chain that live editing runs.
 */
export const createSeededWritingReplaySession = (
  options?: Readonly<{
    signingKey?: string;
    signingKeyId?: string;
  }>
): WritingReplaySession => {
  const signingKey = options?.signingKey ?? DEFAULT_SIGNING_KEY;
  const signingKeyId = options?.signingKeyId ?? DEFAULT_SIGNING_KEY_ID;
  const scripted = buildScriptedEssayFrames();
  let events: readonly ReplayEvent[] = [];

  for (const frame of scripted) {
    events = appendReplayEvent(events, {
      authorId: frame.authorId,
      flag: frame.flag ?? null,
      origin: frame.origin,
      signingKey,
      summary: frame.summary,
      timestampMs: frame.timestampMs,
      value: frame.value,
    });
  }

  return {
    authors: SEEDED_REPLAY_AUTHORS,
    documentTitle: SEEDED_ESSAY_TITLE,
    events,
    signingKey,
    signingKeyId,
  };
};
