import React, { Suspense } from 'react';

import type { Metadata } from 'next';

import { NavItemsGrid } from '@/app/(app)/docs/[[...slug]]/nav-items-grid';
import { getDocsCategoryGroupsWithDescriptions } from '@/lib/docs-page-tree';
import { createOgImageUrl } from '@/lib/og-signature';

const title = '插件';
const description = '浏览所有 Plate 插件。';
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

export default function CNPluginsPage() {
  return (
    <Suspense fallback={null}>
      <NavItemsGrid
        category="plugin"
        groups={getDocsCategoryGroupsWithDescriptions('plugin', 'cn')}
      />
    </Suspense>
  );
}
