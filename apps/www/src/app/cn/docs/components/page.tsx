import React, { Suspense } from 'react';

import type { Metadata } from 'next';

import { NavItemsGrid } from '@/app/(app)/docs/[[...slug]]/nav-items-grid';
import { getDocsCategoryGroupsWithDescriptions } from '@/lib/docs-page-tree';
import { createOgImageUrl } from '@/lib/og-signature';

const title = '组件';
const description = '浏览所有 Plate 组件。';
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

export default function CNComponentsPage() {
  return (
    <Suspense fallback={null}>
      <NavItemsGrid
        category="component"
        groups={getDocsCategoryGroupsWithDescriptions('component', 'cn')}
      />
    </Suspense>
  );
}
