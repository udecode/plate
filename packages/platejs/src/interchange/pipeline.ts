import type { ElementNode as Element } from '../core';
import { isSafeObjectKey } from './css-safety';
import { parseInterchangeHtml, serializeInterchangeHtml } from './html-codec';
import { runInterchangeDowncast } from './pipeline-downcast';
import {
  type CompiledDowncastAttributeRule,
  type CompiledDowncastElementRule,
  type CompiledDowncastMarkRule,
  type CompiledPipelineConfig,
  type CompiledUpcastRule,
  checkLossPolicyRejection,
  resolveAuthoredMode,
  resolveLossPolicy,
  resolvePriority,
} from './pipeline-shared';
import { runInterchangeUpcast } from './pipeline-upcast';
import { rejectInterchangeResult, resolveInterchangeLimits } from './sanitize';
import type {
  InterchangeDowncastHtmlResult,
  InterchangeDowncastInput,
  InterchangeElementMatcher,
  InterchangePipeline,
  InterchangePipelineOptions,
  InterchangeUnknownAttributePolicy,
  InterchangeUpcastOptions,
  InterchangeUpcastResult,
  ParseInterchangeHtmlOptions,
  SerializeInterchangeHtmlOptions,
} from './types';

const normalizeUpcastMatcher = (
  match: InterchangeElementMatcher | string | readonly string[]
): InterchangeElementMatcher => {
  if (typeof match === 'string') return { tag: match.toLowerCase() };
  if (Array.isArray(match)) {
    return { tag: match.map((t) => t.toLowerCase()) };
  }

  return match as InterchangeElementMatcher;
};

const extractMatcherTags = (
  matcher: InterchangeElementMatcher
): readonly string[] | null => {
  if (matcher.tag === undefined) return null;

  return typeof matcher.tag === 'string'
    ? [matcher.tag.toLowerCase()]
    : matcher.tag.map((t) => t.toLowerCase());
};

const compareByPriority = (
  a: Readonly<{ order: number; priority: number }>,
  b: Readonly<{ order: number; priority: number }>
) => b.priority - a.priority || a.order - b.order;

const indexRulesByKey = <
  T extends Readonly<{ order: number; priority: number }>,
>(
  rules: readonly T[],
  getKeys: (rule: T) => readonly string[] | null
) => {
  const byKey = new Map<string, T[]>();
  const wildcards: T[] = [];

  for (const rule of rules) {
    const keys = getKeys(rule);

    if (!keys) {
      wildcards.push(rule);
      continue;
    }
    for (const key of new Set(keys)) {
      let list = byKey.get(key);

      if (!list) {
        list = [];
        byKey.set(key, list);
      }
      list.push(rule);
    }
  }

  return (key: string): readonly T[] => {
    const specific = byKey.get(key);

    if (!specific) return wildcards;
    if (wildcards.length === 0) return specific;

    return [...specific, ...wildcards].sort(compareByPriority);
  };
};

/**
 * Compile a prioritized, deterministic bidirectional Upcast/Downcast
 * interchange pipeline over `InterchangeTree`, `ContentSlice`,
 * `TextQuoteAnchor`, and authored review marks.
 */
export const createInterchangePipeline = (
  options: InterchangePipelineOptions
): InterchangePipeline => {
  if (
    typeof options !== 'object' ||
    options === null ||
    Array.isArray(options)
  ) {
    throw new TypeError('createInterchangePipeline options must be an object.');
  }
  if (!Array.isArray(options.converters)) {
    throw new TypeError(
      'createInterchangePipeline requires a converters array.'
    );
  }

  const defaultLossPolicy = resolveLossPolicy(options.lossPolicy, 'allow');
  const defaultDowncastAuthored = resolveAuthoredMode(
    options.authored,
    'accepted'
  );
  const defaultUpcastAuthored = resolveAuthoredMode(options.authored, 'strip');
  const limits = resolveInterchangeLimits(
    options.limits ??
      (options.sanitize !== false ? options.sanitize?.limits : undefined)
  );
  const fallbackBlockType = options.fallbackBlockType ?? 'paragraph';
  const unknownPolicy: InterchangeUnknownAttributePolicy =
    options.unknownAttributes ?? {
      mode: 'sidecar',
      preserveClasses: true,
      preserveStyles: true,
      preserveUnmappedElements: false,
    };
  const bagPropertyKey = unknownPolicy.propertyKey ?? 'interchangeMeta';

  if (unknownPolicy.mode === 'bag' && !isSafeObjectKey(bagPropertyKey)) {
    throw new TypeError(
      `Invalid unknownAttributes.propertyKey "${bagPropertyKey}".`
    );
  }

  const upcastElementRules: CompiledUpcastRule[] = [];
  const upcastAttributeRules: CompiledUpcastRule[] = [];
  const upcastMarkRules: CompiledUpcastRule[] = [];
  const downcastElementRules: CompiledDowncastElementRule[] = [];
  const downcastAttributeRules: CompiledDowncastAttributeRule[] = [];
  const downcastMarkRules: CompiledDowncastMarkRule[] = [];

  let orderCounter = 0;

  for (const converter of options.converters) {
    const priority = resolvePriority(converter.priority);

    if (converter.upcast) {
      const rules = Array.isArray(converter.upcast)
        ? converter.upcast
        : [converter.upcast];

      for (const rule of rules) {
        const order = orderCounter;

        orderCounter += 1;
        const matcher = normalizeUpcastMatcher(rule.match);
        const compiled: CompiledUpcastRule = {
          converterId: converter.id,
          matcher,
          order,
          priority,
          rule,
          tags: extractMatcherTags(matcher),
        };

        if (rule.role === 'element') upcastElementRules.push(compiled);
        else if (rule.role === 'attribute') upcastAttributeRules.push(compiled);
        else upcastMarkRules.push(compiled);
      }
    }

    if (converter.downcast) {
      const rules = Array.isArray(converter.downcast)
        ? converter.downcast
        : [converter.downcast];

      for (const rule of rules) {
        const order = orderCounter;

        orderCounter += 1;

        if (rule.role === 'element') {
          const { match } = rule;
          const matchObj =
            typeof match === 'object' && !Array.isArray(match)
              ? (match as Readonly<{
                  type: string | readonly string[];
                  when?: (node: Element) => boolean;
                }>)
              : undefined;
          const types =
            typeof match === 'string'
              ? [match]
              : Array.isArray(match)
                ? match
                : matchObj === undefined
                  ? []
                  : Array.isArray(matchObj.type)
                    ? matchObj.type
                    : [matchObj.type];

          downcastElementRules.push({
            converterId: converter.id,
            matchObj,
            order,
            priority,
            rule,
            types,
          });
        } else if (rule.role === 'attribute') {
          downcastAttributeRules.push({
            allowedTypes:
              rule.match.type === undefined
                ? null
                : new Set(
                    Array.isArray(rule.match.type)
                      ? rule.match.type
                      : [rule.match.type]
                  ),
            converterId: converter.id,
            order,
            priority,
            rule,
          });
        } else {
          downcastMarkRules.push({
            converterId: converter.id,
            order,
            priority,
            rule,
          });
        }
      }
    }
  }

  upcastElementRules.sort(compareByPriority);
  upcastAttributeRules.sort(compareByPriority);
  upcastMarkRules.sort(compareByPriority);
  downcastElementRules.sort(compareByPriority);
  downcastAttributeRules.sort(compareByPriority);
  downcastMarkRules.sort(compareByPriority);

  const config: CompiledPipelineConfig = Object.freeze({
    bagPropertyKey,
    defaultDowncastAuthored,
    defaultLossPolicy,
    defaultUpcastAuthored,
    downcastAttributeRules,
    downcastMarkRules,
    fallbackBlockType,
    getAttributeUpcastRules: indexRulesByKey(
      upcastAttributeRules,
      (r) => r.tags
    ),
    getDowncastElementRules: indexRulesByKey(
      downcastElementRules,
      (r) => r.types
    ),
    getElementUpcastRules: indexRulesByKey(upcastElementRules, (r) => r.tags),
    getMarkUpcastRules: indexRulesByKey(upcastMarkRules, (r) => r.tags),
    limits,
    options,
    unknownPolicy,
  });

  const upcast = (
    rawTree: Parameters<InterchangePipeline['upcast']>[0],
    upcastOptions?: InterchangeUpcastOptions
  ) => runInterchangeUpcast(config, rawTree, upcastOptions);

  const downcast = (input: InterchangeDowncastInput) =>
    runInterchangeDowncast(config, input);

  const upcastHtml = (
    html: string,
    htmlOptions?: InterchangeUpcastOptions & ParseInterchangeHtmlOptions
  ): InterchangeUpcastResult => {
    const effectiveSanitize =
      htmlOptions?.sanitize !== undefined
        ? htmlOptions.sanitize
        : options.sanitize;
    const parsed = parseInterchangeHtml(html, {
      limits: htmlOptions?.limits ?? limits,
      preserveComments: htmlOptions?.preserveComments,
      sanitize: effectiveSanitize,
    });

    if (!parsed.ok) return parsed;

    // Skip duplicate sanitization when `parseInterchangeHtml` already sanitized
    // with the exact policy/limits expected by `runInterchangeUpcast`.
    const alreadySanitized =
      effectiveSanitize !== false &&
      htmlOptions?.sanitize === undefined &&
      htmlOptions?.limits === undefined;

    return runInterchangeUpcast(config, parsed.tree, htmlOptions, {
      initialDiagnostics: parsed.diagnostics,
      skipSanitize: alreadySanitized,
    });
  };

  const downcastHtml = (
    input: InterchangeDowncastInput,
    serializeOptions?: SerializeInterchangeHtmlOptions
  ): InterchangeDowncastHtmlResult => {
    const result = downcast(input);

    if (!result.ok) return result;

    // `downcast` already sanitized `result.tree` under `options.sanitize` + `limits`.
    const reuseSanitized =
      options.sanitize !== false &&
      serializeOptions?.sanitize === undefined &&
      serializeOptions?.limits === undefined;
    const serialized = serializeInterchangeHtml(result.tree, {
      includeOpenDepthAttributes: serializeOptions?.includeOpenDepthAttributes,
      limits: serializeOptions?.limits ?? limits,
      sanitize: reuseSanitized
        ? false
        : serializeOptions?.sanitize !== undefined
          ? serializeOptions.sanitize
          : options.sanitize,
    });

    if (!serialized.ok) return serialized;

    const combinedDiagnostics = Object.freeze([
      ...result.diagnostics,
      ...serialized.diagnostics,
    ]);
    const lossPolicy = resolveLossPolicy(input.lossPolicy, defaultLossPolicy);
    const rejected = checkLossPolicyRejection(lossPolicy, combinedDiagnostics);

    if (rejected) return rejectInterchangeResult(rejected, combinedDiagnostics);

    return Object.freeze({
      diagnostics: combinedDiagnostics,
      html: serialized.html,
      ...(result.maxSensitivity
        ? { maxSensitivity: result.maxSensitivity }
        : {}),
      ok: true,
      tree: result.tree,
    });
  };

  return Object.freeze({
    downcast,
    downcastHtml,
    upcast,
    upcastHtml,
  });
};
