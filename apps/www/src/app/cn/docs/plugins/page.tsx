import React, { Suspense } from 'react';

import type { Metadata } from 'next';

import { createDocsIndexMetadata } from '@/app/(app)/docs/[[...slug]]/doc-page';
import { NavItemsGrid } from '@/app/(app)/docs/[[...slug]]/nav-items-grid';
import { getDocsCategoryGroupsWithDescriptions } from '@/lib/docs-page-tree';

export const metadata: Metadata = createDocsIndexMetadata({
  description: '浏览所有 Plate 插件。',
  locale: 'cn',
  path: '/docs/plugins',
  title: '插件',
});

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
