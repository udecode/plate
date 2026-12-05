'use client';

import 'katex/dist/katex.min.css';
import { cn } from 'cn';
import katex, { type KatexOptions } from 'katex';
import { CornerDownLeftIcon, RadicalIcon } from 'lucide-react';
import { ElementApi, NodeApi, PathApi } from 'platejs';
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

const BLOCK_KATEX_OPTIONS: KatexOptions = {
  displayMode: true,
  errorColor: '#cc0000',
  fleqn: false,
  leqno: false,
  output: 'htmlAndMathml',
  strict: 'warn',
  throwOnError: false,
  trust: false,
};

const INLINE_KATEX_OPTIONS: KatexOptions = {
  ...BLOCK_KATEX_OPTIONS,
  displayMode: false,
};

function useEquation({
  katexRef,
  latex,
  options,
}: {
  katexRef: React.RefObject<HTMLSpanElement | null>;
  latex: string;
  options: KatexOptions;
}) {
  React.useEffect(() => {
    if (!katexRef.current) return;

    katex.render(latex, katexRef.current, options);
  }, [katexRef, latex, options]);
}

// The tolerant render paints the bad token red without saying what is wrong.
function readParseError(latex: string, options: KatexOptions) {
  if (latex.trim().length === 0) return null;

  try {
    katex.renderToString(latex, { ...options, throwOnError: true });
    return null;
  } catch (error) {
    return error instanceof katex.ParseError
      ? error.message.replace(/^KaTeX parse error: /, '')
      : 'Invalid equation';
  }
}

// Undo and redo restore a selection the user did not move into an equation, so
// it must not open the equation's input and take focus from the editor.
function useSelectedByUser() {
  const editor = useEditor();

  return (selected: boolean) =>
    selected && !editor.read.lastCommit()?.tags.includes('historic');
}

// The draft lives above the popover so the equation previews it while the
// document keeps its stored source until a commit.
function useEquationPopover({
  isInline,
  open,
  setOpen,
}: {
  isInline: boolean;
  open: boolean;
  setOpen: (open: boolean) => void;
}) {
  const editor = useEditor();
  const plugin = isInline ? InlineEquationPlugin : EquationPlugin;
  const element = useElement(plugin);
  const key = editor.key(element);
  const [state, setState] = React.useState({
    open,
    source: element.latex,
    value: element.latex,
  });
  const stale = state.source !== element.latex || state.open !== open;
  const draft = stale ? element.latex : state.value;

  if (stale) {
    setState({ open, source: element.latex, value: element.latex });
  }

  // Closing focuses the editor, and that focus reaches the popover as an
  // outside dismissal that must not save a discarded draft.
  const settledRef = React.useRef(false);

  React.useEffect(() => {
    if (open) settledRef.current = false;
  }, [open]);

  const isWritable = () =>
    !editor.read.view.isReadOnly() &&
    !editor.read.nodes.elementReadOnly({ at: key });

  const save = () => {
    const current = editor.read.nodes.get(key);

    if (
      current &&
      NodeApi.isElement(current[0]) &&
      current[0].type === element.type &&
      current[0].latex === element.latex &&
      draft !== element.latex &&
      isWritable()
    ) {
      editor
        .plugin(plugin)
        .update({ history: 'new-batch' })
        .set({ latex: draft }, { at: current[1] });
    }
  };

  const close = (commit: boolean, direction: 'after' | 'before' = 'after') => {
    const current = editor.read.nodes.get(key);
    settledRef.current = true;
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
    if (commit) save();
    editor.api.dom.focus();
  };

  // Arrow keys leave toward the visual edge, so right-to-left text swaps sides.
  const leave = (edge: 'left' | 'right') => {
    const node = editor.api.dom.resolveDOMNode(element);
    const rtl = !!node && getComputedStyle(node).direction === 'rtl';

    close(true, (edge === 'left') === rtl ? 'after' : 'before');
  };

  const remove = () => {
    settledRef.current = true;
    setOpen(false);
    if (isWritable()) {
      const point = isInline ? editor.read.points.before(element) : null;

      if (point) editor.update.selection.set(point);
      // Removing alone would drop the caret into a neighbor; the empty block
      // equation turns into an empty default block holding the caret instead.
      editor.update((tx) => {
        const path = tx.nodes.get(key)?.[1];

        if (!path) return;
        if (!isInline) {
          const block = tx.schema.createDefaultChild({
            at: PathApi.next(path),
          });

          if (ElementApi.isElement(block)) {
            tx.blocks.insert(block, { after: key, select: true });
          }
        }
        tx.nodes.remove({ at: key });
      });
    }
    editor.api.dom.focus();
  };

  // An outside press or focus leaving saves the draft and leaves the
  // selection and focus where the user moved them.
  const onOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && !settledRef.current) save();
    setOpen(nextOpen);
  };

  return {
    close,
    draft,
    leave,
    onOpenChange,
    remove,
    setDraft: (value: string) =>
      setState({ open, source: element.latex, value }),
  };
}

export function EquationElement(
  props: EditorElementProps<typeof EquationPlugin> & {
    lineBreakBadge?: React.ReactNode;
  }
) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const selected = useElementSelected({ mode: 'text' });
  const nodeSelected = useElementSelected({ mode: 'node' });
  const selectedByUser = useSelectedByUser();
  const [open, setOpen] = React.useState(() => selectedByUser(selected));
  const popover = useEquationPopover({ isInline: false, open, setOpen });
  const katexRef = React.useRef<HTMLSpanElement | null>(null);
  const { element, lineBreakBadge } = props;
  const latex = open ? popover.draft : element.latex;
  const opensOnEnter = (selected || nodeSelected) && !open && !readOnly;

  useEquation({ katexRef, latex, options: BLOCK_KATEX_OPTIONS });

  React.useEffect(() => {
    const editable = editor.api.dom.editable();

    if (!opensOnEnter || !editable) return undefined;

    // Capture runs before the editor's own Enter, which would split around the
    // equation instead of editing it.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || !isHotkey('enter', event)) return;
      if (
        nodeSelected
          ? editor.read.selection.nodes().length !== 1
          : !editor.read.selection.isCollapsed()
      ) {
        return;
      }

      event.preventDefault();
      event.stopImmediatePropagation();
      setOpen(true);
    };

    editable.addEventListener('keydown', onKeyDown, true);

    return () => editable.removeEventListener('keydown', onKeyDown, true);
  }, [editor, nodeSelected, opensOnEnter]);

  return (
    <EditorElement className="my-1" {...props}>
      <FloatingPopover
        open={open}
        onOpenChange={popover.onOpenChange}
        modal={false}
      >
        <FloatingPopoverTrigger>
          <button
            aria-label={
              element.latex.length > 0 ? 'Edit equation' : 'Add equation'
            }
            className={cn(
              'group flex w-full cursor-pointer select-none items-center justify-center rounded-sm hover:bg-editor-primary/10 data-[selected=true]:bg-editor-primary/10',
              latex.length === 0 ? 'bg-muted p-3 pe-9' : 'px-2 py-1'
            )}
            data-selected={selected}
            contentEditable={false}
            type="button"
          >
            {latex.length > 0 ? (
              <span ref={katexRef} dir="ltr" />
            ) : (
              <span className="flex h-7 w-full items-center gap-2 text-sm whitespace-nowrap text-muted-foreground">
                <RadicalIcon className="size-6 text-muted-foreground/80" />
                <span>Add a TeX equation</span>
              </span>
            )}
            {lineBreakBadge}
          </button>
        </FloatingPopoverTrigger>

        <EquationPopoverContent
          draft={popover.draft}
          isInline={false}
          open={open}
          placeholder={
            'f(x) = \\begin{cases}\n  x^2, &\\quad x > 0 \\\\\n  0, &\\quad x = 0 \\\\\n  -x^2, &\\quad x < 0\n\\end{cases}'
          }
          setDraft={popover.setDraft}
          onClose={popover.close}
          onLeave={popover.leave}
          onRemove={popover.remove}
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
  const readOnly = useEditorReadOnly();
  const katexRef = React.useRef<HTMLSpanElement | null>(null);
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
  const popover = useEquationPopover({ isInline: true, open, setOpen });
  const latex = open ? popover.draft : element.latex;

  useEquation({ katexRef, latex, options: INLINE_KATEX_OPTIONS });

  return (
    <EditorElement
      {...props}
      attributes={{ ...props.attributes, contentEditable: false }}
      className="mx-1 inline-block rounded-sm select-none"
    >
      <FloatingPopover
        open={open}
        onOpenChange={popover.onOpenChange}
        modal={false}
      >
        <FloatingPopoverTrigger>
          <button
            aria-label={
              element.latex.length > 0 ? 'Edit equation' : 'Add equation'
            }
            className={cn(
              'relative after:-top-0.5 after:-start-1 after:absolute after:inset-0 after:z-1 after:h-[calc(100%+4px)] after:w-[calc(100%+8px)] after:rounded-sm after:content-[""]',
              'h-6',
              inlineSuggestionVariants({ on: 'parent' }),
              ((latex.length > 0 && open) || selected) &&
                'after:bg-editor-primary/15',
              latex.length === 0 &&
                'text-muted-foreground after:bg-muted-foreground/10'
            )}
            contentEditable={false}
            draggable={!readOnly && !open}
            onClick={(event) => {
              if (event.detail === 0 || openAtPointerDownRef.current) return;

              event.preventDefault();
              setOpen(true);
            }}
            onDragStart={() => {
              setPopoverState({ open: false, selected: true });
            }}
            onPointerDown={() => {
              openAtPointerDownRef.current = open;
            }}
            type="button"
          >
            <span
              ref={katexRef}
              className={cn(
                latex.length === 0 && 'hidden',
                'font-mono leading-none'
              )}
              dir="ltr"
            />
            {latex.length === 0 && (
              <span>
                <RadicalIcon className="me-1 inline-block h-[19px] w-4 py-[1.5px] align-text-bottom" />
                New equation
              </span>
            )}
          </button>
        </FloatingPopoverTrigger>

        <EquationPopoverContent
          className="my-auto"
          draft={popover.draft}
          open={open}
          placeholder="E = mc^2"
          setDraft={popover.setDraft}
          onClose={popover.close}
          onLeave={popover.leave}
          onRemove={popover.remove}
          isInline
        />
      </FloatingPopover>

      {props.children}
    </EditorElement>
  );
}

function EquationPopoverContent({
  className,
  draft,
  isInline,
  onClose,
  onLeave,
  onRemove,
  open,
  setDraft,
  ...props
}: {
  draft: string;
  isInline: boolean;
  onClose: (commit: boolean) => void;
  onLeave: (edge: 'left' | 'right') => void;
  onRemove: () => void;
  open: boolean;
  setDraft: (value: string) => void;
} & TextareaAutosizeProps) {
  const readOnly = useEditorReadOnly();
  const ref = React.useRef<HTMLTextAreaElement>(null);
  const errorId = React.useId();
  const parseError = React.useMemo(
    () =>
      open
        ? readParseError(
            draft,
            isInline ? INLINE_KATEX_OPTIONS : BLOCK_KATEX_OPTIONS
          )
        : null,
    [draft, isInline, open]
  );

  React.useEffect(() => {
    if (!open) return undefined;
    const timeout = globalThis.setTimeout(() => {
      ref.current?.focus();
      ref.current?.select();
    }, 0);
    return () => globalThis.clearTimeout(timeout);
  }, [open]);

  if (readOnly) return null;

  return (
    <FloatingPopoverContent
      className={cn(
        'flex-col gap-1.5 p-2',
        isInline
          ? 'w-[min(22rem,calc(100vw-2rem))]'
          : 'w-[min(28rem,calc(100vw-2rem))]'
      )}
      onFinalFocus={(event) => {
        if (isInline) event.preventDefault();
      }}
      onEscapeKeyDown={(event) => event.preventDefault()}
      contentEditable={false}
    >
      <div className="flex items-start gap-2">
        <TextareaAutosize
          ref={ref}
          aria-describedby={parseError ? errorId : undefined}
          aria-invalid={parseError ? true : undefined}
          className={cn(
            'max-h-[50vh] min-h-8 min-w-0 grow resize-none rounded-md border border-input bg-transparent px-2 py-1.5 font-mono text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30 aria-invalid:border-destructive aria-invalid:focus-visible:ring-destructive/20',
            className
          )}
          dir="ltr"
          value={draft}
          onChange={(event) => setDraft(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (isHotkey('enter', event)) {
              event.preventDefault();
              onClose(true);
            } else if (isHotkey('escape', event)) {
              event.preventDefault();
              onClose(false);
            } else if (isHotkey('backspace', event) && draft === '') {
              event.preventDefault();
              onRemove();
            } else if (isInline) {
              const { selectionEnd, selectionStart } = event.currentTarget;
              const atLeftEdge =
                selectionStart === 0 &&
                selectionEnd === 0 &&
                isHotkey('left', event);
              const atRightEdge =
                selectionStart === draft.length &&
                selectionEnd === draft.length &&
                isHotkey('right', event);

              if (atLeftEdge || atRightEdge) {
                event.preventDefault();
                onLeave(atLeftEdge ? 'left' : 'right');
              }
            }
          }}
          autoFocus
          {...props}
        />
        <Button
          variant="secondary"
          size="sm"
          className="shrink-0 gap-1.5"
          onClick={() => onClose(true)}
        >
          Done
          <CornerDownLeftIcon className="size-3.5 [&:dir(rtl)]:-scale-x-100" />
        </Button>
      </div>
      {parseError && (
        <p
          id={errorId}
          className="truncate px-0.5 text-xs text-destructive"
          role="alert"
          title={parseError}
        >
          {parseError}
        </p>
      )}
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
