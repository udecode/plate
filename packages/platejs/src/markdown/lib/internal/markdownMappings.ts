import type { Node as UnistNode } from 'unist';

import {
  type Descendant,
  type Editor,
  ElementApi,
  type MarkdownDecodeContext,
  type MarkdownEncodeContext,
  type MarkdownMarkWrapper,
  type MarkdownRefusal,
  PLUGINS,
} from '../../../core';
import { readNamedRootChildren, type RootKey } from '../../../facade';
import { failInvariant } from '../../../internal/failInvariant';
import {
  getPlateNodeMappingContributions,
  type NodeMappingContribution,
} from '../../../internal/plugin/collectPlateNodeMappings';
import {
  getCompiledPlateModel,
  getCompiledPlatePluginList,
} from '../../../internal/plugin/compilePlateModel';
import { getMarkdownClipboardUnwrapTypes } from '../../../internal/plugin/markdownClipboardUnwrap';
import { getMarkdownParagraphType } from '../../../internal/plugin/markdownParagraph';
import { getPlateRuntimeOwner } from '../../../internal/plugin/plateRuntime';
import {
  createPluginFormatModelView,
  createPluginFormatOperationContext,
} from '../../../internal/plugin/pluginFormatOperation';
import { isScriptUrl } from '../../../internal/utils/urlPolicy';
import type { AnyBasePlugin } from '../../../lib/plugin';
import type {
  MarkdownMappingDiagnosticInput,
  MarkdownOmittedPropertyInput,
} from '../../../lib/plugin/PluginFormatContext';
import {
  isResourceBearingCss,
  isSafeStyleValue,
} from '../../../lib/plugins/html/cssSafety.internal';
import { convertChildrenDeserialize } from '../deserializer/convertChildrenDeserialize';
import type { MdRootContent } from '../mdast';
import { convertNodesSerialize } from '../serializer/convertNodesSerialize';
import { commitMarkdownListAudit } from '../serializer/listToMdastTree';
import {
  isMdFlowContent,
  isMdPhrasingContent,
} from '../serializer/mdastContent';
import type {
  DeserializeMdContext,
  MarkdownDiagnostic,
  MarkdownEncodeScope,
  MdMarks,
  SerializeMdContext,
} from '../types';
import {
  decodeMarkdownNodeProperties,
  encodeMarkdownNodeAttributes,
  encodeMarkdownTagAttributes,
  type MarkdownOwnedAttribute,
  readMarkdownStyleDeclarations,
  readMarkdownTagAttributes,
} from './markdownAttributes';
import {
  isMdxJsxNode,
  readPlainMarkdownInlineContent,
  serializeUnknownMdxNode,
  toMarkdownCaptionContent,
} from './markdownDocument';
import { markdownIntrinsicDecoders } from './markdownIntrinsics';
import { decodeMarkdownLine, encodeMarkdownLine } from './markdownLine';
import {
  MARKDOWN_TAG_NAME,
  type MarkdownTagElement,
  type MarkdownTagKind,
  type MarkdownTagRegistry,
} from './markdownTags';

type BivariantCallback<TArgs extends readonly unknown[], TResult> = {
  bivarianceHack(...args: TArgs): TResult;
}['bivarianceHack'];

type MarkdownEncodeResult =
  | MdRootContent
  | readonly MdRootContent[]
  | MarkdownRefusal
  | undefined;

type ErasedMarkdownNodeMapping = Readonly<{
  attributes?: Readonly<Record<string, string>>;
  decode?: BivariantCallback<[MarkdownDecodeContext], unknown>;
  encode?: BivariantCallback<[MarkdownEncodeContext], MarkdownEncodeResult>;
  nestedTags?: readonly string[];
  node?: string;
  priority?: number;
  style?: string;
  tag?: string;
  value?: unknown;
  wrap?: BivariantCallback<
    [MarkdownEncodeContext & Readonly<{ value: unknown }>],
    MarkdownMarkWrapper | MarkdownRefusal | undefined
  >;
}>;

type CompiledMarkdownNodeMapping = Readonly<{
  /** Owned property key → the attribute name it is written as. */
  aliases: ReadonlyMap<string, string>;
  getFormatContext: ReturnType<typeof createPluginFormatOperationContext>;
  mapping: ErasedMarkdownNodeMapping;
  owner: string;
  ownedPropertyKeys: ReadonlySet<string>;
  plugin: AnyBasePlugin;
  /** The element target's schema shape; `null` for marks. */
  resolveNode: ((state: SerializeMdContext['state']) => NodeShape) | null;
  targetKey: string | null;
  targetPlugin: string;
  targetType: string | null;
}>;

type TagContent = 'flow' | 'phrasing' | 'text' | 'void';

type NodeShapeProperty = MarkdownOwnedAttribute &
  Readonly<{
    /** Construction materializes this default when the attribute is absent. */
    materialized?: Readonly<{ value: unknown }>;
    required: boolean;
  }>;

type NodeShape = Readonly<{
  content: TagContent;
  inline: boolean;
  owned: readonly NodeShapeProperty[];
  type: string;
}>;

/** One decoder on a selector: a feature mapping or a built-in. */
type MarkdownDecoder = Readonly<{
  decode: (
    node: UnistNode,
    marks: MdMarks,
    options: DeserializeMdContext,
    previousSibling: MdRootContent | null
  ) => unknown;
  mark: boolean;
  owner: string;
  priority: number;
  targetKey: string | null;
}>;

/**
 * An element's Markdown output and the properties its encoder represents. The
 * caller reports unclaimed properties once, after composing the claims of
 * every owner that wrote the node, such as a list around an image.
 */
export type MarkdownEncoded = Readonly<{
  claimed: ReadonlySet<string>;
  nodes: readonly MdRootContent[];
  owner: string;
}>;

type MarkdownEncoder = (
  node: Descendant,
  options: SerializeMdContext
) => MarkdownEncoded | 'declined' | undefined;

const UNSAFE_MARK_STYLE = Symbol('unsafe-mark-style');
const UNRELATED_UNSAFE_STYLE = Symbol('unrelated-unsafe-style');

type ScannedTagStyles = Readonly<{
  hasAnyUnsafe: boolean;
  safeValues: ReadonlyMap<string, string>;
  unsafeProperties: ReadonlySet<string>;
}>;

const scannedTagStyleCache = new WeakMap<object, ScannedTagStyles>();

const scanMarkdownTagStyles = (
  tag: MarkdownTagElement,
  options: DeserializeMdContext
): ScannedTagStyles => {
  const cached = scannedTagStyleCache.get(tag);

  if (cached) return cached;

  const safeValues = new Map<string, string>();
  const unsafeProperties = new Set<string>();
  const unsafeMessages: string[] = [];
  const rawStyle = readMarkdownTagAttributes(tag).style;
  let hasAnyUnsafe = false;

  for (const declaration of readMarkdownStyleDeclarations(tag)) {
    if (!isSafeStyleValue(declaration.value)) {
      hasAnyUnsafe = true;
      unsafeProperties.add(declaration.property);
      unsafeMessages.push(
        `Markdown style "${declaration.property}" on <${tag.name ?? 'span'}> is not safe and was removed.`
      );
      continue;
    }
    if (!safeValues.has(declaration.property)) {
      safeValues.set(declaration.property, declaration.value);
    }
  }

  if (
    !hasAnyUnsafe &&
    typeof rawStyle === 'string' &&
    isResourceBearingCss(rawStyle)
  ) {
    hasAnyUnsafe = true;
    unsafeMessages.push(
      `Markdown style attribute on <${tag.name ?? 'span'}> is not safe and was removed.`
    );
  }

  if (hasAnyUnsafe) {
    const message =
      unsafeMessages.length === 1
        ? (unsafeMessages[0] ?? '')
        : `Markdown style attribute on <${tag.name ?? 'span'}> contains unsafe declarations that were removed.`;

    options.report({
      code: 'markdown-unsafe-content',
      impact: 'lossy',
      message,
      nodeType: tag.name ?? 'span',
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

type MarkdownMarkWrapResult =
  | Readonly<{ kind: 'node'; node: MdRootContent }>
  | Readonly<{ kind: 'refused'; message: string; owner: string }>
  | Readonly<{ kind: 'unsafe'; message: string; nodeType: string }>
  | 'declined';

type MarkdownMarkEncoder = (
  node: Descendant,
  options: SerializeMdContext
) => MarkdownMarkWrapResult;

type MarkdownMarkAcceptance =
  | Readonly<{ kind: 'all' }>
  | Readonly<{ kind: 'exact'; value: unknown }>
  | Readonly<{ kind: 'nonEmptyString' }>;

/**
 * How a mark value is written. Standard containers wrap the encoded text,
 * `inlineCode` turns the innermost text into code, and `wrap` writes a tag.
 */
type MarkdownMarkWriter = Readonly<{
  /** Acceptance shape used for equal-priority cross-owner conflict checks. */
  acceptance: MarkdownMarkAcceptance;
  /** Whether this writer represents the mark value. */
  accepts: (value: unknown) => boolean;
  /** Whether this writer can return `undefined` to fall through to lower priorities. */
  canDecline: boolean;
  kind: 'delete' | 'emphasis' | 'inlineCode' | 'strong' | 'wrap';
  owner: string;
  priority: number;
  wrap?: MarkdownMarkEncoder;
}>;

export type CompiledMarkdownMappings = Readonly<{
  /** Lazily resolves element types unwrapped to their children on clipboard Markdown copy. */
  getClipboardUnwrapTypes: () => ReadonlySet<string>;
  decodeByNode: ReadonlyMap<string, readonly MarkdownDecoder[]>;
  decodeByTag: ReadonlyMap<string, readonly MarkdownDecoder[]>;
  encodeByType: ReadonlyMap<string, readonly MarkdownEncoder[]>;
  /** Compiled property ID of `BaseListPlugin`'s `listType` property, if installed. */
  listTypePropertyId: string | null;
  /** Mark keys in writing order: standard containers first, then tag wrappers. */
  markOrder: readonly string[];
  /** Writers per mark key, in priority-descending order; the first that accepts and does not decline wins. */
  markWriters: ReadonlyMap<string, readonly MarkdownMarkWriter[]>;
  tags: MarkdownTagRegistry;
}>;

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
const MARK_CONTAINERS: ReadonlySet<string> = new Set([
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

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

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
export const markdownMappingsRegistryKey = Symbol('markdownMappingsRegistry');

export const getMarkdownMappingsRegistryKey = (state: object) => {
  const key = Reflect.get(state, markdownMappingsRegistryKey);

  if (typeof key !== 'object' || key === null) {
    throw new Error(
      'Markdown plugin state is missing its mapping registry key.'
    );
  }

  return key;
};

const compiledMarkdownMappingsByRegistryKey = new WeakMap<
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
  if (!isRecord(attributes)) {
    fail('attributes must map property keys to attribute names.');
  }
  const owned = new Set(contribution.ownedPropertyKeys);
  const names = new Set<string>();

  for (const [key, name] of Object.entries(attributes as object)) {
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
      !MARK_CONTAINERS.has(declaration.node as string)
    ) {
      fail(
        `can derive a mark only from strong, emphasis, delete or inlineCode; define decode for "${declaration.node as string}".`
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

  return declaration;
};

const refusals = new WeakSet<object>();

const refuse = (message: string): MarkdownRefusal => {
  const refusal = Object.freeze({ message });

  refusals.add(refusal);

  return refusal as unknown as MarkdownRefusal;
};

const refusalMessage = (value: unknown): string | undefined =>
  typeof value === 'object' && value !== null && refusals.has(value)
    ? (value as { message: string }).message
    : undefined;

const sameValue = (left: unknown, right: unknown) =>
  left === right || JSON.stringify(left) === JSON.stringify(right);

const isScriptAttribute = (tag: MarkdownTagElement, attribute: string) => {
  const value = readMarkdownTagAttributes(tag)[attribute];

  return typeof value === 'string' && isScriptUrl(value);
};

// A script URL never rendered or opened anything, so removing it is lossless
// safety cleanup, as in HTML.
const reportScriptAttribute = (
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

const reportInvalidAttribute = (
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

/**
 * The schema shape of an element target, resolved once per editor: content
 * kind from the element's content model, and the owner's own non-metadata
 * properties with their attribute names.
 */
const createNodeResolver = (
  type: string,
  ownedPropertyKeys: ReadonlySet<string>,
  aliases: ReadonlyMap<string, string>
) => {
  let resolved: NodeShape | undefined;

  return (state: SerializeMdContext['state']): NodeShape => {
    if (resolved) return resolved;
    const element =
      state.schema.element(type) ??
      failInvariant(`Markdown mapping target "${type}" has no schema element.`);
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

const structureKeys = new WeakMap<
  object,
  WeakMap<Descendant, ReadonlySet<string>>
>();
const NO_KEYS: ReadonlySet<string> = new Set();

/**
 * Record properties of `node` that the enclosing Markdown structure writes,
 * such as list topology, so the node's own tag does not repeat them.
 */
export const setMarkdownStructureKeys = (
  options: SerializeMdContext,
  node: Descendant,
  keys: ReadonlySet<string>
) => {
  const scope = options.encodeScope ?? options.operation;
  let byNode = structureKeys.get(scope);

  if (!byNode) {
    byNode = new WeakMap();
    structureKeys.set(scope, byNode);
  }
  byNode.set(node, keys);
};

const getMarkdownStructureKeys = (
  options: SerializeMdContext,
  node: Descendant
): ReadonlySet<string> => {
  let cursor = options.encodeScope;

  while (cursor) {
    const keys = structureKeys.get(cursor)?.get(node);

    if (keys) return keys;
    cursor = cursor.parent;
  }

  return structureKeys.get(options.operation)?.get(node) ?? NO_KEYS;
};

const mappingDiagnostic = (
  compiled: CompiledMarkdownNodeMapping,
  diagnostic: MarkdownMappingDiagnosticInput | MarkdownOmittedPropertyInput,
  phase: 'parse' | 'serialize',
  lossPolicy: 'allow' | 'reject'
) => {
  if (diagnostic.key !== undefined) {
    return {
      ...diagnostic,
      code: 'markdown-property-omitted' as const,
      impact: 'lossy' as const,
      owner: compiled.owner,
      phase,
      reason: 'unsupported' as const,
      severity: 'warning' as const,
    };
  }
  const { kind = 'element', ...loss } = diagnostic;

  return {
    ...loss,
    code: 'markdown-unsupported-node' as const,
    impact: 'lossy' as const,
    owner: compiled.owner,
    phase,
    severity:
      kind === 'property' || lossPolicy === 'allow'
        ? ('warning' as const)
        : ('error' as const),
  };
};

const createCommonContext = (
  compiled: CompiledMarkdownNodeMapping,
  options: DeserializeMdContext | SerializeMdContext
) => ({
  ...compiled.getFormatContext(
    compiled.plugin,
    options.state,
    options.operation
  ),
  isBlock: options.isBlock,
  isInline: options.isInline,
});

const createDecodeContext = (
  compiled: CompiledMarkdownNodeMapping,
  node: UnistNode,
  marks: MdMarks,
  options: DeserializeMdContext
): MarkdownDecodeContext => ({
  ...createCommonContext(compiled, options),
  caption: (children) => toMarkdownCaptionContent(options, [...children]),
  decode: (children, nextMarks = marks) =>
    convertChildrenDeserialize([...children], nextMarks, options),
  decodeLine: (children, nextMarks = marks) =>
    decodeMarkdownLine(children, nextMarks, options),
  marks,
  node,
  readTagAttributes: (tag) => {
    const target = tag ?? (isMdxJsxNode(node) ? node : undefined);

    if (!target) return { attributes: {}, properties: {} };
    const attributes = readMarkdownTagAttributes(target);
    const shape = compiled.resolveNode?.(options.state);

    return {
      attributes,
      properties: shape
        ? decodeMarkdownNodeProperties(
            options.state,
            shape.type,
            shape.owned,
            attributes,
            (attribute) => {
              // Without a required value the mapping cannot build the node,
              // so it reports that loss itself; a script value is still
              // reported as safety cleanup.
              const owned = shape.owned.find(
                (entry) => entry.attribute === attribute
              );

              if (!owned?.required || isScriptAttribute(target, attribute)) {
                reportInvalidAttribute(
                  compiled,
                  target,
                  attribute,
                  owned?.key ?? attribute,
                  options
                );
              }
            }
          )
        : {},
    };
  },
  refuse,
  report: (diagnostic) =>
    options.report({
      ...mappingDiagnostic(compiled, diagnostic, 'parse', options.lossPolicy),
      source: options.sourceLocation(node),
    }),
});

const createEncodeContext = (
  compiled: CompiledMarkdownNodeMapping,
  node: Descendant,
  options: SerializeMdContext,
  claimed: Set<string>,
  written = new Map<object, string>()
): MarkdownEncodeContext => {
  const report: MarkdownEncodeContext['report'] = (diagnostic) =>
    options.report({
      ...mappingDiagnostic(
        compiled,
        diagnostic,
        'serialize',
        options.lossPolicy
      ),
      model: options.modelLocation(node),
    });

  return {
    ...createCommonContext(compiled, options),
    contentRoot: (slot) => {
      const root = ElementApi.isElement(node)
        ? options.state.schema.getElementContentRoots(node)[slot]
        : undefined;

      if (root === undefined) {
        throw new Error(
          `Markdown node mapping "${compiled.owner}" read content root slot "${slot}", which its node does not own.`
        );
      }
      options.readRoots.add(root);

      return readNamedRootChildren(options.document.roots, root) ?? [];
    },
    ...createPluginFormatModelView(
      options.document,
      node,
      options.modelLocation(node)?.path ??
        failInvariant('Markdown encode node is missing its model path.'),
      options.modelLocation(node)?.root ?? 'main'
    ),
    encode: (children) => convertNodesSerialize(children, options),
    encodeFlow: (children) => {
      const encoded = convertNodesSerialize(children, options);

      if (!encoded.every(isMdFlowContent)) {
        throw new Error(
          `Markdown node mapping "${compiled.owner}" expected flow content.`
        );
      }

      return encoded;
    },
    encodeLine: (children) =>
      encodeMarkdownLine(
        convertNodesSerialize(children, options),
        report,
        options.textWire !== false
      ),
    encodePhrasing: (children) => {
      const fallbackNode =
        ElementApi.isElement(node) &&
        options.state.schema.isMarkableVoid(node) &&
        node.children.length === 1
          ? node.children[0]
          : node;
      const encoded = convertNodesSerialize(children, {
        ...options,
        modelLocation: (target) =>
          options.modelLocation(target) ??
          options.modelLocation(fallbackNode) ??
          options.modelLocation(node),
      });

      if (!encoded.every(isMdPhrasingContent)) {
        throw new Error(
          `Markdown node mapping "${compiled.owner}" expected inline content.`
        );
      }

      return encoded;
    },
    encodeAttributes: (properties) =>
      Object.entries(properties).flatMap(([key, value]) => {
        const attributes = encodeMarkdownTagAttributes(
          options.state,
          'type' in node && typeof node.type === 'string' ? node.type : null,
          { [key]: value },
          compiled.aliases
        );

        for (const attribute of attributes) written.set(attribute, key);

        return attributes;
      }),
    encodeNodeAttributes: () => {
      const shape = compiled.resolveNode?.(options.state);

      if (!shape) return [];
      const { attributes, represented } = encodeMarkdownNodeAttributes(
        options.state,
        shape.type,
        shape.owned,
        node,
        getMarkdownStructureKeys(options, node)
      );

      for (const key of represented) claimed.add(key);

      return attributes;
    },
    node,
    preserve: (...keys: readonly string[]) => {
      for (const key of keys) {
        const canClaimForeignTargetProperty =
          compiled.owner !== compiled.targetPlugin &&
          compiled.targetType !== null &&
          options.state.schema.property({
            key,
            placement: 'element',
            type: compiled.targetType,
          }) !== null;

        if (
          !compiled.ownedPropertyKeys.has(key) &&
          !canClaimForeignTargetProperty
        ) {
          throw new Error(
            `Markdown node mapping "${compiled.owner}" cannot preserve "${key}": it is not a property of "${compiled.targetPlugin}".`
          );
        }
        claimed.add(key);
      }
    },
    readPlainInline: readPlainMarkdownInlineContent,
    refuse,
    report,
  };
};

/**
 * Run an element encoder. Claims made with `preserve` count only when the
 * encoder returns output.
 */
const createEncoder =
  (
    compiled: CompiledMarkdownNodeMapping,
    encode: (
      context: MarkdownEncodeContext,
      options: SerializeMdContext
    ) => MarkdownEncodeResult
  ): MarkdownEncoder =>
  (node, options) => {
    const claimed = new Set<string>();
    const written = new Map<object, string>();
    const parentScope = options.encodeScope;
    const attemptScope: MarkdownEncodeScope = Object.freeze({
      ...(parentScope ? { parent: parentScope } : {}),
    });
    const attemptReadRoots = new Set<RootKey>();
    const attemptDiagnostics: MarkdownDiagnostic[] = [];
    const attemptOptions: SerializeMdContext = {
      ...options,
      encodeScope: attemptScope,
      readRoots: attemptReadRoots,
      report: (diagnostic) => {
        attemptDiagnostics.push(diagnostic);
      },
    };
    const encoded = encode(
      createEncodeContext(compiled, node, attemptOptions, claimed, written),
      attemptOptions
    );
    const refused = refusalMessage(encoded);
    const commitTarget = parentScope ?? options.operation;

    if (refused !== undefined) {
      for (const root of attemptReadRoots) options.readRoots.add(root);
      for (const diagnostic of attemptDiagnostics) options.report(diagnostic);
      options.report({
        action: 'dropped',
        code: 'markdown-unsupported-node',
        impact: 'lossy',
        message: refused,
        model: options.modelLocation(node),
        nodeType: 'type' in node ? String(node.type) : 'text',
        owner: compiled.owner,
        phase: 'serialize',
        severity: options.lossPolicy === 'allow' ? 'warning' : 'error',
      });

      return undefined;
    }
    if (encoded === undefined) return 'declined';
    commitMarkdownListAudit(attemptScope, commitTarget);
    for (const root of attemptReadRoots) options.readRoots.add(root);
    for (const diagnostic of attemptDiagnostics) options.report(diagnostic);
    const nodes: readonly MdRootContent[] = Array.isArray(encoded)
      ? encoded
      : [encoded as MdRootContent];

    // `encodeAttributes` output claims its properties only where the returned
    // tree keeps it.
    if (written.size > 0) {
      for (const mdNode of nodes) {
        claimWrittenAttributes(mdNode, written, claimed);
      }
    }

    return { claimed, nodes, owner: compiled.owner };
  };

const claimWrittenAttributes = (
  node: unknown,
  written: ReadonlyMap<object, string>,
  claimed: Set<string>
) => {
  if (!node || typeof node !== 'object') return;
  const { attributes, children } = node as {
    attributes?: unknown;
    children?: unknown;
  };

  if (Array.isArray(attributes)) {
    for (const attribute of attributes) {
      const key = written.get(attribute);

      if (key !== undefined) claimed.add(key);
    }
  }
  if (Array.isArray(children)) {
    for (const child of children) {
      claimWrittenAttributes(child, written, claimed);
    }
  }
};

const nodeShape = (
  compiled: CompiledMarkdownNodeMapping,
  state: SerializeMdContext['state']
) =>
  compiled.resolveNode?.(state) ??
  failInvariant('Expected an element mapping.');

/** What a removed callback-less tag leaves behind: its content, if any. */
const decodeDerivedTagContent = (
  tag: MarkdownTagElement,
  content: TagContent,
  marks: MdMarks,
  options: DeserializeMdContext
): Descendant[] => {
  if (content === 'void' || tag.children.length === 0) return [];
  const children = convertChildrenDeserialize(tag.children, marks, options);

  if (content !== 'text') return children;
  const text = toMarkdownCaptionContent(options, children);

  return text && readPlainMarkdownInlineContent(text) !== ''
    ? [
        {
          children: [...text],
          type: getMarkdownParagraphType(options.registry),
        },
      ]
    : [];
};

/** Build a callback-less tag's element from its attributes and content. */
const decodeDerivedTag =
  (compiled: CompiledMarkdownNodeMapping): MarkdownDecoder['decode'] =>
  (node, marks, options) => {
    const tag = node as MarkdownTagElement;
    const { content, owned, type } = nodeShape(compiled, options.state);
    const invalid: string[] = [];
    const properties = decodeMarkdownNodeProperties(
      options.state,
      type,
      owned,
      readMarkdownTagAttributes(tag),
      (attribute) => invalid.push(attribute)
    );
    const missing = owned.find(
      ({ key, required }) => required && !Object.hasOwn(properties, key)
    );

    if (missing && invalid.includes(missing.attribute)) {
      // An unusable required value, such as an unsafe `src`, removes the
      // element but not what it contains.
      if (isScriptAttribute(tag, missing.attribute)) {
        reportScriptAttribute(
          tag,
          missing.attribute,
          `<${tag.name}> has a script "${missing.attribute}" value; the element was removed and its content kept.`,
          options
        );
      } else {
        options.report({
          action: 'unwrapped',
          code: 'markdown-unsupported-node',
          impact: 'lossy',
          message: `<${tag.name}> has an invalid "${missing.attribute}" value; the element was removed and its content kept.`,
          nodeType: tag.name ?? type,
          owner: compiled.owner,
          phase: 'parse',
          severity: options.lossPolicy === 'allow' ? 'warning' : 'error',
          source: options.sourceLocation(tag),
        });
      }

      return decodeDerivedTagContent(tag, content, marks, options);
    }
    if (missing) {
      if (tag.name === 'audio' || tag.name === 'video') return undefined;

      return refuse(
        `<${tag.name}> requires the "${missing.attribute}" attribute.`
      );
    }
    if (invalid.length > 0) {
      const keyByAttribute = new Map(
        owned.map((entry) => [entry.attribute, entry.key] as const)
      );

      for (const attribute of invalid) {
        reportInvalidAttribute(
          compiled,
          tag,
          attribute,
          keyByAttribute.get(attribute) ?? attribute,
          options
        );
      }
    }
    for (const { key, materialized } of owned) {
      if (materialized && !Object.hasOwn(properties, key)) {
        properties[key] = materialized.value;
      }
    }
    if (content === 'void') {
      return tag.children.length > 0
        ? refuse(`<${tag.name}> cannot have content.`)
        : { ...properties, children: [{ text: '' }], type };
    }
    const children = convertChildrenDeserialize(tag.children, marks, options);

    if (content !== 'text') return { ...properties, children, type };
    const text = toMarkdownCaptionContent(options, children);

    return text
      ? { ...properties, children: [...text], type }
      : refuse(`<${tag.name}> content must be one Markdown paragraph.`);
  };

/** Write a callback-less tag: node attributes, content by the content model. */
const encodeDerivedTag =
  (compiled: CompiledMarkdownNodeMapping) =>
  (
    context: MarkdownEncodeContext,
    options: SerializeMdContext
  ): MdRootContent => {
    const name = compiled.mapping.tag ?? failInvariant('Expected a tag.');
    const { content, inline } = nodeShape(compiled, options.state);
    const { node } = context;
    const children = ElementApi.isElement(node) ? node.children : [];
    const attributes = context.encodeNodeAttributes();

    if (inline) {
      return {
        attributes,
        children: content === 'void' ? [] : context.encodePhrasing(children),
        name,
        type: 'mdxJsxTextElement',
      };
    }

    return {
      attributes,
      children:
        content === 'void'
          ? []
          : content === 'flow'
            ? context.encodeFlow(children)
            : context.readPlainInline(children) === ''
              ? []
              : [
                  {
                    children: context.encodePhrasing(children),
                    type: 'paragraph',
                  },
                ],
      name,
      type: 'mdxJsxFlowElement',
    };
  };

/** Run a mark's custom `wrap`; callers report refusal or final decline once per leaf. */
const createMarkWrapper =
  (
    compiled: CompiledMarkdownNodeMapping,
    wrap: NonNullable<ErasedMarkdownNodeMapping['wrap']>
  ): MarkdownMarkEncoder =>
  (node, options) => {
    const key =
      compiled.targetKey ?? failInvariant('Expected a mark target key.');
    const parentScope = options.encodeScope;
    const attemptScope: MarkdownEncodeScope = Object.freeze({
      ...(parentScope ? { parent: parentScope } : {}),
    });
    const attemptReadRoots = new Set<RootKey>();
    const attemptDiagnostics: MarkdownDiagnostic[] = [];
    const attemptOptions: SerializeMdContext = {
      ...options,
      encodeScope: attemptScope,
      readRoots: attemptReadRoots,
      report: (diagnostic) => {
        attemptDiagnostics.push(diagnostic);
      },
    };
    const wrapper = wrap({
      ...createEncodeContext(compiled, node, attemptOptions, new Set()),
      value: (node as Readonly<Record<string, unknown>>)[key],
    });
    const refused = refusalMessage(wrapper);

    if (refused !== undefined) {
      for (const root of attemptReadRoots) options.readRoots.add(root);
      for (const diagnostic of attemptDiagnostics) options.report(diagnostic);

      return { kind: 'refused', message: refused, owner: compiled.owner };
    }
    if (wrapper === undefined) return 'declined';

    commitMarkdownListAudit(attemptScope, parentScope ?? options.operation);
    for (const root of attemptReadRoots) options.readRoots.add(root);
    for (const diagnostic of attemptDiagnostics) options.report(diagnostic);

    const resolvedWrapper = wrapper as MarkdownMarkWrapper;

    if (resolvedWrapper.type === 'mdxJsxTextElement') {
      const tagName = resolvedWrapper.name ?? 'span';

      for (const attr of resolvedWrapper.attributes ?? []) {
        if (
          !attr ||
          typeof attr !== 'object' ||
          !('name' in attr) ||
          typeof attr.name !== 'string' ||
          attr.name.toLowerCase() !== 'style'
        ) {
          continue;
        }

        if (typeof attr.value !== 'string') {
          return {
            kind: 'unsafe',
            message: `Markdown style attribute on <${tagName}> is not safe and was removed.`,
            nodeType: tagName,
          };
        }

        const declarations = readMarkdownStyleDeclarations({
          attributes: [
            { name: 'style', type: 'mdxJsxAttribute', value: attr.value },
          ],
          name: tagName,
          type: 'mdxJsxTextElement',
        } as MarkdownTagElement);
        const unsafeDecl = declarations.find(
          (decl) => !isSafeStyleValue(decl.value)
        );

        if (unsafeDecl || isResourceBearingCss(attr.value)) {
          return {
            kind: 'unsafe',
            message: unsafeDecl
              ? `Markdown style "${unsafeDecl.property}" on <${tagName}> is not safe and was removed.`
              : `Markdown style attribute on <${tagName}> is not safe and was removed.`,
            nodeType: tagName,
          };
        }
      }
    }

    const normalized =
      resolvedWrapper.type === 'mdxJsxTextElement'
        ? {
            ...resolvedWrapper,
            attributes: resolvedWrapper.attributes ?? [],
            children: [],
          }
        : { ...resolvedWrapper, children: [] };

    return { kind: 'node', node: normalized as MdRootContent };
  };

const createTagWrapper =
  (name: string, key: string, style?: string): MarkdownMarkEncoder =>
  (node) => {
    if (style) {
      const value = String((node as Readonly<Record<string, unknown>>)[key]);

      if (!isSafeStyleValue(value)) {
        return {
          kind: 'unsafe',
          message: `Markdown style "${style}" on <${name}> is not safe and was removed.`,
          nodeType: name,
        };
      }

      return {
        kind: 'node',
        node: {
          attributes: [
            {
              name: 'style',
              type: 'mdxJsxAttribute',
              value: `${style}: ${value};`,
            },
          ],
          children: [],
          name,
          type: 'mdxJsxTextElement',
        },
      };
    }

    return {
      kind: 'node',
      node: {
        attributes: [],
        children: [],
        name,
        type: 'mdxJsxTextElement',
      },
    };
  };

const isPresent = (value: unknown) =>
  value !== undefined && value !== null && value !== false;

const markAcceptanceOverlaps = (
  left: MarkdownMarkAcceptance,
  right: MarkdownMarkAcceptance
): boolean => {
  if (left.kind === 'all' || right.kind === 'all') return true;
  if (left.kind === 'nonEmptyString' && right.kind === 'nonEmptyString') {
    return true;
  }
  if (left.kind === 'nonEmptyString' && right.kind === 'exact') {
    return typeof right.value === 'string' && right.value !== '';
  }
  if (right.kind === 'nonEmptyString' && left.kind === 'exact') {
    return typeof left.value === 'string' && left.value !== '';
  }

  return sameValue(
    (left as Readonly<{ kind: 'exact'; value: unknown }>).value,
    (right as Readonly<{ kind: 'exact'; value: unknown }>).value
  );
};

const createMarkWriter = (
  compiled: CompiledMarkdownNodeMapping
): MarkdownMarkWriter | undefined => {
  const { mapping } = compiled;
  const key =
    compiled.targetKey ?? failInvariant('Expected a mark target key.');
  const { owner } = compiled;
  const priority = mapping.priority ?? 0;
  const exactValue = mapping.value ?? true;
  const accepts = (value: unknown) => sameValue(value, exactValue);

  if (mapping.wrap) {
    return {
      acceptance:
        mapping.value === undefined
          ? { kind: 'all' }
          : { kind: 'exact', value: mapping.value },
      accepts:
        mapping.value === undefined
          ? isPresent
          : (value) => sameValue(value, mapping.value),
      canDecline: true,
      kind: 'wrap',
      owner,
      priority,
      wrap: createMarkWrapper(compiled, mapping.wrap),
    };
  }
  if (mapping.node !== undefined) {
    return MARK_CONTAINERS.has(mapping.node)
      ? {
          acceptance: { kind: 'exact', value: exactValue },
          accepts,
          canDecline: false,
          kind: mapping.node as MarkdownMarkWriter['kind'],
          owner,
          priority,
        }
      : undefined;
  }
  if (mapping.tag === undefined) return undefined;

  return {
    acceptance: mapping.style
      ? { kind: 'nonEmptyString' }
      : { kind: 'exact', value: exactValue },
    accepts: mapping.style
      ? (value) => typeof value === 'string' && value !== ''
      : accepts,
    canDecline: false,
    kind: 'wrap',
    owner,
    priority,
    wrap: createTagWrapper(mapping.tag, key, mapping.style),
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

export const compileMarkdownMappings = (
  editor: Editor
): CompiledMarkdownMappings => {
  const owner = getPlateRuntimeOwner(editor);
  const model = getCompiledPlateModel(owner);
  const cached = compiledMarkdownMappingsCache.get(model.revision);

  if (cached) return cached;

  const getFormatContext = createPluginFormatOperationContext(
    owner,
    model,
    getCompiledPlatePluginList(owner)
  );
  const rawContributions = getPlateNodeMappingContributions(owner, 'markdown');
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
    const element = model.contribution.elements?.[compiled.targetType] as
      | Readonly<{ inline?: boolean; void?: unknown }>
      | undefined;

    return element?.inline === true ||
      element?.void === 'inline' ||
      element?.void === 'markable-inline'
      ? 'inline'
      : 'block';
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

    pushDecoder(
      mapping.tag === undefined ? decodeByNode : decodeByTag,
      mapping.tag ?? mapping.node ?? failInvariant('Expected a selector.'),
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
    const type =
      compiled.targetType ?? failInvariant('Expected an element target.');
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
    const key =
      compiled.targetKey ?? failInvariant('Expected a mark target key.');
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
            : () => mapping.value ?? true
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
      cachedClipboardUnwrapTypes ??= getMarkdownClipboardUnwrapTypes(owner);

      return cachedClipboardUnwrapTypes;
    },
    listTypePropertyId:
      model.byName[PLUGINS.list]?.propertyHandles.listType?.id ?? null,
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

  compiledMarkdownMappingsCache.set(model.revision, compiled);

  return compiled;
};

export const registerMarkdownMappings = (
  key: object,
  mappings: CompiledMarkdownMappings
) => {
  compiledMarkdownMappingsByRegistryKey.set(key, mappings);
};

export const getRegisteredMarkdownMappings = (
  key: object
): CompiledMarkdownMappings => {
  const mappings = compiledMarkdownMappingsByRegistryKey.get(key);

  if (!mappings) {
    throw new Error(
      'Markdown mappings were not compiled for this operation schema.'
    );
  }

  return mappings;
};

const refusedTagText = (
  node: MarkdownTagElement,
  marks: MdMarks,
  options: DeserializeMdContext
): Descendant[] => {
  const text = { ...marks, text: serializeUnknownMdxNode(node) };

  return node.type === 'mdxJsxTextElement'
    ? [text]
    : [
        {
          children: [text],
          type: getMarkdownParagraphType(options.registry),
        },
      ];
};

export const getMarkdownDecoders = (
  compiled: CompiledMarkdownMappings,
  node: UnistNode
) =>
  isMdxJsxNode(node)
    ? compiled.decodeByTag.get(node.name ?? '')
    : compiled.decodeByNode.get(node.type);

const isValidFragmentNode = (
  node: Descendant,
  options: DeserializeMdContext
): boolean => {
  try {
    options.state.schema.assertFragment([node]);

    return true;
  } catch {
    return false;
  }
};

const withInlineText = (
  decoded: Descendant[],
  options: DeserializeMdContext
): Descendant[] =>
  decoded.map((item) => {
    if (
      !ElementApi.isElement(item) ||
      item.children.length > 0 ||
      !options.isInline(item)
    ) {
      return item;
    }

    const filled = { ...item, children: [{ text: '' }] };

    return !isValidFragmentNode(item, options) &&
      isValidFragmentNode(filled, options)
      ? filled
      : item;
  });

export const runMarkdownDecoders = (
  decoders: readonly MarkdownDecoder[],
  node: UnistNode,
  marks: MdMarks,
  options: DeserializeMdContext,
  previousSibling: MdRootContent | null = null
): Descendant[] | undefined => {
  if (decoders[0]?.mark) {
    let marked: MdMarks | undefined;
    let strippedUnsafe = false;
    const claimedKeys = new Set<string>();

    for (const decoder of decoders) {
      const key =
        decoder.targetKey ?? failInvariant('Expected a mark target key.');

      if (claimedKeys.has(key)) continue;

      const contribution = decoder.decode(
        node,
        marks,
        options,
        previousSibling
      );

      if (contribution === UNSAFE_MARK_STYLE) {
        claimedKeys.add(key);
        strippedUnsafe = true;
        continue;
      }
      if (contribution === UNRELATED_UNSAFE_STYLE) {
        strippedUnsafe = true;
        continue;
      }

      if (contribution !== undefined) {
        claimedKeys.add(key);
        marked = {
          ...(marked ?? marks),
          [key]: contribution as MdMarks[string],
        };
      }
    }
    if (!marked && !strippedUnsafe) return undefined;
    if ('children' in node && Array.isArray(node.children)) {
      return convertChildrenDeserialize(
        node.children as MdRootContent[],
        marked ?? marks,
        options
      );
    }

    const value =
      'value' in node && typeof node.value === 'string' ? node.value : '';

    return [
      {
        ...marked,
        // CommonMark reads a code span's line endings as spaces, but
        // mdast-util-from-markdown keeps them in `value`.
        text:
          node.type === 'inlineCode' && options.textWire !== false
            ? value.replaceAll(/\r\n?|\n/g, ' ')
            : value,
      },
    ];
  }

  for (const decoder of decoders) {
    const decoded = decoder.decode(node, marks, options, previousSibling);
    const refused = refusalMessage(decoded);

    if (refused !== undefined) {
      options.report({
        action: isMdxJsxNode(node) ? 'replaced' : 'dropped',
        code: 'markdown-unsupported-node',
        impact: 'lossy',
        message: refused,
        nodeType: isMdxJsxNode(node) ? (node.name ?? node.type) : node.type,
        owner: decoder.owner,
        phase: 'parse',
        severity: options.lossPolicy === 'allow' ? 'warning' : 'error',
        source: options.sourceLocation(node),
      });

      return isMdxJsxNode(node) ? refusedTagText(node, marks, options) : [];
    }
    if (decoded !== undefined) {
      return withInlineText(
        Array.isArray(decoded) ? decoded : [decoded as Descendant],
        options
      );
    }
  }

  return undefined;
};
