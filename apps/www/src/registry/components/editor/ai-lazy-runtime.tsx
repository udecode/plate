'use client';

import type { ChatTransport, UIMessage } from 'ai';
import * as React from 'react';

import { AIChatEditor, AILoadingBar, AIMenu, AIMenuHost } from './ai-menu';
import { createRetryableLoader } from './lazy-kit-helpers';
import {
  type InlineAIChat,
  InlineAITransportProvider,
  useInlineAIChat,
} from './use-chat';

export type DemoTransportFactory = () =>
  | ChatTransport<UIMessage>
  | Promise<ChatTransport<UIMessage>>;

function createDeferredTransport(
  load: DemoTransportFactory
): ChatTransport<UIMessage> {
  const get = createRetryableLoader(() => Promise.resolve().then(load));

  return {
    reconnectToStream: (options) =>
      get().then((transport) => transport.reconnectToStream(options)),
    sendMessages: (options) =>
      get().then((transport) => transport.sendMessages(options)),
  };
}

function InlineAIChatPublisher({
  onChat,
}: {
  onChat: (chat: InlineAIChat | null) => void;
}) {
  const chat = useInlineAIChat();
  const lastPublishedRef = React.useRef<InlineAIChat | null>(null);

  React.useEffect(() => {
    if (lastPublishedRef.current === chat) return;

    lastPublishedRef.current = chat;
    onChat(chat);
  }, [chat, onChat]);

  React.useEffect(
    () => () => {
      lastPublishedRef.current = null;
      onChat(null);
    },
    [onChat]
  );

  return null;
}

function DemoInlineAIChatPublisher({
  createDemoTransport,
  onChat,
}: {
  createDemoTransport: DemoTransportFactory;
  onChat: (chat: InlineAIChat | null) => void;
}) {
  const [demoTransport] = React.useState(() =>
    createDeferredTransport(createDemoTransport)
  );

  return (
    <InlineAITransportProvider demoMode transport={demoTransport}>
      <InlineAIChatPublisher onChat={onChat} />
    </InlineAITransportProvider>
  );
}

export function LazyInlineAIChatBridge({
  createDemoTransport,
  demoMode,
  onChat,
}: {
  createDemoTransport?: DemoTransportFactory;
  demoMode: boolean;
  onChat: (chat: InlineAIChat | null) => void;
}) {
  if (demoMode && createDemoTransport) {
    return (
      <DemoInlineAIChatPublisher
        createDemoTransport={createDemoTransport}
        onChat={onChat}
      />
    );
  }

  return <InlineAIChatPublisher onChat={onChat} />;
}

export { AIChatEditor, AILoadingBar, AIMenu, AIMenuHost };
