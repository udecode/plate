import { valueGet } from '../core';
import { cloneValue, isSafeObjectKey } from '../core/clone';
import type { Editor } from '../core/editor-types';
import type { CompiledKit } from '../core/plugins';
import {
  type Descendant,
  type DocumentValue,
  type ElementNode,
  isElementNode,
  isTextNode,
  type Path,
  type TextNode,
} from '../core/types';
import { createStaticReadEditor } from './read-editor';
import type { InlineAuthoredEntryLike } from './types';

interface StaticSuggestionRecord {
  readonly kind?: 'delete' | 'insert';
  readonly offset?: number;
  readonly path?: Path;
  readonly root?: string;
  readonly text?: string;
}

function hasInlinePendingAuthoredNodes(nodes: readonly Descendant[]): boolean {
  for (const node of nodes) {
    const rec = node as Record<string, unknown>;
    if (rec.suggestion === true || rec.authored !== undefined) return true;
    if (isTextNode(node)) {
      for (const k of Object.keys(rec)) {
        if (k.startsWith('suggestion_') && rec[k] !== undefined) return true;
      }
    } else if (
      isElementNode(node) &&
      hasInlinePendingAuthoredNodes(node.children)
    ) {
      return true;
    }
  }
  return false;
}

export function hasPendingAuthoredSuggestions(doc: DocumentValue): boolean {
  const sugCol = doc.records?.suggestions;
  if (sugCol && typeof sugCol === 'object' && Object.keys(sugCol).length > 0) {
    return true;
  }
  const authoredCol = doc.records?.['authored-changes'];
  if (
    authoredCol &&
    typeof authoredCol === 'object' &&
    Object.keys(authoredCol).length > 0
  ) {
    return true;
  }
  if (hasInlinePendingAuthoredNodes(doc.children)) return true;
  if (doc.roots) {
    for (const rootNodes of Object.values(doc.roots)) {
      if (
        Array.isArray(rootNodes) &&
        hasInlinePendingAuthoredNodes(rootNodes)
      ) {
        return true;
      }
    }
  }
  return false;
}

function readInlineAuthoredEntries(
  rec: Record<string, unknown>
): InlineAuthoredEntryLike[] {
  const entries: InlineAuthoredEntryLike[] = [];
  const rawAuthored = rec.authored;
  if (Array.isArray(rawAuthored)) {
    for (const item of rawAuthored) {
      if (item && typeof item === 'object') {
        entries.push(item as InlineAuthoredEntryLike);
      }
    }
  } else if (rawAuthored && typeof rawAuthored === 'object') {
    entries.push(rawAuthored);
  }
  for (const k of Object.keys(rec)) {
    if (k.startsWith('suggestion_') && rec[k] && typeof rec[k] === 'object') {
      entries.push(rec[k]);
    }
  }
  return entries;
}

function applyAcceptedAuthoredReverts(
  target: Record<string, unknown>,
  revertEntries: readonly InlineAuthoredEntryLike[]
): void {
  for (let i = revertEntries.length - 1; i >= 0; i -= 1) {
    const entry = revertEntries[i];
    const prevObj =
      entry.prev && typeof entry.prev === 'object' && !Array.isArray(entry.prev)
        ? (entry.prev as Record<string, unknown>)
        : null;
    if (typeof entry.key === 'string' && isSafeObjectKey(entry.key)) {
      if (entry.key === 'children' || entry.key === 'text') continue;
      const prevVal = Object.hasOwn(entry, 'before')
        ? entry.before
        : prevObj && Object.hasOwn(prevObj, entry.key)
          ? prevObj[entry.key]
          : undefined;
      if (prevVal === undefined) {
        delete target[entry.key];
      } else {
        target[entry.key] = cloneValue(prevVal);
      }
    } else if (prevObj) {
      for (const k of Object.keys(prevObj)) {
        if (
          !isSafeObjectKey(k) ||
          !Object.hasOwn(prevObj, k) ||
          k === 'children' ||
          k === 'text'
        ) {
          continue;
        }
        const prevVal = prevObj[k];
        if (prevVal === undefined) {
          delete target[k];
        } else {
          target[k] = cloneValue(prevVal);
        }
      }
    }
  }
}

function stripInlineAuthoredMarks(
  nodes: readonly Descendant[],
  projection: 'accepted' | 'proposed'
): Descendant[] {
  const out: Descendant[] = [];
  for (const node of nodes) {
    const rec = node as Record<string, unknown>;
    const entries = readInlineAuthoredEntries(rec);
    const kindOf = (entry: InlineAuthoredEntryLike): unknown =>
      entry.kind ?? entry.type;
    const hasInsert = entries.some((entry) => kindOf(entry) === 'insert');
    const hasDelete = entries.some((entry) => {
      const kind = kindOf(entry);
      return kind === 'delete' || kind === 'remove';
    });
    const hasWrap = entries.some((entry) => kindOf(entry) === 'wrap');
    const hasUnwrap = entries.some((entry) => kindOf(entry) === 'unwrap');

    if (
      (projection === 'accepted' && hasInsert) ||
      (projection === 'proposed' && hasDelete)
    ) {
      continue;
    }

    const revertEntries =
      projection === 'accepted'
        ? entries.filter((entry) => {
            const kind = kindOf(entry);
            return kind === 'format' || kind === 'update';
          })
        : [];

    if (isTextNode(node)) {
      const nextLeaf: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(rec)) {
        if (
          k === 'authored' ||
          k === 'suggestion' ||
          k === 'suggestionId' ||
          k.startsWith('suggestion_')
        ) {
          continue;
        }
        nextLeaf[k] = v;
      }
      if (revertEntries.length > 0) {
        applyAcceptedAuthoredReverts(nextLeaf, revertEntries);
      }
      out.push(nextLeaf as unknown as TextNode);
    } else if (isElementNode(node)) {
      const hadInlineChild = node.children.some((c) => isTextNode(c));
      const nextChildren = stripInlineAuthoredMarks(node.children, projection);
      if (
        (projection === 'accepted' && hasWrap) ||
        (projection === 'proposed' && hasUnwrap)
      ) {
        out.push(...nextChildren);
        continue;
      }
      if (node.children.length > 0 && nextChildren.length === 0) {
        if (!hadInlineChild) {
          continue;
        }
        nextChildren.push({ text: '' });
      }
      const nextEl: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(rec)) {
        if (
          k === 'authored' ||
          k === 'suggestion' ||
          k === 'suggestionId' ||
          k.startsWith('suggestion_')
        ) {
          continue;
        }
        nextEl[k] = v;
      }
      if (revertEntries.length > 0) {
        applyAcceptedAuthoredReverts(nextEl, revertEntries);
      }
      nextEl.children = nextChildren.length > 0 ? nextChildren : [{ text: '' }];
      out.push(nextEl as unknown as ElementNode);
    }
  }
  return out;
}

export function applyRecordSuggestionsToDoc(
  doc: DocumentValue,
  projection: 'accepted' | 'proposed'
): DocumentValue {
  const next = cloneValue(doc) as {
    children: Descendant[];
    meta?: DocumentValue['meta'];
    records?: Record<string, Record<string, Readonly<Record<string, unknown>>>>;
    roots?: Record<string, Descendant[]>;
  };

  if (projection === 'proposed') {
    const sugCol = next.records?.suggestions;
    if (sugCol && typeof sugCol === 'object') {
      const grouped = new Map<string, StaticSuggestionRecord[]>();
      for (const raw of Object.values(sugCol)) {
        if (!raw || typeof raw !== 'object') continue;
        const sug = raw as StaticSuggestionRecord;
        if (!Array.isArray(sug.path) || typeof sug.offset !== 'number') {
          continue;
        }
        const rootKey = sug.root ?? 'main';
        const bucketKey = `${rootKey}:${sug.path.join(',')}`;
        const list = grouped.get(bucketKey) ?? [];
        list.push(sug);
        grouped.set(bucketKey, list);
      }
      for (const list of grouped.values()) {
        const sorted = list
          .slice()
          .sort((a, b) => (b.offset ?? 0) - (a.offset ?? 0));
        for (const sug of sorted) {
          const targetRoot = sug.root;
          const rootNodes =
            targetRoot && targetRoot !== 'main'
              ? next.roots && Object.hasOwn(next.roots, targetRoot)
                ? next.roots[targetRoot]
                : undefined
              : next.children;
          if (!rootNodes || !sug.path || sug.path.length === 0) continue;
          let cur: Descendant | undefined = rootNodes[sug.path[0]];
          for (let i = 1; i < sug.path.length; i += 1) {
            if (!cur || !isElementNode(cur)) {
              cur = undefined;
              break;
            }
            cur = cur.children[sug.path[i]];
          }
          if (!cur || !isTextNode(cur)) continue;
          const offset = Math.max(
            0,
            Math.min(sug.offset ?? 0, cur.text.length)
          );
          const txt = typeof sug.text === 'string' ? sug.text : '';
          if (sug.kind === 'insert') {
            (cur as { text: string }).text =
              cur.text.slice(0, offset) + txt + cur.text.slice(offset);
          } else if (sug.kind === 'delete') {
            (cur as { text: string }).text =
              cur.text.slice(0, offset) + cur.text.slice(offset + txt.length);
          }
        }
      }
    }
  }

  next.children = stripInlineAuthoredMarks(next.children, projection);
  if (next.roots) {
    for (const [k, v] of Object.entries(next.roots)) {
      if (Array.isArray(v)) {
        next.roots[k] = stripInlineAuthoredMarks(v, projection);
      }
    }
  }
  if (next.records) {
    delete next.records.suggestions;
    delete next.records['authored-changes'];
  }
  return next;
}

interface StaticPendingMediaEntry {
  readonly author: string;
  readonly kind?: 'insert';
  readonly urlAfter?: string;
}

interface StaticPendingMediaMap {
  readonly byChildKey: ReadonlyMap<string, StaticPendingMediaEntry>;
  readonly byId: ReadonlyMap<string, StaticPendingMediaEntry>;
  readonly byTypeUrl: ReadonlyMap<string, StaticPendingMediaEntry>;
}

export const staticPendingMediaByEditor = new WeakMap<
  Editor,
  StaticPendingMediaMap
>();
const PENDING_MEDIA_LINK_TYPES = new Set<string>(['a', 'link']);
const PENDING_MEDIA_URL_KEYS = ['url', 'src', 'poster'] as const;
const PENDING_MEDIA_URL_KEY_SET = new Set<string>(PENDING_MEDIA_URL_KEYS);

function extractPendingMediaUrls(element: ElementNode): string[] {
  if (PENDING_MEDIA_LINK_TYPES.has(element.type)) return [];
  const rec = element as Readonly<Record<string, unknown>>;
  const urls: string[] = [];
  for (const key of PENDING_MEDIA_URL_KEYS) {
    const val = rec[key];
    if (typeof val === 'string' && val.trim().length > 0) urls.push(val);
  }
  return urls;
}

function mergePendingMediaEntry(
  existing: StaticPendingMediaEntry | undefined,
  next: StaticPendingMediaEntry
): StaticPendingMediaEntry {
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
}

function getPendingMediaEntryForNode(
  authoredRead:
    | {
        readonly reviewOf?: (node: unknown) => {
          readonly marks?: ReadonlyArray<Record<string, unknown>>;
        };
      }
    | undefined,
  element: ElementNode
): StaticPendingMediaEntry | null {
  const marks: InlineAuthoredEntryLike[] = [];
  if (typeof authoredRead?.reviewOf === 'function') {
    try {
      const review = authoredRead.reviewOf(element);
      if (Array.isArray(review?.marks)) {
        for (const m of review.marks) marks.push(m);
      }
    } catch {
      // Fall through to inline authored check
    }
  }
  if (marks.length === 0) {
    for (const entry of readInlineAuthoredEntries(element)) {
      marks.push(entry);
    }
  }
  if (marks.length === 0) return null;
  const authors: string[] = [];
  let hasInsert = false;
  let hasUrlFormat = false;
  for (const mark of marks) {
    const author =
      typeof mark.author === 'string'
        ? mark.author
        : typeof mark.authorId === 'string'
          ? mark.authorId
          : typeof mark.userId === 'string'
            ? mark.userId
            : '';
    if (!author) continue;
    if (mark.kind === 'insert' || mark.type === 'insert') {
      hasInsert = true;
      authors.push(author);
    } else if (
      (mark.kind === 'format' || mark.type === 'update') &&
      typeof mark.key === 'string' &&
      PENDING_MEDIA_URL_KEY_SET.has(mark.key)
    ) {
      hasUrlFormat = true;
      authors.push(author);
    }
  }
  if (authors.length === 0) return null;
  const rec = element as Readonly<Record<string, unknown>>;
  return {
    author: [...new Set(authors)].join(' '),
    ...(hasInsert ? { kind: 'insert' } : {}),
    ...(hasUrlFormat && typeof rec.url === 'string'
      ? { urlAfter: rec.url }
      : {}),
  };
}

type StaticAuthoredReadPort = Readonly<{
  readonly reviewOf?: (node: unknown) => {
    readonly marks?: ReadonlyArray<Record<string, unknown>>;
  };
}>;

const getStaticAuthoredRead = (
  editor: Editor
): StaticAuthoredReadPort | undefined => {
  const entry = editor.kit?.pluginsByKey?.get('authored');
  const portal = entry && editor.plugin(entry.handle);
  if (!portal?.installed) return undefined;
  const pluginRead = Reflect.get(portal, 'read') as
    | StaticAuthoredReadPort
    | undefined;
  if (pluginRead?.reviewOf) return pluginRead;
  const pluginApi = Reflect.get(portal, 'api') as
    | StaticAuthoredReadPort
    | undefined;
  return pluginApi?.reviewOf ? pluginApi : undefined;
};

export function collectStaticPendingMedia(
  sourceEditor: Editor | undefined,
  sourceDoc: DocumentValue,
  kit: CompiledKit | undefined
): StaticPendingMediaMap | null {
  let tempEditor: Editor | undefined;
  let authoredRead: StaticAuthoredReadPort | undefined;
  const canUseSource =
    sourceEditor &&
    valueGet(sourceEditor) === sourceDoc &&
    typeof sourceEditor.plugin === 'function';
  if (canUseSource) {
    authoredRead = getStaticAuthoredRead(sourceEditor);
  } else if (kit) {
    try {
      tempEditor = createStaticReadEditor(sourceDoc, kit);
      authoredRead = getStaticAuthoredRead(tempEditor);
    } catch {
      tempEditor = undefined;
    }
  }

  const byId = new Map<string, StaticPendingMediaEntry>();
  const byTypeUrl = new Map<string, StaticPendingMediaEntry>();
  const byChildKey = new Map<string, StaticPendingMediaEntry>();

  const registerElement = (
    element: ElementNode,
    entry: StaticPendingMediaEntry
  ) => {
    const urls = extractPendingMediaUrls(element);
    if (urls.length === 0) return;
    if (typeof element.id === 'string' && element.id.length > 0) {
      byId.set(element.id, mergePendingMediaEntry(byId.get(element.id), entry));
      return;
    }
    for (const url of urls) {
      const key = `${element.type}\0${url}`;
      byTypeUrl.set(key, mergePendingMediaEntry(byTypeUrl.get(key), entry));
    }
  };

  const walk = (nodes: readonly Descendant[]) => {
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      const ownEntry = getPendingMediaEntryForNode(authoredRead, node);
      if (ownEntry) registerElement(node, ownEntry);
      for (const child of node.children) {
        if (!isElementNode(child)) continue;
        const childUrls = extractPendingMediaUrls(child);
        if (childUrls.length > 0) {
          const effective =
            getPendingMediaEntryForNode(authoredRead, child) ?? ownEntry;
          if (effective) {
            if (typeof node.id === 'string' && node.id.length > 0) {
              byId.set(
                node.id,
                mergePendingMediaEntry(byId.get(node.id), effective)
              );
            } else {
              for (const url of childUrls) {
                const key = `${node.type}\0${child.type}\0${url}`;
                byChildKey.set(
                  key,
                  mergePendingMediaEntry(byChildKey.get(key), effective)
                );
              }
            }
          }
        }
      }
      walk(node.children);
    }
  };

  try {
    walk(sourceDoc.children);
    if (sourceDoc.roots) {
      for (const rootNodes of Object.values(sourceDoc.roots)) {
        if (rootNodes) walk(rootNodes);
      }
    }
  } finally {
    tempEditor?.destroy?.();
  }

  if (byId.size === 0 && byTypeUrl.size === 0 && byChildKey.size === 0) {
    return null;
  }
  return { byChildKey, byId, byTypeUrl };
}

export function readStaticPendingMediaAttributes(
  editor: Editor | undefined,
  element: ElementNode
): Record<string, string> | null {
  if (!editor) return null;
  const map = staticPendingMediaByEditor.get(editor);
  if (!map) return null;
  let entry: StaticPendingMediaEntry | undefined;
  if (typeof element.id === 'string' && element.id.length > 0) {
    entry = map.byId.get(element.id);
  } else {
    for (const url of extractPendingMediaUrls(element)) {
      entry = map.byTypeUrl.get(`${element.type}\0${url}`);
      if (entry) break;
    }
    if (!entry) {
      for (const child of element.children) {
        if (!isElementNode(child)) continue;
        for (const url of extractPendingMediaUrls(child)) {
          entry = map.byChildKey.get(`${element.type}\0${child.type}\0${url}`);
          if (entry) break;
        }
        if (entry) break;
      }
    }
  }
  if (!entry) return null;
  return {
    'data-editor-authored-author': entry.author,
    ...(entry.kind ? { 'data-editor-authored-kind': entry.kind } : {}),
    ...(entry.urlAfter
      ? { 'data-editor-authored-url-after': entry.urlAfter }
      : {}),
  };
}
