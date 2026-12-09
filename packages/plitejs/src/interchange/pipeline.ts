import { isSafeObjectKey } from './css-safety';
import { parseInterchangeHtml, serializeInterchangeHtml } from './html-codec';
import { runInterchangeDowncast } from './pipeline-downcast';
import {
  type CompiledDowncastRule,
  type CompiledPipelineConfig,
  type CompiledUpcastRule,
  checkLossPolicyRejection,
  extractMatcherTags,
  normalizeUpcastMatcher,
  resolveAuthoredMode,
  resolveLossPolicy,
  resolvePriority,
} from './pipeline-shared';
import { runInterchangeUpcast } from './pipeline-upcast';
import { resolveInterchangeLimits } from './sanitize';
import type {
  InterchangeDiagnostic,
  InterchangeDowncastHtmlResult,
  InterchangeDowncastInput,
  InterchangeErrorDiagnostic,
  InterchangePipeline,
  InterchangePipelineOptions,
  InterchangeUnknownAttributePolicy,
  InterchangeUpcastOptions,
  InterchangeUpcastResult,
  ParseInterchangeHtmlOptions,
  SerializeInterchangeHtmlOptions,
} from './types';

/**
 * Compile a prioritized, deterministic bidirectional Upcast/Downcast
 * interchange pipeline over `InterchangeTree`, `ContentSlice`, `SchemaLens`,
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
  const downcastElementRules: CompiledDowncastRule[] = [];
  const downcastAttributeRules: CompiledDowncastRule[] = [];
  const downcastMarkRules: CompiledDowncastRule[] = [];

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
        const compiled: CompiledUpcastRule = {
          converterId: converter.id,
          order,
          priority,
          rule,
          tags: extractMatcherTags(normalizeUpcastMatcher(rule.match)),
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
        const compiled: CompiledDowncastRule = {
          converterId: converter.id,
          order,
          priority,
          rule,
        };

        if (rule.role === 'element') downcastElementRules.push(compiled);
        else if (rule.role === 'attribute') {
          downcastAttributeRules.push(compiled);
        } else downcastMarkRules.push(compiled);
      }
    }
  }

  const sortRules = <T extends Readonly<{ order: number; priority: number }>>(
    list: T[]
  ) => list.sort((a, b) => b.priority - a.priority || a.order - b.order);

  sortRules(upcastElementRules);
  sortRules(upcastAttributeRules);
  sortRules(upcastMarkRules);
  sortRules(downcastElementRules);
  sortRules(downcastAttributeRules);
  sortRules(downcastMarkRules);

  const indexByTag = (rules: readonly CompiledUpcastRule[]) => {
    const byTag = new Map<string, CompiledUpcastRule[]>();
    const wildcards: CompiledUpcastRule[] = [];

    for (const rule of rules) {
      if (!rule.tags) {
        wildcards.push(rule);
      } else {
        for (const tag of rule.tags) {
          let list = byTag.get(tag);

          if (!list) {
            list = [];
            byTag.set(tag, list);
          }
          list.push(rule);
        }
      }
    }

    return (tag: string): readonly CompiledUpcastRule[] => {
      const specific = byTag.get(tag);

      if (!specific) return wildcards;
      if (wildcards.length === 0) return specific;

      return [...specific, ...wildcards].sort(
        (a, b) => b.priority - a.priority || a.order - b.order
      );
    };
  };

  const config: CompiledPipelineConfig = Object.freeze({
    bagPropertyKey,
    defaultDowncastAuthored,
    defaultLossPolicy,
    defaultUpcastAuthored,
    downcastAttributeRules,
    downcastElementRules,
    downcastMarkRules,
    fallbackBlockType,
    getAttributeUpcastRules: indexByTag(upcastAttributeRules),
    getElementUpcastRules: indexByTag(upcastElementRules),
    getMarkUpcastRules: indexByTag(upcastMarkRules),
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
    const parsed = parseInterchangeHtml(html, {
      limits: htmlOptions?.limits ?? limits,
      preserveComments: htmlOptions?.preserveComments,
      sanitize:
        htmlOptions?.sanitize !== undefined
          ? htmlOptions.sanitize
          : options.sanitize,
    });

    if (!parsed.ok) return parsed;
    const upcasted = upcast(parsed.tree, htmlOptions);

    if (!upcasted.ok) return upcasted;

    const combinedDiagnostics = Object.freeze([
      ...parsed.diagnostics,
      ...upcasted.diagnostics,
    ]);
    const lossPolicy = resolveLossPolicy(
      htmlOptions?.lossPolicy,
      defaultLossPolicy
    );
    const rejected = checkLossPolicyRejection(lossPolicy, combinedDiagnostics);

    if (rejected) {
      return Object.freeze({
        diagnostics: Object.freeze<
          readonly [InterchangeErrorDiagnostic, ...InterchangeDiagnostic[]]
        >([rejected, ...combinedDiagnostics]),
        ok: false,
      });
    }

    return Object.freeze({
      ...upcasted,
      diagnostics: combinedDiagnostics,
    });
  };

  const downcastHtml = (
    input: InterchangeDowncastInput,
    serializeOptions?: SerializeInterchangeHtmlOptions
  ): InterchangeDowncastHtmlResult => {
    const result = downcast(input);

    if (!result.ok) return result;
    const serialized = serializeInterchangeHtml(result.tree, {
      includeOpenDepthAttributes: serializeOptions?.includeOpenDepthAttributes,
      limits: serializeOptions?.limits ?? limits,
      sanitize:
        serializeOptions?.sanitize !== undefined
          ? serializeOptions.sanitize
          : options.sanitize,
    });

    if (!serialized.ok) return serialized;

    return Object.freeze({
      diagnostics: Object.freeze([
        ...result.diagnostics,
        ...serialized.diagnostics,
      ]),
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
