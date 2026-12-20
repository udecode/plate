import {
  domChildNodes,
  domFirstChild,
  domNextSibling,
  domParentNode,
  domStyle,
  domTagName,
} from '../core/html-dom.internal';
import type { HtmlMatcher } from './htmlMatcher.internal';
import { isRecord, matches, normalizeStyleName } from './htmlMatcher.internal';
import type { HtmlUnsafeRemoval } from './htmlSafety';
import type { HtmlContentToken, SchemaProperty } from './mapping';
import type {
  HtmlDiagnostic,
  HtmlSourceLocation,
  HtmlModelLocation,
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

export const HTML_FORMAT = 'text/html';

export const HTML_CONTENT_TOKEN: HtmlContentToken = Object.freeze({
  __htmlContentToken: true,
});

const HTML_RULE_FIELDS = new Set([
  'continuation',
  'createsElement',
  'decode',
  'decodeOnly',
  'encode',
  'match',
  'prepareDocument',
  'priority',
  'unwrap',
]);

export const HTML_NODE_FIELDS = new Set([
  'attributes',
  'children',
  'patchTarget',
  'style',
  'tag',
]);

export const HTML_PATCH_FIELDS = new Set([
  'attributes',
  'children',
  'style',
  'tag',
]);

export const HTML_WRAPPER_FIELDS = new Set(['attributes', 'style', 'tag']);

export const HTML_VOID_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

export const HTML_TAG_RE = /^[a-z][a-z0-9-]*$/;

export const HTML_STYLE_NAME_RE =
  /^(?:--[A-Za-z_][A-Za-z0-9_-]*|-?[a-z][a-z0-9-]*)$/;

// Unmapped embedded content is lost even when its fallback children survive.
// A <picture> is only a container: its <img> reports for itself. Mappings that
// decline one instance report their own loss.
export const EMBEDDED_HTML_CONTENT = new Set([
  'audio',
  'canvas',
  'iframe',
  'img',
  'video',
]);

export const isContainerElement = (value: unknown): value is Element =>
  typeof value === 'object' &&
  value !== null &&
  'nodeType' in value &&
  value.nodeType === 1;

export const normalizeAttributeName = (name: string) => name.toLowerCase();

// Mapping-local priority owns HTML precedence; plugin application order does not.
export const compareRules = (left: CompiledHtmlRule, right: CompiledHtmlRule) =>
  right.rulePriority - left.rulePriority ||
  left.owner.localeCompare(right.owner);

export function validateMapping(
  owner: string,
  value: unknown
): asserts value is HtmlRuleDeclaration {
  if (!isRecord(value)) {
    throw new Error(
      `Plate HTML mapping "${owner}" callback must return an object.`
    );
  }
  Object.keys(value).forEach((field) => {
    if (!HTML_RULE_FIELDS.has(field)) {
      throw new Error(
        `Plate HTML mapping "${owner}" has unknown field "${field}".`
      );
    }
  });
  if (!Array.isArray(value.match) || value.match.length === 0) {
    throw new Error(
      `Plate HTML mapping "${owner}" match must be a non-empty array.`
    );
  }
  if (typeof value.decode !== 'function') {
    throw new Error(`Plate HTML mapping "${owner}" decode must be a function.`);
  }
  if (
    value.prepareDocument !== undefined &&
    typeof value.prepareDocument !== 'function'
  ) {
    throw new Error(
      `Plate HTML mapping "${owner}" prepareDocument must be a function.`
    );
  }
  if (
    value.priority !== undefined &&
    (typeof value.priority !== 'number' || !Number.isFinite(value.priority))
  ) {
    throw new Error(`Plate HTML mapping "${owner}" priority must be finite.`);
  }
  if (value.createsElement !== undefined && value.createsElement !== true) {
    throw new Error(
      `Plate HTML mapping "${owner}" createsElement must be true when present.`
    );
  }
  if (
    value.continuation !== undefined &&
    typeof value.continuation !== 'function'
  ) {
    throw new Error(
      `Plate HTML mapping "${owner}" continuation must be a function.`
    );
  }
  if (value.continuation !== undefined && value.createsElement !== true) {
    throw new Error(
      `Plate HTML mapping "${owner}" can use continuation only with createsElement: true.`
    );
  }
  if (value.unwrap !== undefined && typeof value.unwrap !== 'function') {
    throw new Error(`Plate HTML mapping "${owner}" unwrap must be a function.`);
  }
  if (value.unwrap !== undefined && value.createsElement !== true) {
    throw new Error(
      `Plate HTML mapping "${owner}" can use unwrap only with createsElement: true.`
    );
  }
  if (value.decodeOnly !== undefined && value.decodeOnly !== true) {
    throw new Error(
      `Plate HTML mapping "${owner}" decodeOnly must be true when present.`
    );
  }
  if (value.decodeOnly === true) {
    if (value.encode !== undefined) {
      throw new Error(
        `Plate HTML mapping "${owner}" cannot define encode with decodeOnly.`
      );
    }
  } else if (typeof value.encode !== 'function') {
    throw new Error(
      `Plate HTML mapping "${owner}" must define encode or decodeOnly: true.`
    );
  }
}
const ruleMatches = (rule: CompiledHtmlRule, element: Element) =>
  rule.declaration.match.some((matcher) => matches(element, matcher));

const addRuleBucket = (
  buckets: Map<string, CompiledHtmlRule[]>,
  key: string,
  rule: CompiledHtmlRule
) => {
  const bucket = buckets.get(key) ?? [];

  if (!bucket.includes(rule)) bucket.push(rule);
  buckets.set(key, bucket);
};

const EMPTY_MATCHED_RULES: readonly CompiledHtmlRule[] = Object.freeze([]);

const freezeRuleBuckets = (
  buckets: Map<string, CompiledHtmlRule[]>
): ReadonlyMap<string, readonly CompiledHtmlRule[]> =>
  new Map(
    [...buckets].map(([key, rules]) => [
      key,
      Object.freeze([...new Set(rules)].sort(compareRules)),
    ])
  );

export const compileMatcherIndex = (
  rules: readonly CompiledHtmlRule[]
): CompiledHtmlMatcherIndex => {
  const attributes = new Map<string, CompiledHtmlRule[]>();
  const classes = new Map<string, CompiledHtmlRule[]>();
  const styles = new Map<string, CompiledHtmlRule[]>();
  const tags = new Map<string, CompiledHtmlRule[]>();

  rules.forEach((rule) => {
    rule.declaration.match.forEach((matcher) => {
      const matcherTags =
        typeof matcher.tag === 'string' ? [matcher.tag] : matcher.tag;

      matcherTags?.forEach((tag) => {
        addRuleBucket(tags, tag, rule);
      });
      if (matcher.className) {
        addRuleBucket(classes, matcher.className, rule);
      }
      Object.keys(matcher.attributes ?? {}).forEach((attribute) => {
        addRuleBucket(attributes, attribute, rule);
      });
      Object.keys(matcher.style ?? {}).forEach((style) => {
        addRuleBucket(styles, style, rule);
      });
    });
  });

  return Object.freeze({
    attributes: freezeRuleBuckets(attributes),
    classes: freezeRuleBuckets(classes),
    styles: freezeRuleBuckets(styles),
    tags: freezeRuleBuckets(tags),
  });
};

export const getMatchedRules = (
  index: CompiledHtmlMatcherIndex,
  element: Element
): readonly CompiledHtmlRule[] => {
  const tagRules = index.tags.get(element.tagName.toLowerCase());
  const attrs = element.attributes;

  if (attrs.length === 0) {
    if (!tagRules || tagRules.length === 0) return EMPTY_MATCHED_RULES;
    if (tagRules.length === 1) {
      return ruleMatches(tagRules[0], element) ? tagRules : EMPTY_MATCHED_RULES;
    }

    const matched: CompiledHtmlRule[] = [];

    for (const rule of tagRules) {
      if (ruleMatches(rule, element)) matched.push(rule);
    }

    return matched.length > 0 ? matched : EMPTY_MATCHED_RULES;
  }

  let candidates: Set<CompiledHtmlRule> | null = null;
  const addExtra = (
    current: Set<CompiledHtmlRule> | null,
    rules: readonly CompiledHtmlRule[] | undefined
  ): Set<CompiledHtmlRule> | null => {
    if (!rules || rules.length === 0) return current;
    const next = current ?? new Set<CompiledHtmlRule>(tagRules);
    for (const rule of rules) {
      next.add(rule);
    }
    return next;
  };

  let hasClass = false;
  let hasStyle = false;

  for (const attr of attrs) {
    const name = attr.name.toLowerCase();

    if (name === 'class') hasClass = true;
    else if (name === 'style') hasStyle = true;
    candidates = addExtra(candidates, index.attributes.get(name));
  }
  if (hasClass && index.classes.size > 0) {
    for (const className of element.classList) {
      candidates = addExtra(candidates, index.classes.get(className));
    }
  }
  const style = hasStyle && index.styles.size > 0 && domStyle(element);
  if (style) {
    for (let i = 0; i < style.length; i += 1) {
      const styleName = style.item(i);

      if (styleName) {
        candidates = addExtra(
          candidates,
          index.styles.get(normalizeStyleName(styleName))
        );
      }
    }
  }

  if (!candidates) {
    if (!tagRules || tagRules.length === 0) return EMPTY_MATCHED_RULES;
    if (tagRules.length === 1) {
      return ruleMatches(tagRules[0], element) ? tagRules : EMPTY_MATCHED_RULES;
    }

    const matched: CompiledHtmlRule[] = [];

    for (const rule of tagRules) {
      if (ruleMatches(rule, element)) matched.push(rule);
    }

    return matched.length > 0 ? matched : EMPTY_MATCHED_RULES;
  }

  const matched: CompiledHtmlRule[] = [];

  for (const rule of candidates) {
    if (ruleMatches(rule, element)) matched.push(rule);
  }

  if (matched.length === 0) return EMPTY_MATCHED_RULES;
  if (matched.length > 1) matched.sort(compareRules);

  return matched;
};

const matcherConstraintsOverlap = (left: unknown, right: unknown): boolean => {
  if (left === undefined || right === undefined) return true;
  if (left === true || right === true) return true;
  if (left === '*' || right === '*') return true;

  const rightSet = new Set(right as readonly string[]);

  return (left as readonly string[]).some((value) => rightSet.has(value));
};

const matchersOverlap = (left: HtmlMatcher, right: HtmlMatcher) => {
  if (!matcherConstraintsOverlap(left.tag, right.tag)) return false;

  // Distinct classes can coexist on one element, so they do not prove
  // disjointness.
  for (const [name, leftValue] of Object.entries(left.attributes ?? {})) {
    const rightValue = right.attributes?.[name];

    if (
      rightValue !== undefined &&
      !matcherConstraintsOverlap(leftValue, rightValue)
    ) {
      return false;
    }
  }
  for (const [name, leftValue] of Object.entries(left.style ?? {})) {
    const rightValue = right.style?.[name];

    if (
      rightValue !== undefined &&
      !matcherConstraintsOverlap(leftValue, rightValue)
    ) {
      return false;
    }
  }

  return true;
};

const rulesMayOverlap = (left: CompiledHtmlRule, right: CompiledHtmlRule) =>
  left.declaration.match.some((leftMatcher) =>
    right.declaration.match.some((rightMatcher) =>
      matchersOverlap(leftMatcher, rightMatcher)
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
  for (let index = 0; index < rules.length; index++) {
    const left = rules[index];

    for (let rightIndex = index + 1; rightIndex < rules.length; rightIndex++) {
      const right = rules[rightIndex];
      if (left.rulePriority !== right.rulePriority) {
        continue;
      }
      const decodeClaimsOverlap = rulesMayOverlap(left, right);
      const bothEncode =
        typeof left.declaration.encode === 'function' &&
        typeof right.declaration.encode === 'function';
      const leftElementCandidate =
        left.kind === 'element' || left.createsElement;
      const rightElementCandidate =
        right.kind === 'element' || right.createsElement;

      if (
        decodeClaimsOverlap &&
        leftElementCandidate &&
        rightElementCandidate
      ) {
        throw new Error(
          `Plate HTML formats "${left.owner}" and "${right.owner}" have equal priority and overlapping element candidates.`
        );
      }
      const rightClaims = new Set(ruleClaimKeys(right));
      const overlap = ruleClaimKeys(left).find((claim) =>
        rightClaims.has(claim)
      );

      if (overlap && decodeClaimsOverlap) {
        throw new Error(
          `Plate HTML formats "${left.owner}" and "${right.owner}" have equal priority and overlapping "${overlap}" match claims.`
        );
      }
      if (overlap && bothEncode) {
        throw new Error(
          `Plate HTML formats "${left.owner}" and "${right.owner}" have equal priority and competing encode claim "${overlap}".`
        );
      }
      if (
        bothEncode &&
        left.owner === right.owner &&
        left.kind === 'mark' &&
        right.kind === 'mark'
      ) {
        throw new Error(
          `Plate HTML mapping "${left.owner}" has unresolved wrapper ordering; assign distinct rule priorities.`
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
  const encodableRules = rules.filter(
    (rule) => typeof rule.declaration.encode === 'function'
  );

  const targetsType = (rule: CompiledHtmlRule, type: string) =>
    rule.properties.some(({ property }) => property.matches(type));
  elementTypes.forEach((type) => {
    elementsByType.set(
      type,
      Object.freeze(
        encodableRules.filter(
          (rule) =>
            (rule.kind === 'element' || rule.createsElement) &&
            rule.targetType === type
        )
      )
    );
    elementPropertiesByType.set(
      type,
      Object.freeze(
        encodableRules.filter(
          (rule) =>
            rule.kind === 'element-property' &&
            !rule.createsElement &&
            targetsType(rule, type)
        )
      )
    );
    // A mapping that creates its primary target wraps its other targets.
    elementWrappersByType.set(
      type,
      Object.freeze(
        encodableRules.filter(
          (rule) =>
            rule.createsElement &&
            rule.targetType !== type &&
            targetsType(rule, type)
        )
      )
    );
    marksByParentType.set(
      type,
      Object.freeze(
        encodableRules.filter(
          (rule) => rule.kind === 'mark' && targetsType(rule, type)
        )
      )
    );
  });

  return Object.freeze({
    elementPropertiesByType,
    elementsByType,
    elementWrappersByType,
    marksByParentType,
  });
};

const childIndexCache = new WeakMap<Node, number>();

const childIndex = (parent: ParentNode, child: Node) => {
  const known = childIndexCache.get(child);

  if (known !== undefined && domChildNodes(parent)[known] === child) {
    return known;
  }

  let index = 0;

  for (let at = domFirstChild(parent); at; at = domNextSibling(at)) {
    childIndexCache.set(at, index);
    index += 1;
  }

  return childIndexCache.get(child) ?? -1;
};

export const htmlTreeLocation = (
  root: Element,
  element: Element
): HtmlSourceLocation => {
  const path: number[] = [];
  let current: Node | null = element;

  while (current && current !== root) {
    const parent: ParentNode | null = domParentNode(current);

    if (!parent) break;
    path.unshift(childIndex(parent, current));
    current = parent;
  }

  return Object.freeze({
    kind: 'tree' as const,
    path: Object.freeze(path),
    tag: domTagName(element).toLowerCase(),
  });
};

export const htmlMappingDiagnostics = (
  losses: readonly HtmlMappingLoss[],
  phase: 'parse' | 'serialize',
  lossPolicy: 'allow' | 'reject'
): readonly HtmlDiagnostic[] => {
  const seen = new Set<string>();
  const diagnostics: HtmlDiagnostic[] = [];

  losses.forEach(({ occurrence, ...loss }) => {
    const key = JSON.stringify([
      phase,
      loss.owner,
      'html-unsupported-content',
      loss.source ?? null,
      loss.model ?? null,
      loss.action,
      occurrence ?? null,
    ]);

    if (seen.has(key)) return;
    seen.add(key);
    diagnostics.push(
      Object.freeze({
        ...loss,
        code: 'html-unsupported-content' as const,
        impact: 'lossy' as const,
        phase,
        // A lost property warns under every policy; lost elements follow it.
        severity:
          lossPolicy === 'reject' && loss.kind === 'element'
            ? 'error'
            : 'warning',
      })
    );
  });

  return Object.freeze(diagnostics);
};

// A link keeps its label when it loses a destination (`unwrapped`), so that
// loss warns under every policy; other lossy removals follow `lossPolicy`.
const followsLossPolicy = ({
  action,
  impact,
}: Readonly<{ action: string; impact: string }>) =>
  impact === 'lossy' && action === 'removed';

export const isRejectedRemoval = (
  removal: Readonly<{ action: string; impact: string }>,
  lossPolicy: 'allow' | 'reject'
) => lossPolicy === 'reject' && followsLossPolicy(removal);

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
    ? Object.freeze({ ...base, severity: 'error' as const })
    : Object.freeze({ ...base, severity: 'warning' as const });
};
