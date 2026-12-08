import * as React from 'react';

export type AppPreviewEntry = Readonly<{
  component: React.LazyExoticComponent<React.ComponentType>;
  containerClassName?: string;
  description: string;
  files: readonly string[];
  name: string;
  title: string;
}>;

export const APP_PREVIEWS: Readonly<Record<string, AppPreviewEntry>> = {
  'artifact-fork-remix-demo': {
    component: React.lazy(
      () => import('@/previews/artifact-fork-remix/artifact-fork-remix-demo')
    ),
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
  'board-fairies-demo': {
    component: React.lazy(
      () => import('@/previews/board-fairies/board-fairies-demo')
    ),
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
    component: React.lazy(
      () => import('@/previews/card-studio/card-studio-demo')
    ),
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
    component: React.lazy(
      () => import('@/previews/chat-table-morph/chat-table-morph-demo')
    ),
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
  'element-pick-composer-demo': {
    component: React.lazy(
      () =>
        import('@/previews/element-pick-composer/element-pick-composer-demo')
    ),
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
  'ink-steer-chat-demo': {
    component: React.lazy(
      () => import('@/previews/ink-steer-chat/ink-steer-chat-demo')
    ),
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
    component: React.lazy(
      () =>
        import('@/previews/markdown-vault-bridge/markdown-vault-bridge-demo')
    ),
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
  'screenshot-to-table-demo': {
    component: React.lazy(
      () => import('@/previews/screenshot-to-table/screenshot-to-table-demo')
    ),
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
  'tone-morph-demo': {
    component: React.lazy(
      () => import('@/previews/tone-morph/tone-morph-demo')
    ),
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
    component: React.lazy(
      () => import('@/previews/voice-ledger/voice-ledger-demo')
    ),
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
    component: React.lazy(
      () => import('@/previews/voice-suggestions/voice-suggestions-demo')
    ),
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
    component: React.lazy(
      () => import('@/previews/writing-replay/writing-replay-demo')
    ),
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

export function getAppPreview(name: string): AppPreviewEntry | undefined {
  return APP_PREVIEWS[name];
}

export function isAppPreview(name: string): boolean {
  return Object.hasOwn(APP_PREVIEWS, name);
}

export function getAllAppPreviewNames(): string[] {
  return Object.keys(APP_PREVIEWS);
}
