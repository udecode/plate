import { refusesReadOnlyWrite } from '../editor/element-read-only';
import { isStructuralEdge } from '../editor/point';
import type {
  AnyEditor,
  EditorCoreStateView,
  EditorTransactionSpecBuilder,
  NamedRootKey,
  NodeKey,
  NodeTarget,
} from '../interfaces/editor';
import type { Element } from '../interfaces/element';
import {
  type Descendant,
  type Node,
  NodeApi,
  type NodeEntry,
} from '../interfaces/node';
import { type Path, PathApi } from '../interfaces/path';
import type { Point } from '../interfaces/point';
import { type Range, RangeApi } from '../interfaces/range';
import { type EditorSelection, SelectionApi } from '../interfaces/selection';
import type { Text } from '../interfaces/text';
import { getDefined } from '../internal/get-defined';
import { readSharedGridCell } from '../transforms-text/delete-text-grid';
import { struckGridPartAt, struckOneTextAt } from './content-landing';
import { withoutUnheldDefaults } from './default-storage';
import {
  getCompiledEditorSchemaFromApi,
  getInternalEditorSchemaFromApi,
} from './editor-schema';
import { hasReadOnlyAncestorOrOwner } from './non-writable';
import { toPublicRoot } from './public-root';
import {
  getActiveEditorTransaction,
  getChildList,
  getEditorStateView,
  withEditorRootChildren,
} from './public-state';
import { toCompiledNodeContext } from './schema-compiler';
import { defineUpdateAnnotation } from './transaction-values';
import { areEditorJsonValuesEqual } from './value-codec';
import { canReplaceChildrenWithText, holdsWritableText } from './writable-text';

type LandingStateView = Pick<
  EditorCoreStateView,
  'key' | 'marks' | 'nodes' | 'points' | 'ranges' | 'schema' | 'selection'
>;
type LandingTx = {
  key: EditorTransactionSpecBuilder['key'];
  marks: Pick<EditorTransactionSpecBuilder['marks'], 'set'>;
  nodes: Pick<
    EditorTransactionSpecBuilder['nodes'],
    'get' | 'replaceChildren' | 'set' | 'unset' | 'unwrap'
  >;
  points: Pick<EditorTransactionSpecBuilder['points'], 'end' | 'start'>;
  selection: Pick<EditorTransactionSpecBuilder['selection'], 'set'>;
  text: Pick<EditorTransactionSpecBuilder['text'], 'delete'>;
};

export const getActiveLandingContext = (
  editor: AnyEditor
): Readonly<{ state: LandingStateView; tx: LandingTx }> | null => {
  const tx = getActiveEditorTransaction(editor);

  if (!tx) return null;

  return {
    state: getEditorStateView(editor),
    tx,
  };
};

export const LINE_BREAK_PATTERN = /\r|\n/;

export const tripleClickedBlock = defineUpdateAnnotation<NodeKey>({
  key: 'selection.triple-clicked-block',
});

export type WholeBlockLanding = {
  readonly blocks: ReadonlyArray<NodeEntry<Element>>;
  readonly root: NamedRootKey | undefined;
} & (
  | Readonly<{
      canEmptyAtomically: boolean;
      keeps: 'first';
      spansLines: boolean;
      text: Range;
    }>
  | Readonly<{ keeps: 'next' }>
  | Readonly<{ keeps: 'previous' }>
  | Readonly<{
      block: Descendant;
      keeps: 'default';
      reusesFirst: boolean;
      whole: boolean;
    }>
);

const withPointRoot = (
  point: Point | undefined,
  root: Point['root']
): Point | undefined =>
  point && root !== undefined ? { ...point, root } : point;

const resolveLandingRange = (
  state: LandingStateView,
  at: NodeTarget | undefined
) => {
  if (at === undefined) {
    return state.selection() ?? undefined;
  }

  return RangeApi.isRange(at) ? at : state.ranges.get(at);
};

export const readLandingRange = (
  state: LandingStateView,
  target: NodeTarget | EditorSelection | null | undefined
): Range | null => {
  if (
    !target ||
    SelectionApi.isNode(target) ||
    SelectionApi.isGrid(target) ||
    SelectionApi.isRecord(target)
  ) {
    return null;
  }
  if (SelectionApi.isMultiRange(target)) {
    return target.ranges.length === 1 ? target.ranges[0] : null;
  }

  return resolveLandingRange(state, target) ?? null;
};

const getGridRole = (state: LandingStateView, node: Element) => {
  const structure = getCompiledEditorSchemaFromApi(
    state.schema
  )?.elements.byType.get(node.type)?.structure;

  return structure?.kind === 'grid' ? structure.role : undefined;
};

const isGrid = (state: LandingStateView, node: Element) =>
  getGridRole(state, node) !== undefined;

const containsGrid = (state: LandingStateView, node: Element): boolean => {
  if (isGrid(state, node)) return true;

  for (const [child] of NodeApi.elements(node)) {
    if (isGrid(state, child)) return true;
  }

  return false;
};

export const takesText = (state: LandingStateView, node: Node | undefined) =>
  NodeApi.isElement(node) &&
  !isGrid(state, node) &&
  holdsWritableText(getInternalEditorSchemaFromApi(state.schema), node);

export const getFullySelectedSiblingBlocks = (
  state: LandingStateView,
  range: Range
): ReadonlyArray<NodeEntry<Element>> | null => {
  if (RangeApi.isCollapsed(range)) return null;

  const [start, end] = RangeApi.edges(range);
  const startBlock = state.nodes.block({ at: start, mode: 'highest' });
  const endBlock = state.nodes.block({ at: end, mode: 'highest' });

  if (!startBlock || !endBlock) return null;

  const [startNode, startPath] = startBlock;
  const [endNode, endPath] = endBlock;

  if (PathApi.equals(startPath, endPath) && state.schema.isObject(startNode)) {
    return null;
  }

  if (!isStructuralEdge(startNode, startPath, start, 'start')) return null;

  if (PathApi.equals(startPath, endPath)) {
    return isStructuralEdge(startNode, startPath, end, 'end')
      ? [startBlock]
      : null;
  }

  if (isStructuralEdge(startNode, startPath, end, 'end')) return [startBlock];

  const endsAtBlockStart = isStructuralEdge(endNode, endPath, end, 'start');
  const endsAtBlockEnd = isStructuralEdge(endNode, endPath, end, 'end');

  if (
    (!endsAtBlockStart && !endsAtBlockEnd) ||
    !PathApi.isSibling(startPath, endPath) ||
    !PathApi.isBefore(startPath, endPath)
  ) {
    return null;
  }

  const parentPath = PathApi.parent(startPath);
  const firstIndex = getDefined(startPath.at(-1));
  const lastIndex = getDefined(endPath.at(-1)) - (endsAtBlockEnd ? 0 : 1);
  const publicRoot = start.root ?? end.root;
  const inRoot = publicRoot ? { root: publicRoot } : {};
  const blocks: Array<NodeEntry<Element>> = [startBlock];

  for (let index = firstIndex + 1; index <= lastIndex; index += 1) {
    if (endsAtBlockEnd && index === lastIndex) {
      blocks.push(endBlock);
      break;
    }

    const childPath = parentPath.concat(index);
    const child = state.nodes.get({
      offset: 0,
      path: childPath,
      ...inRoot,
    })?.[0];

    if (!NodeApi.isElement(child) || !state.schema.isBlock(child)) {
      return null;
    }
    blocks.push([child, childPath]);
  }

  return blocks;
};

export const canApplyCommandWholeBlockLanding = (
  editor: AnyEditor,
  range: Range,
  blocks: ReadonlyArray<NodeEntry<Element>>,
  root: string
): boolean => {
  if (blocks.length === 0) return false;
  if (refusesReadOnlyWrite(editor, range)) return false;

  const [, firstPath] = getDefined(blocks[0]);
  const parentPath = PathApi.parent(firstPath);

  if (hasReadOnlyAncestorOrOwner(editor, parentPath, root)) {
    return false;
  }

  return true;
};

export const canApplyRawWholeBlockLanding = (
  editor: AnyEditor,
  state: LandingStateView,
  range: Range,
  blocks: ReadonlyArray<NodeEntry<Element>>,
  root: string
): boolean => {
  if (!canApplyCommandWholeBlockLanding(editor, range, blocks, root)) {
    return false;
  }
  if (readSharedGridCell(editor, range)) return false;

  const [, firstPath] = getDefined(blocks[0]);
  const [, lastPath] = getDefined(blocks.at(-1));
  const parentPath = PathApi.parent(firstPath);

  if (parentPath.length > 0) {
    const publicRoot = toPublicRoot(root);
    const parentNode = state.nodes.get(
      publicRoot
        ? { offset: 0, path: parentPath, root: publicRoot }
        : parentPath
    )?.[0];

    if (NodeApi.isElement(parentNode)) {
      const parentRole = getGridRole(state, parentNode);

      if (parentRole === 'grid' || parentRole === 'row') {
        return false;
      }
    }
  }

  for (const [block] of blocks) {
    if (containsGrid(state, block)) {
      return false;
    }
  }

  const document = withEditorRootChildren(editor, root, () =>
    getChildList(editor)
  );

  if (
    [firstPath, lastPath, range.anchor.path, range.focus.path].some(
      (path) =>
        struckOneTextAt(editor, path, document) ||
        struckGridPartAt(editor, path, document)
    )
  ) {
    return false;
  }

  return true;
};

const getTextMarks = (node: Text) => {
  const { text: _text, ...marks } = node;

  return Object.keys(marks).length > 0 ? marks : null;
};

export const getConsistentBlockTextMarks = (
  state: LandingStateView,
  targets: ReadonlyArray<import('../interfaces/location').Location | NodeKey>
) => {
  let expected: Record<string, unknown> | null | undefined;

  for (const target of targets) {
    const block = state.nodes.get(target)?.[0];

    if (!block) return null;

    for (const [text] of NodeApi.texts(block)) {
      if (text.text.length === 0) continue;

      const marks = getTextMarks(text);

      if (expected === undefined) {
        expected = marks;
        continue;
      }

      const keys = new Set([
        ...Object.keys(expected ?? {}),
        ...Object.keys(marks ?? {}),
      ]);

      if (
        [...keys].some(
          (key) => !areEditorJsonValuesEqual(expected?.[key], marks?.[key])
        )
      ) {
        return null;
      }
    }
  }

  return expected ?? null;
};

export const blockReplacing = (
  state: LandingStateView,
  at: Path,
  root: string,
  text: string,
  marks: Record<string, unknown> | null
): Descendant | null => {
  const publicRoot = toPublicRoot(root);
  const defaultChild = getInternalEditorSchemaFromApi(
    state.schema
  ).tryCreateDefaultChild({
    at,
    root: publicRoot,
  });
  // New text drops the properties the schema drops on copy, such as review
  // marks of the text it replaces.
  const copied = marks
    ? state.schema.copy({ ...marks, text }, { at, root: publicRoot })
    : { text };

  const landed = (parents: readonly Element[]) =>
    withoutUnheldDefaults(
      getCompiledEditorSchemaFromApi(state.schema),
      copied,
      () =>
        toCompiledNodeContext(
          copied,
          [
            ...parents,
            ...Array.from(
              state.nodes.levels({
                at: getDefined(
                  state.key({
                    offset: 0,
                    path: at,
                    ...(publicRoot ? { root: publicRoot } : {}),
                  })
                ),
                reverse: true,
                voids: true,
              }),
              ([node]) => node
            )
              .filter((node) => NodeApi.isElement(node))
              .slice(1),
          ],
          root
        )
    );

  if (!defaultChild) return null;
  if (NodeApi.isText(defaultChild)) return landed([]);

  const wrapping = state.schema.findWrapping(defaultChild, copied);

  if (!wrapping) return null;

  const wrappers = wrapping.map((type) => state.schema.create(type));

  return {
    ...defaultChild,
    children: [
      wrappers.reduceRight<Descendant>(
        (nested, wrapper) => ({ ...wrapper, children: [nested] }),
        landed([...wrappers].reverse().concat(defaultChild))
      ),
    ],
  };
};

export const typesInPlace = (
  state: LandingStateView,
  blocks: ReadonlyArray<NodeEntry<Element>>,
  text: string
) =>
  blocks.length === 1 &&
  getInternalEditorSchemaFromApi(state.schema).canContain(
    getDefined(blocks[0])[0],
    { text }
  );

export const readWholeBlockLanding = (
  state: LandingStateView,
  at: NodeTarget,
  {
    root,
    skipWholeDefault = false,
    tripleClicked,
  }: {
    root: string;
    skipWholeDefault?: boolean;
    tripleClicked: NodeKey | null;
  }
): WholeBlockLanding | null => {
  const range = resolveLandingRange(state, at);
  const blocks = range && getFullySelectedSiblingBlocks(state, range);

  if (!range || !blocks) return null;

  const publicRoot = toPublicRoot(root);
  const inRoot = publicRoot ? { root: publicRoot } : {};
  const keyAt = (path: Path) =>
    getDefined(state.key({ offset: 0, path, ...inRoot }));
  const [first, firstPath] = getDefined(blocks[0]);
  const next = state.nodes.get({
    offset: 0,
    path: PathApi.next(getDefined(blocks.at(-1))[1]),
    ...inRoot,
  })?.[0];
  const clicked = tripleClicked && state.nodes.get(tripleClicked)?.[1];
  const landing = { blocks, root: publicRoot };

  if (
    clicked &&
    blocks.length === 1 &&
    PathApi.isCommon(firstPath, clicked) &&
    takesText(state, first) &&
    takesText(state, next) &&
    getInternalEditorSchemaFromApi(state.schema).canPlaceAtPath(firstPath, [], {
      removing: [getDefined(firstPath.at(-1))],
      root,
    })
  ) {
    return { ...landing, keeps: 'next' };
  }

  const keepsFirst = PathApi.hasPrevious(firstPath) || next !== undefined;

  if (RangeApi.isRange(at)) {
    const endsInFirst = PathApi.isAncestor(firstPath, RangeApi.end(range).path);

    if (keepsFirst && (endsInFirst || takesText(state, first))) {
      const text = endsInFirst
        ? range
        : {
            anchor: getDefined(
              withPointRoot(RangeApi.start(range), publicRoot)
            ),
            focus: getDefined(
              withPointRoot(state.points.end(keyAt(firstPath)), publicRoot)
            ),
          };
      const [startLine, endLine] = RangeApi.edges(text).map((point) =>
        state.nodes.block({ at: point, mode: 'lowest' })
      );
      const spansLines =
        !!startLine && !!endLine && !PathApi.equals(startLine[1], endLine[1]);
      const canEmptyAtomically =
        blocks.length > 1 &&
        !spansLines &&
        first.children.every(NodeApi.isText) &&
        canReplaceChildrenWithText(
          getInternalEditorSchemaFromApi(state.schema),
          first
        ) &&
        isStructuralEdge(first, firstPath, RangeApi.start(text), 'start') &&
        isStructuralEdge(first, firstPath, RangeApi.end(text), 'end');

      return {
        ...landing,
        canEmptyAtomically,
        keeps: 'first',
        spansLines,
        text,
      };
    }
  } else if (PathApi.hasPrevious(firstPath)) {
    return { ...landing, keeps: 'previous' };
  } else if (next) {
    return { ...landing, keeps: 'next' };
  }

  if (skipWholeDefault && !keepsFirst) return null;

  const block = blockReplacing(
    state,
    firstPath,
    root,
    '',
    state.marks() ??
      getConsistentBlockTextMarks(
        state,
        blocks.map(([, path]) => keyAt(path))
      )
  );

  if (!block) return null;

  return {
    ...landing,
    block,
    keeps: 'default',
    reusesFirst:
      !keepsFirst &&
      NodeApi.isElement(block) &&
      block.children.every(NodeApi.isText) &&
      takesText(state, first),
    whole: !keepsFirst,
  };
};

export const readRangeLanding = (
  state: LandingStateView,
  range: Range,
  root: string
) => {
  if (RangeApi.isCollapsed(range)) return null;

  const landing = readWholeBlockLanding(state, range, {
    root,
    tripleClicked: null,
  });
  const lands =
    landing?.keeps === 'first'
      ? !landing.spansLines
      : landing?.keeps === 'default' && !landing.whole;

  return landing && lands ? { landing, root } : null;
};

export const writeWholeBlockLanding = (
  tx: LandingTx,
  landing: WholeBlockLanding,
  {
    at,
    direction,
    preservesSelection = false,
    selectsText = false,
  }: {
    at: Range;
    direction: 'backward' | 'forward';
    preservesSelection?: boolean;
    selectsText?: boolean;
  }
) => {
  const { blocks, root } = landing;
  const [, firstPath] = getDefined(blocks[0]);
  const [, lastPath] = getDefined(blocks.at(-1));
  const parentPath = PathApi.parent(firstPath);
  const index = getDefined(firstPath.at(-1));
  const inRoot = root ? { root } : {};
  const keyAt = (path: Path) =>
    getDefined(tx.key({ offset: 0, path, ...inRoot }));
  const replace = (
    path: Path,
    from: number,
    count: number,
    children: readonly Descendant[] = []
  ) => {
    if (count > 0 || children.length > 0) {
      tx.nodes.replaceChildren(children, {
        at: path,
        count,
        index: from,
        ...inRoot,
      });
    }
  };
  const collapse = (point: Point | undefined) => {
    if (preservesSelection) return;
    const caret = withPointRoot(point, root);

    if (caret) tx.selection.set({ anchor: caret, focus: caret });
  };

  if (landing.keeps === 'next' || landing.keeps === 'previous') {
    const kept = keyAt(
      landing.keeps === 'next'
        ? PathApi.next(lastPath)
        : PathApi.previous(firstPath)
    );

    replace(parentPath, index, blocks.length);
    collapse(
      landing.keeps === 'next' ? tx.points.start(kept) : tx.points.end(kept)
    );
    return;
  }
  if (landing.keeps === 'first') {
    if (
      landing.canEmptyAtomically &&
      !selectsText &&
      !RangeApi.isCollapsed(landing.text)
    ) {
      const [first] = getDefined(blocks[0]);
      let consistentMarks: Record<string, unknown> | null | undefined;

      for (const child of first.children) {
        if (!NodeApi.isText(child) || child.text.length === 0) continue;
        const marks = getTextMarks(child);

        if (consistentMarks === undefined) {
          consistentMarks = marks;
          continue;
        }
        if (!areEditorJsonValuesEqual(consistentMarks, marks)) {
          consistentMarks = null;
          break;
        }
      }

      replace(parentPath, index, blocks.length, [
        { ...first, children: [{ text: '' }] },
      ]);
      collapse({ offset: 0, path: [...firstPath, 0] });
      if (!preservesSelection && consistentMarks) {
        tx.marks.set(consistentMarks);
      }
      return;
    }

    replace(parentPath, index + 1, blocks.length - 1);
    if (RangeApi.isCollapsed(landing.text)) {
      collapse(landing.text.anchor);
    } else if (selectsText) {
      if (!preservesSelection) tx.selection.set(landing.text);
    } else {
      if (!preservesSelection) tx.selection.set(landing.text);
      tx.text.delete({
        at: landing.text,
        reverse: direction === 'backward',
      });
    }
    return;
  }
  if (!landing.reusesFirst) {
    replace(parentPath, index, blocks.length, [landing.block]);
    collapse(tx.points.start(keyAt(firstPath)));

    if (!preservesSelection) {
      const blockText = NodeApi.texts(landing.block).next().value;
      const marks = blockText ? NodeApi.extractProps(blockText[0]) : {};

      if (Object.keys(marks).length > 0) tx.marks.set(marks);
    }
    return;
  }

  if (!preservesSelection) tx.selection.set(at);
  tx.text.delete({ at, reverse: direction === 'backward' });

  let kept = tx.nodes.get(keyAt(firstPath))?.[0];

  while (
    NodeApi.isElement(kept) &&
    kept.children.length === 1 &&
    NodeApi.isElement(kept.children[0])
  ) {
    tx.nodes.unwrap({ at: keyAt(firstPath) });
    kept = tx.nodes.get(keyAt(firstPath))?.[0];
  }
  if (!NodeApi.isElement(kept) || !NodeApi.isElement(landing.block)) return;

  const { children: _children, id: _id, ...props } = landing.block;
  const stale = Object.keys(kept).filter(
    (key) => key !== 'children' && key !== 'id' && !(key in props)
  );

  tx.nodes.set(props, { at: keyAt(firstPath) });
  if (stale.length > 0) tx.nodes.unset(stale, { at: keyAt(firstPath) });
};

export const getFullBlockTextReplacement = (
  state: LandingStateView,
  range: Range,
  text: string,
  typing: boolean,
  root: string,
  force = false,
  explicitMarks?: Record<string, unknown>
) => {
  if (LINE_BREAK_PATTERN.test(text)) return null;

  const blocks = getFullySelectedSiblingBlocks(state, range);

  if (!blocks) return null;

  const [, firstPath] = getDefined(blocks[0]);

  if (!force && typesInPlace(state, blocks, text)) return null;

  const publicRoot = toPublicRoot(root);
  const inRoot = publicRoot ? { root: publicRoot } : {};
  const replacement = blockReplacing(
    state,
    firstPath,
    root,
    text,
    explicitMarks ??
      (typing ? state.marks() : null) ??
      getConsistentBlockTextMarks(
        state,
        blocks.map(([, path]) =>
          getDefined(state.key({ offset: 0, path, ...inRoot }))
        )
      )
  );

  if (!replacement) return null;

  const firstText = NodeApi.texts(replacement).next().value;

  if (!firstText) return null;

  const parentPath = PathApi.parent(firstPath);
  const index = getDefined(firstPath.at(-1));
  const point: Point = {
    offset: text.length,
    path: [...parentPath, index, ...firstText[1]],
    ...inRoot,
  };

  return {
    blocks,
    count: blocks.length,
    index,
    parentPath,
    replacement,
    root: publicRoot,
    selection: { anchor: point, focus: point, kind: 'text' as const },
  };
};

export const writeFullBlockTextReplacement = (
  tx: LandingTx,
  replacement: NonNullable<ReturnType<typeof getFullBlockTextReplacement>>,
  {
    preserveNullSelection = false,
    preservesSelection = false,
  }: { preserveNullSelection?: boolean; preservesSelection?: boolean } = {}
) => {
  tx.nodes.replaceChildren([replacement.replacement], {
    at: replacement.parentPath,
    count: replacement.count,
    index: replacement.index,
    ...(replacement.root ? { root: replacement.root } : {}),
    ...(preservesSelection
      ? preserveNullSelection
        ? { newSelection: null }
        : {}
      : { newSelection: replacement.selection }),
  });
};
