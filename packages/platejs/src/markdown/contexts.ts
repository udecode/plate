import { type Descendant, isElementNode, type RootKey } from '../core';
import {
  decodeMarkdownNodeProperties,
  encodeMarkdownNodeAttributes,
  encodeMarkdownTagAttributes,
  readMarkdownTagAttributes,
  reportLostAttributes,
} from './attributes';
import { convertChildrenDeserialize } from './decode';
import {
  commitMarkdownListAudit,
  convertNodesSerialize,
  getMarkdownStructureKeys,
  isMdFlowContent,
  isMdPhrasingContent,
} from './encode';
import type {
  CompiledMarkdownMappings,
  CompiledMarkdownNodeMapping,
  DeserializeMdContext,
  MarkdownDecodeContext,
  MarkdownDecoder,
  MarkdownEncodeContext,
  MarkdownEncoder,
  MarkdownEncodeResult,
  MarkdownEncodeScope,
  MarkdownMappingDiagnosticInput,
  MarkdownOmittedPropertyInput,
  SerializeMdContext,
} from './mapping-types';
import {
  isScriptAttribute,
  refusalMessage,
  refuse,
  reportInvalidAttribute,
  UNRELATED_UNSAFE_STYLE,
  UNSAFE_MARK_STYLE,
} from './mappings';
import type { RootContent as MdRootContent, UnistNode } from './mdast';
import {
  getMarkdownParagraphType,
  isMdxJsxNode,
  readPlainMarkdownInlineContent,
  serializeUnknownMdxNode,
  toMarkdownCaptionContent,
} from './paragraphs';
import { decodeMarkdownLine, encodeMarkdownLine } from './rules/lines';
import type { MarkdownTagElement } from './rules/tags';
import type { MarkdownDiagnostic, MarkdownMarks as MdMarks } from './types';

const mappingDiagnostic = (
  compiled: CompiledMarkdownNodeMapping,
  diagnostic: MarkdownMappingDiagnosticInput | MarkdownOmittedPropertyInput,
  phase: 'parse' | 'serialize',
  lossPolicy: 'allow' | 'reject'
) => {
  if ('key' in diagnostic) {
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

export const createEncodeContext = (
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
      const root = isElementNode(node)
        ? options.state.schema.getElementContentRoots(node)[slot]
        : undefined;

      if (root === undefined) {
        throw new Error(
          `Markdown node mapping "${compiled.owner}" read content root slot "${slot}", which its node does not own.`
        );
      }
      options.readRoots.add(root);

      const { roots } = options.document;
      return roots && Object.hasOwn(roots, root) ? (roots[root] ?? []) : [];
    },
    document: options.document,
    encode: (children) => convertNodesSerialize(children, options),
    encodeAttributes: (properties) =>
      Object.entries(properties).flatMap(([key, value]) => {
        const attributes = encodeMarkdownTagAttributes(
          options,
          'type' in node && typeof node.type === 'string' ? node.type : null,
          { [key]: value },
          compiled.aliases
        );

        for (const attribute of attributes) written.set(attribute, key);

        return attributes;
      }),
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
      encodeMarkdownLine(convertNodesSerialize(children, options), report, {
        mdx: options.mdx,
        textWire: options.textWire !== false,
      }),
    encodeNodeAttributes: () => {
      const shape = compiled.resolveNode?.(options.state);

      if (!shape) return [];
      const { attributes, represented } = encodeMarkdownNodeAttributes(
        options,
        shape.type,
        shape.owned,
        node,
        getMarkdownStructureKeys(options, node)
      );

      for (const key of represented) claimed.add(key);

      return attributes;
    },
    encodePhrasing: (children) => {
      const fallbackNode =
        isElementNode(node) &&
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
    node,
    path: (() => {
      const p = options.modelLocation(node)?.path;
      if (!p) {
        throw new Error('Markdown encode node is missing its model path.');
      }
      return p;
    })(),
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
    root: options.modelLocation(node)?.root ?? 'main',
  };
};

type EncodeAttemptResult<T> =
  | Readonly<{ kind: 'declined' }>
  | Readonly<{ kind: 'refused'; message: string }>
  | Readonly<{ kind: 'value'; value: T }>;

export const runEncodeAttempt = <T>(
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

export const unknownTagToFallbackNodes = (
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

const hasMark = (nodes: readonly Descendant[], key: string): boolean =>
  nodes.some((node) =>
    isElementNode(node) ? hasMark(node.children, key) : Object.hasOwn(node, key)
  );

/**
 * An inline element without text keeps the marks around it on an empty one, as a
 * mention does.
 */
const withMarks = (
  decoded: Descendant[],
  marks: MdMarks,
  options: DeserializeMdContext,
  { owner }: MarkdownDecoder,
  node: UnistNode
): Descendant[] =>
  decoded.map((item) => {
    if (!isElementNode(item)) return item;
    const isInline = options.isInline(item);
    const [only, more] = item.children;
    const lost = Object.keys(marks).filter(
      (key) => marks[key] && !hasMark(item.children, key)
    );

    if (lost.length > 0) {
      const isBare = !more && (!only || (!isElementNode(only) && !only.text));
      const marked = { ...item, children: [{ ...marks, ...only, text: '' }] };

      if (isInline && isBare && isValidFragmentNode(marked, options)) {
        return marked;
      }
      const isJsx = options.mdx && isMdxJsxNode(node);

      for (const key of lost) {
        const loss = {
          impact: 'lossy',
          message: `Markdown mark "${key}" was omitted from "${item.type}", which takes no marks.`,
          owner,
          phase: 'parse',
          source: options.sourceLocation(node),
        } as const;

        options.report(
          isJsx
            ? {
                ...loss,
                action: 'unwrapped',
                code: 'markdown-unsupported-node',
                nodeType: node.name ?? '',
                severity: options.lossPolicy === 'allow' ? 'warning' : 'error',
              }
            : {
                ...loss,
                code: 'markdown-property-omitted',
                key,
                reason: 'unsupported',
                severity: 'warning',
              }
        );
      }
    }
    if (only || !isInline) return item;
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
  previousSibling: MdRootContent | null = null,
  convertChildren?: (
    nodes: MdRootContent[],
    childMarks: MdMarks,
    childOptions: DeserializeMdContext
  ) => Descendant[]
): Descendant[] | undefined => {
  if (decoders[0]?.mark) {
    let marked: MdMarks | undefined;
    let strippedUnsafe = false;
    const claimedKeys = new Set<string>();

    for (const decoder of decoders) {
      const key = decoder.targetKey;
      if (!key) throw new Error('Expected a mark target key.');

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
    if (isMdxJsxNode(node)) reportLostAttributes(node, options);
    if ('children' in node && Array.isArray(node.children)) {
      if (!convertChildren) {
        throw new Error('Expected convertChildren callback for mark decoder.');
      }

      return convertChildren(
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

      return isMdxJsxNode(node)
        ? unknownTagToFallbackNodes(node, marks, options)
        : [];
    }
    if (decoded !== undefined) {
      if (isMdxJsxNode(node)) reportLostAttributes(node, options);

      return withMarks(
        Array.isArray(decoded) ? decoded : [decoded as Descendant],
        marks,
        options,
        decoder,
        node
      );
    }
  }

  return undefined;
};
