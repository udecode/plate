import {
  createEditorView,
  ElementApi,
  NodeApi,
  type Path,
  type Point,
  type Value,
} from 'platejs';
import {
  type AuthoredChange,
  AuthoredPlugin,
  projectAuthoredDocument,
} from 'platejs/authored';
import type { Editor } from 'platejs/react';

/** Author id attached to every tracked suggestion created by the tone morpher. */
export const TONE_MORPH_AUTHOR_ID = 'tone-morph' as const;

/** Change id attached to the live pending tone-morph suggestion. */
export const TONE_MORPH_CHANGE_ID = 'tone-morph-active' as const;

/** Neutral baseline position on the 0–100 morph axis (zero pending diffs). */
export const TONE_MORPH_BASELINE_POSITION = 50;

/** Named detent ids along the continuous tone and length axis. */
export type ToneMorphStopId =
  | 'casual'
  | 'formal'
  | 'legal'
  | 'original'
  | 'short';

/** One named detent on the 0–100 continuous tone and length slider. */
export type ToneMorphStop = Readonly<{
  hint: string;
  id: ToneMorphStopId;
  label: string;
  value: number;
}>;

/** Ordered detents from concise/casual (left) through original (center) to formal/legal (right). */
export const TONE_MORPH_STOPS: readonly ToneMorphStop[] = [
  { hint: 'Tight TL;DR', id: 'short', label: 'Short', value: 0 },
  { hint: 'Warm & direct', id: 'casual', label: 'Casual', value: 25 },
  { hint: 'Your draft', id: 'original', label: 'Original', value: 50 },
  { hint: 'Executive note', id: 'formal', label: 'Formal', value: 75 },
  { hint: 'Contract clause', id: 'legal', label: 'Legal', value: 100 },
];

/** Single word-level diff operation between baseline prose and a morphed target. */
export type WordDiffOp = Readonly<{
  kind: 'delete' | 'equal' | 'insert';
  text: string;
}>;

/** Coalesced character-range edit hunk inside a single paragraph. */
export type ParagraphDiffHunk = Readonly<{
  deleteText: string;
  end: number;
  insertText: string;
  start: number;
}>;

/** Live metrics describing the active tone morph state against the accepted draft. */
export type ToneMorphMetrics = Readonly<{
  addedWords: number;
  hunkCount: number;
  nearestStop: ToneMorphStop;
  position: number;
  removedWords: number;
  wordDelta: number;
  wordsAfter: number;
  wordsBefore: number;
}>;

/** Preset rewrites for one seeded paragraph across every non-original stop. */
export type ToneMorphParagraphVariants = Readonly<{
  casual: string;
  formal: string;
  legal: string;
  original: string;
  short: string;
}>;

/** Seeded customer renewal note paragraphs with authored variants across all 5 stops. */
export const TONE_MORPH_PRESET_PARAGRAPHS: readonly ToneMorphParagraphVariants[] =
  [
    {
      casual:
        "Hey — quick heads-up: we're pushing the rollout two weeks to May 18 so everything lands smoothly. To say thanks for bearing with us, we're bumping your workspace to a 99.95% uptime SLA and knocking 20% off your next invoice automatically.",
      formal:
        'Please be advised that the enterprise deployment schedule has been revised by two weeks to May 18 to complete final load verification. In recognition of this adjustment, we are elevating your workspace to a 99.95% uptime SLA and issuing a 20% statement credit on your forthcoming invoice.',
      legal:
        "Pursuant to Section 4.2, Provider hereby notifies Customer that the Scheduled Deployment Date is extended by fourteen (14) calendar days to May 18 solely to complete final load-testing milestones. Notwithstanding the foregoing, Provider shall upgrade Customer's workspace to a 99.95% Monthly Uptime Commitment and apply a non-refundable twenty percent (20%) service credit against the immediately succeeding invoice.",
      original:
        'We are moving the enterprise rollout by two weeks to May 18 so our team can finish load testing. As an apology for the delay, we are upgrading your workspace to a 99.95% uptime SLA and applying a 20% credit to your next invoice.',
      short:
        'Rollout moves two weeks to May 18 for final load testing. Your workspace now includes a 99.95% uptime SLA and an automatic 20% credit on your next invoice.',
    },
    {
      casual:
        "Ping me by Friday if you'd like early sandbox access before we flip the switch — always happy to chat.",
      formal:
        'Kindly respond by Friday should your team require early sandbox access prior to cutover, and please contact us with any inquiries.',
      legal:
        "Customer may elect early staging access by written notice delivered no later than 5:00 p.m. Friday prior to the Cutover Date; all inquiries shall be directed to Provider's designated representative.",
      original:
        'Reply by Friday if you want early sandbox access before the cutover, or reach out anytime with questions.',
      short: 'Reply by Friday for early sandbox access.',
    },
  ];

/** Default lived-in document value for `/blocks/tone-morph-demo`. */
export const createToneMorphInitialValue = (): Value => [
  {
    children: [{ text: 'Enterprise Renewal Note' }],
    id: 'tone-morph-title',
    level: 2,
    type: 'heading',
  },
  {
    children: [{ text: TONE_MORPH_PRESET_PARAGRAPHS[0].original }],
    id: 'tone-morph-p1',
    type: 'paragraph',
  },
  {
    children: [{ text: TONE_MORPH_PRESET_PARAGRAPHS[1].original }],
    id: 'tone-morph-p2',
    type: 'paragraph',
  },
];

/** Clamp a slider value onto the 0–100 integer range. */
export const clampMorphPosition = (position: number): number => {
  if (!Number.isFinite(position)) return TONE_MORPH_BASELINE_POSITION;

  return Math.max(0, Math.min(100, Math.round(position)));
};

/** Return the closest named stop for any 0–100 slider position. */
export const nearestMorphStop = (position: number): ToneMorphStop => {
  const clamped = clampMorphPosition(position);
  let best = TONE_MORPH_STOPS[2];
  let bestDistance = Math.abs(clamped - best.value);

  for (const stop of TONE_MORPH_STOPS) {
    const distance = Math.abs(clamped - stop.value);

    if (distance < bestDistance) {
      best = stop;
      bestDistance = distance;
    }
  }

  return best;
};

/** Count visible words in a string for live word-delta readouts. */
export const countWords = (text: string): number => {
  const trimmed = text.trim();

  if (!trimmed) return 0;

  return trimmed.split(/\s+/u).length;
};

const normalizeMatchKey = (text: string): string =>
  text
    .toLowerCase()
    .replaceAll(/[“”"'’`.,!?;:()—–-]/gu, ' ')
    .replaceAll(/\s+/gu, ' ')
    .trim();

const PRESET_LOOKUP: ReadonlyMap<string, ToneMorphParagraphVariants> = new Map(
  TONE_MORPH_PRESET_PARAGRAPHS.map((entry) => [
    normalizeMatchKey(entry.original),
    entry,
  ])
);

const splitTokens = (text: string): string[] => {
  if (!text) return [];

  return (
    text.match(/\s+|[\p{L}\p{N}%$]+(?:['’.–-][\p{L}\p{N}]+)*|[^\s]/gu) ?? []
  );
};

const isWhitespaceToken = (token: string): boolean => /^\s+$/u.test(token);

/**
 * Compute a word-boundary diff between `before` and `after` using LCS on
 * alternating word and whitespace tokens, then coalesce adjacent single-space
 * bridges inside a replacement so red/green spans read as whole phrases.
 */
export const diffWords = (
  before: string,
  after: string
): readonly WordDiffOp[] => {
  if (before === after) {
    return before ? [{ kind: 'equal', text: before }] : [];
  }

  const a = splitTokens(before);
  const b = splitTokens(after);
  const m = a.length;
  const n = b.length;

  // Guard against quadratic blowup on unusually huge pasted paragraphs.
  if (m * n > 60_000) {
    const ops: WordDiffOp[] = [];

    if (before) ops.push({ kind: 'delete', text: before });
    if (after) ops.push({ kind: 'insert', text: after });

    return ops;
  }

  const dp = new Uint32Array((m + 1) * (n + 1));
  const stride = n + 1;

  for (let i = m - 1; i >= 0; i -= 1) {
    const row = i * stride;
    const nextRow = (i + 1) * stride;

    for (let j = n - 1; j >= 0; j -= 1) {
      dp[row + j] =
        a[i] === b[j]
          ? dp[nextRow + j + 1] + 1
          : Math.max(dp[nextRow + j], dp[row + j + 1]);
    }
  }

  const raw: WordDiffOp[] = [];
  let i = 0;
  let j = 0;

  while (i < m && j < n) {
    if (a[i] === b[j]) {
      raw.push({ kind: 'equal', text: a[i] });
      i += 1;
      j += 1;
    } else if (dp[(i + 1) * stride + j] >= dp[i * stride + j + 1]) {
      raw.push({ kind: 'delete', text: a[i] });
      i += 1;
    } else {
      raw.push({ kind: 'insert', text: b[j] });
      j += 1;
    }
  }

  while (i < m) {
    raw.push({ kind: 'delete', text: a[i] });
    i += 1;
  }

  while (j < n) {
    raw.push({ kind: 'insert', text: b[j] });
    j += 1;
  }

  // Coalesce consecutive operations of the same kind first.
  const merged: Array<{ kind: WordDiffOp['kind']; text: string }> = [];

  for (const op of raw) {
    const prev = merged.at(-1);

    if (prev && prev.kind === op.kind) {
      prev.text += op.text;
    } else {
      merged.push({ ...op });
    }
  }

  // Absorb isolated whitespace equals trapped between changed spans so
  // multi-word replacements render as one red strike + one green insert.
  const smoothed: Array<{ kind: WordDiffOp['kind']; text: string }> = [];

  for (let idx = 0; idx < merged.length; idx += 1) {
    const current = merged[idx];
    const prev = smoothed.at(-1);
    const next = merged[idx + 1];

    if (
      current.kind === 'equal' &&
      isWhitespaceToken(current.text) &&
      prev &&
      prev.kind !== 'equal' &&
      next &&
      next.kind !== 'equal'
    ) {
      smoothed.push({ kind: 'delete', text: current.text });
      smoothed.push({ kind: 'insert', text: current.text });
    } else {
      smoothed.push(current);
    }
  }

  // Group contiguous non-equal runs as deletes followed by inserts.
  const result: WordDiffOp[] = [];
  let runDel = '';
  let runIns = '';

  const flushRun = () => {
    if (runDel) result.push({ kind: 'delete', text: runDel });
    if (runIns) result.push({ kind: 'insert', text: runIns });
    runDel = '';
    runIns = '';
  };

  for (const op of smoothed) {
    if (op.kind === 'equal') {
      flushRun();
      const prev = result.at(-1);

      if (prev && prev.kind === 'equal') {
        result[result.length - 1] = {
          kind: 'equal',
          text: prev.text + op.text,
        };
      } else {
        result.push(op);
      }
    } else if (op.kind === 'delete') {
      runDel += op.text;
    } else {
      runIns += op.text;
    }
  }

  flushRun();

  return result;
};

/** Convert word-diff operations into ordered character-range hunks on `before`. */
export const buildParagraphHunks = (
  before: string,
  after: string
): readonly ParagraphDiffHunk[] => {
  const ops = diffWords(before, after);
  const hunks: ParagraphDiffHunk[] = [];
  let cursor = 0;
  let index = 0;

  while (index < ops.length) {
    const op = ops[index];

    if (op.kind === 'equal') {
      cursor += op.text.length;
      index += 1;
      continue;
    }

    const start = cursor;
    let deleteText = '';
    let insertText = '';

    while (index < ops.length && ops[index].kind !== 'equal') {
      const part = ops[index];

      if (part.kind === 'delete') {
        deleteText += part.text;
        cursor += part.text.length;
      } else {
        insertText += part.text;
      }
      index += 1;
    }

    // Trim shared leading/trailing whitespace so red/green badges stay tight.
    let trimLead = 0;
    while (
      trimLead < deleteText.length &&
      trimLead < insertText.length &&
      deleteText[trimLead] === insertText[trimLead] &&
      /\s/u.test(deleteText[trimLead])
    ) {
      trimLead += 1;
    }

    let trimTrail = 0;
    while (
      trimTrail < deleteText.length - trimLead &&
      trimTrail < insertText.length - trimLead &&
      deleteText[deleteText.length - 1 - trimTrail] ===
        insertText[insertText.length - 1 - trimTrail] &&
      /\s/u.test(deleteText[deleteText.length - 1 - trimTrail])
    ) {
      trimTrail += 1;
    }

    const trimmedStart = start + trimLead;
    const trimmedDel = deleteText.slice(
      trimLead,
      deleteText.length - trimTrail
    );
    const trimmedIns = insertText.slice(
      trimLead,
      insertText.length - trimTrail
    );

    if (trimmedDel || trimmedIns) {
      hunks.push({
        deleteText: trimmedDel,
        end: trimmedStart + trimmedDel.length,
        insertText: trimmedIns,
        start: trimmedStart,
      });
    }
  }

  return hunks;
};

/**
 * Progressively blend from `fromText` to `toText` by activating the first
 * `round(progress * hunks.length)` phrase hunks in reading order.
 */
export const interpolateParagraphText = (
  fromText: string,
  toText: string,
  progress: number
): string => {
  if (progress <= 0 || fromText === toText) return fromText;
  if (progress >= 1) return toText;

  const hunks = buildParagraphHunks(fromText, toText);

  if (hunks.length === 0) return fromText;

  const activeCount = Math.round(progress * hunks.length);

  if (activeCount <= 0) return fromText;
  if (activeCount >= hunks.length) return toText;

  let out = '';
  let cursor = 0;

  for (let i = 0; i < activeCount; i += 1) {
    const hunk = hunks[i];
    out += fromText.slice(cursor, hunk.start) + hunk.insertText;
    cursor = hunk.end;
  }

  out += fromText.slice(cursor);

  return out.replaceAll(/\s{2,}/gu, ' ').trim();
};

const applyRulePairs = (
  text: string,
  pairs: ReadonlyArray<readonly [RegExp, string]>
): string => {
  let result = text;

  for (const [pattern, replacement] of pairs) {
    result = result.replaceAll(pattern, replacement);
  }

  return result.replaceAll(/\s{2,}/gu, ' ').trim();
};

const SHORT_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/\b(?:in order to|so that our team can|so our team can)\b/giu, 'to'],
  [/\b(?:as an apology for the delay,?\s*)/giu, ''],
  [
    /\b(?:please be advised that|please note that|we wanted to let you know that)\s*/giu,
    '',
  ],
  [/\b(?:we are moving|we are shifting)\b/giu, 'Moving'],
  [/\b(?:we are upgrading)\b/giu, 'Upgrading'],
  [/\b(?:we are applying)\b/giu, 'Applying'],
  [/\b(?:or reach out anytime with questions)\b/giu, ''],
  [/\b(?:really|very|just|actually|basically|simply)\s+/giu, ''],
];

const CASUAL_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bWe are\b/gu, "We're"],
  [/\bwe are\b/gu, "we're"],
  [/\bI am\b/gu, "I'm"],
  [/\byou will\b/giu, "you'll"],
  [/\bdo not\b/giu, "don't"],
  [/\bcannot\b/giu, "can't"],
  [/\bmoving\b/giu, 'pushing'],
  [/\bupgrading\b/giu, 'bumping'],
  [/\bapplying\b/giu, 'adding'],
  [/\bReply\b/gu, 'Ping us'],
  [/\bquestions\b/giu, 'questions — happy to help'],
];

const FORMAL_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bWe're\b/gu, 'We are'],
  [/\bwe're\b/gu, 'we are'],
  [/\bdon't\b/giu, 'do not'],
  [/\bcan't\b/giu, 'cannot'],
  [/\bmoving\b/giu, 'revising'],
  [/\bpushing\b/giu, 'revising'],
  [/\bfinish\b/giu, 'complete'],
  [/\bupgrading\b/giu, 'elevating'],
  [/\bapplying\b/giu, 'issuing'],
  [/\bnext\b/giu, 'forthcoming'],
  [/\bReply\b/gu, 'Kindly respond'],
  [/\bwant\b/giu, 'require'],
  [/\bquestions\b/giu, 'inquiries'],
];

const LEGAL_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bWe are\b/gu, 'Provider shall be'],
  [/\bwe are\b/gu, 'Provider shall be'],
  [/\bmoving\b/giu, 'extending'],
  [/\bupgrading\b/giu, 'upgrading pursuant to this Addendum'],
  [/\bapplying\b/giu, 'applying a non-refundable'],
  [/\byour\b/giu, "Customer's"],
  [/\bReply\b/gu, 'Customer may elect by written notice'],
  [/\bquestions\b/giu, 'inquiries directed to Provider'],
];

/**
 * Deterministically rewrite a paragraph for one named stop without a server.
 * Uses curated variants for seeded paragraphs and rule-based morphing for
 * user-edited prose so scrubbing works live on any sentence.
 */
export const morphParagraphToStop = (
  originalText: string,
  stop: ToneMorphStopId
): string => {
  if (stop === 'original' || !originalText.trim()) return originalText;

  const preset = PRESET_LOOKUP.get(normalizeMatchKey(originalText));

  if (preset) return preset[stop];

  switch (stop) {
    case 'short': {
      const tightened = applyRulePairs(originalText, SHORT_RULES);
      const sentences = tightened.split(/(?<=[.!?])\s+/u);

      if (sentences.length > 2) {
        return sentences.slice(0, 2).join(' ');
      }

      return tightened.replace(/,\s*\./gu, '.');
    }
    case 'casual': {
      const relaxed = applyRulePairs(originalText, CASUAL_RULES);

      return /^hey\b/iu.test(relaxed)
        ? relaxed
        : `Quick note — ${relaxed[0].toLowerCase()}${relaxed.slice(1)}`;
    }
    case 'formal': {
      const polished = applyRulePairs(originalText, FORMAL_RULES);

      return /^please be advised\b/iu.test(polished)
        ? polished
        : `Please note that ${polished[0].toLowerCase()}${polished.slice(1)}`;
    }
    case 'legal': {
      const contractual = applyRulePairs(originalText, LEGAL_RULES);

      return /^pursuant to\b/iu.test(contractual)
        ? contractual
        : `Pursuant to applicable terms, ${contractual[0].toLowerCase()}${contractual.slice(1)}`;
    }
    default: {
      return originalText;
    }
  }
};

/**
 * Resolve the target paragraph text at any continuous 0–100 slider position.
 * Interpolates away from Original (50) in reading order across adjacent stops.
 */
export const morphParagraphAtPosition = (
  originalText: string,
  position: number,
  overrides?: Readonly<Partial<Record<ToneMorphStopId, string>>>
): string => {
  const clamped = clampMorphPosition(position);

  if (clamped === TONE_MORPH_BASELINE_POSITION || !originalText.trim()) {
    return originalText;
  }

  const textFor = (stop: ToneMorphStopId) =>
    stop === 'original'
      ? originalText
      : (overrides?.[stop] ?? morphParagraphToStop(originalText, stop));

  // Right half: 50 (Original) -> 75 (Formal) -> 100 (Legal)
  if (clamped > TONE_MORPH_BASELINE_POSITION) {
    if (clamped <= 75) {
      return interpolateParagraphText(
        originalText,
        textFor('formal'),
        (clamped - 50) / 25
      );
    }

    return interpolateParagraphText(
      textFor('formal'),
      textFor('legal'),
      (clamped - 75) / 25
    );
  }

  // Left half: 50 (Original) -> 25 (Casual) -> 0 (Short)
  if (clamped >= 25) {
    return interpolateParagraphText(
      originalText,
      textFor('casual'),
      (50 - clamped) / 25
    );
  }

  return interpolateParagraphText(
    textFor('casual'),
    textFor('short'),
    (25 - clamped) / 25
  );
};

/** Paragraph block entry read from the accepted document projection. */
export type AcceptedParagraph = Readonly<{
  blockId: string;
  path: Path;
  text: string;
}>;

const readParagraphTexts = (
  editor: Editor,
  projection: 'accepted' | 'proposed'
): readonly AcceptedParagraph[] => {
  const raw = editor.read.value();
  const authored = editor.plugin(AuthoredPlugin);
  const projected = authored.installed
    ? projectAuthoredDocument(raw, { editor, projection })
    : null;
  const resolved = projected?.ok ? projected.document : raw;
  const children = Array.isArray(resolved) ? resolved : resolved.children;
  const paragraphs: AcceptedParagraph[] = [];

  for (let index = 0; index < children.length; index += 1) {
    const node = children[index];

    if (!ElementApi.isElement(node) || node.type !== 'paragraph') continue;

    const text = NodeApi.string(node);

    if (!text.trim()) continue;

    paragraphs.push({
      blockId: typeof node.id === 'string' ? node.id : `p-${index}`,
      path: [index],
      text,
    });
  }

  return paragraphs;
};

/** Read every non-empty paragraph's accepted text from the live editor. */
export const readAcceptedParagraphs = (
  editor: Editor
): readonly AcceptedParagraph[] => readParagraphTexts(editor, 'accepted');

/** Return all pending AuthoredPlugin changes owned by the tone morpher. */
export const listToneMorphChanges = (
  editor: Editor
): readonly AuthoredChange[] => {
  const authored = editor.plugin(AuthoredPlugin);

  if (!authored.installed) return [];

  const active = authored.read.change(TONE_MORPH_CHANGE_ID);

  return active ? [active] : [];
};

const offsetToBlockPointInValue = (
  value: ReturnType<Editor['read']['value']>,
  blockPath: Path,
  targetOffset: number
): Point | null => {
  const children = Array.isArray(value) ? value : value.children;
  const blockIndex = blockPath[0];
  const block = children[blockIndex];

  if (!block || !ElementApi.isElement(block)) return null;

  let remaining = Math.max(0, targetOffset);
  let lastPoint: Point | null = null;

  for (const [leaf, relPath] of NodeApi.texts(block)) {
    const fullPath: Path = [blockIndex, ...relPath];

    if (remaining <= leaf.text.length) {
      return { offset: remaining, path: fullPath };
    }

    remaining -= leaf.text.length;
    lastPoint = { offset: leaf.text.length, path: fullPath };
  }

  return lastPoint;
};

/** Remove all active tone-morph pending suggestions without touching user edits. */
export const clearToneMorphProposal = (
  editor: Editor,
  options: Readonly<{ skipHistory?: boolean }> = {}
): boolean => {
  const existing = listToneMorphChanges(editor);

  if (existing.length === 0) return false;

  createEditorView(editor, { authorId: TONE_MORPH_AUTHOR_ID }).update((tx) => {
    if (options.skipHistory) tx.history.skip();
    else tx.history.newBatch();

    tx.plugin(AuthoredPlugin).withdraw([...existing]);
  });

  return true;
};

/**
 * Scrub the live editor to `position` (0–100), atomically replacing any
 * previous tone morph proposal with fresh real Plate `AuthoredPlugin`
 * word-level tracked suggestion diffs across every paragraph.
 */
export const applyToneMorphPosition = (
  editor: Editor,
  position: number,
  options: Readonly<{
    overridesByBlock?: Readonly<
      Record<string, Readonly<Partial<Record<ToneMorphStopId, string>>>>
    >;
  }> = {}
): ToneMorphMetrics => {
  const clamped = clampMorphPosition(position);
  const stop = nearestMorphStop(clamped);
  const existing = listToneMorphChanges(editor);
  const paragraphs = readAcceptedParagraphs(editor);

  let wordsBefore = 0;
  let wordsAfter = 0;
  let addedWords = 0;
  let removedWords = 0;
  let hunkCount = 0;

  const planned: Array<{
    blockId: string;
    hunks: readonly ParagraphDiffHunk[];
    path: Path;
    target: string;
  }> = [];
  const targetByBlock = new Map<string, string>();

  for (const paragraph of paragraphs) {
    const target = morphParagraphAtPosition(
      paragraph.text,
      clamped,
      options.overridesByBlock?.[paragraph.blockId]
    );
    targetByBlock.set(paragraph.blockId, target);
    wordsBefore += countWords(paragraph.text);
    wordsAfter += countWords(target);

    if (target === paragraph.text) continue;

    const hunks = buildParagraphHunks(paragraph.text, target);

    if (hunks.length === 0) continue;

    for (const hunk of hunks) {
      removedWords += countWords(hunk.deleteText);
      addedWords += countWords(hunk.insertText);
    }

    hunkCount += hunks.length;
    planned.push({
      blockId: paragraph.blockId,
      hunks,
      path: paragraph.path,
      target,
    });
  }

  if (editor.plugin(AuthoredPlugin).installed) {
    if (planned.length === 0) {
      if (existing.length > 0) {
        clearToneMorphProposal(editor, { skipHistory: true });
      }
    } else {
      // Skip redundant full-editor transactions when continuous slider steps
      // resolve to the exact same interpolated prose already proposed.
      const proposed =
        existing.length > 0 ? readParagraphTexts(editor, 'proposed') : null;
      const unchanged =
        proposed !== null &&
        proposed.length === paragraphs.length &&
        proposed.every(
          (paragraph) => targetByBlock.get(paragraph.blockId) === paragraph.text
        );

      if (!unchanged) {
        createEditorView(editor, { authorId: TONE_MORPH_AUTHOR_ID }).update(
          (tx) => {
            tx.history.skip();

            if (existing.length > 0) {
              tx.plugin(AuthoredPlugin).withdraw([...existing]);
            }

            tx.plugin(AuthoredPlugin).propose({
              changeId: TONE_MORPH_CHANGE_ID,
              data: {
                position: clamped,
                reason: `Tone morph · ${stop.label}`,
              },
            });

            for (const item of planned) {
              // Apply from end to start so earlier character offsets remain exact.
              for (let idx = item.hunks.length - 1; idx >= 0; idx -= 1) {
                const hunk = item.hunks[idx];
                const currentValue = tx.value();
                const anchor = offsetToBlockPointInValue(
                  currentValue,
                  item.path,
                  hunk.start
                );
                const focus = offsetToBlockPointInValue(
                  currentValue,
                  item.path,
                  hunk.end
                );

                if (!anchor || !focus) continue;

                if (hunk.deleteText) {
                  tx.text.delete({ at: { anchor, focus } });
                }

                if (hunk.insertText) {
                  tx.text.insert(hunk.insertText, { at: anchor });
                }
              }
            }
          }
        );
      }
    }
  }

  return {
    addedWords,
    hunkCount,
    nearestStop: stop,
    position: clamped,
    removedWords,
    wordDelta: wordsAfter - wordsBefore,
    wordsAfter,
    wordsBefore,
  };
};

/** Accept or reject every active tone-morph suggestion in one undoable batch. */
export const decideToneMorphProposal = (
  editor: Editor,
  action: 'accept' | 'reject'
): boolean => {
  const existing = listToneMorphChanges(editor);

  if (existing.length === 0) return false;

  editor.update((tx) => {
    tx.history.newBatch();
    tx.plugin(AuthoredPlugin).decide([{ action, changes: [...existing] }]);
  });

  return true;
};

type ChromeRewriterInstance = Readonly<{
  destroy?: () => void;
  rewrite: (
    input: string,
    options?: Readonly<{ signal?: AbortSignal }>
  ) => Promise<string>;
}>;

type ChromeRewriterGlobal = Readonly<{
  availability?: () => Promise<string>;
  create: (
    options?: Readonly<{
      length?: 'as-is' | 'longer' | 'shorter';
      sharedContext?: string;
      tone?: 'as-is' | 'more-casual' | 'more-formal';
    }>
  ) => Promise<ChromeRewriterInstance>;
}>;

const getChromeRewriterGlobal = (): ChromeRewriterGlobal | null => {
  if (typeof globalThis !== 'object' || globalThis === null) return null;

  const candidate = Reflect.get(globalThis, 'Rewriter');

  if (
    typeof candidate === 'object' &&
    candidate !== null &&
    typeof Reflect.get(candidate, 'create') === 'function'
  ) {
    return candidate as ChromeRewriterGlobal;
  }

  return null;
};

/** Check whether Chrome's built-in client-side Rewriter API is available. */
export const isChromeRewriterAvailable = async (): Promise<boolean> => {
  const api = getChromeRewriterGlobal();

  if (!api) return false;

  if (typeof api.availability === 'function') {
    try {
      const status = await api.availability();

      return status === 'available' || status === 'readily';
    } catch {
      return false;
    }
  }

  return true;
};

/**
 * Optionally rewrite a paragraph via Chrome's zero-server Rewriter API for one
 * stop. Returns `null` when unavailable or aborted so callers fall back to the
 * instant local engine.
 */
export const rewriteParagraphWithChromeAi = async (
  text: string,
  stop: Exclude<ToneMorphStopId, 'original'>,
  signal?: AbortSignal
): Promise<string | null> => {
  const api = getChromeRewriterGlobal();

  if (!api || !text.trim()) return null;

  const configByStop: Record<
    Exclude<ToneMorphStopId, 'original'>,
    Parameters<ChromeRewriterGlobal['create']>[0]
  > = {
    casual: {
      length: 'as-is',
      sharedContext: 'Friendly founder note to a customer.',
      tone: 'more-casual',
    },
    formal: {
      length: 'as-is',
      sharedContext: 'Polished executive customer notice.',
      tone: 'more-formal',
    },
    legal: {
      length: 'longer',
      sharedContext: 'Formal legal contract notice with precise clauses.',
      tone: 'more-formal',
    },
    short: {
      length: 'shorter',
      sharedContext: 'Ultra-concise TL;DR keeping every number and date.',
      tone: 'as-is',
    },
  };

  let instance: ChromeRewriterInstance | null = null;

  try {
    instance = await api.create(configByStop[stop]);
    const rewritten = await instance.rewrite(text, { signal });
    const cleaned = rewritten.trim();

    return cleaned || null;
  } catch {
    return null;
  } finally {
    instance?.destroy?.();
  }
};
