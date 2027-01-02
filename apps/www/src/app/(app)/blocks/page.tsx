import type { Metadata } from 'next';
import { Suspense } from 'react';

import { siteConfig } from '@/config/site';
import { getBlockIframeHeights } from '@/lib/blocks';
import { createOgImageUrl } from '@/lib/og-signature';

import { BLOCKS } from './blocks-catalog';
import { BlocksGallery, BlocksGalleryFallback } from './blocks-gallery';

const title = 'Blocks';
const description =
  'Live, interactive MIT Plate editor starters, UI blocks, and concept demos, plus Plate Pro Space, Paper, and Agent app templates. Install registry blocks with one command and own the code.';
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

  return (
    <Suspense
      fallback={
        <BlocksGalleryFallback iframeHeights={iframeHeights} locale="en" />
      }
    >
      <BlocksGallery iframeHeights={iframeHeights} locale="en" />
    </Suspense>
  );
}
