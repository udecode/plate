'use client';

import type { Plugin } from 'platejs';
import { hasEdits } from 'platejs';
import { aiClose, AIPlugin } from 'platejs/ai/react';
import { type SlotProps, useEditor, usePluginStore } from 'platejs/react';
import * as React from 'react';

import {
  createInlineAIKit,
  getAIState,
  InlineAIEscapeOwner,
  isAiActive,
} from './ai-kit-core';
import type { DemoTransportFactory } from './ai-lazy-runtime';
import { type InlineAIChat, InlineAIChatContext } from './ai-toolbar-button';
import { lazyComponent } from './lazy-component';
import {
  type LazyComponentLoader,
  createRetryableLoader,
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

type PromptProps = {
  draft: [string, React.Dispatch<React.SetStateAction<string>>];
};

function PendingAIMenuFallback({
  draft: [value, setValue],
  failed,
}: PromptProps & { failed?: boolean }) {
  const editor = useEditor();
  const input = React.useRef<HTMLInputElement>(null);

  React.useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true });
  }, []);

  React.useEffect(
    () =>
      editor.subscribe((commit) => {
        if (
          !hasEdits(commit) ||
          commit.change.tags.includes('collaboration') ||
          commit.change.tags.includes('collaboration-snapshot')
        ) {
          return;
        }
        const state = getAIState(editor);

        if (
          state.isOpen &&
          state.status === 'idle' &&
          state.changeId === null &&
          state.nodes.length === 0
        ) {
          aiClose(editor);
        }
      }),
    [editor]
  );

  React.useEffect(() => {
    const ownerDocument = input.current?.ownerDocument;
    if (!ownerDocument) return undefined;

    const ownerWindow = ownerDocument.defaultView ?? ownerDocument;
    const onPointerDown = (event: Event) => {
      const { target } = event;
      if (!(target instanceof Node)) return;
      const el = target instanceof Element ? target : target.parentElement;
      if (
        el?.closest('[data-editor-ai-surface], [data-slot="ai-toolbar-button"]')
      ) {
        return;
      }
      aiClose(editor);
    };

    ownerWindow.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      ownerWindow.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [editor]);

  return (
    <div
      className="sticky bottom-2 z-10 mx-auto flex w-[min(44rem,calc(100%-2rem))] items-center gap-2 rounded-xl border bg-popover px-3 py-1 shadow-md"
      data-editor-ai-surface=""
      data-editor-keep-selection-visible=""
    >
      <input
        ref={input}
        aria-label="Ask AI"
        className="h-9 min-w-0 flex-1 bg-transparent text-base outline-none md:text-sm"
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.preventDefault();
        }}
        placeholder="Ask AI anything..."
        value={value}
      />
      {failed && (
        <span role="status" className="text-sm">
          Reopen AI to try again.
        </span>
      )}
    </div>
  );
}

export function createLazyAIKit(
  options: {
    lazy?: LazyComponentLoader;
    presentation?: readonly Plugin[];
  } = {}
) {
  const { lazy } = options;
  const LazyInlineAIChatBridge = lazyComponent(
    async () => {
      const mod = await loadAiRuntime();
      return { default: mod.LazyInlineAIChatBridge };
    },
    { lazy }
  );
  const LazyAIChatEditor = lazyComponent(
    async () => {
      const mod = await loadAiRuntime();
      return { default: mod.AIChatEditor };
    },
    { lazy }
  );
  const LazyAIMenuHost = lazyComponent(
    async () => {
      const mod = await loadAiRuntime();
      return { default: mod.AIMenuHost };
    },
    { lazy }
  );
  const LazyAILoadingBar = lazyComponent(
    async () => {
      const mod = await loadAiRuntime();
      return { default: mod.AILoadingBar };
    },
    { lazy }
  );
  const LazyAIMenu = lazyComponent<PromptProps & { pending: React.ReactNode }>(
    async () => {
      const mod = await loadAiRuntime();
      return { default: mod.AIMenu };
    },
    {
      fallback: ({ pending }) => pending,
      failed: ({ draft }) => <PendingAIMenuFallback draft={draft} failed />,
      lazy,
    }
  );

  function LazyAILoadingBarSlot() {
    const chat = React.use(InlineAIChatContext);
    const active = usePluginStore(
      AIPlugin,
      (state) => state.status === 'streaming' && state.changeId === null
    );
    const hasSuggestion = usePluginStore(
      AIPlugin,
      (state) => state.changeId !== null
    );
    const busy =
      (chat?.status === 'submitted' || chat?.status === 'streaming') &&
      !hasSuggestion &&
      !chat.ask &&
      chat.intent !== 'comment';

    if (!active && !busy) return null;

    return <LazyAILoadingBar />;
  }

  function OpenAIMenu() {
    const draft = React.useState('');
    return (
      <LazyAIMenu
        draft={draft}
        pending={<PendingAIMenuFallback draft={draft} />}
      />
    );
  }

  function LazyAIMenuSlot() {
    const open = usePluginStore(AIPlugin, 'isOpen');
    return open ? <OpenAIMenu /> : null;
  }

  function LazyAIIntegration({ children }: SlotProps) {
    const { createDemoTransport, demoMode } = React.useContext(DemoAiContext);
    const active = usePluginStore(AIPlugin, isAiActive);
    const [chat, setChat] = React.useState<InlineAIChat | null>(null);
    const publishChat = React.useCallback((next: InlineAIChat | null) => {
      setChat((current) => (current === next ? current : next));
    }, []);

    return (
      <InlineAIChatContext value={chat}>
        {children}
        <InlineAIEscapeOwner />
        {(active || chat) && (
          <LazyInlineAIChatBridge
            createDemoTransport={createDemoTransport}
            demoMode={demoMode}
            onChat={publishChat}
          />
        )}
      </InlineAIChatContext>
    );
  }

  return createInlineAIKit({
    components: {
      ChatEditor: LazyAIChatEditor,
      Integration: LazyAIIntegration,
      LoadingBar: LazyAILoadingBarSlot,
      Menu: LazyAIMenuSlot,
      MenuHost: LazyAIMenuHost,
    },
    presentation: options.presentation,
    suspense: true,
  });
}
