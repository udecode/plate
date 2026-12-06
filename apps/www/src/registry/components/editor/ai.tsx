'use client';

import { cn } from 'cn';
import {
  type BasePluginInput,
  BaseParagraphPlugin,
  type Element,
  RangeApi,
} from 'platejs';
import { type AIPluginState, AIPlugin } from 'platejs/ai/react';
import {
  type Editor,
  type RenderNodeWrapperProps,
  type WrapRootProps,
  useEditor,
  useEditorSelector,
  usePluginStore,
} from 'platejs/react';
import {
  BaseTableCellPlugin,
  BaseTablePlugin,
  BaseTableRowPlugin,
} from 'platejs/table';
import * as React from 'react';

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

const hasDetachedDraft = (state: Pick<AIPluginState, 'draftNodes' | 'mode'>) =>
  state.mode === 'detached' && state.draftNodes.length > 0;

const isTableStructure = (editor: Editor, element: Element) =>
  [BaseTablePlugin, BaseTableRowPlugin, BaseTableCellPlugin].some((plugin) => {
    const table = editor.plugin(plugin);

    return table.installed && element.type === table.schema.type;
  });

/**
 * The anchored block hosts the draft preview and the menu while inline AI is
 * open, so both sit in document flow and push the blocks below down instead
 * of covering them. Table rows and cells cannot take a wrapper element.
 */
const hostsInlineAI = ({
  editor,
  element,
}: Readonly<{ editor: Editor; element: Element }>) => {
  const state = editor.plugin(AIPlugin).store.get();

  if (!state.anchorKey || editor.key(element) !== state.anchorKey) {
    return false;
  }
  if (hasDetachedDraft(state)) return true;

  return state.open && !isTableStructure(editor, element);
};

function AIInlinePreview({
  children,
  element,
  presentation,
}: {
  children: React.ReactNode;
  element: Element;
  presentation?: readonly BasePluginInput[];
}) {
  const editor = useEditor();
  const hasDraft = usePluginStore(AIPlugin, hasDetachedDraft);
  const showChanges = usePluginStore(AIPlugin, 'showChanges');
  const hasSource = usePluginStore(
    AIPlugin,
    (state) => state.sourceText.length > 0
  );
  const turnCount = usePluginStore(AIPlugin, 'turnCount');
  const rewrites = React.use(InlineAIChatContext)?.intent === 'edit';
  const replacesEmptyParagraph = useEditorSelector((current) => {
    const paragraph = current.read.nodes.get(element, {
      type: current.plugin(BaseParagraphPlugin).schema.type,
    });

    return !!paragraph && current.read.nodes.isEmpty(paragraph[0]);
  });
  // Narrow table columns would stretch around an in-flow menu, so the menu
  // floats over table cells instead.
  const insideTableCell = useEditorSelector((current) => {
    const cell = current.plugin(BaseTableCellPlugin);
    const entry = current.read.nodes.get(element);

    return (
      cell.installed &&
      !!entry &&
      !!current.read.nodes.above({ at: entry[1], type: BaseTableCellPlugin })
    );
  });

  return (
    <div data-editor-ai-preview-wrapper="">
      <div hidden={hasDraft && replacesEmptyParagraph}>{children}</div>
      {hasDraft && rewrites && (
        <div
          className="mt-1.5 mb-1 flex items-center justify-between gap-2 select-none"
          contentEditable={false}
          data-editor-ai-preview-label=""
        >
          <span className="truncate text-xs text-muted-foreground">
            {turnCount > 1
              ? `Refined draft · Turn ${turnCount}`
              : 'Replaces selected text'}
          </span>
          {hasSource && (
            <button
              aria-pressed={showChanges}
              className={cn(
                'extend-touch-target h-6 shrink-0 rounded-full border px-2.5 text-xs transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
                showChanges
                  ? 'border-border bg-secondary font-medium text-foreground'
                  : 'border-border/80 bg-muted/60 text-muted-foreground hover:bg-muted hover:text-foreground'
              )}
              data-slot="ai-show-changes"
              type="button"
              onClick={() => editor.plugin(AIPlugin).api.toggleShowChanges()}
              onMouseDown={(event) => event.preventDefault()}
            >
              {showChanges ? 'Hide changes' : 'Show changes'}
            </button>
          )}
        </div>
      )}
      {hasDraft && (
        <div contentEditable={false} data-editor-ai-preview="">
          <AIChatEditor presentation={presentation} />
        </div>
      )}
      {!insideTableCell && <AIMenuHost element={element} />}
    </div>
  );
}

function AIIntegration({ children }: WrapRootProps) {
  const chat = useInlineAIChat();

  return <InlineAIChatContext value={chat}>{children}</InlineAIChatContext>;
}

const AIInlinePlugin = AIPlugin.extend(({ api, store }) => ({
  render: {
    // Publishing an attribute on the anchor re-renders it, so `wrapNode`
    // matches again when the menu opens, a draft lands, or both close.
    useViewElementAttributes() {
      const draft = usePluginStore(AIPlugin, hasDetachedDraft);
      const key = usePluginStore(AIPlugin, (state) =>
        state.open || hasDetachedDraft(state) ? state.anchorKey : null
      );

      if (!key) return [];

      return [
        {
          key,
          attributes: draft
            ? { 'data-editor-ai-preview-anchor': '' }
            : { 'data-editor-ai-menu-anchor': '' },
        },
      ];
    },
  },
  slots: {
    wrapNode: {
      component: AIInlinePreview,
      match: hostsInlineAI,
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
}));

/**
 * Creates the AI plugin kit. Pass `presentation` (for example your app's static
 * plugin kit) so inline AI draft previews draw custom elements with their
 * static components instead of falling back to plain elements. Call at module
 * scope or memoize the result.
 */
export const createAIKit = (options?: {
  presentation?: readonly BasePluginInput[];
}) => {
  const presentation = options?.presentation;

  if (presentation === undefined) return [AIInlinePlugin] as const;

  const Preview = ({
    children,
    element,
  }: RenderNodeWrapperProps<typeof AIInlinePlugin>) => (
    <AIInlinePreview element={element} presentation={presentation}>
      {children}
    </AIInlinePreview>
  );

  return [
    AIInlinePlugin.configure({
      slots: {
        wrapNode: {
          component: Preview,
          match: hostsInlineAI,
        },
      },
    }),
  ] as const;
};

export const AIKit = [AIInlinePlugin] as const;
