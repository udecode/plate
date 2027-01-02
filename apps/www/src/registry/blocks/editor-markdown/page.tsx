'use client';

import * as React from 'react';

import { MarkdownEditor } from '@/registry/blocks/editor-markdown/components/editor/markdown-editor';

const INITIAL_MARKDOWN = `# Release Notes

A lossless **CommonMark + GFM** editor with live shortcuts, *inline formatting*, ~~deprecated flags~~, \`inline code\`, and [documentation links](https://platejs.org).

## Included in this release

- Headings, paragraphs, blockquotes, and horizontal rules
- Bullet, numbered, and GFM task lists
- Fenced code blocks, pipe tables, and images

### Launch checklist

- [x] Round-trip untouched Markdown blocks without reformatting
- [x] Switch cleanly between Rich and Source views
- [ ] Connect \`value\` and \`onChange\` to your storage layer

> Type \`/\`, \`#\`, \`>\`, \`- [ ]\`, \`---\`, or \`\` \`\`\`ts \`\` directly in Rich mode to format as you write.

\`\`\`ts
export function saveDocument(slug: string, markdown: string) {
  return fetch(\`/api/docs/\${slug}\`, {
    body: JSON.stringify({ markdown }),
    headers: { 'content-type': 'application/json' },
    method: 'PUT',
  });
}
\`\`\`

| Feature | Syntax | Lossless |
| --- | --- | --- |
| Task lists | \`- [x] Done\` | Yes |
| Tables | GFM pipe syntax | Yes |
| Code blocks | Fenced \`\`\`lang | Yes |

---

1. Edit this document in **Rich** mode.
2. Switch to **Split** or **Source** to inspect or edit the exact Markdown string.
`;

export default function Page() {
  const [markdown, setMarkdown] = React.useState(INITIAL_MARKDOWN);

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-5xl flex-col justify-center p-4 sm:p-6 md:px-10 md:py-8">
      <MarkdownEditor
        className="h-[min(760px,calc(100dvh-4rem))]"
        value={markdown}
        onChange={setMarkdown}
      />
    </div>
  );
}
