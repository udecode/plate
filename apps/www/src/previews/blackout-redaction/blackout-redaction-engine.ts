import {
  type CodecEntry,
  definePlugin,
  type Descendant,
  docxRule,
  type Editor,
  type EditorDocumentValue,
  type ElementNode,
  HistoryPlugin,
  htmlRule,
  markSchema,
  markdownRule,
  type Path,
  property,
  isElementNode,
  isTextNode,
  nodeAt,
  nodeText,
  nodeTexts,
  historySnapshot,
  nodesById,
  nodesSet,
  nodesUnset,
  valueGet,
  undo,
  hasPlugin,
} from 'platejs';
import { pointAtOffset } from 'platejs/ai/artifacts';
import {
  type InkCopy,
  type InkLine,
  type InkMark,
  inkRemove,
  inkMark,
} from 'platejs/ink';
import { defineLens, type EditorLens } from 'platejs/lens';
import { scanMigrationDlpMatches } from 'platejs/workspace/migrator';

export const REDACTION_MARK = 'redacted' as const;
export const REDACTION_SENTINEL = 'REDACTED';

export const BaseRedactionPlugin = definePlugin({
  key: REDACTION_MARK,
  build: () => [
    markSchema(
      REDACTION_MARK,
      property.boolean({ default: false, omitDefault: true })
    ),
    docxRule(
      REDACTION_MARK,
      {
        encode: (context) =>
          (context as { value?: unknown }).value
            ? { backgroundColor: '#111111', color: '#ffffff' }
            : null,
      },
      true
    ),
    htmlRule(
      REDACTION_MARK,
      {
        decode: () => true,
        encode: (context: unknown) =>
          (context as { value?: unknown }).value
            ? { attributes: { 'data-redacted': 'true' }, tag: 'span' }
            : null,
        match: [{ attributes: { 'data-redacted': 'true' }, tag: 'span' }],
      },
      true
    ),
    markdownRule(REDACTION_MARK, { tag: 'redacted' } as CodecEntry, true),
  ],
});

export type BlackoutSpan = Readonly<{
  blockId: string;
  end: number;
  start: number;
}>;
export type BlackoutTarget = BlackoutSpan &
  Readonly<{ text: string; whole: boolean }>;
export type BlackoutWord = Readonly<{
  end: number;
  lineIndex: number;
  start: number;
  text: string;
}>;
export type ClientProjection = Readonly<{
  document: EditorDocumentValue;
  droppedBlockCount: number;
  redactedSpanCount: number;
}>;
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
export type SensitiveSpan = BlackoutSpan &
  Readonly<{
    confidence: number;
    id: string;
    kind: SensitiveKind;
    rationale: string;
    text: string;
    wholeBlock: boolean;
  }>;

const INTERNAL_NOTE = /^\s*Internal\b[^:]{0,40}\bNote:/u;
const PRIVILEGE_HEADER =
  /^\s*(?:attorney[\s-]client\s+(?:privileged?|communication)|privileged\s+(?:&|and)\s+confidential|attorney\s+work\s+product|work\s+product\s+doctrine|without\s+prejudice|counsel\s+eyes\s+only|litigation\s+hold|subject\s+to\s+(?:fre|rule)\s*408)/iu;
const INLINE_PRIVILEGE =
  /\b(?:attorney[\s-]client\s+(?:privileged?|communication)|privileged\s+(?:&|and)\s+confidential|attorney\s+work\s+product|work\s+product\s+doctrine|without\s+prejudice|counsel\s+eyes\s+only|litigation\s+hold|subject\s+to\s+legal\s+privilege|subject\s+to\s+(?:fre|rule)\s*408)\b/giu;
const LEADING_PUNCTUATION = /^["'([{“‘]+/u;
const TRAILING_PUNCTUATION = /[.,;:!?)\]}"'”’]+$/u;
const WHOLE_BLOCK_RATIO = 0.65;

const DLP_DETECTORS = ['iban', 'credit-card', 'ssn', 'email'] as const;
const DLP_META: Readonly<
  Record<
    (typeof DLP_DETECTORS)[number],
    readonly [confidence: number, rationale: string]
  >
> = {
  'credit-card': [0.96, 'Payment card verified by Luhn checksum.'],
  email: [0.95, 'Direct personal email address.'],
  iban: [0.98, 'Valid IBAN verified by MOD-97 checksum.'],
  ssn: [0.97, 'US tax ID / SSN format verified.'],
};

const WHOLE_BLOCK_RULES: ReadonlyArray<
  readonly [SensitiveKind, RegExp, number, string]
> = [
  [
    'note',
    INTERNAL_NOTE,
    0.94,
    'Internal note block — redacted completely from client copies.',
  ],
  [
    'privilege',
    PRIVILEGE_HEADER,
    0.96,
    'Privileged legal clause — whole block hidden from external disclosure.',
  ],
];

const isPlausiblePhone = (candidate: string): boolean => {
  const trimmed = candidate.trim();
  if (/^\d{4}[-.]\d{2}[-.]\d{2}$/u.test(trimmed) || isValidSsn(trimmed)) {
    return false;
  }
  const digits = trimmed.replace(/\D/gu, '');
  return (
    digits.length >= (trimmed.startsWith('+') ? 8 : 10) && digits.length <= 15
  );
};

const PATTERN_RULES: ReadonlyArray<
  readonly [SensitiveKind, RegExp, number, string, ((text: string) => boolean)?]
> = [
  [
    'phone',
    /(?<![\w-])(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)|\d{2,4})[\s.-]\d{2,4}[\s.-]\d{3,4}(?:[\s.-]\d{2,4})?(?![\w-])/gu,
    0.86,
    'Direct telephone number.',
    isPlausiblePhone,
  ],
  [
    'equity',
    /\b\d{1,3}(?:,\d{3})+ stock options\b/gu,
    0.9,
    'Equity grant share count.',
  ],
  ['equity', /\b\d+(?:\.\d+)?%/gu, 0.82, 'Ownership percentage.'],
  [
    'compensation',
    /\$\d{1,3}(?:,\d{3})+(?:\.\d{2})?|\$\d+(?:\.\d{2})?/gu,
    0.88,
    'Compensation or monetary figure.',
  ],
];

const isRedacted = (node: Descendant): boolean =>
  isTextNode(node) && node[REDACTION_MARK] === true;

const trimToken = (token: string): string =>
  token.replace(LEADING_PUNCTUATION, '').replace(TRAILING_PUNCTUATION, '');

export const isFullyRedactedBlock = (block: ElementNode): boolean => {
  let redacted = 0;
  let visible = 0;
  for (const [leaf] of nodeTexts(block)) {
    const count = leaf.text.replace(/\s/gu, '').length;
    if (isRedacted(leaf)) redacted += count;
    else visible += count;
  }
  return redacted > 0 && visible === 0;
};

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

const collapseRedactedChildren = (
  children: readonly Descendant[]
): Descendant[] => {
  const out: Descendant[] = [];
  for (const child of children) {
    if (isElementNode(child)) {
      out.push({
        ...child,
        children: collapseRedactedChildren(child.children),
      });
    } else if (isRedacted(child)) {
      const previous = out.at(-1);
      if (!previous || !isRedacted(previous)) {
        out.push({ [REDACTION_MARK]: true, text: REDACTION_SENTINEL });
      }
    } else {
      out.push(child);
    }
  }
  return out;
};

export const createRedactionVisibilityLens = (): EditorLens =>
  defineLens({
    blocks: {
      where: (block) => !isElementNode(block) || !isFullyRedactedBlock(block),
    },
    name: 'blackout-client',
    projectMeta: (meta) =>
      Object.fromEntries(
        Object.entries(meta).filter(([key]) => !key.startsWith('ink'))
      ),
    projectNodes: (nodes) =>
      nodes.map((node) =>
        isElementNode(node)
          ? { ...node, children: collapseRedactedChildren(node.children) }
          : node
      ),
    readOnly: true,
    records: (collection, id) =>
      !collection.startsWith('ink') &&
      !(collection === 'record-meta' && isInkMetaKey(id)),
  });

const CLIENT_REDACTION_LENS = createRedactionVisibilityLens();

export const projectClientDocument = (
  document: EditorDocumentValue
): ClientProjection => {
  const projected = CLIENT_REDACTION_LENS.projectValue(document);
  let redactedSpanCount = 0;
  for (const block of projected.children) {
    for (const [leaf] of nodeTexts(block)) {
      if (isRedacted(leaf)) redactedSpanCount += 1;
    }
  }
  const hasKeys = (obj: object | undefined) =>
    Boolean(obj && Object.keys(obj).length > 0);

  return {
    document: {
      children: projected.children,
      ...(hasKeys(projected.meta) ? { meta: projected.meta } : {}),
      ...(hasKeys(projected.records) ? { records: projected.records } : {}),
    },
    droppedBlockCount: document.children.length - projected.children.length,
    redactedSpanCount,
  };
};

export const verifyClientZeroLeak = (
  sourceDocument: EditorDocumentValue,
  clientDocument: EditorDocumentValue
): Readonly<{ leakedTokens: readonly string[]; ok: boolean }> => {
  const redactedRuns: string[] = [];
  const visible: string[] = [];

  for (const block of sourceDocument.children) {
    let run = '';
    for (const [leaf] of nodeTexts(block)) {
      if (isRedacted(leaf)) {
        run += leaf.text;
      } else {
        if (run) {
          redactedRuns.push(run);
          run = '';
        }
        visible.push(leaf.text);
      }
    }
    if (run) redactedRuns.push(run);
  }

  const visibleText = visible.join('\n');
  const clientText = clientDocument.children
    .map((block) => nodeText(block))
    .join('\n');
  const leakedTokens = [
    ...new Set(
      redactedRuns
        .flatMap((run) => run.split(/\s+/u))
        .map(trimToken)
        .filter((token) => token.length >= 3)
    ),
  ].filter(
    (token) => clientText.includes(token) && !visibleText.includes(token)
  );

  return { leakedTokens, ok: leakedTokens.length === 0 };
};

export const serializeClientPlainText = (
  clientDocument: EditorDocumentValue
): string =>
  clientDocument.children
    .map((block) =>
      [...nodeTexts(block)]
        .map(([leaf]) =>
          isRedacted(leaf) ? `[${REDACTION_SENTINEL}]` : leaf.text
        )
        .join('')
    )
    .join('\n\n');

const matchesWholeDlp = (
  candidate: string,
  detector: (typeof DLP_DETECTORS)[number]
): boolean =>
  scanMigrationDlpMatches(candidate, [detector]).some(
    (match) => match.start === 0 && match.end === candidate.length
  );

export const isValidSsn = (candidate: string): boolean =>
  matchesWholeDlp(candidate.trim(), 'ssn');

export const isValidLuhn = (candidate: string): boolean =>
  matchesWholeDlp(candidate.trim(), 'credit-card');

export const isValidIban = (candidate: string): boolean =>
  matchesWholeDlp(candidate.replace(/[\s-]+/gu, '').toUpperCase(), 'iban');

const expandToSentence = (
  text: string,
  matchStart: number,
  matchEnd: number
): readonly [number, number] => {
  const lead =
    text.slice(0, matchStart).match(/(?:^|[.!?\n]\s*)([^.!?\n]*)$/u)?.[1] ?? '';
  const tail = text.slice(matchEnd).match(/^[^.!?\n]*[.!?]?/u)?.[0] ?? '';
  return [matchStart - lead.length, matchEnd + tail.length];
};

export const scanSensitiveSpans = (
  document: EditorDocumentValue
): readonly SensitiveSpan[] => {
  const spans: SensitiveSpan[] = [];

  for (const block of document.children) {
    if (!isElementNode(block) || typeof block.id !== 'string') continue;

    const blockId = block.id;
    const text = nodeText(block);
    const covered: boolean[] = [];
    for (const [leaf] of nodeTexts(block)) {
      covered.push(...Array.from(leaf.text, () => isRedacted(leaf)));
    }

    const found: SensitiveSpan[] = [];
    const addIfOpen = (
      kind: SensitiveKind,
      start: number,
      end: number,
      confidence: number,
      rationale: string,
      wholeBlock = false
    ) => {
      if (
        start < 0 ||
        end <= start ||
        end > text.length ||
        found.some((span) => span.start < end && span.end > start) ||
        !covered
          .slice(start, end)
          .some((v, offset) => !v && /\S/u.test(text[start + offset] ?? ''))
      ) {
        return;
      }
      found.push({
        blockId,
        confidence,
        end,
        id: `${blockId}:${start}:${end}:${kind}`,
        kind,
        rationale,
        start,
        text: text.slice(start, end),
        wholeBlock,
      });
    };

    const wholeRule = WHOLE_BLOCK_RULES.find(([, re]) => re.test(text));
    if (wholeRule) {
      addIfOpen(wholeRule[0], 0, text.length, wholeRule[2], wholeRule[3], true);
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

    for (const match of scanMigrationDlpMatches(text, DLP_DETECTORS)) {
      const detector = match.detector as (typeof DLP_DETECTORS)[number];
      const [confidence, rationale] = DLP_META[detector];
      addIfOpen(detector, match.start, match.end, confidence, rationale);
    }

    for (const [
      kind,
      pattern,
      confidence,
      rationale,
      validate,
    ] of PATTERN_RULES) {
      for (const match of text.matchAll(pattern)) {
        if (!validate || validate(match[0])) {
          addIfOpen(
            kind,
            match.index,
            match.index + match[0].length,
            confidence,
            rationale
          );
        }
      }
    }

    spans.push(...found.sort((a, b) => a.start - b.start));
  }

  return spans;
};

export const extractBlackoutWords = (
  text: string,
  lines: readonly InkLine[]
): readonly BlackoutWord[] => {
  const words: BlackoutWord[] = [];
  for (const match of text.matchAll(/\S+/gu)) {
    const trimmed = trimToken(match[0]);
    if (!trimmed) continue;
    const start =
      match.index + (match[0].match(LEADING_PUNCTUATION)?.[0].length ?? 0);
    const line = lines.findIndex((candidate) => start < candidate.end);
    words.push({
      end: start + trimmed.length,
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
  const overlaps = words.map((word) =>
    runs.reduce(
      (max, run) =>
        Math.max(
          max,
          Math.min(run.end, word.end) - Math.max(run.start, word.start)
        ),
      0
    )
  );
  // Require >=2 overlapping chars (or full 1-char word) so a marker tip grazing
  // an adjacent word's edge never swallows that word into the redaction.
  const strictHit = words.map(
    (word, i) => overlaps[i] >= Math.min(2, word.text.length)
  );
  const hit = strictHit.some(Boolean)
    ? strictHit
    : overlaps.map((overlap) => overlap > 0);

  const lineRanges = new Map<number, [number, number]>();
  for (const [i, word] of words.entries()) {
    if (!hit[i]) continue;
    const range = lineRanges.get(word.lineIndex);
    if (range) range[1] = i;
    else lineRanges.set(word.lineIndex, [i, i]);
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
  for (let i = 0; i < words.length; i += 1) {
    if (!hit[i]) continue;
    let last = i;
    while (hit[last + 1]) last += 1;
    const { start } = words[i];
    const { end } = words[last];
    targets.push({
      blockId: copy.block,
      end,
      start,
      text: copy.text.slice(start, end),
      whole: false,
    });
    i = last;
  }
  return targets;
};

export const resolveBlackoutTargets = (
  mark: InkMark,
  readCopy: (copyId: string) => InkCopy | undefined
): readonly BlackoutTarget[] =>
  mark.margin !== undefined
    ? []
    : mark.blocks.flatMap((block) => {
        const copy = readCopy(block.copy);
        return copy ? resolveBlockTargets(copy, block.runs) : [];
      });

export const redactSensitiveSpans = (
  editor: Editor,
  spans: readonly BlackoutSpan[]
): number => {
  let applied = 0;
  if (spans.length === 0) return applied;

  editor.update((tx) => {
    for (const span of spans) {
      const entry = nodesById(tx, span.blockId);
      if (!entry || !isElementNode(entry.node)) continue;
      const anchor = pointAtOffset(entry.node, entry.path, span.start);
      const focus = pointAtOffset(entry.node, entry.path, span.end);
      if (!anchor || !focus) continue;

      nodesSet(
        tx,
        { [REDACTION_MARK]: true },
        { at: { anchor, focus }, match: isTextNode, split: true }
      );
      applied += 1;
    }
  });

  return applied;
};

export const applyBlackoutTargets = (
  editor: Editor,
  markId: string,
  targets: readonly BlackoutTarget[]
): number => {
  if (inkMark(editor, markId)) {
    if (
      hasPlugin(editor, HistoryPlugin) &&
      historySnapshot(editor).undos.length > 0
    ) {
      undo(editor);
    }
    if (inkMark(editor, markId)) {
      editor.update((tx) => {
        tx.history.skip();
        inkRemove(tx, [markId]);
      });
    }
  }
  return redactSensitiveSpans(editor, targets);
};

export const clearRedactionAt = (
  editor: Editor,
  parentPath: Path,
  text: object
): boolean => {
  const parent = nodeAt(valueGet(editor), parentPath);
  if (!parent || !isElementNode(parent)) return false;

  const siblings = parent.children;
  const index = (siblings as readonly object[]).indexOf(text);
  if (index === -1 || !isRedacted(siblings[index])) return false;

  let first = index;
  let last = index;
  while (siblings[first - 1] && isRedacted(siblings[first - 1])) first -= 1;
  while (siblings[last + 1] && isRedacted(siblings[last + 1])) last += 1;

  const lastNode = siblings[last];
  editor.update((tx) => {
    nodesUnset(tx, REDACTION_MARK, {
      at: {
        anchor: { offset: 0, path: [...parentPath, first] },
        focus: {
          offset: isTextNode(lastNode) ? lastNode.text.length : 0,
          path: [...parentPath, last],
        },
      },
      match: isTextNode,
      split: true,
    });
  });

  return true;
};
