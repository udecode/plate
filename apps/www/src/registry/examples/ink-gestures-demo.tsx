'use client';

import { cn } from 'cn';
import {
  BadgeHelpIcon,
  RotateCcwIcon,
  SparklesIcon,
  XIcon,
} from 'lucide-react';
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
      children: [{ text: 'Mobile Onboarding Review' }],
      id: 'ink-gestures-h1',
      level: 2,
      type: 'heading',
    },
    {
      children: [
        {
          text: 'First-time users currently face a completely unnecessary five-step account setup before seeing their workspace. Cutting that flow to two screens lifts day-one activation across iOS and web.',
        },
      ],
      id: 'ink-gestures-p1',
      type: 'paragraph',
    },
    {
      children: [
        {
          text: 'Support tickets spike whenever people switch devices mid-setup and lose their invite link. Carrying the session token across email and mobile handoffs removes that drop-off without extra prompts.',
        },
      ],
      id: 'ink-gestures-p2',
      type: 'paragraph',
    },
    {
      children: [
        {
          text: "Before Friday's launch, let's tighten the welcome copy, verify offline sync on iPad, and share the final draft with the design leads.",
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
    name: 'Split',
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
  const [guideOpen, setGuideOpen] = React.useState(true);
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
      <FixedToolbar className="h-11 justify-start gap-1 rounded-none border-b px-2 sm:px-3">
        <ToolbarGroup>
          <DrawToolbarButton />
          <ToolbarButton
            aria-label="Ink gestures"
            className="gap-1.5 px-2 text-xs font-medium"
            onClick={() => setGesturesEnabled((current) => !current)}
            pressed={gesturesEnabled}
            tooltip={
              gesturesEnabled ? 'Switch to freehand ink' : 'Turn on gestures'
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
          <ToolbarButton
            aria-label="Gesture guide"
            onClick={() => setGuideOpen((current) => !current)}
            pressed={guideOpen}
            tooltip="Gesture guide"
          >
            <BadgeHelpIcon />
          </ToolbarButton>
          <ModeToolbarButton />
          <ToolbarButton
            aria-label="Reset draft"
            onClick={handleReset}
            tooltip="Reset draft"
          >
            <RotateCcwIcon />
          </ToolbarButton>
        </div>
      </FixedToolbar>

      <div className="relative min-h-0 min-w-0 flex-1">
        <EditorFrame className="h-full">
          <EditorContainer className="bg-background">
            <Editor
              aria-label="Ink gestures tablet document"
              className="mx-auto max-w-2xl px-6 pt-14 pb-28 text-[17px] leading-[1.85] sm:px-12 sm:pt-10 [&_h2]:mb-3 [&_h2]:text-2xl [&_h2]:font-semibold [&_h2]:tracking-tight [&_p]:mb-4"
              variant="none"
            />
            <InkGesturesController
              enabled={gesturesEnabled}
              onGesture={handleGesture}
            />
          </EditorContainer>
        </EditorFrame>

        <SuggestionReviewBar className="absolute bottom-20 left-1/2 z-40 max-w-[calc(100%-2rem)] -translate-x-1/2 rounded-full border bg-background/95 px-3 py-1.5 shadow-lg backdrop-blur-md" />

        {guideOpen || lastGesture ? (
          <div
            className="pointer-events-auto absolute top-3 right-4 z-30 flex flex-col items-end gap-2"
            data-slot="ink-gesture-guide"
          >
            {lastGesture ? (
              <span
                aria-live="polite"
                className="rounded-full bg-foreground px-3 py-1 text-xs font-medium text-background shadow-lg"
                data-slot="ink-gesture-status"
              >
                {lastGesture.label}
              </span>
            ) : null}
            {guideOpen ? (
              <div className="flex items-center gap-1 rounded-full border bg-background/95 p-1 text-xs shadow-lg backdrop-blur-md">
                {GESTURE_GUIDE.map((item) => {
                  const active = lastGesture?.kind === item.kind;

                  return (
                    <span
                      className={cn(
                        'inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 font-medium transition-colors',
                        active
                          ? 'bg-foreground text-background'
                          : 'text-muted-foreground'
                      )}
                      data-active={active ? 'true' : undefined}
                      data-gesture={item.kind}
                      key={item.kind}
                      title={`${item.name} to ${item.action.toLowerCase()}`}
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
                      {item.name}
                    </span>
                  );
                })}
                <button
                  aria-label="Hide gesture guide"
                  className="inline-flex size-6 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground"
                  onClick={() => setGuideOpen(false)}
                  type="button"
                >
                  <XIcon className="size-3.5" />
                </button>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </>
  );
}
