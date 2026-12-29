import { type Descendant, isElementNode, sameValue } from '../core';
import { isSafeStyleValue } from '../interchange';
import {
  decodeMarkdownNodeProperties,
  readMarkdownTagAttributes,
} from './attributes';
import { createEncodeContext, runEncodeAttempt } from './contexts';
import { convertChildrenDeserialize } from './decode';
import type {
  CompiledMarkdownNodeMapping,
  DeserializeMdContext,
  ErasedMarkdownNodeMapping,
  MarkdownDecoder,
  MarkdownEncodeContext,
  MarkdownMarkAcceptance,
  MarkdownMarkEncoder,
  MarkdownMarkWrapper,
  MarkdownMarkWriter,
  SerializeMdContext,
  TagContent,
} from './mapping-types';
import {
  findUnsafeStyleDeclarations,
  isScriptAttribute,
  MARK_CONTAINERS,
  refuse,
  reportInvalidAttribute,
  reportScriptAttribute,
} from './mappings';
import type { RootContent as MdRootContent } from './mdast';
import {
  encodeMarkdownParagraph,
  getMarkdownParagraphType,
  readPlainMarkdownInlineContent,
  toMarkdownCaptionContent,
} from './paragraphs';
import type { MarkdownTagElement } from './rules/tags';
import type { MarkdownMarks as MdMarks } from './types';

const nodeShape = (
  compiled: CompiledMarkdownNodeMapping,
  state: SerializeMdContext['state']
) => {
  const shape = compiled.resolveNode?.(state);
  if (!shape) throw new Error('Expected an element mapping.');
  return shape;
};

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
export const decodeDerivedTag =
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

    // Tags on lines of their own hold a paragraph, whose text is that of the element.
    if (
      content === 'flow' ||
      (content === 'phrasing' && tag.type === 'mdxJsxTextElement')
    ) {
      return { ...properties, children, type };
    }
    const text = toMarkdownCaptionContent(options, children);

    return text
      ? { ...properties, children: [...text], type }
      : refuse(`<${tag.name}> content must be one Markdown paragraph.`);
  };

/** Whether reading this tag without content gives the same element again. */
const isFilledBySchema = (
  node: Descendant,
  { mdx, state }: SerializeMdContext
): boolean => {
  if (!mdx || !isElementNode(node) || node.children.length !== 1) return false;
  const [only] = node.children;

  return (
    isElementNode(only) &&
    only.children.length === 1 &&
    'text' in only.children[0] &&
    !only.children[0].text &&
    sameValue(state.schema.fitBlock({ ...node, children: [] }), node)
  );
};

/** Write a callback-less tag: node attributes, content by the content model. */
export const encodeDerivedTag =
  (compiled: CompiledMarkdownNodeMapping) =>
  (
    context: MarkdownEncodeContext,
    options: SerializeMdContext
  ): MdRootContent => {
    const name = compiled.mapping.tag;
    if (!name) throw new Error('Expected a tag.');
    const { content, inline } = nodeShape(compiled, options.state);
    const { node } = context;
    const children = isElementNode(node) ? node.children : [];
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
        content === 'void' || isFilledBySchema(node, options)
          ? []
          : content === 'flow'
            ? context.encodeFlow(children)
            : context.readPlainInline(children) === ''
              ? []
              : options.mdx && isElementNode(node)
                ? [encodeMarkdownParagraph(node, options)]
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
    const key = compiled.targetKey;
    if (!key) throw new Error('Expected a mark target key.');
    const attempt = runEncodeAttempt(options, (attemptOptions) =>
      wrap({
        ...createEncodeContext(compiled, node, attemptOptions, new Set()),
        value: (node as Readonly<Record<string, unknown>>)[key],
      })
    );

    if (attempt.kind === 'refused') {
      return {
        kind: 'refused',
        message: attempt.message,
        owner: compiled.owner,
      };
    }
    if (attempt.kind === 'declined') return 'declined';

    const resolvedWrapper = attempt.value as MarkdownMarkWrapper;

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

        const scanned = findUnsafeStyleDeclarations(attr.value, tagName);

        if (scanned.hasAnyUnsafe) {
          return {
            kind: 'unsafe',
            message:
              scanned.unsafeMessages[0] ??
              `Markdown style attribute on <${tagName}> is not safe and was removed.`,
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

export const markAcceptanceOverlaps = (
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

export const createMarkWriter = (
  compiled: CompiledMarkdownNodeMapping
): MarkdownMarkWriter | undefined => {
  const { mapping } = compiled;
  const key = compiled.targetKey;
  if (!key) throw new Error('Expected a mark target key.');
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
