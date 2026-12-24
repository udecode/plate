'use client';

import { cn } from 'cn';
import { ClipboardPasteIcon, Megaphone } from 'lucide-react';
import {
  childrenGet,
  type Editor as EditorInstance,
  focusEditor,
  getPlainText,
  pointsEnd,
  rangesGet,
  selectionSet,
  SingleBlockPlugin,
  SingleLinePlugin,
  TrailingBlockPlugin,
} from 'platejs';
import { isComposingKeyEvent } from 'platejs/dom';
import { EditorRoot, useCreateEditor, useEditorSelector } from 'platejs/react';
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

const readText = (editor: EditorInstance) => getPlainText(childrenGet(editor));

const lines = (editor: EditorInstance) =>
  count(readText(editor).split('\n').length, 'line');

function replaceByPaste(
  editor: EditorInstance,
  editable: HTMLElement | null,
  text: string
) {
  const all = rangesGet(editor, []);
  if (!editable || !all) return;

  editor.update((tx) => {
    selectionSet(tx, { ...all, kind: 'text' });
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
  const titleRef = React.useRef<HTMLDivElement>(null);
  const messageRef = React.useRef<HTMLDivElement>(null);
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
    replaceByPaste(title, titleRef.current, draft);
    replaceByPaste(message, messageRef.current, draft);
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
              ref={titleRef}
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
                  selectionSet(tx, pointsEnd(message, []));
                });
                focusEditor(message);
              }}
              onSelectionChange={() => scrollCaretIntoRow(titleRef.current)}
            />
            <NotificationField
              ref={messageRef}
              className="min-h-24"
              editor={message}
              label="Message"
              placeholder="Write a message"
              readout={(editor) =>
                `${count(childrenGet(editor).length, 'block')} · ${lines(editor)}`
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

  return (
    <div className="space-y-1.5" data-slot="notification-field">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-sm font-medium">{label}</span>
        <span
          id={readoutId}
          className="text-xs text-muted-foreground tabular-nums"
        >
          {useEditorSelector(editor, readout, { dependsOn: 'document' })}
        </span>
      </div>
      <EditorRoot editor={editor} onSelectionChange={onSelectionChange}>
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
  const titleText = useEditorSelector(title, readText);
  const messageText = useEditorSelector(message, readText);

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
