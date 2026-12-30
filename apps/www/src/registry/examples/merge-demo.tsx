'use client';

import type { DocumentJSON, EditorOptions } from 'platejs';
import { allBlocks, hasEdits, historyOf, replace, valueOf } from 'platejs';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { CalloutKit } from '@/registry/components/editor/callout';
import { Editor } from '@/registry/components/editor/editor';
import { LinkKit } from '@/registry/components/editor/link';
import { ListKit } from '@/registry/components/editor/list';
import { MergeView } from '@/registry/components/editor/merge-view';

import {
  createDraft,
  createFollowUpRound,
  createPartialDraft,
  editBlocks,
  firstBaseEdits,
  firstDraftEdits,
  launchBriefValue,
  untouchedEdits,
} from './values/merge-value';

const MergeDemoKit = [
  ...BasicBlocksKit,
  ...BasicMarksKit,
  ...ListKit,
  ...LinkKit,
  ...CalloutKit,
] as const;

const DRAFT_TICKS = 12;
const DRAFT_TICK_MS = 70;

type Draft = Readonly<{
  base: DocumentJSON;
  incoming: EditorOptions['initialValue'] | null;
  status: 'drafting' | 'ready';
}>;

export default function MergeDemo() {
  const editor = useCreateEditor({
    initialValue: launchBriefValue,
    plugins: MergeDemoKit,
  });
  const [current, setCurrent] = React.useState<DocumentJSON>(() =>
    valueOf(editor)
  );
  const [draft, setDraft] = React.useState<Draft>(() => {
    const base = editBlocks(valueOf(editor), firstBaseEdits);

    return {
      base,
      incoming: createDraft(base, firstDraftEdits),
      status: 'ready',
    };
  });
  const roundRef = React.useRef(0);
  const timerRef = React.useRef<ReturnType<typeof setInterval>>(undefined);

  React.useEffect(() => () => clearInterval(timerRef.current), []);

  React.useEffect(
    () =>
      editor.subscribe((receipt) => {
        if (hasEdits(receipt)) setCurrent(valueOf(editor));
      }),
    [editor]
  );

  const startDraft = () => {
    const base = valueOf(editor);
    const round = createFollowUpRound(base, roundRef.current);
    let tick = 0;

    roundRef.current += 1;
    setDraft({ base, incoming: null, status: 'drafting' });
    clearInterval(timerRef.current);
    timerRef.current = setInterval(() => {
      tick += 1;

      // Someone edits the live document while the draft is still being written.
      if (tick === DRAFT_TICKS / 2) {
        const edits = untouchedEdits(valueOf(editor), base, round.live);

        editor.update((tx) => {
          const blocks = allBlocks(tx);
          for (const { index, text } of edits) {
            const block = blocks[index];
            if (!block) continue;
            replace(tx, block.start, block.end, block.root, [{ text }]);
          }
        });
      }
      if (tick < DRAFT_TICKS) {
        setDraft({
          base,
          incoming: createPartialDraft(
            base,
            round.incoming,
            tick / DRAFT_TICKS
          ),
          status: 'drafting',
        });
      } else {
        clearInterval(timerRef.current);
        setDraft({
          base,
          incoming: createDraft(base, round.incoming),
          status: 'ready',
        });
      }
    }, DRAFT_TICK_MS);
  };

  return (
    <div className="h-full min-h-[min(640px,100dvh)] w-full">
      <EditorRoot editor={editor}>
        <MergeView
          base={draft.base}
          className="[&_h1]:mt-0 [&_h1]:text-2xl @3xl/merge:[&_h1]:text-3xl [&_h2]:text-lg"
          current={current}
          currentLabel="Live document"
          editor={editor}
          incoming={draft.incoming}
          incomingLabel="AI draft"
          onTryAnotherDraft={startDraft}
          onUndo={() => historyOf(editor)?.undo()}
          plugins={MergeDemoKit}
          status={draft.status}
        >
          <Editor aria-label="Live document" variant="none" />
        </MergeView>
      </EditorRoot>
    </div>
  );
}
