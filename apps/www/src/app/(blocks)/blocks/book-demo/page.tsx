import type { Metadata } from 'next';

import { ClientOnly } from '@/components/client-only';
import {
  BlockPreviewShell,
  getBlockPreviewMetadata,
} from '@/lib/block-preview-shell';
import BookDemo from '@/registry/examples/book-demo';

export const metadata: Metadata = getBlockPreviewMetadata('book-demo', {
  includeOgImage: false,
});

export default function BookDemoBlockPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  return (
    <BlockPreviewShell
      containerClassName="h-dvh"
      name="book-demo"
      searchParams={searchParams}
      showSiteHeader
    >
      <ClientOnly>
        <BookDemo />
      </ClientOnly>
    </BlockPreviewShell>
  );
}
