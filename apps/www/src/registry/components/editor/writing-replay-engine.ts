import type { Element, Text, Value } from 'platejs';

/** Provenance classification for each recorded document edit. */
export type AuthorshipOrigin = 'ai' | 'pasted' | 'typed';

/** Participant who produced one or more edits in a writing replay session. */
export type ReplayAuthor = Readonly<{
  id: string;
  kind: 'ai' | 'human';
  name: string;
  role: string;
}>;

/** Anomaly tag raised for sudden clipboard pastes or streamed AI blocks. */
export type ReplayAnomalyFlag = 'ai-block' | 'paste-burst';

/** Caret anchor recorded immediately after an edit step. */
export type ReplayCaret = Readonly<{
  offset: number;
  path: readonly number[];
}>;

/** Contiguous character range inside one text leaf sharing one provenance. */
export type ProvenanceSpan = Readonly<{
  authorId: string;
  end: number;
  eventId: string;
  origin: AuthorshipOrigin;
  start: number;
}>;

/** Per-leaf provenance map keyed by comma-joined Path (for example `"1,0"`). */
export type DocumentProvenance = Readonly<
  Record<string, readonly ProvenanceSpan[]>
>;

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

/** Proportional authorship breakdown derived from a frame's live spans. */
export type AuthorshipBreakdown = Readonly<{
  aiChars: number;
  aiPercent: number;
  pastedChars: number;
  pastedPercent: number;
  totalChars: number;
  typedChars: number;
  typedPercent: number;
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

/** Single-commit character delta threshold that flags an unattributed paste burst. */
export const PASTE_BURST_CHAR_THRESHOLD = 24;

/** Genesis `prevHash` used for the first event in every signed timeline. */
export const GENESIS_HASH = '0'.repeat(64);

/** Default demo signing key identifier displayed in the authorship receipt. */
export const DEFAULT_SIGNING_KEY_ID = 'ed-auth-2026-hmac-sha256';

/** Default deterministic demo signing secret for browser-local receipt verification. */
export const DEFAULT_SIGNING_KEY = 'writing-replay-demo-receipt-key-v1';

const SHA256_K = new Uint32Array([
  0x42_8a_2f_98, 0x71_37_44_91, 0xb5_c0_fb_cf, 0xe9_b5_db_a5, 0x39_56_c2_5b,
  0x59_f1_11_f1, 0x92_3f_82_a4, 0xab_1c_5e_d5, 0xd8_07_aa_98, 0x12_83_5b_01,
  0x24_31_85_be, 0x55_0c_7d_c3, 0x72_be_5d_74, 0x80_de_b1_fe, 0x9b_dc_06_a7,
  0xc1_9b_f1_74, 0xe4_9b_69_c1, 0xef_be_47_86, 0x0f_c1_9d_c6, 0x24_0c_a1_cc,
  0x2d_e9_2c_6f, 0x4a_74_84_aa, 0x5c_b0_a9_dc, 0x76_f9_88_da, 0x98_3e_51_52,
  0xa8_31_c6_6d, 0xb0_03_27_c8, 0xbf_59_7f_c7, 0xc6_e0_0b_f3, 0xd5_a7_91_47,
  0x06_ca_63_51, 0x14_29_29_67, 0x27_b7_0a_85, 0x2e_1b_21_38, 0x4d_2c_6d_fc,
  0x53_38_0d_13, 0x65_0a_73_54, 0x76_6a_0a_bb, 0x81_c2_c9_2e, 0x92_72_2c_85,
  0xa2_bf_e8_a1, 0xa8_1a_66_4b, 0xc2_4b_8b_70, 0xc7_6c_51_a3, 0xd1_92_e8_19,
  0xd6_99_06_24, 0xf4_0e_35_85, 0x10_6a_a0_70, 0x19_a4_c1_16, 0x1e_37_6c_08,
  0x27_48_77_4c, 0x34_b0_bc_b5, 0x39_1c_0c_b3, 0x4e_d8_aa_4a, 0x5b_9c_ca_4f,
  0x68_2e_6f_f3, 0x74_8f_82_ee, 0x78_a5_63_6f, 0x84_c8_78_14, 0x8c_c7_02_08,
  0x90_be_ff_fa, 0xa4_50_6c_eb, 0xbe_f9_a3_f7, 0xc6_71_78_f2,
]);

const SHA256_H0 = new Uint32Array([
  0x6a_09_e6_67, 0xbb_67_ae_85, 0x3c_6e_f3_72, 0xa5_4f_f5_3a, 0x51_0e_52_7f,
  0x9b_05_68_8c, 0x1f_83_d9_ab, 0x5b_e0_cd_19,
]);

const utf8Encoder = new TextEncoder();

const rotr = (value: number, bits: number): number =>
  (value >>> bits) | (value << (32 - bits));

const sha256Bytes = (data: Uint8Array): Uint8Array => {
  const bitLenHi = Math.floor((data.length * 8) / 0x1_00_00_00_00);
  const bitLenLo = (data.length * 8) >>> 0;
  const paddedLen = Math.ceil((data.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);

  padded.set(data);
  padded[data.length] = 0x80;

  const view = new DataView(padded.buffer);

  view.setUint32(paddedLen - 8, bitLenHi, false);
  view.setUint32(paddedLen - 4, bitLenLo, false);

  const hash = new Uint32Array(SHA256_H0);
  const schedule = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      schedule[i] = view.getUint32(offset + i * 4, false);
    }

    for (let i = 16; i < 64; i += 1) {
      const w15 = schedule[i - 15];
      const w2 = schedule[i - 2];
      const s0 = rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3);
      const s1 = rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10);

      schedule[i] = (schedule[i - 16] + s0 + schedule[i - 7] + s1) >>> 0;
    }

    let [a, b, c, d, e, f, g, h] = hash;

    for (let i = 0; i < 64; i += 1) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + ch + SHA256_K[i] + schedule[i]) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    hash[0] = (hash[0] + a) >>> 0;
    hash[1] = (hash[1] + b) >>> 0;
    hash[2] = (hash[2] + c) >>> 0;
    hash[3] = (hash[3] + d) >>> 0;
    hash[4] = (hash[4] + e) >>> 0;
    hash[5] = (hash[5] + f) >>> 0;
    hash[6] = (hash[6] + g) >>> 0;
    hash[7] = (hash[7] + h) >>> 0;
  }

  const output = new Uint8Array(32);
  const outView = new DataView(output.buffer);

  for (let i = 0; i < 8; i += 1) {
    outView.setUint32(i * 4, hash[i], false);
  }

  return output;
};

const bytesToHex = (bytes: Uint8Array): string => {
  let hex = '';

  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, '0');
  }

  return hex;
};

/** Computes a synchronous FIPS 180-4 SHA-256 hex digest of a UTF-8 string. */
export const sha256Hex = (input: string): string =>
  bytesToHex(sha256Bytes(utf8Encoder.encode(input)));

/** Computes a synchronous RFC 2104 HMAC-SHA256 hex signature. */
export const hmacSha256Hex = (key: string, message: string): string => {
  const blockSize = 64;
  let keyBytes = utf8Encoder.encode(key);

  if (keyBytes.length > blockSize) {
    keyBytes = sha256Bytes(keyBytes);
  }

  const paddedKey = new Uint8Array(blockSize);

  paddedKey.set(keyBytes);

  const innerPad = new Uint8Array(blockSize);
  const outerPad = new Uint8Array(blockSize);

  for (let i = 0; i < blockSize; i += 1) {
    innerPad[i] = paddedKey[i] ^ 0x36;
    outerPad[i] = paddedKey[i] ^ 0x5c;
  }

  const msgBytes = utf8Encoder.encode(message);
  const innerInput = new Uint8Array(blockSize + msgBytes.length);

  innerInput.set(innerPad);
  innerInput.set(msgBytes, blockSize);

  const innerDigest = sha256Bytes(innerInput);
  const outerInput = new Uint8Array(blockSize + innerDigest.length);

  outerInput.set(outerPad);
  outerInput.set(innerDigest, blockSize);

  return bytesToHex(sha256Bytes(outerInput));
};

type TextLeafRecord = Readonly<{
  blockId: string | null;
  childIndex: number;
  path: readonly number[];
  pathKey: string;
  text: string;
}>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const isTextNode = (node: unknown): node is Text =>
  isRecord(node) && typeof node.text === 'string';

const isElementNode = (node: unknown): node is Element =>
  isRecord(node) && Array.isArray(node.children);

const extractTextLeaves = (value: Value): TextLeafRecord[] => {
  const leaves: TextLeafRecord[] = [];

  const visit = (
    nodes: readonly unknown[],
    parentPath: readonly number[],
    nearestBlockId: string | null
  ) => {
    for (let index = 0; index < nodes.length; index += 1) {
      const node = nodes[index];
      const path = [...parentPath, index];

      if (isTextNode(node)) {
        leaves.push({
          blockId: nearestBlockId,
          childIndex: index,
          path,
          pathKey: path.join(','),
          text: node.text,
        });
      } else if (isElementNode(node)) {
        const nextBlockId =
          typeof node.id === 'string' && node.id.length > 0
            ? node.id
            : nearestBlockId;

        visit(node.children, path, nextBlockId);
      }
    }
  };

  visit(value, [], null);

  return leaves;
};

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

const mergeAdjacentSpans = (
  spans: readonly ProvenanceSpan[]
): readonly ProvenanceSpan[] => {
  const merged: ProvenanceSpan[] = [];

  for (const span of spans) {
    if (span.end <= span.start) continue;

    const prev = merged.at(-1);

    if (
      prev &&
      prev.end === span.start &&
      prev.origin === span.origin &&
      prev.authorId === span.authorId
    ) {
      merged[merged.length - 1] = {
        ...prev,
        end: span.end,
        eventId: span.eventId,
      };
    } else {
      merged.push(span);
    }
  }

  return merged;
};

type TextSplice = Readonly<{
  deletedLen: number;
  insertedText: string;
  prefixLen: number;
}>;

const computeTextSplice = (prev: string, next: string): TextSplice => {
  let prefixLen = 0;
  const minLen = Math.min(prev.length, next.length);

  while (prefixLen < minLen && prev[prefixLen] === next[prefixLen]) {
    prefixLen += 1;
  }

  let prevEnd = prev.length;
  let nextEnd = next.length;

  while (
    prevEnd > prefixLen &&
    nextEnd > prefixLen &&
    prev[prevEnd - 1] === next[nextEnd - 1]
  ) {
    prevEnd -= 1;
    nextEnd -= 1;
  }

  return {
    deletedLen: prevEnd - prefixLen,
    insertedText: next.slice(prefixLen, nextEnd),
    prefixLen,
  };
};

const applySpliceToSpans = (
  spans: readonly ProvenanceSpan[],
  splice: TextSplice,
  editMeta: Readonly<{
    authorId: string;
    eventId: string;
    origin: AuthorshipOrigin;
  }>
): readonly ProvenanceSpan[] => {
  const { deletedLen, insertedText, prefixLen } = splice;
  const deleteEnd = prefixLen + deletedLen;
  const shift = insertedText.length - deletedLen;
  const next: ProvenanceSpan[] = [];
  let inserted = false;

  const pushInsert = () => {
    if (inserted || insertedText.length === 0) return;

    next.push({
      authorId: editMeta.authorId,
      end: prefixLen + insertedText.length,
      eventId: editMeta.eventId,
      origin: editMeta.origin,
      start: prefixLen,
    });
    inserted = true;
  };

  for (const span of spans) {
    if (span.end <= prefixLen) {
      next.push(span);
      continue;
    }

    if (span.start < prefixLen) {
      next.push({ ...span, end: prefixLen });
    }

    pushInsert();

    if (span.end > deleteEnd) {
      const keptStart = Math.max(span.start, deleteEnd);

      next.push({
        ...span,
        end: span.end + shift,
        start: keptStart + shift,
      });
    }
  }

  pushInsert();

  return mergeAdjacentSpans(next);
};

const sliceSpans = (
  spans: readonly ProvenanceSpan[],
  from: number,
  to: number
): readonly ProvenanceSpan[] => {
  const result: ProvenanceSpan[] = [];

  for (const span of spans) {
    const start = Math.max(span.start, from);
    const end = Math.min(span.end, to);

    if (end > start) {
      result.push({
        ...span,
        end: end - from,
        start: start - from,
      });
    }
  }

  return mergeAdjacentSpans(result);
};

/**
 * Advances per-leaf character provenance across an arbitrary document update
 * while preserving existing spans across edits, splits, pastes, and AI inserts.
 */
export const advanceProvenance = (input: {
  authorId: string;
  eventId: string;
  nextValue: Value;
  origin: AuthorshipOrigin;
  prevProvenance: DocumentProvenance;
  prevValue: Value;
}): Readonly<{
  activeCaret: ReplayCaret | null;
  charDelta: number;
  provenance: DocumentProvenance;
}> => {
  const prevLeaves = extractTextLeaves(input.prevValue);
  const nextLeaves = extractTextLeaves(input.nextValue);
  const prevByPath = new Map(prevLeaves.map((leaf) => [leaf.pathKey, leaf]));
  const prevByBlockChild = new Map<string, TextLeafRecord>();

  for (const leaf of prevLeaves) {
    if (leaf.blockId) {
      prevByBlockChild.set(`${leaf.blockId}:${leaf.childIndex}`, leaf);
    }
  }

  const nextProvenance: Record<string, readonly ProvenanceSpan[]> = {};
  let detectedCaret: ReplayCaret | null = null;
  let prevTotalChars = 0;
  let nextTotalChars = 0;

  for (const leaf of prevLeaves) prevTotalChars += leaf.text.length;
  for (const leaf of nextLeaves) nextTotalChars += leaf.text.length;

  for (let i = 0; i < nextLeaves.length; i += 1) {
    const nextLeaf = nextLeaves[i];
    const blockMatch = nextLeaf.blockId
      ? prevByBlockChild.get(`${nextLeaf.blockId}:${nextLeaf.childIndex}`)
      : undefined;
    const pathMatch = prevByPath.get(nextLeaf.pathKey);
    const matchedPrev =
      blockMatch ??
      (pathMatch &&
      (!pathMatch.blockId ||
        !nextLeaf.blockId ||
        pathMatch.blockId === nextLeaf.blockId)
        ? pathMatch
        : undefined);

    if (matchedPrev) {
      const priorSpans = input.prevProvenance[matchedPrev.pathKey] ?? [];

      if (matchedPrev.text === nextLeaf.text) {
        nextProvenance[nextLeaf.pathKey] = priorSpans;
      } else {
        const splice = computeTextSplice(matchedPrev.text, nextLeaf.text);

        nextProvenance[nextLeaf.pathKey] = applySpliceToSpans(
          priorSpans,
          splice,
          {
            authorId: input.authorId,
            eventId: input.eventId,
            origin: input.origin,
          }
        );
        detectedCaret = {
          offset: splice.prefixLen + splice.insertedText.length,
          path: nextLeaf.path,
        };
      }
      continue;
    }

    // Carry split-tail provenance when pressing Enter splits an existing block.
    const previousSibling = i > 0 ? nextLeaves[i - 1] : undefined;
    const previousSiblingBefore = previousSibling
      ? previousSibling.blockId
        ? prevByBlockChild.get(
            `${previousSibling.blockId}:${previousSibling.childIndex}`
          )
        : prevByPath.get(previousSibling.pathKey)
      : undefined;

    if (
      previousSibling &&
      previousSiblingBefore &&
      nextLeaf.text.length > 0 &&
      previousSiblingBefore.text === previousSibling.text + nextLeaf.text
    ) {
      const priorSpans =
        input.prevProvenance[previousSiblingBefore.pathKey] ?? [];

      nextProvenance[nextLeaf.pathKey] = sliceSpans(
        priorSpans,
        previousSibling.text.length,
        previousSiblingBefore.text.length
      );
      detectedCaret = { offset: 0, path: nextLeaf.path };
      continue;
    }

    nextProvenance[nextLeaf.pathKey] =
      nextLeaf.text.length > 0
        ? [
            {
              authorId: input.authorId,
              end: nextLeaf.text.length,
              eventId: input.eventId,
              origin: input.origin,
              start: 0,
            },
          ]
        : [];

    if (nextLeaf.text.length > 0 || detectedCaret === null) {
      detectedCaret = {
        offset: nextLeaf.text.length,
        path: nextLeaf.path,
      };
    }
  }

  return {
    activeCaret: detectedCaret,
    charDelta: nextTotalChars - prevTotalChars,
    provenance: nextProvenance,
  };
};

/** Classifies a live editor commit into typed, pasted, or AI provenance. */
export const classifyLiveEdit = (input: {
  charDelta: number;
  explicitOrigin?: AuthorshipOrigin | null;
  isPaste?: boolean;
}): Readonly<{
  flag: ReplayAnomalyFlag | null;
  origin: AuthorshipOrigin;
}> => {
  if (input.explicitOrigin === 'ai') {
    return {
      flag: input.charDelta >= 20 ? 'ai-block' : null,
      origin: 'ai',
    };
  }

  if (
    input.explicitOrigin === 'pasted' ||
    input.isPaste ||
    input.charDelta >= PASTE_BURST_CHAR_THRESHOLD
  ) {
    return {
      flag:
        input.charDelta >= PASTE_BURST_CHAR_THRESHOLD ? 'paste-burst' : null,
      origin: 'pasted',
    };
  }

  return {
    flag: null,
    origin: 'typed',
  };
};

/** Sums character counts and percentages across typed, pasted, and AI spans. */
export const computeAuthorshipBreakdown = (
  provenance: DocumentProvenance
): AuthorshipBreakdown => {
  let typedChars = 0;
  let pastedChars = 0;
  let aiChars = 0;

  for (const spans of Object.values(provenance)) {
    for (const span of spans) {
      const length = Math.max(0, span.end - span.start);

      if (span.origin === 'typed') typedChars += length;
      else if (span.origin === 'pasted') pastedChars += length;
      else aiChars += length;
    }
  }

  const totalChars = typedChars + pastedChars + aiChars;

  if (totalChars === 0) {
    return {
      aiChars: 0,
      aiPercent: 0,
      pastedChars: 0,
      pastedPercent: 0,
      totalChars: 0,
      typedChars: 0,
      typedPercent: 0,
    };
  }

  const typedPercent = Math.round((typedChars / totalChars) * 100);
  const pastedPercent = Math.round((pastedChars / totalChars) * 100);
  const aiPercent = Math.max(0, 100 - typedPercent - pastedPercent);

  return {
    aiChars,
    aiPercent,
    pastedChars,
    pastedPercent,
    totalChars,
    typedChars,
    typedPercent,
  };
};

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

/** Default authors for the seeded EdTech essay replay. */
export const SEEDED_REPLAY_AUTHORS: Readonly<Record<string, ReplayAuthor>> =
  Object.freeze({
    ai: {
      id: 'ai',
      kind: 'ai',
      name: 'AI Assistant',
      role: 'Draft model',
    },
    clipboard: {
      id: 'clipboard',
      kind: 'human',
      name: 'External Paste',
      role: 'Clipboard',
    },
    maya: {
      id: 'maya',
      kind: 'human',
      name: 'Maya Lin',
      role: 'Student',
    },
  });

const makeEssayValue = (blocks: {
  h1: string;
  p1?: string;
  p2?: string;
  p3?: string;
  p4?: string;
}): Value => {
  const nodes: Value = [
    {
      children: [{ text: blocks.h1 }],
      id: 'replay-h1',
      level: 2,
      type: 'heading',
    },
  ];

  if (blocks.p1 !== undefined) {
    nodes.push({
      children: [{ text: blocks.p1 }],
      id: 'replay-p1',
      type: 'paragraph',
    });
  }
  if (blocks.p2 !== undefined) {
    nodes.push({
      children: [{ text: blocks.p2 }],
      id: 'replay-p2',
      type: 'paragraph',
    });
  }
  if (blocks.p3 !== undefined) {
    nodes.push({
      children: [{ text: blocks.p3 }],
      id: 'replay-p3',
      type: 'paragraph',
    });
  }
  if (blocks.p4 !== undefined) {
    nodes.push({
      children: [{ text: blocks.p4 }],
      id: 'replay-p4',
      type: 'paragraph',
    });
  }

  return nodes;
};

type ScriptedFrame = Readonly<{
  authorId: string;
  flag?: ReplayAnomalyFlag | null;
  origin: AuthorshipOrigin;
  summary: string;
  timestampMs: number;
  value: Value;
}>;

const buildScriptedEssayFrames = (): readonly ScriptedFrame[] => {
  const frames: ScriptedFrame[] = [];
  const push = (
    timestampMs: number,
    authorId: string,
    origin: AuthorshipOrigin,
    summary: string,
    blocks: Parameters<typeof makeEssayValue>[0],
    flag: ReplayAnomalyFlag | null = null
  ) => {
    frames.push({
      authorId,
      flag,
      origin,
      summary,
      timestampMs,
      value: makeEssayValue(blocks),
    });
  };

  // Phase 1: Maya types the heading and opening thesis with natural cadence + revision.
  push(0, 'maya', 'typed', 'Started essay title', { h1: 'Why Cities' });
  push(2400, 'maya', 'typed', 'Completed essay title', {
    h1: 'Why Cities Outlive Empires',
  });

  const h1 = 'Why Cities Outlive Empires';

  push(6200, 'maya', 'typed', 'Typed opening subject', {
    h1,
    p1: 'Empires collapse ',
  });
  push(10_100, 'maya', 'typed', 'Typed trade routes clause', {
    h1,
    p1: 'Empires collapse when trade routes shift, ',
  });
  push(15_400, 'maya', 'typed', 'Drafted port cities claim', {
    h1,
    p1: 'Empires collapse when trade routes shift, yet port cities ',
  });
  push(20_200, 'maya', 'typed', 'Typed first verb draft', {
    h1,
    p1: 'Empires collapse when trade routes shift, yet port cities keep surviving after ',
  });
  push(24_900, 'maya', 'typed', 'Backspaced weak verb', {
    h1,
    p1: 'Empires collapse when trade routes shift, yet port cities keep ',
  });
  push(31_400, 'maya', 'typed', 'Rewrote with sharper verb', {
    h1,
    p1: 'Empires collapse when trade routes shift, yet port cities keep reinventing themselves ',
  });
  push(37_800, 'maya', 'typed', 'Typed imperial borders phrase', {
    h1,
    p1: 'Empires collapse when trade routes shift, yet port cities keep reinventing themselves long after ',
  });
  push(43_600, 'maya', 'typed', 'Finished opening thesis', {
    h1,
    p1: 'Empires collapse when trade routes shift, yet port cities keep reinventing themselves long after imperial borders dissolve.',
  });

  const p1 =
    'Empires collapse when trade routes shift, yet port cities keep reinventing themselves long after imperial borders dissolve.';

  // Phase 2: Sudden clipboard paste burst (single frame, +127 chars in 14 ms).
  const pastedParagraph =
    'Urban historians note that municipal guilds, harbor charters, and merchant courts operate independently of dynastic succession.';

  push(
    74_000,
    'clipboard',
    'pasted',
    'Clipboard paste burst (+127 chars in 14ms)',
    {
      h1,
      p1,
      p2: pastedParagraph,
    },
    'paste-burst'
  );

  // Phase 3: Maya edits inside the pasted paragraph to show character-level mixed spans.
  push(86_400, 'maya', 'typed', 'Trimmed pasted wording', {
    h1,
    p1,
    p2: 'Urban historians note that municipal guilds, harbor charters, and merchant courts operate  dynastic succession.',
  });
  push(93_200, 'maya', 'typed', 'Rewrote pasted phrase by hand', {
    h1,
    p1,
    p2: 'Urban historians note that municipal guilds, harbor charters, and merchant courts operate apart from dynastic succession.',
  });
  push(104_000, 'maya', 'typed', 'Added human example clause', {
    h1,
    p1,
    p2: 'Urban historians note that municipal guilds, harbor charters, and merchant courts operate apart from dynastic succession, so Alexandria outlasted four rulers.',
  });

  const p2 =
    'Urban historians note that municipal guilds, harbor charters, and merchant courts operate apart from dynastic succession, so Alexandria outlasted four rulers.';

  // Phase 4: AI Assistant streams Paragraph 3 in fast model chunks.
  push(
    138_000,
    'ai',
    'ai',
    'AI Assistant started drafting paragraph',
    {
      h1,
      p1,
      p2,
      p3: 'In modern publishing and education, ',
    },
    'ai-block'
  );
  push(
    139_100,
    'ai',
    'ai',
    'AI Assistant streamed rationale',
    {
      h1,
      p1,
      p2,
      p3: 'In modern publishing and education, transparent revision trails matter for the same reason: ',
    },
    'ai-block'
  );
  push(
    140_300,
    'ai',
    'ai',
    'AI Assistant finished block (+143 chars)',
    {
      h1,
      p1,
      p2,
      p3: 'In modern publishing and education, transparent revision trails matter for the same reason: durable trust comes from seeing how ideas were built.',
    },
    'ai-block'
  );

  const p3 =
    'In modern publishing and education, transparent revision trails matter for the same reason: durable trust comes from seeing how ideas were built.';

  // Phase 5: Maya types a crisp human closing sentence.
  push(166_000, 'maya', 'typed', 'Started closing sentence', {
    h1,
    p1,
    p2,
    p3,
    p4: 'A finished page ',
  });
  push(172_200, 'maya', 'typed', 'Drafted contrast clause', {
    h1,
    p1,
    p2,
    p3,
    p4: 'A finished page hides its origin; ',
  });
  push(178_500, 'maya', 'typed', 'Typed timeline claim', {
    h1,
    p1,
    p2,
    p3,
    p4: 'A finished page hides its origin; a signed timeline proves ',
  });
  push(184_000, 'maya', 'typed', 'Completed signed essay', {
    h1,
    p1,
    p2,
    p3,
    p4: 'A finished page hides its origin; a signed timeline proves who wrote every word.',
  });

  return frames;
};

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
    documentTitle: 'Why Cities Outlive Empires',
    events,
    signingKey,
    signingKeyId,
  };
};

/** Sample AI paragraph streamed when a user tests live AI capture in Compose mode. */
export const LIVE_AI_SAMPLE_CHUNKS: readonly string[] = [
  'Cryptographic authorship receipts bind each keystroke burst ',
  'to a verifiable hash chain, letting editors distinguish ',
  'deliberate human revision from one-click generation.',
];

/** Sample external quote pasted when a user tests live paste capture in Compose mode. */
export const LIVE_PASTE_SAMPLE_TEXT =
  'According to archival records, coastal trade leagues preserved independent legal registries across three political transitions.';
