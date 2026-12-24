import {
  definePlugin,
  type ElementOf,
  type Descendant,
  txLocate,
  isElementType,
  blocksInsert,
  nodesBlock,
  nodesSome,
} from 'platejs';

export const BREADCRUMB_BLOCK_TYPE = 'breadcrumb';

export type BreadcrumbItem = Readonly<{
  /** Emoji or app icon key, rendered by the host. */
  icon?: string | null;
  id: string;
  title: string;
}>;

/**
 * Breadcrumb block: a void marker that shows where the page sits. The trail
 * comes from the host (plugin state or a React provider), never from the
 * document, so moving a page never leaves a stale path behind.
 */
export const BaseBreadcrumbBlockPlugin = definePlugin('breadcrumbBlock', {
  initialState: {
    /** The page trail, root first, ending with the current page. */
    items: [] as readonly BreadcrumbItem[],
  },
  schema: {
    element: {
      blockContent: true,
      type: BREADCRUMB_BLOCK_TYPE,
      void: 'block',
    },
  },
  update: ({ tx }) => {
    const insert = (options: Readonly<{ select?: boolean }> = {}): boolean => {
      const block = nodesBlock(tx);

      if (!block) return false;

      const inserted = blocksInsert(
        tx,
        { children: [{ text: '' }], type: BREADCRUMB_BLOCK_TYPE },
        {
          after: block[1],
          replaceEmpty: true,
          select: options.select ?? true,
        }
      );

      return inserted !== undefined;
    };

    return {
      /** Inserts a breadcrumb after the selected block. */
      insert: txLocate(false, insert),
      /** Inserts a breadcrumb unless the page already has one. */
      upsert: txLocate(
        false,
        (options: Readonly<{ select?: boolean }> = {}): boolean =>
          !nodesSome(tx, {
            at: [],
            match: (node: Descendant) =>
              isElementType(node, BREADCRUMB_BLOCK_TYPE),
          }) && insert(options)
      ),
    };
  },
  formats: ({ defineFormats, schema: { type } }) =>
    defineFormats({
      docx: {
        dropped:
          'Breadcrumbs show the live page path and are not written to .docx files.',
        text: () => '',
      },
      html: {
        decode: ({ preserve }) => {
          preserve('data-breadcrumb');

          return { children: [{ text: '' }] };
        },
        encode: ({ content }) => ({
          attributes: {
            'aria-label': 'Breadcrumb',
            'data-breadcrumb': 'true',
            role: 'navigation',
          },
          children: content,
          tag: 'div',
        }),
        match: [
          { attributes: { 'data-breadcrumb': true }, tag: 'div' },
          { attributes: { 'data-breadcrumb': true }, tag: 'nav' },
        ],
        priority: 28,
      },
      markdown: {
        decode: () => ({ children: [{ text: '' }], type }),
        encode: () => ({
          attributes: [],
          children: [],
          name: type,
          type: 'mdxJsxFlowElement',
        }),
        priority: 0,
        tag: type,
      },
      plainText: {
        encode: () => '',
      },
    }),
});

export type BreadcrumbBlockElement = ElementOf<
  typeof BaseBreadcrumbBlockPlugin
>;
