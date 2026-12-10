import type { Metadata } from 'next';
import { Suspense } from 'react';

import { BLOCKS } from '@/app/(app)/blocks/blocks-catalog';
import {
  BlocksGallery,
  BlocksGalleryFallback,
} from '@/app/(app)/blocks/blocks-gallery';
import { siteConfig } from '@/config/site';
import { getBlockIframeHeights } from '@/lib/blocks';
import { createOgImageUrl } from '@/lib/og-signature';

const title = '区块';
const description =
  '可交互的 Plate 编辑器起步模板、UI 区块、概念演示，并附带 Plate Space、Paper 与 Plate Agent 模板。注册表区块一条命令安装，代码完全归你所有。';
const ogImage = createOgImageUrl(title, description);

export const metadata: Metadata = {
  alternates: { canonical: `${siteConfig.url}/cn/blocks` },
  description,
  openGraph: {
    description,
    images: [{ url: ogImage }],
    title,
    url: `${siteConfig.url}/cn/blocks`,
  },
  title,
  twitter: {
    card: 'summary_large_image',
    description,
    images: [{ url: ogImage }],
    title,
  },
};

export default function CNBlocksPage() {
  const iframeHeights = getBlockIframeHeights(
    BLOCKS.map((block) => block.slug)
  );

  return (
    <Suspense
      fallback={
        <BlocksGalleryFallback iframeHeights={iframeHeights} locale="cn" />
      }
    >
      <BlocksGallery iframeHeights={iframeHeights} locale="cn" />
    </Suspense>
  );
}
