import {
  type Descendant,
  type EditorJsonValue,
  type Element,
  ElementApi,
  TextApi,
} from '../index';
import { isSafeObjectKey } from './css-safety';
import type {
  InterchangeAuthoredMode,
  InterchangeConsumable,
  InterchangeDowncastRule,
  InterchangeElementMatcher,
  InterchangeElementNode,
  InterchangeErrorDiagnostic,
  InterchangeLossPolicy,
  InterchangeNode,
  InterchangePipelineOptions,
  InterchangePreservedBag,
  InterchangePriority,
  InterchangeUnknownAttributePolicy,
  InterchangeUpcastRule,
  InterchangeWarningDiagnostic,
  ResolvedInterchangeLimits,
} from './types';

export const AUTHORED_ATTR_KEY = 'data-editor-authored';

const PRIORITY_VALUES: Readonly<Record<string, number>> = Object.freeze({
  high: 400,
  highest: 500,
  low: 200,
  lowest: 100,
  normal: 300,
});

export const resolvePriority = (
  priority: InterchangePriority | undefined
): number => {
  if (priority === undefined) return PRIORITY_VALUES.normal;
  if (typeof priority === 'number') {
    if (!Number.isFinite(priority)) {
      throw new TypeError('Interchange converter priority must be finite.');
    }

    return priority;
  }
  if (Object.hasOwn(PRIORITY_VALUES, priority)) {
    return PRIORITY_VALUES[priority];
  }
  throw new TypeError(`Invalid interchange priority "${String(priority)}".`);
};

export const resolveLossPolicy = (
  policy: InterchangeLossPolicy | undefined,
  fallback: InterchangeLossPolicy
): InterchangeLossPolicy => {
  const effective = policy ?? fallback;

  if (effective !== 'allow' && effective !== 'reject') {
    throw new TypeError(
      `Interchange lossPolicy must be "allow" or "reject", got "${String(effective)}".`
    );
  }

  return effective;
};

export const resolveAuthoredMode = (
  mode: InterchangeAuthoredMode | undefined,
  fallback: InterchangeAuthoredMode
): InterchangeAuthoredMode => {
  const effective = mode ?? fallback;

  if (
    effective !== 'accepted' &&
    effective !== 'preserve' &&
    effective !== 'proposed' &&
    effective !== 'strip'
  ) {
    throw new TypeError(
      `Interchange authored mode must be "accepted", "proposed", "preserve", or "strip", got "${String(effective)}".`
    );
  }

  return effective;
};

export type CompiledUpcastRule = Readonly<{
  converterId: string;
  order: number;
  priority: number;
  rule: InterchangeUpcastRule;
  tags: readonly string[] | null;
}>;

export type CompiledDowncastRule = Readonly<{
  converterId: string;
  order: number;
  priority: number;
  rule: InterchangeDowncastRule;
}>;

export type CompiledPipelineConfig = Readonly<{
  bagPropertyKey: string;
  defaultDowncastAuthored: InterchangeAuthoredMode;
  defaultLossPolicy: InterchangeLossPolicy;
  defaultUpcastAuthored: InterchangeAuthoredMode;
  downcastAttributeRules: readonly CompiledDowncastRule[];
  downcastElementRules: readonly CompiledDowncastRule[];
  downcastMarkRules: readonly CompiledDowncastRule[];
  fallbackBlockType: string;
  getAttributeUpcastRules: (tag: string) => readonly CompiledUpcastRule[];
  getElementUpcastRules: (tag: string) => readonly CompiledUpcastRule[];
  getMarkUpcastRules: (tag: string) => readonly CompiledUpcastRule[];
  limits: ResolvedInterchangeLimits;
  options: InterchangePipelineOptions;
  unknownPolicy: InterchangeUnknownAttributePolicy;
}>;

export const normalizeUpcastMatcher = (
  match: InterchangeElementMatcher | string | readonly string[]
): InterchangeElementMatcher => {
  if (typeof match === 'string') return { tag: match.toLowerCase() };
  if (Array.isArray(match)) {
    return { tag: match.map((t) => t.toLowerCase()) };
  }

  return match as InterchangeElementMatcher;
};

export const extractMatcherTags = (
  matcher: InterchangeElementMatcher
): readonly string[] | null => {
  if (matcher.tag === undefined) return null;
  if (typeof matcher.tag === 'string') return [matcher.tag.toLowerCase()];

  return matcher.tag.map((t) => t.toLowerCase());
};

export const matchesElementNode = (
  node: InterchangeElementNode,
  rawMatch: InterchangeElementMatcher | string | readonly string[]
): boolean => {
  const matcher = normalizeUpcastMatcher(rawMatch);
  const nodeNs = node.namespace ?? 'html';
  const nodeTag = node.tag.toLowerCase();

  if (matcher.namespace !== undefined && matcher.namespace !== nodeNs) {
    return false;
  }
  if (matcher.tag !== undefined) {
    const tags = Array.isArray(matcher.tag) ? matcher.tag : [matcher.tag];

    if (!tags.some((t) => t.toLowerCase() === nodeTag)) return false;
  }
  if (matcher.attributes) {
    for (const attr of matcher.attributes) {
      if (!Object.hasOwn(node.attributes, attr)) return false;
    }
  }
  if (matcher.classes) {
    const classAttr = Object.hasOwn(node.attributes, 'class')
      ? node.attributes.class
      : '';
    const classSet = new Set(
      classAttr
        .split(/\s+/u)
        .map((c) => c.trim())
        .filter(Boolean)
    );

    for (const cls of matcher.classes) {
      if (!classSet.has(cls)) return false;
    }
  }
  if (matcher.styles) {
    for (const prop of matcher.styles) {
      if (!node.styles || !Object.hasOwn(node.styles, prop)) return false;
    }
  }
  if (matcher.when && !matcher.when(node)) return false;

  return true;
};

export const splitClasses = (classAttr: string | undefined): string[] => {
  if (!classAttr) return [];

  return classAttr
    .split(/\s+/u)
    .map((c) => c.trim())
    .filter(Boolean);
};

export type ConsumableTracker = {
  api: InterchangeConsumable;
  commit: () => void;
  getUnconsumed: (
    policy: InterchangeUnknownAttributePolicy
  ) => InterchangePreservedBag | undefined;
  isElementConsumed: () => boolean;
  rollback: () => void;
  snapshot: () => void;
};

export const createConsumableTracker = (
  node: InterchangeElementNode
): ConsumableTracker => {
  const availableAttrs = new Set<string>(
    Object.keys(node.attributes).filter(
      (k) => k !== 'class' && k !== 'style' && isSafeObjectKey(k)
    )
  );
  const availableClasses = new Set<string>(
    splitClasses(
      Object.hasOwn(node.attributes, 'class')
        ? node.attributes.class
        : undefined
    )
  );
  const availableStyles = new Set<string>(
    node.styles ? Object.keys(node.styles).filter(isSafeObjectKey) : []
  );

  let elementConsumed = false;
  const consumedAttrs = new Set<string>();
  const consumedClasses = new Set<string>();
  const consumedStyles = new Set<string>();

  let snapElementConsumed = false;
  let snapAttrs: string[] = [];
  let snapClasses: string[] = [];
  let snapStyles: string[] = [];

  const api: InterchangeConsumable = Object.freeze({
    attribute: (name: string) => {
      if (!availableAttrs.has(name) || consumedAttrs.has(name)) return false;
      consumedAttrs.add(name);

      return true;
    },
    attributes: (...names: readonly string[]) => {
      for (const name of names) {
        if (!availableAttrs.has(name) || consumedAttrs.has(name)) return false;
      }
      for (const name of names) consumedAttrs.add(name);

      return true;
    },
    className: (name: string) => {
      if (!availableClasses.has(name) || consumedClasses.has(name)) {
        return false;
      }
      consumedClasses.add(name);

      return true;
    },
    element: () => {
      if (elementConsumed) return false;
      elementConsumed = true;

      return true;
    },
    hasAttribute: (name: string) =>
      availableAttrs.has(name) && !consumedAttrs.has(name),
    hasClassName: (name: string) =>
      availableClasses.has(name) && !consumedClasses.has(name),
    hasElement: () => !elementConsumed,
    hasStyle: (property: string) =>
      availableStyles.has(property) && !consumedStyles.has(property),
    style: (property: string) => {
      if (!availableStyles.has(property) || consumedStyles.has(property)) {
        return false;
      }
      consumedStyles.add(property);

      return true;
    },
  });

  return {
    api,
    commit: () => {
      snapElementConsumed = elementConsumed;
      snapAttrs = [...consumedAttrs];
      snapClasses = [...consumedClasses];
      snapStyles = [...consumedStyles];
    },
    getUnconsumed: (policy) => {
      const remainingAttrs: Record<string, string> = {};
      let hasAttrs = false;

      for (const attr of [...availableAttrs].sort()) {
        if (consumedAttrs.has(attr) || attr === AUTHORED_ATTR_KEY) continue;
        remainingAttrs[attr] = node.attributes[attr];
        hasAttrs = true;
      }

      const remainingClasses: string[] = [];

      if (policy.preserveClasses !== false) {
        for (const cls of availableClasses) {
          if (!consumedClasses.has(cls)) remainingClasses.push(cls);
        }
      }

      const remainingStyles: Record<string, string> = {};
      let hasStyles = false;

      if (policy.preserveStyles !== false && node.styles) {
        for (const prop of [...availableStyles].sort()) {
          if (consumedStyles.has(prop)) continue;
          remainingStyles[prop] = node.styles[prop];
          hasStyles = true;
        }
      }

      const includeTag = !elementConsumed && policy.preserveUnmappedElements;

      if (
        !hasAttrs &&
        remainingClasses.length === 0 &&
        !hasStyles &&
        !includeTag
      ) {
        return undefined;
      }

      return Object.freeze({
        ...(hasAttrs ? { attributes: Object.freeze(remainingAttrs) } : {}),
        ...(remainingClasses.length > 0
          ? { classes: Object.freeze(remainingClasses) }
          : {}),
        ...(includeTag && node.namespace && node.namespace !== 'html'
          ? { namespace: node.namespace }
          : {}),
        ...(hasStyles ? { styles: Object.freeze(remainingStyles) } : {}),
        ...(includeTag ? { tag: node.tag } : {}),
      });
    },
    isElementConsumed: () => elementConsumed,
    rollback: () => {
      elementConsumed = snapElementConsumed;
      consumedAttrs.clear();
      for (const a of snapAttrs) consumedAttrs.add(a);
      consumedClasses.clear();
      for (const c of snapClasses) consumedClasses.add(c);
      consumedStyles.clear();
      for (const s of snapStyles) consumedStyles.add(s);
    },
    snapshot: () => {
      snapElementConsumed = elementConsumed;
      snapAttrs = [...consumedAttrs];
      snapClasses = [...consumedClasses];
      snapStyles = [...consumedStyles];
    },
  };
};

export const applyMarksToDescendants = (
  nodes: readonly Descendant[],
  marks: Readonly<Record<string, EditorJsonValue>>
): readonly Descendant[] => {
  const markEntries = Object.entries(marks).filter(([k]) => isSafeObjectKey(k));

  if (markEntries.length === 0) return nodes;

  const visit = (list: readonly Descendant[]): readonly Descendant[] =>
    Object.freeze(
      list.map((node): Descendant => {
        if (TextApi.isText(node)) {
          const next: Record<string, unknown> = {};

          for (const [key, value] of markEntries) {
            next[key] = value;
          }
          for (const [key, value] of Object.entries(node)) {
            next[key] = value;
          }

          return Object.freeze(next) as Descendant;
        }

        return Object.freeze({
          ...node,
          children: visit(node.children),
        });
      })
    );

  return visit(nodes);
};

export const patchElementProperties = (
  node: Element,
  properties: Readonly<Record<string, EditorJsonValue>>
): Element => {
  const next: Record<string, unknown> = { ...node };

  for (const [key, value] of Object.entries(properties)) {
    if (
      key === 'children' ||
      key === 'text' ||
      key === 'type' ||
      !isSafeObjectKey(key)
    ) {
      continue;
    }
    if (!Object.hasOwn(next, key)) {
      next[key] = value;
    }
  }

  return Object.freeze(next) as Element;
};

export const maxDocumentElementDepth = (
  nodes: readonly Descendant[],
  edge: 'end' | 'start'
): number => {
  let depth = 0;
  let current = nodes;

  while (current.length > 0) {
    const candidate = edge === 'start' ? current[0] : current.at(-1);

    if (!candidate || !ElementApi.isElement(candidate)) break;
    depth += 1;
    current = candidate.children;
  }

  return depth;
};

export const mergeAdjacentTextNodes = (
  nodes: readonly Descendant[]
): readonly Descendant[] => {
  if (nodes.length <= 1) return nodes;
  const out: Descendant[] = [];

  for (const node of nodes) {
    const prev = out.at(-1);

    if (prev && TextApi.isText(prev) && TextApi.isText(node)) {
      const prevKeys = Object.keys(prev)
        .filter((k) => k !== 'text')
        .sort();
      const currKeys = Object.keys(node)
        .filter((k) => k !== 'text')
        .sort();
      const sameMarks =
        prevKeys.length === currKeys.length &&
        prevKeys.every(
          (k, idx) =>
            k === currKeys[idx] &&
            JSON.stringify((prev as Record<string, unknown>)[k]) ===
              JSON.stringify((node as Record<string, unknown>)[k])
        );

      if (sameMarks) {
        out[out.length - 1] = Object.freeze({
          ...prev,
          text: prev.text + node.text,
        });
        continue;
      }
    }
    out.push(node);
  }

  return Object.freeze(out);
};

export const ensureBlockChildren = (
  children: readonly Descendant[]
): readonly Descendant[] => {
  if (children.length === 0) {
    return Object.freeze([Object.freeze({ text: '' })]);
  }

  return mergeAdjacentTextNodes(children);
};

export const checkLossPolicyRejection = (
  lossPolicy: InterchangeLossPolicy,
  diagnostics: readonly InterchangeWarningDiagnostic[]
): InterchangeErrorDiagnostic | null => {
  if (lossPolicy !== 'reject') return null;

  const firstLossy = diagnostics.find(
    (d) =>
      d.impact === 'lossy' &&
      d.kind !== 'property' &&
      d.code !== 'interchange-unknown-attribute-preserved'
  );

  if (!firstLossy) return null;

  return Object.freeze({
    action: 'rejected',
    code: 'interchange-loss-rejected',
    impact: 'lossy',
    kind: firstLossy.kind,
    message: `Rejected under lossPolicy="reject": ${firstLossy.message}`,
    ...(firstLossy.nodePath ? { nodePath: firstLossy.nodePath } : {}),
    ...(firstLossy.source ? { source: firstLossy.source } : {}),
    severity: 'error',
  });
};

export const coalesceAdjacentMarkWrappers = (
  nodes: readonly InterchangeNode[]
): readonly InterchangeNode[] => {
  if (nodes.length <= 1) return nodes;
  const out: InterchangeNode[] = [];

  for (const node of nodes) {
    const prev = out.at(-1);

    if (
      prev &&
      prev.kind === 'element' &&
      node.kind === 'element' &&
      prev.tag === node.tag &&
      (prev.namespace ?? 'html') === (node.namespace ?? 'html') &&
      JSON.stringify(prev.attributes) === JSON.stringify(node.attributes) &&
      JSON.stringify(prev.styles ?? null) ===
        JSON.stringify(node.styles ?? null)
    ) {
      const lower = prev.tag.toLowerCase();

      if (
        lower === 'strong' ||
        lower === 'b' ||
        lower === 'em' ||
        lower === 'i' ||
        lower === 'u' ||
        lower === 's' ||
        lower === 'del' ||
        lower === 'ins' ||
        lower === 'code' ||
        lower === 'mark' ||
        lower === 'sub' ||
        lower === 'sup' ||
        lower === 'span'
      ) {
        out[out.length - 1] = Object.freeze({
          ...prev,
          children: coalesceAdjacentMarkWrappers([
            ...prev.children,
            ...node.children,
          ]),
        });
        continue;
      }
    }
    out.push(node);
  }

  return Object.freeze(out);
};
