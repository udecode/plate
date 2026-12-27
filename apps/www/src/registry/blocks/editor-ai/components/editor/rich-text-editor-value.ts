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
          text: 'Q4 API Launch Brief',
        },
      ],
    },
    {
      type: 'paragraph',
      id: 'fill.1',
      children: [
        {
          text: 'Rollout plan for the ',
        },
        {
          type: 'link',
          url: '/docs/ai',
          id: 'fill.2',
          children: [
            {
              text: 'v2 webhooks API',
            },
          ],
        },
        {
          text: '. Review tracked edits and comments, or check the ',
        },
        {
          type: 'link',
          url: '/docs',
          id: 'fill.3',
          children: [
            {
              text: 'integration guide',
            },
          ],
        },
        {
          text: ' before cutover.',
        },
      ],
    },
    {
      level: 2,
      type: 'heading',
      id: 'fill.4',
      children: [
        {
          text: 'Rollout & Review',
        },
      ],
    },
    {
      id: 'fill.5',
      type: 'paragraph',
      children: [
        {
          text: 'Ship webhooks to staging first',
        },
        {
          authored: [
            {
              at: 1_789_665_010_655,
              author: 'user',
              change: 'sug_user_2',
              kind: 'insert',
            },
          ],
          text: ' with ',
        },
        {
          type: 'link',
          url: '/docs/suggestion',
          authored: [
            {
              at: 1_789_665_010_656,
              author: 'user',
              change: 'sug_user_2',
              kind: 'insert',
            },
          ],
          children: [
            {
              text: 'batch retries',
              authored: [
                {
                  at: 1_789_665_010_657,
                  author: 'user',
                  change: 'sug_user_2',
                  kind: 'insert',
                },
              ],
            },
          ],
          id: 'e969f08d-6e97-4375-a41f-84db6bdea8b2.0',
        },
        {
          authored: [
            {
              at: 1_789_665_010_658,
              author: 'user',
              change: 'sug_user_2',
              kind: 'insert',
            },
          ],
          text: ' and exponential backoff',
        },
        {
          text: '. Deprecate ',
        },
        {
          text: 'legacy ',
          authored: [
            {
              at: 1_789_665_010_637,
              author: 'ai',
              change: 'sug_ai_1',
              kind: 'delete',
            },
          ],
        },
        {
          text: 'polling endpoints and flag breaking changes in ',
        },
        {
          id: 'fill.6',
          type: 'link',
          url: '/docs/comment',
          children: [
            {
              text: 'release notes',
            },
          ],
        },
        {
          text: ' and migration guides before GA. Keep ',
        },
        {
          authored: [
            {
              at: 1_789_665_010_644,
              author: 'user',
              change: 'sug_user_1',
              kind: 'insert',
            },
          ],
          text: 'HMAC-signed ',
        },
        {
          text: 'payloads enabled by default.',
        },
      ],
    },
    {
      level: 2,
      type: 'heading',
      id: 'fill.7',
      children: [
        {
          text: 'AI Drafting Checklist',
        },
      ],
    },
    {
      type: 'paragraph',
      id: 'fill.8',
      children: [
        {
          text: 'Draft or tighten release copy with inline ',
        },
        {
          type: 'link',
          url: '/docs/ai',
          id: 'fill.9',
          children: [
            {
              text: 'AI commands',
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
          text: ' on an empty line to:',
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
          text: 'Summarize changelog diffs into customer migration notes',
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
          text: 'Rewrite dense specs or refine tone without leaving the doc',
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
          text: '*',
        },
        {
          text: ' for lists, ',
        },
        {
          kbd: true,
          text: '#',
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
      type: 'callout',
      variant: 'note',
      locked: true,
      id: 'locked.callout',
      children: [
        {
          type: 'paragraph',
          id: 'locked.callout.p',
          children: [
            {
              bold: true,
              text: 'This note is locked.',
            },
            {
              text: ' Typing, deleting and dragging are refused here, while the text stays selectable. Unlock it from the block menu.',
            },
          ],
        },
      ],
    },
    {
      level: 3,
      type: 'heading',
      id: 'kits.heading',
      children: [
        {
          text: 'Included Out of the Box',
        },
      ],
    },
    {
      type: 'paragraph',
      id: 'kits.intro',
      children: [
        {
          text: 'Every feature in this editor ships as open-source MIT code you install and own.',
        },
      ],
    },
    {
      type: 'table',
      id: 'kits.table',
      children: [
        {
          type: 'tableRow',
          id: 'kits.row0',
          children: [
            {
              header: true,
              type: 'tableCell',
              id: 'kits.row0.cell0',
              children: [
                {
                  type: 'paragraph',
                  id: 'kits.row0.cell0.p',
                  children: [
                    {
                      bold: true,
                      text: 'Capability',
                    },
                  ],
                },
              ],
            },
            {
              header: true,
              type: 'tableCell',
              id: 'kits.row0.cell1',
              children: [
                {
                  type: 'paragraph',
                  id: 'kits.row0.cell1.p',
                  children: [
                    {
                      bold: true,
                      text: 'Kit',
                    },
                  ],
                },
              ],
            },
            {
              header: true,
              type: 'tableCell',
              id: 'kits.row0.cell2',
              children: [
                {
                  type: 'paragraph',
                  id: 'kits.row0.cell2.p',
                  children: [
                    {
                      bold: true,
                      text: 'How to Try',
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          type: 'tableRow',
          id: 'kits.row1',
          children: [
            {
              type: 'tableCell',
              id: 'kits.row1.cell0',
              children: [
                {
                  type: 'paragraph',
                  id: 'kits.row1.cell0.p',
                  children: [
                    {
                      text: '',
                    },
                    {
                      type: 'link',
                      url: '/docs/ai',
                      id: 'kits.ai.link',
                      children: [
                        {
                          text: 'AI Assistance',
                        },
                      ],
                    },
                    {
                      text: '',
                    },
                  ],
                },
              ],
            },
            {
              type: 'tableCell',
              id: 'kits.row1.cell1',
              children: [
                {
                  type: 'paragraph',
                  id: 'kits.row1.cell1.p',
                  children: [
                    {
                      code: true,
                      text: 'AIKit',
                    },
                    {
                      text: ' + ',
                    },
                    {
                      code: true,
                      text: 'CopilotKit',
                    },
                  ],
                },
              ],
            },
            {
              type: 'tableCell',
              id: 'kits.row1.cell2',
              children: [
                {
                  type: 'paragraph',
                  id: 'kits.row1.cell2.p',
                  children: [
                    {
                      text: 'Press ',
                    },
                    {
                      kbd: true,
                      text: '⌘+J',
                    },
                    {
                      text: ', or ',
                    },
                    {
                      kbd: true,
                      text: 'Space',
                    },
                    {
                      text: ' on an empty line',
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          type: 'tableRow',
          id: 'kits.row2',
          children: [
            {
              type: 'tableCell',
              id: 'kits.row2.cell0',
              children: [
                {
                  type: 'paragraph',
                  id: 'kits.row2.cell0.p',
                  children: [
                    {
                      text: '',
                    },
                    {
                      type: 'link',
                      url: '/docs/comment',
                      id: 'kits.discussion.link',
                      children: [
                        {
                          text: 'Comments & Suggestions',
                        },
                      ],
                    },
                    {
                      text: '',
                    },
                  ],
                },
              ],
            },
            {
              type: 'tableCell',
              id: 'kits.row2.cell1',
              children: [
                {
                  type: 'paragraph',
                  id: 'kits.row2.cell1.p',
                  children: [
                    {
                      code: true,
                      text: 'FloatingDiscussionKit',
                    },
                  ],
                },
              ],
            },
            {
              type: 'tableCell',
              id: 'kits.row2.cell2',
              children: [
                {
                  type: 'paragraph',
                  id: 'kits.row2.cell2.p',
                  children: [
                    {
                      text: 'Accept, reject or reply on the cards in the margin',
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          type: 'tableRow',
          id: 'kits.row3',
          children: [
            {
              type: 'tableCell',
              id: 'kits.row3.cell0',
              children: [
                {
                  type: 'paragraph',
                  id: 'kits.row3.cell0.p',
                  children: [
                    {
                      text: '',
                    },
                    {
                      type: 'link',
                      url: '/docs/lock',
                      id: 'kits.lock.link',
                      children: [
                        {
                          text: 'Block Locking',
                        },
                      ],
                    },
                    {
                      text: '',
                    },
                  ],
                },
              ],
            },
            {
              type: 'tableCell',
              id: 'kits.row3.cell1',
              children: [
                {
                  type: 'paragraph',
                  id: 'kits.row3.cell1.p',
                  children: [
                    {
                      code: true,
                      text: 'LockKit',
                    },
                  ],
                },
              ],
            },
            {
              type: 'tableCell',
              id: 'kits.row3.cell2',
              children: [
                {
                  type: 'paragraph',
                  id: 'kits.row3.cell2.p',
                  children: [
                    {
                      text: 'Try typing in the locked note above',
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          type: 'tableRow',
          id: 'kits.row4',
          children: [
            {
              type: 'tableCell',
              id: 'kits.row4.cell0',
              children: [
                {
                  type: 'paragraph',
                  id: 'kits.row4.cell0.p',
                  children: [
                    {
                      text: '',
                    },
                    {
                      type: 'link',
                      url: '/docs/markdown',
                      id: 'kits.formats.link',
                      children: [
                        {
                          text: 'DOCX & Markdown',
                        },
                      ],
                    },
                    {
                      text: '',
                    },
                  ],
                },
              ],
            },
            {
              type: 'tableCell',
              id: 'kits.row4.cell1',
              children: [
                {
                  type: 'paragraph',
                  id: 'kits.row4.cell1.p',
                  children: [
                    {
                      code: true,
                      text: 'MarkdownKit',
                    },
                    {
                      text: ' + Word paste',
                    },
                  ],
                },
              ],
            },
            {
              type: 'tableCell',
              id: 'kits.row4.cell2',
              children: [
                {
                  type: 'paragraph',
                  id: 'kits.row4.cell2.p',
                  children: [
                    {
                      text: 'Paste from Word, or paste Markdown',
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          type: 'tableRow',
          id: 'kits.row5',
          children: [
            {
              type: 'tableCell',
              id: 'kits.row5.cell0',
              children: [
                {
                  type: 'paragraph',
                  id: 'kits.row5.cell0.p',
                  children: [
                    {
                      text: '',
                    },
                    {
                      type: 'link',
                      url: '/docs/sync',
                      id: 'kits.sync.link',
                      children: [
                        {
                          text: 'Real-time Sync',
                        },
                      ],
                    },
                    {
                      text: '',
                    },
                  ],
                },
              ],
            },
            {
              type: 'tableCell',
              id: 'kits.row5.cell1',
              children: [
                {
                  type: 'paragraph',
                  id: 'kits.row5.cell1.p',
                  children: [
                    {
                      code: true,
                      text: 'platejs/sync',
                    },
                  ],
                },
              ],
            },
            {
              type: 'tableCell',
              id: 'kits.row5.cell2',
              children: [
                {
                  type: 'paragraph',
                  id: 'kits.row5.cell2.p',
                  children: [
                    {
                      text: 'Connect a sync server to edit together',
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
      excerpt: 'release notes',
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
                  text: 'Link the v1-to-v2 payload diff here so integrators can verify breaking fields before cutover.',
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
                  text: 'Added the field mapping summary and flagged the renamed signature header for the migration guide.',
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
      excerpt: 'HMAC-signed',
      userId: 'ai',
      target: {
        id: 'sug_user_1',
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
                  text: 'Enforce HMAC-SHA256 webhook signatures across staging and production endpoints by default.',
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
                  text: 'Agreed. Keep signature verification required and document the 5-minute replay window.',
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
        offset: 173,
      },
      quote: {
        exact: 'release notes and migration guides',
        prefix: 'ts and flag breaking changes in ',
        suffix: ' before GA. Keep HMAC-signed pay',
      },
      revision: 'doc:94556fa292938450',
      start: {
        elementId: 'fill.5',
        offset: 139,
      },
    },
  },
};
