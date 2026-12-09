import type { EditorDocumentValue } from 'platejs';
import type { SavedComments } from 'platejs/comments';

// Saved native document. Regenerate with apps/www/scripts/generate-rich-text-editor-value.ts.
export const richTextEditorValue: EditorDocumentValue = {
  children: [
    {
      level: 1,
      type: 'heading',
      id: 'fill.0',
      children: [
        {
          text: 'Welcome to the Plate Playground!',
        },
      ],
    },
    {
      type: 'paragraph',
      id: 'fill.1',
      children: [
        {
          text: 'Experience a modern rich-text editor built with ',
        },
        {
          type: 'link',
          url: 'https://reactjs.org',
          id: 'fill.2',
          children: [
            {
              text: 'React',
            },
          ],
        },
        {
          text: ". This playground showcases just a part of Plate's capabilities. ",
        },
        {
          type: 'link',
          url: '/docs',
          id: 'fill.3',
          children: [
            {
              text: 'Explore the documentation',
            },
          ],
        },
        {
          text: ' to discover more.',
        },
      ],
    },
    {
      level: 2,
      type: 'heading',
      id: 'fill.4',
      children: [
        {
          text: 'Collaborative Editing',
        },
      ],
    },
    {
      type: 'paragraph',
      id: 'fill.5',
      children: [
        {
          text: 'Review and refine content seamlessly. Use ',
        },
        {
          type: 'link',
          url: '/docs/suggestion',
          id: 'lqrz0t5znena.0',
          authored: [
            {
              at: 1_789_665_010_655,
              author: 'user',
              change: 'f4806c71-18e2-4960-849a-ed5082faa286',
              kind: 'insert',
            },
          ],
          children: [
            {
              authored: [
                {
                  at: 1_789_665_010_655,
                  author: 'user',
                  change: 'f4806c71-18e2-4960-849a-ed5082faa286',
                  kind: 'insert',
                },
              ],
              text: 'suggestions',
            },
          ],
        },
        {
          authored: [
            {
              at: 1_789_665_010_655,
              author: 'user',
              change: 'f4806c71-18e2-4960-849a-ed5082faa286',
              kind: 'insert',
            },
          ],
          text: ' like this added text',
        },
        {
          text: ' or to ',
        },
        {
          authored: [
            {
              at: 1_789_665_010_637,
              author: 'ai',
              change: '8018c3eb-6289-48aa-8c7e-0fe0102adabe',
              kind: 'delete',
            },
          ],
          text: 'mark text for removal',
        },
        {
          text: '. Discuss changes using ',
        },
        {
          type: 'link',
          url: '/docs/comment',
          id: 'fill.6',
          children: [
            {
              text: 'comments',
            },
          ],
        },
        {
          text: ' on many text segments. You can even have ',
        },
        {
          authored: [
            {
              at: 1_789_665_010_644,
              author: 'user',
              change: 'f7c3addd-a09c-4fb8-bbfa-ecdac71de758',
              kind: 'insert',
            },
          ],
          text: 'overlapping ',
        },
        {
          text: 'annotations!',
        },
      ],
    },
    {
      level: 2,
      type: 'heading',
      id: 'fill.7',
      children: [
        {
          text: 'AI-Powered Editing',
        },
      ],
    },
    {
      type: 'paragraph',
      id: 'fill.8',
      children: [
        {
          text: 'Boost your productivity with integrated ',
        },
        {
          type: 'link',
          url: '/docs/ai',
          id: 'fill.9',
          children: [
            {
              text: 'AI SDK',
            },
          ],
        },
        {
          text: '. Press ',
        },
        {
          kbd: true,
          text: '⌘+J',
        },
        {
          text: ' or ',
        },
        {
          kbd: true,
          text: 'Space',
        },
        {
          text: ' in an empty line to:',
        },
      ],
    },
    {
      indent: 1,
      listType: 'bulleted',
      type: 'paragraph',
      id: 'fill.10',
      children: [
        {
          text: 'Generate content (continue writing, summarize, explain)',
        },
      ],
    },
    {
      indent: 1,
      listType: 'bulleted',
      type: 'paragraph',
      id: 'fill.11',
      children: [
        {
          text: 'Edit existing text (improve, fix grammar, change tone)',
        },
      ],
    },
    {
      level: 2,
      type: 'heading',
      id: 'fill.12',
      children: [
        {
          text: 'Rich Content Editing',
        },
      ],
    },
    {
      type: 'paragraph',
      id: 'fill.13',
      children: [
        {
          text: 'Structure your content with ',
        },
        {
          type: 'link',
          url: '/docs/heading',
          id: 'fill.14',
          children: [
            {
              text: 'headings',
            },
          ],
        },
        {
          text: ', ',
        },
        {
          type: 'link',
          url: '/docs/list',
          id: 'fill.15',
          children: [
            {
              text: 'lists',
            },
          ],
        },
        {
          text: ', and ',
        },
        {
          type: 'link',
          url: '/docs/blockquote',
          id: 'fill.16',
          children: [
            {
              text: 'quotes',
            },
          ],
        },
        {
          text: '. Apply ',
        },
        {
          type: 'link',
          url: '/docs/basic-marks',
          id: 'fill.17',
          children: [
            {
              text: 'marks',
            },
          ],
        },
        {
          text: ' like ',
        },
        {
          bold: true,
          text: 'bold',
        },
        {
          text: ', ',
        },
        {
          italic: true,
          text: 'italic',
        },
        {
          text: ', ',
        },
        {
          underline: true,
          text: 'underline',
        },
        {
          text: ', ',
        },
        {
          strikethrough: true,
          text: 'strikethrough',
        },
        {
          text: ', and ',
        },
        {
          code: true,
          text: 'code',
        },
        {
          text: '. Use ',
        },
        {
          type: 'link',
          url: '/docs/autoformat',
          id: 'fill.18',
          children: [
            {
              text: 'autoformatting',
            },
          ],
        },
        {
          text: ' for ',
        },
        {
          type: 'link',
          url: '/docs/markdown',
          id: 'fill.19',
          children: [
            {
              text: 'Markdown',
            },
          ],
        },
        {
          text: '-like shortcuts (e.g., ',
        },
        {
          kbd: true,
          text: '* ',
        },
        {
          text: ' for lists, ',
        },
        {
          kbd: true,
          text: '# ',
        },
        {
          text: ' for H1).',
        },
      ],
    },
    {
      type: 'blockquote',
      id: 'fill.20',
      children: [
        {
          type: 'paragraph',
          id: 'fill.21',
          children: [
            {
              text: 'Blockquotes can group paragraphs, quoted lists, and reply chains.',
            },
          ],
        },
        {
          type: 'paragraph',
          id: 'fill.22',
          children: [
            {
              text: 'Markdown blockquotes keep this nested structure instead of flattening it.',
            },
          ],
        },
        {
          indent: 1,
          listType: 'bulleted',
          type: 'paragraph',
          id: 'fill.23',
          children: [
            {
              text: 'Quoted list item inside the same container.',
            },
          ],
        },
        {
          type: 'blockquote',
          id: 'fill.24',
          children: [
            {
              type: 'paragraph',
              id: 'fill.25',
              children: [
                {
                  text: 'Nested blockquotes work here too.',
                },
              ],
            },
          ],
        },
      ],
    },
    {
      language: 'javascript',
      type: 'codeBlock',
      id: 'fill.26',
      children: [
        {
          text: "function hello() {\n  console.info('Code blocks are supported!');\n}",
        },
      ],
    },
    {
      type: 'paragraph',
      id: 'fill.27',
      children: [
        {
          text: 'Create ',
        },
        {
          type: 'link',
          url: '/docs/link',
          id: 'fill.28',
          children: [
            {
              text: 'links',
            },
          ],
        },
        {
          text: ', ',
        },
        {
          type: 'link',
          url: '/docs/mention',
          id: 'fill.29',
          children: [
            {
              text: '@mention',
            },
          ],
        },
        {
          text: ' users like ',
        },
        {
          label: 'Engineering',
          ref: 'engineering',
          type: 'mention',
          id: 'fill.30',
          children: [
            {
              text: '',
            },
          ],
        },
        {
          text: ', or insert ',
        },
        {
          type: 'link',
          url: '/docs/emoji',
          id: 'fill.31',
          children: [
            {
              text: 'emojis',
            },
          ],
        },
        {
          text: ' ✨. Use the ',
        },
        {
          type: 'link',
          url: '/docs/slash-command',
          id: 'fill.32',
          children: [
            {
              text: 'slash command',
            },
          ],
        },
        {
          text: ' (/) for quick access to elements.',
        },
      ],
    },
    {
      level: 3,
      type: 'heading',
      id: 'fill.33',
      children: [
        {
          text: 'How Plate Compares',
        },
      ],
    },
    {
      type: 'paragraph',
      id: 'fill.34',
      children: [
        {
          text: 'Plate offers many features out-of-the-box as free, open-source plugins.',
        },
      ],
    },
    {
      type: 'table',
      id: 'fill.35',
      children: [
        {
          type: 'tableRow',
          id: 'fill.36',
          children: [
            {
              header: true,
              type: 'tableCell',
              id: 'fill.37',
              children: [
                {
                  type: 'paragraph',
                  id: 'fill.38',
                  children: [
                    {
                      bold: true,
                      text: 'Feature',
                    },
                  ],
                },
              ],
            },
            {
              header: true,
              type: 'tableCell',
              id: 'fill.39',
              children: [
                {
                  type: 'paragraph',
                  id: 'fill.40',
                  children: [
                    {
                      bold: true,
                      text: 'Plate (Free & OSS)',
                    },
                  ],
                },
              ],
            },
            {
              header: true,
              type: 'tableCell',
              id: 'fill.41',
              children: [
                {
                  type: 'paragraph',
                  id: 'fill.42',
                  children: [
                    {
                      bold: true,
                      text: 'Tiptap',
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          type: 'tableRow',
          id: 'fill.43',
          children: [
            {
              type: 'tableCell',
              id: 'fill.44',
              children: [
                {
                  type: 'paragraph',
                  id: 'fill.45',
                  children: [
                    {
                      text: 'AI',
                    },
                  ],
                },
              ],
            },
            {
              type: 'tableCell',
              id: 'fill.46',
              children: [
                {
                  textAlign: 'center',
                  type: 'paragraph',
                  id: 'fill.47',
                  children: [
                    {
                      text: '✅',
                    },
                  ],
                },
              ],
            },
            {
              type: 'tableCell',
              id: 'fill.48',
              children: [
                {
                  type: 'paragraph',
                  id: 'fill.49',
                  children: [
                    {
                      text: 'Paid Extension',
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          type: 'tableRow',
          id: 'fill.50',
          children: [
            {
              type: 'tableCell',
              id: 'fill.51',
              children: [
                {
                  type: 'paragraph',
                  id: 'fill.52',
                  children: [
                    {
                      text: 'Comments',
                    },
                  ],
                },
              ],
            },
            {
              type: 'tableCell',
              id: 'fill.53',
              children: [
                {
                  textAlign: 'center',
                  type: 'paragraph',
                  id: 'fill.54',
                  children: [
                    {
                      text: '✅',
                    },
                  ],
                },
              ],
            },
            {
              type: 'tableCell',
              id: 'fill.55',
              children: [
                {
                  type: 'paragraph',
                  id: 'fill.56',
                  children: [
                    {
                      text: 'Paid Extension',
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          type: 'tableRow',
          id: 'fill.57',
          children: [
            {
              type: 'tableCell',
              id: 'fill.58',
              children: [
                {
                  type: 'paragraph',
                  id: 'fill.59',
                  children: [
                    {
                      text: 'Suggestions',
                    },
                  ],
                },
              ],
            },
            {
              type: 'tableCell',
              id: 'fill.60',
              children: [
                {
                  textAlign: 'center',
                  type: 'paragraph',
                  id: 'fill.61',
                  children: [
                    {
                      text: '✅',
                    },
                  ],
                },
              ],
            },
            {
              type: 'tableCell',
              id: 'fill.62',
              children: [
                {
                  type: 'paragraph',
                  id: 'fill.63',
                  children: [
                    {
                      text: 'Paid Add-on',
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          type: 'tableRow',
          id: 'fill.64',
          children: [
            {
              type: 'tableCell',
              id: 'fill.65',
              children: [
                {
                  type: 'paragraph',
                  id: 'fill.66',
                  children: [
                    {
                      text: 'DOCX Import & Export',
                    },
                  ],
                },
              ],
            },
            {
              type: 'tableCell',
              id: 'fill.67',
              children: [
                {
                  textAlign: 'center',
                  type: 'paragraph',
                  id: 'fill.68',
                  children: [
                    {
                      text: '✅',
                    },
                  ],
                },
              ],
            },
            {
              type: 'tableCell',
              id: 'fill.69',
              children: [
                {
                  type: 'paragraph',
                  id: 'fill.70',
                  children: [
                    {
                      text: 'Paid Add-on',
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          type: 'tableRow',
          id: 'fill.71',
          children: [
            {
              type: 'tableCell',
              id: 'fill.72',
              children: [
                {
                  type: 'paragraph',
                  id: 'fill.73',
                  children: [
                    {
                      text: 'Page Layout & Pagination',
                    },
                  ],
                },
              ],
            },
            {
              type: 'tableCell',
              id: 'fill.74',
              children: [
                {
                  textAlign: 'center',
                  type: 'paragraph',
                  id: 'fill.75',
                  children: [
                    {
                      text: '✅',
                    },
                  ],
                },
              ],
            },
            {
              type: 'tableCell',
              id: 'fill.76',
              children: [
                {
                  type: 'paragraph',
                  id: 'fill.77',
                  children: [
                    {
                      text: 'Paid ($149+/mo)',
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          type: 'tableRow',
          id: 'fill.78',
          children: [
            {
              type: 'tableCell',
              id: 'fill.79',
              children: [
                {
                  type: 'paragraph',
                  id: 'fill.80',
                  children: [
                    {
                      text: 'Offline Oplog & E2EE',
                    },
                  ],
                },
              ],
            },
            {
              type: 'tableCell',
              id: 'fill.81',
              children: [
                {
                  textAlign: 'center',
                  type: 'paragraph',
                  id: 'fill.82',
                  children: [
                    {
                      text: '✅',
                    },
                  ],
                },
              ],
            },
            {
              type: 'tableCell',
              id: 'fill.83',
              children: [
                {
                  type: 'paragraph',
                  id: 'fill.84',
                  children: [
                    {
                      text: 'DIY / Cloud TLS',
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          type: 'tableRow',
          id: 'fill.85',
          children: [
            {
              type: 'tableCell',
              id: 'fill.86',
              children: [
                {
                  type: 'paragraph',
                  id: 'fill.87',
                  children: [
                    {
                      text: 'Real-time Collaboration',
                    },
                  ],
                },
              ],
            },
            {
              type: 'tableCell',
              id: 'fill.88',
              children: [
                {
                  textAlign: 'center',
                  type: 'paragraph',
                  id: 'fill.89',
                  children: [
                    {
                      text: '✅',
                    },
                  ],
                },
              ],
            },
            {
              type: 'tableCell',
              id: 'fill.90',
              children: [
                {
                  type: 'paragraph',
                  id: 'fill.91',
                  children: [
                    {
                      text: 'MIT (Hocuspocus) / Cloud',
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
    {
      level: 3,
      type: 'heading',
      id: 'fill.92',
      children: [
        {
          text: 'Images and Media',
        },
      ],
    },
    {
      type: 'paragraph',
      id: 'fill.93',
      children: [
        {
          text: 'Embed rich media like images directly in your content. Supports ',
        },
        {
          type: 'link',
          url: '/docs/media',
          id: 'fill.94',
          children: [
            {
              text: 'Media uploads',
            },
          ],
        },
        {
          text: ' and ',
        },
        {
          type: 'link',
          url: '/docs/dnd',
          id: 'fill.95',
          children: [
            {
              text: 'drag & drop',
            },
          ],
        },
        {
          text: ' for a smooth experience.',
        },
      ],
    },
    {
      textAlign: 'center',
      type: 'image',
      url: 'https://images.unsplash.com/photo-1712688930249-98e1963af7bd?q=80&w=600&auto=format&fit=crop&ixlib=rb-4.0.3&ixid=M3wxMjA3fDB8MHxwaG90by1wYWdlfHx8fGVufDB8fHx8fA%3D%3D',
      width: '75%',
      id: 'fill.96',
      children: [
        {
          text: 'Images with captions provide context.',
        },
      ],
    },
    {
      name: 'sample.pdf',
      type: 'file',
      url: 'https://s26.q4cdn.com/900411403/files/doc_downloads/test.pdf',
      id: 'fill.97',
      children: [
        {
          text: '',
        },
      ],
    },
    {
      type: 'audio',
      url: 'https://samplelib.com/lib/preview/mp3/sample-3s.mp3',
      id: 'fill.98',
      children: [
        {
          text: '',
        },
      ],
    },
    {
      level: 3,
      type: 'heading',
      id: 'fill.99',
      children: [
        {
          text: 'Table of Contents',
        },
      ],
    },
    {
      type: 'toc',
      id: 'fill.100',
      children: [
        {
          text: '',
        },
      ],
    },
    {
      type: 'paragraph',
      id: 'fill.101',
      children: [
        {
          text: '',
        },
      ],
    },
  ],
};

export const richTextEditorComments: SavedComments = {
  threads: [
    {
      id: 'discussion1',
      createdAt: '2026-09-14T18:18:51.315Z',
      excerpt: 'comments',
      userId: 'user',
      target: {
        type: 'range',
      },
      messages: [
        {
          id: 'discussion1-comment',
          userId: 'user',
          createdAt: '2026-09-14T18:18:51.315Z',
          body: [
            {
              children: [
                {
                  text: 'Comments anchor directly to document text ranges and stay synced across edits.',
                },
              ],
              type: 'paragraph',
            },
          ],
        },
        {
          id: 'discussion1-reply',
          userId: 'ai',
          createdAt: '2026-09-14T18:20:51.315Z',
          body: [
            {
              children: [
                {
                  text: 'Connect UserDirectoryProvider to your auth layer to map real user profiles and avatars.',
                },
              ],
              type: 'paragraph',
            },
          ],
        },
      ],
      resolution: null,
    },
    {
      id: 'discussion2',
      createdAt: '2026-09-14T18:23:51.315Z',
      excerpt: 'overlapping',
      userId: 'ai',
      target: {
        id: 'f7c3addd-a09c-4fb8-bbfa-ecdac71de758',
        type: 'change',
      },
      messages: [
        {
          id: 'discussion2-comment',
          userId: 'ai',
          createdAt: '2026-09-14T18:23:51.315Z',
          body: [
            {
              children: [
                {
                  text: 'Tracked suggestions and inline comments can overlap on the same text span.',
                },
              ],
              type: 'paragraph',
            },
          ],
        },
        {
          id: 'discussion2-reply',
          userId: 'user',
          createdAt: '2026-09-14T18:25:51.315Z',
          body: [
            {
              children: [
                {
                  text: 'Accept or reject changes inline without losing discussion history.',
                },
              ],
              type: 'paragraph',
            },
          ],
        },
      ],
      resolution: null,
    },
  ],
  anchors: {
    discussion1: {
      end: {
        elementId: 'fill.5',
        offset: 156,
      },
      quote: {
        exact: 'comments on many text segments',
        prefix: ' removal. Discuss changes using ',
        suffix: '. You can even have overlapping ',
      },
      revision: '16o2rvpmaf9jf',
      start: {
        elementId: 'fill.5',
        offset: 126,
      },
    },
  },
};
