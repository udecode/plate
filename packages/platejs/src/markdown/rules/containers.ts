import {
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
} from '../../core';
import { PLUGINS } from '../host';
import type {
  MarkdownDecodeContext,
  MarkdownEncodeContext,
} from '../mapping-types';
import type {
  Blockquote,
  FootnoteDefinition,
  FootnoteReference,
  MdxJsxFlowElement,
  MdxJsxTextElement,
  Paragraph,
  PhrasingContent,
  RootContent,
} from '../mdast';
import { getMarkdownParagraphType } from '../paragraphs';
import { isEscapedIn } from '../read';
import { markGfmAlertText } from '../safety';
import {
  encodeFlowTag,
  groupBlockChildren,
  isHeadingLevel,
  isNonBlankString,
  type MappingCollector,
} from './shared';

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
    if (isEscapedIn(firstChild, 0, firstChild.value.indexOf(']') + 1)) {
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
  if (isEscapedIn(firstChild, 0, match[0].indexOf(']') + 1)) {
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

const CANONICAL_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DATE_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];
const TO_DATE_STRING_RE =
  /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{2}) (\d{4})$/;

const isCanonicalDateValue = (value: unknown): value is string => {
  if (typeof value !== 'string') return false;
  const match = CANONICAL_DATE_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
};

const parseLegacyDateValue = (text: string): string | undefined => {
  const match = TO_DATE_STRING_RE.exec(text.trim());
  if (!match) return undefined;
  const [, weekday, monthName, dayText, yearText] = match;
  const year = Number(yearText);
  const month = DATE_MONTHS.indexOf(monthName);
  const day = Number(dayText);
  const date = new Date(Date.UTC(year, month, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month ||
    date.getUTCDate() !== day ||
    DATE_WEEKDAYS[date.getUTCDay()] !== weekday
  ) {
    return undefined;
  }
  return `${yearText}-${String(month + 1).padStart(2, '0')}-${dayText}`;
};

const readDateText = (raw: string): string => {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (isCanonicalDateValue(trimmed)) return trimmed;
  return parseLegacyDateValue(trimmed) ?? trimmed;
};

const opensTagOrBreaks = (value: string): boolean => /[\n\r<]/.test(value);

const breaksHeadedLine = (nodes: readonly PhrasingContent[]): boolean =>
  nodes.some((node) => {
    if (node.type === 'break') return true;
    if (node.type === 'html') return node.value.includes('\n');
    if ('value' in node && typeof node.value === 'string') {
      return opensTagOrBreaks(node.value);
    }
    if (
      (node.type === 'link' || node.type === 'image') &&
      (!node.url ||
        /[\0- \u007F]/.test(node.url) ||
        [
          node.url,
          node.title ?? '',
          node.type === 'image' ? (node.alt ?? '') : '',
        ].some(opensTagOrBreaks) ||
        (node.type === 'link' &&
          node.children.length === 1 &&
          node.children[0]?.type === 'text' &&
          [node.url, node.url.replace(/^mailto:/i, '')].includes(
            node.children[0].value
          )))
    ) {
      return true;
    }

    return (
      'children' in node &&
      Array.isArray(node.children) &&
      breaksHeadedLine(node.children)
    );
  });

const flattenSummaryChildren = (
  nodes: readonly Descendant[],
  isInline: (node: Descendant) => boolean,
  isVoidOrObject: (node: ElementNode) => boolean
): Readonly<{
  children: Descendant[];
  droppedVoid: boolean;
  keptFallback: boolean;
}> => {
  const out: Descendant[] = [];
  let droppedVoid = false;
  let keptFallback = false;

  const pushBreak = () => {
    if (out.length === 0) return;
    const prev = out.at(-1);
    if (isTextNode(prev)) {
      out[out.length - 1] = { ...prev, text: `${prev.text}\n` };
    } else {
      out.push({ text: '\n' });
    }
  };

  const walk = (list: readonly Descendant[]) => {
    for (const child of list) {
      if (isTextNode(child)) {
        out.push(child);
        continue;
      }
      if (!isElementNode(child)) continue;
      if (isInline(child)) {
        out.push(child);
        continue;
      }
      if (isVoidOrObject(child)) {
        droppedVoid = true;
        const alt =
          typeof child.alt === 'string' && child.alt.trim().length > 0
            ? child.alt.trim()
            : typeof child.url === 'string' && child.url.trim().length > 0
              ? child.url.trim()
              : '';
        if (alt) {
          if (out.length > 0) pushBreak();
          out.push({ text: alt });
          keptFallback = true;
        }
        continue;
      }
      if (out.length > 0) pushBreak();
      walk(child.children);
    }
  };

  walk(nodes);
  return {
    children: out.length > 0 ? out : [{ text: '' }],
    droppedVoid,
    keptFallback,
  };
};

export const addContainerRules = (collector: MappingCollector) => {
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

  if (has(PLUGINS.date)) {
    const type = typeOf(PLUGINS.date) ?? 'date';
    pushElement(PLUGINS.date, type, ['value'], {
      decode: ({
        node,
        readTagAttributes,
      }: MarkdownDecodeContext<MdxJsxTextElement>) => {
        const { attributes, properties } = readTagAttributes();
        const firstChild = node.children[0];
        const value =
          typeof attributes.text === 'string'
            ? attributes.text
            : readDateText(
                typeof properties.value === 'string'
                  ? properties.value
                  : firstChild?.type === 'text'
                    ? firstChild.value
                    : ''
              );

        if (!value.trim()) return undefined;
        return { children: [{ text: '' }], type, value };
      },
      encode: ({
        encodeAttributes,
        node,
        preserve,
      }: MarkdownEncodeContext<ElementNode>) => {
        const { value } = node;
        if (isCanonicalDateValue(value)) {
          return {
            attributes: encodeAttributes({ value }),
            children: [],
            name: type,
            type: 'mdxJsxTextElement',
          };
        }
        preserve('value');
        return {
          attributes: [
            {
              name: 'text',
              type: 'mdxJsxAttribute',
              value: typeof value === 'string' ? value : '',
            },
          ],
          children: [],
          name: type,
          type: 'mdxJsxTextElement',
        };
      },
      tag: type,
    });
  }

  if (has(PLUGINS.detailsSummary)) {
    const type = typeOf(PLUGINS.detailsSummary) ?? 'summary';
    pushElement(PLUGINS.detailsSummary, type, ['level'], {
      decode: ({
        caption,
        decode,
        isInline,
        node,
        readTagAttributes,
        report,
        schema: formatSchema,
      }: MarkdownDecodeContext<MdxJsxFlowElement>) => {
        const [paragraph, ...rest] = node.children;
        const phrasing =
          paragraph?.type === 'paragraph' && rest.length === 0
            ? paragraph.children
            : [];
        const open = phrasing[0];
        const close = phrasing.at(-1);
        const level =
          phrasing.length > 1 && open?.type === 'html'
            ? Number(/^<h([1-6])>$/i.exec(open.value)?.[1])
            : undefined;
        const heading =
          isHeadingLevel(level) &&
          close?.type === 'html' &&
          close.value.toLowerCase() === `</h${level}>`;
        const { properties } = readTagAttributes();
        const decoded = decode(
          heading
            ? [{ children: phrasing.slice(1, -1), type: 'paragraph' }]
            : node.children
        );
        let children = caption(decoded);
        if (!children) {
          const {
            children: flattenedChildren,
            droppedVoid,
            keptFallback,
          } = flattenSummaryChildren(decoded, isInline, (element) => {
            const behavior = formatSchema.element(element.type)?.behavior;
            return Boolean(behavior?.void || behavior?.object);
          });
          report(
            droppedVoid
              ? {
                  action: keptFallback ? 'replaced' : 'dropped',
                  kind: 'element',
                  message: `<${type}> cannot contain block media or void elements.`,
                  nodeType: type,
                }
              : {
                  action: 'unwrapped',
                  kind: 'property',
                  message: `<${type}> block boundaries were flattened into line breaks.`,
                  nodeType: type,
                }
          );
          children = flattenedChildren;
        }
        const titleLevel = heading ? level : properties.level;
        return {
          ...(isHeadingLevel(titleLevel) ? { level: titleLevel } : {}),
          children: [...children],
          type,
        };
      },
      encode: ({
        encodeNodeAttributes,
        encodePhrasing,
        node,
        preserve,
        readPlainInline,
      }: MarkdownEncodeContext<ElementNode>) => {
        const content =
          readPlainInline(node.children) === ''
            ? []
            : encodePhrasing(node.children);
        const level = typeof node.level === 'number' ? node.level : undefined;
        const headed = Boolean(level) && !breaksHeadedLine(content);
        const phrasing: PhrasingContent[] = headed
          ? [
              { type: 'html', value: `<h${level}>` },
              ...content,
              { type: 'html', value: `</h${level}>` },
            ]
          : content;
        if (node.level) preserve('level');
        return {
          attributes: encodeNodeAttributes().filter(
            (attribute) =>
              !headed || !('name' in attribute && attribute.name === 'level')
          ),
          children:
            phrasing.length > 0
              ? [{ children: phrasing, type: 'paragraph' }]
              : [],
          name: type,
          type: 'mdxJsxFlowElement',
        };
      },
      tag: type,
    });
  }

  if (has(PLUGINS.details)) {
    const type = typeOf(PLUGINS.details) ?? 'details';
    pushElement(PLUGINS.details, type, [], {
      decode: (ctx: MarkdownDecodeContext<MdxJsxFlowElement>) => {
        const summaryType =
          ctx.registry.type(PLUGINS.detailsSummary) ?? 'summary';
        const paragraphType =
          ctx.registry.type(PLUGINS.paragraph) ?? 'paragraph';
        const { properties } = ctx.readTagAttributes();
        const decoded = groupBlockChildren(ctx.decode(ctx.node.children), ctx, {
          checkIsBlock: false,
          defaultEmpty: false,
          paragraphType,
        });
        let summary: Descendant | undefined;
        const body: Descendant[] = [];

        for (const child of decoded) {
          if (isElementNode(child) && child.type === summaryType) {
            if (!summary) {
              summary = child;
            } else {
              ctx.report({
                action: 'replaced',
                kind: 'property',
                message: `Extra <${summaryType}> inside <${type}> was converted to a paragraph.`,
                nodeType: summaryType,
              });
              body.push({ children: child.children, type: paragraphType });
            }
          } else {
            body.push(child);
          }
        }

        return {
          ...properties,
          children: [
            summary ?? { children: [{ text: '' }], type: summaryType },
            ...(body.length > 0
              ? body
              : [{ children: [{ text: '' }], type: paragraphType }]),
          ],
          type,
        };
      },
      encode: encodeFlowTag(type),
      tag: type,
    });
  }
};
