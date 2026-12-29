import {
  type ElementNode,
  isElementNode,
  isTextNode,
  nodeText,
} from '../../core';
import { isUnsafeStyleAttr } from '../../html/core-html';
import { writeCss } from '../../html/engine/write';
import {
  decodeParagraphStyle,
  encodeParagraphStyle,
  parseInlineStyleDecls,
} from '../../html/paragraph-style';
import { decideInterchangeUrl } from '../../interchange';
import { PLUGINS } from '../host';
import type {
  MarkdownDecodeContext,
  MarkdownEncodeContext,
  MarkdownNodeMapping,
} from '../mapping-types';
import type {
  Blockquote,
  Heading,
  Link,
  List,
  MdxJsxFlowElement,
  RootContent,
} from '../mdast';
import { decodeListMarkdown } from './lists';
import {
  groupBlockChildren,
  isHeadingLevel,
  type MappingCollector,
  splitDisallowedChildren,
} from './shared';

const BUILTIN_MARKS: ReadonlyArray<
  readonly [
    pluginKey: string,
    markKey: string,
    mapping: MarkdownNodeMapping | readonly MarkdownNodeMapping[],
  ]
> = [
  [PLUGINS.bold, 'bold', { node: 'strong' }],
  [PLUGINS.italic, 'italic', { node: 'emphasis' }],
  [PLUGINS.code, 'code', { node: 'inlineCode' }],
  [
    PLUGINS.strikethrough,
    'strikethrough',
    [{ node: 'delete' }, { tag: 'del' }],
  ],
  [PLUGINS.underline, 'underline', { tag: 'u' }],
  [PLUGINS.highlight, 'highlight', { tag: 'mark' }],
  [PLUGINS.kbd, 'kbd', { tag: 'kbd' }],
  [
    PLUGINS.script,
    'script',
    [
      { tag: 'sub', value: 'sub' },
      { tag: 'sup', value: 'sup' },
    ],
  ],
  [
    PLUGINS.backgroundColor,
    'backgroundColor',
    { style: 'background-color', tag: 'span' },
  ],
  [PLUGINS.color, 'color', { style: 'color', tag: 'span' }],
  [PLUGINS.fontFamily, 'fontFamily', { style: 'font-family', tag: 'span' }],
  [PLUGINS.fontSize, 'fontSize', { style: 'font-size', tag: 'span' }],
];

const SIMPLE_TAGS: ReadonlyArray<
  Readonly<{
    attributes?: Readonly<Record<string, string>>;
    defaultType: string;
    ownedKeys: readonly string[];
    pluginKey: string;
  }>
> = [
  { defaultType: 'columnGroup', ownedKeys: [], pluginKey: PLUGINS.columnGroup },
  { defaultType: 'toc', ownedKeys: [], pluginKey: PLUGINS.toc },
  ...[PLUGINS.video, PLUGINS.audio, PLUGINS.file, PLUGINS.mediaEmbed].map(
    (pluginKey) => ({
      attributes: { url: 'src' },
      defaultType: pluginKey,
      ownedKeys: ['url', 'width', 'align', 'name', 'provider', 'sourceUrl'],
      pluginKey,
    })
  ),
];

export const addBlockRules = (collector: MappingCollector) => {
  const { has, host, pushElement, pushMark, typeOf } = collector;

  if (has('paragraphBorder') || has('paragraphShading')) {
    const type = typeOf(PLUGINS.paragraph) ?? 'paragraph';
    const owner = has('paragraphBorder')
      ? 'paragraphBorder'
      : 'paragraphShading';
    pushElement(owner, type, ['paragraphBorder', 'paragraphShading'], {
      decode: ({
        caption,
        decode,
        node,
        readTagAttributes,
        report,
      }: MarkdownDecodeContext<MdxJsxFlowElement>) => {
        const { attributes, properties } = readTagAttributes();
        const raw =
          typeof attributes.style === 'string' ? attributes.style : undefined;
        const between = attributes['data-border-between'] === 'true';
        const stroke = attributes['data-paragraph-border'];
        if (!raw && !between && !stroke) return undefined;
        if (raw && isUnsafeStyleAttr(raw)) {
          report({
            key: 'paragraphShading',
            message: 'Unsafe paragraph style was omitted.',
            reason: 'invalid',
          });
        }
        const style = decodeParagraphStyle(
          parseInlineStyleDecls(raw),
          host.pluginsByKey,
          between,
          typeof stroke === 'string' ? stroke : undefined
        );
        const children = caption(decode(node.children));
        if (!children) return undefined;
        return {
          ...properties,
          ...style,
          children: children.length ? [...children] : [{ text: '' }],
          type,
        };
      },
      encode: ({
        encodePhrasing,
        node,
        preserve,
      }: MarkdownEncodeContext<ElementNode>) => {
        const { between, css, stroke } = encodeParagraphStyle(
          node,
          host.pluginsByKey
        );
        const names = Object.keys(css);
        if (!names.length && !between) return undefined;
        const attributes = [];
        if (names.length) {
          attributes.push({
            name: 'style',
            type: 'mdxJsxAttribute' as const,
            value: writeCss(css),
          });
        }
        if (between) {
          attributes.push({
            name: 'data-border-between',
            type: 'mdxJsxAttribute' as const,
            value: 'true',
          });
          if (stroke && !names.some((name) => name.startsWith('border-'))) {
            attributes.push({
              name: 'data-paragraph-border',
              type: 'mdxJsxAttribute' as const,
              value: stroke,
            });
          }
        }
        if (has('paragraphBorder')) preserve('paragraphBorder');
        if (has('paragraphShading')) preserve('paragraphShading');
        const children = encodePhrasing(node.children);
        return {
          attributes,
          children: children.length ? [{ children, type: 'paragraph' }] : [],
          name: 'p',
          type: 'mdxJsxFlowElement',
        };
      },
      priority: 20,
      tag: 'p',
    });
  }

  if (has(PLUGINS.heading)) {
    const type = typeOf(PLUGINS.heading) ?? 'heading';
    pushElement(PLUGINS.heading, type, ['level'], {
      decode: ({
        decode,
        marks,
        node,
        schema: formatSchema,
      }: MarkdownDecodeContext<Heading>) => {
        if (!isHeadingLevel(node.depth)) return undefined;
        const children = decode(node.children, marks);
        const split = splitDisallowedChildren(children, {
          isAllowed: (child) =>
            !isElementNode(child) ||
            Boolean(formatSchema.element(child.type)?.behavior?.inline),
          isBlockElement: () => true,
          wrapRun: (run) => ({ children: run, level: node.depth, type }),
        });

        return split ? split.nodes : { children, level: node.depth, type };
      },
      encode: ({
        encodePhrasing,
        node,
        preserve,
      }: MarkdownEncodeContext<ElementNode>) => {
        const depth = isHeadingLevel(node.level) ? node.level : 1;
        preserve('level');
        return {
          children: encodePhrasing(node.children),
          depth,
          type: 'heading',
        };
      },
      node: 'heading',
    });
  }

  if (has(PLUGINS.blockquote)) {
    const type = typeOf(PLUGINS.blockquote) ?? 'blockquote';
    pushElement(PLUGINS.blockquote, type, [], {
      decode: (ctx: MarkdownDecodeContext<Blockquote>) => ({
        children: groupBlockChildren(
          ctx.node.children.length === 0
            ? []
            : ctx.decode(ctx.node.children, ctx.marks),
          ctx
        ),
        type,
      }),
      encode: (ctx: MarkdownEncodeContext<ElementNode>) => ({
        children: ctx.encodeFlow(groupBlockChildren(ctx.node.children, ctx)),
        type: 'blockquote',
      }),
      node: 'blockquote',
    });
  }

  if (has(PLUGINS.horizontalRule)) {
    const type = typeOf(PLUGINS.horizontalRule) ?? 'horizontalRule';
    pushElement(PLUGINS.horizontalRule, type, [], {
      decode: () => ({ children: [{ text: '' }], type }),
      encode: () => ({ type: 'thematicBreak' as const }),
      node: 'thematicBreak',
    });
  }

  if (has(PLUGINS.codeBlock)) {
    type CodeMdNode = Extract<RootContent, { type: 'code' }>;
    const type = typeOf(PLUGINS.codeBlock) ?? 'codeBlock';
    pushElement(PLUGINS.codeBlock, type, ['language', 'meta'], {
      decode: ({ node }: MarkdownDecodeContext<CodeMdNode>) => ({
        ...(node.lang ? { language: node.lang } : {}),
        ...(node.meta ? { meta: node.meta } : {}),
        children: [{ text: node.value || '' }],
        type,
      }),
      encode: ({ node, preserve }: MarkdownEncodeContext<ElementNode>) => {
        const lang =
          typeof node.language === 'string'
            ? node.language
            : typeof node.lang === 'string'
              ? node.lang
              : undefined;
        preserve('language');
        if (lang) preserve('meta');
        const value = node.children.some(isElementNode)
          ? node.children.map((c) => nodeText(c)).join('\n')
          : nodeText(node);
        return {
          ...(lang ? { lang } : {}),
          ...(lang && typeof node.meta === 'string' && node.meta
            ? { meta: node.meta }
            : {}),
          type: 'code',
          value,
        };
      },
      node: 'code',
    });
  }

  for (const [pluginKey, markKey, mapping] of BUILTIN_MARKS) {
    if (has(pluginKey)) pushMark(pluginKey, markKey, mapping);
  }

  if (has(PLUGINS.link)) {
    const type = typeOf(PLUGINS.link) ?? 'link';
    pushElement(PLUGINS.link, type, ['url', 'target'], {
      decode: ({
        decode,
        marks,
        node,
        pluginState,
        report,
        schema: formatSchema,
      }: MarkdownDecodeContext<Link>) => {
        const children = decode(node.children, marks);

        if (node.title) {
          report({
            action: 'dropped',
            kind: 'property',
            message: 'Markdown link title was omitted.',
            nodeType: 'link',
          });
        }
        const allowedSchemes = (
          pluginState as
            | { readonly allowedSchemes?: readonly string[] }
            | undefined
        )?.allowedSchemes;

        if (node.url !== '' && Array.isArray(allowedSchemes)) {
          const decision = decideInterchangeUrl('navigation', node.url, {
            allowedSchemes,
          });
          if (!decision.ok) {
            report({
              action: 'unwrapped',
              kind: 'property',
              message: `Markdown link destination "${node.url}" is not allowed by allowedSchemes.`,
              nodeType: 'link',
            });
            return children;
          }
        }

        const allows = (
          formatSchema as unknown as {
            allowsElementType?: (p: string, c: string) => boolean;
          }
        ).allowsElementType;
        const split = splitDisallowedChildren(children, {
          isAllowed: (child) =>
            isTextNode(child) ||
            (isElementNode(child) &&
              Boolean(formatSchema.element(child.type)?.behavior?.inline) &&
              child.type !== type &&
              (allows ? allows(type, child.type) : true)),
          isBlockElement: (child) =>
            !formatSchema.element(child.type)?.behavior?.inline,
          wrapRun: (run) => ({ children: run, type, url: node.url }),
        });

        if (!split) return { children, type, url: node.url };

        report({
          action: 'unwrapped',
          kind: 'property',
          message: `Markdown link cannot wrap "${split.firstDisallowedType ?? 'content'}"; its link destination was omitted for that content.`,
          nodeType: 'link',
        });

        return split.nodes;
      },
      encode: ({
        encodePhrasing,
        node,
        preserve,
      }: MarkdownEncodeContext<ElementNode>) => {
        preserve('url');
        return {
          children: encodePhrasing(node.children),
          type: 'link',
          url: typeof node.url === 'string' ? node.url : '',
        };
      },
      node: 'link',
    });
  }

  if (has(PLUGINS.list) && has(PLUGINS.paragraph)) {
    const paragraphType = typeOf(PLUGINS.paragraph) ?? 'paragraph';
    pushElement(
      PLUGINS.list,
      paragraphType,
      [
        'listType',
        'listId',
        'listStart',
        'listRestart',
        'listStyle',
        'checked',
        'indent',
      ],
      {
        decode: (context: MarkdownDecodeContext<List>) =>
          decodeListMarkdown(context, {
            checked: 'list:element:checked',
            listId: 'list:element:listId',
            listStart: 'list:element:listStart',
            listType: 'list:element:listType',
          }),
        node: 'list',
        priority: 40,
      }
    );
  }

  for (const { attributes, defaultType, ownedKeys, pluginKey } of SIMPLE_TAGS) {
    if (has(pluginKey)) {
      const type = typeOf(pluginKey) ?? defaultType;
      pushElement(pluginKey, type, ownedKeys, {
        ...(attributes ? { attributes } : {}),
        tag: type,
      });
    }
  }
};
