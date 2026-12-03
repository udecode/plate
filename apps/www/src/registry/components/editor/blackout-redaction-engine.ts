import {
  definePlugin,
  type Descendant,
  type Editor,
  type EditorDocumentValue,
  type Element,
  ElementApi,
  HistoryPlugin,
  NodeApi,
  type Path,
  type Point,
  property,
  TextApi,
} from 'platejs';
import type { EditorVisibilityFilter } from 'platejs/ai';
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

/** Kind of sensitive text the offline scanner recognizes. */
export type SensitiveKind =
  | 'compensation'
  | 'email'
  | 'equity'
  | 'note'
  | 'ssn';

/** One unredacted sensitive span found by `scanSensitiveSpans`. */
export type SensitiveSpan = BlackoutSpan &
  Readonly<{ kind: SensitiveKind; text: string }>;

/** Result of projecting an author document into its client-safe copy. */
export type ClientProjection = Readonly<{
  document: EditorDocumentValue;
  droppedBlockCount: number;
  redactedSpanCount: number;
  strippedCharCount: number;
}>;

const INTERNAL_NOTE = /^\s*Internal\b[^:]{0,40}\bNote:/u;
const LEADING_PUNCTUATION = /^["'([{“‘]+/u;
const TRAILING_PUNCTUATION = /[.,;:!?)\]}"'”’]+$/u;
const WHOLE_BLOCK_RATIO = 0.65;

const SENSITIVE_PATTERNS: ReadonlyArray<readonly [SensitiveKind, RegExp]> = [
  ['equity', /\b\d{1,3}(?:,\d{3})+ stock options\b/gu],
  ['equity', /\b\d+(?:\.\d+)?%/gu],
  ['compensation', /\$\d{1,3}(?:,\d{3})+(?:\.\d{2})?|\$\d+(?:\.\d{2})?/gu],
  ['ssn', /\b\d{3}-\d{2}-\d{4}\b/gu],
  ['email', /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/gu],
];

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
 * Visibility filter that hides every fully redacted block from AI agents, draft
 * sessions, and the client projection.
 */
export const createRedactionVisibilityFilter = (): EditorVisibilityFilter => ({
  forDocument: () => (ctx) => !isFullyRedactedBlock(ctx.block),
});

const visibilityPredicate = (document: EditorDocumentValue) => {
  const filter = createRedactionVisibilityFilter();

  if (filter === 'allow-all') return () => true;

  return typeof filter === 'function' ? filter : filter.forDocument(document);
};

const withoutInk = <T>(
  entries: Readonly<Record<string, T>> | undefined
): Readonly<Record<string, T>> | undefined => {
  if (!entries) return undefined;

  const kept = Object.entries(entries).filter(
    ([key]) => !key.startsWith('ink')
  );

  return kept.length > 0 ? Object.fromEntries(kept) : undefined;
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

  const visible = visibilityPredicate(document);
  const kept = document.children.filter((block, index) =>
    visible({ block, path: [index] })
  );
  const children = kept.map((block) => ({
    ...block,
    children: projectChildren(block.children),
  }));
  const records = withoutInk(document.records);
  const meta = withoutInk(document.meta);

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

/**
 * Find sensitive text no redaction covers yet: salary and bonus amounts, SSNs,
 * personal emails, equity grants, and whole internal notes. Runs offline and
 * deterministically, so nothing leaves the browser to find it.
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

    if (INTERNAL_NOTE.test(text)) {
      if (isOpen(0, text.length)) {
        spans.push({ blockId, end: text.length, kind: 'note', start: 0, text });
      }
      continue;
    }

    for (const [kind, pattern] of SENSITIVE_PATTERNS) {
      for (const match of text.matchAll(pattern)) {
        const start = match.index;
        const end = start + match[0].length;
        const overlaps = found.some(
          (span) => span.start < end && span.end > start
        );

        if (!overlaps && isOpen(start, end)) {
          found.push({ blockId, end, kind, start, text: match[0] });
        }
      }
    }

    spans.push(...found.sort((a, b) => a.start - b.start));
  }

  return spans;
};

/** Redact every span `scanSensitiveSpans` finds in one undoable step. */
export const redactAllSensitiveSpans = (editor: Editor): number =>
  redactSpans(editor, scanSensitiveSpans(editor.read.value()));
