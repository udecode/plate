import {
  type Point,
  type Range,
  rangeEdges,
  rangeIsBackward,
  selectionRoot,
} from '../../../core';
import type {
  EditorDocumentValue,
  NativeAuthoredDocumentCapability,
} from '../../internal/plateAdapter.internal';

const readAuthoredNodeMarks = (
  node: unknown
): ReadonlyArray<Readonly<{ change?: string; kind?: string }>> => {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return [];
  const raw = (node as Record<string, unknown>).authored;

  return Array.isArray(raw)
    ? (raw as ReadonlyArray<Readonly<{ change?: string; kind?: string }>>)
    : [];
};

const collectLeafSpansInBlock = (
  node: unknown,
  path: readonly number[],
  out: Array<Readonly<{ path: readonly number[]; text: string }>>
): void => {
  if (!node || typeof node !== 'object') return;
  const rec = node as Record<string, unknown>;

  if (typeof rec.text === 'string') {
    out.push({ path, text: rec.text });

    return;
  }
  if (Array.isArray(rec.children)) {
    rec.children.forEach((child, idx) => {
      collectLeafSpansInBlock(child, [...path, idx], out);
    });
  }
};

const flatOffsetInBlock = (
  leaves: ReadonlyArray<Readonly<{ path: readonly number[]; text: string }>>,
  relPath: readonly number[],
  offset: number
): number | null => {
  const key = relPath.join(',');
  let acc = 0;

  for (const leaf of leaves) {
    if (leaf.path.join(',') === key) {
      return acc + Math.max(0, Math.min(offset, leaf.text.length));
    }
    acc += leaf.text.length;
  }

  return null;
};

const pointAtFlatOffsetInBlock = (
  leaves: ReadonlyArray<Readonly<{ path: readonly number[]; text: string }>>,
  blockIdx: number,
  flatOffset: number,
  root: string
): Point | null => {
  let acc = 0;

  for (let i = 0; i < leaves.length; i += 1) {
    const leaf = leaves[i];

    if (!leaf) continue;
    const end = acc + leaf.text.length;

    if (flatOffset <= end || i === leaves.length - 1) {
      return {
        offset: Math.max(0, Math.min(flatOffset - acc, leaf.text.length)),
        path: [blockIdx, ...leaf.path],
        ...(root === 'main' ? {} : { root }),
      };
    }
    acc = end;
  }

  return null;
};

const remapMovedCommentRange = (
  stored: EditorDocumentValue,
  range: Range
): Range | null => {
  const root = selectionRoot(range) ?? 'main';
  const rootChildren =
    root === 'main'
      ? stored.children
      : stored.roots && Object.hasOwn(stored.roots, root)
        ? (stored.roots[root] ?? [])
        : [];
  const startBlockIdx = range.anchor.path[0];
  const endBlockIdx = range.focus.path[0];

  if (
    startBlockIdx === undefined ||
    endBlockIdx === undefined ||
    startBlockIdx !== endBlockIdx
  ) {
    return null;
  }
  const sourceBlock = rootChildren[startBlockIdx];

  if (!sourceBlock) return null;

  const deleteChangeIds = new Set<string>();
  const collectDeleteChanges = (node: unknown): void => {
    for (const mark of readAuthoredNodeMarks(node)) {
      if (mark.kind === 'delete' && typeof mark.change === 'string') {
        deleteChangeIds.add(mark.change);
      }
    }
    if (
      node &&
      typeof node === 'object' &&
      Array.isArray((node as Record<string, unknown>).children)
    ) {
      for (const child of (node as Record<string, unknown>)
        .children as unknown[]) {
        collectDeleteChanges(child);
      }
    }
  };

  collectDeleteChanges(sourceBlock);
  if (deleteChangeIds.size === 0) return null;

  const sourceLeaves: Array<
    Readonly<{ path: readonly number[]; text: string }>
  > = [];

  collectLeafSpansInBlock(sourceBlock, [], sourceLeaves);
  const sourceText = sourceLeaves.map((l) => l.text).join('');
  const [startEdge, endEdge] = rangeEdges(range);
  const startFlat = flatOffsetInBlock(
    sourceLeaves,
    startEdge.path.slice(1),
    startEdge.offset
  );
  const endFlat = flatOffsetInBlock(
    sourceLeaves,
    endEdge.path.slice(1),
    endEdge.offset
  );

  if (startFlat === null || endFlat === null) return null;
  const selectedText = sourceText.slice(startFlat, endFlat);

  for (let idx = 0; idx < rootChildren.length; idx += 1) {
    if (idx === startBlockIdx) continue;
    const candidate = rootChildren[idx];
    let hasPairedInsert = false;
    const checkInsert = (node: unknown): void => {
      for (const mark of readAuthoredNodeMarks(node)) {
        if (
          mark.kind === 'insert' &&
          typeof mark.change === 'string' &&
          deleteChangeIds.has(mark.change)
        ) {
          hasPairedInsert = true;
        }
      }
      if (
        !hasPairedInsert &&
        node &&
        typeof node === 'object' &&
        Array.isArray((node as Record<string, unknown>).children)
      ) {
        for (const child of (node as Record<string, unknown>)
          .children as unknown[]) {
          checkInsert(child);
        }
      }
    };

    checkInsert(candidate);
    if (!hasPairedInsert) continue;

    const candLeaves: Array<
      Readonly<{ path: readonly number[]; text: string }>
    > = [];

    collectLeafSpansInBlock(candidate, [], candLeaves);
    const candText = candLeaves.map((l) => l.text).join('');

    let targetStart: number;
    let targetEnd: number;

    if (candText === sourceText) {
      targetStart = startFlat;
      targetEnd = endFlat;
    } else if (
      selectedText.length > 0 &&
      candText.slice(startFlat, endFlat) === selectedText
    ) {
      targetStart = startFlat;
      targetEnd = endFlat;
    } else if (selectedText.length > 0) {
      const found = candText.indexOf(selectedText);

      if (found === -1) continue;
      targetStart = found;
      targetEnd = found + selectedText.length;
    } else {
      continue;
    }

    const mappedStart = pointAtFlatOffsetInBlock(
      candLeaves,
      idx,
      targetStart,
      root
    );
    const mappedEnd = pointAtFlatOffsetInBlock(
      candLeaves,
      idx,
      targetEnd,
      root
    );

    if (!mappedStart || !mappedEnd) continue;

    return rangeIsBackward(range)
      ? { anchor: mappedEnd, focus: mappedStart }
      : { anchor: mappedStart, focus: mappedEnd };
  }

  return null;
};

export const safeProjectRange = (
  locationMap: ReturnType<
    NativeAuthoredDocumentCapability['projectLocationMap']
  >,
  stored: EditorDocumentValue,
  projection: 'accepted' | 'proposed',
  range: Range
): Range | null => {
  const root = selectionRoot(range) ?? 'main';

  try {
    const mapped = locationMap(root).range(range);

    if (mapped) return mapped;
    if (projection === 'proposed') {
      const moved = remapMovedCommentRange(stored, range);

      if (moved) {
        return locationMap(root).range(moved);
      }
    }

    return null;
  } catch {
    return null;
  }
};
