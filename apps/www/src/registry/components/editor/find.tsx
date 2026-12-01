'use client';

import { ChevronDown, ChevronRight, ChevronUp, Search, X } from 'lucide-react';
import {
  createEditorView,
  NodeApi,
  type Point,
  type Range,
  RangeApi,
  SelectionApi,
} from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import { BaseDetailsPlugin } from 'platejs/details';
import { isHotkey, usesAppleDOMHotkeys } from 'platejs/dom';
import { BaseFindPlugin, type FindOptions } from 'platejs/find';
import {
  type Editor,
  type EditorRootAreas,
  type WrapRootProps,
  definePlugin,
  toReactPlugin,
  useEditor,
  useEditorReadOnly,
  useEditorRootAreas,
  useEditorSelector,
  usePluginStore,
  useViewStore,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '@/components/ui/input-group';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { ToolbarButton } from '@/registry/components/editor/toolbar';
import { useShortcutProps } from '@/registry/hooks/use-shortcut-props';

type FindOpenOptions = { query?: string; replace?: boolean };

const FindContext = React.createContext<{
  close: () => void;
  open: (options?: string | FindOpenOptions) => void;
} | null>(null);

/** Commands for the Find UI in the current Editable's slots. */
export function useFind() {
  const find = React.useContext(FindContext);

  if (!find) throw new Error('useFind requires an Editable with FindKit');

  return find;
}

/**
 * Links the toolbar opener with the Find bars of one presentation. Each
 * `EditorContent` mounts its own `FindRoot`, so the toolbar targets one of them
 * by id.
 */
let nextPresentationId = 0;

const FindBarPlugin = definePlugin('findBar', {
  initialViewState: () => {
    nextPresentationId += 1;

    return {
      focused: null as string | null,
      open: null as string | null,
      presentationId: nextPresentationId,
      request: null as {
        root: string;
        type: 'close' | 'open';
      } | null,
      roots: [] as string[],
      scrollToken: 0,
      toolbarOpeners: 0,
    };
  },
});

const PRESENTATION_VIEWS = new Map<number, Map<Editor, number>>();

const isViewNonWritable = (view: Editor): boolean => {
  if (view.read.view.isReadOnly()) return true;
  const authored = view.plugin(AuthoredPlugin);

  return authored.installed && 'preview' in authored.read.view();
};

type FindBarState = {
  draft: { query: string } | null;
  focus: { field: 'find' | 'replace' };
  replace: boolean;
};

const revealMatchInDetails = (
  view: Editor | null | undefined,
  range: Range
) => {
  if (!view) return false;

  const details = view.plugin(BaseDetailsPlugin);

  return details.installed && details.api.reveal(range);
};

const scrollMatchIntoView = ({
  areas,
  editor,
  range,
  scrollMarginTop,
  viewRoot,
}: {
  areas: EditorRootAreas<Editor>;
  editor: Editor;
  range: Range;
  scrollMarginTop?: number;
  viewRoot: ReturnType<Editor['read']['view']['root']>;
}) => {
  const matchRoot = SelectionApi.root(range);
  const mountedNested =
    matchRoot && matchRoot !== viewRoot ? areas.nestedView(matchRoot) : null;
  const revealedInEditor = revealMatchInDetails(editor, range);
  const revealedInNested = revealMatchInDetails(mountedNested, range);
  const target =
    matchRoot === viewRoot
      ? editor
      : (mountedNested ??
        createEditorView(editor, { readOnly: true, root: matchRoot }));
  const scrollToMatch = () =>
    target.api.dom.scrollIntoView(range, {
      block: 'nearest',
      inline: 'nearest',
      ...(scrollMarginTop !== undefined
        ? { scrollMargin: { top: scrollMarginTop } }
        : {}),
      scrollMode: 'if-needed',
    });

  if (!revealedInEditor && !revealedInNested) {
    return scrollToMatch();
  }

  let cancelled = false;
  let scrollCleanup: (() => void) | undefined;
  const frame = requestAnimationFrame(() => {
    if (cancelled) return;

    scrollCleanup = scrollToMatch();
  });

  return () => {
    cancelled = true;
    cancelAnimationFrame(frame);
    scrollCleanup?.();
  };
};

const getSelectedText = (editor: Editor) => {
  const selection = editor.read.selection();

  if (!selection || editor.read.selection.isCollapsed()) return undefined;

  return editor.read
    .fragment({ at: selection })
    .map((node) => NodeApi.string(node))
    .join('\n');
};

const FIND_HOTKEY = 'mod+f';

const getFindShortcut = (event: KeyboardEvent) => {
  if (isHotkey(FIND_HOTKEY, event)) return 'find';
  if (isHotkey(usesAppleDOMHotkeys(event) ? 'mod+shift+h' : 'ctrl+h', event)) {
    return 'replace';
  }
  if (isHotkey('mod+g', event) || isHotkey('f3', event)) return 'next';
  if (isHotkey('mod+shift+g', event) || isHotkey('shift+f3', event)) {
    return 'previous';
  }

  return null;
};

const isComposingKey = (event: React.KeyboardEvent) =>
  event.nativeEvent.isComposing ||
  // oxlint-disable-next-line typescript/no-deprecated -- Safari can clear isComposing before the final IME key event.
  event.keyCode === 229;

const FORM_CONTROL_TAGS = new Set(['INPUT', 'OPTION', 'SELECT', 'TEXTAREA']);

const getParentShadowAware = (node: Node): Node | null =>
  node.parentNode ?? (node instanceof ShadowRoot ? node.host : null);

const containsShadowAware = (container: Node, target: Node): boolean => {
  let current: Node | null = target;

  while (current) {
    if (current === container) return true;
    current = getParentShadowAware(current);
  }

  return false;
};

const isIgnoredKeyTarget = (target: Node, rootElement: Element): boolean => {
  let current: Node | null = target;

  while (current && current !== rootElement) {
    if (current instanceof Element) {
      if (FORM_CONTROL_TAGS.has(current.tagName)) return true;
      if (current.hasAttribute('data-editor-root')) return false;
      const contentEditable = current
        .getAttribute('contenteditable')
        ?.toLowerCase();
      if (
        contentEditable === '' ||
        contentEditable === 'true' ||
        contentEditable === 'plaintext-only'
      ) {
        return true;
      }
    }
    current = getParentShadowAware(current);
  }

  return false;
};

const closestEditorRoot = (target: Node): Element | null => {
  let current: Node | null = target;

  while (current) {
    if (
      current instanceof Element &&
      current.hasAttribute('data-editor-root')
    ) {
      return current;
    }
    current = getParentShadowAware(current);
  }

  return null;
};

const getDeepActiveElement = (
  doc: Document | null | undefined
): Element | null => {
  let active = doc?.activeElement ?? null;

  while (active?.shadowRoot?.activeElement) {
    active = active.shadowRoot.activeElement;
  }

  return active;
};

const getEventTarget = (event: React.SyntheticEvent) => {
  const target = event.nativeEvent.composedPath?.()[0] ?? event.target;

  return target instanceof Node ? target : null;
};

function FindRoot({ children, editableRef }: WrapRootProps) {
  const editor = useEditor();
  const areas = useEditorRootAreas(editor);
  const id = React.useId();
  const [state, setState] = React.useState<FindBarState | null>(null);
  const originRef = React.useRef<{ element: Element; view: Editor } | null>(
    null
  );
  const closedScrollCleanupRef = React.useRef<(() => void) | undefined>(
    undefined
  );
  const request = useViewStore(FindBarPlugin, (current) =>
    current.request?.root === id ? current.request : null
  );
  const activeOpenRoot = useViewStore(FindBarPlugin, (current) => current.open);
  const hasToolbarOpener = useViewStore(
    FindBarPlugin,
    (current) => current.toolbarOpeners > 0
  );
  const openState = activeOpenRoot === id ? state : null;
  const isOpen = openState !== null;

  const resolveOrigin = React.useCallback(
    (target: Node | null): { element: Element; view: Editor } | null => {
      const element = editableRef.current;

      if (
        !element ||
        !target ||
        !containsShadowAware(element, target) ||
        isIgnoredKeyTarget(target, element)
      ) {
        return null;
      }

      const rootElement = closestEditorRoot(target);

      if (!rootElement) return null;
      if (rootElement === element) return { element, view: editor };

      const rootName = rootElement.getAttribute('data-editor-root');
      const nested =
        rootName && rootName !== 'main' ? areas.nestedView(rootName) : null;

      return nested && nested.api.dom.editable() === rootElement
        ? { element: rootElement, view: nested }
        : null;
    },
    [areas, editableRef, editor]
  );

  const openFromOrigin = React.useCallback(
    (
      origin: { element: Element; view: Editor } | null,
      { query, replace = false }: FindOpenOptions
    ) => {
      originRef.current = origin;
      const bar = editor.plugin(FindBarPlugin);
      const wasOpenHere = bar.viewStore.get('open') === id;
      if (!wasOpenHere) {
        bar.viewStore.set({ open: id });
      }
      const findQuery = editor.plugin(BaseFindPlugin).store.get('query');

      setState((current) => {
        const activeCurrent = wasOpenHere ? current : null;
        const draft =
          query === undefined ? (activeCurrent?.draft ?? null) : { query };
        const inputQuery = draft?.query ?? findQuery;

        return {
          draft,
          focus: { field: replace && inputQuery !== '' ? 'replace' : 'find' },
          replace: replace || (activeCurrent?.replace ?? false),
        };
      });
    },
    [editor, id]
  );

  const openFromActive = React.useCallback(
    (replace?: boolean) => {
      const origin = resolveOrigin(
        getDeepActiveElement(editableRef.current?.ownerDocument)
      );

      openFromOrigin(origin, {
        query: getSelectedText(origin?.view ?? editor),
        replace,
      });
    },
    [editableRef, editor, openFromOrigin, resolveOrigin]
  );

  const commands = React.useMemo(
    () => ({
      close: () => {
        const bar = editor.plugin(FindBarPlugin);
        if (bar.viewStore.get('open') !== id) {
          setState(null);

          return;
        }

        const find = editor.plugin(BaseFindPlugin);
        const activeMatch = find.store.get('activeMatch');
        const { caseSensitive, regexp, wholeWord } = find.store.get();
        const origin = originRef.current;
        originRef.current = null;
        bar.viewStore.set({ open: null });
        setState(null);

        let focusTarget =
          origin &&
          origin.element.isConnected &&
          origin.view.api.dom.editable() === origin.element
            ? origin.view
            : editor;

        if (activeMatch) {
          const matchRoot = SelectionApi.root(activeMatch.range);
          let matchView: Editor | null = null;
          if (matchRoot === editor.read.view.root()) {
            matchView = editor.api.dom.editable() ? editor : null;
          } else {
            const nested = matchRoot ? areas.nestedView(matchRoot) : null;
            if (nested?.api.dom.editable()) {
              matchView = nested;
            } else {
              const views = PRESENTATION_VIEWS.get(
                bar.viewStore.get('presentationId')
              );
              for (const view of views?.keys() ?? []) {
                if (
                  view.read.view.root() === matchRoot &&
                  view.api.dom.editable()
                ) {
                  matchView = view;
                  break;
                }
              }
            }
          }

          if (matchView) {
            focusTarget = matchView;
            revealMatchInDetails(editor, activeMatch.range);
            if (matchView !== editor) {
              revealMatchInDetails(matchView, activeMatch.range);
            }

            // Leaves the caret on the match, like closing find in a native app.
            if (!isViewNonWritable(matchView)) {
              matchView.plugin(BaseFindPlugin).update.select();
            }
          }
        }

        find.api.search('', { caseSensitive, regexp, wholeWord });
        if (focusTarget.api.dom.editable()) {
          focusTarget.api.dom.focus();
        }
      },
      open: (options?: string | FindOpenOptions) => {
        const active = getDeepActiveElement(editableRef.current?.ownerDocument);

        openFromOrigin(
          resolveOrigin(active),
          typeof options === 'string' ? { query: options } : (options ?? {})
        );
      },
    }),
    [areas, editableRef, editor, id, openFromOrigin, resolveOrigin]
  );

  React.useEffect(() => {
    const bar = editor.plugin(FindBarPlugin);
    const presentationId = bar.viewStore.get('presentationId');
    let views = PRESENTATION_VIEWS.get(presentationId);
    if (!views) {
      views = new Map();
      PRESENTATION_VIEWS.set(presentationId, views);
    }
    views.set(editor, (views.get(editor) ?? 0) + 1);

    bar.viewStore.set((current) => {
      current.roots.push(id);
    });

    return () => {
      closedScrollCleanupRef.current?.();
      closedScrollCleanupRef.current = undefined;
      const nextCount = (views.get(editor) ?? 1) - 1;
      if (nextCount <= 0) views.delete(editor);
      else views.set(editor, nextCount);
      if (views.size === 0) PRESENTATION_VIEWS.delete(presentationId);
      bar.viewStore.set((current) => {
        current.roots = current.roots.filter((root) => root !== id);
        if (current.focused === id) current.focused = null;
        if (current.open === id) current.open = null;
      });
    };
  }, [editor, id]);

  React.useEffect(() => {
    if (!request) return;

    editor.plugin(FindBarPlugin).viewStore.set({ request: null });
    if (request.type === 'close') {
      commands.close();
    } else {
      openFromActive();
    }
  }, [commands, editor, openFromActive, request]);

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (
      event.isDefaultPrevented() ||
      event.nativeEvent.defaultPrevented ||
      isComposingKey(event)
    ) {
      return;
    }

    if (isOpen && event.key === 'Escape') {
      const origin = resolveOrigin(getEventTarget(event));

      if (origin) {
        event.preventDefault();
        commands.close();
      }

      return;
    }

    const shortcut = getFindShortcut(event.nativeEvent);

    if (!shortcut) return;

    const origin = resolveOrigin(getEventTarget(event));

    if (!origin) return;
    if (shortcut === 'next' || shortcut === 'previous') {
      const find = editor.plugin(BaseFindPlugin);

      if (find.store.get('query') === '') return;

      event.preventDefault();
      find.api.move(shortcut === 'next' ? 1 : -1);
      if (isOpen) {
        editor.plugin(FindBarPlugin).viewStore.set((current) => {
          current.scrollToken += 1;
        });
      } else {
        closedScrollCleanupRef.current?.();
        const activeMatch = find.store.get('activeMatch');
        closedScrollCleanupRef.current = activeMatch
          ? scrollMatchIntoView({
              areas,
              editor,
              range: activeMatch.range,
              viewRoot: editor.read.view.root(),
            })
          : undefined;
      }

      return;
    }
    if (shortcut === 'replace' && isViewNonWritable(origin.view)) return;

    event.preventDefault();
    openFromOrigin(origin, {
      query: getSelectedText(origin.view),
      replace: shortcut === 'replace',
    });
  };

  const onClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!isOpen || event.button !== 0 || event.detail > 1) return;

    const find = editor.plugin(BaseFindPlugin);

    if (find.store.get('count') === 0) return;

    const target = getEventTarget(event);
    const origin = resolveOrigin(target);

    if (
      !origin ||
      target?.ownerDocument?.getSelection()?.isCollapsed === false
    ) {
      return;
    }

    const range = origin.view.api.dom.resolveEventRange(event.nativeEvent);
    const selection = origin.view.read.selection();
    let point: Point | null = null;

    if (range) {
      point = RangeApi.start(range);
    } else if (selection && RangeApi.isCollapsed(selection)) {
      point = selection.anchor;
    }
    if (!point) return;

    const root = origin.view.read.view.root();
    const hit = find.api.matchAt(
      point.root === undefined && root ? { ...point, root } : point
    );

    if (hit) find.api.setActiveIndex(hit.index);
  };

  return (
    <FindContext.Provider value={commands}>
      {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- Catches find shortcuts and match clicks bubbling from the mounted Editable and its nested content roots, which own the textbox role. */}
      <div
        className="contents"
        onClick={onClick}
        onFocus={() => {
          const bar = editor.plugin(FindBarPlugin);

          if (bar.viewStore.get('focused') !== id) {
            bar.viewStore.set({ focused: id });
          }
        }}
        onKeyDown={onKeyDown}
      >
        {openState && <FindBar setState={setState} state={openState} />}
        {children}
        {!openState && !hasToolbarOpener && (
          <FindButton onOpen={() => openFromActive()} />
        )}
      </div>
    </FindContext.Provider>
  );
}

function FindButton({ onOpen }: { onOpen: () => void }) {
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            aria-label="Find"
            className="absolute end-2 top-2 z-[60] print:hidden"
            data-slot="find-button"
            onClick={onOpen}
            onMouseDown={(event) => event.preventDefault()}
            size="icon-sm"
            variant="outline"
          >
            <Search aria-hidden />
          </Button>
        </TooltipTrigger>
        <TooltipContent>Find</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

/** Opens or closes Find for the presentation's last-focused Editable. */
export function FindToolbarButton(
  props: React.ComponentProps<typeof ToolbarButton>
) {
  const editor = useEditor();

  if (!editor.plugin(FindBarPlugin).installed) return null;

  return <MountedFindToolbarButton {...props} />;
}

function MountedFindToolbarButton(
  props: React.ComponentProps<typeof ToolbarButton>
) {
  const editor = useEditor();
  const open = useViewStore(FindBarPlugin, (state) => state.open !== null);

  React.useEffect(() => {
    const bar = editor.plugin(FindBarPlugin);

    bar.viewStore.set((state) => {
      state.toolbarOpeners += 1;
    });

    return () => {
      bar.viewStore.set((state) => {
        state.toolbarOpeners -= 1;
      });
    };
  }, [editor]);

  const buttonProps = { 'aria-label': 'Find', tooltip: 'Find', ...props };
  const shortcutProps = useShortcutProps(buttonProps, FIND_HOTKEY);

  return (
    <ToolbarButton
      {...buttonProps}
      {...shortcutProps}
      pressed={open}
      onClick={(event) => {
        props.onClick?.(event);
        if (event.defaultPrevented) return;

        const bar = editor.plugin(FindBarPlugin);
        const { focused, open: openRoot, roots } = bar.viewStore.get();
        const root =
          openRoot ??
          (focused !== null && roots.includes(focused) ? focused : roots[0]);

        if (root === undefined) return;

        bar.viewStore.set({
          request: { root, type: openRoot ? 'close' : 'open' },
        });
      }}
    >
      <Search />
    </ToolbarButton>
  );
}

const OPTION_TOGGLES = [
  { glyph: 'Aa', key: 'caseSensitive', label: 'Match case' },
  { glyph: 'Ab', key: 'wholeWord', label: 'Match whole word' },
  { glyph: '.*', key: 'regexp', label: 'Use regular expression' },
] as const;

function FindBar({
  setState,
  state,
}: {
  setState: React.Dispatch<React.SetStateAction<FindBarState | null>>;
  state: FindBarState;
}) {
  const editor = useEditor();
  const viewRoot = useEditorSelector((current) => current.read.view.root());
  const areas = useEditorRootAreas(editor);
  const isPreview = useEditorSelector(
    (current) => {
      const authored = current.plugin(AuthoredPlugin);

      return authored.installed && 'preview' in authored.read.view();
    },
    { dependsOn: 'authored' }
  );
  const readOnly = useEditorReadOnly() || isPreview;
  const find = editor.plugin(BaseFindPlugin);
  const { api } = find;
  const { close } = useFind();
  const query = usePluginStore(BaseFindPlugin, 'query');
  const count = usePluginStore(BaseFindPlugin, 'count');
  const activeIndex = usePluginStore(BaseFindPlugin, 'activeIndex');
  const error = usePluginStore(BaseFindPlugin, 'error');
  const activeMatch = usePluginStore(BaseFindPlugin, 'activeMatch');
  const caseSensitive = usePluginStore(BaseFindPlugin, 'caseSensitive');
  const wholeWord = usePluginStore(BaseFindPlugin, 'wholeWord');
  const regexp = usePluginStore(BaseFindPlugin, 'regexp');
  const options = React.useMemo<FindOptions>(
    () => ({ caseSensitive, regexp, wholeWord }),
    [caseSensitive, regexp, wholeWord]
  );
  const scrollToken = useViewStore(
    FindBarPlugin,
    (current) => current.scrollToken
  );
  const { draft, focus } = state;
  const deferredDraft = React.useDeferredValue(draft);
  const [focused, setFocused] = React.useState(false);
  const [replacement, setReplacement] = React.useState('');
  const barRef = React.useRef<HTMLDivElement>(null);
  const findInputRef = React.useRef<HTMLInputElement>(null);
  const replaceInputRef = React.useRef<HTMLInputElement>(null);
  const lastScrollTokenRef = React.useRef(scrollToken);
  const inputQuery = draft?.query ?? query;
  const showReplace = state.replace && !readOnly;
  const canNavigate =
    !error && inputQuery !== '' && (inputQuery !== query || count > 0);
  const canReplace = canNavigate;

  const requestScroll = () => {
    editor.plugin(FindBarPlugin).viewStore.set((current) => {
      current.scrollToken += 1;
    });
  };

  React.useEffect(() => {
    const input =
      focus.field === 'replace' && replaceInputRef.current
        ? replaceInputRef.current
        : findInputRef.current;

    input?.focus();
    input?.select();
  }, [focus]);

  React.useEffect(() => {
    if (!deferredDraft || deferredDraft !== draft) return;

    const findState = find.store.get();
    api.search(deferredDraft.query, {
      caseSensitive: findState.caseSensitive,
      regexp: findState.regexp,
      wholeWord: findState.wholeWord,
    });
    setState((current) =>
      current?.draft === deferredDraft ? { ...current, draft: null } : current
    );
  }, [api, deferredDraft, draft, find, setState]);

  React.useEffect(() => {
    const requestedScroll = scrollToken !== lastScrollTokenRef.current;
    lastScrollTokenRef.current = scrollToken;

    if (!activeMatch || (!focused && !requestedScroll)) return undefined;

    return scrollMatchIntoView({
      areas,
      editor,
      range: activeMatch.range,
      scrollMarginTop: (barRef.current?.offsetHeight || 56) + 12,
      viewRoot,
    });
  }, [activeMatch, areas, editor, focused, scrollToken, showReplace, viewRoot]);

  // Applies a typed query that the deferred search has not run yet.
  const flush = (nextOptions?: FindOptions) => {
    if (!draft && !nextOptions) return;

    const resolvedOptions = nextOptions ?? options;
    api.search(inputQuery, resolvedOptions);
    setState((current) => current && { ...current, draft: null });
    if (nextOptions) requestScroll();
  };

  const move = (delta: -1 | 1) => {
    flush();
    api.move(delta);
    requestScroll();
  };

  const replaceCurrent = () => {
    flush();
    const beforeIndex = find.store.get('activeIndex');
    const replaced = find.update.replace(replacement);
    if (replaced || find.store.get('activeIndex') !== beforeIndex) {
      requestScroll();
    }
    if (find.store.get('count') === 0) replaceInputRef.current?.focus();
  };

  const replaceAll = () => {
    flush();
    find.update.replaceAll(replacement);
    if (find.store.get('count') === 0) replaceInputRef.current?.focus();
  };

  const countLabel = error
    ? error.message
    : count > 0
      ? `${activeIndex + 1} of ${count}`
      : inputQuery !== '' && query === inputQuery
        ? 'No results'
        : '';

  return (
    <div
      className="sticky top-0 z-[60] sm:top-2 sm:h-0 sm:overflow-visible print:hidden"
      data-slot="find-bar-anchor"
    >
      {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Find shortcuts work from every control inside the bar. */}
      <div
        ref={barRef}
        aria-busy={inputQuery !== query}
        aria-label="Find in document"
        className="ms-auto me-2 mt-2 flex w-[min(30rem,calc(100%-1rem))] flex-col gap-1 rounded-lg border bg-popover p-1 text-popover-foreground shadow-lg sm:mt-0"
        data-editor-keep-selection-visible=""
        data-slot="find-bar"
        data-state={showReplace ? 'replace' : 'find'}
        onBlurCapture={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) {
            setFocused(false);
          }
        }}
        onFocusCapture={() => setFocused(true)}
        onKeyDown={(event) => {
          if (isComposingKey(event)) return;
          if (event.key === 'Escape') {
            event.preventDefault();
            close();

            return;
          }

          const shortcut = getFindShortcut(event.nativeEvent);

          if (!shortcut || (shortcut === 'replace' && readOnly)) return;

          event.preventDefault();
          if (shortcut === 'next') move(1);
          else if (shortcut === 'previous') move(-1);
          else {
            setState(
              (current) =>
                current && {
                  ...current,
                  focus: {
                    field:
                      shortcut === 'replace' && inputQuery !== ''
                        ? 'replace'
                        : 'find',
                  },
                  replace: current.replace || shortcut === 'replace',
                }
            );
          }
        }}
        role="search"
      >
        <TooltipProvider>
          <div
            className="flex flex-wrap items-center gap-1 sm:flex-nowrap"
            data-slot="find-bar-row"
          >
            {!readOnly && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    aria-expanded={showReplace}
                    aria-label="Toggle replace"
                    className="text-muted-foreground"
                    onClick={() =>
                      setState(
                        (current) =>
                          current && {
                            ...current,
                            focus: {
                              field: current.replace ? 'find' : 'replace',
                            },
                            replace: !current.replace,
                          }
                      )
                    }
                    size="icon-sm"
                    variant="ghost"
                  >
                    <ChevronRight
                      aria-hidden
                      className="transition-transform data-[state=open]:rotate-90 rtl:rotate-180"
                      data-state={showReplace ? 'open' : 'closed'}
                    />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Toggle replace</TooltipContent>
              </Tooltip>
            )}
            <InputGroup className="h-8 min-w-44 flex-1 sm:min-w-0">
              <InputGroupAddon>
                <Search aria-hidden data-icon="inline-start" />
              </InputGroupAddon>
              <InputGroupInput
                ref={findInputRef}
                aria-invalid={Boolean(error)}
                aria-label="Find text"
                className="[&::-webkit-search-cancel-button]:hidden [&::-webkit-search-decoration]:hidden"
                onChange={(event) => {
                  const { value } = event.target;

                  setState(
                    (current) =>
                      current && { ...current, draft: { query: value } }
                  );
                }}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter' || isComposingKey(event)) return;

                  event.preventDefault();
                  move(event.shiftKey ? -1 : 1);
                }}
                placeholder="Find"
                type="search"
                value={inputQuery}
              />
              <InputGroupAddon align="inline-end" className="gap-0.5">
                {OPTION_TOGGLES.map(({ glyph, key, label }) => (
                  <Tooltip key={key}>
                    <TooltipTrigger asChild>
                      <InputGroupButton
                        aria-label={label}
                        aria-pressed={Boolean(options[key])}
                        className="text-muted-foreground aria-pressed:bg-primary/10 aria-pressed:text-primary dark:aria-pressed:bg-primary/20"
                        onClick={() =>
                          flush({ ...options, [key]: !options[key] })
                        }
                        onMouseDown={(event) => event.preventDefault()}
                        size="icon-xs"
                      >
                        <span
                          aria-hidden
                          className="font-mono text-[11px] leading-none font-medium"
                        >
                          {glyph}
                        </span>
                      </InputGroupButton>
                    </TooltipTrigger>
                    <TooltipContent>{label}</TooltipContent>
                  </Tooltip>
                ))}
              </InputGroupAddon>
            </InputGroup>
            <div className="ms-auto flex shrink-0 items-center gap-1 sm:ms-0">
              <span
                aria-live="polite"
                className="min-w-14 shrink-0 text-center text-xs whitespace-nowrap text-muted-foreground tabular-nums data-[error=true]:max-w-28 data-[error=true]:truncate data-[error=true]:text-destructive"
                data-error={Boolean(error)}
                data-slot="find-count"
              >
                {countLabel}
              </span>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    aria-label="Previous match"
                    disabled={!canNavigate}
                    onClick={() => move(-1)}
                    onMouseDown={(event) => event.preventDefault()}
                    size="icon-sm"
                    variant="ghost"
                  >
                    <ChevronUp aria-hidden />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Previous match</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    aria-label="Next match"
                    disabled={!canNavigate}
                    onClick={() => move(1)}
                    onMouseDown={(event) => event.preventDefault()}
                    size="icon-sm"
                    variant="ghost"
                  >
                    <ChevronDown aria-hidden />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Next match</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    aria-label="Close find"
                    onClick={close}
                    size="icon-sm"
                    variant="ghost"
                  >
                    <X aria-hidden />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Close find</TooltipContent>
              </Tooltip>
            </div>
          </div>
          {showReplace && (
            <div
              className="flex flex-wrap items-center gap-1 sm:flex-nowrap sm:ps-9"
              data-slot="find-replace-row"
            >
              <InputGroup className="h-8 min-w-0 flex-1">
                <InputGroupInput
                  ref={replaceInputRef}
                  aria-label="Replace text"
                  onChange={(event) => setReplacement(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key !== 'Enter' || isComposingKey(event)) return;

                    event.preventDefault();
                    if (canReplace) replaceCurrent();
                  }}
                  placeholder="Replace"
                  value={replacement}
                />
              </InputGroup>
              <Button
                disabled={!canReplace}
                onClick={replaceCurrent}
                onMouseDown={(event) => event.preventDefault()}
                size="sm"
                variant="outline"
              >
                Replace
              </Button>
              <Button
                disabled={!canReplace}
                onClick={replaceAll}
                onMouseDown={(event) => event.preventDefault()}
                size="sm"
                variant="outline"
              >
                Replace all
              </Button>
            </div>
          )}
        </TooltipProvider>
      </div>
    </div>
  );
}

export const FindKit = [
  toReactPlugin(BaseFindPlugin).configure({
    editOnly: false,
    decorate: {
      attributes: {
        className:
          'rounded-[2px] bg-yellow-200 text-inherit dark:bg-yellow-500/35 data-find-active:bg-orange-400! dark:data-find-active:bg-orange-500/50! data-find-active:ring-1 data-find-active:ring-orange-600 dark:data-find-active:ring-orange-400',
      },
    },
    slots: {
      wrapRoot: FindRoot,
    },
  }),
  FindBarPlugin,
] as const;
