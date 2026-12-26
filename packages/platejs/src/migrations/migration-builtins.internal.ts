import type { InterchangeUrlRole } from '../interchange';
import {
  parseLegacyDateValue,
  validateMigrationCssMark,
  validateMigrationUrl,
} from './migration-validators.internal';

export { parseLegacyDateValue };

export type BoardStyleSize = 'l' | 'm' | 's' | 'xl';
export type BoardPlace = Readonly<{ x: number; y: number }>;

export const BOARD_SHAPES_SLOT = 'shapes';

// Default medium board stroke reach: 8 * (0.5 - 0.5 * (0.5 - 1)) = 6.
export const BOARD_STROKE_REACH = 6;

export type BuiltInPropertySpec = Readonly<{
  default?: unknown;
  id?: string;
  key: string | Readonly<{ kind: 'prefix'; prefix: string }>;
  kind: 'array' | 'boolean' | 'enum' | 'json' | 'number' | 'object' | 'string';
  omitDefault?: boolean;
  placement: 'element' | 'text';
  required?: boolean;
  role?: 'content' | 'metadata';
  targetTypes?: readonly string[] | 'all-blocks' | 'all-elements' | 'self';
  unique?: boolean;
  validate?: (value: unknown) => boolean;
  values?: readonly unknown[];
}>;

export type BuiltInElementSpec = Readonly<{
  content?: Readonly<{
    allowedElementTypes: readonly string[];
    allowsText: boolean;
    allowsUnknownElements: boolean;
    default?: Readonly<{ type: string }> | 'text' | null;
    max?: number | null;
    min?: number;
  }>;
  contentMarks?: false;
  contentRoots?: Readonly<
    Record<
      string,
      Readonly<{
        allowedElementTypes: readonly string[];
        allowsText: boolean;
        allowsUnknownElements: boolean;
        ownership: string;
      }>
    >
  >;
  groups?: readonly string[];
  inline?: boolean;
  object?: boolean;
  properties?: readonly BuiltInPropertySpec[];
  type: string;
  void?: boolean;
  voidKind?: 'block' | 'inline' | null;
}>;

export type BuiltInPluginMetadata = Readonly<{
  autoDependencies?: readonly string[];
  element?: BuiltInElementSpec;
  family: string;
  properties?: readonly BuiltInPropertySpec[];
  propertyKey?: string;
}>;

type ContentSpec = NonNullable<BuiltInElementSpec['content']>;
type PropKind = BuiltInPropertySpec['kind'];

const VALIDATORS: Readonly<Record<string, (v: unknown) => boolean>> = {
  headingLevel: (v) =>
    typeof v === 'number' && Number.isSafeInteger(v) && v >= 1 && v <= 6,
  int: (v) => typeof v === 'number' && Number.isSafeInteger(v),
  nonNeg: (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0,
  posInt: (v) => typeof v === 'number' && Number.isSafeInteger(v) && v > 0,
  posNum: (v) => typeof v === 'number' && Number.isFinite(v) && v > 0,
};

const C_TEXT: ContentSpec = {
  allowedElementTypes: [],
  allowsText: true,
  allowsUnknownElements: false,
  default: 'text',
  min: 1,
};
const C_OPEN: ContentSpec = {
  allowedElementTypes: [],
  allowsText: false,
  allowsUnknownElements: true,
  default: { type: 'paragraph' },
  min: 1,
};
const cTyped = (types: readonly string[]): ContentSpec => ({
  allowedElementTypes: types,
  allowsText: false,
  allowsUnknownElements: false,
  default: { type: types[0] },
  min: 1,
});

// Token syntax: `key[!][:kind][@validator][=default]`
const parseProps = (
  spec: string,
  targetTypes: BuiltInPropertySpec['targetTypes'] = 'self'
): BuiltInPropertySpec[] =>
  spec.split(' ').map((token) => {
    const [head, rawDefault] = token.split('=');
    const [keyAndKind, validatorName] = head.split('@');
    const [rawKey, kind = 'string'] = keyAndKind.split(':');
    const required = rawKey.endsWith('!');
    const validate = validatorName ? VALIDATORS[validatorName] : undefined;

    return {
      ...(rawDefault !== undefined
        ? { default: kind === 'number' ? Number(rawDefault) : rawDefault }
        : {}),
      key: required ? rawKey.slice(0, -1) : rawKey,
      kind: kind as PropKind,
      placement: 'element',
      ...(required ? { required: true } : {}),
      targetTypes,
      ...(validate ? { validate } : {}),
    };
  });

const urlProp = (
  key: string,
  role: InterchangeUrlRole,
  required = false
): BuiltInPropertySpec => ({
  key,
  kind: 'string',
  placement: 'element',
  ...(required ? { required: true } : {}),
  targetTypes: 'self',
  validate: (v) => validateMigrationUrl(v, role),
});

const enumProp = (
  key: string,
  values: string,
  placement: 'element' | 'text',
  targetTypes?: BuiltInPropertySpec['targetTypes']
): BuiltInPropertySpec => ({
  key,
  kind: 'enum',
  placement,
  ...(targetTypes ? { targetTypes } : {}),
  values: values.split(' '),
});

const block = (
  family: string,
  content: ContentSpec,
  props?: string,
  elPatch?: Partial<BuiltInElementSpec>,
  deps?: readonly string[]
): BuiltInPluginMetadata => ({
  ...(deps ? { autoDependencies: deps } : {}),
  element: {
    content,
    groups: ['block', 'element'],
    ...(props ? { properties: parseProps(props) } : {}),
    type: family,
    ...elPatch,
  },
  family,
});

const media = (
  type: string,
  role: InterchangeUrlRole,
  extra: string
): BuiltInPluginMetadata => ({
  element: {
    content: C_TEXT,
    groups: ['block', 'element', 'media'],
    object: true,
    properties: [
      urlProp('url', role, true),
      urlProp('sourceUrl', 'navigation'),
      ...parseProps(extra),
    ],
    type,
  },
  family: type,
});

const shape = (
  type: string,
  content: ContentSpec,
  props: string,
  isVoid = false
): BuiltInPluginMetadata => ({
  element: {
    content,
    groups: ['boardShape', 'element'],
    properties: parseProps(props),
    type,
    ...(isVoid ? { void: true, voidKind: 'block' } : {}),
  },
  family: type,
});

const inlineVoid = (
  family: string,
  props: string,
  type = family,
  deps?: readonly string[]
): BuiltInPluginMetadata => ({
  ...(deps ? { autoDependencies: deps } : {}),
  element: {
    content: C_TEXT,
    groups: ['inline', 'element'],
    inline: true,
    properties: parseProps(props),
    type,
    void: true,
    voidKind: 'inline',
  },
  family,
});

const blockVoid = (
  type: string,
  extra?: Partial<BuiltInElementSpec>
): BuiltInPluginMetadata =>
  block(type, C_TEXT, undefined, { void: true, voidKind: 'block', ...extra });

const textMarks = (names: string, fn: (k: string) => BuiltInPropertySpec) =>
  Object.fromEntries(
    names
      .split(' ')
      .map((k) => [
        k,
        { family: k, properties: [fn(k)] } satisfies BuiltInPluginMetadata,
      ])
  );

const buildBuiltInPluginMetadata = (): Readonly<
  Record<string, BuiltInPluginMetadata>
> => {
  const BOARD_SHAPES =
    'boardArrow boardFrame boardGeo boardImage boardNote boardStroke boardText'.split(
      ' '
    );
  const C_BOARD = cTyped(['paragraph', 'heading']);
  const B_BASE = 'shapeId place:object size:object zIndex';
  const B_STROKE = 'opacity:number=1 strokeColor=currentColor strokeWidth=m';
  const TEXT_BLOCKS = ['paragraph', 'heading', 'summary'] as const;
  const EL_ONLY: Partial<BuiltInElementSpec> = { groups: ['element'] };

  return {
    ...textMarks(
      'bold code highlight italic kbd strikethrough underline',
      (k) => ({ key: k, kind: 'boolean', omitDefault: true, placement: 'text' })
    ),
    ...textMarks('backgroundColor color fontFamily fontSize', (k) => ({
      key: k,
      kind: 'string',
      placement: 'text',
      validate: (v) => validateMigrationCssMark(k, v),
    })),
    audio: media('audio', 'media', 'width:json'),
    authored: {
      family: 'authored',
      properties: [
        {
          key: 'authored',
          kind: 'json',
          placement: 'element',
          role: 'metadata',
          targetTypes: 'all-elements',
        },
        { key: 'authored', kind: 'json', placement: 'text', role: 'metadata' },
      ],
    },
    blockquote: block('blockquote', C_OPEN),
    board: blockVoid('board', {
      contentRoots: {
        [BOARD_SHAPES_SLOT]: {
          allowedElementTypes: [...BOARD_SHAPES],
          allowsText: false,
          allowsUnknownElements: false,
          ownership: 'exclusive',
        },
      },
      properties: parseProps('height:number childRoots:object'),
    }),
    boardArrow: shape(
      'boardArrow',
      C_BOARD,
      `shapeId start:object end:object zIndex dash=solid ${B_STROKE} textSize=s`
    ),
    boardFrame: shape('boardFrame', C_TEXT, `${B_BASE} name`, true),
    boardGeo: shape(
      'boardGeo',
      C_BOARD,
      `shapeId geo place:object size:object zIndex dash=solid fill=none ${B_STROKE} textSize=m`
    ),
    boardImage: shape('boardImage', cTyped(['image']), B_BASE),
    boardNote: shape('boardNote', C_BOARD, B_BASE),
    boardStroke: shape(
      'boardStroke',
      C_TEXT,
      `shapeId place:object size:object points:array zIndex ${B_STROKE}`,
      true
    ),
    boardText: shape(
      'boardText',
      C_BOARD,
      `shapeId autoSize:boolean place:object size:object zIndex opacity:number=1 textSize=m`
    ),
    callout: block(
      'callout',
      C_OPEN,
      'icon variant backgroundColor actions:array'
    ),
    codeBlock: block('codeBlock', C_TEXT, 'language', { contentMarks: false }),
    column: block('column', C_OPEN, 'width:number@posNum', EL_ONLY),
    columnGroup: block(
      'columnGroup',
      cTyped(['column']),
      undefined,
      undefined,
      ['column']
    ),
    comments: { family: 'comments' },
    date: inlineVoid('date', 'value!'),
    details: block('details', C_OPEN, 'open:boolean', undefined, [
      'detailsSummary',
    ]),
    detailsSummary: block('detailsSummary', C_TEXT, 'level:number', {
      groups: ['element'],
      type: 'summary',
    }),
    equation: blockVoid('equation', { properties: parseProps('latex!') }),
    file: media('file', 'media', 'name width:json'),
    footnote: inlineVoid('footnote', 'ref!', 'footnoteReference', [
      'footnoteDefinition',
    ]),
    footnoteDefinition: block('footnoteDefinition', C_OPEN, 'ref!'),
    heading: block('heading', C_TEXT, 'level:number@headingLevel'),
    horizontalRule: blockVoid('horizontalRule'),
    image: media(
      'image',
      'image',
      'alt naturalWidth:number@posInt naturalHeight:number@posInt width:json crop:object focus:object wrap wrapMargin:number'
    ),
    indent: {
      family: 'indent',
      properties: parseProps('indent:number@posInt', 'all-blocks'),
    },
    inlineEquation: inlineVoid('inlineEquation', 'latex!'),
    lineHeight: {
      family: 'lineHeight',
      properties: parseProps('lineHeight:number@posNum', TEXT_BLOCKS),
    },
    link: {
      element: {
        content: C_TEXT,
        groups: ['inline', 'element'],
        inline: true,
        properties: [
          urlProp('url', 'navigation', true),
          ...parseProps('target'),
        ],
        type: 'link',
      },
      family: 'link',
    },
    list: {
      family: 'list',
      properties: [
        enumProp('listType', 'bulleted numbered task', 'element', 'all-blocks'),
        ...parseProps(
          'listStyle listStart:number@int listRestart:number@int listId checked:boolean',
          'all-blocks'
        ),
      ],
    },
    mediaEmbed: media('mediaEmbed', 'embed', 'provider width:json'),
    mention: inlineVoid('mention', 'ref! label'),
    paragraph: block('paragraph', C_TEXT),
    script: {
      family: 'script',
      properties: [enumProp('script', 'sub sup', 'text')],
      propertyKey: 'script',
    },
    table: block(
      'table',
      cTyped(['tableRow']),
      'columnWidths:array marginLeft:number@nonNeg',
      undefined,
      ['tableRow', 'tableCell']
    ),
    tableCell: block(
      'tableCell',
      C_OPEN,
      'header:boolean colSpan:number@posInt rowSpan:number@posInt backgroundColor borders:object',
      EL_ONLY
    ),
    tableRow: block(
      'tableRow',
      cTyped(['tableCell']),
      'height:number@posNum',
      EL_ONLY,
      ['tableCell']
    ),
    textAlign: {
      family: 'textAlign',
      properties: [
        enumProp(
          'textAlign',
          'center end justify left right start',
          'element',
          TEXT_BLOCKS
        ),
      ],
    },
    toc: blockVoid('toc'),
    video: media('video', 'media', 'provider width:json'),
  };
};

/**
 * Layer-3-safe metadata registry for first-party Plate plugins.
 * Used when plugins are passed without an explicit `spec.schema` block.
 */
export const BUILTIN_PLUGIN_METADATA: Readonly<
  Record<string, BuiltInPluginMetadata>
> =
  /*#__PURE__*/
  buildBuiltInPluginMetadata();
