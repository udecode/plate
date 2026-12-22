import type { PackageInfoType } from '@/hooks/use-package-info';
import type { RegistryItem } from 'shadcn/schema';

import type { Metadata } from 'next';
import type { ComponentType } from 'react';

import { frontmatter } from 'fumadocs-core/content/md/frontmatter';
import { cacheLife } from 'next/cache';
import { notFound } from 'next/navigation';

import { DocContent } from '@/app/(app)/docs/[[...slug]]/doc-content';
import { ComponentProps } from '@/components/api-reference';
import { Callout } from '@/components/callout';
import { ComponentInstallation } from '@/components/component-installation';
import { mdxComponents } from '@/components/mdx-components';
import { MdxProvider } from '@/components/mdx-provider';
import { siteConfig } from '@/config/site';
import { absoluteUrl } from '@/lib/absoluteUrl';
import { getDocsSidebar, getPagerForDoc } from '@/lib/docs-page-tree';
import { selectDocsSidebar } from '@/lib/docs-sidebar';
import { hasComponentDocsPage } from '@/lib/docs-routes';
import {
  getDocsNavMeta,
  normalizeDocsHref,
  slugToCategory,
} from '@/lib/docs-nav-metadata';
import {
  getAbsoluteUrl,
  getPlateLLMPageMarkdownFromPage,
  getRegistryDocLLMPageMarkdown,
} from '@/lib/llm';
import { createOgImageUrl } from '@/lib/og-signature';
import {
  getCachedDependencies,
  getCachedFileTree,
  getCachedHighlightedFiles,
  getCachedRegistryItem,
} from '@/lib/registry-cache';
import { getRegistryMetadata } from '@/lib/registry-metadata';
import { getDocTitle, getRegistryTitle } from '@/lib/registry-utils';
import { getAllDependencies, getAllFiles } from '@/lib/rehype-utils';
import { source } from '@/lib/source';
import { getTableOfContents } from '@/lib/toc';
import { hrefWithLocale } from '@/lib/withLocale';
import { registryExamples } from '@/registry/registry-examples';

export type DocsLocale = 'cn' | 'en';

type PlateDocFrontmatter = {
  docs?: Array<{ route?: string; title?: string }>;
  links?: {
    api?: string;
    doc?: string;
  };
  toc?: boolean;
};

type LoadableDocData = {
  body?: ComponentType<any>;
  load?: () => Promise<{ body: ComponentType<any> }>;
};

export type DocPageProps = {
  params: Promise<{
    slug?: string[];
  }>;
};

const registry = getRegistryMetadata();
const registryNames = new Set(registry.items.map((item) => item.name));
const componentDocs = registry.items.filter(hasComponentDocsPage);
const packageInfo: PackageInfoType = {
  gzip: '',
  name: '',
  npm: '',
  source: '',
};

async function getDocFromParams({ params }: DocPageProps, locale: DocsLocale) {
  const resolvedParams = await params;
  const slugParam = resolvedParams.slug;

  return source.getPage(slugParam ?? [], locale) ?? null;
}

export function getDocsPath(
  slug: string[] | undefined,
  locale: DocsLocale
) {
  const path = slug?.join('/') || '';
  const base = locale === 'cn' ? '/cn/docs' : '/docs';

  return `${base}${path ? `/${path}` : ''}`;
}

function localizeDocsUrl(url: string, locale: DocsLocale) {
  return locale === 'cn' ? hrefWithLocale(url, locale) : url;
}

function getRegistryStaticParams() {
  return componentDocs.map((item) => ({
    slug: ['components', item.name],
  }));
}

function getRegistryFile({
  slug,
}: {
  slug?: string[];
}) {
  const name = slug?.at(-1);

  if (slug?.[0] === 'components') {
    return {
      docName: name,
      file: componentDocs.find((item) => item.name === name),
    };
  }

  return {
    docName: name,
    file: undefined,
  };
}

export async function generateDocMetadata(
  props: DocPageProps,
  locale: DocsLocale
): Promise<Metadata> {
  const doc = await getDocFromParams(props, locale);
  let title: string;
  let description: string | undefined;
  let slug: string;
  let enPath: string;
  let nestedRootTitle: string | undefined;

  if (doc) {
    slug = localizeDocsUrl(doc.url, locale);
    enPath = normalizeDocsHref(doc.url);
    ({ title } = doc.data);
    description = doc.data.description ?? getDocsNavMeta(slug)?.description;
    nestedRootTitle = selectDocsSidebar(getDocsSidebar(locale), doc.url).nested
      ?.title;
  } else {
    const resolvedParams = await props.params;
    const slugParam = resolvedParams.slug;
    const { docName, file } = getRegistryFile({ slug: slugParam });

    if (!docName || !file) {
      return {};
    }

    slug = getDocsPath(slugParam, locale);
    enPath = getDocsPath(slugParam, 'en');
    title = file.title || docName;
    ({ description } = file);
  }

  const ogImage = createOgImageUrl(title, description ?? '');
  const formattedTitle = `${title} - ${nestedRootTitle ?? siteConfig.name}`;

  return {
    alternates: {
      canonical: slug,
      languages: {
        en: enPath,
        'zh-CN': localizeDocsUrl(enPath, 'cn'),
      },
    },
    description,
    openGraph: {
      description,
      images: [
        {
          url: ogImage,
        },
      ],
      title: formattedTitle,
      type: 'article',
      url: absoluteUrl(slug),
    },
    title: nestedRootTitle ? { absolute: formattedTitle } : title,
    twitter: {
      card: 'summary_large_image',
      creator: '@udecode',
      description,
      images: [
        {
          url: ogImage,
        },
      ],
      title: formattedTitle,
    },
  };
}

export function createDocsIndexMetadata({
  description,
  locale = 'en',
  path,
  title,
}: {
  description: string;
  locale?: DocsLocale;
  path: string;
  title: string;
}): Metadata {
  const enPath = normalizeDocsHref(path);
  const slug = localizeDocsUrl(enPath, locale);
  const ogImage = createOgImageUrl(title, description);
  const formattedTitle = `${title} - ${siteConfig.name}`;

  return {
    alternates: {
      canonical: slug,
      languages: {
        en: enPath,
        'zh-CN': localizeDocsUrl(enPath, 'cn'),
      },
    },
    description,
    openGraph: {
      description,
      images: [{ url: ogImage }],
      title: formattedTitle,
      type: 'website',
      url: absoluteUrl(slug),
    },
    title,
    twitter: {
      card: 'summary_large_image',
      creator: '@udecode',
      description,
      images: [{ url: ogImage }],
      title: formattedTitle,
    },
  };
}

export function generateDocStaticParams(locale: DocsLocale) {
  if (
    !process.env.VERCEL &&
    !process.env.VERCEL_ENV &&
    process.env.PLATE_WWW_BROWSER_PROD === '1'
  ) {
    return [{ slug: [] }];
  }

  const pages =
    locale === 'cn'
      ? [...source.getPages('cn'), ...source.getPages('en')]
      : source.getPages(locale);

  const seen = new Set<string>();
  const unique: Array<{ slug: string[] }> = [];

  for (const entry of [
    ...pages.map((doc) => ({ slug: doc.slugs })),
    ...getRegistryStaticParams(),
  ]) {
    const key = entry.slug.join('/');
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(entry);
  }

  // Interleave contiguous heavy folders and component docs evenly across Next.js export batches.
  const stride = 10;
  const balanced: Array<{ slug: string[] }> = [];
  for (let offset = 0; offset < stride; offset += 1) {
    for (let index = offset; index < unique.length; index += stride) {
      balanced.push(unique[index]);
    }
  }

  return balanced;
}

export async function renderDocPage(props: DocPageProps, locale: DocsLocale) {
  const { slug } = await props.params;
  const doc = source.getPage(slug ?? [], locale) ?? null;

  if (!doc) {
    const { docName, file } = getRegistryFile({ slug });

    if (!docName || !file) {
      notFound();
    }
  }

  return <DocPageContent locale={locale} slug={slug} />;
}

async function DocPageContent({
  locale,
  slug: slugParam,
}: {
  locale: DocsLocale;
  slug?: string[];
}) {
  'use cache';
  cacheLife('max');

  const category = slugToCategory(slugParam);
  const doc = source.getPage(slugParam ?? [], locale) ?? null;

  if (!doc) {
    const { docName, file } = getRegistryFile({
      slug: slugParam,
    });

    if (!docName || !file) {
      notFound();
    }

    const dependencies = getAllDependencies(docName);
    const files = getAllFiles(docName);
    const slug = getDocsPath(slugParam, locale);
    const neighbours = getPagerForDoc({ slug }, locale);
    const docs = getRegistryDocs({
      docName,
      file,
      files,
      locale,
      registryNames,
    });
    const item = await getCachedRegistryItem(docName, true);

    if (!item?.files) {
      notFound();
    }

    const tree = getCachedFileTree(item.files);
    const [highlightedFiles, componentExamples] = await Promise.all([
      getCachedHighlightedFiles(item.files as any),
      file.meta?.examples
        ? Promise.all(
            file.meta.examples.map(
              async (ex: string) => await getExampleCode(ex)
            )
          )
        : undefined,
    ]);

    const docUrl = getAbsoluteUrl(slug);
    const markdown = getRegistryDocLLMPageMarkdown({
      docUrl,
      locale,
      slug: slugParam,
    });

    const description =
      file.meta?.description ??
      file.description ??
      getDocsNavMeta(slug)?.description;

    return (
      <DocContent
        category={category}
        {...file}
        doc={{
          ...file.meta,
          copyPage: markdown
            ? { markdown, product: 'plate', url: docUrl }
            : undefined,
          description,
          docs,
          experimental: getDocsNavMeta(slug)?.experimental,
          slug,
        }}
        neighbours={neighbours}
      >
        <ComponentInstallation
          name={file.name}
          dependencies={dependencies}
          examples={componentExamples?.filter(Boolean) as any}
          highlightedFiles={highlightedFiles}
          item={item}
          tree={tree}
          usage={file.meta?.usage}
        />
        <ComponentProps heading name={file.name} />
      </DocContent>
    );
  }

  const raw = await doc.data.getText('raw');
  const parsedFrontmatter = frontmatter(raw) as {
    content: string;
    data: PlateDocFrontmatter & { title?: string };
  };
  const frontmatterData = parsedFrontmatter.data;
  const localizedDocUrl = localizeDocsUrl(doc.url, locale);
  const description =
    doc.data.description ?? getDocsNavMeta(localizedDocUrl)?.description;
  const loadableDocData = doc.data as LoadableDocData;
  const docData =
    typeof loadableDocData.load === 'function'
      ? await loadableDocData.load()
      : loadableDocData;
  const MDX = docData.body;

  if (!MDX) {
    notFound();
  }

  const toc = await getTableOfContents(parsedFrontmatter.content, {
    stripped: true,
  });
  const neighbours = getPagerForDoc({ slug: doc.url }, locale);
  const docUrl = getAbsoluteUrl(localizedDocUrl);
  const sidebar = getDocsSidebar(locale);

  return (
    <DocContent
      category={category}
      doc={{
        description,
        copyPage: {
          markdown: await getPlateLLMPageMarkdownFromPage({
            docUrl,
            page: doc,
            rawContent: parsedFrontmatter.content,
            rawTitle: frontmatterData.title ?? '',
            textKind: 'raw',
          }),
          product:
            selectDocsSidebar(sidebar, doc.url).nested?.title ??
            sidebar.main.title,
          url: docUrl,
        },
        docs: frontmatterData.docs?.map((item) => ({
          ...item,
          route: item.route && localizeDocsUrl(item.route, locale),
        })),
        experimental: getDocsNavMeta(localizedDocUrl)?.experimental,
        links: frontmatterData.links,
        slug: localizedDocUrl,
        sourcePath: doc.path,
        title: doc.data.title,
        toc: frontmatterData.toc ?? true,
      }}
      neighbours={neighbours}
      toc={toc}
    >
      {locale === 'cn' && !doc.absolutePath?.endsWith('.cn.mdx') && (
        <Callout className="mt-0 mb-6" data-docs-untranslated="">
          此页面暂无中文翻译，以下为英文原文。
        </Callout>
      )}
      <MdxProvider packageInfo={packageInfo}>
        <MDX components={mdxComponents as any} />
      </MdxProvider>
    </DocContent>
  );
}

function getRegistryDocs({
  docName,
  file,
  files,
  locale,
  registryNames: innerRegistryNames,
}: {
  docName: string;
  file: RegistryItem;
  files: Array<{ name: string }>;
  locale: DocsLocale;
  registryNames: Set<string>;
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
          !!fileName && innerRegistryNames.has(fileName) && fileName !== docName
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
    docs.sort((a: any, b: any) => getDocTitle(a).localeCompare(getDocTitle(b)));

  return [...sortDocs(groups.docs), ...sortDocs(groups.components)];
}

async function getExampleCode(name?: string) {
  if (!name) return null;

  const example = registryExamples.find((ex) => ex.name === name);

  if (!example) {
    throw new Error(`Component ${name} not found`);
  }

  const item = await getCachedRegistryItem(name, true);
  let highlightedFiles: any = [];
  let tree: any = null;
  let dependencies: string[] = [];

  if (item?.files) {
    tree = getCachedFileTree(item.files);
    dependencies = getCachedDependencies(name);
    highlightedFiles = await getCachedHighlightedFiles(item.files);
  }

  return {
    dependencies,
    doc: { title: example.title },
    highlightedFiles,
    item,
    name: example.name,
    tree,
  };
}
