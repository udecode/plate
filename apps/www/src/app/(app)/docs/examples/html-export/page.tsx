import { DocContent } from '@/app/(app)/docs/[[...slug]]/doc-content';
import { BlockDisplay } from '@/components/block-display';
import { getDocsNavMeta } from '@/lib/docs-nav-metadata';
import { getExampleLLMPageMarkdown } from '@/lib/llm';

const navMeta = getDocsNavMeta('/docs/examples/html-export');
const copyMarkdown = getExampleLLMPageMarkdown({
  slug: ['examples', 'html-export'],
});
const doc = {
  ...navMeta,
  copyPage: copyMarkdown
    ? { markdown: copyMarkdown, product: 'plate' as const }
    : undefined,
  slug: '/docs/examples/html-export',
  title: navMeta?.title ?? 'HTML Export',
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
