import type { Metadata } from 'next';

import { siteConfig } from '@/config/site';
import { createOgImageUrl } from '@/lib/og-signature';
import { PLATE_DEFAULT_CREATE_CONFIG } from '@/lib/plate-create';

import { CreateClient } from './create-client';

const title = 'Create a Plate editor';
const description =
  'Create a Plate editor with your preferred shadcn style and primitives.';
const ogImage = createOgImageUrl(title, description);

export const metadata: Metadata = {
  alternates: { canonical: `${siteConfig.url}/create` },
  description,
  openGraph: {
    description,
    images: [{ url: ogImage }],
    title,
    url: `${siteConfig.url}/create`,
  },
  title,
  twitter: {
    card: 'summary_large_image',
    description,
    images: [{ url: ogImage }],
    title,
  },
};

export default function CreatePage() {
  return <CreateClient initialConfig={PLATE_DEFAULT_CREATE_CONFIG} />;
}
