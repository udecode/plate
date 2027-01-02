import type { Metadata } from 'next';
import { cacheLife } from 'next/cache';
import { serializeMarkdown } from 'platejs/markdown';

import {
  type DocContentDoc,
  DocContent,
} from '@/app/(app)/docs/[[...slug]]/doc-content';
import { createDocsIndexMetadata } from '@/app/(app)/docs/[[...slug]]/doc-page';
import { Code } from '@/components/code';
import { CopyButton } from '@/components/copy-button';
import { getIconForLanguageExtension } from '@/components/icons';
import { Link } from '@/components/link';
import { Markdown } from '@/components/markdown';
import { H2, P } from '@/components/typography';
import { highlightCode } from '@/lib/highlight-code';
import { getAbsoluteUrl, getExampleLLMPageMarkdown } from '@/lib/llm';
import { BaseEditorKit } from '@/registry/components/editor/plugins-static';
import { basicBlocksValue } from '@/registry/examples/values/basic-blocks-value';
import { basicMarksValue } from '@/registry/examples/values/basic-marks-value';
import { detailsValue } from '@/registry/examples/values/details-value';

const path = '/docs/examples/server-side';
const description =
  'Convert Plate documents to Markdown on the server, without a DOM or a mounted editor.';

export const metadata: Metadata = createDocsIndexMetadata({
  description,
  path,
  title: 'Server-Side Example',
});

const SAMPLE = `import { serializeMarkdown } from 'platejs/markdown';

import { BaseEditorKit } from '@/components/editor/plugins-static';

export default async function Page() {
  // Load your stored Plate value.
  const { children } = await getDocument();
  const result = serializeMarkdown({ children }, { plugins: BaseEditorKit });

  if (!result.ok) throw new Error(result.diagnostics[0].message);

  return <pre>{result.data}</pre>;
}`;

async function ServerSample() {
  'use cache';
  cacheLife('max');

  return (
    <figure
      className="mx-0! mt-6 min-w-0 border"
      data-rehype-pretty-code-figure=""
    >
      <figcaption
        className="flex h-10 items-center gap-2 border-b pr-2 pl-4 font-mono text-xs [&_svg]:size-4 [&_svg]:opacity-70"
        data-language="tsx"
      >
        {getIconForLanguageExtension('tsx')}
        <span className="min-w-0 flex-1 truncate">app/page.tsx</span>
        <CopyButton className="extend-touch-target shrink-0" value={SAMPLE} />
      </figcaption>
      <div
        // oxlint-disable-next-line react/no-danger -- [P0 behavior-boundary] The highlighter escapes this file's own constant sample before it reaches the page.
        dangerouslySetInnerHTML={{ __html: await highlightCode(SAMPLE) }}
      />
    </figure>
  );
}

export default function RSCPage() {
  const docUrl = getAbsoluteUrl(path);
  const copyMarkdown = getExampleLLMPageMarkdown({
    docUrl,
    slug: ['examples', 'server-side'],
  });
  const mockDoc: DocContentDoc = {
    copyPage: copyMarkdown
      ? { markdown: copyMarkdown, product: 'plate', url: docUrl }
      : undefined,
    description,
    slug: path,
    title: 'Server-Side',
  };

  const markdown = serializeMarkdown(
    { children: [...basicBlocksValue, ...basicMarksValue, ...detailsValue] },
    { plugins: BaseEditorKit }
  );

  if (!markdown.ok) throw new Error(markdown.diagnostics[0].message);

  return (
    <DocContent category="example" doc={mockDoc} toc={[]}>
      <H2>Serialize in a Server Component</H2>
      <P>
        Pass a document and your plugin list to <Code>serializeMarkdown</Code>.
        It returns the Markdown string, or diagnostics that say what it could
        not convert.
      </P>
      <P>
        <Code>BaseEditorKit</Code> is the{' '}
        <Link href={{ pathname: '/docs/static' }}>static kit</Link>. In plain
        Node, pass base plugins instead, because the kit imports the KaTeX
        stylesheet and Node throws on a CSS import. Call{' '}
        <Code>createEditor</Code> on the server only when you need to edit the
        document before you convert it. See{' '}
        <Link href={{ pathname: '/docs/markdown' }}>Markdown</Link> for syntax
        rules and options.
      </P>

      <ServerSample />
      <section
        aria-label="Live output"
        className="mt-6 min-w-0 overflow-hidden rounded-lg border"
        data-slot="server-output"
      >
        <div className="flex h-10 items-center justify-between gap-3 border-b bg-muted/40 px-4 text-xs">
          <span className="truncate font-medium">Live output</span>
          <code className="shrink-0 font-mono text-muted-foreground">
            result.data
          </code>
        </div>
        <Markdown className="p-4 sm:p-6 [&_h1]:text-2xl! [&_h2]:text-xl! [&_h3]:text-lg!">
          {markdown.data}
        </Markdown>
      </section>
    </DocContent>
  );
}
