import React, { Suspense } from 'react';

import type { Metadata } from 'next';

import { createDocsIndexMetadata } from '@/app/(app)/docs/[[...slug]]/doc-page';
import { NavItemsGrid } from '@/app/(app)/docs/[[...slug]]/nav-items-grid';
import { BlocksCallout } from '@/app/(app)/docs/examples/blocks-callout';
import { getDocsCategoryGroupsWithDescriptions } from '@/lib/docs-page-tree';

export const metadata: Metadata = createDocsIndexMetadata({
  description: '浏览所有 Plate 示例。',
  locale: 'cn',
  path: '/docs/examples',
  title: '示例',
});

export default function CNExamplesPage() {
  return (
    <Suspense fallback={null}>
      <NavItemsGrid
        category="example"
        footer={<BlocksCallout locale="cn" />}
        groups={getDocsCategoryGroupsWithDescriptions('example', 'cn')}
      />
    </Suspense>
  );
}
