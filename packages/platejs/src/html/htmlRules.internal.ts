import {
  type Descendant,
  isElementNode,
  isTextNode,
  sameValue as fastJsonEqual,
} from '../core';
import {
  domChildNodes,
  domFirstChild,
  domNextSibling,
  domParentNode,
  domStyle,
  domTagName,
  isHtmlBlockElement,
  isHtmlElement,
  isHtmlText,
} from './html-dom.internal';
import { words } from './html-scan';
import type { HtmlUnsafeRemoval } from './htmlSafety';
import type { HtmlContentToken, SchemaProperty } from './mapping';
import type {
  HtmlDiagnostic,
  HtmlModelLocation,
  HtmlSourceLocation,
} from './types';

export { fastJsonEqual };

export type HtmlMatcher = Readonly<{
  attributes?: Readonly<Record<string, true | readonly string[]>>;
  className?: string;
  style?: Readonly<Record<string, '*' | readonly string[]>>;
  tag?: readonly string[];
}>;

type HtmlRuleDeclaration = Readonly<{
  continuation?: (context: Record<string, unknown>) => unknown;
  createsElement?: true;
  decode: (context: Record<string, unknown>) => unknown;
  decodeOnly?: true;
  encode?: (context: Record<string, unknown>) => unknown;
  match: readonly HtmlMatcher[];
  prepareDocument?: (context: Record<string, unknown>) => void;
  priority?: number;
  unwrap?: (context: Record<string, unknown>) => unknown;
}>;

export type CompiledHtmlProperty = Readonly<{
  id: string;
  key: string;
  property: SchemaProperty;
}>;

export type CompiledHtmlRule = Readonly<{
  createsElement: boolean;
  declaration: HtmlRuleDeclaration;
  kind: 'element' | 'element-property' | 'mark';
  owner: string;
  properties: readonly CompiledHtmlProperty[];
  propertyIdsByKey: ReadonlyMap<string, string>;
  rulePriority: number;
  targetType: string | null;
}>;

export type MutableHtmlNode = {
  attributeWrites: Map<string, boolean | number | string | null>;
  children: Array<
    HtmlContentToken | MutableHtmlNode | Readonly<{ text: string }>
  >;
  patchTarget: boolean;
  styleWrites: Map<string, number | string | null>;
  tag: string;
};

type CompiledHtmlMatcherIndex = Readonly<{
  attributes: ReadonlyMap<string, readonly CompiledHtmlRule[]>;
  classes: ReadonlyMap<string, readonly CompiledHtmlRule[]>;
  styles: ReadonlyMap<string, readonly CompiledHtmlRule[]>;
  tags: ReadonlyMap<string, readonly CompiledHtmlRule[]>;
}>;

export type CompiledHtmlSerializerIndex = Readonly<{
  elementPropertiesByType: ReadonlyMap<string, readonly CompiledHtmlRule[]>;
  elementsByType: ReadonlyMap<string, readonly CompiledHtmlRule[]>;
  elementWrappersByType: ReadonlyMap<string, readonly CompiledHtmlRule[]>;
  marksByParentType: ReadonlyMap<string, readonly CompiledHtmlRule[]>;
}>;

export type CompiledPlateHtmlArtifact = Readonly<{
  matcherIndex: CompiledHtmlMatcherIndex;
  prepareDocument: readonly CompiledHtmlRule[];
  rules: readonly CompiledHtmlRule[];
  serializerIndex: CompiledHtmlSerializerIndex;
}>;

export type HtmlMappingLoss = Readonly<{
  action: 'dropped' | 'replaced' | 'unwrapped';
  kind: 'attribute' | 'element' | 'style';
  message: string;
  model?: HtmlModelLocation;
  occurrence?: number;
  owner: string;
  removal?: HtmlUnsafeRemoval;
  source?: HtmlSourceLocation;
}>;

export type HtmlUnsafeOutput = HtmlUnsafeRemoval &
  Readonly<{ model: HtmlModelLocation }>;
export type HtmlUnsafeReport = (removal: HtmlUnsafeRemoval) => void;

export const HTML_ATTRIBUTE_RE = /^[a-z_:][a-z0-9_.:-]*$/;
export const HTML_CONTENT_TOKEN: HtmlContentToken = {
  __htmlContentToken: true,
};
export const EMBEDDED_HTML_CONTENT = words('audio canvas iframe img video');
const HTML_MATCHER_FIELDS = words('attributes className style tag');
const HTML_RULE_FIELDS = words(
  'continuation createsElement decode decodeOnly encode match prepareDocument priority unwrap'
);

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export const isContainerElement = (v: unknown): v is Element =>
  typeof v === 'object' && v !== null && 'nodeType' in v && v.nodeType === 1;

export const compareRules = (a: CompiledHtmlRule, b: CompiledHtmlRule) =>
  b.rulePriority - a.rulePriority || a.owner.localeCompare(b.owner);

const NORMALIZED_STYLE_NAMES = new Map<string, string>();
export const normalizeStyleName = (name: string) => {
  if (name.startsWith('--') || !/[A-Z]/.test(name)) return name;
  let out = NORMALIZED_STYLE_NAMES.get(name);
  if (out === undefined) {
    out = name.replaceAll(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
    if (NORMALIZED_STYLE_NAMES.size < 256) {
      NORMALIZED_STYLE_NAMES.set(name, out);
    }
  }
  return out;
};

const normVals = (
  value: unknown,
  label: string,
  norm: (s: string) => string = (s) => s
): readonly string[] => {
  const arr = typeof value === 'string' ? [value] : value;
  if (
    !Array.isArray(arr) ||
    !arr.length ||
    arr.some((x) => typeof x !== 'string' || !x)
  ) {
    throw new Error(`${label} invalid`);
  }
  return [...new Set(arr.map(norm))];
};

const compileRec = <W extends true | '*'>(
  raw: unknown,
  label: string,
  wild: W,
  normKey: (k: string) => string
): Readonly<Record<string, W | readonly string[]>> => {
  if (!isRecord(raw)) throw new Error(`${label} invalid`);
  const entries = Object.entries(raw);
  if (!entries.length) throw new Error(`${label} empty`);
  const map = new Map<string, W | readonly string[]>();
  for (const [rk, val] of entries) {
    const k = normKey(rk);
    const n = val === wild ? wild : normVals(val, `${label} ${k}`);
    const cur = map.get(k);
    if (cur !== undefined && !fastJsonEqual(cur, n)) {
      throw new Error(`${label} conflict "${k}"`);
    }
    map.set(k, n);
  }
  return Object.fromEntries(map);
};

export const compileMatcher = (
  owner: string,
  m: unknown,
  idx: number
): HtmlMatcher => {
  const label = `${owner}[${idx}]`;
  if (!isRecord(m)) throw new Error(`${label} object`);
  const fields = Object.keys(m);
  if (!fields.length || fields.some((f) => !HTML_MATCHER_FIELDS.has(f))) {
    throw new Error(`${label} fields`);
  }
  const out: {
    attributes?: Readonly<Record<string, true | readonly string[]>>;
    className?: string;
    style?: Readonly<Record<string, '*' | readonly string[]>>;
    tag?: readonly string[];
  } = {};
  if (m.tag !== undefined) {
    out.tag = normVals(m.tag, label, (i) => i.toLowerCase());
  }
  if (m.className !== undefined) {
    if (
      typeof m.className !== 'string' ||
      !m.className ||
      /\s/.test(m.className)
    ) {
      throw new Error(`${label} className`);
    }
    out.className = m.className;
  }
  if (m.attributes !== undefined) {
    out.attributes = compileRec(m.attributes, label, true, (k) => {
      const n = k.toLowerCase();
      if (!HTML_ATTRIBUTE_RE.test(n)) throw new Error(`${label} attr`);
      return n;
    });
  }
  if (m.style !== undefined) {
    out.style = compileRec(m.style, label, '*', (k) => {
      if (!k) throw new Error(`${label} style`);
      return normalizeStyleName(k);
    });
  }
  if (!Object.keys(out).length) throw new Error(`${label} empty`);
  return out;
};

const matchVal = (actual: string, exp: unknown) =>
  Array.isArray(exp) && exp.includes(actual);
const styleVal = (el: Element, key: string) => {
  const s = domStyle(el);
  if (!s) return '';
  const v = s.getPropertyValue(key);
  if (v) return v.trim();
  if (key.startsWith('--') || key.includes('-')) return '';
  const fb = Reflect.get(s, key);
  return fb ? String(fb).trim() : '';
};

const matches = (el: Element, m: HtmlMatcher) => {
  if (m.tag && !matchVal(el.tagName.toLowerCase(), m.tag)) return false;
  if (
    m.className &&
    (!el.hasAttribute('class') || !el.classList.contains(m.className))
  ) {
    return false;
  }
  if (m.attributes) {
    if (!el.attributes.length) return false;
    for (const [k, exp] of Object.entries(m.attributes)) {
      if (exp === true) {
        if (!el.hasAttribute(k)) return false;
      } else {
        const a = el.getAttribute(k);
        if (a === null || !matchVal(a, exp)) return false;
      }
    }
  }
  if (m.style) {
    if (!el.hasAttribute('style')) return false;
    for (const [k, exp] of Object.entries(m.style)) {
      const a = styleVal(el, k);
      if (exp === '*' ? !a : !matchVal(a, exp)) return false;
    }
  }
  return true;
};

export function validateMapping(
  owner: string,
  v: unknown
): asserts v is HtmlRuleDeclaration {
  function bad(msg: string): never {
    throw new Error(`Plate HTML mapping "${owner}" ${msg}`);
  }
  if (!isRecord(v)) bad('must return object');
  for (const f of Object.keys(v)) {
    if (!HTML_RULE_FIELDS.has(f)) bad(`unknown field "${f}"`);
  }
  if (!Array.isArray(v.match) || !v.match.length) bad('match');
  if (typeof v.decode !== 'function') bad('decode');
  if (
    v.prepareDocument !== undefined &&
    typeof v.prepareDocument !== 'function'
  ) {
    bad('prepareDocument');
  }
  if (
    v.priority !== undefined &&
    (typeof v.priority !== 'number' || !Number.isFinite(v.priority))
  ) {
    bad('priority');
  }
  if (v.createsElement !== undefined && v.createsElement !== true) {
    bad('createsElement');
  }
  for (const h of ['continuation', 'unwrap'] as const) {
    if (v[h] !== undefined) {
      if (typeof v[h] !== 'function') bad(h);
      if (v.createsElement !== true) {
        bad(`can use ${h} only with createsElement: true.`);
      }
    }
  }
  if (v.decodeOnly !== undefined && v.decodeOnly !== true) bad('decodeOnly');
  if (v.decodeOnly === true) {
    if (v.encode !== undefined) bad('decodeOnly with encode');
  } else if (typeof v.encode !== 'function') bad('encode');
}

const ruleMatches = (r: CompiledHtmlRule, el: Element) =>
  r.declaration.match.some((m) => matches(el, m));
const addBucket = (
  map: Map<string, CompiledHtmlRule[]>,
  key: string,
  r: CompiledHtmlRule
) => {
  let b = map.get(key);
  if (!b) map.set(key, (b = []));
  if (!b.includes(r)) b.push(r);
};
const sortBuckets = (m: Map<string, CompiledHtmlRule[]>) =>
  new Map([...m].map(([k, rs]) => [k, rs.sort(compareRules)]));
const EMPTY_RULES: readonly CompiledHtmlRule[] = [];

export const compileMatcherIndex = (
  rules: readonly CompiledHtmlRule[]
): CompiledHtmlMatcherIndex => {
  const attributes = new Map<string, CompiledHtmlRule[]>();
  const classes = new Map<string, CompiledHtmlRule[]>();
  const styles = new Map<string, CompiledHtmlRule[]>();
  const tags = new Map<string, CompiledHtmlRule[]>();
  for (const r of rules) {
    for (const m of r.declaration.match) {
      for (const t of typeof m.tag === 'string' ? [m.tag] : (m.tag ?? [])) {
        addBucket(tags, t, r);
      }
      if (m.className) addBucket(classes, m.className, r);
      for (const a of Object.keys(m.attributes ?? {})) {
        addBucket(attributes, a, r);
      }
      for (const s of Object.keys(m.style ?? {})) addBucket(styles, s, r);
    }
  }
  return {
    attributes: sortBuckets(attributes),
    classes: sortBuckets(classes),
    styles: sortBuckets(styles),
    tags: sortBuckets(tags),
  };
};

const filterTag = (rs: readonly CompiledHtmlRule[] | undefined, el: Element) =>
  !rs?.length
    ? EMPTY_RULES
    : rs.length === 1
      ? ruleMatches(rs[0], el)
        ? rs
        : EMPTY_RULES
      : rs.filter((r) => ruleMatches(r, el));

export const getMatchedRules = (
  index: CompiledHtmlMatcherIndex,
  el: Element
): readonly CompiledHtmlRule[] => {
  const tagRules = index.tags.get(el.tagName.toLowerCase());
  const attrs = el.attributes;
  if (!attrs.length) return filterTag(tagRules, el);
  let cands: Set<CompiledHtmlRule> | null = null;
  const add = (rs: readonly CompiledHtmlRule[] | undefined) => {
    if (!rs?.length) return;
    cands ??= new Set(tagRules);
    for (const r of rs) cands.add(r);
  };
  let hasClass = false;
  let hasStyle = false;
  for (const a of attrs) {
    const n = a.name.toLowerCase();
    if (n === 'class') hasClass = true;
    else if (n === 'style') hasStyle = true;
    add(index.attributes.get(n));
  }
  if (hasClass && index.classes.size) {
    for (const c of el.classList) add(index.classes.get(c));
  }
  const style = hasStyle && index.styles.size && domStyle(el);
  if (style) {
    for (let i = 0; i < style.length; i += 1) {
      const s = style.item(i);
      if (s) add(index.styles.get(normalizeStyleName(s)));
    }
  }
  if (!cands) return filterTag(tagRules, el);
  const out: CompiledHtmlRule[] = [];
  for (const r of cands as Set<CompiledHtmlRule>) {
    if (ruleMatches(r, el)) out.push(r);
  }
  if (out.length > 1) out.sort(compareRules);
  return out;
};

const overlapVal = (a: unknown, b: unknown): boolean =>
  a === undefined ||
  b === undefined ||
  a === true ||
  b === true ||
  a === '*' ||
  b === '*' ||
  (a as readonly string[]).some((v) => (b as readonly string[]).includes(v));

const matchersOverlap = (l: HtmlMatcher, r: HtmlMatcher) =>
  overlapVal(l.tag, r.tag) &&
  (
    [
      [l.attributes, r.attributes],
      [l.style, r.style],
    ] as const
  ).every(
    ([lm, rm]) =>
      !lm ||
      !rm ||
      Object.entries(lm).every(
        ([k, v]) => rm[k] === undefined || overlapVal(v, rm[k])
      )
  );

export const ruleClaimKeys = (r: CompiledHtmlRule) => {
  const scope = r.kind === 'element' ? `@${r.targetType}` : '';
  const keys = r.properties.map(({ id }) => `property:${id}${scope}`);
  if (r.kind === 'element' || r.createsElement) {
    keys.push(`element:${r.targetType}`);
  }
  return keys;
};

export const assertStaticConflicts = (rules: readonly CompiledHtmlRule[]) => {
  for (let i = 0; i < rules.length; i += 1) {
    const l = rules[i];
    for (let j = i + 1; j < rules.length; j += 1) {
      const r = rules[j];
      if (l.rulePriority !== r.rulePriority) continue;
      const decodeOverlap = l.declaration.match.some((lm) =>
        r.declaration.match.some((rm) => matchersOverlap(lm, rm))
      );
      const bothEncode =
        typeof l.declaration.encode === 'function' &&
        typeof r.declaration.encode === 'function';
      if (
        decodeOverlap &&
        (l.kind === 'element' || l.createsElement) &&
        (r.kind === 'element' || r.createsElement)
      ) {
        throw new Error(
          `Plate HTML formats "${l.owner}" and "${r.owner}" have equal priority and overlapping element candidates.`
        );
      }
      const rc = new Set(ruleClaimKeys(r));
      const ov = ruleClaimKeys(l).find((c) => rc.has(c));
      if (ov && decodeOverlap) {
        throw new Error(`Overlapping "${ov}" match claims.`);
      }
      if (ov && bothEncode) throw new Error(`competing encode claim "${ov}".`);
      if (
        bothEncode &&
        l.owner === r.owner &&
        l.kind === 'mark' &&
        r.kind === 'mark'
      ) {
        throw new Error(
          `Plate HTML mapping "${l.owner}" has unresolved wrapper ordering.`
        );
      }
    }
  }
};

export const compileSerializerIndex = (
  types: readonly string[],
  rules: readonly CompiledHtmlRule[]
): CompiledHtmlSerializerIndex => {
  const elementsByType = new Map<string, readonly CompiledHtmlRule[]>();
  const elementPropertiesByType = new Map<
    string,
    readonly CompiledHtmlRule[]
  >();
  const elementWrappersByType = new Map<string, readonly CompiledHtmlRule[]>();
  const marksByParentType = new Map<string, readonly CompiledHtmlRule[]>();
  const enc = rules.filter((r) => typeof r.declaration.encode === 'function');
  const hits = (r: CompiledHtmlRule, t: string) =>
    r.properties.some(({ property }) => property.matches(t));
  for (const t of types) {
    const els: CompiledHtmlRule[] = [];
    const props: CompiledHtmlRule[] = [];
    const wraps: CompiledHtmlRule[] = [];
    const marks: CompiledHtmlRule[] = [];
    for (const r of enc) {
      if ((r.kind === 'element' || r.createsElement) && r.targetType === t) {
        els.push(r);
      } else if (
        r.kind === 'element-property' &&
        !r.createsElement &&
        hits(r, t)
      ) {
        props.push(r);
      } else if (r.createsElement && r.targetType !== t && hits(r, t)) {
        wraps.push(r);
      } else if (r.kind === 'mark' && hits(r, t)) marks.push(r);
    }
    elementsByType.set(t, els);
    elementPropertiesByType.set(t, props);
    elementWrappersByType.set(t, wraps);
    marksByParentType.set(t, marks);
  }
  return {
    elementPropertiesByType,
    elementsByType,
    elementWrappersByType,
    marksByParentType,
  };
};

const childIndexCache = new WeakMap<Node, number>();
export const htmlTreeLocation = (
  root: Element,
  el: Element
): Extract<HtmlSourceLocation, { readonly kind: 'tree' }> => {
  const path: number[] = [];
  for (let cur: Node | null = el; cur && cur !== root;) {
    const p: ParentNode | null = domParentNode(cur);
    if (!p) break;
    let idx = childIndexCache.get(cur);
    if (idx === undefined || domChildNodes(p)[idx] !== cur) {
      let i = 0;
      for (let at = domFirstChild(p); at; at = domNextSibling(at)) {
        childIndexCache.set(at, i);
        i += 1;
      }
      idx = childIndexCache.get(cur) ?? -1;
    }
    path.unshift(idx);
    cur = p;
  }
  return { kind: 'tree', path, tag: domTagName(el).toLowerCase() };
};

export const htmlMappingDiagnostics = (
  losses: readonly HtmlMappingLoss[],
  phase: 'parse' | 'serialize',
  policy: 'allow' | 'reject'
): readonly HtmlDiagnostic[] => {
  const seen = new Set<string>();
  const out: HtmlDiagnostic[] = [];
  for (const { occurrence, ...loss } of losses) {
    const key = JSON.stringify([
      phase,
      loss.owner,
      loss.source ?? null,
      loss.model ?? null,
      loss.action,
      occurrence ?? null,
    ]);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      ...loss,
      code: 'html-unsupported-content',
      impact: 'lossy',
      phase,
      severity:
        policy === 'reject' && loss.kind === 'element' ? 'error' : 'warning',
    });
  }
  return out;
};

export const isRejectedRemoval = (
  removal: Readonly<{ action: string; impact: string }>,
  policy: 'allow' | 'reject'
) =>
  policy === 'reject' &&
  removal.impact === 'lossy' &&
  removal.action === 'removed';

export const unsafeContentDiagnostic = (
  removal: HtmlUnsafeRemoval,
  location:
    | Readonly<{ model: HtmlModelLocation }>
    | Readonly<{ source: HtmlSourceLocation }>,
  policy: 'allow' | 'reject'
): HtmlDiagnostic => {
  const base = {
    ...('model' in location
      ? { model: location.model }
      : { source: location.source }),
    action: removal.action,
    code: 'html-unsafe-content' as const,
    impact: removal.impact,
    kind: removal.kind,
    message: removal.message,
  };
  return isRejectedRemoval(removal, policy)
    ? { ...base, severity: 'error' }
    : { ...base, severity: 'warning' };
};

type WsRule = 'normal' | 'pre' | 'pre-line';
type WsState = {
  ifc: { atStart: boolean; trailingWs: boolean } | null;
  rule: WsRule;
};

export const htmlTextNodeToString = (node: ChildNode) => {
  if (!isHtmlText(node)) return undefined;
  const p = node.parentElement;
  return p?.dataset.editorPreventDeserialization ||
    (node.textContent === '\uFEFF' && p?.hasAttribute('data-editor-string'))
    ? ''
    : node.textContent || '';
};

export const htmlBrToNewLine = (node: ChildNode) =>
  node.nodeName === 'BR' ? '\n' : undefined;

export const inferWhiteSpaceRule = (el: Element): WsRule | null => {
  const ws = domStyle(el)?.whiteSpace ?? '';
  if (ws === 'pre' || ws === 'pre-wrap' || ws === 'break-spaces') return 'pre';
  if (ws === 'normal' || ws === 'nowrap') return 'normal';
  if (ws === 'pre-line') return 'pre-line';
  return el.tagName === 'PRE' ? 'pre' : ws === 'initial' ? 'normal' : null;
};

const isLastNonEmptyText = (initial: Node): boolean => {
  for (let cur: Node | null = initial; ;) {
    if (cur.nextSibling) cur = cur.nextSibling;
    else {
      cur = cur.parentElement;
      if (cur && isHtmlBlockElement(cur)) return true;
      cur = cur?.nextSibling || null;
    }
    if (!cur || isHtmlBlockElement(cur)) return true;
    if (cur.textContent) return false;
  }
};

const collapseWsNode = (node: Node, s: WsState) => {
  const walk = (p: Node) => {
    for (let c = p.firstChild; c; c = c.nextSibling) collapseWsNode(c, s);
  };
  if (isHtmlElement(node)) {
    if (node.tagName.toLowerCase() === 'math') {
      s.ifc =
        node.getAttribute('display') === 'block'
          ? null
          : { atStart: false, trailingWs: false };
      return;
    }
    const block = isHtmlBlockElement(node);
    const prev = s.rule;
    s.rule = inferWhiteSpaceRule(node) ?? prev;
    if (block) s.ifc = null;
    walk(node);
    if (block) s.ifc = null;
    s.rule = prev;
    return;
  }
  if (!isHtmlText(node)) {
    walk(node);
    return;
  }
  const p = node.parentElement;
  if (node.textContent === '\uFEFF' && p?.hasAttribute('data-editor-string')) {
    if (p.closest('[data-editor-void="true"][data-editor-inline="true"]')) {
      s.ifc = { atStart: false, trailingWs: false };
    }
    return;
  }
  const raw = node.textContent || '';
  if (s.ifc) s.ifc.atStart = false;
  else if (raw.trim()) s.ifc = { atStart: true, trailingWs: false };
  let out = raw;
  if (s.rule === 'normal' && (!s.ifc || s.ifc.atStart || s.ifc.trailingWs)) {
    out = out.replace(/^\s+/, '');
  }
  if (
    s.rule !== 'normal' &&
    !p?.hasAttribute('data-editor-string') &&
    isLastNonEmptyText(node)
  ) {
    out = out.replace(/\n$/, '');
  }
  if (s.rule !== 'pre') {
    out =
      s.rule !== 'pre-line'
        ? out.replaceAll(/\s+/g, ' ')
        : out
            .replaceAll(/[^\S\n\r]+/g, ' ')
            .replaceAll(/^[^\S\n\r]+/gm, '')
            .replaceAll(/[^\S\n\r]+$/gm, '');
    if (s.ifc) s.ifc.trailingWs = out.endsWith(' ');
  }
  if (out !== raw) node.nodeValue = out;
};

export const collapseWhiteSpace = (el: Element) => {
  collapseWsNode(el, { ifc: null, rule: 'normal' });
  return el;
};

export const sameTextMarks = (
  a: Record<string, unknown>,
  b: Record<string, unknown>
): boolean => {
  let count = 0;
  for (const k in a) {
    if (k === 'text' || !Object.hasOwn(a, k)) continue;
    count += 1;
    if (!Object.hasOwn(b, k) || (a[k] !== b[k] && !fastJsonEqual(a[k], b[k]))) {
      return false;
    }
  }
  for (const k in b) {
    if (k !== 'text' && Object.hasOwn(b, k)) {
      count -= 1;
      if (count < 0) return false;
    }
  }
  return count === 0;
};

export const coalesceAdjacentText = <T extends Descendant>(
  list: readonly T[]
): readonly T[] => {
  let res: T[] | null = null;
  for (let i = 0; i < list.length; i += 1) {
    const n = list[i];
    let norm: T = n;
    if (isElementNode(n)) {
      const kids = coalesceAdjacentText(n.children);
      if (kids !== n.children) norm = { ...n, children: kids };
    }
    const prev = res ? res.at(-1) : i > 0 ? list[i - 1] : undefined;
    if (isTextNode(prev) && isTextNode(norm) && sameTextMarks(prev, norm)) {
      res ??= list.slice(0, i);
      res[res.length - 1] = { ...prev, text: prev.text + norm.text };
      continue;
    }
    if (res) res.push(norm);
    else if (norm !== n) {
      res = list.slice(0, i);
      res.push(norm);
    }
  }
  return res ?? list;
};
