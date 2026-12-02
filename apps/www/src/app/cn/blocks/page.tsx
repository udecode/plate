import type { Metadata } from 'next';

import { BLOCK_DEMOS } from '@/app/(app)/blocks/blocks-catalog';
import { BlocksGallery } from '@/app/(app)/blocks/blocks-gallery';
import { siteConfig } from '@/config/site';

const title = '区块';
const description = `可复制到你代码库中的 Plate 编辑器工作区：Potion 与 Paper 模板，以及 ${BLOCK_DEMOS.length} 个覆盖协作、治理、发布与工作区场景的在线演示。`;
const ogImage = `/og?title=${encodeURIComponent(title)}&description=${encodeURIComponent(description)}`;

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
  return <BlocksGallery locale="cn" />;
}
