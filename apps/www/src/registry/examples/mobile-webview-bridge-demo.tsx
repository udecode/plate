'use client';

import {
  AudioLinesIcon,
  BoldIcon,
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
import type { Editor as PlateEditor, Value } from 'platejs';
import { createEditor, EditorRoot } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { Toggle } from '@/components/ui/toggle';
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
  type MobileEditorStateSnapshot,
  type MobileEditorToHostMessage,
  type MobileHostToEditorMessage,
  parseMobileEditorMessage,
} from '@/registry/components/editor/mobile-webview-bridge';

const p = (text: string) => ({ children: [{ text }], type: 'paragraph' });
const li = (text: string) => ({ ...p(text), indent: 1, listType: 'bulleted' });
const quote = (text: string) => ({ children: [p(text)], type: 'blockquote' });

const INITIAL_VALUE: Value = [
  { children: [{ text: 'Lisbon weekend' }], level: 2, type: 'heading' },
  {
    children: [
      { text: 'Land Friday at noon, drop the bags in ' },
      { bold: true, text: 'Alfama' },
      { text: ', then walk up to ' },
      { italic: true, text: 'Miradouro da Graça' },
      { text: ' for golden hour. Dinner is booked for 8:30, window table.' },
    ],
    type: 'paragraph',
  },
  quote('Ride Tram 28 before nine. Eat the pastéis in Belém warm.'),
  li('LX Factory bookshop on Saturday morning'),
  li('Sunset ferry across to Cacilhas'),
  li('Time Out Market for a late lunch'),
  li('Fado in Mouraria on Sunday night'),
];

const KEYBOARD_HEIGHT = 216;
const KEYBOARD_ROWS = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'];

const TOOLBAR: ReadonlyArray<{
  guard?: 'canRedo' | 'canUndo';
  icon: React.ReactNode;
  label: string;
  name: string;
}> = [
  { icon: <BoldIcon />, label: 'Bold', name: 'bold' },
  { icon: <ItalicIcon />, label: 'Italic', name: 'italic' },
  { icon: <UnderlineIcon />, label: 'Underline', name: 'underline' },
  { icon: <Heading2Icon />, label: 'Heading 2', name: 'h2' },
  { icon: <QuoteIcon />, label: 'Blockquote', name: 'blockquote' },
  { icon: <ListIcon />, label: 'Bulleted list', name: 'bulletedList' },
  { guard: 'canUndo', icon: <Undo2Icon />, label: 'Undo', name: 'undo' },
  { guard: 'canRedo', icon: <Redo2Icon />, label: 'Redo', name: 'redo' },
];

const createWebViewEditor = () =>
  createEditor({ plugins: [...BasicBlocksKit, ...BasicMarksKit, ...ListKit] });

const describe = (m: MobileEditorToHostMessage | MobileHostToEditorMessage) => {
  if (m.type === 'command') return `command · ${m.name}`;
  if (m.type === 'setInset') return `setInset · ${m.bottom}px`;
  if (m.type === 'init') return m.readOnly ? 'init · locked' : 'init · draft';
  if (m.type === 'result') return m.ok ? 'applied' : 'refused';
  if (m.type === 'change') return 'draft saved';
  return m.type === 'state' ? 'state synced' : 'ready';
};

export default function MobileWebViewBridgeDemo() {
  const [editor, setEditor] = React.useState(createWebViewEditor);
  const [keyboardOpen, setKeyboardOpen] = React.useState(false);
  const [readOnly, setReadOnly] = React.useState(false);
  const [reload, setReload] = React.useState('synced');
  const [state, setState] = React.useState<MobileEditorStateSnapshot>();
  const [log, setLog] = React.useState<Array<{ id: number; text: string }>>([]);
  const surfaceRef = React.useRef<HTMLDivElement>(null);
  const reloadTimer = React.useRef<ReturnType<typeof setTimeout>>(undefined);

  const [{ connect, host }] = React.useState(() => {
    let receive: ((message: MobileHostToEditorMessage) => void) | undefined;
    let nextId = 0;
    const append = (text: string) =>
      setLog((r) => [{ id: (nextId += 1), text }, ...r].slice(0, 14));
    const controller = createMobileBridgeHostController({
      initialValue: INITIAL_VALUE,
      onReady: () => setReload((s) => (s === 'reloading' ? 'restored' : s)),
      onState: setState,
      send: (message) => {
        append(`native → ${describe(message)}`);
        receive?.(message);
      },
    });
    const attach = (web: PlateEditor, insetTarget: HTMLElement | null) => {
      const bridge = attachEditorMobileBridge(web, {
        insetTarget,
        transport: {
          postMessage: (serialized) => {
            const message = parseMobileEditorMessage(serialized);
            if (message) append(`← web    ${describe(message)}`);
            controller.handleWebViewMessage(serialized);
          },
        },
      });
      ({ receive } = bridge);
      return bridge.dispose;
    };
    return { connect: attach, host: controller };
  });

  React.useEffect(() => connect(editor, surfaceRef.current), [connect, editor]);
  React.useEffect(() => () => clearTimeout(reloadTimer.current), []);

  const reloadWebView = () => {
    clearTimeout(reloadTimer.current);
    setReload('reloading');
    host.handleWebViewTerminate();
    reloadTimer.current = setTimeout(() => {
      setEditor(createWebViewEditor());
      reloadTimer.current = setTimeout(() => setReload('synced'), 1800);
    }, 240);
  };
  const ready = reload !== 'reloading';

  return (
    <div
      className="flex min-h-full w-full flex-col items-center justify-center gap-4 bg-muted/30 px-4 py-6 sm:px-8 sm:py-10"
      data-slot="mobile-webview-bridge-demo"
    >
      <div className="flex items-center gap-1 rounded-full border bg-background p-1 shadow-xs *:rounded-full">
        <Button onClick={reloadWebView} size="sm">
          <RefreshCwIcon />
          Reload WebView
        </Button>
        <Toggle
          onPressedChange={(open) => {
            setKeyboardOpen(open);
            host.setInset(open ? KEYBOARD_HEIGHT : 0);
          }}
          pressed={keyboardOpen}
          size="sm"
        >
          <KeyboardIcon />
          <span className="max-sm:sr-only">Keyboard</span>
        </Toggle>
        <Toggle
          onPressedChange={(locked) => {
            setReadOnly(locked);
            host.setReadOnly(locked);
          }}
          pressed={readOnly}
          size="sm"
        >
          {readOnly ? <LockIcon /> : <LockOpenIcon />}
          <span className="max-sm:sr-only">Lock</span>
        </Toggle>
        <Popover>
          <PopoverTrigger asChild>
            <Button aria-label="Bridge activity" size="sm" variant="ghost">
              <AudioLinesIcon />
              {log.length}
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-64 p-2">
            <ul className="max-h-64 overflow-y-auto font-mono text-xs">
              {log.map(({ id, text }) => (
                <li className="truncate px-2 py-1 whitespace-pre" key={id}>
                  {text}
                </li>
              ))}
            </ul>
          </PopoverContent>
        </Popover>
      </div>

      <div className="relative flex h-[640px] w-full max-w-[390px] flex-col overflow-hidden rounded-[2.25rem] border border-border/80 bg-background shadow-xl ring-4 ring-foreground/6 dark:border-border dark:ring-white/8">
        <div className="flex h-8 shrink-0 items-center justify-between px-7 pt-1 text-xs font-semibold tabular-nums">
          9:41
          <span
            className="size-2 rounded-full bg-emerald-500 data-[state=reloading]:animate-pulse data-[state=reloading]:bg-amber-500"
            data-slot="mobile-bridge-status"
            data-state={ready ? 'ready' : 'reloading'}
          />
        </div>
        <header className="flex h-10 shrink-0 items-center justify-between px-5">
          <span className="text-sm font-semibold tracking-tight">Notes</span>
          <span
            aria-live="polite"
            className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground capitalize data-[state=read-only]:bg-amber-500/15 data-[state=read-only]:text-amber-700 data-[state=restored]:bg-emerald-500/15 data-[state=restored]:text-emerald-700 dark:data-[state=read-only]:text-amber-300 dark:data-[state=restored]:text-emerald-300"
            data-slot="mobile-note-status"
            data-state={readOnly ? 'read-only' : reload}
          >
            {readOnly ? 'read-only' : reload}
          </span>
        </header>

        <div
          className="relative flex min-h-0 flex-1 flex-col pb-[calc(--spacing(11)+var(--editor-mobile-inset-bottom,0px))] transition-[opacity,padding] duration-200 data-[state=reloading]:opacity-30"
          data-slot="mobile-webview-surface"
          data-state={reload}
          ref={surfaceRef}
        >
          {reload === 'reloading' ? (
            <div className="m-5 flex-1 animate-pulse rounded-xl bg-muted" />
          ) : (
            <EditorRoot editor={editor}>
              <EditorFrame className="min-h-0 flex-1">
                <EditorContainer className="h-full overflow-y-auto overscroll-contain">
                  <Editor
                    aria-label="Lisbon weekend note"
                    className="px-5 pt-2 pb-8 text-[15px] leading-relaxed [&_blockquote]:my-3 [&_h2]:mb-2 [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:tracking-tight [&_p]:mb-2"
                    variant="none"
                  />
                </EditorContainer>
              </EditorFrame>
            </EditorRoot>
          )}
          <div className="absolute inset-x-0 bottom-0">
            <div
              aria-label="Formatting"
              className="flex h-11 items-center justify-between border-t bg-background/90 px-2 backdrop-blur [&>button:nth-child(7)]:ms-2 [&>button:nth-child(7)]:before:absolute [&>button:nth-child(7)]:before:-left-1.5 [&>button:nth-child(7)]:before:h-5 [&>button:nth-child(7)]:before:w-px [&>button:nth-child(7)]:before:bg-border"
              data-slot="mobile-host-toolbar"
              onMouseDown={(event) => event.preventDefault()}
              role="toolbar"
              tabIndex={-1}
            >
              {TOOLBAR.map(({ guard, icon, label, name }) => (
                <Button
                  aria-label={label}
                  aria-pressed={Boolean(state?.active[name])}
                  className="relative aria-pressed:bg-foreground aria-pressed:text-background"
                  disabled={!ready || (guard ? !state?.[guard] : readOnly)}
                  key={name}
                  onClick={() => void host.sendCommand(name).catch(() => {})}
                  size="icon-sm"
                  variant="ghost"
                >
                  {icon}
                </Button>
              ))}
            </div>
            {keyboardOpen ? (
              <div
                aria-hidden
                className="flex flex-col gap-2 bg-muted px-2 pt-2.5 text-sm dark:bg-neutral-900 [&_span]:flex [&_span]:h-10 [&_span]:max-w-8 [&_span]:flex-1 [&_span]:items-center [&_span]:justify-center [&_span]:rounded-md [&_span]:bg-background [&_span]:shadow-xs dark:[&_span]:bg-neutral-700"
                data-slot="mobile-keyboard"
                style={{ height: KEYBOARD_HEIGHT }}
              >
                {KEYBOARD_ROWS.map((row) => (
                  <div className="flex justify-center gap-1.5" key={row}>
                    {row.split('').map((key) => (
                      <span key={key}>{key}</span>
                    ))}
                  </div>
                ))}
                <div className="mx-auto h-10 w-44 rounded-md bg-background shadow-xs dark:bg-neutral-700" />
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
