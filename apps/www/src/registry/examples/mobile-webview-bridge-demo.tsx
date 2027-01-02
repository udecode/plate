'use client';

import {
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
import {
  blockOf,
  type Editor as PlateEditor,
  type NodeJSON,
  point,
} from 'platejs';
import { resolveDOMNode } from 'platejs/dom';
import { createEditor, EditorRoot } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Toggle } from '@/components/ui/toggle';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { Editor, EditorContainer } from '@/registry/components/editor/editor';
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

const INITIAL_VALUE: readonly NodeJSON[] = [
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
  li('Fado in Mouraria on Sunday night'),
  p('Still to book: airport taxi for Monday, 6:15'),
];

const KEYBOARD_HEIGHT = 216;
const TOOLBAR = [
  { icon: <BoldIcon />, label: 'Bold', name: 'bold' },
  { icon: <ItalicIcon />, label: 'Italic', name: 'italic' },
  { icon: <UnderlineIcon />, label: 'Underline', name: 'underline' },
  { icon: <Heading2Icon />, label: 'Heading 2', name: 'h2' },
  { icon: <QuoteIcon />, label: 'Blockquote', name: 'blockquote' },
  { icon: <ListIcon />, label: 'Bulleted list', name: 'bulletedList' },
  { icon: <Undo2Icon />, label: 'Undo', name: 'undo' },
  { icon: <Redo2Icon />, label: 'Redo', name: 'redo' },
];

const createWebViewEditor = () =>
  createEditor({ plugins: [...BasicBlocksKit, ...BasicMarksKit, ...ListKit] });

const describe = (m: MobileEditorToHostMessage | MobileHostToEditorMessage) => {
  if (m.type === 'command') return `command · ${m.name}`;
  if (m.type === 'setInset') return `setInset · ${m.bottom}px`;
  if (m.type === 'init') return m.readOnly ? 'init · locked' : 'init · draft';
  if (m.type === 'result') return `result · ${m.ok ? 'applied' : 'refused'}`;
  if (m.type === 'change') return 'change · draft sent';
  return m.type === 'state' ? 'state synced' : 'ready';
};
type Status = 'Draft restored' | 'Reloading' | 'Unsaved draft';
type Frame = { from: string; id: number; replayed: boolean; text: string };

export default function MobileWebViewBridgeDemo() {
  const [editor, setEditor] = React.useState(createWebViewEditor);
  const [keyboardOpen, setKeyboardOpen] = React.useState(false);
  const [locked, setLocked] = React.useState(false);
  const [status, setStatus] = React.useState<Status>('Unsaved draft');
  const [state, setState] = React.useState<MobileEditorStateSnapshot>();
  const [log, setLog] = React.useState<Frame[]>([]);
  const restored = status === 'Draft restored';
  const surfaceRef = React.useRef<HTMLDivElement>(null);

  const [{ connect, host, reload, reveal }] = React.useState(() => {
    let activePos = -1;
    let bridge: ReturnType<typeof attachEditorMobileBridge> | undefined;
    let replayed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const append = (from: string, message: Parameters<typeof describe>[0]) => {
      const frame = { from, replayed, text: describe(message) };
      setLog((l) => [{ ...frame, id: (l[0]?.id ?? 0) + 1 }, ...l].slice(0, 40));
    };
    const controller = createMobileBridgeHostController({
      initialValue: INITIAL_VALUE,
      onChange: () => setStatus('Unsaved draft'),
      onReady: () => {
        if (replayed) setStatus('Draft restored');
        replayed = false;
      },
      onState: (next) => {
        activePos = next.selection?.focus.pos ?? activePos;
        setState(next);
      },
      send: (message) => {
        append('host →', message);
        bridge?.receive(message);
      },
    });
    const postMessage = (serialized: string) => {
      const msg = parseMobileEditorMessage(serialized);
      if (msg) append('← web', msg);
      controller.handleWebViewMessage(serialized);
    };
    return {
      connect: (web: PlateEditor, insetTarget: HTMLElement | null) =>
        (bridge = attachEditorMobileBridge(web, {
          insetTarget,
          transport: { postMessage },
        })).dispose,
      host: controller,
      reload: () => {
        clearTimeout(timer);
        replayed = true;
        controller.handleWebViewTerminate();
        setStatus('Reloading');
        setLog((frames) => frames.map((f) => ({ ...f, replayed: false })));
        timer = setTimeout(() => setEditor(createWebViewEditor()), 500);
      },
      // Scrolls the note only: scrollIntoView would also move the host page.
      reveal: (web: PlateEditor) => {
        const block = activePos >= 0 ? blockOf(web, point(activePos)) : null;
        const node = block ? resolveDOMNode(web, block.key) : null;
        const scroller = node?.closest('[data-slot=editor-container]');
        if (!node || !scroller) return;
        const { bottom } = scroller.getBoundingClientRect();
        const hidden = node.getBoundingClientRect().bottom + 16 - bottom;
        scroller.scrollTop += Math.max(0, hidden);
      },
    };
  });

  React.useEffect(() => connect(editor, surfaceRef.current), [connect, editor]);
  React.useEffect(() => {
    if (keyboardOpen || restored) reveal(editor);
  }, [editor, keyboardOpen, restored, reveal]);
  const reloading = status === 'Reloading';
  const off = { redo: !state?.canRedo, undo: !state?.canUndo };
  const toggleKeyboard = (open: boolean) => {
    setKeyboardOpen(open);
    host.setInset(open ? KEYBOARD_HEIGHT : 0);
  };

  return (
    <div
      className="flex h-full min-h-full w-full flex-col overflow-y-auto bg-background sm:items-center sm:bg-muted/30 sm:px-6 sm:py-4"
      data-slot="mobile-webview-bridge-demo"
    >
      <div className="flex min-h-0 w-full flex-1 flex-col sm:my-auto sm:w-auto sm:max-w-full sm:flex-none sm:items-center sm:gap-4">
        <div className="flex w-full shrink-0 items-center justify-between gap-2 border-b bg-muted/30 px-3 py-2 *:rounded-full *:px-2.5! sm:w-auto sm:justify-center sm:gap-1 sm:rounded-full sm:border sm:bg-background sm:p-1 sm:shadow-xs">
          <Button onClick={reload} size="sm">
            <RefreshCwIcon />
            Reload WebView
          </Button>
          <Toggle
            className="hidden sm:inline-flex"
            disabled={locked}
            onPressedChange={toggleKeyboard}
            pressed={keyboardOpen}
            size="sm"
          >
            <KeyboardIcon />
            Keyboard
          </Toggle>
          <Toggle
            onPressedChange={(next) => {
              if (next && keyboardOpen) toggleKeyboard(false);
              setLocked(next);
              host.setReadOnly(next);
            }}
            pressed={locked}
            size="sm"
          >
            {locked ? <LockIcon /> : <LockOpenIcon />}
            Lock
          </Toggle>
        </div>
        <div className="flex min-h-0 w-full flex-1 sm:w-auto sm:max-w-full sm:flex-none sm:items-start sm:justify-center sm:gap-6">
          <div className="flex min-h-0 w-full flex-1 flex-col bg-background sm:h-[min(640px,calc(100dvh-9.5rem))] sm:min-h-[520px] sm:w-[380px] sm:flex-none sm:shrink-0 sm:overflow-hidden sm:rounded-[2.5rem] sm:border sm:border-border/80 sm:shadow-xl sm:ring-4 sm:ring-foreground/6 dark:sm:ring-white/8">
            <div className="relative hidden h-9 shrink-0 items-center px-8 pt-1 text-xs font-semibold tabular-nums before:content-['9:41'] after:absolute after:top-2 after:left-1/2 after:h-5 after:w-20 after:-translate-x-1/2 after:rounded-full after:bg-black sm:flex dark:after:bg-neutral-800" />
            <header className="flex h-11 shrink-0 items-center justify-between border-b px-5 text-sm font-semibold tracking-tight">
              Notes
              <span
                aria-live="polite"
                className="rounded-full bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium tracking-normal text-amber-700 data-[state=locked]:bg-muted data-[state=locked]:text-muted-foreground data-[state=restored]:bg-emerald-500/15 data-[state=restored]:text-emerald-700 dark:text-amber-300 dark:data-[state=restored]:text-emerald-300"
                data-state={locked ? 'locked' : restored ? 'restored' : 'draft'}
              >
                {locked ? 'Read-only' : status}
              </span>
            </header>
            <div
              className="relative flex min-h-0 flex-1 flex-col pb-[calc(--spacing(11)+var(--editor-mobile-inset-bottom,0px))] sm:pb-[calc(--spacing(11)+max(--spacing(5),var(--editor-mobile-inset-bottom,0px)))]"
              ref={surfaceRef}
            >
              {reloading ? (
                <div className="flex flex-1 flex-col gap-3 px-5 pt-3 *:rounded-md">
                  <div className="h-5 w-2/5 animate-pulse bg-muted" />
                  <div className="h-14 w-full animate-pulse bg-muted" />
                  <p className="m-auto text-xs text-muted-foreground">
                    WebView terminated. Replaying draft...
                  </p>
                </div>
              ) : (
                <EditorRoot editor={editor}>
                  <EditorContainer className="overscroll-contain">
                    <Editor
                      aria-label="Lisbon weekend note"
                      className="px-5 pt-2 pb-8 leading-relaxed sm:text-[15px] [&_blockquote]:my-3 [&_h2]:mb-2 [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:tracking-tight [&_p]:mb-2"
                      variant="none"
                    />
                  </EditorContainer>
                </EditorRoot>
              )}
              {restored ? (
                <div className="pointer-events-none absolute inset-0 bg-emerald-500/10 opacity-0 transition-opacity delay-300 duration-1100 starting:opacity-100" />
              ) : null}
              <div className="absolute inset-x-0 bottom-0">
                <div
                  aria-label="Formatting"
                  className="flex h-11 items-center justify-between border-t bg-background px-3 [&>button:nth-child(7)]:ms-2 [&>button:nth-child(7)]:before:absolute [&>button:nth-child(7)]:before:-left-1.5 [&>button:nth-child(7)]:before:h-5 [&>button:nth-child(7)]:before:w-px [&>button:nth-child(7)]:before:bg-border"
                  onMouseDown={(event) => event.preventDefault()}
                  role="toolbar"
                  tabIndex={-1}
                >
                  {TOOLBAR.map(({ icon, label, name }) => (
                    <Button
                      aria-label={label}
                      aria-pressed={Boolean(state?.active[name])}
                      className="relative aria-pressed:bg-foreground aria-pressed:text-background"
                      disabled={
                        reloading || (off[name as keyof typeof off] ?? locked)
                      }
                      key={name}
                      onClick={() =>
                        void host.sendCommand(name).catch(() => {})
                      }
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
                    className="flex flex-col gap-2 bg-muted px-2 pt-2.5 pb-4 text-sm *:flex *:justify-center *:gap-1.5 dark:bg-neutral-900 [&_span]:flex [&_span]:h-10 [&_span]:max-w-8 [&_span]:flex-1 [&_span]:items-center [&_span]:justify-center [&_span]:rounded-md [&_span]:bg-background [&_span]:shadow-xs dark:[&_span]:bg-neutral-700 [&>:last-child>span]:max-w-44"
                    style={{ height: KEYBOARD_HEIGHT }}
                  >
                    {['qwertyuiop', 'asdfghjkl', 'zxcvbnm', ' '].map((row) => (
                      <div key={row}>
                        {row.split('').map((key) => (
                          <span key={key}>{key}</span>
                        ))}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="hidden h-5 items-center justify-center bg-background after:h-1 after:w-28 after:rounded-full after:bg-foreground/20 sm:flex" />
                )}
              </div>
            </div>
          </div>
          <aside className="hidden h-[min(640px,calc(100dvh-9.5rem))] min-h-[520px] w-72 flex-col overflow-hidden rounded-2xl border bg-background shadow-xs md:flex lg:w-80">
            <header className="grid grid-cols-[1fr_auto] items-baseline border-b px-4 py-3 text-xs text-muted-foreground">
              <h3 className="text-sm font-semibold text-foreground">Bridge</h3>
              <span className="tabular-nums">{log[0]?.id ?? 0} frames</span>
              <p className="col-span-2">Host replays last draft on reload</p>
            </header>
            <ul className="min-h-0 flex-1 overflow-y-auto p-2 font-mono text-xs">
              {log.map(({ from, id, replayed, text }, i) => (
                <li
                  className={`flex items-center gap-1 px-2 py-1.5 ${replayed ? 'bg-emerald-500/8' : 'rounded-md'} ${replayed && !log[i - 1]?.replayed ? 'rounded-t-md' : ''} ${replayed && !log[i + 1]?.replayed ? 'rounded-b-md' : ''}`}
                  key={id}
                >
                  <span className="w-13 shrink-0 text-muted-foreground">
                    {from}
                  </span>
                  <span className="min-w-0 flex-1 truncate">{text}</span>
                  {replayed && text.startsWith('init') ? (
                    <span className="shrink-0 text-emerald-700 dark:text-emerald-300">
                      Restored
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
          </aside>
        </div>
      </div>
    </div>
  );
}
