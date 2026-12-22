import type { MetadataRoute } from 'next';

import { BLOCKS } from '@/app/(app)/blocks/blocks-catalog';
import { generateDocStaticParams } from '@/app/(app)/docs/[[...slug]]/doc-page';
import {
  type DocsLocale,
  getDocsPath,
} from '@/app/(app)/docs/[[...slug]]/doc-registry-data';
import { siteConfig } from '@/config/site';

const locales: DocsLocale[] = ['en', 'cn'];

export default function sitemap(): MetadataRoute.Sitemap {
  const urls = [
    '/',
    '/cn',
    '/blocks',
    '/cn/blocks',
    '/create',
    '/pricing',
    '/cn/pricing',
    '/security',
    ...BLOCKS.map((block) => `/blocks/${block.slug}`),
    ...locales.flatMap((locale) =>
      generateDocStaticParams(locale).map(({ slug }) =>
        getDocsPath(slug, locale)
      )
    ),
  ];

  return [...new Set(urls)].map((path) => ({
    url: new URL(path, siteConfig.url).toString(),
  }));
}
