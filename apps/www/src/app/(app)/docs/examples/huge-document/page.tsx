import type { Metadata } from 'next';

import {
  type DocContentDoc,
  DocContent,
} from '@/app/(app)/docs/[[...slug]]/doc-content';
import { getExampleLLMPageMarkdown } from '@/lib/llm';
import HugeDocumentDemo from '@/registry/examples/huge-document-demo';

const title = 'Huge Document';
const description =
  'Huge-document controls with isolated Plate and upstream Slate panes.';

export const metadata: Metadata = {
  description,
  openGraph: {
    images: [
      {
        url: `/og?title=${encodeURIComponent(title)}&description=${encodeURIComponent(description)}`,
      },
    ],
  },
  title,
  twitter: {
    card: 'summary_large_image',
    images: [
      {
        url: `/og?title=${encodeURIComponent(title)}&description=${encodeURIComponent(description)}`,
      },
    ],
  },
};

export default function HugeDocumentPage() {
  const copyMarkdown = getExampleLLMPageMarkdown({
    slug: ['examples', 'huge-document'],
  });
  const mockDoc: DocContentDoc = {
    copyPage: copyMarkdown
      ? { markdown: copyMarkdown, product: 'plate' }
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
