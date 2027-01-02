import { HandshakeIcon, MailIcon } from 'lucide-react';
import type { Metadata } from 'next';

import {
  type TrustCrossLink,
  TrustDocumentLayout,
  type TrustPostureItem,
  type TrustQuickAction,
} from '@/components/trust-document-layout';
import { siteConfig } from '@/config/site';
import { createOgImageUrl } from '@/lib/og-signature';
import { getEnterpriseInquiryHref, PLATE_SALES_EMAIL } from '@/lib/pricing';

import { TERMS_SECTIONS } from './terms-sections';

const title = 'Terms of Service';
const description =
  'Terms for Plate Pro, Plate Business, Enterprise / OEM, and Founding Plus from UDECODE SRL. Copy-owned source, flat per-org annual licensing, governed by Belgian law.';
const ogImage = createOgImageUrl(title, description);

export const metadata: Metadata = {
  alternates: {
    canonical: `${siteConfig.url}/terms`,
  },
  description,
  openGraph: {
    description,
    images: [{ url: ogImage }],
    title,
    url: `${siteConfig.url}/terms`,
  },
  title,
  twitter: {
    card: 'summary_large_image',
    description,
    images: [{ url: ogImage }],
    title,
  },
};

const POSTURE: readonly TrustPostureItem[] = [
  {
    detail: 'Templates, modules, skills, and CLI tools. Not a hosted service',
    fact: 'Copy-owned source',
    label: 'Delivery',
  },
  {
    detail: 'Flat annual fee, unlimited internal devs and own apps',
    fact: '1 legal entity',
    label: 'License',
  },
  {
    detail: 'Except our 7-day non-delivery and 14-day stack guarantees',
    fact: 'Non-refundable',
    label: 'Refunds',
  },
  {
    detail: 'Brussels courts. The English text controls',
    fact: 'Belgian law',
    label: 'Jurisdiction',
  },
];

const QUICK_ACTIONS: readonly TrustQuickAction[] = [
  {
    href: `mailto:${PLATE_SALES_EMAIL}?subject=Plate%20Terms%20question`,
    icon: MailIcon,
    label: 'Email legal',
  },
  {
    href: getEnterpriseInquiryHref(),
    icon: HandshakeIcon,
    label: 'Enterprise terms',
  },
];

const CROSS_LINKS: readonly TrustCrossLink[] = [
  { href: '/docs/license', label: 'Commercial License' },
  { href: '/privacy', label: 'Privacy Policy' },
  { href: '/security', label: 'Security & Procurement' },
  { href: '/pricing', label: 'Pricing' },
];

export default function TermsPage() {
  return (
    <TrustDocumentLayout
      badgeIcon="scale"
      badgeLabel="Legal"
      crossLinks={CROSS_LINKS}
      crossLinksLabel="Related legal pages"
      lastUpdated="December 25, 2026"
      lead="What you license, how billing and refunds work, and what you keep if you cancel."
      posture={POSTURE}
      prose
      quickActions={QUICK_ACTIONS}
      sections={TERMS_SECTIONS}
      title={title}
    />
  );
}
