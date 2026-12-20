import { describe, expect, it } from 'bun:test';

import { getPlateLLMPageMarkdownFromPage } from '@/lib/llm';

import { GET } from './route';

describe('LLM markdown route', () => {
  it('accepts markdown-suffixed route params', async () => {
    const response = await GET(
      new Request('https://platejs.org/docs/installation/mcp.md') as any,
      {
        params: Promise.resolve({ slug: ['installation', 'mcp.md'] }),
      }
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toContain('text/markdown');
    expect(response.headers.get('Vary')).toContain('Accept');

    const text = await response.text();

    expect(text).toContain('Source: https://platejs.org/docs/installation/mcp');
    expect(text).not.toContain('---\ntitle:');
  });

  it('strips frontmatter when falling back to raw markdown under async docs', async () => {
    const markdown = await getPlateLLMPageMarkdownFromPage({
      docUrl: 'https://platejs.org/docs/installation',
      page: {
        data: {
          title: 'Getting Started',
          async getText(kind) {
            if (kind === 'processed') {
              throw new Error(
                "getText('processed') requires `includeProcessedMarkdown`"
              );
            }

            return '---\ntitle: Getting Started\n---\n\nIntro\n\n---\n\nBody';
          },
        },
        url: '/docs/installation',
      },
    });

    expect(markdown).not.toContain('title: Getting Started');
    expect(markdown).toContain('Intro\n\n---\n\nBody');
  });
});
