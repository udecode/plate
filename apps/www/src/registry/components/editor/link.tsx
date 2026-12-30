'use client';

import { flip, offset, useDismiss, useInteractions } from '@floating-ui/react';
import { cva } from 'class-variance-authority';
import { cn } from 'cn';
import {
  ArrowDown,
  BookmarkIcon,
  Check,
  Copy,
  ExternalLink,
  FileText,
  Hash,
  Link,
  Pencil,
  Text,
  Unlink,
} from 'lucide-react';
import {
  blockOf,
  bookmarkList,
  BookmarkPlugin,
  bookmarkSet,
  definePlugin,
  type Editor,
  elementOf,
  ends,
  findAbove,
  getLinkHref,
  getPluginStore,
  hasPlugin,
  isCollapsed,
  isElementNode,
  isValidBookmarkSlug,
  keymap,
  type LinkElement as LinkElementNode,
  linkGetAttributes,
  linkParseDraft,
  LinkPlugin,
  LinkRules,
  linkUnwrap,
  linkUpsert,
  type NodeJSON,
  type NodeKey,
  pluginElementType,
  pluginStoreFacet,
  provide,
  rangeOf,
  selectionOf,
  textOf,
  type Transaction,
} from 'platejs';
import { useActiveAuthored } from 'platejs/authored/react';
import { useActiveCommentIds } from 'platejs/comments/react';
import {
  domEvents,
  focusEditor,
  isComposingKeyEvent,
  isEditorFocused,
  resolveDOMNode,
  resolveWindow,
  scrollEditorIntoView,
} from 'platejs/dom';
import {
  EditorElement,
  nodeView,
  slotView,
  type EditorElementProps,
  type SlotProps,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  usePluginOption,
  usePluginStore,
  useSelectionGeometry,
} from 'platejs/react';
import * as React from 'react';
import { createPortal } from 'react-dom';

import { Button, buttonVariants } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Separator } from '@/components/ui/separator';
import { useYieldFloatingToolbar } from '@/registry/components/editor/toolbar-overlay';
import {
  type UseFloatingRectOptions,
  useFloatingRect,
} from '@/registry/hooks/use-floating-rect';
import { canEditNodeAt, isEditLocked } from '@/registry/lib/edit-guard';
import { inlineSuggestionVariants } from '@/registry/lib/inline-suggestion';
import {
  areAnchorInfosEqual,
  areDocumentAnchorsEqual,
  collectDocumentAnchors,
  decodeLinkUrl,
  deriveUniqueBookmarkSlug,
  encodeHeadingAnchorHref,
  isDurableAnchorId,
  isInternalAnchorHref,
  jumpToInternalAnchor,
  type PendingBookmarkAnchor,
  resolveAnchorInfo,
} from '@/registry/lib/link-anchors';

const nodeText = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(nodeText).join('') : node.text;

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? React.useLayoutEffect : React.useEffect;

function useComposedRef<T>(
  refA?: React.Ref<T>,
  refB?: React.Ref<T>,
  refC?: React.Ref<T>
): React.RefCallback<T> {
  return React.useCallback(
    (node: T | null) => {
      for (const ref of [refA, refB, refC]) {
        if (!ref) continue;
        if (typeof ref === 'function') ref(node);
        else ref.current = node;
      }
    },
    [refA, refB, refC]
  );
}

export function LinkElement(props: EditorElementProps) {
  const readOnly = useEditorReadOnly();
  const onNavigate = useLinkNavigation();
  const attributes = usePluginStore(LinkPlugin, () =>
    linkGetAttributes(props.editor, props.element)
  );

  return (
    <EditorElement
      {...props}
      {...attributes}
      as="a"
      className={cn(
        'font-medium text-foreground underline decoration-foreground/40 underline-offset-4 transition-colors hover:decoration-foreground',
        inlineSuggestionVariants({ on: 'text' })
      )}
      onClick={(event: React.MouseEvent<HTMLAnchorElement>) => {
        if (event.button !== 0 || !attributes.href) {
          return;
        }

        if (readOnly) {
          if (
            !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
          ) {
            if (
              isInternalAnchorHref(attributes.href) &&
              jumpToInternalAnchor(props.editor, attributes.href)
            ) {
              event.preventDefault();
              return;
            }
            if (onNavigate?.(attributes.href, event) === true) {
              event.preventDefault();
            }
          }

          return;
        }

        if (!(event.metaKey || event.ctrlKey)) {
          if (
            hasLinkForm(props.editor) &&
            getPluginStore(props.editor, linkUiPlugin).get('ui').kind ===
              'closed'
          ) {
            getPluginStore(props.editor, linkUiPlugin).set({
              ui: { editorId: props.editor.id, kind: 'view' },
            });
          }

          return;
        }

        event.preventDefault();
        if (isInternalAnchorHref(attributes.href)) {
          jumpToInternalAnchor(props.editor, attributes.href);
          return;
        }
        (resolveWindow(props.editor) ?? window).open(
          attributes.href,
          '_blank',
          'noopener,noreferrer'
        );
      }}
      onMouseOver={(event: React.MouseEvent<HTMLAnchorElement>) => {
        event.stopPropagation();
      }}
    >
      {props.children}
    </EditorElement>
  );
}

const popoverVariants = cva(
  'cn-popover-content z-50 w-auto rounded-xl border border-border/80 p-1 shadow-[0_12px_28px_-6px_rgba(0,0,0,0.12),0_2px_6px_-1px_rgba(0,0,0,0.06)] outline-hidden transition-none dark:shadow-[0_12px_28px_-6px_rgba(0,0,0,0.45)] print:hidden'
);

export type LinkSuggestion = {
  id: string;
  title: string;
  url: string;
  icon?: string;
};

const LinkSuggestionsContext = React.createContext<
  ((query: string) => readonly LinkSuggestion[]) | null
>(null);

/**
 * Offers pages under the link input. `search('')` returns recent pages; any
 * other query returns matches.
 */
export function LinkSuggestionsProvider({
  children,
  search,
}: {
  children: React.ReactNode;
  search: (query: string) => readonly LinkSuggestion[];
}) {
  return (
    <LinkSuggestionsContext.Provider value={search}>
      {children}
    </LinkSuggestionsContext.Provider>
  );
}

export function useLinkSuggestions() {
  return React.useContext(LinkSuggestionsContext);
}

export type LinkNavigateHandler = (
  href: string,
  event: React.MouseEvent<HTMLAnchorElement>
) => boolean | void;

const LinkNavigationContext = React.createContext<LinkNavigateHandler | null>(
  null
);

/**
 * Intercepts plain primary clicks on links (in read-only editor text and the
 * floating link toolbar) so host apps can route internal URLs via their SPA
 * router. Return `true` when the click was handled.
 */
export function LinkNavigationProvider({
  children,
  onNavigate,
}: {
  children: React.ReactNode;
  onNavigate: LinkNavigateHandler;
}) {
  return (
    <LinkNavigationContext.Provider value={onNavigate}>
      {children}
    </LinkNavigationContext.Provider>
  );
}

export function useLinkNavigation() {
  return React.useContext(LinkNavigationContext);
}

type FloatingLinkState =
  | { kind: 'closed' }
  | { editorId: string; kind: 'view' }
  | {
      editorId: string;
      error: string | null;
      initialTarget: string | undefined;
      initialText: string;
      initialUrl: string;
      kind: 'form';
      linkKey: NodeKey | null;
      linkRoot: string | undefined;
      mode: 'edit' | 'insert';
      newTab: boolean;
      newTabDirty: boolean;
      openId: number;
      text: string;
      url: string;
      urlDirty: boolean;
    };

let nextFormOpenId = 0;

const initialLinkState: { ui: FloatingLinkState } = { ui: { kind: 'closed' } };

const EMPTY_LINK = 'Enter a link.';
const INVALID_LINK = 'Enter a valid link, such as example.com.';
const REFUSED_LINK = 'This link type is not allowed.';
const LOCKED_LINK = 'This link can no longer be edited.';

class PendingBookmarkRollbackError extends Error {
  constructor() {
    super('pending-bookmark-rollback');
    this.name = 'PendingBookmarkRollbackError';
  }
}

const draftErrorMessage = (reason: 'disallowed' | 'empty' | 'invalid') => {
  if (reason === 'empty') return EMPTY_LINK;
  if (reason === 'disallowed') return REFUSED_LINK;

  return INVALID_LINK;
};

const linkFloatingOptions = {
  avoidKeyboard: true,
  boundary: 'canvas',
  middleware: [
    offset(8),
    flip({
      fallbackPlacements: ['top-end', 'bottom-start', 'bottom-end'],
      padding: 12,
    }),
  ],
  placement: 'top-start',
  strategy: 'fixed',
} satisfies UseFloatingRectOptions;

export { decodeLinkUrl };

export const linkPlugin = LinkPlugin;

const linkUiPluginBase = definePlugin({
  key: 'link-ui',
  build: () => [
    provide(pluginStoreFacet, {
      initialState: initialLinkState,
      key: 'link-ui',
    }),
    domEvents({
      focus: ({ editor }) => {
        closeLinkForm(editor);
      },
    }),
    keymap(LinkPlugin.key, {
      dismiss: {
        keys: 'escape',
        handler: ({ editor }) => {
          if (
            !hasLinkForm(editor) ||
            getPluginStore(editor, linkUiPlugin).get('ui').kind === 'closed'
          ) {
            return false;
          }
          hideLinkToolbar(editor);
          return true;
        },
      },
      trigger: {
        keys: 'mod+k',
        handler: ({ editor: current }) => triggerLink(current),
      },
    }),
  ],
});

export const linkUiPlugin = linkUiPluginBase as typeof linkUiPluginBase & {
  readonly __store?: { ui: FloatingLinkState };
};

/** Whether the editor has the full floating link form installed (not bare `LinkPlugin`). */
export function hasLinkForm(editor: Editor): boolean {
  return (
    hasPlugin(editor, linkUiPlugin) &&
    getPluginStore(editor, linkUiPlugin).get('ui') !== undefined
  );
}

/**
 * Whether the link at `at` takes edits: its block is not locked and, in
 * a reviewed document, the link outlives its pending changes.
 */
export function canEditLink(
  editor: Editor,
  at: NodeKey,
  root?: string
): boolean {
  return canEditNodeAt(editor, at, {
    root,
    type: pluginElementType(editor, LinkPlugin),
  });
}

const findLinkAbove = (
  editor: Editor,
  at: NonNullable<ReturnType<typeof rangeOf>>
) => {
  const linkType = pluginElementType(editor, LinkPlugin);
  const anchorLink = findAbove(
    editor,
    (node) => node.type === linkType,
    at.anchor
  );
  if (!anchorLink) return null;
  if (isCollapsed(at)) return anchorLink;
  const focusLink = findAbove(
    editor,
    (node) => node.type === linkType,
    at.focus
  );
  return focusLink?.key === anchorLink.key ? anchorLink : null;
};

/** Closes the form, back to the link actions when the caret is in a link. */
export function closeLinkForm(editor: Editor): boolean {
  if (!hasLinkForm(editor)) return false;

  const store = getPluginStore(editor, linkUiPlugin);
  const ui = store.get('ui');

  if (ui.kind !== 'form') return false;

  const range = rangeOf(selectionOf(editor));
  const inLink =
    !!range && isCollapsed(range) && !!findLinkAbove(editor, range);

  store.set({
    ui: inLink ? { editorId: ui.editorId, kind: 'view' } : { kind: 'closed' },
  });

  return true;
}

export function hideLinkToolbar(editor: Editor): void {
  if (!hasLinkForm(editor)) return;

  getPluginStore(editor, linkUiPlugin).set({ ui: { kind: 'closed' } });
}

export function submitLinkForm(
  editor: Editor,
  { pendingBookmark }: { pendingBookmark?: PendingBookmarkAnchor } = {}
): boolean | undefined {
  if (!hasLinkForm(editor)) return undefined;

  const store = getPluginStore(editor, linkUiPlugin);
  const ui = store.get('ui');

  if (ui.kind !== 'form' || editor.readOnly) {
    return undefined;
  }

  // Saves the draft and returns why it could not, or null once saved.
  const save = (): string | null => {
    const linkType = pluginElementType(editor, LinkPlugin);

    if (pendingBookmark) {
      const isInsert = ui.mode === 'insert';

      if (isInsert) {
        const range = rangeOf(selectionOf(editor));
        if (!range || isEditLocked(editor, range)) {
          return LOCKED_LINK;
        }
      } else {
        const editBlock =
          ui.linkKey === null ? null : elementOf(editor, ui.linkKey);

        if (
          !editBlock ||
          editBlock.node.type !== linkType ||
          !canEditLink(editor, editBlock.key, ui.linkRoot)
        ) {
          return LOCKED_LINK;
        }
      }

      try {
        const outcome = editor.updateResult(
          (tx: Transaction): string | null => {
            const headingBlock = elementOf(tx, pendingBookmark.key);

            if (!headingBlock) {
              return LOCKED_LINK;
            }

            const headingNode = headingBlock.node;
            let resolvedUrl: string;
            let slugToMint: string | undefined;

            if (isValidBookmarkSlug(headingNode.bookmark)) {
              resolvedUrl = `#${headingNode.bookmark}`;
            } else if (isDurableAnchorId(headingNode.id)) {
              resolvedUrl = encodeHeadingAnchorHref(headingNode.id);
            } else {
              if (!hasPlugin(editor, BookmarkPlugin)) return LOCKED_LINK;

              const existing = bookmarkList(
                editor,
                pendingBookmark.root
                  ? { root: pendingBookmark.root }
                  : undefined
              ).map((item) => item.slug);

              slugToMint = deriveUniqueBookmarkSlug(
                pendingBookmark.title,
                existing
              );
              resolvedUrl = `#${slugToMint}`;
            }

            if (isInsert) {
              const inserted = linkUpsert(tx, {
                text: ui.text,
                url: resolvedUrl,
                ...(ui.newTab ? { target: '_blank' } : {}),
              });

              if (!inserted) return REFUSED_LINK;
            } else {
              const editBlock =
                ui.linkKey === null ? null : elementOf(tx, ui.linkKey);

              if (!editBlock || editBlock.node.type !== linkType) {
                return LOCKED_LINK;
              }

              const liveLink = editBlock.node as LinkElementNode;
              const updated = linkUpsert(tx, {
                at: editBlock.key,
                text: ui.text,
                url: resolvedUrl,
                ...(ui.newTabDirty
                  ? { target: ui.newTab ? '_blank' : null }
                  : {}),
              });

              if (!updated && resolvedUrl !== liveLink.url) {
                return REFUSED_LINK;
              }
            }

            if (slugToMint !== undefined) {
              const minted = bookmarkSet(tx, slugToMint, {
                at: pendingBookmark.key,
              });

              if (!minted) {
                throw new PendingBookmarkRollbackError();
              }
            }

            return null;
          }
        );

        if (outcome.status === 'refused') return REFUSED_LINK;

        return outcome.value;
      } catch (error) {
        if (error instanceof PendingBookmarkRollbackError) {
          return LOCKED_LINK;
        }
        throw error;
      }
    }

    if (ui.mode === 'insert') {
      const parsed = linkParseDraft(editor, ui.url);

      if (!parsed.ok) return draftErrorMessage(parsed.reason);

      const range = rangeOf(selectionOf(editor));
      if (!range || isEditLocked(editor, range)) {
        return LOCKED_LINK;
      }

      return linkUpsert(editor, {
        text: ui.text,
        url: parsed.url,
        ...(ui.newTab ? { target: '_blank' } : {}),
      })
        ? null
        : REFUSED_LINK;
    }

    // The link the form opened on, wherever the selection went since.
    const editBlock =
      ui.linkKey === null ? null : elementOf(editor, ui.linkKey);

    if (
      !editBlock ||
      editBlock.node.type !== linkType ||
      !canEditLink(editor, editBlock.key, ui.linkRoot)
    ) {
      return LOCKED_LINK;
    }

    const liveLink = editBlock.node as LinkElementNode;

    // A stored link the policy would refuse today still takes a new
    // label or target, as long as its address is left alone.
    const isUneditedUrl =
      !ui.urlDirty ||
      ui.url === liveLink.url ||
      ui.url === decodeLinkUrl(liveLink.url);
    const parsed = isUneditedUrl
      ? ({ ok: true, url: liveLink.url } as const)
      : linkParseDraft(editor, ui.url);

    if (!parsed.ok) return draftErrorMessage(parsed.reason);

    // An unchanged link saves nothing, which is not a refusal.
    const urlMatchesLive = parsed.url === liveLink.url;
    const outcome = editor.updateResult((tx: Transaction) =>
      linkUpsert(tx, {
        at: editBlock.key,
        text: ui.text,
        url: parsed.url,
        ...(ui.newTabDirty ? { target: ui.newTab ? '_blank' : null } : {}),
      })
    );

    if (outcome.status === 'refused') return REFUSED_LINK;

    return outcome.value || urlMatchesLive ? null : REFUSED_LINK;
  };
  const error = save();

  if (error !== null) {
    store.set({ ui: { ...ui, error } });

    return undefined;
  }

  closeLinkForm(editor);
  // Focus in the same task as the tap so a phone keeps its keyboard up.
  focusEditor(editor);

  return true;
}

export function triggerLinkEdit(editor: Editor): boolean | undefined {
  if (!hasLinkForm(editor)) return undefined;

  const store = getPluginStore(editor, linkUiPlugin);
  const range = rangeOf(selectionOf(editor));

  if (!range) return undefined;

  const block = findLinkAbove(editor, range);

  if (!block) return undefined;

  const link = block.node as LinkElementNode;
  const linkRoot = block.root;

  if (!canEditLink(editor, block.key, linkRoot)) return false;

  const linkText = nodeText(link);
  const initialText = linkText === link.url ? '' : linkText;

  nextFormOpenId += 1;
  store.set({
    ui: {
      editorId: editor.id,
      error: null,
      initialTarget: typeof link.target === 'string' ? link.target : undefined,
      initialText,
      initialUrl: link.url,
      kind: 'form',
      linkKey: block.key,
      linkRoot,
      mode: 'edit',
      newTab: link.target === '_blank',
      newTabDirty: false,
      openId: nextFormOpenId,
      text: initialText,
      url: link.url,
      urlDirty: false,
    },
  });

  return true;
}

export function triggerLinkInsert(
  editor: Editor,
  { focused }: { focused?: boolean } = {}
): boolean | undefined {
  if (!hasLinkForm(editor)) return undefined;

  const store = getPluginStore(editor, linkUiPlugin);

  if (!focused || store.get('ui').kind === 'form') return undefined;

  const range = rangeOf(selectionOf(editor));

  if (!range) return undefined;
  const { from, to, root } = ends(range);
  const startBlock = blockOf(editor, { assoc: 1, pos: from, root });
  const endBlock = blockOf(editor, { assoc: -1, pos: to, root });
  if (startBlock && endBlock && startBlock.key !== endBlock.key) {
    return undefined;
  }
  if (isEditLocked(editor, range)) return undefined;
  if (findAbove(editor, 'codeBlock', range.anchor)) return undefined;
  // A selection that already holds links still opens Insert link: the
  // saved link replaces them in one step.
  if (
    !editor.can((tx) => {
      if (!linkUpsert(tx, { url: 'https://example.com' })) {
        tx.refuse('cannot-link');
      }
    })
  ) {
    return undefined;
  }

  const initialText = textOf(editor, range);
  const linkRoot = ends(range).root;

  nextFormOpenId += 1;
  store.set({
    ui: {
      editorId: editor.id,
      error: null,
      initialTarget: undefined,
      initialText,
      initialUrl: '',
      kind: 'form',
      linkKey: null,
      linkRoot,
      mode: 'insert',
      newTab: false,
      newTabDirty: false,
      openId: nextFormOpenId,
      text: initialText,
      url: '',
      urlDirty: false,
    },
  });

  return true;
}

export function unlinkLink(editor: Editor): boolean | undefined {
  if (!hasLinkForm(editor)) return undefined;

  const range = rangeOf(selectionOf(editor));
  const block = range ? findLinkAbove(editor, range) : null;

  if (!block || editor.readOnly) {
    return undefined;
  }

  if (!canEditLink(editor, block.key, block.root)) {
    return undefined;
  }

  linkUnwrap(editor, { at: block.key });
  hideLinkToolbar(editor);
  focusEditor(editor);

  return true;
}

export function triggerLink(
  editor: Editor,
  { focused = isEditorFocused(editor) }: { focused?: boolean } = {}
): boolean {
  if (!hasLinkForm(editor) || editor.readOnly || !focused) return false;

  const opened =
    (triggerLinkEdit(editor) ?? triggerLinkInsert(editor, { focused })) ===
    true;

  if (opened) {
    const focus = rangeOf(selectionOf(editor))?.focus;

    if (focus) {
      void scrollEditorIntoView(editor, focus);
    }
  }

  return opened;
}

const preventFocusLoss = (event: React.MouseEvent) => {
  event.preventDefault();
};

function FloatingLinkInput({
  field,
  ...props
}: React.ComponentProps<typeof Input> & { field: 'text' | 'url' }) {
  const store = getPluginStore(useEditor(), linkUiPlugin);

  return (
    <Input
      className="h-8 border-none bg-transparent px-1.5 py-1 shadow-none focus-visible:ring-transparent aria-invalid:ring-0"
      data-editor-keep-selection-visible
      onChange={(event) => {
        const ui = store.get('ui');

        if (ui.kind !== 'form') return;

        store.set({
          ui:
            field === 'url'
              ? { ...ui, error: null, url: event.target.value, urlDirty: true }
              : { ...ui, text: event.target.value },
        });
      }}
      {...props}
    />
  );
}

export function LinkFloatingToolbar({ mounted }: SlotProps) {
  const editor = useEditor();
  const store = getPluginStore(editor, linkUiPlugin);
  const readOnly = useEditorReadOnly();
  const ui = usePluginStore(linkUiPlugin, 'ui');
  const activeCommentIds = useActiveCommentIds();
  const activeSuggestion = useActiveAuthored();
  const activeSuggestionId = activeSuggestion?.id ?? null;
  const selectedLink = useEditorSelector(
    (innerEditor) => {
      const range = rangeOf(selectionOf(innerEditor));

      if (!range || !isCollapsed(range)) return null;

      const block = findLinkAbove(innerEditor, range);

      if (!block) return null;

      return {
        editable: canEditLink(innerEditor, block.key, block.root),
        key: block.key,
        url: typeof block.node.url === 'string' ? block.node.url : '',
      };
    },
    {
      dependsOn: ['selection', 'document'],
      equalityFn: (left, right) =>
        left === right ||
        (left !== null &&
          right !== null &&
          left.editable === right.editable &&
          left.key === right.key &&
          left.url === right.url),
    }
  );
  const selectedLinkKey = selectedLink?.key ?? null;
  const editableElement = mounted?.host ?? null;
  const editableRef = React.useMemo(
    () => ({ current: editableElement }),
    [editableElement]
  );

  const geometry = useSelectionGeometry({ editableRef });
  const anchorLinkKey =
    ui.kind === 'form'
      ? ui.mode === 'edit'
        ? ui.linkKey
        : null
      : selectedLinkKey;
  const [linkBoundingRect, setLinkBoundingRect] =
    React.useState<DOMRectReadOnly | null>(null);

  useIsomorphicLayoutEffect(() => {
    if (!geometry || anchorLinkKey === null) {
      setLinkBoundingRect(null);
      return;
    }

    const domNode = resolveDOMNode(editor, anchorLinkKey);
    const ownerElement =
      editableElement?.ownerDocument?.defaultView?.Element ?? Element;

    if (!(domNode instanceof ownerElement)) {
      setLinkBoundingRect(null);
      return;
    }

    const firstRect = Array.from(domNode.getClientRects()).find(
      (rect) => rect.width > 0 && rect.height > 0
    );
    const nextRect = firstRect ?? domNode.getBoundingClientRect();

    setLinkBoundingRect(
      nextRect.width === 0 && nextRect.height === 0 ? null : nextRect
    );
  }, [anchorLinkKey, editableElement, editor, geometry]);

  const anchorGeometry =
    geometry && linkBoundingRect
      ? { ...geometry, boundingRect: linkBoundingRect }
      : geometry;
  const ownUi = ui.kind !== 'closed' && ui.editorId === editor.id;
  const formOpen = ownUi && ui.kind === 'form';
  // An open comment or suggestion owns the text, so its link's actions wait.
  const discussing = activeCommentIds.length > 0 || activeSuggestionId !== null;
  const open =
    !readOnly &&
    ownUi &&
    (ui.kind === 'form' || (selectedLinkKey !== null && !discussing));
  useYieldFloatingToolbar(ownUi && !readOnly, {
    mode: formOpen ? 'all' : 'desktop',
  });
  const floating = useFloatingRect(anchorGeometry, {
    anchor: editableElement,
    hideWhenClipped: !formOpen,
    onOpenChange: (nextOpen, event, reason) => {
      if (nextOpen) return;

      const current = store.get('ui');

      if (reason === 'outside-press') {
        const rawTarget = event?.composedPath?.()[0] ?? event?.target;
        const ownerNode =
          editableElement?.ownerDocument?.defaultView?.Node ?? Node;
        const insideEditable =
          !!editableElement &&
          rawTarget instanceof ownerNode &&
          editableElement.contains(rawTarget);

        if (!insideEditable) {
          hideLinkToolbar(editor);
          return;
        }
      }

      if (current.kind === 'form' && current.mode === 'insert') {
        hideLinkToolbar(editor);
        if (reason !== 'outside-press') focusEditor(editor);
        return;
      }

      closeLinkForm(editor);
    },
    open,
    ...linkFloatingOptions,
  });
  const dismiss = useDismiss(floating.context, { escapeKey: false });
  const { getFloatingProps } = useInteractions([dismiss]);
  const floatingRef = useComposedRef(floating.refs.setFloating);
  const floatingElement = floating.elements.floating;

  React.useEffect(() => {
    const current = store.get('ui');

    if (readOnly) {
      if (current.kind !== 'closed' && current.editorId === editor.id) {
        hideLinkToolbar(editor);
      }

      return;
    }
    if (selectedLinkKey !== null) {
      if (current.kind === 'closed') {
        store.set({ ui: { editorId: editor.id, kind: 'view' } });
      }

      return;
    }
    if (current.kind === 'view') hideLinkToolbar(editor);
  }, [editor, readOnly, selectedLinkKey, store]);

  React.useEffect(() => {
    const ownerDocument = floatingElement?.ownerDocument;
    const view = ownerDocument?.defaultView;

    if (!ownerDocument || !view) return undefined;

    let timeout: ReturnType<typeof setTimeout> | undefined;
    const onBlur = () => {
      globalThis.clearTimeout(timeout);
      // Iframe focus does not dispatch an outside pointer event in this document.
      timeout = globalThis.setTimeout(() => {
        let active = ownerDocument.activeElement;

        while (active?.shadowRoot?.activeElement) {
          active = active.shadowRoot.activeElement;
        }
        if (active?.localName === 'iframe') closeLinkForm(editor);
      }, 0);
    };

    view.addEventListener('blur', onBlur);
    return () => {
      view.removeEventListener('blur', onBlur);
      globalThis.clearTimeout(timeout);
    };
  }, [editor, floatingElement]);

  if (!open || !floating.portalRoot) return null;

  return createPortal(
    <div
      ref={floatingRef}
      className={cn(
        popoverVariants(),
        formOpen && 'w-[min(360px,calc(100vw-1rem))] p-0'
      )}
      {...getFloatingProps({
        onBlur: (event: React.FocusEvent<HTMLDivElement>) => {
          const focusLeftForm =
            event.relatedTarget !== null &&
            !event.currentTarget.contains(event.relatedTarget);

          if (focusLeftForm) closeLinkForm(editor);
        },
        onKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => {
          if (
            event.key === 'Tab' &&
            event.shiftKey &&
            ui.kind === 'form' &&
            !isComposingKeyEvent(event)
          ) {
            const focusables = Array.from(
              event.currentTarget.querySelectorAll<HTMLElement>(
                'input:not([disabled]), button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'
              )
            );

            if (focusables[0] === event.target) {
              event.preventDefault();
              event.stopPropagation();
              if (!closeLinkForm(editor)) hideLinkToolbar(editor);
              focusEditor(editor);
              return;
            }
          }
          if (event.key !== 'Escape' || isComposingKeyEvent(event)) return;
          event.preventDefault();
          event.stopPropagation();
          if (!closeLinkForm(editor)) hideLinkToolbar(editor);
          focusEditor(editor);
        },
        style: { ...floating.style, zIndex: 50 },
      })}
    >
      {ui.kind === 'form' ? (
        <LinkForm key={ui.openId} shown={floating.shown && !!geometry} />
      ) : (
        selectedLink && (
          <LinkActions
            key={selectedLink.key}
            editable={selectedLink.editable}
            url={selectedLink.url}
          />
        )
      )}
    </div>,
    floating.portalRoot
  );
}

function splitExternalLinkDisplay(
  href: string,
  fallback: string
): { host: string; path: string | null } {
  try {
    const parsed = new URL(href);

    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      const host = parsed.hostname.replace(/^www\./iu, '');
      const rawPath = `${parsed.pathname}${parsed.search}${parsed.hash}`;

      return {
        host,
        path: rawPath === '/' ? null : decodeLinkUrl(rawPath),
      };
    }
  } catch {
    // Relative or non-HTTP URLs render as a single label.
  }

  return { host: fallback, path: null };
}

function LinkActions({ editable, url }: { editable: boolean; url: string }) {
  const editor = useEditor();
  const allowedSchemes = usePluginOption(LinkPlugin, 'allowedSchemes');
  const onNavigate = useLinkNavigation();
  const [copied, setCopied] = React.useState(false);
  const href = getLinkHref(url, { allowedSchemes });
  const shownUrl = decodeLinkUrl(url);
  const isAnchor = href !== undefined && isInternalAnchorHref(href);
  const externalDisplay =
    href !== undefined && !isAnchor
      ? splitExternalLinkDisplay(href, shownUrl)
      : null;
  const anchorInfo = useEditorSelector(
    (innerEditor) =>
      isAnchor && href ? resolveAnchorInfo(innerEditor, href, shownUrl) : null,
    { dependsOn: ['document'], equalityFn: areAnchorInfosEqual }
  );

  React.useEffect(() => {
    if (!copied) return undefined;

    const timeout = globalThis.setTimeout(() => {
      setCopied(false);
    }, 1500);

    return () => {
      globalThis.clearTimeout(timeout);
    };
  }, [copied]);

  return (
    <div
      className="box-content flex max-w-full items-center gap-0.5 overflow-x-auto"
      data-editor-keep-selection-visible=""
    >
      {href === undefined ? (
        <span
          className="max-w-[240px] truncate px-2 text-sm text-muted-foreground"
          title={shownUrl}
        >
          {shownUrl}
        </span>
      ) : (
        <a
          className={cn(
            buttonVariants({ size: 'sm', variant: 'ghost' }),
            'min-w-0 justify-start rounded-md font-normal text-muted-foreground hover:text-foreground',
            isAnchor ? 'max-w-[300px] gap-1.5 hover:underline' : 'max-w-[240px]'
          )}
          data-slot="link-preview-target"
          href={href}
          rel={isAnchor ? undefined : 'noopener noreferrer'}
          target={isAnchor ? undefined : '_blank'}
          title={shownUrl}
          onClick={(event) => {
            if (
              event.button !== 0 ||
              event.metaKey ||
              event.ctrlKey ||
              event.shiftKey ||
              event.altKey
            ) {
              return;
            }

            if (isAnchor) {
              event.preventDefault();
              jumpToInternalAnchor(editor, href);
              hideLinkToolbar(editor);

              return;
            }

            if (onNavigate?.(href, event) === true) {
              event.preventDefault();
              hideLinkToolbar(editor);
            }
          }}
          onFocus={(event) => {
            event.stopPropagation();
          }}
          onMouseOver={(event) => {
            event.stopPropagation();
          }}
        >
          {isAnchor ? (
            anchorInfo?.isBookmark ? (
              <BookmarkIcon className="size-3.5 shrink-0 fill-current text-blue-600 dark:text-blue-400" />
            ) : (
              <Hash className="size-3.5 shrink-0" />
            )
          ) : (
            <ExternalLink />
          )}
          <span className="sr-only">
            {isAnchor ? 'Jump to anchor: ' : 'Open link in a new tab: '}
          </span>
          {isAnchor ? (
            <>
              <span className="truncate font-medium text-foreground">
                {anchorInfo?.label ?? shownUrl}
              </span>
              {anchorInfo?.slug && (
                <span className="shrink-0 font-mono text-xs text-muted-foreground">
                  {anchorInfo.slug}
                </span>
              )}
              <ArrowDown
                aria-hidden="true"
                className="size-3 shrink-0 text-muted-foreground"
              />
            </>
          ) : (
            <span className="flex min-w-0 items-baseline">
              <span className="shrink-0 font-medium text-foreground">
                {externalDisplay?.host ?? shownUrl}
              </span>
              {externalDisplay?.path && (
                <span className="truncate text-muted-foreground">
                  {externalDisplay.path}
                </span>
              )}
            </span>
          )}
        </a>
      )}

      <Separator className="mx-0.5 h-4" orientation="vertical" />

      <Button
        aria-label="Copy link"
        className="rounded-md text-muted-foreground hover:text-foreground"
        size="icon-sm"
        type="button"
        variant="ghost"
        onClick={() => {
          void navigator.clipboard?.writeText(url).then(
            () => {
              setCopied(true);
            },
            () => {
              setCopied(false);
            }
          );
        }}
        onMouseDown={preventFocusLoss}
      >
        {copied ? <Check /> : <Copy />}
      </Button>
      <span className="sr-only" role="status">
        {copied ? 'Link copied' : ''}
      </span>

      {editable && (
        <>
          <Button
            aria-label="Edit link"
            className="rounded-md text-muted-foreground hover:text-foreground"
            size="sm"
            type="button"
            variant="ghost"
            onClick={() => {
              triggerLinkEdit(editor);
            }}
          >
            <Pencil />
            Edit
          </Button>
          <Button
            aria-label="Remove link"
            className="rounded-md text-muted-foreground hover:text-foreground"
            size="icon-sm"
            type="button"
            variant="ghost"
            onClick={() => {
              unlinkLink(editor);
            }}
            onMouseDown={preventFocusLoss}
          >
            <Unlink />
          </Button>
        </>
      )}
    </div>
  );
}

function LinkForm({ shown }: { shown: boolean }) {
  const editor = useEditor();
  const store = getPluginStore(editor, linkUiPlugin);
  const ui = usePluginStore(linkUiPlugin, 'ui');
  const errorId = React.useId();
  const listId = React.useId();
  const urlInputRef = React.useRef<HTMLInputElement>(null);
  const search = useLinkSuggestions();
  const query = ui.kind === 'form' && ui.urlDirty ? ui.url.trim() : '';
  const pageSuggestions = React.useMemo(
    () => search?.(query).slice(0, 8) ?? [],
    [query, search]
  );
  const allAnchors = useEditorSelector(
    (innerEditor) =>
      collectDocumentAnchors(
        innerEditor,
        ui.kind === 'form' && ui.linkRoot ? { root: ui.linkRoot } : undefined
      ),
    { dependsOn: ['document'], equalityFn: areDocumentAnchorsEqual }
  );
  const anchorSuggestions = React.useMemo(() => {
    if (allAnchors.length === 0) return [];

    const normalizedQuery = query.replace(/^#/, '').trim().toLowerCase();

    if (!normalizedQuery) return allAnchors.slice(0, 8);

    return allAnchors
      .filter(
        (item) =>
          item.title.toLowerCase().includes(normalizedQuery) ||
          Boolean(item.url?.toLowerCase().includes(normalizedQuery)) ||
          Boolean(item.subtitle?.toLowerCase().includes(normalizedQuery))
      )
      .slice(0, 8);
  }, [allAnchors, query]);
  const combinedSuggestions = React.useMemo(
    () => [
      ...pageSuggestions.map((item) => ({
        group: 'page' as const,
        id: item.id,
        item,
      })),
      ...anchorSuggestions.map((item) => ({
        group: 'anchor' as const,
        id: item.id,
        item,
      })),
    ],
    [anchorSuggestions, pageSuggestions]
  );
  const hasAnySuggestions = combinedSuggestions.length > 0;
  const hasPicker = Boolean(search) || allAnchors.length > 0;
  const [activeOption, setActiveOption] = React.useState({
    index: -1,
    query,
  });
  const activeIndex = activeOption.query === query ? activeOption.index : -1;
  const active =
    activeIndex >= 0 ? combinedSuggestions[activeIndex] : undefined;

  React.useEffect(() => {
    if (shown) urlInputRef.current?.focus({ preventScroll: true });
  }, [shown]);

  if (ui.kind !== 'form') return null;

  const selectSuggestion = (suggestion: {
    isAnchor?: boolean;
    pendingBookmark?: PendingBookmarkAnchor;
    title: string;
    url?: string;
  }) => {
    const current = store.get('ui');

    if (current.kind !== 'form') return;

    store.set({
      ui: {
        ...current,
        error: null,
        ...(suggestion.isAnchor ? { newTab: false, newTabDirty: true } : {}),
        text: current.text || suggestion.title,
        ...(suggestion.url !== undefined ? { url: suggestion.url } : {}),
        urlDirty: true,
      },
    });
    const ok = submitLinkForm(
      editor,
      suggestion.pendingBookmark
        ? { pendingBookmark: suggestion.pendingBookmark }
        : undefined
    );

    if (ok !== true) {
      const after = store.get('ui');

      if (after.kind === 'form') {
        store.set({ ui: { ...current, error: after.error } });
      }
    }
  };

  const onInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter' || isComposingKeyEvent(event)) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    submitLinkForm(editor);
  };

  const onUrlKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (hasAnySuggestions && !isComposingKeyEvent(event)) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const count = combinedSuggestions.length;
        const down = event.key === 'ArrowDown';
        const index =
          activeIndex === -1
            ? down
              ? 0
              : count - 1
            : (activeIndex + (down ? 1 : -1) + count) % count;

        setActiveOption({ index, query });

        return;
      }
      if (event.key === 'Enter' && active) {
        event.preventDefault();
        event.stopPropagation();
        selectSuggestion({
          isAnchor: active.group === 'anchor',
          ...(active.group === 'anchor' && active.item.pendingBookmark
            ? { pendingBookmark: active.item.pendingBookmark }
            : {}),
          title: active.item.title,
          url: active.item.url,
        });

        return;
      }
    }

    onInputKeyDown(event);
  };

  const placeholder = search
    ? 'Paste link or search pages'
    : allAnchors.length > 0
      ? 'Paste link or pick heading/bookmark'
      : 'Paste link';

  return (
    <div className="flex max-h-[var(--floating-available-height,calc(100dvh-2rem))] w-full max-w-full flex-col overflow-y-auto">
      <div className="flex items-center">
        <div
          className={cn(
            'flex items-center ps-2 pe-1 text-muted-foreground',
            ui.error && 'text-destructive'
          )}
        >
          <Link className="size-4" />
        </div>

        <FloatingLinkInput
          ref={urlInputRef}
          aria-activedescendant={active ? `${listId}-${active.id}` : undefined}
          aria-autocomplete={hasPicker ? 'list' : undefined}
          aria-controls={hasAnySuggestions ? listId : undefined}
          aria-describedby={ui.error ? errorId : undefined}
          aria-invalid={Boolean(ui.error)}
          aria-label="Link"
          autoCapitalize="none"
          autoCorrect="off"
          defaultValue={decodeLinkUrl(ui.initialUrl)}
          enterKeyHint="go"
          field="url"
          inputMode="url"
          placeholder={placeholder}
          role={hasPicker ? 'combobox' : undefined}
          spellCheck={false}
          onKeyDown={onUrlKeyDown}
        />
      </div>
      {ui.error && (
        <p
          className="px-2 pb-1 text-xs text-destructive"
          id={errorId}
          role="alert"
        >
          {ui.error}
        </p>
      )}
      <div className="flex items-center border-t">
        <div className="flex items-center ps-2 pe-1 text-muted-foreground">
          <Text className="size-4" />
        </div>
        <FloatingLinkInput
          aria-label="Text to display"
          defaultValue={ui.initialText}
          enterKeyHint="go"
          field="text"
          placeholder="Text to display"
          onKeyDown={onInputKeyDown}
        />
      </div>
      {hasAnySuggestions && (
        <div
          className="flex max-h-[220px] flex-col overflow-y-auto border-t px-1 py-1"
          data-slot="link-suggestions"
          id={listId}
          role="listbox"
          aria-label="Link targets"
        >
          {pageSuggestions.length > 0 && (
            <div>
              <div className="px-1 pt-1 pb-1.5 text-xs font-medium text-muted-foreground select-none">
                {query ? 'Pages' : 'Recents'}
              </div>
              {pageSuggestions.map((suggestion, index) => (
                // oxlint-disable-next-line jsx-a11y/click-events-have-key-events -- Keyboard selection stays on the link input via aria-activedescendant.
                <div
                  key={suggestion.id}
                  aria-selected={index === activeIndex}
                  className="flex h-[30px] shrink-0 cursor-pointer items-center gap-2.5 rounded-md px-1 text-sm hover:bg-accent aria-selected:bg-accent"
                  data-editor-keep-selection-visible=""
                  id={`${listId}-${suggestion.id}`}
                  role="option"
                  tabIndex={-1}
                  onClick={() => selectSuggestion(suggestion)}
                  onMouseDown={preventFocusLoss}
                  onMouseMove={() => setActiveOption({ index, query })}
                >
                  <span
                    aria-hidden="true"
                    className="flex size-4 shrink-0 items-center justify-center text-muted-foreground"
                  >
                    {suggestion.icon ?? <FileText className="size-4" />}
                  </span>
                  <span className="truncate">{suggestion.title}</span>
                </div>
              ))}
            </div>
          )}
          {anchorSuggestions.length > 0 && (
            <div data-slot="link-anchor-suggestions">
              {anchorSuggestions.map((suggestion, offsetIndex) => {
                const index = pageSuggestions.length + offsetIndex;
                const prevKind = anchorSuggestions[offsetIndex - 1]?.kind;
                const showGroupHeader = suggestion.kind !== prevKind;

                return (
                  <React.Fragment key={suggestion.id}>
                    {showGroupHeader && (
                      <div
                        className={cn(
                          'px-1 pb-1.5 text-xs font-medium text-muted-foreground select-none',
                          offsetIndex === 0 ? 'pt-1' : 'pt-2'
                        )}
                      >
                        {suggestion.kind === 'bookmark'
                          ? 'Bookmarks'
                          : 'Headings'}
                      </div>
                    )}
                    {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events -- Keyboard selection stays on the link input via aria-activedescendant. */}
                    <div
                      aria-selected={index === activeIndex}
                      className="flex h-[30px] shrink-0 cursor-pointer items-center gap-2.5 rounded-md px-1 text-sm hover:bg-accent aria-selected:bg-accent"
                      data-anchor-kind={suggestion.kind}
                      data-editor-keep-selection-visible=""
                      id={`${listId}-${suggestion.id}`}
                      role="option"
                      tabIndex={-1}
                      onClick={() =>
                        selectSuggestion({
                          isAnchor: true,
                          pendingBookmark: suggestion.pendingBookmark,
                          title: suggestion.title,
                          url: suggestion.url,
                        })
                      }
                      onMouseDown={preventFocusLoss}
                      onMouseMove={() => setActiveOption({ index, query })}
                    >
                      <span
                        aria-hidden="true"
                        className="flex size-4 shrink-0 items-center justify-center text-muted-foreground"
                      >
                        {suggestion.kind === 'bookmark' ? (
                          <BookmarkIcon className="size-3.5 fill-current text-blue-600 dark:text-blue-400" />
                        ) : (
                          <span className="font-mono text-[10px] font-semibold">
                            {suggestion.badge}
                          </span>
                        )}
                      </span>
                      <span className="min-w-0 flex-1 truncate">
                        {suggestion.title}
                      </span>
                      {suggestion.subtitle &&
                        suggestion.subtitle !== suggestion.title && (
                          <span className="max-w-[44%] shrink truncate font-mono text-xs text-muted-foreground">
                            {suggestion.subtitle}
                          </span>
                        )}
                    </div>
                  </React.Fragment>
                );
              })}
            </div>
          )}
        </div>
      )}
      <div className="flex items-center justify-between gap-2 border-t px-2 py-1">
        <label
          className="flex cursor-pointer items-center gap-2.5 text-xs text-muted-foreground"
          data-editor-keep-selection-visible=""
        >
          <span className="flex size-4 shrink-0 items-center justify-center">
            <input
              checked={ui.newTab}
              className="size-3.5 accent-primary"
              type="checkbox"
              onChange={(event) => {
                const current = store.get('ui');

                if (current.kind !== 'form') return;

                store.set({
                  ui: {
                    ...current,
                    newTab: event.target.checked,
                    newTabDirty: true,
                  },
                });
              }}
            />
          </span>
          Open in new tab
        </label>
        <Button
          className="rounded-md"
          data-editor-keep-selection-visible=""
          size="xs"
          type="button"
          onClick={() => {
            submitLinkForm(editor);
          }}
          onMouseDown={preventFocusLoss}
        >
          Apply
        </Button>
      </div>
    </div>
  );
}

export const LinkKit = [
  LinkPlugin.configure({
    inputRules: [
      LinkRules.markdown(),
      LinkRules.autolink({ variant: 'paste' }),
      LinkRules.autolink({ variant: 'space' }),
      LinkRules.autolink({ variant: 'break' }),
    ],
  }),
  linkUiPlugin,
  nodeView({ component: LinkElement, type: LinkPlugin.key }),
  slotView('afterEditable', LinkFloatingToolbar),
] as const;
