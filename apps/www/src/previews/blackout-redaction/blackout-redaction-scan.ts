import {
  type DocumentJSON,
  isElementNode,
  isTextNode,
  type NodeJSON,
  type TextNode,
} from 'platejs';
import { scanMigrationDlpMatches } from 'platejs/labs/workspace/migrator';

import {
  type BlackoutSpan,
  INTERNAL_NOTE,
  isRedacted,
} from './blackout-redaction-model';

const nodeText = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(nodeText).join('') : node.text;

const textLeaves = (node: NodeJSON, out: TextNode[] = []): TextNode[] => {
  if (isTextNode(node)) {
    out.push(node);
  } else if (isElementNode(node)) {
    for (const child of node.children) textLeaves(child, out);
  }
  return out;
};

type SensitiveKind =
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
    highRisk: boolean;
    id: string;
    kind: SensitiveKind;
    rationale: string;
    text: string;
    wholeBlock: boolean;
  }>;

type Rule = Readonly<{
  confidence: number;
  kind: SensitiveKind;
  rationale: string;
}>;

type PatternRule = Rule &
  Readonly<{ accept?: (match: string) => boolean; pattern: RegExp }>;

const HIGH_RISK_KINDS: ReadonlySet<SensitiveKind> = new Set([
  'credit-card',
  'iban',
  'privilege',
  'ssn',
]);

const PRIVILEGE_TERMS =
  'attorney[\\s-]client\\s+(?:privileged?|communication)|privileged\\s+(?:&|and)\\s+confidential|attorney\\s+work\\s+product|work\\s+product\\s+doctrine|without\\s+prejudice|counsel\\s+eyes\\s+only|litigation\\s+hold|subject\\s+to\\s+(?:legal\\s+privilege|(?:fre|rule)\\s*408)';
const INLINE_PRIVILEGE = new RegExp(`\\b(?:${PRIVILEGE_TERMS})\\b`, 'iu');
const SENTENCE = /[^\s.!?][^.!?\n]*[.!?]?/gu;

const WHOLE_BLOCK_RULES: readonly PatternRule[] = [
  {
    confidence: 0.94,
    kind: 'note',
    pattern: INTERNAL_NOTE,
    rationale: 'Internal note, not for the client.',
  },
  {
    confidence: 0.96,
    kind: 'privilege',
    pattern: new RegExp(`^\\s*(?:${PRIVILEGE_TERMS})`, 'iu'),
    rationale: 'Legal advice, not for the client.',
  },
];

const DLP_DETECTORS = ['iban', 'credit-card', 'ssn', 'email'] as const;
const DLP_RULES: readonly Rule[] = [
  {
    confidence: 0.98,
    kind: 'iban',
    rationale: 'Bank account with a valid checksum.',
  },
  {
    confidence: 0.96,
    kind: 'credit-card',
    rationale: 'Payment card with a valid checksum.',
  },
  {
    confidence: 0.97,
    kind: 'ssn',
    rationale: 'US Social Security number.',
  },
  {
    confidence: 0.95,
    kind: 'email',
    rationale: 'Personal email address.',
  },
];

const PATTERN_RULES: readonly PatternRule[] = [
  {
    accept: (match) => {
      const digits = match.replace(/\D/gu, '').length;

      return digits >= (match.startsWith('+') ? 8 : 10) && digits <= 15;
    },
    confidence: 0.86,
    kind: 'phone',
    pattern:
      /(?<![\w-])(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)|\d{2,4})[\s.-]\d{2,4}[\s.-]\d{3,4}(?:[\s.-]\d{2,4})?(?![\w-])/gu,
    rationale: 'Direct phone number.',
  },
  {
    confidence: 0.9,
    kind: 'equity',
    pattern: /\b\d{1,3}(?:,\d{3})+ stock options\b/gu,
    rationale: 'Size of the equity grant.',
  },
  {
    confidence: 0.82,
    kind: 'equity',
    pattern: /\b\d+(?:\.\d+)?%/gu,
    rationale: 'Ownership percentage.',
  },
  {
    confidence: 0.88,
    kind: 'compensation',
    pattern: /\$\d{1,3}(?:,\d{3})+(?:\.\d{2})?|\$\d+(?:\.\d{2})?/gu,
    rationale: 'Salary, bonus or other amount.',
  },
];

const scanBlock = (
  blockId: string,
  text: string,
  visibleText: string
): SensitiveSpan[] => {
  const found: SensitiveSpan[] = [];
  const add = (
    { confidence, kind, rationale }: Rule,
    start: number,
    end: number
  ) => {
    if (
      !visibleText.slice(start, end).trim() ||
      found.some((span) => span.start < end && span.end > start)
    ) {
      return;
    }
    found.push({
      blockId,
      confidence,
      end,
      highRisk: HIGH_RISK_KINDS.has(kind),
      id: `${blockId}:${start}:${end}:${kind}`,
      kind,
      rationale,
      start,
      text: text.slice(start, end),
      wholeBlock: start === 0 && end === text.length,
    });
  };

  const wholeRule = WHOLE_BLOCK_RULES.find(({ pattern }) => pattern.test(text));
  if (wholeRule) {
    add(wholeRule, 0, text.length);
    return found;
  }

  for (const { 0: sentence, index } of text.matchAll(SENTENCE)) {
    const term = sentence.match(INLINE_PRIVILEGE)?.[0];
    if (term) {
      add(
        {
          confidence: 0.91,
          kind: 'privilege',
          rationale: `Contains "${term}".`,
        },
        index,
        index + sentence.length
      );
    }
  }
  for (const match of scanMigrationDlpMatches(text, DLP_DETECTORS)) {
    const rule = DLP_RULES.find(({ kind }) => kind === match.detector);
    if (rule) add(rule, match.start, match.end);
  }
  for (const rule of PATTERN_RULES) {
    for (const { 0: match, index } of text.matchAll(rule.pattern)) {
      if (rule.accept?.(match) ?? true) add(rule, index, index + match.length);
    }
  }

  return found.sort((a, b) => a.start - b.start);
};

/** Finds sensitive text that is still visible, in document order. */
export const scanSensitiveSpans = (document: DocumentJSON): SensitiveSpan[] =>
  document.children.flatMap((block) => {
    if (!isElementNode(block) || typeof block.id !== 'string') return [];
    const visibleText = textLeaves(block)
      .map((leaf) =>
        isRedacted(leaf) ? ' '.repeat(leaf.text.length) : leaf.text
      )
      .join('');

    return scanBlock(block.id, nodeText(block), visibleText);
  });
