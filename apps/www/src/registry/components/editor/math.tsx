'use client';

import { cn } from 'cn';
import katex, { type KatexOptions } from 'katex';
import { CornerDownLeftIcon, RadicalIcon } from 'lucide-react';
import {
  type NodeKey,
  isElementNode,
  isGridSelection,
  isNodeSelection,
  pathNext,
  blocksInsert,
  focusEditor,
  getEditableElement,
  lastCommitGet,
  nodesAbove,
  nodesGet,
  nodesPath,
  nodesRemove,
  pointsBefore,
  resolveDOMNode,
  selectionGet,
  selectionIntersects,
  selectionIsCollapsed,
  selectionSet,
} from 'platejs';
import { isComposingKeyEvent, isHotkey } from 'platejs/dom';
import {
  EquationPlugin,
  equationSet,
  InlineEquationPlugin,
  inlineEquationSet,
  MathRules,
} from 'platejs/math';
import {
  type Editor,
  type EditorElementProps,
  EditorElement,
  useEditor,
  useEditorReadOnly,
  useElement,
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

const KATEX_STYLESHEET_URL =
  'https://cdn.jsdelivr.net/npm/katex@0.19.1/dist/katex.min.css';
const KATEX_STYLESHEET_ATTR = 'data-editor-katex-css';
const KATEX_FALLBACK_STYLE_ATTR = 'data-editor-katex-fallback';

// Keep MathML accessible to screen readers without duplicating the visible
// HTML glyphs before the external KaTeX stylesheet finishes loading.
function ensureKatexStylesheet(ownerDocument: Document | null | undefined) {
  if (!ownerDocument?.head) return;

  if (
    !ownerDocument.head.querySelector(`style[${KATEX_FALLBACK_STYLE_ATTR}]`)
  ) {
    const style = ownerDocument.createElement('style');
    style.setAttribute(KATEX_FALLBACK_STYLE_ATTR, '');
    style.textContent =
      '.katex .katex-mathml{position:absolute;clip:rect(1px,1px,1px,1px);padding:0;border:0;height:1px;width:1px;overflow:hidden}';
    ownerDocument.head.append(style);
  }

  if (ownerDocument.head.querySelector(`link[${KATEX_STYLESHEET_ATTR}]`)) {
    return;
  }

  const existing = ownerDocument.querySelectorAll<HTMLLinkElement>(
    'link[rel="stylesheet"][href]'
  );

  for (const link of existing) {
    if (link.href.includes('katex')) return;
  }

  const link = ownerDocument.createElement('link');
  link.rel = 'stylesheet';
  link.href = KATEX_STYLESHEET_URL;
  link.crossOrigin = 'anonymous';
  link.setAttribute(KATEX_STYLESHEET_ATTR, '');
  ownerDocument.head.append(link);
}

function useEquation({
  katexElement,
  latex,
  options,
}: {
  katexElement: HTMLSpanElement | null;
  latex: string;
  options: KatexOptions;
}) {
  React.useEffect(() => {
    if (!katexElement) return;
    if (latex.length > 0) {
      ensureKatexStylesheet(katexElement.ownerDocument);
    }

    katex.render(latex, katexElement, options);
  }, [katexElement, latex, options]);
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

function isTextSelectedOnMount(
  editor: Editor,
  element: Parameters<typeof nodesPath>[1],
  collapsedOnly = false
) {
  // Undo and redo restore a selection the user did not move into an equation, so
  // it must not open the equation's input and take focus from the editor.
  if (lastCommitGet(editor)?.tags.includes('historic')) return false;

  const selection = selectionGet(editor);

  if (!selection || isNodeSelection(selection) || isGridSelection(selection)) {
    return false;
  }
  if (collapsedOnly && !selectionIsCollapsed(editor)) {
    return false;
  }

  const path = nodesPath(editor, element);

  return path ? selectionIntersects(editor, path) : false;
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

        const selection = selectionGet(editor);

        if (!selection || isGridSelection(selection)) return;

        let targetKey: NodeKey | null = null;

        if (isNodeSelection(selection)) {
          if (selection.paths.length !== 1) return;

          targetKey = editor.key(selection.paths[0]);
        } else if (selectionIsCollapsed(editor)) {
          const above = nodesAbove(editor, { type: EquationPlugin });
          targetKey = above ? editor.key(above[0]) : null;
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
  element: EditorElementProps<typeof InlineEquationPlugin>['element'];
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

function suppressInlineEquationDragOpen(
  editor: Editor,
  element: EditorElementProps<typeof InlineEquationPlugin>['element']
) {
  const hub = inlineEquationSelectionHubs.get(editor);
  const entry = nodesGet(editor, element);

  if (!hub || !entry) return;

  const key = editor.key(entry[0]);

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

  if (isTextSelectedOnMount(editor, entry.element, false)) {
    hub.selectedKeys.add(key);
  }

  if (!hub.stopCommit) {
    const currentHub = hub;
    currentHub.stopCommit = editor.subscribeCommit((commit) => {
      if (
        !commit.changed.has('selection') &&
        !commit.changed.has('structure')
      ) {
        return;
      }

      const selection = selectionGet(editor);
      const isTextSelection =
        !!selection &&
        !isNodeSelection(selection) &&
        !isGridSelection(selection);
      const isCollapsed = isTextSelection && selectionIsCollapsed(editor);

      if (isCollapsed) {
        const above = nodesAbove(editor, { type: InlineEquationPlugin });
        const activeKey = above ? editor.key(above[0]) : null;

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
              ?.onCollapsedSelect(!commit.tags.includes('historic'));
          }
        }
        return;
      }

      if (!isTextSelection) {
        if (currentHub.selectedKeys.size === 0) return;

        const previous = [...currentHub.selectedKeys];
        currentHub.selectedKeys.clear();
        for (const prevKey of previous) {
          currentHub.entries.get(prevKey)?.onDeselect();
        }
        return;
      }

      const nextSelected = new Set<NodeKey>();
      for (const [candidateKey, candidate] of currentHub.entries) {
        const path = nodesPath(editor, candidate.element);
        if (path && selectionIntersects(editor, path)) {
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
  const {
    attach: surfaceAttach,
    exit: exitSurface,
    surfaceProps,
  } = useForeignSurface({
    at: element,
    exitOnEscape: open ? false : isInline ? 'forward' : 'block',
    undo: { focusPolicy: 'restore-root', mode: 'host' },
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

  const isWritable = () => !editor.state.readOnly;

  const save = () => {
    const current = nodesGet(editor, key);

    if (
      current &&
      isElementNode(current[0]) &&
      current[0].type === element.type &&
      current[0].latex === element.latex &&
      draft !== element.latex &&
      isWritable()
    ) {
      editor.update({ history: 'new-batch' }, (tx) => {
        if (isInline) {
          inlineEquationSet(tx, { latex: draft }, { at: current[1] });
        } else {
          equationSet(tx, { latex: draft }, { at: current[1] });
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
    const exited = exitSurface(
      isInline ? (direction === 'before' ? 'backward' : 'forward') : 'block'
    );
    if (commit) save();
    if (!exited) focusEditor(editor);
  };

  // Arrow keys leave toward the visual edge, so right-to-left text swaps sides.
  const leave = (edge: 'left' | 'right') => {
    const node = resolveDOMNode(editor, element);
    const rtl = !!node && getComputedStyle(node).direction === 'rtl';

    close(true, (edge === 'left') === rtl ? 'after' : 'before');
  };

  const remove = () => {
    settledRef.current = true;
    setOpen(false);
    if (isWritable()) {
      const point = isInline ? pointsBefore(editor, element) : null;

      if (point) {
        editor.update((tx) => {
          selectionSet(tx, point);
        });
      }
      // Removing alone would drop the caret into a neighbor; the empty block
      // equation turns into an empty default block holding the caret instead.
      editor.update((tx) => {
        const path = nodesGet(tx, key)?.[1];

        if (!path) return;
        if (!isInline) {
          const block = tx.schema.createDefaultChild({
            at: pathNext(path),
          });

          if (isElementNode(block)) {
            blocksInsert(tx, block, { after: key, select: true });
          }
        }
        nodesRemove(tx, { at: key });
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
  props: EditorElementProps<typeof EquationPlugin> & {
    lineBreakBadge?: React.ReactNode;
  }
) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const { element, lineBreakBadge } = props;
  const [open, setOpen] = React.useState(
    () => !readOnly && isTextSelectedOnMount(editor, element)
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
  } = useEquationPopover({ isInline: false, open: isOpen, setOpen });
  const [katexElement, setKatexElement] =
    React.useState<HTMLSpanElement | null>(null);
  const latex = isOpen ? draft : element.latex;
  const openRef = React.useRef(isOpen);
  const readOnlyRef = React.useRef(readOnly);

  React.useLayoutEffect(() => {
    openRef.current = isOpen;
    readOnlyRef.current = readOnly;
  });

  useEquation({ katexElement, latex, options: BLOCK_KATEX_OPTIONS });

  React.useEffect(() => {
    const entry = nodesGet(editor, element);

    if (!entry) return undefined;

    return registerEquationEnter(editor, editor.key(entry[0]), {
      isOpen: () => openRef.current,
      isReadOnly: () => readOnlyRef.current,
      open: () => setOpen(true),
    });
  }, [editor, element]);

  const content = (
    <>
      {latex.length > 0 ? (
        <span
          ref={setKatexElement}
          className="max-w-full min-w-0 overflow-x-auto overflow-y-hidden max-sm:[&_.katex]:text-[0.88em]!"
          dir="ltr"
        />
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
  props: EditorElementProps<typeof InlineEquationPlugin>
) {
  const { element } = props;
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const [katexElement, setKatexElement] =
    React.useState<HTMLSpanElement | null>(null);
  const [open, setOpen] = React.useState(
    () => !readOnly && isTextSelectedOnMount(editor, element, true)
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
  } = useEquationPopover({ isInline: true, open: isOpen, setOpen });
  const latex = isOpen ? draft : element.latex;

  useEquation({ katexElement, latex, options: INLINE_KATEX_OPTIONS });

  React.useEffect(() => {
    const entry = nodesGet(editor, element);

    if (!entry) return undefined;

    return registerInlineEquationSelection(editor, editor.key(entry[0]), {
      element,
      onCollapsedSelect: (byUser) => {
        if (byUser && !readOnlyRef.current) setOpen(true);
      },
      onDeselect: () => setOpen(false),
    });
  }, [editor, element]);

  const content = (
    <>
      <span
        ref={setKatexElement}
        className={cn(latex.length === 0 && 'hidden', 'font-mono leading-none')}
        dir="ltr"
      />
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
      attributes={{
        ...props.attributes,
        contentEditable: false,
        draggable: !readOnly && !isOpen,
      }}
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
                  '[[data-editor-authored-kind~=delete]>&]:before:pointer-events-none [[data-editor-authored-kind~=delete]>&]:before:absolute [[data-editor-authored-kind~=delete]>&]:before:inset-x-0 [[data-editor-authored-kind~=delete]>&]:before:top-1/2 [[data-editor-authored-kind~=delete]>&]:before:z-2 [[data-editor-authored-kind~=delete]>&]:before:h-px [[data-editor-authored-kind~=delete]>&]:before:-translate-y-1/2 [[data-editor-authored-kind~=delete]>&]:before:bg-current [[data-editor-authored-kind~=delete]>&]:before:content-[""]',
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
              onDragStart={() => {
                draggedRef.current = true;
                suppressInlineEquationDragOpen(editor, element);
                setOpen(false);
              }}
              onPointerDown={() => {
                openAtPointerDownRef.current = isOpen;
                draggedRef.current = false;
                if (!isOpen) {
                  suppressInlineEquationDragOpen(editor, element);
                }
              }}
              type="button"
            >
              {content}
            </button>
          </FloatingPopoverTrigger>

          <EquationPopoverContent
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
            if (isComposingKeyEvent(event)) return;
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
    hydrate: 'eager',
    type: InlineEquationPlugin.key,
  }),
  EquationPlugin.configure({
    inputRules: [MathRules.markdown({ on: 'break', variant: '$$' })],
  }),
  nodeView({
    component: EquationElement,
    hydrate: 'eager',
    type: EquationPlugin.key,
  }),
];
