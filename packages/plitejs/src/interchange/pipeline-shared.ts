import { textPropertiesEqual } from '../core/value-codec';
import { type Descendant, type Element, TextApi } from '../index';
import type {
  InterchangeAuthoredMode,
  InterchangeDowncastRule,
  InterchangeElementMatcher,
  InterchangeErrorDiagnostic,
  InterchangeLossPolicy,
  InterchangePipelineOptions,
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
  matcher: InterchangeElementMatcher;
  order: number;
  priority: number;
  rule: InterchangeUpcastRule;
  tags: readonly string[] | null;
}>;

export type CompiledDowncastElementRule = Readonly<{
  converterId: string;
  matchObj?: Readonly<{
    type: string | readonly string[];
    when?: (node: Element) => boolean;
  }>;
  order: number;
  priority: number;
  rule: Extract<InterchangeDowncastRule, { role: 'element' }>;
  types: readonly string[];
}>;

export type CompiledDowncastAttributeRule = Readonly<{
  allowedTypes: ReadonlySet<string> | null;
  converterId: string;
  order: number;
  priority: number;
  rule: Extract<InterchangeDowncastRule, { role: 'attribute' }>;
}>;

export type CompiledDowncastMarkRule = Readonly<{
  converterId: string;
  order: number;
  priority: number;
  rule: Extract<InterchangeDowncastRule, { role: 'mark' }>;
}>;

export type CompiledPipelineConfig = Readonly<{
  bagPropertyKey: string;
  defaultDowncastAuthored: InterchangeAuthoredMode;
  defaultLossPolicy: InterchangeLossPolicy;
  defaultUpcastAuthored: InterchangeAuthoredMode;
  downcastAttributeRules: readonly CompiledDowncastAttributeRule[];
  downcastMarkRules: readonly CompiledDowncastMarkRule[];
  fallbackBlockType: string;
  getAttributeUpcastRules: (tag: string) => readonly CompiledUpcastRule[];
  getDowncastElementRules: (
    type: string
  ) => readonly CompiledDowncastElementRule[];
  getElementUpcastRules: (tag: string) => readonly CompiledUpcastRule[];
  getMarkUpcastRules: (tag: string) => readonly CompiledUpcastRule[];
  limits: ResolvedInterchangeLimits;
  options: InterchangePipelineOptions;
  unknownPolicy: InterchangeUnknownAttributePolicy;
}>;

export const splitClasses = (classAttr: string | undefined): string[] =>
  classAttr
    ? classAttr
        .split(/\s+/u)
        .map((c) => c.trim())
        .filter(Boolean)
    : [];

export const mapRoots = <TIn, TOut>(
  roots: Readonly<Record<string, readonly TIn[]>> | undefined,
  fn: (nodes: readonly TIn[], key: string) => readonly TOut[]
): Readonly<Record<string, readonly TOut[]>> | undefined => {
  if (!roots) return undefined;
  const out: Record<string, readonly TOut[]> = {};

  for (const [key, nodes] of Object.entries(roots)) {
    out[key] = fn(nodes, key);
  }

  return Object.freeze(out);
};

export const mergeAdjacentTextNodes = (
  nodes: readonly Descendant[]
): readonly Descendant[] => {
  if (nodes.length <= 1) return nodes;
  const out: Descendant[] = [];

  for (const node of nodes) {
    const prev = out.at(-1);

    if (
      prev &&
      TextApi.isText(prev) &&
      TextApi.isText(node) &&
      textPropertiesEqual(prev, node)
    ) {
      out[out.length - 1] = { ...prev, text: prev.text + node.text };
      continue;
    }
    out.push(node);
  }

  return out;
};

export const ensureBlockChildren = (
  children: readonly Descendant[]
): readonly Descendant[] =>
  children.length === 0 ? [{ text: '' }] : mergeAdjacentTextNodes(children);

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
