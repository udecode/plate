import type { Metadata } from 'next';

import { siteConfig } from '@/config/site';
import { absoluteUrl } from '@/lib/absoluteUrl';
import { getDocsNavMeta, normalizeDocsHref } from '@/lib/docs-nav-metadata';
import { getDocsSidebar } from '@/lib/docs-page-tree';
import { selectDocsSidebar } from '@/lib/docs-sidebar';
import { createOgImageUrl } from '@/lib/og-signature';
import { source } from '@/lib/source';

import {
  componentDocs,
  type DocsLocale,
  getDocsPath,
  localizeDocsUrl,
} from './doc-registry-data';

export type DocPageProps = {
  params: Promise<{
    slug?: string[];
  }>;
};

export async function getDocFromParams({ params }: DocPageProps, locale: DocsLocale) {
  const resolvedParams = await params;
  const slugParam = resolvedParams.slug;

  return source.getPage(slugParam ?? [], locale) ?? null;
}

function getRegistryStaticParams() {
  return componentDocs.map((item) => ({
    slug: ['components', item.name],
  }));
}

export function getRegistryFile({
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
      types: {
        'text/markdown': `${slug}.md`,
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
      types: {
        'text/markdown': `${slug}.md`,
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
