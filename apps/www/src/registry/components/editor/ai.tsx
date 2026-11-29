'use client';

import { BaseParagraphPlugin, RangeApi } from 'platejs';
import { AIPlugin } from 'platejs/ai/react';
import {
  useEditorSelector,
  usePluginStore,
  type RenderNodeWrapperProps,
  type WrapRootProps,
} from 'platejs/react';

import {
  AIChatEditor,
  AILoadingBar,
  AIMenu,
} from '@/registry/components/editor/ai-menu';
import {
  InlineAIChatContext,
  useInlineAIChat,
} from '@/registry/components/editor/use-chat';

function AIInlinePreview({
  children,
  element,
}: RenderNodeWrapperProps<typeof AIPlugin>) {
  const replacesEmptyParagraph = useEditorSelector((editor) => {
    const paragraph = editor.read.nodes.get(element, {
      type: editor.plugin(BaseParagraphPlugin).schema.type,
    });

    return !!paragraph && editor.read.nodes.isEmpty(paragraph[0]);
  });

  return (
    <div data-editor-ai-preview-wrapper="">
      <div hidden={replacesEmptyParagraph}>{children}</div>
      <div contentEditable={false} data-editor-ai-preview="">
        <AIChatEditor />
      </div>
    </div>
  );
}

function AIIntegration({ children }: WrapRootProps) {
  const chat = useInlineAIChat();

  return <InlineAIChatContext value={chat}>{children}</InlineAIChatContext>;
}

export const AIKit = [
  AIPlugin.extend(({ api, store }) => ({
    render: {
      useViewElementAttributes() {
        const key = usePluginStore(AIPlugin, (state) =>
          state.mode === 'detached' && state.draftNodes.length > 0
            ? state.anchorKey
            : null
        );

        return key
          ? [{ key, attributes: { 'data-editor-ai-preview-anchor': '' } }]
          : [];
      },
    },
    slots: {
      wrapNode: {
        component: AIInlinePreview,
        match: ({ editor, element }) => {
          const state = store.get();

          return (
            state.mode === 'detached' &&
            state.draftNodes.length > 0 &&
            editor.key(element) === state.anchorKey
          );
        },
      },
      afterContainer: AILoadingBar,
      caret: AIMenu,
      wrapRoot: AIIntegration,
    },
    shortcuts: {
      show: {
        keys: 'mod+j',
        handler: ({ editor }) => {
          editor.plugin(AIPlugin).api.show();
        },
      },
      space: {
        keys: 'space',
        handler: ({ editor }) => {
          if (editor.read.view.isReadOnly()) return false;

          const selection = editor.read.selection();

          if (!selection || !RangeApi.isCollapsed(selection)) return false;

          const block = editor.read.nodes.block();

          if (!block) return false;

          const [node] = block;
          const paragraph = editor.plugin(BaseParagraphPlugin);

          if (
            !paragraph.installed ||
            node.type !== paragraph.schema.type ||
            !editor.read.nodes.isEmpty(node)
          ) {
            return false;
          }

          return editor.plugin(AIPlugin).api.show();
        },
      },
      stop: {
        keys: 'escape',
        // `AIIntegration` ends the request once the session stops.
        handler: () => {
          if (store.get().status !== 'streaming') return false;

          api.stop();

          return true;
        },
      },
    },
  })),
];
