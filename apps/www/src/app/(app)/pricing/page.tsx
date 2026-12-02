import type { Metadata } from 'next';

import { siteConfig } from '@/config/site';

import { PricingPageClient } from './pricing-page';

const title = 'Pricing';
const description =
  'MIT open-source Plate core, annual Pro living blueprints and deploy skills ($1,490/yr v2 Beta), Business self-hosted server security and plate verify CI ($4,990/yr v2 Beta), and async Enterprise OEM.';

export const metadata: Metadata = {
  alternates: {
    canonical: `${siteConfig.url}/pricing`,
    types: {
      'text/markdown': `${siteConfig.url}/pricing.md`,
    },
  },
  description,
  openGraph: {
    description,
    images: [
      {
        url: `/og?title=${encodeURIComponent(title)}&description=${encodeURIComponent(description)}`,
      },
    ],
    title,
    url: `${siteConfig.url}/pricing`,
  },
  title,
  twitter: {
    card: 'summary_large_image',
    description,
    images: [
      {
        url: `/og?title=${encodeURIComponent(title)}&description=${encodeURIComponent(description)}`,
      },
    ],
    title,
  },
};

export default function PricingPage() {
  return <PricingPageClient />;
}
