import type { Metadata } from 'next';

import { DocContent } from '@/app/(app)/docs/[[...slug]]/doc-content';
import { createDocsIndexMetadata } from '@/app/(app)/docs/[[...slug]]/doc-page';
import { BlockDisplay } from '@/components/block-display';
import { getAbsoluteUrl, getExampleLLMPageMarkdown } from '@/lib/llm';

const path = '/docs/examples/html-export';
const title = 'HTML Export';
const description =
  'Compare one document in the editor, in a static view, and as the HTML file you export.';

export const metadata: Metadata = createDocsIndexMetadata({
  description,
  path,
  title,
});

const docUrl = getAbsoluteUrl(path);
const copyMarkdown = getExampleLLMPageMarkdown({
  docUrl,
  slug: ['examples', 'html-export'],
});
const doc = {
  copyPage: copyMarkdown
    ? { markdown: copyMarkdown, product: 'plate' as const, url: docUrl }
    : undefined,
  description,
  slug: path,
  title,
};

export default function HtmlExportPage() {
  return (
    <DocContent category="example" doc={doc} toc={[]}>
      <BlockDisplay
        item={{
          name: 'html-export',
          type: 'registry:example',
        }}
      />
    </DocContent>
  );
}
