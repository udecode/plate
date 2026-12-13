import React, { Suspense } from 'react';

import type { Metadata } from 'next';

import { NavItemsGrid } from '@/app/(app)/docs/[[...slug]]/nav-items-grid';
import { getDocsCategoryGroupsWithDescriptions } from '@/lib/docs-page-tree';
import { createOgImageUrl } from '@/lib/og-signature';

const title = 'Components';
const description = 'Browse all Plate components.';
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

export default function ComponentsPage() {
  return (
    <Suspense fallback={null}>
      <NavItemsGrid
        category="component"
        groups={getDocsCategoryGroupsWithDescriptions('component')}
      />
    </Suspense>
  );
}
