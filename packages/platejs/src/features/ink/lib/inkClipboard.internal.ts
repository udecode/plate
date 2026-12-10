import {
  ElementApi,
  type Node,
  type Path,
  type Range,
  RangeApi,
  SelectionApi,
  TextApi,
} from '../../../facade';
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
} from './BaseInkPlugin';
import { inkText } from './inkMatch.internal';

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

const isLowestInkBlock = (schema: InkClipboardSchema, node: Node): boolean => {
  if (!ElementApi.isElement(node) || typeof node.id !== 'string') return false;
  if (schema.isInline(node)) return false;
  if (schema.isVoid(node) || schema.isObject?.(node)) return true;

  return node.children.every(
    (child) => TextApi.isText(child) || schema.isInline(child)
  );
};

export const collectLowestInkBlocks = (
  nodes: readonly Node[],
  schema: InkClipboardSchema
): InkClipboardBlockRef[] => {
  const out: InkClipboardBlockRef[] = [];
  const walk = (list: readonly Node[]) => {
    for (const node of list) {
      if (!ElementApi.isElement(node)) continue;
      if (isLowestInkBlock(schema, node)) {
        const read = inkText(schema, node);

        out.push({
          id: node.id as string,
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

const adaptBlockForCopiedSlice = (
  copy: InkCopy,
  block: InkMark['blocks'][number],
  copied: InkClipboardBlockRef,
  blockIndex: number
): InkClipboardMarkBlock | null => {
  if (copy.lines.length === 0) {
    if (
      copy.voids !== undefined &&
      copied.voids !== undefined &&
      copy.voids !== copied.voids
    ) {
      return null;
    }

    return {
      blockIndex,
      height: copy.height,
      left: block.left,
      lines: [],
      runs: [],
      text: '',
      top: block.top,
      ...(copy.voids !== undefined ? { voids: copy.voids } : {}),
      width: copy.width,
    };
  }

  if (copied.text === copy.text) {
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

  // Partial inline copy: carry the mark if its anchored runs lie within the copied substring.
  if (copied.text.length === 0 || block.runs.length === 0) return null;

  const offset = copy.text.indexOf(copied.text);

  if (offset === -1) return null;

  const endOffset = offset + copied.text.length;
  const shiftedRuns: InkRun[] = [];

  for (const run of block.runs) {
    if (run.start < offset || run.end > endOffset) return null;
    shiftedRuns.push({
      end: run.end - offset,
      left: run.left,
      start: run.start - offset,
      width: run.width,
    });
  }

  const firstLine = copy.lines[0];
  const minLeft = Math.min(...shiftedRuns.map((run) => run.left));
  const maxRight = Math.max(...shiftedRuns.map((run) => run.left + run.width));

  return {
    blockIndex,
    height: firstLine?.height ?? copy.height,
    left: block.left,
    lines: [
      {
        end: copied.text.length,
        height: firstLine?.height ?? copy.height,
        left: minLeft,
        top: firstLine?.top ?? 0,
        width: Math.max(1, maxRight - minLeft),
      },
    ],
    runs: shiftedRuns,
    text: copied.text,
    top: block.top,
    width: Math.max(copy.width, maxRight),
  };
};

const collectSliceFragments = (
  nodes: readonly Node[],
  schema: InkClipboardSchema
): Array<Readonly<{ text: string; voids?: string }>> => {
  const out: Array<Readonly<{ text: string; voids?: string }>> = [];
  const walk = (list: readonly Node[]) => {
    for (const node of list) {
      if (!ElementApi.isElement(node)) continue;
      if (
        !schema.isInline(node) &&
        (schema.isVoid(node) ||
          schema.isObject?.(node) ||
          node.children.every(
            (child) => TextApi.isText(child) || schema.isInline(child)
          ))
      ) {
        out.push(inkText(schema, node));
      } else {
        walk(node.children);
      }
    }
  };

  walk(nodes);

  return out;
};

type InkClipboardStateLike = Readonly<{
  nodes: Readonly<{
    blocks: (
      options: Readonly<{ at: Range; mode: 'lowest' }>
    ) => ReadonlyArray<readonly [Node, Path]>;
    get: (at: Path) => readonly [Node, Path] | undefined;
  }>;
  schema: InkClipboardSchema;
  selection: () => unknown;
}>;

export const collectSelectedInkBlocks = (
  state: InkClipboardStateLike,
  sliceContent: readonly Node[],
  explicitAt?: unknown
): InkClipboardBlockRef[] => {
  const fromSlice = collectLowestInkBlocks(sliceContent, state.schema);

  if (fromSlice.length > 0) return fromSlice;

  const at = explicitAt ?? state.selection();

  if (!at) return [];

  const sourceNodes: Node[] = [];

  if (SelectionApi.isNode(at)) {
    for (const path of at.paths) {
      const entry = state.nodes.get(path);

      if (entry) sourceNodes.push(entry[0]);
    }
  } else if (RangeApi.isRange(at)) {
    for (const [node] of state.nodes.blocks({ at, mode: 'lowest' })) {
      sourceNodes.push(node);
    }
  }

  const sourceBlocks = collectLowestInkBlocks(sourceNodes, state.schema);

  if (sourceBlocks.length === 0) return [];

  const sliceFragments = collectSliceFragments(sliceContent, state.schema);

  if (sliceFragments.length === sourceBlocks.length) {
    return sourceBlocks.map((block, index) => ({
      id: block.id,
      text: sliceFragments[index].text,
      ...(sliceFragments[index].voids !== undefined
        ? { voids: sliceFragments[index].voids }
        : block.voids !== undefined
          ? { voids: block.voids }
          : {}),
    }));
  }

  return sourceBlocks;
};

export const buildInkClipboardPayloadFromBlocks = (
  marks: readonly InkMark[],
  copyOf: (id: string) => InkCopy | undefined,
  copiedBlocks: readonly InkClipboardBlockRef[]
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

      if (!copy) {
        ok = false;
        break;
      }

      const blockIndex = indexById.get(copy.block);

      if (blockIndex === undefined) {
        ok = false;
        break;
      }

      const adapted = adaptBlockForCopiedSlice(
        copy,
        block,
        copiedBlocks[blockIndex],
        blockIndex
      );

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
    blocks: copiedBlocks,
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

const isFiniteNum = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const parseInkClipboardPayload = (
  raw: string
): InkClipboardPayload | null => {
  if (!raw || raw.length > MAX_CLIPBOARD_BYTES) return null;

  try {
    const parsed: unknown = JSON.parse(raw);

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

    const marks: InkClipboardMark[] = [];

    for (const item of parsed.marks) {
      if (
        !isRecord(item) ||
        !isFiniteNum(item.at) ||
        !isRecord(item.brush) ||
        typeof item.brush.color !== 'string' ||
        !isFiniteNum(item.brush.opacity) ||
        !isFiniteNum(item.brush.size) ||
        (item.direction !== 'ltr' && item.direction !== 'rtl') ||
        !Array.isArray(item.blocks) ||
        item.blocks.length === 0 ||
        !Array.isArray(item.samples) ||
        item.samples.length === 0
      ) {
        return null;
      }

      let margin: InkMargin | undefined;

      if (item.margin !== undefined) {
        if (
          !isRecord(item.margin) ||
          (item.margin.side !== 'left' && item.margin.side !== 'right') ||
          !isFiniteNum(item.margin.reach)
        ) {
          return null;
        }
        margin = { reach: item.margin.reach, side: item.margin.side };
      }

      const samples: InkSample[] = [];

      for (const sample of item.samples) {
        if (
          !Array.isArray(sample) ||
          sample.length !== 4 ||
          !isFiniteNum(sample[0]) ||
          !isFiniteNum(sample[1]) ||
          !isFiniteNum(sample[2]) ||
          !isFiniteNum(sample[3])
        ) {
          return null;
        }
        samples.push([sample[0], sample[1], sample[2], sample[3]]);
      }

      const markBlocks: InkClipboardMarkBlock[] = [];

      for (const block of item.blocks) {
        if (
          !isRecord(block) ||
          !isFiniteNum(block.blockIndex) ||
          !Number.isInteger(block.blockIndex) ||
          block.blockIndex < 0 ||
          block.blockIndex >= blocks.length ||
          !isFiniteNum(block.height) ||
          !isFiniteNum(block.left) ||
          !isFiniteNum(block.top) ||
          !isFiniteNum(block.width) ||
          typeof block.text !== 'string' ||
          !Array.isArray(block.lines) ||
          !Array.isArray(block.runs) ||
          (block.voids !== undefined && typeof block.voids !== 'string')
        ) {
          return null;
        }

        const lines: InkLine[] = [];

        for (const line of block.lines) {
          if (
            !isRecord(line) ||
            !isFiniteNum(line.end) ||
            !isFiniteNum(line.height) ||
            !isFiniteNum(line.left) ||
            !isFiniteNum(line.top) ||
            !isFiniteNum(line.width)
          ) {
            return null;
          }
          lines.push({
            end: line.end,
            height: line.height,
            left: line.left,
            top: line.top,
            width: line.width,
          });
        }

        const runs: InkRun[] = [];

        for (const run of block.runs) {
          if (
            !isRecord(run) ||
            !isFiniteNum(run.end) ||
            !isFiniteNum(run.left) ||
            !isFiniteNum(run.start) ||
            !isFiniteNum(run.width)
          ) {
            return null;
          }
          runs.push({
            end: run.end,
            left: run.left,
            start: run.start,
            width: run.width,
          });
        }

        markBlocks.push({
          blockIndex: block.blockIndex,
          height: block.height,
          left: block.left,
          lines,
          runs,
          text: block.text,
          top: block.top,
          ...(block.voids !== undefined ? { voids: block.voids } : {}),
          width: block.width,
        });
      }

      marks.push({
        at: item.at,
        blocks: markBlocks,
        brush: {
          color: item.brush.color,
          opacity: item.brush.opacity,
          size: item.brush.size,
        },
        direction: item.direction,
        ...(margin ? { margin } : {}),
        samples,
      });
    }

    return { blocks, marks, version: 1 };
  } catch {
    return null;
  }
};

const shareClipboardWords = (srcText: string, candText: string): boolean => {
  if (!srcText || !candText) return false;
  const words = srcText.split(/\s+/).filter((word) => word.length >= 3);

  if (words.length === 0) return false;

  let hits = 0;

  for (const word of words) {
    if (candText.includes(word)) hits += 1;
  }

  return hits * 2 >= words.length;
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
          beforeBlocks.map((block: InkClipboardBlockRef) => [block.id, block])
        );

        return afterBlocks.filter((block) => {
          const prev = beforeById.get(block.id);

          return (
            !prev || prev.text !== block.text || prev.voids !== block.voids
          );
        });
      })()
    : afterBlocks.filter(
        (block) => !(beforeBlocks as ReadonlySet<string>).has(block.id)
      );
  const afterById = new Map(afterBlocks.map((block) => [block.id, block]));
  const used = new Set<string>();
  const resolved: Array<string | undefined> = [];

  for (const src of payload.blocks) {
    let matched: InkClipboardBlockRef | undefined;

    for (const cand of candidates) {
      if (used.has(cand.id)) continue;
      if (cand.text === src.text && cand.voids === src.voids) {
        matched = cand;
        break;
      }
    }

    if (!matched && src.text.length > 0) {
      for (const cand of candidates) {
        if (used.has(cand.id)) continue;
        if (cand.text.includes(src.text)) {
          matched = cand;
          break;
        }
      }
    }

    if (!matched && src.text.length > 0) {
      for (const cand of candidates) {
        if (used.has(cand.id)) continue;
        if (shareClipboardWords(src.text, cand.text)) {
          matched = cand;
          break;
        }
      }
    }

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

    if (matched) {
      used.add(matched.id);
      resolved.push(matched.id);
    } else {
      resolved.push(undefined);
    }
  }

  return resolved;
};

export const rebindInkClipboardMarks = (
  payload: InkClipboardPayload,
  targetBlockIds: ReadonlyArray<string | undefined>,
  addMark: (input: InkMarkInput) => string
): string[] => {
  const added: string[] = [];

  for (const mark of payload.marks) {
    const remappedBlocks = [];
    const seen = new Set<string>();
    let ok = true;

    for (const block of mark.blocks) {
      const nextId = targetBlockIds[block.blockIndex];

      if (!nextId || seen.has(nextId)) {
        ok = false;
        break;
      }
      seen.add(nextId);
      remappedBlocks.push({
        block: nextId,
        height: block.height,
        left: block.left,
        lines: block.lines,
        runs: block.runs,
        text: block.text,
        top: block.top,
        ...(block.voids !== undefined ? { voids: block.voids } : {}),
        width: block.width,
      });
    }

    if (!ok || remappedBlocks.length === 0) continue;

    added.push(
      addMark({
        at: mark.at,
        blocks: remappedBlocks,
        brush: mark.brush,
        direction: mark.direction,
        ...(mark.margin ? { margin: mark.margin } : {}),
        samples: mark.samples,
      })
    );
  }

  return added;
};

type PendingDuplicate = Readonly<{
  beforeIds: ReadonlySet<string>;
  payload: InkClipboardPayload;
}>;

const exportedDuplicates = new WeakMap<object, InkClipboardPayload>();
const stagedDuplicates = new WeakMap<object, InkClipboardPayload>();
const pendingDuplicates = new WeakMap<object, PendingDuplicate[]>();

export const recordExportedInkPayload = (
  editor: object,
  payload: InkClipboardPayload | null
) => {
  if (payload) exportedDuplicates.set(editor, payload);
  else exportedDuplicates.delete(editor);
};

export const promoteExportedDuplicateInk = (editor: object) => {
  const payload = exportedDuplicates.get(editor);

  if (payload) {
    exportedDuplicates.delete(editor);
    stagedDuplicates.set(editor, payload);
  }
};

export const consumeStagedDuplicateInk = (
  editor: object
): InkClipboardPayload | undefined => {
  const staged = stagedDuplicates.get(editor);

  if (staged) stagedDuplicates.delete(editor);

  return staged;
};

export const queuePendingDuplicateInk = (
  editor: object,
  entry: PendingDuplicate
) => {
  const list = pendingDuplicates.get(editor);

  if (list) list.push(entry);
  else pendingDuplicates.set(editor, [entry]);
};

export const hasPendingDuplicateInk = (editor: object): boolean =>
  (pendingDuplicates.get(editor)?.length ?? 0) > 0;

export const takePendingDuplicateInk = (editor: object): PendingDuplicate[] => {
  const list = pendingDuplicates.get(editor) ?? [];

  pendingDuplicates.delete(editor);

  return list;
};
