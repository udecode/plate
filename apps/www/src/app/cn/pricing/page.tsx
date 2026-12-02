import type { Metadata } from 'next';

import { PricingPageClient } from '@/app/(app)/pricing/pricing-page';
import { siteConfig } from '@/config/site';

const title = '定价';
const description =
  'MIT 开源 Plate 核心、按年授权 Pro 模板与部署技能 ($1,490/年 v2 Beta)、Business 自托管安全模块与 plate verify CI ($4,990/年 v2 Beta) 以及异步 Enterprise OEM。';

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
