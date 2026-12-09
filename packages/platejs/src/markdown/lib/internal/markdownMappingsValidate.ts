import type { Node as UnistNode } from 'unist';

import type {
  Descendant,
  MarkdownDecodeContext,
  MarkdownEncodeContext,
  MarkdownMarkWrapper,
  MarkdownRefusal,
} from '../../../core';
import type { NodeMappingContribution } from '../../../internal/plugin/collectPlateNodeMappings';
import type { createPluginFormatOperationContext } from '../../../internal/plugin/pluginFormatOperation';
import { isScriptUrl } from '../../../internal/utils/urlPolicy';
import type { AnyBasePlugin } from '../../../lib/plugin';
import {
  isResourceBearingCss,
  isSafeStyleValue,
} from '../../../lib/plugins/html/cssSafety.internal';
import type { MdRootContent } from '../mdast';
import type {
  DeserializeMdContext,
  MdMarks,
  SerializeMdContext,
} from '../types';
import {
  type MarkdownOwnedAttribute,
  readMarkdownStyleDeclarations,
  readMarkdownTagAttributes,
} from './markdownAttributes';
import {
  MARKDOWN_TAG_NAME,
  type MarkdownTagElement,
  type MarkdownTagRegistry,
} from './markdownTags';

type BivariantCallback<TArgs extends readonly unknown[], TResult> = {
  bivarianceHack(...args: TArgs): TResult;
}['bivarianceHack'];

export type MarkdownEncodeResult =
  | MdRootContent
  | readonly MdRootContent[]
  | MarkdownRefusal
  | undefined;

export type ErasedMarkdownNodeMapping = Readonly<{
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

export type CompiledMarkdownNodeMapping = Readonly<{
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

export type TagContent = 'flow' | 'phrasing' | 'text' | 'void';

type NodeShapeProperty = MarkdownOwnedAttribute &
  Readonly<{
    /** Construction materializes this default when the attribute is absent. */
    materialized?: Readonly<{ value: unknown }>;
    required: boolean;
  }>;

export type NodeShape = Readonly<{
  content: TagContent;
  inline: boolean;
  owned: readonly NodeShapeProperty[];
  type: string;
}>;

/** One decoder on a selector: a feature mapping or a built-in. */
export type MarkdownDecoder = Readonly<{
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

export type MarkdownEncoder = (
  node: Descendant,
  options: SerializeMdContext
) => MarkdownEncoded | 'declined' | undefined;

export const UNSAFE_MARK_STYLE = Symbol('unsafe-mark-style');
export const UNRELATED_UNSAFE_STYLE = Symbol('unrelated-unsafe-style');

export type ScannedTagStyles = Readonly<{
  hasAnyUnsafe: boolean;
  safeValues: ReadonlyMap<string, string>;
  unsafeProperties: ReadonlySet<string>;
}>;

const scannedTagStyleCache = new WeakMap<object, ScannedTagStyles>();

export const scanMarkdownTagStyles = (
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

export type MarkdownMarkEncoder = (
  node: Descendant,
  options: SerializeMdContext
) => MarkdownMarkWrapResult;

export type MarkdownMarkAcceptance =
  | Readonly<{ kind: 'all' }>
  | Readonly<{ kind: 'exact'; value: unknown }>
  | Readonly<{ kind: 'nonEmptyString' }>;

/**
 * How a mark value is written. Standard containers wrap the encoded text,
 * `inlineCode` turns the innermost text into code, and `wrap` writes a tag.
 */
export type MarkdownMarkWriter = Readonly<{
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
export const MARK_CONTAINERS: ReadonlySet<string> = new Set([
  'delete',
  'emphasis',
  'inlineCode',
  'strong',
]);
// Writing order among containers: inline code converts the innermost text.
export const MARK_CONTAINER_ORDER: readonly string[] = [
  'emphasis',
  'strong',
  'delete',
  'inlineCode',
];

const ATTRIBUTE_NAME = /^[A-Za-z_:][\w:.-]*$/;
const CSS_PROPERTY = /^-?[a-z][a-z0-9-]*$/;

// The persisted block-identity wrapper; compatible reads only.
export const BLOCK_ID_TAG = 'block';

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
export const compiledMarkdownMappingsCache = new WeakMap<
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

export const compiledMarkdownMappingsByRegistryKey = new WeakMap<
  object,
  CompiledMarkdownMappings
>();

export const compareMappings = (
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

export const validateMapping = (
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

export const refuse = (message: string): MarkdownRefusal => {
  const refusal = Object.freeze({ message });

  refusals.add(refusal);

  return refusal as unknown as MarkdownRefusal;
};

export const refusalMessage = (value: unknown): string | undefined =>
  typeof value === 'object' && value !== null && refusals.has(value)
    ? (value as { message: string }).message
    : undefined;

export const sameValue = (left: unknown, right: unknown) =>
  left === right || JSON.stringify(left) === JSON.stringify(right);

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

export const getMarkdownStructureKeys = (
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
