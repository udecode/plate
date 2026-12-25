import { FileCheck2Icon, UserRoundIcon } from 'lucide-react';
import type { Metadata } from 'next';

import {
  type TrustCrossLink,
  TrustDocumentLayout,
  type TrustPostureItem,
  type TrustQuickAction,
} from '@/components/trust-document-layout';
import { siteConfig } from '@/config/site';
import { createOgImageUrl } from '@/lib/og-signature';
import { PLATE_SALES_EMAIL } from '@/lib/pricing';

import { PRIVACY_SECTIONS } from './privacy-sections';

const title = 'Privacy Policy';
const description =
  'How UDECODE SRL handles account, billing, hosted demo, and delivery-audit data for platejs.org, api.platejs.org, and pro.platejs.org. Self-hosted Plate software never sends customer documents to Plate.';
const ogImage = createOgImageUrl(title, description);

export const metadata: Metadata = {
  alternates: {
    canonical: `${siteConfig.url}/privacy`,
  },
  description,
  openGraph: {
    description,
    images: [{ url: ogImage }],
    title,
    url: `${siteConfig.url}/privacy`,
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
    detail: 'Installed packages, modules, and plate verify CI keep them local',
    fact: 'Zero documents sent',
    label: 'Self-hosted',
  },
  {
    detail: 'Cookieless Cloudflare Web Analytics and no ad trackers',
    fact: 'No tracking cookies',
    label: 'Website',
  },
  {
    detail: 'Sign-in, billing, API key hashes, and delivery logs',
    fact: 'Buyer records only',
    label: 'Account data',
  },
  {
    detail: 'Never enter confidential or regulated data in public demos',
    fact: 'Evaluation only',
    label: 'Hosted demos',
  },
];

const QUICK_ACTIONS: readonly TrustQuickAction[] = [
  {
    href: `mailto:${PLATE_SALES_EMAIL}?subject=Plate%20privacy%20request`,
    icon: UserRoundIcon,
    label: 'Privacy request',
  },
  {
    href: `mailto:${PLATE_SALES_EMAIL}?subject=Plate%20DPA%20Request`,
    icon: FileCheck2Icon,
    label: 'Request DPA',
  },
];

const CROSS_LINKS: readonly TrustCrossLink[] = [
  { href: '/terms', label: 'Terms of Service' },
  { href: '/security', label: 'Security & Procurement' },
  { href: '/docs/license', label: 'Commercial License' },
  { href: '/pricing', label: 'Pricing' },
];

export default function PrivacyPage() {
  return (
    <TrustDocumentLayout
      badgeIcon="scale"
      badgeLabel="Legal"
      crossLinks={CROSS_LINKS}
      crossLinksLabel="Related legal pages"
      lastUpdated="December 25, 2026"
      lead="Your self-hosted documents never reach us. This is what we do collect, and why."
      posture={POSTURE}
      prose
      quickActions={QUICK_ACTIONS}
      sections={PRIVACY_SECTIONS}
      title={title}
    />
  );
}
