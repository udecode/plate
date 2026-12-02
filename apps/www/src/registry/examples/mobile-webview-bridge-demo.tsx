'use client';

import { cn } from 'cn';
import {
  BoldIcon,
  ChevronDownIcon,
  Heading2Icon,
  ItalicIcon,
  KeyboardIcon,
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
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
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
    children: [{ text: 'Lisbon trip notes' }],
    level: 2,
    type: 'heading',
  },
  {
    children: [
      { text: 'Format this note with the ' },
      { bold: true, text: 'native toolbar' },
      { text: ' below. Reload the WebView and the draft comes right back.' },
    ],
    type: 'paragraph',
  },
];

const KEYBOARD_HEIGHT = 216;

const KEYBOARD_ROWS = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'].map((row) =>
  row.split('')
);

const TOOLBAR_COMMANDS: ReadonlyArray<{
  icon: React.ReactNode;
  label: string;
  name: string;
}> = [
  { icon: <BoldIcon className="size-4" />, label: 'Bold', name: 'bold' },
  { icon: <ItalicIcon className="size-4" />, label: 'Italic', name: 'italic' },
  {
    icon: <UnderlineIcon className="size-4" />,
    label: 'Underline',
    name: 'underline',
  },
  { icon: <Heading2Icon className="size-4" />, label: 'Heading 2', name: 'h2' },
  {
    icon: <QuoteIcon className="size-4" />,
    label: 'Blockquote',
    name: 'blockquote',
  },
  {
    icon: <ListIcon className="size-4" />,
    label: 'Bulleted list',
    name: 'bulletedList',
  },
];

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
              aria-label="Mobile WebView editor"
              className="px-4 pt-3 pb-6 text-sm leading-relaxed [&_h2]:mb-2 [&_h2]:text-base [&_h2]:font-semibold [&_p]:mb-2"
              placeholder="Write a note…"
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
  const [keyboardOpen, setKeyboardOpen] = React.useState(false);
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
        [{ direction, id, payload }, ...previous].slice(0, 20)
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

  const reloadWebView = () => {
    setReady(false);
    session.host.handleWebViewTerminate();
    setWebViewKey((current) => current + 1);
  };

  const toggleReadOnly = () => {
    const next = !readOnly;
    setReadOnly(next);
    session.host.setReadOnly(next);
  };

  const toggleKeyboard = () => {
    const next = !keyboardOpen;
    setKeyboardOpen(next);
    session.host.setInset(next ? KEYBOARD_HEIGHT : 0);
  };

  const active = editorState?.active ?? {};

  return (
    <div
      className="flex w-full flex-col items-center gap-4 px-4 py-6"
      data-slot="mobile-webview-bridge-demo"
    >
      <div
        aria-label="Native host controls"
        className="flex items-center gap-1 rounded-full border bg-background p-1 shadow-xs"
        role="toolbar"
      >
        <Button
          className="rounded-full"
          onClick={reloadWebView}
          size="sm"
          type="button"
          variant="ghost"
        >
          <RefreshCwIcon />
          Reload
        </Button>
        <Button
          aria-pressed={readOnly}
          className="rounded-full"
          onClick={toggleReadOnly}
          size="sm"
          type="button"
          variant={readOnly ? 'secondary' : 'ghost'}
        >
          {readOnly ? <LockIcon /> : <LockOpenIcon />}
          Lock
        </Button>
        <Button
          aria-pressed={keyboardOpen}
          className="rounded-full"
          onClick={toggleKeyboard}
          size="sm"
          type="button"
          variant={keyboardOpen ? 'secondary' : 'ghost'}
        >
          <KeyboardIcon />
          Keyboard
        </Button>
      </div>

      <div className="relative flex h-[600px] w-[320px] max-w-full flex-col overflow-hidden rounded-[2.5rem] border-[10px] border-neutral-900 bg-background shadow-xl dark:border-neutral-700">
        <div className="flex h-8 shrink-0 items-center justify-between px-6 text-[11px] font-semibold">
          <span>9:41</span>
          <span
            aria-label={ready ? 'WebView ready' : 'WebView reloading'}
            className={cn(
              'size-2 rounded-full transition-colors',
              ready ? 'bg-emerald-500' : 'animate-pulse bg-amber-500'
            )}
            data-slot="mobile-bridge-status"
            data-state={ready ? 'ready' : 'reloading'}
            role="status"
          />
        </div>

        <div className="relative flex min-h-0 flex-1 flex-col pb-11">
          <SimulatedWebView
            key={webViewKey}
            onBridgeReady={session.onBridgeReady}
            onPostToHost={session.onPostToHost}
          />

          <div className="absolute inset-x-0 bottom-0">
            <div
              aria-label="Native host formatting toolbar"
              className="flex h-11 items-center gap-0.5 overflow-x-auto border-t bg-muted/80 px-2 backdrop-blur"
              data-slot="mobile-host-toolbar"
              onMouseDown={(event) => event.preventDefault()}
              role="toolbar"
              tabIndex={-1}
            >
              {TOOLBAR_COMMANDS.map(({ icon, label, name }) => (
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
              <div className="mx-1 h-4 w-px shrink-0 bg-border" />
              <Button
                aria-label="Undo"
                className="size-8 shrink-0 p-0"
                disabled={!ready || !editorState?.canUndo}
                onClick={() => runHostCommand('undo')}
                size="xs"
                type="button"
                variant="ghost"
              >
                <Undo2Icon className="size-4" />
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
                <Redo2Icon className="size-4" />
              </Button>
            </div>
            {keyboardOpen ? (
              <div
                aria-hidden
                className="flex flex-col gap-1.5 bg-neutral-200 px-1 pt-2 dark:bg-neutral-800"
                data-slot="mobile-keyboard"
                style={{ height: KEYBOARD_HEIGHT }}
              >
                {KEYBOARD_ROWS.map((row) => (
                  <div className="flex justify-center gap-1" key={row.join('')}>
                    {row.map((key) => (
                      <span
                        className="flex h-9 w-6.5 items-center justify-center rounded-md bg-background text-sm shadow-2xs"
                        key={key}
                      >
                        {key}
                      </span>
                    ))}
                  </div>
                ))}
                <div className="flex justify-center px-1">
                  <span className="h-9 w-40 rounded-md bg-background shadow-2xs" />
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </div>

      <Collapsible className="flex w-full max-w-xl flex-col items-center gap-2">
        <CollapsibleTrigger asChild>
          <Button
            className="text-muted-foreground"
            size="xs"
            type="button"
            variant="ghost"
          >
            <ChevronDownIcon className="transition-transform [[data-state=open]_&]:rotate-180" />
            Protocol log
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent className="w-full">
          <div
            className="max-h-56 space-y-1 overflow-y-auto rounded-lg border bg-muted/30 p-2 font-mono text-[11px]"
            data-slot="mobile-bridge-wire-log"
          >
            {wireLog.length === 0 ? (
              <p className="px-1 py-2 text-muted-foreground">
                No messages yet.
              </p>
            ) : (
              wireLog.map((entry) => (
                <div className="flex gap-2 px-1 py-0.5" key={entry.id}>
                  <span
                    className={cn(
                      'shrink-0 font-semibold',
                      entry.direction === 'host->editor'
                        ? 'text-blue-600 dark:text-blue-400'
                        : 'text-emerald-600 dark:text-emerald-400'
                    )}
                  >
                    {entry.direction === 'host->editor' ? 'native →' : '← web'}
                  </span>
                  <span className="min-w-0 break-all text-foreground/80">
                    {JSON.stringify(entry.payload)}
                  </span>
                </div>
              ))
            )}
          </div>
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}
