import fs from 'node:fs';
import path from 'node:path';

import { u } from 'unist-builder';
import { visit } from 'unist-util-visit';

import { getAppPreviewMetadata } from '@/previews/manifest';
import { readAppPreviewFiles } from '@/previews/source';
import type { UnistNode, UnistTree } from '@/types/unist';

import { highlightFiles } from './highlight-code';
import {
  createFileTreeForRegistryItemFiles,
  fixImport,
  formatRegistryTargetPath,
  getAllDependencies,
  getNodeAttributeByName,
  getRegistryDefinition,
  getRegistryItem,
  normalizeRegistryFilePath,
} from './rehype-utils';

// NOTE: shadcn fork
export function rehypeComponent() {
  return async (tree: UnistTree) => {
    const promises: Array<Promise<void>> = [];

    visit(tree as any, (node: UnistNode) => {
      if (
        node.name === 'ComponentSource' ||
        node.name === 'ComponentPreview' ||
        node.name === 'ComponentInstallation'
      ) {
        const name = getNodeAttributeByName(node, 'name')?.value as string;
        const src = getNodeAttributeByName(node, 'src')?.value as
          | string
          | undefined;

        if (name || (node.name === 'ComponentSource' && src)) {
          if (node.name === 'ComponentInstallation') {
            promises.push(
              (async () => {
                try {
                  const allDependencies = getAllDependencies(name);

                  node.attributes = [
                    ...(node.attributes || []),
                    {
                      name: '__dependencies__',
                      type: 'mdxJsxAttribute',
                      value: JSON.stringify(allDependencies),
                    },
                  ];

                  const item =
                    (await getRegistryItem(name, true)) ??
                    (await (async () => {
                      const preview = getAppPreviewMetadata(name);
                      if (!preview) return null;
                      const files = await readAppPreviewFiles(name);
                      if (!files) return null;
                      return {
                        description: preview.description,
                        files,
                        meta: { registry: false },
                        name: preview.name,
                        title: preview.title,
                        type: 'registry:example' as const,
                      };
                    })());

                  if (item?.files) {
                    const innerTree = createFileTreeForRegistryItemFiles(
                      item.files
                    );
                    const highlightedFiles = await highlightFiles(item.files);

                    node.attributes.push(
                      {
                        name: '__item__',
                        type: 'mdxJsxAttribute',
                        value: JSON.stringify(item),
                      },
                      {
                        name: '__highlightedFiles__',
                        type: 'mdxJsxAttribute',
                        value: JSON.stringify(highlightedFiles),
                      },
                      {
                        name: '__tree__',
                        type: 'mdxJsxAttribute',
                        value: JSON.stringify(innerTree),
                      }
                    );
                  }
                  if (
                    !node.attributes?.find(
                      (innerItem) => innerItem.name === 'name'
                    )
                  ) {
                    node.attributes?.push({
                      name: 'name',
                      type: 'mdxJsxAttribute',
                      value: name,
                    });
                  }
                } catch (error) {
                  console.error(error);
                }
              })()
            );
          }
          if (node.name === 'ComponentSource') {
            try {
              const titleAttr = getNodeAttributeByName(node, 'title')?.value as
                | string
                | undefined;
              let sourcePath: string | undefined = src;
              let targetPath: string | undefined;

              if (!sourcePath) {
                const component = getRegistryDefinition(name);

                if (!component) {
                  throw new Error(`Component ${name} not found`);
                }

                const firstFile = component.files?.[0];
                if (typeof firstFile === 'string') {
                  sourcePath = firstFile;
                } else {
                  sourcePath = firstFile?.path;
                  targetPath = firstFile?.target;
                }
              }

              if (!sourcePath) {
                throw new Error(`Component ${name} has no source file`);
              }

              const file = normalizeRegistryFilePath(sourcePath);
              const language = path.extname(file).slice(1) || 'tsx';
              const displayTitle = formatRegistryTargetPath(
                titleAttr ??
                  targetPath ??
                  sourcePath.replace(/^src\/registry\//, '') ??
                  path.basename(file)
              );

              let source = fs.readFileSync(file, 'utf-8');
              source = fixImport(source);

              const codeMeta = displayTitle
                ? `title=${JSON.stringify(displayTitle)}`
                : undefined;

              // Add code as children so that rehype can take over at build time.
              node.children?.push(
                u('element', {
                  attributes: [
                    {
                      name: 'title',
                      type: 'mdxJsxAttribute',
                      value: displayTitle,
                    },
                  ],
                  children: [
                    u('element', {
                      children: [
                        {
                          type: 'text',
                          value: source,
                        },
                      ],
                      data: codeMeta ? { meta: codeMeta } : undefined,
                      properties: {
                        className: [`language-${language}`],
                        ...(codeMeta ? { metastring: codeMeta } : {}),
                      },
                      tagName: 'code',
                    }),
                  ],
                  properties: {
                    __src__: file,
                  },
                  tagName: 'pre',
                })
              );
            } catch (error) {
              console.error(error);
            }
          }
          if (node.name === 'ComponentPreview') {
            promises.push(
              (async () => {
                try {
                  const allDependencies = getAllDependencies(name);

                  node.attributes = [
                    ...(node.attributes || []),
                    {
                      name: '__dependencies__',
                      type: 'mdxJsxAttribute',
                      value: JSON.stringify(allDependencies),
                    },
                  ];

                  const item =
                    (await getRegistryItem(name, true)) ??
                    (await (async () => {
                      const preview = getAppPreviewMetadata(name);
                      if (!preview) return null;
                      const files = await readAppPreviewFiles(name);
                      if (!files) return null;
                      return {
                        description: preview.description,
                        files,
                        meta: { registry: false },
                        name: preview.name,
                        title: preview.title,
                        type: 'registry:example' as const,
                      };
                    })());

                  if (item?.files) {
                    const innerTree2 = createFileTreeForRegistryItemFiles(
                      item.files
                    );
                    const highlightedFiles = await highlightFiles(item.files);

                    node.attributes.push(
                      {
                        name: '__item__',
                        type: 'mdxJsxAttribute',
                        value: JSON.stringify(item),
                      },
                      {
                        name: '__highlightedFiles__',
                        type: 'mdxJsxAttribute',
                        value: JSON.stringify(highlightedFiles),
                      },
                      {
                        name: '__tree__',
                        type: 'mdxJsxAttribute',
                        value: JSON.stringify(innerTree2),
                      }
                    );
                  }
                } catch (error) {
                  console.error(error);
                }
              })()
            );
          }
        }
      }
    });

    await Promise.all(promises);
  };
}
