import {
  isResourceBearingCss,
  isSafeStyleValue,
  isScriptUrl,
} from '../../../interchange';
import type { DeserializeMdContext } from './conversionTypes';
import {
  readMarkdownStyleDeclarations,
  readMarkdownTagAttributes,
} from './markdownAttributes';
import type {
  CompiledMarkdownMappings,
  CompiledMarkdownNodeMapping,
  ErasedMarkdownNodeMapping,
  MarkdownMappingContribution as NodeMappingContribution,
  MarkdownRefusal,
} from './markdownNodeMapping';
import { MARKDOWN_TAG_NAME, type MarkdownTagElement } from './markdownTags';

export type {
  CompiledMarkdownMappings,
  CompiledMarkdownNodeMapping,
  ErasedMarkdownNodeMapping,
  MarkdownDecoder,
  MarkdownEncoded,
  MarkdownEncoder,
  MarkdownEncodeResult,
  MarkdownMarkAcceptance,
  MarkdownMarkEncoder,
  MarkdownMarkWriter,
  NodeShape,
  TagContent,
} from './markdownNodeMapping';

export const UNSAFE_MARK_STYLE = Symbol('unsafe-mark-style');
export const UNRELATED_UNSAFE_STYLE = Symbol('unrelated-unsafe-style');

export type ScannedTagStyles = Readonly<{
  hasAnyUnsafe: boolean;
  safeValues: ReadonlyMap<string, string>;
  unsafeProperties: ReadonlySet<string>;
}>;

export type UnsafeStyleScan = ScannedTagStyles &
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

export const scanMarkdownTagStyles = (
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
