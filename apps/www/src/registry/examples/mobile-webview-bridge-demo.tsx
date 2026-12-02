'use client';

import {
  BoldIcon,
  Heading2Icon,
  ItalicIcon,
  ListIcon,
  LockIcon,
  LockOpenIcon,
  QuoteIcon,
  Redo2Icon,
  RefreshCwIcon,
  UnderlineIcon,
  Undo2Icon,
} from 'lucide-react';
import type { Value } from 'platejs';
import { createEditor, EditorRoot } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { ListKit } from '@/registry/components/editor/list';
import {
  attachEditorMobileBridge,
  createMobileBridgeHostController,
  type MobileBridgeHandle,
  type MobileEditorStateSnapshot,
  type MobileEditorToHostMessage,
  type MobileHostToEditorMessage,
  parseMobileEditorMessage,
} from '@/registry/components/editor/mobile-webview-bridge';

type WireLogEntry = {
  direction: 'editor->host' | 'host->editor';
  id: number;
  payload: MobileEditorToHostMessage | MobileHostToEditorMessage;
};

const INITIAL_VALUE: Value = [
  {
    children: [{ text: 'Mobile WebView Bridge' }],
    level: 2,
    type: 'heading',
  },
  {
    children: [
      { text: 'Edit here, toggle native toolbar buttons below, or trigger a ' },
      { bold: true, text: 'WKWebView reload' },
      { text: ' to see automatic ' },
      { code: true, text: 'lastContent' },
      { text: ' replay.' },
    ],
    type: 'paragraph',
  },
];

const INSET_PRESETS = [0, 120, 240] as const;

function SimulatedWebView({
  onBridgeReady,
  onPostToHost,
}: {
  onBridgeReady: (handle: MobileBridgeHandle | null) => void;
  onPostToHost: (serialized: string) => void;
}) {
  const [editor] = React.useState(() =>
    createEditor({
      plugins: [...BasicBlocksKit, ...BasicMarksKit, ...ListKit],
    })
  );
  const [readOnly, setReadOnly] = React.useState(false);
  const [insetBottom, setInsetBottom] = React.useState(0);
  const surfaceRef = React.useRef<HTMLDivElement | null>(null);

  React.useEffect(() => {
    const handle = attachEditorMobileBridge(editor, {
      insetTarget: surfaceRef.current,
      onInsetChange: setInsetBottom,
      onReadOnlyChange: setReadOnly,
      transport: {
        postMessage: onPostToHost,
      },
    });

    onBridgeReady(handle);

    return () => {
      onBridgeReady(null);
      handle.dispose();
    };
  }, [editor, onBridgeReady, onPostToHost]);

  return (
    <div
      className="flex min-h-0 flex-1 flex-col bg-background"
      data-inset-bottom={insetBottom}
      data-slot="mobile-webview-surface"
      ref={surfaceRef}
      style={{
        paddingBottom: 'var(--editor-mobile-inset-bottom, 0px)',
      }}
    >
      <EditorRoot editor={editor} readOnly={readOnly}>
        <EditorFrame className="min-h-0 flex-1">
          <EditorContainer className="h-full overflow-y-auto overscroll-contain bg-background">
            <Editor
              aria-label="Simulated mobile WebView editor"
              className="px-4 pt-3 pb-6 text-sm leading-relaxed [&_h2]:mb-2 [&_h2]:text-base [&_h2]:font-semibold [&_p]:mb-2"
              placeholder="Write inside the WebView..."
              variant="none"
            />
          </EditorContainer>
        </EditorFrame>
      </EditorRoot>
    </div>
  );
}

export default function MobileWebViewBridgeDemo() {
  const [webViewKey, setWebViewKey] = React.useState(0);
  const [reloads, setReloads] = React.useState(0);
  const [insetBottom, setInsetBottom] = React.useState<number>(0);
  const [readOnly, setReadOnly] = React.useState(false);
  const [ready, setReady] = React.useState(false);
  const [editorState, setEditorState] =
    React.useState<MobileEditorStateSnapshot | null>(null);
  const [wireLog, setWireLog] = React.useState<WireLogEntry[]>([]);

  const [session] = React.useState(() => {
    let activeBridge: MobileBridgeHandle | null = null;
    let nextLogId = 1;

    const pushLog = (
      direction: WireLogEntry['direction'],
      payload: MobileEditorToHostMessage | MobileHostToEditorMessage
    ) => {
      const id = nextLogId;
      nextLogId += 1;

      setWireLog((previous) =>
        [{ direction, id, payload }, ...previous].slice(0, 10)
      );
    };

    const host = createMobileBridgeHostController({
      initialValue: INITIAL_VALUE,
      onReady: () => setReady(true),
      onState: (snapshot) => setEditorState(snapshot),
      send: (message) => {
        pushLog('host->editor', message);
        activeBridge?.receive(JSON.stringify(message));
      },
    });

    return {
      host,
      onBridgeReady: (handle: MobileBridgeHandle | null) => {
        activeBridge = handle;
      },
      onPostToHost: (serialized: string) => {
        const parsed = parseMobileEditorMessage(serialized);
        if (parsed) pushLog('editor->host', parsed);
        host.handleWebViewMessage(serialized);
      },
    };
  });

  const runHostCommand = (name: string) => {
    void session.host.sendCommand(name).catch(() => {});
  };

  const simulateReload = () => {
    setReady(false);
    session.host.handleWebViewTerminate();
    setReloads((count) => count + 1);
    setWebViewKey((current) => current + 1);
  };

  const toggleReadOnly = () => {
    const next = !readOnly;
    setReadOnly(next);
    session.host.setReadOnly(next);
  };

  const applyInset = (bottom: number) => {
    setInsetBottom(bottom);
    session.host.setInset(bottom);
  };

  const active = editorState?.active ?? {};

  return (
    <div
      className="grid w-full gap-4 p-4 md:grid-cols-[minmax(0,390px)_minmax(0,1fr)]"
      data-slot="mobile-webview-bridge-demo"
    >
      <div className="flex h-[460px] flex-col overflow-hidden rounded-2xl border bg-background shadow-sm">
        <header className="flex shrink-0 items-center justify-between border-b bg-muted/40 px-3.5 py-2 text-xs">
          <span className="font-medium text-foreground">
            Native Host + WebView
          </span>
          <span
            className={
              ready
                ? 'rounded-full bg-emerald-500/15 px-2 py-0.5 font-medium text-emerald-700 dark:text-emerald-300'
                : 'rounded-full bg-amber-500/15 px-2 py-0.5 font-medium text-amber-700 dark:text-amber-300'
            }
            data-slot="mobile-bridge-status"
          >
            {ready ? `Ready (${reloads} reloads)` : 'Reloading'}
          </span>
        </header>

        <SimulatedWebView
          key={webViewKey}
          onBridgeReady={session.onBridgeReady}
          onPostToHost={session.onPostToHost}
        />

        <div
          aria-label="Native host formatting toolbar"
          className="flex shrink-0 items-center gap-1 overflow-x-auto border-t bg-muted/30 px-2 py-1.5"
          data-slot="mobile-host-toolbar"
          onMouseDown={(event) => event.preventDefault()}
          role="toolbar"
          tabIndex={-1}
        >
          {[
            {
              icon: <BoldIcon className="size-3.5" />,
              label: 'Bold',
              name: 'bold',
            },
            {
              icon: <ItalicIcon className="size-3.5" />,
              label: 'Italic',
              name: 'italic',
            },
            {
              icon: <UnderlineIcon className="size-3.5" />,
              label: 'Underline',
              name: 'underline',
            },
            {
              icon: <Heading2Icon className="size-3.5" />,
              label: 'Heading 2',
              name: 'h2',
            },
            {
              icon: <QuoteIcon className="size-3.5" />,
              label: 'Blockquote',
              name: 'blockquote',
            },
            {
              icon: <ListIcon className="size-3.5" />,
              label: 'Bulleted list',
              name: 'bulletedList',
            },
          ].map(({ icon, label, name }) => (
            <Button
              aria-label={label}
              aria-pressed={Boolean(active[name])}
              className="size-8 shrink-0 p-0"
              disabled={!ready || readOnly}
              key={name}
              onClick={() => runHostCommand(name)}
              size="xs"
              type="button"
              variant={active[name] ? 'secondary' : 'ghost'}
            >
              {icon}
            </Button>
          ))}
          <div className="mx-1 h-4 w-px bg-border" />
          <Button
            aria-label="Undo"
            className="size-8 shrink-0 p-0"
            disabled={!ready || !editorState?.canUndo}
            onClick={() => runHostCommand('undo')}
            size="xs"
            type="button"
            variant="ghost"
          >
            <Undo2Icon className="size-3.5" />
          </Button>
          <Button
            aria-label="Redo"
            className="size-8 shrink-0 p-0"
            disabled={!ready || !editorState?.canRedo}
            onClick={() => runHostCommand('redo')}
            size="xs"
            type="button"
            variant="ghost"
          >
            <Redo2Icon className="size-3.5" />
          </Button>
        </div>
      </div>

      <div className="flex h-[460px] flex-col overflow-hidden rounded-2xl border bg-background">
        <div className="flex flex-wrap items-center gap-2 border-b bg-muted/30 p-3">
          <Button
            onClick={simulateReload}
            size="xs"
            type="button"
            variant="outline"
          >
            <RefreshCwIcon className="size-3.5" />
            Simulate WKWebView Reload
          </Button>
          <Button
            onClick={toggleReadOnly}
            size="xs"
            type="button"
            variant={readOnly ? 'secondary' : 'outline'}
          >
            {readOnly ? (
              <LockIcon className="size-3.5" />
            ) : (
              <LockOpenIcon className="size-3.5" />
            )}
            {readOnly ? 'Read-only' : 'Editable'}
          </Button>
          <div className="flex items-center gap-1 text-xs text-muted-foreground">
            <span>Inset:</span>
            {INSET_PRESETS.map((preset) => (
              <Button
                key={preset}
                onClick={() => applyInset(preset)}
                size="xs"
                type="button"
                variant={insetBottom === preset ? 'secondary' : 'ghost'}
              >
                {preset}px
              </Button>
            ))}
          </div>
        </div>

        <div className="flex items-center justify-between border-b px-3 py-1.5 text-xs text-muted-foreground">
          <span>JSON postMessage frames (10ms coalesced state)</span>
          <button
            className="hover:text-foreground"
            onClick={() => setWireLog([])}
            type="button"
          >
            Clear
          </button>
        </div>

        <div
          className="min-h-0 flex-1 space-y-1.5 overflow-y-auto p-3 font-mono text-[11px]"
          data-slot="mobile-bridge-wire-log"
        >
          {wireLog.map((entry) => (
            <div
              className="rounded-md border bg-muted/25 px-2.5 py-1.5"
              key={entry.id}
            >
              <span
                className={
                  entry.direction === 'host->editor'
                    ? 'mr-2 font-semibold text-blue-600 dark:text-blue-400'
                    : 'mr-2 font-semibold text-emerald-600 dark:text-emerald-400'
                }
              >
                {entry.direction}
              </span>
              <span className="break-all text-foreground/85">
                {JSON.stringify(entry.payload)}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
