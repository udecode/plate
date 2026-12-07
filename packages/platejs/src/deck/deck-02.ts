import {
  type DeckHiddenSlideCandidate,
  type DeckJsonNode,
  type DeckNodeTypes,
  type DeckSpeakerNoteContext,
  DEFAULT_DECK_NODE_TYPES,
  isRecord,
} from './deck-01';

const DETAILS_NOTE_SUMMARY_RE =
  /^(?:(?:speaker|presenter)\s+notes?(?:\s*[:\-–—](.*))?|notes(?:\s*:(.*))?)$/i;

const DETAILS_NOTE_CN_RE = /^备注(?:\s*[:：-](.*))?$/;

const STICKY_NOTE_PREFIX_RE =
  /^(?:(?:speaker|presenter)\s+notes?\s*[:\-–—]|notes\s*:)\s*/i;

const STICKY_NOTE_CN_PREFIX_RE = /^备注\s*[:：-]\s*/;

const HIDDEN_MARKER_RE = /^\[(?:draft|hidden)\](?:\s+|$)/i;

const TITLE_DURATION_TAG_RE =
  /\s*\[(\d{1,3}m(?:\s*\d{1,2}s)?|\d{1,4}s|\d{1,2}:\d{2})\]\s*$/i;

const NOTES_DURATION_LINE_RE =
  /^(?:duration|time|budget)\s*[:\-–—]\s*(\d{1,3}m(?:\s*\d{1,2}s)?|\d{1,4}s|\d{1,2}:\d{2})$/i;

const MAX_SLIDE_DURATION_SECONDS = 7200;

const LEGACY_HEADING_RE = /^h([1-6])$/i;

function collectLiveBlockIdsInNodes(
  nodes: readonly DeckJsonNode[],
  out: Set<string>,
  depth = 0
): void {
  if (depth > 32) return;
  for (const node of nodes) {
    if (!isRecord(node)) continue;
    if (
      node.type === 'liveBlock' &&
      typeof node.id === 'string' &&
      node.id.length > 0
    ) {
      out.add(node.id);
    }
    if (Array.isArray(node.children)) {
      collectLiveBlockIdsInNodes(node.children, out, depth + 1);
    }
  }
}

export function collectSlideScopedLiveBlockRecords(
  children: readonly DeckJsonNode[],
  roots: Readonly<Record<string, readonly DeckJsonNode[]>> | undefined,
  documentRecords:
    | Readonly<Record<string, Readonly<Record<string, unknown>>>>
    | undefined
): Readonly<Record<string, Readonly<Record<string, unknown>>>> | undefined {
  if (!documentRecords || !isRecord(documentRecords.liveBlockStateDoc)) {
    return undefined;
  }
  const ids = new Set<string>();
  collectLiveBlockIdsInNodes(children, ids);
  if (roots) {
    for (const rootNodes of Object.values(roots)) {
      collectLiveBlockIdsInNodes(rootNodes, ids);
    }
  }
  if (ids.size === 0) return undefined;

  const sourceSet = documentRecords.liveBlockStateDoc;
  const scoped: Record<string, unknown> = {};
  let kept = 0;
  for (const id of ids) {
    if (Object.hasOwn(sourceSet, id)) {
      scoped[id] = sourceSet[id];
      kept += 1;
    }
  }
  if (kept === 0) return undefined;
  return { liveBlockStateDoc: scoped };
}

/** Recursively concatenate all descendant text leaves inside a `DeckJsonNode` without inserting separators. */
export function extractDeckNodeText(node: DeckJsonNode): string {
  if (typeof node.text === 'string') return node.text;
  if (!Array.isArray(node.children)) return '';

  const parts: string[] = [];

  for (const child of node.children) {
    if (isRecord(child)) {
      const text = extractDeckNodeText(child);

      if (text.length > 0) parts.push(text);
    }
  }

  return parts.join('');
}

export function extractBlockLines(nodes: readonly DeckJsonNode[]): string {
  const lines: string[] = [];

  for (const node of nodes) {
    if (typeof node.text === 'string') {
      const trimmed = node.text.trim();

      if (trimmed.length > 0) lines.push(trimmed);
      continue;
    }

    if (Array.isArray(node.children)) {
      const hasNestedBlocks = node.children.some(
        (child) => isRecord(child) && Array.isArray(child.children)
      );

      if (hasNestedBlocks) {
        const nested = extractBlockLines(
          node.children as readonly DeckJsonNode[]
        );

        if (nested.length > 0) lines.push(nested);
      } else {
        const text = extractDeckNodeText(node).trim();

        if (text.length > 0) lines.push(text);
      }
    }
  }

  return lines.join('\n');
}

export function resolveHeadingLevel(
  node: DeckJsonNode,
  types: DeckNodeTypes,
  custom?: (node: DeckJsonNode) => number | null
): number | null {
  if (custom) {
    const level = custom(node);

    return typeof level === 'number' && level >= 1 && level <= 6 ? level : null;
  }

  if (node.type === types.heading) {
    const raw = node.level;

    if (
      typeof raw === 'number' &&
      Number.isInteger(raw) &&
      raw >= 1 &&
      raw <= 6
    ) {
      return raw;
    }

    return 1;
  }

  if (typeof node.type === 'string') {
    const match = LEGACY_HEADING_RE.exec(node.type);

    if (match) return Number(match[1]);
  }

  return null;
}

export function parseDetailsNoteSummary(
  node: DeckJsonNode,
  types: DeckNodeTypes
): { matched: true; targetFrameName: string | null } | { matched: false } {
  if (node.type !== types.details || !Array.isArray(node.children)) {
    return { matched: false };
  }

  const firstChild = node.children[0];

  if (!isRecord(firstChild) || firstChild.type !== types.summary) {
    return { matched: false };
  }

  const summaryText = extractDeckNodeText(firstChild).trim();
  const enMatch = DETAILS_NOTE_SUMMARY_RE.exec(summaryText);

  if (enMatch) {
    const target = (enMatch[1] ?? enMatch[2] ?? '').trim();

    return {
      matched: true,
      targetFrameName: target.length > 0 ? target : null,
    };
  }

  const cnMatch = DETAILS_NOTE_CN_RE.exec(summaryText);

  if (cnMatch) {
    const target = (cnMatch[1] ?? '').trim();

    return {
      matched: true,
      targetFrameName: target.length > 0 ? target : null,
    };
  }

  return { matched: false };
}

function isStickySpeakerNote(
  node: DeckJsonNode,
  types: DeckNodeTypes
): boolean {
  if (node.type !== types.boardNote) return false;

  const text = extractBlockLines(
    Array.isArray(node.children) ? node.children : [node]
  ).trim();

  return (
    STICKY_NOTE_PREFIX_RE.test(text) || STICKY_NOTE_CN_PREFIX_RE.test(text)
  );
}

export function stripStickyNotePrefix(text: string): string {
  const trimmed = text.trim();

  if (STICKY_NOTE_PREFIX_RE.test(trimmed)) {
    return trimmed.replace(STICKY_NOTE_PREFIX_RE, '').trim();
  }

  if (STICKY_NOTE_CN_PREFIX_RE.test(trimmed)) {
    return trimmed.replace(STICKY_NOTE_CN_PREFIX_RE, '').trim();
  }

  return trimmed;
}

export function defaultIsSpeakerNote(
  node: DeckJsonNode,
  context: DeckSpeakerNoteContext
): boolean {
  if (context.inBoard) {
    return isStickySpeakerNote(node, context.types);
  }

  if (
    node.type === context.types.callout &&
    typeof node.variant === 'string' &&
    node.variant.toLowerCase() === 'speaker-notes'
  ) {
    return true;
  }

  return parseDetailsNoteSummary(node, context.types).matched;
}

export function defaultIsHiddenSlide(
  candidate: DeckHiddenSlideCandidate
): boolean {
  return HIDDEN_MARKER_RE.test(candidate.title.trim());
}

/**
 * Parse a slide time budget token (`90s`, `2m`, `1m30s`, `01:30`) into bounded
 * positive integer seconds (`1..7200`), or `undefined` when invalid.
 */
export function parseDeckDurationSeconds(raw: string): number | undefined {
  const value = raw.trim().toLowerCase();

  if (!value) return undefined;

  const colonMatch = /^(\d{1,2}):(\d{2})$/.exec(value);

  if (colonMatch) {
    const mins = Number(colonMatch[1]);
    const secs = Number(colonMatch[2]);

    if (secs >= 60) return undefined;
    const total = mins * 60 + secs;

    return total >= 1 && total <= MAX_SLIDE_DURATION_SECONDS
      ? total
      : undefined;
  }

  const msMatch = /^(?:(\d{1,3})m)?\s*(?:(\d{1,4})s)?$/.exec(value);

  if (!msMatch || (!msMatch[1] && !msMatch[2])) return undefined;

  const mins = msMatch[1] ? Number(msMatch[1]) : 0;
  const secs = msMatch[2] ? Number(msMatch[2]) : 0;
  const total = mins * 60 + secs;

  return total >= 1 && total <= MAX_SLIDE_DURATION_SECONDS ? total : undefined;
}

export function extractTitleDuration(
  raw: string
): Readonly<{ durationSeconds?: number; title: string }> {
  const withoutHidden = raw.trim().replace(HIDDEN_MARKER_RE, '').trim();
  const match = TITLE_DURATION_TAG_RE.exec(withoutHidden);

  if (!match?.[1]) {
    return { title: withoutHidden };
  }

  const durationSeconds = parseDeckDurationSeconds(match[1]);

  if (durationSeconds === undefined) {
    return { title: withoutHidden };
  }

  return {
    durationSeconds,
    title: withoutHidden.slice(0, match.index).trim(),
  };
}

export function extractDurationFromNotes(
  notesText: string
): number | undefined {
  for (const line of notesText.split('\n')) {
    const match = NOTES_DURATION_LINE_RE.exec(line.trim());

    if (match?.[1]) {
      const parsed = parseDeckDurationSeconds(match[1]);

      if (parsed !== undefined) return parsed;
    }
  }

  return undefined;
}

export function extractNoteTextFromBlock(
  node: DeckJsonNode,
  types: DeckNodeTypes
): string {
  if (node.type === types.details && Array.isArray(node.children)) {
    const body = node.children.slice(1);

    return extractBlockLines(body);
  }

  return extractBlockLines(
    Array.isArray(node.children) ? node.children : [node]
  );
}

export function getBoardShapesRootKey(node: DeckJsonNode): string | null {
  if (!isRecord(node.childRoots)) return null;

  const { shapes } = node.childRoots;

  return typeof shapes === 'string' && shapes.length > 0 ? shapes : null;
}

export function collectReferencedRoots(
  nodes: readonly DeckJsonNode[],
  allRoots: Readonly<Record<string, readonly DeckJsonNode[]>> | undefined,
  sanitizedRoots: Map<string, readonly DeckJsonNode[]>
): Record<string, readonly DeckJsonNode[]> | undefined {
  if (!allRoots && sanitizedRoots.size === 0) return undefined;

  const collected: Record<string, readonly DeckJsonNode[]> = {};
  const queue: DeckJsonNode[] = [...nodes];

  while (queue.length > 0) {
    const current = queue.shift();

    if (!current) continue;

    if (isRecord(current.childRoots)) {
      for (const rootKey of Object.values(current.childRoots)) {
        if (typeof rootKey !== 'string' || rootKey.length === 0) continue;
        if (rootKey in collected) continue;

        const rootNodes =
          sanitizedRoots.get(rootKey) ??
          (allRoots && Object.hasOwn(allRoots, rootKey)
            ? allRoots[rootKey]
            : undefined);

        if (Array.isArray(rootNodes)) {
          collected[rootKey] = rootNodes;
          for (const child of rootNodes) {
            queue.push(child);
          }
        }
      }
    }

    if (Array.isArray(current.children)) {
      for (const child of current.children) {
        if (isRecord(child)) queue.push(child);
      }
    }
  }

  return Object.keys(collected).length > 0 ? collected : undefined;
}

export function collectFootnoteRefs(
  nodes: readonly DeckJsonNode[],
  footnoteType: string
): Set<string> {
  const refs = new Set<string>();
  const stack: DeckJsonNode[] = [...nodes];

  while (stack.length > 0) {
    const current = stack.pop();

    if (!current) continue;

    if (
      (current.type === footnoteType ||
        (footnoteType === DEFAULT_DECK_NODE_TYPES.footnote &&
          current.type === 'footnoteReference')) &&
      typeof current.ref === 'string' &&
      current.ref.length > 0
    ) {
      refs.add(current.ref);
    }

    if (Array.isArray(current.children)) {
      for (const child of current.children) {
        if (isRecord(child)) stack.push(child);
      }
    }
  }

  return refs;
}
