import type { Metadata } from 'next';

import {
  type DocContentDoc,
  DocContent,
} from '@/app/(app)/docs/[[...slug]]/doc-content';
import { getAbsoluteUrl, getExampleLLMPageMarkdown } from '@/lib/llm';
import { createOgImageUrl } from '@/lib/og-signature';
import HugeDocumentDemo from '@/registry/examples/huge-document-demo';

const title = 'Huge Document';
const description =
  'Huge-document controls with isolated Plate and upstream Slate panes.';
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

export default function HugeDocumentPage() {
  const docUrl = getAbsoluteUrl('/docs/examples/huge-document');
  const copyMarkdown = getExampleLLMPageMarkdown({
    docUrl,
    slug: ['examples', 'huge-document'],
  });
  const mockDoc: DocContentDoc = {
    copyPage: copyMarkdown
      ? { markdown: copyMarkdown, product: 'plate', url: docUrl }
      : undefined,
    description,
    slug: '/docs/examples/huge-document',
    title,
  };

  return (
    <DocContent category="example" doc={mockDoc} toc={[]}>
      <HugeDocumentDemo />
    </DocContent>
  );
}
