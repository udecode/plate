import type { Block, DemoTopic } from './blocks-catalog';

// Interactive concept demos (hosted under `src/previews/` or non-published
// `demoExamples`: viewable preview + source code, no `npx shadcn add` install).
// Each carries the `Demo` tier so its badge matches the missing install command.
export const CONCEPT_DEMOS: ReadonlyArray<
  Block & { tier: 'Demo'; topic: DemoTopic }
> = [
  {
    category: 'demos',
    description:
      'Edit an AI reply as ordinary Markdown to add an option it missed, toggle the new live switch on a teammate pane, and lock the revision to render a poster.',
    docHref: '/docs/markdown',
    keywords: [
      'markdownui',
      'markdown ui',
      'ai reply',
      'streaming',
      'switches',
      'multiplayer',
      'form',
      'generative ui',
    ],
    slug: 'editable-ai-reply-demo',
    tier: 'Demo',
    title: 'Editable AI reply',
    topic: 'ai',
  },
  {
    category: 'demos',
    description:
      'Mark up a draft in violet Magic ink, then press Play once to get tables, global rewrites, split paragraphs, bullets, callouts, and deletions. Charcoal pen stays as your notes.',
    docHref: '/docs/ink',
    slug: 'magic-ink-demo',
    tier: 'Demo',
    title: 'Executable Magic Ink',
    topic: 'ink',
  },
  {
    category: 'demos',
    description:
      'Drop a CSV or Parquet file into a Markdown notebook, then filter 50,000 rows with DuckDB in your browser and watch every chart update.',
    docHref: '/docs/code-block',
    slug: 'sql-notebook-demo',
    tier: 'Demo',
    title: 'SQL-in-Markdown BI notebook',
    topic: 'docs',
  },
  {
    category: 'demos',
    description:
      'Morph a launch spec into a board, move cards or tune a live quote, then fold every change back as tracked diffs.',
    docHref: '/docs/board',
    slug: 'doc-canvas-morph-demo',
    tier: 'Demo',
    title: 'Doc to board morph',
    topic: 'ink',
  },
  {
    category: 'demos',
    description:
      'Scrub a signed timeline of an essay to see which words were typed, pasted, or written by AI.',
    docHref: '/docs/suggestion',
    slug: 'writing-replay-demo',
    tier: 'Demo',
    title: 'Writing replay',
    topic: 'docs',
  },
  {
    category: 'demos',
    description:
      'Scratch out or circle parts of an AI response in red ink, then tap Steer to get tracked edits on just those spots.',
    docHref: '/docs/ink',
    slug: 'ink-steer-chat-demo',
    tier: 'Demo',
    title: 'Ink steer chat',
    topic: 'ai',
  },
  {
    category: 'demos',
    description:
      'Drag a marker to redact an offer letter, then verify the client copy.',
    docHref: '/docs/pro/slices/legal-redlines',
    slug: 'blackout-redaction-demo',
    tier: 'Demo',
    title: 'Blackout marker redaction',
    topic: 'ink',
  },
  {
    category: 'demos',
    description:
      'Open space inside live prose for handwritten notes, watch them reflow as the page resizes, then slide them into a margin rail for clean reading.',
    docHref: '/docs/ink',
    slug: 'spaceink-demo',
    tier: 'Demo',
    title: 'Editable SpaceInk & fluid marginalia',
    topic: 'ink',
  },
  {
    category: 'demos',
    description:
      'Ask a field journal a question and watch the answer handwrite onto a ruled sheet.',
    docHref: '/docs/ink',
    slug: 'pengpt-demo',
    tier: 'Demo',
    title: 'Handwriting reply',
    topic: 'ai',
  },
  {
    category: 'demos',
    description:
      'Chat in speech bubbles on your live caret and burst emoji from teammate cursors in a shared doc and board.',
    docHref: '/docs/sync',
    previewHeight: 'compact',
    slug: 'cursor-chat-demo',
    tier: 'Demo',
    title: 'Cursor chat & emote burst',
    topic: 'docs',
  },
  {
    category: 'demos',
    description:
      'Press and drag B, I, U, or Align to dial in weight, slant, underline thickness, alignment, and line spacing, with one undo step per drag.',
    docHref: '/docs/basic-styles',
    slug: 'scrubbable-formatting-demo',
    tier: 'Demo',
    title: 'Scrubbable formatting controls',
    topic: 'docs',
  },
  {
    category: 'demos',
    description:
      'Drop agents onto a board and watch their cursors sort sticky notes into frames and draft a summary.',
    docHref: '/docs/board',
    slug: 'board-fairies-demo',
    tier: 'Demo',
    title: 'Board fairies',
    topic: 'ink',
  },
  {
    category: 'demos',
    description: 'Turn spoken feedback into anchored tracked suggestions.',
    docHref: '/docs/suggestion',
    slug: 'voice-suggestions-demo',
    tier: 'Demo',
    title: 'Voice-to-suggestions',
    topic: 'ai',
  },
  {
    category: 'demos',
    description:
      'Scratch out words, slice paragraphs, and circle phrases with a pen.',
    docHref: '/docs/ink',
    slug: 'ink-gestures-demo',
    tier: 'Demo',
    title: 'Ink-to-action gestures',
    topic: 'ink',
  },
  {
    category: 'demos',
    description:
      'Play or scrub a spotlight tour that stays locked to live text, a toolbar button, and a block while you type or scroll.',
    docHref: '/docs/ink#timeline-and-anchor-geometry',
    previewHeight: 'compact',
    slug: 'timeline-demo',
    tier: 'Demo',
    title: 'Timeline spotlight tour',
    topic: 'docs',
  },
];
