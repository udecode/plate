import type { ElementNode } from '../core';
import {
  isCanonicalBlobUri,
  isSafeInterchangeCssValue,
  sanitizeInterchangeUrl,
  type InterchangeUrlRole,
} from '../interchange';
import {
  type Descendant,
  type DocumentValue,
  isElementNode,
  MAIN_ROOT_KEY,
  type Path,
  type Range,
  type SchemaIdentity,
  type Selection,
} from './detached.internal';
import { isPlainRecord } from './envelope.internal';

export type BoardStyleSize = 'l' | 'm' | 's' | 'xl';
export type BoardPlace = Readonly<{ x: number; y: number }>;
export const BOARD_SHAPES_SLOT = 'shapes';
export const BOARD_STROKE_REACH = 6;

type KeySpec = string | Readonly<{ kind: 'prefix'; prefix: string }>;
type TargetSpec = readonly string[] | 'all-blocks' | 'all-elements' | 'self';
type FitOpts = Readonly<{ elementIds?: 'fill' | 'mint' }>;
type Repair = { code: string; impact: string };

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
  validate?: (v: unknown) => boolean;
  values?: readonly unknown[];
}>;
export type PropertyRule = Readonly<{
  id: string;
  key: KeySpec;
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
    Record<string, Readonly<{ content: ContentRule; ownership: string }>>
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
    names: (r: Record<string, unknown>) => readonly string[];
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
  readonly declaresText: (key: string) => boolean;
  readonly element: (type: string) => ElementRule | undefined;
  readonly fitDocument: (doc: DocumentValue, opts?: FitOpts) => DocumentValue;
  readonly fitDocumentAndMapPositions: (
    doc: DocumentValue,
    opts: FitOpts &
      Readonly<{
        ranges?: readonly Range[];
        report?: boolean;
        selection?: Readonly<{
          root: string;
          selection: NonNullable<Selection>;
        }>;
      }>
  ) => Readonly<{
    document: DocumentValue;
    ranges: ReadonlyArray<Range | null>;
    repairs?: readonly Repair[];
    selection?: NonNullable<Selection>;
  }>;
  readonly fitDocumentWithReport: (
    doc: DocumentValue,
    opts?: FitOpts
  ) => Readonly<{ document: DocumentValue; repairs: readonly Repair[] }>;
  readonly hasAuthored: boolean;
  readonly identity: () => SchemaIdentity;
  readonly isInline: (v: ElementNode | string) => boolean;
  readonly isOpaqueUnknownElement: (el: ElementNode) => boolean;
  readonly isVoid: (v: ElementNode | string) => boolean;
  readonly landTextPropertiesAt: (
    marks: Readonly<Record<string, unknown>>,
    at: Readonly<{ path: Path; root: string; value: DocumentValue }>
  ) => Readonly<Record<string, unknown>>;
  readonly modelBindings: ReadonlyMap<string, ModelBinding>;
  readonly property: {
    (q: PropertyQuery): PropertyRule | null;
    (name: string): boolean;
  };
  readonly unknownPolicy: 'preserve' | 'reject';
  readonly verifyCompatiblePersistedLoad: <T>(
    src: SchemaIdentity,
    run: () => Readonly<{
      completed: DocumentValue;
      fitted: DocumentValue;
      inputRecords?: DocumentValue['records'];
      repaired: DocumentValue;
      repairs?: readonly Repair[];
      result: T;
    }>
  ) => T;
}

export type BIProp = Readonly<{
  default?: unknown;
  key: KeySpec;
  kind: string;
  omitDefault?: boolean;
  placement: 'element' | 'text';
  required?: boolean;
  role?: 'content' | 'metadata';
  targetTypes?: TargetSpec;
  unique?: boolean;
  validate?: (v: unknown) => boolean;
  values?: readonly unknown[];
}>;
export type BIPlugin = Readonly<{
  autoDependencies?: readonly string[];
  element?: Readonly<{
    content?: ContentRule;
    contentMarks?: false;
    contentRoots?: ElementRule['contentRoots'];
    groups?: readonly string[];
    inline?: boolean;
    object?: boolean;
    properties?: readonly BIProp[];
    type: string;
    void?: boolean;
    voidKind?: 'block' | 'inline' | null;
  }>;
  family: string;
  properties?: readonly BIProp[];
  propertyKey?: string;
}>;

const DAYS = 'Sun Mon Tue Wed Thu Fri Sat'.split(' ');
const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
const DATE_RE =
  /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{2}) (\d{4})$/;

export const parseLegacyDateValue = (text: string): string | undefined => {
  const m = DATE_RE.exec(text.trim());
  if (!m) return undefined;
  const [, wd, mn, dt, yt] = m;
  const [y, mo, d] = [Number(yt), MONTHS.indexOf(mn), Number(dt)];
  const date = new Date(Date.UTC(y, mo, d));
  if (
    date.getUTCFullYear() !== y ||
    date.getUTCMonth() !== mo ||
    date.getUTCDate() !== d ||
    DAYS[date.getUTCDay()] !== wd
  ) {
    return undefined;
  }
  return `${yt}-${String(mo + 1).padStart(2, '0')}-${dt}`;
};

const validateUrl = (v: unknown, role: InterchangeUrlRole): boolean => {
  if (typeof v !== 'string') return false;
  if (v === '') return true;
  const s = v.trim();
  if (role === 'embed' && !/^https?:\/\//i.test(s)) return false;
  if (role === 'media' && /^(?:data|mailto|tel):/i.test(s)) return false;
  if (
    (role === 'media' || role === 'image') &&
    (isCanonicalBlobUri(s) ||
      /^blob:https?:\/\/[^/\s]+\/[A-Za-z0-9._-]+$/i.test(s))
  ) {
    return true;
  }
  return sanitizeInterchangeUrl(v, role) !== null;
};

const isSafeFont = (value: string): boolean => {
  const s = value.trim();
  if (!s) return false;
  const parts: string[] = [];
  let cur = '';
  let q = '';
  for (const ch of s) {
    const c = ch.charCodeAt(0);
    if (c <= 0x1f || c === 0x7f) return false;
    if (q) {
      if (ch === '\\') return false;
      cur += ch;
      if (ch === q) q = '';
    } else if (ch === '"' || ch === "'") {
      q = ch;
      cur += ch;
    } else if (ch === ',') {
      parts.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  if (q) return false;
  parts.push(cur.trim());
  return parts.every((p) => {
    if (!p) return false;
    if (
      (p.startsWith('"') || p.startsWith("'")) &&
      p.endsWith(p[0]) &&
      p.length >= 2
    ) {
      return !p.slice(1, -1).includes(p[0]);
    }
    return isSafeInterchangeCssValue(p, 'fontFamily');
  });
};

const validCss = (prop: string, v: unknown) =>
  typeof v === 'string' &&
  v.trim() !== '' &&
  (prop === 'fontFamily' ? isSafeFont(v) : isSafeInterchangeCssValue(v, prop));

const isFin = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v);
const isInt = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v);
const VALS: Readonly<Record<string, (v: unknown) => boolean>> = {
  h: (v) => isInt(v) && v >= 1 && v <= 6,
  i: isInt,
  nn: (v) => isFin(v) && v >= 0,
  pi: (v) => isInt(v) && v > 0,
  pn: (v) => isFin(v) && v > 0,
};

export const textContent = (allowsUnknownElements: boolean): ContentRule => ({
  allowedElementTypes: [],
  allowsText: true,
  allowsUnknownElements,
  default: 'text',
  max: null,
  min: 1,
});

const BB = 'shapeId place:object size:object zIndex';
const BS = 'opacity:number=1 strokeColor=currentColor strokeWidth=m';
const SPEC = `
B|blockquote|O|||
B|callout|O|icon variant backgroundColor actions:array||
B|codeBlock|T|language|noMarks|
B|column|O|width:number@pn|el|
B|columnGroup|column|||column
B|details|O|open:boolean||detailsSummary
B|detailsSummary|T|level:number|el:summary|
B|equation|T|latex!|void|
B|footnoteDefinition|O|ref!||
B|heading|T|level:number@h||
B|horizontalRule|T||void|
B|paragraph|T|||
B|table|tableRow|columnWidths:array marginLeft:number@nn||tableRow tableCell
B|tableCell|O|header:boolean colSpan:number@pi rowSpan:number@pi backgroundColor borders:object|el|
B|tableRow|tableCell*|height:number@pn|el|tableCell
B|toc|T||void|
M|audio|media|width:json
M|file|media|name width:json
M|image|image|alt naturalWidth:number@pi naturalHeight:number@pi width:json crop:object focus:object wrap wrapMargin:number
M|mediaEmbed|embed|provider width:json
M|video|media|provider width:json
S|boardArrow|B|shapeId start:object end:object zIndex dash=solid ${BS} textSize=s|
S|boardFrame|T|${BB} name|void
S|boardGeo|B|shapeId geo place:object size:object zIndex dash=solid fill=none ${BS} textSize=m|
S|boardImage|image|${BB}|
S|boardNote|B|${BB}|
S|boardStroke|T|shapeId place:object size:object points:array zIndex ${BS}|void
S|boardText|B|shapeId autoSize:boolean place:object size:object zIndex opacity:number=1 textSize=m|
I|date|value!||
I|footnote|ref!|footnoteReference|footnoteDefinition
I|inlineEquation|latex!||
I|mention|ref! label||
`;

const buildMeta = (): Readonly<Record<string, BIPlugin>> => {
  const C_TEXT = textContent(false);
  const C_OPEN: ContentRule = {
    allowedElementTypes: [],
    allowsText: false,
    allowsUnknownElements: true,
    default: { type: 'paragraph' },
    max: null,
    min: 1,
  };
  const cT = (types: string, min = 1): ContentRule => {
    const a = types.split(' ');
    return {
      allowedElementTypes: a,
      allowsText: false,
      allowsUnknownElements: false,
      default: a[0] ? { type: a[0] } : null,
      max: null,
      min,
    };
  };
  const C_B = cT('paragraph heading');
  const ruleOf = (c: string) =>
    c === 'T'
      ? C_TEXT
      : c === 'O'
        ? C_OPEN
        : c === 'B'
          ? C_B
          : c.endsWith('*')
            ? cT(c.slice(0, -1), 0)
            : cT(c);
  const pp = (spec: string, tt: TargetSpec = 'self') =>
    spec
      ? spec.split(' ').map((tok): BIProp => {
          const [head, def] = tok.split('=');
          const [kk, vn] = head.split('@');
          const [rk, kind = 'string'] = kk.split(':');
          const req = rk.endsWith('!');
          return {
            ...(def !== undefined
              ? { default: kind === 'number' ? Number(def) : def }
              : {}),
            key: req ? rk.slice(0, -1) : rk,
            kind,
            placement: 'element',
            ...(req ? { required: true } : {}),
            targetTypes: tt,
            ...(vn && VALS[vn] ? { validate: VALS[vn] } : {}),
          };
        })
      : undefined;
  const urlP = (
    key: string,
    role: InterchangeUrlRole,
    req = false
  ): BIProp => ({
    key,
    kind: 'string',
    placement: 'element',
    ...(req ? { required: true } : {}),
    targetTypes: 'self',
    validate: (v) => validateUrl(v, role),
  });
  const enP = (
    key: string,
    vals: string,
    pl: 'element' | 'text',
    tt?: TargetSpec
  ): BIProp => ({
    key,
    kind: 'enum',
    placement: pl,
    ...(tt ? { targetTypes: tt } : {}),
    values: vals.split(' '),
  });
  const TB = ['paragraph', 'heading', 'summary'] as const;
  const mks = (ns: string, fn: (k: string) => BIProp) =>
    Object.fromEntries(
      ns.split(' ').map((k) => [k, { family: k, properties: [fn(k)] }])
    );

  const out: Record<string, BIPlugin> = {
    ...mks('bold code highlight italic kbd strikethrough underline', (k) => ({
      key: k,
      kind: 'boolean',
      omitDefault: true,
      placement: 'text',
    })),
    ...mks('backgroundColor color fontFamily fontSize', (k) => ({
      key: k,
      kind: 'string',
      placement: 'text',
      validate: (v) => validCss(k, v),
    })),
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
    board: {
      element: {
        content: C_TEXT,
        contentRoots: {
          [BOARD_SHAPES_SLOT]: {
            content: cT(
              'boardArrow boardFrame boardGeo boardImage boardNote boardStroke boardText',
              0
            ),
            ownership: 'exclusive',
          },
        },
        groups: ['block', 'element'],
        properties: pp('height:number childRoots:object'),
        type: 'board',
        void: true,
        voidKind: 'block',
      },
      family: 'board',
    },
    comments: { family: 'comments' },
    indent: {
      family: 'indent',
      properties: pp('indent:number@pi', 'all-blocks'),
    },
    lineHeight: {
      family: 'lineHeight',
      properties: pp('lineHeight:number@pn', TB),
    },
    link: {
      element: {
        content: C_TEXT,
        groups: ['inline', 'element'],
        inline: true,
        properties: [urlP('url', 'navigation', true), ...(pp('target') ?? [])],
        type: 'link',
      },
      family: 'link',
    },
    list: {
      family: 'list',
      properties: [
        enP('listType', 'bulleted numbered task', 'element', 'all-blocks'),
        ...(pp(
          'listStyle listStart:number@i listRestart:number@i listId checked:boolean',
          'all-blocks'
        ) ?? []),
      ],
    },
    script: {
      family: 'script',
      properties: [enP('script', 'sub sup', 'text')],
      propertyKey: 'script',
    },
    textAlign: {
      family: 'textAlign',
      properties: [
        enP('textAlign', 'center end justify left right start', 'element', TB),
      ],
    },
  };
  for (const line of SPEC.trim().split('\n')) {
    const [k, f, a, b, c, d] = line.split('|');
    if (k === 'B') {
      const [fl, ov] = c.split(':');
      out[f] = {
        ...(d ? { autoDependencies: d.split(' ') } : {}),
        element: {
          content: ruleOf(a),
          ...(fl === 'noMarks' ? { contentMarks: false } : {}),
          groups: fl === 'el' ? ['element'] : ['block', 'element'],
          ...(b ? { properties: pp(b) } : {}),
          type: ov || f,
          ...(fl === 'void' ? { void: true, voidKind: 'block' } : {}),
        },
        family: f,
      };
    } else if (k === 'M') {
      out[f] = {
        element: {
          content: C_TEXT,
          groups: ['block', 'element', 'media'],
          object: true,
          properties: [
            urlP('url', a as InterchangeUrlRole, true),
            urlP('sourceUrl', 'navigation'),
            ...(pp(b) ?? []),
          ],
          type: f,
        },
        family: f,
      };
    } else if (k === 'S') {
      out[f] = {
        element: {
          content: ruleOf(a),
          groups: ['boardShape', 'element'],
          properties: pp(b),
          type: f,
          ...(c === 'void' ? { void: true, voidKind: 'block' } : {}),
        },
        family: f,
      };
    } else {
      out[f] = {
        ...(c ? { autoDependencies: c.split(' ') } : {}),
        element: {
          content: C_TEXT,
          groups: ['inline', 'element'],
          inline: true,
          properties: pp(a),
          type: b || f,
          void: true,
          voidKind: 'inline',
        },
        family: f,
      };
    }
  }
  return out;
};

export const BUILTINS: Readonly<Record<string, BIPlugin>> =
  /*#__PURE__*/
  buildMeta();

export const matchPropertyKey = (pk: KeySpec, key: string) =>
  typeof pk === 'string' ? pk === key : key.startsWith(pk.prefix);

export const matchesTarget = (
  spec: unknown,
  type: string | undefined,
  groups: ReadonlySet<string>,
  anc: readonly string[],
  root: string | null,
  els: ReadonlyMap<string, ElementRule>
): boolean => {
  if (!spec || typeof spec !== 'object') return true;
  const r = spec as Record<string, unknown>;
  const sub = (s: unknown) => matchesTarget(s, type, groups, anc, root, els);
  const inn = r.target ?? r.inner;
  const list = Array.isArray(r.targets) ? r.targets : [];
  const { kind } = r;
  if (kind === 'type') return type !== undefined && r.type === type;
  if (kind === 'types' || kind === 'elements') {
    return (
      type !== undefined && Array.isArray(r.types) && r.types.includes(type)
    );
  }
  if (kind === 'group') {
    return typeof r.group === 'string' && groups.has(r.group);
  }
  if (kind === 'root') {
    return (
      (root ?? MAIN_ROOT_KEY) ===
      (typeof r.root === 'string' ? r.root : MAIN_ROOT_KEY)
    );
  }
  if (kind === 'parent') {
    const p = anc[0];
    return (
      Boolean(p) &&
      matchesTarget(
        inn,
        p,
        els.get(p)?.groups ?? new Set(['element']),
        anc.slice(1),
        root,
        els
      )
    );
  }
  if (kind === 'not') return !sub(inn);
  if (kind === 'and') return list.every(sub);
  if (kind === 'or') return list.some(sub);
  return true;
};

const KIND_OK: Readonly<
  Record<string, (v: unknown, vals?: readonly unknown[]) => boolean>
> = {
  array: Array.isArray,
  boolean: (v) => typeof v === 'boolean',
  counter: isFin,
  enum: (v, vals) => !Array.isArray(vals) || vals.includes(v),
  number: isFin,
  object: isPlainRecord,
  set: Array.isArray,
  string: (v) => typeof v === 'string',
};

export const validateProperty = (
  prop: PropertyRule,
  v: unknown,
  key: string,
  kind: 'element' | 'text'
): void => {
  const { kind: k, validate, values } = prop.value;
  if (KIND_OK[k] && !KIND_OK[k](v, values)) {
    throw new Error(`Editor ${kind} property "${key}" must be ${k}.`);
  }
  if (validate && !validate(v)) {
    throw new Error(
      `Editor ${kind} property "${key}" fails custom property validation.`
    );
  }
};

export const isValidProperty = (prop: PropertyRule, v: unknown): boolean => {
  try {
    validateProperty(
      prop,
      v,
      typeof prop.key === 'string' ? prop.key : `${prop.key.prefix}*`,
      prop.placement
    );
    return true;
  } catch {
    return false;
  }
};

export const collectAncestorTypes = (
  kids: readonly Descendant[],
  path: Path
): readonly string[] => {
  const out: string[] = [];
  let cur = kids;
  for (let i = 0; i < path.length - 1; i += 1) {
    const n = cur[path[i]];
    if (!isElementNode(n)) break;
    out.unshift(n.type);
    cur = n.children;
  }
  return out;
};
