import { captureTextQuoteAnchor } from '../core/text-quote-anchor';
import { createEditorViewRuntime } from '../editor-runtime-view';
import {
  type AnyEditor,
  type Descendant,
  type EditorUpdateTransaction,
  ElementApi,
  type NamedRootKey,
  type Path,
  PathApi,
  type Point,
  type Range,
  RangeApi,
  TextApi,
} from '../interfaces';
import type {
  StructuralPatchConflict,
  StructuralPatchOp,
  StructuralPatchOptions,
  TextQuoteAnchor,
} from './types';

export type TextSpanSegment = Readonly<{
  end: number;
  path: Path;
  start: number;
  text: string;
}>;

export type BlockTextMap = Readonly<{
  hasVoid: boolean;
  segments: readonly TextSpanSegment[];
  text: string;
  voidOffsets: readonly number[];
}>;

export const buildBlockTextMap = (
  editor: AnyEditor,
  blockNode: Descendant,
  blockPath: Path
): BlockTextMap => {
  const segments: TextSpanSegment[] = [];
  const voidOffsets: number[] = [];
  const parts: string[] = [];
  let cursor = 0;

  const walk = (node: Descendant, path: Path): void => {
    if (TextApi.isText(node)) {
      const start = cursor;

      parts.push(node.text);
      cursor += node.text.length;
      segments.push({ end: cursor, path, start, text: node.text });

      return;
    }

    if (ElementApi.isElement(node)) {
      if (editor.read.schema.isVoid(node)) {
        voidOffsets.push(cursor);
        parts.push('\uFFFC');
        cursor += 1;

        return;
      }

      let hadBlockChild = false;

      for (const [i, child] of node.children.entries()) {
        const isBlockChild =
          ElementApi.isElement(child) && !editor.read.schema.isInline(child);

        if (isBlockChild && hadBlockChild) {
          parts.push('\n');
          cursor += 1;
        }
        walk(child, [...path, i]);
        if (isBlockChild) hadBlockChild = true;
      }
    }
  };

  walk(blockNode, blockPath);

  return {
    hasVoid: voidOffsets.length > 0,
    segments,
    text: parts.join(''),
    voidOffsets,
  };
};

export const resolveOffsetToPoint = (
  map: BlockTextMap,
  offset: number,
  edge: 'end' | 'start',
  root: NamedRootKey | undefined
): Point | null => {
  for (const seg of map.segments) {
    if (edge === 'start') {
      if (offset >= seg.start && offset < seg.end) {
        return {
          offset: offset - seg.start,
          path: seg.path,
          ...(root !== undefined ? { root } : {}),
        };
      }
    } else if (offset >= seg.start && offset <= seg.end) {
      return {
        offset: offset - seg.start,
        path: seg.path,
        ...(root !== undefined ? { root } : {}),
      };
    }
  }

  return null;
};

export const readRootChildren = (
  editor: AnyEditor,
  root: NamedRootKey | undefined
): readonly Descendant[] => {
  if (root === undefined) {
    return editor.read.children() as readonly Descendant[];
  }

  const value = editor.read.value();
  const rootChildren =
    value.roots && Object.hasOwn(value.roots, root)
      ? value.roots[root]
      : undefined;

  return Array.isArray(rootChildren)
    ? (rootChildren as readonly Descendant[])
    : [];
};

export const findElementByIdInRoot = (
  editor: AnyEditor,
  blockId: string,
  root: NamedRootKey | undefined
): Readonly<{ node: Descendant; path: Path; root?: NamedRootKey }> | null => {
  const entry = editor.read.nodes.byId(blockId);

  if (!entry) return null;
  if (root !== undefined && entry.root !== root) return null;
  if (root === undefined && entry.root !== undefined) return null;

  return {
    node: entry.node as Descendant,
    path: entry.path,
    ...(entry.root !== undefined ? { root: entry.root } : {}),
  };
};

const getNodeId = (node: Descendant): string | undefined => {
  if (!ElementApi.isElement(node)) return undefined;
  const raw = (node as Readonly<Record<string, unknown>>).id;

  return typeof raw === 'string' && raw.length > 0 ? raw : undefined;
};

export const collectTopLevelBlocksInRange = (
  editor: AnyEditor,
  range: Range
): ReadonlyArray<
  Readonly<{ blockId?: string; node: Descendant; path: Path }>
> => {
  const [start, end] = RangeApi.edges(range);
  const { root } = start;
  const children = readRootChildren(editor, root);
  const startIdx = start.path[0] ?? 0;
  const endIdx = end.path[0] ?? startIdx;
  const result: Array<
    Readonly<{ blockId?: string; node: Descendant; path: Path }>
  > = [];

  for (let i = startIdx; i <= endIdx && i < children.length; i += 1) {
    const node = children[i];

    if (!node) continue;
    const blockId = getNodeId(node);

    result.push({
      ...(blockId ? { blockId } : {}),
      node,
      path: [i],
    });
  }

  return result;
};

export const findAllOccurrences = (
  haystack: string,
  needle: string,
  startBound = 0,
  endBound = haystack.length
): readonly number[] => {
  const positions: number[] = [];
  let from = startBound;

  while (from <= endBound - needle.length) {
    const idx = haystack.indexOf(needle, from);

    if (idx === -1 || idx + needle.length > endBound) break;
    positions.push(idx);
    from = idx + Math.max(1, needle.length);
  }

  return positions;
};

export const resolveViewTarget = (
  target: AnyEditor,
  options?: StructuralPatchOptions
): AnyEditor => {
  if (!options?.lens && !options?.authored) {
    return target;
  }

  return createEditorViewRuntime(target, {
    ...(options.lens ? { lens: options.lens } : {}),
    ...(options.authored
      ? {
          authored: { intent: options.authored.intent },
          ...(options.authored.authorId !== undefined
            ? { authorId: options.authored.authorId }
            : {}),
        }
      : {}),
  });
};

const clonePlainNodes = (nodes: readonly Descendant[]): Descendant[] =>
  nodes.map((node) => JSON.parse(JSON.stringify(node)) as Descendant);

export const captureBlockAnchor = (
  editor: AnyEditor,
  path: Path,
  root: NamedRootKey | undefined
): TextQuoteAnchor | null => {
  const children = readRootChildren(editor, root);
  const firstIdx = path[0];

  if (firstIdx === undefined) return null;
  const node = children[firstIdx];

  if (!node) return null;
  const map = buildBlockTextMap(editor, node, [firstIdx]);
  const first = map.segments[0];
  const last = map.segments.at(-1);

  if (!first || !last) return null;
  const range: Range = {
    anchor: {
      offset: 0,
      path: first.path,
      ...(root !== undefined ? { root } : {}),
    },
    focus: {
      offset: last.text.length,
      path: last.path,
      ...(root !== undefined ? { root } : {}),
    },
  };

  if (RangeApi.isCollapsed(range)) return null;

  return captureTextQuoteAnchor(editor, range);
};

export const applySingleOp = (
  branch: AnyEditor,
  tx: EditorUpdateTransaction,
  op: StructuralPatchOp,
  opIndex: number,
  targetNode: Descendant,
  targetPath: Path,
  root: NamedRootKey | undefined,
  anchorRange: Range | null,
  conflicts: StructuralPatchConflict[],
  touchedBlockIds: Set<string>,
  touchedPaths: Array<{ path: Path; root?: NamedRootKey }>
): void => {
  const targetId = getNodeId(targetNode);

  switch (op.op) {
    case 'delete_block': {
      tx.nodes.remove({ at: targetPath });
      if (targetId) touchedBlockIds.add(targetId);
      break;
    }

    case 'insert_after': {
      if (!Array.isArray(op.nodes) || op.nodes.length === 0) {
        conflicts.push(
          Object.freeze({
            ...(targetId ? { blockId: targetId } : {}),
            code: 'invalid-patch' as const,
            message: 'insert_after requires a non-empty nodes array.',
            opIndex,
          })
        );

        return;
      }

      const nextPath = PathApi.next(targetPath);
      const nextLast = nextPath.at(-1) ?? 0;
      const inserted = clonePlainNodes(op.nodes);

      tx.nodes.insert(inserted, { at: nextPath });
      for (const [i, item] of inserted.entries()) {
        const id = getNodeId(item);

        if (id) touchedBlockIds.add(id);
        touchedPaths.push({
          path: [...nextPath.slice(0, -1), nextLast + i],
          ...(root !== undefined ? { root } : {}),
        });
      }
      break;
    }

    case 'insert_before': {
      if (!Array.isArray(op.nodes) || op.nodes.length === 0) {
        conflicts.push(
          Object.freeze({
            ...(targetId ? { blockId: targetId } : {}),
            code: 'invalid-patch' as const,
            message: 'insert_before requires a non-empty nodes array.',
            opIndex,
          })
        );

        return;
      }

      const targetLast = targetPath.at(-1) ?? 0;
      const inserted = clonePlainNodes(op.nodes);

      tx.nodes.insert(inserted, { at: targetPath });
      for (const [i, item] of inserted.entries()) {
        const id = getNodeId(item);

        if (id) touchedBlockIds.add(id);
        touchedPaths.push({
          path: [...targetPath.slice(0, -1), targetLast + i],
          ...(root !== undefined ? { root } : {}),
        });
      }
      break;
    }

    case 'replace_block': {
      if (!Array.isArray(op.nodes) || op.nodes.length === 0) {
        conflicts.push(
          Object.freeze({
            ...(targetId ? { blockId: targetId } : {}),
            code: 'invalid-patch' as const,
            message: 'replace_block requires a non-empty nodes array.',
            opIndex,
          })
        );

        return;
      }

      const targetLast = targetPath.at(-1) ?? 0;
      const inserted = clonePlainNodes(op.nodes);

      // Remove before insert so a replacement carrying the same target ID
      // never collides with the old node during insert-time ID dedup.
      tx.nodes.remove({ at: targetPath });
      tx.nodes.insert(inserted, { at: targetPath });
      if (targetId) touchedBlockIds.add(targetId);
      for (const [i, item] of inserted.entries()) {
        const id = getNodeId(item);

        if (id) touchedBlockIds.add(id);
        touchedPaths.push({
          path: [...targetPath.slice(0, -1), targetLast + i],
          ...(root !== undefined ? { root } : {}),
        });
      }
      break;
    }

    case 'set_props': {
      if (!ElementApi.isElement(targetNode)) {
        conflicts.push(
          Object.freeze({
            code: 'invalid-patch' as const,
            message: 'set_props requires an Element target.',
            opIndex,
          })
        );

        return;
      }

      tx.nodes.set(op.props as Record<string, unknown>, {
        at: targetPath,
      });
      if (targetId) touchedBlockIds.add(targetId);
      touchedPaths.push({
        path: targetPath,
        ...(root !== undefined ? { root } : {}),
      });
      break;
    }

    case 'replace_text': {
      if (op.oldText.length === 0) {
        conflicts.push(
          Object.freeze({
            ...(targetId ? { blockId: targetId } : {}),
            code: 'invalid-patch' as const,
            message: 'replace_text oldText must be non-empty.',
            opIndex,
          })
        );

        return;
      }

      const map = buildBlockTextMap(branch, targetNode, targetPath);
      let startBound = 0;
      let endBound = map.text.length;

      if (anchorRange) {
        const [aStart, aEnd] = RangeApi.edges(anchorRange);

        for (const seg of map.segments) {
          if (PathApi.equals(seg.path, aStart.path)) {
            startBound = seg.start + aStart.offset;
          }
          if (PathApi.equals(seg.path, aEnd.path)) {
            endBound = seg.start + aEnd.offset;
          }
        }
      }

      const occurrences = findAllOccurrences(
        map.text,
        op.oldText,
        startBound,
        endBound
      );

      if (occurrences.length === 0) {
        conflicts.push(
          Object.freeze({
            ...(targetId ? { blockId: targetId } : {}),
            code: 'text-not-found' as const,
            message: `Text "${op.oldText.slice(0, 40)}" not found in target block.`,
            opIndex,
          })
        );

        return;
      }

      if (occurrences.length > 1 && op.occurrence === undefined) {
        conflicts.push(
          Object.freeze({
            ...(targetId ? { blockId: targetId } : {}),
            code: 'text-ambiguous' as const,
            message: `Text matched ${occurrences.length} times; specify occurrence index.`,
            opIndex,
          })
        );

        return;
      }

      const chosenIndex = op.occurrence ?? 0;

      if (
        !Number.isInteger(chosenIndex) ||
        chosenIndex < 0 ||
        chosenIndex >= occurrences.length
      ) {
        conflicts.push(
          Object.freeze({
            ...(targetId ? { blockId: targetId } : {}),
            code: 'text-not-found' as const,
            message: `Occurrence ${String(chosenIndex)} out of range (found ${occurrences.length}).`,
            opIndex,
          })
        );

        return;
      }

      const matchStart = occurrences[chosenIndex];

      if (matchStart === undefined) return;
      const matchEnd = matchStart + op.oldText.length;

      for (const voidOff of map.voidOffsets) {
        if (voidOff >= matchStart && voidOff < matchEnd) {
          conflicts.push(
            Object.freeze({
              ...(targetId ? { blockId: targetId } : {}),
              code: 'invalid-patch' as const,
              message: 'replace_text cannot span across a void element.',
              opIndex,
            })
          );

          return;
        }
      }

      const startPoint = resolveOffsetToPoint(map, matchStart, 'start', root);
      const endPoint = resolveOffsetToPoint(map, matchEnd, 'end', root);

      if (!startPoint || !endPoint) {
        conflicts.push(
          Object.freeze({
            ...(targetId ? { blockId: targetId } : {}),
            code: 'text-not-found' as const,
            message: 'Could not map replace_text match offsets to text points.',
            opIndex,
          })
        );

        return;
      }

      tx.text.delete({ at: { anchor: startPoint, focus: endPoint } });
      if (op.newText.length > 0) {
        tx.text.insert(op.newText, { at: startPoint });
      }
      if (targetId) touchedBlockIds.add(targetId);
      touchedPaths.push({
        path: targetPath,
        ...(root !== undefined ? { root } : {}),
      });
      break;
    }
  }
};
