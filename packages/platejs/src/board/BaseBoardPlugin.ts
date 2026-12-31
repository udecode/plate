import {
  componentFacet,
  contributionFacet,
  definePlugin,
  domElementSpecFacet,
  draw,
  type Editor,
  editorOf,
  type EditorState,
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
import { escapeHtmlAttr } from '../core/render-values';
import { selectionRoot } from '../core/tree-selection';
import { BoardArrowPlugin } from './BaseBoardArrowPlugin';
import { BoardFramePlugin } from './BaseBoardFramePlugin';
import { BoardGeoPlugin } from './BaseBoardGeoPlugin';
import { BoardImagePlugin } from './BaseBoardImagePlugin';
import { BoardNotePlugin } from './BaseBoardNotePlugin';
import { BoardStrokePlugin } from './BaseBoardStrokePlugin';
import { BoardTextPlugin } from './BaseBoardTextPlugin';
import {
  shapeIdOf,
  withCarriedRootSlots,
  withFreshRootShapeIds,
  withSliceContent,
  withSourcePaintOrder,
} from './boardCopy.internal';
import { isBoardFramePlace, isBoardShapePlace } from './boardFrame.internal';
import {
  BOARD_SHAPES_SLOT,
  boardRootChildren,
  boardRootEntries,
  collectNodeText,
  DEFAULT_BOARD_MEMBER_KEYS,
  getBoardMemberTypes,
  isBoardSize,
  isStackingKey,
  resolveBoardTarget,
} from './boardGeometry.internal';
import { createBoardHtmlCodec } from './boardHtml.internal';
import { boardMembersOf, findUniqueShapeHolder } from './boardMember.internal';
import { boardInsertCopy, boardShape, boardSlice } from './boardOperations';
import { boardSliceMembers } from './boardShape.internal';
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

export { boardShapeInsert, defineBoardShape } from './boardShape.internal';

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

const DEFAULT_BOARD_MEMBER_TYPES: ReadonlySet<string> = new Set([
  'boardArrow',
  'boardFrame',
  'boardGeo',
  'boardImage',
  'boardNote',
  'boardStroke',
  'boardText',
]);

function remapShapeIdsInRoot(items: NodeJSON[]): NodeJSON[] {
  const shapeIdMap = new Map<string, string>();
  let seq = 0;
  for (const item of items) {
    if (!isElementNode(item)) continue;
    const rawSid = (item as Readonly<Record<string, unknown>>).shapeId;
    if (typeof rawSid === 'string' && rawSid.length > 0) {
      seq += 1;
      const fresh = `${rawSid}_${Date.now().toString(36)}_${seq}_${Math.random().toString(36).slice(2, 6)}`;
      shapeIdMap.set(rawSid, fresh);
    }
  }
  if (shapeIdMap.size === 0) return items;
  return items.map((item) => {
    if (!isElementNode(item)) return item;
    let next: ElementNode = item;
    const id = typeof item.shapeId === 'string' && shapeIdMap.get(item.shapeId);
    if (id) next = { ...item, shapeId: id };
    for (const key of ['place', 'start', 'end'] as const) {
      const target = item[key];
      if (!target || typeof target !== 'object' || Array.isArray(target)) {
        continue;
      }
      const field = key === 'place' ? 'frame' : 'shape';
      const targetRecord = target as Readonly<Record<string, unknown>>;
      const ref = targetRecord[field];
      const mapped = typeof ref === 'string' && shapeIdMap.get(ref);
      if (mapped) {
        next = {
          ...next,
          [key]: { ...targetRecord, [field]: mapped },
        } as ElementNode;
      }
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
    if (
      !root ||
      parentPath.length ||
      !nodes.every((n) => typeof (n as ElementNode).shapeId === 'string')
    ) {
      return undefined;
    }
    if (!hasPlugin(editor, 'board')) return undefined;
    const slice = boardSlice(
      editor,
      nodes.flatMap((n) => {
        const id = (n as ElementNode).shapeId;
        return typeof id === 'string' ? [id] : [];
      })
    );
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
      const copy: Record<string, unknown> = { ...node };
      for (const k of ['start', 'end'] as const) {
        const e = node[k];
        if (
          e &&
          typeof e === 'object' &&
          typeof (e as Record<string, unknown>).shape === 'string' &&
          incomplete.has((e as Record<string, unknown>).shape as string) &&
          'x' in e &&
          'y' in e
        ) {
          copy[k] = {
            x: (e as Record<string, unknown>).x,
            y: (e as Record<string, unknown>).y,
          };
        }
      }
      return copy as ElementNode;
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

const isBoardMemberNode = (
  node: NodeJSON | undefined,
  memberTypes: ReadonlySet<string> = DEFAULT_BOARD_MEMBER_TYPES
): boolean =>
  !!node &&
  isElementNode(node) &&
  (memberTypes.has(node.type) ||
    (typeof node.shapeId === 'string' && node.shapeId.length > 0));

const hasOwnedBoardRoot = (state: EditorState, targetRoot: string): boolean => {
  const checkRoot = (root?: string): boolean => {
    const size = state.doc.size(root);
    if (size <= 0) return false;
    for (const entry of state.doc.nodes(span(0, size, root))) {
      const node = entry[2];
      if (
        isElementNode(node) &&
        node.type === 'board' &&
        node.childRoots?.[BOARD_SHAPES_SLOT] === targetRoot
      ) {
        return true;
      }
    }
    return false;
  };
  if (checkRoot(undefined)) return true;
  for (const root of state.doc.roots()) {
    if (checkRoot(root)) return true;
  }
  return false;
};

const boardShapePlugins = [
  BoardNotePlugin,
  BoardTextPlugin,
  BoardGeoPlugin,
  BoardImagePlugin,
  BoardArrowPlugin,
  BoardFramePlugin,
  BoardStrokePlugin,
];

/**
 * A board: a void block that owns one content root (`shapes`), whose top-level
 * blocks are its shapes. Each shape holds a document-wide unique `shapeId` and
 * paints by its `zIndex`, a fractional key.
 */
export const BoardPlugin: PluginNode & PluginHandle<BoardPluginOptions> =
  definePlugin<BoardPluginOptions>({
    build({ options }) {
      const configuredTargets = options.targetPlugins ?? boardShapePlugins;

      const items: Plugin[] = [
        schemaContribution(({ typeOf }) => {
          const members = configuredTargets.flatMap(
            (target) =>
              typeOf(
                typeof target === 'string'
                  ? target
                  : (target as { readonly key: string }).key
              ) ?? []
          );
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
            const memberSet = new Set(getBoardMemberTypes(editor));
            for (const entry of state.doc.nodes(at)) {
              const node = entry[2];
              if (isBoardMemberNode(node, memberSet)) return false;
            }
            return true;
          },
          onCopy: (slice, state) => {
            const editor = editorOf(state);
            const types = boardTypesOf(editor);
            const resolvedTypes = {
              arrow: types.arrow(),
              frame: types.frame(),
            };
            const memberTypeSet = new Set(getBoardMemberTypes(editor));
            const isShape = (node: NodeJSON | undefined): node is ElementNode =>
              !!node && isElementNode(node) && memberTypeSet.has(node.type);

            const members = boardMembersOf(state, resolvedTypes);
            const sel = selectionOf(state);
            let exported = slice;

            if (sel?.kind === 'node' && sel.keys.length > 0) {
              const firstBlock = elementOf(state, sel.keys[0]);
              const selRoot = firstBlock?.root;
              if (selRoot) {
                const picked = sel.keys.flatMap((key) => {
                  const node = nodeOf(state, key);
                  if (!node || !isShape(node)) return [];
                  const entry = members.member(shapeIdOf(node));
                  return entry && entry.root === selRoot ? [entry] : [];
                });

                if (picked.length > 0 && picked.length === sel.keys.length) {
                  const frames = new Set(
                    picked.flatMap((m) => (m.kind === 'frame' ? [m.id] : []))
                  );
                  const pickedIds = new Set(picked.map(({ id }) => id));
                  const held =
                    frames.size > 0
                      ? members
                          .membersIn(selRoot)
                          .filter(
                            (m) =>
                              m.kind === 'shape' &&
                              m.frame !== undefined &&
                              frames.has(m.frame) &&
                              !pickedIds.has(m.id)
                          )
                      : [];
                  const sources =
                    held.length > 0
                      ? [...picked, ...held].toSorted(
                          (a, b) => a.path[0] - b.path[0]
                        )
                      : picked;
                  const nodes = sources.map(({ node }) => node);

                  exported = withSourcePaintOrder(
                    withSliceContent(exported, nodes),
                    nodes,
                    sources,
                    members.arrowEnds,
                    resolvedTypes
                  );
                }
              }
            }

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
            const types = boardTypesOf(editor);
            const resolvedTypes = {
              arrow: types.arrow(),
              frame: types.frame(),
            };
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

            if (touchedRoots.size > 0 && memberSet.size > 0) {
              const checkLocks =
                frameType !== undefined &&
                editor !== null &&
                hasPlugin(editor, 'lock');

              for (const root of touchedRoots) {
                const afterNodes = boardRootEntries(next, root)
                  .map((entry) => entry[2])
                  .filter((node) => memberSet.has(node.type));
                if (afterNodes.length === 0) continue;

                const nonFrameIds = new Set<string>();
                for (const node of afterNodes) {
                  if (frameType && node.type === frameType) {
                    if (!isBoardFramePlace(node.place)) {
                      return 'board-parent-cycle';
                    }
                    continue;
                  }
                  const id = shapeIdOf(node);
                  if (id) nonFrameIds.add(id);
                }
                for (const node of afterNodes) {
                  if (frameType && node.type === frameType) continue;
                  if (
                    isBoardShapePlace(node.place) &&
                    'frame' in node.place &&
                    (node.place.frame === shapeIdOf(node) ||
                      nonFrameIds.has(node.place.frame))
                  ) {
                    return 'board-parent-cycle';
                  }
                }

                if (checkLocks) {
                  const held = new Set<string>();
                  for (const node of afterNodes) {
                    if (
                      node.locked === true &&
                      isBoardShapePlace(node.place) &&
                      'frame' in node.place
                    ) {
                      held.add(node.place.frame);
                    }
                  }
                  if (held.size > 0) {
                    const beforeNodes = boardRootEntries(start, root)
                      .map((entry) => entry[2])
                      .filter((node) => memberSet.has(node.type));
                    for (const node of beforeNodes) {
                      if (
                        node.type !== frameType ||
                        !held.has(shapeIdOf(node)) ||
                        !isBoardFramePlace(node.place)
                      ) {
                        continue;
                      }
                      const updated = afterNodes.find(
                        (child) =>
                          child.type === frameType &&
                          child.shapeId === node.shapeId
                      );
                      if (
                        !updated ||
                        !isBoardFramePlace(updated.place) ||
                        updated.place.origin.x !== node.place.origin.x ||
                        updated.place.origin.y !== node.place.origin.y
                      ) {
                        return 'block-locked';
                      }
                    }
                  }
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
                members.includes(prevNode.type) &&
                !members.includes(nextType)
              ) {
                return 'invalid-board-member';
              }
            }
            return null;
          },
          pluginKey: 'board',
        }),
        override(InsertSlice, ({ input, next, tx }) => {
          const { editor: ed } = resolveBoardTarget(tx);
          const types = boardTypesOf(ed);
          const resolvedTypes = { arrow: types.arrow(), frame: types.frame() };
          const { isShape, shapesOf } = boardSliceMembers(ed);
          const slice: Slice = input;
          const shapes = shapesOf(slice);

          if (shapes) {
            const sel = selectionOf(tx);
            const resolveBoardRoot = (): string | undefined => {
              if (sel?.kind === 'node' && sel.keys.length === 1) {
                const selected = nodeOf(tx, sel.keys[0]);
                if (isElementNode(selected) && selected.type === 'board') {
                  return selected.childRoots?.[BOARD_SHAPES_SLOT];
                }
                if (selected && isShape(selected)) {
                  return boardShape(tx, shapeIdOf(selected))?.root;
                }
              }
              if (sel?.kind === 'text') return selectionRoot(sel.range);
              if (sel?.kind === 'node' && sel.keys[0]) {
                return elementOf(tx, sel.keys[0])?.root;
              }
              return undefined;
            };
            const boardRoot = resolveBoardRoot();
            if (boardRoot && hasOwnedBoardRoot(tx.state, boardRoot)) {
              boardInsertCopy(tx, slice, { board: boardRoot });
              return true;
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
