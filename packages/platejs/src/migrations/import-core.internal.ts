import { isSafeObjectKey, toWellFormed } from '../core/clone';
import type { Descendant, ElementNode, TextNode } from '../core/types';
import type {
  EmitListItemOptions,
  ImportDiagnostic,
  ImportDiagnosticCode,
  ImportState,
  ListBlockProps,
  ListItemProps,
  Fields,
} from './import-types.internal';

type S = ImportState;
type R = Fields;
type FieldReader<T> = (s: S, v: unknown, p: string, t: string) => T;
type WidthReader<T> = (
  s: S,
  v: unknown,
  p: string,
  t: string,
  zeroAsNull?: boolean
) => T;

export const IMPORT_META =
  /*#__PURE__*/
  Symbol('importMeta');
export const LIMIT_ERROR =
  /*#__PURE__*/
  new Error('Limit exceeded');
const SAFE_REL_RE =
  /^(?:noopener|noreferrer|noopener noreferrer|noreferrer noopener|noopener noreferrer nofollow)$/iu;
export const INLINE_ELEMENT_RE =
  /^(?:date|footnoteReference|inlineEquation|link|mention)$/u;

const DEFAULT_INDENT_TARGET_RE = /^(?:paragraph|image)$/u;
const ALLOWED_KEY_SETS =
  /*#__PURE__*/
  new Map<string, ReadonlySet<string>>();

export const createDiagnostic = (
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

export const diagnose = (
  s: S,
  code: ImportDiagnosticCode,
  p: string,
  t: string,
  impact: 'lossless' | 'lossy' = 'lossy',
  msg?: string
): void => {
  if (impact === 'lossy') s.hasLossy = true;
  if (s.diagnostics.length >= 500) {
    s.diagnostics.push(
      createDiagnostic(
        'limit-exceeded',
        p,
        t,
        'lossy',
        'Diagnostic limit exceeded (500)'
      )
    );
    throw LIMIT_ERROR;
  }
  s.diagnostics.push(createDiagnostic(code, p, t, impact, msg));
};

/** A copy of JSON data whose keys and texts have no lone surrogate. */
export const copyWellFormed = (value: unknown): unknown => {
  if (typeof value === 'string') return toWellFormed(value);
  if (Array.isArray(value)) return value.map(copyWellFormed);
  if (value === null || typeof value !== 'object') return value;

  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      toWellFormed(key),
      copyWellFormed(item),
    ])
  );
};

export const dropProp = (s: S, p: string, t: string) =>
  diagnose(s, 'dropped-property', p, t);
export const warnUnsafeKey = (s: S, p: string, t: string, key: string) =>
  diagnose(s, 'dropped-property', p, t, 'lossless', key);

export const throwLimitExceeded = (s: S, p: string, t: string): never => {
  s.diagnostics.length = 0;
  diagnose(s, 'limit-exceeded', p, t, 'lossy', 'Limit exceeded');
  throw LIMIT_ERROR;
};

export const countNode = (s: S, p: string, t: string) => {
  s.nodeCount += 1;
  if (s.nodeCount > s.maxNodes) throwLimitExceeded(s, p, t);
};

export const withDepth = <T>(s: S, p: string, t: string, run: () => T) => {
  s.depth += 1;
  if (s.depth > s.maxDepth) throwLimitExceeded(s, p, t);
  try {
    return run();
  } finally {
    s.depth -= 1;
  }
};

export const checkKeys = (s: S, rec: R, p: string, t: string, keys: string) => {
  let allowed = ALLOWED_KEY_SETS.get(keys);
  if (!allowed) {
    allowed = new Set(keys ? keys.split(' ') : []);
    ALLOWED_KEY_SETS.set(keys, allowed);
  }
  for (const k of Object.keys(rec)) {
    if (isSafeObjectKey(k) && rec[k] != null && !allowed.has(k)) {
      dropProp(s, `${p}.${k}`, t);
    }
  }
};

export const checkDefaults = (
  s: S,
  rec: R,
  p: string,
  t: string,
  keys: readonly string[],
  skipFalse = true
) => {
  for (const k of keys) {
    const v = rec[k];
    if (v != null && v !== '' && v !== 0 && (!skipFalse || v !== false)) {
      dropProp(s, `${p}.${k}`, t);
    }
  }
};

export const isRecord = (v: unknown): v is R =>
  Boolean(v) && typeof v === 'object' && !Array.isArray(v);
export const nonEmpty = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim() ? v.trim() : undefined;
export const positive = (v: unknown, int?: boolean) =>
  typeof v === 'number' &&
  v > 0 &&
  (int ? Number.isSafeInteger(v) : Number.isFinite(v))
    ? v
    : undefined;
export const isTextNode = (n: unknown): n is TextNode =>
  isRecord(n) && typeof n.text === 'string' && !Array.isArray(n.children);
export const isElementNode = (n: unknown): n is ElementNode =>
  isRecord(n) &&
  typeof n.type === 'string' &&
  n.type.length > 0 &&
  Array.isArray(n.children);
export const isInlineElement = (n: ElementNode, s?: S): boolean =>
  INLINE_ELEMENT_RE.test(n.type) ||
  Boolean(s?.options?.schema?.isInline(n.type)) ||
  Boolean(s?.inlineNodes.has(n));
export const isBlockElement = (n: unknown, s?: S): n is ElementNode =>
  isElementNode(n) && !isInlineElement(n, s);

export const acceptsIndent = (s: S, type: string): boolean => {
  const schema = s.options?.schema;
  return schema && schema.nodes.size > 0
    ? Boolean(schema.property(type, 'indent'))
    : DEFAULT_INDENT_TARGET_RE.test(type);
};

export const pickKey = <T extends string>(
  rec: R,
  ...keys: readonly [T, ...T[]]
): T => {
  for (let i = 0; i < keys.length - 1; i += 1) {
    if (rec[keys[i]] !== undefined) return keys[i];
  }
  return keys.at(-1) as T;
};

const readPosInt = (s: S, v: unknown, p: string, t: string, skip: 0 | 1) => {
  if (v == null || v === skip) return undefined;
  const n = positive(v, true);
  if (n !== undefined) return n;
  dropProp(s, p, t);
  return undefined;
};

export const readSpanOrStart: FieldReader<number | undefined> = (s, v, p, t) =>
  readPosInt(s, v, p, t, 1);
export const readIndent: FieldReader<number | undefined> = (s, v, p, t) =>
  readPosInt(s, v, p, t, 0);

export const readString: FieldReader<string> = (s, v, p, t) => {
  if (typeof v === 'string') return v;
  if (v != null) dropProp(s, p, t);
  return '';
};

export const optionalString: FieldReader<string | undefined> = (s, v, p, t) => {
  if (v == null || v === '') return undefined;
  if (typeof v === 'string') return v.trim() || undefined;
  dropProp(s, p, t);
  return undefined;
};

export const firstString = (
  s: S,
  rec: R,
  p: string,
  t: string,
  ...keys: string[]
) => {
  for (const k of keys) {
    const v = optionalString(s, rec[k], `${p}.${k}`, t);
    if (v !== undefined) return v;
  }
  return undefined;
};

export const readArray: FieldReader<readonly unknown[]> = (s, v, p, t) => {
  if (Array.isArray(v)) return v;
  if (v != null) dropProp(s, p, t);
  return [];
};

export const readBool: FieldReader<boolean | undefined> = (s, v, p, t) => {
  if (v == null) return undefined;
  if (typeof v === 'boolean') return v;
  dropProp(s, p, t);
  return undefined;
};

export const readWidth: WidthReader<number | string | undefined> = (
  s,
  v,
  p,
  t,
  allowStr
) => {
  if (v == null || v === '') return undefined;
  const n = positive(v);
  if (n !== undefined) return n;
  if (allowStr && typeof v === 'string' && v.trim()) return v.trim();
  dropProp(s, p, t);
  return undefined;
};

export const warnUnsafeRel: FieldReader<void> = (s, v, p, t) => {
  const rel = optionalString(s, v, p, t);
  if (rel && !SAFE_REL_RE.test(rel)) dropProp(s, p, t);
};

const isNonEmptyLeafKey = (c: R, k: string) =>
  k !== 'text' && c[k] != null && c[k] !== false;

export const hasRawNonEmptyChildren = (raw: readonly unknown[]): boolean =>
  raw.some((c) => {
    if (
      !isRecord(c) ||
      typeof c.text !== 'string' ||
      Array.isArray(c.children)
    ) {
      return true;
    }
    return (
      c.text.length > 0 || Object.keys(c).some((k) => isNonEmptyLeafKey(c, k))
    );
  });

export const checkEmpty = (
  s: S,
  raw: readonly unknown[],
  p: string,
  t: string,
  rawCheck?: boolean
) => {
  if (rawCheck ? hasRawNonEmptyChildren(raw) : raw.length > 0) {
    dropProp(s, p, t);
  }
};

export const readWidthEntry: WidthReader<number | null> = (
  s,
  v,
  p,
  t,
  zeroAsNull
) => {
  const pos = positive(v);
  if (pos !== undefined) return pos;
  if (v == null || (zeroAsNull && v === 0)) return null;
  dropProp(s, p, t);
  return null;
};

export const readColumnWidths: WidthReader<Array<number | null> | undefined> = (
  s,
  v,
  p,
  t,
  zero
) => {
  if (v == null) return undefined;
  if (!Array.isArray(v)) {
    dropProp(s, p, t);
    return undefined;
  }
  const widths = v.map((e, i) => readWidthEntry(s, e, `${p}[${i}]`, t, zero));
  return widths.some((w) => w !== null) ? widths : undefined;
};

export const sourceText = (node: R, key: 'children' | 'content'): string => {
  if (typeof node.text === 'string') return node.text;
  const kids = node[key];
  if (!Array.isArray(kids)) return '';
  return kids.map((c) => (isRecord(c) ? sourceText(c, key) : '')).join('');
};

export const mapNodes = (
  raw: unknown,
  path: string,
  fn: (n: unknown, p: string, i: number) => readonly Descendant[]
): Descendant[] =>
  Array.isArray(raw) ? raw.flatMap((n, i) => fn(n, `${path}[${i}]`, i)) : [];

export const plainText = (nodes: readonly Descendant[], s?: S): string =>
  nodes
    .map((n) =>
      isTextNode(n) ? n.text : isElementNode(n) ? plainText(n.children, s) : ''
    )
    .filter(Boolean)
    .join(nodes.some((n) => isBlockElement(n, s)) ? '\n' : '');

export const element = (
  type: string,
  p: string,
  t: string,
  props?: Readonly<R>,
  kids?: readonly unknown[],
  km?: Readonly<Record<string, string>>
): Descendant =>
  ({
    [IMPORT_META]: km ? [p, t, km] : [p, t],
    ...props,
    children: kids?.length ? kids : [{ text: '' }],
    type,
  }) as unknown as Descendant;

export const mention = (
  s: S,
  p: string,
  t: string,
  ref?: string,
  label?: string,
  id?: unknown
): Descendant[] => {
  if (ref) {
    const props = id !== undefined ? { id, label, ref } : { label, ref };
    return [element('mention', p, t, props)];
  }
  if (label) {
    diagnose(s, 'fallback-block', p, t);
    return [{ text: label }];
  }
  diagnose(s, 'unsupported-node', p, t);
  return [];
};

export const fallbackBlocks = (
  s: S,
  t: string,
  p: string,
  kids: readonly Descendant[],
  id?: unknown
): Descendant[] => {
  if (plainText(kids, s)) {
    diagnose(s, 'fallback-block', p, t);
    return [element('paragraph', p, t, id ? { id } : undefined, kids)];
  }
  diagnose(s, 'unsupported-node', p, t);
  return [];
};

export const applyList = (
  s: S,
  block: ElementNode,
  lp: ListBlockProps,
  p: string,
  t: string
) => {
  if (!acceptsIndent(s, block.type)) {
    diagnose(
      s,
      'dropped-property',
      p,
      t,
      'lossy',
      lp.listType ? 'listType' : 'indent'
    );
    return block;
  }
  const next: R = { ...block };
  for (const k of ['indent', 'listType', 'listStart', 'checked'] as const) {
    if (lp[k] !== undefined) next[k] = lp[k];
  }
  return next as unknown as ElementNode;
};

export const groupInlineRuns = <T extends Descendant>(
  items: readonly Descendant[],
  isInline: (item: Descendant) => boolean,
  wrapRun: (inlineRun: readonly Descendant[], count: number) => T | undefined,
  onBlock?: (block: Descendant) => void
): Descendant[] => {
  const grouped: Descendant[] = [];
  let run: Descendant[] = [];
  const flush = () => {
    if (run.length === 0) return;
    const wrapped = wrapRun(run, grouped.length);
    if (wrapped !== undefined) grouped.push(wrapped);
    run = [];
  };
  for (const item of items) {
    if (isInline(item)) {
      run.push(item);
    } else {
      flush();
      onBlock?.(item);
      grouped.push(item);
    }
  }
  flush();
  return grouped;
};

export const listBlocks = (
  s: S,
  nodes: readonly Descendant[],
  lp: ListItemProps,
  p: string,
  t: string,
  opts?: EmitListItemOptions
) => {
  const { emptyBlock, paragraphKeyMap: km, paragraphProps: pp } = opts ?? {};
  const makePara = (kids?: readonly unknown[]) =>
    element('paragraph', p, t, pp, kids, km) as ElementNode;
  const blocks = groupInlineRuns(
    nodes,
    (n) => !isBlockElement(n, s),
    makePara
  ) as ElementNode[];
  const toEmit =
    blocks.length > 0 ? blocks : [emptyBlock ? emptyBlock() : makePara()];
  let marked = false;
  const emitted = toEmit.map((b) => {
    if (!marked && !b.listType) {
      marked = true;
      return applyList(s, b, lp, p, t);
    }
    if (!b.listType && b.indent === undefined) {
      return applyList(s, b, { indent: lp.indent }, p, t);
    }
    return b;
  });
  return { blocks: emitted, consumedStart: marked };
};
