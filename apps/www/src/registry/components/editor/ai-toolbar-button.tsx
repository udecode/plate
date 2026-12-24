'use client';

import { cn } from 'cn';
import { focusEditor, hasPlugin, pluginShortcuts } from 'platejs';
import { AIPlugin, aiShow } from 'platejs/ai/react';
import {
  type Editor,
  useEditor,
  useEditorReadOnly,
  usePluginStore,
} from 'platejs/react';
import * as React from 'react';

import { useEditorActionGuard } from '@/registry/components/editor/editor';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { ToolbarButton } from '@/registry/components/editor/toolbar';
import { useShortcutProps } from '@/registry/hooks/use-shortcut-props';

/**
 * What one inline Ask AI request does with the document. `ask` answers a
 * question about the selection and never writes to the document.
 */
export type InlineAIIntent = 'ask' | 'comment' | 'edit' | 'generate' | 'table';

/** A question about the selection and its answer, shown in the menu only. */
export type InlineAIAsk = Readonly<{
  /** The Markdown answered so far; complete once `status` is `done`. */
  answer: string;
  /** Empty while the menu still waits for the question. */
  question: string;
  /** The selection the question is about, as Markdown. */
  selectionMarkdown: string;
  status: 'done' | 'prompt' | 'streaming';
}>;

export type InlineAIChatStatus = 'error' | 'ready' | 'streaming' | 'submitted';

/** The inline Ask AI controller that `AIKit` provides to its menu. */
export type InlineAIChat = Readonly<{
  /** The open question about the selection, or `null` outside ask mode. */
  ask: InlineAIAsk | null;
  /** Puts the menu in ask mode; the next `ask` submit answers in the menu. */
  beginAsk: () => void;
  /** `true` when an `InlineAITransportProvider` marks the transport as a demo. */
  demoMode: boolean;
  /** Stops any answer and leaves ask mode. The document is untouched. */
  endAsk: () => void;
  /**
   * Inserts the answer below the selection, as a tracked suggestion with
   * `suggest`. `false` when refused; the menu then shows why.
   */
  insertAsk: (options?: Readonly<{ suggest?: boolean }>) => boolean;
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

/** The Ask AI face. It follows the inline AI session of the editor around it. */
export function AIToolbarIcon() {
  const chat = React.use(InlineAIChatContext);
  const session = usePluginStore(AIPlugin, (ai) =>
    ai.status === 'streaming'
      ? ai.draftNodes.length > 0
        ? 'writing'
        : 'thinking'
      : ai.error
        ? 'blocked'
        : ai.draftNodes.length > 0 ||
            (ai.mode === 'suggestion' && ai.changeId !== null)
          ? 'confirm'
          : ai.open
            ? 'listening'
            : 'idle'
  );

  return (
    <PlateAiIcon
      blink
      state={
        session === 'thinking' || session === 'writing'
          ? session
          : chat?.status === 'submitted'
            ? 'thinking'
            : chat?.status === 'streaming'
              ? 'writing'
              : session
      }
    />
  );
}

/** Opens inline Ask AI; renders PlateAiIcon and "Ask AI" when given no children. */
export function AIToolbarButton({
  children,
  className,
  ...props
}: React.ComponentProps<typeof ToolbarButton>) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const guard = useEditorActionGuard();
  const shortcutProps = useShortcutProps(
    props,
    hasPlugin(editor, AIPlugin)
      ? pluginShortcuts(editor, AIPlugin).show?.keys
      : undefined
  );

  if (!hasPlugin(editor, AIPlugin)) return null;

  return (
    <ToolbarButton
      {...props}
      {...shortcutProps}
      className={cn(
        'transition-[color,background-color,border-color,box-shadow,opacity,scale] duration-150 ease-out active:scale-[0.97] motion-reduce:transition-none [&_svg]:text-editor-primary',
        children === undefined && 'gap-1.5 px-2',
        className
      )}
      data-slot="ai-toolbar-button"
      disabled={props.disabled || readOnly}
      onClick={() => {
        if (readOnly || (guard && !guard('ai'))) return;

        focusEditor(editor, { preventScroll: true });
        aiShow(editor);
      }}
    >
      {children ?? (
        <>
          <AIToolbarIcon />
          Ask AI
        </>
      )}
    </ToolbarButton>
  );
}
