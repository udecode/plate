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

function PendingAIMenuFallback() {
  const editor = useEditor();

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

  return null;
}

export function createLazyAIKit(
  options: {
    lazy?: LazyComponentLoader;
    presentation?: readonly Plugin[];
  } = {}
) {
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

    return (
      <React.Suspense fallback={null}>
        <LazyAILoadingBar />
      </React.Suspense>
    );
  }

  function LazyAIMenuSlot() {
    const open = usePluginStore(AIPlugin, 'isOpen');

    if (!open) return null;

    return (
      <React.Suspense fallback={<PendingAIMenuFallback />}>
        <LazyAIMenu />
      </React.Suspense>
    );
  }

  function LazyAIIntegration({ children }: SlotProps) {
    const { createDemoTransport, demoMode } = React.useContext(DemoAiContext);
    const active = usePluginStore(AIPlugin, isAiActive);
    const activated = useLatch(active);
    const [chat, setChat] = React.useState<InlineAIChat | null>(null);
    const publishChat = React.useCallback((next: InlineAIChat | null) => {
      setChat((current) => (current === next ? current : next));
    }, []);

    return (
      <InlineAIChatContext value={chat}>
        {children}
        <InlineAIEscapeOwner />
        {activated && (
          <React.Suspense fallback={null}>
            <LazyInlineAIChatBridge
              createDemoTransport={createDemoTransport}
              demoMode={demoMode}
              onChat={publishChat}
            />
          </React.Suspense>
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
