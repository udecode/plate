import {
  defineLens,
  definePlugin,
  type Descendant,
  type EditorDocumentValue,
  type EditorLens,
  type ElementNode,
  ElementApi,
  NodeApi,
  property,
  TextApi,
} from 'platejs';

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

/** Result of projecting an author document into its client-safe copy. */
export type ClientProjection = Readonly<{
  document: EditorDocumentValue;
  droppedBlockCount: number;
  redactedSpanCount: number;
  strippedCharCount: number;
}>;

export const INTERNAL_NOTE = /^\s*Internal\b[^:]{0,40}\bNote:/u;
export const LEADING_PUNCTUATION = /^["'([{“‘]+/u;
const TRAILING_PUNCTUATION = /[.,;:!?)\]}"'”’]+$/u;

export const isRedacted = (node: Descendant): boolean =>
  TextApi.isText(node) && node[REDACTION_MARK] === true;

export const trimToken = (token: string): string =>
  token.replace(LEADING_PUNCTUATION, '').replace(TRAILING_PUNCTUATION, '');

const countVisibleChars = (text: string) => text.replace(/\s/gu, '').length;

/** Whether every non-whitespace character of a block is redacted. */
export const isFullyRedactedBlock = (block: ElementNode): boolean => {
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

  const out: Record<
    string,
    Readonly<Record<string, Readonly<Record<string, unknown>>>>
  > = {};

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
    (block) => !ElementApi.isElement(block) || !isFullyRedactedBlock(block)
  );
  const children = kept.map((block) =>
    ElementApi.isElement(block)
      ? {
          ...block,
          children: projectChildren(block.children),
        }
      : block
  );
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
