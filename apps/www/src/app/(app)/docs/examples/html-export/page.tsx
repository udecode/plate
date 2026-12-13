import { DocContent } from '@/app/(app)/docs/[[...slug]]/doc-content';
import { BlockDisplay } from '@/components/block-display';
import { getAbsoluteUrl, getExampleLLMPageMarkdown } from '@/lib/llm';

const docUrl = getAbsoluteUrl('/docs/examples/html-export');
const copyMarkdown = getExampleLLMPageMarkdown({
  docUrl,
  slug: ['examples', 'html-export'],
});
const doc = {
  copyPage: copyMarkdown
    ? { markdown: copyMarkdown, product: 'plate' as const, url: docUrl }
    : undefined,
  description: 'Export editor content to HTML.',
  slug: '/docs/examples/html-export',
  title: 'HTML Export',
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
