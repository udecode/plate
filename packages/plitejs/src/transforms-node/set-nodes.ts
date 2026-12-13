import { createScopedAnchor } from '../core/anchor';
import { getEditorCommandDocument } from '../core/command-document';
import { withEditorUpdateRootScope } from '../core/draft-selection';
import { getEditorRuntimeOwner, getEditorSchema } from '../core/editor-runtime';
import {
  isBlock as editorIsBlock,
  isEnd as editorIsEnd,
  isStart as editorIsStart,
  leaf as editorLeaf,
  parent as editorParent,
  range as editorRange,
  unhangRange as editorUnhangRange,
} from '../core/editor-static-api';
import { refuseVetoedWrite } from '../core/node-write-veto';
import { getActiveUpdateRoot } from '../core/owner-store';
import { runEditorTransaction } from '../core/transaction-runner';
import { applyBuiltDocumentChange } from '../core/transaction-step';
import { withoutPlacement } from '../core/view-carets';
import { node as editorNode } from '../editor/node';
import { nodes as getNodes } from '../editor/nodes';
import { type Location, LocationApi } from '../interfaces';
import type { AnyEditor as Editor } from '../interfaces/editor';
import {
  type Node,
  NodeApi,
  type NodeMatchPredicate,
} from '../interfaces/node';
import { type Path, PathApi } from '../interfaces/path';
import type { Point } from '../interfaces/point';
import { RangeApi } from '../interfaces/range';
import { SelectionApi } from '../interfaces/selection';
import type {
  NodeMutationMethods,
  NodeSetNodesOptions,
} from '../interfaces/transforms/node';
import { getDefined } from '../internal/get-defined';
import { select } from '../transforms-selection/select';
import { matchPath } from '../utils/match-path';
import { normalizeNodeMatch } from '../utils/node-match';
import { splitNodesKeepingType } from './split-nodes';

type SetNodeUpdate = {
  newProperties: Record<string, unknown>;
  path: Path;
  properties: Record<string, unknown>;
};

export const NON_SETTABLE_NODE_PROPERTIES: ReadonlySet<string> = new Set([
  'children',
  'text',
  ...Object.getOwnPropertyNames(Object.prototype),
]);

const getParentEntry = (editor: unknown, at: Location) =>
  editorParent(editor as Editor, at);

const isUntouchedEdgeText = (
  editor: Editor,
  node: Node,
  path: Path,
  [start, end]: readonly [Point, Point]
) => {
  if (!NodeApi.isText(node) || PathApi.equals(start.path, end.path)) {
    return false;
  }
  if (
    !(PathApi.equals(path, start.path) && start.offset === node.text.length) &&
    !(PathApi.equals(path, end.path) && end.offset === 0)
  ) {
    return false;
  }

  const [parentNode] = getParentEntry(editor, path);

  // A void's text is empty, so a range edge inside it sits at both its start
  // and its end; the range still selects the whole void.
  return !(
    NodeApi.isElement(parentNode) && getEditorSchema(editor).isVoid(parentNode)
  );
};

const isEdgeInsideText = (node: Node, path: Path, edges: readonly Point[]) =>
  NodeApi.isText(node) &&
  edges.some(
    (edge) =>
      PathApi.equals(edge.path, path) &&
      edge.offset > 0 &&
      edge.offset < node.text.length
  );

const isSoleText = (editor: Editor, path: Path) => {
  const [parentNode] = getParentEntry(editor, path);

  return (
    NodeApi.isElement(parentNode) &&
    typeof parentNode.type === 'string' &&
    getEditorSchema(editor).getElementContent(parentNode.type)?.max === 1
  );
};

export const setNodes = ((
  editor: Editor,
  props: Partial<Node>,
  options: NodeSetNodesOptions = {}
) => {
  runEditorTransaction(editor, (tx) => {
    const {
      at: optionAt,
      compare: optionCompare,
      hanging = false,
      match: optionMatch,
      marks = false,
      merge: optionMerge,
      mode: optionMode = 'lowest',
      split: optionSplit = false,
      voids: optionVoids = false,
    } = options;
    let match = normalizeNodeMatch(options.type, optionMatch);
    let at = optionAt === undefined ? tx.resolveTarget() : optionAt;
    let compare = optionCompare;
    const merge = optionMerge;
    let mode = optionMode;
    let split = optionSplit;
    let voids = optionVoids;
    let splitEdges: readonly [Point, Point] | undefined;
    let refusedEdges: Point[] = [];

    if (!at) {
      return;
    }
    if (SelectionApi.isNode(at)) {
      const { paths, root: nodeRoot } = at;
      const run = () => {
        for (const target of paths) {
          setNodes(editor, props, { ...options, at: target });
        }
      };

      if (nodeRoot) {
        withEditorUpdateRootScope(editor, nodeRoot, run);
      } else {
        run();
      }
      return;
    }
    const root =
      (LocationApi.isRange(at)
        ? (at.anchor.root ?? at.focus.root)
        : undefined) ??
      getActiveUpdateRoot(editor) ??
      'main';

    const schema = getEditorSchema(editor);

    if (marks) {
      if (PathApi.isPath(at)) {
        at = editorRange(editor, at);
      }
      if (!RangeApi.isRange(at)) {
        return;
      }

      const originalMatch = match;
      const markKeys = Object.keys(props).filter(
        (key) => !NON_SETTABLE_NODE_PROPERTIES.has(key)
      );

      let cachedParentPath: Path | null = null;
      let cachedParentAllowed = false;
      const cachedRootBlockTypeAllowed = new Map<string, boolean>();
      const sameParentPath = (path: Path, parent: Path | null): boolean => {
        if (!parent || path.length - 1 !== parent.length) return false;
        for (let i = parent.length - 1; i >= 0; i -= 1) {
          if (path[i] !== parent[i]) return false;
        }
        return true;
      };

      const marksMatch: NodeMatchPredicate = (node, path) => {
        if (!NodeApi.isText(node)) {
          return false;
        }
        if (originalMatch && !originalMatch(node, path)) {
          return false;
        }
        if (sameParentPath(path, cachedParentPath)) {
          return cachedParentAllowed;
        }

        const [parentNode, parentPath] = getParentEntry(editor, path);
        let allowed = false;

        if (
          NodeApi.isElement(parentNode) &&
          (!schema.isVoid(parentNode) || schema.isMarkableVoid(parentNode))
        ) {
          if (parentPath.length === 1 && typeof parentNode.type === 'string') {
            const cached = cachedRootBlockTypeAllowed.get(parentNode.type);

            if (cached !== undefined) {
              allowed = cached;
            } else {
              allowed = true;
              for (const key of markKeys) {
                if (!schema.isTextPropertyAllowedAt(key, path, root)) {
                  allowed = false;
                  break;
                }
              }
              cachedRootBlockTypeAllowed.set(parentNode.type, allowed);
            }
          } else {
            allowed = true;
            for (const key of markKeys) {
              if (!schema.isTextPropertyAllowedAt(key, path, root)) {
                allowed = false;
                break;
              }
            }
          }
        }

        cachedParentPath = parentPath;
        cachedParentAllowed = allowed;

        return allowed;
      };
      const isExpandedRange = RangeApi.isExpanded(at);
      let markAcceptingVoidSelected = false;

      if (!isExpandedRange) {
        const [selectedNode, selectedPath] = editorNode(editor, at);

        if (marksMatch(selectedNode, selectedPath)) {
          const [parentNode] = getParentEntry(editor, selectedPath);
          markAcceptingVoidSelected =
            NodeApi.isElement(parentNode) && schema.isMarkableVoid(parentNode);
        }
      }

      if (!isExpandedRange && !markAcceptingVoidSelected) {
        return;
      }

      match = marksMatch;
      mode = 'lowest';
      split = true;
      voids = true;
    }

    if (match == null) {
      match = SelectionApi.isNode(at)
        ? () => true
        : PathApi.isPath(at)
          ? matchPath(editor, at)
          : (n) => NodeApi.isElement(n) && editorIsBlock(editor, n);
    }

    if (!hanging && RangeApi.isRange(at)) {
      at = editorUnhangRange(editor, at, { voids });
    }

    const diffNodeProps = (
      node: Node,
      path: Path,
      compareFn: (prop: unknown, nodeProp: unknown) => boolean
    ) => {
      const properties: Record<string, unknown> = {};
      const newProperties: Record<string, unknown> = {};
      let hasChanges = false;

      for (const k in props) {
        if (NON_SETTABLE_NODE_PROPERTIES.has(k)) continue;
        const value: unknown = Object.hasOwn(node, k)
          ? node[k as keyof Node]
          : undefined;
        const newValue: unknown = props[k as keyof Node];

        if (
          k === 'id' &&
          NodeApi.isElement(node) &&
          Object.hasOwn(node, 'id')
        ) {
          if (newValue === value) continue;
          throw new Error('Element property "id" cannot be changed.');
        }

        if (compareFn(newValue, value)) {
          hasChanges = true;
          if (Object.hasOwn(node, k)) properties[k] = value;
          if (merge) {
            if (newValue != null) newProperties[k] = merge(value, newValue);
          } else if (newValue != null) {
            newProperties[k] = marks
              ? schema.mergeTextPropertyAt(k, value, newValue, path, root)
              : newValue;
          }
        }
      }

      return { hasChanges, newProperties, properties };
    };

    if (split && RangeApi.isRange(at)) {
      if (
        RangeApi.isCollapsed(at) &&
        editorLeaf(editor, at.anchor)[0].text.length > 0
      ) {
        // If the range is collapsed in a non-empty node and 'split' is true, there's nothing to
        // set that won't get normalized away
        return;
      }

      // Single-leaf atomic mark split + set: avoids 2 intermediate splitNodes
      // steps + 1 separate setNodes step on inline mark toggles/formatting.
      if (
        marks &&
        !optionMatch &&
        !optionCompare &&
        !merge &&
        !RangeApi.isCollapsed(at) &&
        PathApi.equals(at.anchor.path, at.focus.path) &&
        !getEditorCommandDocument(getEditorRuntimeOwner(editor))
      ) {
        const [start, end] = RangeApi.edges(at);
        const leafNode = NodeApi.get(editor, start.path);
        const nodeMatch = getDefined(match);

        if (
          NodeApi.isText(leafNode) &&
          start.offset < end.offset &&
          (start.offset > 0 || end.offset < leafNode.text.length) &&
          nodeMatch(leafNode, start.path) &&
          !isSoleText(editor, start.path)
        ) {
          const splitProps = getEditorSchema(editor).textPropertiesForSplitAt(
            leafNode,
            start.path,
            root
          );
          const keepsAllLeafPropsOnSplit = Object.keys(leafNode).every(
            (key) =>
              key === 'text' ||
              (Object.hasOwn(splitProps, key) &&
                splitProps[key] === (leafNode as Record<string, unknown>)[key])
          );

          if (keepsAllLeafPropsOnSplit) {
            const { hasChanges, newProperties, properties } = diffNodeProps(
              leafNode,
              start.path,
              (a, b) => a !== b
            );

            if (hasChanges) {
              const pointRoot = start.root ?? end.root;
              const targetPath =
                start.offset > 0 ? PathApi.next(start.path) : start.path;
              const nextStart: Point = {
                offset: 0,
                path: targetPath,
                ...(pointRoot !== undefined ? { root: pointRoot } : {}),
              };
              const nextEnd: Point = {
                offset: end.offset - start.offset,
                path: targetPath,
                ...(pointRoot !== undefined ? { root: pointRoot } : {}),
              };
              const preservedRange = RangeApi.isBackward(at)
                ? { anchor: nextEnd, focus: nextStart }
                : { anchor: nextStart, focus: nextEnd };
              let changed = false;

              applyBuiltDocumentChange(editor, (builder, innerRoot) => {
                const step = builder.splitAndSetTextMarks(
                  innerRoot,
                  start.path,
                  start.offset,
                  end.offset,
                  newProperties,
                  properties
                );

                changed = !step.change.empty;
                return step;
              });
              if (changed && options.at == null) {
                withoutPlacement(editor, () => select(editor, preservedRange));
              }
            }

            return;
          }
        }
      }

      const rangeAnchor = createScopedAnchor(editor, at, {
        association: 'inward',
        deletion: 'nearest',
      });
      const [start, end] = RangeApi.edges(at);
      const splitMode = mode === 'lowest' ? 'lowest' : 'highest';
      const nodeMatch = getDefined(match);
      const refused = [start, end].map((point) => {
        const node = NodeApi.get(editor, point.path);

        return (
          isEdgeInsideText(node, point.path, [point]) &&
          nodeMatch(node, point.path) &&
          isSoleText(editor, point.path)
        );
      });
      const splitMatchAt =
        (point: Point, isRefused: boolean): NodeMatchPredicate =>
        (node, path) =>
          !(
            isRefused &&
            (splitMode === 'lowest'
              ? PathApi.isCommon(path, point.path)
              : PathApi.equals(path, point.path))
          ) && nodeMatch(node, path);
      const endAtEndOfNode = editorIsEnd(editor, end, end.path);
      if (!marks || !endAtEndOfNode) {
        splitNodesKeepingType(editor, {
          at: end,
          match: splitMatchAt(end, refused[1]),
          mode: splitMode,
          voids,
          always: !endAtEndOfNode,
        });
      }
      const startAtStartOfNode = editorIsStart(editor, start, start.path);
      if (!marks || !startAtStartOfNode) {
        splitNodesKeepingType(editor, {
          at: start,
          match: splitMatchAt(start, refused[0]),
          mode: splitMode,
          voids,
          always: !startAtStartOfNode,
        });
      }
      at = getDefined(rangeAnchor.release());

      if (RangeApi.isRange(at)) {
        splitEdges = RangeApi.edges(at);
        refusedEdges = splitEdges.filter((_, index) => refused[index]);
      }

      if (options.at == null) {
        const preserved = at;

        withoutPlacement(editor, () => select(editor, preserved));
      }
    }

    if (!compare) {
      compare = (prop, nodeProp) => prop !== nodeProp;
    }

    const updates: SetNodeUpdate[] = [];
    const directSinglePath =
      PathApi.isPath(at) && !optionMatch && !options.type && !marks;
    let nodeEntries: Iterable<readonly [Node, Path]>;

    if (directSinglePath) {
      const targetPath = at as Path;

      if (targetPath.length === 0) {
        nodeEntries = [];
      } else {
        let blockedByVoidAncestor = false;

        if (!voids && targetPath.length > 1) {
          const ancestorPath: number[] = [];

          for (let depth = 0; depth < targetPath.length - 1; depth += 1) {
            ancestorPath.push(targetPath[depth]);
            const [ancestor] = editorNode(editor, ancestorPath);

            if (NodeApi.isElement(ancestor) && schema.isVoid(ancestor)) {
              blockedByVoidAncestor = true;
              break;
            }
          }
        }
        nodeEntries = blockedByVoidAncestor
          ? []
          : [[editorNode(editor, targetPath)[0], targetPath]];
      }
    } else {
      nodeEntries = getNodes(editor, {
        at,
        match,
        mode,
        voids,
      });
    }

    for (const [node, path] of nodeEntries) {
      // You can't set properties on the editor node.
      if (path.length === 0) {
        continue;
      }
      if (
        splitEdges &&
        (isUntouchedEdgeText(editor, node, path, splitEdges) ||
          isEdgeInsideText(node, path, refusedEdges))
      ) {
        continue;
      }

      const { hasChanges, newProperties, properties } = diffNodeProps(
        node,
        path,
        compare
      );

      if (hasChanges) {
        if (NodeApi.isElement(node) && typeof newProperties.type === 'string') {
          refuseVetoedWrite(editor, {
            kind: 'retype',
            node,
            path,
            root,
            type: newProperties.type,
          });

          const changed = getEditorSchema(editor).elementForTypeChangeAt(
            node,
            newProperties.type,
            path,
            root
          );

          for (const [key, value] of Object.entries(
            NodeApi.extractProps(node)
          )) {
            if (
              key === 'type' ||
              Object.hasOwn(props, key) ||
              Object.hasOwn(changed, key)
            ) {
              continue;
            }
            properties[key] = value;
          }

          node.children.forEach((child, index) => {
            const kept = changed.children[index];

            if (kept === child || !NodeApi.isText(child)) return;

            const removedProperties = Object.fromEntries(
              Object.entries(NodeApi.extractProps(child)).filter(
                ([key]) => !Object.hasOwn(kept, key)
              )
            );

            if (Object.keys(removedProperties).length === 0) return;

            updates.push({
              path: path.concat(index),
              properties: removedProperties,
              newProperties: {},
            });
          });
        }
        updates.push({
          path,
          properties,
          newProperties,
        });
      }
    }

    if (updates.length > 0) {
      applyBuiltDocumentChange(editor, (builder, innerRoot) =>
        builder.setNodes(innerRoot, updates)
      );
    }
  });
}) as NodeMutationMethods['setNodes'];
