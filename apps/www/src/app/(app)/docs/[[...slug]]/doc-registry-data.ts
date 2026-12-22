import type { RegistryItem } from 'shadcn/schema';

import { hasComponentDocsPage } from '@/lib/docs-routes';
import {
  getCachedDependencies,
  getCachedFileTree,
  getCachedHighlightedFiles,
  getCachedRegistryItem,
} from '@/lib/registry-cache';
import { getRegistryMetadata } from '@/lib/registry-metadata';
import { getDocTitle, getRegistryTitle } from '@/lib/registry-utils';
import { hrefWithLocale } from '@/lib/withLocale';
import { registryExamples } from '@/registry/registry-examples';

export type DocsLocale = 'cn' | 'en';

const registry = getRegistryMetadata();
const registryNames = new Set(registry.items.map((item) => item.name));

export const componentDocs = registry.items.filter(hasComponentDocsPage);

export function getDocsPath(
  slug: string[] | undefined,
  locale: DocsLocale
) {
  const path = slug?.join('/') || '';
  const base = locale === 'cn' ? '/cn/docs' : '/docs';

  return `${base}${path ? `/${path}` : ''}`;
}

export function localizeDocsUrl(url: string, locale: DocsLocale) {
  return locale === 'cn' ? hrefWithLocale(url, locale) : url;
}

export function getRegistryDocs({
  docName,
  file,
  files,
  locale,
}: {
  docName: string;
  file: RegistryItem;
  files: Array<{ name: string }>;
  locale: DocsLocale;
}) {
  const usedBy = componentDocs.filter(
    (item) =>
      item.meta &&
      Array.isArray(item.meta.examples) &&
      item.meta.examples.includes(docName)
  );

  const relatedDocs = [
    ...files
      .map((f) => f.name.split('/').pop()?.replace('.tsx', ''))
      .filter(
        (fileName): fileName is string =>
          !!fileName && registryNames.has(fileName) && fileName !== docName
      )
      .map((fileName) => {
        const uiItem = componentDocs.find((item) => item.name === fileName);

        if (!uiItem) return null;

        return {
          route: getDocsPath(
            [
              uiItem.type.includes('example') ? 'examples' : 'components',
              fileName,
            ],
            locale
          ),
          title: getRegistryTitle(uiItem),
        };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null),
    ...usedBy.map((item) => ({
      route: getDocsPath(
        [item.type.includes('example') ? 'examples' : 'components', item.name],
        locale
      ),
      title: getRegistryTitle(item),
    })),
  ]
    .filter(Boolean)
    .filter(
      (doc, index, self) =>
        index === self.findIndex((d) => d.route === doc.route)
    );

  const groups = [...(file.meta?.docs || []), ...relatedDocs].reduce<
    Record<string, typeof relatedDocs>
  >(
    (acc, doc) => {
      if (!doc.route) return acc;

      const titledDoc = {
        ...doc,
        route: localizeDocsUrl(doc.route, locale),
        title: getDocTitle(doc),
      };

      if (titledDoc.route.startsWith(getDocsPath(['components'], locale))) {
        acc.components.push(titledDoc);
      } else if (titledDoc.route.startsWith(getDocsPath(['api'], locale))) {
        acc.docs.push({
          ...titledDoc,
          title: `${titledDoc.title} API`,
        });
      } else if (titledDoc.route.startsWith(getDocsPath([], locale))) {
        acc.docs.push({
          ...titledDoc,
          title: `${titledDoc.title} Plugin`,
        });
      } else {
        acc.docs.push(titledDoc);
      }

      return acc;
    },
    { components: [], docs: [] }
  );

  const sortDocs = (docs: typeof relatedDocs) =>
    docs.sort((a, b) => getDocTitle(a).localeCompare(getDocTitle(b)));

  return [...sortDocs(groups.docs), ...sortDocs(groups.components)];
}

export async function getExampleCode(name: string) {
  const example = registryExamples.find((item) => item.name === name);

  if (!example) {
    throw new Error(`Component ${name} not found`);
  }

  const item = await getCachedRegistryItem(name, true);
  const files = item?.files;

  return {
    dependencies: files ? getCachedDependencies(name) : [],
    doc: { title: example.title },
    highlightedFiles: files ? await getCachedHighlightedFiles(files) : [],
    item,
    name: example.name,
    tree: files ? getCachedFileTree(files) : null,
  };
}
