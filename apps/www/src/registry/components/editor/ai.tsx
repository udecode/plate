'use client';

import { cn } from 'cn';
import {
  type BasePluginInput,
  BaseParagraphPlugin,
  type ElementNode,
  type NodeKey,
  rangeEdges,
  rangeIsCollapsed,
  nodesBlock,
  nodesGet,
  nodesIsEmpty,
  selectionGet,
} from 'platejs';
import {
  type AIPluginState,
  aiHide,
  AIPlugin,
  aiShow,
  aiStop,
  aiToggleShowChanges,
} from 'platejs/ai/react';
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

const resolveOwnerEditor = (editor: Editor): Editor => {
  let current = editor;
  const seen = new Set<Editor>([current]);

  while (true) {
    const parent = (current as { readonly editor?: Editor }).editor;

    if (!parent || seen.has(parent)) break;

    seen.add(parent);
    current = parent;
  }

  return current;
};

const showAI = (editor: Editor) => {
  const owner = resolveOwnerEditor(editor);
  const selection = selectionGet(editor) ?? selectionGet(owner);
  let anchorKey: NodeKey | null = null;

  if (selection) {
    const [, end] = rangeEdges(selection);
    const endBlock =
      nodesBlock(editor, { at: end }) ?? nodesBlock(owner, { at: end });

    if (endBlock) {
      anchorKey = editor.key(endBlock[0]) ?? owner.key(endBlock[0]) ?? null;
    }
  }

  return aiShow(owner, anchorKey ? { anchorKey } : undefined);
};

const hasDetachedDraft = (state: Pick<AIPluginState, 'draftNodes' | 'mode'>) =>
  state.mode === 'detached' && state.draftNodes.length > 0;

const isTableStructure = (editor: Editor, element: ElementNode) =>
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
}: Readonly<{ editor: Editor; element: ElementNode }>) => {
  const state = resolveOwnerEditor(editor).plugin(AIPlugin).store.get();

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
  element: ElementNode;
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
    const paragraph = nodesGet(current, element, {
      type: current.plugin(BaseParagraphPlugin).schema.type,
    });

    return !!paragraph && nodesIsEmpty(current, paragraph[0]);
  });

  return (
    <div data-editor-ai-preview-wrapper="">
      <div hidden={hasDraft && replacesEmptyParagraph}>{children}</div>
      {hasDraft && rewrites && (
        <div
          className="mt-1.5 mb-1 flex items-center justify-between gap-2 select-none"
          contentEditable={false}
          data-editor-ai-preview-label=""
          data-editor-ai-surface=""
          data-editor-keep-selection-visible=""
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
              onClick={() => aiToggleShowChanges(editor)}
              onMouseDown={(event) => event.preventDefault()}
            >
              {showChanges ? 'Hide changes' : 'Show changes'}
            </button>
          )}
        </div>
      )}
      {hasDraft && (
        <div
          contentEditable={false}
          data-editor-ai-preview=""
          data-editor-ai-surface=""
          data-editor-keep-selection-visible=""
        >
          <AIChatEditor presentation={presentation} />
        </div>
      )}
      <AIMenuHost element={element} />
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
        showAI(editor);
      },
    },
    space: {
      keys: 'space',
      handler: ({ editor }) => {
        if (editor.state.readOnly) return false;

        const selection = selectionGet(editor);

        if (!selection || !rangeIsCollapsed(selection)) return false;

        const block = nodesBlock(editor);

        if (!block) return false;

        const [node] = block;
        const paragraph = editor.plugin(BaseParagraphPlugin);

        if (
          !paragraph.installed ||
          node.type !== paragraph.schema.type ||
          !nodesIsEmpty(editor, node)
        ) {
          return false;
        }

        return showAI(editor);
      },
    },
    stop: {
      keys: 'escape',
      // `AIIntegration` ends the request once the session stops.
      handler: ({ editor }) => {
        const ownerEditor = resolveOwnerEditor(editor);
        const ownerAI = ownerEditor.plugin(AIPlugin);
        const snapshot = ownerAI.installed ? ownerAI.store.get() : store.get();
        if (snapshot.status === 'streaming') {
          if (ownerAI.installed) aiStop(ownerEditor);
          else api.stop();

          return true;
        }
        if (snapshot.open || (snapshot.draftNodes?.length ?? 0) > 0) {
          if (ownerAI.installed) aiHide(ownerEditor);
          else api.hide();

          return true;
        }

        return false;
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
