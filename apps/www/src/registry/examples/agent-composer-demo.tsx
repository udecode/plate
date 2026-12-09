'use client';

import { ArrowUpIcon, ClipboardPasteIcon, PlayIcon } from 'lucide-react';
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
  PromptQueueRail,
  PromptSlotStrip,
  PromptStashDrawer,
  PromptVoiceControl,
  usePromptComposer,
} from '@/registry/components/editor/prompt-composer-bar';
import {
  type PromptCommand,
  PromptEditor,
} from '@/registry/components/editor/prompt-editor';
import {
  type ChatMessage,
  COMMAND_PRESETS,
  CONTEXT_SOURCES,
  createAgentSession,
  keyedParts,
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

const COMMANDS: readonly PromptCommand[] = COMMAND_PRESETS.map(
  ({ template, ...spec }) => ({
    ...spec,
    onRun: ({ insertText }) => insertText(template),
  })
);

function MessageView({ message }: { message: ChatMessage }) {
  if (message.role === 'assistant') {
    return (
      <div className="flex gap-2.5">
        <div className="flex size-6 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground">
          <PlateAiIcon className="size-3.5" />
        </div>
        <div className="min-w-0 flex-1 rounded-xl border bg-background p-3 shadow-xs">
          <div className="text-sm font-semibold">{message.title}</div>
          <ul className="mt-1.5 flex list-disc flex-col gap-1 ps-4 text-sm leading-5 text-muted-foreground">
            {message.points.map((point) => (
              <li key={point}>{point}</li>
            ))}
          </ul>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-[85%] self-end rounded-2xl rounded-ee-sm border bg-background px-3.5 py-1.5 text-sm leading-6 shadow-xs">
      {message.steer ? (
        <span className="me-1.5 text-xs font-medium text-primary">Steer</span>
      ) : null}
      {keyedParts(message.text).map(({ key, part }) =>
        part.type === 'mention' ? (
          <span
            key={key}
            className="mx-0.5 inline-flex items-center rounded-md border bg-muted/40 px-1.5 align-baseline text-[13px] font-medium"
          >
            {part.label}
          </span>
        ) : part.type === 'cite' ? (
          <React.Fragment key={key}>
            {part.cite.comment ?? part.cite.text}
          </React.Fragment>
        ) : (
          <React.Fragment key={key}>
            {part.text.replace(/\*\*|`/g, '')}
          </React.Fragment>
        )
      )}
      {message.attachments ? (
        <span className="ms-1.5 text-xs text-muted-foreground">
          +{message.attachments} attached
        </span>
      ) : null}
    </div>
  );
}

export function AgentComposerDemo() {
  const composer = usePromptComposer({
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

  const send = (event: React.FormEvent) => {
    event.preventDefault();
    const item = composer.submit();

    if (!item || session.submit(item)?.type === 'rejected') return;
    composer.commit(item.message);
  };

  return (
    <div className="mx-auto max-w-3xl p-3 sm:p-4">
      <div
        className="flex h-[min(728px,calc(100dvh-1.5rem))] min-h-[480px] w-full flex-col overflow-hidden rounded-xl border bg-card shadow-xs"
        data-slot="agent-composer-demo"
      >
        <header className="flex h-11 shrink-0 items-center gap-2 border-b bg-muted/30 px-3">
          <span className="min-w-0 truncate text-sm font-semibold">
            Queue worker retries
          </span>
          <div className="ms-auto flex shrink-0 items-center gap-1">
            <Button
              className="h-7 gap-1.5 px-2 text-xs"
              disabled={running}
              size="sm"
              variant="outline"
              onClick={session.simulate}
            >
              <PlayIcon className="size-3.5" />
              Simulate run
            </Button>
            <Button
              className="h-7 gap-1.5 px-2 text-xs"
              size="sm"
              variant="outline"
              onClick={() => {
                composer.addPaste(PASTE_SAMPLE);
                promptRef.current?.focus();
              }}
            >
              <ClipboardPasteIcon className="size-3.5" />
              Paste log
            </Button>
          </div>
        </header>

        <div className="flex min-h-0 flex-1 flex-col-reverse overflow-y-auto bg-muted/20 px-3 py-3.5 sm:px-5">
          <div className="mb-auto flex flex-col gap-3">
            {messages.map((message) => (
              <MessageView key={message.id} message={message} />
            ))}
          </div>
        </div>

        <form
          className="flex shrink-0 flex-col gap-1.5 border-t p-2 sm:p-2.5"
          onSubmit={send}
        >
          <PromptQueueRail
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
            onSteerNow={session.sendNext}
          />
          {hint ? (
            <p className="px-1 text-xs text-muted-foreground" role="status">
              {hint}
            </p>
          ) : (
            <p className="hidden px-1 text-xs text-muted-foreground/80 sm:block">
              Tab fills slots · ⌘S stashes · ↑ recalls · Alt+Enter pins a $skill
              · ⌘⇧V pastes raw
            </p>
          )}
          <InputGroup className="bg-background">
            {composer.pinned.length > 0 || composer.attachments.length > 0 ? (
              <InputGroupAddon
                align="block-start"
                className="flex-wrap gap-1 pt-2 pb-0"
              >
                <PinnedSkillBar
                  pinned={composer.pinned}
                  skills={SKILLS}
                  onUnpin={composer.unpin}
                />
                <PromptAttachmentStrip
                  attachments={composer.attachments}
                  onRemove={composer.removeAttachment}
                />
              </InputGroupAddon>
            ) : null}
            <PromptEditor
              {...composer.editorProps}
              ref={promptRef}
              aria-label="Message the agent"
              className="max-h-32 min-h-10 px-3 py-2"
              commands={COMMANDS}
              markdownReveal
              placeholder="Ask the agent, @ for context, # for refs, $ for skills"
              refSources={REF_SOURCES}
              skills={SKILLS}
              sources={CONTEXT_SOURCES}
            />
            <InputGroupAddon
              align="block-end"
              className="flex-col items-stretch gap-1.5 pt-1 pb-2"
            >
              <PromptSlotStrip
                activeSlot={composer.activeSlot}
                message={composer.draft}
                missing={composer.missing}
                slots={PROMPT_SLOTS}
                values={composer.slotValues}
                onChange={composer.updateSlot}
              />
              <div className="flex min-w-0 items-center gap-1">
                <PromptVoiceControl
                  aliases={VOICE_ALIASES}
                  correctionCue={VOICE_CUE}
                  samples={VOICE_SAMPLES}
                  terms={VOICE_TERMS}
                  onTranscript={composer.appendText}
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
      </div>
    </div>
  );
}

export default AgentComposerDemo;
