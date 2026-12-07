'use client';

import { cn } from 'cn';
import { ArrowUpIcon, Code2 } from 'lucide-react';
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
} from '@/registry/examples/values/mcp-app-artifact-presets';

export function McpAppArtifactDemo() {
  const [messages, setMessages] =
    React.useState<readonly PricingThreadMessage[]>(PRICING_THREAD);
  const [draft, setDraft] = React.useState('');
  const editorRef = React.useRef<{ focus: () => void }>(null);
  const listRef = React.useRef<HTMLOListElement>(null);

  const send = (event: React.FormEvent<HTMLFormElement>) => {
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
      className="flex w-full flex-col overflow-hidden border-y bg-background sm:rounded-xl sm:border md:grid md:h-[min(720px,calc(100dvh-2rem))] md:min-h-[560px] md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]"
      data-slot="mcp-app-artifact-demo"
    >
      <aside
        className="order-2 flex h-[420px] min-h-0 min-w-0 flex-col border-t md:order-1 md:h-auto md:border-t-0 md:border-r"
        data-slot="mcp-app-thread"
      >
        <header className="flex items-center gap-2 border-b px-4 py-3">
          <span className="flex size-7 items-center justify-center rounded-lg bg-primary text-primary-foreground">
            <PlateAiIcon className="size-3.5" />
          </span>
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold">
              Northwind renewal
            </h2>
            <p className="truncate text-xs text-muted-foreground">
              Billing agent · pricing app connected
            </p>
          </div>
        </header>
        <ol
          ref={listRef}
          className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-4"
          data-slot="mcp-app-messages"
        >
          {messages.map((message) => (
            <li
              key={message.id}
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
          ))}
        </ol>
        <form
          className="m-3 mt-0 flex items-end gap-2 rounded-xl border bg-background p-2 shadow-xs focus-within:ring-2 focus-within:ring-ring/30"
          onSubmit={send}
        >
          <PromptEditor
            ref={editorRef}
            aria-label="Message the billing agent"
            className="max-h-32 min-h-9 flex-1 overflow-y-auto px-1.5 py-1.5 text-sm"
            onChange={setDraft}
            placeholder="Ask for a quote, or insert a tier from the widget…"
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
        className="order-1 h-[580px] md:order-2 md:h-auto"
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
