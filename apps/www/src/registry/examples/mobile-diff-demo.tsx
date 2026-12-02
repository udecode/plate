'use client';

import { RotateCcwIcon } from 'lucide-react';
import { createEditorView, type Value } from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import { useAuthoredGroups } from 'platejs/authored/react';
import { createEditor, EditorRoot } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { MobileDiffReview } from '@/registry/components/editor/mobile-diff';
import { SuggestionKit } from '@/registry/components/editor/suggestion';
import {
  UserDirectoryProvider,
  type UserProfile,
} from '@/registry/components/editor/user-directory';

const DEMO_USERS: Readonly<Record<string, UserProfile>> = {
  alex: { id: 'alex', name: 'Alex' },
  claude: { id: 'claude', name: 'Claude Agent' },
  maya: { id: 'maya', name: 'Maya' },
  reviewer: { id: 'reviewer', name: 'You' },
};

const INITIAL_VALUE: Value = [
  {
    children: [{ text: 'Launch Spec v2' }],
    id: 'mobile-diff-h1',
    level: 2,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'Ship the self-hosted sync server with beta 99.0% uptime SLA across every Pro workspace.',
      },
    ],
    id: 'mobile-diff-p1',
    type: 'paragraph',
  },
  {
    children: [
      {
        text: 'Require teams to manually configure Redis and deploy with one Cloudflare Worker command.',
      },
    ],
    id: 'mobile-diff-p2',
    type: 'paragraph',
  },
  {
    children: [
      {
        text: 'Rate limit anonymous review rooms to 60 requests per minute on public links.',
      },
    ],
    id: 'mobile-diff-p3',
    type: 'paragraph',
  },
  {
    children: [
      {
        text: 'Include mobile swipe review for pending change requests and tablet ink rounds.',
      },
    ],
    id: 'mobile-diff-p4',
    type: 'paragraph',
  },
  {
    children: [
      {
        text: 'Open Pro checkout at $299/mo with zero seat fees for self-hosted teams.',
      },
    ],
    id: 'mobile-diff-p5',
    type: 'paragraph',
  },
];

const createSeededMobileDiffEditor = () => {
  const editor = createEditor({
    initialValue: structuredClone(INITIAL_VALUE),
    plugins: [...BasicBlocksKit, ...BasicMarksKit, ...SuggestionKit],
    userId: 'reviewer',
  });

  // Fixed changeIds keep SSR and client hydration identical, and history.skip()
  // ensures Undo reverses only reviewer swipe decisions.
  createEditorView(editor, { authorId: 'claude' }).update((tx) => {
    tx.history.skip();
    tx.plugin(AuthoredPlugin).propose({
      changeId: 'mobile-hunk-1-sla',
      data: { reason: 'Match enterprise SLA tier' },
    });
    tx.text.delete({
      at: {
        anchor: { offset: 38, path: [1, 0] },
        focus: { offset: 48, path: [1, 0] },
      },
    });
    tx.text.insert('99.95%', {
      at: { offset: 38, path: [1, 0] },
    });
  });

  createEditorView(editor, { authorId: 'maya' }).update((tx) => {
    tx.history.skip();
    tx.plugin(AuthoredPlugin).propose({
      changeId: 'mobile-hunk-2-redis',
      data: { reason: 'Cut legacy Redis setup' },
    });
    tx.text.delete({
      at: {
        anchor: { offset: 17, path: [2, 0] },
        focus: { offset: 46, path: [2, 0] },
      },
    });
  });

  createEditorView(editor, { authorId: 'claude' }).update((tx) => {
    tx.history.skip();
    tx.plugin(AuthoredPlugin).propose({
      changeId: 'mobile-hunk-3-rate-limit',
      data: { reason: 'Tighten anonymous abuse throttle' },
    });
    tx.text.delete({
      at: {
        anchor: { offset: 37, path: [3, 0] },
        focus: { offset: 39, path: [3, 0] },
      },
    });
    tx.text.insert('15', {
      at: { offset: 37, path: [3, 0] },
    });
  });

  createEditorView(editor, { authorId: 'alex' }).update((tx) => {
    tx.history.skip();
    tx.plugin(AuthoredPlugin).propose({
      changeId: 'mobile-hunk-4-undo',
      data: { reason: 'Recover accidental thumb flicks' },
    });
    tx.text.insert('with one-tap undo ', {
      at: { offset: 28, path: [4, 0] },
    });
  });

  createEditorView(editor, { authorId: 'claude' }).update((tx) => {
    tx.history.skip();
    tx.plugin(AuthoredPlugin).propose({
      changeId: 'mobile-hunk-5-pricing',
      data: { reason: 'Align with Pro pricing page' },
    });
    tx.text.delete({
      at: {
        anchor: { offset: 21, path: [5, 0] },
        focus: { offset: 28, path: [5, 0] },
      },
    });
    tx.text.insert('$149/mo', {
      at: { offset: 21, path: [5, 0] },
    });
  });

  return editor;
};

export default function MobileDiffDemo() {
  const [resetKey, setResetKey] = React.useState(0);

  return (
    <MobileDiffDemoSession
      key={resetKey}
      onReset={() => setResetKey((current) => current + 1)}
    />
  );
}

function MobileDiffHeader({ onReset }: { onReset: () => void }) {
  const groups = useAuthoredGroups();

  return (
    <header className="flex shrink-0 items-center justify-between gap-2 border-b bg-background/95 px-4 py-2.5 backdrop-blur-xs">
      <div className="flex min-w-0 items-center gap-2">
        <span className="truncate text-sm font-semibold tracking-tight text-foreground">
          Change Request
        </span>
        <span
          aria-live="polite"
          className={
            groups.length > 0
              ? 'shrink-0 rounded-full bg-foreground/8 px-2 py-0.5 text-xs font-medium text-foreground tabular-nums'
              : 'shrink-0 rounded-full bg-emerald-500/15 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-300'
          }
          data-slot="mobile-diff-remaining"
        >
          {groups.length > 0 ? `${groups.length} left` : 'All clear'}
        </span>
      </div>

      <Button
        aria-label="Reset 5 suggestions"
        className="h-7 gap-1 rounded-full px-2.5 text-xs text-muted-foreground"
        onClick={onReset}
        size="xs"
        type="button"
        variant="ghost"
      >
        <RotateCcwIcon className="size-3.5" />
        Reset
      </Button>
    </header>
  );
}

function MobileDiffDemoSession({ onReset }: { onReset: () => void }) {
  const [editor] = React.useState(createSeededMobileDiffEditor);

  return (
    <div
      className="flex h-full w-full items-stretch justify-center overflow-hidden bg-muted/35 md:items-center md:p-6"
      data-slot="mobile-diff-demo"
    >
      <div className="flex h-full w-full flex-col overflow-hidden bg-background md:h-[min(820px,calc(100dvh-3rem))] md:max-w-[430px] md:rounded-3xl md:border md:shadow-xl">
        <UserDirectoryProvider initialUsers={DEMO_USERS}>
          <EditorRoot authored={{ intent: 'propose' }} editor={editor}>
            <MobileDiffHeader onReset={onReset} />

            <EditorFrame className="min-h-0 flex-1">
              <EditorContainer className="h-full overflow-y-auto overscroll-contain bg-background">
                <Editor
                  aria-label="Launch Spec v2 document"
                  className="px-5 pt-4 pb-8 text-base leading-[1.6] [&_h2]:mb-2.5 [&_h2]:text-lg [&_h2]:font-semibold [&_h2]:tracking-tight [&_p]:mb-3"
                  variant="none"
                />
              </EditorContainer>
            </EditorFrame>

            <MobileDiffReview onReset={onReset} />
          </EditorRoot>
        </UserDirectoryProvider>
      </div>
    </div>
  );
}
