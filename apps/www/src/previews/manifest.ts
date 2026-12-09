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
  'artifact-fork-remix-demo': {
    containerClassName: 'h-dvh',
    description:
      'Open a shared launch brief beside the chat that wrote it: scrub v1 to v3, bookmark the version that mattered, flash word diffs between any two revisions, share a link that strips the internal note, and remix any version into your own editable copy.',
    files: [
      'previews/artifact-fork-remix/artifact-fork-remix-demo.tsx',
      'previews/artifact-fork-remix/artifact-fork-remix.tsx',
      'previews/artifact-fork-remix/artifact-fork-remix-engine.ts',
    ],
    name: 'artifact-fork-remix-demo',
    title: 'Artifact fork & remix',
  },
  'blackout-redaction-demo': {
    containerClassName: 'h-dvh',
    description:
      'Drag a black marker or run a 1-click PII and privileged-clause scan to review, accept, or dismiss proposed redactions as undoable transactions, then flip to the client view and export a verified zero-leak copy.',
    files: [
      'previews/blackout-redaction/blackout-redaction-demo.tsx',
      'previews/blackout-redaction/blackout-redaction.tsx',
      'previews/blackout-redaction/blackout-redaction-engine.ts',
    ],
    name: 'blackout-redaction-demo',
    title: 'Blackout marker redaction',
  },
  'board-fairies-demo': {
    containerClassName: 'h-dvh',
    description:
      'Drop animated agent fairies onto a Plate board sticky cluster and watch their expressive cursors cluster notes into frames, draw bound arrows, and draft a summary block live.',
    files: [
      'previews/board-fairies/board-fairies-demo.tsx',
      'previews/board-fairies/board-fairies.tsx',
      'previews/board-fairies/board-fairies-engine.ts',
    ],
    name: 'board-fairies-demo',
    title: 'Board fairies',
  },
  'card-studio-demo': {
    containerClassName: 'h-dvh',
    description:
      'Design, fold, and mail a physical card in 3D: unfold from front cover to a live Plate inside spread with multiplayer group signing and an ink pad, rewrite or translate the inside letter with inline AI/voice diffs, step through 250 CSV mail-merge recipients, toggle 3 mm bleed and crop marks, and download a 300 DPI print-ready PDF.',
    files: [
      'previews/card-studio/card-studio-demo.tsx',
      'previews/card-studio/card-studio.tsx',
      'previews/card-studio/card-studio-engine.ts',
    ],
    name: 'card-studio-demo',
    title: 'Physical card studio',
  },
  'chat-table-morph-demo': {
    containerClassName: 'h-dvh',
    description:
      'Ask an AI chat to audit the Q4 roadmap: a trace pill ticks through two tools, then a live calculated budget table drops into chat and morphs into a Timeline or Chart that recalculates on every cell edit.',
    files: [
      'previews/chat-table-morph/chat-table-morph-demo.tsx',
      'previews/chat-table-morph/chat-table-morph.tsx',
      'previews/chat-table-morph/chat-table-morph-engine.ts',
    ],
    name: 'chat-table-morph-demo',
    title: 'Chat table morph',
  },
  'cursor-chat-demo': {
    description:
      'A launch-day war room where two teammates share one synced doc and sticky board: press / for a speech bubble on your live caret, or trigger a live reaction that bursts emoji from a teammate cursor.',
    files: [
      'previews/cursor-chat/cursor-chat-demo.tsx',
      'previews/cursor-chat/cursor-chat.tsx',
      'previews/cursor-chat/cursor-chat-engine.ts',
    ],
    name: 'cursor-chat-demo',
    title: 'Cursor chat & emote burst',
  },
  'element-pick-composer-demo': {
    containerClassName: 'h-dvh',
    description:
      'Tweak a Pro Plan pricing card from chat: turn on Inspect, click the Upgrade button to drop it into the composer as a chip, ask for pill + emerald, and watch the validated prop patch pulse onto the live preview with a before/after diff and one-step undo.',
    files: [
      'previews/element-pick-composer/element-pick-composer-demo.tsx',
      'previews/element-pick-composer/element-pick-composer.tsx',
      'previews/element-pick-composer/element-pick-composer-engine.ts',
    ],
    name: 'element-pick-composer-demo',
    title: 'Element pick composer',
  },
  'ink-gestures-demo': {
    containerClassName: 'h-dvh',
    description:
      'Copyedit a launch post with a pen: scratch out words into tracked deletions, slice between sentences to split a paragraph, and circle a phrase for one-tap rewrites.',
    files: [
      'previews/ink-gestures/ink-gestures-demo.tsx',
      'previews/ink-gestures/ink-gestures.tsx',
      'previews/ink-gestures/ink-gestures-engine.ts',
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
      'previews/ink-steer-chat/ink-steer-chat-engine.ts',
    ],
    name: 'ink-steer-chat-demo',
    title: 'Ink steer chat',
  },
  'markdown-vault-bridge-demo': {
    description:
      'Edit a three-note Markdown vault in Plate beside the raw .md file: flip private frontmatter to trip CloudSafe, let an external agent edit disk and 3-way merge it, then force a clash that saves a non-destructive .conflict sidecar.',
    files: [
      'previews/markdown-vault-bridge/markdown-vault-bridge-demo.tsx',
      'previews/markdown-vault-bridge/markdown-vault-bridge.tsx',
      'previews/markdown-vault-bridge/markdown-vault-bridge-value.ts',
    ],
    name: 'markdown-vault-bridge-demo',
    title: 'Markdown Vault Bridge',
  },
  'meeting-to-spec-demo': {
    description:
      'Turn four cryptic call-note bullets into a tracked PRD with one Enhance click: bold phrases stay put, shorthand tails strike red, expansions land green with [[wikilinks]] and transcript citations, and the vault backlinks go from 0 to 3.',
    files: [
      'previews/meeting-to-spec/meeting-to-spec-demo.tsx',
      'previews/meeting-to-spec/meeting-to-spec.tsx',
      'previews/meeting-to-spec/meeting-to-spec-engine.ts',
      'previews/meeting-to-spec/meeting-to-spec-value.ts',
    ],
    name: 'meeting-to-spec-demo',
    title: 'Meeting to Spec',
  },
  'mobile-diff-demo': {
    containerClassName: 'h-dvh',
    description:
      'Review multi-hunk tracked suggestions in portrait mobile view by swiping right to accept and left to reject with one thumb.',
    files: [
      'previews/mobile-diff/mobile-diff-demo.tsx',
      'previews/mobile-diff/mobile-diff.tsx',
      'previews/mobile-diff/mobile-diff-engine.ts',
    ],
    name: 'mobile-diff-demo',
    title: 'Swipe-to-accept mobile diff',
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
    ],
    name: 'pengpt-demo',
    title: 'Handwriting-back (PenGPT)',
  },
  'screenshot-to-table-demo': {
    containerClassName: 'h-dvh',
    description:
      'Drop a receipt, whiteboard, or invoice photo onto a doc and watch a calculated Plate ledger table stream in row by row with live formulas and OWASP-safe CSV export.',
    files: [
      'previews/screenshot-to-table/screenshot-to-table-demo.tsx',
      'previews/screenshot-to-table/screenshot-to-table.tsx',
      'previews/screenshot-to-table/screenshot-to-table-engine.ts',
    ],
    name: 'screenshot-to-table-demo',
    title: 'Screenshot-to-table',
  },
  'sketch-to-block-demo': {
    containerClassName: 'h-dvh',
    description:
      'Drag a tier card or edit a number sticky on a Plate board to update a schema-validated Live Block calculator below in one frame, toggle inside the block to pulse its linked board node, or lasso new shapes to recompile.',
    files: [
      'previews/sketch-to-block/sketch-to-block-demo.tsx',
      'previews/sketch-to-block/sketch-to-block.tsx',
      'previews/sketch-to-block/sketch-to-block-engine.ts',
    ],
    name: 'sketch-to-block-demo',
    title: 'Sketch to block',
  },
  'tone-morph-demo': {
    containerClassName: 'h-dvh',
    description:
      'Scrub a continuous thumb slider from Short to Casual to Legal as inline red/green tracked word diffs morph live around your prose, then accept or reject in one tap.',
    files: [
      'previews/tone-morph/tone-morph-demo.tsx',
      'previews/tone-morph/tone-morph.tsx',
      'previews/tone-morph/tone-morph-engine.ts',
    ],
    name: 'tone-morph-demo',
    title: 'Tone & length morph slider',
  },
  'voice-ledger-demo': {
    containerClassName: 'h-dvh',
    description:
      'Hold Space or tap a spoken take to fill a calculated Plate ledger cell by cell, with every row proposed as a tracked suggestion you accept or reject inline.',
    files: [
      'previews/voice-ledger/voice-ledger-demo.tsx',
      'previews/voice-ledger/voice-ledger.tsx',
      'previews/voice-ledger/voice-ledger-engine.ts',
    ],
    name: 'voice-ledger-demo',
    title: 'Voice-to-ledger fill',
  },
  'voice-suggestions-demo': {
    containerClassName: 'h-dvh',
    description:
      'Record voice notes pinned to any document block or board frame and convert spoken feedback into anchored tracked suggestions with synced transcripts.',
    files: [
      'previews/voice-suggestions/voice-suggestions-demo.tsx',
      'previews/voice-suggestions/voice-suggestions.tsx',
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
      'previews/writing-replay/writing-replay-engine.ts',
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
