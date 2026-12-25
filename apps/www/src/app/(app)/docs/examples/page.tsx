import type { Metadata } from 'next';
import React, { Suspense } from 'react';

import { createDocsIndexMetadata } from '@/app/(app)/docs/[[...slug]]/doc-page';
import { NavItemsGrid } from '@/app/(app)/docs/[[...slug]]/nav-items-grid';
import { BlocksCallout } from '@/app/(app)/docs/examples/blocks-callout';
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
        footer={<BlocksCallout locale="en" />}
        groups={getDocsCategoryGroupsWithDescriptions('example')}
      />
    </Suspense>
  );
}
