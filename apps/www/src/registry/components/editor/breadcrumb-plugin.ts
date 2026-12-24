import {
  type CodecEntry,
  definePlugin,
  docxRule,
  type ElementOf,
  htmlRule,
  markdownRule,
  plainTextRule,
  pluginStoreFacet,
  provide,
  schemaContribution,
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
export const BaseBreadcrumbBlockPlugin = definePlugin({
  key: 'breadcrumbBlock',
  build() {
    return [
      schemaContribution(
        {
          element: {
            blockContent: true,
            type: BREADCRUMB_BLOCK_TYPE,
            void: 'block',
          },
        },
        'breadcrumbBlock'
      ),
      provide(pluginStoreFacet, {
        key: 'breadcrumbBlock',
        initialState: {
          /** The page trail, root first, ending with the current page. */
          items: [] as readonly BreadcrumbItem[],
        },
      }),
      docxRule(BREADCRUMB_BLOCK_TYPE, {
        dropped:
          'Breadcrumbs show the live page path and are not written to .docx files.',
        text: () => '',
      } as unknown as CodecEntry),
      htmlRule(BREADCRUMB_BLOCK_TYPE, {
        decode: ({ preserve }: { preserve: any }) => {
          preserve('data-breadcrumb');

          return { children: [{ text: '' }] };
        },
        encode: ({ content }: { content: any }) => ({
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
      } as unknown as CodecEntry),
      markdownRule(BREADCRUMB_BLOCK_TYPE, {
        decode: () => ({
          children: [{ text: '' }],
          type: BREADCRUMB_BLOCK_TYPE,
        }),
        encode: () => ({
          attributes: [],
          children: [],
          name: BREADCRUMB_BLOCK_TYPE,
          type: 'mdxJsxFlowElement',
        }),
        priority: 0,
        tag: BREADCRUMB_BLOCK_TYPE,
      } as unknown as CodecEntry),
      plainTextRule(BREADCRUMB_BLOCK_TYPE, {
        encode: () => '',
      }),
    ];
  },
});

export type BreadcrumbBlockElement = ElementOf<
  typeof BaseBreadcrumbBlockPlugin
>;
