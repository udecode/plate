'use client';

import { cn } from 'cn';
import { AIPlugin } from 'platejs/ai/react';
import { type Editor, useEditor, useEditorReadOnly } from 'platejs/react';
import * as React from 'react';

import { useEditorActionGuard } from '@/registry/components/editor/editor';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { ToolbarButton } from '@/registry/components/editor/toolbar';
import { useShortcutProps } from '@/registry/hooks/use-shortcut-props';

/** What one inline Ask AI request does with the document. */
export type InlineAIIntent = 'comment' | 'edit' | 'generate' | 'table';

export type InlineAIChatStatus = 'error' | 'ready' | 'streaming' | 'submitted';

/** The inline Ask AI controller that `AIKit` provides to its menu. */
export type InlineAIChat = Readonly<{
  /** `true` when an `InlineAITransportProvider` marks the transport as a demo. */
  demoMode: boolean;
  /** The intent of the latest request, or `null` before the first one. */
  intent: InlineAIIntent | null;
  /** `submitted` until the first chunk arrives, then `streaming`. */
  status: InlineAIChatStatus;
  /** The latest error or refusal, shown in the menu. */
  error: string | null;
  /** Discards the latest output and sends its prompt again. */
  reload: () => boolean;
  /** Stops the request and closes the menu. */
  reset: () => void;
  /** Stops the request and keeps what already landed for review. */
  stop: () => void;
  /**
   * Sends `prompt` about the current selection; `false` when refused. While a
   * draft is in review, `prompt` refines that draft instead of starting over.
   */
  submit: (
    prompt: string,
    options?: Readonly<{ editor?: Editor; intent?: InlineAIIntent }>
  ) => boolean;
}>;

/** Provided by `AIKit` around each editor root. */
export const InlineAIChatContext = React.createContext<InlineAIChat | null>(
  null
);

/** Opens inline Ask AI; renders PlateAiIcon and "Ask AI" when given no children. */
export function AIToolbarButton({
  children,
  className,
  ...props
}: React.ComponentProps<typeof ToolbarButton>) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const ai = editor.plugin(AIPlugin);
  const guard = useEditorActionGuard();
  const shortcutProps = useShortcutProps(
    props,
    ai.installed ? ai.shortcuts.show?.keys : undefined
  );

  if (!ai.installed) return null;

  return (
    <ToolbarButton
      {...props}
      {...shortcutProps}
      className={cn(
        '[&_svg]:text-cyan-700 dark:[&_svg]:text-cyan-300',
        children === undefined && 'gap-1.5 px-2',
        className
      )}
      data-slot="ai-toolbar-button"
      disabled={props.disabled || readOnly}
      onClick={() => {
        if (readOnly || (guard && !guard('ai'))) return;

        ai.api.show();
      }}
    >
      {children ?? (
        <>
          <PlateAiIcon />
          Ask AI
        </>
      )}
    </ToolbarButton>
  );
}
