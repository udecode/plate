import type { Metadata } from 'next';

import { PricingPageClient } from '@/app/(app)/pricing/pricing-page';
import { siteConfig } from '@/config/site';
import { PRO_SLICE_COUNT } from '@/lib/pricing';

const title = '定价';
const description = `对比 MIT 开源 Plate 核心、包含三款 Web 应用模板（Space、Paper、Agent）、${PRO_SLICE_COUNT} 个源码包与部署技能（另含 Space 桌面端与移动端早期预览）的 Pro（$1,490/年）、Business（$4,990/年）以及 Enterprise OEM。`;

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
