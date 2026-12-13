import { createScopedAnchor } from '../core/anchor';
import { getEditorRuntimeOwner, getEditorSchema } from '../core/editor-runtime';
import {
  isBlock as editorIsBlock,
  isEnd as editorIsEnd,
  isInline as editorIsInline,
  isStart as editorIsStart,
  point as editorPoint,
  unhangRange as editorUnhangRange,
  void as editorVoid,
} from '../core/editor-static-api';
import { isBuildingTransactionSpec } from '../core/owner-store';
import { getCompiledEditorSchema } from '../core/plugin-registry';
import { getReadProjectionLane } from '../core/projection-index';
import { findLiveNodeKeys } from '../core/state-snapshots';
import { runEditorTransaction } from '../core/transaction-runner';
import { applyBuiltDocumentChange } from '../core/transaction-step';
import { nodes as getNodes } from '../editor/nodes';
import {
  type Descendant,
  type Location,
  LocationApi,
  type Node,
  type NodeKey,
  NodeApi,
  type NodeTypeSelector,
  PathApi,
  RangeApi,
  SelectionApi,
} from '../interfaces';
import type { AnyEditor } from '../interfaces/editor';
import type {
  NodeInsertNodesOptions,
  NodeMutationMethods,
} from '../interfaces/transforms/node';
import { getDefined } from '../internal/get-defined';
import { select as selectSelection } from '../transforms-selection/select';
import { removeText } from '../transforms-text/delete-text';
import { readGridCell } from '../transforms-text/delete-text-grid';
import { getDefaultInsertLocation } from '../utils';
import {
  getNodeKeyForNode,
  hasOtherProjectionLaneKey,
  mintNodeKeys,
  setNodeKey,
  settleDeferredNodeKeys,
} from '../utils/node-keys';
import { normalizeNodeMatch } from '../utils/node-match';
import { dividesTextCell, splitNodes } from './split-nodes';

type InsertedNode = {
  children: readonly InsertedNode[];
  kind: 'copy' | 'fresh' | 'move';
  source: Descendant;
};

const planInsertedNodes = (
  editor: AnyEditor,
  nodes: readonly Descendant[]
): readonly InsertedNode[] => {
  const owner = getEditorRuntimeOwner(editor);
  const lane = getReadProjectionLane(owner);
  const nodeKeys = new Map<Descendant, NodeKey | null>();
  const otherLaneNodes = new Set<Descendant>();
  const collectKeys = (node: Descendant) => {
    const nodeKey = getNodeKeyForNode(node, owner, lane);

    nodeKeys.set(node, nodeKey);
    if (nodeKey === null && hasOtherProjectionLaneKey(node, owner, lane)) {
      otherLaneNodes.add(node);
    } else {
      otherLaneNodes.delete(node);
    }
    if (NodeApi.isElement(node)) node.children.forEach(collectKeys);
  };
  const hasUnkeyed = () => {
    for (const [node, nodeKey] of nodeKeys) {
      if (nodeKey === null && !otherLaneNodes.has(node)) return true;
    }
    return false;
  };

  nodes.forEach(collectKeys);
  if (hasUnkeyed() && settleDeferredNodeKeys(owner) > 0) {
    nodes.forEach(collectKeys);
  }
  const live = findLiveNodeKeys(
    owner,
    [...nodeKeys.values()].filter((nodeKey) => nodeKey !== null)
  );
  const placed = new Set<Descendant | NodeKey>();
  const plan = (source: Descendant): InsertedNode => {
    const nodeKey = nodeKeys.get(source) ?? null;
    const fromOtherLane = otherLaneNodes.has(source);
    const identity = nodeKey ?? source;
    const placedBefore = placed.has(identity);
    const heldElsewhere = nodeKey !== null && live.has(nodeKey);

    placed.add(identity);

    return {
      children: NodeApi.isElement(source) ? source.children.map(plan) : [],
      kind:
        fromOtherLane || placedBefore || heldElsewhere
          ? 'copy'
          : nodeKey
            ? 'move'
            : 'fresh',
      source,
    };
  };

  return nodes.map(plan);
};

const keyInsertedNodes = (
  editor: AnyEditor,
  plans: readonly InsertedNode[]
): readonly Descendant[] => {
  const owner = getEditorRuntimeOwner(editor);
  const lane = getReadProjectionLane(owner);
  const fresh: Descendant[] = [];
  const collect = (inserted: InsertedNode) => {
    if (inserted.kind === 'fresh') fresh.push(inserted.source);
    inserted.children.forEach(collect);
  };

  plans.forEach(collect);
  mintNodeKeys(
    fresh,
    owner,
    isBuildingTransactionSpec(editor) ? 'prepared' : 'live',
    lane
  );

  const compiled = getCompiledEditorSchema(editor);
  const reservedIdKey =
    typeof compiled.reservedElementId?.key === 'string'
      ? compiled.reservedElementId.key
      : undefined;
  const toPlaced = (inserted: InsertedNode): Descendant => {
    const { source } = inserted;
    const children = inserted.children.map(toPlaced);
    const keeps = inserted.kind !== 'copy';
    const needsId =
      reservedIdKey !== undefined &&
      NodeApi.isElement(source) &&
      !Object.hasOwn(source, reservedIdKey);

    if (
      keeps &&
      !needsId &&
      children.every(
        (child, index) => child === inserted.children[index].source
      )
    ) {
      return source;
    }

    const standIn: Descendant = NodeApi.isElement(source)
      ? {
          ...source,
          ...(needsId
            ? { [reservedIdKey]: compiled.elementIdMint.next() }
            : {}),
          children,
        }
      : { ...source };

    if (keeps) {
      setNodeKey(
        standIn,
        owner,
        getDefined(getNodeKeyForNode(source, owner, lane)),
        lane
      );
    }

    return standIn;
  };

  return plans.map(toPlaced);
};

const insertNodesRuntime = (
  editor: AnyEditor,
  nodes: Descendant | readonly Descendant[],
  options: NodeInsertNodesOptions<Node, NodeTypeSelector | undefined> = {}
) => {
  runEditorTransaction(editor, (tx) => {
    const { hanging = false, voids = false, mode = 'lowest' } = options;
    let at: Location | undefined = options.at;
    let { select } = options;
    let match = normalizeNodeMatch(options.split?.type, options.split?.match);

    const nextNodes = (
      Array.isArray(nodes) ? nodes : [nodes]
    ) as readonly Descendant[];

    if (nextNodes.length === 0) {
      return;
    }

    const [node] = nextNodes;

    if (!at) {
      const target = tx.resolveTarget();
      if (SelectionApi.isNode(target)) return;
      if (target) {
        at = target;
      }
      if (!at && tx.getModelSelection() == null) {
        at = getDefaultInsertLocation(editor);
      }
      if (!at) {
        return;
      }
      if (select !== false) {
        select = true;
      }
    }

    if (select == null) {
      select = false;
    }

    if (LocationApi.isRange(at) && !hanging) {
      at = editorUnhangRange(editor, at, { voids });
    }

    if (
      match == null &&
      NodeApi.isElement(node) &&
      !getEditorSchema(editor).isInline(node) &&
      !LocationApi.isPath(at) &&
      dividesTextCell(editor, at, { mode })
    ) {
      return;
    }

    if (LocationApi.isRange(at)) {
      if (RangeApi.isCollapsed(at)) {
        at = at.anchor;
      } else {
        const [, end] = RangeApi.edges(at);
        const endInGridCell = readGridCell(editor, end.path) !== null;
        const pointAnchor = createScopedAnchor(editor, end, {
          association: 'forward',
          deletion: 'nearest',
        });
        const removal = removeText(editor, { at, writes: true });
        const preservedEnd = pointAnchor.release();

        if (!removal) return;

        const landing =
          removal.kind === 'grid'
            ? removal.landing
            : endInGridCell &&
                removal.landing &&
                readGridCell(editor, removal.landing.path) === null
              ? removal.landing
              : getDefined(preservedEnd);

        if (!landing) return;
        at = landing;
      }
    }

    if (LocationApi.isPoint(at)) {
      if (match == null) {
        if (NodeApi.isText(node)) {
          match = (n) => NodeApi.isText(n);
        } else if (
          NodeApi.isElement(node) &&
          getEditorSchema(editor).isInline(node)
        ) {
          match = (n) =>
            NodeApi.isText(n) ||
            (NodeApi.isElement(n) && editorIsInline(editor, n));
        } else {
          match = (n) => NodeApi.isElement(n) && editorIsBlock(editor, n);
        }
      }

      const [entry] = getNodes(editor, {
        at: at.path,
        match,
        mode,
        voids,
      });

      if (!entry) {
        return;
      }

      const [, matchPath] = entry;
      // splitNodes keeps the left half at matchPath, and at an inline edge the
      // point stays in that left half, so placement comes from the original point.
      const isBefore =
        editorIsStart(editor, at, matchPath) &&
        !editorIsEnd(editor, at, matchPath);
      splitNodes(editor, { at, match, mode, voids });

      at = isBefore ? matchPath : PathApi.next(matchPath);
    }

    if (LocationApi.isPath(at) && at.length === 0) {
      throw new Error('Cannot insert into the editor root.');
    }

    const parentPath = PathApi.parent(at);
    let index = getDefined(at.at(-1));

    if (!voids && editorVoid(editor, { at: parentPath })) {
      return;
    }

    const inserted = keyInsertedNodes(
      editor,
      planInsertedNodes(editor, nextNodes)
    );

    applyBuiltDocumentChange(
      editor,
      (builder, root) =>
        builder.replaceChildren(root, parentPath, index, 0, inserted),
      {
        nodeKeyTransfers: inserted.map((source, offset) => ({
          path: parentPath.concat(index + offset),
          source,
        })),
      }
    );
    index += nextNodes.length;
    at = parentPath.concat(index - 1);

    if (select) {
      const point = editorPoint(editor, at, { edge: 'end' });

      if (point) {
        selectSelection(editor, point);
      }
    }
  });
};

export const insertNodes =
  insertNodesRuntime as NodeMutationMethods<any>['insertNodes'];
