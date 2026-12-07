import type { Metadata } from 'next';
import * as React from 'react';

import { createOgImageUrl } from '@/lib/og-signature';
import { getPlaygroundPreviewData } from '@/lib/playground-preview-data';

import { HomeCapabilities } from '../(app)/_components/home-capabilities';
import { HOME_HERO_COPY, HomeHero } from '../(app)/_components/home-hero';
import { HomeShowcase } from '../(app)/_components/home-showcase';
import { HomeTiers } from '../(app)/_components/home-tiers';

const { description, title } = HOME_HERO_COPY.cn;
const ogImage = createOgImageUrl(title, description);

export const metadata: Metadata = {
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
      <HomeShowcase
        locale="cn"
        playgroundPreviewData={playgroundPreviewData ?? null}
      />
      <HomeCapabilities locale="cn" />
      <HomeTiers locale="cn" />
    </div>
  );
}
