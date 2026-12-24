import type { EditorDocumentValue } from 'platejs';

export const htmlExportValue: EditorDocumentValue = {
  children: [
    {
      type: 'heading',
      level: 1,
      children: [
        {
          text: 'Heading 1',
        },
      ],
    },
    {
      type: 'paragraph',
      children: [
        {
          text: 'This is a top-level heading, typically used for main titles and major section headers.',
        },
      ],
    },
    {
      type: 'heading',
      level: 2,
      children: [
        {
          text: 'Heading 2',
        },
      ],
    },
    {
      type: 'paragraph',
      children: [
        {
          text: 'Secondary headings help organize content into clear sections and subsections.',
        },
      ],
    },
    {
      type: 'heading',
      level: 3,
      children: [
        {
          text: 'Heading 3',
        },
      ],
    },
    {
      type: 'paragraph',
      children: [
        {
          text: 'Third-level headings provide further content structure and hierarchy.',
        },
      ],
    },
    {
      type: 'blockquote',
      children: [
        {
          type: 'paragraph',
          children: [
            {
              text: 'Blockquotes can group multiple paragraphs, quoted lists, and replies in one container.',
            },
          ],
        },
        {
          type: 'paragraph',
          children: [
            {
              text: 'Use nested blockquotes when you need to keep the quote hierarchy explicit.',
            },
          ],
        },
        {
          type: 'blockquote',
          children: [
            {
              type: 'paragraph',
              children: [
                {
                  text: 'Nested blockquotes keep reply chains readable.',
                },
              ],
            },
          ],
        },
      ],
    },
    {
      type: 'paragraph',
      children: [
        {
          text: 'Use headings to create a clear document structure that helps readers navigate your content effectively. Combine them with blockquotes to emphasize important information.',
        },
      ],
    },
    {
      type: 'horizontalRule',
      children: [
        {
          text: '',
        },
      ],
    },
    {
      type: 'paragraph',
      children: [
        {
          text: 'Horizontal rules help visually separate different sections of your content, creating clear breaks between topics or ideas.',
        },
      ],
    },
    {
      type: 'heading',
      level: 2,
      children: [
        {
          text: 'Text Formatting',
        },
      ],
    },
    {
      type: 'paragraph',
      children: [
        {
          text: 'Add style and emphasis to your text using various formatting options.',
        },
      ],
    },
    {
      type: 'paragraph',
      children: [
        {
          text: 'Make text ',
        },
        {
          text: 'bold',
          bold: true,
        },
        {
          text: ', ',
        },
        {
          text: 'italic',
          italic: true,
        },
        {
          text: ', ',
        },
        {
          text: 'underlined',
          underline: true,
        },
        {
          text: ', or apply a ',
        },
        {
          text: 'combination',
          bold: true,
          italic: true,
          underline: true,
        },
        {
          text: ' of these styles for emphasis.',
        },
      ],
    },
    {
      type: 'paragraph',
      children: [
        {
          text: 'Add ',
        },
        {
          text: 'strikethrough',
          strikethrough: true,
        },
        {
          text: ' to indicate deleted content, use ',
        },
        {
          text: 'inline code',
          code: true,
        },
        {
          text: ' for technical terms, or ',
        },
        {
          text: 'highlight',
          highlight: true,
        },
        {
          text: ' important information.',
        },
      ],
    },
    {
      type: 'paragraph',
      children: [
        {
          text: 'Format mathematical expressions with ',
        },
        {
          text: 'subscript',
          script: 'sub',
        },
        {
          text: ' and ',
        },
        {
          text: 'superscript',
          script: 'sup',
        },
        {
          text: ' text.',
        },
      ],
    },
    {
      type: 'paragraph',
      children: [
        {
          text: 'Show keyboard shortcuts like ',
        },
        {
          text: '⌘ + B',
          kbd: true,
        },
        {
          text: ' for bold or ',
        },
        {
          text: '⌘ + I',
          kbd: true,
        },
        {
          text: ' for italic formatting.',
        },
      ],
    },
    {
      type: 'toc',
      children: [
        {
          text: '',
        },
      ],
    },
    {
      type: 'paragraph',
      children: [
        {
          text: 'Click on any heading in the table of contents to smoothly scroll to that section.',
        },
      ],
    },
    {
      type: 'heading',
      level: 2,
      children: [
        {
          text: 'Link',
        },
      ],
    },
    {
      type: 'paragraph',
      children: [
        {
          text: 'Add ',
        },
        {
          type: 'link',
          target: '_blank',
          url: 'https://en.wikipedia.org/wiki/Hypertext',
          children: [
            {
              text: 'hyperlinks',
            },
          ],
        },
        {
          text: ' or internal references like ',
        },
        {
          type: 'link',
          url: '/docs',
          children: [
            {
              text: 'the Plate docs',
            },
          ],
        },
        {
          text: ' within your text. Click any link to preview, copy, edit, or unlink it, or hold ',
        },
        {
          text: 'Cmd/Ctrl',
          bold: true,
        },
        {
          text: ' and click to open it in a new tab.',
        },
      ],
    },
    {
      type: 'paragraph',
      children: [
        {
          text: 'Select text and press ',
        },
        {
          text: 'Cmd/Ctrl+K',
          bold: true,
        },
        {
          text: ', use the toolbar button, paste a URL over selected text, type ',
        },
        {
          text: 'www.platejs.org',
          code: true,
        },
        {
          text: ' followed by a space, or type ',
        },
        {
          text: '[Plate](https://platejs.org)',
          code: true,
        },
        {
          text: ' to create a link.',
        },
      ],
    },
    {
      type: 'heading',
      level: 2,
      children: [
        {
          text: 'Table',
        },
      ],
    },
    {
      type: 'paragraph',
      children: [
        {
          text: 'Hover a border to insert rows or columns, double-click a column edge to auto-fit, sort from the column menu, and pick borders, stripes, or density from table options before copying it as CSV or Markdown.',
        },
      ],
    },
    {
      type: 'table',
      children: [
        {
          type: 'tableRow',
          children: [
            {
              header: true,
              type: 'tableCell',
              children: [
                {
                  type: 'paragraph',
                  children: [
                    {
                      text: 'Service',
                      bold: true,
                    },
                  ],
                },
              ],
            },
            {
              header: true,
              type: 'tableCell',
              children: [
                {
                  type: 'paragraph',
                  children: [
                    {
                      text: 'Owner',
                      bold: true,
                    },
                  ],
                },
              ],
            },
            {
              header: true,
              type: 'tableCell',
              children: [
                {
                  type: 'paragraph',
                  children: [
                    {
                      text: 'p95 Latency',
                      bold: true,
                    },
                  ],
                },
              ],
            },
            {
              header: true,
              type: 'tableCell',
              children: [
                {
                  type: 'paragraph',
                  children: [
                    {
                      text: 'Uptime',
                      bold: true,
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          type: 'tableRow',
          children: [
            {
              type: 'tableCell',
              children: [
                {
                  type: 'paragraph',
                  children: [
                    {
                      text: 'Realtime Sync',
                      bold: true,
                    },
                  ],
                },
              ],
            },
            {
              type: 'tableCell',
              children: [
                {
                  type: 'paragraph',
                  children: [
                    {
                      text: 'Maya Chen',
                    },
                  ],
                },
              ],
            },
            {
              type: 'tableCell',
              children: [
                {
                  type: 'paragraph',
                  children: [
                    {
                      text: '18 ms',
                    },
                  ],
                },
              ],
            },
            {
              type: 'tableCell',
              children: [
                {
                  type: 'paragraph',
                  children: [
                    {
                      text: '99.98%',
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          type: 'tableRow',
          children: [
            {
              type: 'tableCell',
              children: [
                {
                  type: 'paragraph',
                  children: [
                    {
                      text: 'Document API',
                      bold: true,
                    },
                  ],
                },
              ],
            },
            {
              type: 'tableCell',
              children: [
                {
                  type: 'paragraph',
                  children: [
                    {
                      text: 'Liam Patel',
                    },
                  ],
                },
              ],
            },
            {
              type: 'tableCell',
              children: [
                {
                  type: 'paragraph',
                  children: [
                    {
                      text: '42 ms',
                    },
                  ],
                },
              ],
            },
            {
              type: 'tableCell',
              children: [
                {
                  type: 'paragraph',
                  children: [
                    {
                      text: '99.95%',
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          type: 'tableRow',
          children: [
            {
              type: 'tableCell',
              children: [
                {
                  type: 'paragraph',
                  children: [
                    {
                      text: 'Search Index',
                      bold: true,
                    },
                  ],
                },
              ],
            },
            {
              type: 'tableCell',
              children: [
                {
                  type: 'paragraph',
                  children: [
                    {
                      text: 'Sofia Lind',
                    },
                  ],
                },
              ],
            },
            {
              type: 'tableCell',
              children: [
                {
                  type: 'paragraph',
                  children: [
                    {
                      text: '95 ms',
                    },
                  ],
                },
              ],
            },
            {
              type: 'tableCell',
              children: [
                {
                  type: 'paragraph',
                  children: [
                    {
                      text: '99.91%',
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          type: 'tableRow',
          children: [
            {
              type: 'tableCell',
              children: [
                {
                  type: 'paragraph',
                  children: [
                    {
                      text: 'Export Worker',
                      bold: true,
                    },
                  ],
                },
              ],
            },
            {
              type: 'tableCell',
              children: [
                {
                  type: 'paragraph',
                  children: [
                    {
                      text: 'Noah Kim',
                    },
                  ],
                },
              ],
            },
            {
              type: 'tableCell',
              children: [
                {
                  type: 'paragraph',
                  children: [
                    {
                      text: '210 ms',
                    },
                  ],
                },
              ],
            },
            {
              type: 'tableCell',
              children: [
                {
                  type: 'paragraph',
                  children: [
                    {
                      text: '99.84%',
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          type: 'tableRow',
          children: [
            {
              type: 'tableCell',
              children: [
                {
                  type: 'paragraph',
                  children: [
                    {
                      text: 'Auth Gateway',
                      bold: true,
                    },
                  ],
                },
              ],
            },
            {
              type: 'tableCell',
              children: [
                {
                  type: 'paragraph',
                  children: [
                    {
                      text: 'Elena Rossi',
                    },
                  ],
                },
              ],
            },
            {
              type: 'tableCell',
              children: [
                {
                  type: 'paragraph',
                  children: [
                    {
                      text: '12 ms',
                    },
                  ],
                },
              ],
            },
            {
              type: 'tableCell',
              children: [
                {
                  type: 'paragraph',
                  children: [
                    {
                      text: '99.99%',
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
      type: 'heading',
      level: 2,
      children: [
        {
          text: 'Equation',
        },
      ],
    },
    {
      type: 'paragraph',
      indent: 1,
      listId: 'equation',
      listType: 'numbered',
      children: [
        {
          text: 'Equations allow you to express complex mathematical concepts in both inline and block formats.',
        },
      ],
    },
    {
      type: 'paragraph',
      indent: 1,
      listId: 'equation',
      listType: 'numbered',
      children: [
        {
          text: 'Key features:',
        },
      ],
    },
    {
      type: 'paragraph',
      indent: 2,
      listType: 'bulleted',
      children: [
        {
          text: 'LaTeX syntax support',
        },
      ],
    },
    {
      type: 'paragraph',
      indent: 2,
      listType: 'bulleted',
      children: [
        {
          text: 'Inline and block equation formats',
        },
      ],
    },
    {
      type: 'paragraph',
      indent: 1,
      listId: 'equation',
      listType: 'numbered',
      children: [
        {
          text: 'Inline equation example: ',
        },
        {
          type: 'inlineEquation',
          latex: 'E=mc^2',
          children: [
            {
              text: '',
            },
          ],
        },
        {
          text: " (Einstein's famous equation)",
        },
      ],
    },
    {
      type: 'paragraph',
      indent: 1,
      listId: 'equation',
      listType: 'numbered',
      children: [
        {
          text: 'Block equation examples:',
        },
      ],
    },
    {
      type: 'equation',
      latex: '\\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}',
      children: [
        {
          text: '',
        },
      ],
    },
    {
      type: 'paragraph',
      children: [
        {
          text: 'The quadratic formula for solving ',
        },
        {
          type: 'inlineEquation',
          latex: 'ax^2 + bx + c = 0',
          children: [
            {
              text: '',
            },
          ],
        },
        {
          text: '.',
        },
      ],
    },
    {
      type: 'equation',
      latex: '\\int_{a}^{b} f(x) \\, dx = F(b) - F(a)',
      children: [
        {
          text: '',
        },
      ],
    },
    {
      type: 'paragraph',
      children: [
        {
          text: 'The fundamental theorem of calculus.',
        },
      ],
    },
    {
      type: 'paragraph',
      indent: 1,
      listId: 'equation',
      listStart: 5,
      listType: 'numbered',
      children: [
        {
          text: 'Try these actions:',
        },
      ],
    },
    {
      type: 'paragraph',
      indent: 2,
      listType: 'bulleted',
      children: [
        {
          text: 'Click on any equation to edit it. Press Escape to close the menu without editing it.',
        },
      ],
    },
    {
      type: 'paragraph',
      indent: 2,
      listType: 'bulleted',
      children: [
        {
          text: 'You can navigate through the equation by using the arrow keys',
        },
      ],
    },
    {
      type: 'paragraph',
      indent: 2,
      listType: 'bulleted',
      children: [
        {
          text: 'Use the slash command (/equation) to insert a new equation',
        },
      ],
    },
    {
      type: 'paragraph',
      indent: 2,
      listType: 'bulleted',
      children: [
        {
          text: 'Use the slash command (/inline equation) for inline equations',
        },
      ],
    },
    {
      type: 'paragraph',
      children: [
        {
          text: 'Advanced usage: Combine equations with other elements like tables or code blocks for comprehensive scientific documentation. For example:',
        },
      ],
    },
    {
      type: 'paragraph',
      children: [
        {
          text: 'The Schrödinger equation, ',
        },
        {
          type: 'inlineEquation',
          latex: 'i\\hbar\\frac{\\partial}{\\partial t}\\Psi = \\hat{H}\\Psi',
          children: [
            {
              text: '',
            },
          ],
        },
        {
          text: ', is fundamental in quantum mechanics.',
        },
      ],
    },
    {
      type: 'paragraph',
      children: [
        {
          text: 'Experiment with different equation types and formatting to create rich, mathematical content in your documents.',
        },
      ],
    },
    {
      type: 'heading',
      level: 2,
      children: [
        {
          text: 'Marlow R2 launch brief',
        },
      ],
    },
    {
      type: 'horizontalRule',
      children: [
        {
          text: '',
        },
      ],
    },
    {
      type: 'columnGroup',
      children: [
        {
          type: 'column',
          children: [
            {
              type: 'heading',
              level: 3,
              children: [
                {
                  text: 'Why now',
                },
              ],
            },
            {
              type: 'paragraph',
              children: [
                {
                  text: 'Reporters lose hours typing up tape.',
                },
              ],
            },
            {
              type: 'paragraph',
              indent: 1,
              listType: 'bulleted',
              children: [
                {
                  text: 'Phone mics clip in wind',
                },
              ],
            },
            {
              type: 'paragraph',
              indent: 1,
              listType: 'bulleted',
              children: [
                {
                  text: 'Transcripts land a day late',
                },
              ],
            },
          ],
        },
        {
          type: 'column',
          children: [
            {
              type: 'heading',
              level: 3,
              children: [
                {
                  text: 'Before launch',
                },
              ],
            },
            {
              type: 'paragraph',
              children: [
                {
                  text: 'Mara signs these off on Friday.',
                },
              ],
            },
            {
              type: 'paragraph',
              checked: true,
              indent: 1,
              listType: 'task',
              children: [
                {
                  text: 'Battery drain test',
                },
              ],
            },
            {
              type: 'paragraph',
              checked: false,
              indent: 1,
              listType: 'task',
              children: [
                {
                  text: 'Print the start cards',
                },
              ],
            },
          ],
        },
      ],
    },
    {
      type: 'columnGroup',
      children: [
        {
          type: 'column',
          width: 7,
          children: [
            {
              type: 'heading',
              level: 3,
              children: [
                {
                  text: 'What ships',
                },
              ],
            },
            {
              type: 'paragraph',
              children: [
                {
                  text: 'The R2 is a pocket recorder that transcribes while people talk. ',
                },
                {
                  text: 'Ten of twelve',
                  bold: true,
                },
                {
                  text: ' test newsrooms asked to keep theirs.',
                },
              ],
            },
            {
              type: 'callout',
              variant: 'warning',
              children: [
                {
                  type: 'paragraph',
                  children: [
                    {
                      text: 'Cartons must leave the printer by ',
                    },
                    {
                      text: '19 Feb',
                      bold: true,
                    },
                    {
                      text: ', or launch slips a week.',
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          type: 'column',
          width: 3,
          children: [
            {
              type: 'heading',
              level: 3,
              children: [
                {
                  text: 'Facts',
                },
              ],
            },
            {
              type: 'paragraph',
              children: [
                {
                  text: 'Cost',
                  bold: true,
                },
                {
                  text: ' $249',
                },
              ],
            },
            {
              type: 'paragraph',
              children: [
                {
                  text: 'Out',
                  bold: true,
                },
                {
                  text: ' 9 Mar',
                },
              ],
            },
            {
              type: 'paragraph',
              children: [
                {
                  text: 'Lead',
                  bold: true,
                },
                {
                  text: ' Mara',
                },
              ],
            },
            {
              type: 'paragraph',
              children: [
                {
                  text: 'Run',
                  bold: true,
                },
                {
                  text: ' 4k',
                },
              ],
            },
          ],
        },
      ],
    },
    {
      type: 'columnGroup',
      children: [
        {
          type: 'column',
          children: [
            {
              type: 'heading',
              level: 3,
              children: [
                {
                  text: 'Pilot',
                },
              ],
            },
            {
              type: 'paragraph',
              children: [
                {
                  text: '1 Feb',
                  bold: true,
                },
              ],
            },
            {
              type: 'paragraph',
              children: [
                {
                  text: 'Twelve newsrooms record live interviews.',
                },
              ],
            },
          ],
        },
        {
          type: 'column',
          children: [
            {
              type: 'heading',
              level: 3,
              children: [
                {
                  text: 'Presale',
                },
              ],
            },
            {
              type: 'paragraph',
              children: [
                {
                  text: '16 Feb',
                  bold: true,
                },
              ],
            },
            {
              type: 'paragraph',
              children: [
                {
                  text: 'The site opens with an early price of $199.',
                },
              ],
            },
          ],
        },
        {
          type: 'column',
          children: [
            {
              type: 'heading',
              level: 3,
              children: [
                {
                  text: 'Launch',
                },
              ],
            },
            {
              type: 'paragraph',
              children: [
                {
                  text: '9 Mar',
                  bold: true,
                },
              ],
            },
            {
              type: 'paragraph',
              children: [
                {
                  text: 'Orders ship to 14 countries on day one.',
                },
              ],
            },
          ],
        },
      ],
    },
    {
      type: 'heading',
      level: 2,
      children: [
        {
          text: 'Mention',
        },
      ],
    },
    {
      type: 'paragraph',
      children: [
        {
          text: 'Mention and reference other users or entities within your text using @-mentions.',
        },
      ],
    },
    {
      type: 'paragraph',
      children: [
        {
          text: 'Try mentioning ',
        },
        {
          type: 'mention',
          label: 'BB-8',
          ref: 'mention_id_1',
          children: [
            {
              text: '',
            },
          ],
        },
        {
          text: ' or ',
        },
        {
          type: 'mention',
          label: 'Boba Fett',
          ref: 'mention_id_2',
          children: [
            {
              text: '',
            },
          ],
        },
        {
          text: '.',
        },
      ],
    },
    {
      type: 'heading',
      level: 2,
      children: [
        {
          text: 'Date',
        },
      ],
    },
    {
      type: 'paragraph',
      children: [
        {
          text: 'Insert and display dates within your text using inline date elements. These dates can be easily selected and modified using a calendar interface.',
        },
      ],
    },
    {
      type: 'paragraph',
      children: [
        {
          text: 'Try selecting ',
        },
        {
          type: 'date',
          value: '2024-01-01',
          children: [
            {
              text: '',
            },
          ],
        },
        {
          text: ' or ',
        },
        {
          type: 'date',
          value: '2025-05-08',
          children: [
            {
              text: '',
            },
          ],
        },
        {
          text: '.',
        },
      ],
    },
    {
      type: 'heading',
      level: 2,
      children: [
        {
          text: 'Typography & Colors',
        },
      ],
    },
    {
      type: 'paragraph',
      children: [
        {
          text: 'Change ',
        },
        {
          fontFamily: 'Georgia, Cambria, "Times New Roman", serif',
          text: 'font family',
        },
        {
          text: ', ',
        },
        {
          fontSize: '20px',
          text: 'font size',
        },
        {
          text: ', and ',
        },
        {
          text: 'm',
          color: 'white',
          backgroundColor: '#df4538',
        },
        {
          text: 'u',
          color: 'white',
          backgroundColor: '#e2533a',
        },
        {
          text: 'l',
          color: 'white',
          backgroundColor: '#e6603d',
        },
        {
          text: 't',
          color: 'white',
          backgroundColor: '#e96f40',
        },
        {
          text: 'i',
          color: 'white',
          backgroundColor: '#ec7d43',
        },
        {
          text: 'p',
          color: 'white',
          backgroundColor: '#ef8a45',
        },
        {
          text: 'l',
          color: 'white',
          backgroundColor: '#f29948',
        },
        {
          text: 'e',
          color: 'white',
          backgroundColor: '#f5a74b',
        },
        {
          text: ' ',
        },
        {
          text: 'font',
          color: 'rgb(252, 109, 38)',
        },
        {
          text: ' and ',
        },
        {
          text: 'background',
          color: 'white',
          backgroundColor: 'rgb(252, 109, 38)',
        },
        {
          text: ' colors directly from the toolbar.',
        },
      ],
    },
    {
      children: [
        {
          text: 'Reviewers can ',
        },
        {
          text: 'tighten the wording',
        },
        {
          text: ' or ',
        },
        {
          text: 'keep this redundant phrase',
        },
        {
          text: '. Add comments from the toolbar or press Mod+Shift+M.',
        },
      ],
      type: 'paragraph',
    },
    {
      type: 'heading',
      level: 2,
      children: [
        {
          text: 'The Autumn Print Edition',
        },
      ],
    },
    {
      type: 'paragraph',
      textAlign: 'right',
      children: [
        {
          text: 'Zurich, October 14, 2026',
          italic: true,
        },
      ],
    },
    {
      type: 'paragraph',
      children: [
        {
          text: 'Before the autumn issue leaves the bindery, we wanted to share why these pages feel calmer than our spring edition. Most of the work happened in the margins rather than the headlines.',
        },
      ],
    },
    {
      type: 'paragraph',
      textAlign: 'justify',
      children: [
        {
          text: 'For six months our editors tested narrower columns, taller leading, and quieter rules across three uncoated paper stocks. Long essays hold attention best when each line settles into a steady horizontal measure, guiding the eye smoothly from one margin to the next across dense passages. We kept headings brisk, pared back decorative dividers, and gave every spread generous breathing room so arguments can unfold without visual noise.',
        },
      ],
    },
    {
      type: 'paragraph',
      textAlign: 'center',
      children: [
        {
          text: '"A well-set page is felt before the first sentence is read."',
          italic: true,
        },
      ],
    },
    {
      type: 'paragraph',
      textAlign: 'justify',
      children: [
        {
          text: "The full catalog ships next Monday to subscribers in both print and digital editions, along with type specimens from the studio archive. If you spot a heading that needs more air or a margin that sits too close to the spine, write back to the desk. Every revision in our print room begins with a careful reader's note.",
        },
      ],
    },
    {
      type: 'paragraph',
      textAlign: 'right',
      children: [
        {
          text: 'Clara Lindqvist',
          bold: true,
        },
        {
          text: ' · Managing Editor',
        },
      ],
    },
    {
      type: 'heading',
      level: 2,
      children: [
        {
          text: 'The Reading Room at Low Tide',
        },
      ],
    },
    {
      type: 'paragraph',
      lineHeight: 1.2,
      spaceAfter: 16,
      children: [
        {
          text: 'Second draft for the spring issue. A former customs house is now a public library, and the tide decides where its readers sit.',
        },
      ],
    },
    {
      type: 'heading',
      level: 3,
      keepWithNext: true,
      spaceBefore: 20,
      children: [
        {
          text: '1. Arriving by water',
        },
      ],
    },
    {
      type: 'paragraph',
      lineHeight: 2,
      children: [
        {
          text: 'The ferry still lands where the customs officers once counted barrels, so most visitors meet the library from below. At low water the stone steps run eleven treads down to the mud, and the building looks a full storey taller than it does at noon. The architects kept every tread, including the four that spend half the day under water. A board beside the lowest one gives the time of the next high tide in chalk.',
        },
      ],
    },
    {
      type: 'paragraph',
      lineHeight: 1.2,
      spaceAfter: 12,
      spaceBefore: 12,
      children: [
        {
          text: 'Field notebook, 6 March, 7:40 a.m. Tide out. Nine people in the room and nobody at the desks. They have pulled their chairs to the north window to watch the channel fill, and the librarian no longer objects.',
          italic: true,
        },
      ],
    },
    {
      type: 'paragraph',
      lineHeight: 2,
      children: [
        {
          text: 'The north window is the only large opening in the room, and it was nearly left out. The first scheme lit the shelves from above and treated the estuary as a view to be rationed. A winter of site visits changed that: the water throws a slow, moving light across the ceiling, and readers follow it from table to table as the afternoon goes on.',
        },
      ],
    },
    {
      type: 'heading',
      level: 3,
      keepWithNext: true,
      spaceBefore: 20,
      children: [
        {
          text: 'Works cited',
        },
      ],
    },
    {
      type: 'paragraph',
      lineHeight: 1.2,
      spaceAfter: 10,
      children: [
        {
          text: 'Alexander, Christopher, Sara Ishikawa, and Murray Silverstein. A Pattern Language: Towns, Buildings, Construction. New York: Oxford University Press, 1977.',
        },
      ],
    },
    {
      type: 'paragraph',
      lineHeight: 1.2,
      spaceAfter: 10,
      children: [
        {
          text: "Tanizaki, Jun'ichirō. In Praise of Shadows. Translated by Thomas J. Harper and Edward G. Seidensticker. New Haven: Leete's Island Books, 1977.",
        },
      ],
    },
    {
      type: 'heading',
      level: 2,
      children: [
        {
          text: 'Master Services Agreement',
        },
      ],
    },
    {
      type: 'paragraph',
      children: [
        {
          text: 'Effective March 2, 2027, between Alder Row Studio LLC and Fennimore Coffee Company',
        },
      ],
    },
    {
      type: 'paragraph',
      firstLineIndent: 32,
      children: [
        {
          text: 'This agreement sets out how Alder Row Studio LLC (the "Studio") will design packaging, signage, and web pages for Fennimore Coffee Company (the "Client"). It replaces every earlier proposal and estimate for the same work.',
        },
      ],
    },
    {
      type: 'heading',
      level: 3,
      children: [
        {
          text: '1. Fees and payment',
        },
      ],
    },
    {
      type: 'paragraph',
      children: [
        {
          text: 'The Client will pay the Studio for completed work in US dollars, on the terms below.',
        },
      ],
    },
    {
      type: 'paragraph',
      indent: 1,
      children: [
        {
          text: '1.1 The Studio will send an invoice on the first Business Day of each month, and the Client will pay it within 30 days. If a payment is late or in dispute:',
        },
      ],
    },
    {
      type: 'paragraph',
      indent: 2,
      children: [
        {
          text: '(a) an overdue balance accrues interest at 1% per month until it is paid; and',
        },
      ],
    },
    {
      type: 'paragraph',
      indent: 2,
      children: [
        {
          text: '(b) the Client will pay the undisputed part on time and explain the rest in writing.',
        },
      ],
    },
    {
      type: 'paragraph',
      indent: 1,
      children: [
        {
          text: "1.2 Travel and printing costs need the Client's written approval in advance.",
        },
      ],
    },
    {
      type: 'heading',
      level: 3,
      children: [
        {
          text: '2. Defined terms',
        },
      ],
    },
    {
      type: 'paragraph',
      firstLineIndent: -48,
      indentStart: 48,
      children: [
        {
          text: '"Business Day"',
          bold: true,
        },
        {
          text: ' means any day other than a Saturday, a Sunday, or a public holiday in the State of Oregon, ending at 5:00 p.m. Pacific time.',
        },
      ],
    },
    {
      type: 'paragraph',
      firstLineIndent: -48,
      indentStart: 48,
      children: [
        {
          text: '"Deliverables"',
          bold: true,
        },
        {
          text: ' means the final artwork, source files, and written guidelines listed in a signed statement of work, including any revision the Client accepts in writing.',
        },
      ],
    },
    {
      type: 'heading',
      level: 3,
      children: [
        {
          text: '3. Notice before signing',
        },
      ],
    },
    {
      type: 'paragraph',
      indentEnd: 96,
      indentStart: 48,
      children: [
        {
          text: '"By signing below, each party confirms that it has read this agreement, that the person signing has authority to bind it, and that an email to the other party\'s project lead counts as written notice on the next Business Day."',
        },
      ],
    },
    {
      type: 'heading',
      level: 2,
      children: [
        {
          text: 'List',
        },
      ],
    },
    {
      type: 'paragraph',
      children: [
        {
          text: 'Create indented lists with multiple levels of indentation and customize the list style type for each level.',
        },
      ],
    },
    {
      type: 'paragraph',
      checked: true,
      indent: 1,
      listType: 'task',
      children: [
        {
          text: 'Todo 1',
        },
      ],
    },
    {
      type: 'paragraph',
      indent: 1,
      listType: 'bulleted',
      children: [
        {
          text: 'Disc 1',
        },
      ],
    },
    {
      type: 'paragraph',
      indent: 2,
      listType: 'bulleted',
      children: [
        {
          text: 'Disc 2',
        },
      ],
    },
    {
      type: 'paragraph',
      checked: false,
      indent: 3,
      listType: 'task',
      children: [
        {
          text: 'Todo 2',
        },
      ],
    },
    {
      type: 'paragraph',
      indent: 1,
      listId: 'roman',
      listStyle: 'upper-roman',
      listType: 'numbered',
      children: [
        {
          text: 'Roman 1',
        },
      ],
    },
    {
      type: 'paragraph',
      indent: 2,
      listId: 'roman',
      listType: 'numbered',
      children: [
        {
          text: 'Decimal 11',
        },
      ],
    },
    {
      type: 'paragraph',
      indent: 3,
      listId: 'roman',
      listType: 'numbered',
      children: [
        {
          text: 'Decimal 111',
        },
      ],
    },
    {
      type: 'paragraph',
      indent: 3,
      listId: 'roman',
      listType: 'numbered',
      children: [
        {
          text: 'Decimal 112',
        },
      ],
    },
    {
      type: 'paragraph',
      indent: 2,
      listId: 'roman',
      listType: 'numbered',
      children: [
        {
          text: 'Decimal 12',
        },
      ],
    },
    {
      type: 'paragraph',
      indent: 2,
      listId: 'roman',
      listType: 'numbered',
      children: [
        {
          text: 'Decimal 13',
        },
      ],
    },
    {
      type: 'paragraph',
      indent: 1,
      listId: 'roman',
      listStyle: 'upper-roman',
      listType: 'numbered',
      children: [
        {
          text: 'Roman 2',
        },
      ],
    },
    {
      type: 'paragraph',
      indent: 2,
      listId: 'roman',
      listType: 'numbered',
      children: [
        {
          text: 'Decimal 11',
        },
      ],
    },
    {
      type: 'paragraph',
      indent: 2,
      listId: 'roman',
      listType: 'numbered',
      children: [
        {
          text: 'Decimal 12',
        },
      ],
    },
    {
      type: 'paragraph',
      indent: 1,
      listId: 'roman',
      listStyle: 'upper-roman',
      listType: 'numbered',
      children: [
        {
          text: 'Roman 3',
        },
      ],
    },
    {
      type: 'paragraph',
      indent: 1,
      listId: 'roman',
      listStyle: 'upper-roman',
      listType: 'numbered',
      children: [
        {
          text: 'Roman 4',
        },
      ],
    },
    {
      type: 'heading',
      level: 2,
      children: [
        {
          text: 'Image',
        },
      ],
    },
    {
      type: 'paragraph',
      children: [
        {
          text: 'Add images by either uploading them or providing the image URL:',
        },
      ],
    },
    {
      type: 'image',
      textAlign: 'center',
      url: 'https://images.unsplash.com/photo-1712688930249-98e1963af7bd?q=80&w=2070&auto=format&fit=crop&ixlib=rb-4.0.3&ixid=M3wxMjA3fDB8MHxwaG90by1wYWdlfHx8fGVufDB8fHx8fA%3D%3D',
      width: '55%',
      children: [
        {
          text: 'Image caption',
        },
      ],
    },
    {
      type: 'paragraph',
      children: [
        {
          text: 'Customize image captions and resize images.',
        },
      ],
    },
    {
      type: 'heading',
      level: 2,
      children: [
        {
          text: 'Upload',
        },
      ],
    },
    {
      type: 'paragraph',
      children: [
        {
          text: 'Our editor supports various media types for upload, including images, videos, audio, and files.',
        },
      ],
    },
    {
      type: 'file',
      name: 'sample.pdf',
      url: 'https://s26.q4cdn.com/900411403/files/doc_downloads/test.pdf',
      width: '80%',
      children: [
        {
          text: '',
        },
      ],
    },
    {
      type: 'paragraph',
      indent: 1,
      listType: 'bulleted',
      children: [
        {
          text: 'Real-time upload status and progress tracking',
        },
      ],
    },
    {
      type: 'audio',
      textAlign: 'center',
      url: 'https://samplelib.com/lib/preview/mp3/sample-3s.mp3',
      width: '80%',
      children: [
        {
          text: '',
        },
      ],
    },
    {
      type: 'paragraph',
      indent: 1,
      listType: 'bulleted',
      children: [
        {
          text: 'Configurable file size limits and batch upload settings',
        },
      ],
    },
    {
      type: 'video',
      textAlign: 'center',
      url: 'https://videos.pexels.com/video-files/6769791/6769791-uhd_2560_1440_24fps.mp4',
      width: '80%',
      provider: 'file',
      children: [
        {
          text: '',
        },
      ],
    },
    {
      type: 'paragraph',
      indent: 1,
      listType: 'bulleted',
      children: [
        {
          text: 'Clear error messages for any upload issues',
        },
      ],
    },
    {
      type: 'paragraph',
      indent: 1,
      listType: 'bulleted',
      children: [
        {
          text: 'Try it now - drag an image from your desktop or click the upload button in the toolbar',
        },
      ],
    },
    {
      type: 'heading',
      level: 2,
      children: [
        {
          text: 'Embed',
        },
      ],
    },
    {
      type: 'paragraph',
      children: [
        {
          text: 'Embed various types of content, such as videos and tweets:',
        },
      ],
    },
    {
      type: 'mediaEmbed',
      textAlign: 'center',
      url: 'https://www.youtube.com/watch?v=MyiBAziEWUA',
      children: [
        {
          text: '',
        },
      ],
    },
  ],
};
