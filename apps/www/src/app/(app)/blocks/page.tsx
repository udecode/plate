import type { Metadata } from 'next';

import { siteConfig } from '@/config/site';

import { BLOCKS } from './blocks-catalog';
import { BlocksGallery } from './blocks-gallery';

const title = 'Blocks';
const description = `${BLOCKS.length} live, interactive Plate editor blocks for collaboration, workspace, governance and publishing apps, plus the Potion, Paper and Plate Agent templates. Install with one command and own the code.`;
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
