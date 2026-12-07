import {
  type Descendant,
  type EditorDocumentValue,
  type Element,
  ElementApi,
  projectEditorView,
} from '../../facade';
import { getOptionalAuthoredRead } from '../../internal/authored/optionalAuthored.internal';
import type { Editor } from '../../lib';
import {
  getStaticViewState,
  type StaticPendingMediaEntry,
  updateStaticViewState,
} from './staticViewState.internal';

const LINK_TYPES = new Set<string>(['a', 'link']);
const URL_KEYS = ['url', 'src', 'poster'] as const;
const URL_KEY_SET = new Set<string>(URL_KEYS);

const extractElementUrls = (element: Element): string[] => {
  if (LINK_TYPES.has(element.type)) return [];

  const record = element as Readonly<Record<string, unknown>>;
  const urls: string[] = [];

  for (const key of URL_KEYS) {
    const value = record[key];

    if (typeof value === 'string' && value.trim().length > 0) {
      urls.push(value);
    }
  }

  return urls;
};

const getPendingMediaEntry = (
  editor: Editor,
  element: Element
): StaticPendingMediaEntry | null => {
  const authored = getOptionalAuthoredRead(editor);

  if (!authored) return null;

  const { marks } = authored.reviewOf(element);

  if (marks.length === 0) return null;

  const authors: string[] = [];
  let hasInsert = false;
  let hasUrlFormat = false;

  for (const mark of marks) {
    if (mark.kind === 'insert') {
      hasInsert = true;
      authors.push(mark.author);
    } else if (
      mark.kind === 'format' &&
      mark.key !== undefined &&
      URL_KEY_SET.has(mark.key)
    ) {
      hasUrlFormat = true;
      authors.push(mark.author);
    }
  }

  if (authors.length === 0) return null;

  const record = element as Readonly<Record<string, unknown>>;

  return {
    author: [...new Set(authors)].join(' '),
    ...(hasInsert ? { kind: 'insert' } : {}),
    ...(hasUrlFormat && typeof record.url === 'string'
      ? { urlAfter: record.url }
      : {}),
  };
};

const mergePendingMediaEntries = (
  existing: StaticPendingMediaEntry | undefined,
  next: StaticPendingMediaEntry
): StaticPendingMediaEntry => {
  if (!existing) return next;

  const authors = [
    ...new Set(
      [...existing.author.split(' '), ...next.author.split(' ')].filter(Boolean)
    ),
  ].join(' ');
  const kind =
    existing.kind === 'insert' || next.kind === 'insert' ? 'insert' : undefined;
  const urlAfter = existing.urlAfter ?? next.urlAfter;

  return {
    author: authors,
    ...(kind ? { kind } : {}),
    ...(urlAfter ? { urlAfter } : {}),
  };
};

/**
 * Snapshot pending media provenance from `sourceDocument` before `proposed`
 * projection strips authored marks, so static media renderers keep pending
 * remote URLs inert.
 *
 * @internal
 */
export const recordStaticPendingMedia = (
  editor: Editor,
  sourceDocument: EditorDocumentValue,
  renderEditor: Editor
): void => {
  if (!getOptionalAuthoredRead(editor)) return;

  const sourceView =
    sourceDocument === editor.read.value()
      ? editor
      : (projectEditorView(editor, {
          document: sourceDocument,
        }) as unknown as Editor);

  const byId = new Map<string, StaticPendingMediaEntry>();
  const byTypeUrl = new Map<string, StaticPendingMediaEntry>();
  const byChildKey = new Map<string, StaticPendingMediaEntry>();

  const registerElement = (
    element: Element,
    entry: StaticPendingMediaEntry
  ) => {
    const urls = extractElementUrls(element);

    if (urls.length === 0) return;
    if (typeof element.id === 'string' && element.id.length > 0) {
      byId.set(
        element.id,
        mergePendingMediaEntries(byId.get(element.id), entry)
      );

      return;
    }
    for (const url of urls) {
      const key = `${element.type}\0${url}`;

      byTypeUrl.set(key, mergePendingMediaEntries(byTypeUrl.get(key), entry));
    }
  };

  const walk = (nodes: readonly Descendant[]) => {
    for (const node of nodes) {
      if (!ElementApi.isElement(node)) continue;

      const ownEntry = getPendingMediaEntry(sourceView, node);

      if (ownEntry) {
        registerElement(node, ownEntry);
      }

      for (const child of node.children) {
        if (!ElementApi.isElement(child)) continue;

        const childUrls = extractElementUrls(child);

        if (childUrls.length > 0) {
          const effective = getPendingMediaEntry(sourceView, child) ?? ownEntry;

          if (effective) {
            if (typeof node.id === 'string' && node.id.length > 0) {
              byId.set(
                node.id,
                mergePendingMediaEntries(byId.get(node.id), effective)
              );
            } else {
              for (const url of childUrls) {
                const key = `${node.type}\0${child.type}\0${url}`;

                byChildKey.set(
                  key,
                  mergePendingMediaEntries(byChildKey.get(key), effective)
                );
              }
            }
          }
        }
      }

      walk(node.children);
    }
  };

  walk(sourceDocument.children);

  if (sourceDocument.roots) {
    for (const rootNodes of Object.values(sourceDocument.roots)) {
      if (rootNodes) walk(rootNodes);
    }
  }

  if (byId.size > 0 || byTypeUrl.size > 0 || byChildKey.size > 0) {
    updateStaticViewState(renderEditor, {
      pendingMedia: {
        byChildKey,
        byId,
        byTypeUrl,
      },
    });
  }
};

/**
 * Read preserved pending-media authored attributes for `element` during a
 * proposed static HTML render.
 *
 * @internal
 */
export const readStaticPendingMediaAttributes = (
  editor: Editor,
  element: Element
): Record<string, string> | null => {
  const state = getStaticViewState(editor);
  const inert = Boolean(state?.inertRemoteMedia);
  const map = state?.pendingMedia;

  if (!map) {
    return inert ? { 'data-editor-inert-media': '' } : null;
  }

  let entry: StaticPendingMediaEntry | undefined;

  if (typeof element.id === 'string' && element.id.length > 0) {
    entry = map.byId.get(element.id);
  } else {
    for (const url of extractElementUrls(element)) {
      entry = map.byTypeUrl.get(`${element.type}\0${url}`);
      if (entry) break;
    }

    if (!entry) {
      for (const child of element.children) {
        if (!ElementApi.isElement(child)) continue;

        for (const url of extractElementUrls(child)) {
          entry = map.byChildKey.get(`${element.type}\0${child.type}\0${url}`);
          if (entry) break;
        }

        if (entry) break;
      }
    }
  }

  if (!entry) {
    return inert ? { 'data-editor-inert-media': '' } : null;
  }

  return {
    ...(inert ? { 'data-editor-inert-media': '' } : {}),
    'data-editor-authored-author': entry.author,
    ...(entry.kind ? { 'data-editor-authored-kind': entry.kind } : {}),
    ...(entry.urlAfter
      ? { 'data-editor-authored-url-after': entry.urlAfter }
      : {}),
  };
};
