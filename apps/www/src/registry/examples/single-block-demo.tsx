'use client';

import { cn } from 'cn';
import { ClipboardPasteIcon, Megaphone } from 'lucide-react';
import {
  allBlocks,
  type Editor as EditorInstance,
  point,
  select,
  SingleBlockPlugin,
  SingleLinePlugin,
  span,
  textOf,
  TrailingBlockPlugin,
  valueOf,
} from 'platejs';
import {
  focusEditor,
  getEditableElement,
  isComposingKeyEvent,
} from 'platejs/dom';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { Editor, EditorContainer } from '@/registry/components/editor/editor';

const DRAFTS = [
  'Flight UA 842 moved to Gate B14\nBoarding begins at 19:20\nShow pass in the app',
  'Table for two at Lume is ready\nHost holds it until 20:15\nTap to check in',
];

const paragraph = (text: string) => [
  { children: [{ text }], type: 'paragraph' },
];

const count = (total: number, noun: string) =>
  `${total} ${noun}${total === 1 ? '' : 's'}`;

const readText = (editor: EditorInstance) =>
  textOf(editor, span(0, editor.doc.size()));

const lines = (editor: EditorInstance) =>
  count(readText(editor).split('\n').length, 'line');

function replaceByPaste(editor: EditorInstance, text: string) {
  const editable = getEditableElement(editor);
  const blocks = allBlocks(editor);
  const first = blocks[0];
  const last = blocks.at(-1);
  if (!editable || !first || !last) return;

  editor.update((tx) => {
    select(tx, {
      anchor: point(first.start, first.root),
      focus: point(last.end, last.root),
    });
  });
  focusEditor(editor);

  const clipboardData = new DataTransfer();
  clipboardData.setData('text/plain', text);
  const event = new ClipboardEvent('paste', {
    bubbles: true,
    cancelable: true,
    clipboardData,
  });
  // Firefox drops the constructor's clipboardData.
  Object.defineProperty(event, 'clipboardData', { value: clipboardData });
  editable.dispatchEvent(event);
}

function scrollCaretIntoRow(editable: HTMLElement | null) {
  // The editor moves the DOM caret after it reports the selection.
  requestAnimationFrame(() => {
    const selection = getSelection();
    if (!selection?.isCollapsed || !editable?.contains(selection.focusNode)) {
      return;
    }
    const caret = selection.getRangeAt(0).getBoundingClientRect();
    const row = editable.getBoundingClientRect();
    editable.scrollLeft +=
      Math.min(caret.left - row.left - 12, 0) ||
      Math.max(caret.right - row.right + 12, 0);
  });
}

export default function SingleBlockDemo() {
  const [draftIndex, setDraftIndex] = React.useState(0);
  const title = useCreateEditor({
    initialValue: paragraph('Order #4821 arrives in 15 min'),
    plugins: [...BasicBlocksKit, TrailingBlockPlugin, SingleLinePlugin],
  });
  const message = useCreateEditor({
    initialValue: paragraph(
      "Courier Maya is two stops away.\nFront desk can sign if you're out.\nTrack live map in the app."
    ),
    plugins: [...BasicBlocksKit, TrailingBlockPlugin, SingleBlockPlugin],
  });

  const pasteDraft = () => {
    const draft = DRAFTS[draftIndex];
    replaceByPaste(title, draft);
    replaceByPaste(message, draft);
    setDraftIndex((draftIndex + 1) % DRAFTS.length);
  };

  return (
    <div className="flex min-h-full w-full items-start justify-center px-4 py-6 sm:px-6 sm:py-10">
      <div
        className="@container w-full max-w-4xl overflow-hidden rounded-xl border border-border bg-card text-card-foreground shadow-xs"
        data-slot="notification-composer"
      >
        <div className="flex items-center justify-between gap-3 border-b border-border/60 px-4 py-3 sm:px-5">
          <h2 className="min-w-0 truncate text-sm font-medium">
            Push notification
          </h2>
          <Button size="sm" type="button" onClick={pasteDraft}>
            <ClipboardPasteIcon />
            Paste 3-line draft
          </Button>
        </div>

        <div className="grid @min-[52rem]:grid-cols-[minmax(0,1fr)_18rem]">
          <div className="min-w-0 space-y-4 px-4 py-4 sm:px-5">
            <NotificationField
              aria-multiline={false}
              className="[scrollbar-width:none] overflow-x-auto whitespace-pre *:w-max *:min-w-full"
              editor={title}
              enterKeyHint="next"
              label="Title"
              placeholder="Add a title"
              readout={(editor) =>
                `${lines(editor)} · ${count(readText(editor).length, 'char')}`
              }
              onBlur={(event) => {
                event.currentTarget.scrollLeft = 0;
              }}
              onKeyDown={(event) => {
                if (isComposingKeyEvent(event.nativeEvent)) return;
                if (event.key !== 'Enter') return;
                event.preventDefault();
                message.update((tx) => {
                  const last = allBlocks(tx).at(-1);
                  if (last) select(tx, point(last.end, last.root, -1));
                });
                focusEditor(message);
              }}
              onSelectionChange={() =>
                scrollCaretIntoRow(getEditableElement(title))
              }
            />
            <NotificationField
              className="min-h-24"
              editor={message}
              label="Message"
              placeholder="Write a message"
              readout={(editor) =>
                `${count(valueOf(editor).children.length, 'block')} · ${lines(editor)}`
              }
            />
            <p className="text-xs/5 text-muted-foreground">
              Enter in Title jumps to Message · Enter in Message adds a line
              break
              <span className="hidden sm:inline"> · ⌘Z to undo</span>
            </p>
          </div>

          <NotificationPreview message={message} title={title} />
        </div>
      </div>
    </div>
  );
}

function useExternalEditorValue<T>(
  editor: EditorInstance,
  read: (editor: EditorInstance) => T
): T {
  const subscribe = React.useCallback(
    (onStoreChange: () => void) => editor.subscribe(() => onStoreChange()),
    [editor]
  );
  return React.useSyncExternalStore(
    subscribe,
    () => read(editor),
    () => read(editor)
  );
}

function NotificationField({
  className,
  editor,
  label,
  onSelectionChange,
  readout,
  ...props
}: React.ComponentProps<typeof Editor> & {
  editor: EditorInstance;
  label: string;
  onSelectionChange?: () => void;
  readout: (editor: EditorInstance) => string;
}) {
  const readoutId = React.useId();
  const readoutText = useExternalEditorValue(editor, readout);

  React.useEffect(() => {
    if (!onSelectionChange) return undefined;
    return editor.subscribe((receipt) => {
      if (receipt.before.selection !== receipt.after.selection) {
        onSelectionChange();
      }
    });
  }, [editor, onSelectionChange]);

  return (
    <div className="space-y-1.5" data-slot="notification-field">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-sm font-medium">{label}</span>
        <span
          id={readoutId}
          className="text-xs text-muted-foreground tabular-nums"
        >
          {readoutText}
        </span>
      </div>
      <EditorRoot editor={editor}>
        <EditorContainer className="ring-offset-card" variant="select">
          <Editor
            aria-describedby={readoutId}
            aria-label={label}
            className={cn('py-1 leading-6', className)}
            variant="select"
            {...props}
          />
        </EditorContainer>
      </EditorRoot>
    </div>
  );
}

function NotificationPreview({
  message,
  title,
}: Record<'message' | 'title', EditorInstance>) {
  const titleText = useExternalEditorValue(title, readText);
  const messageText = useExternalEditorValue(message, readText);

  return (
    <section
      aria-label="Notification preview"
      className="min-w-0 space-y-1.5 border-t border-border/60 bg-muted/40 px-4 py-4 sm:px-5 @min-[52rem]:border-t-0 @min-[52rem]:border-l"
      data-slot="notification-preview"
    >
      <h3 className="text-sm font-medium">Lock screen</h3>
      <div className="rounded-xl border border-border bg-background p-2.5 text-sm shadow-xs">
        <div className="mb-1.5 flex items-center gap-1.5 text-xs text-muted-foreground">
          <span className="flex size-5 items-center justify-center rounded-md bg-primary text-primary-foreground">
            <Megaphone className="size-3" />
          </span>
          Concierge
          <span className="ml-auto">now</span>
        </div>
        <p className="truncate font-semibold">{titleText}</p>
        <p className="wrap-break-word whitespace-pre-wrap">{messageText}</p>
      </div>
    </section>
  );
}
