import { isStoredInterchangeUrl } from '../../../interchange';
import type { MarkdownKit } from './markdownHost';

export const PLUGINS = {
  audio: 'audio',
  backgroundColor: 'backgroundColor',
  blockquote: 'blockquote',
  board: 'board',
  bold: 'bold',
  callout: 'callout',
  code: 'code',
  codeBlock: 'codeBlock',
  codeLine: 'codeLine',
  color: 'color',
  column: 'column',
  columnGroup: 'columnGroup',
  database: 'database',
  date: 'date',
  details: 'details',
  detailsSummary: 'detailsSummary',
  equation: 'equation',
  field: 'field',
  file: 'file',
  fontFamily: 'fontFamily',
  fontSize: 'fontSize',
  footnote: 'footnote',
  footnoteDefinition: 'footnoteDefinition',
  heading: 'heading',
  highlight: 'highlight',
  horizontalRule: 'horizontalRule',
  image: 'image',
  indent: 'indent',
  inlineEquation: 'inlineEquation',
  italic: 'italic',
  kbd: 'kbd',
  link: 'link',
  list: 'list',
  markdown: 'markdown',
  mediaEmbed: 'mediaEmbed',
  mention: 'mention',
  paragraph: 'paragraph',
  reference: 'reference',
  script: 'script',
  strikethrough: 'strikethrough',
  table: 'table',
  tableCell: 'tableCell',
  tableRow: 'tableRow',
  textAlign: 'textAlign',
  toc: 'toc',
  underline: 'underline',
  video: 'video',
} as const;

export type MarkdownPropertyValueSpec = Readonly<{
  default?: unknown;
  item?: MarkdownPropertyValueSpec;
  kind: 'boolean' | 'enum' | 'json' | 'number' | 'set' | 'string';
  omitDefault?: boolean;
  required?: boolean;
  validate?: (value: unknown) => boolean;
  values?: readonly string[];
}>;

export type KnownProp = Readonly<{
  key: string;
  placement: 'element' | 'text';
  targetTypes?: readonly string[];
  value?: MarkdownPropertyValueSpec;
}>;

type PropSpec = readonly [
  key: string,
  kind: MarkdownPropertyValueSpec['kind'],
  extra?: Partial<MarkdownPropertyValueSpec>,
];

const BOOLEAN_MARKS = [
  'bold',
  'italic',
  'underline',
  'strikethrough',
  'code',
  'highlight',
  'kbd',
] as const;

const STRING_MARKS = [
  'color',
  'backgroundColor',
  'fontFamily',
  'fontSize',
] as const;

const STATIC_ELEMENT_PROPS: Readonly<
  Record<string, readonly [type: string, props: readonly PropSpec[]]>
> = {
  audio: [
    'audio',
    [
      [
        'url',
        'string',
        { required: true, validate: isStoredInterchangeUrl('media') },
      ],
      ['width', 'json'],
    ],
  ],
  callout: [
    'callout',
    [
      ['variant', 'string'],
      ['icon', 'string'],
      ['backgroundColor', 'string'],
      ['actions', 'json'],
    ],
  ],
  codeBlock: [
    'codeBlock',
    [
      ['language', 'string'],
      ['meta', 'string'],
    ],
  ],
  column: ['column', [['width', 'number']]],
  date: ['date', [['value', 'string']]],
  detailsSummary: ['summary', [['level', 'number']]],
  equation: ['equation', [['latex', 'string']]],
  file: [
    'file',
    [
      [
        'url',
        'string',
        { required: true, validate: isStoredInterchangeUrl('file') },
      ],
      ['name', 'string'],
    ],
  ],
  footnote: ['footnoteReference', [['ref', 'string']]],
  footnoteDefinition: ['footnoteDefinition', [['ref', 'string']]],
  heading: ['heading', [['level', 'number']]],
  image: [
    'image',
    [
      [
        'url',
        'string',
        { required: true, validate: isStoredInterchangeUrl('image') },
      ],
      ['width', 'json'],
      ['alt', 'string'],
      ['naturalHeight', 'number'],
      ['title', 'string'],
      ['align', 'string'],
      ['caption', 'json'],
    ],
  ],
  inlineEquation: ['inlineEquation', [['latex', 'string']]],
  link: [
    'link',
    [
      ['url', 'string', { required: true }],
      ['title', 'string'],
      ['target', 'string'],
    ],
  ],
  mention: [
    'mention',
    [
      ['ref', 'string'],
      ['label', 'string'],
    ],
  ],
  reference: [
    'reference',
    [
      ['ref', 'string'],
      ['alias', 'string'],
      ['blockId', 'string'],
      ['heading', 'string'],
      ['label', 'string'],
      ['quote', 'string'],
      ['revision', 'string'],
      ['root', 'string'],
      ['embed', 'boolean'],
    ],
  ],
  table: ['table', [['colSizes', 'json']]],
  tableCell: [
    'tableCell',
    [
      ['header', 'boolean'],
      ['colSpan', 'number'],
      ['rowSpan', 'number'],
      ['background', 'string'],
    ],
  ],
  tableRow: ['tableRow', [['height', 'number']]],
  video: [
    'video',
    [
      [
        'url',
        'string',
        { required: true, validate: isStoredInterchangeUrl('media') },
      ],
      [
        'sourceUrl',
        'string',
        { validate: isStoredInterchangeUrl('navigation') },
      ],
      ['provider', 'string'],
      ['width', 'json'],
    ],
  ],
};

export const resolvePluginKey = (pluginOrKey: unknown): string | undefined => {
  if (typeof pluginOrKey === 'string') return pluginOrKey;
  if (!pluginOrKey || typeof pluginOrKey !== 'object') return undefined;
  const rec = pluginOrKey as {
    readonly handle?: { readonly key?: unknown; readonly name?: unknown };
    readonly key?: unknown;
    readonly name?: unknown;
  };
  for (const c of [rec.key, rec.name, rec.handle?.key, rec.handle?.name]) {
    if (typeof c === 'string' && c.length > 0) return c;
  }
  return undefined;
};

export const buildKnownPropertyMap = (
  kit: MarkdownKit,
  pluginsByKey: ReadonlyMap<string, unknown>,
  resolveType: (key: string) => string | undefined
): ReadonlyMap<string, readonly KnownProp[]> => {
  const map = new Map<string, KnownProp[]>();
  const add = (
    owner: string,
    key: string,
    placement: 'element' | 'text',
    targetTypes?: readonly string[],
    value?: MarkdownPropertyValueSpec
  ) => {
    let list = map.get(owner);
    if (!list) map.set(owner, (list = []));
    list.push({ key, placement, targetTypes, value });
  };
  const has = (k: string) => kit.plugins.pluginKeys.has(k);
  const targetTypes = (key: string) => {
    const cfg = kit.plugins.pluginOptions.get(key)?.targetPlugins;
    if (Array.isArray(cfg)) {
      return cfg.flatMap((p) => {
        const name = resolvePluginKey(p);
        return name ? [resolveType(name) ?? name] : [];
      });
    }
    return [resolveType('paragraph') ?? 'paragraph'];
  };

  for (const [owner, [elType, specs]] of Object.entries(STATIC_ELEMENT_PROPS)) {
    if (!pluginsByKey.has(owner)) continue;
    for (const [key, kind, extra] of specs) {
      add(owner, key, 'element', [elType], { kind, ...extra });
    }
  }
  if (has('list')) {
    const targets = targetTypes('list');
    if (has('image')) targets.push(resolveType('image') ?? 'image');
    add('list', 'listType', 'element', targets, {
      kind: 'enum',
      values: ['bulleted', 'numbered', 'task'],
    });
    for (const [k, kind] of [
      ['listId', 'string'],
      ['listStart', 'number'],
      ['listRestart', 'number'],
      ['listStyle', 'string'],
      ['checked', 'boolean'],
      ['indent', 'number'],
    ] as const) {
      add('list', k, 'element', targets, { kind });
    }
  }
  if (has('indent')) {
    add('indent', 'indent', 'element', targetTypes('indent'), {
      kind: 'number',
    });
  }
  if (has('textAlign')) {
    const blocks = [...kit.schema.nodes.keys()].filter(
      (t) => !kit.schema.isInline(t)
    );
    if (
      !kit.plugins.disabledPluginKeys?.includes('paragraph') &&
      !blocks.includes('paragraph')
    ) {
      blocks.push('paragraph');
    }
    add(
      'textAlign',
      'textAlign',
      'element',
      blocks.filter((t) => !kit.schema.isVoid(t) && !kit.schema.isObject(t)),
      { kind: 'enum', values: ['left', 'center', 'right', 'justify'] }
    );
  }
  if (has('mediaEmbed')) {
    const t = resolveType('mediaEmbed') ?? 'mediaEmbed';
    add('mediaEmbed', 'url', 'element', [t], {
      kind: 'string',
      required: true,
      validate: isStoredInterchangeUrl('embed'),
    });
    add('mediaEmbed', 'sourceUrl', 'element', [t], {
      kind: 'string',
      validate: isStoredInterchangeUrl('navigation'),
    });
    add('mediaEmbed', 'provider', 'element', [t], { kind: 'string' });
  }
  for (const k of BOOLEAN_MARKS) {
    if (has(k)) {
      add(k, k, 'text', undefined, {
        default: false,
        kind: 'boolean',
        omitDefault: true,
      });
    }
  }
  if (has('script')) {
    add('script', 'script', 'text', undefined, {
      kind: 'enum',
      values: ['sub', 'sup'],
    });
  }
  for (const k of STRING_MARKS) {
    if (has(k)) add(k, k, 'text', undefined, { kind: 'string' });
  }
  for (const pluginKey of kit.plugins.pluginKeys) {
    if (map.has(pluginKey)) continue;
    const elType = resolveType(pluginKey) ?? pluginKey;
    const props = kit.schema.nodes.get(elType)?.properties as
      | Record<string, Record<string, unknown>>
      | undefined;
    if (!props || typeof props !== 'object') continue;
    for (const [propKey, propDesc] of Object.entries(props)) {
      const rv = (
        propDesc?.value && typeof propDesc.value === 'object'
          ? propDesc.value
          : propDesc
      ) as Record<string, unknown> | undefined;
      add(pluginKey, propKey, 'element', [elType], {
        kind: (typeof rv?.kind === 'string'
          ? rv.kind
          : 'string') as MarkdownPropertyValueSpec['kind'],
        ...(rv && 'default' in rv ? { default: rv.default } : {}),
        ...(rv?.omitDefault === true ? { omitDefault: true } : {}),
        ...(rv?.required === true ? { required: true } : {}),
        ...(typeof rv?.validate === 'function'
          ? { validate: rv.validate as (v: unknown) => boolean }
          : {}),
        ...(Array.isArray(rv?.values)
          ? { values: rv.values as readonly string[] }
          : {}),
      });
    }
  }
  return map;
};
