import { isSafeObjectKey } from '../core/clone';
import { hasAsciiControl } from '../core/render-values';
import type { CompiledSchema } from '../core/schema';
import type {
  Descendant,
  DocumentValue,
  ElementNode,
  TextNode,
} from '../core/types';
import {
  decideInterchangeUrl,
  isScriptCapableUrl,
  isScriptUrl,
  type InterchangeUrlRole,
} from '../interchange/url-policy';

/** Supported external rich-text JSON document formats. */
export type ExternalDocumentFormat =
  | 'blocknote'
  | 'editorjs'
  | 'lexical'
  | 'prosemirror'
  | 'quill'
  | 'slate'
  | 'tiptap';

/** Policy governing whether lossy import diagnostics abort conversion. */
export type ImportLossPolicy = 'allow' | 'reject';

/** Structured diagnostic code emitted during external document import. */
export type ImportDiagnosticCode =
  | 'custom-mark'
  | 'custom-node'
  | 'dropped-mark'
  | 'dropped-property'
  | 'fallback-block'
  | 'limit-exceeded'
  | 'schema-repair'
  | 'unsafe-url'
  | 'unsupported-node';

/** Located diagnostic reporting lossy conversion, safety stripping, or limits. */
export type ImportDiagnostic = Readonly<{
  code: ImportDiagnosticCode;
  impact: 'lossless' | 'lossy';
  message: string;
  path: string;
  sourceType: string;
}>;

/** Context supplied to a `customNodes` mapper during external import. */
export type ExternalNodeContext = Readonly<{
  convertChildren: (nodes: readonly unknown[]) => readonly Descendant[];
  path: string;
  warn: (entry: Omit<ImportDiagnostic, 'path'>) => void;
}>;

/** Custom node mapper. Return node(s) to replace, `null` to omit, or `undefined` to run built-in handling. */
export type ExternalNodeMapper = (
  node: Readonly<Record<string, unknown>>,
  ctx: ExternalNodeContext
) => Descendant | readonly Descendant[] | null | undefined;

/** Custom mark mapper. Return mark fields to apply, `null` to omit, or `undefined` to run built-in handling. */
export type ExternalMarkMapper = (
  mark: Readonly<Record<string, unknown>>,
  ctx: Readonly<{
    readonly path: string;
    readonly warn: (entry: Omit<ImportDiagnostic, 'path'>) => void;
  }>
) => Readonly<Record<string, unknown>> | null | undefined;

/** Options configuring external JSON document import, safety bounds, and custom mappers. */
export type ImportExternalDocumentOptions = Readonly<{
  allowedSchemes?: readonly string[];
  customMarks?: Readonly<Record<string, ExternalMarkMapper>>;
  customNodes?: Readonly<Record<string, ExternalNodeMapper>>;
  lossPolicy?: ImportLossPolicy;
  maxDepth?: number;
  maxNodes?: number;
  origin?: string;
  schema?: CompiledSchema;
}>;

/** Discriminated result returned by all external JSON document importers. */
export type ImportExternalDocumentResult =
  | Readonly<{
      diagnostics: readonly ImportDiagnostic[];
      document: DocumentValue;
      ok: true;
    }>
  | Readonly<{
      diagnostics: readonly ImportDiagnostic[];
      ok: false;
    }>;

export type UnknownRecord = Record<string, unknown>;

export interface ImportState {
  depth: number;
  readonly diagnostics: ImportDiagnostic[];
  hasLossy: boolean;
  readonly idCounters: Map<string, number>;
  readonly inlineNodes: WeakSet<object>;
  readonly maxDepth: number;
  readonly maxNodes: number;
  nextId: number;
  nodeCount: number;
  readonly options: ImportExternalDocumentOptions | undefined;
  readonly urlCache: Map<string, string>;
  readonly usedIds: Set<string>;
}

export const IMPORT_META = Symbol('importMeta');

export const SAFE_REL_RE =
  /^(?:noopener|noreferrer|noopener noreferrer|noreferrer noopener|noopener noreferrer nofollow)$/iu;

type ImportMetaTuple = readonly [
  path: string,
  sourceType: string,
  keyMap?: Readonly<Record<string, string>>,
];

const INLINE_ELEMENT_RE =
  /^(?:date|footnoteReference|inlineEquation|link|mention)$/u;
const VOID_ELEMENT_RE =
  /^(?:date|equation|footnoteReference|horizontalRule|inlineEquation|mention|toc)$/u;
const KNOWN_BLOCK_RE =
  /^(?:audio|blockquote|callout|codeBlock|details|equation|file|heading|horizontalRule|image|mediaEmbed|paragraph|summary|table|tableCell|tableRow|toc|video)$/u;
const DEFAULT_INDENT_TARGET_RE = /^(?:paragraph|image)$/u;
const DEFAULT_TEXT_ALIGN_TARGET_RE = /^(?:paragraph|heading)$/u;
const INDENT_PROP_RE = /^(?:checked|indent|listStart|listType)$/u;
const CSS_PROPERTY_RE = /^(?:backgroundColor|color|fontFamily|fontSize)$/u;
const SAFE_CSS_VALUE_RE = /^[a-z0-9#%,. '"()+/-]+$/iu;
const CSS_VAR_RE = /\bvar\s*\(/iu;
const DANGEROUS_CSS_RE =
  /(?:(?:url|image-set|image|src|cross-fade|attr|expression)\s*\(|[\\;{}]|\/\*)/iu;
const MAX_SAFE_DEPTH = 512;
const STANDARD_MARK_RE =
  /^(?:bold|code|highlight|italic|kbd|strikethrough|sub|sup|underline)$/u;
const TEXT_ALIGN_RE = /^(?:center|end|justify|left|right|start)$/u;
const BLOCK_CONTAINER_RE = /^(?:blockquote|callout|tableCell)$/u;
const URL_PROP_KEY_RE = /^(?:href|poster|sourceUrl|src|url)$/u;
const RESERVED_MARK_KEYS = new Set(['children', 'text', 'type']);

const MARK_ALIASES: Readonly<Record<string, string>> = {
  b: 'bold',
  del: 'strikethrough',
  em: 'italic',
  i: 'italic',
  mark: 'highlight',
  s: 'strikethrough',
  strike: 'strikethrough',
  strong: 'bold',
  subscript: 'sub',
  superscript: 'sup',
  u: 'underline',
};

const URL_ROLE_BY_TYPE: Readonly<Record<string, InterchangeUrlRole>> = {
  audio: 'media',
  file: 'file',
  image: 'image',
  link: 'navigation',
  mediaEmbed: 'embed',
  video: 'media',
};

const warnUnsafeKey = (
  state: ImportState,
  path: string,
  sourceType: string,
  key: string
): void => {
  recordDiagnostic(
    state,
    'dropped-property',
    path,
    sourceType,
    'lossless',
    key
  );
};

export const isRecord = (value: unknown): value is UnknownRecord =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

export const readNonEmptyString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined;

export const readPositiveNumber = (
  value: unknown,
  integer?: boolean
): number | undefined =>
  typeof value === 'number' &&
  value > 0 &&
  (integer ? Number.isSafeInteger(value) : Number.isFinite(value))
    ? value
    : undefined;

export const isTextNode = (node: unknown): node is TextNode =>
  isRecord(node) &&
  typeof node.text === 'string' &&
  !Array.isArray(node.children);

export const isElementNode = (node: unknown): node is ElementNode =>
  isRecord(node) &&
  typeof node.type === 'string' &&
  node.type.length > 0 &&
  Array.isArray(node.children);

const isInlineElement = (node: ElementNode, state?: ImportState): boolean =>
  INLINE_ELEMENT_RE.test(node.type) ||
  Boolean(state?.options?.schema?.isInline(node.type)) ||
  Boolean(state?.inlineNodes.has(node));

export const isBlockElement = (
  node: unknown,
  state?: ImportState
): node is ElementNode => isElementNode(node) && !isInlineElement(node, state);

export const acceptsIndent = (
  state: ImportState,
  elementType: string
): boolean => {
  const schema = state.options?.schema;
  if (schema && schema.nodes.size > 0) {
    return Boolean(schema.property(elementType, 'indent'));
  }
  return DEFAULT_INDENT_TARGET_RE.test(elementType);
};

const acceptsTextAlign = (state: ImportState, elementType: string): boolean => {
  const schema = state.options?.schema;
  if (schema && schema.nodes.size > 0) {
    return Boolean(schema.property(elementType, 'textAlign'));
  }
  return DEFAULT_TEXT_ALIGN_TARGET_RE.test(elementType);
};

export const applyListPropsToBlock = (
  state: ImportState,
  block: ElementNode,
  listProps: Readonly<{
    checked?: boolean;
    indent?: number;
    listStart?: number;
    listType?: string;
  }>,
  path: string,
  sourceType: string
): ElementNode => {
  if (!acceptsIndent(state, block.type)) {
    recordDiagnostic(
      state,
      'dropped-property',
      path,
      sourceType,
      'lossy',
      listProps.listType ? 'listType' : 'indent'
    );
    return block;
  }
  const next: UnknownRecord = { ...block };
  if (listProps.indent !== undefined) next.indent = listProps.indent;
  if (listProps.listType !== undefined) next.listType = listProps.listType;
  if (listProps.listStart !== undefined) next.listStart = listProps.listStart;
  if (listProps.checked !== undefined) next.checked = listProps.checked;
  return next as unknown as ElementNode;
};

export const readSpanOrStart = (
  state: ImportState,
  value: unknown,
  path: string,
  sourceType: string
): number | undefined => {
  if (value == null || value === 1) return undefined;
  const count = readPositiveNumber(value, true);
  if (count !== undefined) return count;
  recordDiagnostic(state, 'dropped-property', path, sourceType);
  return undefined;
};

export const readStringField = (
  state: ImportState,
  value: unknown,
  path: string,
  sourceType: string
): string => {
  if (typeof value === 'string') return value;
  if (value != null) {
    recordDiagnostic(state, 'dropped-property', path, sourceType);
  }
  return '';
};

export const readOptionalStringField = (
  state: ImportState,
  value: unknown,
  path: string,
  sourceType: string
): string | undefined => {
  if (value == null || value === '') return undefined;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed || undefined;
  }
  recordDiagnostic(state, 'dropped-property', path, sourceType);
  return undefined;
};

export const readArrayField = (
  state: ImportState,
  value: unknown,
  path: string,
  sourceType: string
): readonly unknown[] => {
  if (Array.isArray(value)) return value;
  if (value != null) {
    recordDiagnostic(state, 'dropped-property', path, sourceType);
  }
  return [];
};

export const readBooleanField = (
  state: ImportState,
  value: unknown,
  path: string,
  sourceType: string
): boolean | undefined => {
  if (value == null) return undefined;
  if (typeof value === 'boolean') return value;
  recordDiagnostic(state, 'dropped-property', path, sourceType);
  return undefined;
};

export const readPositiveWidth = (
  state: ImportState,
  value: unknown,
  path: string,
  sourceType: string,
  allowString?: boolean
): number | string | undefined => {
  if (value == null || value === '') return undefined;
  const num = readPositiveNumber(value);
  if (num !== undefined) return num;
  if (allowString && typeof value === 'string' && value.trim()) {
    return value.trim();
  }
  recordDiagnostic(state, 'dropped-property', path, sourceType);
  return undefined;
};

export const hasRawNonEmptyChildren = (
  rawChildren: readonly unknown[]
): boolean => {
  for (const child of rawChildren) {
    if (!isRecord(child)) return true;
    if (typeof child.text === 'string' && !Array.isArray(child.children)) {
      if (child.text.length > 0) return true;
      for (const key in child) {
        if (
          Object.hasOwn(child, key) &&
          key !== 'text' &&
          child[key] != null &&
          child[key] !== false
        ) {
          return true;
        }
      }
    } else if (Array.isArray(child.children)) {
      return true;
    } else {
      return true;
    }
  }
  return false;
};

export const hasMarksOrLinks = (nodes: readonly Descendant[]): boolean => {
  for (const node of nodes) {
    if (isTextNode(node)) {
      for (const key in node) {
        if (
          Object.hasOwn(node, key) &&
          key !== 'text' &&
          node[key] !== undefined &&
          node[key] !== false
        ) {
          return true;
        }
      }
    } else if (
      isElementNode(node) &&
      (node.type !== 'paragraph' || hasMarksOrLinks(node.children))
    ) {
      return true;
    }
  }
  return false;
};

export const readColumnWidths = (
  state: ImportState,
  value: unknown,
  path: string,
  sourceType: string,
  allowZeroAsNull?: boolean
): Array<number | null> | undefined => {
  if (value == null) return undefined;
  if (!Array.isArray(value)) {
    recordDiagnostic(state, 'dropped-property', path, sourceType);
    return undefined;
  }
  if (value.length === 0) return undefined;

  const widths: Array<number | null> = [];
  let hasPositive = false;
  for (let index = 0; index < value.length; index += 1) {
    const entry = value[index];
    const positive = readPositiveNumber(entry);
    if (positive !== undefined) {
      widths.push(positive);
      hasPositive = true;
    } else if (entry == null || (allowZeroAsNull && entry === 0)) {
      widths.push(null);
    } else {
      recordDiagnostic(
        state,
        'dropped-property',
        `${path}[${index}]`,
        sourceType
      );
      widths.push(null);
    }
  }
  return hasPositive ? widths : undefined;
};

const createDiagnostic = (
  code: ImportDiagnosticCode,
  path: string,
  sourceType: string,
  impact: 'lossless' | 'lossy' = 'lossy',
  message?: string
): ImportDiagnostic => ({
  code,
  impact,
  message: message ?? `${code}: ${sourceType}`,
  path,
  sourceType,
});

const LIMIT_ERROR =
  /*#__PURE__*/
  new Error('Limit exceeded');

export const recordDiagnostic = (
  state: ImportState,
  code: ImportDiagnosticCode,
  path: string,
  sourceType: string,
  impact: 'lossless' | 'lossy' = 'lossy',
  message?: string
): void => {
  if (impact === 'lossy') state.hasLossy = true;
  if (state.diagnostics.length >= 500) {
    state.diagnostics.push(
      createDiagnostic(
        'limit-exceeded',
        path,
        sourceType,
        'lossy',
        'Diagnostic limit exceeded (500)'
      )
    );
    throw LIMIT_ERROR;
  }
  state.diagnostics.push(
    createDiagnostic(code, path, sourceType, impact, message)
  );
};

export const throwLimitExceeded = (
  state: ImportState,
  path: string,
  sourceType: string
): never => {
  state.diagnostics.length = 0;
  state.hasLossy = true;
  state.diagnostics.push(
    createDiagnostic(
      'limit-exceeded',
      path,
      sourceType,
      'lossy',
      'Limit exceeded'
    )
  );
  throw LIMIT_ERROR;
};

export const incrementNodeCount = (
  state: ImportState,
  path: string,
  sourceType: string
): void => {
  state.nodeCount += 1;
  if (state.nodeCount > state.maxNodes) {
    throwLimitExceeded(state, path, sourceType);
  }
};

export const withDepth = <T>(
  state: ImportState,
  path: string,
  sourceType: string,
  run: () => T
): T => {
  state.depth += 1;
  if (state.depth > state.maxDepth) {
    throwLimitExceeded(state, path, sourceType);
  }
  try {
    return run();
  } finally {
    state.depth -= 1;
  }
};

const ALLOWED_KEY_SETS = new Map<string, ReadonlySet<string>>();

export const warnUnknownKeys = (
  state: ImportState,
  record: UnknownRecord,
  path: string,
  sourceType: string,
  allowedKeys: string
): void => {
  let allowed = ALLOWED_KEY_SETS.get(allowedKeys);
  if (!allowed) {
    allowed = new Set(allowedKeys ? allowedKeys.split(' ') : []);
    ALLOWED_KEY_SETS.set(allowedKeys, allowed);
  }
  for (const key in record) {
    if (
      Object.hasOwn(record, key) &&
      isSafeObjectKey(key) &&
      record[key] != null &&
      !allowed.has(key)
    ) {
      recordDiagnostic(state, 'dropped-property', `${path}.${key}`, sourceType);
    }
  }
};

export const applyStandardMark = (
  target: UnknownRecord,
  markName: string,
  state?: ImportState,
  path?: string
): boolean => {
  const canonical = Object.hasOwn(MARK_ALIASES, markName)
    ? MARK_ALIASES[markName]
    : STANDARD_MARK_RE.test(markName)
      ? markName
      : '';
  if (!canonical) return false;
  if (canonical === 'sub' || canonical === 'sup') {
    if (state && target.script && target.script !== canonical) {
      recordDiagnostic(state, 'dropped-mark', path ?? '$', markName);
    }
    target.script = canonical;
  } else {
    target[canonical] = true;
  }
  return true;
};

export const extractPlainText = (
  nodes: readonly Descendant[],
  state?: ImportState
): string =>
  nodes
    .map((node) =>
      isTextNode(node)
        ? node.text
        : isElementNode(node)
          ? extractPlainText(node.children, state)
          : ''
    )
    .filter(Boolean)
    .join(nodes.some((n) => isBlockElement(n, state)) ? '\n' : '');

export const createImportedElement = (
  type: string,
  path: string,
  sourceType: string,
  props?: Readonly<UnknownRecord>,
  children?: readonly unknown[],
  keyMap?: Readonly<Record<string, string>>
): Descendant =>
  ({
    [IMPORT_META]: keyMap ? [path, sourceType, keyMap] : [path, sourceType],
    ...props,
    children: children?.length ? children : [{ text: '' }],
    type,
  }) as unknown as Descendant;

export const createMentionOrFallback = (
  state: ImportState,
  path: string,
  sourceType: string,
  ref: string | undefined,
  label: string | undefined,
  id?: unknown
): Descendant[] => {
  if (ref) {
    return [
      createImportedElement('mention', path, sourceType, {
        ...(id !== undefined ? { id } : undefined),
        label,
        ref,
      }),
    ];
  }
  if (label) {
    recordDiagnostic(state, 'fallback-block', path, sourceType);
    return [{ text: label }];
  }
  recordDiagnostic(state, 'unsupported-node', path, sourceType);
  return [];
};

export const createFallbackBlocks = (
  state: ImportState,
  sourceType: string,
  path: string,
  children: readonly Descendant[],
  id?: unknown
): Descendant[] => {
  if (extractPlainText(children, state)) {
    recordDiagnostic(state, 'fallback-block', path, sourceType);
    return [
      createImportedElement(
        'paragraph',
        path,
        sourceType,
        id ? { id } : undefined,
        children
      ),
    ];
  }
  recordDiagnostic(state, 'unsupported-node', path, sourceType);
  return [];
};

const ROOT_META_KEYS = new Set(['id', 'type', 'version']);

const isEmptyFieldValue = (
  value: unknown,
  isChildrenSlot: boolean
): boolean => {
  if (value == null || value === '' || value === false || value === 0) {
    return true;
  }
  if (Array.isArray(value)) {
    return (
      value.length === 0 || (isChildrenSlot && !hasRawNonEmptyChildren(value))
    );
  }
  if (isRecord(value)) {
    for (const key in value) {
      if (
        Object.hasOwn(value, key) &&
        isSafeObjectKey(key) &&
        !isEmptyFieldValue(value[key], false)
      ) {
        return false;
      }
    }
    return true;
  }
  return false;
};

const runCustomMapper = (
  state: ImportState,
  isMark: boolean,
  sourceType: string,
  raw: Readonly<UnknownRecord>,
  path: string,
  _hasChildren?: boolean,
  convertChildren?: (nodes: readonly unknown[]) => readonly Descendant[],
  inlineContext?: boolean
): unknown => {
  const registry = isMark
    ? state.options?.customMarks
    : state.options?.customNodes;
  const mapper =
    registry &&
    isSafeObjectKey(sourceType) &&
    Object.hasOwn(registry, sourceType)
      ? registry[sourceType]
      : undefined;
  if (typeof mapper !== 'function') return undefined;

  let warned = false;
  const readKeys = new WeakMap<object, Set<PropertyKey>>();
  const proxyToRaw = new WeakMap<object, object>();
  const rawToProxy = new WeakMap<object, object>();
  const consumedSubtrees = new WeakSet<object>();

  const unwrapProxy = <T>(val: T): T =>
    val && typeof val === 'object' ? ((proxyToRaw.get(val) ?? val) as T) : val;

  const markRead = (obj: object, prop: PropertyKey) => {
    let keys = readKeys.get(obj);
    if (!keys) {
      keys = new Set();
      readKeys.set(obj, keys);
    }
    keys.add(prop);
  };

  const trackObject = <T extends object>(target: T): T => {
    const existing = rawToProxy.get(target);
    if (existing) return existing as T;
    const isArr = Array.isArray(target);
    const view: object = isArr ? new Array<unknown>(target.length) : {};
    rawToProxy.set(target, view);
    proxyToRaw.set(view, target);
    const defineTracked = (prop: string | number, keyLabel: string) => {
      Object.defineProperty(view, prop, {
        configurable: true,
        enumerable: true,
        get() {
          markRead(target, keyLabel);
          const value = (target as Record<PropertyKey, unknown>)[prop];
          if (
            value &&
            typeof value === 'object' &&
            (Array.isArray(value) || isRecord(value))
          ) {
            return trackObject(value);
          }
          return value;
        },
      });
    };
    if (isArr) {
      for (let i = 0; i < target.length; i += 1) {
        defineTracked(i, String(i));
      }
    } else {
      for (const k of Object.keys(target)) {
        defineTracked(k, k);
      }
    }
    return view as T;
  };

  const context: UnknownRecord = {
    path,
    warn: (entry: Omit<ImportDiagnostic, 'path'>) => {
      warned = true;
      recordDiagnostic(
        state,
        entry.code,
        path,
        entry.sourceType,
        entry.impact,
        entry.message
      );
    },
  };
  if (!isMark && convertChildren) {
    context.convertChildren = (nodes: readonly unknown[]) => {
      const unwrappedList = unwrapProxy(nodes);
      if (unwrappedList && typeof unwrappedList === 'object') {
        consumedSubtrees.add(unwrappedList);
      }
      if (Array.isArray(unwrappedList)) {
        const cleanNodes = unwrappedList.map((entry) => {
          const clean = unwrapProxy(entry);
          if (clean && typeof clean === 'object') {
            consumedSubtrees.add(clean as object);
          }
          return clean;
        });
        // Preserve identity when array elements were not proxied (e.g. BlockNote rawBlock.content check).
        const same = cleanNodes.every((v, i) => v === unwrappedList[i]);
        return convertChildren(same ? unwrappedList : cleanNodes);
      }
      return convertChildren(unwrappedList);
    };
  }

  const trackedRaw = isMark ? raw : trackObject(raw as object);
  const result = (
    mapper as (node: Readonly<UnknownRecord>, ctx: unknown) => unknown
  )(trackedRaw as Readonly<UnknownRecord>, context);
  if (result === undefined) return undefined;
  if (result === null) {
    if (!warned) {
      recordDiagnostic(
        state,
        isMark ? 'custom-mark' : 'custom-node',
        path,
        sourceType
      );
    }
    return isMark ? {} : [];
  }
  if (isMark) {
    if (!isRecord(result)) {
      recordDiagnostic(
        state,
        'custom-mark',
        path,
        sourceType,
        'lossy',
        'Invalid custom mark mapper result'
      );
      return {};
    }
    const mapped: UnknownRecord = { [IMPORT_META]: [path, sourceType] };
    let appliedCount = 0;
    let hadDiagnostic = warned;
    for (const key in result) {
      if (!Object.hasOwn(result, key)) continue;
      if (!isSafeObjectKey(key)) {
        hadDiagnostic = true;
        warnUnsafeKey(state, `${path}.${key}`, sourceType, key);
      } else if (RESERVED_MARK_KEYS.has(key)) {
        hadDiagnostic = true;
        recordDiagnostic(
          state,
          'custom-mark',
          `${path}.${key}`,
          sourceType,
          'lossy',
          `Reserved key "${key}" stripped from custom mark`
        );
      } else if (result[key] !== undefined && result[key] !== false) {
        mapped[key] = result[key];
        appliedCount += 1;
      }
    }
    if (appliedCount === 0 && !hadDiagnostic) {
      recordDiagnostic(
        state,
        'custom-mark',
        path,
        sourceType,
        'lossy',
        'Custom mark mapper returned no mark fields'
      );
    }
    return mapped;
  }

  // Mark any source objects placed directly into the mapper output as consumed,
  // count newly constructed nodes against maxNodes, validate nested children,
  // and inherit mapper path metadata on newly constructed nodes.
  const seenImported = new WeakSet<object>();
  const activeResultAncestors = new WeakSet<object>();

  const unwrapReturnedValue = (val: unknown, depth: number): unknown => {
    if (!val || typeof val !== 'object') return val;
    if (depth > state.maxDepth + 4 || activeResultAncestors.has(val)) {
      throwLimitExceeded(state, path, sourceType);
    }
    const rawTarget = proxyToRaw.get(val);
    if (rawTarget) {
      consumedSubtrees.add(rawTarget);
      return rawTarget;
    }
    activeResultAncestors.add(val);
    try {
      if (Array.isArray(val)) {
        return val.map((entry) => unwrapReturnedValue(entry, depth + 1));
      }
      if (isRecord(val)) {
        let changed = false;
        const copy: UnknownRecord = {};
        for (const key in val) {
          if (!Object.hasOwn(val, key)) continue;
          const nextVal = unwrapReturnedValue(val[key], depth + 1);
          if (nextVal !== val[key]) changed = true;
          copy[key] = nextVal;
        }
        return changed ? copy : val;
      }
      return val;
    } finally {
      activeResultAncestors.delete(val);
    }
  };

  const prepareMapperNodes = (
    items: readonly unknown[],
    depth: number,
    isTopLevel: boolean
  ): Descendant[] => {
    if (depth > state.maxDepth + 4) {
      throwLimitExceeded(state, path, sourceType);
    }
    const prepared: Descendant[] = [];
    for (const rawItem of items) {
      const item = unwrapProxy(rawItem);
      if (!isTextNode(item) && !isElementNode(item)) {
        recordDiagnostic(
          state,
          'custom-node',
          path,
          sourceType,
          'lossy',
          'Invalid custom node mapper result'
        );
        continue;
      }
      if (activeResultAncestors.has(item)) {
        throwLimitExceeded(state, path, sourceType);
      }
      const existingMeta = (item as unknown as Record<PropertyKey, unknown>)[
        IMPORT_META
      ] as ImportMetaTuple | undefined;
      if (existingMeta && !seenImported.has(item)) {
        seenImported.add(item);
        prepared.push(item);
        continue;
      }
      incrementNodeCount(state, path, sourceType);
      activeResultAncestors.add(item);
      try {
        const isElem = isElementNode(item);
        const nextChildren = isElem
          ? prepareMapperNodes(item.children, depth + 1, false)
          : undefined;
        const cloned: UnknownRecord = {
          [IMPORT_META]: existingMeta ?? [path, sourceType],
        };
        for (const key in item) {
          if (!Object.hasOwn(item, key)) continue;
          cloned[key] =
            isElem && key === 'children'
              ? nextChildren
              : unwrapReturnedValue((item as UnknownRecord)[key], depth + 1);
        }
        if (
          isElem &&
          isTopLevel &&
          inlineContext &&
          !state.options?.schema &&
          !KNOWN_BLOCK_RE.test(item.type)
        ) {
          state.inlineNodes.add(cloned);
        }
        prepared.push(cloned as unknown as Descendant);
      } finally {
        activeResultAncestors.delete(item);
      }
    }
    return prepared;
  };

  const rawItems = Array.isArray(result) ? result : [result];
  const validNodes = prepareMapperNodes(rawItems, 0, true);

  if (!warned) {
    const checkUnread = (
      obj: unknown,
      curPath: string,
      isRoot: boolean,
      depth: number
    ): void => {
      if (!obj || typeof obj !== 'object' || depth > 32) return;
      if (consumedSubtrees.has(obj)) return;
      if (Array.isArray(obj)) {
        if (obj.length === 0) return;
        const accessed = readKeys.get(obj);
        let anyElementRead = false;
        for (let i = 0; i < obj.length; i += 1) {
          const entry = obj[i];
          if (
            accessed?.has(String(i)) ||
            (entry && typeof entry === 'object' && readKeys.has(entry))
          ) {
            anyElementRead = true;
            break;
          }
        }
        if (!anyElementRead) {
          recordDiagnostic(
            state,
            'custom-node',
            curPath,
            sourceType,
            'lossy',
            'Unconsumed children'
          );
          return;
        }
        for (let i = 0; i < obj.length; i += 1) {
          const entry = obj[i];
          if (isEmptyFieldValue(entry, false)) continue;
          const entryPath = `${curPath}[${i}]`;
          if (
            !accessed?.has(String(i)) &&
            !(entry && typeof entry === 'object' && readKeys.has(entry))
          ) {
            recordDiagnostic(
              state,
              'custom-node',
              entryPath,
              sourceType,
              'lossy',
              'Unread item'
            );
          } else if (entry && typeof entry === 'object') {
            checkUnread(entry, entryPath, false, depth + 1);
          }
        }
        return;
      }
      if (!isRecord(obj)) return;
      const accessed = readKeys.get(obj);
      for (const key in obj) {
        if (!Object.hasOwn(obj, key) || !isSafeObjectKey(key)) continue;
        if (isRoot && ROOT_META_KEYS.has(key)) continue;
        const val = obj[key];
        if (isEmptyFieldValue(val, isRoot && key === 'children')) continue;
        const fieldPath = `${curPath}.${key}`;
        if (!accessed?.has(key)) {
          if (isRecord(val)) {
            let reportedChild = false;
            for (const subKey in val) {
              if (
                Object.hasOwn(val, subKey) &&
                isSafeObjectKey(subKey) &&
                !isEmptyFieldValue(val[subKey], false)
              ) {
                reportedChild = true;
                recordDiagnostic(
                  state,
                  'custom-node',
                  `${fieldPath}.${subKey}`,
                  sourceType,
                  'lossy',
                  `Unread field "${subKey}"`
                );
              }
            }
            if (!reportedChild) {
              recordDiagnostic(
                state,
                'custom-node',
                fieldPath,
                sourceType,
                'lossy',
                `Unread field "${key}"`
              );
            }
          } else {
            recordDiagnostic(
              state,
              'custom-node',
              fieldPath,
              sourceType,
              'lossy',
              `Unread field "${key}"`
            );
          }
        } else if (val && typeof val === 'object') {
          checkUnread(val, fieldPath, false, depth + 1);
        }
      }
    };
    checkUnread(raw, path, true, 0);
  }

  return validNodes;
};

export const applyCustomMarkMapper = (
  state: ImportState,
  markType: string,
  rawMark: Readonly<UnknownRecord>,
  path: string
): UnknownRecord | undefined =>
  runCustomMapper(state, true, markType, rawMark, path) as
    | UnknownRecord
    | undefined;

export const applyCustomNodeMapper = (
  state: ImportState,
  nodeType: string,
  rawNode: Readonly<UnknownRecord>,
  path: string,
  hasChildren: boolean,
  convertChildren: (nodes: readonly unknown[]) => readonly Descendant[],
  inlineContext?: boolean
): Descendant[] | undefined =>
  runCustomMapper(
    state,
    false,
    nodeType,
    rawNode,
    path,
    hasChildren,
    convertChildren,
    inlineContext
  ) as Descendant[] | undefined;

export const readTextMarks = (
  state: ImportState,
  rawMarks: UnknownRecord,
  path: string,
  cssPropertyMap: Readonly<Record<string, string>>,
  skipDefaultValue?: boolean,
  onLink?: (url: unknown) => void,
  skipKeys?: ReadonlySet<string>
): UnknownRecord => {
  const marks: UnknownRecord = { [IMPORT_META]: [path, 'text'] };
  for (const key in rawMarks) {
    if (
      !Object.hasOwn(rawMarks, key) ||
      key === 'text' ||
      !isSafeObjectKey(key) ||
      skipKeys?.has(key)
    ) {
      continue;
    }
    const value = rawMarks[key];
    if (value == null || value === false) continue;
    const keyPath = `${path}.${key}`;
    const customMark = applyCustomMarkMapper(
      state,
      key,
      { type: key, value },
      keyPath
    );
    if (customMark) {
      Object.assign(marks, customMark);
    } else if (key === 'script') {
      if (value === 'sub' || value === 'sup') {
        if (marks.script && marks.script !== value) {
          recordDiagnostic(state, 'dropped-mark', keyPath, key);
        }
        marks.script = value;
      } else {
        recordDiagnostic(state, 'dropped-mark', keyPath, key);
      }
    } else if (Object.hasOwn(cssPropertyMap, key)) {
      if (!skipDefaultValue || value !== 'default') {
        marks[cssPropertyMap[key]] = value;
      }
    } else if (key === 'link' && onLink) {
      onLink(value);
    } else if (
      !(value === true && applyStandardMark(marks, key, state, keyPath))
    ) {
      recordDiagnostic(state, 'dropped-mark', keyPath, key);
    }
  }
  return marks;
};

const validateImportUrl = (
  state: ImportState,
  role: InterchangeUrlRole,
  rawUrl: unknown,
  path: string,
  sourceType: string,
  required?: boolean
): string | null => {
  if (typeof rawUrl !== 'string') {
    if (required || rawUrl != null) {
      recordDiagnostic(state, 'dropped-property', path, sourceType);
    }
    return null;
  }
  const cacheKey = `${role}\0${rawUrl}`;
  const cached = state.urlCache.get(cacheKey);
  if (cached !== undefined) return cached;
  const decision = decideInterchangeUrl(role, rawUrl, state.options);
  if (decision.ok) {
    if (state.urlCache.size < 1024) state.urlCache.set(cacheKey, decision.url);
    return decision.url;
  }
  if (decision.reason === 'empty') {
    recordDiagnostic(state, 'dropped-property', path, sourceType);
    return null;
  }
  const isScript =
    role === 'navigation' ? isScriptCapableUrl(rawUrl) : isScriptUrl(rawUrl);
  recordDiagnostic(
    state,
    'unsafe-url',
    path,
    sourceType,
    isScript ? 'lossless' : 'lossy'
  );
  return null;
};

const urlRoleForProperty = (
  key: string,
  elementType: string
): InterchangeUrlRole => {
  if (key === 'poster') return 'image';
  if (key === 'src') {
    if (elementType === 'video' || elementType === 'audio') return 'media';
    if (elementType === 'mediaEmbed') return 'embed';
    if (elementType === 'file') return 'file';
    return 'image';
  }
  return Object.hasOwn(URL_ROLE_BY_TYPE, elementType)
    ? URL_ROLE_BY_TYPE[elementType]
    : 'navigation';
};

const mintNodeId = (state: ImportState, preferred?: unknown): string => {
  const trimmed = readNonEmptyString(preferred);
  const canUsePreferred =
    trimmed !== undefined &&
    trimmed.length < 129 &&
    !hasAsciiControl(trimmed) &&
    isSafeObjectKey(trimmed);

  const nextAutoId = () => {
    const generated = `n${state.nextId}`;
    state.nextId += 1;
    return generated;
  };

  let candidate: string;
  if (canUsePreferred) {
    if (!state.usedIds.has(trimmed)) {
      candidate = trimmed;
    } else {
      let suffix = state.idCounters.get(trimmed) ?? 2;
      candidate = `${trimmed}-${suffix}`;
      while (state.usedIds.has(candidate)) {
        suffix += 1;
        candidate = `${trimmed}-${suffix}`;
      }
      state.idCounters.set(trimmed, suffix + 1);
    }
  } else {
    candidate = nextAutoId();
    while (state.usedIds.has(candidate)) {
      candidate = nextAutoId();
    }
  }
  state.usedIds.add(candidate);
  return candidate;
};

const sanitizeNestedValue = (
  state: ImportState,
  value: unknown,
  path: string,
  sourceType: string,
  currentDepth: number,
  elementType = ''
): unknown => {
  if (!value || typeof value !== 'object') return value;
  if (currentDepth > state.maxDepth) {
    throwLimitExceeded(state, path, sourceType);
  }
  if (Array.isArray(value)) {
    return value.map((item, index) =>
      sanitizeNestedValue(
        state,
        item,
        `${path}[${index}]`,
        sourceType,
        currentDepth + 1,
        elementType
      )
    );
  }
  const cleanObject: UnknownRecord = {};
  for (const key in value as UnknownRecord) {
    if (!Object.hasOwn(value, key)) continue;
    const rawChild = (value as UnknownRecord)[key];
    if (!isSafeObjectKey(key)) {
      warnUnsafeKey(state, `${path}.${key}`, sourceType, key);
    } else if (rawChild === undefined) {
      continue;
    } else if (URL_PROP_KEY_RE.test(key) && typeof rawChild === 'string') {
      const checkedUrl = validateImportUrl(
        state,
        urlRoleForProperty(key, elementType),
        rawChild,
        `${path}.${key}`,
        sourceType
      );
      if (checkedUrl !== null) cleanObject[key] = checkedUrl;
    } else {
      cleanObject[key] = sanitizeNestedValue(
        state,
        rawChild,
        `${path}.${key}`,
        sourceType,
        currentDepth + 1,
        elementType
      );
    }
  }
  return cleanObject;
};

const hasSameTextMarks = (a: TextNode, b: TextNode): boolean => {
  let aCount = 0;
  for (const key in a) {
    if (!Object.hasOwn(a, key) || key === 'text') continue;
    aCount += 1;
    if (!Object.hasOwn(b, key) || !Object.is(a[key], b[key])) return false;
  }
  let bCount = 0;
  for (const key in b) {
    if (!Object.hasOwn(b, key) || key === 'text') continue;
    bCount += 1;
  }
  return aCount === bCount;
};

const normalizeInlineChildren = (
  state: ImportState,
  nodes: readonly Descendant[]
): Descendant[] => {
  const normalized: Descendant[] = [];
  let needsTrailingText = false;

  const appendText = (leaf: TextNode) => {
    const previous = normalized.at(-1);
    if (isTextNode(previous) && hasSameTextMarks(previous, leaf)) {
      normalized[normalized.length - 1] = {
        ...previous,
        text: previous.text + leaf.text,
      };
    } else {
      normalized.push(leaf);
    }
    needsTrailingText = false;
  };

  for (let index = 0; index < nodes.length; index += 1) {
    const child = nodes[index];
    if (isElementNode(child)) {
      if (isInlineElement(child, state)) {
        const previous = normalized.at(-1);
        if (!isTextNode(previous)) normalized.push({ text: '' });

        if (child.type === 'link') {
          const mergedChildren: Descendant[] = [...child.children];
          while (index + 1 < nodes.length) {
            const next = nodes[index + 1];
            if (
              isElementNode(next) &&
              next.type === 'link' &&
              next.url === child.url &&
              next.target === child.target
            ) {
              mergedChildren.push(...next.children);
              index += 1;
            } else {
              break;
            }
          }
          normalized.push({
            ...child,
            children: normalizeInlineChildren(state, mergedChildren),
          });
        } else {
          const isVoidInline =
            Boolean(state.options?.schema?.isVoid(child.type)) ||
            VOID_ELEMENT_RE.test(child.type);
          const nextElement: ElementNode = {
            ...child,
            children: isVoidInline
              ? [{ text: '' }]
              : normalizeInlineChildren(state, child.children),
          };
          if (state.inlineNodes.has(child)) state.inlineNodes.add(nextElement);
          normalized.push(nextElement);
        }
        needsTrailingText = true;
      } else {
        const meta = (child as unknown as Record<PropertyKey, unknown>)[
          IMPORT_META
        ] as [string, string] | undefined;
        recordDiagnostic(
          state,
          'fallback-block',
          meta?.[0] ?? '$',
          meta?.[1] ?? child.type,
          'lossy',
          'Flattened block inside inline element'
        );
        const text = extractPlainText([child], state);
        if (text) appendText({ text });
      }
    } else if (isTextNode(child)) {
      appendText(child);
    }
  }

  if (needsTrailingText) normalized.push({ text: '' });
  return normalized.length > 0 ? normalized : [{ text: '' }];
};

const groupInlineRuns = <T extends Descendant>(
  items: readonly Descendant[],
  isInline: (item: Descendant) => boolean,
  wrapRun: (inlineRun: readonly Descendant[], emittedCount: number) => T
): Descendant[] => {
  const grouped: Descendant[] = [];
  let inlineRun: Descendant[] = [];

  const flushInlineRun = () => {
    if (inlineRun.length === 0) return;
    grouped.push(wrapRun(inlineRun, grouped.length));
    inlineRun = [];
  };

  for (const item of items) {
    if (isInline(item)) {
      inlineRun.push(item);
    } else {
      flushInlineRun();
      grouped.push(item);
    }
  }
  flushInlineRun();
  return grouped;
};

const splitBlockAndInlineRuns = (
  state: ImportState,
  items: readonly Descendant[],
  blockType = 'paragraph',
  props?: UnknownRecord,
  preferredId?: unknown
): ElementNode[] =>
  groupInlineRuns(
    items,
    (item) => !isBlockElement(item, state),
    (inlineRun, emittedCount) => ({
      ...props,
      children: normalizeInlineChildren(state, inlineRun),
      id: mintNodeId(state, emittedCount > 0 ? undefined : preferredId),
      type: blockType,
    })
  ) as ElementNode[];

const createParagraphElement = (
  state: ImportState,
  children: readonly Descendant[] = [{ text: '' }],
  preferredId?: unknown
): ElementNode => ({
  children,
  id: mintNodeId(state, preferredId),
  type: 'paragraph',
});

const createEmptyTableCell = (state: ImportState): ElementNode => ({
  children: [createParagraphElement(state)],
  id: mintNodeId(state),
  type: 'tableCell',
});

const wrapBareRootInlineRuns = (
  state: ImportState,
  nodes: readonly Descendant[]
): Descendant[] =>
  groupInlineRuns(
    nodes,
    (node) =>
      isRecord(node) &&
      (isTextNode(node) ||
        (isElementNode(node) && isInlineElement(node, state))),
    (inlineRun) =>
      createImportedElement('paragraph', '$', 'paragraph', undefined, inlineRun)
  );

const hasChildOfType = (nodes: readonly Descendant[], type: string): boolean =>
  nodes.some((child) => isElementNode(child) && child.type === type);

const resolvePropPath = (
  basePath: string,
  key: string,
  keyMap?: Readonly<Record<string, string>>
): string => {
  const mapped = keyMap && Object.hasOwn(keyMap, key) ? keyMap[key] : key;
  if (!mapped) return basePath;
  return mapped.startsWith('$') ? mapped : `${basePath}.${mapped}`;
};

const finalizeNodes = (
  state: ImportState,
  schema: CompiledSchema | undefined,
  rawNodes: readonly unknown[],
  parentType: string,
  currentDepth: number,
  fallbackPath = '$',
  fallbackSourceType = 'node'
): Descendant[] => {
  if (currentDepth > state.maxDepth + 4) {
    throwLimitExceeded(state, fallbackPath, fallbackSourceType);
  }

  const finalized: Descendant[] = [];
  const allowedMarks = schema?.nodes.get(parentType)?.marks;

  for (const raw of rawNodes) {
    if (!isRecord(raw)) {
      recordDiagnostic(
        state,
        'custom-node',
        fallbackPath,
        fallbackSourceType,
        'lossy',
        'Invalid child node'
      );
      continue;
    }
    const meta = (raw as Record<PropertyKey, unknown>)[IMPORT_META] as
      | ImportMetaTuple
      | undefined;
    const path = meta?.[0] ?? fallbackPath;
    const sourceType =
      meta?.[1] ??
      (typeof raw.type === 'string' ? raw.type : fallbackSourceType);
    const keyMap = meta?.[2];
    const isLeaf = isTextNode(raw);
    if (!isLeaf && !isElementNode(raw)) {
      recordDiagnostic(
        state,
        'custom-node',
        path,
        sourceType,
        'lossy',
        'Invalid child node'
      );
      continue;
    }

    let elementType = isLeaf ? '' : raw.type;
    const wasCustomInline = !isLeaf && state.inlineNodes.has(raw);

    // Stray summary outside details cannot open in Plate's schema.
    if (!isLeaf && elementType === 'summary' && parentType !== 'details') {
      recordDiagnostic(state, 'fallback-block', path, sourceType);
      const summaryLevel = readPositiveNumber(raw.level, true);
      elementType =
        summaryLevel !== undefined && summaryLevel <= 6
          ? 'heading'
          : 'paragraph';
    }

    const urlRole = Object.hasOwn(URL_ROLE_BY_TYPE, elementType)
      ? URL_ROLE_BY_TYPE[elementType]
      : undefined;
    const invalidForSchema =
      !isLeaf &&
      Boolean(
        schema &&
        ((schema.nodes.size > 0 && !schema.nodes.has(elementType)) ||
          !schema.allowsElementType(parentType, elementType))
      );

    const children = isLeaf
      ? []
      : finalizeNodes(
          state,
          schema,
          raw.children,
          invalidForSchema ? parentType : elementType,
          currentDepth + 1,
          path,
          sourceType
        );

    const props: UnknownRecord = isLeaf ? { text: raw.text } : {};
    const validUrl = urlRole
      ? validateImportUrl(
          state,
          urlRole,
          raw.url,
          resolvePropPath(path, 'url', keyMap),
          sourceType,
          true
        )
      : undefined;
    if (validUrl) props.url = validUrl;

    for (const key in raw) {
      if (
        !Object.hasOwn(raw, key) ||
        raw[key] === undefined ||
        (isLeaf
          ? key === 'text' || raw[key] === false
          : key === 'children' ||
            key === 'id' ||
            key === 'type' ||
            (urlRole && key === 'url'))
      ) {
        continue;
      }

      const value = raw[key];
      const propPath = resolvePropPath(path, key, keyMap);
      if (!isSafeObjectKey(key)) {
        warnUnsafeKey(state, propPath, sourceType, key);
      } else if (
        isLeaf &&
        Array.isArray(allowedMarks) &&
        !allowedMarks.includes(key)
      ) {
        recordDiagnostic(state, 'schema-repair', propPath, parentType);
      } else if (URL_PROP_KEY_RE.test(key)) {
        const checkedUrl = validateImportUrl(
          state,
          urlRoleForProperty(key, elementType),
          value,
          propPath,
          sourceType
        );
        if (checkedUrl !== null) props[key] = checkedUrl;
      } else if (!isLeaf && INDENT_PROP_RE.test(key)) {
        if (!acceptsIndent(state, elementType)) {
          recordDiagnostic(state, 'dropped-property', propPath, sourceType);
        } else {
          props[key] = value;
        }
      } else if (CSS_PROPERTY_RE.test(key)) {
        const cssValue = readNonEmptyString(value);
        if (cssValue) {
          const isDangerous = DANGEROUS_CSS_RE.test(cssValue);
          if (
            SAFE_CSS_VALUE_RE.test(cssValue) &&
            !isDangerous &&
            !CSS_VAR_RE.test(cssValue) &&
            cssValue.split('"').length % 2 === 1 &&
            cssValue.split("'").length % 2 === 1 &&
            cssValue.split('(').length === cssValue.split(')').length
          ) {
            props[key] = cssValue;
          } else {
            recordDiagnostic(
              state,
              'dropped-property',
              propPath,
              sourceType,
              isDangerous ? 'lossless' : 'lossy'
            );
          }
        } else if (value != null && value !== '' && typeof value !== 'string') {
          recordDiagnostic(state, 'dropped-property', propPath, sourceType);
        }
      } else if (!isLeaf && key === 'textAlign') {
        if (value !== null && value !== '' && value !== 0) {
          const normalized =
            typeof value === 'string' ? value.toLowerCase() : '';
          if (
            TEXT_ALIGN_RE.test(normalized) &&
            acceptsTextAlign(state, elementType)
          ) {
            props.textAlign = normalized;
          } else {
            recordDiagnostic(state, 'dropped-property', propPath, sourceType);
          }
        }
      } else if (elementType === 'heading' && key === 'level') {
        const level = Number(value);
        if (Number.isSafeInteger(level) && level >= 1 && level <= 6) {
          props.level = level;
        } else {
          recordDiagnostic(state, 'dropped-property', propPath, sourceType);
          props.level = Number.isFinite(level)
            ? Math.min(6, Math.max(1, Math.round(level)))
            : 1;
        }
      } else if (elementType === 'paragraph' && key === 'level') {
        // Stripped when a stray summary without a valid heading level fell back to paragraph.
        continue;
      } else {
        props[key] = sanitizeNestedValue(
          state,
          value,
          propPath,
          sourceType,
          currentDepth + 1,
          elementType
        );
      }
    }

    if (isLeaf) {
      finalized.push(props as TextNode);
      continue;
    }

    // Never emit a mention without a non-empty ref (throws in BaseMentionPlugin).
    if (
      elementType === 'mention' &&
      readNonEmptyString(props.ref) === undefined
    ) {
      const label = readNonEmptyString(props.label);
      if (label) {
        recordDiagnostic(state, 'fallback-block', path, sourceType);
        finalized.push({ text: label });
      } else {
        recordDiagnostic(state, 'unsupported-node', path, sourceType);
      }
      continue;
    }

    if (urlRole && !validUrl) {
      if (elementType === 'link') {
        finalized.push(...children);
      } else {
        const plainText = extractPlainText(children, state);
        const fallbackText =
          plainText ||
          readNonEmptyString(props.alt) ||
          readNonEmptyString(props.name);
        if (fallbackText) {
          finalized.push(
            createParagraphElement(
              state,
              plainText
                ? normalizeInlineChildren(state, children)
                : [{ text: fallbackText }],
              raw.id
            )
          );
        }
      }
      continue;
    }

    if (invalidForSchema && schema) {
      recordDiagnostic(state, 'schema-repair', path, elementType);
      if (INLINE_ELEMENT_RE.test(elementType) || schema.isInline(elementType)) {
        finalized.push(...children);
      } else {
        const plainText = extractPlainText(children, state);
        if (plainText && schema.allowsElementType(parentType, 'paragraph')) {
          finalized.push(
            createParagraphElement(state, [{ text: plainText }], raw.id)
          );
        }
      }
      continue;
    }

    if (elementType === 'heading' && !props.level) {
      props.level = 1;
    }

    const hasBlockChild = children.some((child) =>
      isBlockElement(child, state)
    );

    // Hoist block elements (such as images) out of links instead of dropping them.
    if (elementType === 'link' && hasBlockChild) {
      let inlineRun: Descendant[] = [];
      const flushLinkInline = () => {
        if (inlineRun.length === 0) return;
        const normalizedInline = normalizeInlineChildren(state, inlineRun);
        if (
          extractPlainText(normalizedInline, state) ||
          normalizedInline.some((child) => isElementNode(child))
        ) {
          finalized.push({
            ...props,
            children: normalizedInline,
            id: mintNodeId(state),
            type: 'link',
          });
        }
        inlineRun = [];
      };
      for (const child of children) {
        if (isBlockElement(child, state)) {
          flushLinkInline();
          recordDiagnostic(
            state,
            'dropped-property',
            `${path}.link`,
            'link',
            'lossy',
            'Dropped link wrapper around block element'
          );
          finalized.push(child);
        } else {
          inlineRun.push(child);
        }
      }
      flushLinkInline();
      continue;
    }

    if (
      (elementType === 'paragraph' || elementType === 'heading') &&
      hasBlockChild
    ) {
      finalized.push(
        ...splitBlockAndInlineRuns(state, children, elementType, props, raw.id)
      );
      continue;
    }

    let finalChildren: Descendant[];
    if (schema?.isVoid(elementType) || VOID_ELEMENT_RE.test(elementType)) {
      finalChildren = [{ text: '' }];
    } else if (elementType === 'codeBlock') {
      finalChildren = [{ text: extractPlainText(children, state) }];
    } else if (BLOCK_CONTAINER_RE.test(elementType)) {
      finalChildren = hasBlockChild
        ? splitBlockAndInlineRuns(state, children)
        : [
            createParagraphElement(
              state,
              normalizeInlineChildren(state, children)
            ),
          ];
    } else if (elementType === 'details') {
      const normalizedDetails: Descendant[] = [];
      const hasLeadingSummary =
        children.length > 0 &&
        isElementNode(children[0]) &&
        children[0].type === 'summary';
      let bodyStartIndex = 0;
      if (hasLeadingSummary) {
        normalizedDetails.push(children[0]);
        bodyStartIndex = 1;
      } else {
        recordDiagnostic(
          state,
          'schema-repair',
          path,
          sourceType,
          'lossy',
          'Synthesized missing details summary'
        );
        normalizedDetails.push({
          children: [{ text: '' }],
          id: mintNodeId(state),
          type: 'summary',
        });
      }
      const rawBody = children.slice(bodyStartIndex).map((child) => {
        if (isElementNode(child) && child.type === 'summary') {
          recordDiagnostic(state, 'fallback-block', path, 'summary');
          const level = readPositiveNumber(child.level, true);
          const nextBody: UnknownRecord = {
            ...child,
            type: level !== undefined && level <= 6 ? 'heading' : 'paragraph',
          };
          if (nextBody.type === 'paragraph') delete nextBody.level;
          return nextBody as unknown as ElementNode;
        }
        return child;
      });
      if (rawBody.length > 0) {
        normalizedDetails.push(...splitBlockAndInlineRuns(state, rawBody));
      }
      finalChildren = normalizedDetails;
    } else if (elementType === 'tableRow') {
      finalChildren = hasChildOfType(children, 'tableCell')
        ? children
        : [createEmptyTableCell(state)];
    } else if (elementType === 'table') {
      finalChildren = hasChildOfType(children, 'tableRow')
        ? children
        : [
            {
              children: [createEmptyTableCell(state)],
              id: mintNodeId(state),
              type: 'tableRow',
            },
          ];
    } else {
      finalChildren = hasBlockChild
        ? children
        : normalizeInlineChildren(state, children);
    }

    let element: UnknownRecord = {
      ...props,
      children: finalChildren.length > 0 ? finalChildren : [{ text: '' }],
      id: mintNodeId(state, raw.id),
      type: elementType,
    };

    if (schema) {
      schema.validateNodeProps?.(element as ElementNode, (invalidKey) => {
        delete element[invalidKey];
        recordDiagnostic(
          state,
          'schema-repair',
          `${path}.${invalidKey}`,
          elementType
        );
      });
      const defaulted = schema.applyNodePropertyDefaults?.(
        element as ElementNode
      );
      if (defaulted && defaulted !== element) {
        recordDiagnostic(state, 'schema-repair', path, elementType, 'lossless');
        element = defaulted;
      }
    }

    if (wasCustomInline) {
      state.inlineNodes.add(element);
    }
    finalized.push(element as unknown as ElementNode);
  }

  return finalized;
};

const sanitizeLimit = (raw: unknown, fallback: number): number =>
  typeof raw === 'number' && Number.isFinite(raw) && raw >= 0
    ? Math.floor(raw)
    : fallback;

export const runImportPipeline = (
  format: ExternalDocumentFormat,
  input: unknown,
  options: ImportExternalDocumentOptions | undefined,
  validEnvelope: boolean,
  convert: (state: ImportState) => readonly Descendant[]
): ImportExternalDocumentResult => {
  if (!validEnvelope) {
    return {
      diagnostics: [
        createDiagnostic(
          'unsupported-node',
          '$',
          format,
          'lossy',
          `Invalid ${format}`
        ),
      ],
      ok: false,
    };
  }

  const maxDepth = Math.min(
    sanitizeLimit(options?.maxDepth, 64),
    MAX_SAFE_DEPTH
  );
  const maxNodes = sanitizeLimit(options?.maxNodes, 50_000);
  const state: ImportState = {
    depth: 0,
    diagnostics: [],
    hasLossy: false,
    idCounters: new Map(),
    inlineNodes: new WeakSet(),
    maxDepth,
    maxNodes,
    nextId: 1,
    nodeCount: 0,
    options,
    urlCache: new Map(),
    usedIds: new Set(),
  };

  try {
    if (input && typeof input === 'object') {
      const activeAncestors = new WeakSet<object>();
      const stack: Array<[object, number, boolean, string]> = [
        [input, 0, false, '$'],
      ];

      for (let visited = 0; stack.length > 0;) {
        const frame = stack.pop();
        if (!frame) break;
        const [current, currentDepth, isExit, curPath] = frame;
        if (isExit) {
          activeAncestors.delete(current);
          continue;
        }

        visited += 1;
        if (
          currentDepth > maxDepth * 4 + 16 ||
          activeAncestors.has(current) ||
          visited > maxNodes * 8 + 64 ||
          (Array.isArray(current) && current.length > maxNodes)
        ) {
          throwLimitExceeded(state, curPath, format);
        }

        activeAncestors.add(current);
        stack.push([current, currentDepth, true, curPath]);
        if (Array.isArray(current)) {
          for (let index = current.length - 1; index >= 0; index -= 1) {
            const child = current[index];
            if (child && typeof child === 'object') {
              stack.push([
                child,
                currentDepth + 1,
                false,
                `${curPath}[${index}]`,
              ]);
            }
          }
        } else {
          for (const key in current) {
            if (!Object.hasOwn(current, key)) continue;
            if (!isSafeObjectKey(key)) {
              warnUnsafeKey(state, `${curPath}.${key}`, format, key);
            } else {
              const child = (current as UnknownRecord)[key];
              if (child && typeof child === 'object') {
                stack.push([
                  child,
                  currentDepth + 1,
                  false,
                  `${curPath}.${key}`,
                ]);
              }
            }
          }
        }
      }
    }

    const schema = options?.schema;
    const wrappedRootNodes = wrapBareRootInlineRuns(state, convert(state));
    const finalizedRootNodes = finalizeNodes(
      state,
      schema,
      wrappedRootNodes,
      'root',
      0
    );
    const blocks = splitBlockAndInlineRuns(state, finalizedRootNodes);
    const doc: DocumentValue = {
      children: blocks.length > 0 ? blocks : [createParagraphElement(state)],
    };

    if (schema) {
      try {
        schema.assertDocument(doc);
      } catch (error) {
        recordDiagnostic(
          state,
          'schema-repair',
          '$',
          format,
          'lossy',
          error instanceof Error ? error.message : 'Schema invalid'
        );
        return { diagnostics: state.diagnostics, ok: false };
      }
    }

    return options?.lossPolicy === 'reject' && state.hasLossy
      ? { diagnostics: state.diagnostics, ok: false }
      : { diagnostics: state.diagnostics, document: doc, ok: true };
  } catch (error) {
    if (error === LIMIT_ERROR) {
      return { diagnostics: state.diagnostics, ok: false };
    }
    throw error;
  }
};
