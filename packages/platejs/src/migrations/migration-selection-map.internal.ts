import {
  type Descendant,
  type DocumentValue,
  MAIN_ROOT_KEY,
  type Path,
  type Point,
  sameValue,
  type Selection,
  isElementNode,
  isNodeSelection,
  isRange,
  isTextNode,
  nodeAt,
  nodeText,
  pathEquals,
  pointEquals,
  rangeIsBackward,
  selectionRoot,
} from '../core';
import {
  isTextSelection,
  readDocumentRootChildren,
} from './migration-envelope.internal';
import {
  collectAncestorTypes,
  type CompiledMigrationSchema,
  validatePropertyValueStrict,
} from './migration-schema-types.internal';

export const assertDetachedSelectionSupported = (
  schema: CompiledMigrationSchema,
  selection: Selection | null,
  document: DocumentValue,
  defaultRoot: string = MAIN_ROOT_KEY
): void => {
  if (!selection) return;
  const root = selectionRoot(selection) ?? defaultRoot;
  const children = readDocumentRootChildren(document, root);

  if (!children) {
    throw new Error(`Selection references missing root "${root}".`);
  }
  if (isRange(selection)) {
    for (const point of [selection.anchor, selection.focus]) {
      const node = nodeAt({ children, type: '' }, point.path);

      if (!node || !isTextNode(node)) {
        throw new Error(
          `Selection point [${point.path.join(',')}] does not target a text node.`
        );
      }
      if (
        !Number.isInteger(point.offset) ||
        point.offset < 0 ||
        point.offset > node.text.length
      ) {
        throw new Error(
          `Selection offset ${point.offset} is out of bounds for text length ${node.text.length}.`
        );
      }
    }
    const textSel = isTextSelection(selection) ? selection : null;

    if (textSel && textSel.marks !== undefined) {
      const [parentType, ...restAncestors] = collectAncestorTypes(
        children,
        textSel.focus.path
      );

      for (const [k, v] of Object.entries(textSel.marks)) {
        const prop = schema.property({
          ancestors: restAncestors,
          key: k,
          placement: 'text',
          root: root === MAIN_ROOT_KEY ? null : root,
          type: parentType,
        });

        if (prop) {
          validatePropertyValueStrict(prop, v, k, 'text');
        } else if (schema.unknownPolicy === 'reject') {
          throw new Error(
            `Unknown text property "${k}" in closed editor schema.`
          );
        }
      }
    }
  } else if (isNodeSelection(selection)) {
    for (const path of selection.paths) {
      const node = nodeAt({ children, type: '' }, path);

      if (!node || !isElementNode(node)) {
        throw new Error(
          `Node selection path [${path.join(',')}] does not target an element.`
        );
      }
    }
  }
};

export interface StructuralDocumentChange {
  readonly empty: boolean;
}

export const computeDocumentChange = (
  before: DocumentValue,
  after: DocumentValue
): StructuralDocumentChange => ({
  empty: sameValue(
    {
      children: before.children,
      ...(before.roots && Object.keys(before.roots).length > 0
        ? { roots: before.roots }
        : {}),
    },
    {
      children: after.children,
      ...(after.roots && Object.keys(after.roots).length > 0
        ? { roots: after.roots }
        : {}),
    }
  ),
});

interface TextRunEntry {
  readonly end: number;
  readonly path: Path;
  readonly start: number;
  readonly text: string;
}

const collectTextRuns = (
  schema: CompiledMigrationSchema,
  nodes: readonly Descendant[],
  parentPath: Path = [],
  out: TextRunEntry[] = [],
  cursor = { pos: 0 }
): TextRunEntry[] => {
  let sawBlock = false;

  nodes.forEach((node, idx) => {
    const path = [...parentPath, idx];

    if (isTextNode(node)) {
      const start = cursor.pos;

      cursor.pos += node.text.length;
      out.push({ end: cursor.pos, path, start, text: node.text });
    } else if (isElementNode(node)) {
      if (!schema.isInline(node)) {
        if (sawBlock) cursor.pos += 1;
        sawBlock = true;
      }
      collectTextRuns(schema, node.children, path, out, cursor);
    }
  });

  return out;
};

const blockTextRuns = (
  schema: CompiledMigrationSchema,
  block: Descendant,
  topIndex: number
): TextRunEntry[] =>
  isElementNode(block)
    ? collectTextRuns(schema, block.children, [topIndex])
    : [
        {
          end: block.text.length,
          path: [topIndex],
          start: 0,
          text: block.text,
        },
      ];

const tryDirectTextPoint = (
  children: readonly Descendant[],
  candidatePath: Path,
  pt: Point
): Point | null => {
  const directNode = nodeAt({ children, type: '' }, candidatePath);

  if (!directNode || !isTextNode(directNode)) return null;

  return {
    ...(pt.root !== undefined ? { root: pt.root } : {}),
    offset: Math.min(pt.offset, directNode.text.length),
    path: candidatePath,
  };
};

const runsToStreamText = (runs: readonly TextRunEntry[]): string => {
  let text = '';

  for (const run of runs) {
    if (run.start > text.length) {
      text += '\n'.repeat(run.start - text.length);
    }
    text += run.text;
  }

  return text;
};

/**
 * Maps a detached text/node selection from `before` to `after` across structural
 * top-level insertions/deletions/replacements and text edits.
 */
export const mapDetachedSelectionThroughChange = (
  schema: CompiledMigrationSchema,
  selection: Exclude<Selection, null>,
  change: StructuralDocumentChange,
  before: DocumentValue,
  after: DocumentValue,
  defaultRoot: string = MAIN_ROOT_KEY,
  options?: Readonly<{
    association?: 'backward' | 'inward';
    preferPositionMapping?: boolean;
  }>
): Selection | null => {
  if (change.empty) return selection;
  const root = selectionRoot(selection) ?? defaultRoot;
  const beforeChildren = readDocumentRootChildren(before, root) ?? [];
  const afterChildren = readDocumentRootChildren(after, root) ?? [];

  const bLen = beforeChildren.length;
  const aLen = afterChildren.length;
  let prefix = 0;

  while (
    prefix < bLen &&
    prefix < aLen &&
    sameValue(beforeChildren[prefix], afterChildren[prefix])
  ) {
    prefix += 1;
  }
  let suffix = 0;

  while (
    suffix < bLen - prefix &&
    suffix < aLen - prefix &&
    sameValue(
      beforeChildren[bLen - 1 - suffix],
      afterChildren[aLen - 1 - suffix]
    )
  ) {
    suffix += 1;
  }

  const mapTopBlockIndex = (oldIdx: number): number | null => {
    if (oldIdx < prefix) return oldIdx;
    if (oldIdx >= bLen - suffix) return oldIdx + (aLen - bLen);
    const oldNode = beforeChildren[oldIdx];
    const oldId =
      isElementNode(oldNode) && typeof oldNode.id === 'string'
        ? oldNode.id
        : undefined;

    if (oldId) {
      for (let j = prefix; j < aLen - suffix; j += 1) {
        const cand = afterChildren[j];

        if (isElementNode(cand) && cand.id === oldId) return j;
      }
    }
    const oldText = nodeText(oldNode);
    const matches: number[] = [];

    for (let j = prefix; j < aLen - suffix; j += 1) {
      if (nodeText(afterChildren[j]) === oldText) matches.push(j);
    }
    if (matches.length === 1) return matches[0];

    return oldIdx < aLen ? oldIdx : aLen > 0 ? aLen - 1 : null;
  };

  if (isRange(selection)) {
    const association = options?.association ?? 'backward';
    const isCollapsed = pointEquals(selection.anchor, selection.focus);
    const backward = !isCollapsed && rangeIsBackward(selection);
    const mapPoint = (
      pt: Point,
      role: 'end' | 'point' | 'start'
    ): Point | null => {
      if (pt.path.length === 0) return null;
      const newTop = mapTopBlockIndex(pt.path[0]);

      if (newTop === null) return null;
      const oldBlock = beforeChildren[pt.path[0]];
      const newBlock = afterChildren[newTop];
      const candidatePath = [newTop, ...pt.path.slice(1)];

      if (oldBlock && newBlock && sameValue(oldBlock, newBlock)) {
        const direct = tryDirectTextPoint(afterChildren, candidatePath, pt);

        if (direct) return direct;
      }

      if (!oldBlock || !newBlock) return null;
      const oldRuns = blockTextRuns(schema, oldBlock, pt.path[0]);
      const oldRun = oldRuns.find((r) => pathEquals(r.path, pt.path));
      const newRuns = blockTextRuns(schema, newBlock, newTop);

      if (newRuns.length === 0) return null;
      if (!oldRun) {
        const direct = tryDirectTextPoint(afterChildren, candidatePath, pt);

        if (direct) return direct;
      }

      const oldText = runsToStreamText(oldRuns);
      const newText = runsToStreamText(newRuns);
      const rawOffset = oldRun ? oldRun.start + pt.offset : pt.offset;
      let targetOffset = rawOffset;

      if (oldText !== newText) {
        let commonPrefix = 0;
        const maxPrefix = Math.min(oldText.length, newText.length);

        while (
          commonPrefix < maxPrefix &&
          oldText.charCodeAt(commonPrefix) === newText.charCodeAt(commonPrefix)
        ) {
          commonPrefix += 1;
        }
        let commonSuffix = 0;
        const maxSuffix = Math.min(
          oldText.length - commonPrefix,
          newText.length - commonPrefix
        );

        while (
          commonSuffix < maxSuffix &&
          oldText.charCodeAt(oldText.length - 1 - commonSuffix) ===
            newText.charCodeAt(newText.length - 1 - commonSuffix)
        ) {
          commonSuffix += 1;
        }

        const oldSuffixStart = oldText.length - commonSuffix;
        const newSuffixStart = newText.length - commonSuffix;

        if (rawOffset <= commonPrefix) {
          targetOffset = rawOffset;
        } else if (rawOffset >= oldSuffixStart) {
          targetOffset = newSuffixStart + (rawOffset - oldSuffixStart);
        } else {
          targetOffset =
            role === 'start' && association === 'inward'
              ? commonPrefix
              : Math.min(rawOffset, newSuffixStart);
        }
      }

      const preferNextRun =
        role === 'start' ||
        (role === 'point' &&
          association === 'inward' &&
          oldRun !== undefined &&
          pt.offset === 0 &&
          oldRun.text.length > 0);

      for (const run of newRuns) {
        if (preferNextRun ? targetOffset < run.end : targetOffset <= run.end) {
          return {
            ...(pt.root !== undefined ? { root: pt.root } : {}),
            offset: Math.max(0, targetOffset - run.start),
            path: run.path,
          };
        }
      }
      const last = newRuns.at(-1);

      return last
        ? {
            ...(pt.root !== undefined ? { root: pt.root } : {}),
            offset: last.text.length,
            path: last.path,
          }
        : null;
    };

    const anchorRole: 'end' | 'point' | 'start' = isCollapsed
      ? 'point'
      : backward
        ? 'end'
        : 'start';
    const focusRole: 'end' | 'point' | 'start' = isCollapsed
      ? 'point'
      : backward
        ? 'start'
        : 'end';
    const anchor = mapPoint(selection.anchor, anchorRole);
    const focus = mapPoint(selection.focus, focusRole);

    if (!anchor || !focus) return null;
    if (
      pointEquals(anchor, selection.anchor) &&
      pointEquals(focus, selection.focus)
    ) {
      return selection;
    }

    return { ...selection, anchor, focus };
  }

  if (isNodeSelection(selection)) {
    const mappedPaths = selection.paths
      .map((p) => {
        if (p.length === 0) return null;
        const nextTop = mapTopBlockIndex(p[0]);

        return nextTop === null ? null : [nextTop, ...p.slice(1)];
      })
      .filter((p): p is number[] => p !== null);

    if (mappedPaths.length === 0) return null;

    const includeEndpoints =
      selection.anchorPath !== undefined || selection.focusPath !== undefined;

    return {
      ...selection,
      ...(includeEndpoints
        ? {
            anchorPath: mappedPaths[0],
            focusPath: mappedPaths.at(-1) ?? mappedPaths[0],
          }
        : {}),
      paths: mappedPaths,
    };
  }

  return selection;
};
