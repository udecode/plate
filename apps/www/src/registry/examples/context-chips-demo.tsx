'use client';

import * as React from 'react';

import {
  ContextChipsPanel,
  PromptChatPanel,
  SkillsSlotsPanel,
} from '@/registry/examples/context-chips-panels';

export type ContextChipsMode = 'basic' | 'chips' | 'skills';

const COMPOSER_MODES: ReadonlyArray<{ id: ContextChipsMode; label: string }> = [
  { id: 'chips', label: 'Context Chips' },
  { id: 'skills', label: 'Skills & Slots' },
  { id: 'basic', label: 'Prompt Chat' },
];

export function ContextChipsDemo({
  defaultMode = 'chips',
}: {
  defaultMode?: ContextChipsMode;
}) {
  const [mode, setMode] = React.useState<ContextChipsMode>(defaultMode);

  const modeSwitcher = (
    <div
      aria-label="Composer mode"
      className="inline-flex max-w-full items-center gap-0.5 overflow-x-auto rounded-lg bg-muted p-0.5"
      role="tablist"
    >
      {COMPOSER_MODES.map((item) => (
        <button
          aria-selected={mode === item.id}
          className="h-6 shrink-0 rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground aria-selected:bg-background aria-selected:text-foreground aria-selected:shadow-xs"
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

  return (
    <div className="mx-auto max-w-3xl p-3 sm:p-4">
      <div
        className="flex h-[min(524px,calc(100dvh-1.5rem))] min-h-[460px] w-full flex-col overflow-hidden rounded-xl border bg-card shadow-xs"
        data-slot="context-chips-demo"
      >
        {mode === 'chips' ? (
          <ContextChipsPanel modeSwitcher={modeSwitcher} />
        ) : mode === 'skills' ? (
          <SkillsSlotsPanel modeSwitcher={modeSwitcher} />
        ) : (
          <PromptChatPanel modeSwitcher={modeSwitcher} />
        )}
      </div>
    </div>
  );
}

export default ContextChipsDemo;
