import {
  componentFacet,
  type Descendant,
  type Editor,
  type ElementNode,
  htmlRule,
  type NodeKey,
  type Plugin,
  type PluginHandle,
  provide,
  schemaContribution,
  type Transaction,
} from '../../core';
import { defineBuiltinPlugin } from '../../core/plugin';
import { BaseBoardFramePlugin } from './BaseBoardFramePlugin';
import {
  boardFramesIn,
  boardLayerOf,
  placeAmong,
  isBoardShapePlace,
} from './boardFrame.internal';
import {
  appendBoardMember,
  BOARD_GEO_DEFAULT,
  BOARD_GEO_SIZE,
  BOARD_GEO_TYPE,
  BOARD_GEOS,
  BOARD_NOTE_SIZE,
  BOARD_SHAPES_SLOT,
  BOARD_TEXT_SIZE,
  BOARD_TEXT_TYPE,
  type BoardPlace,
  type BoardRestackDirection,
  type BoardShapesRootReader,
  boardShapesRootOf,
  type BoardSize,
  definedProps,
  isBoardGeo,
  isBoardSize,
  isStackingKey,
  restackKeys,
  shapeSelectionMode,
  stackingKeyAboveLayer,
} from './boardGeometry.internal';
import {
  createBoardGeoHtmlCodec,
  createBoardNoteHtmlCodec,
  createBoardTextHtmlCodec,
} from './boardHtml.internal';
import type { BoardMemberEntry, BoardMembers } from './boardMember.internal';
import {
  BOARD_STYLE_KEYS,
  type BoardPropertyDescriptor,
  type BoardStyles,
  boardStyleProperties,
  isBoardStyleKey,
} from './boardStyle.internal';
import {
  boardNanoid as nanoid,
  createBoardNode,
  readInstalledBoardNodeType,
  readTxRootChildren,
  resolveBoardTarget,
} from './vnextBoardCore.internal';

export {
  BOARD_GEO_DEFAULT,
  BOARD_GEO_SIZE,
  BOARD_GEO_TYPE,
  BOARD_GEOS,
  BOARD_NOTE_SIZE,
  BOARD_SHAPES_SLOT,
  BOARD_TEXT_SIZE,
  BOARD_TEXT_TYPE,
  type BoardPlace,
  type BoardRestackDirection,
  type BoardShapesRootReader,
  boardShapesRootOf,
  type BoardSize,
  isBoardGeo,
  isBoardSize,
  isStackingKey,
  restackKeys,
  shapeSelectionMode,
};

/** The members of the board block `board`, in stored order. */
export const boardShapesOf = (
  reader: BoardShapesRootReader,
  members: Pick<BoardMembers, 'membersIn'>,
  board: NodeKey | string
): BoardMemberEntry[] => {
  const root = boardShapesRootOf(reader, board);

  return root ? members.membersIn(root) : [];
};

export type BoardShapeInsertProps<TOwn = Record<string, unknown>> = Readonly<{
  children?: readonly Descendant[];
  frame?: string;
  height?: number;
  width?: number;
  x?: number;
  y?: number;
}> &
  Partial<TOwn>;

const insertShapeInTx = (
  editor: Editor,
  tx: Transaction,
  type: string,
  size: BoardSize,
  defaults: Readonly<Record<string, unknown>>,
  {
    children,
    frame,
    height = size.height,
    width = size.width,
    x = 0,
    y = 0,
    ...own
  }: BoardShapeInsertProps,
  { board }: Readonly<{ board: NodeKey | string }>
): string | undefined => {
  const root = boardShapesRootOf(tx, board);

  if (!root) return undefined;

  const frameType = readInstalledBoardNodeType(
    editor,
    BaseBoardFramePlugin.key
  );
  const shapes = readTxRootChildren(tx, root);
  const place = placeAmong(
    boardFramesIn(shapes, frameType).values(),
    { place: { x, y }, size: { height, width } },
    { requested: frame }
  );

  if (![place.x, place.y, height, width].every(Number.isFinite)) {
    return undefined;
  }

  const shapeId = nanoid();
  const shape = createBoardNode(
    tx.schema,
    type,
    {
      ...defaults,
      ...definedProps(own),
      place,
      shapeId,
      size: { height, width },
      zIndex: stackingKeyAboveLayer(
        shapes,
        boardLayerOf(type, frameType),
        frameType
      ),
    },
    children
  );

  appendBoardMember(tx, root, shape);

  return shapeId;
};

export const runBoardShapeInsert = (
  target: Editor | Transaction,
  key: string,
  size: BoardSize,
  defaults: Readonly<Record<string, unknown>>,
  props: BoardShapeInsertProps,
  options: Readonly<{ board: NodeKey | string }>
): string | undefined => {
  const { editor, tx } = resolveBoardTarget(target);
  const type = readInstalledBoardNodeType(editor, key) ?? key;
  if (tx) {
    return insertShapeInTx(editor, tx, type, size, defaults, props, options);
  }
  let id: string | undefined;
  editor.tx((innerTx) => {
    id = insertShapeInTx(editor, innerTx, type, size, defaults, props, options);
  });
  return id;
};

const BOARD_SHAPE_META = new WeakMap<
  object,
  Readonly<{
    defaults: Readonly<Record<string, unknown>>;
    key: string;
    size: BoardSize;
  }>
>();

/** Inserts a shape defined with `defineBoardShape` onto `options.board` in `target`. */
export const boardShapeInsert = (
  target: Editor | Transaction,
  shape: PluginHandle<any>,
  props: BoardShapeInsertProps,
  options: Readonly<{ board: NodeKey | string }>
): string | undefined => {
  const meta = BOARD_SHAPE_META.get(shape);
  if (!meta) return undefined;
  return runBoardShapeInsert(
    target,
    meta.key,
    meta.size,
    meta.defaults,
    props,
    options
  );
};

/**
 * A board shape kind named `name`: an object block of paragraphs and
 * headings with `properties`, a default `size`, and `styles`, the default of
 * each board style it takes. A style is declared only in `styles`.
 */
export function defineBoardShape<
  const TName extends string,
  _TElement extends ElementNode = ElementNode,
  const TProperties extends Readonly<Record<string, BoardPropertyDescriptor>> =
    Readonly<Record<string, BoardPropertyDescriptor>>,
  const TStyles extends Partial<BoardStyles> = Partial<BoardStyles>,
>(
  name: TName,
  config: Readonly<{
    properties: TProperties & Partial<Record<keyof BoardStyles, never>>;
    size: BoardSize;
    styles: TStyles;
  }>
) {
  const { properties, size, styles } = config;
  const style = Object.keys(properties).find(isBoardStyleKey);

  if (style !== undefined) {
    throw new Error(
      `Board shape "${name}" declares the style "${style}" in its properties; declare it in its styles.`
    );
  }

  const own = {
    place: { kind: 'json', required: true, validate: isBoardShapePlace },
    size: { kind: 'json', required: true, validate: isBoardSize },
    zIndex: { kind: 'string', required: true, validate: isStackingKey },
    ...properties,
    ...boardStyleProperties(styles as Partial<BoardStyles>),
  };

  const defaults: Record<string, unknown> = {};
  for (const key of BOARD_STYLE_KEYS) {
    if (key in styles) {
      const value = (styles as Partial<BoardStyles>)[key];
      if (value !== undefined) defaults[key] = value;
    }
  }
  for (const [k, desc] of Object.entries(properties)) {
    if (
      desc &&
      typeof desc === 'object' &&
      'default' in desc &&
      desc.default !== undefined
    ) {
      defaults[k] = desc.default;
    }
  }

  const htmlCodec =
    name === 'boardNote'
      ? createBoardNoteHtmlCodec()
      : name === BOARD_TEXT_TYPE
        ? createBoardTextHtmlCodec()
        : name === BOARD_GEO_TYPE
          ? createBoardGeoHtmlCodec()
          : undefined;

  const plugin = defineBuiltinPlugin<{
    readonly component?: unknown;
    readonly targetPlugins?: ReadonlyArray<string | { readonly key: string }>;
    readonly [key: string]: unknown;
  }>({
    build({ options }) {
      const allowedTypes = options.targetPlugins?.map((target) =>
        typeof target === 'string' ? target : target.key
      ) ?? ['paragraph', 'heading'];
      const items: Plugin[] = [
        schemaContribution(
          {
            element: {
              content: {
                allowed: {
                  kind: 'types',
                  types: allowedTypes,
                },
              },
              object: true,
              properties: own,
              type: name,
            },
          },
          name
        ),
      ];
      if (htmlCodec) items.push(htmlRule(name, htmlCodec));
      if (options.component != null) {
        items.push(
          provide(componentFacet, {
            component: options.component,
            pluginKey: name,
            type: name,
          })
        );
      }
      return items;
    },
    key: name,
    options: { targetPlugins: undefined },
  });

  BOARD_SHAPE_META.set(plugin, { defaults, key: name, size });
  return plugin;
}
