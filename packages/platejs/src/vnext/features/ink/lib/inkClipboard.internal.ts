import {
  ElementApi,
  type Node,
  type Path,
  PathApi,
  type EditorRange,
  RangeApi,
  SelectionApi,
} from '../headlessCompat.internal';
import type {
  InkBrush,
  InkCopy,
  InkDirection,
  InkLine,
  InkMargin,
  InkMark,
  InkMarkInput,
  InkRun,
  InkSample,
} from '../types';
import {
  encodeSamples,
  isLeafInkBlock,
  isVoidOrObjectBlock,
  readSaved,
  refuse,
  validateInkMarkInput,
} from './inkCodec.internal';
import { diffInkCopy, INK_VOID } from './inkDiff.internal';
import { sliceWorkingBlock } from './inkLifecycleGeometry.internal';
import { inkText, pointOffsetInBlock } from './inkMatch.internal';

export const INK_CLIPBOARD_MIME = 'application/x-editor-ink';

const MAX_CLIPBOARD_BYTES = 2 * 1024 * 1024;
const MAX_CLIPBOARD_BLOCKS = 256;
const MAX_CLIPBOARD_MARKS = 512;

type InkClipboardSchema = Readonly<{
  identity: () => object;
  isInline: (node: Node) => boolean;
  isObject?: (node: Node) => boolean;
  isVoid: (node: Node) => boolean;
  property: (
    query: Readonly<{ key: string; placement: 'element'; type?: string }>
  ) => Readonly<{ role: string }> | null;
}>;

export type InkClipboardBlockRef = Readonly<{
  id: string;
  text: string;
  voids?: string;
}>;

type InkSelectedClipboardBlock = InkClipboardBlockRef &
  Readonly<{
    sliceRange?: readonly [start: number, end: number];
    sourceText?: string;
    sourceVoids?: string;
  }>;

type InkClipboardMarkBlock = Readonly<{
  blockIndex: number;
  height: number;
  left: number;
  lines: readonly InkLine[];
  runs: readonly InkRun[];
  text: string;
  top: number;
  voids?: string;
  width: number;
}>;

type InkClipboardMark = Readonly<{
  at: number;
  blocks: readonly InkClipboardMarkBlock[];
  brush: InkBrush;
  direction: InkDirection;
  margin?: InkMargin;
  samples: readonly InkSample[];
}>;

export type InkClipboardPayload = Readonly<{
  blocks: readonly InkClipboardBlockRef[];
  marks: readonly InkClipboardMark[];
  version: 1;
}>;

const collectLeafInkNodes = (
  nodes: readonly Node[],
  schema: InkClipboardSchema,
  requireId: boolean
): Array<Readonly<{ id?: string; text: string; voids?: string }>> => {
  const out: Array<Readonly<{ id?: string; text: string; voids?: string }>> =
    [];
  const walk = (list: readonly Node[]) => {
    for (const node of list) {
      if (!ElementApi.isElement(node)) continue;
      if (isLeafInkBlock(schema, node)) {
        if (requireId && typeof node.id !== 'string') continue;
        const read = inkText(schema, node);

        out.push({
          ...(typeof node.id === 'string' ? { id: node.id } : {}),
          text: read.text,
          ...(read.voids !== undefined ? { voids: read.voids } : {}),
        });
      } else {
        walk(node.children);
      }
    }
  };

  walk(nodes);

  return out;
};

export const collectLowestInkBlocks = (
  nodes: readonly Node[],
  schema: InkClipboardSchema
): InkClipboardBlockRef[] =>
  collectLeafInkNodes(nodes, schema, true) as InkClipboardBlockRef[];

const resolvePartialSliceRange = (
  copy: InkCopy,
  runs: readonly InkRun[],
  copied: InkSelectedClipboardBlock,
  liveSourceVoids: string | undefined
): readonly [number, number] | null => {
  if (copied.sliceRange) {
    const [rawStart, rawEnd] = copied.sliceRange;
    const isFresh =
      copied.sourceText === undefined
        ? copy.text.slice(rawStart, rawEnd) === copied.text
        : copied.sourceText.slice(rawStart, rawEnd) === copied.text;

    if (isFresh) {
      if (
        (copied.sourceText === undefined || copied.sourceText === copy.text) &&
        copy.text.slice(rawStart, rawEnd) === copied.text
      ) {
        return [rawStart, rawEnd];
      }
      if (copied.sourceText !== undefined) {
        const alignment = diffInkCopy(copy, {
          text: copied.sourceText,
          ...(liveSourceVoids === undefined ? {} : { voids: liveSourceVoids }),
        });
        const mapStart = (off: number) => {
          const s = alignment?.stretches.find(
            (x) => off >= x.bStart && off < x.bStart + x.length
          );

          return s ? s.aStart + (off - s.bStart) : null;
        };
        const mapEnd = (off: number) => {
          const s = alignment?.stretches.find(
            (x) => off > x.bStart && off <= x.bStart + x.length
          );

          return s ? s.aStart + (off - s.bStart) : null;
        };
        const start = mapStart(rawStart);
        const end = mapEnd(rawEnd);

        if (
          start !== null &&
          end !== null &&
          end >= start &&
          copy.text.slice(start, end) === copied.text
        ) {
          return [start, end];
        }
      }

      return null;
    }
  }

  for (let from = 0; from <= copy.text.length - copied.text.length;) {
    const offset = copy.text.indexOf(copied.text, from);

    if (offset === -1) return null;
    const endOffset = offset + copied.text.length;

    if (runs.every((run) => run.start >= offset && run.end <= endOffset)) {
      return [offset, endOffset];
    }
    from = offset + 1;
  }

  return null;
};

const adaptBlockForCopiedSlice = (
  copy: InkCopy,
  block: InkMark['blocks'][number],
  copied: InkSelectedClipboardBlock,
  blockIndex: number,
  direction: InkDirection
): InkClipboardMarkBlock | null => {
  const liveSourceVoids =
    'sourceVoids' in copied ? copied.sourceVoids : copied.voids;

  if (copy.lines.length === 0 || copied.text === copy.text) {
    if (
      copy.lines.length === 0 &&
      copy.voids !== undefined &&
      liveSourceVoids !== undefined &&
      copy.voids !== liveSourceVoids
    ) {
      return null;
    }

    return {
      blockIndex,
      height: copy.height,
      left: block.left,
      lines: copy.lines,
      runs: block.runs,
      text: copy.text,
      top: block.top,
      ...(copy.voids !== undefined ? { voids: copy.voids } : {}),
      width: copy.width,
    };
  }

  if (copied.text.length === 0 || block.runs.length === 0) return null;
  const range = resolvePartialSliceRange(
    copy,
    block.runs,
    copied,
    liveSourceVoids
  );

  if (
    !range ||
    !block.runs.every((r) => r.start >= range[0] && r.end <= range[1])
  ) {
    return null;
  }

  const hasInlineVoid = copied.text.includes(INK_VOID);

  if (
    hasInlineVoid &&
    copy.voids !== undefined &&
    liveSourceVoids !== copy.voids
  ) {
    return null;
  }

  const sliced = sliceWorkingBlock(
    {
      block: copy.block,
      height: copy.height,
      left: block.left,
      lines: copy.lines,
      liveVoids: false,
      runs: block.runs,
      sourceCopy: copy,
      text: copy.text,
      top: block.top,
      ...(copy.voids === undefined ? {} : { voids: copy.voids }),
      width: copy.width,
    },
    copy.block,
    range[0],
    range[1],
    block.runs,
    direction,
    false
  );

  if (!sliced) return null;
  const voids = hasInlineVoid ? copied.voids : undefined;

  return {
    blockIndex,
    height: sliced.height,
    left: sliced.left,
    lines: sliced.lines,
    runs: sliced.runs,
    text: sliced.text,
    top: sliced.top,
    ...(voids !== undefined ? { voids } : {}),
    width: sliced.width,
  };
};

type InkClipboardStateLike = Readonly<{
  nodes: Readonly<{
    blocks: (
      options: Readonly<{ at: EditorRange; mode: 'lowest' }>
    ) => ReadonlyArray<readonly [Node, Path]>;
    byId?: (id: string) => Readonly<{ node: Node }> | null | undefined;
    get: (at: Path) => readonly [Node, Path] | undefined;
  }>;
  schema: InkClipboardSchema;
  selection: () => unknown;
}>;

export const collectSelectedInkBlocks = (
  state: InkClipboardStateLike,
  sliceContent: readonly Node[],
  explicitAt?: unknown
): InkSelectedClipboardBlock[] => {
  const at = explicitAt ?? state.selection();
  const rangeMetaById = new Map<
    string,
    Readonly<{
      sliceRange?: readonly [number, number];
      sourceText: string;
      sourceVoids?: string;
    }>
  >();
  const rangedNodes: Node[] = [];

  if (at && RangeApi.isRange(at)) {
    const [edgeStart, edgeEnd] = RangeApi.edges(at);

    for (const [node, path] of state.nodes.blocks({ at, mode: 'lowest' })) {
      rangedNodes.push(node);
      if (
        !ElementApi.isElement(node) ||
        typeof node.id !== 'string' ||
        !isLeafInkBlock(state.schema, node)
      ) {
        continue;
      }
      const full = inkText(state.schema, node);
      const start = isVoidOrObjectBlock(state.schema, node)
        ? null
        : PathApi.equals(path, edgeStart.path) ||
            PathApi.isAncestor(path, edgeStart.path)
          ? pointOffsetInBlock(state.schema, node, path, edgeStart)
          : 0;
      const end = isVoidOrObjectBlock(state.schema, node)
        ? null
        : PathApi.equals(path, edgeEnd.path) ||
            PathApi.isAncestor(path, edgeEnd.path)
          ? pointOffsetInBlock(state.schema, node, path, edgeEnd)
          : full.text.length;
      const sliceRange =
        start !== null && end !== null ? ([start, end] as const) : undefined;

      rangeMetaById.set(node.id, {
        ...(sliceRange ? { sliceRange } : {}),
        sourceText: full.text,
        ...(full.voids !== undefined ? { sourceVoids: full.voids } : {}),
      });
    }
  }

  const withMeta = (
    block: InkClipboardBlockRef,
    targetText = block.text
  ): InkSelectedClipboardBlock => {
    const ranged = rangeMetaById.get(block.id);

    if (ranged) {
      const matchingRange =
        ranged.sliceRange &&
        ranged.sourceText.slice(ranged.sliceRange[0], ranged.sliceRange[1]) ===
          targetText
          ? ranged.sliceRange
          : undefined;

      return {
        ...block,
        ...(matchingRange ? { sliceRange: matchingRange } : {}),
        sourceText: ranged.sourceText,
        ...(ranged.sourceVoids !== undefined
          ? { sourceVoids: ranged.sourceVoids }
          : {}),
      };
    }
    const liveNode = state.nodes.byId?.(block.id)?.node;

    if (!liveNode) return block;
    const full = inkText(state.schema, liveNode);

    return {
      ...block,
      sourceText: full.text,
      ...(full.voids !== undefined ? { sourceVoids: full.voids } : {}),
    };
  };

  const fromSlice = collectLowestInkBlocks(sliceContent, state.schema);

  if (fromSlice.length > 0) return fromSlice.map((block) => withMeta(block));
  if (!at) return [];

  const sourceNodes = SelectionApi.isNode(at)
    ? at.paths.flatMap((path) => {
        const entry = state.nodes.get(path);

        return entry ? [entry[0]] : [];
      })
    : rangedNodes;
  const sourceBlocks = collectLowestInkBlocks(sourceNodes, state.schema);

  if (sourceBlocks.length === 0) return [];
  const sliceFragments = collectLeafInkNodes(sliceContent, state.schema, false);

  return sliceFragments.length === sourceBlocks.length
    ? sourceBlocks.map((block, index) => {
        const fragment = sliceFragments[index];
        const { voids: _sourceVoids, ...base } = withMeta(block, fragment.text);

        return {
          ...base,
          text: fragment.text,
          ...(fragment.voids !== undefined ? { voids: fragment.voids } : {}),
        };
      })
    : sourceBlocks.map((block) => withMeta(block));
};

export const buildInkClipboardPayloadFromBlocks = (
  marks: readonly InkMark[],
  copyOf: (id: string) => InkCopy | undefined,
  copiedBlocks: readonly InkSelectedClipboardBlock[]
): InkClipboardPayload | null => {
  if (
    marks.length === 0 ||
    copiedBlocks.length === 0 ||
    copiedBlocks.length > MAX_CLIPBOARD_BLOCKS
  ) {
    return null;
  }

  const indexById = new Map<string, number>();

  for (const [index, block] of copiedBlocks.entries()) {
    if (!indexById.has(block.id)) indexById.set(block.id, index);
  }

  const serializedMarks: InkClipboardMark[] = [];

  for (const mark of marks) {
    if (serializedMarks.length >= MAX_CLIPBOARD_MARKS) break;

    const markBlocks: InkClipboardMarkBlock[] = [];
    let ok = true;

    for (const block of mark.blocks) {
      const copy = copyOf(block.copy);
      const blockIndex = copy ? indexById.get(copy.block) : undefined;
      const adapted =
        copy && blockIndex !== undefined
          ? adaptBlockForCopiedSlice(
              copy,
              block,
              copiedBlocks[blockIndex],
              blockIndex,
              mark.direction
            )
          : null;

      if (!adapted) {
        ok = false;
        break;
      }
      markBlocks.push(adapted);
    }

    if (ok && markBlocks.length > 0) {
      serializedMarks.push({
        at: mark.at,
        blocks: markBlocks,
        brush: mark.brush,
        direction: mark.direction,
        ...(mark.margin ? { margin: mark.margin } : {}),
        samples: mark.samples,
      });
    }
  }

  if (serializedMarks.length === 0) return null;

  return {
    blocks: copiedBlocks.map(({ id, text, voids }) => ({
      id,
      text,
      ...(voids !== undefined ? { voids } : {}),
    })),
    marks: serializedMarks,
    version: 1,
  };
};

export const serializeInkClipboardPayload = (
  payload: InkClipboardPayload | null
): string | null => {
  if (!payload) return null;
  const text = JSON.stringify(payload);

  return text.length <= MAX_CLIPBOARD_BYTES ? text : null;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const parseInkClipboardPayload = (
  raw: string
): InkClipboardPayload | null => {
  if (!raw || raw.length > MAX_CLIPBOARD_BYTES) return null;

  let parsed: unknown;

  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (
    !isRecord(parsed) ||
    parsed.version !== 1 ||
    !Array.isArray(parsed.blocks) ||
    !Array.isArray(parsed.marks) ||
    parsed.blocks.length === 0 ||
    parsed.blocks.length > MAX_CLIPBOARD_BLOCKS ||
    parsed.marks.length === 0 ||
    parsed.marks.length > MAX_CLIPBOARD_MARKS
  ) {
    return null;
  }

  const blocks: InkClipboardBlockRef[] = [];

  for (const item of parsed.blocks) {
    if (
      !isRecord(item) ||
      typeof item.id !== 'string' ||
      typeof item.text !== 'string' ||
      (item.voids !== undefined && typeof item.voids !== 'string')
    ) {
      return null;
    }
    blocks.push({
      id: item.id,
      text: item.text,
      ...(item.voids !== undefined ? { voids: item.voids } : {}),
    });
  }

  const validated = readSaved(() =>
    (parsed.marks as unknown[]).map((rawMark): InkClipboardMark => {
      if (!isRecord(rawMark) || !Array.isArray(rawMark.blocks)) {
        return refuse('clipboard mark must be an object with blocks');
      }

      const rawBlocks = rawMark.blocks as unknown[];
      const blockIndices = rawBlocks.map((b) =>
        isRecord(b) &&
        typeof b.blockIndex === 'number' &&
        Number.isInteger(b.blockIndex) &&
        b.blockIndex >= 0 &&
        b.blockIndex < blocks.length
          ? b.blockIndex
          : refuse('clipboard block reference is invalid')
      );
      const clean = validateInkMarkInput(
        {
          ...rawMark,
          blocks: rawBlocks.map((b, i) => ({
            ...(b as Record<string, unknown>),
            block: String(blockIndices[i]),
          })),
        },
        () => undefined
      );

      encodeSamples(rawMark.samples);

      return {
        at: clean.at,
        blocks: clean.blocks.map(({ block: _, flatLines: __, ...rest }, i) => ({
          ...rest,
          blockIndex: blockIndices[i],
        })),
        brush: clean.brush,
        direction: clean.direction,
        ...(clean.margin ? { margin: clean.margin } : {}),
        samples: (rawMark.samples as InkSample[]).map(
          ([x, y, p, t]): InkSample => [x, y, p, t]
        ),
      };
    })
  );

  return validated ? { blocks, marks: validated, version: 1 } : null;
};

const shareClipboardWords = (srcText: string, candText: string): boolean => {
  const words =
    srcText && candText
      ? srcText.split(/\s+/).filter((w) => w.length >= 3)
      : [];

  return (
    words.length > 0 &&
    words.filter((w) => candText.includes(w)).length * 2 >= words.length
  );
};

export const resolveClipboardTargetBlocks = (
  payload: InkClipboardPayload,
  afterBlocks: readonly InkClipboardBlockRef[],
  beforeBlocks: readonly InkClipboardBlockRef[] | ReadonlySet<string>,
  fallbackTargetBlockId?: string
): Array<string | undefined> => {
  const candidates = Array.isArray(beforeBlocks)
    ? (() => {
        const beforeById = new Map(
          beforeBlocks.map((b: InkClipboardBlockRef) => [b.id, b])
        );

        return afterBlocks.filter((b) => {
          const prev = beforeById.get(b.id);

          return !prev || prev.text !== b.text || prev.voids !== b.voids;
        });
      })()
    : afterBlocks.filter(
        (b) => !(beforeBlocks as ReadonlySet<string>).has(b.id)
      );
  const afterById = new Map(afterBlocks.map((b) => [b.id, b]));
  const used = new Set<string>();
  const findCandidate = (predicate: (cand: InkClipboardBlockRef) => boolean) =>
    candidates.find((cand) => !used.has(cand.id) && predicate(cand));

  return payload.blocks.map((src) => {
    let matched =
      findCandidate((c) => c.text === src.text && c.voids === src.voids) ??
      (src.text.length > 0
        ? (findCandidate((c) => c.text.includes(src.text)) ??
          findCandidate((c) => shareClipboardWords(src.text, c.text)))
        : undefined);

    if (!matched && payload.blocks.length === 1 && fallbackTargetBlockId) {
      const target = afterById.get(fallbackTargetBlockId);

      if (
        target &&
        !used.has(target.id) &&
        src.text.length > 0 &&
        target.text.includes(src.text)
      ) {
        matched = target;
      }
    }
    if (matched) used.add(matched.id);

    return matched?.id;
  });
};

export const rebindInkClipboardMarks = (
  payload: InkClipboardPayload,
  targetBlockIds: ReadonlyArray<string | undefined>,
  addMark: (input: InkMarkInput) => string
): string[] => {
  const added: string[] = [];

  for (const mark of payload.marks) {
    const remappedBlocks: Array<InkMarkInput['blocks'][number]> = [];
    const seen = new Set<string>();
    let ok = true;

    for (const { blockIndex, ...rest } of mark.blocks) {
      const nextId = targetBlockIds[blockIndex];

      if (!nextId || seen.has(nextId)) {
        ok = false;
        break;
      }
      seen.add(nextId);
      remappedBlocks.push({ ...rest, block: nextId });
    }
    if (!ok || remappedBlocks.length === 0) continue;

    const id = readSaved(() =>
      addMark({
        at: mark.at,
        blocks: remappedBlocks,
        brush: mark.brush,
        direction: mark.direction,
        ...(mark.margin ? { margin: mark.margin } : {}),
        samples: mark.samples,
      })
    );

    if (id !== undefined) added.push(id);
  }

  return added;
};

type PendingDuplicate = Readonly<{
  beforeIds: ReadonlySet<string>;
  payload: InkClipboardPayload;
  updateId: object;
}>;

type DuplicateCarrier = {
  exported?: InkClipboardPayload;
  pending?: PendingDuplicate;
  staged?: Readonly<{ payload: InkClipboardPayload; version: number }>;
};

const duplicateCarriers = new WeakMap<object, DuplicateCarrier>();
const carrierOf = (editor: object): DuplicateCarrier => {
  let c = duplicateCarriers.get(editor);

  if (!c) duplicateCarriers.set(editor, (c = {}));

  return c;
};

export const recordExportedInkPayload = (
  editor: object,
  payload: InkClipboardPayload | null
) => {
  const c = carrierOf(editor);

  c.exported = payload ?? undefined;
  c.staged = undefined;
};

export const promoteExportedDuplicateInk = (
  editor: object,
  version: number
) => {
  const c = duplicateCarriers.get(editor);

  if (!c?.exported) return;
  c.staged = { payload: c.exported, version };
  c.exported = undefined;
};

export const consumeStagedDuplicateInk = (
  editor: object,
  version: number
): InkClipboardPayload | undefined => {
  const c = duplicateCarriers.get(editor);
  const staged = c?.staged;

  if (c) c.staged = undefined;

  return staged?.version === version ? staged.payload : undefined;
};

export const queuePendingDuplicateInk = (
  editor: object,
  entry: PendingDuplicate
) => {
  carrierOf(editor).pending = entry;
};

export const hasPendingDuplicateInk = (
  editor: object,
  updateId: object | null
): boolean =>
  updateId !== null &&
  duplicateCarriers.get(editor)?.pending?.updateId === updateId;

export const takePendingDuplicateInk = (
  editor: object,
  updateId: object | null
): PendingDuplicate | undefined => {
  const c = duplicateCarriers.get(editor);
  const pending = c?.pending;

  if (!c || !pending) return undefined;
  c.pending = undefined;

  return updateId !== null && pending.updateId === updateId
    ? pending
    : undefined;
};

export const clearTransientDuplicateInk = (editor: object) => {
  const c = duplicateCarriers.get(editor);

  if (!c) return;
  c.pending = undefined;
  c.staged = undefined;
};
