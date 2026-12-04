'use client';

import { cn } from 'cn';
import {
  HighlighterIcon,
  MousePointer2Icon,
  RotateCcwIcon,
  LockIcon,
} from 'lucide-react';
import type { Value } from 'platejs';
import { InkPlugin } from 'platejs/ink/react';
import {
  EditorRoot,
  useCreateEditor,
  useEditor,
  useViewStore,
} from 'platejs/react';
import * as React from 'react';

import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import {
  BLACKOUT_MARKER_TOOL,
  BlackoutClientView,
  BlackoutExportPopover,
  BlackoutMarkerController,
  BlackoutPiiButton,
  BlackoutRedactionKit,
  useBlackoutSummary,
} from '@/registry/components/editor/blackout-redaction';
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
import {
  ToolbarButton,
  ToolbarGroup,
} from '@/registry/components/editor/toolbar';

const SHEET_CLASS =
  'mx-auto max-w-2xl px-6 pt-14 pb-24 text-[16px] leading-[1.8] sm:px-12 [&_h2]:mb-1 [&_h2]:text-2xl [&_h2]:font-semibold [&_h2]:tracking-tight [&_h2+p]:mb-7 [&_h2+p]:text-sm [&_h2+p]:text-muted-foreground [&_p]:mb-4';

const paragraph = (
  id: string,
  text: string,
  redacted?: true
): Value[number] => ({
  children: [redacted ? { redacted, text } : { text }],
  id,
  type: 'paragraph',
});

const createInitialValue = (): Value => [
  {
    children: [{ text: 'Offer of Employment — Maya Chen' }],
    id: 'offer-title',
    level: 2,
    type: 'heading',
  },
  paragraph(
    'offer-meta',
    'Meridian Labs, Inc. · San Francisco, CA · December 3, 2026'
  ),
  paragraph(
    'offer-role',
    'We are pleased to offer you the position of Staff Product Engineer on the Core Editor team, reporting to Elena Park (VP of Engineering), with an anticipated start date of January 12, 2027.'
  ),
  paragraph(
    'offer-comp',
    'Your annual base salary will be $285,000, paid semi-monthly, alongside a one-time signing bonus of $45,000 payable on your first payroll cycle. Subject to Board approval, you will receive 140,000 stock options (0.35% fully diluted) vesting over four years.'
  ),
  paragraph(
    'offer-onboarding',
    'To complete onboarding verification, please confirm your personal email maya.chen@proton.me, direct line +1 (415) 555-0192, and tax identifier 194-82-4821 through our encrypted HR portal. Your first payroll wire goes to IBAN DE89 3704 0044 0532 0130 00 once verified.'
  ),
  paragraph(
    'offer-internal',
    'Internal Comp Note: Board approved up to $315,000 base ceiling and accelerated 6-month cliff if candidate pushes back on Series B dilution.',
    true
  ),
  paragraph(
    'offer-counsel',
    'Attorney-Client Privileged: Outside counsel flagged non-compete carve-outs for California hires; remove this note before sending externally.'
  ),
  paragraph(
    'offer-closing',
    'This offer remains open through December 18, 2026. Please sign below to accept and join the team.'
  ),
];

export default function BlackoutRedactionDemo() {
  const [resetKey, setResetKey] = React.useState(0);

  return (
    <BlackoutRedactionEditor
      key={resetKey}
      onReset={() => setResetKey((current) => current + 1)}
    />
  );
}

function BlackoutRedactionEditor({ onReset }: { onReset: () => void }) {
  const editor = useCreateEditor({
    initialValue: createInitialValue(),
    plugins: [...BasicBlocksKit, ...BasicMarksKit, ...BlackoutRedactionKit],
  });

  return (
    <div
      className="flex h-full flex-col bg-background"
      data-slot="blackout-redaction-demo"
    >
      <EditorRoot editor={editor}>
        <BlackoutWorkspace onReset={onReset} />
      </EditorRoot>
    </div>
  );
}

function BlackoutWorkspace({ onReset }: { onReset: () => void }) {
  const editor = useEditor();
  const marking = useViewStore(InkPlugin, (state) => state.tool !== null);
  const [view, setView] = React.useState<'author' | 'client'>('author');
  const [drawn, setDrawn] = React.useState(false);
  const summary = useBlackoutSummary();
  const redactions = summary.redactedSpanCount + summary.droppedBlockCount;

  // Arm the marker on first paint so a pencil, trackpad, mouse, or finger
  // drag blacks out text on first contact.
  React.useEffect(() => {
    const ink = editor.plugin(InkPlugin);

    ink.api.setTool(BLACKOUT_MARKER_TOOL);
    ink.api.setFingerDraws(true);
  }, [editor]);

  const setMarker = (on: boolean) => {
    editor.plugin(InkPlugin).api.setTool(on ? BLACKOUT_MARKER_TOOL : null);
  };

  return (
    <>
      <FixedToolbar className="h-11 justify-start gap-0.5 rounded-none border-b px-1.5 sm:gap-1 sm:px-3">
        <ToolbarGroup>
          <ToolbarButton
            className="gap-1.5 px-1.5 text-xs font-medium sm:px-2"
            disabled={view === 'client'}
            onClick={() => setMarker(true)}
            pressed={marking}
            tooltip="Marker"
          >
            <HighlighterIcon className="size-3.5" />
            <span className="hidden sm:inline">Marker</span>
          </ToolbarButton>
          <ToolbarButton
            className="gap-1.5 px-1.5 text-xs font-medium sm:px-2"
            disabled={view === 'client'}
            onClick={() => setMarker(false)}
            pressed={!marking}
            tooltip="Select · click a bar to unredact"
          >
            <MousePointer2Icon className="size-3.5" />
            <span className="hidden sm:inline">Select</span>
          </ToolbarButton>
        </ToolbarGroup>

        <ToolbarGroup>
          <UndoToolbarButton aria-label="Undo" />
          <RedoToolbarButton
            aria-label="Redo"
            className="hidden sm:inline-flex"
          />
          <BlackoutPiiButton />
        </ToolbarGroup>

        <div className="ms-auto flex shrink-0 items-center gap-0.5 sm:gap-1">
          <div
            aria-label="Document view"
            className="flex items-center rounded-full border bg-muted/60 p-0.5 text-xs font-medium sm:p-1"
            role="group"
          >
            {(['author', 'client'] as const).map((option) => (
              <button
                aria-pressed={view === option}
                className={cn(
                  'inline-flex h-6 items-center gap-1 rounded-full px-2 text-muted-foreground transition-colors sm:gap-1.5 sm:px-2.5',
                  view === option &&
                    'bg-background text-foreground shadow-sm ring-1 ring-border'
                )}
                key={option}
                onClick={() => setView(option)}
                type="button"
              >
                {option === 'author' ? 'Author' : 'Client'}
                {option === 'author' && redactions > 0 && (
                  <span className="hidden rounded-full bg-zinc-950 px-1.5 text-[10px] text-zinc-100 tabular-nums sm:inline-flex dark:bg-zinc-100 dark:text-zinc-900">
                    {redactions}
                  </span>
                )}
              </button>
            ))}
          </div>
          <BlackoutExportPopover />
          <ToolbarButton
            aria-label="Reset draft"
            className="hidden sm:inline-flex"
            onClick={onReset}
            tooltip="Reset draft"
          >
            <RotateCcwIcon />
          </ToolbarButton>
        </div>
      </FixedToolbar>

      <div className="relative min-h-0 min-w-0 flex-1">
        <EditorFrame className="h-full">
          <EditorContainer className="bg-background">
            {view === 'author' ? (
              <>
                <Editor
                  aria-label="Offer letter"
                  className={SHEET_CLASS}
                  variant="none"
                />
                <BlackoutMarkerController onRedact={() => setDrawn(true)} />
              </>
            ) : (
              <BlackoutClientView className={SHEET_CLASS} />
            )}
          </EditorContainer>
        </EditorFrame>

        {view === 'client' ? (
          <span
            aria-live="polite"
            className="pointer-events-none absolute top-3 left-1/2 z-30 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-emerald-500/30 bg-background/95 px-3 py-1 text-xs font-medium whitespace-nowrap text-emerald-700 shadow-sm backdrop-blur-md dark:text-emerald-300"
            data-slot="blackout-status"
          >
            <LockIcon className="size-3.5" />
            Client view · {summary.ok ? '0' : 'some'} sensitive bytes ·{' '}
            {summary.droppedBlockCount}{' '}
            {summary.droppedBlockCount === 1 ? 'block' : 'blocks'} hidden
          </span>
        ) : marking && !drawn ? (
          <span
            className="pointer-events-none absolute top-3 left-1/2 z-30 -translate-x-1/2 rounded-full bg-foreground/90 px-3 py-1 text-xs font-medium whitespace-nowrap text-background shadow-sm"
            data-slot="blackout-status"
          >
            Drag marker across sensitive lines
          </span>
        ) : null}
      </div>
    </>
  );
}
