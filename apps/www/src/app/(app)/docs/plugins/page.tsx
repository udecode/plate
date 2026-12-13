import React, { Suspense } from 'react';

import type { Metadata } from 'next';

import { NavItemsGrid } from '@/app/(app)/docs/[[...slug]]/nav-items-grid';
import { getDocsCategoryGroupsWithDescriptions } from '@/lib/docs-page-tree';
import { createOgImageUrl } from '@/lib/og-signature';

const title = 'Plugins';
const description = 'Browse all Plate plugins.';
const ogImage = createOgImageUrl(title, description);

export const metadata: Metadata = {
  description,
  openGraph: {
    images: [{ url: ogImage }],
  },
  title,
  twitter: {
    card: 'summary_large_image',
    images: [{ url: ogImage }],
  },
};

export default function PluginsPage() {
  return (
    <Suspense fallback={null}>
      <NavItemsGrid
        category="plugin"
        groups={getDocsCategoryGroupsWithDescriptions('plugin')}
      />
    </Suspense>
  );
}
