'use client';

import { cn } from 'cn';
import {
  type BasePluginInput,
  ParagraphPlugin,
  defineFacet,
  type ElementNode,
  facet,
  focusEditor,
  getEditableElement,
  hasPlugin,
  keymap,
  type NodeKey,
  nodesBlock,
  nodesGet,
  nodesIsEmpty,
  pluginElementType,
  pluginShortcuts,
  provide,
  rangeIsCollapsed,
  selectionGet,
  selectionNodeEntries,
  slotFacet,
} from 'platejs';
import {
  type AIPluginState,
  AIPlugin,
  aiHide,
  aiShow,
  aiStop,
  aiToggleShowChanges,
  getAIOwnerEditor,
  getAIPluginState,
} from 'platejs/ai/react';
import { isComposingKeyEvent } from 'platejs/dom';
import {
  type Editor,
  nodeViews,
  provideViewFeature,
  reactRenderFacet,
  useEditor,
  useEditorSelector,
  useIsomorphicLayoutEffect,
  usePluginStore,
  withReactExtensions,
  type WrapRootProps,
} from 'platejs/react';
import { TableCellPlugin, TablePlugin, TableRowPlugin } from 'platejs/table';
import * as React from 'react';

import { useFormatShortcut } from '@/registry/hooks/use-shortcut-props';

import {
  AIToolbarIcon,
  type InlineAIChat,
  InlineAIChatContext,
} from './ai-toolbar-button';
import { useEditorActionGuard } from './editor-action-guard';
import {
  TOOLBAR_DISABLED_CLASS,
  useToolbarOverlayButtonProps,
} from './toolbar-overlay';

/** Explicit inline AI interaction phase governing Escape and dismissal behavior. */
export type InlineAIPhase =
  | 'closed'
  | 'error'
  | 'prompt'
  | 'reviewing'
  | 'streaming';

type InlineAIControllerEntry = {
  chat: InlineAIChat | null;
  onClose: (() => void) | null;
};

const inlineAIControllers = new WeakMap<Editor, InlineAIControllerEntry>();

const getInlineAIController = (editor: Editor): InlineAIControllerEntry => {
  const owner = getAIOwnerEditor(editor);
  let entry = inlineAIControllers.get(owner);

  if (!entry) {
    entry = { chat: null, onClose: null };
    inlineAIControllers.set(owner, entry);
  }

  return entry;
};

/** Registers the open AI menu's local state cleanup on the owner editor's close path. */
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
  state: Pick<AIPluginState, 'draftNodes' | 'mode'>
) => state.mode === 'detached' && state.draftNodes.length > 0;

export const isAiActive = (
  state: Pick<AIPluginState, 'draftNodes' | 'mode' | 'open' | 'status'>
) => state.open || state.status === 'streaming' || hasDetachedDraft(state);

const resolveStoreAIPhase = (
  state: Pick<
    AIPluginState,
    'changeId' | 'draftNodes' | 'error' | 'mode' | 'open' | 'status'
  >
): InlineAIPhase => {
  if (state.status === 'streaming') return 'streaming';
  if (hasDetachedDraft(state)) return 'reviewing';
  if (!state.open) return 'closed';
  if (
    state.status === 'reviewing' ||
    (state.mode === 'suggestion' && state.changeId !== null)
  ) {
    return 'reviewing';
  }
  if (state.error !== null) return 'error';

  return 'prompt';
};

/** Computes the active inline AI phase from plugin state and live chat state. */
export const resolveInlineAIPhase = (
  state: Pick<
    AIPluginState,
    'changeId' | 'draftNodes' | 'error' | 'mode' | 'open' | 'status'
  >,
  chat: InlineAIChat | null
): InlineAIPhase => {
  if (
    state.status === 'streaming' ||
    chat?.status === 'submitted' ||
    chat?.status === 'streaming' ||
    chat?.ask?.status === 'streaming'
  ) {
    return 'streaming';
  }
  if (state.open && chat?.ask?.status === 'done') return 'reviewing';

  return resolveStoreAIPhase(state);
};

/** Single close path: hides the session, clears menu state, and optionally returns editor focus. */
export const closeInlineAI = (
  editor: Editor,
  options?: Readonly<{ restoreFocus?: boolean }>
): boolean => {
  const owner = getAIOwnerEditor(editor);

  aiHide(owner);

  if (getAIPluginState(owner).open) return false;

  inlineAIControllers.get(owner)?.onClose?.();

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
  const owner = getAIOwnerEditor(editor);
  const state = getAIPluginState(owner);
  const chat = inlineAIControllers.get(owner)?.chat ?? null;
  const phase = resolveInlineAIPhase(state, chat);

  if (phase === 'closed') return false;

  if (phase === 'streaming') {
    if (chat) {
      chat.stop();
    } else {
      aiStop(owner);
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
  const storePhase = usePluginStore(AIPlugin, resolveStoreAIPhase);
  const open = usePluginStore(AIPlugin, (s) => s.open);
  const phase: InlineAIPhase =
    storePhase === 'streaming' ||
    chat?.status === 'submitted' ||
    chat?.status === 'streaming' ||
    chat?.ask?.status === 'streaming'
      ? 'streaming'
      : open && chat?.ask?.status === 'done'
        ? 'reviewing'
        : storePhase;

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
}: Readonly<{ editor: Editor; element: ElementNode }>) => {
  const state = getAIPluginState(editor);

  if (!state.anchorKey || editor.key(element) !== state.anchorKey) {
    return false;
  }
  if (hasDetachedDraft(state)) return true;

  return state.open && !isTableStructure(editor, element);
};

export const aiPresentationFacet =
  defineFacet<readonly BasePluginInput[]>('aiPresentation');

export type InlineAIKitComponents = Readonly<{
  ChatEditor: React.ComponentType<{
    presentation?: readonly BasePluginInput[];
  }>;
  Integration: React.ComponentType<WrapRootProps>;
  LoadingBar: React.ComponentType;
  Menu: React.ComponentType;
  MenuHost: React.ComponentType<{ element: ElementNode }>;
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
    ? pluginShortcuts(editor, AIPlugin).show?.keys
    : undefined;
  const aiShortcut = useFormatShortcut()(aiKeys);
  const overlayButtonProps = useToolbarOverlayButtonProps({ disabled: false });
  const show = useEditorSelector(
    (current) => {
      if (current.state.readOnly || !hasPlugin(current, AIPlugin)) {
        return false;
      }

      if (getSelectedCellKeys(current).length < 2) return false;

      return !selectionNodeEntries(current).some(
        ([node]) => current.key(node) === tableNodeKey
      );
    },
    { dependsOn: ['configuration', 'selection', 'readOnly'] }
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
        if (editor.state.readOnly || (guard && !guard('ai'))) return;

        focusEditor(editor, { preventScroll: true });
        aiShow(editor);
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
    presentation?: readonly BasePluginInput[];
    suspense?: boolean;
  }>
) {
  const { ChatEditor, Integration, LoadingBar, Menu, MenuHost } =
    options.components;
  const lazySlots = options.suspense === true;

  function AIInlinePreview({
    children,
    element,
    presentation,
  }: {
    children: React.ReactNode;
    element: ElementNode;
    presentation?: readonly BasePluginInput[];
  }) {
    const editor = useEditor();
    const resolvedPresentation =
      presentation ?? facet(editor, aiPresentationFacet).at(-1);
    const hasDraft = usePluginStore(AIPlugin, hasDetachedDraft);
    const showChanges = usePluginStore(AIPlugin, 'showChanges');
    const hasSource = usePluginStore(
      AIPlugin,
      (state) => state.sourceText.length > 0
    );
    const turnCount = usePluginStore(AIPlugin, 'turnCount');
    const rewrites = React.use(InlineAIChatContext)?.intent === 'edit';
    const replacesEmptyParagraph = useEditorSelector((current) => {
      const paragraph = nodesGet(current, element, {
        type: pluginElementType(current, ParagraphPlugin),
      });

      return !!paragraph && nodesIsEmpty(current, paragraph[0]);
    });

    const chatEditorNode = <ChatEditor presentation={resolvedPresentation} />;
    const menuHostNode = <MenuHost element={element} />;

    return (
      <div data-editor-ai-preview-wrapper="">
        <div hidden={hasDraft && replacesEmptyParagraph}>{children}</div>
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
                onClick={() => aiToggleShowChanges(editor)}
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

  const InlineAIPlugin = withReactExtensions(AIPlugin, () => [
    provideViewFeature(nodeViews()),
    provide(reactRenderFacet, {
      pluginKey: AIPlugin.key,
      render: {
        // Publishing an attribute on the anchor re-renders it, so `wrapNode`
        // matches again when the menu opens, a draft lands, or both close.
        useViewElementAttributes: () => {
          const draft = usePluginStore(AIPlugin, hasDetachedDraft);
          const key = usePluginStore(AIPlugin, (state) =>
            state.open || hasDetachedDraft(state) ? state.anchorKey : null
          );

          if (!key) return [];

          return [
            {
              attributes: draft
                ? { 'data-editor-ai-preview-anchor': '' }
                : { 'data-editor-ai-menu-anchor': '' },
              key,
            },
          ];
        },
      },
      type: AIPlugin.key,
    }),
    provide(slotFacet, {
      component: {
        component: AIInlinePreview,
        match: hostsInlineAI,
      },
      name: 'wrapNode',
      pluginKey: AIPlugin.key,
    }),
    provide(slotFacet, {
      component: LoadingBar,
      name: 'afterContainer',
      pluginKey: AIPlugin.key,
    }),
    provide(slotFacet, {
      component: Menu,
      name: 'caret',
      pluginKey: AIPlugin.key,
    }),
    provide(slotFacet, {
      component: Integration,
      name: 'wrapRoot',
      pluginKey: AIPlugin.key,
    }),
    provide(slotFacet, {
      component: {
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
      name: 'table.toolbar',
      pluginKey: AIPlugin.key,
    }),
    keymap(AIPlugin.key, {
      show: {
        handler: ({ editor }) => {
          aiShow(editor);
        },
        keys: 'mod+j',
      },
      space: {
        handler: ({ editor }) => {
          if (editor.state.readOnly) return false;

          const selection = selectionGet(editor);

          if (!selection || !rangeIsCollapsed(selection)) return false;

          const block = nodesBlock(editor);

          if (!block) return false;

          const [node] = block;
          if (
            !hasPlugin(editor, ParagraphPlugin) ||
            node.type !== pluginElementType(editor, ParagraphPlugin) ||
            !nodesIsEmpty(editor, node)
          ) {
            return false;
          }

          return aiShow(editor);
        },
        keys: 'space',
      },
      stop: {
        handler: ({ editor }) => dismissInlineAI(editor),
        keys: 'escape',
      },
    }),
  ]);

  if (options.presentation === undefined) {
    return [InlineAIPlugin] as const;
  }

  return [
    InlineAIPlugin,
    provide(aiPresentationFacet, options.presentation),
  ] as const;
}
