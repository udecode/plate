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
      'previews/blackout-redaction/blackout-redaction-engine.ts',
      'previews/blackout-redaction/blackout-redaction-projection.ts',
      'previews/blackout-redaction/blackout-redaction-scanner.ts',
    ],
    name: 'blackout-redaction-demo',
    title: 'Blackout marker redaction',
  },
  'doc-canvas-morph-demo': {
    containerClassName: 'h-dvh',
    description:
      'Morph a Checkout v2 launch spec into a live board, drag a card into Ship Now or tune an agent-streamed A2UI quote, then fold every change back into the doc as tracked word-level diffs with the live quote widget embedded.',
    files: [
      'previews/doc-canvas-morph/doc-canvas-morph-demo.tsx',
      'previews/doc-canvas-morph/doc-canvas-morph.tsx',
      'previews/doc-canvas-morph/doc-canvas-morph-surface.tsx',
      'previews/doc-canvas-morph/doc-canvas-morph-wire-drawer.tsx',
      'previews/doc-canvas-morph/doc-canvas-morph-engine.ts',
      'previews/doc-canvas-morph/doc-canvas-morph-protocol.ts',
    ],
    name: 'doc-canvas-morph-demo',
    title: 'Doc to board morph',
  },
  'board-fairies-demo': {
    containerClassName: 'h-dvh',
    description:
      'Drop animated agent fairies onto a Plate board sticky cluster and watch their expressive cursors cluster notes into frames, draw bound arrows, and draft a summary block live.',
    files: [
      'previews/board-fairies/board-fairies-demo.tsx',
      'previews/board-fairies/board-fairies.tsx',
      'previews/board-fairies/board-fairies-context.ts',
      'previews/board-fairies/board-fairies-sprites.tsx',
      'previews/board-fairies/board-fairies-flights.ts',
      'previews/board-fairies/board-fairies-overlay.tsx',
      'previews/board-fairies/board-fairies-controls.tsx',
      'previews/board-fairies/board-fairies-engine.ts',
    ],
    name: 'board-fairies-demo',
    title: 'Board fairies',
  },
  'cursor-chat-demo': {
    description:
      'A launch-day war room where two teammates share one synced doc and sticky board: press / for a speech bubble on your live caret, or trigger a live reaction that bursts emoji from a teammate cursor.',
    files: [
      'previews/cursor-chat/cursor-chat-demo.tsx',
      'previews/cursor-chat/cursor-chat.tsx',
      'previews/cursor-chat/cursor-chat-effects.tsx',
      'previews/cursor-chat/board-cursor-chat.tsx',
      'previews/cursor-chat/cursor-chat-engine.ts',
    ],
    name: 'cursor-chat-demo',
    title: 'Cursor chat & emote burst',
  },
  'ink-gestures-demo': {
    containerClassName: 'h-dvh',
    description:
      'Copyedit a launch post with a pen: scratch out words into tracked deletions, slice between sentences to split a paragraph, and circle a phrase for one-tap rewrites.',
    files: [
      'previews/ink-gestures/ink-gestures-demo.tsx',
      'previews/ink-gestures/ink-gestures.tsx',
      'previews/ink-gestures/ink-gestures-engine.ts',
      'previews/ink-gestures/ink-gestures-geometry.ts',
      'previews/ink-gestures/ink-gestures-classify.ts',
      'previews/ink-gestures/ink-gestures-rewrites.ts',
    ],
    name: 'ink-gestures-demo',
    title: 'Ink-to-action gestures',
  },
  'ink-steer-chat-demo': {
    containerClassName: 'h-dvh',
    description:
      'Scratch out a bloated AI plan section or circle an embedded upgrade card with red ink directly inside chat, then tap Steer to stream scoped word-level tracked diffs only on the marked spots.',
    files: [
      'previews/ink-steer-chat/ink-steer-chat-demo.tsx',
      'previews/ink-steer-chat/ink-steer-chat.tsx',
      'previews/ink-steer-chat/ink-steer-chat-card.tsx',
      'previews/ink-steer-chat/ink-steer-chat-byok.tsx',
      'previews/ink-steer-chat/ink-steer-chat-playback.ts',
      'previews/ink-steer-chat/ink-steer-chat-popover.tsx',
      'previews/ink-steer-chat/ink-steer-chat-transcript.tsx',
      'previews/ink-steer-chat/ink-steer-chat-engine.ts',
      'previews/ink-steer-chat/ink-steer-chat-plan.ts',
      'previews/ink-steer-chat/ink-steer-chat-geometry.ts',
    ],
    name: 'ink-steer-chat-demo',
    title: 'Ink steer chat',
  },
  'pengpt-demo': {
    containerClassName: 'h-dvh',
    description:
      'Ask a field journal page a question and watch the answer handwrite onto a ruled Plate Ink sheet, in your own hand once you clone it from two words.',
    files: [
      'previews/pengpt/pengpt-demo.tsx',
      'previews/pengpt/pengpt-sheet.tsx',
      'previews/pengpt/pengpt-worker.ts',
      'previews/pengpt/pengpt-engine.ts',
      'previews/pengpt/pengpt-npz.ts',
      'previews/pengpt/pengpt-math.ts',
      'previews/pengpt/pengpt-strokes.ts',
    ],
    name: 'pengpt-demo',
    title: 'Handwriting-back (PenGPT)',
  },
  'scrubbable-formatting-demo': {
    containerClassName: 'h-dvh',
    description:
      'Press and drag B, I, U, or Align directly over a live Plate document to scrub continuous variable font weight, forward or reverse slant, underline heft, and 2D alignment plus leading with one-step undo.',
    files: [
      'previews/scrubbable-formatting/scrubbable-formatting-demo.tsx',
      'previews/scrubbable-formatting/scrubbable-formatting-engine.ts',
    ],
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
      'previews/spaceink/spaceink-annotations.tsx',
      'previews/spaceink/spaceink-model.ts',
    ],
    name: 'spaceink-demo',
    title: 'Editable SpaceInk & fluid marginalia',
  },
  'sql-notebook-demo': {
    containerClassName: 'h-dvh',
    description:
      'Drop a CSV or Parquet file into a live Markdown notebook and scrub filter pills to re-query 50,000 rows in browser DuckDB-WASM with reactive charts and zero server.',
    files: [
      'previews/sql-notebook/sql-notebook-demo.tsx',
      'previews/sql-notebook/sql-notebook.tsx',
      'previews/sql-notebook/sql-notebook-engine.ts',
    ],
    name: 'sql-notebook-demo',
    title: 'SQL-in-Markdown BI notebook',
  },
  'voice-suggestions-demo': {
    containerClassName: 'h-dvh',
    description:
      'Record voice notes pinned to any document block or board frame and convert spoken feedback into anchored tracked suggestions with synced transcripts.',
    files: [
      'previews/voice-suggestions/voice-suggestions-demo.tsx',
      'previews/voice-suggestions/voice-suggestions.tsx',
      'previews/voice-suggestions/voice-suggestions-shared.tsx',
      'previews/voice-suggestions/use-voice-recorder.ts',
      'previews/voice-suggestions/voice-suggestions-dock.tsx',
      'previews/voice-suggestions/voice-suggestions-pins.tsx',
      'previews/voice-suggestions/voice-suggestions-note-card.tsx',
      'previews/voice-suggestions/voice-suggestions-engine.ts',
      'previews/voice-suggestions/voice-suggestions-audio.ts',
      'previews/voice-suggestions/voice-suggestions-block-actions.ts',
      'previews/voice-suggestions/voice-suggestions-branch.ts',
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
      'previews/writing-replay/writing-replay-plugin.ts',
      'previews/writing-replay/writing-replay-panels.tsx',
      'previews/writing-replay/writing-replay-timeline.tsx',
      'previews/writing-replay/writing-replay-engine.ts',
      'previews/writing-replay/writing-replay-crypto.ts',
      'previews/writing-replay/writing-replay-provenance.ts',
      'previews/writing-replay/writing-replay-seeded.ts',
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
