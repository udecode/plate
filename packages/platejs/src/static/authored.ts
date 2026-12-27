import { cloneValue, isSafeObjectKey } from '../core/clone';
import type { Editor } from '../core/editor-types';
import { AuthoredPolicyPort } from '../core/ports';
import {
  type Descendant,
  type DocumentValue,
  type ElementNode,
  isElementNode,
  isTextNode,
  type TextNode,
} from '../core/types';
import { createStaticReadEditor, readEditorDoc, type StaticKit } from './kit';

type AuthoredEntry = Readonly<Record<string, unknown>>;
type PendingMediaEntry = {
  readonly author: string;
  readonly kind?: 'insert';
  readonly urlAfter?: string;
};
type PendingMediaMap = {
  readonly byChildKey: ReadonlyMap<string, PendingMediaEntry>;
  readonly byId: ReadonlyMap<string, PendingMediaEntry>;
  readonly byTypeUrl: ReadonlyMap<string, PendingMediaEntry>;
};

export const staticPendingMediaByEditor = new WeakMap<
  Editor,
  PendingMediaMap
>();
const URL_KEYS = ['url', 'src', 'poster'] as const;
const URL_KEY_SET = new Set<string>(URL_KEYS);

const isAuthoredKey = (k: string) => k === 'authored';

const hasInlinePending = (nodes: readonly Descendant[]): boolean =>
  nodes.some((n) => {
    const r = n as Record<string, unknown>;
    if (r.authored !== undefined) return true;
    return isElementNode(n) && hasInlinePending(n.children);
  });

export function hasPendingAuthoredSuggestions(doc: DocumentValue): boolean {
  const changes = doc.records?.['authored-changes'];
  if (
    changes &&
    typeof changes === 'object' &&
    Object.keys(changes).length > 0
  ) {
    return true;
  }
  return (
    hasInlinePending(doc.children) ||
    Object.values(doc.roots ?? {}).some(
      (r) => Array.isArray(r) && hasInlinePending(r)
    )
  );
}

function readInlineEntries(rec: Record<string, unknown>): AuthoredEntry[] {
  const out: AuthoredEntry[] = [];
  const raw = rec.authored;
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (item && typeof item === 'object') out.push(item as AuthoredEntry);
    }
  } else if (raw && typeof raw === 'object') {
    out.push(raw as AuthoredEntry);
  }
  return out;
}

function applyAcceptedReverts(
  target: Record<string, unknown>,
  entries: readonly AuthoredEntry[]
) {
  const setKey = (k: string, val: unknown) => {
    if (!isSafeObjectKey(k) || k === 'children' || k === 'text') return;
    if (val === undefined) delete target[k];
    else target[k] = cloneValue(val);
  };
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const e = entries[i];
    const prevObj =
      e.prev && typeof e.prev === 'object' && !Array.isArray(e.prev)
        ? (e.prev as Record<string, unknown>)
        : null;
    if (typeof e.key === 'string') {
      setKey(
        e.key,
        Object.hasOwn(e, 'before')
          ? e.before
          : prevObj && Object.hasOwn(prevObj, e.key)
            ? prevObj[e.key]
            : undefined
      );
    } else if (prevObj) {
      for (const k of Object.keys(prevObj)) {
        if (Object.hasOwn(prevObj, k)) setKey(k, prevObj[k]);
      }
    }
  }
}

function stripInlineMarks(
  nodes: readonly Descendant[],
  projection: 'accepted' | 'proposed'
): Descendant[] {
  const out: Descendant[] = [];
  for (const node of nodes) {
    const rec = node as Record<string, unknown>;
    const entries = readInlineEntries(rec);
    const kindOf = (e: AuthoredEntry) => e.kind ?? e.type;
    if (
      (projection === 'accepted' &&
        entries.some((e) => kindOf(e) === 'insert')) ||
      (projection === 'proposed' &&
        entries.some((e) => kindOf(e) === 'delete' || kindOf(e) === 'remove'))
    ) {
      continue;
    }
    const copy: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rec)) {
      if (!isAuthoredKey(k)) copy[k] = v;
    }
    if (projection === 'accepted') {
      const reverts = entries.filter(
        (e) => kindOf(e) === 'format' || kindOf(e) === 'update'
      );
      if (reverts.length) applyAcceptedReverts(copy, reverts);
    }
    if (isTextNode(node)) {
      out.push(copy as unknown as TextNode);
    } else if (isElementNode(node)) {
      const hadText = node.children.some(isTextNode);
      const kids = stripInlineMarks(node.children, projection);
      if (
        (projection === 'accepted' &&
          entries.some((e) => kindOf(e) === 'wrap')) ||
        (projection === 'proposed' &&
          entries.some((e) => kindOf(e) === 'unwrap'))
      ) {
        out.push(...kids);
        continue;
      }
      if (node.children.length > 0 && !kids.length) {
        if (!hadText) continue;
        kids.push({ text: '' });
      }
      copy.children = kids.length ? kids : [{ text: '' }];
      out.push(copy as unknown as ElementNode);
    }
  }
  return out;
}

export function projectStaticInlineAuthoredDoc(
  doc: DocumentValue,
  projection: 'accepted' | 'proposed'
): DocumentValue {
  const next = cloneValue(doc) as {
    children: Descendant[];
    meta?: DocumentValue['meta'];
    records?: Record<string, Record<string, Readonly<Record<string, unknown>>>>;
    roots?: Record<string, Descendant[]>;
  };
  next.children = stripInlineMarks(next.children, projection);
  if (next.roots) {
    for (const [k, v] of Object.entries(next.roots)) {
      if (Array.isArray(v)) next.roots[k] = stripInlineMarks(v, projection);
    }
  }
  if (next.records) {
    delete next.records['authored-changes'];
  }
  return next;
}

const mediaUrls = (el: ElementNode): string[] =>
  el.type === 'a' || el.type === 'link'
    ? []
    : URL_KEYS.map((k) => (el as Record<string, unknown>)[k]).filter(
        (v): v is string => typeof v === 'string' && Boolean(v.trim())
      );

const mergeMedia = (
  a: PendingMediaEntry | undefined,
  b: PendingMediaEntry
): PendingMediaEntry =>
  a
    ? {
        author: [
          ...new Set(
            [...a.author.split(' '), ...b.author.split(' ')].filter(Boolean)
          ),
        ].join(' '),
        ...(a.kind === 'insert' || b.kind === 'insert'
          ? { kind: 'insert' as const }
          : {}),
        ...((a.urlAfter ?? b.urlAfter)
          ? { urlAfter: a.urlAfter ?? b.urlAfter }
          : {}),
      }
    : b;

function pendingMediaForNode(
  reviewOf:
    | ((n: unknown) => {
        readonly marks?: ReadonlyArray<Record<string, unknown>>;
      })
    | undefined,
  el: ElementNode
): PendingMediaEntry | null {
  let marks: AuthoredEntry[] = [];
  try {
    const m = reviewOf?.(el)?.marks;
    if (Array.isArray(m)) marks = [...m];
  } catch {
    // Fall back to inline marks
  }
  if (!marks.length) marks = readInlineEntries(el);
  if (!marks.length) return null;
  const authors: string[] = [];
  let hasInsert = false;
  let hasUrlFormat = false;
  for (const m of marks) {
    const author =
      typeof m.author === 'string'
        ? m.author
        : typeof m.authorId === 'string'
          ? m.authorId
          : typeof m.userId === 'string'
            ? m.userId
            : '';
    if (!author) continue;
    if (m.kind === 'insert' || m.type === 'insert') {
      hasInsert = true;
      authors.push(author);
    } else if (
      (m.kind === 'format' || m.type === 'update') &&
      typeof m.key === 'string' &&
      URL_KEY_SET.has(m.key)
    ) {
      hasUrlFormat = true;
      authors.push(author);
    }
  }
  if (!authors.length) return null;
  const { url } = el as Record<string, unknown>;
  return {
    author: [...new Set(authors)].join(' '),
    ...(hasInsert ? { kind: 'insert' } : {}),
    ...(hasUrlFormat && typeof url === 'string' ? { urlAfter: url } : {}),
  };
}

export function collectStaticPendingMedia(
  sourceEditor: Editor | undefined,
  sourceDoc: DocumentValue,
  kit: StaticKit | undefined
): PendingMediaMap | null {
  let temp: Editor | undefined;
  const reviewOf =
    sourceEditor && readEditorDoc(sourceEditor) === sourceDoc
      ? sourceEditor.getPort?.(AuthoredPolicyPort)?.reviewOf
      : kit
        ? (() => {
            try {
              temp = createStaticReadEditor(sourceDoc, kit);
              return temp.getPort?.(AuthoredPolicyPort)?.reviewOf;
            } catch {
              return undefined;
            }
          })()
        : undefined;
  const byId = new Map<string, PendingMediaEntry>();
  const byTypeUrl = new Map<string, PendingMediaEntry>();
  const byChildKey = new Map<string, PendingMediaEntry>();
  const walk = (nodes: readonly Descendant[]) => {
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      const own = pendingMediaForNode(reviewOf, node);
      if (own && mediaUrls(node).length) {
        if (typeof node.id === 'string' && node.id) {
          byId.set(node.id, mergeMedia(byId.get(node.id), own));
        } else {
          for (const u of mediaUrls(node)) {
            byTypeUrl.set(
              `${node.type}\0${u}`,
              mergeMedia(byTypeUrl.get(`${node.type}\0${u}`), own)
            );
          }
        }
      }
      for (const child of node.children) {
        if (!isElementNode(child)) continue;
        const cUrls = mediaUrls(child);
        const eff = cUrls.length
          ? (pendingMediaForNode(reviewOf, child) ?? own)
          : null;
        if (!eff) continue;
        if (typeof node.id === 'string' && node.id) {
          byId.set(node.id, mergeMedia(byId.get(node.id), eff));
        } else {
          for (const u of cUrls) {
            byChildKey.set(
              `${node.type}\0${child.type}\0${u}`,
              mergeMedia(
                byChildKey.get(`${node.type}\0${child.type}\0${u}`),
                eff
              )
            );
          }
        }
      }
      walk(node.children);
    }
  };
  try {
    walk(sourceDoc.children);
    for (const rootNodes of Object.values(sourceDoc.roots ?? {})) {
      if (rootNodes) walk(rootNodes);
    }
  } finally {
    temp?.destroy?.();
  }
  return byId.size || byTypeUrl.size || byChildKey.size
    ? { byChildKey, byId, byTypeUrl }
    : null;
}

export function readStaticPendingMediaAttributes(
  editor: Editor | undefined,
  el: ElementNode
): Record<string, string> | null {
  const map = editor ? staticPendingMediaByEditor.get(editor) : undefined;
  if (!map) return null;
  let entry =
    typeof el.id === 'string' && el.id ? map.byId.get(el.id) : undefined;
  if (!entry) {
    for (const u of mediaUrls(el)) {
      entry = map.byTypeUrl.get(`${el.type}\0${u}`);
      if (entry) break;
    }
  }
  if (!entry) {
    for (const c of el.children) {
      if (!isElementNode(c)) continue;
      for (const u of mediaUrls(c)) {
        entry = map.byChildKey.get(`${el.type}\0${c.type}\0${u}`);
        if (entry) break;
      }
      if (entry) break;
    }
  }
  return entry
    ? {
        'data-editor-authored-author': entry.author,
        ...(entry.kind ? { 'data-editor-authored-kind': entry.kind } : {}),
        ...(entry.urlAfter
          ? { 'data-editor-authored-url-after': entry.urlAfter }
          : {}),
      }
    : null;
}
