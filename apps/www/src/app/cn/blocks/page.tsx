import type { Metadata } from 'next';

import { BLOCKS } from '@/app/(app)/blocks/blocks-catalog';
import { BlocksGallery } from '@/app/(app)/blocks/blocks-gallery';
import { siteConfig } from '@/config/site';
import { getBlockIframeHeights } from '@/lib/blocks';
import { createOgImageUrl } from '@/lib/og-signature';

const title = '区块';
const description = `${BLOCKS.length} 个可交互的 Plate 编辑器区块，覆盖协作、工作区、治理与发布场景，并附带 Plate Space、Paper 与 Plate Agent 模板。一条命令安装，代码完全归你所有。`;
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

  return <BlocksGallery iframeHeights={iframeHeights} locale="cn" />;
}
