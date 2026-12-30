import {
  isElementNode,
  isTextNode,
  type NodeJSON as Descendant,
  type TextNode,
} from '../../core';
import {
  decideInterchangeUrl,
  isScriptUrl,
  isStoredInterchangeUrl,
} from '../../interchange';
import {
  decodeReferenceComponent,
  encodeReferenceComponent,
} from '../../interchange/reference-uri';
import type { IrNode } from '../types';
import { jsxAttr, jsxEl, paraIr, splitDisallowed } from './blocks';
import {
  type DecodeRuleCtx,
  type EncodeRuleCtx,
  getMarkdownParagraphType,
  type RuleCollector,
} from './codec';

const isNonBlank = (v: unknown): v is string =>
  typeof v === 'string' && v.trim().length > 0;
const attrStr = (el: IrNode, name: string): string | undefined => {
  const a = (el.attributes ?? []).find(
    (x) => x.type === 'mdxJsxAttribute' && x.name === name
  );
  return a?.type === 'mdxJsxAttribute' && typeof a.value === 'string'
    ? a.value
    : undefined;
};
const splitAt = (s: string, ch: string) => {
  const i = s.indexOf(ch);
  return i === -1
    ? ([s, undefined] as const)
    : ([s.slice(0, i), s.slice(i + 1)] as const);
};
const plainParaIr = (
  nodes: readonly Descendant[],
  readPlain: EncodeRuleCtx['readPlainInline'],
  encodePhrasing: EncodeRuleCtx['encodePhrasing']
): IrNode[] => {
  const plain = readPlain(nodes);
  return plain === ''
    ? []
    : [
        paraIr(
          plain === null
            ? encodePhrasing(nodes)
            : [{ type: 'text', value: plain }]
        ),
      ];
};

const extractLinkLabel = (
  ctx: DecodeRuleCtx,
  children: readonly IrNode[],
  kind: 'mention' | 'reference'
) => {
  const leaves: TextNode[] = [];
  let nonText = false;
  for (const c of ctx.decode(children, ctx.marks)) {
    if (isTextNode(c)) leaves.push(c);
    else nonText = true;
  }
  if (nonText) {
    ctx.report({
      action: 'dropped',
      kind: 'element',
      message: `Markdown ${kind} link cannot contain non-text inline elements.`,
      nodeType: 'link',
    });
  }
  const rawLabel = leaves.map((l) => l.text).join('');
  const nonEmpty = leaves.filter((l) => l.text.length > 0);
  if (!nonEmpty.length) return { rawLabel, resolvedMarks: { ...ctx.marks } };
  const shared: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(nonEmpty[0])) {
    if (
      k !== 'text' &&
      nonEmpty.every((l) => Object.hasOwn(l, k) && Object.is(l[k], v))
    ) {
      shared[k] = v;
    }
  }
  if (
    nonEmpty.some((l) =>
      Object.entries(l).some(
        ([k, v]) =>
          k !== 'text' &&
          (!Object.hasOwn(shared, k) || !Object.is(shared[k], v))
      )
    )
  ) {
    ctx.report({
      action: 'dropped',
      kind: 'property',
      message: `Markdown ${kind} link cannot preserve partial formatting across its label.`,
      nodeType: 'link',
    });
  }
  return { rawLabel, resolvedMarks: shared };
};

const decodeMediaCaptionAndSrc = (
  ctx: DecodeRuleCtx,
  capNodes: readonly IrNode[],
  el: IrNode,
  role: 'embed' | 'image' | 'media',
  tagName: string,
  useMarks: boolean,
  fallbackAlt?: string
) => {
  const cap = capNodes.length
    ? ctx.caption(ctx.decode(capNodes, useMarks ? ctx.marks : undefined))
    : [{ text: '' }];
  if (!cap) {
    return {
      early: ctx.refuse('Media captions must contain one Markdown paragraph.'),
    };
  }
  const rawSrc = attrStr(el, 'src');
  if (rawSrc !== undefined && !isStoredInterchangeUrl(role)(rawSrc)) {
    const srcText = String(rawSrc);
    const unsafeTag = role === 'image' ? 'img' : tagName;
    ctx.report(
      isScriptUrl(srcText)
        ? {
            action: 'unwrapped',
            kind: 'unsafe',
            message: `Markdown <${unsafeTag}> destination "${srcText}" was removed because script URLs are unsafe.`,
            nodeType: unsafeTag,
          }
        : {
            action: 'unwrapped',
            kind: 'element',
            message: `Markdown <${tagName}> destination "${srcText}" is not allowed.`,
            nodeType: tagName,
          }
    );
    const fb = cap.some((c) => !isTextNode(c) || c.text.length > 0)
      ? [...cap]
      : fallbackAlt
        ? [{ text: fallbackAlt }]
        : [];
    return {
      early: fb.length
        ? { children: fb, type: getMarkdownParagraphType(ctx.registry) }
        : [],
    };
  }
  return { cap, rawSrc };
};

export const addMediaAndLinkRules = ({
  has,
  pushElement,
  typeOf,
}: RuleCollector) => {
  for (const [key, role] of [
    ['video', 'media'],
    ['audio', 'media'],
    ['file', 'media'],
    ['mediaEmbed', 'embed'],
  ] as const) {
    if (!has(key)) continue;
    const type = typeOf(key) ?? key;
    const checkUrl = isStoredInterchangeUrl(role);
    const checkNav = isStoredInterchangeUrl('navigation');
    pushElement(
      key,
      type,
      ['url', 'width', 'align', 'name', 'provider', 'sourceUrl'],
      {
        attributes: { url: 'src' },
        decode: (ctx) => {
          const res = decodeMediaCaptionAndSrc(
            ctx,
            ctx.node.children ?? [],
            ctx.node,
            role,
            type,
            true
          );
          if ('early' in res) return res.early;
          const { attributes, properties } = ctx.readTagAttributes();
          const url =
            res.rawSrc ??
            (typeof properties.url === 'string' && checkUrl(properties.url)
              ? properties.url
              : undefined);
          if (url === undefined) return undefined;
          const props: Record<string, unknown> = { ...properties, url };
          if (typeof attributes.sourceUrl === 'string') {
            if (checkNav(attributes.sourceUrl)) {
              props.sourceUrl = attributes.sourceUrl;
            } else {
              ctx.report({
                key: 'sourceUrl',
                message:
                  'Markdown attribute "sourceUrl" has an invalid value and was omitted.',
                reason: 'invalid',
              });
            }
          }
          for (const k of ['align', 'name', 'provider'] as const) {
            if (typeof attributes[k] === 'string' && props[k] === undefined) {
              props[k] = attributes[k];
            }
          }
          return { ...props, children: [...res.cap], type };
        },
        encode: ({
          encodeNodeAttributes,
          encodePhrasing,
          node,
          preserve,
          readPlainInline,
        }) => {
          const attrs = encodeNodeAttributes();
          const hasAttr = (name: string) =>
            attrs.some((a) => a.type === 'mdxJsxAttribute' && a.name === name);
          if (!hasAttr('src') && typeof node.url === 'string') {
            attrs.unshift(jsxAttr('src', node.url));
            preserve('url');
          }
          for (const k of ['align', 'name', 'provider', 'sourceUrl'] as const) {
            if (typeof node[k] === 'string' && !hasAttr(k)) {
              attrs.push(jsxAttr(k, node[k]));
              preserve(k);
            }
          }
          return jsxEl(
            type,
            attrs,
            plainParaIr(node.children, readPlainInline, encodePhrasing)
          );
        },
        tag: type,
      }
    );
  }

  if (has('image')) {
    const type = typeOf('image') ?? 'image';
    const imageAttrs = { naturalHeight: 'height', url: 'src' };
    const decodeImg = (
      ctx: DecodeRuleCtx,
      capNodes: readonly IrNode[],
      imgEl: IrNode,
      kind: 'figure' | 'img'
    ) => {
      const res = decodeMediaCaptionAndSrc(
        ctx,
        capNodes,
        imgEl,
        'image',
        kind,
        false,
        attrStr(imgEl, 'alt') ?? ''
      );
      if ('early' in res) return res.early;
      const { properties } = ctx.readTagAttributes(imgEl);
      return {
        ...properties,
        children: [...res.cap],
        type,
        url: typeof properties.url === 'string' ? properties.url : '',
      };
    };
    pushElement(
      'image',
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
          decode: ({ node }) => ({
            ...(node.alt != null ? { alt: node.alt } : {}),
            ...(node.title ? { title: node.title } : {}),
            children: [{ text: '' }],
            type,
            url: node.url ?? '',
          }),
          node: 'image',
        },
        {
          attributes: imageAttrs,
          decode: (ctx) =>
            decodeImg(ctx, ctx.node.children ?? [], ctx.node, 'img'),
          encode: ({
            encodeNodeAttributes,
            encodePhrasing,
            node,
            readPlainInline,
          }) => {
            const attrs = encodeNodeAttributes();
            const cap = plainParaIr(
              node.children,
              readPlainInline,
              encodePhrasing
            );
            if (cap.length) {
              return jsxEl(
                'figure',
                [],
                [jsxEl('img', attrs), jsxEl('figcaption', [], cap)]
              );
            }
            if (
              attrs.some(
                (a) =>
                  'name' in a &&
                  a.name !== 'alt' &&
                  a.name !== 'src' &&
                  a.name !== 'title'
              )
            ) {
              return jsxEl('img', attrs);
            }
            return paraIr([
              {
                alt: typeof node.alt === 'string' ? node.alt : '',
                title: typeof node.title === 'string' ? node.title : undefined,
                type: 'image',
                url: typeof node.url === 'string' ? node.url : '',
              },
            ]);
          },
          tag: 'img',
        },
        {
          attributes: imageAttrs,
          decode: (ctx) => {
            const [img, fig] = ctx.node.children ?? [];
            if (
              (ctx.node.children?.length ?? 0) > 2 ||
              img?.type !== 'mdxJsxFlowElement' ||
              img.name !== 'img' ||
              img.children?.length ||
              (fig &&
                (fig.type !== 'mdxJsxFlowElement' || fig.name !== 'figcaption'))
            ) {
              return undefined;
            }
            const capNodes = fig?.children ?? [];
            if (capNodes.length && !ctx.caption(ctx.decode(capNodes))) {
              return ctx.refuse(
                'Media captions must contain one Markdown paragraph.'
              );
            }
            for (const el of [ctx.node, fig]) {
              const seen = new Set<string>();
              for (const a of el?.attributes ?? []) {
                if (a.type !== 'mdxJsxAttribute') continue;
                const val = typeof a.value === 'string' ? a.value : '';
                if (a.name === 'src') {
                  ctx.report(
                    isScriptUrl(val)
                      ? {
                          action: 'dropped',
                          kind: 'unsafe',
                          message: `Unsafe "src" attribute on <${el?.name}> was omitted.`,
                          nodeType: el?.name ?? 'figure',
                        }
                      : {
                          key: 'src',
                          message: `Attribute "src" on <${el?.name}> was omitted.`,
                          reason: isStoredInterchangeUrl('image')(val)
                            ? 'unsupported'
                            : 'invalid',
                        }
                  );
                } else if (
                  (a.name === 'height' || a.name === 'naturalHeight') &&
                  !seen.has('naturalHeight')
                ) {
                  seen.add('naturalHeight');
                  const ok = /^-?(?:\d+(?:\.\d*)?|\.\d+)$/.test(val);
                  ctx.report({
                    key: ok ? a.name : 'naturalHeight',
                    message: `Attribute "${a.name}" on <${el?.name}> was omitted.`,
                    reason: ok ? 'unsupported' : 'invalid',
                  });
                }
              }
            }
            return decodeImg(ctx, capNodes, img, 'figure');
          },
          nestedTags: ['figcaption'],
          tag: 'figure',
        },
      ]
    );
  }

  if (has('link')) {
    const type = typeOf('link') ?? 'link';
    pushElement('link', type, ['url', 'target'], {
      decode: ({ decode, marks, node, pluginState, report, schema }) => {
        const url = node.url ?? '';
        const rawChildren = decode(node.children ?? [], marks);
        const children = rawChildren.length
          ? rawChildren
          : [{ ...marks, text: '' }];
        if (node.title) {
          report({
            action: 'dropped',
            kind: 'property',
            message: 'Markdown link title was omitted.',
            nodeType: 'link',
          });
        }
        const allowedSchemes = (
          pluginState as { allowedSchemes?: readonly string[] } | undefined
        )?.allowedSchemes;
        if (
          url &&
          Array.isArray(allowedSchemes) &&
          !decideInterchangeUrl('navigation', url, { allowedSchemes }).ok
        ) {
          report({
            action: 'unwrapped',
            kind: 'property',
            message: `Markdown link destination "${url}" is not allowed by allowedSchemes.`,
            nodeType: 'link',
          });
          return children;
        }
        const split = splitDisallowed(
          children,
          (c) =>
            isTextNode(c) ||
            (isElementNode(c) &&
              Boolean(schema.element(c.type)?.behavior?.inline) &&
              c.type !== type &&
              schema.allowsElementType(type, c.type)),
          (c) => !schema.element(c.type)?.behavior?.inline,
          (run) => ({ children: run, type, url })
        );
        if (!split) return { children, type, url };
        report({
          action: 'unwrapped',
          kind: 'property',
          message: `Markdown link cannot wrap "${split.firstType ?? 'content'}"; its link destination was omitted for that content.`,
          nodeType: 'link',
        });
        return split.nodes;
      },
      encode: ({ encodePhrasing, node, preserve }) => {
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

  if (has('mention')) {
    const type = typeOf('mention') ?? 'mention';
    pushElement('mention', type, ['ref', 'label'], {
      decode: (ctx) => {
        const url = ctx.node.url ?? '';
        const ref = url.startsWith('mention:')
          ? decodeReferenceComponent(url.slice(8))
          : null;
        if (!isNonBlank(ref)) return undefined;
        if (!ctx.node.children?.length) {
          return { children: [{ ...ctx.marks, text: '' }], ref, type };
        }
        const { rawLabel, resolvedMarks } = extractLinkLabel(
          ctx,
          ctx.node.children,
          'mention'
        );
        return {
          ...(isNonBlank(rawLabel) && rawLabel !== ref
            ? { label: rawLabel }
            : {}),
          children: [{ ...resolvedMarks, text: '' }],
          ref,
          type,
        };
      },
      encode: ({ encodePhrasing, node, preserve }) => {
        const ref = typeof node.ref === 'string' ? node.ref : '';
        const leaf = isTextNode(node.children[0])
          ? node.children[0]
          : { text: '' };
        preserve('ref', 'label');
        return {
          children: encodePhrasing([
            { ...leaf, text: isNonBlank(node.label) ? node.label : ref },
          ]),
          type: 'link',
          url: `mention:${encodeReferenceComponent(ref)}`,
        };
      },
      node: 'link',
      priority: 10,
    });
  }

  if (has('reference')) {
    const type = typeOf('reference') ?? 'reference';
    const okRef = (v: unknown): v is string =>
      isNonBlank(v) && !v.includes('\u0000');
    pushElement(
      'reference',
      type,
      [
        'ref',
        'alias',
        'blockId',
        'embed',
        'heading',
        'label',
        'quote',
        'revision',
        'root',
      ],
      [
        {
          decode: (ctx) => {
            const url = ctx.node.url ?? '';
            if (!url.startsWith('ref:')) return undefined;
            const [beforeHash, rawFrag] = splitAt(url.slice(4), '#');
            const [rawRef, rawQ] = splitAt(beforeHash, '?');
            const ref = decodeReferenceComponent(rawRef);
            if (!okRef(ref)) return undefined;
            const out: Record<string, unknown> = { ref, type };
            if (rawFrag) {
              const dec = decodeReferenceComponent(rawFrag);
              if (dec === null) return undefined;
              if (okRef(dec)) out.blockId = dec;
            }
            let hasAlias = false;
            for (const pair of rawQ ? rawQ.split('&') : []) {
              if (!pair) continue;
              const [rk, rv = ''] = splitAt(pair, '=');
              const [k, v] = [
                decodeReferenceComponent(rk),
                decodeReferenceComponent(rv),
              ];
              if (k === null || v === null) return undefined;
              if (k === 'alias' && v === '1') hasAlias = true;
              else if (k === 'embed' && (v === '1' || v === 'true')) {
                out.embed = true;
              } else if (k === 'quote') {
                const n = v.replace(/\r\n?/g, '\n');
                if (okRef(n)) out.quote = n;
              } else if (/^(?:root|rev|label|heading)$/.test(k) && okRef(v)) {
                out[k === 'rev' ? 'revision' : k] = v;
              }
            }
            const tQuote =
              typeof ctx.node.title === 'string'
                ? ctx.node.title.replace(/\r\n?/g, '\n')
                : undefined;
            if (!out.quote && okRef(tQuote)) out.quote = tQuote;
            if (!ctx.node.children?.length) {
              return { ...out, children: [{ ...ctx.marks, text: '' }], type };
            }
            const { rawLabel, resolvedMarks } = extractLinkLabel(
              ctx,
              ctx.node.children,
              'reference'
            );
            if (hasAlias && okRef(rawLabel)) out.alias = rawLabel;
            else if (
              !hasAlias &&
              !out.label &&
              okRef(rawLabel) &&
              rawLabel !== ref
            ) {
              out.label = rawLabel;
            }
            return { ...out, children: [{ ...resolvedMarks, text: '' }], type };
          },
          encode: ({ encodePhrasing, node, pluginState, preserve }) => {
            const fmt = (pluginState as { markdownFormat?: string } | undefined)
              ?.markdownFormat;
            const leaf = isTextNode(node.children[0])
              ? node.children[0]
              : { text: '' };
            const str = (k: string) =>
              typeof node[k] === 'string' ? node[k] : undefined;
            const [ref, alias, blockId, heading, label, quote, revision, root] =
              [
                str('ref') ?? '',
                str('alias'),
                str('blockId'),
                str('heading'),
                str('label'),
                str('quote'),
                str('revision'),
                str('root'),
              ];
            const embed = Boolean(node.embed);
            preserve('ref');
            if (
              fmt === 'wikilink' &&
              !leaf.code &&
              !root &&
              !revision &&
              !label &&
              !quote &&
              !(heading && blockId) &&
              !/[\n\r|\]#[\\]/.test(ref) &&
              (!heading || !/[\n\r|\][#\\]/.test(heading)) &&
              (!blockId || !/[\n\r|\][#^\\]/.test(blockId)) &&
              (!alias || !/[\n\r|\][\\]/.test(alias))
            ) {
              for (const k of ['alias', 'blockId', 'embed', 'heading']) {
                if (node[k]) preserve(k);
              }
              return {
                ...(alias ? { alias } : {}),
                ...(blockId ? { blockId } : {}),
                ...(embed ? { embed: true } : {}),
                ...(heading ? { heading } : {}),
                target: ref,
                type: 'wikilink',
              };
            }
            const params: string[] = [];
            const addP = (prop: string, param: string, v?: string) => {
              if (!v) return;
              preserve(prop);
              params.push(`${param}=${encodeReferenceComponent(v)}`);
            };
            addP('root', 'root', root);
            addP('revision', 'rev', revision);
            addP('heading', 'heading', heading);
            if (embed) {
              preserve('embed');
              params.push('embed=1');
            }
            if (alias) {
              preserve('alias');
              params.push('alias=1');
              addP('label', 'label', label);
            } else if (label) {
              preserve('label');
              if (label === ref) {
                params.push(`label=${encodeReferenceComponent(label)}`);
              }
            }
            let title: string | undefined;
            if (quote) {
              preserve('quote');
              const n = quote.replace(/\r\n?/g, '\n');
              if (n.includes('\n')) {
                params.push(`quote=${encodeReferenceComponent(n)}`);
              } else title = n;
            }
            if (blockId) preserve('blockId');
            return {
              children: encodePhrasing([
                { ...leaf, text: alias ?? label ?? ref },
              ]),
              ...(title !== undefined ? { title } : {}),
              type: 'link',
              url: `ref:${encodeReferenceComponent(ref)}${params.length ? `?${params.join('&')}` : ''}${blockId ? `#${encodeReferenceComponent(blockId)}` : ''}`,
            };
          },
          node: 'link',
          priority: 11,
        },
        {
          decode: ({ marks, node }) =>
            okRef(node.target)
              ? {
                  ...(okRef(node.alias) ? { alias: node.alias } : {}),
                  ...(okRef(node.blockId) ? { blockId: node.blockId } : {}),
                  children: [{ ...marks, text: '' }],
                  ...(node.embed ? { embed: true } : {}),
                  ...(okRef(node.heading) ? { heading: node.heading } : {}),
                  ref: node.target,
                  type,
                }
              : undefined,
          node: 'wikilink',
          priority: 11,
        },
      ]
    );
  }
};
