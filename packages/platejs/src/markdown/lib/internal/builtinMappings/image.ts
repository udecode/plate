import {
  type Descendant,
  type ElementNode,
  isTextNode,
} from '../../../../core';
import { isScriptUrl } from '../../../../interchange';
import type {
  Image,
  MdxJsxFlowElement,
  PhrasingContent,
  RootContent,
} from '../../mdast';
import { PLUGINS } from '../markdownHost';
import type {
  MarkdownDecodeContext,
  MarkdownEncodeContext,
  MarkdownRefusal,
} from '../markdownNodeMapping';
import { getMarkdownParagraphType } from '../markdownParagraph';
import type { MappingCollector } from './helpers';

const decodeImageCaptionAndSrc = (
  ctx: MarkdownDecodeContext<MdxJsxFlowElement>,
  captionNodes: readonly RootContent[],
  imageAttrView: Readonly<{
    attributes: Readonly<Record<string, string | true>>;
    properties: Readonly<Record<string, unknown>>;
  }>,
  type: string,
  sourceKind: 'figure' | 'img'
): Descendant | Descendant[] | MarkdownRefusal => {
  const captionChildren =
    captionNodes.length > 0
      ? ctx.caption(ctx.decode(captionNodes))
      : [{ text: '' }];

  if (!captionChildren) {
    return ctx.refuse('Media captions must contain one Markdown paragraph.');
  }

  const { attributes, properties } = imageAttrView;
  if (
    typeof attributes.src === 'string' &&
    typeof properties.url !== 'string'
  ) {
    if (!isScriptUrl(attributes.src)) {
      ctx.report({
        action: 'unwrapped',
        kind: 'element',
        message:
          sourceKind === 'figure'
            ? `Markdown <figure> <img> destination "${attributes.src}" is not allowed.`
            : `Markdown <img> destination "${attributes.src}" is not allowed.`,
        nodeType: sourceKind,
      });
    }
    const altText =
      typeof properties.alt === 'string' && properties.alt.length > 0
        ? properties.alt
        : '';
    const fallbackText = captionChildren.some(
      (c) => !isTextNode(c) || c.text.length > 0
    )
      ? [...captionChildren]
      : altText
        ? [{ text: altText }]
        : [];

    return fallbackText.length > 0
      ? {
          children: fallbackText,
          type: getMarkdownParagraphType(ctx.registry),
        }
      : [];
  }

  return {
    ...properties,
    children: [...captionChildren],
    type,
    url: typeof properties.url === 'string' ? properties.url : '',
  };
};

export const registerImageMappings = (collector: MappingCollector) => {
  const { has, pushElement, typeOf } = collector;
  if (!has(PLUGINS.image)) return;

  const type = typeOf(PLUGINS.image) ?? 'image';
  const imageAttributes = { naturalHeight: 'height', url: 'src' };
  const aliasedProps = new Set<string>(Object.keys(imageAttributes));
  const aliasByAttribute = new Map<string, string>(
    Object.entries(imageAttributes).map(([prop, attr]) => [attr, prop])
  );

  pushElement(
    PLUGINS.image,
    type,
    [
      'url',
      'width',
      'alt',
      'naturalHeight',
      'title',
      'align',
      'caption',
      'crop',
      'wrap',
      'wrapMargin',
    ],
    [
      {
        decode: ({ node }: MarkdownDecodeContext<Image>) => ({
          ...(node.alt === null || node.alt === undefined
            ? {}
            : { alt: node.alt }),
          ...(node.title ? { title: node.title } : {}),
          children: [{ text: '' }],
          type,
          url: node.url,
        }),
        node: 'image',
      },
      {
        attributes: imageAttributes,
        decode: (ctx: MarkdownDecodeContext<MdxJsxFlowElement>) =>
          decodeImageCaptionAndSrc(
            ctx,
            ctx.node.children,
            ctx.readTagAttributes(),
            type,
            'img'
          ),
        encode: ({
          encodeNodeAttributes,
          encodePhrasing,
          node,
          readPlainInline,
        }: MarkdownEncodeContext<ElementNode>) => {
          const { alt, children, title, url } = node;
          const plainCaption = readPlainInline(children);
          const attributes = encodeNodeAttributes();
          const needsTag = attributes.some(
            ({ name }) => name !== 'alt' && name !== 'src' && name !== 'title'
          );

          if (plainCaption !== '') {
            const serializedChildren: PhrasingContent[] =
              plainCaption === null
                ? encodePhrasing(children)
                : [{ type: 'text', value: plainCaption }];

            return {
              attributes: [],
              children: [
                {
                  attributes,
                  children: [],
                  name: 'img',
                  type: 'mdxJsxFlowElement',
                },
                {
                  attributes: [],
                  children: [
                    { children: serializedChildren, type: 'paragraph' },
                  ],
                  name: 'figcaption',
                  type: 'mdxJsxFlowElement',
                },
              ],
              name: 'figure',
              type: 'mdxJsxFlowElement',
            };
          }
          if (needsTag) {
            return {
              attributes,
              children: [],
              name: 'img',
              type: 'mdxJsxFlowElement',
            };
          }
          return {
            children: [
              {
                alt: typeof alt === 'string' ? alt : '',
                title: typeof title === 'string' ? title : undefined,
                type: 'image',
                url: typeof url === 'string' ? url : '',
              },
            ],
            type: 'paragraph',
          };
        },
        tag: 'img',
      },
      {
        attributes: imageAttributes,
        decode: (ctx: MarkdownDecodeContext<MdxJsxFlowElement>) => {
          const [image, figcaption] = ctx.node.children;
          if (
            ctx.node.children.length > 2 ||
            image?.type !== 'mdxJsxFlowElement' ||
            image.name !== 'img' ||
            image.children.length > 0 ||
            (figcaption &&
              (figcaption.type !== 'mdxJsxFlowElement' ||
                figcaption.name !== 'figcaption'))
          ) {
            return undefined;
          }
          const reportIgnoredWrapperAttributes = (
            target: MdxJsxFlowElement,
            decoded: ReturnType<typeof ctx.readTagAttributes>
          ) => {
            for (const [k, v] of Object.entries(decoded.attributes)) {
              if (aliasedProps.has(k) && !aliasByAttribute.has(k)) continue;
              const ownedKey = aliasByAttribute.get(k) ?? k;
              if (
                k === 'src' &&
                typeof decoded.properties.url !== 'string' &&
                !(typeof v === 'string' && isScriptUrl(v))
              ) {
                ctx.report({
                  key: 'src',
                  message: `Markdown attribute "src" on <${target.name}> is not supported and was omitted.`,
                });
                continue;
              }
              if (Object.hasOwn(decoded.properties, ownedKey)) {
                ctx.report({
                  key: k,
                  message: `Markdown attribute "${k}" on <${target.name}> is not supported and was omitted.`,
                });
              }
            }
          };
          const captionNodes = figcaption ? figcaption.children : [];
          if (
            captionNodes.length > 0 &&
            !ctx.caption(ctx.decode(captionNodes))
          ) {
            return ctx.refuse(
              'Media captions must contain one Markdown paragraph.'
            );
          }
          reportIgnoredWrapperAttributes(ctx.node, ctx.readTagAttributes());
          if (figcaption) {
            reportIgnoredWrapperAttributes(
              figcaption,
              ctx.readTagAttributes(figcaption)
            );
          }

          return decodeImageCaptionAndSrc(
            ctx,
            captionNodes,
            ctx.readTagAttributes(image),
            type,
            'figure'
          );
        },
        nestedTags: ['figcaption'],
        tag: 'figure',
      },
    ]
  );
};
