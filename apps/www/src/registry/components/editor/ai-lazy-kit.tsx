'use client';

import { cn } from 'cn';
import {
  type BasePluginInput,
  BaseParagraphPlugin,
  type ElementNode,
  rangeIsCollapsed,
  nodesBlock,
  nodesGet,
  nodesIsEmpty,
  selectionGet,
  getPluginStore,
  pluginElementType,
  hasPlugin,
  provide,
  keymap,
  slotFacet,
} from 'platejs';
import {
  type AIPluginState,
  AIPlugin,
  aiShow,
  aiStop,
  aiToggleShowChanges,
  aiHide,
} from 'platejs/ai/react';
import {
  type Editor,
  nodeViews,
  provideViewFeature,
  type WrapRootProps,
  useEditor,
  useEditorSelector,
  usePluginStore,
  reactRenderFacet,
  withReactExtensions,
} from 'platejs/react';
import {
  BaseTableCellPlugin,
  BaseTablePlugin,
  BaseTableRowPlugin,
} from 'platejs/table';
import * as React from 'react';

import type { DemoTransportFactory } from './ai-lazy-runtime';
import { type InlineAIChat, InlineAIChatContext } from './ai-toolbar-button';
import {
  type LazyComponentLoader,
  createRetryableLoader,
  useLatch,
} from './lazy-kit-helpers';

type DemoAiContextValue = Readonly<{
  createDemoTransport?: DemoTransportFactory;
  demoMode: boolean;
}>;

const DemoAiContext = React.createContext<DemoAiContextValue>({
  demoMode: false,
});

export function DemoAiProvider({
  children,
  createDemoTransport,
  demoMode,
}: React.PropsWithChildren<{
  createDemoTransport?: DemoTransportFactory;
  demoMode: boolean;
}>) {
  const value = React.useMemo(
    () => ({ createDemoTransport, demoMode }),
    [createDemoTransport, demoMode]
  );

  return (
    <DemoAiContext.Provider value={value}>{children}</DemoAiContext.Provider>
  );
}

const loadAiRuntime = createRetryableLoader(() => import('./ai-lazy-runtime'));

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

const hasDetachedDraft = (state: Pick<AIPluginState, 'draftNodes' | 'mode'>) =>
  state.mode === 'detached' && state.draftNodes.length > 0;

const isAiActive = (
  state: Pick<AIPluginState, 'draftNodes' | 'mode' | 'open' | 'status'>
) => state.open || state.status === 'streaming' || hasDetachedDraft(state);

const isTableStructure = (editor: Editor, element: ElementNode) =>
  [BaseTablePlugin, BaseTableRowPlugin, BaseTableCellPlugin].some(
    (plugin) =>
      hasPlugin(editor, plugin) &&
      element.type === pluginElementType(editor, plugin)
  );

const hostsInlineAI = ({
  editor,
  element,
}: Readonly<{ editor: Editor; element: ElementNode }>) => {
  const state = getPluginStore<AIPluginState>(editor, AIPlugin).get();

  if (!state.anchorKey || editor.key(element) !== state.anchorKey) {
    return false;
  }
  if (hasDetachedDraft(state)) return true;

  return state.open && !isTableStructure(editor, element);
};

function PendingAIMenuFallback() {
  const editor = useEditor();

  React.useEffect(
    () =>
      editor.subscribeCommit((commit) => {
        if (
          !commit.changed.has('document') ||
          commit.tags.includes('collaboration') ||
          commit.tags.includes('collaboration-snapshot')
        ) {
          return;
        }
        const state = getPluginStore<AIPluginState>(editor, AIPlugin).get();

        if (state.open && state.status === 'idle' && state.mode === null) {
          aiHide(editor);
        }
      }),
    [editor]
  );

  return null;
}

export function createLazyAIKit(options: { lazy?: LazyComponentLoader } = {}) {
  const lazy = options.lazy ?? React.lazy;
  const LazyInlineAIChatBridge = lazy(() =>
    loadAiRuntime().then((m) => ({ default: m.LazyInlineAIChatBridge }))
  );
  const LazyAIChatEditor = lazy(() =>
    loadAiRuntime().then((m) => ({ default: m.AIChatEditor }))
  );
  const LazyAIMenuHost = lazy(() =>
    loadAiRuntime().then((m) => ({ default: m.AIMenuHost }))
  );
  const LazyAILoadingBar = lazy(() =>
    loadAiRuntime().then((m) => ({ default: m.AILoadingBar }))
  );
  const LazyAIMenu = lazy(() =>
    loadAiRuntime().then((m) => ({ default: m.AIMenu }))
  );

  function LazyAIInlinePreview({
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
        type: pluginElementType(current, BaseParagraphPlugin),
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
                onClick={() => aiToggleShowChanges(editor)}
                onMouseDown={(event) => event.preventDefault()}
                type="button"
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
            <React.Suspense fallback={null}>
              <LazyAIChatEditor presentation={presentation} />
            </React.Suspense>
          </div>
        )}
        {/* Keep the non-editable boundary synchronous outside Suspense so
            Plite's DOM integrity observer ignores the lazy AIMenuHost insertion. */}
        <div contentEditable={false}>
          <React.Suspense fallback={null}>
            <LazyAIMenuHost element={element} />
          </React.Suspense>
        </div>
      </div>
    );
  }

  function LazyAILoadingBarSlot() {
    const chat = React.use(InlineAIChatContext);
    const active = usePluginStore(
      AIPlugin,
      (state) => state.status === 'streaming' && state.mode === 'detached'
    );
    const mode = usePluginStore(AIPlugin, 'mode');
    const busy =
      (chat?.status === 'submitted' || chat?.status === 'streaming') &&
      mode === 'detached' &&
      !chat.ask;

    if (!active && !busy) return null;

    return (
      <React.Suspense fallback={null}>
        <LazyAILoadingBar />
      </React.Suspense>
    );
  }

  function LazyAIMenuSlot() {
    const open = usePluginStore(AIPlugin, 'open');

    if (!open) return null;

    return (
      <React.Suspense fallback={<PendingAIMenuFallback />}>
        <LazyAIMenu />
      </React.Suspense>
    );
  }

  function LazyAIIntegration({ children }: WrapRootProps) {
    const { createDemoTransport, demoMode } = React.useContext(DemoAiContext);
    const active = usePluginStore(AIPlugin, isAiActive);
    const activated = useLatch(active);
    const [chat, setChat] = React.useState<InlineAIChat | null>(null);

    return (
      <InlineAIChatContext value={chat}>
        {children}
        {activated && (
          <React.Suspense fallback={null}>
            <LazyInlineAIChatBridge
              createDemoTransport={createDemoTransport}
              demoMode={demoMode}
              onChat={setChat}
            />
          </React.Suspense>
        )}
      </InlineAIChatContext>
    );
  }

  const LazyAIInlinePlugin = withReactExtensions(AIPlugin, () => [
    provideViewFeature(nodeViews()),
    provide(reactRenderFacet, {
      pluginKey: AIPlugin.key,
      render: {
        useViewElementAttributes: (() => {
          const draft = usePluginStore(AIPlugin, hasDetachedDraft);
          const key = usePluginStore(AIPlugin, (state) =>
            state.open || hasDetachedDraft(state) ? state.anchorKey : null
          );

          if (!key) return [];

          return [
            {
              attributes: draft
                ? { 'data-editor-ai-preview-anchor': '' }
                : { 'data-editor-ai-menu-anchor': '' },
              key,
            },
          ];
        }) as any,
      },
      type: AIPlugin.key,
    }),
    keymap(AIPlugin.key, {
      show: {
        handler: ({ editor }) => {
          aiShow(editor);
        },
        keys: 'mod+j',
      },
      space: {
        handler: ({ editor }) => {
          if (editor.state.readOnly) return false;

          const selection = selectionGet(editor);

          if (!selection || !rangeIsCollapsed(selection)) return false;

          const block = nodesBlock(editor);

          if (!block) return false;

          const [node] = block;
          if (
            !hasPlugin(editor, BaseParagraphPlugin) ||
            node.type !== pluginElementType(editor, BaseParagraphPlugin) ||
            !nodesIsEmpty(editor, node)
          ) {
            return false;
          }

          return aiShow(editor);
        },
        keys: 'space',
      },
      stop: {
        handler: ({ editor }) => {
          const ownerEditor = resolveOwnerEditor(editor);
          const snapshot = getPluginStore<AIPluginState>(
            ownerEditor,
            AIPlugin
          ).get();
          if (snapshot.status === 'streaming') {
            aiStop(ownerEditor);

            return true;
          }
          if (snapshot.open || (snapshot.draftNodes?.length ?? 0) > 0) {
            aiHide(ownerEditor);

            return true;
          }

          return false;
        },
        keys: 'escape',
      },
    }),
    provide(slotFacet, {
      component: LazyAILoadingBarSlot,
      name: 'afterContainer',
      pluginKey: AIPlugin.key,
    }),
    provide(slotFacet, {
      component: LazyAIMenuSlot,
      name: 'caret',
      pluginKey: AIPlugin.key,
    }),
    provide(slotFacet, {
      component: {
        component: LazyAIInlinePreview,
        match: hostsInlineAI,
      },
      name: 'wrapNode',
      pluginKey: AIPlugin.key,
    }),
    provide(slotFacet, {
      component: LazyAIIntegration,
      name: 'wrapRoot',
      pluginKey: AIPlugin.key,
    }),
  ]);

  return [LazyAIInlinePlugin] as const;
}
