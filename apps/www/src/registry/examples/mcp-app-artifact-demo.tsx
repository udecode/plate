'use client';

import { cn } from 'cn';
import { ArrowUpIcon, Code2, LockIcon } from 'lucide-react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { ArtifactSandboxPane } from '@/registry/components/editor/artifact-sandbox';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { PromptEditor } from '@/registry/components/editor/prompt-editor';
import {
  formatPromptMention,
  parsePromptMessage,
} from '@/registry/components/editor/prompt-message';

import {
  PRICING_ARTIFACT,
  PRICING_THREAD,
  type PricingThreadMessage,
  replyToPricingPrompt,
} from './values/mcp-app-artifact-presets';

export function McpAppArtifactDemo() {
  const [messages, setMessages] =
    React.useState<readonly PricingThreadMessage[]>(PRICING_THREAD);
  const [draft, setDraft] = React.useState('');
  const editorRef = React.useRef<{ focus: () => void }>(null);
  const listRef = React.useRef<HTMLOListElement>(null);

  React.useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, []);

  const send = (event: React.SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();

    const text = draft.trim();

    if (!text) return;
    setMessages((current) => [
      ...current,
      { id: `user-${current.length}`, role: 'user', text },
      {
        id: `assistant-${current.length}`,
        role: 'assistant',
        text: replyToPricingPrompt(text),
      },
    ]);
    setDraft('');
    requestAnimationFrame(() =>
      listRef.current?.lastElementChild?.scrollIntoView({ block: 'end' })
    );
  };

  return (
    <div
      className="flex h-full w-full flex-col overflow-hidden border-y bg-background sm:rounded-xl sm:border md:grid md:h-[min(720px,calc(100dvh-2rem))] md:min-h-[560px] md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]"
      data-slot="mcp-app-artifact-demo"
    >
      <aside
        className="order-2 flex min-h-0 min-w-0 flex-1 flex-col border-t md:order-1 md:flex-none md:border-t-0 md:border-r"
        data-slot="mcp-app-thread"
      >
        <header className="flex h-11 shrink-0 items-center gap-2 border-b px-3 md:px-4">
          <PlateAiIcon className="size-5 shrink-0 text-foreground" />
          <div className="flex min-w-0 items-baseline gap-1.5">
            <h2 className="truncate text-sm font-semibold">
              Northwind renewal
            </h2>
            <span className="shrink-0 text-xs text-muted-foreground">
              Billing agent
            </span>
          </div>
        </header>
        <ol
          ref={listRef}
          className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto px-4 pt-2.5 pb-3 md:gap-3 md:py-4"
          data-slot="mcp-app-messages"
        >
          {messages.map((message) => (
            <React.Fragment key={message.id}>
              <li
                className={cn(
                  'max-w-[92%] rounded-2xl px-3 py-2 text-sm leading-relaxed',
                  message.role === 'user'
                    ? 'self-end rounded-br-md bg-primary text-primary-foreground'
                    : 'self-start rounded-bl-md bg-muted'
                )}
                data-role={message.role}
              >
                {parsePromptMessage(message.text).map((part, index) =>
                  part.type === 'mention' ? (
                    <span
                      key={`${part.ref}-${part.label}`}
                      className={cn(
                        'mx-0.5 inline-flex items-center gap-1 rounded-md px-1.5 py-px align-baseline text-xs font-medium',
                        message.role === 'user'
                          ? 'bg-primary-foreground/15'
                          : 'bg-background'
                      )}
                      data-slot="mcp-app-chip"
                      title={part.ref}
                    >
                      <Code2 className="size-3" />
                      {part.label}
                    </span>
                  ) : part.type === 'cite' ? (
                    <span key={`cite-${index}`}>
                      {part.cite.comment ?? part.cite.text}
                    </span>
                  ) : (
                    <span key={`text-${index}`}>{part.text}</span>
                  )
                )}
              </li>
              {message.id === 'seed-assistant' ? (
                <li className="w-full" data-slot="mcp-app-tool-card">
                  <div className="flex items-center gap-2.5 rounded-xl border bg-card px-3 py-2.5 shadow-2xs">
                    <span
                      aria-hidden="true"
                      className="flex size-8 shrink-0 items-center justify-center rounded-lg border bg-muted/60 text-foreground"
                    >
                      <LockIcon className="size-3.5" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-medium text-foreground">
                        {PRICING_ARTIFACT.title}
                      </p>
                      <p className="truncate font-mono text-[11px] text-muted-foreground">
                        {PRICING_ARTIFACT.resourceUri}
                      </p>
                    </div>
                    <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border bg-background px-2 py-0.5 text-[11px] font-medium text-foreground">
                      <span
                        aria-hidden="true"
                        className="size-1.5 rounded-full bg-emerald-600 dark:bg-emerald-400"
                      />
                      Sandboxed
                    </span>
                  </div>
                </li>
              ) : null}
            </React.Fragment>
          ))}
        </ol>
        <form
          className="m-2.5 mt-0 flex shrink-0 items-end gap-2 rounded-xl border bg-background p-2 shadow-xs focus-within:ring-2 focus-within:ring-ring/30 md:m-3 md:mt-0"
          onSubmit={send}
        >
          <PromptEditor
            ref={editorRef}
            aria-label="Message the billing agent"
            className="max-h-32 min-h-8 flex-1 overflow-y-auto px-1.5 py-1 text-sm md:min-h-9 md:py-1.5"
            onChange={setDraft}
            placeholder="Ask for a quote or pick a tier…"
            value={draft}
          />
          <Button
            aria-label="Send"
            className="rounded-lg"
            disabled={!draft.trim()}
            size="icon-sm"
            type="submit"
          >
            <ArrowUpIcon />
          </Button>
        </form>
      </aside>
      <ArtifactSandboxPane
        className="order-1 h-[460px] shrink-0 md:order-2 md:h-auto md:shrink"
        html={PRICING_ARTIFACT.html}
        onMessage={({ chip }) => {
          setDraft(
            (current) =>
              `${current}${current && !current.endsWith(' ') ? ' ' : ''}${formatPromptMention(chip)} `
          );
          editorRef.current?.focus();
        }}
        previousHtml={PRICING_ARTIFACT.previousHtml}
        resourceUri={PRICING_ARTIFACT.resourceUri}
        title={PRICING_ARTIFACT.title}
      />
    </div>
  );
}

export default McpAppArtifactDemo;
