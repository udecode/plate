'use client';

import 'katex/dist/katex.min.css';
import { cn } from 'cn';
import katex, { type KatexOptions } from 'katex';
import { CornerDownLeftIcon, RadicalIcon } from 'lucide-react';
import { NodeApi } from 'platejs';
import { isHotkey } from 'platejs/dom';
import { MathRules } from 'platejs/math';
import { EquationPlugin, InlineEquationPlugin } from 'platejs/math/react';
import {
  type EditorElementProps,
  EditorElement,
  useEditor,
  useEditorReadOnly,
  useElement,
  useElementSelected,
} from 'platejs/react';
import * as React from 'react';
import TextareaAutosize, {
  type TextareaAutosizeProps,
} from 'react-textarea-autosize';

import { Button } from '@/components/ui/button';
import {
  FloatingPopover,
  FloatingPopoverContent,
  FloatingPopoverTrigger,
} from '@/registry/components/editor/floating-popover';
import { inlineSuggestionVariants } from '@/registry/lib/inline-suggestion';

function useEquation({
  element,
  katexRef,
  options,
}: {
  element: { latex: string };
  katexRef: React.RefObject<HTMLDivElement | null>;
  options?: KatexOptions;
}) {
  React.useEffect(() => {
    if (!katexRef.current) return;

    katex.render(element.latex, katexRef.current, {
      ...options,
      throwOnError: false,
    });
  }, [element.latex, katexRef, options]);
}

// Undo and redo restore a selection the user did not move into an equation, so
// it must not open the equation's input and take focus from the editor.
function useSelectedByUser() {
  const editor = useEditor();

  return (selected: boolean) =>
    selected && !editor.read.lastCommit()?.tags.includes('historic');
}

export function EquationElement(
  props: EditorElementProps<typeof EquationPlugin> & {
    lineBreakBadge?: React.ReactNode;
  }
) {
  const selected = useElementSelected({ mode: 'text' });
  const selectedByUser = useSelectedByUser();
  const [open, setOpen] = React.useState(() => selectedByUser(selected));
  const katexRef = React.useRef<HTMLDivElement | null>(null);
  const { lineBreakBadge } = props;

  useEquation({
    element: props.element,
    katexRef,
    options: {
      displayMode: true,
      errorColor: '#cc0000',
      fleqn: false,
      leqno: false,
      macros: { '\\f': '#1f(#2)' },
      output: 'htmlAndMathml',
      strict: 'warn',
      throwOnError: false,
      trust: false,
    },
  });

  return (
    <EditorElement className="my-1" {...props}>
      <FloatingPopover open={open} onOpenChange={setOpen} modal={false}>
        <FloatingPopoverTrigger>
          <button
            aria-label={
              props.element.latex.length > 0 ? 'Edit equation' : 'Add equation'
            }
            className={cn(
              'group flex w-full cursor-pointer select-none items-center justify-center rounded-sm hover:bg-editor-primary/10 data-[selected=true]:bg-editor-primary/10',
              props.element.latex.length === 0
                ? 'bg-muted p-3 pe-9'
                : 'px-2 py-1'
            )}
            data-selected={selected}
            contentEditable={false}
            type="button"
          >
            {props.element.latex.length > 0 ? (
              <span ref={katexRef} dir="ltr" />
            ) : (
              <span className="flex h-7 w-full items-center gap-2 text-sm whitespace-nowrap text-muted-foreground">
                <RadicalIcon className="size-6 text-muted-foreground/80" />
                <span>Add a Tex equation</span>
              </span>
            )}
            {lineBreakBadge}
          </button>
        </FloatingPopoverTrigger>

        <EquationPopoverContent
          open={open}
          placeholder={
            'f(x) = \\begin{cases}\n  x^2, &\\quad x > 0 \\\\\n  0, &\\quad x = 0 \\\\\n  -x^2, &\\quad x < 0\n\\end{cases}'
          }
          isInline={false}
          setOpen={setOpen}
        />
      </FloatingPopover>

      {props.children}
    </EditorElement>
  );
}

export function InlineEquationElement(
  props: EditorElementProps<typeof InlineEquationPlugin>
) {
  const { element } = props;
  const katexRef = React.useRef<HTMLDivElement | null>(null);
  const selected = useElementSelected({ mode: 'text' });
  const collapsedSelected = useElementSelected({ mode: 'collapsed' });
  const selectedByUser = useSelectedByUser();
  const [popoverState, setPopoverState] = React.useState(() => ({
    open: selectedByUser(collapsedSelected),
    selected,
  }));
  const openAtPointerDownRef = React.useRef(false);
  const open =
    popoverState.selected === selected
      ? popoverState.open
      : selected && (popoverState.open || selectedByUser(collapsedSelected));

  if (popoverState.selected !== selected) {
    setPopoverState({ open, selected });
  }

  const setOpen = React.useCallback(
    (nextOpen: boolean) => {
      setPopoverState({ open: nextOpen, selected });
    },
    [selected]
  );

  useEquation({
    element,
    katexRef,
    options: {
      displayMode: false,
      errorColor: '#cc0000',
      fleqn: false,
      leqno: false,
      macros: { '\\f': '#1f(#2)' },
      output: 'htmlAndMathml',
      strict: 'warn',
      throwOnError: false,
      trust: false,
    },
  });

  return (
    <EditorElement
      {...props}
      className="mx-1 inline-block rounded-sm select-none"
    >
      <FloatingPopover open={open} onOpenChange={setOpen} modal={false}>
        <FloatingPopoverTrigger>
          <button
            aria-label={
              element.latex.length > 0 ? 'Edit equation' : 'Add equation'
            }
            className={cn(
              'relative after:-top-0.5 after:-start-1 after:absolute after:inset-0 after:z-1 after:h-[calc(100%)+4px] after:w-[calc(100%+8px)] after:rounded-sm after:content-[""]',
              'h-6',
              inlineSuggestionVariants({ on: 'parent' }),
              ((element.latex.length > 0 && open) || selected) &&
                'after:bg-editor-primary/15',
              element.latex.length === 0 &&
                'text-muted-foreground after:bg-muted-foreground/10'
            )}
            contentEditable={false}
            onClick={(event) => {
              if (event.detail === 0 || openAtPointerDownRef.current) return;

              event.preventDefault();
              setOpen(true);
            }}
            onPointerDown={() => {
              openAtPointerDownRef.current = open;
            }}
            type="button"
          >
            <span
              ref={katexRef}
              className={cn(
                element.latex.length === 0 && 'hidden',
                'font-mono leading-none'
              )}
              dir="ltr"
            />
            {element.latex.length === 0 && (
              <span>
                <RadicalIcon className="me-1 inline-block h-[19px] w-4 py-[1.5px] align-text-bottom" />
                New equation
              </span>
            )}
          </button>
        </FloatingPopoverTrigger>

        <EquationPopoverContent
          className="my-auto"
          open={open}
          placeholder="E = mc^2"
          setOpen={setOpen}
          isInline
        />
      </FloatingPopover>

      {props.children}
    </EditorElement>
  );
}

function EquationPopoverContent({
  className,
  isInline,
  open,
  setOpen,
  ...props
}: {
  isInline: boolean;
  open: boolean;
  setOpen: (open: boolean) => void;
} & TextareaAutosizeProps) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const element = useElement(isInline ? InlineEquationPlugin : EquationPlugin);
  const key = editor.key(element);
  const ref = React.useRef<HTMLTextAreaElement>(null);
  const [draft, setDraft] = React.useState({
    open,
    source: element.latex,
    value: element.latex,
  });
  const changedSource = draft.source !== element.latex || draft.open !== open;
  const value = changedSource ? element.latex : draft.value;

  if (changedSource) {
    setDraft({ open, source: element.latex, value: element.latex });
  }

  React.useEffect(() => {
    if (!open) return undefined;
    const timeout = globalThis.setTimeout(() => {
      ref.current?.focus();
      ref.current?.select();
    }, 0);
    return () => globalThis.clearTimeout(timeout);
  }, [open]);

  if (readOnly) return null;

  const close = (commit: boolean, direction: 'after' | 'before' = 'after') => {
    const current = editor.read.nodes.get(key);
    setOpen(false);
    // Move the selection before saving: undoing the save restores the
    // selection from before it, and a caret inside an inline equation would
    // reopen its input.
    if (isInline) {
      const point = editor.read.points[direction](element);
      if (point) editor.update.selection.set(point);
    } else if (current) {
      editor.update.selection.setNodes([current[1]]);
    }
    if (
      commit &&
      current &&
      NodeApi.isElement(current[0]) &&
      current[0].type === element.type &&
      current[0].latex === element.latex &&
      value !== element.latex &&
      !editor.read.view.isReadOnly() &&
      !editor.read.nodes.elementReadOnly({ at: key })
    ) {
      const plugin = isInline ? InlineEquationPlugin : EquationPlugin;
      editor
        .plugin(plugin)
        .update({ history: 'new-batch' })
        .set({ latex: value }, { at: current[1] });
    }
    editor.api.dom.focus();
  };

  return (
    <FloatingPopoverContent
      className="flex gap-2"
      onFinalFocus={(event) => {
        if (isInline) event.preventDefault();
      }}
      onEscapeKeyDown={(event) => event.preventDefault()}
      contentEditable={false}
    >
      <TextareaAutosize
        ref={ref}
        className={cn('max-h-[50vh] grow resize-none p-2 text-sm', className)}
        dir="ltr"
        value={value}
        onChange={(event) =>
          setDraft({
            open,
            source: element.latex,
            value: event.currentTarget.value,
          })
        }
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (isHotkey('enter', event)) {
            event.preventDefault();
            close(true);
          } else if (isHotkey('escape', event)) {
            event.preventDefault();
            close(false);
          } else if (isInline) {
            const { selectionEnd, selectionStart } = event.currentTarget;
            const atLeftEdge =
              selectionStart === 0 &&
              selectionEnd === 0 &&
              isHotkey('left', event);
            const atRightEdge =
              selectionStart === value.length &&
              selectionEnd === value.length &&
              isHotkey('right', event);

            if (atLeftEdge || atRightEdge) {
              event.preventDefault();
              const node = editor.api.dom.resolveDOMNode(element);
              const rtl = !!node && getComputedStyle(node).direction === 'rtl';

              close(true, atLeftEdge === rtl ? 'after' : 'before');
            }
          }
        }}
        autoFocus
        {...props}
      />
      <Button variant="secondary" className="px-3" onClick={() => close(true)}>
        Done{' '}
        <CornerDownLeftIcon className="size-3.5 [&:dir(rtl)]:-scale-x-100" />
      </Button>
    </FloatingPopoverContent>
  );
}

export const MathKit = [
  InlineEquationPlugin.configure({
    component: InlineEquationElement,
    inputRules: [MathRules.markdown({ variant: '$' })],
  }),
  EquationPlugin.configure({
    component: EquationElement,
    inputRules: [MathRules.markdown({ on: 'break', variant: '$$' })],
  }),
];
