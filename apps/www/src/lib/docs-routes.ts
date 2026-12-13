import type { RegistryItem } from 'shadcn/schema';

const MDX_EXTENSION_REGEX = /\.mdx$/;
const CN_EXTENSION_REGEX = /\.cn$/;
const ROUTE_GROUP_REGEX = /^\(.+\)$/;

export const RETIRED_COMPONENT_DOC_NAMES = new Set([
  'ai',
  'ai-menu',
  'block-list',
  'blockquote',
  'board',
  'callout',
  'code',
  'code-block',
  'column',
  'comment',
  'copilot',
  'date',
  'details',
  'dnd',
  'emoji',
  'find',
  'footnote',
  'heading',
  'highlight',
  'horizontal-rule',
  'ink',
  'kbd',
  'link',
  'lint',
  'math',
  'media',
  'media-audio',
  'media-embed',
  'media-file',
  'media-image',
  'media-preview-dialog',
  'media-toolbar',
  'media-video',
  'mention',
  'prompt-editor',
  'reference',
  'slash',
  'suggestion',
  'table',
  'toc',
  'toolbar',
]);

/**
 * The docs URL a `content/docs` source path renders at, such as
 * `(plugins)/(functionality)/lint.cn.mdx` at `/cn/docs/lint`.
 */
export function sourcePathToDocsRoute(sourcePath: string) {
  const withoutExtension = sourcePath.replace(MDX_EXTENSION_REGEX, '');
  const routeParts = withoutExtension
    .replace(CN_EXTENSION_REGEX, '')
    .split('/')
    .filter((part) => !ROUTE_GROUP_REGEX.test(part));

  if (routeParts.at(-1) === 'index') {
    routeParts.pop();
  }

  const prefix = withoutExtension.endsWith('.cn') ? '/cn/docs' : '/docs';
  return routeParts.length > 0 ? `${prefix}/${routeParts.join('/')}` : prefix;
}

export function hasComponentDocsPage(
  item: Pick<RegistryItem, 'meta' | 'name' | 'type'>
) {
  return (
    item.type === 'registry:component' &&
    item.meta?.registry !== false &&
    !RETIRED_COMPONENT_DOC_NAMES.has(item.name)
  );
}
