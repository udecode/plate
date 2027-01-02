'use client';

import { cn } from 'cn';
import { ChevronDown, ChevronRight, ChevronUp, Search, X } from 'lucide-react';
import {
  findMatchAt,
  findMove,
  type FindOptions,
  FindPlugin,
  findReplace,
  findReplaceAll,
  findSetActiveIndex,
  hasPlugin,
  type ViewScope,
} from 'platejs';
import {
  isComposingKeyEvent,
  isHotkey,
  usesAppleDOMHotkeys,
} from 'platejs/dom';
import {
  type SlotProps,
  slotView,
  useEditor,
  useEditorReadOnly,
  usePluginStore,
  useScope,
} from 'platejs/react';
import * as React from 'react';
import { createPortal } from 'react-dom';

import { Button } from '@/components/ui/button';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '@/components/ui/input-group';
import {
  attach,
  type BarState,
  barOf,
  caretIn,
  closeBar,
  closeFind,
  FindBarPlugin,
  findOf,
  type FindOpenOptions,
  isLocked,
  openBar,
  openFind,
  search,
  showMatch,
  touch,
  TypedFindPlugin,
  viewAt,
} from '@/registry/components/editor/find-commands';
import { useUnscaledPlace } from '@/registry/components/editor/overlay-host';
import { ToolbarButton } from '@/registry/components/editor/toolbar';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/registry/components/editor/tooltip';
import { useShortcutProps } from '@/registry/hooks/use-shortcut-props';
import { useIsEditorPreviewMode } from '@/registry/lib/editor-facets';
import { observeResize } from '@/registry/lib/resize-observer';

export { closeFind, type FindOpenOptions, openFind };

function useBar<T>(scope: ViewScope, read: (state: Readonly<BarState>) => T) {
  const bar = barOf(scope);
  const getSnapshot = () => read(bar.get());

  return React.useSyncExternalStore(bar.subscribe, getSnapshot, getSnapshot);
}

const FindContext = React.createContext<{
  close: () => void;
  open: (options?: string | FindOpenOptions) => void;
  scope: ViewScope;
} | null>(null);

/** Commands for the Find UI in the current Editable's slots. */
export function useFind() {
  const find = React.useContext(FindContext);

  if (!find) throw new Error('useFind requires an Editable with FindKit');

  return find;
}

const FIND_HOTKEY = 'mod+f';
const shortcutOf = (event: KeyboardEvent) => {
  const isApple = usesAppleDOMHotkeys(event.view ?? undefined);
  if (isHotkey(FIND_HOTKEY, event)) return 'find';
  if (isHotkey(isApple ? 'mod+shift+h' : 'ctrl+h', event)) return 'replace';
  if (isHotkey(['mod+g', 'f3'], event)) return 'next';
  if (isHotkey(['mod+shift+g', 'shift+f3'], event)) return 'previous';
  return null;
};

/** The bar and the button of one view. The views inside of its blocks share them. */
function FindRoot({ children, editor, mounted }: SlotProps) {
  const isNested = React.useContext(FindContext)?.scope.editor === editor;

  if (isNested) return children;

  return <FindView host={mounted?.host ?? null}>{children}</FindView>;
}

function FindView({
  children,
  host,
}: React.PropsWithChildren<{ host: HTMLElement | null }>) {
  const editor = useEditor();
  const scope = useScope();
  const isOpen = useBar(scope, ({ open }) => !!host && open === host);
  const hasOpener = useBar(scope, ({ openers }) => openers > 0);
  const hasButton = !!host && !isOpen && !hasOpener;
  const place = useUnscaledPlace(host, isOpen || hasButton);
  const barHeight = useBar(scope, ({ height }) => height);

  React.useEffect(() => attach(scope, host), [host, scope]);

  const commands = React.useMemo(
    () => ({
      close: () => {
        if (barOf(scope).get('open') === host) closeBar(scope);
      },
      open: (options?: string | FindOpenOptions) => {
        const given =
          typeof options === 'string' ? { query: options } : options;
        openBar(scope, host, given);
      },
      scope,
    }),
    [host, scope]
  );

  // These come after the handlers of what is in a block, which can keep an event for itself.
  const onKeyDown = (event: React.KeyboardEvent) => {
    const { nativeEvent } = event;
    if (event.defaultPrevented || isComposingKeyEvent(nativeEvent)) return;
    const shortcut = shortcutOf(nativeEvent);
    const isEscape = isOpen && event.key === 'Escape';
    if (!shortcut && !isEscape) return;
    // A field in a shadow root is only in the path of the event.
    const from = viewAt(editor, host, nativeEvent.composedPath()[0]);
    if (!host || !from) return;

    if (isEscape) closeBar(scope);
    else if (shortcut === 'next' || shortcut === 'previous') {
      if (findOf(editor).get('query') === '') return;
      findMove(editor, shortcut === 'next' ? 1 : -1);
      showMatch(scope, host);
    } else {
      const replace = shortcut === 'replace';
      if (replace && isLocked(editor)) return;
      openBar(scope, host, { replace, seedSelection: true }, from);
    }
    event.preventDefault();
  };
  /** A click on a match in any view of the open bar makes it the active one, so Replace edits that one. */
  const onClick = ({ button, detail, nativeEvent }: React.MouseEvent) => {
    if (button !== 0 || detail > 1 || !barOf(scope).get('open')) return;
    const view = viewAt(editor, host, nativeEvent.composedPath()[0]);
    if (!view || findOf(editor).get('count') === 0) return;
    if (view.host.ownerDocument.getSelection()?.isCollapsed === false) return;
    const { clientX, clientY } = nativeEvent;
    const at = view.view.hit(clientX, clientY) ?? caretIn(view);
    const hit = at && findMatchAt(editor, at);
    if (hit) findSetActiveIndex(editor, hit.index);
  };

  const chrome = (
    <>
      {isOpen && host && (
        <FindBar host={host} isPortaled={!!place} scope={scope} />
      )}
      {hasButton && (
        <FindButton
          isPortaled={!!place}
          onOpen={() => openBar(scope, host, { seedSelection: true })}
        />
      )}
    </>
  );

  return (
    <FindContext value={commands}>
      {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- Catches find shortcuts and match clicks bubbling from the mounted Editable and its nested content roots, which own the textbox role. */}
      <div
        className="contents"
        onClick={onClick}
        onFocus={() => {
          if (host) touch(scope, host);
        }}
        onKeyDown={onKeyDown}
      >
        {!place && chrome}
        {place?.box && isOpen && (
          <div
            aria-hidden="true"
            className="sm:hidden print:hidden"
            data-slot="find-bar-spacer"
            style={{ height: Math.ceil((barHeight + 12) / place.scale) }}
          />
        )}
        {children}
        {place?.box &&
          createPortal(
            <div
              className="pointer-events-none fixed z-30 print:hidden"
              data-slot="find-overlay"
              style={{
                height: place.box.bottom - place.box.top,
                left: place.box.left,
                top: place.box.top,
                width: place.box.right - place.box.left,
              }}
            >
              {chrome}
            </div>,
            place.container
          )}
      </div>
    </FindContext>
  );
}

const keepFocus = (event: React.MouseEvent) => event.preventDefault();

function BarButton({
  children,
  label,
  render,
  ...props
}: Omit<React.ComponentProps<typeof TooltipTrigger>, 'aria-label'> & {
  label: string;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        className="extend-touch-target h-8 w-7 sm:w-8 pointer-coarse:h-9"
        {...props}
        aria-label={label}
        onMouseDown={keepFocus}
        render={render ?? <Button size="icon-sm" variant="ghost" />}
      >
        {children}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

function FindButton({
  isPortaled,
  onOpen,
}: {
  isPortaled: boolean;
  onOpen: () => void;
}) {
  const button = (
    <div
      className={cn(
        'pointer-events-auto',
        isPortaled && 'absolute end-2 top-2 print:hidden'
      )}
      data-slot="find-button"
    >
      <TooltipProvider>
        <BarButton
          className="extend-touch-target size-10 bg-background/95 shadow-xs md:size-8 pointer-coarse:size-10"
          label="Find"
          onClick={onOpen}
          render={<Button size="icon-sm" variant="outline" />}
        >
          <Search aria-hidden />
        </BarButton>
      </TooltipProvider>
    </div>
  );
  if (isPortaled) return button;

  return (
    <div
      className="pointer-events-none sticky top-2 z-[60] flex h-0 justify-end overflow-visible pe-2 print:hidden"
      data-slot="find-button-anchor"
    >
      {button}
    </div>
  );
}

type ToolbarButtonProps = React.ComponentProps<typeof ToolbarButton>;

/** Opens or closes Find for the presentation's last-focused Editable. */
export function FindToolbarButton(props: ToolbarButtonProps) {
  return hasPlugin(useEditor(), FindBarPlugin) ? (
    <MountedFindToolbarButton {...props} />
  ) : null;
}

function MountedFindToolbarButton({ children, ...props }: ToolbarButtonProps) {
  const own = useScope();
  const scope = React.useContext(FindContext)?.scope ?? own;
  const isOpen = useBar(scope, ({ open }) => !!open);

  React.useEffect(() => {
    barOf(scope).set(({ openers }) => ({ openers: openers + 1 }));

    return () => barOf(scope).set(({ openers }) => ({ openers: openers - 1 }));
  }, [scope]);

  const buttonProps = { 'aria-label': 'Find', tooltip: 'Find', ...props };
  const shortcutProps = useShortcutProps(buttonProps, FIND_HOTKEY);

  return (
    <ToolbarButton
      {...buttonProps}
      {...shortcutProps}
      pressed={isOpen}
      onClick={(event) => {
        props.onClick?.(event);
        if (event.defaultPrevented) return;
        if (isOpen) closeFind(scope);
        else openFind(scope);
      }}
    >
      {children ?? <Search />}
    </ToolbarButton>
  );
}

const TOGGLES = [
  { glyph: 'Aa', key: 'caseSensitive', label: 'Match case' },
  { glyph: 'Ab', key: 'wholeWord', label: 'Match whole word' },
  { glyph: '.*', key: 'regexp', label: 'Use regular expression' },
] as const;
const TOGGLE_CLASS =
  'extend-touch-target text-muted-foreground aria-pressed:bg-accent aria-pressed:font-medium aria-pressed:text-accent-foreground aria-pressed:ring-1 aria-pressed:ring-border';

const Glyph = ({ children }: { children: string }) => (
  <span aria-hidden className="font-mono text-[11px] leading-none font-medium">
    {children}
  </span>
);

/** Whether a replacement puts captured text in, which keeps its own case. `$$` is a dollar sign. */
const usesCaptures = (template: string) =>
  /\$(?:&|[1-9]|0[1-9]|<[^>]*>)/.test(template.replaceAll('$$', ''));

function FindBar({
  host,
  isPortaled,
  scope,
}: {
  host: HTMLElement;
  isPortaled: boolean;
  scope: ViewScope;
}) {
  const { editor } = scope;
  const bar = barOf(scope);
  const { draft, field, preserveCase, replace, replacement } = useBar(
    scope,
    (state) => state
  );
  const { activeIndex, count, error, query, ...options } =
    usePluginStore(TypedFindPlugin);
  const isPreview = useIsEditorPreviewMode(editor);
  const readOnly = useEditorReadOnly() || isPreview;
  const settledDraft = React.useDeferredValue(draft);
  const [status, setStatus] = React.useState('');
  const barRef = React.useRef<HTMLDivElement>(null);
  const findRef = React.useRef<HTMLInputElement>(null);
  const replaceRef = React.useRef<HTMLInputElement>(null);
  const typed = draft ?? query;
  const showReplace = replace && !readOnly;
  const canMove = !error && typed !== '' && (typed !== query || count > 0);
  const keepsCaptures = options.regexp && usesCaptures(replacement);
  const total = error
    ? error.message
    : count > 0
      ? `${activeIndex + 1} of ${count}`
      : typed !== '' && query === typed
        ? 'No results'
        : '';

  const run = (next: string, changed?: FindOptions) => {
    search(editor, next, changed);
    // Another key can come before a search of the last ones.
    bar.set((now) => ({ draft: now.draft === next ? null : now.draft }));
    showMatch(scope, host);
  };
  /** Searches for what a search has not seen yet. */
  const settle = () => {
    setStatus('');
    if (bar.get('draft') !== null) run(bar.get('draft') ?? '');
    return findOf(editor).get();
  };
  const step = (delta: -1 | 1) => {
    settle();
    findMove(editor, delta);
    showMatch(scope, host);
  };
  const replaceMatches = (isAll: boolean) => {
    const { activeMatch, count: before } = settle();
    // The review can have changed since the last render.
    if (isLocked(editor)) return;
    const how = {
      expandCaptures: options.regexp,
      preserveCase: preserveCase && !keepsCaptures,
    };
    if (isAll) {
      const done = findReplaceAll(editor, replacement, how);
      const some = `Replaced ${done}, skipped ${before - done}`;
      if (done < before) setStatus(done ? some : 'No matches replaced');
    } else {
      const isDone = findReplace(editor, replacement, how);
      if (!isDone && activeMatch) setStatus('Skipped (locked or unchanged)');
      showMatch(scope, host);
    }
    if (findOf(editor).get('count') === 0) replaceRef.current?.focus();
  };

  const runDraft = React.useEffectEvent(run);
  // A search can take longer than a key, so keys that come fast share one.
  React.useEffect(() => {
    if (draft !== null && draft === settledDraft) runDraft(draft);
  }, [draft, settledDraft]);
  React.useEffect(() => {
    if (!field) return;
    const input = (field.isReplace && replaceRef.current) || findRef.current;
    input?.focus();
    input?.select();
    if (field.scrolls) showMatch(scope, host);
  }, [field, host, scope]);
  React.useLayoutEffect(() => {
    const element = barRef.current;
    if (!element) return undefined;
    const measure = () => {
      const { offsetHeight: height } = element;
      if (height) barOf(scope).set({ height });
    };
    measure();

    return observeResize(element, measure);
  }, [scope]);

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (isComposingKeyEvent(event.nativeEvent)) return;
    const shortcut = shortcutOf(event.nativeEvent);
    if (event.key === 'Escape') closeBar(scope);
    else if (shortcut === 'next') step(1);
    else if (shortcut === 'previous') step(-1);
    else if (shortcut === 'find') bar.set({ field: { isReplace: false } });
    else if (shortcut === 'replace' && !readOnly) {
      bar.set({ field: { isReplace: typed !== '' }, replace: true });
    } else return;
    event.preventDefault();
  };
  const onReplaceKeyDown = (event: React.KeyboardEvent) => {
    const { nativeEvent } = event;
    const isAll = isHotkey('mod+enter', nativeEvent);
    if (isComposingKeyEvent(nativeEvent)) return;
    if (!isAll && !isHotkey('enter', nativeEvent)) return;
    event.preventDefault();
    if (canMove) replaceMatches(isAll);
  };

  const stepButton = (delta: -1 | 1, label: string, icon: React.ReactNode) => (
    <BarButton
      label={label}
      onClick={() => step(delta)}
      render={<Button disabled={!canMove} size="icon-sm" variant="ghost" />}
    >
      {icon}
    </BarButton>
  );

  return (
    <div
      className={cn(
        isPortaled
          ? 'pointer-events-none pt-2'
          : 'sticky top-0 z-[60] shrink-0 sm:top-2 sm:h-0 sm:overflow-visible',
        'print:hidden'
      )}
      data-slot="find-bar-anchor"
    >
      {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Find shortcuts work from every control inside the bar. */}
      <div
        ref={barRef}
        aria-busy={typed !== query}
        aria-label="Find in document"
        className={cn(
          'pointer-events-auto ms-auto me-2 grid w-[min(30rem,calc(100%-1rem))] items-center gap-1 rounded-lg border bg-popover p-1.5 text-popover-foreground shadow-lg',
          readOnly
            ? 'grid-cols-[minmax(0,1fr)_auto]'
            : 'grid-cols-[auto_minmax(0,1fr)_auto]',
          !isPortaled && 'mt-2 sm:mt-0'
        )}
        data-slot="find-bar"
        data-state={showReplace ? 'replace' : 'find'}
        onBlur={({ currentTarget, relatedTarget }) => {
          if (!currentTarget.contains(relatedTarget)) bar.set({ field: null });
        }}
        onKeyDown={onKeyDown}
        role="search"
      >
        <TooltipProvider>
          <div
            className="col-span-full grid grid-cols-subgrid items-center"
            data-slot="find-bar-row"
          >
            {!readOnly && (
              <BarButton
                className="extend-touch-target h-8 w-7 shrink-0 text-muted-foreground sm:w-8 pointer-coarse:h-9"
                label="Toggle replace"
                onClick={() =>
                  bar.set({ field: { isReplace: !replace }, replace: !replace })
                }
                render={
                  <Button
                    aria-expanded={showReplace}
                    size="icon-sm"
                    variant="ghost"
                  />
                }
              >
                <ChevronRight
                  aria-hidden
                  className="transition-transform data-[state=open]:rotate-90 rtl:rotate-180"
                  data-state={showReplace ? 'open' : 'closed'}
                />
              </BarButton>
            )}
            <InputGroup className="h-8 min-w-0 pointer-coarse:h-9">
              <InputGroupAddon className="py-0 pl-2 sm:pl-3">
                <Search aria-hidden data-icon="inline-start" />
              </InputGroupAddon>
              <InputGroupInput
                ref={findRef}
                aria-invalid={!!error}
                aria-label="Find text"
                className="h-6 min-w-0 px-1 py-0 sm:px-2 pointer-coarse:h-8 pointer-coarse:text-base [&::-webkit-search-cancel-button]:hidden [&::-webkit-search-decoration]:hidden"
                onChange={({ target }) => {
                  setStatus('');
                  bar.set({ draft: target.value });
                }}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter') return;
                  if (isComposingKeyEvent(event.nativeEvent)) return;
                  event.preventDefault();
                  step(event.shiftKey ? -1 : 1);
                }}
                placeholder="Find"
                type="search"
                value={typed}
              />
              <InputGroupAddon
                align="inline-end"
                className="gap-0 py-0 pr-1.5 sm:gap-0.5 sm:pr-3"
              >
                {TOGGLES.map(({ glyph, key, label }) => (
                  <BarButton
                    key={key}
                    aria-pressed={!!options[key]}
                    className={TOGGLE_CLASS}
                    label={label}
                    onClick={() => {
                      setStatus('');
                      run(typed, { [key]: !options[key] });
                    }}
                    render={<InputGroupButton size="icon-xs" />}
                  >
                    <Glyph>{glyph}</Glyph>
                  </BarButton>
                ))}
              </InputGroupAddon>
            </InputGroup>
            <div className="flex shrink-0 items-center justify-end gap-0.5 sm:gap-1">
              <span
                aria-live="polite"
                className={cn(
                  'shrink-0 text-center text-xs whitespace-nowrap text-muted-foreground tabular-nums data-[error=true]:max-w-20 data-[error=true]:truncate data-[error=true]:text-destructive sm:data-[error=true]:max-w-28',
                  total ? 'min-w-10 px-1 sm:min-w-14' : 'sr-only'
                )}
                data-error={!!error}
                data-slot="find-count"
              >
                {total}
              </span>
              {stepButton(-1, 'Previous match', <ChevronUp aria-hidden />)}
              {stepButton(1, 'Next match', <ChevronDown aria-hidden />)}
              <BarButton label="Close find" onClick={() => closeBar(scope)}>
                <X aria-hidden />
              </BarButton>
            </div>
          </div>
          {showReplace && (
            <div
              className="col-span-full grid grid-cols-subgrid items-center"
              data-slot="find-replace-row"
            >
              <InputGroup className="col-start-2 h-8 min-w-0 pointer-coarse:h-9">
                <InputGroupInput
                  ref={replaceRef}
                  aria-label="Replace text"
                  className="ms-1 h-6 px-2 py-0 pointer-coarse:h-8 pointer-coarse:text-base"
                  onChange={({ target }) => {
                    setStatus('');
                    bar.set({ replacement: target.value });
                  }}
                  onKeyDown={onReplaceKeyDown}
                  placeholder="Replace"
                  value={replacement}
                />
                <InputGroupAddon
                  align="inline-end"
                  className="mr-[-0.45rem] gap-0.5 py-0"
                >
                  <Tooltip>
                    {/* Disabled buttons swallow hover, so the wrapper keeps the tooltip reachable. */}
                    <TooltipTrigger className="inline-flex" render={<span />}>
                      <InputGroupButton
                        aria-label="Preserve case"
                        aria-pressed={preserveCase}
                        className={TOGGLE_CLASS}
                        disabled={keepsCaptures}
                        onClick={() => {
                          setStatus('');
                          bar.set({ preserveCase: !preserveCase });
                        }}
                        onMouseDown={keepFocus}
                        size="icon-xs"
                      >
                        <Glyph>AB</Glyph>
                      </InputGroupButton>
                    </TooltipTrigger>
                    <TooltipContent>
                      {keepsCaptures
                        ? 'Preserve case (disabled with regex captures)'
                        : 'Preserve case'}
                    </TooltipContent>
                  </Tooltip>
                </InputGroupAddon>
              </InputGroup>
              <div className="flex shrink-0 items-center justify-end gap-1">
                {['Replace', 'Replace all'].map((label, index) => (
                  <Button
                    key={label}
                    className="extend-touch-target h-8 shrink-0 px-2 text-xs sm:px-3 sm:text-sm pointer-coarse:h-9"
                    disabled={!canMove}
                    onClick={() => replaceMatches(index === 1)}
                    onMouseDown={keepFocus}
                    size="sm"
                    variant="outline"
                  >
                    {label}
                  </Button>
                ))}
              </div>
            </div>
          )}
          {showReplace && status && (
            <p
              aria-live="polite"
              className="col-span-2 col-start-2 truncate px-1 text-xs text-muted-foreground"
              data-slot="find-status"
            >
              {status}
            </p>
          )}
        </TooltipProvider>
      </div>
    </div>
  );
}

export const FindKit = [
  FindPlugin,
  slotView('wrapRoot', FindRoot),
  FindBarPlugin,
] as const;
