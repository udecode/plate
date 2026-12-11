'use client';

import { RotateCcwIcon, Undo2Icon } from 'lucide-react';
import type { EditorDocumentValue } from 'platejs';
import { BaseBoardPlugin } from 'platejs/board';
import {
  createEditor,
  EditorRoot,
  useEditor,
  useEditorHistory,
  useEditorSelector,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  BoardFairiesKit,
  BoardFairiesProvider,
  BoardFairiesSummaryBar,
} from '@/previews/board-fairies/board-fairies';
import {
  FAIRY_SUMMARY_BLOCK_ID,
  FAIRY_SUMMARY_PLACEHOLDER,
  findBoardBlockKey,
} from '@/previews/board-fairies/board-fairies-engine';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { SuggestionKit } from '@/registry/components/editor/suggestion';
import {
  UserDirectoryProvider,
  type UserProfile,
} from '@/registry/components/editor/user-directory';

const BOARD_ID = 'fairies-board';
const BOARD_ROOT = 'board:fairies';

const DEMO_USERS: Readonly<Record<string, UserProfile>> = {
  'fairy-milo': { id: 'fairy-milo', name: 'Milo (Connector)' },
  'fairy-pip': { id: 'fairy-pip', name: 'Pip (Cluster)' },
  'fairy-sera': { id: 'fairy-sera', name: 'Sera (Summary)' },
  you: { id: 'you', name: 'You' },
};

const paragraph = (text: string) => ({
  children: [{ text }],
  type: 'paragraph',
});

const createSeededBoardFairiesValue = (): EditorDocumentValue => ({
  children: [
    {
      childRoots: { shapes: BOARD_ROOT },
      children: [{ text: '' }],
      height: 416,
      id: BOARD_ID,
      type: 'board',
    },
    {
      children: [{ text: 'Sprint Summary' }],
      id: 'fairies-summary-heading',
      level: 3,
      type: 'heading',
    },
    {
      children: [{ text: FAIRY_SUMMARY_PLACEHOLDER }],
      id: FAIRY_SUMMARY_BLOCK_ID,
      type: 'paragraph',
    },
  ],
  roots: {
    [BOARD_ROOT]: [
      {
        children: [paragraph('One-click OAuth')],
        fill: 'yellow',
        place: { x: 24, y: 34 },
        shapeId: 'note-auth',
        size: { height: 78, width: 162 },
        textSize: 'l',
        type: 'boardNote',
        zIndex: 'a0',
      },
      {
        children: [paragraph('Cut cold start 40%')],
        fill: 'orange',
        place: { x: 186, y: 18 },
        shapeId: 'note-perf',
        size: { height: 78, width: 162 },
        textSize: 'l',
        type: 'boardNote',
        zIndex: 'a1',
      },
      {
        children: [paragraph('Live room presence')],
        fill: 'blue',
        place: { x: 318, y: 58 },
        shapeId: 'note-sync',
        size: { height: 78, width: 162 },
        textSize: 'l',
        type: 'boardNote',
        zIndex: 'a2',
      },
      {
        children: [paragraph('PDF export worker')],
        fill: 'violet',
        place: { x: 42, y: 158 },
        shapeId: 'note-export',
        size: { height: 78, width: 162 },
        textSize: 'l',
        type: 'boardNote',
        zIndex: 'a3',
      },
      {
        children: [paragraph('Touch swipe review')],
        fill: 'yellow',
        place: { x: 194, y: 188 },
        shapeId: 'note-mobile',
        size: { height: 78, width: 162 },
        textSize: 'l',
        type: 'boardNote',
        zIndex: 'a4',
      },
      {
        children: [paragraph('Publish Pro pricing')],
        fill: 'green',
        place: { x: 314, y: 194 },
        shapeId: 'note-pricing',
        size: { height: 78, width: 162 },
        textSize: 'l',
        type: 'boardNote',
        zIndex: 'a5',
      },
    ],
  },
});

const createBoardFairiesEditor = () =>
  createEditor({
    initialValue: createSeededBoardFairiesValue(),
    plugins: [
      ...BasicBlocksKit,
      ...BasicMarksKit,
      ...SuggestionKit,
      ...BoardFairiesKit,
    ],
    userId: 'you',
  });

export default function BoardFairiesDemo() {
  const [resetKey, setResetKey] = React.useState(0);

  return (
    <BoardFairiesSession
      key={resetKey}
      onReset={() => setResetKey((current) => current + 1)}
    />
  );
}

function BoardFairiesHeader({ onReset }: { onReset: () => void }) {
  const editor = useEditor();
  const { canUndo } = useEditorHistory({ editor });
  const counts = useEditorSelector(
    (current) => {
      const boardKey = findBoardBlockKey(current, BOARD_ID);

      if (!boardKey) return { arrows: 0, frames: 0, notes: 0 };

      const shapes = current.plugin(BaseBoardPlugin).read.shapes(boardKey);
      let arrows = 0;
      let frames = 0;
      let notes = 0;

      for (const shape of shapes) {
        if (shape.kind === 'arrow') arrows += 1;
        else if (shape.kind === 'frame') frames += 1;
        else if (shape.node.type === 'boardNote') notes += 1;
      }

      return { arrows, frames, notes };
    },
    {
      dependsOn: 'structure',
      equalityFn: (left, right) =>
        left.arrows === right.arrows &&
        left.frames === right.frames &&
        left.notes === right.notes,
    }
  );

  return (
    <header className="flex shrink-0 items-center justify-between gap-2 border-b bg-background/95 px-4 py-2 backdrop-blur-xs">
      <div className="flex min-w-0 items-center gap-2">
        <span className="truncate text-sm font-semibold tracking-tight text-foreground">
          Board Fairies
        </span>
        <span
          aria-live="polite"
          className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground tabular-nums"
          data-slot="board-fairies-stats"
        >
          {counts.notes} notes
          {counts.frames > 0 ? ` · ${counts.frames} frames` : ''}
          {counts.arrows > 0 ? ` · ${counts.arrows} arrows` : ''}
        </span>
      </div>

      <div className="flex shrink-0 items-center gap-1">
        <Button
          aria-label="Undo last board change"
          className="h-7 gap-1 rounded-full px-2.5 text-xs text-muted-foreground"
          disabled={!canUndo}
          size="xs"
          type="button"
          variant="ghost"
          onClick={() => editor.api.history.undo()}
        >
          <Undo2Icon className="size-3.5" />
          Undo
        </Button>
        <Button
          aria-label="Reset board stickies"
          className="h-7 gap-1 rounded-full px-2.5 text-xs text-muted-foreground"
          data-slot="board-fairies-reset"
          size="xs"
          type="button"
          variant="ghost"
          onClick={onReset}
        >
          <RotateCcwIcon className="size-3.5" />
          Reset
        </Button>
      </div>
    </header>
  );
}

function BoardFairiesSession({ onReset }: { onReset: () => void }) {
  const [editor] = React.useState(createBoardFairiesEditor);

  return (
    <div
      className="flex h-full w-full flex-col overflow-hidden bg-background"
      data-slot="board-fairies-demo"
    >
      <UserDirectoryProvider initialUsers={DEMO_USERS}>
        <EditorRoot editor={editor}>
          <BoardFairiesProvider
            boardId={BOARD_ID}
            summaryBlockId={FAIRY_SUMMARY_BLOCK_ID}
          >
            <BoardFairiesHeader onReset={onReset} />

            <EditorFrame className="min-h-0 flex-1">
              <EditorContainer className="h-full overflow-y-auto overscroll-contain bg-background">
                <Editor
                  aria-label="Board Fairies workspace"
                  className="mx-auto max-w-5xl px-3 pt-2.5 pb-2 text-base sm:px-6 [&_h3]:mt-3 [&_h3]:mb-1 [&_h3]:text-base [&_h3]:font-semibold [&_h3]:tracking-tight"
                  variant="none"
                />
                <div className="mx-auto w-full max-w-5xl px-3 pb-3 sm:px-6">
                  <BoardFairiesSummaryBar />
                </div>
              </EditorContainer>
            </EditorFrame>
          </BoardFairiesProvider>
        </EditorRoot>
      </UserDirectoryProvider>
    </div>
  );
}
