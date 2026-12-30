import type { ElementNode, TextNode } from '../core/types';
import {
  type Descendant,
  isSafeObjectKey,
  isSchemaInline,
  schemaHasElementProp,
  toWellFormed,
} from './detached.internal';
import type {
  EmitListItemOptions,
  Fields,
  ImportDiagnostic,
  ImportDiagnosticCode,
  ImportState,
  ListBlockProps,
  ListItemProps,
} from './import-types.internal';

type S = ImportState;
type R = Fields;

export const IMPORT_META = Symbol('importMeta');
export const LIMIT_ERROR = new Error('Limit exceeded');
const SAFE_REL_RE =
  /^(?:noopener|noreferrer|noopener noreferrer|noreferrer noopener|noopener noreferrer nofollow)$/iu;
export const INLINE_ELEMENT_RE =
  /^(?:date|footnoteReference|inlineEquation|link|mention)$/u;
const DEFAULT_INDENT_RE = /^(?:paragraph|image)$/u;
const KEY_SETS = new Map<string, ReadonlySet<string>>();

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

export const copyWellFormed = (value: unknown, safeOnly?: boolean): unknown => {
  if (typeof value === 'string') return toWellFormed(value);
  if (Array.isArray(value)) {
    return value.map((v) => copyWellFormed(v, safeOnly));
  }
  if (!value || typeof value !== 'object') return value;
  const out: R = {};
  for (const [k, v] of Object.entries(value)) {
    if (!safeOnly || isSafeObjectKey(k)) {
      out[toWellFormed(k)] = copyWellFormed(v, safeOnly);
    }
  }
  return out;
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
  let allowed = KEY_SETS.get(keys);
  if (!allowed) {
    allowed = new Set(keys ? keys.split(' ') : []);
    KEY_SETS.set(keys, allowed);
  }
  for (const k in rec) {
    if (
      Object.hasOwn(rec, k) &&
      isSafeObjectKey(k) &&
      rec[k] != null &&
      !allowed.has(k)
    ) {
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
  Boolean(s?.options?.schema && isSchemaInline(s.options.schema, n.type)) ||
  Boolean(s?.inlineNodes.has(n));
export const isBlockElement = (n: unknown, s?: S): n is ElementNode =>
  isElementNode(n) && !isInlineElement(n, s);
export const acceptsIndent = (s: S, type: string): boolean => {
  const schema = s.options?.schema;
  return schema && schema.nodes.size > 0
    ? schemaHasElementProp(schema, type, 'indent')
    : DEFAULT_INDENT_RE.test(type);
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

const badProp = (s: S, p: string, t: string) => {
  dropProp(s, p, t);
  return undefined;
};
const readPosInt = (s: S, v: unknown, p: string, t: string, skip: 0 | 1) =>
  v == null || v === skip ? undefined : (positive(v, true) ?? badProp(s, p, t));
export const readIndent = (s: S, v: unknown, p: string, t: string) =>
  readPosInt(s, v, p, t, 0);
export const readString = (s: S, v: unknown, p: string, t: string): string => {
  if (typeof v === 'string') return v;
  if (v != null) dropProp(s, p, t);
  return '';
};
export const optionalString = (s: S, v: unknown, p: string, t: string) =>
  v == null || v === ''
    ? undefined
    : typeof v === 'string'
      ? v.trim() || undefined
      : badProp(s, p, t);
export const readArray = (
  s: S,
  v: unknown,
  p: string,
  t: string
): readonly unknown[] => {
  if (Array.isArray(v)) return v;
  if (v != null) dropProp(s, p, t);
  return [];
};
export const readBool = (s: S, v: unknown, p: string, t: string) =>
  v == null ? undefined : typeof v === 'boolean' ? v : badProp(s, p, t);
export const warnUnsafeRel = (s: S, v: unknown, p: string, t: string) => {
  const rel = optionalString(s, v, p, t);
  if (rel && !SAFE_REL_RE.test(rel)) dropProp(s, p, t);
};

export const readWidthEntry = (
  s: S,
  v: unknown,
  p: string,
  t: string,
  zeroAsNull?: boolean
): number | null => {
  const n = positive(v);
  if (n !== undefined) return n;
  if (v != null && !(zeroAsNull && v === 0)) dropProp(s, p, t);
  return null;
};

export const readColumnWidths = (
  s: S,
  v: unknown,
  p: string,
  t: string,
  zero?: boolean
): Array<number | null> | undefined => {
  if (v == null) return undefined;
  if (!Array.isArray(v)) {
    dropProp(s, p, t);
    return undefined;
  }
  const w = v.map((e, i) => readWidthEntry(s, e, `${p}[${i}]`, t, zero));
  return w.some((x) => x !== null) ? w : undefined;
};

export const firstString = (
  s: S,
  rec: R,
  p: string,
  t: string,
  ...ks: string[]
) => {
  for (const k of ks) {
    const v = optionalString(s, rec[k], `${p}.${k}`, t);
    if (v !== undefined) return v;
  }
  return undefined;
};

export class Props {
  readonly p: string;
  readonly rec: R;
  readonly st: S;
  readonly t: string;
  constructor(st: S, rec: R, p: string, t: string) {
    this.st = st;
    this.rec = rec;
    this.p = p;
    this.t = t;
  }
  a(k: string) {
    return readArray(this.st, this.rec[k], `${this.p}.${k}`, this.t);
  }
  b(k: string) {
    return readBool(this.st, this.rec[k], `${this.p}.${k}`, this.t);
  }
  d(k: string) {
    dropProp(this.st, `${this.p}.${k}`, this.t);
  }
  k(keys: string) {
    checkKeys(this.st, this.rec, this.p, this.t, keys);
  }
  n(k: string) {
    return readPosInt(this.st, this.rec[k], `${this.p}.${k}`, this.t, 1);
  }
  o(k: string) {
    return optionalString(this.st, this.rec[k], `${this.p}.${k}`, this.t);
  }
  s(k: string) {
    return readString(this.st, this.rec[k], `${this.p}.${k}`, this.t);
  }
  w(k: string, allowStr?: boolean): number | string | undefined {
    const v = this.rec[k];
    if (v == null || v === '') return undefined;
    const n = positive(v);
    if (n !== undefined) return n;
    if (allowStr && typeof v === 'string' && v.trim()) return v.trim();
    this.d(k);
    return undefined;
  }
}

export const propsOf = (s: S, rec: R, p: string, t: string) =>
  new Props(s, rec, p, t);

export const hasRawNonEmptyChildren = (raw: readonly unknown[]): boolean =>
  raw.some((c) => {
    if (
      !isRecord(c) ||
      typeof c.text !== 'string' ||
      Array.isArray(c.children)
    ) {
      return true;
    }
    if (c.text) return true;
    for (const k in c) {
      if (
        Object.hasOwn(c, k) &&
        k !== 'text' &&
        c[k] != null &&
        c[k] !== false
      ) {
        return true;
      }
    }
    return false;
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

export const sourceText = (node: R, key: 'children' | 'content'): string =>
  typeof node.text === 'string'
    ? node.text
    : Array.isArray(node[key])
      ? (node[key] as unknown[])
          .map((c) => (isRecord(c) ? sourceText(c, key) : ''))
          .join('')
      : '';

export const mapNodes = (
  raw: unknown,
  path: string,
  fn: (n: unknown, p: string, i: number) => readonly Descendant[]
): Descendant[] => {
  if (!Array.isArray(raw)) return [];
  const out: Descendant[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    for (const node of fn(raw[i], `${path}[${i}]`, i)) out.push(node);
  }
  return out;
};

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
    return [
      element(
        'mention',
        p,
        t,
        id !== undefined ? { id, label, ref } : { label, ref }
      ),
    ];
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
    if (!run.length) return;
    const w = wrapRun(run, grouped.length);
    if (w !== undefined) grouped.push(w);
    run = [];
  };
  for (const item of items) {
    if (isInline(item)) run.push(item);
    else {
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
  const makePara = (kids?: readonly unknown[]) =>
    element(
      'paragraph',
      p,
      t,
      opts?.paragraphProps,
      kids,
      opts?.paragraphKeyMap
    ) as ElementNode;
  const blocks = groupInlineRuns(
    nodes,
    (n) => !isBlockElement(n, s),
    makePara
  ) as ElementNode[];
  const toEmit = blocks.length
    ? blocks
    : [opts?.emptyBlock ? opts.emptyBlock() : makePara()];
  let marked = false;
  return {
    blocks: toEmit.map((b) => {
      if (!marked && !b.listType) {
        marked = true;
        return applyList(s, b, lp, p, t);
      }
      return !b.listType && b.indent === undefined
        ? applyList(s, b, { indent: lp.indent }, p, t)
        : b;
    }),
    consumedStart: marked,
  };
};
