'use client';
import { cn } from 'cn';
import { ArrowDownIcon, Code2Icon, PauseIcon, PlayIcon } from 'lucide-react';
import {
  createEditor,
  FootnotePlugin as CoreFootnotePlugin,
  FootnotePlugin,
} from 'platejs';
import { markdownStream } from 'platejs/markdown';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import { useMemo, useState } from 'react';

import { Button } from '@/components/ui/button';
import { AlignKit } from '@/registry/components/editor/align';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { CalloutKit } from '@/registry/components/editor/callout';
import { CodeBlockKit } from '@/registry/components/editor/code-block';
import { ColumnKit } from '@/registry/components/editor/column';
import { DateKit } from '@/registry/components/editor/date';
import { DetailsKit } from '@/registry/components/editor/details';
import { DndKit } from '@/registry/components/editor/dnd';
import {
  Editor,
  EditorContainer,
  EditorFrame,
  EditorView,
} from '@/registry/components/editor/editor';
import { FontKit } from '@/registry/components/editor/font';
import { FootnoteKit } from '@/registry/components/editor/footnote';
import { LineHeightKit } from '@/registry/components/editor/line-height';
import { LinkKit } from '@/registry/components/editor/link';
import { ListKit } from '@/registry/components/editor/list';
import { MarkdownKit } from '@/registry/components/editor/markdown';
import { MathKit } from '@/registry/components/editor/math';
import { MediaKit } from '@/registry/components/editor/media';
import { MentionKit } from '@/registry/components/editor/mention';
import { BaseEditorKit } from '@/registry/components/editor/plugins-static';
import { TableKit } from '@/registry/components/editor/table';
import { TocKit } from '@/registry/components/editor/toc';

import { OptionSelect, StreamInspector } from './markdown-streaming-inspector';
import {
  initialBrief,
  statusLabels,
  useMarkdownStreamPlayer,
  useStreamFollow,
} from './values/markdown-streaming-value';

// The editable preview holds streamed content only, like the static one. AI
// and suggestions record every node write as an authored change, so a preview
// editor with them could only replace its whole value. Columns, media and
// tables render drag handles, which need DndKit.
const PreviewKit = [
  ...DndKit,
  ...BasicBlocksKit,
  ...CodeBlockKit,
  ...TableKit,
  ...DetailsKit,
  ...TocKit,
  ...MediaKit,
  ...CalloutKit,
  ...ColumnKit,
  ...MathKit,
  ...DateKit,
  ...LinkKit,
  ...MentionKit,
  ...FootnoteKit,
  FootnotePlugin.configure({
    initialState: { numbering: 'literal' },
  }),
  ...BasicMarksKit,
  ...FontKit,
  ...ListKit,
  ...AlignKit,
  ...LineHeightKit,
  ...MarkdownKit,
] as const;

// Narrow widths keep only the status dot, so the toolbar stays on one row.
const pill =
  'inline-flex shrink-0 items-center gap-1.5 text-xs font-medium text-muted-foreground data-[state=finished]:text-emerald-700 data-[state=streaming]:text-foreground dark:data-[state=finished]:text-emerald-400 @md:h-7 @md:rounded-full @md:border @md:border-input @md:bg-background @md:px-2.5 @md:data-[state=finished]:border-emerald-500/30 @md:data-[state=finished]:bg-emerald-500/10';

export default function MarkdownStreamingDemo() {
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const initialValue = useMemo(() => {
    const seed = createEditor({ plugins: PreviewKit });
    let doc: ReturnType<typeof initialBrief>;
    try {
      doc = initialBrief(markdownStream(seed));
    } finally {
      seed.destroy();
    }
    return doc;
  }, []);
  const editor = useCreateEditor(
    {
      plugins: PreviewKit,
      initialValue,
    },
    []
  );
  const editorStatic = useCreateEditor(
    {
      plugins: [
        ...BaseEditorKit,
        CoreFootnotePlugin.configure({
          initialState: { numbering: 'literal' },
        }),
      ],
    },
    []
  );
  const player = useMarkdownStreamPlayer({
    editor,
    openStream: (mode) =>
      markdownStream(mode === 'static' ? editorStatic : editor),
  });
  const { chunks, output, position, status } = player;
  const { away, outputRef, scrollToEnd } = useStreamFollow(output.status);
  const canvasClass = cn(
    'pt-5 pb-12 sm:pt-6 sm:pb-16',
    inspectorOpen && 'sm:ps-6 sm:pe-6'
  );
  // Rendering reads every block's decorations, so the static output renders
  // only for a new parse, not for chunk arrivals or each parse's urgent pass.
  const staticOutput = useMemo(
    () => (
      <EditorView
        className={cn('h-full overflow-y-auto', canvasClass)}
        document={output.document}
        editor={editorStatic}
      />
    ),
    [canvasClass, editorStatic, output.document]
  );

  const active = status === 'streaming' || status === 'paused';
  const done = status === 'finished' || status === 'stopped';
  const play =
    status === 'streaming'
      ? { icon: <PauseIcon />, label: 'Pause', name: 'Pause streaming' }
      : status === 'paused'
        ? { icon: <PlayIcon />, label: 'Resume', name: 'Resume streaming' }
        : {
            icon: <PlayIcon />,
            label: done ? 'Replay' : 'Stream',
            name: 'Start streaming',
          };

  return (
    <div
      className="@container mx-auto w-full max-w-4xl p-3 in-data-[inline-preview]:max-w-none in-data-[inline-preview]:p-0 sm:p-4 in-data-[inline-preview]:sm:p-0"
      data-slot="markdown-streaming-demo"
    >
      <div className="overflow-hidden rounded-xl border bg-background shadow-xs in-data-[inline-preview]:rounded-none in-data-[inline-preview]:border-0 in-data-[inline-preview]:shadow-none">
        <div className="relative flex flex-wrap items-center gap-2 border-b bg-muted/30 px-3 py-2">
          <OptionSelect
            aria-label="Scenario"
            className="min-w-0 flex-1 bg-background @md:w-48 @md:flex-none"
            options={player.scenarioOptions}
            value={player.scenario}
            onChange={player.selectScenario}
          />
          <span
            aria-live="polite"
            className={pill}
            data-state={output.status}
            data-stream-status={output.status}
          >
            <span
              aria-hidden="true"
              className={cn(
                'size-2 rounded-full bg-muted-foreground/50 @md:size-1.5',
                output.status === 'streaming' && 'animate-pulse bg-primary',
                output.status === 'finished' && 'bg-emerald-500'
              )}
            />
            <span className="sr-only @md:not-sr-only">
              {statusLabels[output.status]}
            </span>
          </span>
          {output.error && (
            <span
              className="order-last basis-full truncate text-xs text-destructive @md:order-none @md:max-w-48 @md:basis-auto"
              data-stream-error=""
              title={output.error}
            >
              {output.error}
            </span>
          )}

          <div className="ms-auto flex items-center gap-2">
            <Button
              aria-expanded={inspectorOpen}
              aria-label="Inspect"
              className={cn(!inspectorOpen && 'text-muted-foreground')}
              size="sm"
              variant={inspectorOpen ? 'secondary' : 'ghost'}
              onClick={() => setInspectorOpen((open) => !open)}
            >
              <Code2Icon />
              <span className="hidden @sm:inline">Inspect</span>
            </Button>
            <Button
              aria-label={play.name}
              className="rounded-full px-3.5"
              size="sm"
              onClick={player.togglePlay}
            >
              {play.icon}
              {play.label}
            </Button>
          </div>

          {active && (
            <div
              aria-hidden="true"
              className="absolute bottom-0 left-0 h-0.5 translate-y-px bg-primary transition-[width] duration-75 ease-linear"
              style={{ width: `${(position / (chunks.length || 1)) * 100}%` }}
            />
          )}
        </div>

        <div
          className={cn(
            'grid h-[calc(100dvh-8.25rem)] max-h-[720px] min-h-[460px] grid-cols-[minmax(0,1fr)] in-data-[inline-preview]:h-[500px] sm:h-[520px] in-data-[inline-preview]:sm:h-[500px]',
            inspectorOpen
              ? 'grid-rows-[minmax(0,1fr)_minmax(0,1fr)] @2xl:grid-cols-[minmax(0,1fr)_22rem] @2xl:grid-rows-[minmax(0,1fr)]'
              : 'grid-rows-[minmax(0,1fr)]'
          )}
        >
          <div className="relative min-h-0 min-w-0">
            <div
              ref={outputRef}
              className="h-full [&_[data-editor-streaming-end]]:after:ms-1 [&_[data-editor-streaming-end]]:after:inline-block [&_[data-editor-streaming-end]]:after:size-2 [&_[data-editor-streaming-end]]:after:animate-pulse [&_[data-editor-streaming-end]]:after:rounded-full [&_[data-editor-streaming-end]]:after:bg-primary [&_[data-editor-streaming-end]]:after:align-middle [&_[data-editor-streaming-end]]:after:content-[''] max-sm:[&_[data-slot=column][data-stream-empty]]:hidden [&_[data-slot=column][data-stream-empty]_.border-dashed]:border-transparent [&_[data-widget-key]:has(+_[data-widget-key]_[data-stream-empty])_[data-editor-column-divider]]:hidden [&_h2]:mt-0"
              data-stream-output=""
            >
              {player.preview === 'static' ? (
                staticOutput
              ) : (
                <EditorRoot editor={editor}>
                  <EditorFrame className="h-full">
                    <EditorContainer>
                      <Editor
                        variant="demo"
                        className={canvasClass}
                        placeholder="Press Stream to generate a response"
                        spellCheck={false}
                      />
                    </EditorContainer>
                  </EditorFrame>
                </EditorRoot>
              )}
            </div>
            {output.status === 'streaming' && away && (
              <div className="pointer-events-none absolute inset-x-0 bottom-0 flex justify-center bg-linear-to-t from-background via-background/90 to-transparent pt-6 pb-3">
                <Button
                  aria-label="Scroll to bottom"
                  className="pointer-events-auto rounded-full"
                  size="icon-sm"
                  variant="outline"
                  onClick={scrollToEnd}
                >
                  <ArrowDownIcon />
                </Button>
              </div>
            )}
          </div>

          {inspectorOpen && <StreamInspector player={player} />}
        </div>
      </div>
    </div>
  );
}
