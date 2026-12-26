import {
  type InterchangeUrlRole,
  isCanonicalBlobUri,
  isSafeInterchangeCssValue,
  sanitizeInterchangeUrl,
} from '../interchange';

export type BoardStyleSize = 'l' | 'm' | 's' | 'xl';
export type BoardPlace = Readonly<{ x: number; y: number }>;

export const BOARD_SHAPES_SLOT = 'shapes';

// Default medium board stroke reach: 8 * (0.5 - 0.5 * (0.5 - 1)) = 6.
export const BOARD_STROKE_REACH = 6;

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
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
];
const TO_DATE_STRING_REGEX =
  /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{2}) (\d{4})$/;

/** Parse v53 `Date.prototype.toDateString()` values in UTC. */
export const parseLegacyDateValue = (text: string): string | undefined => {
  const match = TO_DATE_STRING_REGEX.exec(text.trim());

  if (!match) return undefined;

  const [, weekday, monthName, dayText, yearText] = match;
  const year = Number(yearText);
  const month = MONTHS.indexOf(monthName);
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
  role: InterchangeUrlRole,
  allowEmpty = true
): boolean => {
  if (typeof value !== 'string') return false;
  if (value === '') return allowEmpty;
  const trimmed = value.trim();
  if (role === 'embed' && !/^https?:\/\//i.test(trimmed)) {
    return false;
  }
  if (role === 'media') {
    if (/^(?:data|mailto|tel):/i.test(trimmed)) return false;
    if (isAllowedMigrationBlobUrl(trimmed)) return true;
  }
  if (role === 'image' && isAllowedMigrationBlobUrl(trimmed)) {
    return true;
  }
  return sanitizeInterchangeUrl(value, role) !== null;
};

const isSafeQuotedFontFamilyList = (value: string): boolean => {
  const trimmed = value.trim();

  if (!trimmed) return false;

  // Split by commas outside single/double quotes; each part must be either
  // a properly quoted font name (no unescaped quotes/backslashes) or a safe CSS identifier list.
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
      const inner = part.slice(1, -1);

      if (inner.includes(part[0])) return false;
      continue;
    }
    if (!isSafeInterchangeCssValue(part, 'fontFamily')) return false;
  }

  return true;
};

const validateMigrationCssMark = (
  property: string,
  value: unknown
): boolean => {
  if (typeof value !== 'string') return false;
  if (value.trim() === '') return false;
  if (property === 'fontFamily') {
    return isSafeQuotedFontFamilyList(value);
  }
  return isSafeInterchangeCssValue(value, property);
};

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

const ALL_BOARD_SHAPES = [
  'boardArrow',
  'boardFrame',
  'boardGeo',
  'boardImage',
  'boardNote',
  'boardStroke',
  'boardText',
] as const;

const TEXT_ALIGN_VALUES = [
  'center',
  'end',
  'justify',
  'left',
  'right',
  'start',
] as const;

const isFinitePositiveNumber = (v: unknown) =>
  typeof v === 'number' && Number.isFinite(v) && v > 0;
const isPositiveSafeInt = (v: unknown) =>
  typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/**
 * Layer-3-safe metadata registry for first-party Plate plugins.
 * Used when plugins are passed without an explicit `spec.schema` block.
 */
export const BUILTIN_PLUGIN_METADATA: Readonly<
  Record<string, BuiltInPluginMetadata>
> = {
  audio: {
    element: {
      content: {
        allowedElementTypes: [],
        allowsText: true,
        allowsUnknownElements: false,
        default: 'text',
        min: 1,
      },
      groups: ['block', 'element', 'media'],
      object: true,
      properties: [
        {
          key: 'url',
          kind: 'string',
          placement: 'element',
          required: true,
          targetTypes: 'self',
          validate: (v) => validateMigrationUrl(v, 'media', true),
        },
        {
          key: 'sourceUrl',
          kind: 'string',
          placement: 'element',
          targetTypes: 'self',
          validate: (v) => validateMigrationUrl(v, 'navigation', true),
        },
        {
          key: 'width',
          kind: 'json',
          placement: 'element',
          targetTypes: 'self',
        },
      ],
      type: 'audio',
    },
    family: 'audio',
  },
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
      {
        key: 'authored',
        kind: 'json',
        placement: 'text',
        role: 'metadata',
      },
    ],
  },
  backgroundColor: {
    family: 'backgroundColor',
    properties: [
      {
        key: 'backgroundColor',
        kind: 'string',
        placement: 'text',
        validate: (v) => validateMigrationCssMark('backgroundColor', v),
      },
    ],
  },
  blockquote: {
    element: {
      content: {
        allowedElementTypes: [],
        allowsText: false,
        allowsUnknownElements: true,
        default: { type: 'paragraph' },
        min: 1,
      },
      groups: ['block', 'element'],
      type: 'blockquote',
    },
    family: 'blockquote',
  },
  board: {
    element: {
      content: {
        allowedElementTypes: [],
        allowsText: true,
        allowsUnknownElements: false,
        default: 'text',
        min: 1,
      },
      contentRoots: {
        [BOARD_SHAPES_SLOT]: {
          allowedElementTypes: [...ALL_BOARD_SHAPES],
          allowsText: false,
          allowsUnknownElements: false,
          ownership: 'exclusive',
        },
      },
      groups: ['block', 'element'],
      properties: [
        {
          key: 'height',
          kind: 'number',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'childRoots',
          kind: 'object',
          placement: 'element',
          targetTypes: 'self',
        },
      ],
      type: 'board',
      void: true,
      voidKind: 'block',
    },
    family: 'board',
  },
  boardArrow: {
    element: {
      content: {
        allowedElementTypes: ['paragraph', 'heading'],
        allowsText: false,
        allowsUnknownElements: false,
        default: { type: 'paragraph' },
        min: 1,
      },
      groups: ['boardShape', 'element'],
      properties: [
        {
          key: 'shapeId',
          kind: 'string',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'start',
          kind: 'object',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'end',
          kind: 'object',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'zIndex',
          kind: 'string',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'dash',
          kind: 'string',
          default: 'solid',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'opacity',
          kind: 'number',
          default: 1,
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'strokeColor',
          kind: 'string',
          default: 'currentColor',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'strokeWidth',
          kind: 'string',
          default: 'm',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'textSize',
          kind: 'string',
          default: 's',
          placement: 'element',
          targetTypes: 'self',
        },
      ],
      type: 'boardArrow',
    },
    family: 'boardArrow',
  },
  boardFrame: {
    element: {
      content: {
        allowedElementTypes: [],
        allowsText: true,
        allowsUnknownElements: false,
        default: 'text',
        min: 1,
      },
      groups: ['boardShape', 'element'],
      properties: [
        {
          key: 'shapeId',
          kind: 'string',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'place',
          kind: 'object',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'size',
          kind: 'object',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'zIndex',
          kind: 'string',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'name',
          kind: 'string',
          placement: 'element',
          targetTypes: 'self',
        },
      ],
      type: 'boardFrame',
      void: true,
      voidKind: 'block',
    },
    family: 'boardFrame',
  },
  boardGeo: {
    element: {
      content: {
        allowedElementTypes: ['paragraph', 'heading'],
        allowsText: false,
        allowsUnknownElements: false,
        default: { type: 'paragraph' },
        min: 1,
      },
      groups: ['boardShape', 'element'],
      properties: [
        {
          key: 'shapeId',
          kind: 'string',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'geo',
          kind: 'string',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'place',
          kind: 'object',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'size',
          kind: 'object',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'zIndex',
          kind: 'string',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'dash',
          kind: 'string',
          default: 'solid',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'fill',
          kind: 'string',
          default: 'none',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'opacity',
          kind: 'number',
          default: 1,
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'strokeColor',
          kind: 'string',
          default: 'currentColor',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'strokeWidth',
          kind: 'string',
          default: 'm',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'textSize',
          kind: 'string',
          default: 'm',
          placement: 'element',
          targetTypes: 'self',
        },
      ],
      type: 'boardGeo',
    },
    family: 'boardGeo',
  },
  boardImage: {
    element: {
      content: {
        allowedElementTypes: ['image'],
        allowsText: false,
        allowsUnknownElements: false,
        default: { type: 'image' },
        min: 1,
      },
      groups: ['boardShape', 'element'],
      properties: [
        {
          key: 'shapeId',
          kind: 'string',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'place',
          kind: 'object',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'size',
          kind: 'object',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'zIndex',
          kind: 'string',
          placement: 'element',
          targetTypes: 'self',
        },
      ],
      type: 'boardImage',
    },
    family: 'boardImage',
  },
  boardNote: {
    element: {
      content: {
        allowedElementTypes: ['paragraph', 'heading'],
        allowsText: false,
        allowsUnknownElements: false,
        default: { type: 'paragraph' },
        min: 1,
      },
      groups: ['boardShape', 'element'],
      properties: [
        {
          key: 'shapeId',
          kind: 'string',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'place',
          kind: 'object',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'size',
          kind: 'object',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'zIndex',
          kind: 'string',
          placement: 'element',
          targetTypes: 'self',
        },
      ],
      type: 'boardNote',
    },
    family: 'boardNote',
  },
  boardStroke: {
    element: {
      content: {
        allowedElementTypes: [],
        allowsText: true,
        allowsUnknownElements: false,
        default: 'text',
        min: 1,
      },
      groups: ['boardShape', 'element'],
      properties: [
        {
          key: 'shapeId',
          kind: 'string',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'place',
          kind: 'object',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'size',
          kind: 'object',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'points',
          kind: 'array',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'zIndex',
          kind: 'string',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'opacity',
          kind: 'number',
          default: 1,
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'strokeColor',
          kind: 'string',
          default: 'currentColor',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'strokeWidth',
          kind: 'string',
          default: 'm',
          placement: 'element',
          targetTypes: 'self',
        },
      ],
      type: 'boardStroke',
      void: true,
      voidKind: 'block',
    },
    family: 'boardStroke',
  },
  boardText: {
    element: {
      content: {
        allowedElementTypes: ['paragraph', 'heading'],
        allowsText: false,
        allowsUnknownElements: false,
        default: { type: 'paragraph' },
        min: 1,
      },
      groups: ['boardShape', 'element'],
      properties: [
        {
          key: 'shapeId',
          kind: 'string',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'autoSize',
          kind: 'boolean',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'place',
          kind: 'object',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'size',
          kind: 'object',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'zIndex',
          kind: 'string',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'opacity',
          kind: 'number',
          default: 1,
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'textSize',
          kind: 'string',
          default: 'm',
          placement: 'element',
          targetTypes: 'self',
        },
      ],
      type: 'boardText',
    },
    family: 'boardText',
  },
  bold: {
    family: 'bold',
    properties: [
      { key: 'bold', kind: 'boolean', omitDefault: true, placement: 'text' },
    ],
  },
  callout: {
    element: {
      content: {
        allowedElementTypes: [],
        allowsText: false,
        allowsUnknownElements: true,
        default: { type: 'paragraph' },
        min: 1,
      },
      groups: ['block', 'element'],
      properties: [
        {
          key: 'icon',
          kind: 'string',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'variant',
          kind: 'string',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'backgroundColor',
          kind: 'string',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'actions',
          kind: 'array',
          placement: 'element',
          targetTypes: 'self',
        },
      ],
      type: 'callout',
    },
    family: 'callout',
  },
  code: {
    family: 'code',
    properties: [
      { key: 'code', kind: 'boolean', omitDefault: true, placement: 'text' },
    ],
  },
  codeBlock: {
    element: {
      content: {
        allowedElementTypes: [],
        allowsText: true,
        allowsUnknownElements: false,
        default: 'text',
        min: 1,
      },
      contentMarks: false,
      groups: ['block', 'element'],
      properties: [
        {
          key: 'language',
          kind: 'string',
          placement: 'element',
          targetTypes: 'self',
        },
      ],
      type: 'codeBlock',
    },
    family: 'codeBlock',
  },
  color: {
    family: 'color',
    properties: [
      {
        key: 'color',
        kind: 'string',
        placement: 'text',
        validate: (v) => validateMigrationCssMark('color', v),
      },
    ],
  },
  column: {
    element: {
      content: {
        allowedElementTypes: [],
        allowsText: false,
        allowsUnknownElements: true,
        default: { type: 'paragraph' },
        min: 1,
      },
      groups: ['element'],
      properties: [
        {
          key: 'width',
          kind: 'number',
          placement: 'element',
          targetTypes: 'self',
          validate: isFinitePositiveNumber,
        },
      ],
      type: 'column',
    },
    family: 'column',
  },
  columnGroup: {
    autoDependencies: ['column'],
    element: {
      content: {
        allowedElementTypes: ['column'],
        allowsText: false,
        allowsUnknownElements: false,
        default: { type: 'column' },
        min: 1,
      },
      groups: ['block', 'element'],
      type: 'columnGroup',
    },
    family: 'columnGroup',
  },
  comments: {
    family: 'comments',
  },
  date: {
    element: {
      content: {
        allowedElementTypes: [],
        allowsText: true,
        allowsUnknownElements: false,
        default: 'text',
        min: 1,
      },
      groups: ['inline', 'element'],
      inline: true,
      properties: [
        {
          key: 'value',
          kind: 'string',
          placement: 'element',
          required: true,
          targetTypes: 'self',
        },
      ],
      type: 'date',
      void: true,
      voidKind: 'inline',
    },
    family: 'date',
  },
  details: {
    autoDependencies: ['detailsSummary'],
    element: {
      content: {
        allowedElementTypes: [],
        allowsText: false,
        allowsUnknownElements: true,
        default: { type: 'paragraph' },
        min: 1,
      },
      groups: ['block', 'element'],
      properties: [
        {
          key: 'open',
          kind: 'boolean',
          placement: 'element',
          targetTypes: 'self',
        },
      ],
      type: 'details',
    },
    family: 'details',
  },
  detailsSummary: {
    element: {
      content: {
        allowedElementTypes: [],
        allowsText: true,
        allowsUnknownElements: false,
        default: 'text',
        min: 1,
      },
      groups: ['element'],
      properties: [
        {
          key: 'level',
          kind: 'number',
          placement: 'element',
          targetTypes: 'self',
        },
      ],
      type: 'summary',
    },
    family: 'detailsSummary',
  },
  equation: {
    element: {
      content: {
        allowedElementTypes: [],
        allowsText: true,
        allowsUnknownElements: false,
        default: 'text',
        min: 1,
      },
      groups: ['block', 'element'],
      properties: [
        {
          key: 'latex',
          kind: 'string',
          placement: 'element',
          required: true,
          targetTypes: 'self',
        },
      ],
      type: 'equation',
      void: true,
      voidKind: 'block',
    },
    family: 'equation',
  },
  file: {
    element: {
      content: {
        allowedElementTypes: [],
        allowsText: true,
        allowsUnknownElements: false,
        default: 'text',
        min: 1,
      },
      groups: ['block', 'element', 'media'],
      object: true,
      properties: [
        {
          key: 'url',
          kind: 'string',
          placement: 'element',
          required: true,
          targetTypes: 'self',
          validate: (v) => validateMigrationUrl(v, 'media', true),
        },
        {
          key: 'sourceUrl',
          kind: 'string',
          placement: 'element',
          targetTypes: 'self',
          validate: (v) => validateMigrationUrl(v, 'navigation', true),
        },
        {
          key: 'name',
          kind: 'string',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'width',
          kind: 'json',
          placement: 'element',
          targetTypes: 'self',
        },
      ],
      type: 'file',
    },
    family: 'file',
  },
  fontFamily: {
    family: 'fontFamily',
    properties: [
      {
        key: 'fontFamily',
        kind: 'string',
        placement: 'text',
        validate: (v) => validateMigrationCssMark('fontFamily', v),
      },
    ],
  },
  fontSize: {
    family: 'fontSize',
    properties: [
      {
        key: 'fontSize',
        kind: 'string',
        placement: 'text',
        validate: (v) => validateMigrationCssMark('fontSize', v),
      },
    ],
  },
  footnote: {
    autoDependencies: ['footnoteDefinition'],
    element: {
      content: {
        allowedElementTypes: [],
        allowsText: true,
        allowsUnknownElements: false,
        default: 'text',
        min: 1,
      },
      groups: ['inline', 'element'],
      inline: true,
      properties: [
        {
          key: 'ref',
          kind: 'string',
          placement: 'element',
          required: true,
          targetTypes: 'self',
        },
      ],
      type: 'footnoteReference',
      void: true,
      voidKind: 'inline',
    },
    family: 'footnote',
  },
  footnoteDefinition: {
    element: {
      content: {
        allowedElementTypes: [],
        allowsText: false,
        allowsUnknownElements: true,
        default: { type: 'paragraph' },
        min: 1,
      },
      groups: ['block', 'element'],
      properties: [
        {
          key: 'ref',
          kind: 'string',
          placement: 'element',
          required: true,
          targetTypes: 'self',
        },
      ],
      type: 'footnoteDefinition',
    },
    family: 'footnoteDefinition',
  },
  heading: {
    element: {
      content: {
        allowedElementTypes: [],
        allowsText: true,
        allowsUnknownElements: false,
        default: 'text',
        min: 1,
      },
      groups: ['block', 'element'],
      properties: [
        {
          key: 'level',
          kind: 'number',
          placement: 'element',
          targetTypes: 'self',
          validate: (v) =>
            typeof v === 'number' &&
            Number.isSafeInteger(v) &&
            v >= 1 &&
            v <= 6,
        },
      ],
      type: 'heading',
    },
    family: 'heading',
  },
  highlight: {
    family: 'highlight',
    properties: [
      {
        key: 'highlight',
        kind: 'boolean',
        omitDefault: true,
        placement: 'text',
      },
    ],
  },
  horizontalRule: {
    element: {
      content: {
        allowedElementTypes: [],
        allowsText: true,
        allowsUnknownElements: false,
        default: 'text',
        min: 1,
      },
      groups: ['block', 'element'],
      type: 'horizontalRule',
      void: true,
      voidKind: 'block',
    },
    family: 'horizontalRule',
  },
  image: {
    element: {
      content: {
        allowedElementTypes: [],
        allowsText: true,
        allowsUnknownElements: false,
        default: 'text',
        min: 1,
      },
      groups: ['block', 'element', 'media'],
      object: true,
      properties: [
        {
          key: 'url',
          kind: 'string',
          placement: 'element',
          required: true,
          targetTypes: 'self',
          validate: (v) => validateMigrationUrl(v, 'image', true),
        },
        {
          key: 'sourceUrl',
          kind: 'string',
          placement: 'element',
          targetTypes: 'self',
          validate: (v) => validateMigrationUrl(v, 'navigation', true),
        },
        {
          key: 'alt',
          kind: 'string',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'naturalWidth',
          kind: 'number',
          placement: 'element',
          targetTypes: 'self',
          validate: isPositiveSafeInt,
        },
        {
          key: 'naturalHeight',
          kind: 'number',
          placement: 'element',
          targetTypes: 'self',
          validate: isPositiveSafeInt,
        },
        {
          key: 'width',
          kind: 'json',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'crop',
          kind: 'object',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'focus',
          kind: 'object',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'wrap',
          kind: 'string',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'wrapMargin',
          kind: 'number',
          placement: 'element',
          targetTypes: 'self',
        },
      ],
      type: 'image',
    },
    family: 'image',
  },
  indent: {
    family: 'indent',
    properties: [
      {
        key: 'indent',
        kind: 'number',
        placement: 'element',
        targetTypes: 'all-blocks',
        validate: isPositiveSafeInt,
      },
    ],
  },
  inlineEquation: {
    element: {
      content: {
        allowedElementTypes: [],
        allowsText: true,
        allowsUnknownElements: false,
        default: 'text',
        min: 1,
      },
      groups: ['inline', 'element'],
      inline: true,
      properties: [
        {
          key: 'latex',
          kind: 'string',
          placement: 'element',
          required: true,
          targetTypes: 'self',
        },
      ],
      type: 'inlineEquation',
      void: true,
      voidKind: 'inline',
    },
    family: 'inlineEquation',
  },
  italic: {
    family: 'italic',
    properties: [
      { key: 'italic', kind: 'boolean', omitDefault: true, placement: 'text' },
    ],
  },
  kbd: {
    family: 'kbd',
    properties: [
      { key: 'kbd', kind: 'boolean', omitDefault: true, placement: 'text' },
    ],
  },
  lineHeight: {
    family: 'lineHeight',
    properties: [
      {
        key: 'lineHeight',
        kind: 'number',
        placement: 'element',
        targetTypes: ['paragraph', 'heading', 'summary'],
        validate: isFinitePositiveNumber,
      },
    ],
  },
  link: {
    element: {
      content: {
        allowedElementTypes: [],
        allowsText: true,
        allowsUnknownElements: false,
        default: 'text',
        min: 1,
      },
      groups: ['inline', 'element'],
      inline: true,
      properties: [
        {
          key: 'url',
          kind: 'string',
          placement: 'element',
          required: true,
          targetTypes: 'self',
          validate: (v) => validateMigrationUrl(v, 'navigation', true),
        },
        {
          key: 'target',
          kind: 'string',
          placement: 'element',
          targetTypes: 'self',
        },
      ],
      type: 'link',
    },
    family: 'link',
  },
  list: {
    family: 'list',
    properties: [
      {
        key: 'listType',
        kind: 'enum',
        placement: 'element',
        targetTypes: 'all-blocks',
        values: ['bulleted', 'numbered', 'task'],
      },
      {
        key: 'listStyle',
        kind: 'string',
        placement: 'element',
        targetTypes: 'all-blocks',
      },
      {
        key: 'listStart',
        kind: 'number',
        placement: 'element',
        targetTypes: 'all-blocks',
        validate: (v) => typeof v === 'number' && Number.isSafeInteger(v),
      },
      {
        key: 'listRestart',
        kind: 'number',
        placement: 'element',
        targetTypes: 'all-blocks',
        validate: (v) => typeof v === 'number' && Number.isSafeInteger(v),
      },
      {
        key: 'listId',
        kind: 'string',
        placement: 'element',
        targetTypes: 'all-blocks',
      },
      {
        key: 'checked',
        kind: 'boolean',
        placement: 'element',
        targetTypes: 'all-blocks',
      },
    ],
  },
  mediaEmbed: {
    element: {
      content: {
        allowedElementTypes: [],
        allowsText: true,
        allowsUnknownElements: false,
        default: 'text',
        min: 1,
      },
      groups: ['block', 'element', 'media'],
      object: true,
      properties: [
        {
          key: 'url',
          kind: 'string',
          placement: 'element',
          required: true,
          targetTypes: 'self',
          validate: (v) => validateMigrationUrl(v, 'embed', true),
        },
        {
          key: 'sourceUrl',
          kind: 'string',
          placement: 'element',
          targetTypes: 'self',
          validate: (v) => validateMigrationUrl(v, 'navigation', true),
        },
        {
          key: 'provider',
          kind: 'string',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'width',
          kind: 'json',
          placement: 'element',
          targetTypes: 'self',
        },
      ],
      type: 'mediaEmbed',
    },
    family: 'mediaEmbed',
  },
  mention: {
    element: {
      content: {
        allowedElementTypes: [],
        allowsText: true,
        allowsUnknownElements: false,
        default: 'text',
        min: 1,
      },
      groups: ['inline', 'element'],
      inline: true,
      properties: [
        {
          key: 'ref',
          kind: 'string',
          placement: 'element',
          required: true,
          targetTypes: 'self',
        },
        {
          key: 'label',
          kind: 'string',
          placement: 'element',
          targetTypes: 'self',
        },
      ],
      type: 'mention',
      void: true,
      voidKind: 'inline',
    },
    family: 'mention',
  },
  paragraph: {
    element: {
      content: {
        allowedElementTypes: [],
        allowsText: true,
        allowsUnknownElements: false,
        default: 'text',
        min: 1,
      },
      groups: ['block', 'element'],
      type: 'paragraph',
    },
    family: 'paragraph',
  },
  script: {
    family: 'script',
    properties: [
      {
        key: 'script',
        kind: 'enum',
        placement: 'text',
        values: ['sub', 'sup'],
      },
    ],
    propertyKey: 'script',
  },
  strikethrough: {
    family: 'strikethrough',
    properties: [
      {
        key: 'strikethrough',
        kind: 'boolean',
        omitDefault: true,
        placement: 'text',
      },
    ],
  },
  table: {
    autoDependencies: ['tableRow', 'tableCell'],
    element: {
      content: {
        allowedElementTypes: ['tableRow'],
        allowsText: false,
        allowsUnknownElements: false,
        default: { type: 'tableRow' },
        min: 1,
      },
      groups: ['block', 'element'],
      properties: [
        {
          key: 'columnWidths',
          kind: 'array',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'marginLeft',
          kind: 'number',
          placement: 'element',
          targetTypes: 'self',
          validate: (value: unknown) =>
            typeof value === 'number' && Number.isFinite(value) && value >= 0,
        },
      ],
      type: 'table',
    },
    family: 'table',
  },
  tableCell: {
    element: {
      content: {
        allowedElementTypes: [],
        allowsText: false,
        allowsUnknownElements: true,
        default: { type: 'paragraph' },
        min: 1,
      },
      groups: ['element'],
      properties: [
        {
          key: 'header',
          kind: 'boolean',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'colSpan',
          kind: 'number',
          placement: 'element',
          targetTypes: 'self',
          validate: isPositiveSafeInt,
        },
        {
          key: 'rowSpan',
          kind: 'number',
          placement: 'element',
          targetTypes: 'self',
          validate: isPositiveSafeInt,
        },
        {
          key: 'backgroundColor',
          kind: 'string',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'borders',
          kind: 'object',
          placement: 'element',
          targetTypes: 'self',
        },
      ],
      type: 'tableCell',
    },
    family: 'tableCell',
  },
  tableRow: {
    autoDependencies: ['tableCell'],
    element: {
      content: {
        allowedElementTypes: ['tableCell'],
        allowsText: false,
        allowsUnknownElements: false,
        default: { type: 'tableCell' },
        min: 1,
      },
      groups: ['element'],
      properties: [
        {
          key: 'height',
          kind: 'number',
          placement: 'element',
          targetTypes: 'self',
          validate: isFinitePositiveNumber,
        },
      ],
      type: 'tableRow',
    },
    family: 'tableRow',
  },
  textAlign: {
    family: 'textAlign',
    properties: [
      {
        key: 'textAlign',
        kind: 'enum',
        placement: 'element',
        targetTypes: ['paragraph', 'heading', 'summary'],
        values: TEXT_ALIGN_VALUES,
      },
    ],
  },
  toc: {
    element: {
      content: {
        allowedElementTypes: [],
        allowsText: true,
        allowsUnknownElements: false,
        default: 'text',
        min: 1,
      },
      groups: ['block', 'element'],
      type: 'toc',
      void: true,
      voidKind: 'block',
    },
    family: 'toc',
  },
  underline: {
    family: 'underline',
    properties: [
      {
        key: 'underline',
        kind: 'boolean',
        omitDefault: true,
        placement: 'text',
      },
    ],
  },
  video: {
    element: {
      content: {
        allowedElementTypes: [],
        allowsText: true,
        allowsUnknownElements: false,
        default: 'text',
        min: 1,
      },
      groups: ['block', 'element', 'media'],
      object: true,
      properties: [
        {
          key: 'url',
          kind: 'string',
          placement: 'element',
          required: true,
          targetTypes: 'self',
          validate: (v) => validateMigrationUrl(v, 'media', true),
        },
        {
          key: 'sourceUrl',
          kind: 'string',
          placement: 'element',
          targetTypes: 'self',
          validate: (v) => validateMigrationUrl(v, 'navigation', true),
        },
        {
          key: 'provider',
          kind: 'string',
          placement: 'element',
          targetTypes: 'self',
        },
        {
          key: 'width',
          kind: 'json',
          placement: 'element',
          targetTypes: 'self',
        },
      ],
      type: 'video',
    },
    family: 'video',
  },
};
