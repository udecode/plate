import type { Metadata } from 'next';

import { siteConfig } from '@/config/site';
import { createOgImageUrl } from '@/lib/og-signature';
import { PRICING_TIERS, PRO_SLICE_COUNT } from '@/lib/pricing';

import { PricingPageClient } from './pricing-page';

const title = 'Pricing';
const description = `Compare MIT Plate, Pro ($1,490/yr) with three web app templates (Space, Paper, Agent), ${PRO_SLICE_COUNT} source packs, and deploy and upgrade skills (plus Space desktop and mobile in Early preview), Business ($4,990/yr), and Enterprise OEM.`;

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
  operatingSystem: ['Web', 'macOS', 'Windows', 'Linux', 'iOS', 'Android'],
  url: `${siteConfig.url}/pricing`,
};

const ogImage = createOgImageUrl(title, description);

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
    images: [{ url: ogImage }],
    title,
    url: `${siteConfig.url}/pricing`,
  },
  title,
  twitter: {
    card: 'summary_large_image',
    description,
    images: [{ url: ogImage }],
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
