import type { Metadata } from 'next';

import { siteConfig } from '@/config/site';

import { BLOCK_DEMOS } from './blocks-catalog';
import { BlocksGallery } from './blocks-gallery';

const title = 'Blocks';
const description = `Copy-owned Plate editor workspaces: Potion and Paper templates plus ${BLOCK_DEMOS.length} live interactive demos for collaboration, governance, publishing, and workspace apps.`;
const ogImage = `/og?title=${encodeURIComponent(title)}&description=${encodeURIComponent(description)}`;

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
  return <BlocksGallery locale="en" />;
}
