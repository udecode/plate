import React, { Suspense } from 'react';

import type { Metadata } from 'next';

import { NavItemsGrid } from '@/app/(app)/docs/[[...slug]]/nav-items-grid';
import { getDocsCategoryGroupsWithDescriptions } from '@/lib/docs-page-tree';
import { createOgImageUrl } from '@/lib/og-signature';

const title = '示例';
const description = '浏览所有 Plate 示例。';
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

export default function CNExamplesPage() {
  return (
    <Suspense fallback={null}>
      <NavItemsGrid
        category="example"
        groups={getDocsCategoryGroupsWithDescriptions('example', 'cn')}
      />
    </Suspense>
  );
}
