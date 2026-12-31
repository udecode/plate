'use client';

import { cn } from 'cn';
import { ArrowUpIcon, SquareIcon, X } from 'lucide-react';
import {
  getPluginStore,
  hasPlugin,
  isCollapsed,
  isElementNode,
  type NodeJSON,
  rangeOf,
  selectionOf,
} from 'platejs';
import { AIPlugin } from 'platejs/ai/react';
import {
  focusEditor,
  getEditableElement,
  isComposingKeyEvent,
  isHotkey,
} from 'platejs/dom';
import {
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  usePluginStore,
} from 'platejs/react';
import { TablePlugin, tableSelection } from 'platejs/table';
import * as React from 'react';
import { createPortal } from 'react-dom';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import {
  closeInlineAI,
  dismissInlineAI,
  registerInlineAIMenuClose,
  setInlineAIError,
  useInlineAIUIState,
} from '@/registry/components/editor/ai-kit-core';
import { readAISelectionExcerpt } from '@/registry/components/editor/ai-lens';
import {
  AIMenuHost,
  isInsideAIMenuSurface,
  useAIMenuHost,
  useInlineAIMenuAnchor,
  useInlineAIMenuOutsideClick,
  useInlineAIMenuReveal,
  useSoftKeyboardViewportHeight,
} from '@/registry/components/editor/ai-menu-host';
import {
  AIAskAnswer,
  type AIMenuAction,
  AIMenuItems,
  type AISubMenu,
} from '@/registry/components/editor/ai-menu-items';
import {
  AIChatEditor,
  AILoadingBar,
  isInlineChatBusy,
} from '@/registry/components/editor/ai-menu-preview';
import { useWorkspaceAiHandoff } from '@/registry/components/editor/ai-models';
import {
  Command,
  CommandList,
  CommandPlainInput,
} from '@/registry/components/editor/command';
import {
  FloatingPopover,
  FloatingPopoverAnchor,
  FloatingPopoverContent,
} from '@/registry/components/editor/floating-popover';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { useYieldFloatingToolbar } from '@/registry/components/editor/toolbar-overlay';
import {
  InlineAIChatContext,
  type InlineAIIntent,
} from '@/registry/components/editor/use-chat';

const nodeText = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(nodeText).join('') : node.text;

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? React.useLayoutEffect : React.useEffect;

export { AIChatEditor, AILoadingBar, AIMenuHost };

export function AIMenu() {
  const editor = useEditor();
  const chat = React.use(InlineAIChatContext);
  const storeOpen = usePluginStore(AIPlugin, 'isOpen');
  useYieldFloatingToolbar(storeOpen, { mode: 'all' });
  const status = usePluginStore(AIPlugin, 'status');
  const anchorKey = usePluginStore(AIPlugin, 'anchorKey');
  const changeId = usePluginStore(AIPlugin, 'changeId');
  const hasDraft = usePluginStore(
    AIPlugin,
    (state) => state.changeId === null && state.nodes.length > 0
  );
  const uiError = useInlineAIUIState(editor, (state) => state.error);
  const dismissedError = useInlineAIUIState(
    editor,
    (state) => state.dismissedError
  );
  const chatError = chat?.error ?? null;
  const error =
    uiError ?? (chatError && chatError !== dismissedError ? chatError : null);
  const readOnly = useEditorReadOnly();
  const [input, setInput] = React.useState('');
  const [value, setValue] = React.useState<string | null>(null);
  const [subMenu, setSubMenu] = React.useState<AISubMenu | null>(null);
  const [confirmDismissOpen, setConfirmDismissOpen] = React.useState(false);
  const handoff = useWorkspaceAiHandoff();
  const ask = chat?.ask ?? null;
  const busy =
    status === 'streaming' ||
    isInlineChatBusy(chat) ||
    ask?.status === 'streaming';
  const hasSuggestion = changeId !== null;
  const reviewing = hasDraft || hasSuggestion;
  const needsDiscardConfirm =
    !readOnly && (busy || reviewing || ask?.status === 'done');

  if (confirmDismissOpen && (!storeOpen || !needsDiscardConfirm)) {
    setConfirmDismissOpen(false);
  }
  const isSelecting = useEditorSelector((current) => {
    const selection = selectionOf(current);
    const range = rangeOf(selection);
    const hasTableCells =
      hasPlugin(current, TablePlugin) &&
      (tableSelection(current)?.cells?.length ?? 0) > 0;

    return (
      (!!range && !isCollapsed(range)) ||
      (selection?.kind === 'node' && selection.keys.length > 0) ||
      hasTableCells
    );
  });

  const {
    anchorElement,
    anchorKey: resolvedAnchorKey,
    anchorNode,
  } = useInlineAIMenuAnchor({
    anchorKey,
    changeId,
    editor,
    hasDraft,
    hasSuggestion,
    onCloseReset: () => setSubMenu(null),
    storeOpen,
  });

  const allowPresetHighlightRef = React.useRef(true);
  const lastMatchedValueRef = React.useRef<string | null>(null);
  const ignoreNextEscapeCloseRef = React.useRef(false);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const statusStopRef = React.useRef<HTMLButtonElement>(null);
  const inlineCardRef = React.useRef<HTMLDivElement>(null);
  const menuHost = useAIMenuHost(editor);
  const inlineHost =
    storeOpen &&
    anchorNode &&
    menuHost?.key === resolvedAnchorKey &&
    menuHost.element.isConnected
      ? menuHost.element
      : null;
  const inlineOpen = !!inlineHost;
  const floatingOpen = !inlineHost && !!anchorElement && storeOpen;
  const promptVisible = !!chat && !busy && (inlineOpen || floatingOpen);
  const statusVisible =
    !!chat &&
    busy &&
    (ask !== null || (hasSuggestion && chat.intent !== 'comment')) &&
    (inlineOpen || floatingOpen);
  const askStatus = ask?.status ?? null;
  const ownerDoc =
    inlineHost?.ownerDocument ??
    anchorElement?.ownerDocument ??
    (typeof document === 'undefined' ? null : document);
  const keyboardViewportHeight = useSoftKeyboardViewportHeight(
    ownerDoc,
    storeOpen
  );

  useInlineAIMenuReveal({
    askStatus,
    busy,
    cardRef: inlineCardRef,
    hasDraft,
    hasSuggestion,
    inlineOpen,
    keyboardViewportHeight,
    subMenu,
  });

  const close = () => closeInlineAI(editor);
  const requestDismiss = () => {
    if (needsDiscardConfirm) {
      setConfirmDismissOpen(true);

      return false;
    }

    return close();
  };
  const confirmDismiss = () => {
    setConfirmDismissOpen(false);
    closeInlineAI(editor, { restoreFocus: true });
  };
  const pendingEditorClickCloseRef = useInlineAIMenuOutsideClick({
    anchorElement,
    close,
    confirmOpen: confirmDismissOpen,
    editor,
    floatingOpen,
    inlineHost,
    inlineOpen,
    needsConfirm: needsDiscardConfirm,
    onRequestConfirm: () => setConfirmDismissOpen(true),
  });

  useIsomorphicLayoutEffect(() => {
    if (!promptVisible || confirmDismissOpen) return;

    inputRef.current?.focus({ preventScroll: true });
  }, [askStatus, confirmDismissOpen, inlineHost, promptVisible, subMenu]);

  // Passive post-commit refocus so an async wrapNode DOM flush (which runs
  // syncSelectionToDOM while inlineHost lives inside editable) cannot steal
  // focus back from the prompt input before the user presses Enter.
  React.useEffect(() => {
    if (!promptVisible || confirmDismissOpen) return undefined;

    const refocusPrompt = () => {
      const promptInput = inputRef.current;
      if (!promptInput || pendingEditorClickCloseRef.current) return;

      const doc = promptInput.ownerDocument;
      const active = doc.activeElement;
      const editable = getEditableElement(editor);

      if (
        active !== promptInput &&
        (active === null || active === doc.body || active === editable)
      ) {
        promptInput.focus({ preventScroll: true });
      }
    };

    refocusPrompt();
    const view = inputRef.current?.ownerDocument.defaultView ?? window;
    const frame = view.requestAnimationFrame(refocusPrompt);

    return () => {
      view.cancelAnimationFrame(frame);
    };
  }, [
    askStatus,
    confirmDismissOpen,
    editor,
    inlineHost,
    pendingEditorClickCloseRef,
    promptVisible,
    subMenu,
  ]);

  useIsomorphicLayoutEffect(() => {
    if (!statusVisible || confirmDismissOpen) return;

    statusStopRef.current?.focus({ preventScroll: true });
  }, [confirmDismissOpen, inlineHost, statusVisible]);

  const resetMenuState = React.useCallback(() => {
    allowPresetHighlightRef.current = true;
    lastMatchedValueRef.current = null;
    setConfirmDismissOpen(false);
    setInput('');
    setSubMenu(null);
  }, []);

  useIsomorphicLayoutEffect(
    () => registerInlineAIMenuClose(editor, resetMenuState),
    [editor, resetMenuState]
  );

  const submit = (prompt: string, intent?: InlineAIIntent) => {
    const requested = intent ?? (ask ? 'ask' : undefined);

    if (chat?.submit(prompt, requested ? { intent: requested } : undefined)) {
      allowPresetHighlightRef.current = true;
      lastMatchedValueRef.current = null;
      setInput('');
      setSubMenu(null);
    }
  };

  const runAction = (action: AIMenuAction) => {
    if (action === 'askSelection') {
      setInput('');
      chat?.beginAsk();

      return;
    }
    if (!handoff) return;

    const excerpt = readAISelectionExcerpt(editor);
    const draft = getPluginStore(editor, AIPlugin).get('nodes');

    handoff({
      ...(draft.length > 0
        ? { answer: draft.map((node) => nodeText(node)).join('\n\n') }
        : {}),
      blockIds: excerpt.blockIds,
      ...(input.trim() ? { prompt: input.trim() } : {}),
      selectionText: excerpt.markdown,
    });
    // A draft in review stays open, so the handoff never discards it.
    if (draft.length === 0 && !hasSuggestion) close();
  };

  const confirmDialog = (
    <AlertDialog open={confirmDismissOpen} onOpenChange={setConfirmDismissOpen}>
      <AlertDialogContent
        data-editor-keep-selection-visible=""
        data-slot="ai-discard-dialog"
        size="sm"
      >
        <AlertDialogHeader>
          <AlertDialogTitle>
            {busy ? 'Stop AI generation?' : 'Discard AI response?'}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {busy
              ? 'AI is still working. Leaving now will stop it and discard any output.'
              : 'This AI response has not been applied yet. Leaving now will discard it.'}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={confirmDismiss} variant="destructive">
            Discard
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );

  // A detached draft streams in place with the loading bar, and comments
  // stream into threads, so the menu waits for them. An answer streams here.
  if (!chat || (!anchorElement && !inlineHost)) return null;
  if (busy && !ask && (!hasSuggestion || chat.intent === 'comment')) {
    return confirmDialog;
  }

  const canSubmit = input.trim().length > 0;

  const card = (
    <Command
      className={cn(
        'w-full rounded-xl border border-border/80 bg-popover',
        inlineHost ? 'shadow-md' : 'shadow-lg',
        !value &&
          canSubmit &&
          '[&_[data-slot=command-item][data-highlighted]]:bg-transparent [&_[data-slot=command-item][data-highlighted]]:text-foreground'
      )}
      data-state={busy ? 'busy' : reviewing ? 'reviewing' : 'idle'}
      query={input}
      value={value}
      onQueryChange={(next) => {
        setInput(next);
        if (next.trim().length > 0) {
          allowPresetHighlightRef.current = false;
          lastMatchedValueRef.current = null;
          setValue(null);
          setSubMenu(null);
        } else {
          allowPresetHighlightRef.current = true;
        }
      }}
      onValueChange={(next) => {
        lastMatchedValueRef.current = next;
        if (allowPresetHighlightRef.current) setValue(next);
      }}
    >
      {error && (
        <div
          className="flex items-start gap-2 border-b px-3 py-2 text-sm"
          data-slot="ai-error"
        >
          <p className="min-w-0 grow text-destructive" role="alert">
            {error}
          </p>
          {chat.intent && (
            <Button onClick={() => chat.reload()} size="sm" variant="outline">
              Try again
            </Button>
          )}
          <Button
            aria-label="Dismiss error"
            className="extend-touch-target"
            onClick={() => setInlineAIError(editor, null, chatError)}
            size="icon-sm"
            variant="ghost"
          >
            <X />
          </Button>
        </div>
      )}

      {ask && ask.status !== 'prompt' && (
        <AIAskAnswer
          key={ask.question}
          ask={ask}
          keyboardViewportHeight={keyboardViewportHeight}
          onContinue={
            handoff
              ? () => {
                  handoff({
                    answer: ask.answer,
                    blockIds: readAISelectionExcerpt(editor).blockIds,
                    prompt: ask.question,
                    selectionText: ask.selectionMarkdown,
                  });
                  close();
                }
              : undefined
          }
          onDismiss={() => {
            if (close()) focusEditor(editor);
          }}
          onInsert={(suggest) => chat.insertAsk({ suggest })}
        />
      )}

      {busy ? (
        <div
          className="flex h-11 items-center gap-2 px-3 text-sm text-muted-foreground select-none"
          data-editor-keep-selection-visible=""
          data-slot="ai-menu-status"
          role="status"
        >
          <PlateAiIcon
            className="size-4 shrink-0 text-editor-primary"
            state={chat.status === 'submitted' ? 'thinking' : 'writing'}
          />
          <span className="grow">
            {chat.status === 'submitted'
              ? 'Thinking...'
              : chat.intent === 'ask'
                ? 'Answering...'
                : chat.intent === 'generate'
                  ? 'Writing...'
                  : 'Editing...'}
          </span>
          <Button
            ref={statusStopRef}
            className="extend-touch-target gap-1.5 text-xs"
            onClick={() => chat.stop()}
            size="sm"
            variant="ghost"
          >
            <SquareIcon className="size-3 fill-current" />
            Stop
            <kbd className="rounded border bg-muted px-1 font-mono text-[10px] text-muted-foreground">
              Esc
            </kbd>
          </Button>
        </div>
      ) : (
        <div
          className="flex items-center gap-2 border-b px-3 py-1"
          data-slot="ai-menu-prompt"
        >
          <PlateAiIcon
            blink
            className="size-4 shrink-0 text-editor-primary"
            state={error ? 'blocked' : reviewing ? 'confirm' : 'listening'}
          />
          <CommandPlainInput
            ref={inputRef}
            className="h-9 min-w-0 flex-1 rounded-none bg-transparent px-0 py-1 text-base outline-none placeholder:text-muted-foreground md:text-sm"
            onKeyDown={(event) => {
              if (isComposingKeyEvent(event)) {
                return;
              }
              if (
                event.key === 'ArrowDown' ||
                event.key === 'ArrowUp' ||
                event.key === 'Home' ||
                event.key === 'End' ||
                (event.ctrlKey &&
                  (event.key === 'n' ||
                    event.key === 'p' ||
                    event.key === 'j' ||
                    event.key === 'k'))
              ) {
                allowPresetHighlightRef.current = true;
                if (!value && lastMatchedValueRef.current) {
                  event.preventDefault();
                  setValue(lastMatchedValueRef.current);
                }

                return;
              }
              if (isHotkey('backspace', event) && input.length === 0) {
                event.preventDefault();

                if (subMenu) {
                  setSubMenu(null);
                } else if (ask) {
                  chat.endAsk();
                } else if (close()) {
                  focusEditor(editor);
                }
              }
              if (isHotkey('enter', event) && !event.shiftKey && !value) {
                event.preventDefault();
                event.stopPropagation();
                submit(input);
              }
            }}
            placeholder={
              ask
                ? ask.answer
                  ? 'Ask another question...'
                  : 'Ask a question about this selection...'
                : reviewing
                  ? 'Ask AI to refine this draft...'
                  : isSelecting
                    ? 'Edit with AI...'
                    : 'Ask AI anything...'
            }
            data-editor-keep-selection-visible
          />
          {chat.demoMode && (
            <span
              className="shrink-0 rounded-full border border-editor-primary/30 bg-editor-primary/10 px-2 py-0.5 text-xs font-medium text-foreground dark:bg-editor-primary/15"
              data-slot="ai-menu-demo-badge"
            >
              Demo
            </span>
          )}
          <Button
            aria-label="Submit"
            className="extend-touch-target size-7 shrink-0 rounded-full"
            data-slot="ai-menu-submit"
            disabled={!canSubmit}
            onClick={() => submit(input)}
            onMouseDown={(event) => event.preventDefault()}
            size="icon-sm"
          >
            <ArrowUpIcon />
          </Button>
        </div>
      )}

      {!busy && (
        <CommandList
          className="max-h-[min(360px,50vh,max(120px,calc(var(--floating-popover-available-height,360px)-56px)))]"
          style={
            keyboardViewportHeight === null
              ? undefined
              : {
                  maxHeight: Math.max(
                    112,
                    Math.min(360, keyboardViewportHeight - 200)
                  ),
                }
          }
        >
          <AIMenuItems
            ask={ask}
            canHandoff={handoff !== null}
            chat={chat}
            hasDraft={hasDraft}
            hasSuggestion={hasSuggestion}
            inputEmpty={!canSubmit}
            isSelecting={isSelecting}
            onAction={runAction}
            onSubmit={submit}
            setSubMenu={setSubMenu}
            setValue={setValue}
            subMenu={subMenu}
          />
        </CommandList>
      )}
    </Command>
  );

  if (inlineHost) {
    if (!inlineOpen) return null;

    return (
      <>
        {createPortal(
          <div
            className="mt-2 w-full print:hidden"
            data-editor-ai-menu=""
            data-editor-ai-surface=""
            data-editor-keep-selection-visible=""
            ref={inlineCardRef}
          >
            {card}
          </div>,
          inlineHost
        )}
        {confirmDialog}
      </>
    );
  }
  if (!anchorElement) return null;

  return (
    <>
      <FloatingPopover
        isInside={(target) =>
          isInsideAIMenuSurface(target, inlineHost, anchorElement.ownerDocument)
        }
        open={storeOpen}
        onOpenChange={(next) => {
          if (!next && ignoreNextEscapeCloseRef.current) {
            ignoreNextEscapeCloseRef.current = false;
            return;
          }
          if (!next && !pendingEditorClickCloseRef.current) {
            const doc = anchorElement.ownerDocument;
            const active = doc.activeElement;
            const ownerEditable = getEditableElement(editor);
            const focusMovedOutside =
              Boolean(active) &&
              active !== doc.body &&
              active !== doc.documentElement &&
              !ownerEditable?.contains(active) &&
              !isInsideAIMenuSurface(active, inlineHost, doc);
            if (needsDiscardConfirm && focusMovedOutside) {
              return;
            }
            requestDismiss();
          }
        }}
        modal={false}
      >
        <FloatingPopoverAnchor element={anchorElement} />

        <FloatingPopoverContent
          className="w-(--floating-popover-anchor-width) max-w-[calc(100vw-16px)] min-w-72 border-none bg-transparent p-0 shadow-none ring-0 print:hidden"
          data-editor-ai-menu=""
          data-editor-ai-surface=""
          data-editor-keep-selection-visible=""
          onEscapeKeyDown={(event) => {
            const doc = anchorElement.ownerDocument;
            const ElementCtor = doc.defaultView?.Element ?? Element;
            const target =
              event.target instanceof ElementCtor ? event.target : null;
            const ownerEditable = getEditableElement(editor);
            const isDocTarget =
              !target || target === doc.body || target === doc.documentElement;
            const inEditor = Boolean(target && ownerEditable?.contains(target));
            const inSurface = isInsideAIMenuSurface(target, inlineHost, doc);
            if (!isDocTarget && !inEditor && !inSurface) {
              ignoreNextEscapeCloseRef.current = true;
              return;
            }
            event.preventDefault();
            dismissInlineAI(editor);
          }}
          onInitialFocus={(event) => {
            if (!inputRef.current) return;

            event.preventDefault();
            inputRef.current.focus({ preventScroll: true });
          }}
          align="start"
          disableFlip
          side="bottom"
        >
          {card}
        </FloatingPopoverContent>
      </FloatingPopover>
      {confirmDialog}
    </>
  );
}
