import {
  MAIN_ROOT_KEY,
  isElementNode,
  type Descendant,
  type DocumentValue,
  type ElementNode,
  type Path,
  type Range,
  type SchemaIdentity,
  type Selection,
} from '../core';
import { TARGET_LOWER_SYMBOL, targetResolvers } from '../core/schema-targets';
import {
  isCanonicalBlobUri,
  isSafeInterchangeCssValue,
  sanitizeInterchangeUrl,
  type InterchangeUrlRole,
} from '../interchange';
import { isPlainRecord } from './envelope.internal';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;
const TO_DATE_STRING_REGEX =
  /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{2}) (\d{4})$/;

/** Parse v53 `Date.prototype.toDateString()` values in UTC. */
export const parseLegacyDateValue = (text: string): string | undefined => {
  const match = TO_DATE_STRING_REGEX.exec(text.trim());

  if (!match) return undefined;
  const [, weekday, monthName, dayText, yearText] = match;
  const year = Number(yearText);
  const month = MONTHS.indexOf(monthName as (typeof MONTHS)[number]);
  const day = Number(dayText);
  const date = new Date(Date.UTC(year, month, day));

  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month ||
    date.getUTCDate() !== day ||
    WEEKDAYS[date.getUTCDay()] !== weekday
  ) {
    return undefined;
  }

  return `${yearText}-${String(month + 1).padStart(2, '0')}-${dayText}`;
};

const isAllowedMigrationBlobUrl = (trimmed: string): boolean =>
  isCanonicalBlobUri(trimmed) ||
  /^blob:https?:\/\/[^/\s]+\/[A-Za-z0-9._-]+$/i.test(trimmed);

const validateMigrationUrl = (
  value: unknown,
  role: InterchangeUrlRole
): boolean => {
  if (typeof value !== 'string') return false;
  if (value === '') return true;
  const trimmed = value.trim();

  if (role === 'embed' && !/^https?:\/\//i.test(trimmed)) return false;
  if (role === 'media') {
    if (/^(?:data|mailto|tel):/i.test(trimmed)) return false;
    if (isAllowedMigrationBlobUrl(trimmed)) return true;
  }
  if (role === 'image' && isAllowedMigrationBlobUrl(trimmed)) return true;

  return sanitizeInterchangeUrl(value, role) !== null;
};

const isSafeQuotedFontFamilyList = (value: string): boolean => {
  const trimmed = value.trim();

  if (!trimmed) return false;

  const parts: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;

  for (const ch of trimmed) {
    const code = ch.charCodeAt(0);

    if (code <= 0x1f || code === 0x7f) return false;

    if (quote) {
      if (ch === '\\') return false;
      current += ch;
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
    } else if (ch === ',') {
      parts.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (quote !== null) return false;
  parts.push(current.trim());

  if (parts.length === 0) return false;

  for (const part of parts) {
    if (!part) return false;
    if (
      (part.startsWith('"') && part.endsWith('"') && part.length >= 2) ||
      (part.startsWith("'") && part.endsWith("'") && part.length >= 2)
    ) {
      if (part.slice(1, -1).includes(part[0])) return false;
      continue;
    }
    if (!isSafeInterchangeCssValue(part, 'fontFamily')) return false;
  }

  return true;
};

const validateMigrationCssMark = (property: string, value: unknown): boolean =>
  typeof value === 'string' &&
  value.trim() !== '' &&
  (property === 'fontFamily'
    ? isSafeQuotedFontFamilyList(value)
    : isSafeInterchangeCssValue(value, property));

export type BoardStyleSize = 'l' | 'm' | 's' | 'xl';
export type BoardPlace = Readonly<{ x: number; y: number }>;

export const BOARD_SHAPES_SLOT = 'shapes';

// Default medium board stroke reach: 8 * (0.5 - 0.5 * (0.5 - 1)) = 6.
export const BOARD_STROKE_REACH = 6;

export type BuiltinProperty = Readonly<{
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

export type BuiltinElement = Readonly<{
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
  properties?: readonly BuiltinProperty[];
  type: string;
  void?: boolean;
  voidKind?: 'block' | 'inline' | null;
}>;

export type BuiltinPlugin = Readonly<{
  autoDependencies?: readonly string[];
  element?: BuiltinElement;
  family: string;
  properties?: readonly BuiltinProperty[];
  propertyKey?: string;
}>;

type ContentSpec = NonNullable<BuiltinElement['content']>;
type PropKind = BuiltinProperty['kind'];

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
  targetTypes: BuiltinProperty['targetTypes'] = 'self'
): BuiltinProperty[] =>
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
): BuiltinProperty => ({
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
  targetTypes?: BuiltinProperty['targetTypes']
): BuiltinProperty => ({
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
  elPatch?: Partial<BuiltinElement>,
  deps?: readonly string[]
): BuiltinPlugin => ({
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
): BuiltinPlugin => ({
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
): BuiltinPlugin => ({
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
): BuiltinPlugin => ({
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
  extra?: Partial<BuiltinElement>
): BuiltinPlugin =>
  block(type, C_TEXT, undefined, { void: true, voidKind: 'block', ...extra });

const textMarks = (names: string, fn: (k: string) => BuiltinProperty) =>
  Object.fromEntries(
    names
      .split(' ')
      .map((k) => [
        k,
        { family: k, properties: [fn(k)] } satisfies BuiltinPlugin,
      ])
  );

const buildBuiltInPluginMetadata = (): Readonly<
  Record<string, BuiltinPlugin>
> => {
  const BOARD_SHAPES =
    'boardArrow boardFrame boardGeo boardImage boardNote boardStroke boardText'.split(
      ' '
    );
  const C_BOARD = cTyped(['paragraph', 'heading']);
  const B_BASE = 'shapeId place:object size:object zIndex';
  const B_STROKE = 'opacity:number=1 strokeColor=currentColor strokeWidth=m';
  const TEXT_BLOCKS = ['paragraph', 'heading', 'summary'] as const;
  const EL_ONLY: Partial<BuiltinElement> = { groups: ['element'] };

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
export const BUILTIN_PLUGIN_METADATA: Readonly<Record<string, BuiltinPlugin>> =
  /*#__PURE__*/
  buildBuiltInPluginMetadata();

export type PropertyQuery = Readonly<{
  ancestors?: readonly string[];
  key: string;
  placement: 'element' | 'text';
  root?: string | null;
  type?: string;
}>;

export type PropertyValue = Readonly<{
  default?: unknown;
  generate?: () => unknown;
  generated?: boolean;
  kind: string;
  omitDefault?: boolean;
  required?: boolean;
  validate?: (value: unknown) => boolean;
  values?: readonly unknown[];
}>;

export type PropertyRule = Readonly<{
  id: string;
  key: string | Readonly<{ kind: 'prefix'; prefix: string }>;
  owner: string;
  placement: 'element' | 'text';
  role?: 'content' | 'metadata';
  target: unknown;
  unique?: boolean;
  value: PropertyValue;
}>;

export type ContentRule = Readonly<{
  allowedElementTypes: readonly string[];
  allowsText: boolean;
  allowsUnknownElements: boolean;
  default: Readonly<{ type: string }> | 'text' | null;
  max: number | null;
  min: number;
}>;

export type ElementRule = Readonly<{
  behavior: Readonly<{
    contentMarks?: false;
    inline: boolean;
    object: boolean;
    void: boolean;
    voidKind: 'block' | 'inline' | null;
  }>;
  content: ContentRule;
  contentRoots: Readonly<
    Record<
      string,
      Readonly<{
        content: ContentRule;
        ownership: string;
      }>
    >
  >;
  groups: ReadonlySet<string>;
  type: string;
}>;

export type ModelBinding = Readonly<{
  elementType?: string;
  family: string;
  name: string;
  propertyIds: readonly string[];
  propertyKey?: string;
}>;

export type RecordSetRule = Readonly<{
  namedBy?: Readonly<{
    names: (record: Record<string, unknown>) => readonly string[];
    set: string;
  }>;
}>;

export interface MigrationSchemaConfig {
  readonly fingerprint?: string;
  readonly id?: string;
  readonly kind?: 'named';
  readonly overrides?: readonly unknown[];
  readonly properties?: Readonly<Record<string, unknown>> | readonly unknown[];
  readonly root?: unknown;
  readonly unknown?: 'preserve' | 'reject';
  readonly version?: number;
}

export interface SchemaIndex {
  readonly elementProperties: readonly PropertyRule[];
  readonly elements: ReadonlyMap<string, ElementRule>;
  readonly recordSets: ReadonlyMap<string, RecordSetRule>;
  readonly schemaConfig?: MigrationSchemaConfig;
  readonly schemaIdentity: SchemaIdentity;
  readonly textProperties: readonly PropertyRule[];
  readonly unknownPolicy: 'preserve' | 'reject';
}

export interface MigrationSchema {
  readonly assertDocument: (doc: DocumentValue) => DocumentValue;
  readonly element: (type: string) => ElementRule | undefined;
  readonly fitDocument: (
    doc: DocumentValue,
    options?: Readonly<{ elementIds?: 'fill' | 'mint' }>
  ) => DocumentValue;
  readonly fitDocumentAndMapPositions: (
    doc: DocumentValue,
    options: Readonly<{
      elementIds?: 'fill' | 'mint';
      ranges?: readonly Range[];
      report?: boolean;
      selection?: Readonly<{ root: string; selection: NonNullable<Selection> }>;
    }>
  ) => Readonly<{
    document: DocumentValue;
    ranges: ReadonlyArray<Range | null>;
    repairs?: ReadonlyArray<{ code: string; impact: string }>;
    selection?: NonNullable<Selection>;
  }>;
  readonly fitDocumentWithReport: (
    doc: DocumentValue,
    options?: Readonly<{ elementIds?: 'fill' | 'mint' }>
  ) => Readonly<{
    document: DocumentValue;
    repairs: ReadonlyArray<{ code: string; impact: string }>;
  }>;
  readonly hasAuthored: boolean;
  readonly identity: () => SchemaIdentity;
  readonly isInline: (typeOrNode: ElementNode | string) => boolean;
  readonly isOpaqueUnknownElement: (element: ElementNode) => boolean;
  readonly isVoid: (typeOrNode: ElementNode | string) => boolean;
  readonly landTextPropertiesAt: (
    marks: Readonly<Record<string, unknown>>,
    at: Readonly<{ path: Path; root: string; value: DocumentValue }>
  ) => Readonly<Record<string, unknown>>;
  readonly modelBindings: ReadonlyMap<string, ModelBinding>;
  readonly property: {
    (query: PropertyQuery): PropertyRule | null;
    (name: string): boolean;
  };
  readonly declaresText: (key: string) => boolean;
  readonly unknownPolicy: 'preserve' | 'reject';
  readonly verifyCompatiblePersistedLoad: <T>(
    sourceSchema: SchemaIdentity,
    run: () => Readonly<{
      completed: DocumentValue;
      fitted: DocumentValue;
      inputRecords?: DocumentValue['records'];
      repaired: DocumentValue;
      repairs?: ReadonlyArray<{ code: string; impact: string }>;
      result: T;
    }>
  ) => T;
}

export const defaultTextContent = (
  allowsUnknownElements: boolean
): ContentRule => ({
  allowedElementTypes: [],
  allowsText: true,
  allowsUnknownElements,
  default: 'text',
  max: null,
  min: 1,
});

export const matchPropertyKey = (
  propKey: PropertyRule['key'],
  key: string
): boolean =>
  typeof propKey === 'string'
    ? propKey === key
    : key.startsWith(propKey.prefix);

export const matchesTarget = (
  targetSpec: unknown,
  type: string | undefined,
  groups: ReadonlySet<string>,
  ancestors: readonly string[],
  root: string | null,
  elementsMap: ReadonlyMap<string, ElementRule>
): boolean => {
  if (!targetSpec || typeof targetSpec !== 'object') return true;
  const rec = targetSpec as Record<string, unknown>;

  const match = (spec: unknown) =>
    matchesTarget(spec, type, groups, ancestors, root, elementsMap);
  const inner = rec.target ?? rec.inner;
  const list = Array.isArray(rec.targets) ? rec.targets : [];
  switch (rec.kind) {
    case 'type': {
      return type !== undefined && rec.type === type;
    }
    case 'types':
    case 'elements': {
      return (
        type !== undefined &&
        Array.isArray(rec.types) &&
        rec.types.includes(type)
      );
    }
    case 'group': {
      return typeof rec.group === 'string' && groups.has(rec.group);
    }
    case 'root': {
      return (
        (root ?? MAIN_ROOT_KEY) ===
        (typeof rec.root === 'string' ? rec.root : MAIN_ROOT_KEY)
      );
    }
    case 'parent': {
      const parent = ancestors[0];
      return (
        !!parent &&
        matchesTarget(
          inner,
          parent,
          elementsMap.get(parent)?.groups ?? new Set(['element']),
          ancestors.slice(1),
          root,
          elementsMap
        )
      );
    }
    case 'not': {
      return !match(inner);
    }
    case 'and': {
      return list.every(match);
    }
    case 'or': {
      return list.some(match);
    }
    default: {
      return true;
    }
  }
};
const VALUE_KIND_CHECKERS: Readonly<
  Record<string, (value: unknown, values?: readonly unknown[]) => boolean>
> = {
  array: (value) => Array.isArray(value),
  boolean: (value) => typeof value === 'boolean',
  counter: (value) => typeof value === 'number' && Number.isFinite(value),
  enum: (value, values) =>
    Array.isArray(values) ? values.includes(value) : true,
  number: (value) => typeof value === 'number' && Number.isFinite(value),
  object: (value) => isPlainRecord(value),
  set: (value) => Array.isArray(value),
  string: (value) => typeof value === 'string',
};

export const validateProperty = (
  prop: PropertyRule,
  value: unknown,
  keyLabel: string,
  nodeKind: 'element' | 'text'
): void => {
  const { kind, validate, values } = prop.value;
  const check = VALUE_KIND_CHECKERS[kind];

  if (check && !check(value, values)) {
    throw new Error(
      `Editor ${nodeKind} property "${keyLabel}" must be ${kind}.`
    );
  }
  if (validate && !validate(value)) {
    throw new Error(
      `Editor ${nodeKind} property "${keyLabel}" fails custom property validation.`
    );
  }
};

export const isValidProperty = (
  prop: PropertyRule,
  value: unknown
): boolean => {
  try {
    const keyLabel =
      typeof prop.key === 'string' ? prop.key : `${prop.key.prefix}*`;

    validateProperty(prop, value, keyLabel, prop.placement);

    return true;
  } catch {
    return false;
  }
};

export const lowerTarget = (
  targetSpec: unknown,
  resolveRef: (ref: unknown) => string | undefined
): unknown => {
  if (!targetSpec || typeof targetSpec !== 'object') return targetSpec;
  const lowerFn =
    targetResolvers.get(targetSpec) ??
    (targetSpec as Record<PropertyKey, unknown>)[TARGET_LOWER_SYMBOL];

  if (typeof lowerFn === 'function') {
    return (lowerFn as (resolve: (s: unknown) => string | undefined) => object)(
      resolveRef
    );
  }
  if (!isPlainRecord(targetSpec)) return targetSpec;
  if (targetSpec.kind === 'parent' || targetSpec.kind === 'not') {
    const inner = targetSpec.target ?? targetSpec.inner;

    return {
      ...targetSpec,
      ...(targetSpec.target !== undefined
        ? { target: lowerTarget(inner, resolveRef) }
        : {}),
      ...(targetSpec.inner !== undefined
        ? { inner: lowerTarget(inner, resolveRef) }
        : {}),
    };
  }
  if (
    (targetSpec.kind === 'and' || targetSpec.kind === 'or') &&
    Array.isArray(targetSpec.targets)
  ) {
    return {
      ...targetSpec,
      targets: targetSpec.targets.map((t) => lowerTarget(t, resolveRef)),
    };
  }

  return targetSpec;
};

export const parseRecordSets = (
  rawRecords: Record<string, unknown>,
  recordSets: Map<string, RecordSetRule>
): void => {
  for (const [setName, rawSet] of Object.entries(rawRecords)) {
    const namedBy =
      isPlainRecord(rawSet) &&
      isPlainRecord(rawSet.namedBy) &&
      typeof rawSet.namedBy.set === 'string' &&
      typeof rawSet.namedBy.names === 'function'
        ? {
            names: rawSet.namedBy.names as (
              record: Record<string, unknown>
            ) => readonly string[],
            set: rawSet.namedBy.set,
          }
        : undefined;

    recordSets.set(setName, namedBy ? { namedBy } : {});
  }
};

export const collectAncestorTypes = (
  rootChildren: readonly Descendant[],
  path: Path
): readonly string[] => {
  const ancestors: string[] = [];
  let cur: readonly Descendant[] = rootChildren;

  for (let i = 0; i < path.length - 1; i += 1) {
    const node = cur[path[i]];

    if (!isElementNode(node)) break;
    ancestors.unshift(node.type);
    cur = node.children;
  }

  return ancestors;
};
