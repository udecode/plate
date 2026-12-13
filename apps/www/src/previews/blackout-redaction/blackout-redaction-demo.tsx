'use client';

import { cn } from 'cn';
import {
  HighlighterIcon,
  LockIcon,
  MousePointer2Icon,
  RotateCcwIcon,
  ScanIcon,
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

import {
  BLACKOUT_MARKER_TOOL,
  BlackoutClientView,
  BlackoutExportPopover,
  BlackoutMarkerController,
  BlackoutPiiPanel,
  BlackoutRedactionKit,
  BlackoutScanHighlightPlugin,
  useBlackoutPiiScan,
  useBlackoutSummary,
} from './blackout-redaction';

const SHEET_CLASS =
  'mx-auto max-w-2xl px-5 pt-12 pb-16 text-[15px] leading-[1.65] sm:px-12 sm:pt-14 sm:pb-24 sm:text-[16px] sm:leading-[1.8] [&_h2]:mt-0 [&_h2]:mb-1 [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:tracking-tight sm:[&_h2]:text-2xl [&_h2+*]:mb-4 [&_h2+*]:text-sm [&_h2+*]:text-muted-foreground sm:[&_h2+*]:mb-6 [&_h2~*+*]:mb-2.5 sm:[&_h2~*+*]:mb-3.5 [&_[data-slate-node="text"]:not(:only-child)_[data-redacted="true"]]:mx-0.5';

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
    'Meridian\u00A0Labs · San\u00A0Francisco,\u00A0CA · Dec\u00A03,\u00A02026'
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
    'offer-internal',
    'Internal Comp Note: Board approved up to $315,000 base ceiling and accelerated 6-month cliff if candidate pushes back on Series B dilution.',
    true
  ),
  paragraph(
    'offer-onboarding',
    'To complete onboarding verification, please confirm your personal email maya.chen@proton.me, direct line +1 (415) 555-0192, and tax identifier 194-82-4821 through our encrypted HR portal. Your first payroll wire goes to IBAN DE89 3704 0044 0532 0130 00 once verified.'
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
  const [interacted, setInteracted] = React.useState(false);
  const [scanOpen, setScanOpen] = React.useState(false);
  const [hoveredSpanId, setHoveredSpanId] = React.useState<string | null>(null);
  const scan = useBlackoutPiiScan();
  const summary = useBlackoutSummary();
  const redactions = summary.redactedSpanCount + summary.droppedBlockCount;
  const showingScan = scanOpen && view === 'author';

  // Arm the marker on first paint so a pencil, trackpad, mouse, or finger
  // drag blacks out text on first contact.
  React.useEffect(() => {
    const ink = editor.plugin(InkPlugin);

    ink.api.setTool(BLACKOUT_MARKER_TOOL);
    ink.api.setFingerDraws(true);
  }, [editor]);

  React.useEffect(() => {
    editor
      .plugin(BlackoutScanHighlightPlugin)
      .api.setHighlight(showingScan, scan.active, hoveredSpanId);
  }, [editor, hoveredSpanId, scan.active, showingScan]);

  const setMarker = (on: boolean) => {
    editor.plugin(InkPlugin).api.setTool(on ? BLACKOUT_MARKER_TOOL : null);
  };

  return (
    <>
      <FixedToolbar className="h-12 justify-start gap-0.5 rounded-none border-b px-1.5 sm:h-11 sm:gap-1 sm:px-3">
        <fieldset className="contents" disabled={view === 'client'}>
          <ToolbarGroup>
            <ToolbarButton
              className="size-10 gap-1.5 p-0 text-xs font-medium sm:h-7 sm:w-auto sm:px-2"
              disabled={view === 'client'}
              onClick={() => setMarker(true)}
              pressed={view === 'author' && marking}
              tooltip="Marker"
            >
              <HighlighterIcon className="size-3.5" />
              <span className="hidden sm:inline">Marker</span>
            </ToolbarButton>
            <ToolbarButton
              className="size-10 gap-1.5 p-0 text-xs font-medium sm:h-7 sm:w-auto sm:px-2"
              disabled={view === 'client'}
              onClick={() => setMarker(false)}
              pressed={view === 'author' && !marking}
              tooltip="Select · click a bar to unredact"
            >
              <MousePointer2Icon className="size-3.5" />
              <span className="hidden sm:inline">Select</span>
            </ToolbarButton>
          </ToolbarGroup>

          <ToolbarGroup>
            <UndoToolbarButton
              aria-label="Undo"
              className="hidden sm:inline-flex"
            />
            <RedoToolbarButton
              aria-label="Redo"
              className="hidden sm:inline-flex"
            />
            <ToolbarButton
              aria-expanded={showingScan}
              aria-label="Scan for PII & privilege"
              className="h-10 gap-1.5 px-2.5 text-xs font-medium sm:h-7 sm:px-2"
              disabled={view === 'client'}
              onClick={() => setScanOpen((open) => !open)}
              pressed={showingScan}
            >
              <ScanIcon className="size-3.5" />
              <span className="hidden md:inline">Scan PII & privilege</span>
              <span className="md:hidden">Scan</span>
              {scan.active.length > 0 && (
                <span className="rounded-full bg-amber-500/15 px-1.5 text-xs font-semibold text-amber-700 tabular-nums dark:text-amber-300">
                  {scan.active.length}
                </span>
              )}
            </ToolbarButton>
          </ToolbarGroup>
        </fieldset>

        <div className="ms-auto flex shrink-0 items-center gap-1 sm:gap-2">
          <span
            className="hidden min-w-[4.75rem] text-right text-xs text-muted-foreground tabular-nums md:inline"
            data-slot="blackout-redaction-count"
          >
            {redactions} redacted
          </span>
          <div
            aria-label="Document view"
            className="flex h-10 items-center rounded-md border bg-muted/60 p-0.5 text-xs font-medium sm:h-7"
            role="group"
          >
            {(['author', 'client'] as const).map((option) => (
              <button
                aria-pressed={view === option}
                className={cn(
                  'inline-flex h-full items-center rounded-[calc(var(--radius-md)-2px)] px-2.5 text-muted-foreground transition-colors',
                  view === option &&
                    'bg-background text-foreground shadow-xs ring-1 ring-border/70'
                )}
                key={option}
                onClick={() => {
                  setView(option);
                  if (option === 'client') {
                    setScanOpen(false);
                    setHoveredSpanId(null);
                  }
                }}
                type="button"
              >
                {option === 'author' ? 'Author' : 'Client'}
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

      <div className="relative flex min-h-0 min-w-0 flex-1">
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
                  <BlackoutMarkerController
                    onRedact={() => setInteracted(true)}
                  />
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
          ) : marking && !interacted && !showingScan ? (
            <span
              className="pointer-events-none absolute top-3 left-1/2 z-30 -translate-x-1/2 rounded-full bg-foreground/90 px-3 py-1 text-xs font-medium whitespace-nowrap text-background shadow-sm"
              data-slot="blackout-status"
            >
              <span className="hidden sm:inline">
                Drag marker across sensitive lines
              </span>
              <span className="sm:hidden">Tap Scan to find PII</span>
            </span>
          ) : null}
        </div>

        {showingScan && (
          <BlackoutPiiPanel
            className="absolute inset-x-3 top-3 z-40 max-h-[calc(100%-1.5rem)] rounded-lg border bg-popover shadow-lg lg:static lg:inset-auto lg:z-auto lg:max-h-none lg:w-80 lg:shrink-0 lg:rounded-none lg:border-0 lg:border-l lg:bg-background lg:shadow-none"
            onClose={() => {
              setScanOpen(false);
              setHoveredSpanId(null);
            }}
            onHoverSpan={setHoveredSpanId}
            onRedact={() => setInteracted(true)}
            scan={scan}
          />
        )}
      </div>
    </>
  );
}
