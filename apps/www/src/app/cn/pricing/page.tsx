import type { Metadata } from 'next';

import { PricingPageClient } from '@/app/(app)/pricing/pricing-page';
import { siteConfig } from '@/config/site';

const title = '定价';
const description =
  '对比 MIT 开源 Plate 核心、包含 Plate Space 网页端、桌面端和移动端的 Pro（$1,490/年）、包含自托管安全模块与 plate verify CI 的 Business（$4,990/年）以及 Enterprise OEM。';

export const metadata: Metadata = {
  alternates: {
    canonical: `${siteConfig.url}/cn/pricing`,
    types: {
      'text/markdown': `${siteConfig.url}/pricing.md`,
    },
  },
  description,
  title,
};

export default function CNPricingPage() {
  return <PricingPageClient locale="cn" />;
}
