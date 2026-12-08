/** Alignment of text at a paragraph tab stop. */
export type ParagraphTabStopAlignment = 'center' | 'left' | 'right';

/** Custom paragraph tab stop, positioned in CSS pixels from the paragraph's leading content edge. */
export type ParagraphTabStop = Readonly<{
  alignment: ParagraphTabStopAlignment;
  positionPx: number;
}>;

/** Stops closer than this collapse into one, keeping the later entry. */
export const PARAGRAPH_TAB_STOP_MERGE_PX = 2;

/** Upper bound on stored stops per paragraph (Word allows 64). */
export const PARAGRAPH_TAB_STOP_MAX = 64;

const isAlignment = (value: unknown): value is ParagraphTabStopAlignment =>
  value === 'center' || value === 'left' || value === 'right';

const isPosition = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isFinite(value) &&
  value >= 0 &&
  value <= 10_000;

/**
 * Sorts stops by position, drops invalid entries, and merges stops within
 * `PARAGRAPH_TAB_STOP_MERGE_PX` (the later input wins). Returns an empty
 * array when nothing valid remains.
 */
export const normalizeParagraphTabStops = (
  input: unknown
): readonly ParagraphTabStop[] => {
  if (!Array.isArray(input)) return [];

  const valid: ParagraphTabStop[] = [];

  for (const entry of input) {
    if (typeof entry !== 'object' || entry === null) continue;
    const { alignment, positionPx } = entry as Record<string, unknown>;

    if (!isAlignment(alignment) || !isPosition(positionPx)) continue;
    valid.push({
      alignment,
      positionPx: Math.round(positionPx * 100) / 100,
    });
  }

  const ordered = valid
    .map((stop, index) => ({ index, stop }))
    .sort(
      (left, right) =>
        left.stop.positionPx - right.stop.positionPx || left.index - right.index
    );
  const merged: Array<{ index: number; stop: ParagraphTabStop }> = [];

  for (const item of ordered) {
    const previous = merged.at(-1);

    if (
      previous &&
      item.stop.positionPx - previous.stop.positionPx <
        PARAGRAPH_TAB_STOP_MERGE_PX
    ) {
      if (item.index > previous.index) merged[merged.length - 1] = item;
      continue;
    }
    merged.push(item);
  }

  return merged.slice(0, PARAGRAPH_TAB_STOP_MAX).map(({ stop }) => stop);
};

/** True for a non-empty, sorted, deduplicated stop list as `normalizeParagraphTabStops` returns it. */
export const isParagraphTabStops = (
  value: unknown
): value is readonly ParagraphTabStop[] => {
  if (!Array.isArray(value) || value.length === 0) return false;
  if (value.length > PARAGRAPH_TAB_STOP_MAX) return false;

  let previous = Number.NEGATIVE_INFINITY;

  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null) return false;
    const record = entry as Record<string, unknown>;

    if (Object.keys(record).length !== 2) return false;
    if (!isAlignment(record.alignment) || !isPosition(record.positionPx)) {
      return false;
    }
    if (record.positionPx - previous < PARAGRAPH_TAB_STOP_MERGE_PX) {
      return false;
    }
    previous = record.positionPx;
  }

  return true;
};

/** True when a node's stored `tabStops` differs from the normalized target list. */
const shouldUpdateParagraphTabStops = (
  existing: unknown,
  next: readonly ParagraphTabStop[]
): boolean => {
  const current = normalizeParagraphTabStops(existing);
  const unchanged =
    current.length === next.length &&
    current.every(
      (stop, index) =>
        stop.alignment === next[index]?.alignment &&
        stop.positionPx === next[index]?.positionPx
    );

  return !unchanged || (next.length === 0 && existing !== undefined);
};

/** Collects writable target keys whose `tabStops` differ from `next`, then applies the set/unset. */
export const applyParagraphTabStops = <TNode, TKey>(
  entries: Iterable<readonly [unknown, readonly number[]]>,
  stops: unknown,
  adapter: Readonly<{
    getTabStops: (node: TNode) => unknown;
    isElement: (node: unknown) => node is TNode;
    isWritable: (path: readonly number[]) => boolean;
    keyOf: (node: TNode) => TKey | undefined;
    set: (key: TKey, tabStops: readonly ParagraphTabStop[]) => void;
    unset: (key: TKey) => void;
  }>
): boolean => {
  const next = normalizeParagraphTabStops(stops);
  const writes: TKey[] = [];

  for (const [node, path] of entries) {
    if (!adapter.isElement(node)) continue;
    const key = adapter.keyOf(node);

    if (!key || !adapter.isWritable(path)) continue;
    if (shouldUpdateParagraphTabStops(adapter.getTabStops(node), next)) {
      writes.push(key);
    }
  }

  for (const key of writes) {
    if (next.length > 0) adapter.set(key, next);
    else adapter.unset(key);
  }

  return writes.length > 0;
};

/** DOCX block-property mapping for paragraph `tabStops`. */
export const TAB_STOPS_DOCX_MAPPING = {
  decode: ({ props }: { props: { tabStops?: unknown } }) => {
    const stops = normalizeParagraphTabStops(props.tabStops);

    return stops.length > 0 ? stops : undefined;
  },
  encode: ({ value }: { value: unknown }) =>
    isParagraphTabStops(value) ? { tabStops: value } : null,
  property: 'tabStops',
} as const;
