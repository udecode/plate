'use client';

import { cn } from 'cn';
import {
  ContentSlice,
  type Descendant,
  editorCommands,
  ElementApi,
  NodeApi,
  txLocate,
} from 'platejs';
import { MentionPlugin } from 'platejs/mention/react';
import {
  definePlugin,
  type EditableSiblingProps,
  type Editor,
  EditorContent,
  EditorRoot,
  useCreateEditor,
  usePluginStore,
} from 'platejs/react';
import * as React from 'react';
// oxlint-disable-next-line react-doctor/no-flush-sync -- Enter presses Send in the same keydown, so a form that reads its own state must have rendered the text first.
import { flushSync } from 'react-dom';

import {
  InlineCombobox,
  InlineComboboxContent,
  InlineComboboxEmpty,
  InlineComboboxItem,
  rankOptions,
  useInlineComboboxQuery,
} from './inline-combobox';
import { MentionElement } from './mention';
import {
  formatPromptMention,
  parsePromptMessage,
  type PromptEditorItem,
} from './prompt-message';

export {
  type PromptEditorItem,
  type PromptMessagePart,
  parsePromptMessage,
} from './prompt-message';

const EMPTY_ITEMS: readonly PromptEditorItem[] = [];
const RECEIVE = 'prompt-editor-receive';

const isMention = (
  node: Descendant,
  mentionType: string
): node is Descendant & { ref: string; label?: string } =>
  ElementApi.isElementType(node, mentionType) && typeof node.ref === 'string';

const toMessage = (children: readonly Descendant[], mentionType: string) =>
  children
    .map((block) =>
      ElementApi.isElement(block)
        ? block.children
            .map((node) =>
              isMention(node, mentionType)
                ? formatPromptMention(node)
                : NodeApi.string(node)
            )
            .join('')
        : ''
    )
    .join('\n');

const toValue = (message: string, mentionType: string) =>
  message.split('\n').map((line) => {
    const children: Descendant[] = [];

    for (const part of parsePromptMessage(line)) {
      if (part.type === 'text') {
        children.push({ text: part.text });
      } else {
        const prev = children.at(-1);

        if (!prev || ElementApi.isElement(prev)) {
          children.push({ text: '' });
        }

        children.push({
          children: [{ text: '' }],
          ...(part.label.trim().length > 0 ? { label: part.label } : {}),
          ref: part.ref,
          type: mentionType,
        });
      }
    }

    const last = children.at(-1);

    if (!last || ElementApi.isElement(last)) {
      children.push({ text: '' });
    }

    return { children, type: 'paragraph' };
  });

const menuShowsMatch = (root: HTMLElement) => {
  const listbox = root.getAttribute('aria-controls');

  return (
    !!listbox &&
    !!root.ownerDocument
      .getElementById(listbox)
      ?.querySelector('[role="option"]')
  );
};

const PromptEditorPlugin = definePlugin('promptEditor', {
  initialState: (): {
    items: readonly PromptEditorItem[];
    report: () => void;
  } => ({ items: EMPTY_ITEMS, report: () => {} }),
}).extend(({ editor, store }) => ({
  commands: ({ around }) => [
    // A chip pasted from another document keeps its id only when this field
    // offers the same item, because the id may name something else here.
    around(editorCommands.replaceSlice, ({ input, next }) => {
      const { items } = store.get();
      const mentionType = editor.plugin(MentionPlugin).schema.type;
      const keepKnownChips = (nodes: readonly Descendant[]): Descendant[] =>
        nodes.map((node) => {
          if (!ElementApi.isElement(node)) return node;
          if (!isMention(node, mentionType)) {
            return { ...node, children: keepKnownChips(node.children) };
          }

          const label = node.label ?? node.ref;

          return items.some(
            (item) => item.ref === node.ref && item.label === label
          )
            ? node
            : { text: label };
        });

      return next({
        ...input,
        slice: ContentSlice.withContent(
          input.slice,
          keepKnownChips(input.slice.content),
          { open: 'preserve' }
        ),
      });
    }),
  ],
  shortcuts: {
    send: {
      keys: 'alt?+ctrl?+meta?+enter',
      handler: () => {
        const root = editor.api.dom.root();
        const form = root?.closest('form');

        if (!root || menuShowsMatch(root) || !form) return;

        flushSync(store.get().report);

        const send = Array.from(form.elements).find(
          (control): control is HTMLButtonElement | HTMLInputElement =>
            (control instanceof HTMLButtonElement ||
              control instanceof HTMLInputElement) &&
            control.type === 'submit'
        );

        if (send && !send.disabled) send.click();
      },
    },
  },
  update: ({ tx }) => ({
    setMessage: txLocate(false, (message: string) => {
      const hadSelection = tx.selection() !== null;

      tx.value.replace({
        children: toValue(message, editor.plugin(MentionPlugin).schema.type),
      });

      const end = tx.points.end([]);

      if (hadSelection && end) tx.selection.set(end);
    }),
  }),
}));

const MENTION_PREVIOUS_CHAR_PATTERN = /^$|^[\s"']$/;

const hasPromptItems = (editor: Editor) =>
  editor.plugin(PromptEditorPlugin).store.get().items.length > 0;

function PromptEditorCombobox({ editableRef }: EditableSiblingProps) {
  return (
    <InlineCombobox
      editableRef={editableRef}
      trigger="@"
      triggerPreviousCharPattern={MENTION_PREVIOUS_CHAR_PATTERN}
      triggerQuery={hasPromptItems}
    >
      <PromptEditorOptions />
    </InlineCombobox>
  );
}

function PromptEditorOptions() {
  const items = usePluginStore(PromptEditorPlugin, 'items');
  const query = useInlineComboboxQuery();
  const options = React.useMemo(
    () =>
      rankOptions(
        items.map((item) => ({
          ...item,
          keywords:
            item.description && item.description !== item.ref
              ? [item.ref, item.description]
              : [item.ref],
        })),
        query
      ).slice(0, 50),
    [items, query]
  );

  return (
    <InlineComboboxContent className="my-1.5">
      <InlineComboboxEmpty>No results</InlineComboboxEmpty>

      {options.map((item) => (
        <InlineComboboxItem
          key={item.ref}
          className="h-auto flex-col items-start gap-0 py-1"
          onSelect={(tx) => {
            tx.plugin(MentionPlugin).insert(
              {
                label: item.label,
                ref: item.ref,
              },
              { trailingSpace: true }
            );
          }}
        >
          <span className="max-w-full truncate">{item.label}</span>
          {item.description && (
            <span className="max-w-full truncate text-xs text-muted-foreground">
              {item.description}
            </span>
          )}
        </InlineComboboxItem>
      ))}
    </InlineComboboxContent>
  );
}

/**
 * A message field for a chat form: a text area that also holds chips. Enter
 * presses the form's Send button, and the message is the typed text with each
 * chip as `<mention ref="…">label</mention>`.
 */
export function PromptEditor({
  'aria-describedby': ariaDescribedBy,
  'aria-invalid': ariaInvalid,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy,
  autoFocus,
  className,
  disabled,
  enterKeyHint = 'send',
  id,
  items,
  name,
  placeholder,
  ref,
  value,
  onChange,
  onFiles,
  onKeyDown,
}: {
  'aria-describedby'?: string;
  'aria-invalid'?: React.AriaAttributes['aria-invalid'];
  'aria-label'?: string;
  'aria-labelledby'?: string;
  /** Focuses the field on mount when it is not disabled. */
  autoFocus?: boolean;
  className?: string;
  disabled?: boolean;
  /** Virtual keyboard action hint. Defaults to `'send'`. */
  enterKeyHint?: React.HTMLAttributes<HTMLDivElement>['enterKeyHint'];
  id?: string;
  /** What the @ menu offers. Without items, a typed @ stays text. */
  items?: readonly PromptEditorItem[];
  /** The key the message takes in the form's `FormData`. */
  name?: string;
  placeholder?: string;
  ref?: React.Ref<{ focus: () => void }>;
  /** The message. A value other than the last one reported replaces the text. */
  value?: string;
  /** Called with the message after each change, and before Enter sends. */
  onChange?: (message: string) => void;
  /** Called with the files of a paste or a drop, which never enter the text. */
  onFiles?: (files: File[]) => void;
  /**
   * Runs after the `@` menu and Enter send shortcuts (`Enter`, `Ctrl+Enter`,
   * `Meta+Enter`, and `Alt+Enter` never reach it). Call `event.preventDefault()`
   * to claim a key such as `ArrowUp` or `Backspace`; guard IME events with
   * `event.nativeEvent.isComposing || event.keyCode === 229`.
   */
  onKeyDown?: React.KeyboardEventHandler<HTMLDivElement>;
}) {
  const editor = useCreateEditor(
    {
      plugins: [
        MentionPlugin.configure({
          component: MentionElement,
          slots: { afterEditable: PromptEditorCombobox },
        }),
        PromptEditorPlugin,
      ],
      initialValue: ({ editor: created }) =>
        toValue(value ?? '', created.plugin(MentionPlugin).schema.type),
    },
    []
  );
  const prompt = editor.plugin(PromptEditorPlugin);
  const mentionType = editor.plugin(MentionPlugin).schema.type;
  const [dragOver, setDragOver] = React.useState(false);
  const reported = React.useRef(value ?? '');
  const autoFocusOnMount = React.useRef(Boolean(autoFocus && !disabled));
  // A parent that turns a change down keeps the same `value`, so React would
  // not render the field again to put that value back.
  const [, renderAgain] = React.useReducer((count: number) => count + 1, 0);
  const report = () => {
    const message = toMessage(editor.read.children(), mentionType);

    reported.current = message;
    onChange?.(message);
    if (value !== undefined) renderAgain();
  };
  const reportRef = React.useRef(report);

  React.useImperativeHandle(
    ref,
    () => ({ focus: () => editor.api.dom.focus() }),
    [editor]
  );

  React.useLayoutEffect(() => {
    reportRef.current = report;
  });

  React.useLayoutEffect(() => {
    prompt.store.set({ report: () => reportRef.current() });
  }, [prompt]);

  React.useLayoutEffect(() => {
    prompt.store.set({ items: items ?? EMPTY_ITEMS });
  }, [items, prompt]);

  React.useLayoutEffect(() => {
    if (value === undefined || value === reported.current) return;

    reported.current = value;
    prompt.update({ history: 'skip', tags: RECEIVE }).setMessage(value);
  });

  React.useEffect(() => {
    if (autoFocusOnMount.current) editor.api.dom.focus();
  }, [editor]);

  React.useEffect(() => {
    const form = editor.api.dom.root()?.closest('form');

    if (!form) return undefined;

    const view = form.ownerDocument.defaultView;
    const onFormData = (event: FormDataEvent) => {
      if (name) {
        event.formData.set(
          name,
          toMessage(editor.read.children(), mentionType)
        );
      }
    };
    // The window hears a reset after every listener that can cancel it,
    // React's `onReset` included.
    const onReset = (event: Event) => {
      if (event.target !== form || event.defaultPrevented) return;

      prompt.update({ history: 'skip' }).setMessage('');
    };
    const onSubmit = () => {
      editor.api.react.settleInput();
      flushSync(prompt.store.get().report);
    };

    form.addEventListener('formdata', onFormData);
    form.addEventListener('submit', onSubmit, true);
    view?.addEventListener('reset', onReset);

    return () => {
      form.removeEventListener('formdata', onFormData);
      form.removeEventListener('submit', onSubmit, true);
      view?.removeEventListener('reset', onReset);
    };
  }, [editor, mentionType, name, prompt]);

  const showDragOver = dragOver && Boolean(onFiles) && !disabled;

  return (
    <EditorRoot
      editor={editor}
      onValueChange={({ commit }) => {
        if (!commit.tags.includes(RECEIVE)) report();
      }}
    >
      <EditorContent
        aria-describedby={ariaDescribedBy}
        aria-invalid={ariaInvalid}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        className={cn(
          'max-h-48 min-h-16 w-full min-w-0 flex-1 cursor-text overflow-y-auto px-3 py-3 text-base outline-none md:text-sm',
          'aria-disabled:cursor-not-allowed aria-disabled:opacity-50',
          'data-drag-over:bg-accent/40 data-drag-over:ring-1 data-drag-over:ring-inset data-drag-over:ring-ring',
          '**:data-editor-drop-cursor:z-20 **:data-editor-drop-cursor:rounded-full **:data-editor-drop-cursor:bg-editor-primary',
          '**:data-editor-placeholder:text-muted-foreground **:data-editor-placeholder:opacity-100!',
          className
        )}
        data-drag-over={showDragOver ? 'true' : undefined}
        data-slot="input-group-control"
        disabled={disabled}
        enterKeyHint={enterKeyHint}
        id={id}
        placeholder={placeholder}
        onDragLeave={(event) => {
          if (
            !event.currentTarget.contains(event.relatedTarget as Node | null)
          ) {
            setDragOver(false);
          }

          return undefined;
        }}
        onDragOver={(event) => {
          if (!event.dataTransfer.types.includes('Files')) {
            return undefined;
          }
          if (!disabled) {
            event.preventDefault();
            if (onFiles) setDragOver(true);
          }

          return true;
        }}
        onDrop={(event) => {
          setDragOver(false);
          const files = Array.from(event.dataTransfer.files);

          if (files.length === 0) return undefined;

          const alreadyHandled = event.defaultPrevented;

          event.preventDefault();
          if (onFiles && !disabled && !alreadyHandled) {
            // A host's document drop listener would add the files again.
            event.stopPropagation();
            onFiles(files);
          }

          return true;
        }}
        onKeyDown={
          onKeyDown
            ? (event) => {
                onKeyDown(event);

                return event.isDefaultPrevented() || undefined;
              }
            : undefined
        }
        onPaste={(event) => {
          const files = Array.from(event.clipboardData.files);

          if (files.length === 0) return undefined;

          event.preventDefault();
          if (!disabled) onFiles?.(files);

          return true;
        }}
      />
    </EditorRoot>
  );
}
