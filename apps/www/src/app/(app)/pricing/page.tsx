import type { Metadata } from 'next';

import { siteConfig } from '@/config/site';
import { PRICING_TIERS } from '@/lib/pricing';

import { PricingPageClient } from './pricing-page';

const title = 'Pricing';
const description =
  'MIT open-source Plate core, annual Pro living blueprints and deploy skills ($1,490/yr v2 Beta), Business self-hosted server security and plate verify CI ($4,990/yr v2 Beta), and async Enterprise OEM.';

const pricingJsonLd = {
  '@context': 'https://schema.org',
  '@type': 'SoftwareApplication',
  applicationCategory: 'DeveloperApplication',
  description,
  name: 'Plate',
  offers: PRICING_TIERS.filter(
    (tier) => typeof tier.annualPriceUsd === 'number'
  ).map((tier) => ({
    '@type': 'Offer',
    description: tier.description,
    name: `Plate ${tier.name}`,
    price: String(tier.annualPriceUsd),
    priceCurrency: 'USD',
    ...(tier.annualPriceUsd && tier.annualPriceUsd > 0
      ? {
          priceSpecification: {
            '@type': 'UnitPriceSpecification',
            billingDuration: 1,
            billingIncrement: 1,
            price: String(tier.annualPriceUsd),
            priceCurrency: 'USD',
            unitCode: 'ANN',
          },
        }
      : {}),
    url: `${siteConfig.url}/pricing`,
  })),
  operatingSystem: 'Web',
  url: `${siteConfig.url}/pricing`,
};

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
  return (
    <>
      <script
        // oxlint-disable-next-line react/no-danger -- static schema.org JSON-LD serialized from PRICING_TIERS constants with '<' escaped.
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(pricingJsonLd).replaceAll('<', '\\u003c'),
        }}
        type="application/ld+json"
      />
      <PricingPageClient />
    </>
  );
}
