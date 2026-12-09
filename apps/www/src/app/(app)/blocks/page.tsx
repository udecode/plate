import type { Metadata } from 'next';

import { siteConfig } from '@/config/site';
import { getBlockIframeHeights } from '@/lib/blocks';
import { createOgImageUrl } from '@/lib/og-signature';

import { BLOCKS } from './blocks-catalog';
import { BlocksGallery } from './blocks-gallery';

const title = 'Blocks';
const description = `${BLOCKS.length} live, interactive Plate editor blocks for collaboration, workspace, governance and publishing apps, plus the Plate Space, Paper, and Plate Agent templates. Install with one command and own the code.`;
const ogImage = createOgImageUrl(title, description);

export const metadata: Metadata = {
  alternates: { canonical: `${siteConfig.url}/blocks` },
  description,
  openGraph: {
    description,
    images: [{ url: ogImage }],
    title,
    url: `${siteConfig.url}/blocks`,
  },
  title,
  twitter: {
    card: 'summary_large_image',
    description,
    images: [{ url: ogImage }],
    title,
  },
};

export default function BlocksPage() {
  const iframeHeights = getBlockIframeHeights(
    BLOCKS.map((block) => block.slug)
  );

  return <BlocksGallery iframeHeights={iframeHeights} locale="en" />;
}
