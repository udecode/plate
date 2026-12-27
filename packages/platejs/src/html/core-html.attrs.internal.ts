import { isSafeObjectKey } from '../core/clone';
import type { DOMElementSpecHint, DOMLeafSpecHint } from '../core/facets';
import type { CompiledPlugins } from '../core/plugin-core';
import { isNumber, isString } from '../core/plugin-utils';
import { type Reader, readStateOf } from '../core/read-state';
import {
  joinCls,
  resolveSanitizedAttrs as resolveCoreSanitizedAttrs,
  type ResolvedSanitizedAttrs,
  SAFE_ATTR_NAME_RE,
  sanitizeUrl,
} from '../core/render-spec';
import {
  escapeHtmlAttr,
  escapeHtmlText,
  hasAsciiControl,
  splitSrcsetCandidates,
} from '../core/render-values';
import type { CompiledSchema } from '../core/schema';
import type {
  Descendant,
  ElementNode,
  NodeKey,
  Path,
  TextNode,
} from '../core/types';
import { decodeHtmlEntities, tagMap, words } from './html-scan';

export const INERT_ATTR_OPTS = { inertRemoteMedia: true } as const;
const REMOTE_MEDIA_URL_RE = /^(?:https?:|\/\/|\\\\)/iu;
const isRemoteMediaUrl = (raw: string): boolean => {
  const t = raw.trim();
  return (
    Boolean(t) &&
    (REMOTE_MEDIA_URL_RE.test(t) ||
      (t.includes('&') &&
        REMOTE_MEDIA_URL_RE.test(decodeHtmlEntities(t).trim())))
  );
};

const inertUrlTransform = (
  lower: string,
  v: string,
  setAttr: (name: string, value: string, key?: string) => void
): boolean => {
  if (lower === 'srcset') {
    if (hasAsciiControl(v)) return true;
    const safe: string[] = [];
    const inert: string[] = [];
    for (const { descriptor, url } of splitSrcsetCandidates(v)) {
      const cand = descriptor ? `${url} ${descriptor}` : url;
      if (isRemoteMediaUrl(url)) inert.push(cand);
      else if (sanitizeUrl(url) !== null) safe.push(cand);
    }
    if (safe.length) setAttr('srcset', safe.join(', '));
    if (inert.length) setAttr('data-inert-srcset', inert.join(', '));
    return true;
  }
  if ((lower === 'src' || lower === 'poster') && isRemoteMediaUrl(v)) {
    if (!hasAsciiControl(v)) setAttr(`data-inert-${lower}`, v.trim());
    return true;
  }
  return false;
};

/** Resolves sanitized HTML attributes, class names, and inline styles for a rendered node. */
export const resolveSanitizedAttrs = (
  attrs: Readonly<Record<string, string | undefined>> | undefined,
  className?: string,
  style?: Readonly<Record<string, string | number | undefined>>,
  protectedAttrs?: Readonly<Record<string, string | undefined>>,
  options?: { readonly inertRemoteMedia?: boolean }
): ResolvedSanitizedAttrs =>
  resolveCoreSanitizedAttrs(
    attrs,
    className,
    style,
    protectedAttrs,
    options?.inertRemoteMedia === true ? inertUrlTransform : undefined
  );

export const BLOCK_PHRASING_TAGS =
  /*#__PURE__*/
  words('p h1 h2 h3 h4 h5 h6');

/** Serializes sanitized HTML attributes, class names, and styles into an attribute string. */
export function serializeAttrs(
  attrs: Readonly<Record<string, string | undefined>> | undefined,
  className?: string,
  style?: Readonly<Record<string, string | number | undefined>>,
  protectedAttrs?: Readonly<Record<string, string | undefined>>,
  options?: { readonly inertRemoteMedia?: boolean }
): string {
  const resolved = resolveSanitizedAttrs(
    attrs,
    className,
    style,
    protectedAttrs,
    options
  );
  let out = '';
  if (resolved.className) {
    out += ` class="${escapeHtmlAttr(resolved.className)}"`;
  }
  if (resolved.style) out += ` style="${escapeHtmlAttr(resolved.style)}"`;
  for (const entry of resolved.attrs.values()) {
    out += ` ${entry.name}="${escapeHtmlAttr(entry.value)}"`;
  }
  return out;
}

export const serializeSpecAttrs = (
  spec: Pick<DOMElementSpecHint, 'attrs' | 'className' | 'style'>,
  protectedAttrs?: Readonly<Record<string, string | undefined>>,
  attrOpts?: { readonly inertRemoteMedia?: boolean }
): string =>
  serializeAttrs(
    spec.attrs,
    spec.className,
    spec.style,
    protectedAttrs,
    attrOpts
  );

export const SIMPLE_BLOCK_TAGS =
  /*#__PURE__*/
  tagMap('blockquote h1 h2 h3 h4 h5 h6 li ol p table tr ul', {
    code_block: 'pre',
    paragraph: 'div',
  });

export const SIMPLE_FAST_SPEC_TAGS =
  /*#__PURE__*/
  words('blockquote div h1 h2 h3 h4 h5 h6 li ol p pre ul');

/** Inline decoration range or widget rendered inside a text leaf's DOM or HTML output. */
export interface LeafDecorationSpan {
  readonly anchorOffset: number;
  readonly atomic?: boolean;
  readonly attrs?: Readonly<Record<string, string | undefined>>;
  readonly className?: string;
  readonly focusOffset: number;
  readonly key?: string;
  readonly kind?: 'mark' | 'replace' | 'widget';
  readonly render?: () => unknown;
  readonly side?: number;
}

/** First-writer non-overlapping arbitration for inline replace intervals, sorted by start offset. */
export function resolveInlineReplaceWinners<
  T extends { readonly end: number; readonly start: number },
>(replaces: readonly T[]): T[] {
  const winners: T[] = [];
  for (const item of replaces) {
    if (item.end <= item.start) continue;
    let overlaps = false;
    for (const prev of winners) {
      if (item.start < prev.end && item.end > prev.start) {
        overlaps = true;
        break;
      }
    }
    if (!overlaps) winners.push(item);
  }
  winners.sort((a, b) => a.start - b.start || a.end - b.end);
  return winners;
}

/** Custom element, leaf, and text decoration callbacks for HTML serialization. */
export interface HtmlRenderSpec {
  readonly decorateTextLeaf?: (
    text: TextNode,
    path: Path
  ) => readonly LeafDecorationSpan[];
  readonly element?: (
    element: ElementNode,
    path: Path
  ) => DOMElementSpecHint | null | undefined;
  readonly leaf?: (
    marks: Readonly<Record<string, unknown>>,
    text: TextNode,
    path: Path,
    readOnly?: boolean
  ) => DOMLeafSpecHint;
  readonly renderText?: (
    rawText: string,
    spans: readonly LeafDecorationSpan[],
    commentIds: Set<string>
  ) => string;
}

/** Options configuring how editor nodes and leaves are rendered to HTML. */
export interface UnifiedRenderOptions {
  readonly domSpec?: HtmlRenderSpec;
  readonly editor?: unknown;
  readonly externalTextFallback?: (element: ElementNode) => string | undefined;
  readonly externalTextLabels?: Readonly<Record<string, string>>;
  readonly hasWidgetComponent?: (element: ElementNode) => boolean;
  readonly includeEditorAttrs?: boolean;
  readonly inertRemoteMedia?: boolean;
  readonly isWidgetElement?: (element: ElementNode, path: Path) => boolean;
  readonly plugins?: CompiledPlugins;
  readonly readOnly?: boolean;
  readonly renderWidgetStatic?: (
    element: ElementNode,
    childrenHtml: string
  ) => string | undefined;
  readonly resolveKey?: (node: Descendant) => NodeKey;
  readonly sanitizeCustomHtml?: (html: string) => string;
  readonly schema?: CompiledSchema;
  readonly widgetTypes?: ReadonlySet<string>;
  readonly wrapStringSpan?: boolean;
}

export const nodeKeyAttribute = (key?: string) =>
  key === undefined ? '' : ` data-editor-node-key="${escapeHtmlAttr(key)}"`;

const isDecorSemanticAttr = (k: string) =>
  k === 'data-authored' ||
  k.startsWith('data-authored-') ||
  k.startsWith('data-editor-node') ||
  k.startsWith('data-editor-inactive-selection') ||
  k.startsWith('data-editor-authored-');

export const isCommentDecorAttr = (k: string) =>
  /^data-comment(?:$|-(?:id|ids|active)$)/.test(k);

const AUTHORED_LIST_ATTRS =
  /*#__PURE__*/
  words(
    'data-editor-authored-kind data-editor-authored-groups data-editor-authored-author data-editor-authored-change data-authored-changes'
  );

/** Renders plain leaf text with overlapping mark decoration spans into sanitized HTML. */
export function renderDecoratedRawText(
  rawText: string,
  spans: readonly LeafDecorationSpan[],
  commentIds: Set<string>
): string {
  const len = rawText.length;
  const cuts = new Set<number>([0, len]);
  const valid: Array<{
    end: number;
    order: number;
    span: LeafDecorationSpan;
    start: number;
  }> = [];
  for (const s of spans) {
    if (s.kind === 'replace') continue;
    const start = Math.max(0, Math.min(len, s.anchorOffset, s.focusOffset));
    const end = Math.max(
      0,
      Math.min(len, Math.max(s.anchorOffset, s.focusOffset))
    );
    if (end <= start) continue;
    const ids = s.attrs?.['data-comment-id'];
    if (isString(ids)) {
      for (const id of ids.split(/\s+/)) if (id) commentIds.add(id);
    }
    cuts.add(start);
    cuts.add(end);
    valid.push({ end, order: valid.length, span: s, start });
  }
  if (!valid.length) return escapeHtmlText(rawText);
  const points = [...cuts].sort((a, b) => a - b);
  valid.sort((a, b) => a.start - b.start);
  let active: typeof valid = [];
  let cursor = 0;
  let out = '';
  for (let i = 0; i < points.length - 1; i += 1) {
    const start = points[i];
    const end = points[i + 1];
    if (end <= start) continue;
    active = active.filter((item) => item.end > start);
    const prevCount = active.length;
    while (cursor < valid.length && valid[cursor].start <= start) {
      const item = valid[cursor];
      cursor += 1;
      if (item.end >= end) active.push(item);
    }
    if (active.length > prevCount && active.length > 1) {
      active.sort((a, b) => a.order - b.order);
    }
    const chunk = escapeHtmlText(rawText.slice(start, end));
    if (!active.length) {
      out += chunk;
      continue;
    }
    type Layer = {
      active?: boolean;
      attrs?: Record<string, string>;
      className: string;
      semantic?: Record<string, string>;
    };
    const merged: Layer = { className: '' };
    const comments = new Map<string, Layer>();
    for (const {
      span: { attrs, className },
    } of active) {
      const rawId = attrs?.['data-comment-id'];
      const ids =
        isString(rawId) && rawId ? rawId.split(/\s+/).filter(Boolean) : [''];
      const entries = attrs && Object.entries(attrs);
      for (const id of ids) {
        const layer = id ? (comments.get(id) ?? { className: '' }) : merged;
        if (id) {
          comments.set(id, layer);
          const flag = attrs?.['data-comment-active'];
          if (flag === 'true' || flag === '') layer.active = true;
        }
        layer.className = joinCls(layer.className, className);
        if (!entries) continue;
        for (const [k, v] of entries) {
          if (v === undefined || (id && isCommentDecorAttr(k))) continue;
          if (!isCommentDecorAttr(k) && !isDecorSemanticAttr(k)) {
            (layer.attrs ??= {})[k] = v;
          } else if (isSafeObjectKey(k) && SAFE_ATTR_NAME_RE.test(k)) {
            layer.semantic ??= {};
            const sem = layer.semantic;
            if (!id && AUTHORED_LIST_ATTRS.has(k) && sem[k]) {
              const tokens = sem[k].split(' ');
              for (const tok of v.split(' ')) {
                if (tok && !tokens.includes(tok)) tokens.push(tok);
              }
              sem[k] = tokens.join(' ');
            } else {
              sem[k] = v;
            }
          }
        }
      }
    }
    let rendered = chunk;
    const wrap = (layer: Layer, id?: string) => {
      rendered = `<span${serializeAttrs(
        layer.attrs,
        layer.className || undefined,
        undefined,
        {
          ...(id ? { 'data-comment': 'true', 'data-comment-id': id } : {}),
          'data-editor-decoration': 'true',
          ...(layer.active ? { 'data-comment-active': 'true' } : {}),
          ...layer.semantic,
        }
      )}>${rendered}</span>`;
    };
    if (merged.attrs || merged.className || merged.semantic) wrap(merged);
    for (const [id, layer] of [...comments].reverse()) wrap(layer, id);
    out += rendered;
  }
  return out;
}

const firstString = (...values: unknown[]): string =>
  values.find((v) => isString(v)) ?? '';

export function assignAuthoredAttrs(
  target: Record<string, string>,
  rawAuthored: unknown,
  markTextNode = false
): boolean {
  const sets = {
    author: new Set<string>(),
    change: new Set<string>(),
    groups: new Set<string>(),
    kind: new Set<string>(),
  };
  let youngest: { group: string; id: string; time: number } | undefined;
  for (const item of Array.isArray(rawAuthored) ? rawAuthored : [rawAuthored]) {
    if (!item || typeof item !== 'object' || item.kind === 'held') continue;
    const rec = item as Record<string, unknown>;
    const id = firstString(rec.change, rec.id);
    const group = firstString(rec.groupId, rec.id, rec.change);
    const time = isNumber(rec.at)
      ? rec.at
      : isNumber(rec.createdAt)
        ? rec.createdAt
        : 0;
    if (
      !youngest ||
      time > youngest.time ||
      (time === youngest.time && id > youngest.id)
    ) {
      youngest = { group, id, time };
    }
    sets.change.add(firstString(rec.id, rec.change));
    sets.kind.add(firstString(rec.kind, rec.type));
    sets.groups.add(group);
    sets.author.add(firstString(rec.authorId, rec.author));
  }
  sets.change.delete('');
  sets.kind.delete('');
  if (!sets.change.size && !sets.kind.size) return false;
  if (markTextNode) target['data-editor-node'] = 'text';
  if (youngest?.group) sets.groups.delete(youngest.group);
  for (const [key, values] of Object.entries(sets)) {
    const list = [...values].filter(Boolean);
    if (key === 'groups' && youngest?.group) list.unshift(youngest.group);
    if (list.length) target[`data-editor-authored-${key}`] = list.join(' ');
  }
  return true;
}

export const hasDefinedProp = (obj: Record<string, unknown> | undefined) =>
  Boolean(obj && Object.values(obj).some((v) => v !== undefined));

export const sanitizeCustom = (
  html: string,
  opts: UnifiedRenderOptions
): string =>
  opts.sanitizeCustomHtml
    ? opts.sanitizeCustomHtml(html)
    : escapeHtmlText(html);

export const resolveRenderNodeKey = (
  node: Descendant,
  options: UnifiedRenderOptions
): string | undefined => {
  const k =
    options.resolveKey?.(node) ??
    (options.editor &&
    typeof options.editor === 'object' &&
    '~state' in options.editor
      ? (() => {
          const s = readStateOf(options.editor as Reader);
          return s && !s.destroyed ? s.getNodeKey?.(node) : undefined;
        })()
      : undefined);
  return k != null ? String(k) : undefined;
};

export const paragraphClass = (name?: string) =>
  name?.split(/\s+/).includes('editor-paragraph')
    ? name
    : joinCls('editor-paragraph', name);
