import { nanoid } from 'nanoid';

import {
  type BlockInsertOptions,
  ContentSlice,
  definePlugin,
  documentReplacement,
  editorCommands,
  editorReads,
  type Element,
  ElementApi,
  type ElementOf,
  locateAt,
  type Node,
  type NodeKey,
  nodeWriteVeto,
  property,
  RangeApi,
  schema,
  SelectionApi,
  target,
  transferVeto,
  type TransferVetoInput,
  txLocate,
} from '../../../core';
import {
  EditorRefusalError,
  getEditorCommitSnapshot,
  getPluginContributions,
  getStateViewPresentation,
  getViewPresentation,
  hasNonWritableContributors,
  nonWritableContent,
  registerEditorAdmissionCheck,
  visitDocumentChangeSections,
  withEditorUpdateRootScope,
} from '../../../facade';
import { applyBlockInsertion } from '../../../internal/plugin/blockInsertion';
import { getResolvedPluginTargetBinding } from '../../../internal/plugin/compilePlateModel';
import { markdownClipboardUnwrap } from '../../../internal/plugin/markdownClipboardUnwrap';
import { getPlateRuntimeOwner } from '../../../internal/plugin/plateRuntime';
import { BaseBoardArrowPlugin } from './BaseBoardArrowPlugin';
import { BaseBoardFramePlugin } from './BaseBoardFramePlugin';
import { BaseBoardGeoPlugin } from './BaseBoardGeoPlugin';
import { BaseBoardImagePlugin } from './BaseBoardImagePlugin';
import { BaseBoardNotePlugin } from './BaseBoardNotePlugin';
import { BaseBoardStrokePlugin } from './BaseBoardStrokePlugin';
import { BaseBoardTextPlugin } from './BaseBoardTextPlugin';
import {
  ARROW_SIDES,
  type BoardArrowEnds,
  boardTargetsOn,
  isBoundArrowEnd,
  resolveBoardArrow,
} from './boardArrow.internal';
import {
  moveShapesTo,
  paintKeyOf,
  paintOrder,
  placeShapeCopies,
  shapeIdOf,
  withCarriedRootSlots,
  withCutSlotsLoose,
  withFreshRootShapeIds,
  withSourcePaintOrder,
} from './boardCopy.internal';
import {
  boxesOverlap,
  isBoardFramePlace,
  isBoardShapePlace,
  placeAmong,
} from './boardFrame.internal';
import {
  type BoardPictureMeasuredSize,
  isAutoSizeBoardText,
  lentBoardSizeFor,
  pictureBoardHeightsOf,
  resolvePictureBoardSize,
} from './boardHeights.internal';
import {
  BOARD_ARROW_ATTRIBUTES,
  BOARD_FRAME_ATTRIBUTES,
  BOARD_SHAPE_ATTRIBUTES,
  BOARD_STROKE_ATTRIBUTES,
  BOARD_TEXT_ATTRIBUTES,
  decodeBoardArrowAttributes,
  decodeBoardFrameAttributes,
  decodeBoardShapeAttributes,
  decodeBoardStrokeAttributes,
  decodeBoardTextAttributes,
  encodeBoardArrowAttributes,
  encodeBoardFrameAttributes,
  encodeBoardShapeAttributes,
  encodeBoardStrokeAttributes,
  encodeBoardTextAttributes,
} from './boardHtml.internal';
import {
  type BoardFrameEntry,
  type BoardMemberEntry,
  boardMembersOf,
  type BoardShapeEntry,
} from './boardMember.internal';
import {
  keepsBoardRatio,
  flooredSizeKeepingRatio,
} from './boardRatio.internal';
import {
  BOARD_SHAPES_SLOT,
  type BoardPlace,
  type BoardRestackDirection,
  boardShapesOf,
  boardShapesRootOf,
  type BoardSize,
  isBoardSize,
  isStackingKey,
  restackKeys,
  shapeSelectionMode,
} from './boardShape.internal';
import {
  boardStrokePath,
  type BoardStrokePath,
  boardStrokePointsOf,
  boardStrokeWidthOf,
} from './boardStroke.internal';
import {
  BOARD_ARROW_STYLES,
  BOARD_GEO_STYLES,
  BOARD_NOTE_STYLES,
  BOARD_STROKE_STYLES,
  BOARD_TEXT_STYLES,
  decodeBoardStyleAttributes,
  encodeBoardStyleAttributes,
  reportInvalidBoardAttribute,
} from './boardStyle.internal';
import { boardTypesOf } from './boardTypes.internal';

export type { BoardFramePlace, BoardShapePlace } from './boardFrame.internal';
export type {
  BoardArrowEntry,
  BoardFrameEntry,
  BoardMemberEntry,
  BoardShapeEntry,
} from './boardMember.internal';
export type {
  BoardPlace,
  BoardRestackDirection,
  BoardSize,
} from './boardShape.internal';
export { defineBoardShape } from './boardShape.internal';
export type { BoardStrokePath } from './boardStroke.internal';

/**
 * A board: a void block that owns one content root, whose top-level blocks
 * are its shapes. Each shape is one of `targetPlugins`, holds a document-wide
 * unique `shapeId`, and paints by its `zIndex`, a fractional key.
 */
export const BaseBoardPlugin = definePlugin('board', {
  schema: ({ plugins, targetElementTypes }) => {
    const arrowType = plugins.targetType(BaseBoardArrowPlugin);
    const frameType = plugins.targetType(BaseBoardFramePlugin);

    return {
      element: {
        blockContent: true,
        contentRoots: {
          [BOARD_SHAPES_SLOT]: {
            content: schema.content.types(targetElementTypes, { min: 0 }),
            ownership: 'exclusive',
            structure: { kind: 'set' },
          },
        },
        properties: {
          height: property.number({
            default: 480,
            validate: (value): value is number =>
              typeof value === 'number' && Number.isFinite(value) && value > 0,
            validationVersion: 1,
          }),
        },
        void: 'block',
      },
      properties: {
        place: schema.elementProperty(
          property.json({
            required: true,
            validate: isBoardShapePlace,
            validationVersion: 2,
          }),
          {
            target: target.types(
              targetElementTypes.filter(
                (type) => type !== arrowType && type !== frameType
              )
            ),
            typeChange: 'preserve-if-allowed',
          }
        ),
        shapeId: schema.elementProperty(property.string({ generate: nanoid }), {
          landing: 'preserve',
          role: 'metadata',
          target: target.types(targetElementTypes),
          typeChange: 'preserve-if-allowed',
          unique: true,
        }),
        size: schema.elementProperty(
          property.json({
            required: true,
            validate: isBoardSize,
            validationVersion: 1,
          }),
          {
            target: target.types(
              targetElementTypes.filter((type) => type !== arrowType)
            ),
            typeChange: 'preserve-if-allowed',
          }
        ),
        zIndex: schema.elementProperty(
          property.string({
            required: true,
            validate: isStackingKey,
            validationVersion: 1,
          }),
          {
            target: target.types(targetElementTypes),
            typeChange: 'preserve-if-allowed',
          }
        ),
        ...(frameType !== undefined
          ? {
              framePlace: schema.elementProperty(
                'place',
                property.json({
                  required: true,
                  validate: isBoardFramePlace,
                  validationVersion: 1,
                }),
                {
                  target: target.types([frameType]),
                  typeChange: 'preserve-if-allowed',
                }
              ),
            }
          : {}),
      },
    };
  },
  formats: ({ defineFormats }) => [
    defineFormats({
      docx: {
        encode: () => null,
      },
      html: {
        decode: ({ element, preserve, report }) => {
          const raw = element.getAttribute('data-editor-html-board-height');
          const height = raw === null ? undefined : Number(raw);
          const valid =
            height !== undefined && Number.isFinite(height) && height > 0;

          if (raw !== null && !valid) {
            reportInvalidBoardAttribute(
              report,
              'data-editor-html-board-height',
              raw
            );
          }
          preserve('data-editor-html-board', 'data-editor-html-board-height');

          return {
            contentRoots: { [BOARD_SHAPES_SLOT]: element },
            ...(valid ? { height } : {}),
          };
        },
        encode: ({ content, contentRoot, node, preserve }) => {
          preserve('height');

          return {
            attributes: {
              'data-editor-html-board': 'board',
              'data-editor-html-board-height': node.height,
            },
            children: [content, contentRoot(BOARD_SHAPES_SLOT)],
            tag: 'div',
          };
        },
        match: [
          { attributes: { 'data-editor-html-board': 'board' }, tag: 'div' },
        ],
      },
      markdown: {
        encode: ({ contentRoot, encodeFlow, report }) =>
          contentRoot(BOARD_SHAPES_SLOT).flatMap((shape) => {
            if (!ElementApi.isElement(shape)) return [];

            const dropped = Object.keys(shape).filter(
              (key) => key !== 'children' && key !== 'id' && key !== 'type'
            );

            report({
              action: 'dropped',
              kind: 'property',
              message: `Board Markdown omitted ${dropped
                .map((key) => `"${key}"`)
                .join(', ')} of a "${shape.type}" shape.`,
              nodeType: shape.type,
            });

            return encodeFlow(shape.children);
          }),
      },
    }),
    defineFormats(BaseBoardNotePlugin, {
      html: {
        decode: ({ element, preserve, report }) => {
          const shape = decodeBoardShapeAttributes(element);

          if (!shape) return undefined;
          preserve(...BOARD_SHAPE_ATTRIBUTES);

          return {
            ...shape,
            ...decodeBoardStyleAttributes(element, BOARD_NOTE_STYLES, {
              preserve,
              report,
            }),
          };
        },
        encode: ({ node, preserve }) => {
          preserve('place', 'size', 'zIndex');

          return {
            attributes: {
              ...encodeBoardShapeAttributes(node),
              ...encodeBoardStyleAttributes(node, BOARD_NOTE_STYLES, preserve),
              'data-editor-html-board': 'note',
            },
            tag: 'div',
          };
        },
        match: [
          { attributes: { 'data-editor-html-board': 'note' }, tag: 'div' },
        ],
      },
    }),
    defineFormats(BaseBoardGeoPlugin, {
      html: {
        decode: ({ element, preserve, report }) => {
          const shape = decodeBoardShapeAttributes(element);

          if (!shape) return undefined;
          preserve(...BOARD_SHAPE_ATTRIBUTES, 'data-editor-html-board-geo');

          const geo = element.getAttribute('data-editor-html-board-geo');
          const known =
            geo === 'diamond' ||
            geo === 'ellipse' ||
            geo === 'rectangle' ||
            geo === 'triangle';

          if (geo !== null && !known) {
            reportInvalidBoardAttribute(
              report,
              'data-editor-html-board-geo',
              geo
            );
          }

          return {
            ...shape,
            ...decodeBoardStyleAttributes(element, BOARD_GEO_STYLES, {
              preserve,
              report,
            }),
            ...(known ? { geo } : {}),
          };
        },
        encode: ({ node, preserve }) => {
          preserve('geo', 'place', 'size', 'zIndex');

          return {
            attributes: {
              ...encodeBoardShapeAttributes(node),
              ...encodeBoardStyleAttributes(node, BOARD_GEO_STYLES, preserve),
              'data-editor-html-board-geo': node.geo,
              'data-editor-html-board': 'geo',
            },
            tag: 'div',
          };
        },
        match: [
          { attributes: { 'data-editor-html-board': 'geo' }, tag: 'div' },
        ],
      },
    }),
    defineFormats(BaseBoardArrowPlugin, {
      html: {
        decode: ({ element, preserve, report }) => {
          const arrow = decodeBoardArrowAttributes(element);

          if (!arrow) return undefined;
          preserve(...BOARD_ARROW_ATTRIBUTES);

          return {
            ...arrow,
            ...decodeBoardStyleAttributes(element, BOARD_ARROW_STYLES, {
              preserve,
              report,
            }),
          };
        },
        encode: ({ node, preserve }) => {
          preserve('end', 'start', 'zIndex');

          return {
            attributes: {
              ...encodeBoardArrowAttributes(node),
              ...encodeBoardStyleAttributes(node, BOARD_ARROW_STYLES, preserve),
              'data-editor-html-board': 'arrow',
            },
            tag: 'div',
          };
        },
        match: [
          { attributes: { 'data-editor-html-board': 'arrow' }, tag: 'div' },
        ],
      },
    }),
    defineFormats(BaseBoardFramePlugin, {
      html: {
        decode: ({ element, preserve }) => {
          const frame = decodeBoardFrameAttributes(element);

          if (!frame) return undefined;
          preserve(...BOARD_FRAME_ATTRIBUTES);

          return frame;
        },
        encode: ({ node, preserve }) => {
          preserve('name', 'place', 'size', 'zIndex');

          return {
            attributes: {
              ...encodeBoardFrameAttributes(node),
              'data-editor-html-board': 'frame',
            },
            tag: 'div',
          };
        },
        match: [
          { attributes: { 'data-editor-html-board': 'frame' }, tag: 'div' },
        ],
      },
    }),
    defineFormats(BaseBoardStrokePlugin, {
      html: {
        decode: ({ element, preserve, report }) => {
          const stroke = decodeBoardStrokeAttributes(element);

          if (!stroke) return undefined;
          preserve(...BOARD_STROKE_ATTRIBUTES);

          return {
            ...stroke,
            ...decodeBoardStyleAttributes(element, BOARD_STROKE_STYLES, {
              preserve,
              report,
            }),
          };
        },
        encode: ({ node, preserve }) => {
          preserve('place', 'points', 'size', 'zIndex');

          return {
            attributes: {
              ...encodeBoardStrokeAttributes(node),
              ...encodeBoardStyleAttributes(
                node,
                BOARD_STROKE_STYLES,
                preserve
              ),
              'data-editor-html-board': 'stroke',
            },
            tag: 'div',
          };
        },
        match: [
          { attributes: { 'data-editor-html-board': 'stroke' }, tag: 'div' },
        ],
      },
    }),
    defineFormats(BaseBoardTextPlugin, {
      html: {
        decode: ({ element, preserve, report }) => {
          const shape = decodeBoardTextAttributes(element, (raw) =>
            reportInvalidBoardAttribute(
              report,
              'data-editor-html-board-auto-size',
              raw
            )
          );

          if (!shape) return undefined;
          preserve(...BOARD_TEXT_ATTRIBUTES);

          return {
            ...shape,
            ...decodeBoardStyleAttributes(element, BOARD_TEXT_STYLES, {
              preserve,
              report,
            }),
          };
        },
        encode: ({ node, preserve }) => {
          preserve('autoSize', 'place', 'size', 'zIndex');

          return {
            attributes: {
              ...encodeBoardTextAttributes(node),
              ...encodeBoardStyleAttributes(node, BOARD_TEXT_STYLES, preserve),
              'data-editor-html-board': 'text',
            },
            tag: 'div',
          };
        },
        match: [
          { attributes: { 'data-editor-html-board': 'text' }, tag: 'div' },
        ],
      },
    }),
    defineFormats(BaseBoardImagePlugin, {
      html: {
        decode: ({ element, preserve }) => {
          const shape = decodeBoardShapeAttributes(element);

          if (!shape) return undefined;
          preserve(...BOARD_SHAPE_ATTRIBUTES);

          return shape;
        },
        encode: ({ node, preserve }) => {
          preserve('place', 'size', 'zIndex');

          return {
            attributes: {
              ...encodeBoardShapeAttributes(node),
              'data-editor-html-board': 'image',
            },
            tag: 'div',
          };
        },
        match: [
          { attributes: { 'data-editor-html-board': 'image' }, tag: 'div' },
        ],
      },
    }),
  ],
  targetPlugins: [
    BaseBoardNotePlugin,
    BaseBoardTextPlugin,
    BaseBoardGeoPlugin,
    BaseBoardImagePlugin,
    BaseBoardArrowPlugin,
    BaseBoardFramePlugin,
    BaseBoardStrokePlugin,
  ],
})
  .extend(({ editor, plugin, schema: { properties, type } }) => {
    const isShape = (node: Node) =>
      ElementApi.isElement(node) &&
      getResolvedPluginTargetBinding(editor, plugin).types.includes(node.type);
    const moveTouchesShape = ({ intent, payload }: TransferVetoInput) =>
      intent === 'move' &&
      payload.kind === 'nodes' &&
      payload.nodes.some(isShape);

    return {
      contributions: [
        markdownClipboardUnwrap.of(
          () => getResolvedPluginTargetBinding(editor, plugin).types
        ),
        transferVeto.of(moveTouchesShape),
        nodeWriteVeto.of(
          (write) =>
            write.node.type === type ||
            (write.kind === 'retype' &&
              isShape(write.node) &&
              !isShape({ ...write.node, type: write.type }))
        ),
      ],
      read: ({ editor: view, state }) => {
        const types = boardTypesOf(editor);
        const members = boardMembersOf(state, properties, {
          arrow: types.arrow(),
          frame: types.frame(),
        });
        const sized = (
          entry: BoardMemberEntry,
          heights: ReadonlyMap<string, BoardPictureMeasuredSize> | undefined
        ): BoardMemberEntry => {
          if (!heights || entry.kind === 'arrow') return entry;

          const size = resolvePictureBoardSize(entry, heights, types.text());

          return size === entry.size ? entry : { ...entry, size };
        };

        return {
          /**
           * Where the arrow `id` draws its two ends, or null when `id` names
           * no arrow.
           */
          arrowEnds: (id: string): BoardArrowEnds | null => {
            const heights = pictureBoardHeightsOf(view);

            return members.arrowEnds(
              id,
              heights
                ? (member) =>
                    resolvePictureBoardSize(member, heights, types.text())
                : undefined
            );
          },
          /** The member whose `shapeId` is `id`, in any board. */
          shape: (id: string): BoardMemberEntry | null => {
            const entry = members.member(id);

            return entry ? sized(entry, pictureBoardHeightsOf(view)) : null;
          },
          /**
           * The slice a copy of shapes `ids` carries, as the clipboard exports
           * it, or null when no id names a shape or they sit in two boards.
           */
          slice: (ids: readonly string[]): ContentSlice | null => {
            const holders = ids.flatMap((id) => {
              const holder = state.unique.holder('shapeId', id);

              return holder ? [holder] : [];
            });
            const [first, ...rest] = holders.map(({ path }) => path);
            const root = holders[0]?.root;

            if (
              !first ||
              root === undefined ||
              holders.some((holder) => holder.root !== root)
            ) {
              return null;
            }

            return state.slice.export({
              at: SelectionApi.nodes([first, ...rest], {
                mode: 'block',
                ...(root === 'main' ? {} : { root }),
              }),
            });
          },
          /** The members of the board block `board`, in stored order. */
          shapes: (board: NodeKey): BoardMemberEntry[] => {
            const entries = boardShapesOf(state, members, board);
            const heights = pictureBoardHeightsOf(view);

            return heights
              ? entries.map((entry) => sized(entry, heights))
              : entries;
          },
          /**
           * Where the pen line `id` draws its outline within its box, the
           * path the live board draws, or null when `id` names no pen line.
           */
          strokePath: (id: string): BoardStrokePath | null => {
            const entry = members.member(id);

            if (entry?.kind !== 'shape') return null;

            const points = boardStrokePointsOf(entry, types.stroke());

            return points
              ? boardStrokePath(points, entry.size, boardStrokeWidthOf(entry))
              : null;
          },
        };
      },
    };
  })
  .extend(({ editor, plugin, schema: { properties, type } }) => {
    const types = boardTypesOf(editor);
    const memberTypes = () => ({ arrow: types.arrow(), frame: types.frame() });
    const isShape = (node: Node | undefined): node is Element =>
      !!node &&
      ElementApi.isElement(node) &&
      getResolvedPluginTargetBinding(editor, plugin).types.includes(node.type);
    const isBoard = (node: Node | undefined): node is Element =>
      !!node && ElementApi.isElement(node) && node.type === type;
    const isClosed = (slice: ContentSlice) =>
      slice.openStart === 0 && slice.openEnd === 0;
    const shapesOf = (slice: ContentSlice): Element[] | null =>
      isClosed(slice) &&
      slice.content.length > 0 &&
      slice.content.every(isShape)
        ? [...slice.content]
        : null;

    return {
      commands: ({ around }) => [
        around(editorCommands.replaceSlice, ({ input, next, state }) => {
          const shapesRootOf = (board: Element) =>
            state.schema.getElementContentRoots(board)[BOARD_SHAPES_SLOT];
          const landingRoot = (): string | undefined => {
            const at = input.options?.at ?? state.selection();

            if (typeof at === 'string') {
              const node = state.nodes.get(at)?.[0];

              if (isBoard(node)) return shapesRootOf(node);

              return isShape(node)
                ? state.unique.holder('shapeId', shapeIdOf(node))?.root
                : undefined;
            }
            if (!at || !(SelectionApi.isNode(at) || RangeApi.isRange(at))) {
              return undefined;
            }

            const nodeAt = (
              nodes: readonly Node[],
              targetPath: readonly number[]
            ): Node | undefined => {
              let current: Node | undefined;
              let list = nodes;

              for (const index of targetPath) {
                current = list[index];
                if (!current) return undefined;
                list = ElementApi.isElement(current) ? current.children : [];
              }

              return current;
            };
            const isBoardShapesRoot = (named: string) =>
              state.roots().some(
                (entry) =>
                  entry.root === named &&
                  entry.owners.some((owner) => {
                    if (owner.slot !== BOARD_SHAPES_SLOT) return false;
                    const ownerNode = owner.root
                      ? nodeAt(state.root(owner.root), owner.path)
                      : state.nodes.get(owner.path)?.[0];

                    return isBoard(ownerNode);
                  })
              );

            const named = SelectionApi.root(at);
            const path = SelectionApi.isNode(at) ? at.paths[0] : at.anchor.path;

            if (named) {
              const membersInRoot = state.root(named);

              if (isShape(membersInRoot[path[0]])) return named;

              return membersInRoot.length === 0 && isBoardShapesRoot(named)
                ? named
                : undefined;
            }

            const node = state.nodes.get(path)?.[0];
            const owner = isBoard(node)
              ? node
              : state.nodes.above({ at: path, match: isBoard })?.[0];

            return owner && shapesRootOf(owner);
          };
          const root = shapesOf(input.slice) ? landingRoot() : undefined;

          if (!root) return next();

          const landing = root;
          const count = state.root(landing).length;
          const result = withEditorUpdateRootScope(editor, landing, () =>
            next({ ...input, options: { ...input.options, at: [count] } })
          );

          if (result === false) return false;

          return state.transaction.extend(result, (tx) => {
            const copies = tx.root(landing).slice(count);

            tx.selection.setNodes(
              copies.map((node) => tx.key(node)),
              { mode: shapeSelectionMode(tx.schema, copies) }
            );
          });
        }),
      ],
      readMiddleware: ({ around }) => [
        around(editorReads.slice.export, ({ input, next, state }) => {
          const resolvedTypes = memberTypes();
          const members = boardMembersOf(state, properties, resolvedTypes);
          const pickedNodes = (): ReadonlyArray<Node | undefined> => {
            const { at } = input.options;

            if (at === undefined) {
              return state.selection.nodeMode()
                ? state.selection.nodes().map(([node]) => node)
                : [];
            }

            const root = SelectionApi.isNode(at) && SelectionApi.root(at);

            return root
              ? at.paths.map((path) =>
                  path.length === 1 ? state.root(root)[path[0]] : undefined
                )
              : [];
          };
          const nodes = input.source === 'selection' ? pickedNodes() : [];
          const picked = nodes.flatMap((node) =>
            isShape(node) ? (members.member(shapeIdOf(node)) ?? []) : []
          );
          const root = picked[0]?.root;
          const together =
            root !== undefined &&
            picked.length === nodes.length &&
            picked.every((member) => member.root === root);
          const frames = new Set(
            together
              ? picked.flatMap((member) =>
                  member.kind === 'frame' ? [member.id] : []
                )
              : []
          );
          const pickedIds = new Set(picked.map(({ id }) => id));
          const held =
            frames.size > 0 && root !== undefined
              ? members
                  .membersIn(root)
                  .filter(
                    (member) =>
                      member.kind === 'shape' &&
                      member.frame !== undefined &&
                      frames.has(member.frame) &&
                      !pickedIds.has(member.id)
                  )
              : [];
          const sources =
            held.length > 0
              ? [...picked, ...held].toSorted((a, b) => a.path[0] - b.path[0])
              : picked;
          const [first, ...rest] = sources.map(({ path }) => path);
          const widened =
            held.length > 0 && first && root !== undefined
              ? SelectionApi.nodes([first, ...rest], { mode: 'block', root })
              : undefined;
          const exported = widened
            ? next({
                ...input,
                options: { ...input.options, at: widened },
                slice: state.slice.get({ at: widened }),
              })
            : next();
          const slice = withCarriedRootSlots(
            exported,
            isShape,
            members.membersIn,
            members.arrowEnds,
            resolvedTypes
          );
          const shapes = shapesOf(slice);

          return together && shapes && sources.length === shapes.length
            ? withSourcePaintOrder(
                slice,
                shapes,
                sources,
                members.arrowEnds,
                resolvedTypes
              )
            : slice;
        }),
        around(editorReads.slice.landing, ({ input, next, state }) => {
          const landed = next();
          const { root } = input.target;
          const resolvedTypes = memberTypes();
          const kept = withCutSlotsLoose(
            input.source,
            landed.slice,
            isShape,
            resolvedTypes
          );
          const shapes = shapesOf(kept);
          const members = boardMembersOf(state, properties, resolvedTypes);
          const slice = withFreshRootShapeIds(
            root !== undefined && shapes
              ? ContentSlice.withContent(
                  kept,
                  placeShapeCopies(
                    shapes,
                    members.membersIn(root),
                    members.arrowEnds,
                    resolvedTypes
                  ),
                  { open: 'preserve' }
                )
              : kept,
            isShape,
            resolvedTypes
          );

          return {
            ...landed,
            slice,
            ...(landed.replaceEmpty
              ? {
                  replaceEmpty: {
                    ...landed.replaceEmpty,
                    slice: withFreshRootShapeIds(
                      landed.replaceEmpty.slice,
                      isShape,
                      resolvedTypes
                    ),
                  },
                }
              : {}),
          };
        }),
      ],
      activate: ({ onCleanup }) => {
        onCleanup(
          registerEditorAdmissionCheck(editor, ({ change, commit }) => {
            if (commit.tags.includes('collaboration')) return;
            if (commit.annotations[documentReplacement.key] === true) return;
            if (change.empty || !hasNonWritableContributors(editor)) return;

            const contentPredicates = getPluginContributions(
              editor,
              nonWritableContent
            );

            if (contentPredicates.length === 0) return;

            const frameType = types.frame();

            if (!frameType || !properties.framePlace) return;

            const placeKey = properties.framePlace.key;
            const memberPlaceKey = properties.place.key;
            const isNonWritable = (element: Element) =>
              contentPredicates.some((predicate) => predicate(element, editor));
            const touchedRoots = new Set<string>();

            visitDocumentChangeSections(change, (section) => {
              touchedRoots.add(section.root);
            });

            const blockingKeys = new Set<NodeKey>();

            for (const root of touchedRoots) {
              const beforeSnap = getEditorCommitSnapshot(
                commit,
                root,
                'before'
              );
              const beforeFrames = new Map<
                string,
                Readonly<{ locked: boolean; origin: BoardPlace }>
              >();

              for (const child of beforeSnap.children) {
                if (!ElementApi.isElement(child) || child.type !== frameType) {
                  continue;
                }

                const frameId = shapeIdOf(child);
                const framePlace = child[placeKey];

                if (!frameId || !isBoardFramePlace(framePlace)) continue;
                beforeFrames.set(frameId, {
                  locked: isNonWritable(child),
                  origin: framePlace.origin,
                });
              }

              if (beforeFrames.size === 0) continue;

              const afterSnap = getEditorCommitSnapshot(commit, root, 'after');
              const afterFrames = new Map<string, BoardPlace>();

              for (const child of afterSnap.children) {
                if (!ElementApi.isElement(child) || child.type !== frameType) {
                  continue;
                }

                const frameId = shapeIdOf(child);
                const framePlace = child[placeKey];

                if (!frameId || !isBoardFramePlace(framePlace)) continue;
                afterFrames.set(frameId, framePlace.origin);
              }

              for (
                let index = 0;
                index < beforeSnap.children.length;
                index += 1
              ) {
                const sibling = beforeSnap.children[index];

                if (!ElementApi.isElement(sibling)) continue;

                const memberPlace = sibling[memberPlaceKey];

                if (
                  !isBoardShapePlace(memberPlace) ||
                  !('frame' in memberPlace)
                ) {
                  continue;
                }

                const beforeFrame = beforeFrames.get(memberPlace.frame);

                if (!beforeFrame || beforeFrame.locked) continue;

                const afterOrigin =
                  afterFrames.get(memberPlace.frame) ?? memberPlace.frameOrigin;

                if (
                  beforeFrame.origin.x === afterOrigin.x &&
                  beforeFrame.origin.y === afterOrigin.y
                ) {
                  continue;
                }

                const memberKey = beforeSnap.index.keyAt([index]);

                if (!memberKey) continue;

                const afterPath = afterSnap.index.pathOf(memberKey);
                const afterMember =
                  afterPath?.length === 1
                    ? afterSnap.children[afterPath[0]]
                    : undefined;

                if (
                  ElementApi.isElement(afterMember) &&
                  isNonWritable(afterMember)
                ) {
                  blockingKeys.add(memberKey);
                }
              }
            }

            if (blockingKeys.size > 0) {
              throw new EditorRefusalError(
                { blockingKeys: [...blockingKeys], reason: 'non-writable' },
                'Cannot move a frame that holds a non-writable shape.'
              );
            }
          })
        );
      },
      update: ({ tx }) => {
        const resolvedTypes = memberTypes();
        const members = boardMembersOf(tx, properties, resolvedTypes);
        const keepsRatio = keepsBoardRatio(editor);
        const entriesOf = (ids: readonly string[]) =>
          ids.flatMap((id) => members.member(id) ?? []);
        const membersOf = (frame: BoardFrameEntry) =>
          members
            .membersIn(frame.root)
            .filter(
              (member): member is BoardShapeEntry =>
                member.kind === 'shape' && member.frame === frame.id
            );
        const removeEntries = (removed: readonly BoardMemberEntry[]) => {
          const gone = new Set(removed.map(({ id }) => id));
          const presentation =
            getStateViewPresentation(tx) ??
            getViewPresentation(getPlateRuntimeOwner(editor));

          for (const root of new Set(removed.map((entry) => entry.root))) {
            const targetOnBoard = boardTargetsOn(
              members.member,
              root,
              (member) =>
                lentBoardSizeFor(presentation, root, member, types.text())
            );

            for (const arrow of members.membersIn(root)) {
              if (arrow.kind !== 'arrow' || gone.has(arrow.id)) continue;

              const loose = ARROW_SIDES.filter((side) => {
                const end = arrow[side];

                return isBoundArrowEnd(end) && gone.has(end.shape);
              });
              const drawn =
                loose.length > 0
                  ? resolveBoardArrow(arrow, targetOnBoard)
                  : null;

              if (!drawn) continue;
              tx.nodes.set(
                Object.fromEntries(
                  loose.map((side) => [
                    side,
                    { ...arrow[side], ...drawn[side] },
                  ])
                ),
                { at: arrow.key }
              );
            }
          }
          for (const { key } of removed) tx.nodes.remove({ at: key });
        };

        return {
          /**
           * Paste a copy of the shapes `slice` holds into the board block
           * `board`, as one change: fresh ids, above every shape of that board,
           * with their top-left corner at `place` when given, and stepped off
           * any shape already at the places they land on. Return the copies'
           * ids, or undefined when `board` is no board, `slice` holds anything
           * but shapes, or the paste is refused.
           */
          insertCopy: txLocate(
            locateAt(1, 'board'),
            (
              slice: ContentSlice,
              { board, place }: Readonly<{ board: NodeKey; place?: BoardPlace }>
            ): string[] | undefined => {
              const root = boardShapesRootOf(tx, board);
              const shapes = shapesOf(slice);

              if (!root || !shapes) return undefined;

              const count = tx.root(root).length;
              const landed = withEditorUpdateRootScope(editor, root, () =>
                tx.command(editorCommands.replaceSlice, {
                  options: { at: [count] },
                  slice: place
                    ? ContentSlice.withContent(
                        slice,
                        moveShapesTo(shapes, place, resolvedTypes),
                        { open: 'preserve' }
                      )
                    : slice,
                })
              );

              return landed
                ? tx
                    .root(root)
                    .slice(count)
                    .flatMap((node) => (isShape(node) ? [shapeIdOf(node)] : []))
                : undefined;
            }
          ),
          /**
           * Add a board with an empty root under a fresh name, and return the
           * board's key.
           */
          insert: txLocate(
            locateAt(1, 'at', 'after', 'before'),
            (
              { height }: Readonly<{ height?: number }> = {},
              options: BlockInsertOptions = {}
            ) => {
              const root = `${type}:${nanoid()}`;
              let board: NodeKey | undefined;

              applyBlockInsertion({
                editor,
                insert: (insertOptions) => {
                  board = tx.blocks.insert(
                    {
                      ...tx.schema.create(
                        type,
                        height === undefined ? {} : { height }
                      ),
                      childRoots: { [BOARD_SHAPES_SLOT]: root },
                    },
                    insertOptions
                  )?.[0];

                  return board !== undefined;
                },
                matches: (block) => block.type === type,
                mode: 'insert',
                options,
                tx,
              });

              if (board) tx.roots.create(root, []);

              return board;
            }
          ),
          /**
           * Move shapes by `delta`. A frame moves its origin with it, so its
           * members follow it and are skipped when moved with it. Any other
           * shape that is not an arrow then joins the frontmost frame under
           * its middle, or leaves its frame. An arrow moves each end that
           * draws free, one whose shape is gone included, and leaves its
           * other ends to their shapes.
           */
          move: txLocate(false, (ids: readonly string[], delta: BoardPlace) => {
            const shift = ({ x, y }: BoardPlace) => ({
              x: x + delta.x,
              y: y + delta.y,
            });
            const entries = entriesOf(ids);
            const moved = new Set(
              entries.flatMap((entry) =>
                entry.kind === 'frame' ? [entry.id] : []
              )
            );
            const framesAfter = new Map(
              [...new Set(entries.map(({ root }) => root))].map((root) => [
                root,
                members.framesIn(root).map((frame) =>
                  moved.has(frame.id)
                    ? {
                        ...frame,
                        origin: shift(frame.origin),
                        place: shift(frame.place),
                      }
                    : frame
                ),
              ])
            );

            for (const entry of entries) {
              if (entry.kind === 'frame') {
                tx.nodes.set(
                  {
                    place: {
                      ...shift(entry.place),
                      origin: shift(entry.origin),
                    },
                  },
                  { at: entry.key }
                );
              } else if (entry.kind === 'shape') {
                if (entry.frame !== undefined && moved.has(entry.frame)) {
                  continue;
                }
                tx.nodes.set(
                  {
                    place: placeAmong(
                      framesAfter.get(entry.root) ?? [],
                      { place: shift(entry.place), size: entry.size },
                      {
                        current: tx.schema.getProperty(
                          entry.node,
                          properties.place
                        ),
                      }
                    ),
                  },
                  { at: entry.key }
                );
              } else {
                const targetOnBoard = boardTargetsOn(
                  members.member,
                  entry.root
                );
                const ends = Object.fromEntries(
                  ARROW_SIDES.flatMap((side) => {
                    const end = entry[side];

                    return isBoundArrowEnd(end) && targetOnBoard(end.shape)
                      ? []
                      : [[side, { ...end, ...shift(end) }]];
                  })
                );

                if (Object.keys(ends).length > 0) {
                  tx.nodes.set(ends, { at: entry.key });
                }
              }
            }
          }),
          /**
           * Remove shapes, each frame with the shapes it holds. Each arrow
           * left on the board first saves, for each end bound to a removed
           * shape, the point it draws at, keeping the binding so that undo
           * binds it again.
           */
          remove: txLocate(false, (ids: readonly string[]) => {
            const removed = entriesOf(ids);
            const held = removed.flatMap((entry) =>
              entry.kind === 'frame' ? membersOf(entry) : []
            );

            removeEntries([
              ...new Map(
                [...removed, ...held].map((entry) => [entry.id, entry])
              ).values(),
            ]);
          }),
          /**
           * Remove the frame `id` and keep the shapes it holds where they
           * are, each at its board point in no frame.
           */
          removeFrame: txLocate(false, (id: string) => {
            const [frame] = entriesOf([id]);

            if (frame?.kind !== 'frame') return;
            for (const member of membersOf(frame)) {
              tx.nodes.set({ place: member.place }, { at: member.key });
            }
            removeEntries([frame]);
          }),
          /**
           * Set a shape's place and size together, as a resize from any edge.
           * A frame keeps its origin, so its members stay put, and lets go of
           * each member it no longer overlaps. Any other shape joins the
           * frontmost frame under its middle, or leaves its frame. An image
           * shape keeps its ratio: its height follows the given width, and a
           * shrink stops at a short edge of 8, so it can store another width.
           * Resizing a free-text shape locks its width by setting `autoSize`
           * to `false`.
           */
          resize: txLocate(
            false,
            (id: string, rect: BoardPlace & BoardSize) => {
              const [entry] = entriesOf([id]);
              const box = {
                place: { x: rect.x, y: rect.y },
                size: { height: rect.height, width: rect.width },
              };

              if (entry?.kind === 'shape') {
                const shape = keepsRatio(entry.node)
                  ? {
                      ...box,
                      size: flooredSizeKeepingRatio(
                        entry.size,
                        'width',
                        rect.width
                      ),
                    }
                  : box;

                tx.nodes.set(
                  {
                    ...(isAutoSizeBoardText(entry.node, types.text())
                      ? { autoSize: false }
                      : {}),
                    place: placeAmong(members.framesIn(entry.root), shape, {
                      current: tx.schema.getProperty(
                        entry.node,
                        properties.place
                      ),
                    }),
                    size: shape.size,
                  },
                  { at: entry.key }
                );
              } else if (entry?.kind === 'frame') {
                tx.nodes.set(
                  {
                    place: { ...box.place, origin: entry.origin },
                    size: box.size,
                  },
                  { at: entry.key }
                );
                for (const member of membersOf(entry)) {
                  if (!boxesOverlap(box, member)) {
                    tx.nodes.set({ place: member.place }, { at: member.key });
                  }
                }
              }
            }
          ),
          /**
           * Move shapes in paint order, keeping their order among themselves:
           * above or below every other shape of their board, or past the next
           * shape above or below them. Frames paint behind every other shape,
           * so a frame moves among frames and any other shape among the rest.
           */
          restack: txLocate(
            false,
            (ids: readonly string[], direction: BoardRestackDirection) => {
              const byRoot = new Map<string, Set<string>>();

              for (const entry of entriesOf(ids)) {
                let group = byRoot.get(entry.root);

                if (!group) {
                  group = new Set();
                  byRoot.set(entry.root, group);
                }
                group.add(entry.id);
              }
              for (const [root, targetIds] of byRoot) {
                const order = members
                  .membersIn(root)
                  .map((member) => ({
                    ...paintKeyOf(member, resolvedTypes.frame),
                    key: member.key,
                  }))
                  .sort(paintOrder);

                for (const layer of [0, 1] as const) {
                  for (const [{ key }, zIndex] of restackKeys(
                    order.filter((member) => member.layer === layer),
                    targetIds,
                    direction
                  )) {
                    tx.nodes.set({ zIndex }, { at: key });
                  }
                }
              }
            }
          ),
        };
      },
    };
  });

export type BoardElement = ElementOf<typeof BaseBoardPlugin>;
