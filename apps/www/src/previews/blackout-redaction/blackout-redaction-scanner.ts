import {
  type EditorDocumentValue,
  type ElementNode,
  ElementApi,
  NodeApi,
} from 'platejs';

import {
  type BlackoutSpan,
  INTERNAL_NOTE,
  isRedacted,
} from './blackout-redaction-projection';

/** Kind of sensitive or privileged text the scanner recognizes. */
export type SensitiveKind =
  | 'compensation'
  | 'credit-card'
  | 'email'
  | 'equity'
  | 'iban'
  | 'note'
  | 'phone'
  | 'privilege'
  | 'ssn';

/** Source that produced a sensitive-span proposal. */
export type SensitiveSpanSource = 'ai' | 'deterministic';

/** One unredacted sensitive or privileged span proposal. */
export type SensitiveSpan = BlackoutSpan &
  Readonly<{
    confidence: number;
    id: string;
    kind: SensitiveKind;
    rationale: string;
    source: SensitiveSpanSource;
    text: string;
    wholeBlock: boolean;
  }>;

/** Raw proposal returned by an optional pluggable AI scanner. */
export type SensitiveAiProposal = Readonly<{
  blockId: string;
  confidence: number;
  end?: number;
  kind: SensitiveKind;
  quote?: string;
  rationale: string;
  start?: number;
  wholeBlock?: boolean;
}>;

/** Pluggable structured AI scanner over unredacted document blocks. */
export type SensitiveAiScanner = (
  input: Readonly<{
    blocks: ReadonlyArray<Readonly<{ blockId: string; text: string }>>;
    existing: readonly SensitiveSpan[];
    signal?: AbortSignal;
  }>
) => Promise<readonly SensitiveAiProposal[]> | readonly SensitiveAiProposal[];

const PRIVILEGE_HEADER =
  /^\s*(?:attorney[\s-]client\s+(?:privileged?|communication)|privileged\s+(?:&|and)\s+confidential|attorney\s+work\s+product|work\s+product\s+doctrine|without\s+prejudice|counsel\s+eyes\s+only|litigation\s+hold|subject\s+to\s+(?:fre|rule)\s*408)/iu;
const INLINE_PRIVILEGE =
  /\b(?:attorney[\s-]client\s+(?:privileged?|communication)|privileged\s+(?:&|and)\s+confidential|attorney\s+work\s+product|work\s+product\s+doctrine|without\s+prejudice|counsel\s+eyes\s+only|litigation\s+hold|subject\s+to\s+legal\s+privilege|subject\s+to\s+(?:fre|rule)\s*408)\b/giu;

const IBAN_LENGTHS: Readonly<Record<string, number>> = {
  AT: 20,
  BE: 16,
  CH: 21,
  DE: 22,
  DK: 18,
  ES: 24,
  FI: 18,
  FR: 27,
  GB: 22,
  IE: 22,
  IT: 27,
  LU: 20,
  NL: 18,
  NO: 15,
  PL: 28,
  PT: 25,
  SE: 24,
};

const CARD_IIN_PATTERNS: readonly RegExp[] = [
  /^3[47]\d{13}$/u,
  /^4\d{12}(?:\d{3})?(?:\d{3})?$/u,
  /^(?:5[1-5]\d{14}|2(?:22[1-9]|2[3-9]\d|[3-6]\d{2}|7[01]\d|720)\d{12})$/u,
  /^6(?:011|5\d{2}|4[4-9]\d)\d{12}$/u,
  /^3(?:0[0-5]|[68]\d)\d{11}$/u,
  /^35(?:2[89]|[3-8]\d)\d{12}$/u,
];

const SENSITIVE_KINDS = new Set<string>([
  'compensation',
  'credit-card',
  'email',
  'equity',
  'iban',
  'note',
  'phone',
  'privilege',
  'ssn',
]);

const IBAN_PATTERN = /\b[A-Z]{2}\d{2}(?:[ -]?[A-Z0-9]{2,4}){3,8}\b/gu;
const CARD_PATTERN = /(?<![\w-])\d(?:[ -]?\d){12,18}(?![\w-])/gu;
const SSN_PATTERN = /\b\d{3}-\d{2}-\d{4}\b/gu;
const EMAIL_PATTERN =
  /\b[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63})*\.[A-Za-z]{2,24}\b/gu;
const PHONE_PATTERN =
  /(?<![\w-])(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)|\d{2,4})[\s.-]\d{2,4}[\s.-]\d{3,4}(?:[\s.-]\d{2,4})?(?![\w-])/gu;
const EQUITY_OPTIONS_PATTERN = /\b\d{1,3}(?:,\d{3})+ stock options\b/gu;
const EQUITY_PERCENT_PATTERN = /\b\d+(?:\.\d+)?%/gu;
const COMPENSATION_PATTERN =
  /\$\d{1,3}(?:,\d{3})+(?:\.\d{2})?|\$\d+(?:\.\d{2})?/gu;

/** Validate a US SSN against SSA area/group/serial rules. */
export const isValidSsn = (candidate: string): boolean => {
  const match = /^(\d{3})-(\d{2})-(\d{4})$/u.exec(candidate.trim());
  if (!match) return false;
  const area = Number(match[1]);
  const group = Number(match[2]);
  const serial = Number(match[3]);
  return (
    area !== 0 && area !== 666 && area < 900 && group !== 0 && serial !== 0
  );
};

/** Validate a payment card number with the Luhn mod-10 checksum. */
export const isValidLuhn = (candidate: string): boolean => {
  const digits = candidate.replace(/[\s-]/gu, '');
  if (!/^\d{13,19}$/u.test(digits) || /^(\d)\1+$/u.test(digits)) return false;
  let sum = 0;
  let doubleNext = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let digit = digits.charCodeAt(i) - 48;
    if (doubleNext) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    doubleNext = !doubleNext;
  }
  return sum % 10 === 0;
};

/** Validate an IBAN using ISO 13616 length and ISO 7064 MOD-97-10. */
export const isValidIban = (candidate: string): boolean => {
  const compact = candidate.replace(/[\s-]/gu, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/u.test(compact)) return false;
  const expected = IBAN_LENGTHS[compact.slice(0, 2)];
  if (expected !== undefined && compact.length !== expected) return false;
  const rearranged = compact.slice(4) + compact.slice(0, 4);
  let remainder = 0;
  for (let i = 0; i < rearranged.length; i += 1) {
    const code = rearranged.charCodeAt(i);
    if (code >= 48 && code <= 57) {
      remainder = (remainder * 10 + (code - 48)) % 97;
    } else if (code >= 65 && code <= 90) {
      remainder = (remainder * 100 + (code - 55)) % 97;
    } else {
      return false;
    }
  }
  return remainder === 1;
};

const trimIbanCandidate = (raw: string): string | null => {
  let current = raw.trim();
  while (current.length >= 15) {
    if (isValidIban(current)) return current;
    const shorter = current.replace(/[ -][A-Z0-9]{2,4}$/u, '');
    if (shorter === current) break;
    current = shorter;
  }
  return null;
};

const isKnownPaymentCard = (candidate: string): boolean => {
  const digits = candidate.replace(/[\s-]/gu, '');
  return (
    CARD_IIN_PATTERNS.some((pattern) => pattern.test(digits)) &&
    isValidLuhn(digits)
  );
};

const isPlausiblePhone = (candidate: string): boolean => {
  const trimmed = candidate.trim();
  if (/^\d{4}[-.]\d{2}[-.]\d{2}$/u.test(trimmed) || isValidSsn(trimmed)) {
    return false;
  }
  const digits = trimmed.replace(/\D/gu, '');
  return trimmed.startsWith('+')
    ? digits.length >= 8 && digits.length <= 15
    : digits.length >= 10 && digits.length <= 15;
};

const redactedOffsets = (block: ElementNode) => {
  const covered: boolean[] = [];

  for (const [leaf] of NodeApi.texts(block)) {
    covered.push(...Array.from(leaf.text, () => isRedacted(leaf)));
  }

  return covered;
};

const makeSpanId = (
  blockId: string,
  start: number,
  end: number,
  kind: SensitiveKind
) => `${blockId}:${start}:${end}:${kind}`;

const expandToSentence = (
  text: string,
  matchStart: number,
  matchEnd: number
): readonly [number, number] => {
  let start = 0;
  for (let i = matchStart - 1; i >= 0; i -= 1) {
    const ch = text[i];
    if (
      (ch === '.' || ch === '!' || ch === '?' || ch === '\n') &&
      i + 1 < matchStart
    ) {
      let next = i + 1;
      while (next < matchStart && /\s/u.test(text[next] ?? '')) next += 1;
      start = next;
      break;
    }
  }
  let end = text.length;
  for (let i = matchEnd; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '.' || ch === '!' || ch === '?') {
      end = i + 1;
      break;
    }
    if (ch === '\n') {
      end = i;
      break;
    }
  }
  return [start, end];
};

/**
 * Find unredacted PII, compensation, and privileged clauses deterministically
 * offline: SSN (SSA-validated), email, phone, IBAN (MOD-97), payment cards
 * (IIN+Luhn), salary/equity figures, internal notes, and legal privilege clauses.
 */
export const scanSensitiveSpans = (
  document: EditorDocumentValue
): readonly SensitiveSpan[] => {
  const spans: SensitiveSpan[] = [];

  for (const block of document.children) {
    if (!ElementApi.isElement(block)) continue;
    const blockId = block.id;

    if (typeof blockId !== 'string') continue;

    const text = NodeApi.string(block);
    const covered = redactedOffsets(block);
    const isOpen = (start: number, end: number) =>
      covered
        .slice(start, end)
        .some(
          (value, offset) => !value && /\S/u.test(text[start + offset] ?? '')
        );
    const found: SensitiveSpan[] = [];

    const addIfOpen = (
      kind: SensitiveKind,
      start: number,
      end: number,
      confidence: number,
      rationale: string,
      wholeBlock = false
    ) => {
      if (start < 0 || end <= start || end > text.length) return;
      const overlaps = found.some(
        (span) => span.start < end && span.end > start
      );
      if (overlaps || !isOpen(start, end)) return;
      found.push({
        blockId,
        confidence,
        end,
        id: makeSpanId(blockId, start, end, kind),
        kind,
        rationale,
        source: 'deterministic',
        start,
        text: text.slice(start, end),
        wholeBlock,
      });
    };

    if (INTERNAL_NOTE.test(text)) {
      addIfOpen(
        'note',
        0,
        text.length,
        0.94,
        'Internal note block — redacted completely from client copies.',
        true
      );
      spans.push(...found);
      continue;
    }

    if (PRIVILEGE_HEADER.test(text)) {
      addIfOpen(
        'privilege',
        0,
        text.length,
        0.96,
        'Privileged legal clause — whole block hidden from external disclosure.',
        true
      );
      spans.push(...found);
      continue;
    }

    for (const match of text.matchAll(INLINE_PRIVILEGE)) {
      const [sStart, sEnd] = expandToSentence(
        text,
        match.index,
        match.index + match[0].length
      );
      addIfOpen(
        'privilege',
        sStart,
        sEnd,
        0.91,
        `Legal privilege marker ("${match[0]}").`,
        sStart === 0 && sEnd === text.length
      );
    }

    for (const match of text.matchAll(IBAN_PATTERN)) {
      const validIban = trimIbanCandidate(match[0]);
      if (!validIban) continue;
      addIfOpen(
        'iban',
        match.index,
        match.index + validIban.length,
        0.98,
        'Valid IBAN verified by MOD-97 checksum.'
      );
    }

    for (const match of text.matchAll(CARD_PATTERN)) {
      if (!isKnownPaymentCard(match[0])) continue;
      addIfOpen(
        'credit-card',
        match.index,
        match.index + match[0].length,
        0.96,
        'Payment card verified by Luhn checksum.'
      );
    }

    for (const match of text.matchAll(SSN_PATTERN)) {
      if (!isValidSsn(match[0])) continue;
      addIfOpen(
        'ssn',
        match.index,
        match.index + match[0].length,
        0.97,
        'US tax ID / SSN format verified.'
      );
    }

    for (const match of text.matchAll(EMAIL_PATTERN)) {
      addIfOpen(
        'email',
        match.index,
        match.index + match[0].length,
        0.95,
        'Direct personal email address.'
      );
    }

    for (const match of text.matchAll(PHONE_PATTERN)) {
      if (!isPlausiblePhone(match[0])) continue;
      addIfOpen(
        'phone',
        match.index,
        match.index + match[0].length,
        0.86,
        'Direct telephone number.'
      );
    }

    for (const match of text.matchAll(EQUITY_OPTIONS_PATTERN)) {
      addIfOpen(
        'equity',
        match.index,
        match.index + match[0].length,
        0.9,
        'Equity grant share count.'
      );
    }

    for (const match of text.matchAll(EQUITY_PERCENT_PATTERN)) {
      addIfOpen(
        'equity',
        match.index,
        match.index + match[0].length,
        0.82,
        'Ownership percentage.'
      );
    }

    for (const match of text.matchAll(COMPENSATION_PATTERN)) {
      addIfOpen(
        'compensation',
        match.index,
        match.index + match[0].length,
        0.88,
        'Compensation or monetary figure.'
      );
    }

    spans.push(...found.sort((a, b) => a.start - b.start));
  }

  return spans;
};

/**
 * Run deterministic offline detection plus an optional pluggable AI scanner,
 * grounding AI quotes/offsets against live block text and discarding ungrounded
 * or already-redacted proposals.
 */
export const scanSensitiveSpansAsync = async (
  document: EditorDocumentValue,
  options?: Readonly<{
    aiScanner?: SensitiveAiScanner;
    signal?: AbortSignal;
  }>
): Promise<readonly SensitiveSpan[]> => {
  const deterministic = scanSensitiveSpans(document);
  if (!options?.aiScanner || options.signal?.aborted) {
    return deterministic;
  }

  const blockEntries = document.children
    .filter(
      (block): block is ElementNode & { id: string } =>
        typeof block.id === 'string'
    )
    .map((block) => ({
      blockId: block.id,
      covered: redactedOffsets(block),
      text: NodeApi.string(block),
    }));
  const byId = new Map(blockEntries.map((entry) => [entry.blockId, entry]));

  const aiRaw = await options.aiScanner({
    blocks: blockEntries.map(({ blockId, text }) => ({ blockId, text })),
    existing: deterministic,
    signal: options.signal,
  });

  const merged = [...deterministic];

  for (const proposal of aiRaw) {
    if (!SENSITIVE_KINDS.has(proposal.kind)) continue;
    if (
      typeof proposal.confidence !== 'number' ||
      !Number.isFinite(proposal.confidence) ||
      proposal.confidence < 0.5
    ) {
      continue;
    }

    const entry = byId.get(proposal.blockId);
    if (!entry || entry.text.length === 0) continue;

    let start: number;
    let end: number;
    let wholeBlock = proposal.wholeBlock === true;

    if (wholeBlock) {
      start = 0;
      end = entry.text.length;
    } else {
      const propStart = proposal.start;
      const propEnd = proposal.end;
      const hasValidNumericOffsets =
        typeof propStart === 'number' &&
        typeof propEnd === 'number' &&
        Number.isInteger(propStart) &&
        Number.isInteger(propEnd) &&
        propStart >= 0 &&
        propEnd > propStart &&
        propEnd <= entry.text.length;

      if (typeof proposal.quote === 'string' && proposal.quote.length > 0) {
        if (
          hasValidNumericOffsets &&
          entry.text.slice(propStart, propEnd) === proposal.quote
        ) {
          start = propStart;
          end = propEnd;
        } else {
          const idx = entry.text.indexOf(proposal.quote);
          if (idx === -1) continue;
          start = idx;
          end = idx + proposal.quote.length;
        }
        if (start === 0 && end === entry.text.length) wholeBlock = true;
      } else if (hasValidNumericOffsets) {
        start = propStart;
        end = propEnd;
        if (start === 0 && end === entry.text.length) wholeBlock = true;
      } else {
        continue;
      }
    }

    const isOpen = entry.covered
      .slice(start, end)
      .some(
        (value, offset) =>
          !value && /\S/u.test(entry.text[start + offset] ?? '')
      );
    if (!isOpen) continue;

    const overlaps = merged.some(
      (existing) =>
        existing.blockId === proposal.blockId &&
        (existing.wholeBlock || (existing.start < end && existing.end > start))
    );
    if (overlaps) continue;

    merged.push({
      blockId: proposal.blockId,
      confidence: Math.max(0, Math.min(1, proposal.confidence)),
      end,
      id: makeSpanId(proposal.blockId, start, end, proposal.kind),
      kind: proposal.kind,
      rationale:
        proposal.rationale.trim() || 'Flagged by AI disclosure scanner.',
      source: 'ai',
      start,
      text: entry.text.slice(start, end),
      wholeBlock,
    });
  }

  const order = new Map(blockEntries.map((entry, idx) => [entry.blockId, idx]));

  return merged.sort(
    (a, b) =>
      (order.get(a.blockId) ?? 0) - (order.get(b.blockId) ?? 0) ||
      a.start - b.start
  );
};
