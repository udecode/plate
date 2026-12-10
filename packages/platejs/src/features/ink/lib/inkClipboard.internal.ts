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
import {
  encodeMark,
  encodeSamples,
  isVoidOrObjectBlock,
  readSaved,
  refuse,
  validateInkBrush,
} from './inkCodec.internal';
import { INK_VOID } from './inkDiff.internal';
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

type InkSelectedClipboardBlock = InkClipboardBlockRef &
  Readonly<{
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

const isLeafInkBlock = (schema: InkClipboardSchema, node: Node): boolean =>
  ElementApi.isElement(node) &&
  !schema.isInline(node) &&
  (isVoidOrObjectBlock(schema, node) ||
    node.children.every(
      (child) => TextApi.isText(child) || schema.isInline(child)
    ));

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

const adaptBlockForCopiedSlice = (
  copy: InkCopy,
  block: InkMark['blocks'][number],
  copied: InkSelectedClipboardBlock,
  blockIndex: number
): InkClipboardMarkBlock | null => {
  const liveSourceVoids =
    'sourceVoids' in copied ? copied.sourceVoids : copied.voids;

  if (copy.lines.length === 0) {
    if (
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

  const hasInlineVoid = copied.text.includes(INK_VOID);

  if (
    hasInlineVoid &&
    copy.voids !== undefined &&
    liveSourceVoids !== copy.voids
  ) {
    return null;
  }

  const firstLine = copy.lines[0];
  const minLeft = Math.min(...shiftedRuns.map((run) => run.left));
  const maxRight = Math.max(...shiftedRuns.map((run) => run.left + run.width));
  const voids = hasInlineVoid ? copied.voids : undefined;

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
    ...(voids !== undefined ? { voids } : {}),
    width: Math.max(copy.width, maxRight),
  };
};

type InkClipboardStateLike = Readonly<{
  nodes: Readonly<{
    blocks: (
      options: Readonly<{ at: Range; mode: 'lowest' }>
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
  const fromSlice = collectLowestInkBlocks(sliceContent, state.schema);

  if (fromSlice.length > 0) {
    return fromSlice.map((block) => {
      const liveNode = state.nodes.byId?.(block.id)?.node;

      return liveNode
        ? { ...block, sourceVoids: inkText(state.schema, liveNode).voids }
        : block;
    });
  }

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

  const sliceFragments = collectLeafInkNodes(sliceContent, state.schema, false);

  if (sliceFragments.length === sourceBlocks.length) {
    return sourceBlocks.map((block, index) => ({
      id: block.id,
      sourceVoids: block.voids,
      text: sliceFragments[index].text,
      ...(sliceFragments[index].voids !== undefined
        ? { voids: sliceFragments[index].voids }
        : {}),
    }));
  }

  return sourceBlocks.map((block) => ({
    ...block,
    sourceVoids: block.voids,
  }));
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

      const markBlocks: InkClipboardMarkBlock[] = rawMark.blocks.map(
        (rawBlock: unknown) => {
          if (
            !isRecord(rawBlock) ||
            typeof rawBlock.blockIndex !== 'number' ||
            !Number.isInteger(rawBlock.blockIndex) ||
            rawBlock.blockIndex < 0 ||
            rawBlock.blockIndex >= blocks.length
          ) {
            return refuse('clipboard block reference is invalid');
          }

          return {
            blockIndex: rawBlock.blockIndex,
            height: rawBlock.height as number,
            left: rawBlock.left as number,
            lines: Array.isArray(rawBlock.lines)
              ? rawBlock.lines.map((line: unknown) => {
                  if (!isRecord(line)) {
                    return refuse('clipboard line must be an object');
                  }

                  return {
                    end: line.end as number,
                    height: line.height as number,
                    left: line.left as number,
                    top: line.top as number,
                    width: line.width as number,
                  };
                })
              : (rawBlock.lines as InkLine[]),
            runs: Array.isArray(rawBlock.runs)
              ? rawBlock.runs.map((run: unknown) => {
                  if (!isRecord(run)) {
                    return refuse('clipboard run must be an object');
                  }

                  return {
                    end: run.end as number,
                    left: run.left as number,
                    start: run.start as number,
                    width: run.width as number,
                  };
                })
              : (rawBlock.runs as InkRun[]),
            text: rawBlock.text as string,
            top: rawBlock.top as number,
            ...(rawBlock.voids !== undefined
              ? { voids: rawBlock.voids as string }
              : {}),
            width: rawBlock.width as number,
          };
        }
      );

      const brush = validateInkBrush(rawMark.brush);
      const margin =
        rawMark.margin === undefined
          ? undefined
          : isRecord(rawMark.margin)
            ? {
                reach: rawMark.margin.reach as number,
                side: rawMark.margin.side as InkMargin['side'],
              }
            : refuse('clipboard margin must be an object');
      const samples = rawMark.samples as InkSample[];

      encodeMark(
        {
          at: rawMark.at as number,
          blocks: markBlocks.map(({ blockIndex, ...rest }) => ({
            ...rest,
            block: String(blockIndex),
          })),
          brush,
          direction: rawMark.direction as InkDirection,
          ...(margin ? { margin } : {}),
          samples,
        },
        '',
        () => undefined
      );
      encodeSamples(samples);

      return {
        at: rawMark.at as number,
        blocks: markBlocks,
        brush,
        direction: rawMark.direction as InkDirection,
        ...(margin ? { margin } : {}),
        samples: samples.map(([x, y, p, t]): InkSample => [x, y, p, t]),
      };
    })
  );

  return validated ? { blocks, marks: validated, version: 1 } : null;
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
  const findCandidate = (predicate: (cand: InkClipboardBlockRef) => boolean) =>
    candidates.find((cand) => !used.has(cand.id) && predicate(cand));

  return payload.blocks.map((src) => {
    let matched =
      findCandidate(
        (cand) => cand.text === src.text && cand.voids === src.voids
      ) ??
      (src.text.length > 0
        ? (findCandidate((cand) => cand.text.includes(src.text)) ??
          findCandidate((cand) => shareClipboardWords(src.text, cand.text)))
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
