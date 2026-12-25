'use client';

import { cn } from 'cn';
import {
  focusEditor,
  pointsEnd,
  pointsStart,
  rangeIsCollapsed,
  selectionGet,
  settleInput,
} from 'platejs';
import { isComposingKeyEvent } from 'platejs/dom';
import {
  PROMPT_EDITOR_RECEIVE_TAG,
  promptEditorJumpSlot,
  promptEditorMessage,
  promptEditorSetMessage,
  promptEditorSubmit,
} from 'platejs/prompt-editor';
import { EditorContent, EditorRoot, decorations } from 'platejs/react';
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
  const autoFocusOnMount = React.useRef(Boolean(autoFocus && !disabled));
  const [dragOver, setDragOver] = React.useState(false);
  const rawPasteUntilRef = React.useRef(0);

  React.useEffect(() => {
    if (autoFocusOnMount.current) focusEditor(editor);
  }, [editor]);

  React.useEffect(() => {
    const form = editableRef.current?.closest('form');

    if (!form) return undefined;

    const view = form.ownerDocument.defaultView;
    const onFormData = (event: FormDataEvent) => {
      if (name) event.formData.set(name, promptEditorMessage(editor));
    };
    const onReset = (event: Event) => {
      if (event.target !== form || event.defaultPrevented) return;
      editor.update({ history: 'skip' }, (tx) =>
        promptEditorSetMessage(tx, '')
      );
    };
    const onSubmit = () => {
      settleInput(editor);
      flushSync(() => reportRef.current());
    };

    form.addEventListener('formdata', onFormData);
    form.addEventListener('submit', onSubmit, true);
    view?.addEventListener('reset', onReset);

    return () => {
      form.removeEventListener('formdata', onFormData);
      form.removeEventListener('submit', onSubmit, true);
      view?.removeEventListener('reset', onReset);
    };
  }, [editor, name, reportRef]);

  const showDragOver = dragOver && Boolean(onFiles) && !disabled;

  return (
    <PromptEditorRuntimeContext value={runtimeCallbacks}>
      <EditorRoot
        editor={editor}
        onValueChange={({ commit }) => {
          if (!commit.tags.includes(PROMPT_EDITOR_RECEIVE_TAG)) report();
        }}
      >
        <EditorContent
          features={[decorations()]}
          ref={editableRef}
          aria-describedby={ariaDescribedBy}
          aria-invalid={ariaInvalid}
          aria-label={ariaLabel}
          aria-labelledby={ariaLabelledBy}
          className={cn(
            'max-h-48 min-h-16 w-full min-w-0 flex-1 cursor-text overflow-y-auto px-3 py-3 text-base leading-7 outline-none md:text-sm md:leading-7',
            'aria-disabled:cursor-not-allowed aria-disabled:opacity-50',
            'data-drag-over:bg-accent/40 data-drag-over:ring-1 data-drag-over:ring-inset data-drag-over:ring-ring',
            '**:data-editor-drop-cursor:z-20 **:data-editor-drop-cursor:rounded-full **:data-editor-drop-cursor:bg-editor-primary',
            '**:data-editor-placeholder:text-muted-foreground **:data-editor-placeholder:opacity-100!',
            markdownReveal &&
              '[&_[data-live-markdown=syntax]]:font-normal! [&_[data-live-markdown=syntax]]:text-muted-foreground/60! [&_[data-live-markdown=syntax]]:not-italic! [&_[data-live-markdown=syntax]]:no-underline! [&_[data-live-markdown-bold]]:font-semibold [&_[data-live-markdown-italic]]:italic [&_[data-live-markdown-strike]:not([data-live-markdown=syntax])]:line-through [&_[data-live-markdown-strike]:not([data-live-markdown=syntax])]:text-muted-foreground [&_[data-live-markdown-task-done]:not([data-live-markdown=syntax])]:line-through [&_[data-live-markdown-task-done]:not([data-live-markdown=syntax])]:text-muted-foreground [&_[data-live-markdown-code]]:rounded [&_[data-live-markdown-code]]:bg-muted/80 [&_[data-live-markdown-code]]:px-1 [&_[data-live-markdown-code]]:font-mono [&_[data-live-markdown-code]]:text-[0.9em] [&_[data-live-markdown-block=code-block]]:font-mono [&_[data-live-markdown-block=code-block]]:text-[0.9em] [&_[data-live-markdown-block=code-block]]:text-muted-foreground [&_[data-live-markdown-block=code-fence]]:font-mono [&_[data-live-markdown-block=code-fence]]:text-[0.9em] [&_[data-live-markdown-block=code-fence]]:text-muted-foreground [&_[data-live-markdown-heading]]:font-semibold [&_[data-live-markdown-block=blockquote]]:italic [&_[data-live-markdown-block=blockquote]]:text-muted-foreground [&_[data-live-markdown-link]]:underline [&_[data-live-markdown-link]]:decoration-muted-foreground/60 [&_[data-live-markdown-link]]:underline-offset-2',
            Boolean(slots?.length) &&
              '[&_[data-slot-token=true]]:rounded [&_[data-slot-token=true]]:bg-primary/15 [&_[data-slot-token=true]]:px-1 [&_[data-slot-token=true]]:font-medium [&_[data-slot-token=true]]:text-foreground',
            className
          )}
          data-drag-over={showDragOver ? 'true' : undefined}
          data-slot="input-group-control"
          disabled={disabled}
          enterKeyHint={enterKeyHint}
          id={id}
          placeholder={placeholder}
          onDragLeave={(event) => {
            const related = (event.relatedTarget ??
              event.nativeEvent.relatedTarget) as Node | null;
            if (!related || !event.currentTarget.contains(related)) {
              setDragOver(false);
            }

            return undefined;
          }}
          onDragOver={(event) => {
            if (!event.dataTransfer.types.includes('Files')) return undefined;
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

            const alreadyHandled =
              event.isDefaultPrevented() || event.nativeEvent.defaultPrevented;

            event.preventDefault();
            if (onFiles && !disabled && !alreadyHandled) {
              event.stopPropagation();
              onFiles(files);
            }

            return true;
          }}
          onKeyDown={(event) => {
            const isComposing = isComposingKeyEvent(event);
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

                  return true;
                }
              }
            }

            const sel = selectionGet(editor);
            const startPt = pointsStart(editor, []);
            const endPt = pointsEnd(editor, []);
            const collapsedTextAnchor =
              sel?.kind === 'text' && rangeIsCollapsed(sel) ? sel.anchor : null;
            const keyDownInfo: PromptEditorKeyDownInfo = {
              atEnd: Boolean(
                collapsedTextAnchor &&
                endPt &&
                collapsedTextAnchor.offset === endPt.offset &&
                collapsedTextAnchor.path.join(',') === endPt.path.join(',')
              ),
              atStart: Boolean(
                collapsedTextAnchor &&
                startPt &&
                collapsedTextAnchor.offset === startPt.offset &&
                collapsedTextAnchor.path.join(',') === startPt.path.join(',')
              ),
              menuOpen,
            };

            const isModifiedEnter =
              !disabled &&
              !editor.state.readOnly &&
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
                return undefined;
              }
              onKeyDown(event, keyDownInfo);

              return event.isDefaultPrevented() || undefined;
            }

            if (menuOpen) {
              event.preventDefault();
              event.stopPropagation();

              return true;
            }

            settleInput(editor);
            flushSync(() => reportRef.current());
            onKeyDownRef.current?.(event, keyDownInfo);

            if (
              event.isDefaultPrevented() ||
              event.nativeEvent.defaultPrevented
            ) {
              event.stopPropagation();

              return true;
            }

            event.preventDefault();
            event.stopPropagation();
            promptEditorSubmit(editor, { skipBeforeSubmit: true });

            return true;
          }}
          onPaste={(event) => {
            const isRawPaste =
              Boolean(rawPasteShortcut) &&
              performance.now() <= rawPasteUntilRef.current;

            if (isRawPaste) rawPasteUntilRef.current = 0;
            if (!disabled) {
              onPaste?.(event, { rawPaste: isRawPaste });
              if (
                event.isDefaultPrevented() ||
                event.nativeEvent.defaultPrevented
              ) {
                return true;
              }
            }

            const files = Array.from(event.clipboardData.files);

            if (files.length === 0) return false;

            const alreadyHandled =
              event.isDefaultPrevented() || event.nativeEvent.defaultPrevented;

            event.preventDefault();
            if (!disabled && !alreadyHandled) onFiles?.(files);

            return true;
          }}
        />
      </EditorRoot>
    </PromptEditorRuntimeContext>
  );
}
