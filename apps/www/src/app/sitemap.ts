import type { MetadataRoute } from 'next';

import { BLOCKS } from '@/app/(app)/blocks/blocks-catalog';
import { DEMOS } from '@/app/(app)/demos/demos-catalog';
import {
  type DocsLocale,
  generateDocStaticParams,
  getDocsPath,
} from '@/app/(app)/docs/[[...slug]]/doc-page';
import { siteConfig } from '@/config/site';

const locales: DocsLocale[] = ['en', 'cn'];

export default function sitemap(): MetadataRoute.Sitemap {
  const urls = [
    '/',
    '/cn',
    '/blocks',
    '/cn/blocks',
    '/demos',
    '/create',
    '/pricing',
    '/cn/pricing',
    '/security',
    ...BLOCKS.map((block) => `/blocks/${block.slug}`),
    ...DEMOS.map((demo) => `/blocks/${demo.slug}`),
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
