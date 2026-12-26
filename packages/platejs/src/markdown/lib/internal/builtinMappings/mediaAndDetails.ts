import {
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
} from '../../../../core';
import type {
  MdxJsxFlowElement,
  MdxJsxTextElement,
  PhrasingContent,
} from '../../mdast';
import { PLUGINS } from '../markdownHost';
import type {
  MarkdownDecodeContext,
  MarkdownEncodeContext,
} from '../markdownNodeMapping';
import {
  encodeFlowTag,
  groupBlockChildren,
  isHeadingLevel,
  type MappingCollector,
} from './helpers';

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

export const registerMediaAndDetailsMappings = (
  collector: MappingCollector
) => {
  const { has, pushElement, typeOf } = collector;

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
