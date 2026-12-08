import { isFillElementId } from '../core/element-id';
import type { Descendant } from '../index';
import type { InterchangeConverter, InterchangeElementNode } from './types';

const isExportableElementId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && !isFillElementId(value);

const ensureChildren = (
  children: readonly Descendant[]
): readonly Descendant[] =>
  children.length > 0 ? children : Object.freeze([Object.freeze({ text: '' })]);

const readIdAttr = (
  node: InterchangeElementNode,
  consume: (name: string) => boolean
): Readonly<{ id?: string }> => {
  if (
    Object.hasOwn(node.attributes, 'id') &&
    node.attributes.id.length > 0 &&
    consume('id')
  ) {
    return { id: node.attributes.id };
  }

  return {};
};

/**
 * Neutral standard HTML bidirectional converter preset covering
 * paragraphs, headings (`h1`-`h6`), blockquotes, code blocks, lists (with
 * `listId`/`listType`/`indent`/`listStart` continuity), links, images, tables,
 * horizontal rules, and core inline marks (`bold`, `italic`, `underline`,
 * `strikethrough`, `code`).
 */
export const createStandardHtmlConverters =
  (): readonly InterchangeConverter[] => {
    const converters: InterchangeConverter[] = [
      Object.freeze<InterchangeConverter>({
        downcast: {
          convert: (node, ctx) => {
            const attrs: Record<string, string> = {};
            const { id } = node as Readonly<Record<string, unknown>>;

            if (isExportableElementId(id) && ctx.consumeProperty('id')) {
              attrs.id = id;
            }

            return {
              action: 'replace',
              nodes: [
                Object.freeze({
                  attributes: Object.freeze(attrs),
                  children: ctx.convertChildren(node.children),
                  kind: 'element',
                  tag: 'p',
                }),
              ],
            };
          },
          match: 'p',
          role: 'element',
        },
        id: 'standard:paragraph',
        priority: 'normal',
        upcast: {
          convert: (node, ctx) => {
            if (!ctx.consume.element()) return undefined;
            const idProp = readIdAttr(node, ctx.consume.attribute);

            return {
              action: 'replace',
              nodes: [
                Object.freeze({
                  ...idProp,
                  children: ensureChildren(ctx.convertChildren()),
                  type: 'p',
                }),
              ],
            };
          },
          match: 'p',
          role: 'element',
        },
      }),
      ...([1, 2, 3, 4, 5, 6] as const).map((level): InterchangeConverter => {
        const tag = `h${level}`;

        return Object.freeze<InterchangeConverter>({
          downcast: {
            convert: (node, ctx) => {
              const attrs: Record<string, string> = {};
              const { id } = node as Readonly<Record<string, unknown>>;

              if (isExportableElementId(id) && ctx.consumeProperty('id')) {
                attrs.id = id;
              }

              return {
                action: 'replace',
                nodes: [
                  Object.freeze({
                    attributes: Object.freeze(attrs),
                    children: ctx.convertChildren(node.children),
                    kind: 'element',
                    tag,
                  }),
                ],
              };
            },
            match: tag,
            role: 'element',
          },
          id: `standard:${tag}`,
          priority: 'normal',
          upcast: {
            convert: (node, ctx) => {
              if (!ctx.consume.element()) return undefined;
              const idProp = readIdAttr(node, ctx.consume.attribute);

              return {
                action: 'replace',
                nodes: [
                  Object.freeze({
                    ...idProp,
                    children: ensureChildren(ctx.convertChildren()),
                    type: tag,
                  }),
                ],
              };
            },
            match: tag,
            role: 'element',
          },
        });
      }),
      Object.freeze<InterchangeConverter>({
        downcast: {
          convert: (node, ctx) => {
            const attrs: Record<string, string> = {};
            const { id } = node as Readonly<Record<string, unknown>>;

            if (isExportableElementId(id) && ctx.consumeProperty('id')) {
              attrs.id = id;
            }

            return {
              action: 'replace',
              nodes: [
                Object.freeze({
                  attributes: Object.freeze(attrs),
                  children: ctx.convertChildren(node.children),
                  kind: 'element',
                  tag: 'blockquote',
                }),
              ],
            };
          },
          match: 'blockquote',
          role: 'element',
        },
        id: 'standard:blockquote',
        priority: 'normal',
        upcast: {
          convert: (node, ctx) => {
            if (!ctx.consume.element()) return undefined;
            const idProp = readIdAttr(node, ctx.consume.attribute);

            return {
              action: 'replace',
              nodes: [
                Object.freeze({
                  ...idProp,
                  children: ensureChildren(ctx.convertChildren()),
                  type: 'blockquote',
                }),
              ],
            };
          },
          match: 'blockquote',
          role: 'element',
        },
      }),
      Object.freeze<InterchangeConverter>({
        downcast: {
          convert: (node, ctx) => {
            const record = node as Readonly<Record<string, unknown>>;
            const attrs: Record<string, string> = {};

            if (isExportableElementId(record.id) && ctx.consumeProperty('id')) {
              attrs.id = record.id;
            }
            if (
              typeof record.lang === 'string' &&
              ctx.consumeProperty('lang')
            ) {
              attrs['data-lang'] = record.lang;
            }

            return {
              action: 'replace',
              nodes: [
                Object.freeze({
                  attributes: Object.freeze(attrs),
                  children: ctx.convertChildren(node.children),
                  kind: 'element',
                  tag: 'pre',
                }),
              ],
            };
          },
          match: 'code_block',
          role: 'element',
        },
        id: 'standard:code-block',
        priority: 'normal',
        upcast: {
          convert: (node, ctx) => {
            if (!ctx.consume.element()) return undefined;
            const idProp = readIdAttr(node, ctx.consume.attribute);
            const lang =
              ctx.consume.hasAttribute('data-lang') &&
              ctx.consume.attribute('data-lang')
                ? node.attributes['data-lang']
                : undefined;

            return {
              action: 'replace',
              nodes: [
                Object.freeze({
                  ...idProp,
                  ...(lang ? { lang } : {}),
                  children: ensureChildren(ctx.convertChildren()),
                  type: 'code_block',
                }),
              ],
            };
          },
          match: 'pre',
          role: 'element',
        },
      }),
      Object.freeze<InterchangeConverter>({
        downcast: {
          convert: (node, ctx) => {
            const record = node as Readonly<Record<string, unknown>>;
            const attrs: Record<string, string> = {};

            if (typeof record.listType === 'string') {
              attrs['data-list-type'] = record.listType;
            }
            if (
              typeof record.listId === 'string' &&
              ctx.consumeProperty('listId')
            ) {
              attrs['data-list-id'] = record.listId;
            }
            if (
              typeof record.indent === 'number' &&
              ctx.consumeProperty('indent')
            ) {
              attrs['data-indent'] = String(record.indent);
            }
            if (
              typeof record.listStart === 'number' &&
              ctx.consumeProperty('listStart')
            ) {
              attrs['data-list-start'] = String(record.listStart);
            }

            return { action: 'patch', attributes: Object.freeze(attrs) };
          },
          match: { key: 'listType' },
          role: 'attribute',
        },
        id: 'standard:list-attributes',
        priority: 'high',
        upcast: {
          convert: (node, ctx) => {
            if (!ctx.consume.hasAttribute('data-list-type')) return undefined;
            ctx.consume.attribute('data-list-type');
            const props: Record<string, string | number> = {
              listType: node.attributes['data-list-type'],
            };

            if (
              ctx.consume.hasAttribute('data-list-id') &&
              ctx.consume.attribute('data-list-id')
            ) {
              props.listId = node.attributes['data-list-id'];
            }
            if (
              ctx.consume.hasAttribute('data-indent') &&
              ctx.consume.attribute('data-indent')
            ) {
              const parsed = Number.parseInt(
                node.attributes['data-indent'],
                10
              );

              if (Number.isSafeInteger(parsed) && parsed >= 0) {
                props.indent = parsed;
              }
            }
            if (
              ctx.consume.hasAttribute('data-list-start') &&
              ctx.consume.attribute('data-list-start')
            ) {
              const parsed = Number.parseInt(
                node.attributes['data-list-start'],
                10
              );

              if (Number.isSafeInteger(parsed) && parsed >= 1) {
                props.listStart = parsed;
              }
            }

            return { action: 'patch', properties: Object.freeze(props) };
          },
          match: { attributes: ['data-list-type'] },
          role: 'attribute',
        },
      }),
      Object.freeze<InterchangeConverter>({
        downcast: {
          convert: (node, ctx) => {
            const record = node as Readonly<Record<string, unknown>>;
            const attrs: Record<string, string> = {};

            if (typeof record.url === 'string' && ctx.consumeProperty('url')) {
              attrs.href = record.url;
            }
            if (isExportableElementId(record.id) && ctx.consumeProperty('id')) {
              attrs.id = record.id;
            }

            return {
              action: 'replace',
              nodes: [
                Object.freeze({
                  attributes: Object.freeze(attrs),
                  children: ctx.convertChildren(node.children),
                  kind: 'element',
                  tag: 'a',
                }),
              ],
            };
          },
          match: 'a',
          role: 'element',
        },
        id: 'standard:link',
        priority: 'normal',
        upcast: {
          convert: (node, ctx) => {
            if (!ctx.consume.hasAttribute('href')) return undefined;
            if (!ctx.consume.element()) return undefined;
            ctx.consume.attribute('href');
            const idProp = readIdAttr(node, ctx.consume.attribute);

            return {
              action: 'replace',
              nodes: [
                Object.freeze({
                  ...idProp,
                  children: ensureChildren(ctx.convertChildren()),
                  type: 'a',
                  url: node.attributes.href,
                }),
              ],
            };
          },
          match: 'a',
          role: 'element',
        },
      }),
      Object.freeze<InterchangeConverter>({
        downcast: {
          convert: (node, ctx) => {
            const record = node as Readonly<Record<string, unknown>>;
            const attrs: Record<string, string> = {};

            if (typeof record.url === 'string' && ctx.consumeProperty('url')) {
              attrs.src = record.url;
            }
            if (typeof record.alt === 'string' && ctx.consumeProperty('alt')) {
              attrs.alt = record.alt;
            }
            if (isExportableElementId(record.id) && ctx.consumeProperty('id')) {
              attrs.id = record.id;
            }

            return {
              action: 'replace',
              nodes: [
                Object.freeze({
                  attributes: Object.freeze(attrs),
                  children: Object.freeze([]),
                  kind: 'element',
                  tag: 'img',
                }),
              ],
            };
          },
          match: 'img',
          role: 'element',
        },
        id: 'standard:image',
        priority: 'normal',
        upcast: {
          convert: (node, ctx) => {
            if (!ctx.consume.hasAttribute('src')) return undefined;
            if (!ctx.consume.element()) return undefined;
            ctx.consume.attribute('src');
            const idProp = readIdAttr(node, ctx.consume.attribute);
            const alt =
              ctx.consume.hasAttribute('alt') && ctx.consume.attribute('alt')
                ? node.attributes.alt
                : undefined;

            return {
              action: 'replace',
              nodes: [
                Object.freeze({
                  ...idProp,
                  ...(alt !== undefined ? { alt } : {}),
                  children: Object.freeze([Object.freeze({ text: '' })]),
                  type: 'img',
                  url: node.attributes.src,
                }),
              ],
            };
          },
          match: 'img',
          role: 'element',
        },
      }),
      Object.freeze<InterchangeConverter>({
        downcast: {
          convert: () => ({
            action: 'replace',
            nodes: [
              Object.freeze({
                attributes: Object.freeze({}),
                children: Object.freeze([]),
                kind: 'element',
                tag: 'hr',
              }),
            ],
          }),
          match: 'hr',
          role: 'element',
        },
        id: 'standard:hr',
        priority: 'normal',
        upcast: {
          convert: (node, ctx) => {
            if (!ctx.consume.element()) return undefined;
            const idProp = readIdAttr(node, ctx.consume.attribute);

            return {
              action: 'replace',
              nodes: [
                Object.freeze({
                  ...idProp,
                  children: Object.freeze([Object.freeze({ text: '' })]),
                  type: 'hr',
                }),
              ],
            };
          },
          match: 'hr',
          role: 'element',
        },
      }),
      ...(
        [
          ['table', 'table'],
          ['tr', 'tr'],
          ['td', 'td'],
          ['th', 'th'],
        ] as const
      ).map(([tag, type]): InterchangeConverter =>
        Object.freeze<InterchangeConverter>({
          downcast: {
            convert: (node, ctx) => {
              const attrs: Record<string, string> = {};
              const { id } = node as Readonly<Record<string, unknown>>;

              if (isExportableElementId(id) && ctx.consumeProperty('id')) {
                attrs.id = id;
              }

              return {
                action: 'replace',
                nodes: [
                  Object.freeze({
                    attributes: Object.freeze(attrs),
                    children: ctx.convertChildren(node.children),
                    kind: 'element',
                    tag,
                  }),
                ],
              };
            },
            match: type,
            role: 'element',
          },
          id: `standard:${type}`,
          priority: 'normal',
          upcast: {
            convert: (node, ctx) => {
              if (!ctx.consume.element()) return undefined;
              const idProp = readIdAttr(node, ctx.consume.attribute);

              return {
                action: 'replace',
                nodes: [
                  Object.freeze({
                    ...idProp,
                    children: ensureChildren(ctx.convertChildren()),
                    type,
                  }),
                ],
              };
            },
            match: tag,
            role: 'element',
          },
        })
      ),
      ...(
        [
          ['bold', ['strong', 'b'], 'strong'],
          ['italic', ['em', 'i'], 'em'],
          ['underline', ['u'], 'u'],
          ['strikethrough', ['s', 'strike', 'del'], 's'],
          ['code', ['code'], 'code'],
        ] as const
      ).map(([markKey, upcastTags, downcastTag]): InterchangeConverter =>
        Object.freeze<InterchangeConverter>({
          downcast: {
            convert: (node) => {
              if (
                (node as Readonly<Record<string, unknown>>)[markKey] !== true
              ) {
                return undefined;
              }

              return { action: 'wrap', tag: downcastTag };
            },
            match: { key: markKey },
            role: 'mark',
          },
          id: `standard:mark-${markKey}`,
          priority: 'normal',
          upcast: {
            convert: () => ({
              action: 'mark',
              marks: Object.freeze({ [markKey]: true }),
            }),
            match: upcastTags,
            role: 'mark',
          },
        })
      ),
    ];

    return Object.freeze(converters);
  };
