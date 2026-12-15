import { ensureBlockChildren } from './pipeline-shared';
import type {
  InterchangeConverter,
  InterchangeDowncastContext,
  InterchangeElementNode,
} from './types';

const isFillElementId = (id: string) => /^fill\.\d+$/.test(id);

const isExportableElementId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && !isFillElementId(value);

const exportIdAttr = (
  record: Readonly<Record<string, unknown>>,
  ctx: InterchangeDowncastContext,
  attrs: Record<string, string>
): void => {
  if (isExportableElementId(record.id) && ctx.consumeProperty('id')) {
    attrs.id = record.id;
  }
};

const readIdAttr = (
  node: InterchangeElementNode,
  consume: (name: string) => boolean
): Readonly<{ id?: string }> =>
  Object.hasOwn(node.attributes, 'id') &&
  node.attributes.id.length > 0 &&
  consume('id')
    ? { id: node.attributes.id }
    : {};

const createSimpleElementConverter = (
  id: string,
  tag: string,
  type = tag,
  isVoid = false
): InterchangeConverter =>
  Object.freeze<InterchangeConverter>({
    downcast: {
      convert: (node, ctx) => {
        const attrs: Record<string, string> = {};

        exportIdAttr(node, ctx, attrs);

        return {
          action: 'replace',
          nodes: [
            Object.freeze({
              attributes: Object.freeze(attrs),
              children: isVoid
                ? Object.freeze([])
                : ctx.convertChildren(node.children),
              kind: 'element',
              tag,
            }),
          ],
        };
      },
      match: type,
      role: 'element',
    },
    id,
    priority: 'normal',
    upcast: {
      convert: (node, ctx) => {
        if (!ctx.consume.element()) return undefined;

        return {
          action: 'replace',
          nodes: [
            {
              ...readIdAttr(node, ctx.consume.attribute),
              children: isVoid
                ? [{ text: '' }]
                : ensureBlockChildren(ctx.convertChildren()),
              type,
            },
          ],
        };
      },
      match: tag,
      role: 'element',
    },
  });

/**
 * Neutral standard HTML bidirectional converter preset covering
 * paragraphs, headings (`h1`-`h6`), blockquotes, code blocks, lists (with
 * `listId`/`listType`/`indent`/`listStart` continuity), links, images, tables,
 * horizontal rules, and core inline marks (`bold`, `italic`, `underline`,
 * `strikethrough`, `code`).
 */
export const createStandardHtmlConverters =
  (): readonly InterchangeConverter[] =>
    Object.freeze([
      createSimpleElementConverter('standard:paragraph', 'p'),
      ...([1, 2, 3, 4, 5, 6] as const).map((level) =>
        createSimpleElementConverter(`standard:h${level}`, `h${level}`)
      ),
      createSimpleElementConverter('standard:blockquote', 'blockquote'),
      Object.freeze<InterchangeConverter>({
        downcast: {
          convert: (node, ctx) => {
            const record = node as Readonly<Record<string, unknown>>;
            const attrs: Record<string, string> = {};

            exportIdAttr(record, ctx, attrs);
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
            const lang = ctx.consume.attribute('data-lang')
              ? node.attributes['data-lang']
              : undefined;

            return {
              action: 'replace',
              nodes: [
                {
                  ...readIdAttr(node, ctx.consume.attribute),
                  ...(lang ? { lang } : {}),
                  children: ensureBlockChildren(ctx.convertChildren()),
                  type: 'code_block',
                },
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

            if (
              typeof record.listType === 'string' &&
              ctx.consumeProperty('listType')
            ) {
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
            if (!ctx.consume.attribute('data-list-type')) return undefined;
            const props: Record<string, string | number> = {
              listType: node.attributes['data-list-type'],
            };

            if (ctx.consume.attribute('data-list-id')) {
              props.listId = node.attributes['data-list-id'];
            }
            if (ctx.consume.attribute('data-indent')) {
              const parsed = Number.parseInt(
                node.attributes['data-indent'],
                10
              );

              if (Number.isSafeInteger(parsed) && parsed >= 0) {
                props.indent = parsed;
              }
            }
            if (ctx.consume.attribute('data-list-start')) {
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
            exportIdAttr(record, ctx, attrs);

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
            if (!ctx.consume.hasAttribute('href') || !ctx.consume.element()) {
              return undefined;
            }
            ctx.consume.attribute('href');

            return {
              action: 'replace',
              nodes: [
                {
                  ...readIdAttr(node, ctx.consume.attribute),
                  children: ensureBlockChildren(ctx.convertChildren()),
                  type: 'a',
                  url: node.attributes.href,
                },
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
            exportIdAttr(record, ctx, attrs);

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
            if (!ctx.consume.hasAttribute('src') || !ctx.consume.element()) {
              return undefined;
            }
            ctx.consume.attribute('src');
            const alt = ctx.consume.attribute('alt')
              ? node.attributes.alt
              : undefined;

            return {
              action: 'replace',
              nodes: [
                {
                  ...readIdAttr(node, ctx.consume.attribute),
                  ...(alt !== undefined ? { alt } : {}),
                  children: [{ text: '' }],
                  type: 'img',
                  url: node.attributes.src,
                },
              ],
            };
          },
          match: 'img',
          role: 'element',
        },
      }),
      createSimpleElementConverter('standard:hr', 'hr', 'hr', true),
      ...(['table', 'tr', 'td', 'th'] as const).map((tag) =>
        createSimpleElementConverter(`standard:${tag}`, tag)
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
            convert: (node) =>
              (node as Readonly<Record<string, unknown>>)[markKey] === true
                ? { action: 'wrap', tag: downcastTag }
                : undefined,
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
    ]);
