import React, { Suspense } from 'react';

import type { Metadata } from 'next';

import { createDocsIndexMetadata } from '@/app/(app)/docs/[[...slug]]/doc-page';
import { NavItemsGrid } from '@/app/(app)/docs/[[...slug]]/nav-items-grid';
import { getDocsCategoryGroupsWithDescriptions } from '@/lib/docs-page-tree';

export const metadata: Metadata = createDocsIndexMetadata({
  description: 'Browse all Plate examples.',
  path: '/docs/examples',
  title: 'Examples',
});

export default function ExamplesPage() {
  return (
    <Suspense fallback={null}>
      <NavItemsGrid
        category="example"
        groups={getDocsCategoryGroupsWithDescriptions('example')}
      />
    </Suspense>
  );
}
