import { sameValue } from '../core';
import { findTopLevelCssColon, splitCssDeclarations } from '../interchange';
import type { MarkdownHostState, MarkdownPropertyValueSpec } from './host';
import type { DeserializeMdContext, SerializeMdContext } from './mapping-types';
import type { MdxJsxAttribute } from './mdast';
import type { MarkdownTagElement } from './rules/tags';

/**
 * The Markdown wire form of tag attributes. The schema property kind selects
 * the rule; the schema still validates the decoded value.
 */
type PropertyDescriptor = MarkdownPropertyValueSpec &
  Readonly<{
    item?: PropertyDescriptor;
    values?: readonly string[];
  }>;

type MarkdownTagAttributes = Readonly<Record<string, string | true>>;

/** The names that a decoder read from a tag, and those whose type it changed. */
type TagRead = Readonly<{ converted: Set<string>; names: Set<string> }>;

const reads = new WeakMap<MarkdownTagElement, TagRead>();
/** The attributes of each record that are data instead of text. */
const literals = new WeakMap<
  MarkdownTagAttributes,
  Readonly<{ data: ReadonlyMap<string, unknown>; read: TagRead }>
>();

/** Throws for a number that `JSON.stringify` writes as another value. */
const readJson = (source: string): unknown =>
  JSON.parse(source, (_, value: unknown) => {
    if (
      typeof value === 'number' &&
      (!Number.isFinite(value) || Object.is(value, -0))
    ) {
      throw new RangeError(source);
    }

    return value;
  });

/** The value of an expression that is plain data, or null when it is a program. */
const literalIn = (source: string): Readonly<{ value: unknown }> | null => {
  const text = source.trim();
  const quoted = /^'([^'\\\n]*)'$|^`((?:[^`\\$]|\$(?!\{))*)`$/.exec(text);

  if (quoted) return { value: quoted[1] ?? quoted[2] };
  try {
    return { value: readJson(text) };
  } catch {
    return null;
  }
};

const NUMBER = /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

const INVALID = Symbol('invalid');

const isValidValue = (
  descriptor: PropertyDescriptor,
  value: unknown
): boolean => {
  const validKind = (() => {
    switch (descriptor.kind) {
      case 'boolean': {
        return typeof value === 'boolean';
      }
      case 'enum': {
        return (
          typeof value === 'string' &&
          descriptor.values?.includes(value) === true
        );
      }
      case 'number': {
        return typeof value === 'number' && Number.isFinite(value);
      }
      case 'set': {
        const { item } = descriptor;

        return (
          Array.isArray(value) &&
          item !== undefined &&
          value.every((entry) => isValidValue(item, entry))
        );
      }
      case 'string': {
        return typeof value === 'string';
      }
      default: {
        return true;
      }
    }
  })();

  return validKind && (!descriptor.validate || descriptor.validate(value));
};

const decodeValue = (
  descriptor: PropertyDescriptor,
  raw: string | true
): unknown => {
  const value = (() => {
    switch (descriptor.kind) {
      case 'boolean': {
        if (raw === true || raw === 'true') return true;

        return raw === 'false' ? false : INVALID;
      }
      case 'enum': {
        return raw !== true && descriptor.values?.includes(raw) ? raw : INVALID;
      }
      case 'json': {
        if (raw === true) return true;
        try {
          return readJson(raw);
        } catch {
          // JSON properties accept strings, written raw (`width="80%"`).
          return raw;
        }
      }
      case 'number': {
        if (raw === true || !NUMBER.test(raw)) return INVALID;
        const parsed = Number(raw);

        return Number.isFinite(parsed) ? parsed : INVALID;
      }
      case 'set': {
        if (raw === true) return INVALID;
        try {
          const parsed = readJson(raw);

          return Array.isArray(parsed) ? parsed : INVALID;
        } catch {
          return INVALID;
        }
      }
      default: {
        return raw === true ? '' : raw;
      }
    }
  })();

  return value === INVALID || !isValidValue(descriptor, value)
    ? INVALID
    : value;
};

const encodeJsonValue = (value: unknown): string | undefined => {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') return JSON.stringify(value);

  try {
    JSON.parse(value);

    return JSON.stringify(value);
  } catch {
    return value;
  }
};

const encodeValue = (
  descriptor: PropertyDescriptor | undefined,
  value: unknown
): string | null | undefined => {
  if (descriptor?.kind === 'json') return encodeJsonValue(value);
  if (descriptor?.kind === 'set') {
    return value === undefined ? undefined : JSON.stringify(value);
  }
  if (value === undefined || value === null) return undefined;
  if (value === true) return null;
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  if (Array.isArray(value)) {
    return JSON.stringify(
      [...value].sort((a, b) => {
        const left = String(a);
        const right = String(b);
        return left < right ? -1 : left > right ? 1 : 0;
      })
    );
  }

  return JSON.stringify(value);
};

const describe = (
  state: MarkdownHostState,
  type: string | null,
  key: string
): PropertyDescriptor | undefined => {
  if (!type) return undefined;

  return state.schema.property({ key, placement: 'element', type })?.value;
};

/**
 * Raw attribute values. The tokenizer already decoded character references, and
 * an expression gives its data or else its source.
 */
export const readMarkdownTagAttributes = (
  tag: MarkdownTagElement
): MarkdownTagAttributes => {
  const attributes: Record<string, string | true> = {};
  const data = new Map<string, unknown>();
  const read = reads.get(tag) ?? { converted: new Set(), names: new Set() };

  reads.set(tag, read);
  for (const attribute of tag.attributes) {
    if (attribute.type !== 'mdxJsxAttribute') continue;
    const { name, value } = attribute;
    const isCode = typeof value === 'object' && value !== null;
    const literal = isCode ? literalIn(value.value) : null;
    const text = isCode
      ? typeof literal?.value === 'string'
        ? literal.value
        : value.value
      : (value ?? true);

    data.delete(name);
    if (literal || text === true) {
      data.set(name, literal ? literal.value : text);
    }
    Object.defineProperty(attributes, name, {
      configurable: true,
      enumerable: true,
      get: () => {
        read.names.add(name);

        return text;
      },
    });
  }
  literals.set(attributes, { data, read });

  return attributes;
};

/** Reports what a tag says that its node has no place for, once a decoder took it. */
export const reportLostAttributes = (
  tag: MarkdownTagElement,
  { lossPolicy, mdx, report, sourceLocation }: DeserializeMdContext
): void => {
  const read = reads.get(tag);

  // Without a read, the decoder of the plugin looks at the tag itself.
  if (!read) return;
  for (const attribute of tag.attributes) {
    const { type, value } = attribute;
    const isSpread = type === 'mdxJsxExpressionAttribute';
    const isRead = !isSpread && read.names.has(attribute.name);
    const isKept = isRead && !read.converted.has(attribute.name);
    const isProgram =
      isSpread ||
      (typeof value === 'object' && value !== null && !literalIn(value.value));

    if (!isProgram && (isKept || !mdx)) continue;
    const name = isSpread ? `{${value}}` : attribute.name;

    report({
      action: isRead ? 'replaced' : 'dropped',
      code: 'markdown-unsupported-node',
      impact: 'lossy',
      message: `Markdown attribute "${name}" on <${tag.name}> ${
        isRead
          ? isProgram
            ? 'is a program and was kept as text.'
            : 'has another type in the document and was converted.'
          : 'has no place in the document and was dropped.'
      }`,
      nodeType:
        isProgram && !isSpread ? 'mdxJsxAttributeValueExpression' : type,
      owner: 'markdown',
      phase: 'parse',
      severity: lossPolicy === 'allow' ? 'warning' : 'error',
      source: sourceLocation(tag),
    });
  }
};

/** An encoded value as MDX writes it: text in quotes, and other data in braces. */
const toAttributeValue = (
  encoded: string | null,
  value: unknown,
  mdx: boolean
): MdxJsxAttribute['value'] =>
  mdx && encoded !== null && encoded !== value
    ? { type: 'mdxJsxAttributeValueExpression', value: encoded }
    : encoded;

type MarkdownStyleDeclaration = Readonly<{
  property: string;
  value: string;
}>;

/** Parse all top-level CSS declarations from a tag's `style` attribute. */
export const readMarkdownStyleDeclarations = (
  tag: MarkdownTagElement
): readonly MarkdownStyleDeclaration[] => {
  const { style } = readMarkdownTagAttributes(tag);

  if (typeof style !== 'string') return [];

  const declarations: MarkdownStyleDeclaration[] = [];

  for (const declaration of splitCssDeclarations(style)) {
    const separator = findTopLevelCssColon(declaration);

    if (separator === -1) continue;

    const property = declaration.slice(0, separator).trim().toLowerCase();
    const value = declaration.slice(separator + 1).trim();

    if (property && value) {
      declarations.push({ property, value });
    }
  }

  return declarations;
};

const isElidedDefault = (
  descriptor: PropertyDescriptor | undefined,
  value: unknown
) => descriptor?.omitDefault === true && sameValue(descriptor.default, value);

/**
 * Encode property values as tag attributes; defaults follow `omitDefault`.
 * `aliases` maps a property key to the attribute name it is written as.
 */
export const encodeMarkdownTagAttributes = (
  { mdx, state }: Pick<SerializeMdContext, 'mdx' | 'state'>,
  type: string | null,
  properties: Readonly<Record<string, unknown>>,
  aliases?: ReadonlyMap<string, string>
): MdxJsxAttribute[] =>
  Object.entries(properties).flatMap(([key, value]): MdxJsxAttribute[] => {
    const descriptor = describe(state, type, key);

    if (isElidedDefault(descriptor, value)) return [];
    const encoded = encodeValue(descriptor, value);

    return encoded === undefined
      ? []
      : [
          {
            name: aliases?.get(key) ?? key,
            type: 'mdxJsxAttribute',
            value: toAttributeValue(encoded, value, mdx),
          },
        ];
  });

/** An owned property and the attribute name it is written as. */
export type MarkdownOwnedAttribute = Readonly<{
  attribute: string;
  key: string;
}>;

const isNodeProperty = (
  state: MarkdownHostState,
  type: string,
  key: string
) => {
  const property = state.schema.property({ key, placement: 'element', type });

  return !!property && property.role !== 'metadata';
};

/**
 * Decode a tag's properties: owned properties from their attribute names, and
 * other plugins' non-metadata properties of `type` from their keys. Malformed
 * values are reported through `omit` and left out.
 */
export const decodeMarkdownNodeProperties = (
  state: MarkdownHostState,
  type: string,
  owned: readonly MarkdownOwnedAttribute[],
  attributes: MarkdownTagAttributes,
  omit: (attribute: string) => void
): Record<string, unknown> => {
  const properties: Record<string, unknown> = {};
  const ownedNames = new Set(
    owned.flatMap(({ attribute, key }) => [attribute, key])
  );
  const read = (attribute: string, key: string) => {
    const raw = attributes[attribute];
    const descriptor = describe(state, type, key);

    if (raw === undefined || !descriptor) return;
    const literal = literals.get(attributes);
    const hasData = literal?.data.has(attribute);
    const typed = literal?.data.get(attribute);
    const value =
      hasData && isValidValue(descriptor, typed)
        ? typed
        : decodeValue(descriptor, raw);

    if (value === INVALID) {
      omit(attribute);

      return;
    }
    if (hasData && value !== typed) literal?.read.converted.add(attribute);
    properties[key] = value;
  };

  for (const { attribute, key } of owned) read(attribute, key);
  for (const attribute of Object.keys(attributes)) {
    if (!ownedNames.has(attribute) && isNodeProperty(state, type, attribute)) {
      read(attribute, attribute);
    }
  }

  return properties;
};

/**
 * Encode a node's properties as tag attributes: owned properties first under
 * their attribute names, then other plugins' non-metadata properties by key,
 * except `excluded` ones that the enclosing Markdown structure represents.
 * `represented` lists the keys the output carries, including defaults it
 * elides because `omitDefault` restores them.
 */
export const encodeMarkdownNodeAttributes = (
  { mdx, state }: Pick<SerializeMdContext, 'mdx' | 'state'>,
  type: string,
  owned: readonly MarkdownOwnedAttribute[],
  node: Readonly<Record<string, unknown>>,
  excluded: ReadonlySet<string>
): Readonly<{ attributes: MdxJsxAttribute[]; represented: string[] }> => {
  const attributes: MdxJsxAttribute[] = [];
  const represented: string[] = [];
  const ownedNames = new Set(
    owned.flatMap(({ attribute, key }) => [attribute, key])
  );
  const write = (attribute: string, key: string) => {
    const value = node[key];

    if (value === undefined || excluded.has(key)) return;
    const descriptor = describe(state, type, key);

    if (isElidedDefault(descriptor, value)) {
      represented.push(key);
      return;
    }
    const encoded = encodeValue(descriptor, value);

    if (encoded === undefined) return;
    attributes.push({
      name: attribute,
      type: 'mdxJsxAttribute',
      value: toAttributeValue(encoded, value, mdx),
    });
    represented.push(key);
  };

  for (const { attribute, key } of owned) write(attribute, key);
  for (const key of Object.keys(node).sort()) {
    if (
      key !== 'children' &&
      key !== 'type' &&
      !ownedNames.has(key) &&
      isNodeProperty(state, type, key)
    ) {
      write(key, key);
    }
  }

  return { attributes, represented };
};

const activePreservedStack: Array<ReadonlyMap<object, ReadonlySet<string>>> =
  [];

/**
 * Scope preserved descendant properties to an enclosing synchronous Markdown
 * `encode(...)` call (for example, uniform column `textAlign` serialized via
 * GFM `table.align`) so child omission accounting does not report a false loss.
 */
export const withPreservedMarkdownProperties = <T>(
  nodes: readonly object[],
  key: string,
  run: () => T
): T => {
  if (nodes.length === 0) return run();

  const keys = new Set([key]);
  const map = new Map<object, ReadonlySet<string>>();

  for (const node of nodes) {
    map.set(node, keys);
  }
  activePreservedStack.push(map);
  try {
    return run();
  } finally {
    activePreservedStack.pop();
  }
};

export const isMarkdownPropertyPreserved = (
  node: object,
  key: string
): boolean => {
  for (let i = activePreservedStack.length - 1; i >= 0; i -= 1) {
    if (activePreservedStack[i]?.get(node)?.has(key)) return true;
  }

  return false;
};
