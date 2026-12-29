import {
  isResourceBearingCss,
  isSafeStyleValue,
  isScriptUrl,
} from '../interchange';
import {
  readMarkdownStyleDeclarations,
  readMarkdownTagAttributes,
} from './attributes';
import { getMarkdownClipboardUnwrapTypes } from './clipboard';
import { createDecodeContext, createEncoder } from './contexts';
import {
  createMarkWriter,
  decodeDerivedTag,
  encodeDerivedTag,
  markAcceptanceOverlaps,
} from './derived';
import {
  type CompiledMarkdownHost,
  createPluginFormatOperationContext,
  PLUGINS,
} from './host';
import type {
  CompiledMarkdownMappings,
  CompiledMarkdownNodeMapping,
  DeserializeMdContext,
  ErasedMarkdownNodeMapping,
  MarkdownDecoder,
  MarkdownEncodeContext,
  MarkdownEncoder,
  MarkdownMappingContribution as NodeMappingContribution,
  MarkdownMarkWriter,
  MarkdownRefusal,
  NodeShape,
  SerializeMdContext,
  TagContent,
} from './mapping-types';
import { isMdxJsxNode, markdownIntrinsicDecoders } from './paragraphs';
import { collectPlateMarkdownMappings } from './rules';
import {
  MARKDOWN_TAG_NAME,
  type MarkdownTagElement,
  type MarkdownTagKind,
} from './rules/tags';

const createNodeResolver = (
  type: string,
  ownedPropertyKeys: ReadonlySet<string>,
  aliases: ReadonlyMap<string, string>
) => {
  let resolved: NodeShape | undefined;

  return (state: SerializeMdContext['state']): NodeShape => {
    if (resolved) return resolved;
    const element = state.schema.element(type);
    if (!element) {
      throw new Error(
        `Markdown mapping target "${type}" has no schema element.`
      );
    }
    const { inline } = element.behavior;
    const content: TagContent = element.behavior.void
      ? 'void'
      : inline
        ? 'phrasing'
        : element.content?.allowsText
          ? 'text'
          : 'flow';

    resolved = Object.freeze({
      content,
      inline,
      owned: Object.freeze(
        [...ownedPropertyKeys].flatMap((key) => {
          const property = state.schema.property({
            key,
            placement: 'element',
            type,
          });

          if (!property || property.role === 'metadata') return [];
          const descriptor = property.value as Readonly<{
            default?: unknown;
            omitDefault?: boolean;
            required?: boolean;
          }>;

          return [
            Object.freeze({
              attribute: aliases.get(key) ?? key,
              key,
              ...(Object.hasOwn(descriptor, 'default') &&
              descriptor.omitDefault !== true
                ? { materialized: Object.freeze({ value: descriptor.default }) }
                : {}),
              required: descriptor.required === true,
            }),
          ];
        })
      ),
      type,
    });

    return resolved;
  };
};

const intrinsicDecoder = (decode: MarkdownDecoder['decode']): MarkdownDecoder =>
  Object.freeze({
    decode,
    mark: false,
    owner: 'markdown',
    priority: Number.NEGATIVE_INFINITY,
    targetKey: null,
  });

export const compileMarkdownMappingsFromHost = (
  host: CompiledMarkdownHost
): CompiledMarkdownMappings => {
  const cached = compiledMarkdownMappingsCache.get(host.revisionKey);

  if (cached) return cached;

  const getFormatContext = createPluginFormatOperationContext(host);
  const rawContributions = collectPlateMarkdownMappings(host);
  const markTargetPluginByKey = new Map<string, string>();

  for (const contribution of rawContributions) {
    if (
      contribution.targetKind === 'mark' &&
      contribution.targetKey !== null &&
      !markTargetPluginByKey.has(contribution.targetKey)
    ) {
      markTargetPluginByKey.set(
        contribution.targetKey,
        contribution.targetPlugin
      );
    }
  }

  const contributions = rawContributions
    .map((contribution): CompiledMarkdownNodeMapping => {
      const mapping = validateMapping(contribution);
      const aliases = new Map(Object.entries(mapping.attributes ?? {}));
      const ownedPropertyKeys = new Set(contribution.ownedPropertyKeys);
      const mark = contribution.targetKind === 'mark';

      return Object.freeze({
        aliases,
        getFormatContext,
        mapping,
        owner: contribution.owner,
        ownedPropertyKeys,
        plugin: contribution.ownerPlugin,
        resolveNode:
          mark || !contribution.targetType
            ? null
            : createNodeResolver(
                contribution.targetType,
                ownedPropertyKeys,
                aliases
              ),
        targetKey: mark ? contribution.targetKey : null,
        targetPlugin: contribution.targetPlugin,
        targetType: contribution.targetType,
      });
    })
    .sort(compareMappings);
  const decodeByNode = new Map<string, MarkdownDecoder[]>();
  const decodeByTag = new Map<string, MarkdownDecoder[]>();
  const encodeEntriesByType = new Map<
    string,
    Array<
      Readonly<{ encoder: MarkdownEncoder; owner: string; priority: number }>
    >
  >();
  const markWriters = new Map<string, MarkdownMarkWriter[]>();
  const tags = new Map<string, MarkdownTagKind>([[BLOCK_ID_TAG, 'block']]);
  const tagKind = (compiled: CompiledMarkdownNodeMapping): MarkdownTagKind => {
    // Marks have no element type: text-level.
    if (!compiled.targetType) return 'inline';
    const element = host.schema.element(compiled.targetType);

    return element?.behavior.inline === true ? 'inline' : 'block';
  };
  const registerTag = (
    mappingOwner: string,
    name: string,
    kind: MarkdownTagKind
  ) => {
    const existing = tags.get(name);

    if (existing && existing !== kind) {
      throw new Error(
        `Markdown node mapping "${mappingOwner}" declares tag "${name}" as ${kind}, but another mapping declares it ${existing}.`
      );
    }
    tags.set(name, kind);
  };

  const pushDecoder = (
    byKind: Map<string, MarkdownDecoder[]>,
    source: string,
    decoder: MarkdownDecoder
  ) => {
    const decoders = byKind.get(source) ?? [];
    const conflict = decoders.find(
      (candidate) =>
        candidate.mark !== decoder.mark ||
        (!decoder.mark && candidate.priority === decoder.priority) ||
        (decoder.mark &&
          candidate.owner !== decoder.owner &&
          candidate.targetKey === decoder.targetKey &&
          candidate.priority === decoder.priority)
    );

    if (conflict) {
      throw new Error(
        conflict.mark === decoder.mark
          ? `Markdown node mappings "${conflict.owner}" and "${decoder.owner}" have equal-priority decode claims for "${source}".`
          : `Markdown node mappings "${conflict.owner}" and "${decoder.owner}" mix mark and element decoding for "${source}".`
      );
    }
    decoders.push(decoder);
    byKind.set(source, decoders);
  };
  const addDecoder = (
    compiled: CompiledMarkdownNodeMapping,
    decode: MarkdownDecoder['decode']
  ) => {
    const { mapping } = compiled;

    const selector = mapping.tag ?? mapping.node;
    if (selector === undefined) throw new Error('Expected a selector.');

    pushDecoder(
      mapping.tag === undefined ? decodeByNode : decodeByTag,
      selector,
      Object.freeze({
        decode,
        mark: compiled.targetKey !== null,
        owner: compiled.owner,
        priority: mapping.priority ?? 0,
        targetKey: compiled.targetKey,
      })
    );
    if (mapping.tag !== undefined) {
      registerTag(compiled.owner, mapping.tag, tagKind(compiled));
      mapping.nestedTags?.forEach((name) =>
        registerTag(compiled.owner, name, 'block')
      );
    }
  };

  const addElement = (compiled: CompiledMarkdownNodeMapping) => {
    const { mapping } = compiled;
    const type = compiled.targetType;
    if (!type) throw new Error('Expected an element target.');
    const derived = !mapping.decode && !mapping.encode;
    const { decode, encode } = mapping;

    if (decode) {
      addDecoder(compiled, (node, marks, options) =>
        decode(createDecodeContext(compiled, node, marks, options))
      );
    } else if (derived) {
      addDecoder(compiled, decodeDerivedTag(compiled));
    }
    const encoder = encode
      ? (context: MarkdownEncodeContext) => encode(context)
      : derived
        ? encodeDerivedTag(compiled)
        : undefined;

    if (!encoder) return;
    const priority = mapping.priority ?? 0;
    const existing = encodeEntriesByType.get(type) ?? [];
    const conflict = existing.find((entry) => entry.priority === priority);

    if (conflict) {
      throw new Error(
        `Markdown node mappings "${conflict.owner}" and "${compiled.owner}" have equal-priority encode claims for "${compiled.targetPlugin}".`
      );
    }
    existing.push(
      Object.freeze({
        encoder: createEncoder(compiled, encoder),
        owner: compiled.owner,
        priority,
      })
    );
    encodeEntriesByType.set(type, existing);
  };

  const addMark = (compiled: CompiledMarkdownNodeMapping) => {
    const { mapping } = compiled;
    const key = compiled.targetKey;
    if (!key) throw new Error('Expected a mark target key.');
    const { decode, style } = mapping;

    if (mapping.tag !== undefined || mapping.node !== undefined) {
      addDecoder(
        compiled,
        decode
          ? (node, marks, options) =>
              decode(createDecodeContext(compiled, node, marks, options))
          : style
            ? (node, _marks, options) => {
                const tag = node as MarkdownTagElement;
                const target = style.toLowerCase();
                const scanned = scanMarkdownTagStyles(tag, options);

                if (scanned.unsafeProperties.has(target)) {
                  return UNSAFE_MARK_STYLE;
                }

                const matched = scanned.safeValues.get(target);

                if (matched !== undefined) return matched;

                return scanned.hasAnyUnsafe
                  ? UNRELATED_UNSAFE_STYLE
                  : undefined;
              }
            : (node) => {
                if (isMdxJsxNode(node)) readMarkdownTagAttributes(node);

                return mapping.value ?? true;
              }
      );
    }
    const writer = createMarkWriter(compiled);

    if (!writer) return;
    const existing = markWriters.get(key) ?? [];
    const conflict = existing.find(
      (candidate) =>
        candidate.owner !== writer.owner &&
        candidate.priority === writer.priority &&
        markAcceptanceOverlaps(candidate.acceptance, writer.acceptance)
    );

    if (conflict) {
      throw new Error(
        `Markdown node mappings "${conflict.owner}" and "${writer.owner}" have equal-priority mark writers for "${compiled.targetPlugin}".`
      );
    }
    markWriters.set(key, [...existing, writer]);
  };

  contributions.forEach((compiled) =>
    compiled.targetKey === null ? addElement(compiled) : addMark(compiled)
  );

  for (const [kind, decode] of Object.entries(markdownIntrinsicDecoders)) {
    pushDecoder(
      decodeByNode,
      kind,
      intrinsicDecoder(decode as MarkdownDecoder['decode'])
    );
  }

  const containerRank = (key: string) => {
    for (const writer of markWriters.get(key) ?? []) {
      if (writer.kind !== 'wrap') {
        const index = MARK_CONTAINER_ORDER.indexOf(writer.kind);

        return index === -1 ? MARK_CONTAINER_ORDER.length : index;
      }
      if (!writer.canDecline) break;
    }

    return MARK_CONTAINER_ORDER.length;
  };
  const freeze = <T>(map: Map<string, T[]>) =>
    new Map(
      [...map.entries()].map(([source, entries]) => [
        source,
        Object.freeze(entries),
      ])
    );
  const encodeByType = new Map(
    [...encodeEntriesByType.entries()].map(([type, entries]) => [
      type,
      Object.freeze(entries.map(({ encoder }) => encoder)),
    ])
  );
  let cachedClipboardUnwrapTypes: ReadonlySet<string> | undefined;
  const compiled = Object.freeze({
    decodeByNode: freeze(decodeByNode),
    decodeByTag: freeze(decodeByTag),
    encodeByType,
    getClipboardUnwrapTypes: () => {
      cachedClipboardUnwrapTypes ??= getMarkdownClipboardUnwrapTypes(host);

      return cachedClipboardUnwrapTypes;
    },
    listTypePropertyId: host.pluginsByKey.has(PLUGINS.list)
      ? 'list:element:listType'
      : null,
    // Deterministic order by container rank then target plugin name,
    // independent of plugin array order and foreign priority overrides.
    markOrder: Object.freeze(
      [...markWriters.keys()].sort(
        (left, right) =>
          containerRank(left) - containerRank(right) ||
          (markTargetPluginByKey.get(left) ?? left).localeCompare(
            markTargetPluginByKey.get(right) ?? right
          )
      )
    ),
    markWriters: freeze(markWriters),
    tags,
  });

  compiledMarkdownMappingsCache.set(host.revisionKey, compiled);

  return compiled;
};

export const UNSAFE_MARK_STYLE = Symbol('unsafe-mark-style');
export const UNRELATED_UNSAFE_STYLE = Symbol('unrelated-unsafe-style');

type ScannedTagStyles = Readonly<{
  hasAnyUnsafe: boolean;
  safeValues: ReadonlyMap<string, string>;
  unsafeProperties: ReadonlySet<string>;
}>;

type UnsafeStyleScan = ScannedTagStyles &
  Readonly<{
    unsafeMessages: readonly string[];
  }>;

export const findUnsafeStyleDeclarations = (
  rawStyle: string | true | undefined,
  tagName: string
): UnsafeStyleScan => {
  const safeValues = new Map<string, string>();
  const unsafeProperties = new Set<string>();
  const unsafeMessages: string[] = [];
  let hasAnyUnsafe = false;

  if (typeof rawStyle === 'string') {
    const declarations = readMarkdownStyleDeclarations({
      attributes: [{ name: 'style', type: 'mdxJsxAttribute', value: rawStyle }],
      children: [],
      name: tagName,
      type: 'mdxJsxTextElement',
    });

    for (const declaration of declarations) {
      if (!isSafeStyleValue(declaration.value)) {
        hasAnyUnsafe = true;
        unsafeProperties.add(declaration.property);
        unsafeMessages.push(
          `Markdown style "${declaration.property}" on <${tagName}> is not safe and was removed.`
        );
        continue;
      }
      if (!safeValues.has(declaration.property)) {
        safeValues.set(declaration.property, declaration.value);
      }
    }

    if (!hasAnyUnsafe && isResourceBearingCss(rawStyle)) {
      hasAnyUnsafe = true;
      unsafeMessages.push(
        `Markdown style attribute on <${tagName}> is not safe and was removed.`
      );
    }
  }

  return {
    hasAnyUnsafe,
    safeValues,
    unsafeMessages,
    unsafeProperties,
  };
};

const scannedTagStyleCache = new WeakMap<object, ScannedTagStyles>();

const scanMarkdownTagStyles = (
  tag: MarkdownTagElement,
  options: DeserializeMdContext
): ScannedTagStyles => {
  const cached = scannedTagStyleCache.get(tag);

  if (cached) return cached;

  const tagName = tag.name ?? 'span';
  const { hasAnyUnsafe, safeValues, unsafeMessages, unsafeProperties } =
    findUnsafeStyleDeclarations(readMarkdownTagAttributes(tag).style, tagName);

  if (hasAnyUnsafe) {
    const message =
      unsafeMessages.length === 1
        ? (unsafeMessages[0] ?? '')
        : `Markdown style attribute on <${tagName}> contains unsafe declarations that were removed.`;

    options.report({
      code: 'markdown-unsafe-content',
      impact: 'lossy',
      message,
      nodeType: tagName,
      phase: 'parse',
      severity: options.lossPolicy === 'allow' ? 'warning' : 'error',
      source: options.sourceLocation(tag),
    });
  }

  const result: ScannedTagStyles = {
    hasAnyUnsafe,
    safeValues,
    unsafeProperties,
  };

  scannedTagStyleCache.set(tag, result);

  return result;
};

const MARKDOWN_MAPPING_FIELDS = new Set([
  'attributes',
  'decode',
  'encode',
  'nestedTags',
  'node',
  'priority',
  'style',
  'tag',
  'value',
  'wrap',
]);
const ELEMENT_MAPPING_FIELDS = ['attributes', 'encode'] as const;
const MARK_MAPPING_FIELDS = ['style', 'value', 'wrap'] as const;

// Standard Markdown containers a mark can select with `node`.
export const MARK_CONTAINERS: ReadonlySet<string> = new Set([
  'delete',
  'emphasis',
  'inlineCode',
  'strong',
]);
// Writing order among containers: inline code converts the innermost text.
const MARK_CONTAINER_ORDER: readonly string[] = [
  'emphasis',
  'strong',
  'delete',
  'inlineCode',
];

const ATTRIBUTE_NAME = /^[A-Za-z_:][\w:.-]*$/;
const CSS_PROPERTY = /^-?[a-z][a-z0-9-]*$/;

// The persisted block-identity wrapper; compatible reads only.
const BLOCK_ID_TAG = 'block';

const validateTagName = (owner: string, name: unknown) => {
  if (typeof name !== 'string' || !MARKDOWN_TAG_NAME.test(name)) {
    throw new Error(
      `Markdown node mapping "${owner}" tag "${String(name)}" must match ${MARKDOWN_TAG_NAME}.`
    );
  }
  if (name === BLOCK_ID_TAG) {
    throw new Error(
      `Markdown node mapping "${owner}" cannot claim the reserved "${BLOCK_ID_TAG}" tag.`
    );
  }
};

const compiledMarkdownMappingsCache = new WeakMap<
  object,
  CompiledMarkdownMappings
>();

const compareMappings = (
  left: CompiledMarkdownNodeMapping,
  right: CompiledMarkdownNodeMapping
) =>
  (right.mapping.priority ?? 0) - (left.mapping.priority ?? 0) ||
  left.owner.localeCompare(right.owner) ||
  left.targetPlugin.localeCompare(right.targetPlugin);

const validateAttributes = (
  contribution: NodeMappingContribution,
  attributes: unknown,
  fail: (message: string) => never
) => {
  if (
    typeof attributes !== 'object' ||
    attributes === null ||
    Array.isArray(attributes)
  ) {
    fail('attributes must map property keys to attribute names.');
  }
  const owned = new Set(contribution.ownedPropertyKeys);
  const names = new Set<string>();

  for (const [key, name] of Object.entries(
    attributes as Record<string, unknown>
  )) {
    if (!owned.has(key)) {
      fail(
        `attributes names "${key}", which is not a property of "${contribution.targetPlugin}".`
      );
    }
    if (typeof name !== 'string' || !ATTRIBUTE_NAME.test(name)) {
      fail(`attribute name for "${key}" must be a valid tag attribute name.`);
    }
    // An alias may not take the name another owned property is written as.
    if (
      names.has(name) ||
      (name !== key && owned.has(name) && !Object.hasOwn(attributes, name))
    ) {
      fail(`writes attribute "${String(name)}" for more than one property.`);
    }
    names.add(name);
  }
};

const validateMapping = (
  contribution: NodeMappingContribution
): ErasedMarkdownNodeMapping => {
  const { declaration, owner } = contribution;
  const fail = (message: string): never => {
    throw new Error(`Markdown node mapping "${owner}" ${message}`);
  };

  for (const field of Object.keys(declaration)) {
    if (!MARKDOWN_MAPPING_FIELDS.has(field)) {
      fail(`has unknown field "${field}".`);
    }
  }
  for (const direction of ['decode', 'encode', 'wrap'] as const) {
    if (
      declaration[direction] !== undefined &&
      typeof declaration[direction] !== 'function'
    ) {
      fail(`field "${direction}" must be a function.`);
    }
  }
  if (declaration.node !== undefined && declaration.tag !== undefined) {
    fail('must select one of "node" or "tag".');
  }
  if (declaration.node !== undefined && typeof declaration.node !== 'string') {
    fail('node must be a Markdown node kind.');
  }
  if (
    declaration.decode !== undefined &&
    declaration.node === undefined &&
    declaration.tag === undefined
  ) {
    fail('must select its decode source with "node" or "tag".');
  }
  if (declaration.tag !== undefined) validateTagName(owner, declaration.tag);
  if (declaration.nestedTags !== undefined) {
    if (
      declaration.tag === undefined ||
      !Array.isArray(declaration.nestedTags)
    ) {
      fail('can declare nestedTags only beside "tag".');
    }
    (declaration.nestedTags as unknown[]).forEach((name) =>
      validateTagName(owner, name)
    );
  }
  if (
    declaration.priority !== undefined &&
    !Number.isFinite(declaration.priority)
  ) {
    fail('priority must be finite.');
  }
  if (contribution.targetKind === 'none') {
    fail(
      `targets "${contribution.targetPlugin}", which contributes neither an element nor a mark.`
    );
  }

  if (contribution.targetKind === 'mark') {
    for (const field of ELEMENT_MAPPING_FIELDS) {
      if (declaration[field] !== undefined) {
        fail(`targets a mark; "${field}" applies only to element mappings.`);
      }
    }
    if (
      declaration.tag === undefined &&
      declaration.node === undefined &&
      declaration.wrap === undefined
    ) {
      fail('must select a "tag" or "node", or define wrap.');
    }
    if (
      declaration.node !== undefined &&
      declaration.decode === undefined &&
      !MARK_CONTAINERS.has(declaration.node)
    ) {
      fail(
        `can derive a mark only from strong, emphasis, delete or inlineCode; define decode for "${declaration.node}".`
      );
    }
    if (declaration.style !== undefined) {
      if (
        typeof declaration.style !== 'string' ||
        !CSS_PROPERTY.test(declaration.style)
      ) {
        fail('style must be a CSS property name.');
      }
      if (declaration.tag === undefined) {
        fail('can declare style only beside "tag".');
      }
      if (declaration.value !== undefined) {
        fail('cannot combine style with value; the style carries the value.');
      }
    }
  } else {
    for (const field of MARK_MAPPING_FIELDS) {
      if (declaration[field] !== undefined) {
        fail(`targets an element; "${field}" applies only to mark mappings.`);
      }
    }
    for (const key of ['children', 'type']) {
      if (contribution.ownedPropertyKeys.includes(key)) {
        fail(
          `cannot store the property "${key}", a name that every element uses itself. Give the property another name, and write it as "${key}" with "attributes".`
        );
      }
    }
    if (
      declaration.decode === undefined &&
      declaration.encode === undefined &&
      declaration.tag === undefined
    ) {
      fail('must define decode or encode, or select a "tag".');
    }
    if (declaration.attributes !== undefined) {
      if (declaration.tag === undefined) {
        fail('can declare attributes only beside "tag".');
      }
      validateAttributes(contribution, declaration.attributes, fail);
    }
  }

  return declaration as ErasedMarkdownNodeMapping;
};

const refusals = new WeakSet<object>();

export const refuse = (message: string): MarkdownRefusal => {
  const refusal = Object.freeze({ message });

  refusals.add(refusal);

  return refusal as unknown as MarkdownRefusal;
};

export const refusalMessage = (value: unknown): string | undefined =>
  typeof value === 'object' && value !== null && refusals.has(value)
    ? (value as { message: string }).message
    : undefined;

export const isScriptAttribute = (
  tag: MarkdownTagElement,
  attribute: string
) => {
  const value = readMarkdownTagAttributes(tag)[attribute];

  return typeof value === 'string' && isScriptUrl(value);
};

// A script URL never rendered or opened anything, so removing it is lossless
// safety cleanup, as in HTML.
export const reportScriptAttribute = (
  tag: MarkdownTagElement,
  attribute: string,
  message: string,
  options: DeserializeMdContext
) =>
  options.report({
    code: 'markdown-unsafe-content',
    impact: 'lossless',
    message,
    nodeType: tag.name ?? 'tag',
    phase: 'parse',
    severity: 'warning',
    source: options.sourceLocation(tag),
  });

export const reportInvalidAttribute = (
  compiled: CompiledMarkdownNodeMapping,
  tag: MarkdownTagElement,
  attribute: string,
  key: string,
  options: DeserializeMdContext
) =>
  isScriptAttribute(tag, attribute)
    ? reportScriptAttribute(
        tag,
        attribute,
        `Markdown attribute "${attribute}" on <${tag.name}> runs script and was removed.`,
        options
      )
    : options.report({
        code: 'markdown-property-omitted',
        impact: 'lossy',
        key,
        message: `Markdown attribute "${attribute}" on <${tag.name}> is not a valid value and was omitted.`,
        owner: compiled.owner,
        phase: 'parse',
        reason: 'invalid',
        severity: 'warning',
        source: options.sourceLocation(tag),
      });
