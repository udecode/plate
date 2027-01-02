import type { Metadata } from 'next';

import { ClientOnly } from '@/components/client-only';
import {
  BlockPreviewShell,
  getBlockPreviewMetadata,
} from '@/lib/block-preview-shell';
import BookDemo from '@/registry/examples/book-demo';

export const metadata: Metadata = getBlockPreviewMetadata('book-demo');

export default function BookDemoViewPage() {
  return (
    <BlockPreviewShell containerClassName="h-dvh">
      <ClientOnly>
        <BookDemo />
      </ClientOnly>
    </BlockPreviewShell>
  );
}
