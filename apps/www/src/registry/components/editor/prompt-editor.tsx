'use client';

import { cn } from 'cn';
import {
  getPluginStore,
  hasEdits,
  insertText,
  isCollapsed,
  selectionOf,
  split,
} from 'platejs';
import {
  createShiftEnterReplayGuard,
  focusEditor,
  isComposingKeyEvent,
  mountedOf,
} from 'platejs/dom';
import {
  PROMPT_EDITOR_RECEIVE_TAG,
  PromptEditorPlugin,
  promptEditorJumpSlot,
  promptEditorMessage,
  promptEditorSetMessage,
  promptEditorSubmit,
} from 'platejs/labs/prompt-editor';
import { isLiveMarkdownInlineCode } from 'platejs/markdown';
import { PlateView, EditorRoot } from 'platejs/react';
import * as React from 'react';
// oxlint-disable-next-line react-doctor/no-flush-sync -- Enter presses Send in the same keydown, so a form that reads its own state must have rendered the text first.
import { flushSync } from 'react-dom';

import {
  type PromptCommand,
  type PromptCompletionContext,
  type PromptCompletionProvider,
  type PromptCompletionResult,
  type PromptContextSource,
  type PromptEditorHandle,
  type PromptEditorKeyDownInfo,
  type PromptEditorProps,
  PromptEditorRuntimeContext,
  type PromptSkill,
} from './prompt-editor-types';
import {
  isPromptMenuShowing,
  usePromptEditorController,
} from './use-prompt-editor-controller';

export type {
  PromptCommand,
  PromptCompletionContext,
  PromptCompletionProvider,
  PromptCompletionResult,
  PromptContextSource,
  PromptEditorHandle,
  PromptEditorKeyDownInfo,
  PromptSkill,
};

/**
 * A message field for a chat form: a text area that also holds expandable `@`
 * context chips, `#` reference chips, `$` skills, and parameterized `/`
 * commands. Enter presses the form's Send button, and the message is the typed
 * text with each chip as `<mention ref="…">label</mention>`.
 */
export function PromptEditor(props: PromptEditorProps) {
  const {
    'aria-describedby': ariaDescribedBy,
    'aria-invalid': ariaInvalid,
    'aria-label': ariaLabel,
    'aria-labelledby': ariaLabelledBy,
    autoFocus,
    className,
    disabled,
    enterKeyHint = 'send',
    id,
    markdownReveal,
    name,
    placeholder,
    rawPasteShortcut,
    slots,
    slotValues,
    onFiles,
    onKeyDown,
    onPaste,
    onSlotChange,
  } = props;

  const { editor, onKeyDownRef, report, reportRef, runtimeCallbacks } =
    usePromptEditorController(props);

  const editableRef = React.useRef<HTMLDivElement>(null);
  const [editableHost, setEditableHost] = React.useState<HTMLDivElement | null>(
    null
  );
  const autoFocusOnMount = React.useRef(Boolean(autoFocus && !disabled));
  const [dragOver, setDragOver] = React.useState(false);
  const rawPasteUntilRef = React.useRef(0);
  const [shiftEnterGuard] = React.useState(createShiftEnterReplayGuard);
  const shiftEnterVersionRef = React.useRef<number | null>(null);
  const onPasteRef = React.useRef(onPaste);
  const onFilesRef = React.useRef(onFiles);
  React.useLayoutEffect(() => {
    onPasteRef.current = onPaste;
    onFilesRef.current = onFiles;
  });

  React.useEffect(() => {
    if (autoFocusOnMount.current) focusEditor(editor);
  }, [editor]);

  React.useEffect(() => {
    const promptStore = getPluginStore(editor, PromptEditorPlugin);
    const submitForm = () => {
      const form = editableRef.current?.closest('form');
      if (!form?.elements) return false;
      const send = Array.from(form.elements).find(
        (control): control is HTMLButtonElement | HTMLInputElement => {
          const tag = control?.tagName?.toUpperCase();
          return (
            (tag === 'BUTTON' || tag === 'INPUT') &&
            (control as HTMLButtonElement | HTMLInputElement).type === 'submit'
          );
        }
      );
      if (!send || send.disabled) return false;
      send.click();
      return true;
    };
    promptStore.set({ onSubmit: submitForm });

    const form = editableRef.current?.closest('form');

    if (!form) {
      return () => {
        promptStore.set({ onSubmit: null });
      };
    }

    const view = form.ownerDocument.defaultView;
    const onFormData = (event: FormDataEvent) => {
      if (name) event.formData.set(name, promptEditorMessage(editor));
    };
    const onReset = (event: Event) => {
      if (event.target !== form || event.defaultPrevented) return;
      editor.update((tx) => promptEditorSetMessage(tx, ''), { save: false });
    };
    const onSubmit = () => {
      flushSync(() => reportRef.current());
    };

    form.addEventListener('formdata', onFormData);
    form.addEventListener('submit', onSubmit, true);
    view?.addEventListener('reset', onReset);

    return () => {
      promptStore.set({ onSubmit: null });
      form.removeEventListener('formdata', onFormData);
      form.removeEventListener('submit', onSubmit, true);
      view?.removeEventListener('reset', onReset);
    };
  }, [editor, name, reportRef]);

  React.useEffect(
    () =>
      editor.subscribe((receipt) => {
        if (
          hasEdits(receipt) &&
          !receipt.change.tags.includes(PROMPT_EDITOR_RECEIVE_TAG)
        ) {
          report();
        }
      }),
    [editor, report]
  );

  // Run paste before Plate's native bubble listener so caller `onPaste` and
  // `onFiles` can claim or veto a paste before the editor inserts plain text.
  React.useEffect(() => {
    if (!editableHost) return undefined;

    const handleNativePaste = (event: ClipboardEvent) => {
      const isRawPaste =
        Boolean(rawPasteShortcut) &&
        performance.now() <= rawPasteUntilRef.current;

      if (isRawPaste) rawPasteUntilRef.current = 0;

      if (!disabled && onPasteRef.current) {
        let propagationStopped = false;
        const syntheticEvent = {
          bubbles: event.bubbles,
          cancelable: event.cancelable,
          clipboardData: event.clipboardData,
          currentTarget: editableHost,
          defaultPrevented: event.defaultPrevented,
          eventPhase: event.eventPhase,
          isDefaultPrevented: () => event.defaultPrevented,
          isPropagationStopped: () => propagationStopped,
          isTrusted: event.isTrusted,
          nativeEvent: event,
          persist: () => {},
          preventDefault: () => {
            event.preventDefault();
          },
          stopPropagation: () => {
            propagationStopped = true;
          },
          target: event.target,
          timeStamp: event.timeStamp,
          type: event.type,
        } as unknown as React.ClipboardEvent<HTMLDivElement>;

        onPasteRef.current(syntheticEvent, { rawPaste: isRawPaste });
        if (event.defaultPrevented) {
          event.stopImmediatePropagation();
          return;
        }
      }

      const files = Array.from(event.clipboardData?.files ?? []);
      if (files.length > 0) {
        const alreadyHandled = event.defaultPrevented;
        event.preventDefault();
        if (!disabled && !alreadyHandled) {
          event.stopImmediatePropagation();
          onFilesRef.current?.(files);
        }
        return;
      }

      if (!disabled && !editor.readOnly) {
        mountedOf(editor)?.view.flush();
        const plain = event.clipboardData?.getData('text/plain') ?? '';
        if (plain && !plain.includes('`') && isLiveMarkdownInlineCode(editor)) {
          const singleLine = plain.replace(/\r\n?|\n/g, ' ');
          event.preventDefault();
          event.stopImmediatePropagation();
          editor.update((tx) => {
            insertText(tx, singleLine);
          });
        }
      }
    };

    const handleNativeKeyDown = (event: KeyboardEvent) => {
      if (disabled || editor.readOnly || isComposingKeyEvent(event, editor)) {
        return;
      }
      if (event.key === 'Enter' && event.shiftKey) {
        shiftEnterVersionRef.current = editor.state.version;
      }
      if (shiftEnterGuard.onKeyDown(event)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (editor.state.version === shiftEnterVersionRef.current) {
          editor.update((tx) => {
            split(tx);
          });
        }
      }
    };

    const handleNativeBlur = () => {
      shiftEnterGuard.reset();
    };

    editableHost.addEventListener('paste', handleNativePaste, true);
    editableHost.addEventListener('keydown', handleNativeKeyDown, true);
    editableHost.addEventListener('blur', handleNativeBlur);
    return () => {
      editableHost.removeEventListener('paste', handleNativePaste, true);
      editableHost.removeEventListener('keydown', handleNativeKeyDown, true);
      editableHost.removeEventListener('blur', handleNativeBlur);
    };
  }, [disabled, editableHost, editor, rawPasteShortcut, shiftEnterGuard]);

  const showDragOver = dragOver && Boolean(onFiles) && !disabled;

  return (
    <PromptEditorRuntimeContext value={runtimeCallbacks}>
      <EditorRoot editor={editor} readOnly={disabled}>
        <PlateView
          aria-describedby={ariaDescribedBy}
          aria-invalid={ariaInvalid}
          aria-label={ariaLabel}
          aria-labelledby={ariaLabelledBy}
          className={cn(
            'max-h-48 min-h-16 w-full min-w-0 flex-1 cursor-text overflow-y-auto px-3 py-3 text-base leading-7 outline-none md:text-sm md:leading-7',
            'aria-disabled:cursor-not-allowed aria-disabled:opacity-50',
            'data-drag-over:bg-accent/40 data-drag-over:ring-1 data-drag-over:ring-inset data-drag-over:ring-ring',
            '**:data-editor-drop-cursor:z-20 **:data-editor-drop-cursor:rounded-full **:data-editor-drop-cursor:bg-editor-primary',
            '[&>[data-placeholder]]:relative [&>[data-placeholder]]:before:pointer-events-none [&>[data-placeholder]]:before:absolute [&>[data-placeholder]]:before:text-muted-foreground [&>[data-placeholder]]:before:content-[attr(data-placeholder)] **:data-editor-placeholder:text-muted-foreground **:data-editor-placeholder:opacity-100!',
            markdownReveal &&
              '[&_[data-live-markdown=syntax]]:font-normal! [&_[data-live-markdown=syntax]]:text-muted-foreground/60! [&_[data-live-markdown=syntax]]:not-italic! [&_[data-live-markdown=syntax]]:no-underline! [&_[data-live-markdown-bold]]:font-semibold [&_[data-live-markdown-italic]]:italic [&_[data-live-markdown-strike]:not([data-live-markdown=syntax])]:line-through [&_[data-live-markdown-strike]:not([data-live-markdown=syntax])]:text-muted-foreground [&_[data-live-markdown-task-done]:not([data-live-markdown=syntax])]:line-through [&_[data-live-markdown-task-done]:not([data-live-markdown=syntax])]:text-muted-foreground [&_[data-live-markdown-code]]:rounded [&_[data-live-markdown-code]]:bg-muted/80 [&_[data-live-markdown-code]]:px-1 [&_[data-live-markdown-code]]:font-mono [&_[data-live-markdown-code]]:text-[0.9em] [&_[data-live-markdown-block=code-block]]:font-mono [&_[data-live-markdown-block=code-block]]:text-[0.9em] [&_[data-live-markdown-block=code-block]]:text-muted-foreground [&_[data-live-markdown-block=code-fence]]:font-mono [&_[data-live-markdown-block=code-fence]]:text-[0.9em] [&_[data-live-markdown-block=code-fence]]:text-muted-foreground [&_[data-live-markdown-heading]]:font-semibold [&_[data-live-markdown-block=blockquote]]:italic [&_[data-live-markdown-block=blockquote]]:text-muted-foreground [&_[data-live-markdown-link]]:underline [&_[data-live-markdown-link]]:decoration-muted-foreground/60 [&_[data-live-markdown-link]]:underline-offset-2',
            Boolean(slots?.length) &&
              '[&_[data-slot-token=true]]:rounded [&_[data-slot-token=true]]:bg-primary/15 [&_[data-slot-token=true]]:px-1 [&_[data-slot-token=true]]:font-medium [&_[data-slot-token=true]]:text-foreground',
            className
          )}
          data-drag-over={showDragOver ? 'true' : undefined}
          data-slot="input-group-control"
          enterKeyHint={enterKeyHint}
          id={id}
          placeholder={placeholder}
          readOnly={disabled}
          onDragLeave={(event) => {
            const related = (event.relatedTarget ??
              event.nativeEvent.relatedTarget) as Node | null;
            if (!related || !event.currentTarget.contains(related)) {
              setDragOver(false);
            }
          }}
          onDragOver={(event) => {
            if (!event.dataTransfer.types.includes('Files')) return;
            if (!disabled) {
              event.preventDefault();
              if (onFiles) setDragOver(true);
            }
          }}
          onDrop={(event) => {
            setDragOver(false);
            const rawTransfer =
              event.dataTransfer ??
              (event.nativeEvent as DragEvent | undefined)?.dataTransfer;
            const files = Array.from(rawTransfer?.files ?? []);

            if (files.length === 0) return;

            const alreadyHandled =
              event.isDefaultPrevented() || event.nativeEvent.defaultPrevented;

            if (onFiles && !disabled && !alreadyHandled) {
              event.preventDefault();
              event.stopPropagation();
              event.nativeEvent.stopPropagation();
              onFiles(files);
            } else if (!alreadyHandled) {
              event.preventDefault();
            }
          }}
          onKeyDown={(event) => {
            const isComposing = isComposingKeyEvent(event, editor);
            if (isComposing && event.key === 'Escape') {
              event.stopPropagation();
              event.nativeEvent.stopPropagation();
              return;
            }
            const menuOpen = isPromptMenuShowing(editor);

            if (!disabled && !isComposing && typeof event.key === 'string') {
              if (
                rawPasteShortcut &&
                (event.metaKey || event.ctrlKey) &&
                event.shiftKey &&
                !event.altKey &&
                event.key.toLowerCase() === 'v'
              ) {
                rawPasteUntilRef.current = performance.now() + 250;
              }

              if (
                slots &&
                slots.length > 0 &&
                !menuOpen &&
                event.key === 'Tab' &&
                !event.metaKey &&
                !event.ctrlKey &&
                !event.altKey
              ) {
                const target = promptEditorJumpSlot(editor, {
                  direction: event.shiftKey ? 'prev' : 'next',
                });

                if (target) {
                  event.preventDefault();
                  onSlotChange?.(target.name, slotValues?.[target.name] ?? '');

                  return;
                }
              }
            }

            const sel = selectionOf(editor);
            const collapsedTextAnchor =
              sel?.kind === 'text' && isCollapsed(sel.range)
                ? sel.range.anchor
                : null;
            const rootSize = collapsedTextAnchor
              ? editor.doc.size(collapsedTextAnchor.root)
              : 0;
            const keyDownInfo: PromptEditorKeyDownInfo = {
              atEnd: Boolean(
                collapsedTextAnchor && collapsedTextAnchor.pos >= rootSize - 1
              ),
              atStart: Boolean(
                collapsedTextAnchor && collapsedTextAnchor.pos <= 1
              ),
              menuOpen,
            };

            const isModifiedEnter =
              !disabled &&
              !editor.readOnly &&
              !isComposing &&
              event.key === 'Enter' &&
              !event.shiftKey &&
              (event.ctrlKey || event.metaKey || event.altKey);

            if (!isModifiedEnter) {
              if (
                !onKeyDown ||
                event.isDefaultPrevented() ||
                event.nativeEvent.defaultPrevented
              ) {
                return;
              }
              onKeyDown(event, keyDownInfo);

              return;
            }

            if (menuOpen) {
              event.preventDefault();
              event.stopPropagation();

              return;
            }

            flushSync(() => reportRef.current());
            onKeyDownRef.current?.(event, keyDownInfo);

            if (
              event.isDefaultPrevented() ||
              event.nativeEvent.defaultPrevented
            ) {
              event.stopPropagation();

              return;
            }

            event.preventDefault();
            event.stopPropagation();
            promptEditorSubmit(editor, { skipBeforeSubmit: true });
          }}
          onMount={(mounted) => {
            const host =
              typeof HTMLDivElement !== 'undefined' &&
              mounted?.host instanceof HTMLDivElement
                ? mounted.host
                : null;
            editableRef.current = host;
            setEditableHost(host);
          }}
        />
      </EditorRoot>
    </PromptEditorRuntimeContext>
  );
}
