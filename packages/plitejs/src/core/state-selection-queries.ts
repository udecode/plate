import { nodes as getNodes } from '../editor/nodes';
import type {
  AnyEditor as Editor,
  EditorCoreStateView,
  EditorDocumentValue,
  EditorMarks,
  EditorNodesOptions,
  EditorNodesReadOptions,
  EditorSelectionBlockOptions,
  EditorStateNodesApi,
  EditorStateSelectionApi,
  NodeTarget,
  Selection,
  TextTarget,
  Value,
} from '../interfaces/editor';
import {
  type DescendantIn,
  NodeApi,
  type NodeEntry,
  type Node as PliteNode,
} from '../interfaces/node';
import { type Path, PathApi } from '../interfaces/path';
import { type Point, PointApi } from '../interfaces/point';
import { type Range, RangeApi } from '../interfaces/range';
import {
  type EditorSelection,
  type GridCellSelection,
  type ResolvedGridSelection,
  SelectionApi,
} from '../interfaces/selection';
import { TextApi } from '../interfaces/text';
import { withImplicitRangeRoot } from '../internal/root-location';
import { getEditorDocumentValue } from './document-revisions';
import { withDocumentViewRead } from './document-view-read';
import {
  getCurrentMarks,
  getCurrentSelection,
  getCurrentSelectionRoot,
  getPublicSelection,
  getTypedMarks,
  withEditorRootChildren,
} from './draft-selection';
import {
  getCompiledEditorSchemaFromApi,
  getEditorRuntime,
  getEditorSchema,
} from './editor-runtime';
import {
  resolveGridSelectionInValue,
  resolveGridSelectionInWindow,
} from './grid-selection';
import { getCurrentChildrenRoot } from './owner-store';
import { MAIN_ROOT_KEY, usesImplicitSelectionLocation } from './public-root';
import {
  expandsAtEnd,
  expandsAtStart,
  textPropertyExpandOf,
} from './schema-compiler';
import {
  getSelectionRanges,
  isValidEditorSelection,
} from './selection-protocol';
import {
  hasReadableNodeCollection,
  readAtOptionsTarget,
  readPointEdge,
  resolveNodeTargetOrSpanOptions,
  withOptionsRootRead,
} from './state-target-routing';
import {
  type ViewScope,
  withRootRead,
  withViewRange,
  withViewSelection,
} from './view-scope';

export type StateReadApiContext<V extends Value = Value> = Readonly<{
  editor: Editor<V>;
  owner: Editor<V>;
  readScope: boolean;
  scope: ViewScope | undefined;
  wrapGen: <TFn extends (...args: any[]) => Generator<any, void, undefined>>(
    fn: TFn
  ) => TFn;
  wrapRead: <TFn extends (...args: any[]) => any>(fn: TFn) => TFn;
}>;

const equalMarkValue = (left: unknown, right: unknown): boolean => {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, index) => equalMarkValue(value, right[index]))
    );
  }
  if (
    typeof left !== 'object' ||
    left === null ||
    typeof right !== 'object' ||
    right === null
  ) {
    return false;
  }

  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const keys = Object.keys(leftRecord);

  return (
    keys.length === Object.keys(rightRecord).length &&
    keys.every(
      (key) =>
        Object.hasOwn(rightRecord, key) &&
        equalMarkValue(leftRecord[key], rightRecord[key])
    )
  );
};

const intersectTextMarksAtPaths = <V extends Value>(
  editor: Editor<V>,
  root: string,
  paths: readonly Path[]
): EditorMarks<V> =>
  withEditorRootChildren(editor, root, () => {
    let common: Record<string, unknown> | undefined;
    let commonKeys: string[] = [];

    for (const path of paths) {
      for (const [text] of getNodes(editor as unknown as Editor, {
        at: path,
        match: NodeApi.isText,
      })) {
        if (!common) {
          common = { ...text };
          delete common.text;
          commonKeys = Object.keys(common);
          if (commonKeys.length === 0) {
            return {};
          }
          continue;
        }

        let remaining = 0;

        for (const key of commonKeys) {
          if (
            Object.hasOwn(text, key) &&
            equalMarkValue(common[key], text[key])
          ) {
            commonKeys[remaining] = key;
            remaining += 1;
          } else {
            delete common[key];
          }
        }

        commonKeys.length = remaining;
        if (remaining === 0) {
          return {};
        }
      }
    }

    if (!common) return {};

    // Dependent package configs preserve the generic mark projection even
    // when the root type-aware lint sees the assertion as redundant.
    // oxlint-disable-next-line typescript/no-unnecessary-type-assertion -- required by strict package tsc when V is generic
    return common as EditorMarks<V>;
  });

const readCollapsedPointMarks = <V extends Value>(
  editor: Editor<V>,
  anchor: Point,
  fallbackRoot: string
): Record<string, unknown> | null => {
  const { path } = anchor;

  if (!getEditorRuntime(editor).hasPath(path)) {
    return null;
  }

  const [node] = getEditorRuntime(editor).leaf(path);
  const { text, ...nodeProperties } = node;
  const rest: Record<string, unknown> = { ...nodeProperties };

  if (anchor.offset === node.text.length) {
    const rootName = anchor.root ?? fallbackRoot;
    const schemaApi = getEditorSchema(editor);

    for (const key of Object.keys(rest)) {
      const property = schemaApi.getTextPropertyAt(key, path, rootName);

      if (property && !expandsAtEnd(textPropertyExpandOf(property.lifecycle))) {
        delete rest[key];
      }
    }
    const nextPath = PathApi.next(path);

    if (getEditorRuntime(editor).hasPath(nextPath)) {
      const nextNode = NodeApi.get(editor, nextPath);

      if (TextApi.isText(nextNode) && nextNode.text !== '') {
        const { text: _nextText, ...nextProps } = nextNode;

        for (const [key, value] of Object.entries(nextProps)) {
          if (Object.hasOwn(rest, key)) continue;
          const property = schemaApi.getTextPropertyAt(key, nextPath, rootName);

          if (
            property &&
            expandsAtStart(textPropertyExpandOf(property.lifecycle)) &&
            property.role !== 'metadata'
          ) {
            rest[key] = value;
          }
        }
      }
    }
  }

  return rest;
};

export const getSelectionMarks = <V extends Value>(
  editor: Editor<V>
): EditorMarks<V> | null => {
  const marks = getCurrentMarks(editor);
  const selection = getCurrentSelection(editor);

  if (!selection) {
    return null;
  }

  const typed = marks ?? getTypedMarks(editor);

  if (typed) {
    return typed as EditorMarks<V>;
  }

  if (SelectionApi.isNode(selection)) {
    return intersectTextMarksAtPaths(
      editor,
      selection.root ?? MAIN_ROOT_KEY,
      selection.paths
    );
  }

  if (SelectionApi.isGrid(selection)) {
    const root = selection.root ?? getCurrentSelectionRoot(editor);
    const resolved = getSelectionGrid(
      editor,
      selection,
      getEditorDocumentValue(editor),
      root
    );

    if (!resolved) {
      return null;
    }

    return intersectTextMarksAtPaths(editor, root, resolved.cellPaths);
  }

  if (SelectionApi.isMultiRange(selection)) {
    const root =
      SelectionApi.root(selection) ?? getCurrentSelectionRoot(editor);

    return withEditorRootChildren(editor, root, () => {
      let common: Record<string, unknown> | undefined;
      let commonKeys: string[] = [];

      const intersectRecord = (record: Record<string, unknown>): boolean => {
        if (!common) {
          common = { ...record };
          commonKeys = Object.keys(common);

          return commonKeys.length > 0;
        }

        let remaining = 0;

        for (const key of commonKeys) {
          if (
            Object.hasOwn(record, key) &&
            equalMarkValue(common[key], record[key])
          ) {
            commonKeys[remaining] = key;
            remaining += 1;
          } else {
            delete common[key];
          }
        }

        commonKeys.length = remaining;

        return remaining > 0;
      };

      for (const range of selection.ranges) {
        if (RangeApi.isExpanded(range)) {
          const [rawStart, end] = RangeApi.edges(range);
          let start = rawStart;
          const startEnd = readPointEdge(editor, start.path, 'end');

          if (startEnd && PointApi.equals(start, startEnd)) {
            const after = getEditorRuntime(editor).after(start);

            if (after) {
              start = after;
            }
          }

          for (const [textNode, textPath] of getNodes(
            editor as unknown as Editor,
            {
              at: { anchor: start, focus: end },
              match: NodeApi.isText,
            }
          )) {
            if (
              end.offset === 0 &&
              PathApi.equals(textPath, end.path) &&
              !PathApi.equals(start.path, end.path)
            ) {
              continue;
            }
            const { text: _text, ...record } = textNode;

            if (!intersectRecord(record)) {
              return {};
            }
          }
        } else {
          const collapsedMarks = readCollapsedPointMarks(
            editor,
            range.focus,
            root
          );

          if (!collapsedMarks) {
            continue;
          }
          if (!intersectRecord(collapsedMarks)) {
            return {};
          }
        }
      }

      if (!common) return {};

      // oxlint-disable-next-line typescript/no-unnecessary-type-assertion -- [P0 behavior-boundary] This restores the caller's generic text-mark shape after runtime NodeApi narrowing.
      return common as EditorMarks<V>;
    });
  }

  if (!RangeApi.isRange(selection)) {
    return null;
  }

  return withEditorRootChildren(editor, getCurrentSelectionRoot(editor), () => {
    let { anchor, focus } = selection;

    if (RangeApi.isExpanded(selection)) {
      if (RangeApi.isBackward(selection)) {
        [focus, anchor] = [anchor, focus];
      }

      const anchorEnd = readPointEdge(editor, anchor.path, 'end');

      if (anchorEnd && PointApi.equals(anchor, anchorEnd)) {
        const after = getEditorRuntime(editor).after(anchor);

        if (after) {
          anchor = after;
        }
      }

      const [match] = getNodes(editor as unknown as Editor, {
        at: { anchor, focus },
        match: NodeApi.isText,
      });

      if (match && NodeApi.isText(match[0])) {
        const [node] = match;
        const { text, ...rest } = node;

        // oxlint-disable-next-line typescript/no-unnecessary-type-assertion -- [P0 behavior-boundary] This restores the caller's generic text-mark shape after runtime NodeApi narrowing.
        return rest as EditorMarks<V>;
      }

      return {};
    }

    const collapsedMarks = readCollapsedPointMarks(
      editor,
      anchor,
      getCurrentSelectionRoot(editor)
    );

    if (!collapsedMarks) {
      return null;
    }

    // oxlint-disable-next-line typescript/no-unnecessary-type-assertion -- [P0 behavior-boundary] This restores the caller's generic text-mark shape after property filtering.
    return collapsedMarks as EditorMarks<V>;
  });
};

export const createNodesToArray = <V extends Value>(
  editor: Editor<V>
): EditorStateNodesApi<V>['toArray'] => {
  const toArray = (
    options: EditorNodesReadOptions<PliteNode> = {}
  ): readonly NodeEntry[] =>
    readAtOptionsTarget(editor, options, [], (routedOptions) => {
      const resolvedOptions = resolveNodeTargetOrSpanOptions(
        editor,
        routedOptions
      );

      if (resolvedOptions === null) return [];

      return withOptionsRootRead(
        editor,
        resolvedOptions,
        () =>
          hasReadableNodeCollection(editor, resolvedOptions)
            ? Array.from(
                getNodes(
                  editor as unknown as Editor,
                  resolvedOptions as EditorNodesOptions<PliteNode>
                )
              )
            : [],
        {
          selectionFallback: usesImplicitSelectionLocation(resolvedOptions),
        }
      );
    });

  return toArray as EditorStateNodesApi<V>['toArray'];
};

export const getSelectionGrid = <V extends Value>(
  editor: Editor<V>,
  selection: Selection,
  documentValue: EditorDocumentValue = getEditorDocumentValue(editor),
  fallbackRoot: string = MAIN_ROOT_KEY
): ResolvedGridSelection | null => {
  if (!SelectionApi.isGrid(selection)) return null;

  const compiled = getCompiledEditorSchemaFromApi(getEditorSchema(editor));

  if (!compiled) return null;

  return resolveGridSelectionInValue(
    compiled,
    selection,
    documentValue,
    selection.root ?? fallbackRoot
  );
};

export const getSelectionGridInWindow = <V extends Value>(
  editor: Editor<V>,
  selection: Selection,
  window: Readonly<{
    hasSpans: boolean;
    mountedCols: readonly number[];
    mountedRows: readonly number[];
  }>,
  documentValue: EditorDocumentValue = getEditorDocumentValue(editor),
  fallbackRoot: string = MAIN_ROOT_KEY
): ResolvedGridSelection | null => {
  if (!SelectionApi.isGrid(selection)) return null;

  const compiled = getCompiledEditorSchemaFromApi(getEditorSchema(editor));

  if (!compiled) return null;

  return resolveGridSelectionInWindow(
    compiled,
    selection,
    documentValue,
    window,
    selection.root ?? fallbackRoot
  );
};

export const getSelectionNodeEntries = <V extends Value>(
  editor: Editor<V>,
  state: EditorCoreStateView<V>,
  selection: Selection,
  fallbackRoot: string = MAIN_ROOT_KEY
): ReadonlyArray<NodeEntry<DescendantIn<V>>> => {
  if (!SelectionApi.isNode(selection) && !SelectionApi.isGrid(selection)) {
    return [];
  }

  const root = selection.root ?? fallbackRoot;
  const paths = SelectionApi.isNode(selection)
    ? selection.paths
    : (getSelectionGrid(editor, selection, getEditorDocumentValue(editor), root)
        ?.cellPaths ?? []);

  if (paths.length === 0) return [];

  const entries = withEditorRootChildren(editor, root, () =>
    paths.flatMap((path) => {
      const entry = state.nodes.get(path, {
        match: (node): node is DescendantIn<V> => NodeApi.isDescendant(node),
      });

      return entry ? [entry] : [];
    })
  );

  return Object.freeze(entries);
};

export const WHITESPACE_OR_END_REGEX = /^(?:\s|$)/;

const resolveSelectionQueryRange = <V extends Value>(
  state: EditorCoreStateView<V>,
  selection: Range | null,
  at: TextTarget | null | undefined
): Range | null => {
  if (at === null) return null;
  if (at === undefined) return selection;

  return state.ranges.get(at) ?? null;
};

const getSelectionBlockEntries = <V extends Value>(
  state: EditorCoreStateView<V>,
  selection: Range | null,
  options: EditorSelectionBlockOptions = {}
) => {
  if (!selection) {
    return {
      endBlock: undefined,
      startBlock: undefined,
    };
  }

  const [startPoint, endPoint] = RangeApi.edges(selection);

  return {
    endBlock: state.nodes.block({
      at: endPoint,
      match: options.match,
      type: options.type,
    }),
    startBlock: state.nodes.block({
      at: startPoint,
      match: options.match,
      type: options.type,
    }),
  };
};

const isSelectionWithinBlock = <V extends Value>(
  state: EditorCoreStateView<V>,
  selection: Range | null,
  options: EditorSelectionBlockOptions = {}
) => {
  const range = resolveSelectionQueryRange(state, selection, options.at);
  const { endBlock, startBlock } = getSelectionBlockEntries(
    state,
    range,
    options
  );

  return !!(
    startBlock &&
    endBlock &&
    PathApi.equals(startBlock[1], endBlock[1])
  );
};

const isSelectionAcrossBlocks = <V extends Value>(
  state: EditorCoreStateView<V>,
  selection: Range | null,
  options: EditorSelectionBlockOptions = {}
) => {
  const range = resolveSelectionQueryRange(state, selection, options.at);
  const { endBlock, startBlock } = getSelectionBlockEntries(
    state,
    range,
    options
  );

  if (!startBlock && !endBlock) return false;
  if (!startBlock || !endBlock) return true;

  return !PathApi.equals(startBlock[1], endBlock[1]);
};

const isSelectionAtBlockStart = <V extends Value>(
  state: EditorCoreStateView<V>,
  selection: Range | null,
  options: EditorSelectionBlockOptions = {}
) => {
  const range = resolveSelectionQueryRange(state, selection, options.at);
  const { startBlock } = getSelectionBlockEntries(state, range, options);

  if (!range || !startBlock) return false;

  const [startPoint, endPoint] = RangeApi.edges(range);

  return (
    state.points.isStart(startPoint, startBlock[0]) ||
    (RangeApi.isExpanded(range) &&
      state.points.isStart(endPoint, startBlock[0]))
  );
};

const isSelectionAtBlockEnd = <V extends Value>(
  state: EditorCoreStateView<V>,
  selection: Range | null,
  options: EditorSelectionBlockOptions = {}
) => {
  const range = resolveSelectionQueryRange(state, selection, options.at);
  const { endBlock } = getSelectionBlockEntries(state, range, options);

  if (!range || !endBlock) return false;

  const endPoint = RangeApi.end(range);

  if (state.points.isEnd(endPoint, endBlock[0])) return true;

  const endLeaf = state.nodes.get(endPoint)?.[0];

  if (!endLeaf || !state.points.isEnd(endPoint, endLeaf)) return false;

  const pointAfter = state.points.after(endPoint, { unit: 'offset' });
  const nextBlock = pointAfter
    ? state.nodes.block({
        at: pointAfter,
        match: options.match,
        type: options.type,
      })
    : undefined;

  return !!nextBlock && !PathApi.equals(endBlock[1], nextBlock[1]);
};

const doesSelectionIntersect = <V extends Value>(
  state: EditorCoreStateView<V>,
  selection: Selection,
  target: NodeTarget,
  selectionRanges: readonly Range[] = RangeApi.isRange(selection)
    ? [selection]
    : []
) => {
  if (!selection) return false;

  const range = state.ranges.get(target);

  return (
    !!range &&
    selectionRanges.some(
      (selectionRange) => !!RangeApi.intersection(selectionRange, range)
    )
  );
};

const doesSelectionContain = <V extends Value>(
  state: EditorCoreStateView<V>,
  selection: Selection,
  target: NodeTarget,
  selectionRanges: readonly Range[] = RangeApi.isRange(selection)
    ? [selection]
    : []
) => {
  if (!selection) return false;

  const range = state.ranges.get(target);

  return (
    !!range &&
    selectionRanges.some((selectionRange) =>
      RangeApi.surrounds(selectionRange, range)
    )
  );
};

export const createStateSelectionApi = <V extends Value>(
  ctx: StateReadApiContext<V>,
  getSelfState: () => EditorCoreStateView<V>
): EditorStateSelectionApi<EditorSelection, V> => {
  const { editor, owner, scope, wrapRead } = ctx;
  const readSemantic = scope
    ? wrapRead(() =>
        withViewSelection(
          getCurrentSelection(owner),
          scope,
          getCurrentSelectionRoot(owner)
        )
      )
    : () => getCurrentSelection(owner);
  const readSelection = scope
    ? wrapRead(() =>
        withViewRange(
          getPublicSelection(owner),
          scope,
          getCurrentSelectionRoot(owner)
        )
      )
    : () => getPublicSelection(owner);
  const readRanges = scope
    ? () => {
        if (!readSemantic()) return [];

        const projected = withDocumentViewRead(editor, () =>
          withRootRead(owner, scope, () =>
            getSelectionRanges(
              owner,
              getCurrentSelection(owner),
              getEditorDocumentValue(owner),
              getCurrentSelectionRoot(owner)
            )
          )
        );

        return scope.root === MAIN_ROOT_KEY
          ? projected
          : projected.map((range) => withImplicitRangeRoot(range, scope.root));
      }
    : () =>
        getSelectionRanges(
          owner,
          getCurrentSelection(owner),
          getEditorDocumentValue(owner),
          getCurrentSelectionRoot(owner)
        );

  return Object.freeze(
    Object.assign(readSelection, {
      contains: (target: NodeTarget) =>
        doesSelectionContain(
          getSelfState(),
          readSemantic(),
          target,
          readRanges()
        ),
      grid: (target?: GridCellSelection) =>
        getSelectionGrid(
          owner,
          target ?? readSemantic(),
          scope ? getSelfState().value() : getEditorDocumentValue(owner),
          scope
            ? (scope.root ?? MAIN_ROOT_KEY)
            : target === undefined
              ? getCurrentSelectionRoot(owner)
              : getCurrentChildrenRoot(owner)
        ),
      intersects: (target: NodeTarget) =>
        doesSelectionIntersect(
          getSelfState(),
          readSemantic(),
          target,
          readRanges()
        ),
      isAcrossBlocks: (options?: EditorSelectionBlockOptions) =>
        isSelectionAcrossBlocks(getSelfState(), readSelection(), options),
      isAtBlockEnd: (options?: EditorSelectionBlockOptions) =>
        isSelectionAtBlockEnd(getSelfState(), readSelection(), options),
      isAtBlockStart: (options?: EditorSelectionBlockOptions) =>
        isSelectionAtBlockStart(getSelfState(), readSelection(), options),
      isCollapsed: () => {
        const projected = readSelection();

        return projected ? RangeApi.isCollapsed(projected) : false;
      },
      isExpanded: () => {
        const projected = readSelection();

        return projected ? RangeApi.isExpanded(projected) : false;
      },
      isValid: wrapRead((value: unknown) =>
        isValidEditorSelection(
          owner,
          value,
          getEditorDocumentValue(owner),
          getCurrentChildrenRoot(owner)
        )
      ),
      isWithinBlock: (options?: EditorSelectionBlockOptions) =>
        isSelectionWithinBlock(getSelfState(), readSelection(), options),
      nodeMode: () => {
        const current = readSemantic();

        return SelectionApi.isNode(current) ? current.mode : null;
      },
      nodes: (() =>
        getSelectionNodeEntries(
          owner,
          getSelfState(),
          readSemantic(),
          scope ? undefined : getCurrentSelectionRoot(owner)
        )) as EditorStateSelectionApi<EditorSelection, V>['nodes'],
      ranges: readRanges,
      value: readSemantic,
    }) satisfies EditorStateSelectionApi<EditorSelection, V>
  );
};
