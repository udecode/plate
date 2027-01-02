'use client';

import * as React from 'react';

import ContextChipsDemo from '@/registry/examples/context-chips-demo';

import { AgentComposerPanel } from './context-chips-agent-panel';
import { PromptEditorPanel } from './context-chips-prompt-panel';

export type ContextChipsMode = 'basic' | 'chips' | 'skills';

const COMPOSER_MODES: ReadonlyArray<{ id: ContextChipsMode; label: string }> = [
  { id: 'chips', label: 'Context Chips' },
  { id: 'skills', label: 'Skills & Slots' },
  { id: 'basic', label: 'Prompt Chat' },
];

export default function ContextChipsHost({
  defaultMode = 'chips',
}: {
  defaultMode?: ContextChipsMode;
}) {
  const [mode, setMode] = React.useState<ContextChipsMode>(defaultMode);

  const modeSwitcher = (
    <div
      aria-label="Composer mode"
      className="inline-flex min-w-0 items-center gap-0.5 overflow-x-auto rounded-lg bg-muted p-0.5"
      role="tablist"
    >
      {COMPOSER_MODES.map((item) => (
        <button
          aria-selected={mode === item.id}
          className="h-6 shrink-0 rounded-md px-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground aria-selected:bg-background aria-selected:text-foreground aria-selected:shadow-xs sm:px-2"
          data-composer-mode={item.id}
          key={item.id}
          onClick={() => setMode(item.id)}
          role="tab"
          type="button"
        >
          {item.label}
        </button>
      ))}
    </div>
  );

  if (mode === 'chips') {
    return <ContextChipsDemo headerStart={modeSwitcher} />;
  }

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col p-3 in-data-[block-preview]:h-full in-data-[block-preview]:max-w-5xl sm:p-4">
      <div
        className="flex h-[min(560px,calc(100dvh-1.5rem))] min-h-[460px] w-full flex-col overflow-hidden rounded-xl border bg-card shadow-xs in-data-[block-preview]:h-full in-data-[block-preview]:min-h-0"
        data-slot={
          mode === 'skills' ? 'agent-composer-demo' : 'context-chips-demo'
        }
      >
        {mode === 'skills' ? (
          <AgentComposerPanel modeSwitcher={modeSwitcher} />
        ) : (
          <PromptEditorPanel modeSwitcher={modeSwitcher} />
        )}
      </div>
    </div>
  );
}
