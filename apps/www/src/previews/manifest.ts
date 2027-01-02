export type AppPreviewMetadata = Readonly<{
  containerClassName?: string;
  description: string;
  files: readonly string[];
  name: string;
  title: string;
}>;

export const APP_PREVIEW_MANIFEST: Readonly<
  Record<string, AppPreviewMetadata>
> = {
  'blackout-redaction-demo': {
    containerClassName: 'h-dvh',
    description:
      'Drag a black marker or run a 1-click PII and privileged-clause scan to review, accept, or dismiss proposed redactions as undoable transactions, then flip to the client view and export a verified zero-leak copy.',
    files: [
      'previews/blackout-redaction/blackout-redaction-demo.tsx',
      'previews/blackout-redaction/blackout-redaction.tsx',
      'previews/blackout-redaction/blackout-redaction-kit.tsx',
      'previews/blackout-redaction/blackout-redaction-panel.tsx',
      'previews/blackout-redaction/blackout-redaction-export.tsx',
      'previews/blackout-redaction/blackout-redaction-model.ts',
      'previews/blackout-redaction/blackout-redaction-scan.ts',
      'previews/preview-utils.ts',
    ],
    name: 'blackout-redaction-demo',
    title: 'Blackout marker redaction',
  },
  'doc-canvas-morph-demo': {
    containerClassName: 'h-dvh',
    description:
      'Morph a Checkout v2 launch spec into a live board, drag a card into Ship Now or tune a live pricing quote, then fold every change back into the doc as tracked word-level diffs with the live quote widget embedded.',
    files: [
      'previews/doc-canvas-morph/doc-canvas-morph-demo.tsx',
      'previews/doc-canvas-morph/doc-canvas-morph.tsx',
      'previews/doc-canvas-morph/doc-canvas-morph-nodes.tsx',
      'previews/doc-canvas-morph/doc-canvas-morph-fold.ts',
      'previews/doc-canvas-morph/doc-canvas-morph-model.ts',
      'previews/doc-canvas-morph/doc-canvas-morph-wire.ts',
      'previews/preview-utils.ts',
    ],
    name: 'doc-canvas-morph-demo',
    title: 'Doc to board morph',
  },
  'board-fairies-demo': {
    containerClassName: 'h-dvh',
    description:
      'Drop animated agent fairies onto a Plate board sticky cluster and watch their expressive cursors cluster notes into frames, draw bound arrows, and draft a summary block live.',
    files: ['previews/board-fairies/board-fairies-demo.tsx'],
    name: 'board-fairies-demo',
    title: 'Board fairies',
  },
  'cursor-chat-demo': {
    description:
      'A launch-day war room where two teammates share one synced doc and sticky board: press / for a speech bubble on your live caret, or trigger a live reaction that bursts emoji from a teammate cursor.',
    files: [
      'previews/cursor-chat/cursor-chat-demo.tsx',
      'previews/cursor-chat/cursor-chat.tsx',
      'previews/cursor-chat/cursor-chat-overlay.tsx',
      'previews/cursor-chat/cursor-chat-board.tsx',
      'previews/cursor-chat/cursor-chat-bubbles.tsx',
      'previews/cursor-chat/use-cursor-chat.ts',
      'previews/cursor-chat/cursor-chat-model.ts',
    ],
    name: 'cursor-chat-demo',
    title: 'Cursor chat & emote burst',
  },
  'editable-ai-reply-demo': {
    containerClassName: 'h-dvh',
    description:
      'Edit an AI reply as ordinary GFM Markdown while a teammate toggles the same structured options as live switches. Press Enter to add an option the AI missed, flip it across the divider, and lock the revision to render a dynamic poster.',
    files: [
      'previews/editable-ai-reply/editable-ai-reply-demo.tsx',
      'previews/editable-ai-reply/editable-ai-reply.tsx',
      'previews/editable-ai-reply/editable-ai-reply-markdown.tsx',
      'previews/editable-ai-reply/editable-ai-reply-poster.tsx',
      'previews/editable-ai-reply/editable-ai-reply-model.ts',
    ],
    name: 'editable-ai-reply-demo',
    title: 'Editable AI reply',
  },
  'ink-gestures-demo': {
    containerClassName: 'h-dvh',
    description:
      'Copyedit a launch post with a pen: scratch out words into tracked deletions, slice between sentences to split a paragraph, and circle a phrase for one-tap rewrites.',
    files: [
      'previews/ink-gestures/ink-gestures-demo.tsx',
      'previews/ink-gestures/ink-gestures-engine.ts',
    ],
    name: 'ink-gestures-demo',
    title: 'Ink-to-action gestures',
  },
  'ink-steer-chat-demo': {
    containerClassName: 'h-dvh',
    description:
      'Scratch out a bloated AI plan section or circle an embedded upgrade card with red ink directly inside chat, then tap Steer to apply scoped tracked diffs only on the marked spots.',
    files: [
      'previews/ink-steer-chat/ink-steer-chat-demo.tsx',
      'previews/ink-steer-chat/ink-steer-chat.tsx',
      'previews/ink-steer-chat/ink-steer-chat-card.tsx',
      'previews/ink-steer-chat/ink-steer-chat-stream.tsx',
      'previews/ink-steer-chat/ink-steer-chat-model.ts',
      'previews/ink-steer-chat/ink-steer-chat-strokes.ts',
      'previews/preview-utils.ts',
    ],
    name: 'ink-steer-chat-demo',
    title: 'Ink steer chat',
  },
  'magic-ink-demo': {
    containerClassName: 'h-dvh',
    description:
      'Keep passive charcoal Pen notes on the page while violet Magic ink compiles into real Plate blocks on Play: sketch a grid to turn pricing prose into an editable table, cross out a word and type its replacement right on the paper for a global rewrite, slice vertically to split a paragraph, circle a paragraph into bullets or a callout, or scribble to delete with single-step undo.',
    files: [
      'previews/magic-ink/magic-ink-demo.tsx',
      'previews/magic-ink/magic-ink-dock.tsx',
      'previews/magic-ink/magic-ink-overlay.tsx',
      'previews/magic-ink/magic-ink-model.ts',
      'previews/magic-ink/magic-ink-strokes.ts',
      'previews/magic-ink/magic-ink-data.ts',
    ],
    name: 'magic-ink-demo',
    title: 'Executable Magic Ink',
  },
  'pengpt-demo': {
    containerClassName: 'h-dvh',
    description:
      'Ask a field journal page a question and watch the answer handwrite onto a ruled Plate Ink sheet, in your own hand once you clone it from two words.',
    files: [
      'previews/pengpt/pengpt-demo.tsx',
      'previews/pengpt/pengpt-model.ts',
    ],
    name: 'pengpt-demo',
    title: 'Handwriting-back (PenGPT)',
  },
  'scrubbable-formatting-demo': {
    containerClassName: 'h-dvh',
    description:
      'Press and drag B, I, U, or Align directly over a live Plate document to scrub continuous variable font weight, forward or reverse slant, underline heft, and 2D alignment plus leading with one-step undo.',
    files: ['previews/scrubbable-formatting/scrubbable-formatting-demo.tsx'],
    name: 'scrubbable-formatting-demo',
    title: 'Scrubbable formatting controls',
  },
  'spaceink-demo': {
    containerClassName: 'h-dvh',
    description:
      'Part live editable Plate prose with auto-growing whitespace pockets (wrapped, between lines, between words), watch handwritten marginalia adapt across bare margin, border-crossing pill, and inline row as width or typography shifts, and slide pockets into a clean-reading margin rail in one tap.',
    files: [
      'previews/spaceink/spaceink-demo.tsx',
      'previews/spaceink/spaceink-workbench.tsx',
      'previews/spaceink/spaceink-dock.tsx',
      'previews/spaceink/spaceink-margin.tsx',
      'previews/spaceink/spaceink-pocket.tsx',
      'previews/spaceink/spaceink-ui.tsx',
      'previews/spaceink/spaceink-model.ts',
      'previews/spaceink/spaceink-data.ts',
    ],
    name: 'spaceink-demo',
    title: 'Editable SpaceInk & fluid marginalia',
  },
  'sql-notebook-demo': {
    containerClassName: 'h-dvh',
    description:
      'Drop a CSV or Parquet file into a live Markdown notebook and scrub filter pills to re-query 50,000 rows locally in the browser with reactive charts.',
    files: [
      'previews/sql-notebook/sql-notebook-demo.tsx',
      'previews/sql-notebook/sql-notebook.tsx',
      'previews/sql-notebook/sql-notebook-blocks.tsx',
      'previews/sql-notebook/sql-notebook-controller.ts',
      'previews/sql-notebook/sql-notebook-datasets.ts',
      'previews/sql-notebook/sql-notebook-duckdb.ts',
      'previews/sql-notebook/sql-notebook-highlight.tsx',
      'previews/sql-notebook/sql-notebook-model.ts',
    ],
    name: 'sql-notebook-demo',
    title: 'SQL-in-Markdown BI notebook',
  },
  'voice-suggestions-demo': {
    containerClassName: 'h-dvh',
    description:
      'Record voice feedback for any document block or board frame and convert it into anchored tracked suggestions with synced transcripts.',
    files: [
      'previews/voice-suggestions/voice-suggestions-demo.tsx',
      'previews/voice-suggestions/voice-suggestions.tsx',
      'previews/voice-suggestions/voice-suggestions-card.tsx',
      'previews/voice-suggestions/use-voice-recorder.ts',
      'previews/voice-suggestions/voice-suggestions-engine.ts',
    ],
    name: 'voice-suggestions-demo',
    title: 'Voice-to-suggestions',
  },
  'writing-replay-demo': {
    containerClassName: 'h-dvh',
    description:
      'Scrub a signed authorship timeline to watch typed human prose separate cleanly from clipboard paste bursts and streamed AI blocks with live HMAC-SHA256 verification.',
    files: [
      'previews/writing-replay/writing-replay-demo.tsx',
      'previews/writing-replay/writing-replay.tsx',
      'previews/writing-replay/writing-replay-chrome.tsx',
      'previews/writing-replay/writing-replay-timeline.tsx',
      'previews/writing-replay/writing-replay-kit.tsx',
      'previews/writing-replay/writing-replay-model.ts',
      'previews/writing-replay/writing-replay-seed.ts',
    ],
    name: 'writing-replay-demo',
    title: 'Writing replay',
  },
};

export function getAppPreviewMetadata(
  name: string
): AppPreviewMetadata | undefined {
  return APP_PREVIEW_MANIFEST[name];
}

export function isAppPreview(name: string): boolean {
  return Object.hasOwn(APP_PREVIEW_MANIFEST, name);
}

export function getAllAppPreviewNames(): string[] {
  return Object.keys(APP_PREVIEW_MANIFEST);
}
