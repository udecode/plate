'use client';

import { cn } from 'cn';
import {
  blockOf,
  contributionFacet,
  decoration,
  defineFacet,
  type DOMPart,
  elementOf,
  type ElementNode,
  facet,
  getPluginStore,
  hasPlugin,
  isCollapsed,
  keymap,
  type NodeKey,
  ParagraphPlugin,
  type Plugin,
  pluginElementType,
  pluginShortcuts,
  provide,
  rangeOf,
  selectionOf,
  span,
  textOf,
} from 'platejs';
import {
  aiClose,
  aiFinish,
  aiOpen,
  AIPlugin,
  type InlineAIState,
} from 'platejs/ai/react';
import {
  focusEditor,
  getEditableElement,
  isComposingKeyEvent,
} from 'platejs/dom';
import {
  slotView,
  type Editor,
  type SlotProps,
  type WidgetProps,
  useEditor,
  useEditorSelector,
  usePluginStore,
  widgetView,
} from 'platejs/react';
import { TableCellPlugin, TablePlugin, TableRowPlugin } from 'platejs/table';
import * as React from 'react';

import { useFormatShortcut } from '@/registry/hooks/use-shortcut-props';

import { aiVisibilityLens } from './ai-lens';
import {
  AIToolbarIcon,
  type InlineAIChat,
  InlineAIChatContext,
  resolveInlineAIAnchorKey,
} from './ai-toolbar-button';
import { useEditorActionGuard } from './editor-action-guard';
import {
  TOOLBAR_DISABLED_CLASS,
  useToolbarOverlayButtonProps,
} from './toolbar-overlay';

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? React.useLayoutEffect : React.useEffect;

/** Explicit inline AI interaction phase governing Escape and dismissal behavior. */
export type InlineAIPhase =
  | 'closed'
  | 'error'
  | 'prompt'
  | 'reviewing'
  | 'streaming';

/** App-owned inline AI chrome state that lives outside headless `AIPlugin`. */
export type InlineAIUIState = Readonly<{
  dismissedError: string | null;
  error: string | null;
  showChanges: boolean;
  sourceText: string;
  turnCount: number;
}>;

const INITIAL_INLINE_AI_UI_STATE: InlineAIUIState = {
  dismissedError: null,
  error: null,
  showChanges: false,
  sourceText: '',
  turnCount: 0,
};

type InlineAIUIStore = {
  listeners: Set<() => void>;
  state: InlineAIUIState;
  subscribedToPlugin: boolean;
};

const inlineAIUIStores = new WeakMap<Editor, InlineAIUIStore>();

export const getAIState = (editor: Editor): InlineAIState =>
  getPluginStore(editor, AIPlugin).get();

const notifyUIStore = (store: InlineAIUIStore) => {
  for (const listener of [...store.listeners]) listener();
};

const updateInlineAIUIStore = (
  editor: Editor,
  updater: (current: InlineAIUIState) => InlineAIUIState
) => {
  const store = getInlineAIUIStore(editor);
  const next = updater(store.state);

  if (next === store.state) return;
  store.state = next;
  notifyUIStore(store);
};

const getInlineAIUIStore = (editor: Editor): InlineAIUIStore => {
  let store = inlineAIUIStores.get(editor);

  if (!store) {
    store = {
      listeners: new Set(),
      state: INITIAL_INLINE_AI_UI_STATE,
      subscribedToPlugin: false,
    };
    inlineAIUIStores.set(editor, store);
  }

  if (!store.subscribedToPlugin && hasPlugin(editor, AIPlugin)) {
    store.subscribedToPlugin = true;
    const target = store;

    getPluginStore(editor, AIPlugin).subscribe((next, prev) => {
      if (
        isAiActive(prev) &&
        !isAiActive(next) &&
        target.state !== INITIAL_INLINE_AI_UI_STATE
      ) {
        target.state = INITIAL_INLINE_AI_UI_STATE;
        notifyUIStore(target);
      }
    });
  }

  return store;
};

export const getInlineAIUIState = (editor: Editor): InlineAIUIState =>
  getInlineAIUIStore(editor).state;

export function useInlineAIUIState<T>(
  editor: Editor,
  selector: (state: InlineAIUIState) => T
): T {
  const store = getInlineAIUIStore(editor);

  return React.useSyncExternalStore(
    (listener) => {
      store.listeners.add(listener);

      return () => {
        store.listeners.delete(listener);
      };
    },
    () => selector(store.state),
    () => selector(INITIAL_INLINE_AI_UI_STATE)
  );
}

export const resetInlineAIUIState = (editor: Editor) => {
  updateInlineAIUIStore(editor, () => INITIAL_INLINE_AI_UI_STATE);
};

export const setInlineAIError = (
  editor: Editor,
  error: string | null,
  dismissedChatError?: string | null
) => {
  if (error === null && hasPlugin(editor, AIPlugin)) {
    getPluginStore(editor, AIPlugin).set({ refusal: null });
  }
  updateInlineAIUIStore(editor, (current) => ({
    ...current,
    dismissedError: error === null ? (dismissedChatError ?? null) : null,
    error,
  }));
};

export const toggleInlineAIShowChanges = (editor: Editor) => {
  updateInlineAIUIStore(editor, (current) => ({
    ...current,
    showChanges: !current.showChanges,
  }));
};

export const setInlineAIDraftMeta = (
  editor: Editor,
  patch: Partial<
    Pick<InlineAIUIState, 'showChanges' | 'sourceText' | 'turnCount'>
  >
) => {
  updateInlineAIUIStore(editor, (current) => ({
    ...current,
    ...patch,
  }));
};

type InlineAIControllerEntry = {
  chat: InlineAIChat | null;
  onClose: (() => void) | null;
};

const inlineAIControllers = new WeakMap<Editor, InlineAIControllerEntry>();

const getInlineAIController = (editor: Editor): InlineAIControllerEntry => {
  let entry = inlineAIControllers.get(editor);

  if (!entry) {
    entry = { chat: null, onClose: null };
    inlineAIControllers.set(editor, entry);
  }

  return entry;
};

/** Registers the open AI menu's local state cleanup on the editor's close path. */
export const registerInlineAIMenuClose = (
  editor: Editor,
  onClose: (() => void) | null
): (() => void) => {
  const entry = getInlineAIController(editor);

  entry.onClose = onClose;

  return () => {
    if (entry.onClose === onClose) {
      entry.onClose = null;
    }
  };
};

export const hasDetachedDraft = (
  state: Pick<InlineAIState, 'changeId' | 'nodes'>
) => state.changeId === null && state.nodes.length > 0;

export const isAiActive = (
  state: Pick<InlineAIState, 'changeId' | 'isOpen' | 'nodes' | 'status'>
) => state.isOpen || state.status === 'streaming' || hasDetachedDraft(state);

const resolveStoreAIPhase = (
  state: Pick<
    InlineAIState,
    'changeId' | 'isOpen' | 'nodes' | 'refusal' | 'status'
  >,
  error: string | null = null
): InlineAIPhase => {
  if (state.status === 'streaming') return 'streaming';
  if (hasDetachedDraft(state)) return 'reviewing';
  if (!state.isOpen) return 'closed';
  if (state.status === 'review' || state.changeId !== null) {
    return 'reviewing';
  }
  if (state.refusal !== null || error !== null) return 'error';

  return 'prompt';
};

/** Computes the active inline AI phase from plugin state and live chat state. */
export const resolveInlineAIPhase = (
  state: Pick<
    InlineAIState,
    'changeId' | 'isOpen' | 'nodes' | 'refusal' | 'status'
  >,
  chat: InlineAIChat | null,
  uiError: string | null = null
): InlineAIPhase => {
  if (
    state.status === 'streaming' ||
    chat?.status === 'submitted' ||
    chat?.status === 'streaming' ||
    chat?.ask?.status === 'streaming'
  ) {
    return 'streaming';
  }
  if (state.isOpen && chat?.ask?.status === 'done') return 'reviewing';

  return resolveStoreAIPhase(state, uiError ?? chat?.error ?? null);
};

/** Single close path: hides the session, clears menu state, and optionally returns editor focus. */
export const closeInlineAI = (
  editor: Editor,
  options?: Readonly<{ restoreFocus?: boolean }>
): boolean => {
  aiClose(editor);

  if (getAIState(editor).isOpen) return false;

  resetInlineAIUIState(editor);
  inlineAIControllers.get(editor)?.onClose?.();

  if (options?.restoreFocus) {
    focusEditor(editor);
  }

  return true;
};

/**
 * Single phase-driven Escape handler across detached, suggestion, ask, and prompt states:
 * 1st Escape aborts streaming keeping partial output in review; 2nd Escape discards and refocuses.
 */
export const dismissInlineAI = (editor: Editor): boolean => {
  const state = getAIState(editor);
  const chat = inlineAIControllers.get(editor)?.chat ?? null;
  const uiError = getInlineAIUIState(editor).error;
  const phase = resolveInlineAIPhase(state, chat, uiError);

  if (phase === 'closed') return false;

  if (phase === 'streaming') {
    chat?.stop();
    if (getAIState(editor).status === 'streaming') {
      aiFinish(editor);
    }

    return true;
  }

  closeInlineAI(editor, { restoreFocus: true });

  return true;
};

const FOREIGN_OVERLAY_SELECTOR =
  'dialog[open], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';

const isInsideInlineAISurface = (element: Element | null): boolean =>
  Boolean(
    element &&
    (element.hasAttribute('data-editor-ai-surface') ||
      element.closest('[data-editor-ai-surface]'))
  );

const shouldHandleInlineAIEscapeEvent = (
  event: KeyboardEvent,
  doc: Document,
  editor: Editor,
  phase: InlineAIPhase
): boolean => {
  const ElementCtor = doc.defaultView?.Element ?? Element;
  const targetEl = event.target instanceof ElementCtor ? event.target : null;
  const activeEl =
    doc.activeElement instanceof ElementCtor ? doc.activeElement : null;
  const scopeEl =
    targetEl && targetEl !== doc.body && targetEl !== doc.documentElement
      ? targetEl
      : activeEl;

  const ownerEditable = getEditableElement(editor);
  const focusedEditor = scopeEl?.closest('[data-editor="true"]') ?? null;

  if (
    focusedEditor &&
    focusedEditor !== ownerEditable &&
    !isInsideInlineAISurface(focusedEditor)
  ) {
    return false;
  }

  const focusedOverlay = scopeEl?.closest(FOREIGN_OVERLAY_SELECTOR) ?? null;

  if (focusedOverlay && !isInsideInlineAISurface(focusedOverlay)) {
    return false;
  }

  if (phase !== 'streaming') {
    const isDocumentTarget =
      !scopeEl || scopeEl === doc.body || scopeEl === doc.documentElement;
    const isInOwnerEditable = Boolean(
      scopeEl && ownerEditable?.contains(scopeEl)
    );
    const isInAISurface = isInsideInlineAISurface(scopeEl);

    if (!isDocumentTarget && !isInOwnerEditable && !isInAISurface) {
      return false;
    }
  }

  return true;
};

/** Leaf controller mounted inside `wrapRoot` that owns document-wide scoped Escape handling. */
export function InlineAIEscapeOwner() {
  const editor = useEditor();
  const chat = React.use(InlineAIChatContext);
  const uiError = useInlineAIUIState(editor, (s) => s.error);
  const storeState = usePluginStore(AIPlugin, (s) => s);
  const phase = resolveInlineAIPhase(storeState, chat, uiError);

  useIsomorphicLayoutEffect(() => {
    const entry = getInlineAIController(editor);

    entry.chat = chat;

    return () => {
      if (entry.chat === chat) entry.chat = null;
    };
  }, [chat, editor]);

  React.useEffect(() => {
    if (phase === 'closed') return undefined;

    const ownerEditable = getEditableElement(editor);
    const doc =
      ownerEditable?.ownerDocument ??
      (typeof document === 'undefined' ? null : document);
    const view =
      doc?.defaultView ?? (typeof window === 'undefined' ? null : window);

    if (!doc || !view) return undefined;

    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.key !== 'Escape' ||
        isComposingKeyEvent(event)
      ) {
        return;
      }

      if (!shouldHandleInlineAIEscapeEvent(event, doc, editor, phase)) {
        return;
      }

      if (dismissInlineAI(editor)) {
        event.preventDefault();
        event.stopPropagation();
      }
    };

    view.addEventListener('keydown', onKeyDown, true);

    return () => {
      view.removeEventListener('keydown', onKeyDown, true);
    };
  }, [editor, phase]);

  return null;
}

const isTableStructure = (editor: Editor, element: ElementNode) =>
  [TablePlugin, TableRowPlugin, TableCellPlugin].some(
    (plugin) =>
      hasPlugin(editor, plugin) &&
      element.type === pluginElementType(editor, plugin)
  );

/**
 * The anchored block hosts the draft preview and the menu while inline AI is
 * open, so both sit in document flow and push the blocks below down instead
 * of covering them. Table rows and cells cannot take a wrapper element.
 */
export const hostsInlineAI = ({
  editor,
  element,
  key,
}: Readonly<{ editor: Editor; element: ElementNode; key?: NodeKey }>) => {
  const state = getAIState(editor);

  if (!state.anchorKey) return false;
  if (key !== undefined && key !== state.anchorKey) return false;
  if (
    key === undefined &&
    elementOf(editor, state.anchorKey)?.node !== element
  ) {
    return false;
  }
  if (hasDetachedDraft(state)) return true;

  return state.isOpen && !isTableStructure(editor, element);
};

export const aiPresentationFacet =
  defineFacet<readonly Plugin[]>('aiPresentation');

export type InlineAIKitComponents = Readonly<{
  ChatEditor: React.ComponentType<{
    presentation?: readonly Plugin[];
  }>;
  Integration: React.ComponentType<SlotProps>;
  LoadingBar: React.ComponentType;
  Menu: React.ComponentType;
  MenuHost: React.ComponentType<{
    element?: ElementNode;
    nodeKey?: NodeKey;
  }>;
}>;

const TABLE_AI_BUTTON_CLASS =
  "inline-flex h-10 min-h-10 shrink-0 cursor-pointer touch-manipulation items-center justify-center gap-1.5 rounded-md bg-transparent px-2 text-[13px] font-medium whitespace-nowrap text-foreground transition-[color,box-shadow] outline-none hover:bg-muted hover:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 md:h-7 md:min-h-0 pointer-coarse:h-10 pointer-coarse:min-h-10 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4";

function TableAIToolbarButton({
  getSelectedCellKeys,
  tableNodeKey,
}: Readonly<{
  getSelectedCellKeys: (current: Editor) => readonly NodeKey[];
  tableNodeKey: NodeKey;
}>) {
  const editor = useEditor();
  const guard = useEditorActionGuard();
  const aiKeys = hasPlugin(editor, AIPlugin)
    ? pluginShortcuts(editor, AIPlugin).find(
        (shortcut) => shortcut.name === 'show'
      )?.keys
    : undefined;
  const aiShortcut = useFormatShortcut()(aiKeys);
  const overlayButtonProps = useToolbarOverlayButtonProps({ disabled: false });
  const show = useEditorSelector(
    (current) => {
      if (current.readOnly || !hasPlugin(current, AIPlugin)) {
        return false;
      }

      if (getSelectedCellKeys(current).length < 2) return false;

      const selection = selectionOf(current);
      if (selection?.kind === 'node' && selection.keys.includes(tableNodeKey)) {
        return false;
      }

      return true;
    },
    { dependsOn: ['configuration', 'selection'] }
  );

  if (!show) return null;

  const tooltip = aiShortcut ? `Ask AI (${aiShortcut.label})` : 'Ask AI';

  return (
    <button
      aria-keyshortcuts={aiShortcut?.ariaKeyShortcuts}
      aria-label="Ask AI"
      className={cn(TABLE_AI_BUTTON_CLASS, TOOLBAR_DISABLED_CLASS)}
      data-slot="ai-toolbar-button"
      title={tooltip}
      type="button"
      onClick={() => {
        if (editor.readOnly || (guard && !guard('ai'))) return;

        focusEditor(editor);
        aiOpen(editor, resolveInlineAIAnchorKey(editor));
      }}
      {...overlayButtonProps}
    >
      <AIToolbarIcon />
      Ask AI
    </button>
  );
}

/**
 * Shared inline AI kit constructor used by both eager (`AIKit` / `createAIKit`)
 * and lazy (`createLazyAIKit`) entries so presentation, anchoring, keymaps,
 * preview chrome, and Escape ownership never diverge.
 */
export function createInlineAIKit(
  options: Readonly<{
    components: InlineAIKitComponents;
    presentation?: readonly Plugin[];
    suspense?: boolean;
  }>
) {
  const { ChatEditor, Integration, LoadingBar, Menu, MenuHost } =
    options.components;
  const lazySlots = options.suspense === true;

  function AIInlinePreviewWidget({ widget }: WidgetProps) {
    const editor = useEditor();
    const anchorKey = widget.slice('ai-inline-preview:'.length) as NodeKey;
    const resolvedPresentation = facet(editor, aiPresentationFacet).at(-1);
    const hasDraft = usePluginStore(AIPlugin, hasDetachedDraft);
    const showChanges = useInlineAIUIState(
      editor,
      (state) => state.showChanges
    );
    const hasSource = useInlineAIUIState(
      editor,
      (state) => state.sourceText.length > 0
    );
    const turnCount = useInlineAIUIState(editor, (state) => state.turnCount);
    const rewrites = React.use(InlineAIChatContext)?.intent === 'edit';

    const chatEditorNode = <ChatEditor presentation={resolvedPresentation} />;
    const menuHostNode = <MenuHost nodeKey={anchorKey} />;

    return (
      <div data-editor-ai-preview-wrapper="">
        {hasDraft && rewrites && (
          <div
            className="mt-1.5 mb-1 flex items-center justify-between gap-2 select-none"
            contentEditable={false}
            data-editor-ai-preview-label=""
            data-editor-ai-surface=""
            data-editor-keep-selection-visible=""
          >
            <span className="truncate text-xs text-muted-foreground">
              {turnCount > 1
                ? `Refined draft · Turn ${turnCount}`
                : 'Replaces selected text'}
            </span>
            {hasSource && (
              <button
                aria-pressed={showChanges}
                className={cn(
                  'extend-touch-target h-6 shrink-0 rounded-full border px-2.5 text-xs transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
                  showChanges
                    ? 'border-border bg-secondary font-medium text-foreground'
                    : 'border-border/80 bg-muted/60 text-muted-foreground hover:bg-muted hover:text-foreground'
                )}
                data-slot="ai-show-changes"
                onClick={() => toggleInlineAIShowChanges(editor)}
                onMouseDown={(event) => event.preventDefault()}
                type="button"
              >
                {showChanges ? 'Hide changes' : 'Show changes'}
              </button>
            )}
          </div>
        )}
        {hasDraft && (
          <div
            contentEditable={false}
            data-editor-ai-preview=""
            data-editor-ai-surface=""
            data-editor-keep-selection-visible=""
          >
            {lazySlots ? (
              <React.Suspense fallback={null}>{chatEditorNode}</React.Suspense>
            ) : (
              chatEditorNode
            )}
          </div>
        )}
        {lazySlots ? (
          // Keep the non-editable boundary synchronous outside Suspense so
          // Plate's DOM integrity observer ignores the lazy AIMenuHost insertion.
          <div contentEditable={false}>
            <React.Suspense fallback={null}>{menuHostNode}</React.Suspense>
          </div>
        ) : (
          menuHostNode
        )}
      </div>
    );
  }

  const inlineAIExtensions = [
    AIPlugin.configure({
      access: 'edit',
      authorId: 'ai',
      lens: aiVisibilityLens,
    }),
    widgetView({
      component: AIInlinePreviewWidget,
      name: 'ai-inline-preview',
    }),
    decoration({
      pluginKey: AIPlugin.key,
      nodes: (state, { editor }) => {
        const aiState = getAIState(editor);
        const { anchorKey } = aiState;
        const draft = hasDetachedDraft(aiState);
        if (!anchorKey || (!aiState.isOpen && !draft)) return [];

        const anchorBlock = elementOf(state, anchorKey);
        if (!anchorBlock) return [];

        const out: Array<readonly [NodeKey, DOMPart]> = [
          [
            anchorKey,
            {
              attrs: draft
                ? { 'data-editor-ai-preview-anchor': '' }
                : { 'data-editor-ai-menu-anchor': '' },
              kind: 'node',
            },
          ],
        ];

        if (
          draft ||
          (aiState.isOpen && !isTableStructure(editor, anchorBlock.node))
        ) {
          const topBlock = state.doc
            .blocks(span(anchorBlock.at, anchorBlock.at + 1, anchorBlock.root))
            .find(
              ({ pos, size }) =>
                pos <= anchorBlock.at && anchorBlock.at < pos + size
            );
          if (topBlock) {
            out.push([
              topBlock.key,
              {
                at: 1,
                block: true,
                key: `ai-inline-preview:${anchorKey}`,
                kind: 'widget',
              },
            ]);
          }
        }

        return out;
      },
      observe: ({ editor, refresh }) =>
        getPluginStore(editor, AIPlugin).subscribe(() => refresh([])),
    }),
    slotView('afterEditable', () => <LoadingBar />),
    slotView('afterEditable', () => <Menu />),
    slotView('wrapRoot', Integration),
    provide(contributionFacet, {
      id: 'table.toolbar',
      pluginKey: AIPlugin.key,
      value: {
        kind: 'ai',
        render: (ctx: {
          readonly disabled?: boolean;
          readonly getSelectedCellKeys?: (
            current: Editor
          ) => readonly NodeKey[];
          readonly readOnly?: boolean;
          readonly tableKey: NodeKey;
        }) =>
          ctx.disabled || ctx.readOnly || !ctx.getSelectedCellKeys ? null : (
            <TableAIToolbarButton
              getSelectedCellKeys={ctx.getSelectedCellKeys}
              tableNodeKey={ctx.tableKey}
            />
          ),
      },
    }),
    keymap(AIPlugin.key, {
      show: {
        handler: ({ editor }) => {
          aiOpen(editor, resolveInlineAIAnchorKey(editor));
        },
        keys: 'mod+j',
      },
      space: {
        handler: ({ editor }) => {
          if (editor.readOnly) return false;

          const selection = selectionOf(editor);
          const range = rangeOf(selection);

          if (!range || !isCollapsed(range)) return false;

          const block = blockOf(editor);

          if (!block) return false;

          if (
            !hasPlugin(editor, ParagraphPlugin) ||
            block.node.type !== pluginElementType(editor, ParagraphPlugin) ||
            textOf(editor, block.key).length > 0
          ) {
            return false;
          }

          aiOpen(editor, resolveInlineAIAnchorKey(editor));

          return true;
        },
        keys: 'space',
      },
      stop: {
        handler: ({ editor }) => dismissInlineAI(editor),
        keys: 'escape',
      },
    }),
  ] as const;

  if (options.presentation === undefined) {
    return inlineAIExtensions;
  }

  return [
    ...inlineAIExtensions,
    provide(aiPresentationFacet, options.presentation),
  ] as const;
}
