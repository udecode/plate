'use client';

import { cn } from 'cn';
import {
  HighlighterIcon,
  LockIcon,
  MousePointer2Icon,
  RotateCcwIcon,
  ScanIcon,
} from 'lucide-react';
import {
  createEditor,
  findEventRange,
  getPluginStore,
  selectionGet,
  valueGet,
} from 'platejs';
import { inkCopy, inkMarks } from 'platejs/labs/ink';
import {
  InkPlugin,
  inkSetFingerDraws,
  inkSetTool,
} from 'platejs/labs/ink/react';
import {
  EditorRoot,
  useCreateEditor,
  useEditor,
  useEditorHistory,
  useEditorSelector,
  useViewStore,
} from 'platejs/react';
import * as React from 'react';

import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { EditorStatic } from '@/registry/components/editor/editor-shell';
import { FixedToolbar } from '@/registry/components/editor/fixed-toolbar';
import {
  RedoToolbarButton,
  UndoToolbarButton,
} from '@/registry/components/editor/history-toolbar-button';
import {
  ToolbarButton,
  ToolbarGroup,
} from '@/registry/components/editor/toolbar';

import { plural } from '../preview-utils';
import { BlackoutExportPopover, TOOL_CLASS } from './blackout-redaction-export';
import {
  BlackoutKit,
  ClientCopyKit,
  createOfferLetter,
  ScanHighlightPlugin,
} from './blackout-redaction-kit';
import {
  applyBlackoutTargets,
  clearRedactionAt,
  findLeakedTokens,
  projectClientDocument,
  redactSpans,
  resolveBlackoutTargets,
} from './blackout-redaction-model';
import { BlackoutScanPanel } from './blackout-redaction-panel';
import { scanSensitiveSpans } from './blackout-redaction-scan';

const BLACKOUT_MARKER = {
  brush: { color: '#111111', opacity: 0.88, size: 18 },
  type: 'draw',
} as const;

const SHEET_CLASS =
  'mx-auto max-w-2xl px-5 pt-12 pb-16 text-[15px] leading-[1.65] sm:px-12 sm:pt-14 sm:pb-24 sm:text-[16px] sm:leading-[1.8] [&_h2]:mt-0 [&_h2]:mb-1 [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:tracking-tight sm:[&_h2]:text-2xl [&_h2+*]:mb-4 [&_h2+*]:text-sm [&_h2+*]:text-muted-foreground sm:[&_h2+*]:mb-6 [&_h2~*+*]:mb-2.5 sm:[&_h2~*+*]:mb-3.5 [&_[data-slate-node="text"]:not(:only-child)_[data-redacted="true"]]:mx-0.5';

const STATUS_CLASS =
  'pointer-events-none absolute top-3 left-1/2 z-30 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium whitespace-nowrap shadow-sm';

export function BlackoutRedactionDemo() {
  const [draft, setDraft] = React.useState(0);

  return (
    <BlackoutEditor
      key={draft}
      onReset={() => setDraft((current) => current + 1)}
    />
  );
}

function BlackoutEditor({ onReset }: { onReset: () => void }) {
  const editor = useCreateEditor({
    initialValue: createOfferLetter(),
    plugins: BlackoutKit,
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
  const value = useEditorSelector((current) => valueGet(current), {
    dependsOn: 'document',
  });
  const marking = useViewStore(InkPlugin, (state) => state.tool !== null);
  const { canUndo } = useEditorHistory();
  const [authoring, setAuthoring] = React.useState(true);
  const [scanOpen, setScanOpen] = React.useState(false);
  const [dismissed, setDismissed] = React.useState<ReadonlySet<string>>(
    new Set()
  );
  const [clientEditor] = React.useState(() =>
    createEditor({ plugins: ClientCopyKit })
  );

  const scanning = scanOpen && authoring;
  const projection = React.useMemo(() => projectClientDocument(value), [value]);
  const proposals = React.useMemo(
    () =>
      scanSensitiveSpans(value).sort(
        (a, b) =>
          Number(b.highRisk) - Number(a.highRisk) ||
          Number(b.wholeBlock) - Number(a.wholeBlock)
      ),
    [value]
  );
  const findings = React.useMemo(
    () => proposals.filter((span) => !dismissed.has(span.id)),
    [dismissed, proposals]
  );
  const leaked = findLeakedTokens(value, projection.document).length;
  const exposure = leaked
    ? `${plural(leaked, 'redacted word')} still visible`
    : findings.length > 0
      ? `${plural(findings.length, 'finding')} still visible`
      : null;

  const convertStroke = React.useEffectEvent(() => {
    const [mark] = inkMarks(editor);
    if (!mark) return;

    const targets = resolveBlackoutTargets(mark, (id) => inkCopy(editor, id));
    queueMicrotask(() => applyBlackoutTargets(editor, mark.id, targets));
  });

  // Arm the marker on first paint so a drag blacks out text on first contact,
  // and turn each committed stroke directly into redacted marks.
  React.useEffect(() => {
    inkSetTool(editor, BLACKOUT_MARKER);
    inkSetFingerDraws(editor, true);
    return editor.subscribeCommit(convertStroke);
  }, [editor]);

  React.useEffect(() => {
    getPluginStore(editor, ScanHighlightPlugin).set({
      activeId: null,
      spans: scanning ? findings : [],
    });
  }, [editor, findings, scanning]);

  const handleEditorClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (
      !authoring ||
      marking ||
      !(event.target instanceof Element) ||
      !event.target.closest('[data-redacted="true"]')
    ) {
      return;
    }
    const selection = selectionGet(editor);
    const paths = [
      findEventRange(editor, event.nativeEvent)?.anchor.path,
      selection?.kind === 'text' ? selection.anchor.path : undefined,
    ];
    paths.some((path) => path && clearRedactionAt(editor, path));
  };

  return (
    <>
      <FixedToolbar className="h-12 justify-start gap-0.5 rounded-none border-b px-1.5 sm:h-11 sm:gap-1 sm:px-3">
        <fieldset className="contents" disabled={!authoring}>
          <ToolbarGroup>
            <ToolbarButton
              className={TOOL_CLASS}
              disabled={!authoring}
              onClick={() => inkSetTool(editor, BLACKOUT_MARKER)}
              pressed={authoring && marking}
              tooltip="Marker"
            >
              <HighlighterIcon className="size-3.5" />
              <span className="hidden sm:inline">Marker</span>
            </ToolbarButton>
            <ToolbarButton
              className={TOOL_CLASS}
              disabled={!authoring}
              onClick={() => inkSetTool(editor, null)}
              pressed={authoring && !marking}
              tooltip="Select · click a bar to unredact"
            >
              <MousePointer2Icon className="size-3.5" />
              <span className="hidden sm:inline">Select</span>
            </ToolbarButton>
          </ToolbarGroup>

          <ToolbarGroup>
            <UndoToolbarButton
              aria-label="Undo"
              className="max-sm:h-10 max-sm:w-9"
              disabled={!authoring}
            />
            <RedoToolbarButton
              aria-label="Redo"
              className="hidden sm:inline-flex"
              disabled={!authoring}
            />
            <ToolbarButton
              aria-expanded={scanning}
              aria-label="Scan for PII & privilege"
              className="h-10 gap-1.5 px-2 text-xs font-medium sm:h-7"
              disabled={!authoring}
              onClick={() => setScanOpen((open) => !open)}
              pressed={scanning}
            >
              <ScanIcon className="size-3.5" />
              <span className="hidden md:inline">Scan PII & privilege</span>
              <span className="md:hidden">Scan</span>
              {findings.length > 0 && (
                <span className="rounded-full bg-amber-500/15 px-1.5 font-semibold text-amber-700 tabular-nums dark:text-amber-300">
                  {findings.length}
                </span>
              )}
            </ToolbarButton>
          </ToolbarGroup>
        </fieldset>

        <div className="ms-auto flex shrink-0 items-center gap-1 sm:gap-2">
          <span
            className="hidden text-xs text-muted-foreground tabular-nums md:inline"
            data-slot="blackout-redaction-count"
          >
            {projection.redactedSpanCount + projection.droppedBlockCount}{' '}
            redacted
          </span>
          <div
            aria-label="Document view"
            className="flex h-10 items-center rounded-md border bg-muted/60 p-0.5 text-xs font-medium sm:h-7"
            role="group"
          >
            {['Author', 'Client'].map((option) => (
              <button
                aria-pressed={authoring === (option === 'Author')}
                className="inline-flex h-full items-center rounded-[calc(var(--radius-md)-2px)] px-2 text-muted-foreground transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs sm:px-2.5"
                key={option}
                onClick={() => setAuthoring(option === 'Author')}
                type="button"
              >
                {option}
              </button>
            ))}
          </div>
          <BlackoutExportPopover exposure={exposure} projection={projection} />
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

      <div className="flex min-h-0 min-w-0 flex-1 flex-col lg:flex-row">
        <div className="relative min-h-0 min-w-0 flex-1">
          <EditorFrame className="h-full">
            <EditorContainer
              className="bg-background"
              onClick={handleEditorClick}
            >
              {authoring ? (
                <Editor
                  aria-label="Offer letter"
                  className={cn(
                    SHEET_CLASS,
                    !marking && '[&_[data-redacted="true"]]:cursor-pointer'
                  )}
                  variant="none"
                />
              ) : (
                <EditorStatic
                  className={SHEET_CLASS}
                  data-slot="blackout-client-view"
                  document={projection.document}
                  editor={clientEditor}
                  variant="none"
                />
              )}
            </EditorContainer>
          </EditorFrame>

          {authoring ? (
            marking &&
            !canUndo &&
            !scanning && (
              <span
                className={cn(STATUS_CLASS, 'bg-foreground/90 text-background')}
                data-slot="blackout-status"
              >
                <span className="hidden sm:inline">
                  Drag marker across sensitive lines
                </span>
                <span className="sm:hidden">Tap Scan to find PII</span>
              </span>
            )
          ) : (
            <span
              aria-live="polite"
              className={cn(
                STATUS_CLASS,
                'border bg-background/95 backdrop-blur-md',
                exposure
                  ? 'border-amber-500/40 text-amber-700 dark:text-amber-300'
                  : 'border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
              )}
              data-slot="blackout-status"
            >
              <LockIcon className="size-3.5" />
              {exposure ?? '0 sensitive bytes'} ·{' '}
              {plural(projection.droppedBlockCount, 'block')} hidden
            </span>
          )}
        </div>

        {scanning && (
          <BlackoutScanPanel
            dismissedCount={proposals.length - findings.length}
            findings={findings}
            onActivate={(activeId) =>
              getPluginStore(editor, ScanHighlightPlugin).set({ activeId })
            }
            onClose={() => setScanOpen(false)}
            onDismiss={(id) =>
              setDismissed((current) => new Set(current).add(id))
            }
            onRedact={(spans) => redactSpans(editor, spans)}
            onRestore={() => setDismissed(new Set())}
          />
        )}
      </div>
    </>
  );
}
