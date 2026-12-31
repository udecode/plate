'use client';

import {
  ArrowUpIcon,
  ClipboardPasteIcon,
  MicIcon,
  PlayIcon,
} from 'lucide-react';
import {
  correctSpeechTranscript,
  type SpeechCorrection,
} from 'platejs/agent/prompt';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
} from '@/components/ui/input-group';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import {
  PinnedSkillBar,
  PromptAttachmentStrip,
  PromptSlotStrip,
  PromptStashDrawer,
} from '@/registry/components/editor/prompt-composer-bar';
import {
  type PromptCommand,
  PromptEditor,
} from '@/registry/components/editor/prompt-editor';
import { PromptQueueRail } from '@/registry/components/editor/prompt-queue';
import { usePromptComposer } from '@/registry/components/editor/use-prompt-composer';
import {
  COMMAND_PRESETS,
  CONTEXT_SOURCES as COMPOSER_CONTEXT_SOURCES,
  createAgentSession,
  PASTE_FOLD_LINES,
  PASTE_SAMPLE,
  PROMPT_SLOTS,
  REF_SOURCES,
  SKILLS,
  STARTER_PROMPT,
  VOICE_ALIASES,
  VOICE_CUE,
  VOICE_SAMPLES,
  VOICE_TERMS,
} from '@/registry/examples/values/agent-composer-presets';

import { ComposerMessageView } from './context-chips-message-view';

const COMPOSER_COMMANDS: readonly PromptCommand[] = COMMAND_PRESETS.map(
  ({ template, ...spec }) => ({
    ...spec,
    onRun: ({ insertText }) => insertText(template),
  })
);

function DemoVoiceCleanupControl({
  aliases,
  correctionCue,
  samples,
  terms,
  onTranscript,
}: {
  aliases?: Readonly<Record<string, string>>;
  correctionCue?: string;
  samples: readonly string[];
  terms: readonly string[];
  onTranscript: (text: string) => void;
}) {
  const indexRef = React.useRef(0);
  const [result, setResult] = React.useState<{
    corrections: readonly SpeechCorrection[];
    cue: boolean;
  } | null>(null);

  const dictate = () => {
    const transcript = samples[indexRef.current % samples.length];

    if (!transcript) return;

    const cleaned = correctSpeechTranscript(transcript, {
      aliases,
      correctionCue,
      projectTerms: terms,
    });
    const cue = Boolean(
      correctionCue && transcript.toLowerCase().includes(correctionCue)
    );

    indexRef.current += 1;
    setResult({ corrections: cleaned.corrections, cue });
    onTranscript(cleaned.text);
  };

  const first = result?.corrections[0];
  const extra = (result?.corrections.length ?? 0) - 1;

  return (
    <div className="flex min-w-0 items-center gap-1.5" data-slot="prompt-voice">
      <Button
        className="h-7 gap-1.5 px-2 text-xs text-muted-foreground"
        size="sm"
        title="Dictate a spoken sample"
        type="button"
        variant="ghost"
        onClick={dictate}
      >
        <MicIcon className="size-3.5" />
        <span className="sr-only sm:not-sr-only">Voice cleanup</span>
      </Button>
      {first || result?.cue ? (
        <span
          aria-live="polite"
          className="inline-flex h-6 min-w-0 items-center gap-1 rounded-md bg-emerald-500/10 px-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-300"
        >
          <PlateAiIcon className="size-3 shrink-0" />
          <span className="truncate">
            {first
              ? `Fixed: "${first.from}" → "${first.to}"`
              : `Dropped text before "${correctionCue}"`}
            {extra > 0 ? ` +${extra}` : ''}
          </span>
        </span>
      ) : null}
    </div>
  );
}

export function AgentComposerPanel({
  modeSwitcher,
}: {
  modeSwitcher: React.ReactNode;
}) {
  const composer = usePromptComposer({
    enableStash: true,
    foldLines: PASTE_FOLD_LINES,
    initialMessage: STARTER_PROMPT,
    initialPinned: ['review'],
    slots: PROMPT_SLOTS,
  });
  const [session] = React.useState(createAgentSession);
  const { messages, notice, queue } = React.useSyncExternalStore(
    session.subscribe,
    session.getSnapshot,
    session.getSnapshot
  );
  const promptRef = React.useRef<{ focus: () => void }>(null);
  const running = Boolean(queue.activeRunId);
  const hint =
    composer.missing.length > 0
      ? `Fill ${composer.missing.join(', ')} before sending.`
      : notice;

  React.useEffect(() => () => session.cancel(), [session]);

  const send = (event: React.SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    const item = composer.submit();

    if (!item || session.submit(item)?.type === 'rejected') return;
    composer.commit(item.message);
  };

  return (
    <>
      <header className="flex min-h-11 shrink-0 items-center gap-2 border-b bg-muted/30 px-3 py-1.5">
        {modeSwitcher}
        <div className="ms-auto flex shrink-0 items-center gap-1">
          <Button
            className="h-7 w-7 gap-1.5 px-0 text-xs sm:w-auto sm:px-2"
            disabled={running}
            onClick={session.simulate}
            size="sm"
            variant="outline"
          >
            <PlayIcon className="size-3.5" />
            <span className="sr-only sm:not-sr-only">Simulate run</span>
          </Button>
          <Button
            className="h-7 w-7 gap-1.5 px-0 text-xs sm:w-auto sm:px-2"
            onClick={() => {
              composer.addPaste(PASTE_SAMPLE);
              promptRef.current?.focus();
            }}
            size="sm"
            variant="outline"
          >
            <ClipboardPasteIcon className="size-3.5" />
            <span className="sr-only sm:not-sr-only">Paste log</span>
          </Button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col-reverse overflow-y-auto bg-muted/20 px-3 py-3.5 sm:px-5">
        <div className="mt-auto flex flex-col gap-3">
          {messages.map((message) => (
            <ComposerMessageView key={message.id} message={message} />
          ))}
        </div>
      </div>

      <form
        className="flex shrink-0 flex-col gap-1.5 border-t p-2 sm:p-2.5"
        onSubmit={send}
      >
        <PromptQueueRail
          showStatus
          state={queue}
          onBehaviorChange={(behavior) =>
            session.dispatch({ behavior, type: 'set-behavior' })
          }
          onEditLatest={() => {
            const effect = session.dispatch({ type: 'edit-latest' });

            if (effect?.type === 'load-into-composer') {
              composer.restore(effect.item);
              promptRef.current?.focus();
            }
          }}
          onRemove={(itemId) => session.dispatch({ itemId, type: 'remove' })}
          onSteer={session.sendNext}
        />
        {hint ? (
          <p className="px-1 text-xs text-muted-foreground" role="status">
            {hint}
          </p>
        ) : (
          <p className="hidden px-1 text-xs text-muted-foreground/80 sm:block">
            Tab fills slots · ⌘S stashes · ↑ recalls · Alt+Enter pins a $skill ·
            ⌘⇧V pastes raw
          </p>
        )}
        <InputGroup className="bg-background">
          {composer.pinned.length > 0 || composer.attachments.length > 0 ? (
            <InputGroupAddon
              align="block-start"
              className="flex-wrap gap-1 pt-2 pb-0"
            >
              <PinnedSkillBar
                onUnpin={composer.unpin}
                pinned={composer.pinned}
                skills={SKILLS}
              />
              <PromptAttachmentStrip
                attachments={composer.attachments}
                onRemove={composer.removeAttachment}
              />
            </InputGroupAddon>
          ) : null}
          <PromptEditor
            {...composer.editorProps}
            aria-label="Message the agent"
            menuPlacement="top"
            className="max-h-24 min-h-10 px-3 py-2"
            commands={COMPOSER_COMMANDS}
            markdownReveal
            placeholder="Ask the agent, @ for context, # for refs, $ for skills"
            ref={promptRef}
            refSources={REF_SOURCES}
            skills={SKILLS}
            sources={COMPOSER_CONTEXT_SOURCES}
          />
          <InputGroupAddon
            align="block-end"
            className="flex-col items-stretch gap-1.5 pt-1 pb-2"
          >
            <PromptSlotStrip
              activeSlot={composer.activeSlot}
              message={composer.draft}
              missing={composer.missing}
              onChange={composer.updateSlot}
              slots={PROMPT_SLOTS}
              values={composer.slotValues}
            />
            <div className="flex min-w-0 items-center gap-1">
              <DemoVoiceCleanupControl
                aliases={VOICE_ALIASES}
                correctionCue={VOICE_CUE}
                onTranscript={composer.appendText}
                samples={VOICE_SAMPLES}
                terms={VOICE_TERMS}
              />
              <PromptStashDrawer
                entries={composer.stash}
                onRestore={composer.restoreStash}
              />
              <InputGroupButton
                className="ms-auto h-7 shrink-0 rounded-full ps-3 pe-2.5"
                disabled={
                  !composer.draft.trim() && composer.attachments.length === 0
                }
                size="sm"
                type="submit"
                variant="default"
              >
                {running
                  ? queue.followUpBehavior === 'steer'
                    ? 'Steer'
                    : 'Queue'
                  : 'Send'}
                <ArrowUpIcon className="size-3.5" />
              </InputGroupButton>
            </div>
          </InputGroupAddon>
        </InputGroup>
      </form>
    </>
  );
}
