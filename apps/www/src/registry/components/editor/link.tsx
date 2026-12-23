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
  getLinkHref,
  isValidBookmarkSlug,
  LinkRules,
  type NodeKey,
  type Path,
  isElementNode,
  nodeText,
  nodeTexts,
  selectionRoot,
} from 'platejs';
import { useActiveAuthored } from 'platejs/authored/react';
import { useActiveCommentIds } from 'platejs/comments/react';
import { isComposingKeyEvent } from 'platejs/dom';
import { BaseLockPlugin } from 'platejs/lock';
import {
  BookmarkPlugin,
  type EditableSiblingProps,
  type EditorElementProps,
  EditorElement,
  LinkPlugin,
  useComposedRef,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  useIsomorphicLayoutEffect,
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
import { canEditNodeAt } from '@/registry/lib/edit-guard';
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

export function LinkElement(props: EditorElementProps<typeof LinkPlugin>) {
  const { api } = props.editor.plugin(LinkPlugin);
  const readOnly = useEditorReadOnly();
  const onNavigate = useLinkNavigation();
  const attributes = usePluginStore(LinkPlugin, () =>
    api.getAttributes(props.element)
  );

  return (
    <EditorElement
      {...props}
      as="a"
      className={cn(
        'font-medium text-foreground underline decoration-foreground/40 underline-offset-4 transition-colors hover:decoration-foreground',
        inlineSuggestionVariants({ on: 'text' })
      )}
      attributes={{
        ...props.attributes,
        ...attributes,
        // A plain click places the caret; Mod+click follows the link.
        onClick: (event: React.MouseEvent<HTMLAnchorElement>) => {
          if (event.button !== 0 || !attributes.href) {
            return;
          }

          if (readOnly) {
            if (
              !(
                event.metaKey ||
                event.ctrlKey ||
                event.shiftKey ||
                event.altKey
              )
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
            const portal = props.editor.plugin(linkPlugin);

            if (portal.installed && portal.store.get('ui').kind === 'closed') {
              portal.store.set({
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
          (props.editor.api.dom.resolveWindow() ?? window).open(
            attributes.href,
            '_blank',
            'noopener,noreferrer'
          );
        },
        onMouseOver: (event: React.MouseEvent<HTMLAnchorElement>) => {
          event.stopPropagation();
        },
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

export const linkPlugin = LinkPlugin.extend({
  initialState: initialLinkState,
})
  .extend({
    api: ({ editor, store }) => ({
      /**
       * Whether the link at `at` takes edits: its block is not locked and, in
       * a reviewed document, the link outlives its pending changes.
       */
      canEditLink: (at: Path, root?: string) =>
        canEditNodeAt(editor, at, {
          root,
          type: editor.plugin(LinkPlugin).schema.type,
        }),
      /** Closes the form, back to the link actions when the caret is in a link. */
      closeForm: () => {
        const ui = store.get('ui');

        if (ui.kind !== 'form') return false;

        const selection = editor.read.selection();
        const inLink =
          !!selection &&
          editor.read.selection.isCollapsed() &&
          !!editor.read.nodes.above({ at: selection, type: LinkPlugin });

        store.set({
          ui: inLink
            ? { editorId: ui.editorId, kind: 'view' }
            : { kind: 'closed' },
        });

        return true;
      },
      decodeUrl: decodeLinkUrl,
      hide: () => {
        store.set({ ui: { kind: 'closed' } });
      },
    }),
  })
  .extend({
    api: ({ api, editor, store, update }) => ({
      submit: ({
        pendingBookmark,
      }: { pendingBookmark?: PendingBookmarkAnchor } = {}) => {
        const ui = store.get('ui');

        if (ui.kind !== 'form' || editor.read.view.isReadOnly()) {
          return undefined;
        }

        // Saves the draft and returns why it could not, or null once saved.
        const save = (): string | null => {
          if (pendingBookmark) {
            const bookmarks = editor.plugin(BookmarkPlugin);
            const isInsert = ui.mode === 'insert';

            if (isInsert) {
              const selection = editor.read.selection();
              const lock = editor.plugin(BaseLockPlugin);

              if (
                !selection ||
                (lock.installed && lock.read.isLocked(selection))
              ) {
                return LOCKED_LINK;
              }
            } else {
              const editEntry =
                ui.linkKey === null
                  ? undefined
                  : editor.read.nodes.get(ui.linkKey, { type: linkPlugin });

              if (!editEntry || !api.canEditLink(editEntry[1], ui.linkRoot)) {
                return LOCKED_LINK;
              }
            }

            try {
              const outcome = editor.update.result((tx): string | null => {
                const headingEntry = tx.nodes.get(pendingBookmark.key);

                if (!headingEntry || !isElementNode(headingEntry[0])) {
                  return LOCKED_LINK;
                }

                const [headingNode, headingPath] = headingEntry;
                let resolvedUrl: string;
                let slugToMint: string | undefined;

                if (isValidBookmarkSlug(headingNode.bookmark)) {
                  resolvedUrl = `#${headingNode.bookmark}`;
                } else if (isDurableAnchorId(headingNode.id)) {
                  resolvedUrl = encodeHeadingAnchorHref(headingNode.id);
                } else {
                  if (!bookmarks.installed) return LOCKED_LINK;

                  const existing = bookmarks.read
                    .list(
                      pendingBookmark.root
                        ? { root: pendingBookmark.root }
                        : undefined
                    )
                    .map((item) => item.slug);

                  slugToMint = deriveUniqueBookmarkSlug(
                    pendingBookmark.title,
                    existing
                  );
                  resolvedUrl = `#${slugToMint}`;
                }

                if (isInsert) {
                  const inserted = tx.plugin(linkPlugin).upsert({
                    text: ui.text,
                    url: resolvedUrl,
                    ...(ui.newTab ? { target: '_blank' } : {}),
                  });

                  if (!inserted) return REFUSED_LINK;
                } else {
                  const editEntry =
                    ui.linkKey === null
                      ? undefined
                      : tx.nodes.get(ui.linkKey, { type: linkPlugin });

                  if (!editEntry) return LOCKED_LINK;

                  const [liveLink, path] = editEntry;
                  const targetAt = ui.linkRoot
                    ? { offset: 0, path: [...path, 0], root: ui.linkRoot }
                    : path;
                  const updated = tx.plugin(linkPlugin).upsert({
                    at: targetAt,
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
                  const liveHeading = tx.nodes.get(pendingBookmark.key);
                  const liveHeadingNode = liveHeading?.[0] ?? headingNode;
                  const liveHeadingPath = liveHeading?.[1] ?? headingPath;
                  const firstText =
                    pendingBookmark.root && isElementNode(liveHeadingNode)
                      ? nodeTexts(liveHeadingNode).next().value
                      : undefined;
                  const headingAt = pendingBookmark.root
                    ? firstText
                      ? {
                          offset: 0,
                          path: [...liveHeadingPath, ...firstText[1]],
                          root: pendingBookmark.root,
                        }
                      : undefined
                    : liveHeadingPath;
                  const minted =
                    headingAt !== undefined &&
                    tx
                      .plugin(BookmarkPlugin)
                      .set(slugToMint, { at: headingAt });

                  if (!minted) {
                    throw new PendingBookmarkRollbackError();
                  }
                }

                return null;
              });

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
            const draft = api.parseDraft(ui.url);

            if (!draft.ok) return draftErrorMessage(draft.reason);

            const selection = editor.read.selection();
            const lock = editor.plugin(BaseLockPlugin);

            if (
              !selection ||
              (lock.installed && lock.read.isLocked(selection))
            ) {
              return LOCKED_LINK;
            }

            return update.upsert({
              text: ui.text,
              url: draft.url,
              ...(ui.newTab ? { target: '_blank' } : {}),
            })
              ? null
              : REFUSED_LINK;
          }

          // The link the form opened on, wherever the selection went since.
          const entry =
            ui.linkKey === null
              ? undefined
              : editor.read.nodes.get(ui.linkKey, { type: linkPlugin });

          if (!entry || !api.canEditLink(entry[1], ui.linkRoot)) {
            return LOCKED_LINK;
          }

          const [liveLink, path] = entry;
          const targetAt = ui.linkRoot
            ? { offset: 0, path: [...path, 0], root: ui.linkRoot }
            : path;

          // A stored link the policy would refuse today still takes a new
          // label or target, as long as its address is left alone.
          const isUneditedUrl =
            !ui.urlDirty ||
            ui.url === liveLink.url ||
            ui.url === api.decodeUrl(liveLink.url);
          const draft = isUneditedUrl
            ? ({ ok: true, url: liveLink.url } as const)
            : api.parseDraft(ui.url);

          if (!draft.ok) return draftErrorMessage(draft.reason);

          // An unchanged link saves nothing, which is not a refusal.
          const urlMatchesLive = draft.url === liveLink.url;
          const outcome = editor.update.result((tx) =>
            tx.plugin(linkPlugin).upsert({
              at: targetAt,
              text: ui.text,
              url: draft.url,
              ...(ui.newTabDirty
                ? { target: ui.newTab ? '_blank' : null }
                : {}),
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

        api.closeForm();
        // Focus in the same task as the tap so a phone keeps its keyboard up.
        editor.api.dom.focus();

        return true;
      },
      triggerEdit: () => {
        const selection = editor.read.selection();

        if (!selection) return undefined;

        const entry = editor.read.nodes.above({
          at: selection,
          type: linkPlugin,
        });

        if (!entry) return undefined;

        const [link, path] = entry;
        const linkRoot = selectionRoot(selection);

        if (!api.canEditLink(path, linkRoot)) return false;

        const linkText = nodeText(link);
        const initialText = linkText === link.url ? '' : linkText;

        nextFormOpenId += 1;
        store.set({
          ui: {
            editorId: editor.id,
            error: null,
            initialTarget: link.target,
            initialText,
            initialUrl: link.url,
            kind: 'form',
            linkKey: editor.key(link),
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
      },
      triggerInsert: ({ focused }: { focused?: boolean } = {}) => {
        if (!focused || store.get('ui').kind === 'form') return undefined;
        if (editor.read.selection.isAcrossBlocks()) return undefined;

        const selection = editor.read.selection();

        if (!selection) return undefined;

        const lock = editor.plugin(BaseLockPlugin);

        if (lock.installed && lock.read.isLocked(selection)) return undefined;
        // A selection that already holds links still opens Insert link: the
        // saved link replaces them in one step.
        const linkType = editor.plugin(LinkPlugin).schema.type;
        const enclosingBlock = editor.read.nodes.block({ at: selection });
        if (
          (enclosingBlock &&
            !editor.read.schema.canInsert(enclosingBlock[0].type, linkType)) ||
          !editor.read.schema.canWrap(
            {
              children: [{ text: '' }],
              type: linkType,
              url: 'https://example.com',
            },
            { replace: true, split: true }
          )
        ) {
          return undefined;
        }

        const initialText = editor.read.text.string(selection);
        const linkRoot = selectionRoot(selection);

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
      },
      unlink: () => {
        const selection = editor.read.selection();
        const entry =
          selection &&
          editor.read.nodes.above({ at: selection, type: linkPlugin });

        if (!entry || editor.read.view.isReadOnly()) {
          return undefined;
        }

        const linkRoot = selectionRoot(selection);

        if (!api.canEditLink(entry[1], linkRoot)) {
          return undefined;
        }

        update.unwrap({
          at: linkRoot
            ? { offset: 0, path: [...entry[1], 0], root: linkRoot }
            : entry[1],
        });
        api.hide();
        editor.api.dom.focus();

        return true;
      },
    }),
  })
  .extend({
    api: ({ api, editor }) => ({
      trigger: ({
        focused = editor.read.view.isFocused(),
      }: { focused?: boolean } = {}) => {
        if (editor.read.view.isReadOnly() || !focused) return false;

        const opened =
          (api.triggerEdit() ?? api.triggerInsert({ focused })) === true;

        if (opened) {
          const focus = editor.read.selection()?.focus;

          if (focus) {
            editor.api.dom.scrollIntoView(focus);
          }
        }

        return opened;
      },
    }),
  })
  .extend(({ api, store }) => ({
    on: {
      focus: () => {
        api.closeForm();
      },
    },
    shortcuts: {
      dismiss: {
        keys: 'escape',
        handler: () => {
          if (store.get('ui').kind === 'closed') return false;
          api.hide();
          return true;
        },
      },
      trigger: { keys: 'mod+k' },
    },
  }));

const preventFocusLoss = (event: React.MouseEvent) => {
  event.preventDefault();
};

function FloatingLinkInput({
  field,
  ...props
}: React.ComponentProps<typeof Input> & { field: 'text' | 'url' }) {
  const { store } = useEditor().plugin(linkPlugin);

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

export function LinkFloatingToolbar({ editableRef }: EditableSiblingProps) {
  const editor = useEditor();
  const { api, store } = editor.plugin(linkPlugin);
  const readOnly = useEditorReadOnly();
  const ui = usePluginStore(linkPlugin, 'ui');
  const activeCommentIds = useActiveCommentIds();
  const { activeId: activeSuggestionId } = useActiveAuthored();
  const selectedLink = useEditorSelector(
    (innerEditor) => {
      const selection = innerEditor.read.selection();

      if (!selection || !innerEditor.read.selection.isCollapsed()) return null;

      const entry = innerEditor.read.nodes.above({
        at: selection,
        type: linkPlugin,
      });

      if (!entry) return null;

      return {
        editable: innerEditor
          .plugin(linkPlugin)
          .api.canEditLink(entry[1], selectionRoot(selection)),
        key: innerEditor.key(entry[0]),
        url: entry[0].url,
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
  const [editableElement, setEditableElement] =
    React.useState<HTMLElement | null>(null);

  useIsomorphicLayoutEffect(() => {
    const { current } = editableRef;

    if (current !== editableElement) setEditableElement(current);
  });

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

    const entry = editor.read.nodes.get(anchorLinkKey, { type: linkPlugin });
    const domNode = entry ? editor.api.dom.resolveDOMNode(entry[0]) : null;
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
          api.hide();
          return;
        }
      }

      if (current.kind === 'form' && current.mode === 'insert') {
        api.hide();
        if (reason !== 'outside-press') editor.api.dom.focus();
        return;
      }

      api.closeForm();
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
        api.hide();
      }

      return;
    }
    if (selectedLinkKey !== null) {
      if (current.kind === 'closed') {
        store.set({ ui: { editorId: editor.id, kind: 'view' } });
      }

      return;
    }
    if (current.kind === 'view') api.hide();
  }, [api, editor, readOnly, selectedLinkKey, store]);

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
        if (active?.localName === 'iframe') api.closeForm();
      }, 0);
    };

    view.addEventListener('blur', onBlur);
    return () => {
      view.removeEventListener('blur', onBlur);
      globalThis.clearTimeout(timeout);
    };
  }, [api, floatingElement]);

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

          if (focusLeftForm) api.closeForm();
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
              if (!api.closeForm()) api.hide();
              editor.api.dom.focus();
              return;
            }
          }
          if (event.key !== 'Escape' || isComposingKeyEvent(event)) return;
          event.preventDefault();
          event.stopPropagation();
          if (!api.closeForm()) api.hide();
          editor.api.dom.focus();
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
  const { api } = editor.plugin(linkPlugin);
  const allowedSchemes = usePluginStore(linkPlugin, 'allowedSchemes');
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
              api.hide();

              return;
            }

            if (onNavigate?.(href, event) === true) {
              event.preventDefault();
              api.hide();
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
              api.triggerEdit();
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
              api.unlink();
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
  const { api, store } = editor.plugin(linkPlugin);
  const ui = usePluginStore(linkPlugin, 'ui');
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
    const ok = api.submit(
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
    api.submit();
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
            api.submit();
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
  linkPlugin.configure({
    component: LinkElement,
    inputRules: [
      LinkRules.markdown(),
      LinkRules.autolink({ variant: 'paste' }),
      LinkRules.autolink({ variant: 'space' }),
      LinkRules.autolink({ variant: 'break' }),
    ],
    slots: {
      caret: LinkFloatingToolbar,
    },
  }),
] as const;
