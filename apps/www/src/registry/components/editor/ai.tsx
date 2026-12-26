'use client';

import type { BasePluginInput } from 'platejs';
import type { WrapRootProps } from 'platejs/react';

import {
  createInlineAIKit,
  InlineAIEscapeOwner,
} from '@/registry/components/editor/ai-kit-core';
import {
  AIChatEditor,
  AILoadingBar,
  AIMenu,
  AIMenuHost,
} from '@/registry/components/editor/ai-menu';
import {
  InlineAIChatContext,
  useInlineAIChat,
} from '@/registry/components/editor/use-chat';

function AIIntegration({ children }: WrapRootProps) {
  const chat = useInlineAIChat();

  return (
    <InlineAIChatContext value={chat}>
      {children}
      <InlineAIEscapeOwner />
    </InlineAIChatContext>
  );
}

/**
 * Creates the AI plugin kit. Pass `presentation` (for example your app's static
 * plugin kit) so inline AI draft previews draw custom elements with their
 * static components instead of falling back to plain elements. Call at module
 * scope or memoize the result.
 */
export const createAIKit = (options?: {
  presentation?: readonly BasePluginInput[];
}) =>
  createInlineAIKit({
    components: {
      ChatEditor: AIChatEditor,
      Integration: AIIntegration,
      LoadingBar: AILoadingBar,
      Menu: AIMenu,
      MenuHost: AIMenuHost,
    },
    presentation: options?.presentation,
  });

export const AIKit = createAIKit();
