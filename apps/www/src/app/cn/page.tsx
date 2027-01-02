import type { Metadata } from 'next';
import * as React from 'react';

import { siteConfig } from '@/config/site';
import { createOgImageUrl } from '@/lib/og-signature';
import { getPlaygroundPreviewData } from '@/lib/playground-preview-data';

import { HomeCapabilities } from '../(app)/_components/home-capabilities';
import { HOME_HERO_COPY, HomeHero } from '../(app)/_components/home-hero';
import { HomeStage } from '../(app)/_components/home-stage';

const { description, title } = HOME_HERO_COPY.cn;
const ogImage = createOgImageUrl(title, description);

export const metadata: Metadata = {
  alternates: { canonical: `${siteConfig.url}/cn` },
  description,
  openGraph: { images: [{ url: ogImage }] },
  title,
  twitter: { card: 'summary_large_image', images: [{ url: ogImage }] },
};

export default async function CNIndexPage() {
  const playgroundPreviewData = await getPlaygroundPreviewData();

  return (
    <div className="flex flex-1 flex-col" data-home-page>
      <HomeHero locale="cn" />
      <HomeStage
        locale="cn"
        playgroundPreviewData={playgroundPreviewData ?? null}
      />
      <HomeCapabilities locale="cn" />
    </div>
  );
}
