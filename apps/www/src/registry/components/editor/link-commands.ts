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
  getPluginStore,
  hasPlugin,
  isCollapsed,
  isElementNode,
  isValidBookmarkSlug,
  keymap,
  type LinkElement,
  linkParseDraft,
  LinkPlugin,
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
import {
  domEvents,
  focusEditor,
  isEditorFocused,
  scrollEditorIntoView,
} from 'platejs/dom';

import { canEditNodeAt, isEditLocked } from '@/registry/lib/edit-guard';
import {
  decodeLinkUrl,
  deriveUniqueBookmarkSlug,
  encodeHeadingAnchorHref,
  isDurableAnchorId,
  type PendingBookmarkAnchor,
} from '@/registry/lib/link-anchors';

const nodeText = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(nodeText).join('') : node.text;

type LinkFormState = {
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

type FloatingLinkState =
  | { kind: 'closed' }
  | { editorId: string; kind: 'view' }
  | LinkFormState;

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

export const findLinkAbove = (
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

const canInsertLink = (editor: Editor): boolean => {
  const range = rangeOf(selectionOf(editor));

  return !!range && !isEditLocked(editor, range);
};

/** The link the form opened on, wherever the selection went since. */
const editableFormLink = (editor: Editor, form: LinkFormState) => {
  const link = form.linkKey === null ? null : elementOf(editor, form.linkKey);

  return link &&
    link.node.type === pluginElementType(editor, LinkPlugin) &&
    canEditLink(editor, link.key, form.linkRoot)
    ? link
    : null;
};

const insertedTarget = (form: LinkFormState) =>
  form.newTab ? { target: '_blank' } : {};

const editedTarget = (form: LinkFormState) =>
  form.newTabDirty ? { target: form.newTab ? '_blank' : null } : {};

// The save functions return why the link was not saved, or null once saved.
const savePendingBookmark = (
  editor: Editor,
  form: LinkFormState,
  pending: PendingBookmarkAnchor
): string | null => {
  const link = editableFormLink(editor, form);

  if (form.mode === 'insert' ? !canInsertLink(editor) : !link) {
    return LOCKED_LINK;
  }

  try {
    const outcome = editor.updateResult((tx: Transaction): string | null => {
      const heading = elementOf(tx, pending.key)?.node;

      if (!heading) return LOCKED_LINK;

      let url: string;
      let slugToMint: string | undefined;

      if (isValidBookmarkSlug(heading.bookmark)) {
        url = `#${heading.bookmark}`;
      } else if (isDurableAnchorId(heading.id)) {
        url = encodeHeadingAnchorHref(heading.id);
      } else {
        if (!hasPlugin(editor, BookmarkPlugin)) return LOCKED_LINK;

        const existing = bookmarkList(
          editor,
          pending.root ? { root: pending.root } : undefined
        ).map((item) => item.slug);

        slugToMint = deriveUniqueBookmarkSlug(pending.title, existing);
        url = `#${slugToMint}`;
      }

      if (form.mode === 'insert') {
        if (
          !linkUpsert(tx, { text: form.text, url, ...insertedTarget(form) })
        ) {
          return REFUSED_LINK;
        }
      } else {
        if (!link) return LOCKED_LINK;

        const updated = linkUpsert(tx, {
          at: link.key,
          text: form.text,
          url,
          ...editedTarget(form),
        });

        if (!updated && url !== (link.node as LinkElement).url) {
          return REFUSED_LINK;
        }
      }

      if (
        slugToMint !== undefined &&
        !bookmarkSet(tx, slugToMint, { at: pending.key })
      ) {
        throw new PendingBookmarkRollbackError();
      }

      return null;
    });

    return outcome.status === 'refused' ? REFUSED_LINK : outcome.value;
  } catch (error) {
    if (error instanceof PendingBookmarkRollbackError) return LOCKED_LINK;
    throw error;
  }
};

const saveInsertedLink = (
  editor: Editor,
  form: LinkFormState
): string | null => {
  const parsed = linkParseDraft(editor, form.url);

  if (!parsed.ok) return draftErrorMessage(parsed.reason);
  if (!canInsertLink(editor)) return LOCKED_LINK;

  return linkUpsert(editor, {
    text: form.text,
    url: parsed.url,
    ...insertedTarget(form),
  })
    ? null
    : REFUSED_LINK;
};

const saveEditedLink = (editor: Editor, form: LinkFormState): string | null => {
  const link = editableFormLink(editor, form);

  if (!link) return LOCKED_LINK;

  const { url: liveUrl } = link.node as LinkElement;
  // A stored link the policy would refuse today still takes a new
  // label or target, as long as its address is left alone.
  const isUneditedUrl =
    !form.urlDirty ||
    form.url === liveUrl ||
    form.url === decodeLinkUrl(liveUrl);
  const parsed = isUneditedUrl
    ? ({ ok: true, url: liveUrl } as const)
    : linkParseDraft(editor, form.url);

  if (!parsed.ok) return draftErrorMessage(parsed.reason);

  const outcome = editor.updateResult((tx: Transaction) =>
    linkUpsert(tx, {
      at: link.key,
      text: form.text,
      url: parsed.url,
      ...editedTarget(form),
    })
  );

  if (outcome.status === 'refused') return REFUSED_LINK;

  // An unchanged link saves nothing, which is not a refusal.
  return outcome.value || parsed.url === liveUrl ? null : REFUSED_LINK;
};

export function submitLinkForm(
  editor: Editor,
  { pendingBookmark }: { pendingBookmark?: PendingBookmarkAnchor } = {}
): boolean | undefined {
  if (!hasLinkForm(editor)) return undefined;

  const store = getPluginStore(editor, linkUiPlugin);
  const ui = store.get('ui');

  if (ui.kind !== 'form' || editor.readOnly) return undefined;

  const error = pendingBookmark
    ? savePendingBookmark(editor, ui, pendingBookmark)
    : ui.mode === 'insert'
      ? saveInsertedLink(editor, ui)
      : saveEditedLink(editor, ui);

  if (error !== null) {
    store.set({ ui: { ...ui, error } });

    return undefined;
  }

  closeLinkForm(editor);
  // Focus in the same task as the tap so a phone keeps its keyboard up.
  focusEditor(editor);

  return true;
}

const openLinkForm = (
  editor: Editor,
  form: Pick<
    LinkFormState,
    'initialText' | 'initialUrl' | 'linkKey' | 'linkRoot' | 'mode'
  > & { target?: string }
): void => {
  const { target, ...initial } = form;

  nextFormOpenId += 1;
  getPluginStore(editor, linkUiPlugin).set({
    ui: {
      ...initial,
      editorId: editor.id,
      error: null,
      initialTarget: target,
      kind: 'form',
      newTab: target === '_blank',
      newTabDirty: false,
      openId: nextFormOpenId,
      text: initial.initialText,
      url: initial.initialUrl,
      urlDirty: false,
    },
  });
};

export function triggerLinkEdit(editor: Editor): boolean | undefined {
  if (!hasLinkForm(editor)) return undefined;

  const range = rangeOf(selectionOf(editor));
  const block = range ? findLinkAbove(editor, range) : null;

  if (!block) return undefined;
  if (!canEditLink(editor, block.key, block.root)) return false;

  const link = block.node as LinkElement;
  const linkText = nodeText(link);

  openLinkForm(editor, {
    initialText: linkText === link.url ? '' : linkText,
    initialUrl: link.url,
    linkKey: block.key,
    linkRoot: block.root,
    mode: 'edit',
    target: typeof link.target === 'string' ? link.target : undefined,
  });

  return true;
}

export function triggerLinkInsert(
  editor: Editor,
  { focused }: { focused?: boolean } = {}
): boolean | undefined {
  if (!hasLinkForm(editor)) return undefined;

  if (
    !focused ||
    getPluginStore(editor, linkUiPlugin).get('ui').kind === 'form'
  ) {
    return undefined;
  }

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

  openLinkForm(editor, {
    initialText: textOf(editor, range),
    initialUrl: '',
    linkKey: null,
    linkRoot: root,
    mode: 'insert',
  });

  return true;
}

export function unlinkLink(editor: Editor): boolean | undefined {
  if (!hasLinkForm(editor)) return undefined;

  const range = rangeOf(selectionOf(editor));
  const block = range ? findLinkAbove(editor, range) : null;

  if (
    !block ||
    editor.readOnly ||
    !canEditLink(editor, block.key, block.root)
  ) {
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
