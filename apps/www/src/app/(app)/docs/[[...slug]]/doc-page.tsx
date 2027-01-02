import type { PackageInfoType } from '@/hooks/use-package-info';

import type { ComponentType } from 'react';

import { frontmatter } from 'fumadocs-core/content/md/frontmatter';
import { cacheLife } from 'next/cache';
import { notFound } from 'next/navigation';

import { DocContent } from '@/app/(app)/docs/[[...slug]]/doc-content';
import { ComponentProps } from '@/components/api-reference';
import { Callout } from '@/components/callout';
import { ComponentInstallation } from '@/components/component-installation';
import { getMdxComponents } from '@/components/mdx-components';
import { MdxProvider } from '@/components/mdx-provider';
import { getDocsSidebar, getPagerForDoc } from '@/lib/docs-page-tree';
import { selectDocsSidebar } from '@/lib/docs-sidebar';
import { getDocsNavMeta, slugToCategory } from '@/lib/docs-nav-metadata';
import {
  getAbsoluteUrl,
  getPlateLLMPageMarkdownFromPage,
  getRegistryDocLLMPageMarkdown,
} from '@/lib/llm';
import {
  getCachedFileTree,
  getCachedHighlightedFiles,
  getCachedRegistryItem,
} from '@/lib/registry-cache';
import { getAllDependencies, getAllFiles } from '@/lib/rehype-utils';
import { source } from '@/lib/source';
import { getTableOfContents } from '@/lib/toc';

import { type DocPageProps, getRegistryFile } from './doc-metadata';
import {
  type DocsLocale,
  getDocsPath,
  getExampleCode,
  getRegistryDocs,
  localizeDocsUrl,
} from './doc-registry-data';

export {
  createDocsIndexMetadata,
  type DocPageProps,
  generateDocMetadata,
  generateDocStaticParams,
} from './doc-metadata';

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

const packageInfo: PackageInfoType = {
  gzip: '',
  name: '',
  npm: '',
  source: '',
};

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

  // Navigation files component pages under Plugins; the page layout needs to
  // know they hold wide demos.
  const category =
    slugParam?.[0] === 'components' ? 'component' : slugToCategory(slugParam);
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
    const docs = getRegistryDocs({ docName, file, files, locale });
    const item = await getCachedRegistryItem(docName, true);

    if (!item?.files) {
      notFound();
    }

    const tree = getCachedFileTree(item.files);
    const [highlightedFiles, componentExamples] = await Promise.all([
      getCachedHighlightedFiles(item.files as any),
      file.meta?.examples
        ? Promise.all(
            file.meta.examples.map((name: string) => getExampleCode(name))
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
          examples={componentExamples}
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
        <MDX components={getMdxComponents(locale) as any} />
      </MdxProvider>
    </DocContent>
  );
}
