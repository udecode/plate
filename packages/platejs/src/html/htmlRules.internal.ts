import {
  domChildNodes,
  domFirstChild,
  domNextSibling,
  domParentNode,
  domStyle,
  domTagName,
} from './html-dom.internal';
import { words } from './html-scan';
import type { HtmlMatcher } from './htmlMatcher.internal';
import { isRecord, matches, normalizeStyleName } from './htmlMatcher.internal';
import type { HtmlUnsafeRemoval } from './htmlSafety';
import type { HtmlContentToken, SchemaProperty } from './mapping';
import type {
  HtmlDiagnostic,
  HtmlModelLocation,
  HtmlSourceLocation,
} from './types';

export { isRecord };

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

export const HTML_CONTENT_TOKEN: HtmlContentToken = {
  __htmlContentToken: true,
};
const HTML_RULE_FIELDS = words(
  'continuation createsElement decode decodeOnly encode match prepareDocument priority unwrap'
);
export const EMBEDDED_HTML_CONTENT = words('audio canvas iframe img video');

export const isContainerElement = (value: unknown): value is Element =>
  typeof value === 'object' &&
  value !== null &&
  'nodeType' in value &&
  value.nodeType === 1;

export const compareRules = (a: CompiledHtmlRule, b: CompiledHtmlRule) =>
  b.rulePriority - a.rulePriority || a.owner.localeCompare(b.owner);

export function validateMapping(
  owner: string,
  value: unknown
): asserts value is HtmlRuleDeclaration {
  const bad: (msg: string) => never = (msg) => {
    throw new Error(`Plate HTML mapping "${owner}" ${msg}`);
  };
  if (!isRecord(value)) bad('must return object');
  for (const field of Object.keys(value)) {
    if (!HTML_RULE_FIELDS.has(field)) bad(`unknown field "${field}"`);
  }
  if (!Array.isArray(value.match) || !value.match.length) bad('match');
  if (typeof value.decode !== 'function') bad('decode');
  if (
    value.prepareDocument !== undefined &&
    typeof value.prepareDocument !== 'function'
  ) {
    bad('prepareDocument');
  }
  if (
    value.priority !== undefined &&
    (typeof value.priority !== 'number' || !Number.isFinite(value.priority))
  ) {
    bad('priority');
  }
  if (value.createsElement !== undefined && value.createsElement !== true) {
    bad('createsElement');
  }
  for (const hook of ['continuation', 'unwrap'] as const) {
    if (value[hook] !== undefined) {
      if (typeof value[hook] !== 'function') bad(hook);
      if (value.createsElement !== true) {
        bad(`can use ${hook} only with createsElement: true.`);
      }
    }
  }
  if (value.decodeOnly !== undefined && value.decodeOnly !== true) {
    bad('decodeOnly');
  }
  if (value.decodeOnly === true) {
    if (value.encode !== undefined) bad('decodeOnly with encode');
  } else if (typeof value.encode !== 'function') {
    bad('encode');
  }
}

const ruleMatches = (rule: CompiledHtmlRule, el: Element) =>
  rule.declaration.match.some((m) => matches(el, m));

const addBucket = (
  buckets: Map<string, CompiledHtmlRule[]>,
  key: string,
  rule: CompiledHtmlRule
) => {
  let b = buckets.get(key);
  if (!b) buckets.set(key, (b = []));
  if (!b.includes(rule)) b.push(rule);
};

const EMPTY_RULES: readonly CompiledHtmlRule[] = [];

const sortBuckets = (
  buckets: Map<string, CompiledHtmlRule[]>
): ReadonlyMap<string, readonly CompiledHtmlRule[]> =>
  new Map([...buckets].map(([k, rules]) => [k, rules.sort(compareRules)]));

export const compileMatcherIndex = (
  rules: readonly CompiledHtmlRule[]
): CompiledHtmlMatcherIndex => {
  const attributes = new Map<string, CompiledHtmlRule[]>();
  const classes = new Map<string, CompiledHtmlRule[]>();
  const styles = new Map<string, CompiledHtmlRule[]>();
  const tags = new Map<string, CompiledHtmlRule[]>();
  for (const rule of rules) {
    for (const m of rule.declaration.match) {
      for (const t of typeof m.tag === 'string' ? [m.tag] : (m.tag ?? [])) {
        addBucket(tags, t, rule);
      }
      if (m.className) addBucket(classes, m.className, rule);
      for (const a of Object.keys(m.attributes ?? {})) {
        addBucket(attributes, a, rule);
      }
      for (const s of Object.keys(m.style ?? {})) addBucket(styles, s, rule);
    }
  }
  return {
    attributes: sortBuckets(attributes),
    classes: sortBuckets(classes),
    styles: sortBuckets(styles),
    tags: sortBuckets(tags),
  };
};

const filterTagRules = (
  tagRules: readonly CompiledHtmlRule[] | undefined,
  el: Element
) => {
  if (!tagRules?.length) return EMPTY_RULES;
  if (tagRules.length === 1) {
    return ruleMatches(tagRules[0], el) ? tagRules : EMPTY_RULES;
  }
  const matched = tagRules.filter((r) => ruleMatches(r, el));
  return matched.length ? matched : EMPTY_RULES;
};

export const getMatchedRules = (
  index: CompiledHtmlMatcherIndex,
  element: Element
): readonly CompiledHtmlRule[] => {
  const tagRules = index.tags.get(element.tagName.toLowerCase());
  const attrs = element.attributes;
  if (!attrs.length) return filterTagRules(tagRules, element);

  let candidates: Set<CompiledHtmlRule> | null = null;
  const addExtra = (rules: readonly CompiledHtmlRule[] | undefined) => {
    if (!rules?.length) return;
    candidates ??= new Set(tagRules);
    for (const r of rules) candidates.add(r);
  };
  let hasClass = false;
  let hasStyle = false;
  for (const attr of attrs) {
    const name = attr.name.toLowerCase();
    if (name === 'class') hasClass = true;
    else if (name === 'style') hasStyle = true;
    addExtra(index.attributes.get(name));
  }
  if (hasClass && index.classes.size) {
    for (const c of element.classList) addExtra(index.classes.get(c));
  }
  const style = hasStyle && index.styles.size && domStyle(element);
  if (style) {
    for (let i = 0; i < style.length; i += 1) {
      const s = style.item(i);
      if (s) addExtra(index.styles.get(normalizeStyleName(s)));
    }
  }
  const extraCandidates = candidates as Set<CompiledHtmlRule> | null;
  if (!extraCandidates) return filterTagRules(tagRules, element);
  const matched: CompiledHtmlRule[] = [];
  for (const r of extraCandidates) if (ruleMatches(r, element)) matched.push(r);
  if (!matched.length) return EMPTY_RULES;
  if (matched.length > 1) matched.sort(compareRules);
  return matched;
};

const constraintsOverlap = (a: unknown, b: unknown): boolean =>
  a === undefined ||
  b === undefined ||
  a === true ||
  b === true ||
  a === '*' ||
  b === '*' ||
  (a as readonly string[]).some((v) => (b as readonly string[]).includes(v));

const matchersOverlap = (l: HtmlMatcher, r: HtmlMatcher) =>
  constraintsOverlap(l.tag, r.tag) &&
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
        ([k, v]) => rm[k] === undefined || constraintsOverlap(v, rm[k])
      )
  );

export const ruleClaimKeys = (rule: CompiledHtmlRule) => {
  const scope = rule.kind === 'element' ? `@${rule.targetType}` : '';
  const keys = rule.properties.map(({ id }) => `property:${id}${scope}`);
  if (rule.kind === 'element' || rule.createsElement) {
    keys.push(`element:${rule.targetType}`);
  }
  return keys;
};

export const assertStaticConflicts = (rules: readonly CompiledHtmlRule[]) => {
  for (let i = 0; i < rules.length; i += 1) {
    const left = rules[i];
    for (let j = i + 1; j < rules.length; j += 1) {
      const right = rules[j];
      if (left.rulePriority !== right.rulePriority) continue;
      const decodeOverlap = left.declaration.match.some((lm) =>
        right.declaration.match.some((rm) => matchersOverlap(lm, rm))
      );
      const bothEncode =
        typeof left.declaration.encode === 'function' &&
        typeof right.declaration.encode === 'function';
      if (
        decodeOverlap &&
        (left.kind === 'element' || left.createsElement) &&
        (right.kind === 'element' || right.createsElement)
      ) {
        throw new Error(
          `Plate HTML formats "${left.owner}" and "${right.owner}" have equal priority and overlapping element candidates.`
        );
      }
      const rightClaims = new Set(ruleClaimKeys(right));
      const overlap = ruleClaimKeys(left).find((c) => rightClaims.has(c));
      if (overlap && decodeOverlap) {
        throw new Error(`Overlapping "${overlap}" match claims.`);
      }
      if (overlap && bothEncode) {
        throw new Error(`competing encode claim "${overlap}".`);
      }
      if (
        bothEncode &&
        left.owner === right.owner &&
        left.kind === 'mark' &&
        right.kind === 'mark'
      ) {
        throw new Error(
          `Plate HTML mapping "${left.owner}" has unresolved wrapper ordering.`
        );
      }
    }
  }
};

export const compileSerializerIndex = (
  elementTypes: readonly string[],
  rules: readonly CompiledHtmlRule[]
): CompiledHtmlSerializerIndex => {
  const elementsByType = new Map<string, readonly CompiledHtmlRule[]>();
  const elementPropertiesByType = new Map<
    string,
    readonly CompiledHtmlRule[]
  >();
  const elementWrappersByType = new Map<string, readonly CompiledHtmlRule[]>();
  const marksByParentType = new Map<string, readonly CompiledHtmlRule[]>();
  const encodable = rules.filter(
    (r) => typeof r.declaration.encode === 'function'
  );
  const targets = (r: CompiledHtmlRule, type: string) =>
    r.properties.some(({ property }) => property.matches(type));
  for (const type of elementTypes) {
    const els: CompiledHtmlRule[] = [];
    const props: CompiledHtmlRule[] = [];
    const wrappers: CompiledHtmlRule[] = [];
    const marks: CompiledHtmlRule[] = [];
    for (const r of encodable) {
      if ((r.kind === 'element' || r.createsElement) && r.targetType === type) {
        els.push(r);
      } else if (
        r.kind === 'element-property' &&
        !r.createsElement &&
        targets(r, type)
      ) {
        props.push(r);
      } else if (
        r.createsElement &&
        r.targetType !== type &&
        targets(r, type)
      ) {
        wrappers.push(r);
      } else if (r.kind === 'mark' && targets(r, type)) {
        marks.push(r);
      }
    }
    elementsByType.set(type, els);
    elementPropertiesByType.set(type, props);
    elementWrappersByType.set(type, wrappers);
    marksByParentType.set(type, marks);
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
  element: Element
): Extract<HtmlSourceLocation, { readonly kind: 'tree' }> => {
  const path: number[] = [];
  for (let current: Node | null = element; current && current !== root;) {
    const parent: ParentNode | null = domParentNode(current);
    if (!parent) break;
    let idx = childIndexCache.get(current);
    if (idx === undefined || domChildNodes(parent)[idx] !== current) {
      let i = 0;
      for (let at = domFirstChild(parent); at; at = domNextSibling(at)) {
        childIndexCache.set(at, i);
        i += 1;
      }
      idx = childIndexCache.get(current) ?? -1;
    }
    path.unshift(idx);
    current = parent;
  }
  return { kind: 'tree', path, tag: domTagName(element).toLowerCase() };
};

export const htmlMappingDiagnostics = (
  losses: readonly HtmlMappingLoss[],
  phase: 'parse' | 'serialize',
  lossPolicy: 'allow' | 'reject'
): readonly HtmlDiagnostic[] => {
  const seen = new Set<string>();
  const diagnostics: HtmlDiagnostic[] = [];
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
    diagnostics.push({
      ...loss,
      code: 'html-unsupported-content',
      impact: 'lossy',
      phase,
      severity:
        lossPolicy === 'reject' && loss.kind === 'element'
          ? 'error'
          : 'warning',
    });
  }
  return diagnostics;
};

export const isRejectedRemoval = (
  removal: Readonly<{ action: string; impact: string }>,
  lossPolicy: 'allow' | 'reject'
) =>
  lossPolicy === 'reject' &&
  removal.impact === 'lossy' &&
  removal.action === 'removed';

export const unsafeContentDiagnostic = (
  removal: HtmlUnsafeRemoval,
  location:
    | Readonly<{ model: HtmlModelLocation }>
    | Readonly<{ source: HtmlSourceLocation }>,
  lossPolicy: 'allow' | 'reject'
): HtmlDiagnostic => {
  const base = {
    ...location,
    action: removal.action,
    code: 'html-unsafe-content' as const,
    impact: removal.impact,
    kind: removal.kind,
    message: removal.message,
  };
  return isRejectedRemoval(removal, lossPolicy)
    ? { ...base, severity: 'error' }
    : { ...base, severity: 'warning' };
};
