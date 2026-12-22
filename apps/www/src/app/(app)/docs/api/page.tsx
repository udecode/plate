import React, { Suspense } from 'react';

import type { Metadata } from 'next';

import { createDocsIndexMetadata } from '@/app/(app)/docs/[[...slug]]/doc-page';
import { NavItemsGrid } from '@/app/(app)/docs/[[...slug]]/nav-items-grid';
import {
  getDocsCategoryGroupsWithDescriptions,
  getDocsRootLinks,
} from '@/lib/docs-page-tree';

export const metadata: Metadata = createDocsIndexMetadata({
  description: 'Browse all Plate APIs.',
  path: '/docs/api',
  title: 'API',
});

export default function ApiPage() {
  return (
    <Suspense fallback={null}>
      <NavItemsGrid
        category="api"
        groups={getDocsCategoryGroupsWithDescriptions('api')}
        roots={getDocsRootLinks('api')}
      />
    </Suspense>
  );
}
