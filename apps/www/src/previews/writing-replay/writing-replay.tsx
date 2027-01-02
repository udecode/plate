'use client';

import {
  byId,
  type Editor as PlateEditor,
  elementOf,
  getPluginStore,
  hasEdits,
  insertText,
  replace,
  rootsReplace,
  span,
  valueOf,
} from 'platejs';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';

import {
  WritingReplayHeader,
  WritingReplayStatus,
} from './writing-replay-chrome';
import {
  createReplayState,
  type PatchReplayState,
  type ReplayState,
  WritingReplayKit,
  WritingReplayPlugin,
} from './writing-replay-kit';
import {
  appendReplayEvent,
  hashDocumentValue,
  relabelAsTyped,
  type ReplayEvent,
  verifyReplayChain,
} from './writing-replay-model';
import { createSeededWritingReplaySession } from './writing-replay-seed';
import { WritingReplayTimeline } from './writing-replay-timeline';

const SESSION = createSeededWritingReplaySession();

const syncFrame = (editor: PlateEditor, frame: ReplayEvent) => {
  if (hashDocumentValue(valueOf(editor).children) === frame.documentHash) {
    return;
  }

  editor.update(
    (tx) => {
      rootsReplace(tx, undefined, structuredClone(frame.value));
    },
    { save: false }
  );
};

const frameDelay = ({ charDelta, flag, origin }: ReplayEvent) => {
  if (flag === 'paste-burst') return 920;
  if (origin === 'ai') return 460;

  return charDelta < 0 ? 420 : 340;
};

/** Interactive writing replay with live signed capture and HMAC-SHA256 verification. */
export function WritingReplayPlayer() {
  const [state, setState] = React.useState(() =>
    createReplayState(SESSION.events)
  );
  // Commits can land between renders, so the commit listener reads the latest state here.
  const stateRef = React.useRef(state);
  const frameRef = React.useRef<HTMLDivElement>(null);
  const editor = useCreateEditor({
    initialValue: structuredClone(state.events[state.currentIndex].value),
    plugins: WritingReplayKit,
  });

  const { currentIndex, events, filter, highlightEnabled, isPlaying } = state;
  const { mode, relabeledIndex, speed, stream } = state;
  const active = events[currentIndex];
  const last = events.length - 1;
  const verification = React.useMemo(
    () =>
      verifyReplayChain(
        relabelAsTyped(events, relabeledIndex),
        SESSION.signingKey
      ),
    [events, relabeledIndex]
  );
  const brokenIndex =
    verification.status === 'tampered' ? verification.brokenAtIndex : null;
  const brokenEventId = brokenIndex === null ? null : events[brokenIndex].id;

  const patch: PatchReplayState = (next) => {
    stateRef.current = { ...stateRef.current, ...next };
    setState(stateRef.current);
  };

  React.useEffect(() => {
    getPluginStore(editor, WritingReplayPlugin).set({
      activeEventId: active.id,
      brokenEventId,
      filter,
      provenance: highlightEnabled ? active.provenance : {},
    });
    if (mode === 'replay') syncFrame(editor, active);
  }, [active, brokenEventId, editor, filter, highlightEnabled, mode]);

  React.useEffect(
    () =>
      editor.subscribe((receipt) => {
        if (!hasEdits(receipt) || stateRef.current.mode !== 'compose') return;

        const { events: signed } = stateRef.current;
        const value = valueOf(receipt.after).children;

        if (signed.at(-1)?.documentHash === hashDocumentValue(value)) return;

        const { tags } = receipt.change;
        const pasted = tags.includes('paste') ? 'pasted' : undefined;

        patch({
          chainRestored: false,
          currentIndex: signed.length,
          events: appendReplayEvent(signed, {
            origin: tags.includes('ai') ? 'ai' : pasted,
            signingKey: SESSION.signingKey,
            value,
          }),
        });
      }),
    [editor]
  );

  React.useEffect(() => {
    if (!isPlaying) return undefined;

    const next = currentIndex + 1;
    const timer = window.setTimeout(
      () => patch({ currentIndex: next, isPlaying: next < last }),
      Math.max(95, frameDelay(active) / speed)
    );

    return () => window.clearTimeout(timer);
  }, [active, currentIndex, isPlaying, last, speed]);

  React.useEffect(() => {
    if (!stream) return undefined;

    const { blockId, chunks, tag } = stream;
    const [text, ...rest] = chunks;
    const timer = window.setTimeout(
      () => {
        editor.update(
          (tx) => {
            const key = byId(tx, blockId);
            const block = key ? elementOf(tx, key) : null;

            if (block) {
              insertText(tx, text, span(block.end, block.end, block.root));
            } else {
              const end = tx.state.doc.size();
              replace(tx, end, end, undefined, [
                { children: [{ text }], id: blockId, type: 'paragraph' },
              ]);
            }
          },
          { tags: [tag] }
        );
        patch({ stream: rest.length ? { blockId, chunks: rest, tag } : null });
        window.requestAnimationFrame(() => {
          frameRef.current
            ?.querySelector('[data-slot="editor-container"]')
            ?.scrollTo({ behavior: 'smooth', top: Number.MAX_SAFE_INTEGER });
        });
      },
      tag === 'ai' ? 240 : 0
    );

    return () => window.clearTimeout(timer);
  }, [editor, stream]);

  const seekTo = (target: number) => {
    const index = Math.min(last, Math.max(0, target));

    patch({
      currentIndex: index,
      filter: events[index].origin === filter ? filter : 'all',
      isPlaying: false,
      mode: 'replay',
      stream: null,
    });
  };

  const switchMode = (nextMode: ReplayState['mode']) => {
    if (nextMode === mode) return;
    if (nextMode === 'compose') syncFrame(editor, events[last]);

    patch({
      chainRestored: relabeledIndex !== null,
      currentIndex: last,
      filter: 'all',
      isPlaying: false,
      mode: nextMode,
      relabeledIndex: null,
      stream: null,
    });
  };

  const toggleRelabel = () => {
    const paste = events.findIndex((event) => event.flag === 'paste-burst');

    if (relabeledIndex === null) seekTo(paste);
    patch({ relabeledIndex: relabeledIndex === null ? paste : null });
  };

  return (
    <div
      className="flex h-full min-h-0 w-full flex-col bg-background text-foreground"
      data-slot="writing-replay"
    >
      <WritingReplayHeader
        onMode={switchMode}
        onToggleRelabel={toggleRelabel}
        patch={patch}
        state={state}
        verification={verification}
      />

      <main className="flex min-h-0 flex-1 flex-col bg-muted/20 px-3 py-2.5">
        <div className="mx-auto flex min-h-0 w-full max-w-2xl flex-1 flex-col overflow-hidden rounded-lg border bg-background shadow-xs">
          <WritingReplayStatus
            broken={brokenIndex === currentIndex}
            patch={patch}
            state={state}
          />
          <EditorRoot editor={editor} readOnly={mode === 'replay'}>
            <EditorFrame className="min-h-0 flex-1" ref={frameRef}>
              <EditorContainer className="min-h-0 flex-1">
                <Editor
                  aria-label="Writing replay document"
                  className="px-4 pt-4 pb-6 text-base leading-relaxed sm:px-7 sm:py-6 [&>:first-child]:mt-0"
                  variant="none"
                />
              </EditorContainer>
            </EditorFrame>
          </EditorRoot>
        </div>
      </main>

      <WritingReplayTimeline
        brokenIndex={brokenIndex}
        onReset={
          events.length > SESSION.events.length
            ? () => patch(createReplayState(SESSION.events))
            : null
        }
        onSeek={seekTo}
        patch={patch}
        state={state}
      />
    </div>
  );
}
