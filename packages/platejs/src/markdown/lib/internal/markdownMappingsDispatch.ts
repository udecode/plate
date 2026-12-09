import type { Node as UnistNode } from 'unist';

import { type Descendant, ElementApi } from '../../../core';
import { failInvariant } from '../../../internal/failInvariant';
import { getMarkdownParagraphType } from '../../../internal/plugin/markdownParagraph';
import type { MdRootContent } from '../mdast';
import type { DeserializeMdContext, MdMarks } from '../types';
import { isMdxJsxNode, serializeUnknownMdxNode } from './markdownDocument';
import {
  type CompiledMarkdownMappings,
  type MarkdownDecoder,
  refusalMessage,
  UNRELATED_UNSAFE_STYLE,
  UNSAFE_MARK_STYLE,
} from './markdownMappingsValidate';
import type { MarkdownTagElement } from './markdownTags';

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
      if (!convertChildren) {
        failInvariant('Expected convertChildren callback for mark decoder.');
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
