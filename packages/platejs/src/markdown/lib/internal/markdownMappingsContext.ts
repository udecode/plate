import type { Node as UnistNode } from 'unist';

import {
  type Descendant,
  ElementApi,
  type MarkdownDecodeContext,
  type MarkdownEncodeContext,
  type MarkdownMarkWrapper,
} from '../../../core';
import { readNamedRootChildren, type RootKey } from '../../../facade';
import { failInvariant } from '../../../internal/failInvariant';
import { getMarkdownParagraphType } from '../../../internal/plugin/markdownParagraph';
import { createPluginFormatModelView } from '../../../internal/plugin/pluginFormatOperation';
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
  readMarkdownStyleDeclarations,
  readMarkdownTagAttributes,
} from './markdownAttributes';
import {
  isMdxJsxNode,
  readPlainMarkdownInlineContent,
  toMarkdownCaptionContent,
} from './markdownDocument';
import { decodeMarkdownLine, encodeMarkdownLine } from './markdownLine';
import {
  type CompiledMarkdownNodeMapping,
  type ErasedMarkdownNodeMapping,
  getMarkdownStructureKeys,
  isScriptAttribute,
  MARK_CONTAINERS,
  type MarkdownDecoder,
  type MarkdownEncodeResult,
  type MarkdownEncoder,
  type MarkdownMarkAcceptance,
  type MarkdownMarkEncoder,
  type MarkdownMarkWriter,
  type NodeShape,
  refusalMessage,
  refuse,
  reportInvalidAttribute,
  reportScriptAttribute,
  sameValue,
  type TagContent,
} from './markdownMappingsValidate';
import type { MarkdownTagElement } from './markdownTags';

/**
 * The schema shape of an element target, resolved once per editor: content
 * kind from the element's content model, and the owner's own non-metadata
 * properties with their attribute names.
 */
export const createNodeResolver = (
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

export const createDecodeContext = (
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

type EncodeAttemptResult<T> =
  | Readonly<{ kind: 'declined' }>
  | Readonly<{ kind: 'refused'; message: string }>
  | Readonly<{ kind: 'value'; value: T }>;

const runEncodeAttempt = <T>(
  options: SerializeMdContext,
  run: (attemptOptions: SerializeMdContext) => T | undefined
): EncodeAttemptResult<T> => {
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
  const result = run(attemptOptions);
  const refused = refusalMessage(result);

  if (refused !== undefined) {
    for (const root of attemptReadRoots) options.readRoots.add(root);
    for (const diagnostic of attemptDiagnostics) options.report(diagnostic);

    return { kind: 'refused', message: refused };
  }
  if (result === undefined) return { kind: 'declined' };

  commitMarkdownListAudit(attemptScope, parentScope ?? options.operation);
  for (const root of attemptReadRoots) options.readRoots.add(root);
  for (const diagnostic of attemptDiagnostics) options.report(diagnostic);

  return { kind: 'value', value: result };
};

/**
 * Run an element encoder. Claims made with `preserve` count only when the
 * encoder returns output.
 */
export const createEncoder =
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
    const attempt = runEncodeAttempt(options, (attemptOptions) =>
      encode(
        createEncodeContext(compiled, node, attemptOptions, claimed, written),
        attemptOptions
      )
    );

    if (attempt.kind === 'refused') {
      options.report({
        action: 'dropped',
        code: 'markdown-unsupported-node',
        impact: 'lossy',
        message: attempt.message,
        model: options.modelLocation(node),
        nodeType: 'type' in node ? String(node.type) : 'text',
        owner: compiled.owner,
        phase: 'serialize',
        severity: options.lossPolicy === 'allow' ? 'warning' : 'error',
      });

      return undefined;
    }
    if (attempt.kind === 'declined') return 'declined';
    const nodes: readonly MdRootContent[] = Array.isArray(attempt.value)
      ? attempt.value
      : [attempt.value as MdRootContent];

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

    if (content !== 'text') return { ...properties, children, type };
    const text = toMarkdownCaptionContent(options, children);

    return text
      ? { ...properties, children: [...text], type }
      : refuse(`<${tag.name}> content must be one Markdown paragraph.`);
  };

/** Write a callback-less tag: node attributes, content by the content model. */
export const encodeDerivedTag =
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
