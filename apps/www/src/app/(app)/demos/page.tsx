import type { Metadata } from 'next';

import { siteConfig } from '@/config/site';
import { getBlockIframeHeights } from '@/lib/blocks';
import { createOgImageUrl } from '@/lib/og-signature';

import { DEMOS } from './demos-catalog';
import { DemosGallery } from './demos-gallery';

const title = 'Interactive demos';
const description =
  'Live concept demos and prototypes built with Plate, covering AI & Ink, voice, collaboration, diff review, and interactive publishing.';
const ogImage = createOgImageUrl(title, description);

export const metadata: Metadata = {
  alternates: { canonical: `${siteConfig.url}/demos` },
  description,
  openGraph: {
    description,
    images: [{ url: ogImage }],
    title,
    url: `${siteConfig.url}/demos`,
  },
  title,
  twitter: {
    card: 'summary_large_image',
    description,
    images: [{ url: ogImage }],
    title,
  },
};

export default function DemosPage() {
  const iframeHeights = getBlockIframeHeights(DEMOS.map((demo) => demo.slug));

  return <DemosGallery iframeHeights={iframeHeights} />;
}
