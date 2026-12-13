import React, { Suspense } from 'react';

import type { Metadata } from 'next';

import { NavItemsGrid } from '@/app/(app)/docs/[[...slug]]/nav-items-grid';
import {
  getDocsCategoryGroupsWithDescriptions,
  getDocsRootLinks,
} from '@/lib/docs-page-tree';
import { createOgImageUrl } from '@/lib/og-signature';

const title = 'API';
const description = 'Browse all Plate APIs.';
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

export default function ApiPage() {
  return (
    <Suspense fallback={null}>
      <NavItemsGrid
        category="api"
        groups={getDocsCategoryGroupsWithDescriptions('api')}
        roots={getDocsRootLinks('api')}
        showFilter={false}
      />
    </Suspense>
  );
}
