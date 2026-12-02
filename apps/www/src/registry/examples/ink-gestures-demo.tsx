'use client';

import { cn } from 'cn';
import { RotateCcwIcon, SparklesIcon } from 'lucide-react';
import type { Value } from 'platejs';
import { BaseInkPlugin } from 'platejs/ink';
import { InkPlugin } from 'platejs/ink/react';
import { EditorRoot, useCreateEditor, useEditor } from 'platejs/react';
import * as React from 'react';

import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { DiscussionKit } from '@/registry/components/editor/discussion';
import { DrawToolbarButton } from '@/registry/components/editor/draw-toolbar-button';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { FixedToolbar } from '@/registry/components/editor/fixed-toolbar';
import {
  RedoToolbarButton,
  UndoToolbarButton,
} from '@/registry/components/editor/history-toolbar-button';
import { InkKit } from '@/registry/components/editor/ink';
import {
  type InkGestureEvent,
  InkGesturesController,
} from '@/registry/components/editor/ink-gestures';
import type { InkGestureKind } from '@/registry/components/editor/ink-gestures-engine';
import { ModeToolbarButton } from '@/registry/components/editor/mode-toolbar-button';
import { SuggestionKit } from '@/registry/components/editor/suggestion';
import { SuggestionReviewBar } from '@/registry/components/editor/suggestion-review-bar';
import {
  ToolbarButton,
  ToolbarGroup,
} from '@/registry/components/editor/toolbar';
import {
  UserDirectoryProvider,
  type UserProfile,
} from '@/registry/components/editor/user-directory';

const DEMO_USERS: Readonly<Record<string, UserProfile>> = {
  alice: { id: 'alice', name: 'Alice' },
};

const EDITORIAL_PEN = {
  brush: {
    color: '#d55e00',
    opacity: 1,
    size: 2.5,
  },
  type: 'draw',
} as const;

const createInitialValue = (): Value =>
  [
    {
      children: [{ text: 'Tablet Editing Notes' }],
      id: 'ink-gestures-h1',
      level: 2,
      type: 'heading',
    },
    {
      children: [
        {
          text: 'Plate now ships with a completely unnecessary legacy toolbar by default, so teams can mark up drafts directly on an iPad.',
        },
      ],
      id: 'ink-gestures-p1',
      type: 'paragraph',
    },
    {
      children: [
        {
          text: 'Every stroke stays bound to its words as text reflows. Reviewers can cut filler, split dense paragraphs, and rewrite awkward lines without touching a keyboard.',
        },
      ],
      id: 'ink-gestures-p2',
      type: 'paragraph',
    },
    {
      children: [
        {
          text: 'All gestures run 100% client-side on top of Plate Ink and tracked suggestions, ready to accept or reject in one tap.',
        },
      ],
      id: 'ink-gestures-p3',
      type: 'paragraph',
    },
  ] as Value;

const GESTURE_GUIDE: ReadonlyArray<
  Readonly<{
    action: string;
    icon: React.ReactNode;
    kind: InkGestureKind;
    name: string;
  }>
> = [
  {
    action: 'Delete',
    icon: (
      <svg aria-hidden className="size-3.5" fill="none" viewBox="0 0 18 14">
        <path
          d="M2 9.5 6 3.5l3 7 3.5-7 3.5 6"
          stroke="currentColor"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={1.6}
        />
      </svg>
    ),
    kind: 'scratch-out',
    name: 'Scratch out',
  },
  {
    action: 'Split',
    icon: (
      <svg aria-hidden className="size-3.5" fill="none" viewBox="0 0 14 14">
        <path
          d="M7 1.5v11"
          stroke="currentColor"
          strokeLinecap="round"
          strokeWidth={1.7}
        />
      </svg>
    ),
    kind: 'split',
    name: 'Vertical line',
  },
  {
    action: 'Edit',
    icon: (
      <svg aria-hidden className="size-3.5" fill="none" viewBox="0 0 18 14">
        <ellipse
          cx={9}
          cy={7}
          rx={7}
          ry={4.5}
          stroke="currentColor"
          strokeWidth={1.6}
        />
      </svg>
    ),
    kind: 'circle',
    name: 'Circle',
  },
];

export default function InkGesturesDemo() {
  const [resetKey, setResetKey] = React.useState(0);

  return (
    <InkGesturesDemoEditor
      key={resetKey}
      onReset={() => setResetKey((current) => current + 1)}
    />
  );
}

function InkGesturesDemoEditor({ onReset }: { onReset: () => void }) {
  const editor = useCreateEditor({
    initialValue: createInitialValue(),
    plugins: [
      ...BasicBlocksKit,
      ...BasicMarksKit,
      ...SuggestionKit,
      ...DiscussionKit,
      ...InkKit,
    ],
    userId: 'alice',
  });

  return (
    <div
      className="flex h-full flex-col bg-background"
      data-slot="ink-gestures-demo"
    >
      <UserDirectoryProvider initialUsers={DEMO_USERS}>
        <EditorRoot authored={{ intent: 'propose' }} editor={editor}>
          <InkGesturesDemoWorkspace onReset={onReset} />
        </EditorRoot>
      </UserDirectoryProvider>
    </div>
  );
}

function InkGesturesDemoWorkspace({ onReset }: { onReset: () => void }) {
  const editor = useEditor();
  const [gesturesEnabled, setGesturesEnabled] = React.useState(true);
  const [lastGesture, setLastGesture] = React.useState<InkGestureEvent | null>(
    null
  );
  const clearTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(
    null
  );

  // Start with the editorial pen active on the mounted view so Apple Pencil,
  // trackpad, or mouse strokes work on the first contact with zero mode switch.
  React.useEffect(() => {
    editor.plugin(InkPlugin).api.setTool(EDITORIAL_PEN);
  }, [editor]);

  React.useEffect(
    () => () => {
      if (clearTimerRef.current) clearTimeout(clearTimerRef.current);
    },
    []
  );

  const handleGesture = React.useCallback((event: InkGestureEvent) => {
    setLastGesture(event);
    if (clearTimerRef.current) clearTimeout(clearTimerRef.current);
    clearTimerRef.current = setTimeout(() => {
      clearTimerRef.current = null;
      setLastGesture(null);
    }, 2400);
  }, []);

  const handleReset = () => {
    const markIds = editor
      .plugin(BaseInkPlugin)
      .read.marks()
      .map((mark) => mark.id);

    if (markIds.length > 0) {
      editor.update((tx) => {
        tx.plugin(BaseInkPlugin).remove(markIds);
      });
    }
    onReset();
  };

  return (
    <>
      <FixedToolbar className="justify-start gap-1 rounded-none border-b px-2 sm:px-3">
        <ToolbarGroup>
          <DrawToolbarButton />
          <ToolbarButton
            aria-label="Ink gestures"
            className="gap-1.5 px-2 text-xs font-medium"
            onClick={() => setGesturesEnabled((current) => !current)}
            pressed={gesturesEnabled}
            tooltip={
              gesturesEnabled
                ? 'Ink gestures active (click for freehand ink)'
                : 'Freehand ink mode (click to enable gestures)'
            }
          >
            <SparklesIcon className="size-3.5" />
            <span>Gestures</span>
          </ToolbarButton>
        </ToolbarGroup>

        <ToolbarGroup>
          <UndoToolbarButton aria-label="Undo" />
          <RedoToolbarButton aria-label="Redo" />
        </ToolbarGroup>

        <div className="ms-auto flex items-center gap-1">
          <ModeToolbarButton />
          <ToolbarButton
            aria-label="Reset draft"
            className="gap-1 px-2 text-xs"
            onClick={handleReset}
            tooltip="Reset draft"
          >
            <RotateCcwIcon className="size-3.5" />
            <span className="hidden sm:inline">Reset</span>
          </ToolbarButton>
        </div>
      </FixedToolbar>

      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/35 px-3 py-1.5 text-xs"
        data-slot="ink-gesture-strip"
      >
        <div className="flex flex-wrap items-center gap-1.5">
          {GESTURE_GUIDE.map((item) => {
            const active = lastGesture?.kind === item.kind;

            return (
              <span
                className={cn(
                  'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 transition-colors',
                  active
                    ? 'border-foreground/30 bg-foreground text-background'
                    : 'border-border/70 bg-background/90 text-muted-foreground'
                )}
                data-active={active ? 'true' : undefined}
                data-gesture={item.kind}
                key={item.kind}
              >
                <span
                  className={cn(
                    active
                      ? 'text-background'
                      : item.kind === 'scratch-out'
                        ? 'text-[#d55e00]'
                        : item.kind === 'split'
                          ? 'text-[#0072b2]'
                          : 'text-violet-600 dark:text-violet-400'
                  )}
                >
                  {item.icon}
                </span>
                <span className="font-medium text-current">{item.name}</span>
                <span className="opacity-65">→ {item.action}</span>
              </span>
            );
          })}
        </div>

        {lastGesture ? (
          <span
            aria-live="polite"
            className="inline-flex items-center gap-1.5 rounded-full bg-foreground/8 px-2.5 py-0.5 font-medium text-foreground"
            data-slot="ink-gesture-status"
          >
            {lastGesture.label}
          </span>
        ) : (
          <span className="hidden text-muted-foreground md:inline">
            Draw with Apple Pencil or mouse · zero server
          </span>
        )}
      </div>

      <SuggestionReviewBar />

      <EditorFrame className="min-h-0 min-w-0 flex-1">
        <EditorContainer className="bg-background">
          <Editor
            aria-label="Ink gestures tablet document"
            className="mx-auto max-w-2xl px-6 pt-8 pb-28 text-[17px] leading-[1.85] sm:px-12 sm:pt-10 [&_h2]:mb-3 [&_h2]:text-2xl [&_h2]:font-semibold [&_h2]:tracking-tight [&_p]:mb-4"
            variant="none"
          />
          <InkGesturesController
            enabled={gesturesEnabled}
            onGesture={handleGesture}
          />
        </EditorContainer>
      </EditorFrame>
    </>
  );
}
