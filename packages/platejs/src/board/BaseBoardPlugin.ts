import {
  componentFacet,
  contributionFacet,
  definePlugin,
  domElementSpecFacet,
  draw,
  type Editor,
  editorOf,
  type ElementNode,
  elementOf,
  hasPlugin,
  htmlRule,
  InsertSlice,
  invariantFacet,
  isElementNode,
  markdownRule,
  type NodeJSON,
  nodeOf,
  override,
  type Plugin,
  type PluginHandle,
  type PluginNode,
  provide,
  renderStaticFacet,
  schemaContribution,
  selectionOf,
  type Slice,
  span,
  type Transaction,
  transferFacet,
} from '../core';
import { nanoid } from '../core/nanoid';
import { escapeHtmlAttr } from '../core/render-values';
import { selectionRoot } from '../core/tree-selection';
import { isBoardArrowEnd, isBoundArrowEnd } from './boardArrow.internal';
import {
  copyBoardMembers,
  withCarriedRootSlots,
  withFreshRootShapeIds,
} from './boardCopy.internal';
import {
  type BoardFramePlace,
  isBoardFramePlace,
  isBoardShapePlace,
} from './boardFrame.internal';
import {
  BOARD_SHAPES_SLOT,
  boardLocked,
  boardOwnerOf,
  resolveMemberTypes,
  boardRootChildren,
  boardRootEntries,
  collectNodeText,
  DEFAULT_BOARD_MEMBER_KEYS,
  getBoardMemberTypes,
  isBoardSize,
  isStackingKey,
} from './boardGeometry.internal';
import { createBoardHtmlCodec } from './boardHtml.internal';
import {
  boardMembersOf,
  boardSliceMembers,
  findUniqueShapeHolder,
  shapeIdOf,
} from './boardMember.internal';
import { boardInsertCopy, boardSlice } from './boardOperations';
import { boardTypesOf } from './boardTypes.internal';

export type { BoardArrowEnds } from './boardArrow.internal';

export type { BoardFramePlace, BoardShapePlace } from './boardFrame.internal';
export type {
  BoardPlace,
  BoardRestackDirection,
  BoardSize,
} from './boardGeometry.internal';
export type {
  BoardArrowEntry,
  BoardFrameEntry,
  BoardMemberEntry,
  BoardShapeEntry,
} from './boardMember.internal';

export type { BoardStrokePath } from './boardStroke.internal';
export { findUniqueShapeHolder };

/** Element node representing a board container block. */
export interface BoardElement extends ElementNode {
  readonly height?: number;
  readonly id?: string;
  readonly shapeId?: string;
  readonly type: string;
}

/** Configuration options for the board plugin. */
export interface BoardPluginOptions {
  readonly component?: unknown;
  readonly targetPlugins?: readonly unknown[];
  readonly [key: string]: unknown;
}

const defaultBoardOptions: BoardPluginOptions = {
  targetPlugins: undefined,
};

function remapShapeIdsInRoot(items: NodeJSON[]): NodeJSON[] {
  const ids = new Map<string, string>();
  for (const { shapeId } of items) {
    if (typeof shapeId === 'string' && shapeId) ids.set(shapeId, nanoid());
  }
  if (!ids.size) return items;
  return items.map((item) => {
    if (!isElementNode(item)) return item;
    const next = { ...item };
    if (typeof item.shapeId === 'string') {
      next.shapeId = ids.get(item.shapeId) ?? item.shapeId;
    }
    if (isBoardShapePlace(item.place) && 'frame' in item.place) {
      const frame = ids.get(item.place.frame);
      if (frame) next.place = { ...item.place, frame };
    }
    for (const side of ['start', 'end'] as const) {
      const end = item[side];
      if (!isBoardArrowEnd(end) || !isBoundArrowEnd(end)) continue;
      const shape = ids.get(end.shape);
      if (shape) next[side] = { ...end, shape };
    }
    return next;
  });
}
const boardSliceTransform = Object.freeze({
  beforeDuplicate: ({
    editor,
    nodes,
    parentPath,
    root,
    tx,
  }: {
    readonly editor: Editor;
    readonly nodes: readonly NodeJSON[];
    readonly parentPath: readonly number[];
    readonly root: string | undefined;
    readonly tx: Transaction;
  }) => {
    if (!root || parentPath.length || !hasPlugin(editor, 'board')) {
      return undefined;
    }
    const ids = nodes.flatMap(({ shapeId }) =>
      typeof shapeId === 'string' ? [shapeId] : []
    );
    if (ids.length !== nodes.length) return undefined;
    const slice = boardSlice(editor, ids);
    if (!slice) return undefined;
    const at = boardRootChildren(tx, root).length;
    return boardInsertCopy(tx, slice, { board: root })?.length ? [at] : false;
  },
  diffNodeId: (node: ElementNode) =>
    typeof node.shapeId === 'string' && node.shapeId
      ? `shapeId:${node.shapeId}`
      : null,
  onCopyRoot: remapShapeIdsInRoot,
  onMaxLengthTrim: (
    pairs: ReadonlyArray<readonly [NodeJSON, readonly NodeJSON[]]>,
    nodes: readonly NodeJSON[]
  ): readonly NodeJSON[] => {
    const incomplete = new Set<string>();
    for (const [orig, kept] of pairs) {
      if (
        isElementNode(orig) &&
        typeof orig.shapeId === 'string' &&
        (!kept.length ||
          collectNodeText(kept[0]).length < collectNodeText(orig).length)
      ) {
        incomplete.add(orig.shapeId);
      }
    }
    if (!incomplete.size) return nodes;
    return nodes.map((node) => {
      if (!isElementNode(node) || typeof node.shapeId !== 'string') return node;
      const copy = { ...node };
      for (const side of ['start', 'end'] as const) {
        const end = node[side];
        if (
          isBoardArrowEnd(end) &&
          isBoundArrowEnd(end) &&
          incomplete.has(end.shape)
        ) {
          copy[side] = { x: end.x, y: end.y };
        }
      }
      return copy;
    });
  },
  rootKeyPrefix: (
    key: string,
    rootNodes: readonly NodeJSON[],
    allocateId: () => string
  ) =>
    rootNodes.some((n) => isElementNode(n) && typeof n.shapeId === 'string')
      ? `${key}:${allocateId()}`
      : undefined,
});

/** Headless plugin for a board container block that owns a shapes content root. */
export const BoardPlugin: PluginNode & PluginHandle<BoardPluginOptions> =
  definePlugin<BoardPluginOptions>({
    build({ options }) {
      const configuredTargets =
        options.targetPlugins ?? DEFAULT_BOARD_MEMBER_KEYS;

      const items: Plugin[] = [
        schemaContribution(({ typeOf }) => {
          const members = resolveMemberTypes(configuredTargets, typeOf);
          const arrow = typeOf('boardArrow');
          const frame = typeOf('boardFrame');
          const boxes = members.filter((type) => type !== arrow);
          const placeTargets = boxes.filter((type) => type !== frame);
          return {
            element: {
              defaults: { height: 480 },
              properties: {
                height: {
                  kind: 'number',
                  validate: (value: unknown) =>
                    typeof value === 'number' &&
                    Number.isFinite(value) &&
                    value > 0,
                },
              },
              type: 'board',
              void: true,
            },
            properties: {
              ...(placeTargets.length > 0
                ? {
                    place: {
                      kind: 'json',
                      required: true,
                      targets: placeTargets,
                      validate: isBoardShapePlace,
                    },
                  }
                : {}),
              shapeId: {
                kind: 'string',
                targets: members,
              },
              size: {
                kind: 'json',
                required: true,
                targets: boxes,
                validate: isBoardSize,
              },
              zIndex: {
                kind: 'string',
                required: true,
                targets: members,
                validate: isStackingKey,
              },
            },
            roots: {
              [BOARD_SHAPES_SLOT]:
                members.length > 0 ? `(${members.join('|')})*` : 'block*',
            },
          };
        }, 'board'),
        provide(transferFacet, {
          allow: (operation, at, state) => {
            if (operation !== 'move' || !at) return true;
            const editor = editorOf(state);
            const { isShape } = boardSliceMembers(editor);
            for (const entry of state.doc.nodes(at)) {
              const node = entry[2];
              if (
                isElementNode(node) &&
                ((typeof node.shapeId === 'string' &&
                  node.shapeId.length > 0) ||
                  isShape(node))
              ) {
                return false;
              }
            }
            return true;
          },
          onCopy: (slice, state) => {
            const editor = editorOf(state);
            const resolvedTypes = boardTypesOf(editor).links();
            const { isShape } = boardSliceMembers(editor);
            const members = boardMembersOf(state, resolvedTypes);
            const sel = selectionOf(state);
            const keys = sel?.kind === 'node' ? sel.keys : [];
            const root = keys.length
              ? elementOf(state, keys[0])?.root
              : undefined;
            const picked = root
              ? keys.flatMap((key) => {
                  const node = nodeOf(state, key);
                  const entry = isShape(node)
                    ? members.member(shapeIdOf(node))
                    : null;
                  return entry?.root === root ? [entry] : [];
                })
              : [];
            const exported =
              root && picked.length === keys.length
                ? copyBoardMembers(
                    editor,
                    members,
                    resolvedTypes,
                    picked,
                    root,
                    slice
                  )
                : slice;
            return withCarriedRootSlots(
              exported,
              isShape,
              members.membersIn,
              members.arrowEnds,
              resolvedTypes
            );
          },
          onPaste: (slice, state) => {
            const editor = editorOf(state);
            const resolvedTypes = boardTypesOf(editor).links();
            const { isShape } = boardSliceMembers(editor);
            return withFreshRootShapeIds(slice, isShape, resolvedTypes);
          },
          pluginKey: 'board',
        }),
        provide(contributionFacet, {
          id: 'slice.transform',
          pluginKey: 'board',
          value: boardSliceTransform,
        }),
        provide(domElementSpecFacet, {
          renderer: (node) =>
            draw({
              attrs: {
                'data-board-id':
                  typeof node.id === 'string' ? node.id : undefined,
              },
              tag: 'div',
            }),
          type: 'board',
        }),
        provide(renderStaticFacet, {
          options,
          render: (node) => {
            const { id } = node as Record<string, unknown>;

            return `<div data-board-id="${escapeHtmlAttr(typeof id === 'string' ? id : '')}"></div>`;
          },
          type: 'board',
        }),
        htmlRule('board', createBoardHtmlCodec()),
        markdownRule('board', {
          encode: (context: unknown) => {
            const { contentRoot, encodeFlow, report } = context as {
              contentRoot: (slot: string) => readonly NodeJSON[] | undefined;
              encodeFlow: (children: readonly NodeJSON[]) => unknown[];
              report: (diagnostic: {
                action: 'dropped';
                kind: 'property';
                message: string;
                nodeType: string;
              }) => void;
            };
            // A board on its own, without the document it is from, has no shapes.
            return (contentRoot(BOARD_SHAPES_SLOT) ?? []).flatMap((shape) => {
              if (!isElementNode(shape)) return [];
              const dropped = Object.keys(shape)
                .filter(
                  (key) => key !== 'children' && key !== 'id' && key !== 'type'
                )
                .sort();
              if (dropped.length) {
                report({
                  action: 'dropped',
                  kind: 'property',
                  message: `Board Markdown omitted ${dropped.map((key) => `"${key}"`).join(', ')} of a "${shape.type}" shape.`,
                  nodeType: shape.type,
                });
              }
              return encodeFlow(shape.children);
            });
          },
        }),
        provide(invariantFacet, {
          check: (start, next, change) => {
            let editor: Editor | null = null;
            try {
              editor = editorOf(next);
            } catch {
              editor = null;
            }
            const frameType = editor
              ? boardTypesOf(editor).frame()
              : next.schema.nodes.boardFrame
                ? 'boardFrame'
                : undefined;
            const members = editor
              ? getBoardMemberTypes(editor)
              : DEFAULT_BOARD_MEMBER_KEYS.filter((k) =>
                  Boolean(next.schema.nodes[k])
                );
            const memberSet = new Set(members);
            const touchedRoots = new Set<string>();
            for (const step of change.steps) {
              if (step.kind === 'root') {
                touchedRoots.add(step.name);
              } else if ('range' in step) {
                const rangeRoot = selectionRoot(step.range);
                if (rangeRoot) touchedRoots.add(rangeRoot);
              } else if ('at' in step && step.at.root) {
                touchedRoots.add(step.at.root);
              }
            }

            for (const root of touchedRoots) {
              if (!memberSet.size) break;
              const nonFrames = new Set<string>();
              const parents = new Set<string>();
              const held = new Set<string>();
              const frames = new Map<string, BoardFramePlace>();
              for (const [key, , node] of boardRootEntries(next, root)) {
                if (!memberSet.has(node.type)) continue;
                const id = shapeIdOf(node);
                if (frameType && node.type === frameType) {
                  if (!isBoardFramePlace(node.place)) {
                    return 'board-parent-cycle';
                  }
                  frames.set(id, node.place);
                  continue;
                }
                if (id) nonFrames.add(id);
                const { place } = node;
                if (!isBoardShapePlace(place) || !('frame' in place)) continue;
                parents.add(place.frame);
                if (editor && frameType && boardLocked(editor, key, next)) {
                  held.add(place.frame);
                }
              }
              for (const id of parents) {
                if (nonFrames.has(id)) return 'board-parent-cycle';
              }
              if (!held.size) continue;
              for (const entry of boardRootEntries(start, root)) {
                const node = entry[2];
                const id = shapeIdOf(node);
                if (
                  node.type !== frameType ||
                  !held.has(id) ||
                  !isBoardFramePlace(node.place)
                ) {
                  continue;
                }
                const moved = frames.get(id);
                if (
                  !moved ||
                  moved.origin.x !== node.place.origin.x ||
                  moved.origin.y !== node.place.origin.y
                ) {
                  return 'block-locked';
                }
              }
            }
            for (const step of change.steps) {
              if (step.kind === 'wrap') {
                for (const entry of start.doc.nodes(step.range)) {
                  const node = entry[2];
                  if (isElementNode(node) && node.type === 'board') {
                    return 'board-cannot-wrap';
                  }
                }
                continue;
              }
              if (step.kind !== 'props') continue;
              const nextType = step.set.type;
              if (typeof nextType !== 'string') continue;
              let prevNode: NodeJSON | null = null;
              for (const [, at, node] of start.doc.nodes(
                span(step.at.pos, step.at.pos + 1, step.at.root)
              )) {
                if (at.pos === step.at.pos) {
                  prevNode = node;
                  break;
                }
              }
              if (!isElementNode(prevNode)) continue;
              if (prevNode.type === 'board' && nextType !== 'board') {
                return 'board-type-immutable';
              }
              if (
                step.at.root &&
                memberSet.has(prevNode.type) &&
                !memberSet.has(nextType)
              ) {
                return 'invalid-board-member';
              }
            }
            return null;
          },
          pluginKey: 'board',
        }),
        override(InsertSlice, ({ input, next, tx }) => {
          const ed = editorOf(tx);
          const resolvedTypes = boardTypesOf(ed).links();
          const { isShape, shapesOf } = boardSliceMembers(ed);
          const slice: Slice = input;
          if (shapesOf(slice)) {
            const sel = selectionOf(tx);
            const key = sel?.kind === 'node' ? sel.keys[0] : undefined;
            const selected =
              key && sel?.kind === 'node' && sel.keys.length === 1
                ? nodeOf(tx, key)
                : undefined;
            const boardRoot =
              isElementNode(selected) && selected.type === 'board'
                ? selected.childRoots?.[BOARD_SHAPES_SLOT]
                : key
                  ? elementOf(tx, key)?.root
                  : sel?.kind === 'text'
                    ? selectionRoot(sel.range)
                    : undefined;
            if (boardRoot && boardOwnerOf(tx.state, boardRoot)) {
              return !!boardInsertCopy(tx, slice, { board: boardRoot });
            }
          }

          if (slice.value.roots) {
            const invalidBoard = (node: NodeJSON): boolean => {
              if (!isElementNode(node)) return false;
              if (node.type !== 'board') {
                return node.children.some(invalidBoard);
              }
              const root = node.childRoots?.[BOARD_SHAPES_SLOT];
              if (
                !root ||
                !slice.value.roots ||
                !Object.hasOwn(slice.value.roots, root)
              ) {
                return true;
              }
              return slice.value.roots[root].some((member) => !isShape(member));
            };
            if (slice.value.children.some(invalidBoard)) return false;
            const freshened = withFreshRootShapeIds(
              slice,
              isShape,
              resolvedTypes
            );

            if (freshened !== slice) {
              return next(freshened);
            }
          }

          return next();
        }),
      ];

      if (options.component != null) {
        items.push(
          provide(componentFacet, {
            component: options.component,
            type: 'board',
          })
        );
      }

      return items;
    },
    key: 'board',
    options: defaultBoardOptions,
  });
