'use client';

import { flip, offset, useDismiss, useInteractions } from '@floating-ui/react';
import { cva } from 'class-variance-authority';
import { cn } from 'cn';
import {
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
  type Descendant,
  type Element,
  ElementApi,
  getLinkHref,
  isValidBookmarkSlug,
  LinkRules,
  NodeApi,
  type NodeKey,
  type Path,
  SelectionApi,
} from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import { isComposingKeyEvent } from 'platejs/dom';
import { BaseLockPlugin } from 'platejs/lock';
import {
  BookmarkPlugin,
  type EditableSiblingProps,
  type Editor,
  type EditorElementProps,
  EditorElement,
  HeadingPlugin,
  LinkPlugin,
  NavigationFeedbackPlugin,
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
import { inlineSuggestionVariants } from '@/registry/lib/inline-suggestion';

const isInternalAnchorHref = (href: string): boolean =>
  href.startsWith('#') && href.length > 1;

const findBlockByAnchorTarget = (
  children: readonly Descendant[],
  editor: Editor,
  target: string,
  parentPath: Path = []
): readonly [Element, Path] | undefined => {
  const targetLower = target.toLowerCase();

  for (let index = 0; index < children.length; index += 1) {
    const child = children[index];

    if (!ElementApi.isElement(child)) continue;

    const path = [...parentPath, index];
    const key = editor.key(child);

    if (
      key === target ||
      (typeof child.id === 'string' && child.id === target) ||
      (isValidBookmarkSlug(child.bookmark) &&
        child.bookmark.toLowerCase() === targetLower)
    ) {
      return [child, path];
    }

    const nested = findBlockByAnchorTarget(
      child.children,
      editor,
      target,
      path
    );

    if (nested) return nested;
  }

  return undefined;
};

/**
 * Resolves an in-document `#bookmark` or `#heading` anchor href by moving
 * selection (when editable), scrolling into view (Pageless and Paged modes),
 * and flashing the target block.
 */
const jumpToInternalAnchor = (editor: Editor, href: string): boolean => {
  if (!isInternalAnchorHref(href)) return false;

  const rawTarget = decodeLinkUrl(href.slice(1)).trim();

  if (!rawTarget) return false;

  const bookmarks = editor.plugin(BookmarkPlugin);

  if (bookmarks.installed && bookmarks.api.jump(rawTarget)) {
    return true;
  }

  const byKey = editor.read.nodes.get(rawTarget as NodeKey);
  const resolved =
    byKey && ElementApi.isElement(byKey[0])
      ? ([byKey[0], byKey[1]] as const)
      : findBlockByAnchorTarget(editor.read.children(), editor, rawTarget);

  if (resolved) {
    const [, targetPath] = resolved;
    const key = editor.key(targetPath);
    const readOnly = editor.read.view.isReadOnly();
    const scrollAndFlash = () => {
      const liveEntry = key ? editor.read.nodes.get(key) : undefined;
      const livePath = liveEntry ? liveEntry[1] : targetPath;
      const startPoint = editor.read((state) => state.points.start(livePath));

      if (!readOnly && startPoint) {
        editor.update((tx) => {
          tx.selection.set({ anchor: startPoint, focus: startPoint });
        });
        editor.api.dom.focus();
      }

      editor.api.dom.scrollIntoView(startPoint ?? livePath, {
        block: 'start',
        scrollMode: 'always',
      });

      const navigation = editor.plugin(NavigationFeedbackPlugin);

      if (key && navigation.installed) {
        navigation.api.flashTarget({ key });
      }
    };

    if (key && editor.api.dom.reveal(key)) {
      const view = editor.api.dom.resolveWindow();

      if (view?.requestAnimationFrame) {
        view.requestAnimationFrame(scrollAndFlash);
      } else {
        scrollAndFlash();
      }
    } else {
      scrollAndFlash();
    }

    return true;
  }

  const domRoot = editor.api.dom.root();

  if (domRoot) {
    const lowerTarget = rawTarget.toLowerCase();
    const domTarget = Array.from(
      domRoot.querySelectorAll<HTMLElement>('[id],[data-bookmark]')
    ).find(
      (element) =>
        element.id === rawTarget ||
        element.getAttribute('data-bookmark')?.toLowerCase() === lowerTarget
    );

    if (domTarget) {
      domTarget.scrollIntoView?.({ block: 'start' });

      return true;
    }
  }

  return false;
};

type DocumentAnchorSuggestion = Readonly<{
  badge?: string;
  id: string;
  kind: 'bookmark' | 'heading';
  subtitle?: string;
  title: string;
  url: string;
}>;

const collectDocumentAnchors = (
  editor: Editor
): readonly DocumentAnchorSuggestion[] => {
  const out: DocumentAnchorSuggestion[] = [];
  const bookmarkedKeys = new Set<string>();
  const bookmarks = editor.plugin(BookmarkPlugin);

  if (bookmarks.installed) {
    for (const entry of bookmarks.read.list()) {
      const nodeKey = editor.key(entry.node);

      if (nodeKey) bookmarkedKeys.add(nodeKey);

      out.push({
        id: `bookmark:${entry.slug}`,
        kind: 'bookmark',
        subtitle: entry.href,
        title: entry.text.trim() || entry.href,
        url: entry.href,
      });
    }
  }

  const headingPortal = editor.plugin(HeadingPlugin);

  if (headingPortal.installed) {
    const headingType = headingPortal.schema.type;
    const visit = (children: readonly Descendant[]) => {
      for (const child of children) {
        if (!ElementApi.isElement(child)) continue;

        if (child.type === headingType) {
          const title = NodeApi.string(child).trim();
          const key = editor.key(child);

          if (title && key && !bookmarkedKeys.has(key)) {
            const level = headingPortal.read.level(child) ?? 1;

            out.push({
              badge: `H${level}`,
              id: `heading:${key}`,
              kind: 'heading',
              title,
              url: `#${key}`,
            });
          }
        }

        visit(child.children);
      }
    };

    visit(editor.read.children());
  }

  return out;
};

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
        inlineSuggestionVariants()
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

const INVALID_LINK = 'Enter a valid link, such as example.com.';
const REFUSED_LINK = 'This link type is not allowed.';
const LOCKED_LINK = 'This link can no longer be edited.';

const DRAFT_SCHEME = /^([a-z][a-z\d+.-]*):/iu;
const DRAFT_HIERARCHICAL = /^[a-z][a-z\d+.-]*:\/\//iu;
const DRAFT_RELATIVE = /^(?:[#/?]|\.{1,2}\/)/u;
const DRAFT_WEB_WITHOUT_SLASHES = /^https?:(?!\/\/)/iu;
const DRAFT_EMAIL = /^[^\s#/:?@]+@[^\s#/:?@]+\.[^\s#/:?@]+$/u;
const DRAFT_LOCALHOST = /^localhost(?::\d{1,5})?(?:[#/?]\S*)?$/iu;
const DRAFT_HOST =
  /^(?:(?:\d{1,3}\.){3}\d{1,3}|(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+(?:\p{L}{2,}|xn--[a-z\d-]+))(?::\d{1,5})?(?:[#/?]\S*)?$/iu;
// Script-capable schemes stay as typed so the link policy refuses them with
// an error instead of the form reading them as a host name.
const FLOOR_SCHEMES = new Set([
  'blob',
  'data',
  'filesystem',
  'javascript',
  'vbscript',
]);

// Turns what a person typed into the URL to store, or the reason it is not a
// link. Order matters: an address with a scheme is never read as a host.
const classifyLinkDraft = (
  value: string,
  allowedSchemes: readonly string[]
): { error: string; url?: never } | { error?: never; url: string } => {
  const draft = value.trim();

  if (draft === '') return { error: 'Enter a link.' };
  if (
    draft.startsWith('//') ||
    /\s/u.test(draft) ||
    DRAFT_WEB_WITHOUT_SLASHES.test(draft)
  ) {
    return { error: INVALID_LINK };
  }
  if (DRAFT_RELATIVE.test(draft)) return { url: draft };

  const scheme = DRAFT_SCHEME.exec(draft)?.[1]?.toLowerCase();

  if (
    DRAFT_HIERARCHICAL.test(draft) ||
    (scheme !== undefined &&
      (FLOOR_SCHEMES.has(scheme) ||
        allowedSchemes.some((allowed) => allowed.toLowerCase() === scheme)))
  ) {
    return { url: draft };
  }
  if (DRAFT_EMAIL.test(draft)) return { url: `mailto:${draft}` };
  if (DRAFT_LOCALHOST.test(draft)) return { url: `http://${draft}` };
  if (DRAFT_HOST.test(draft)) return { url: `https://${draft}` };

  return { error: INVALID_LINK };
};

const decodeLinkUrl = (url: string) => {
  try {
    return decodeURI(url);
  } catch (error) {
    if (error instanceof URIError) return url;
    throw error;
  }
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
      canEditLink: (at: Path, root?: string) => {
        const rootedPoint = root
          ? { offset: 0, path: [...at, 0], root }
          : undefined;
        const lock = editor.plugin(BaseLockPlugin);

        if (lock.installed && lock.read.isLocked(rootedPoint ?? at)) {
          return false;
        }

        const authored = editor.plugin(AuthoredPlugin);

        if (!authored.installed) return true;

        const link = rootedPoint
          ? editor.read.nodes.above({ at: rootedPoint, type: LinkPlugin })?.[0]
          : editor.read.nodes.get(at, { type: LinkPlugin })?.[0];

        if (!link) return false;

        const { reviewOf } = authored.read;
        const linkReview = reviewOf(link);

        if (
          linkReview.hidden ||
          linkReview.marks.some(
            ({ kind }) => kind === 'delete' || kind === 'unwrap'
          ) ||
          link.children.every((child) => {
            const review = reviewOf(child);

            return (
              review.hidden ||
              review.marks.some(({ kind }) => kind === 'delete')
            );
          })
        ) {
          return false;
        }

        for (let depth = at.length - 1; depth > 0; depth -= 1) {
          const ancestor = rootedPoint
            ? editor.read.nodes.above({
                at: rootedPoint,
                match: (_node, path) => path.length === depth,
              })?.[0]
            : editor.read.nodes.get(at.slice(0, depth))?.[0];
          const review = ancestor ? reviewOf(ancestor) : undefined;

          if (
            review &&
            (review.hidden ||
              review.marks.some(({ kind }) => kind === 'delete'))
          ) {
            return false;
          }
        }

        return true;
      },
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
      submit: () => {
        const ui = store.get('ui');

        if (ui.kind !== 'form' || editor.read.view.isReadOnly()) {
          return undefined;
        }

        // Saves the draft and returns why it could not, or null once saved.
        const save = () => {
          if (ui.mode === 'insert') {
            const draft = classifyLinkDraft(
              ui.url,
              store.get('allowedSchemes')
            );

            if (draft.url === undefined) return draft.error;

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
            ? { url: liveLink.url }
            : classifyLinkDraft(ui.url, store.get('allowedSchemes'));

          if (draft.url === undefined) return draft.error;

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
        const linkRoot = SelectionApi.root(selection);

        if (!api.canEditLink(path, linkRoot)) return false;

        const linkText = NodeApi.string(link);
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
        if (
          !editor.read.schema.canWrap(
            {
              children: [{ text: '' }],
              type: editor.plugin(LinkPlugin).schema.type,
              url: 'https://example.com',
            },
            { replace: true, split: true }
          )
        ) {
          return undefined;
        }

        const initialText = editor.read.text.string();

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
            linkRoot: undefined,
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

        const linkRoot = SelectionApi.root(selection);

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
          .api.canEditLink(entry[1], SelectionApi.root(selection)),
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
  const ownUi = ui.kind !== 'closed' && ui.editorId === editor.id;
  const formOpen = ownUi && ui.kind === 'form';
  const open =
    !readOnly && ownUi && (ui.kind === 'form' || selectedLinkKey !== null);
  useYieldFloatingToolbar(ownUi && !readOnly, {
    mode: formOpen ? 'all' : 'desktop',
  });
  const floating = useFloatingRect(geometry, {
    anchor: editableElement,
    hideWhenClipped: !formOpen,
    onOpenChange: (nextOpen, _event, reason) => {
      if (nextOpen) return;

      const current = store.get('ui');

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
        formOpen && 'w-[min(330px,calc(100vw-1rem))] p-0'
      )}
      {...getFloatingProps({
        onBlur: (event: React.FocusEvent<HTMLDivElement>) => {
          const focusLeftForm =
            event.relatedTarget !== null &&
            !event.currentTarget.contains(event.relatedTarget);

          if (focusLeftForm) api.closeForm();
        },
        onKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => {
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

function LinkActions({ editable, url }: { editable: boolean; url: string }) {
  const editor = useEditor();
  const { api } = editor.plugin(linkPlugin);
  const allowedSchemes = usePluginStore(linkPlugin, 'allowedSchemes');
  const onNavigate = useLinkNavigation();
  const [copied, setCopied] = React.useState(false);
  const href = getLinkHref(url, { allowedSchemes });
  const shownUrl = decodeLinkUrl(url);
  const isAnchor = href !== undefined && isInternalAnchorHref(href);
  const anchorInfo = useEditorSelector(
    (innerEditor) => {
      if (!isAnchor || !href) return null;

      const target = decodeLinkUrl(href.slice(1)).trim();

      if (!target) return null;

      const bookmarks = innerEditor.plugin(BookmarkPlugin);
      const bookmarkEntry = bookmarks.installed
        ? bookmarks.read.find(target)
        : undefined;

      if (bookmarkEntry) {
        return {
          isBookmark: true,
          label: bookmarkEntry.href,
        };
      }

      const byKey = innerEditor.read.nodes.get(target as NodeKey);

      if (byKey && ElementApi.isElement(byKey[0])) {
        const headingText = NodeApi.string(byKey[0]).trim();

        if (headingText) {
          return {
            isBookmark: false,
            label: headingText,
          };
        }
      }

      return { isBookmark: false, label: shownUrl };
    },
    { dependsOn: ['document'] }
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
            'min-w-0 max-w-[240px] justify-start rounded-md font-normal text-muted-foreground hover:text-foreground'
          )}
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
          <span className="truncate">{anchorInfo?.label ?? shownUrl}</span>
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
    (innerEditor) => collectDocumentAnchors(innerEditor),
    { dependsOn: ['document'] }
  );
  const anchorSuggestions = React.useMemo(() => {
    if (allAnchors.length === 0) return [];

    const normalizedQuery = query.replace(/^#/, '').trim().toLowerCase();

    if (!normalizedQuery) return allAnchors.slice(0, 8);

    return allAnchors
      .filter(
        (item) =>
          item.title.toLowerCase().includes(normalizedQuery) ||
          item.url.toLowerCase().includes(normalizedQuery) ||
          item.subtitle?.toLowerCase().includes(normalizedQuery)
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
    title: string;
    url: string;
  }) => {
    const current = store.get('ui');

    if (current.kind !== 'form') return;

    store.set({
      ui: {
        ...current,
        error: null,
        ...(suggestion.isAnchor ? { newTab: false, newTabDirty: true } : {}),
        text: current.text || suggestion.title,
        url: suggestion.url,
        urlDirty: true,
      },
    });
    api.submit();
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
              <div className="px-2 pt-1 pb-1.5 text-xs font-medium text-muted-foreground select-none">
                {query ? 'Pages' : 'Recents'}
              </div>
              {pageSuggestions.map((suggestion, index) => (
                // oxlint-disable-next-line jsx-a11y/click-events-have-key-events -- Keyboard selection stays on the link input via aria-activedescendant.
                <div
                  key={suggestion.id}
                  aria-selected={index === activeIndex}
                  className="flex h-[30px] shrink-0 cursor-pointer items-center gap-2 rounded-md px-2 text-sm hover:bg-accent aria-selected:bg-accent"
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
                    className="flex size-5 shrink-0 items-center justify-center text-muted-foreground"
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
              <div className="px-2 pt-1 pb-1.5 text-xs font-medium text-muted-foreground select-none">
                Headings and bookmarks
              </div>
              {anchorSuggestions.map((suggestion, offsetIndex) => {
                const index = pageSuggestions.length + offsetIndex;

                return (
                  // oxlint-disable-next-line jsx-a11y/click-events-have-key-events -- Keyboard selection stays on the link input via aria-activedescendant.
                  <div
                    key={suggestion.id}
                    aria-selected={index === activeIndex}
                    className="flex h-[30px] shrink-0 cursor-pointer items-center gap-2 rounded-md px-2 text-sm hover:bg-accent aria-selected:bg-accent"
                    data-anchor-kind={suggestion.kind}
                    data-editor-keep-selection-visible=""
                    id={`${listId}-${suggestion.id}`}
                    role="option"
                    tabIndex={-1}
                    onClick={() =>
                      selectSuggestion({
                        isAnchor: true,
                        title: suggestion.title,
                        url: suggestion.url,
                      })
                    }
                    onMouseDown={preventFocusLoss}
                    onMouseMove={() => setActiveOption({ index, query })}
                  >
                    <span
                      aria-hidden="true"
                      className="flex size-5 shrink-0 items-center justify-center text-muted-foreground"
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
                        <span className="shrink-0 font-mono text-xs text-muted-foreground">
                          {suggestion.subtitle}
                        </span>
                      )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
      <Separator className="my-1" />
      <div className="flex items-center">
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
      <div className="flex items-center justify-between gap-2 border-t px-2 py-1">
        <label
          className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground"
          data-editor-keep-selection-visible=""
        >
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
