'use client';

import { cn } from 'cn';
import type { KatexOptions } from 'katex';
import { CornerDownLeftIcon, RadicalIcon } from 'lucide-react';
import {
  elementOf,
  ends,
  type EquationElement as EquationElementNode,
  EquationPlugin,
  equationSet,
  findAbove,
  type InlineEquationElement as InlineEquationElementNode,
  InlineEquationPlugin,
  inlineEquationSet,
  insertBlocks,
  isCollapsed,
  MathRules,
  type NodeKey,
  pluginElementType,
  point,
  rangeOf,
  removeNode,
  select,
  selectionOf,
  widthOf,
} from 'platejs';
import {
  focusEditor,
  getEditableElement,
  isComposingKeyEvent,
  isHotkey,
  resolveDOMNode,
} from 'platejs/dom';
import {
  type Editor,
  type EditorElementProps,
  EditorElement,
  useEditor,
  useEditorReadOnly,
  useForeignSurface,
  nodeView,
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
import { ensureKatexStylesheet } from '@/registry/lib/katex-stylesheet';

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

const loadKatex = () => import('katex');

function useEquation({
  katexElement,
  latex,
  options,
}: {
  katexElement: HTMLSpanElement | null;
  latex: string;
  options: KatexOptions;
}) {
  const [katex, setKatex] = React.useState<typeof import('katex').default>();

  React.useEffect(() => {
    let cancelled = false;
    void loadKatex().then(
      (module) => {
        if (!cancelled) setKatex(module.default);
      },
      () => {}
    );
    return () => {
      cancelled = true;
    };
  }, []);

  React.useLayoutEffect(() => {
    if (!katexElement) return;
    if (latex) ensureKatexStylesheet(katexElement.ownerDocument);
    if (katex) katex.render(latex, katexElement, options);
  }, [katex, katexElement, latex, options]);

  return katex;
}

// The tolerant render paints the bad token red without saying what is wrong.
function readParseError(
  katex: typeof import('katex').default,
  latex: string,
  options: KatexOptions
) {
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

function rangeIntersectsNode(editor: Editor, key: NodeKey): boolean {
  const range = rangeOf(selectionOf(editor));
  const block = range ? elementOf(editor, key) : null;
  if (!range || !block) return false;
  const sel = ends(range);
  return (
    sel.root === block.root &&
    sel.to >= block.at &&
    sel.from <= block.at + widthOf(editor.state, block.node)
  );
}

function isTextSelectedOnMount(
  editor: Editor,
  key: NodeKey,
  collapsedOnly = false
) {
  const range = rangeOf(selectionOf(editor));
  if (!range) return false;
  if (collapsedOnly && !isCollapsed(range)) return false;

  return rangeIntersectsNode(editor, key);
}

type EquationEnterEntry = {
  isOpen: () => boolean;
  isReadOnly: () => boolean;
  open: () => void;
};

type EquationEnterRegistry = {
  entries: Map<NodeKey, EquationEnterEntry>;
  teardown: (() => void) | null;
};

const equationEnterRegistries = new WeakMap<Editor, EquationEnterRegistry>();

function registerEquationEnter(
  editor: Editor,
  key: NodeKey,
  entry: EquationEnterEntry
) {
  let registry = equationEnterRegistries.get(editor);

  if (!registry) {
    registry = { entries: new Map(), teardown: null };
    equationEnterRegistries.set(editor, registry);
  }

  registry.entries.set(key, entry);

  if (!registry.teardown) {
    const editable = getEditableElement(editor);

    if (editable) {
      const currentRegistry = registry;
      // Capture runs before the editor's own Enter, which would split around
      // the equation instead of editing it.
      const onKeyDown = (event: KeyboardEvent) => {
        if (isComposingKeyEvent(event) || !isHotkey('enter', event)) return;

        const selection = selectionOf(editor);

        if (!selection || selection.kind === 'grid') return;

        let targetKey: NodeKey | null = null;

        if (selection.kind === 'node') {
          if (selection.keys.length !== 1) return;

          targetKey = selection.keys[0] ?? null;
        } else {
          const range = rangeOf(selection);
          if (range && isCollapsed(range)) {
            const eqType = pluginElementType(editor, EquationPlugin);
            const above = findAbove(
              editor,
              (node) => node.type === eqType,
              range.anchor
            );
            targetKey = above?.key ?? null;
          }
        }

        if (!targetKey) return;

        const target = currentRegistry.entries.get(targetKey);

        if (!target || target.isOpen() || target.isReadOnly()) return;

        event.preventDefault();
        event.stopImmediatePropagation();
        target.open();
      };

      editable.addEventListener('keydown', onKeyDown, true);
      registry.teardown = () => {
        editable.removeEventListener('keydown', onKeyDown, true);
      };
    }
  }

  return () => {
    registry.entries.delete(key);

    if (registry.entries.size === 0 && registry.teardown) {
      registry.teardown();
      registry.teardown = null;
    }
  };
}

type InlineEquationSelectionEntry = {
  onCollapsedSelect: (byUser: boolean) => void;
  onDeselect: () => void;
};

type InlineEquationSelectionHub = {
  dragSuppressKey: NodeKey | null;
  dragSuppressTimer: ReturnType<typeof setTimeout> | null;
  entries: Map<NodeKey, InlineEquationSelectionEntry>;
  selectedKeys: Set<NodeKey>;
  stopCommit: (() => void) | null;
};

const inlineEquationSelectionHubs = new WeakMap<
  Editor,
  InlineEquationSelectionHub
>();

function suppressInlineEquationDragOpen(editor: Editor, key: NodeKey) {
  const hub = inlineEquationSelectionHubs.get(editor);

  if (!hub) return;

  hub.dragSuppressKey = key;
  if (hub.dragSuppressTimer !== null) {
    clearTimeout(hub.dragSuppressTimer);
  }
  hub.dragSuppressTimer = setTimeout(() => {
    hub.dragSuppressTimer = null;
    if (hub.dragSuppressKey === key) hub.dragSuppressKey = null;
  }, 150);
}

function registerInlineEquationSelection(
  editor: Editor,
  key: NodeKey,
  entry: InlineEquationSelectionEntry
) {
  let hub = inlineEquationSelectionHubs.get(editor);

  if (!hub) {
    hub = {
      dragSuppressKey: null,
      dragSuppressTimer: null,
      entries: new Map(),
      selectedKeys: new Set(),
      stopCommit: null,
    };
    inlineEquationSelectionHubs.set(editor, hub);
  }

  hub.entries.set(key, entry);

  if (isTextSelectedOnMount(editor, key, false)) {
    hub.selectedKeys.add(key);
  }

  if (!hub.stopCommit) {
    const currentHub = hub;
    currentHub.stopCommit = editor.subscribe((receipt) => {
      if (
        receipt.before.selection === receipt.after.selection &&
        receipt.dirty.length === 0
      ) {
        return;
      }

      const range = rangeOf(selectionOf(editor));
      const collapsed = Boolean(range && isCollapsed(range));

      if (range && collapsed) {
        const inlineType = pluginElementType(editor, InlineEquationPlugin);
        const above = findAbove(
          editor,
          (node) => node.type === inlineType,
          range.anchor
        );
        const activeKey = above?.key ?? null;

        if (!activeKey && currentHub.selectedKeys.size === 0) return;

        for (const prevKey of currentHub.selectedKeys) {
          if (prevKey !== activeKey) {
            currentHub.selectedKeys.delete(prevKey);
            currentHub.entries.get(prevKey)?.onDeselect();
          }
        }

        if (activeKey && !currentHub.selectedKeys.has(activeKey)) {
          currentHub.selectedKeys.add(activeKey);
          if (currentHub.dragSuppressKey === activeKey) {
            currentHub.dragSuppressKey = null;
          } else {
            currentHub.entries
              .get(activeKey)
              ?.onCollapsedSelect(!receipt.change.tags.includes('historic'));
          }
        }
        return;
      }

      if (!range) {
        if (currentHub.selectedKeys.size === 0) return;

        const previous = [...currentHub.selectedKeys];
        currentHub.selectedKeys.clear();
        for (const prevKey of previous) {
          currentHub.entries.get(prevKey)?.onDeselect();
        }
        return;
      }

      const nextSelected = new Set<NodeKey>();
      for (const candidateKey of currentHub.entries.keys()) {
        if (rangeIntersectsNode(editor, candidateKey)) {
          nextSelected.add(candidateKey);
        }
      }

      for (const prevKey of currentHub.selectedKeys) {
        if (!nextSelected.has(prevKey)) {
          currentHub.entries.get(prevKey)?.onDeselect();
        }
      }

      currentHub.selectedKeys = nextSelected;
    });
  }

  return () => {
    hub.entries.delete(key);
    hub.selectedKeys.delete(key);

    if (hub.entries.size === 0 && hub.stopCommit) {
      hub.stopCommit();
      hub.stopCommit = null;
    }
  };
}

// The draft lives above the popover so the equation previews it while the
// document keeps its stored source until a commit.
function useEquationPopover({
  element,
  isInline,
  key,
  open,
  setOpen,
}: {
  element: EquationElementNode | InlineEquationElementNode;
  isInline: boolean;
  key: NodeKey;
  open: boolean;
  setOpen: (open: boolean) => void;
}) {
  const editor = useEditor();
  const {
    attach: surfaceAttach,
    exit: exitSurface,
    surfaceProps,
  } = useForeignSurface({
    exitOnEscape: open ? false : isInline ? 'after' : 'block',
    undo: 'host',
  });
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

  const isWritable = () => !editor.readOnly;

  const save = () => {
    const current = elementOf(editor, key);

    if (
      current &&
      current.node.type === element.type &&
      current.node.latex === element.latex &&
      draft !== element.latex &&
      isWritable()
    ) {
      editor.update((tx) => {
        if (isInline) {
          inlineEquationSet(tx, { latex: draft }, { at: key });
        } else {
          equationSet(tx, { latex: draft }, { at: key });
        }
      });
    }
  };

  const close = (commit: boolean, direction: 'after' | 'before' = 'after') => {
    settledRef.current = true;
    setOpen(false);
    // Move the selection before saving: undoing the save restores the
    // selection from before it, and a caret inside an inline equation would
    // reopen its input.
    exitSurface(isInline ? direction : 'block');
    if (commit) save();
  };

  // Arrow keys leave toward the visual edge, so right-to-left text swaps sides.
  const leave = (edge: 'left' | 'right') => {
    const node = resolveDOMNode(editor, key);
    const rtl = !!node && getComputedStyle(node).direction === 'rtl';

    close(true, (edge === 'left') === rtl ? 'after' : 'before');
  };

  const remove = () => {
    settledRef.current = true;
    setOpen(false);
    if (isWritable()) {
      editor.update((tx) => {
        const block = elementOf(tx, key);
        if (!block) return;
        if (isInline) {
          select(tx, point(block.at, block.root));
          removeNode(tx, key);
        } else {
          const { at } = block;
          const { root } = block;
          insertBlocks(
            tx,
            [{ children: [{ text: '' }], type: 'paragraph' }],
            key,
            'after'
          );
          removeNode(tx, key);
          select(tx, point(at + 1, root));
        }
      });
    }
    focusEditor(editor);
  };

  // An outside press or focus leaving saves the draft and leaves the
  // selection and focus where the user moved them.
  const onOpenChange = (nextOpen: boolean) => {
    if (nextOpen && !isWritable()) return;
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
    surfaceAttach,
    surfaceProps,
  };
}

export function EquationElement(
  props: EditorElementProps<EquationElementNode> & {
    lineBreakBadge?: React.ReactNode;
  }
) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const { element, lineBreakBadge, nodeKey } = props;
  const [open, setOpen] = React.useState(
    () => !readOnly && isTextSelectedOnMount(editor, nodeKey)
  );
  if (readOnly && open) {
    setOpen(false);
  }
  const isOpen = open && !readOnly;
  const {
    close,
    draft,
    leave,
    onOpenChange,
    remove,
    setDraft,
    surfaceAttach,
    surfaceProps,
  } = useEquationPopover({
    element,
    isInline: false,
    key: nodeKey,
    open: isOpen,
    setOpen,
  });
  const [katexElement, setKatexElement] =
    React.useState<HTMLSpanElement | null>(null);
  const latex = isOpen ? draft : element.latex;
  const openRef = React.useRef(isOpen);
  const readOnlyRef = React.useRef(readOnly);

  React.useLayoutEffect(() => {
    openRef.current = isOpen;
    readOnlyRef.current = readOnly;
  });

  const katex = useEquation({
    katexElement,
    latex,
    options: BLOCK_KATEX_OPTIONS,
  });

  React.useEffect(
    () =>
      registerEquationEnter(editor, nodeKey, {
        isOpen: () => openRef.current,
        isReadOnly: () => readOnlyRef.current,
        open: () => setOpen(true),
      }),
    [editor, nodeKey]
  );

  const content = (
    <>
      {latex.length > 0 ? (
        <span
          ref={setKatexElement}
          className="max-w-full min-w-0 overflow-x-auto overflow-y-hidden max-sm:[&_.katex]:text-[0.88em]!"
          dir="ltr"
        >
          {katex ? null : latex}
        </span>
      ) : (
        <span className="flex h-7 w-full items-center gap-2 text-sm whitespace-nowrap text-muted-foreground">
          <RadicalIcon className="size-6 text-muted-foreground/80" />
          <span>Add a TeX equation</span>
        </span>
      )}
      {lineBreakBadge}
    </>
  );

  return (
    <EditorElement className="group/selected my-1" {...props}>
      {readOnly ? (
        <div
          className={cn(
            'group flex w-full select-none items-center justify-center rounded-sm',
            latex.length === 0 ? 'bg-muted p-3 pe-9' : 'px-2 py-1'
          )}
        >
          {content}
        </div>
      ) : (
        <FloatingPopover
          open={isOpen}
          onOpenChange={onOpenChange}
          modal={false}
        >
          <FloatingPopoverTrigger>
            <button
              {...surfaceProps}
              ref={surfaceAttach}
              aria-label={
                element.latex.length > 0 ? 'Edit equation' : 'Add equation'
              }
              className={cn(
                'group flex w-full cursor-pointer select-none items-center justify-center rounded-sm hover:bg-editor-primary/10 group-data-[editor-selection-mode~=text]/selected:bg-editor-primary/10',
                latex.length === 0 ? 'bg-muted p-3 pe-9' : 'px-2 py-1'
              )}
              type="button"
            >
              {content}
            </button>
          </FloatingPopoverTrigger>

          <EquationPopoverContent
            katex={katex}
            draft={draft}
            isInline={false}
            open={isOpen}
            placeholder={
              'f(x) = \\begin{cases}\n  x^2, &\\quad x > 0 \\\\\n  0, &\\quad x = 0 \\\\\n  -x^2, &\\quad x < 0\n\\end{cases}'
            }
            setDraft={setDraft}
            onClose={close}
            onLeave={leave}
            onRemove={remove}
          />
        </FloatingPopover>
      )}

      {props.children}
    </EditorElement>
  );
}

export function InlineEquationElement(
  props: EditorElementProps<InlineEquationElementNode>
) {
  const { element, nodeKey } = props;
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const [katexElement, setKatexElement] =
    React.useState<HTMLSpanElement | null>(null);
  const [open, setOpen] = React.useState(
    () => !readOnly && isTextSelectedOnMount(editor, nodeKey, true)
  );
  if (readOnly && open) {
    setOpen(false);
  }
  const readOnlyRef = React.useRef(readOnly);
  const openAtPointerDownRef = React.useRef(false);
  const draggedRef = React.useRef(false);
  const isOpen = open && !readOnly;

  React.useLayoutEffect(() => {
    readOnlyRef.current = readOnly;
  });

  const {
    close,
    draft,
    leave,
    onOpenChange,
    remove,
    setDraft,
    surfaceAttach,
    surfaceProps,
  } = useEquationPopover({
    element,
    isInline: true,
    key: nodeKey,
    open: isOpen,
    setOpen,
  });
  const latex = isOpen ? draft : element.latex;

  const katex = useEquation({
    katexElement,
    latex,
    options: INLINE_KATEX_OPTIONS,
  });

  React.useEffect(
    () =>
      registerInlineEquationSelection(editor, nodeKey, {
        onCollapsedSelect: (byUser) => {
          if (byUser && !readOnlyRef.current) setOpen(true);
        },
        onDeselect: () => setOpen(false),
      }),
    [editor, nodeKey]
  );

  const content = (
    <>
      <span
        ref={setKatexElement}
        className={cn(latex.length === 0 && 'hidden', 'font-mono leading-none')}
        dir="ltr"
      >
        {katex ? null : latex}
      </span>
      {latex.length === 0 && (
        <span>
          <RadicalIcon className="me-1 inline-block h-[19px] w-4 py-[1.5px] align-text-bottom" />
          New equation
        </span>
      )}
    </>
  );

  return (
    <EditorElement
      {...props}
      contentEditable={false}
      draggable={!readOnly && !isOpen}
      className="group/selected mx-1 inline-block rounded-sm select-none"
    >
      {readOnly ? (
        <span
          className={cn(
            'relative inline-flex h-6 items-center',
            inlineSuggestionVariants({ on: 'parent' }),
            latex.length === 0 && 'text-muted-foreground'
          )}
        >
          {content}
        </span>
      ) : (
        <FloatingPopover
          open={isOpen}
          onOpenChange={onOpenChange}
          modal={false}
        >
          <FloatingPopoverTrigger>
            <button
              {...surfaceProps}
              ref={surfaceAttach}
              aria-label={
                element.latex.length > 0 ? 'Edit equation' : 'Add equation'
              }
              className={cn(
                'relative after:-top-0.5 after:-start-1 after:absolute after:inset-0 after:z-1 after:h-[calc(100%+4px)] after:w-[calc(100%+8px)] after:rounded-sm after:content-[""]',
                'h-6 group-data-[editor-selection-mode~=text]/selected:after:bg-editor-primary/15',
                inlineSuggestionVariants({ on: 'parent' }),
                latex.length > 0 &&
                  '[[data-suggestion-kind~=delete]>&]:before:pointer-events-none [[data-suggestion-kind~=delete]>&]:before:absolute [[data-suggestion-kind~=delete]>&]:before:inset-x-0 [[data-suggestion-kind~=delete]>&]:before:top-1/2 [[data-suggestion-kind~=delete]>&]:before:z-2 [[data-suggestion-kind~=delete]>&]:before:h-px [[data-suggestion-kind~=delete]>&]:before:-translate-y-1/2 [[data-suggestion-kind~=delete]>&]:before:bg-current [[data-suggestion-kind~=delete]>&]:before:content-[""]',
                latex.length > 0 && isOpen && 'after:bg-editor-primary/15',
                latex.length === 0 &&
                  'text-muted-foreground after:bg-muted-foreground/10'
              )}
              draggable={!isOpen}
              onClick={(event) => {
                if (draggedRef.current) {
                  draggedRef.current = false;
                  return;
                }
                if (event.detail === 0 || openAtPointerDownRef.current) return;

                event.preventDefault();
                setOpen(true);
              }}
              onDragStart={(event) => {
                draggedRef.current = true;
                suppressInlineEquationDragOpen(editor, nodeKey);
                event.dataTransfer?.setData(
                  'application/x-editor-drag-session',
                  JSON.stringify({ key: nodeKey })
                );
                setOpen(false);
              }}
              onPointerDown={() => {
                openAtPointerDownRef.current = isOpen;
                draggedRef.current = false;
                if (!isOpen) {
                  suppressInlineEquationDragOpen(editor, nodeKey);
                }
              }}
              type="button"
            >
              {content}
            </button>
          </FloatingPopoverTrigger>

          <EquationPopoverContent
            katex={katex}
            className="my-auto"
            draft={draft}
            open={isOpen}
            placeholder="E = mc^2"
            setDraft={setDraft}
            onClose={close}
            onLeave={leave}
            onRemove={remove}
            isInline
          />
        </FloatingPopover>
      )}

      {props.children}
    </EditorElement>
  );
}

function EquationPopoverContent({
  className,
  draft,
  isInline,
  katex,
  onClose,
  onLeave,
  onRemove,
  open,
  setDraft,
  ...props
}: {
  draft: string;
  isInline: boolean;
  katex?: typeof import('katex').default;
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
      open && katex
        ? readParseError(
            katex,
            draft,
            isInline ? INLINE_KATEX_OPTIONS : BLOCK_KATEX_OPTIONS
          )
        : null,
    [draft, isInline, katex, open]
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
      onEscapeKeyDown={(event) => {
        event.preventDefault();
        if (isComposingKeyEvent(event)) return;
        onClose(false);
      }}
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
            if (
              isComposingKeyEvent(event.nativeEvent) ||
              isComposingKeyEvent(event)
            ) {
              return;
            }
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
    inputRules: [MathRules.markdown({ variant: '$' })],
  }),
  nodeView({
    component: InlineEquationElement,
    type: InlineEquationPlugin.key,
  }),
  EquationPlugin.configure({
    inputRules: [MathRules.markdown({ on: 'break', variant: '$$' })],
  }),
  nodeView({
    component: EquationElement,
    type: EquationPlugin.key,
  }),
];
