import {
  defineLens,
  definePlugin,
  type Descendant,
  type Editor,
  type EditorDocumentValue,
  type EditorLens,
  type Element,
  ElementApi,
  HistoryPlugin,
  NodeApi,
  type Path,
  type Point,
  property,
  TextApi,
} from 'platejs';
import {
  BaseInkPlugin,
  type InkCopy,
  type InkLine,
  type InkMark,
} from 'platejs/ink';

/** Text property every redacted span carries. */
export const REDACTION_MARK = 'redacted' as const;

/** Fixed text that replaces every redacted run in a client projection. */
export const REDACTION_SENTINEL = 'REDACTED';

/**
 * Boolean `redacted` mark. HTML uses `<span data-redacted="true">` so it never
 * collides with the highlight plugin's `<mark>`; DOCX has no redaction run
 * property, so it draws a dark bar and relies on `projectClientDocument` to
 * strip the text before export.
 */
export const BaseRedactionPlugin = definePlugin(REDACTION_MARK, {
  schema: {
    mark: property.boolean({ default: false, omitDefault: true }),
  },
  formats: ({ defineFormats }) =>
    defineFormats({
      docx: {
        encode: ({ value }) =>
          value ? { backgroundColor: '#111111', color: '#ffffff' } : null,
      },
      html: {
        decode: () => true,
        encode: ({ value }) =>
          value
            ? { attributes: { 'data-redacted': 'true' }, tag: 'span' }
            : null,
        match: [{ attributes: { 'data-redacted': 'true' }, tag: 'span' }],
      },
      markdown: { tag: 'redacted' },
    }),
});

/** One character span to redact inside a block, in block text offsets. */
export type BlackoutSpan = Readonly<{
  blockId: string;
  end: number;
  start: number;
}>;

/** A span a marker stroke covered, plus whether it snapped to the whole block. */
export type BlackoutTarget = BlackoutSpan &
  Readonly<{ text: string; whole: boolean }>;

/** One word token of a block, with sentence punctuation trimmed off its edges. */
export type BlackoutWord = Readonly<{
  end: number;
  lineIndex: number;
  start: number;
  text: string;
}>;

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

/** Result of projecting an author document into its client-safe copy. */
export type ClientProjection = Readonly<{
  document: EditorDocumentValue;
  droppedBlockCount: number;
  redactedSpanCount: number;
  strippedCharCount: number;
}>;

const INTERNAL_NOTE = /^\s*Internal\b[^:]{0,40}\bNote:/u;
const PRIVILEGE_HEADER =
  /^\s*(?:attorney[\s-]client\s+(?:privileged?|communication)|privileged\s+(?:&|and)\s+confidential|attorney\s+work\s+product|work\s+product\s+doctrine|without\s+prejudice|counsel\s+eyes\s+only|litigation\s+hold|subject\s+to\s+(?:fre|rule)\s*408)/iu;
const INLINE_PRIVILEGE =
  /\b(?:attorney[\s-]client\s+(?:privileged?|communication)|privileged\s+(?:&|and)\s+confidential|attorney\s+work\s+product|work\s+product\s+doctrine|without\s+prejudice|counsel\s+eyes\s+only|litigation\s+hold|subject\s+to\s+legal\s+privilege|subject\s+to\s+(?:fre|rule)\s*408)\b/giu;
const LEADING_PUNCTUATION = /^["'([{“‘]+/u;
const TRAILING_PUNCTUATION = /[.,;:!?)\]}"'”’]+$/u;
const WHOLE_BLOCK_RATIO = 0.65;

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

const isRedacted = (node: Descendant) =>
  TextApi.isText(node) && node[REDACTION_MARK] === true;

const countVisibleChars = (text: string) => text.replace(/\s/gu, '').length;

/** Whether every non-whitespace character of a block is redacted. */
export const isFullyRedactedBlock = (block: Element): boolean => {
  let redacted = 0;
  let visible = 0;

  for (const [leaf] of NodeApi.texts(block)) {
    if (isRedacted(leaf)) redacted += countVisibleChars(leaf.text);
    else visible += countVisibleChars(leaf.text);
  }

  return redacted > 0 && visible === 0;
};

/**
 * Visibility lens that hides every fully redacted block from AI agents and
 * draft sessions.
 */
export const createRedactionVisibilityLens = (): EditorLens =>
  defineLens({
    blocks: {
      where: (block) => !isFullyRedactedBlock(block),
    },
  });

const isInkMetaKey = (key: string): boolean => {
  try {
    const parsed: unknown = JSON.parse(key);

    return (
      Array.isArray(parsed) &&
      typeof parsed[0] === 'string' &&
      parsed[0].startsWith('ink')
    );
  } catch {
    return false;
  }
};

const withoutInkRecords = (
  records: EditorDocumentValue['records']
): EditorDocumentValue['records'] => {
  if (!records) return undefined;

  const out: Record<string, Record<string, Record<string, unknown>>> = {};

  for (const [set, entries] of Object.entries(records)) {
    if (set.startsWith('ink')) continue;
    if (set === 'record-meta') {
      const kept = Object.entries(entries).filter(([k]) => !isInkMetaKey(k));

      if (kept.length > 0) out[set] = Object.fromEntries(kept);
      continue;
    }
    out[set] = entries;
  }

  return Object.keys(out).length > 0 ? out : undefined;
};

/**
 * Project an author document into the copy a client may receive: fully redacted
 * blocks are dropped, every other redacted run becomes one fixed
 * `REDACTED` leaf, and ink records never leave.
 */
export const projectClientDocument = (
  document: EditorDocumentValue
): ClientProjection => {
  let redactedSpanCount = 0;
  let strippedCharCount = 0;

  const projectChildren = (children: readonly Descendant[]): Descendant[] => {
    const out: Descendant[] = [];

    for (const child of children) {
      if (ElementApi.isElement(child)) {
        out.push({ ...child, children: projectChildren(child.children) });
      } else if (isRedacted(child)) {
        strippedCharCount += child.text.length;

        const previous = out.at(-1);

        if (previous && isRedacted(previous)) continue;
        redactedSpanCount += 1;
        out.push({ [REDACTION_MARK]: true, text: REDACTION_SENTINEL });
      } else {
        out.push(child);
      }
    }

    return out;
  };

  const kept = document.children.filter(
    (block) => !isFullyRedactedBlock(block)
  );
  const children = kept.map((block) => ({
    ...block,
    children: projectChildren(block.children),
  }));
  const records = withoutInkRecords(document.records);
  const meta = document.meta
    ? (() => {
        const keptMeta = Object.entries(document.meta).filter(
          ([key]) => !key.startsWith('ink')
        );

        return keptMeta.length > 0 ? Object.fromEntries(keptMeta) : undefined;
      })()
    : undefined;

  return {
    document: {
      children,
      ...(meta ? { meta } : {}),
      ...(records ? { records } : {}),
    },
    droppedBlockCount: document.children.length - kept.length,
    redactedSpanCount,
    strippedCharCount,
  };
};

const trimToken = (token: string) =>
  token.replace(LEADING_PUNCTUATION, '').replace(TRAILING_PUNCTUATION, '');

const collectTexts = (document: EditorDocumentValue) => {
  const redactedRuns: string[] = [];
  const visible: string[] = [];

  for (const block of document.children) {
    let run = '';

    for (const [leaf] of NodeApi.texts(block)) {
      if (isRedacted(leaf)) {
        run += leaf.text;
        continue;
      }
      if (run) redactedRuns.push(run);
      run = '';
      visible.push(leaf.text);
    }
    if (run) redactedRuns.push(run);
  }

  return { redactedRuns, visible: visible.join('\n') };
};

/**
 * Prove a client copy holds none of the source's redacted tokens (three or more
 * characters). A token that also appears in unredacted source text is not a
 * leak, because the client may legitimately see that other occurrence.
 */
export const verifyClientZeroLeak = (
  sourceDocument: EditorDocumentValue,
  clientDocument: EditorDocumentValue
): Readonly<{ leakedTokens: readonly string[]; ok: boolean }> => {
  const source = collectTexts(sourceDocument);
  const client = collectTexts(clientDocument);
  const clientText = [client.visible, ...client.redactedRuns].join('\n');
  const tokens = new Set(
    source.redactedRuns
      .flatMap((run) => run.split(/\s+/u))
      .map(trimToken)
      .filter((token) => token.length >= 3)
  );
  const leakedTokens = [...tokens].filter(
    (token) => clientText.includes(token) && !source.visible.includes(token)
  );

  return { leakedTokens, ok: leakedTokens.length === 0 };
};

/** Plain text of a client projection, with each redacted run shown as `[REDACTED]`. */
export const serializeClientPlainText = (
  clientDocument: EditorDocumentValue
): string =>
  clientDocument.children
    .map((block) =>
      [...NodeApi.texts(block)]
        .map(([leaf]) =>
          isRedacted(leaf) ? `[${REDACTION_SENTINEL}]` : leaf.text
        )
        .join('')
    )
    .join('\n\n');

/**
 * Split block text into word tokens. Leading `$`, digits, dashes, `%`, `@`, and
 * inner punctuation stay intact; only sentence punctuation at a word's edges is
 * trimmed, so `$285,000,` yields `$285,000`.
 */
export const extractBlackoutWords = (
  text: string,
  lines: readonly InkLine[]
): readonly BlackoutWord[] => {
  const words: BlackoutWord[] = [];

  for (const match of text.matchAll(/\S+/gu)) {
    const raw = match[0];
    const lead = raw.match(LEADING_PUNCTUATION)?.[0].length ?? 0;
    const trimmed = trimToken(raw);

    if (!trimmed) continue;

    const start = match.index + lead;
    const end = start + trimmed.length;
    const line = lines.findIndex((candidate) => start < candidate.end);

    words.push({
      end,
      lineIndex: line === -1 ? Math.max(0, lines.length - 1) : line,
      start,
      text: trimmed,
    });
  }

  return words;
};

const resolveBlockTargets = (
  copy: InkCopy,
  runs: InkMark['blocks'][number]['runs']
): BlackoutTarget[] => {
  const words = extractBlackoutWords(copy.text, copy.lines);
  const wordOverlap = (word: BlackoutWord) =>
    runs.reduce((max, run) => {
      const overlap =
        Math.min(run.end, word.end) - Math.max(run.start, word.start);

      return Math.max(max, overlap);
    }, 0);
  const overlaps = words.map(wordOverlap);
  // Require at least 2 overlapping chars (or the full word for 1-char words) so
  // a thick marker's rounded tip grazing a neighboring word's edge never pulls
  // that adjacent word into the redaction.
  const strictHit = words.map(
    (word, index) => overlaps[index] >= Math.min(2, word.text.length)
  );
  const hit = strictHit.some(Boolean)
    ? strictHit
    : overlaps.map((overlap) => overlap > 0);
  const lineRanges = new Map<number, readonly [first: number, last: number]>();

  for (const [index, word] of words.entries()) {
    if (!hit[index]) continue;

    const range = lineRanges.get(word.lineIndex);

    lineRanges.set(word.lineIndex, [range?.[0] ?? index, index]);
  }
  for (const [first, last] of lineRanges.values()) {
    hit.fill(true, first, last + 1);
  }

  const hitCount = hit.filter(Boolean).length;

  if (hitCount === 0) return [];
  if (
    hitCount / words.length >= WHOLE_BLOCK_RATIO ||
    INTERNAL_NOTE.test(copy.text)
  ) {
    return [
      {
        blockId: copy.block,
        end: copy.text.length,
        start: 0,
        text: copy.text,
        whole: true,
      },
    ];
  }

  const targets: BlackoutTarget[] = [];

  for (let index = 0; index < words.length; index += 1) {
    if (!hit[index]) continue;

    let last = index;

    while (hit[last + 1]) last += 1;

    const { start } = words[index];
    const { end } = words[last];

    targets.push({
      blockId: copy.block,
      end,
      start,
      text: copy.text.slice(start, end),
      whole: false,
    });
    index = last;
  }

  return targets;
};

/**
 * Resolve a committed marker stroke into redaction targets across every block
 * it touched. The stroke's stored word runs pick the hit words; gaps between
 * hits on one line are filled so a fast stroke never skips a short word, and a
 * stroke over most of a block (or any internal note) takes the whole block.
 */
export const resolveBlackoutTargets = (
  mark: InkMark,
  readCopy: (copyId: string) => InkCopy | undefined
): readonly BlackoutTarget[] => {
  if (mark.margin !== undefined) return [];

  return mark.blocks.flatMap((block) => {
    const copy = readCopy(block.copy);

    return copy ? resolveBlockTargets(copy, block.runs) : [];
  });
};

const isInsideVoidDescendant = (
  editor: Editor,
  rootNode: Element,
  relativePath: Path
): boolean => {
  let current: Element = rootNode;

  for (let i = 0; i < relativePath.length - 1; i += 1) {
    const child = current.children[relativePath[i]];

    if (!child || !ElementApi.isElement(child)) break;
    if (editor.read.schema.isVoid(child)) return true;

    current = child;
  }

  return false;
};

const resolveInkOffsetToPoint = (
  editor: Editor,
  node: Element,
  blockPath: Path,
  charOffset: number,
  affinity: 'end' | 'start' = 'start'
): Point | null => {
  const texts = [...NodeApi.texts(node)].filter(
    ([, relativePath]) => !isInsideVoidDescendant(editor, node, relativePath)
  );
  let remaining = charOffset;

  for (let i = 0; i < texts.length; i += 1) {
    const [textNode, relativePath] = texts[i];
    const isLast = i === texts.length - 1;
    const matches =
      affinity === 'end'
        ? remaining <= textNode.text.length
        : remaining < textNode.text.length ||
          (isLast && remaining <= textNode.text.length);

    if (matches) {
      return {
        offset: Math.max(0, Math.min(remaining, textNode.text.length)),
        path: [...blockPath, ...relativePath],
      };
    }

    remaining -= textNode.text.length;
  }

  return null;
};

const consumeMarkerMark = (editor: Editor, markId: string): void => {
  const ink = editor.plugin(BaseInkPlugin);

  if (!ink.read.mark(markId)) return;

  const history = editor.plugin(HistoryPlugin);

  if (history.installed && editor.read.history().undos.length > 0) {
    history.api.undo();
  }

  if (ink.read.mark(markId)) {
    editor.update((tx) => {
      tx.history.skip();
      tx.plugin(BaseInkPlugin).remove([markId]);
    });
  }
};

const redactSpans = (editor: Editor, spans: readonly BlackoutSpan[]) => {
  let applied = 0;

  if (spans.length === 0) return applied;

  editor.update((tx) => {
    for (const span of spans) {
      const entry = tx.nodes.byId(span.blockId);

      if (!entry || !ElementApi.isElement(entry.node)) continue;

      const anchor = resolveInkOffsetToPoint(
        editor,
        entry.node,
        entry.path,
        span.start,
        'start'
      );
      const focus = resolveInkOffsetToPoint(
        editor,
        entry.node,
        entry.path,
        span.end,
        'end'
      );

      if (!anchor || !focus) continue;

      tx.nodes.set(
        { [REDACTION_MARK]: true },
        { at: { anchor, focus }, match: TextApi.isText, split: true }
      );
      applied += 1;
    }
  });

  return applied;
};

/**
 * Turn a marker stroke into `redacted` marks: the transient ink mark leaves the
 * document and the undo stack first, so one undo restores the text without
 * reviving raw ink.
 */
export const applyBlackoutTargets = (
  editor: Editor,
  markId: string,
  targets: readonly BlackoutTarget[]
): number => {
  consumeMarkerMark(editor, markId);

  return redactSpans(editor, targets);
};

/**
 * Remove the redaction from the whole contiguous redacted run that holds the
 * rendered text node `text` (matched by identity), a child of the element at
 * `parentPath`.
 */
export const clearRedactionAt = (
  editor: Editor,
  parentPath: Path,
  text: object
): boolean => {
  const [rootIndex = -1, ...rest] = parentPath;
  let parent: Descendant | undefined = editor.read.value().children[rootIndex];

  for (const index of rest) {
    parent = ElementApi.isElement(parent) ? parent.children[index] : undefined;
  }
  if (!ElementApi.isElement(parent)) return false;

  const siblings = parent.children;
  const nodes: readonly object[] = siblings;
  const index = nodes.indexOf(text);

  if (index === -1 || !isRedacted(siblings[index])) return false;

  let first = index;
  let last = index;

  while (siblings[first - 1] && isRedacted(siblings[first - 1])) first -= 1;
  while (siblings[last + 1] && isRedacted(siblings[last + 1])) last += 1;

  const lastNode = siblings[last];

  editor.update((tx) => {
    tx.nodes.unset(REDACTION_MARK, {
      at: {
        anchor: { offset: 0, path: [...parentPath, first] },
        focus: {
          offset: TextApi.isText(lastNode) ? lastNode.text.length : 0,
          path: [...parentPath, last],
        },
      },
      match: TextApi.isText,
      split: true,
    });
  });

  return true;
};

const redactedOffsets = (block: Element) => {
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
      (block): block is Element & { id: string } => typeof block.id === 'string'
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

/** Redact one or more proposed blackout spans in a single undoable Plate transaction. */
export const redactSensitiveSpans = (
  editor: Editor,
  spans: readonly BlackoutSpan[]
): number => redactSpans(editor, spans);

/** Redact every span `scanSensitiveSpans` finds in one undoable step. */
export const redactAllSensitiveSpans = (editor: Editor): number =>
  redactSpans(editor, scanSensitiveSpans(editor.read.value()));
