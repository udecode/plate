import type { Metadata } from 'next';

import { siteConfig } from '@/config/site';

import { PricingPageClient } from './pricing-page';

const title = 'Pricing';
const description =
  'MIT open-source Plate core, Pro living blueprints and deploy skills ($149/mo), Business self-hosted server security and plate verify CI ($499/mo), and Enterprise OEM.';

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
