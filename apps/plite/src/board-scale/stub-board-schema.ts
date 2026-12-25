import {
  BaseBlockquotePlugin,
  BaseBoldPlugin,
  BaseCodePlugin,
  BaseHeadingPlugin,
  BaseItalicPlugin,
  BaseLinkPlugin,
  BaseListPlugin,
  BaseParagraphPlugin,
  BaseUnderlinePlugin,
  componentFacet,
  defineEditorSchema,
  definePlugin as definePlatePlugin,
  type NodeComponent,
  type PluginReference,
  property,
  provide,
  schema,
  schemaContribution,
  target,
  TrailingBlockPlugin,
} from 'platejs';
import { authored } from 'platejs/authored';
import {
  BaseBoardArrowPlugin,
  BaseBoardFramePlugin,
  BaseBoardGeoPlugin,
  BaseBoardNotePlugin,
  BaseBoardPlugin,
  BaseBoardStrokePlugin,
} from 'platejs/board';

import { SHAPE_TYPES } from './stub-board-types.ts';

let shapeIdCount = 0;
const nextShapeId = () => `gen-${(shapeIdCount += 1)}`;

const shapeContent = (types: readonly string[]) =>
  schema.content.types([...types], {
    default: { type: 'paragraph' },
    min: 1,
  });

const boardProperties = {
  end: schema.elementProperty(property.json(), {
    target: target.types(['boardArrow']),
  }),
  fill: schema.elementProperty(property.string(), {
    target: target.types(['boardGeo', 'boardNote']),
  }),
  frame: schema.elementProperty(property.string(), {
    target: target.types(['boardNote', 'boardGeo']),
  }),
  geo: schema.elementProperty(property.string(), {
    target: target.types(['boardGeo']),
  }),
  height: schema.elementProperty(property.number(), {
    target: target.types(['board']),
  }),
  name: schema.elementProperty(property.string(), {
    target: target.types(['boardFrame']),
  }),
  place: schema.elementProperty(property.json(), {
    target: target.types([
      'boardNote',
      'boardGeo',
      'boardArrow',
      'boardFrame',
      'boardStroke',
    ]),
  }),
  points: schema.elementProperty(property.json(), {
    target: target.types(['boardStroke']),
  }),
  shapeId: schema.elementProperty(property.string({ generate: nextShapeId }), {
    landing: 'preserve',
    role: 'metadata',
    target: target.types([...SHAPE_TYPES]),
    typeChange: 'preserve-if-allowed',
    unique: true,
  }),
  size: schema.elementProperty(property.json(), {
    target: target.types([
      'boardNote',
      'boardGeo',
      'boardArrow',
      'boardFrame',
      'boardStroke',
    ]),
  }),
  start: schema.elementProperty(property.json(), {
    target: target.types(['boardArrow']),
  }),
  zIndex: schema.elementProperty(property.string(), {
    target: target.types([...SHAPE_TYPES]),
  }),
};

const boardElements = {
  board: {
    contentRoots: {
      shapes: {
        content: schema.content.types([...SHAPE_TYPES], { min: 0 }),
        ownership: 'exclusive' as const,
        structure: { kind: 'set' as const },
      },
    },
    void: 'block' as const,
  },
  boardArrow: { content: shapeContent(['paragraph']), object: true },
  boardFrame: { void: 'block' as const },
  boardGeo: { content: shapeContent(['paragraph']), object: true },
  boardNote: { content: shapeContent(['heading', 'paragraph']), object: true },
  boardStroke: { void: 'block' as const },
};

export const pliteSchema = defineEditorSchema('board-scale', {
  elements: {
    ...boardElements,
    heading: schema.element.textBlock(),
    paragraph: schema.element.textBlock(),
  },
  id: 'board-scale',
  properties: [
    ...Object.entries(boardProperties).map(([key, entry]) => ({
      ...entry,
      key,
    })),
    schema.elementProperty('level', property.number(), {
      target: target.types(['heading']),
    }),
    schema.elementProperty('indent', property.number(), {
      target: target.types(['paragraph']),
    }),
    schema.elementProperty('listType', property.string(), {
      target: target.types(['paragraph']),
    }),
  ],
  root: schema.content.types(['paragraph', 'heading', 'board'], {
    default: { type: 'paragraph' },
    min: 1,
  }),
  unknown: 'reject',
  version: 1,
});

export type BoardComponents = Partial<
  Record<keyof typeof boardElements, NodeComponent>
>;

const plateShape = (
  type: keyof typeof boardElements,
  components: BoardComponents
) => {
  const shapeSchema = {
    element: {
      ...boardElements[type],
      blockContent: type === 'board',
    },
  };
  const component = components[type];

  return definePlatePlugin({
    build: () => [
      schemaContribution(shapeSchema, type),
      ...(component
        ? [provide(componentFacet, { component, pluginKey: type, type })]
        : []),
    ],
    key: type,
  });
};

const BoardPropertiesPlugin = definePlatePlugin({
  build: () => [
    schemaContribution({ properties: boardProperties }, 'boardProperties'),
  ],
  key: 'boardProperties',
});

const ListPropertiesPlugin = definePlatePlugin({
  build: () => [
    schemaContribution(
      {
        properties: {
          indent: schema.elementProperty(property.number(), {
            target: target.types(['paragraph']),
          }),
          listType: schema.elementProperty(property.string(), {
            target: target.types(['paragraph']),
          }),
        },
      },
      'listProperties'
    ),
  ],
  key: 'listProperties',
});

export const stubBoardPlugins = (components: BoardComponents = {}) => [
  ...(Object.keys(boardElements) as Array<keyof typeof boardElements>).map(
    (type) => plateShape(type, components)
  ),
  BoardPropertiesPlugin,
];

export const NOTE_TARGETS = [BaseParagraphPlugin, BaseHeadingPlugin] as const;

const shippedBoardPlugins = () => [
  BaseBoardPlugin.configure({
    targetPlugins: [
      BaseBoardNotePlugin,
      BaseBoardGeoPlugin,
      BaseBoardArrowPlugin,
      BaseBoardFramePlugin,
      BaseBoardStrokePlugin,
    ],
  }),
  BaseBoardNotePlugin.configure({ targetPlugins: NOTE_TARGETS }),
  BaseBoardGeoPlugin,
  BaseBoardArrowPlugin,
  BaseBoardFramePlugin,
  BaseBoardStrokePlugin,
];

export const plateBoardPlugins = (
  layer: 'plate' | 'composed',
  board?: readonly PluginReference[]
) => {
  const authoredPlugin = authored({ authorId: 'board-scale' });

  return layer === 'plate'
    ? [
        BaseParagraphPlugin,
        BaseHeadingPlugin,
        ListPropertiesPlugin,
        ...stubBoardPlugins(),
        authoredPlugin,
      ]
    : [
        BaseParagraphPlugin,
        BaseHeadingPlugin,
        BaseListPlugin,
        BaseBlockquotePlugin,
        BaseBoldPlugin,
        BaseItalicPlugin,
        BaseUnderlinePlugin,
        BaseCodePlugin,
        BaseLinkPlugin,
        ...(board ?? shippedBoardPlugins()),
        TrailingBlockPlugin,
        authoredPlugin,
      ];
};
