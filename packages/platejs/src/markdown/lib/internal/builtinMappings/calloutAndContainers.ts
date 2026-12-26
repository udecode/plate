import {
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
} from '../../../../core';
import type {
  Blockquote,
  FootnoteDefinition,
  FootnoteReference,
  MdxJsxFlowElement,
  Paragraph,
  PhrasingContent,
  RootContent,
} from '../../mdast';
import { hasEscapedTextInRange, markGfmAlertText } from '../markdownEscapes';
import { PLUGINS } from '../markdownHost';
import type {
  MarkdownDecodeContext,
  MarkdownEncodeContext,
} from '../markdownNodeMapping';
import { getMarkdownParagraphType } from '../markdownParagraph';
import {
  encodeFlowTag,
  groupBlockChildren,
  isNonBlankString,
  type MappingCollector,
} from './helpers';

const GFM_ALERT_VARIANTS = new Set([
  'caution',
  'important',
  'note',
  'tip',
  'warning',
]);
const CALLOUT_GFM_ALLOWED_KEYS = new Set(['children', 'id', 'type', 'variant']);
const GFM_ALERT_EXACT_RE = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]$/i;
const GFM_ALERT_MARKER_RE =
  /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:[ \t]*\n|$)/i;

const isPlainEmptyParagraph = (
  node: Descendant | undefined,
  paragraphType: string
): boolean => {
  if (!isElementNode(node) || node.type !== paragraphType) return false;
  for (const key of Object.keys(node)) {
    if (key !== 'children' && key !== 'id' && key !== 'type') return false;
  }
  return (
    node.children.length === 1 &&
    isTextNode(node.children[0]) &&
    node.children[0].text === '' &&
    Object.keys(node.children[0]).length === 1
  );
};

const extractGfmAlert = (
  blockquote: Blockquote
): Readonly<{
  remaining: Blockquote['children'];
  variant: string;
}> | null => {
  const first = blockquote.children[0];
  if (!first || first.type !== 'paragraph') return null;
  const firstChild = first.children[0];
  if (!firstChild || firstChild.type !== 'text') return null;

  const exactMatch = GFM_ALERT_EXACT_RE.exec(firstChild.value);
  if (exactMatch && first.children[1]?.type === 'break') {
    if (
      hasEscapedTextInRange(firstChild, 0, firstChild.value.indexOf(']') + 1)
    ) {
      return null;
    }
    const restInline = first.children.slice(2);
    return {
      remaining:
        restInline.length > 0
          ? [
              { ...first, children: restInline },
              ...blockquote.children.slice(1),
            ]
          : blockquote.children.slice(1),
      variant: exactMatch[1].toLowerCase(),
    };
  }

  const match = GFM_ALERT_MARKER_RE.exec(firstChild.value);
  if (!match || (!match[0].includes('\n') && first.children.length > 1)) {
    return null;
  }
  if (hasEscapedTextInRange(firstChild, 0, match[0].indexOf(']') + 1)) {
    return null;
  }

  const remainder = firstChild.value.slice(match[0].length);
  const restInline: PhrasingContent[] =
    remainder.length > 0
      ? [{ ...firstChild, value: remainder }, ...first.children.slice(1)]
      : first.children.slice(1);
  return {
    remaining:
      restInline.length > 0
        ? [{ ...first, children: restInline }, ...blockquote.children.slice(1)]
        : blockquote.children.slice(1),
    variant: match[1].toLowerCase(),
  };
};

const makeMathMapping = (
  collector: MappingCollector,
  pluginKey: string,
  defaultType: string,
  mdastType: 'inlineMath' | 'math'
) => {
  type MathMdNode = Extract<RootContent, { type: typeof mdastType }>;
  if (collector.has(pluginKey)) {
    const type = collector.typeOf(pluginKey) ?? defaultType;
    collector.pushElement(pluginKey, type, ['latex'], {
      decode: ({ node }: MarkdownDecodeContext<MathMdNode>) => ({
        children: [{ text: '' }],
        latex: node.value,
        type,
      }),
      encode: ({ node, preserve }: MarkdownEncodeContext<ElementNode>) => {
        preserve('latex');
        const value =
          typeof node.latex === 'string'
            ? node.latex
            : typeof node.texExpression === 'string'
              ? node.texExpression
              : typeof node.tex === 'string'
                ? node.tex
                : '';
        return { type: mdastType, value };
      },
      node: mdastType,
    });
  } else if (collector.host.fallbackMath) {
    collector.pushElement(pluginKey, defaultType, ['latex', 'tex'], {
      decode: ({ node }: MarkdownDecodeContext<MathMdNode>) => ({
        children: [{ text: '' }],
        latex: node.value,
        tex: node.value,
        type: defaultType,
      }),
      node: mdastType,
    });
  }
};

export const registerCalloutAndContainerMappings = (
  collector: MappingCollector
) => {
  const { has, pushElement, typeOf } = collector;

  if (has(PLUGINS.callout)) {
    const type = typeOf(PLUGINS.callout) ?? 'callout';
    pushElement(
      PLUGINS.callout,
      type,
      ['variant', 'icon', 'backgroundColor', 'actions'],
      [
        {
          decode: (ctx: MarkdownDecodeContext<Blockquote>) => {
            const alert = extractGfmAlert(ctx.node);
            if (!alert) return undefined;
            return {
              children: groupBlockChildren(
                alert.remaining.length === 0
                  ? []
                  : ctx.decode(alert.remaining, ctx.marks),
                ctx
              ),
              type,
              variant: alert.variant,
            };
          },
          encode: ({
            encodeFlow,
            node,
            preserve,
            registry,
          }: MarkdownEncodeContext<ElementNode>) => {
            const { variant } = node;
            if (
              typeof variant !== 'string' ||
              !GFM_ALERT_VARIANTS.has(variant)
            ) {
              return undefined;
            }
            for (const key of Object.keys(node)) {
              if (
                !CALLOUT_GFM_ALLOWED_KEYS.has(key) &&
                (node as Record<string, unknown>)[key] !== undefined
              ) {
                return undefined;
              }
            }
            const paragraphType = getMarkdownParagraphType(registry);
            const firstIsEmpty = isPlainEmptyParagraph(
              node.children[0],
              paragraphType
            );
            if (node.children.length > 1 && firstIsEmpty) return undefined;

            const marker = `[!${variant.toUpperCase()}]`;
            if (node.children.length === 1 && firstIsEmpty) {
              preserve('variant');
              return {
                children: [
                  {
                    children: [
                      markGfmAlertText({ type: 'text', value: marker }),
                    ],
                    type: 'paragraph',
                  },
                ],
                type: 'blockquote',
              };
            }

            const blocks = encodeFlow(node.children);
            const firstBlock = blocks[0];
            preserve('variant');

            if (
              firstBlock?.type === 'paragraph' &&
              firstBlock.children.length > 0 &&
              firstBlock.children[0]?.type !== 'html' &&
              firstBlock.children[0]?.type !== 'break'
            ) {
              const mergedFirst: Paragraph = {
                ...firstBlock,
                children: [
                  markGfmAlertText({ type: 'text', value: `${marker}\n` }),
                  ...firstBlock.children,
                ],
              };
              return {
                children: [mergedFirst, ...blocks.slice(1)],
                type: 'blockquote',
              };
            }

            return {
              children: [
                {
                  children: [markGfmAlertText({ type: 'text', value: marker })],
                  type: 'paragraph',
                },
                ...blocks,
              ],
              type: 'blockquote',
            };
          },
          node: 'blockquote',
          priority: 5,
        },
        {
          decode: (ctx: MarkdownDecodeContext<MdxJsxFlowElement>) => ({
            ...ctx.readTagAttributes().properties,
            children: groupBlockChildren(
              ctx.decode(ctx.node.children, ctx.marks),
              ctx
            ),
            type,
          }),
          encode: encodeFlowTag(type),
          priority: 0,
          tag: type,
        },
      ]
    );
  }

  if (has(PLUGINS.column)) {
    const type = typeOf(PLUGINS.column) ?? 'column';
    pushElement(PLUGINS.column, type, ['width'], {
      decode: (ctx: MarkdownDecodeContext<MdxJsxFlowElement>) => ({
        ...ctx.readTagAttributes().properties,
        children: groupBlockChildren(
          ctx.decode(ctx.node.children, ctx.marks),
          ctx
        ),
        type,
      }),
      encode: encodeFlowTag(type),
      tag: type,
    });
  }

  if (has(PLUGINS.footnoteDefinition)) {
    const type = typeOf(PLUGINS.footnoteDefinition) ?? 'footnoteDefinition';
    pushElement(PLUGINS.footnoteDefinition, type, ['ref'], {
      decode: (ctx: MarkdownDecodeContext<FootnoteDefinition>) => {
        const ref = ctx.node.label ?? ctx.node.identifier;
        if (!isNonBlankString(ref)) return undefined;
        return {
          children: groupBlockChildren(
            ctx.node.children.length === 0
              ? []
              : ctx.decode(ctx.node.children, ctx.marks),
            ctx,
            { checkIsBlock: false }
          ),
          ref,
          type,
        };
      },
      encode: ({
        encodeFlow,
        node,
        preserve,
      }: MarkdownEncodeContext<ElementNode>) => {
        preserve('ref');
        return {
          children: encodeFlow(node.children) as FootnoteDefinition['children'],
          identifier: typeof node.ref === 'string' ? node.ref : '',
          type: 'footnoteDefinition',
        };
      },
      node: 'footnoteDefinition',
    });
  }

  if (has(PLUGINS.footnote)) {
    const type = typeOf(PLUGINS.footnote) ?? 'footnoteReference';
    pushElement(PLUGINS.footnote, type, ['ref'], {
      decode: ({ node }: MarkdownDecodeContext<FootnoteReference>) => {
        const ref = node.label ?? node.identifier;
        return isNonBlankString(ref)
          ? { children: [{ text: '' }], ref, type }
          : undefined;
      },
      encode: ({ node, preserve }: MarkdownEncodeContext<ElementNode>) => {
        preserve('ref');
        return {
          identifier: typeof node.ref === 'string' ? node.ref : '',
          type: 'footnoteReference',
        };
      },
      node: 'footnoteReference',
    });
  }

  makeMathMapping(collector, PLUGINS.equation, 'equation', 'math');
  makeMathMapping(
    collector,
    PLUGINS.inlineEquation,
    'inlineEquation',
    'inlineMath'
  );
};
