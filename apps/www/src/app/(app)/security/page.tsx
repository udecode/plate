import {
  ArrowUpRightIcon,
  FileCheck2Icon,
  FileSpreadsheetIcon,
  ShieldAlertIcon,
} from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';

import {
  type TrustCrossLink,
  TrustDocumentLayout,
  type TrustQuickAction,
} from '@/components/trust-document-layout';
import { Button } from '@/components/ui/button';
import { siteConfig } from '@/config/site';
import { createOgImageUrl } from '@/lib/og-signature';
import { PLATE_SALES_EMAIL, PLATE_VERIFY_DEMO_PR_URL } from '@/lib/pricing';
import { toLinkHref } from '@/lib/withLocale';

import {
  INVOICE_HREF,
  INVOICE_LABEL,
  PAGE_DESCRIPTION,
  POSTURE,
} from './security-facts';
import { SECURITY_SECTIONS } from './security-sections';

const title = 'Security & Procurement Sheet';
const ogImage = createOgImageUrl(title, PAGE_DESCRIPTION);

export const metadata: Metadata = {
  alternates: {
    canonical: `${siteConfig.url}/security`,
  },
  description: PAGE_DESCRIPTION,
  openGraph: {
    description: PAGE_DESCRIPTION,
    images: [{ url: ogImage }],
    title,
    url: `${siteConfig.url}/security`,
  },
  title,
  twitter: {
    card: 'summary_large_image',
    description: PAGE_DESCRIPTION,
    images: [{ url: ogImage }],
    title,
  },
};

const QUICK_ACTIONS: readonly TrustQuickAction[] = [
  {
    href: `mailto:${PLATE_SALES_EMAIL}?subject=Plate%20DPA%20Request`,
    icon: FileCheck2Icon,
    label: 'Request DPA',
  },
  {
    href: '/.well-known/security.txt',
    icon: ShieldAlertIcon,
    label: 'Report vulnerability',
    newTab: true,
  },
];

const CROSS_LINKS: readonly TrustCrossLink[] = [
  { href: INVOICE_HREF, label: INVOICE_LABEL },
  { href: '/docs/business', label: 'Business docs' },
  { href: '/privacy', label: 'Privacy Policy' },
  { href: '/terms', label: 'Terms of Service' },
  { href: '/docs/license', label: 'Commercial License' },
  { href: '/pricing', label: 'Pricing' },
];

export default function SecurityPage() {
  return (
    <TrustDocumentLayout
      badgeIcon="shield"
      badgeLabel="Zero-hosting vendor review"
      crossLinks={CROSS_LINKS}
      crossLinksLabel="Related trust and procurement links"
      lastUpdated="December 25, 2026"
      lead="You run the editor, sync, database, and AI keys. We never host your documents."
      posture={POSTURE}
      primaryActions={
        <>
          <Button asChild className="shadow-none">
            <Link className="tabular-nums" href={toLinkHref(INVOICE_HREF)}>
              <FileSpreadsheetIcon aria-hidden />
              {INVOICE_LABEL}
            </Link>
          </Button>
          <Button asChild className="shadow-none" variant="outline">
            <a href={PLATE_VERIFY_DEMO_PR_URL} rel="noreferrer" target="_blank">
              Inspect Live Red PR #1
              <ArrowUpRightIcon aria-hidden />
            </a>
          </Button>
        </>
      }
      quickActions={QUICK_ACTIONS}
      sections={SECURITY_SECTIONS}
      title={title}
    />
  );
}
