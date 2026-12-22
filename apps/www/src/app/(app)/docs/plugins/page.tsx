import React, { Suspense } from 'react';

import type { Metadata } from 'next';

import { createDocsIndexMetadata } from '@/app/(app)/docs/[[...slug]]/doc-page';
import { NavItemsGrid } from '@/app/(app)/docs/[[...slug]]/nav-items-grid';
import { getDocsCategoryGroupsWithDescriptions } from '@/lib/docs-page-tree';

export const metadata: Metadata = createDocsIndexMetadata({
  description: 'Browse all Plate plugins.',
  path: '/docs/plugins',
  title: 'Plugins',
});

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
