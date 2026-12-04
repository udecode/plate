'use client';

import { RotateCcwIcon, Undo2Icon } from 'lucide-react';
import {
  EditorRoot,
  useCreateEditor,
  useEditor,
  useEditorHistory,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import {
  SketchByokPopover,
  SketchLiveSyncBadge,
  SketchToBlockKit,
  SketchToBlockProvider,
} from '@/registry/components/editor/sketch-to-block';
import {
  createSeededSketchBoardValue,
  type SketchBoardPresetId,
} from '@/registry/components/editor/sketch-to-block-engine';

const PRESETS: ReadonlyArray<
  Readonly<{ id: SketchBoardPresetId; label: string }>
> = [
  { id: 'pricing', label: 'Pricing' },
  { id: 'tracker', label: 'Tracker' },
];

export default function SketchToBlockDemo() {
  const [preset, setPreset] = React.useState<SketchBoardPresetId>('pricing');
  const [resetKey, setResetKey] = React.useState(0);

  return (
    <SketchSession
      key={`${preset}-${resetKey}`}
      preset={preset}
      onPreset={setPreset}
      onReset={() => setResetKey((current) => current + 1)}
    />
  );
}

function SketchHeader({
  preset,
  onPreset,
  onReset,
}: {
  preset: SketchBoardPresetId;
  onPreset: (preset: SketchBoardPresetId) => void;
  onReset: () => void;
}) {
  const editor = useEditor();
  const { canUndo } = useEditorHistory({ editor });

  return (
    <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b bg-background/95 px-2.5 backdrop-blur-xs sm:px-4">
      <div className="flex min-w-0 items-center gap-1.5 sm:gap-2.5">
        <span className="truncate text-sm font-semibold tracking-tight">
          Sketch to Block
        </span>
        <div
          aria-label="Sketch preset"
          className="inline-flex rounded-full border bg-muted/60 p-0.5"
          role="group"
        >
          {PRESETS.map((item) => (
            <button
              key={item.id}
              aria-pressed={preset === item.id}
              className="h-6 rounded-full px-2.5 text-xs font-medium text-muted-foreground transition-colors aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs"
              type="button"
              onClick={() => onPreset(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
        <SketchLiveSyncBadge />
      </div>

      <div className="flex shrink-0 items-center gap-0.5">
        <Button
          aria-label="Undo"
          className="h-7 gap-1 rounded-full px-2.5 text-xs text-muted-foreground"
          disabled={!canUndo}
          size="xs"
          type="button"
          variant="ghost"
          onClick={() => editor.api.history.undo()}
        >
          <Undo2Icon className="size-3.5" />
          <span className="hidden sm:inline">Undo</span>
        </Button>
        <SketchByokPopover />
        <Button
          aria-label="Reset sketch"
          className="size-7 rounded-full text-muted-foreground"
          size="icon-sm"
          type="button"
          variant="ghost"
          onClick={onReset}
        >
          <RotateCcwIcon className="size-3.5" />
        </Button>
      </div>
    </header>
  );
}

function SketchSession({
  preset,
  onPreset,
  onReset,
}: {
  preset: SketchBoardPresetId;
  onPreset: (preset: SketchBoardPresetId) => void;
  onReset: () => void;
}) {
  const editor = useCreateEditor({
    initialValue: createSeededSketchBoardValue(preset, { compiled: true }),
    plugins: [...BasicBlocksKit, ...BasicMarksKit, ...SketchToBlockKit],
  });

  return (
    <div
      className="flex h-full w-full flex-col overflow-hidden bg-background"
      data-slot="sketch-to-block-demo"
    >
      <EditorRoot editor={editor}>
        <SketchToBlockProvider preset={preset}>
          <SketchHeader preset={preset} onPreset={onPreset} onReset={onReset} />
          <EditorFrame className="min-h-0 flex-1">
            <EditorContainer className="h-full overflow-y-auto overscroll-contain bg-background">
              <Editor
                aria-label="Sketch to block workspace"
                className="mx-auto max-w-3xl px-3 pt-2.5 pb-12 text-base sm:px-6 sm:pt-4 [&>p]:text-sm [&>p]:text-muted-foreground"
                variant="none"
              />
            </EditorContainer>
          </EditorFrame>
        </SketchToBlockProvider>
      </EditorRoot>
    </div>
  );
}
