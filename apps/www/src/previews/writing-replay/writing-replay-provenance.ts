import type { ElementNode, TextNode, Value } from 'platejs';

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

/** Single-commit character delta threshold that flags an unattributed paste burst. */
export const PASTE_BURST_CHAR_THRESHOLD = 24;

type TextLeafRecord = Readonly<{
  blockId: string | null;
  childIndex: number;
  path: readonly number[];
  pathKey: string;
  text: string;
}>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const isTextNode = (node: unknown): node is TextNode =>
  isRecord(node) && typeof node.text === 'string';

const isElementNode = (node: unknown): node is ElementNode =>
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
