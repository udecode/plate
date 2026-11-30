import { AuthoredPlugin } from '../../authored';
import {
  type Descendant,
  type EditorDocumentValue,
  type Element,
  ElementApi,
  projectEditorView,
} from '../../facade';
import type { Editor } from '../../lib';

type PendingMediaEntry = Readonly<{
  author: string;
  kind?: string;
  urlAfter?: string;
}>;

type StaticPendingMediaMap = Readonly<{
  byChildKey: Map<string, PendingMediaEntry>;
  byId: Map<string, PendingMediaEntry>;
  byTypeUrl: Map<string, PendingMediaEntry>;
}>;

const LINK_TYPES = new Set<string>(['a', 'link']);
const URL_KEYS = ['url', 'src', 'poster'] as const;

const pendingMediaByEditor = new WeakMap<Editor, StaticPendingMediaMap>();
const inertRemoteMediaEditors = new WeakSet<Editor>();

/**
 * Mark a projected static render view so every rendered element carries
 * `data-editor-inert-media` and static media renderers keep remote URLs inert.
 *
 * @internal
 */
export const markStaticInertRemoteMedia = (editor: Editor): void => {
  inertRemoteMediaEditors.add(editor);
};

/**
 * Whether `editor` was marked for inert remote media rendering.
 *
 * @internal
 */
export const isStaticInertRemoteMedia = (editor: Editor): boolean =>
  inertRemoteMediaEditors.has(editor);

/**
 * Propagate inert remote media mode from a static render view to derived
 * child-root or document views.
 *
 * @internal
 */
export const inheritStaticInertRemoteMedia = (
  source: Editor,
  target: Editor
): void => {
  if (inertRemoteMediaEditors.has(source)) {
    inertRemoteMediaEditors.add(target);
  }
};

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
): PendingMediaEntry | null => {
  const authored = editor.plugin(AuthoredPlugin);

  if (!authored.installed) return null;

  const { marks } = authored.read.reviewOf(element);

  if (marks.length === 0) return null;

  const authors: string[] = [];
  let hasInsert = false;
  let hasUrlFormat = false;

  for (const mark of marks) {
    if (mark.kind === 'insert') {
      hasInsert = true;
      authors.push(mark.author);
    } else if (mark.kind === 'format' && mark.key === 'url') {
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
  if (!editor.plugin(AuthoredPlugin).installed) return;

  const sourceView =
    sourceDocument === editor.read.value()
      ? editor
      : (projectEditorView(editor, {
          document: sourceDocument,
        }) as unknown as Editor);

  const byId = new Map<string, PendingMediaEntry>();
  const byTypeUrl = new Map<string, PendingMediaEntry>();
  const byChildKey = new Map<string, PendingMediaEntry>();

  const registerElement = (element: Element, entry: PendingMediaEntry) => {
    const urls = extractElementUrls(element);

    if (urls.length === 0) return;
    if (typeof element.id === 'string' && element.id.length > 0) {
      byId.set(element.id, entry);

      return;
    }
    for (const url of urls) {
      byTypeUrl.set(`${element.type}\0${url}`, entry);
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
              byId.set(node.id, effective);
            } else {
              for (const url of childUrls) {
                byChildKey.set(
                  `${node.type}\0${child.type}\0${url}`,
                  effective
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
    pendingMediaByEditor.set(renderEditor, {
      byChildKey,
      byId,
      byTypeUrl,
    });
  }
};

/**
 * Propagate pending-media provenance from a static render view to a derived
 * child-root or document view.
 *
 * @internal
 */
export const inheritStaticPendingMedia = (
  source: Editor,
  target: Editor
): void => {
  const map = pendingMediaByEditor.get(source);

  if (map) {
    pendingMediaByEditor.set(target, map);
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
  const inert = inertRemoteMediaEditors.has(editor);
  const map = pendingMediaByEditor.get(editor);

  if (!map) {
    return inert ? { 'data-editor-inert-media': '' } : null;
  }

  let entry: PendingMediaEntry | undefined;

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
