import isEqual from 'lodash/isEqual.js';

import {
  type Element,
  type EditorStateView,
  type EditorUpdateTransaction,
  type NodeEntry,
  type Point,
  type Text,
  editorCommands,
  ElementApi,
  isGeckoDOMHost,
  NodeApi,
  PathApi,
  SelectionApi,
  TextApi,
  withEditorUpdateRootScope,
} from '../../../facade';
import { failInvariant } from '../../../internal/failInvariant';
import {
  getCompiledPlatePluginByKey,
  getCompiledPlatePluginByType,
} from '../../../internal/plugin/compilePlateModel';
import { definePlugin, type DefinitionOf } from '../../plugin';
import { DOMPlugin } from '../dom/DOMPlugin';

type AffinityEdgeNodes =
  | [NodeEntry<Element | Text>, NodeEntry<Element | Text>]
  | [NodeEntry<Element | Text>, null]
  | [null, NodeEntry<Element | Text>];

type EdgeNodeState = Pick<
  EditorStateView,
  'nodes' | 'points' | 'ranges' | 'selection'
>;

type AffinitySelectionTx = Pick<
  EditorUpdateTransaction,
  'marks' | 'points' | 'schema' | 'selection'
>;

const stripMetadataTextProps = (
  props: Record<string, unknown>,
  schema: Pick<EditorStateView['schema'], 'property'>
): Record<string, unknown> => {
  const result: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(props)) {
    if (schema.property({ key, placement: 'text' })?.role === 'metadata') {
      continue;
    }

    result[key] = value;
  }

  return result;
};

const setAffinitySelection = (
  tx: AffinitySelectionTx,
  edgeNodes: AffinityEdgeNodes,
  affinity: 'backward' | 'forward'
) => {
  const select = (point: Point) => {
    tx.selection.set({ anchor: point, focus: point });
  };
  const [before, after] = edgeNodes;

  if (affinity === 'backward') {
    if (before === null) {
      tx.marks.set({});

      return;
    }

    const beforeEnd = tx.points.end(before[1]);

    if (beforeEnd) select(beforeEnd);
    if (ElementApi.isElement(before[0])) return;

    tx.marks.set(null);

    return;
  }

  if (before === null) {
    tx.marks.set(null);

    return;
  }
  if (after === null) {
    tx.marks.set({});

    return;
  }

  const beforeEnd = tx.points.end(before[1]);

  if (!beforeEnd) return;

  select(beforeEnd);
  if (ElementApi.isElement(after[0])) return;

  tx.marks.set(
    stripMetadataTextProps(NodeApi.extractProps(after[0]), tx.schema)
  );
};

export const AffinityPlugin = definePlugin('affinity', {}).extend(
  ({ editor }) => {
    const withRootScope = <TResult>(
      root: string | undefined,
      fn: () => TResult
    ): TResult => (root ? withEditorUpdateRootScope(editor, root, fn) : fn());

    const hasElement = (edgeNodes: AffinityEdgeNodes) => {
      const [before, after] = edgeNodes;

      return (
        (before && ElementApi.isElement(before[0])) ||
        (after && ElementApi.isElement(after[0]))
      );
    };

    const getEdgeNodes = (
      state: EdgeNodeState,
      fallbackRoot?: string
    ): AffinityEdgeNodes | null => {
      if (!state.selection.isCollapsed()) return null;

      const selection = state.selection();
      if (!selection) return null;

      const root = SelectionApi.root(selection) ?? fallbackRoot;

      return withRootScope(root, () => {
        const cursor =
          root && selection.anchor.root === undefined
            ? { ...selection.anchor, root }
            : selection.anchor;
        const textRange = state.ranges.get(cursor.path);

        if (!textRange) return null;

        const edge = state.points.isStart(cursor, textRange)
          ? 'start'
          : state.points.isEnd(cursor, textRange)
            ? 'end'
            : null;

        if (!edge) return null;

        const parent =
          (state.nodes.parent(cursor.path)?.[0] as Element | undefined) ?? null;
        const parentAffinity =
          parent && ElementApi.isElement(parent)
            ? getCompiledPlatePluginByType(editor, parent.type)?.rules.selection
                ?.affinity
            : undefined;
        const isAffinityInlineElement =
          parentAffinity === 'hard' || parentAffinity === 'directional';
        const currentNode = state.nodes.get(cursor.path)?.[0];

        if (
          !isAffinityInlineElement &&
          (!currentNode || !NodeApi.isDescendant(currentNode))
        ) {
          return null;
        }

        const nodeEntry: NodeEntry<Element | Text> = isAffinityInlineElement
          ? [
              parent ?? failInvariant('Expected value to be defined'),
              PathApi.parent(cursor.path),
            ]
          : [currentNode as Element | Text, cursor.path];

        if (
          edge === 'start' &&
          cursor.path.at(-1) === 0 &&
          !isAffinityInlineElement
        ) {
          return [null, nodeEntry];
        }

        const siblingPath =
          edge === 'end'
            ? PathApi.next(nodeEntry[1])
            : PathApi.previous(nodeEntry[1]);
        const siblingCandidate = state.nodes.get(siblingPath)?.[0];
        const siblingNode =
          siblingCandidate && TextApi.isText(siblingCandidate)
            ? siblingCandidate
            : undefined;
        const siblingEntry: NodeEntry<Text> | null = siblingNode
          ? [siblingNode, siblingPath]
          : null;

        return edge === 'end'
          ? [nodeEntry, siblingEntry]
          : [siblingEntry, nodeEntry];
      });
    };
    const isNodeAffinity = (
      node: Element | Text,
      affinity: 'directional' | 'hard' | 'outward'
    ) => {
      if (ElementApi.isElement(node)) {
        return (
          getCompiledPlatePluginByType(editor, node.type)?.rules.selection
            ?.affinity === affinity
        );
      }

      return Object.keys(NodeApi.extractProps(node)).some(
        (key) =>
          getCompiledPlatePluginByKey(editor, key)?.rules.selection
            ?.affinity === affinity
      );
    };
    const isNodesAffinity = (
      edgeNodes: AffinityEdgeNodes,
      affinity: 'directional' | 'hard' | 'outward'
    ) => {
      const [backwardLeafEntry, forwardLeafEntry] = edgeNodes;

      return (
        (backwardLeafEntry && isNodeAffinity(backwardLeafEntry[0], affinity)) ||
        (forwardLeafEntry && isNodeAffinity(forwardLeafEntry[0], affinity))
      );
    };
    const getMarkBoundaryAffinity = (
      markBoundary: AffinityEdgeNodes,
      state: Pick<EditorStateView, 'marks' | 'schema' | 'selection'>
    ): 'backward' | 'forward' | undefined => {
      const selection = state.selection();
      if (!selection) return undefined;

      const rawMarks = state.marks();
      const currentMarks = rawMarks
        ? stripMetadataTextProps(rawMarks, state.schema)
        : null;
      const marksMatchLeaf = (leaf: Element | Text) =>
        Boolean(
          currentMarks &&
          TextApi.isText(leaf) &&
          isEqual(
            stripMetadataTextProps(NodeApi.extractProps(leaf), state.schema),
            currentMarks
          )
        );
      const [backwardLeafEntry, forwardLeafEntry] = markBoundary;

      if (!backwardLeafEntry || !forwardLeafEntry) {
        const leafEntry = backwardLeafEntry || forwardLeafEntry;
        const affinityIsTowardsLeaf =
          !currentMarks ||
          !TextApi.isText(leafEntry[0]) ||
          marksMatchLeaf(leafEntry[0]);

        if (affinityIsTowardsLeaf) {
          return leafEntry === backwardLeafEntry ? 'backward' : 'forward';
        }

        return undefined;
      }

      const marksDirection: 'backward' | 'forward' | null = currentMarks
        ? (() => {
            if (marksMatchLeaf(backwardLeafEntry[0])) return 'backward';
            if (marksMatchLeaf(forwardLeafEntry[0])) return 'forward';

            return null;
          })()
        : null;
      const selectionDirection =
        selection.anchor.offset === 0 ? 'forward' : 'backward';

      if (selectionDirection === 'backward' && marksDirection === 'forward') {
        return 'forward';
      }

      if (
        selectionDirection === 'forward' &&
        marksDirection !== 'backward' &&
        isGeckoDOMHost(
          editor.plugin(DOMPlugin).installed
            ? editor.plugin(DOMPlugin).api.root()
            : null
        )
      ) {
        return 'forward';
      }

      return 'backward';
    };
    return {
      commands: ({ around }) => [
        around(editorCommands.delete, ({ input, state, next }) => {
          if (
            input.direction !== 'backward' ||
            input.unit !== 'character' ||
            !state.selection.isCollapsed()
          ) {
            return next();
          }

          const selectionRoot = SelectionApi.root(state.selection());
          const [start] = getEdgeNodes(state, selectionRoot) ?? [null];
          const startText =
            start &&
            (NodeApi.isText(start[0])
              ? start[0].text
              : NodeApi.string(start[0]));
          const result = next();

          if (result === false) return false;

          return state.transaction.extend(result, (tx) => {
            const root = SelectionApi.root(tx.selection()) ?? selectionRoot;
            const edgeNodes = getEdgeNodes(tx, root);

            if (
              edgeNodes &&
              isNodesAffinity(edgeNodes, 'directional') &&
              !hasElement(edgeNodes)
            ) {
              const affinity =
                startText && startText.length > 1 ? 'backward' : 'forward';

              withRootScope(root, () => {
                setAffinitySelection(tx, edgeNodes, affinity);
              });
            }
          });
        }),
        around(editorCommands.insertText, ({ state, next }) => {
          const selection = state.selection();

          if (!selection || !state.selection.isCollapsed()) {
            return next();
          }

          const root = SelectionApi.root(selection);
          const prefix = withRootScope(root, () => {
            const textPath = selection.focus.path;
            const textCandidate = state.nodes.get(textPath)?.[0];
            const textNode =
              textCandidate && TextApi.isText(textCandidate)
                ? textCandidate
                : undefined;

            if (!textNode) return null;

            const marks = Object.keys(NodeApi.extractProps(textNode));
            const outwardMarks = marks.filter(
              (key) =>
                getCompiledPlatePluginByKey(editor, key)?.rules.selection
                  ?.affinity === 'outward'
            );

            if (
              !outwardMarks.length ||
              !state.points.isEnd(selection.focus, textPath)
            ) {
              return null;
            }

            const nextPoint = state.points.after(textPath);
            const nextCandidate = nextPoint
              ? state.nodes.get(nextPoint.path)?.[0]
              : undefined;
            const nextTextNode =
              nextCandidate && TextApi.isText(nextCandidate)
                ? nextCandidate
                : null;
            const marksToRemove = outwardMarks.filter(
              (markKey) => textNode[markKey] && !nextTextNode?.[markKey]
            );

            return state.transaction((tx) => {
              outwardMarks.forEach((markKey) => {
                tx.marks.add(markKey, textNode[markKey]);
              });
              marksToRemove.forEach((markKey) => {
                tx.marks.remove(markKey);
              });
            });
          });

          if (!prefix) return next();

          return next.after(prefix);
        }),
        around(editorCommands.move, ({ input, state, next }) => {
          const {
            distance = 1,
            reverse = false,
            unit = 'character',
          } = input.options ?? {};

          if (
            unit === 'character' &&
            distance === 1 &&
            state.selection.isCollapsed()
          ) {
            const selectionRoot = SelectionApi.root(state.selection());
            const preEdgeNodes = getEdgeNodes(state, selectionRoot);

            if (preEdgeNodes && isNodesAffinity(preEdgeNodes, 'hard')) {
              if (
                preEdgeNodes[reverse ? 0 : 1] === null &&
                getMarkBoundaryAffinity(preEdgeNodes, state) ===
                  (reverse ? 'forward' : 'backward')
              ) {
                return state.transaction((tx) => {
                  withRootScope(selectionRoot, () => {
                    setAffinitySelection(
                      tx,
                      preEdgeNodes,
                      reverse ? 'backward' : 'forward'
                    );
                  });
                });
              }

              return next({
                ...input,
                options: { ...input.options, unit: 'offset' },
              });
            }

            const result = next();

            if (result === false) return false;

            return state.transaction.extend(result, (tx) => {
              const root = SelectionApi.root(tx.selection()) ?? selectionRoot;
              const postEdgeNodes = getEdgeNodes(tx, root);

              if (
                postEdgeNodes &&
                isNodesAffinity(postEdgeNodes, 'directional') &&
                !hasElement(postEdgeNodes)
              ) {
                withRootScope(root, () => {
                  setAffinitySelection(
                    tx,
                    postEdgeNodes,
                    reverse ? 'forward' : 'backward'
                  );
                });
              }
            });
          }

          return next();
        }),
      ],
    };
  }
);

export type AffinityDefinition = DefinitionOf<typeof AffinityPlugin>;
