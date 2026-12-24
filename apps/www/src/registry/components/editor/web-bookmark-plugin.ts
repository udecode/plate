import {
  definePlugin,
  type ElementOf,
  property,
  txLocate,
  blocksInsert,
  nodesBlock,
} from 'platejs';

export const WEB_BOOKMARK_TYPE = 'web_bookmark';

const SCHEME_REGEX = /^[a-z][\d+.a-z-]*:(?!\d)/i;

/**
 * Returns a safe `http(s)` URL, or `undefined`. A bare domain such as
 * `platejs.org` gets `https://`; other schemes and URLs with credentials are
 * refused.
 */
export const sanitizeBookmarkUrl = (raw: unknown): string | undefined => {
  if (typeof raw !== 'string') return undefined;

  const trimmed = raw.trim();

  if (!trimmed || /\s/.test(trimmed)) return undefined;

  const bare = !SCHEME_REGEX.test(trimmed);
  let url: URL;

  try {
    url = new URL(bare ? `https://${trimmed.replace(/^\/\//, '')}` : trimmed);
  } catch {
    return undefined;
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
  if (url.username || url.password || !url.hostname) return undefined;
  if (bare && !url.hostname.includes('.')) return undefined;

  return url.href;
};

const isSafeUrl = (value: unknown): value is string =>
  sanitizeBookmarkUrl(value) !== undefined;

const TEXT_LIMITS = { description: 1000, siteName: 120, title: 300 } as const;

export type WebBookmarkProps = Readonly<{
  description?: string;
  favicon?: string;
  image?: string;
  siteName?: string;
  title?: string;
  url?: string;
}>;

/** Keeps only safe URLs and bounded text, dropping empty fields. */
export const sanitizeWebBookmarkProps = (
  raw: Readonly<Record<string, unknown>>
): WebBookmarkProps => {
  const props: Record<string, string> = {};

  for (const key of ['url', 'image', 'favicon'] as const) {
    const url = sanitizeBookmarkUrl(raw[key]);

    if (url) props[key] = url;
  }
  for (const [key, limit] of Object.entries(TEXT_LIMITS)) {
    const value = raw[key];

    if (typeof value === 'string' && value.trim()) {
      props[key] = value.trim().slice(0, limit);
    }
  }

  return props;
};

const HTML_ATTRIBUTES = {
  description: 'data-description',
  favicon: 'data-favicon',
  image: 'data-image',
  siteName: 'data-site-name',
  title: 'data-title',
} as const;

/**
 * Web bookmark: a void block holding a link and its preview metadata. It
 * stores `url`/`image`/`favicon` rather than media fields (`src`, `poster`),
 * so it never loads as embedded media.
 */
export const BaseWebBookmarkPlugin = definePlugin('webBookmark', {
  schema: {
    element: {
      blockContent: true,
      properties: {
        description: property.string(),
        favicon: property.string({ validate: isSafeUrl, validationVersion: 1 }),
        image: property.string({ validate: isSafeUrl, validationVersion: 1 }),
        siteName: property.string(),
        title: property.string(),
        url: property.string({ validate: isSafeUrl, validationVersion: 1 }),
      },
      type: WEB_BOOKMARK_TYPE,
      void: 'block',
    },
  },
  update: ({ tx }) => ({
    /** Inserts a bookmark after the selected block, or an empty one to fill in. */
    insert: txLocate(
      false,
      (
        props: WebBookmarkProps = {},
        options: Readonly<{ select?: boolean }> = {}
      ): boolean => {
        const block = nodesBlock(tx);

        if (!block) return false;

        const inserted = blocksInsert(
          tx,
          {
            ...sanitizeWebBookmarkProps(props),
            children: [{ text: '' }],
            type: WEB_BOOKMARK_TYPE,
          },
          {
            after: block[1],
            replaceEmpty: true,
            select: options.select ?? true,
          }
        );

        return inserted !== undefined;
      }
    ),
  }),
  formats: ({ defineFormats, schema: { type } }) =>
    defineFormats({
      docx: {
        encode: ({ node }) => {
          const url = sanitizeBookmarkUrl(node.url);

          return {
            children: url
              ? [
                  {
                    children: [{ kind: 'text', text: node.title || url }],
                    kind: 'link',
                    url,
                  },
                ]
              : [{ kind: 'text', text: '' }],
            kind: 'paragraph',
          };
        },
      },
      html: {
        decode: ({ element, preserve }) => {
          preserve(
            'data-web-bookmark',
            'href',
            ...Object.values(HTML_ATTRIBUTES)
          );

          return {
            ...sanitizeWebBookmarkProps({
              description: element.getAttribute(HTML_ATTRIBUTES.description),
              favicon: element.getAttribute(HTML_ATTRIBUTES.favicon),
              image: element.getAttribute(HTML_ATTRIBUTES.image),
              siteName: element.getAttribute(HTML_ATTRIBUTES.siteName),
              title: element.getAttribute(HTML_ATTRIBUTES.title),
              url: element.getAttribute('href'),
            }),
            children: [{ text: '' }],
          };
        },
        encode: ({ content, node, preserve }) => {
          preserve(
            'url',
            'title',
            'description',
            'image',
            'favicon',
            'siteName'
          );

          const url = sanitizeBookmarkUrl(node.url);

          return {
            attributes: {
              'data-web-bookmark': 'true',
              [HTML_ATTRIBUTES.description]: node.description,
              [HTML_ATTRIBUTES.favicon]: node.favicon,
              [HTML_ATTRIBUTES.image]: node.image,
              [HTML_ATTRIBUTES.siteName]: node.siteName,
              [HTML_ATTRIBUTES.title]: node.title,
              href: url,
            },
            children: [content, { text: node.title || url || '' }],
            tag: 'a',
          };
        },
        match: [{ attributes: { 'data-web-bookmark': true }, tag: 'a' }],
        priority: 28,
      },
      markdown: {
        decode: ({ readTagAttributes }) => {
          const { attributes, properties } = readTagAttributes();

          return {
            ...sanitizeWebBookmarkProps({ ...attributes, ...properties }),
            children: [{ text: '' }],
            type,
          };
        },
        encode: ({ encodeNodeAttributes }) => ({
          attributes: encodeNodeAttributes(),
          children: [],
          name: type,
          type: 'mdxJsxFlowElement',
        }),
        priority: 0,
        tag: type,
      },
      plainText: {
        encode: ({ node }) => sanitizeBookmarkUrl(node.url) ?? '',
      },
    }),
});

export type WebBookmarkElement = ElementOf<typeof BaseWebBookmarkPlugin>;
