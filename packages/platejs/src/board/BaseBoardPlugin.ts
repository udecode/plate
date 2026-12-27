import {
  componentFacet,
  type ContentSlice,
  contentSliceFromJSON,
  contributionFacet,
  type Descendant,
  domElementSpecFacet,
  type Editor,
  type ElementNode,
  hasPlugin,
  htmlRule,
  InsertData,
  invariantFacet,
  isElementNode,
  markdownRule,
  nodeGet,
  nodesGet,
  nodeWriteVeto,
  override,
  type Path,
  type Plugin,
  type PluginHandle,
  type PluginNode,
  provide,
  readClipboardSlice,
  renderStaticFacet,
  ReplaceSlice,
  rootGet,
  rootsGet,
  schemaContribution,
  selectionGet,
  selectionRoot,
  sliceExportFacet,
  type Transaction,
  transferVeto,
} from '../core';
import { htmlParseSlice } from '../core/api-html';
import { nanoid } from '../core/nanoid';
import { collectNodeText } from '../core/node-query';
import { defineBuiltinPlugin } from '../core/plugin';
import { escapeHtmlAttr } from '../core/render-values';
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
  getBoardMemberTypes,
  isBoardSize,
  isStackingKey,
  resolveBoardTarget,
} from './boardGeometry.internal';
import { createBoardHtmlCodec } from './boardHtml.internal';
import { findBoardRootParentCycle } from './boardLwwSync';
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

type TransferVetoLikeInput = Readonly<{
  intent?: string;
  payload?: Readonly<{ kind?: string; nodes?: readonly Descendant[] }>;
}>;

function remapShapeIdsInRoot(items: Descendant[]): Descendant[] {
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
      const ref = (target as Readonly<Record<string, unknown>>)[field];
      const mapped = typeof ref === 'string' && shapeIdMap.get(ref);
      if (mapped) next = { ...next, [key]: { ...target, [field]: mapped } };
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
    readonly nodes: readonly Descendant[];
    readonly parentPath: Path;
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
      nodes.map((n) => String((n as ElementNode).shapeId))
    );
    if (!slice) return undefined;
    const at = (rootGet(tx, root) ?? []).length;
    return boardInsertCopy(tx, slice, { board: root })?.length ? [at] : false;
  },
  diffNodeId: (node: ElementNode) =>
    typeof node.shapeId === 'string' && node.shapeId
      ? `shapeId:${node.shapeId}`
      : null,
  onCopyRoot: remapShapeIdsInRoot,
  onMaxLengthTrim: (
    pairs: ReadonlyArray<readonly [Descendant, readonly Descendant[]]>,
    nodes: readonly Descendant[]
  ): readonly Descendant[] => {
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
    rootNodes: readonly Descendant[],
    allocateId: () => string
  ) =>
    rootNodes.some((n) => isElementNode(n) && typeof n.shapeId === 'string')
      ? `${key}:${allocateId()}`
      : undefined,
});

type NodeWriteVetoLikeInput = Readonly<{
  kind?: string;
  node?: Descendant;
  type?: string;
}>;

const isBoardMemberNode = (
  node: Descendant | undefined,
  memberTypes: ReadonlySet<string> = DEFAULT_BOARD_MEMBER_TYPES
): boolean =>
  !!node &&
  isElementNode(node) &&
  (memberTypes.has(node.type) ||
    (typeof node.shapeId === 'string' && node.shapeId.length > 0));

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
  defineBuiltinPlugin<BoardPluginOptions>({
    build({ options }) {
      const configuredTargets = options.targetPlugins ?? boardShapePlugins;
      const configuredMemberKeys = new Set(
        configuredTargets.flatMap((target) => {
          const key =
            typeof target === 'string'
              ? target
              : (target as { readonly key?: string })?.key;
          return key ? [key] : [];
        })
      );

      const moveTouchesShape = (
        input: TransferVetoLikeInput,
        ed?: Editor
      ): boolean => {
        if (
          input.intent !== 'move' ||
          input.payload?.kind !== 'nodes' ||
          !Array.isArray(input.payload.nodes)
        ) {
          return false;
        }
        const memberSet = ed
          ? new Set(getBoardMemberTypes(ed))
          : configuredMemberKeys;
        return input.payload.nodes.some((node) =>
          isBoardMemberNode(node, memberSet)
        );
      };

      const vetoBoardWrite = (write: NodeWriteVetoLikeInput): boolean =>
        !!write.node &&
        isElementNode(write.node) &&
        (write.node.type === 'board' ||
          (write.kind === 'retype' &&
            isBoardMemberNode(write.node, configuredMemberKeys) &&
            typeof write.type === 'string' &&
            !configuredMemberKeys.has(write.type) &&
            !DEFAULT_BOARD_MEMBER_TYPES.has(write.type)));

      const items: Plugin[] = [
        schemaContribution(
          ({
            plugins,
          }: {
            plugins: { targetType: (key: string) => string | undefined };
          }) => {
            const members = configuredTargets.flatMap(
              (target) =>
                plugins.targetType(
                  typeof target === 'string'
                    ? target
                    : (target as { readonly key: string }).key
                ) ?? []
            );
            const arrow = plugins.targetType('boardArrow');
            const frame = plugins.targetType('boardFrame');
            const boxes = members.filter((type) => type !== arrow);
            const property = (types: readonly string[], value: unknown) => ({
              placement: 'element',
              target: { kind: 'types', types },
              typeChange: 'preserve-if-allowed',
              value,
            });
            return {
              element: {
                contentRoots: {
                  [BOARD_SHAPES_SLOT]: {
                    content: {
                      allowed: { kind: 'types', types: members },
                      min: 0,
                    },
                    ownership: 'exclusive',
                    structure: { kind: 'set' },
                  },
                },
                properties: {
                  height: {
                    default: 480,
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
                place: property(
                  boxes.filter((type) => type !== frame),
                  {
                    kind: 'json',
                    required: true,
                    validate: isBoardShapePlace,
                    validationVersion: 2,
                  }
                ),
                ...(frame && members.includes(frame)
                  ? {
                      framePlace: {
                        ...property([frame], {
                          kind: 'json',
                          required: true,
                          validate: isBoardFramePlace,
                          validationVersion: 1,
                        }),
                        key: 'place',
                      },
                    }
                  : {}),
                shapeId: {
                  ...property(members, { kind: 'string', generate: nanoid }),
                  landing: 'preserve',
                  role: 'metadata',
                  unique: true,
                },
                size: property(boxes, {
                  kind: 'json',
                  required: true,
                  validate: isBoardSize,
                  validationVersion: 1,
                }),
                zIndex: property(members, {
                  kind: 'string',
                  required: true,
                  validate: isStackingKey,
                  validationVersion: 1,
                }),
              },
            };
          },
          'board'
        ),
        transferVeto.of(moveTouchesShape),
        nodeWriteVeto.of(vetoBoardWrite),
        provide(contributionFacet, {
          id: 'slice.transform',
          pluginKey: 'board',
          value: boardSliceTransform,
        }),
        provide(domElementSpecFacet, {
          renderer: () => ({
            foreignSurface: 'foreign-widget',
            tag: 'div',
            void: true,
            widget: true,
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
              contentRoot: (slot: string) => readonly Descendant[];
              encodeFlow: (children: readonly Descendant[]) => unknown[];
              report: (diagnostic: {
                action: 'dropped';
                kind: 'property';
                message: string;
                nodeType: string;
              }) => void;
            };
            return contentRoot(BOARD_SHAPES_SLOT).flatMap((shape) => {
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
        provide(sliceExportFacet, ({ editor, next }) => {
          const base = next() as ContentSlice | undefined;

          if (!base || typeof base !== 'object') return base;
          const types = boardTypesOf(editor);
          const resolvedTypes = { arrow: types.arrow(), frame: types.frame() };
          const memberTypeSet = new Set(getBoardMemberTypes(editor));
          const isShape = (node: Descendant | undefined): node is ElementNode =>
            !!node && isElementNode(node) && memberTypeSet.has(node.type);

          const members = boardMembersOf(editor, resolvedTypes);
          const sel = selectionGet(editor);
          let exported = contentSliceFromJSON(base);

          if (sel?.kind === 'node' && sel.root) {
            const rootNodes = rootGet(editor, sel.root) ?? [];
            const pickedNodes = sel.paths
              .map((p) => (p.length === 1 ? rootNodes[p[0]] : undefined))
              .filter((n): n is ElementNode => isShape(n));
            const picked = pickedNodes.flatMap((node) => {
              const entry = members.member(shapeIdOf(node));

              return entry && entry.root === sel.root ? [entry] : [];
            });

            if (picked.length > 0 && picked.length === sel.paths.length) {
              const frames = new Set(
                picked.flatMap((m) => (m.kind === 'frame' ? [m.id] : []))
              );
              const pickedIds = new Set(picked.map(({ id }) => id));
              const held =
                frames.size > 0
                  ? members
                      .membersIn(sel.root)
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

          return withCarriedRootSlots(
            exported,
            isShape,
            members.membersIn,
            members.arrowEnds,
            resolvedTypes
          );
        }),
        provide(invariantFacet, {
          check: (ctx) => {
            if (!Array.isArray(ctx.steps)) return true;
            const frameType = boardTypesOf(ctx.editor).frame();
            const touchedRoots = new Set(
              ctx.steps.flatMap((step) =>
                'root' in step && typeof step.root === 'string'
                  ? [step.root]
                  : []
              )
            );
            for (const root of touchedRoots) {
              const afterRoot =
                ctx.after?.roots && Object.hasOwn(ctx.after.roots, root)
                  ? ctx.after.roots[root]
                  : undefined;
              if (afterRoot && findBoardRootParentCycle(afterRoot)) {
                return { allow: false, reason: 'board-parent-cycle' };
              }
            }
            if (frameType && hasPlugin(ctx.editor, 'lock')) {
              const touched = new Set(
                ctx.steps.flatMap((step) =>
                  'root' in step && typeof step.root === 'string'
                    ? [step.root]
                    : []
                )
              );
              for (const root of touched) {
                const before =
                  ctx.before?.roots && Object.hasOwn(ctx.before.roots, root)
                    ? ctx.before.roots[root]
                    : [];
                const after =
                  ctx.after?.roots && Object.hasOwn(ctx.after.roots, root)
                    ? ctx.after.roots[root]
                    : [];
                const held = new Set(
                  after.flatMap((node) =>
                    isElementNode(node) &&
                    node.locked === true &&
                    isBoardShapePlace(node.place) &&
                    'frame' in node.place
                      ? [node.place.frame]
                      : []
                  )
                );
                if (!held.size) continue;
                for (const node of before) {
                  if (
                    !isElementNode(node) ||
                    node.type !== frameType ||
                    !held.has(shapeIdOf(node)) ||
                    !isBoardFramePlace(node.place)
                  ) {
                    continue;
                  }
                  const next = after.find(
                    (child) =>
                      isElementNode(child) &&
                      child.type === frameType &&
                      child.shapeId === node.shapeId
                  );
                  if (
                    !next ||
                    !isElementNode(next) ||
                    !isBoardFramePlace(next.place) ||
                    next.place.origin.x !== node.place.origin.x ||
                    next.place.origin.y !== node.place.origin.y
                  ) {
                    return { allow: false, reason: 'block-locked' };
                  }
                }
              }
            }
            const removedBoardRoots = new Set<string>();
            const insertedNestedBoardRoots = new Set<string>();
            const collectNestedBoardRoots = (
              nodes: readonly Descendant[],
              nested: boolean
            ) => {
              for (const node of nodes) {
                if (!isElementNode(node)) continue;
                if (nested && node.type === 'board') {
                  const root = node.childRoots?.[BOARD_SHAPES_SLOT];
                  if (typeof root === 'string') {
                    insertedNestedBoardRoots.add(root);
                  }
                }
                if (node.children.length > 0) {
                  collectNestedBoardRoots(node.children, true);
                }
              }
            };
            for (const step of ctx.steps) {
              if (step.kind === 'spliceChildren') {
                for (const node of step.removed ?? []) {
                  if (isElementNode(node) && node.type === 'board') {
                    const root = node.childRoots?.[BOARD_SHAPES_SLOT];
                    if (typeof root === 'string') removedBoardRoots.add(root);
                  }
                }
                if (step.insert?.length) {
                  collectNestedBoardRoots(step.insert, false);
                }
                continue;
              }
              if (step.kind !== 'setProps') continue;
              const nextType = step.next?.type;
              if (typeof nextType !== 'string') continue;
              if (
                step.root &&
                step.root !== 'main' &&
                step.path?.length === 1
              ) {
                const members = getBoardMemberTypes(ctx.editor);
                if (
                  typeof step.prev?.type === 'string' &&
                  members.includes(step.prev.type) &&
                  !members.includes(nextType)
                ) {
                  return { allow: false, reason: 'invalid-board-member' };
                }
              }
              if (nextType === 'board') continue;
              if (step.prev?.type === 'board') {
                return { allow: false, reason: 'board-type-immutable' };
              }
              if (!ctx.before || !Array.isArray(step.path)) continue;
              const rootChildren =
                step.root && step.root !== 'main'
                  ? ctx.before.roots &&
                    Object.hasOwn(ctx.before.roots, step.root)
                    ? ctx.before.roots[step.root]
                    : undefined
                  : ctx.before.children;
              let cur: Descendant | undefined;
              let list = rootChildren;
              for (const idx of step.path) {
                cur = list?.[idx];
                if (!cur) break;
                list = isElementNode(cur) ? cur.children : undefined;
              }
              if (isElementNode(cur) && cur.type === 'board') {
                return { allow: false, reason: 'board-type-immutable' };
              }
            }
            for (const root of removedBoardRoots) {
              if (insertedNestedBoardRoots.has(root)) {
                return { allow: false, reason: 'node-write-veto' };
              }
            }
            return true;
          },
          pluginKey: 'board',
        }),
        override(InsertData, ({ input, next, tx }) => {
          const html = input?.getData?.('text/html');
          if (!html || !html.includes('data-editor-html-board')) return next();
          const { editor: ed } = resolveBoardTarget(tx);
          const transfer = readClipboardSlice(ed, input);
          if (transfer.kind !== 'html') return next();
          const parsed = htmlParseSlice(ed, html);
          if (!parsed?.ok) return false;
          return Boolean(tx.run(ReplaceSlice, { slice: parsed.slice }));
        }),
        override(ReplaceSlice, ({ input, next, tx }) => {
          const rawSlice = input?.slice;

          if (!rawSlice || typeof rawSlice !== 'object') return next();
          const { editor: ed } = resolveBoardTarget(tx);
          const types = boardTypesOf(ed);
          const resolvedTypes = { arrow: types.arrow(), frame: types.frame() };
          const { isShape, shapesOf } = boardSliceMembers(ed);
          const slice = contentSliceFromJSON(rawSlice as ContentSlice);
          const shapes = shapesOf(slice);

          if (shapes) {
            const at = input.at ?? tx.selection() ?? selectionGet(ed);
            const resolveBoardRoot = () => {
              if (typeof at === 'string') {
                const target = nodesGet(tx, at)?.[0] ?? nodesGet(ed, at)?.[0];
                if (!isElementNode(target)) return undefined;
                if (target.type === 'board') {
                  return target.childRoots?.[BOARD_SHAPES_SLOT];
                }
                return isShape(target)
                  ? boardShape(tx, shapeIdOf(target))?.root
                  : undefined;
              }
              if (
                at &&
                typeof at === 'object' &&
                'kind' in at &&
                at.kind === 'node' &&
                'paths' in at &&
                Array.isArray(at.paths) &&
                at.paths.length === 1
              ) {
                const selected = nodeGet(
                  tx,
                  at.paths[0] as Path,
                  'root' in at && typeof at.root === 'string'
                    ? at.root
                    : undefined
                );
                if (isElementNode(selected) && selected.type === 'board') {
                  return selected.childRoots?.[BOARD_SHAPES_SLOT];
                }
              }
              return (
                input.root ??
                (at && typeof at === 'object'
                  ? selectionRoot(at as any)
                  : undefined)
              );
            };
            const boardRoot = resolveBoardRoot();
            if (
              boardRoot &&
              rootsGet(tx).some(
                ({ root, owners }) =>
                  root === boardRoot &&
                  owners.some(
                    ({ slot, root: ownerRoot, path }) =>
                      slot === BOARD_SHAPES_SLOT &&
                      nodeGet(tx, path, ownerRoot)?.type === 'board'
                  )
              )
            ) {
              boardInsertCopy(tx, slice, { board: boardRoot });

              return true;
            }
          }

          if (slice.roots) {
            const invalidBoard = (node: Descendant): boolean => {
              if (!isElementNode(node)) return false;
              if (node.type !== 'board') {
                return node.children.some(invalidBoard);
              }
              const root = node.childRoots?.[BOARD_SHAPES_SLOT];
              if (!root || !slice.roots || !Object.hasOwn(slice.roots, root)) {
                return true;
              }
              return slice.roots[root].some((member) => !isShape(member));
            };
            if (slice.content.some(invalidBoard)) return false;
            const freshened = withFreshRootShapeIds(
              slice,
              isShape,
              resolvedTypes
            );

            if (freshened !== slice) {
              return next({ ...input, slice: freshened });
            }
          }

          return next();
        }),
      ];

      if (options.component != null) {
        items.push(
          provide(componentFacet, {
            component: options.component,
            pluginKey: 'board',
            type: 'board',
          })
        );
      }

      return items;
    },
    key: 'board',
    options: defaultBoardOptions,
  });
