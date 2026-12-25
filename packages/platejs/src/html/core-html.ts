import { isSafeObjectKey } from '../core/clone';
import { editOnly } from '../core/edit-only';
import type { Editor } from '../core/editor-types';
import {
  type DOMElementSpecHint,
  type DOMLeafSpecHint,
  domElementSpecFacet,
  domLeafSpecFacet,
  editOnlyFacet,
  injectFacet,
  renderStaticFacet,
  slotFacet,
} from '../core/facets';
import { injectedAnchors } from '../core/injected-anchor';
import type { CompiledPlugins } from '../core/plugin-core';
import { isNumber, isString } from '../core/plugin-utils';
import { nodeKey } from '../core/queries/roots';
import type { Reader } from '../core/reader';
import {
  applyInjectsToSpec,
  defaultElementSpec,
  INLINE_CONTENT_TAGS,
  injectProps,
  isExtraEditorAttr,
  joinCls,
  resolveSanitizedAttrs as resolveCoreSanitizedAttrs,
  type ResolvedSanitizedAttrs,
  SAFE_ATTR_NAME_RE,
  sanitizeTag,
  sanitizeUrl,
  VALID_ALIGNS,
  VOID_TAGS,
} from '../core/render-spec';
import {
  escapeHtmlAttr,
  escapeHtmlText,
  hasAsciiControl,
  splitSrcsetCandidates,
} from '../core/render-values';
import type { CompiledSchema } from '../core/schema';
import { getTextBlockDirection } from '../core/text-direction';
import type {
  Descendant,
  ElementNode,
  NodeKey,
  Path,
  TextNode,
} from '../core/types';
import { isTextNode } from '../core/types';
import {
  decodeHtmlEntities,
  isPlainTextLeaf,
  LEAF_MARK_TAGS,
  tagMap,
  words,
} from './html-scan';

export {
  applyInjectsToSpec,
  CORE_INTERNAL_EDITOR_ATTRS,
  defaultElementSpec,
  forEachInjectProp,
  INLINE_CONTENT_TAGS,
  isProtectedEditorAttr,
  isUnsafeCssValue,
  isUnsafeStyleAttr,
  type ResolvedSanitizedAttrs,
  SAFE_HTML_TAGS,
  sanitizeSrcset,
  sanitizeStyleString,
  sanitizeTag,
  sanitizeUrl,
  serializeStyle,
  URL_ATTRS,
  VALID_ALIGNS,
  VOID_TAGS,
} from '../core/render-spec';

export { decodeHtmlEntities, escapeHtmlAttr, escapeHtmlText };

const INERT_ATTR_OPTS = { inertRemoteMedia: true } as const;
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

const BLOCK_PHRASING_TAGS =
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

const serializeSpecAttrs = (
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

const SIMPLE_BLOCK_TAGS =
  /*#__PURE__*/
  tagMap('blockquote h1 h2 h3 h4 h5 h6 li ol p table tr ul', {
    code_block: 'pre',
    paragraph: 'div',
  });

const SIMPLE_FAST_SPEC_TAGS =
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

const nodeKeyAttribute = (key?: string) =>
  key === undefined ? '' : ` data-editor-node-key="${escapeHtmlAttr(key)}"`;

const isDecorSemanticAttr = (k: string) =>
  k === 'data-authored' ||
  k.startsWith('data-authored-') ||
  k.startsWith('data-editor-node') ||
  k.startsWith('data-editor-inactive-selection') ||
  k.startsWith('data-editor-authored-');

const isCommentDecorAttr = (k: string) =>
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

function assignAuthoredAttrs(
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

const hasDefinedProp = (obj: Record<string, unknown> | undefined) =>
  Boolean(obj && Object.values(obj).some((v) => v !== undefined));

/** Renders a single text leaf node with marks and decorations to an HTML string. */
export function renderLeafToHtml(
  leaf: TextNode,
  path: Path,
  options: {
    readonly domSpec?: HtmlRenderSpec;
    readonly editor?: unknown;
    readonly emitEmptyBr?: boolean;
    readonly emitEmptyZeroWidth?: boolean;
    readonly forceLeafSpan?: boolean;
    readonly includeEditorAttrs?: boolean;
    readonly inertRemoteMedia?: boolean;
    readonly nodeKey?: string;
    readonly plugins?: CompiledPlugins;
    readonly readOnly?: boolean;
    readonly schema?: CompiledSchema;
    readonly wrapStringSpan?: boolean;
  } = {}
): string {
  const rawText = leaf.text;
  const { domSpec, includeEditorAttrs, plugins, wrapStringSpan } = options;
  const schema =
    options.schema ??
    (options.editor &&
    typeof options.editor === 'object' &&
    'state' in options.editor
      ? (options.editor as Editor).state.schema
      : undefined);
  const leafSpecFns = plugins?.getFacet(domLeafSpecFacet) ?? [];
  const hasInjects = Boolean(plugins?.getFacet(injectFacet).length);
  const emptyEditor = !rawText && includeEditorAttrs === true;
  const emitEmptyZw = emptyEditor && options.emitEmptyZeroWidth === true;
  const emitEmptyBlockBr =
    emptyEditor && !emitEmptyZw && options.emitEmptyBr === true;
  let nodeKeyAttr = nodeKeyAttribute(options.nodeKey);
  const decoratedSpans = domSpec?.decorateTextLeaf?.(leaf, path);
  const hasDecoratedSpans = !!decoratedSpans?.length;
  const decoratedCommentIds = new Set<string>();
  const hasCustomLeafFn = !!(domSpec?.leaf || leafSpecFns.length);
  const wrapDomStringSpan =
    (hasCustomLeafFn || wrapStringSpan === true) &&
    !!rawText &&
    !hasDecoratedSpans;
  let inner = hasDecoratedSpans
    ? (domSpec?.renderText ?? renderDecoratedRawText)(
        rawText,
        decoratedSpans,
        decoratedCommentIds
      )
    : !rawText
      ? emitEmptyZw
        ? '<span data-editor-zero-width="z" data-editor-length="0">\uFEFF</span>'
        : emitEmptyBlockBr
          ? '<span data-editor-zero-width="n" data-editor-length="0"><br></span>'
          : options.emitEmptyBr
            ? '<br data-editor-br="true">'
            : ''
      : escapeHtmlText(rawText);

  const hasOtherKey = !isPlainTextLeaf(leaf);
  const plain = !hasOtherKey && !hasCustomLeafFn;
  if (plain && !hasInjects) {
    if (
      emitEmptyZw ||
      emitEmptyBlockBr ||
      (includeEditorAttrs && hasDecoratedSpans)
    ) {
      return `<span data-editor-node="text"${nodeKeyAttr}>${inner}</span>`;
    }
    if (wrapStringSpan === true && rawText) {
      return `<span data-editor-node="text"${nodeKeyAttr} data-editor-string="true">${inner}</span>`;
    }
    return options.forceLeafSpan && includeEditorAttrs && rawText
      ? `<span data-editor-leaf="true">${inner}</span>`
      : inner;
  }

  let semanticAttrs: Record<string, string> | undefined;
  if (hasOtherKey) {
    const idGroups: Record<'comment' | 'suggestion', string[]> = {
      comment: [],
      suggestion: [],
    };
    for (const key in leaf) {
      if (key === 'text' || !Object.hasOwn(leaf, key)) continue;
      const val = leaf[key];
      if (!val) continue;
      for (const kind of ['comment', 'suggestion'] as const) {
        if (key === kind && val === true) {
          if (kind !== 'comment' || !decoratedCommentIds.size) {
            (semanticAttrs ??= {})[`data-${kind}`] = 'true';
          }
        } else if (
          key.startsWith(`${kind}_`) &&
          (kind === 'suggestion' || val === true)
        ) {
          const id = key.slice(kind.length + 1).trim();
          if (
            id &&
            !/\s/.test(id) &&
            (kind !== 'comment' || !decoratedCommentIds.has(id))
          ) {
            idGroups[kind].push(id);
          }
        }
      }
      if (key === 'authored' && val) {
        const nextSem = semanticAttrs ?? {};
        if (assignAuthoredAttrs(nextSem, val, true)) semanticAttrs = nextSem;
      }
    }
    for (const kind of ['comment', 'suggestion'] as const) {
      const ids = idGroups[kind];
      if (!ids.length) continue;
      semanticAttrs ??= {};
      semanticAttrs[`data-${kind}`] = 'true';
      semanticAttrs[`data-${kind}-id`] = ids[0];
      if (ids.length > 1) semanticAttrs[`data-${kind}-ids`] = ids.join(' ');
    }
  }

  const attrOpts = options.inertRemoteMedia ? INERT_ATTR_OPTS : undefined;
  let style: Record<string, string | number | undefined> | undefined;
  for (const key of ['color', 'backgroundColor']) {
    if (isString(leaf[key])) (style ??= {})[key] = leaf[key];
  }

  let customAttrs: Record<string, string | undefined> | undefined;
  let customClass = '';
  const emittedCustomTags = new Map<string, number>();
  const customTagSpecs: Array<{ attrs: string; readonly tag: string }> = [];
  let textHost: DOMLeafSpecHint | undefined;
  let customPlacement: 'custom-leaf' | 'custom-text' | undefined;
  const override = domSpec?.leaf;
  const specs = override
    ? [override, ...leafSpecFns.filter((f) => f !== override)]
    : leafSpecFns;

  for (const fn of specs) {
    const spec = fn(leaf, leaf, path, options.readOnly) as DOMLeafSpecHint & {
      placement?: typeof customPlacement;
      textHost?: DOMLeafSpecHint;
      textKey?: string;
    };
    textHost ??= spec.textHost;
    if (spec.placement === 'custom-text' || spec.placement === 'custom-leaf') {
      customPlacement ??= spec.placement;
    }
    if (!nodeKeyAttr && spec.textKey) {
      nodeKeyAttr = nodeKeyAttribute(String(spec.textKey));
    }
    if (spec.tags) {
      const firstIndex = customTagSpecs.length;
      for (const t of spec.tags) {
        const safe = sanitizeTag(isString(t) ? t : t.tag, 'span');
        if (VOID_TAGS.has(safe)) continue;
        const attrs = isString(t)
          ? ''
          : serializeSpecAttrs(t, undefined, attrOpts);
        const prev = emittedCustomTags.get(safe);
        if (prev === undefined) {
          emittedCustomTags.set(safe, customTagSpecs.length);
        } else if (prev < firstIndex) {
          if (attrs && !customTagSpecs[prev].attrs) {
            customTagSpecs[prev] = { attrs, tag: safe };
          }
          continue;
        }
        customTagSpecs.push({ attrs, tag: safe });
      }
    }
    for (const [k, v] of Object.entries(spec.attrs ?? {})) {
      if (v === undefined) continue;
      const lower = k.toLowerCase();
      if (decoratedCommentIds.size && isCommentDecorAttr(lower)) continue;
      if (lower.startsWith('data-editor-authored-')) {
        semanticAttrs ??= {};
        semanticAttrs[k] = v;
        semanticAttrs['data-editor-node'] ||= 'text';
      } else {
        (customAttrs ??= {})[k] = v;
      }
    }
    customClass = joinCls(customClass, spec.className);
    if (spec.style) style = Object.assign(style ?? {}, spec.style);
  }

  if (hasInjects && plugins && schema) {
    let injectedLeafAuthored: Record<string, string> | undefined;
    const injected = injectProps(
      { attrs: customAttrs, className: customClass, style },
      leaf,
      path,
      plugins,
      schema,
      options.editor,
      options.readOnly,
      (k, v) => {
        if (typeof v === 'function') {
          customPlacement ??= 'custom-leaf';
          return true;
        }
        const lower = k.toLowerCase();
        if (lower.startsWith('data-editor-authored-')) {
          (injectedLeafAuthored ??= {})[k] = String(v);
        } else if (/^data-(?:comment|authored|suggestion)(?:-|$)/.test(lower)) {
          let value = String(v);
          if (decoratedCommentIds.size && /^data-comment(?:-|$)/.test(lower)) {
            if (lower !== 'data-comment-id' && lower !== 'data-comment-ids') {
              return true;
            }
            value = value
              .split(/\s+/)
              .filter((id) => id && !decoratedCommentIds.has(id))
              .join(' ');
            if (!value) return true;
          }
          (semanticAttrs ??= {})[k] = value;
        } else {
          return false;
        }
        return true;
      }
    );
    customAttrs = injected.attrs ?? customAttrs;
    customClass = injected.className ?? '';
    style = injected.style ?? style;
    if (injectedLeafAuthored) {
      semanticAttrs ??= {};
      for (const ak of 'change kind groups author color'.split(' ')) {
        delete semanticAttrs[`data-editor-authored-${ak}`];
      }
      Object.assign(semanticAttrs, injectedLeafAuthored);
      semanticAttrs['data-editor-node'] ||= 'text';
    }
  }

  if (hasOtherKey) {
    for (let i = LEAF_MARK_TAGS.length - 1; i >= 0; i -= 1) {
      const [key, tag] = LEAF_MARK_TAGS[i];
      if (
        leaf[key] != null &&
        leaf[key] !== false &&
        !emittedCustomTags.has(tag)
      ) {
        customTagSpecs.unshift({
          attrs:
            tag === 'code' && includeEditorAttrs ? ' class="editor-code"' : '',
          tag,
        });
      }
    }
  }
  const managedHost =
    includeEditorAttrs &&
    (textHost || customPlacement || (hasCustomLeafFn && wrapStringSpan));
  const needsHost =
    emitEmptyZw ||
    emitEmptyBlockBr ||
    (includeEditorAttrs && wrapDomStringSpan);
  let hostAuthored: Record<string, string> | undefined;
  if ((managedHost || needsHost) && semanticAttrs) {
    delete semanticAttrs['data-editor-node'];
    if (!customPlacement && semanticAttrs['data-editor-authored-change']) {
      hostAuthored = {};
      for (const key of Object.keys(semanticAttrs)) {
        if (!key.startsWith('data-editor-authored-')) continue;
        hostAuthored[key] = semanticAttrs[key];
        delete semanticAttrs[key];
      }
    }
  }
  const hasTextHostProps = Boolean(
    textHost &&
    (textHost.className ||
      hasDefinedProp(textHost.attrs) ||
      hasDefinedProp(textHost.style))
  );
  if (
    includeEditorAttrs &&
    (wrapDomStringSpan || (hasDecoratedSpans && managedHost)) &&
    !customPlacement &&
    !hasTextHostProps &&
    !hostAuthored &&
    !semanticAttrs &&
    !hasDefinedProp(style) &&
    !hasDefinedProp(customAttrs) &&
    !customClass &&
    !customTagSpecs.length
  ) {
    return `<span data-editor-node="text"${nodeKeyAttr}${managedHost ? ' data-editor-dom-sync="true"' : ''}${hasCustomLeafFn ? ' data-editor-leaf="true"' : ''}${wrapDomStringSpan ? ' data-editor-string="true"' : ''}>${inner}</span>`;
  }
  if (wrapDomStringSpan) {
    const first = customTagSpecs[0];
    if (first && /^(?:code|sub|sup|mark|kbd)$/.test(first.tag)) {
      if (!first.attrs.includes('data-editor-string=')) {
        first.attrs += ' data-editor-string="true"';
      }
    } else {
      inner = `<span data-editor-string="true">${inner}</span>`;
    }
  }
  const leafSpan =
    semanticAttrs ||
    style !== undefined ||
    customAttrs ||
    customClass ||
    (hasCustomLeafFn && wrapDomStringSpan) ||
    (includeEditorAttrs && hasDecoratedSpans);
  const markHost =
    needsHost && !managedHost && !leafSpan && customTagSpecs.at(-1);
  if (markHost) markHost.attrs += ` data-editor-node="text"${nodeKeyAttr}`;
  for (const { attrs, tag } of customTagSpecs) {
    inner = `<${tag}${attrs}>${inner}</${tag}>`;
  }
  if (leafSpan) {
    inner = `<span${serializeAttrs(
      customAttrs,
      customClass || undefined,
      style,
      {
        ...(includeEditorAttrs ? { 'data-editor-leaf': 'true' } : {}),
        ...(includeEditorAttrs && hasDecoratedSpans && !managedHost
          ? { 'data-editor-node': 'text' }
          : {}),
        ...semanticAttrs,
      },
      attrOpts
    )}>${inner}</span>`;
  } else if (plain && options.forceLeafSpan && includeEditorAttrs && rawText) {
    return `<span data-editor-leaf="true">${inner}</span>`;
  }
  const hostAttrs =
    textHost || hostAuthored
      ? serializeSpecAttrs(textHost ?? {}, hostAuthored, attrOpts)
      : '';
  if (managedHost) {
    const sync = customPlacement
      ? `data-editor-dom-sync-reason="${customPlacement}"`
      : 'data-editor-dom-sync="true"';
    return `<span data-editor-node="text"${nodeKeyAttr} ${sync}${hostAttrs}>${inner}</span>`;
  }
  return needsHost && !markHost
    ? `<span data-editor-node="text"${nodeKeyAttr}${hostAttrs}>${inner}</span>`
    : inner;
}

const sanitizeCustom = (html: string, opts: UnifiedRenderOptions): string =>
  opts.sanitizeCustomHtml
    ? opts.sanitizeCustomHtml(html)
    : escapeHtmlText(html);

const resolveRenderNodeKey = (
  node: Descendant,
  options: UnifiedRenderOptions
): string | undefined => {
  const k =
    options.resolveKey?.(node) ??
    (options.editor &&
    typeof options.editor === 'object' &&
    '~state' in options.editor
      ? nodeKey(options.editor as Reader, node)
      : undefined);
  return k != null ? String(k) : undefined;
};

const paragraphClass = (name?: string) =>
  name?.split(/\s+/).includes('editor-paragraph')
    ? name
    : joinCls('editor-paragraph', name);

/** Renders an editor element or text descendant to an HTML string. */
export function renderNodeToHtml(
  node: Descendant,
  path: Path,
  options: UnifiedRenderOptions = {},
  insideInline = false,
  isSoleChild = false,
  forceLeafSpan = false,
  hasInlineSiblings = false,
  insideInlineElement = insideInline
): string {
  const includeEditorAttrs = options.includeEditorAttrs === true;
  if (isTextNode(node)) {
    const emitEmptyZeroWidth =
      includeEditorAttrs &&
      (hasInlineSiblings || insideInlineElement) &&
      !node.text;
    const emitEmptyBr =
      includeEditorAttrs && isSoleChild && !insideInlineElement;
    return renderLeafToHtml(node, path, {
      domSpec: options.domSpec,
      editor: options.editor,
      emitEmptyBr,
      emitEmptyZeroWidth,
      forceLeafSpan,
      includeEditorAttrs,
      inertRemoteMedia: options.inertRemoteMedia,
      nodeKey:
        emitEmptyZeroWidth ||
        (emitEmptyBr && !node.text) ||
        (options.wrapStringSpan === true && !!node.text)
          ? resolveRenderNodeKey(node, options)
          : undefined,
      plugins: options.plugins,
      readOnly: options.readOnly,
      schema: options.schema,
      wrapStringSpan: !!options.wrapStringSpan,
    });
  }

  const el = node;
  if (!includeEditorAttrs) {
    const ext = options.externalTextFallback?.(el);
    if (ext !== undefined) {
      return `<pre data-external-text="true">${escapeHtmlText(ext)}</pre>`;
    }
  }

  const { domSpec, plugins } = options;
  const schema =
    options.schema ??
    (options.editor &&
    typeof options.editor === 'object' &&
    'state' in options.editor
      ? (options.editor as Editor).state.schema
      : undefined);
  const domElementSpecs = plugins?.getFacet(domElementSpecFacet);
  const domLeafSpecs = plugins?.getFacet(domLeafSpecFacet);
  const overrideElementFn = domSpec?.element;
  const kitElementFn =
    options.readOnly &&
    editOnly(plugins?.getFacet(editOnlyFacet), el.type, 'render')
      ? undefined
      : domElementSpecs?.get(el.type);
  const customElementFn = overrideElementFn ?? kitElementFn;
  const isWidgetByType = options.widgetTypes?.has(el.type);
  const hasKitInjects = Boolean(plugins?.getFacet(injectFacet).length);
  const hasLeafHooks =
    hasKitInjects ||
    domSpec?.leaf ||
    domSpec?.decorateTextLeaf ||
    domLeafSpecs?.length;
  const needsChildPaths = Boolean(
    overrideElementFn ||
    hasLeafHooks ||
    (isWidgetByType === undefined && options.isWidgetElement) ||
    domElementSpecs?.size
  );

  const evaluatedKitSpec =
    !overrideElementFn && kitElementFn ? kitElementFn(el, path) : undefined;
  const fastTag =
    SIMPLE_BLOCK_TAGS[el.type] ??
    (evaluatedKitSpec && SIMPLE_FAST_SPEC_TAGS.has(evaluatedKitSpec.tag)
      ? evaluatedKitSpec.tag
      : undefined);
  const paragraph = el.type === 'paragraph' || el.type === 'p';
  let isTrivialKitSpec = !overrideElementFn;
  let kitClass = '';
  if (evaluatedKitSpec) {
    isTrivialKitSpec = evaluatedKitSpec.tag === fastTag;
    if (isTrivialKitSpec) {
      for (const [k, v] of Object.entries(evaluatedKitSpec)) {
        if (!v || k === 'tag') continue;
        if (k === 'className' && isString(v)) kitClass = v;
        else {
          isTrivialKitSpec = false;
          break;
        }
      }
    }
  }

  const nodeKeyStr = includeEditorAttrs
    ? resolveRenderNodeKey(el, options)
    : undefined;

  if (
    includeEditorAttrs &&
    !insideInline &&
    !schema?.isInline(el.type) &&
    fastTag &&
    isTrivialKitSpec &&
    !hasLeafHooks &&
    !plugins?.getFacet(slotFacet).get('wrapNodeChildren')?.length &&
    el.align === undefined &&
    el.indent === undefined &&
    !el.authored &&
    (isWidgetByType === undefined
      ? !options.isWidgetElement
      : !isWidgetByType) &&
    !schema?.isVoid(el.type) &&
    el.children.length > 0
  ) {
    const kids = el.children;
    const first = kids[0];
    const empty =
      kids.length === 1 &&
      isTextNode(first) &&
      !first.text &&
      isPlainTextLeaf(first);
    if (
      empty ||
      kids.every(
        (kid) => isTextNode(kid) && kid.text && isPlainTextLeaf(kid, true)
      )
    ) {
      let inner = '';
      if (empty) {
        inner = renderLeafToHtml(first, path, {
          emitEmptyBr: true,
          includeEditorAttrs,
          nodeKey: resolveRenderNodeKey(first, options),
        });
      } else {
        let prevWasPlain = false;
        for (const leaf of kids as readonly TextNode[]) {
          const rawSeg = escapeHtmlText(leaf.text);
          let seg = rawSeg;
          for (const [key, tag] of LEAF_MARK_TAGS) {
            if (leaf[key] != null && leaf[key] !== false) {
              seg = `<${tag}>${seg}</${tag}>`;
            }
          }
          if (seg === rawSeg && prevWasPlain) {
            seg = `<span data-editor-leaf="true">${seg}</span>`;
          }
          prevWasPlain = seg === rawSeg;
          inner += seg;
        }
      }
      const fastClass = paragraph
        ? paragraphClass(kitClass)
        : evaluatedKitSpec
          ? kitClass
          : /^(?:heading|h[1-6])$/.test(el.type)
            ? 'editor-heading'
            : '';
      const fastDir = getTextBlockDirection(el, schema);
      return `<${fastTag}${fastClass ? ` class="${escapeHtmlAttr(fastClass)}"` : ''}${fastDir ? ` dir="${fastDir}"` : ''} data-editor-node="element"${nodeKeyAttribute(nodeKeyStr)} data-node-type="${el.type}">${inner}</${fastTag}>`;
    }
  }

  const baseSpec =
    evaluatedKitSpec ??
    customElementFn?.(el, path) ??
    defaultElementSpec(el, { includeEditorAttrs, insideInline, schema });
  const injectedSpec =
    hasKitInjects && plugins && schema
      ? applyInjectsToSpec(
          baseSpec,
          el,
          path,
          plugins,
          schema,
          options.editor,
          options.readOnly
        )
      : baseSpec;
  const spec =
    includeEditorAttrs && paragraph
      ? { ...injectedSpec, className: paragraphClass(injectedSpec.className) }
      : injectedSpec;

  const fallbackTag =
    insideInline || schema?.isInline(el.type) ? 'span' : 'div';
  const tag = sanitizeTag(spec.tag, fallbackTag);
  const inline =
    INLINE_CONTENT_TAGS.has(tag) || schema?.isInline(el.type) === true;
  const childInsideInline =
    insideInline || BLOCK_PHRASING_TAGS.has(tag) || inline;
  const childInsideInlineElement = insideInlineElement || inline;
  const isWidget =
    includeEditorAttrs &&
    (spec.widget === true ||
      (isWidgetByType ?? options.isWidgetElement?.(el, path) === true));
  const isVoid = spec.void === true || schema?.isVoid(el.type) === true;

  let childrenHtml = '';
  if (
    isWidget &&
    !isVoid &&
    !hasLeafHooks &&
    el.children.length === 1 &&
    isTextNode(el.children[0]) &&
    el.children[0].text &&
    isPlainTextLeaf(el.children[0])
  ) {
    childrenHtml = escapeHtmlText(el.children[0].text);
  } else {
    const kids = el.children;
    for (let i = 0; i < kids.length; i += 1) {
      childrenHtml += renderNodeToHtml(
        kids[i],
        needsChildPaths ? [...path, i] : path,
        options,
        childInsideInline,
        kids.length === 1,
        i > 0 && isTextNode(kids[i - 1]),
        kids.length > 1,
        childInsideInlineElement
      );
    }
  }

  if (!includeEditorAttrs) {
    const customStatic = plugins?.getFacet(renderStaticFacet).get(el.type);
    if (customStatic) {
      const rendered = customStatic.render(
        el,
        childrenHtml,
        customStatic.options
      );
      if (isString(rendered)) return sanitizeCustom(rendered, options);
    }
  }

  const attrOpts = options.inertRemoteMedia ? INERT_ATTR_OPTS : undefined;
  const injectedAuthored: Record<string, string> = {};
  const injectedExtra: Record<string, string> = {};
  for (const [k, v] of Object.entries(spec.attrs ?? {})) {
    if (v === undefined) continue;
    const lower = k.toLowerCase();
    if (lower.startsWith('data-editor-authored-')) {
      injectedAuthored[k] = v;
    } else if (includeEditorAttrs && isExtraEditorAttr(lower)) {
      injectedExtra[k] = v;
    }
  }
  if (
    includeEditorAttrs &&
    el.authored &&
    !Object.keys(injectedAuthored).length
  ) {
    assignAuthoredAttrs(injectedAuthored, el.authored);
  }
  const hasOwnWidgetComp =
    isWidget && (!options.hasWidgetComponent || options.hasWidgetComponent(el));
  const protectedAttrs: Record<string, string | undefined> = includeEditorAttrs
    ? {
        [hasOwnWidgetComp ? 'data-editor-widget' : 'data-editor-node']:
          'element',
        'data-align':
          isString(el.align) && VALID_ALIGNS.has(el.align)
            ? el.align
            : undefined,
        'data-editor-node-key': nodeKeyStr,
        'data-foreign-surface': spec.foreignSurface || undefined,
        'data-node-type': el.type,
        'data-widget-key': isWidget ? nodeKeyStr : undefined,
        dir:
          !inline && !isVoid && !hasOwnWidgetComp && !spec.attrs?.dir
            ? getTextBlockDirection(el, schema)
            : undefined,
        id: spec.attrs && injectedAnchors.get(spec.attrs),
        ...injectedAuthored,
        ...injectedExtra,
        ...(isVoid
          ? {
              ...(!isWidget &&
              !inline &&
              !VOID_TAGS.has(tag) &&
              spec.wrappers?.some(
                (w) => w.attrs?.['data-editor-spacer'] === 'true'
              )
                ? {}
                : { contenteditable: 'false' }),
              'data-editor-void': 'true',
            }
          : {}),
      }
    : injectedAuthored;

  if (spec.attrs?.contentEditable === 'false') {
    protectedAttrs.contenteditable = 'false';
  }

  if (isWidget) {
    const isTablePart = /^(?:tr|td|th|tbody|thead|tfoot)$/.test(tag);
    const hostTag =
      !isTablePart && (hasOwnWidgetComp || VOID_TAGS.has(tag))
        ? fallbackTag
        : tag;
    const attrs = hasOwnWidgetComp
      ? serializeAttrs(
          undefined,
          undefined,
          isTablePart ? { display: 'contents' } : undefined,
          protectedAttrs,
          attrOpts
        )
      : serializeSpecAttrs(spec, protectedAttrs, attrOpts);
    if (/^(?:tr|tbody|thead|tfoot)$/.test(hostTag)) {
      return `<${hostTag}${attrs}>${childrenHtml}</${hostTag}>`;
    }
    const useSpanSlot =
      childInsideInline || /^(?:p|a|span|code|pre|h[1-6])$/.test(hostTag);
    const slotTag = useSpanSlot ? 'span' : 'div';
    const slotStyle = useSpanSlot ? '' : ' style="display:contents"';
    const ceAttr = options.readOnly ? ' contenteditable="false"' : '';
    const useTableBodySlot =
      (tag === 'table' || el.type === 'table') &&
      /^\s*<(?:tr|tbody|thead|tfoot|colgroup|caption)(?:[\s>/]|$)/i.test(
        childrenHtml
      );
    const label = options.externalTextLabels?.[el.type];
    const hasEditableContent = !isVoid && el.children.length > 0;
    const wrapContent = (extra: string) =>
      useTableBodySlot
        ? `<table style="display:contents"><tbody data-widget-content="true"${ceAttr}${extra}>${childrenHtml}</tbody></table>`
        : `<${slotTag} data-widget-content="true"${ceAttr}${extra}>${childrenHtml}</${slotTag}>`;
    let widgetStaticHtml = '';
    let contentEmbedded = false;
    if (typeof label === 'string') {
      widgetStaticHtml = `<span aria-label="${escapeHtmlAttr(label)}" contenteditable="false" data-editor-external-text="" data-editor-external-text-path="${path.join(',')}" data-foreign-surface="external-text" role="group" style="display:block"></span>`;
    } else if (options.renderWidgetStatic) {
      const raw = options.renderWidgetStatic(
        el,
        hasEditableContent ? childrenHtml : ''
      );
      if (raw !== undefined) {
        const sanitized = sanitizeCustom(raw, options);
        widgetStaticHtml = sanitized;
        const sanitizedChildren =
          hasEditableContent && childrenHtml
            ? sanitizeCustom(childrenHtml, options)
            : '';
        const firstIdx = sanitizedChildren
          ? sanitized.indexOf(sanitizedChildren)
          : -1;
        if (firstIdx !== -1) {
          const outTag = (h: string, i: number) =>
            i === 0 || h.lastIndexOf('<', i - 1) <= h.lastIndexOf('>', i - 1);
          let slotIdx =
            firstIdx === sanitized.lastIndexOf(sanitizedChildren) &&
            outTag(sanitized, firstIdx)
              ? firstIdx
              : -1;
          if (slotIdx === -1) {
            const probe = `${childrenHtml}<span data-static-content-slot="true"></span>`;
            const sanitizedProbe = sanitizeCustom(probe, options);
            const rp = options.renderWidgetStatic(el, probe);
            const sp = rp !== undefined ? sanitizeCustom(rp, options) : '';
            const hit = sanitizedProbe ? sp.indexOf(sanitizedProbe) : -1;
            if (hit !== -1 && outTag(sp, hit)) slotIdx = hit;
          }
          if (
            slotIdx !== -1 &&
            sanitized.slice(slotIdx, slotIdx + sanitizedChildren.length) ===
              sanitizedChildren
          ) {
            widgetStaticHtml = `${sanitized.slice(0, slotIdx)}${wrapContent(useTableBodySlot ? ' style="display:contents"' : slotStyle)}${sanitized.slice(slotIdx + sanitizedChildren.length)}`;
            contentEmbedded = true;
          }
        }
      }
    }
    const hideStaticContent =
      typeof label !== 'string' &&
      Boolean(widgetStaticHtml) &&
      !contentEmbedded;
    const hiddenAttrs = ` data-widget-static-hidden="true"${useSpanSlot ? '' : ' data-widget-static-prev-display="contents"'} hidden="" style="display:none"`;
    const contentHtml =
      hasEditableContent && !contentEmbedded
        ? wrapContent(
            hideStaticContent
              ? hiddenAttrs
              : useTableBodySlot
                ? ' style="display:contents"'
                : slotStyle
          )
        : '';
    return `<${hostTag}${attrs}><${slotTag} data-widget-portal="true"${widgetStaticHtml ? ' data-widget-static="true"' : ''}${isVoid ? ' contenteditable="false"' : ''}${slotStyle}>${widgetStaticHtml}</${slotTag}>${contentHtml}</${hostTag}>`;
  }

  const isVoidTag = VOID_TAGS.has(tag);
  if (
    tag === 'img' &&
    !isVoid &&
    el.children.some((c) => !isTextNode(c) || c.text !== '')
  ) {
    return `<figure${serializeAttrs(undefined, undefined, undefined, protectedAttrs, attrOpts)}><img${serializeSpecAttrs(spec, {}, attrOpts)}><figcaption>${childrenHtml}</figcaption></figure>`;
  }
  const validWrappers =
    !isVoidTag && Array.isArray(spec.wrappers)
      ? spec.wrappers.filter((w) => !VOID_TAGS.has(sanitizeTag(w.tag, 'div')))
      : [];
  const attrs = serializeSpecAttrs(
    spec,
    validWrappers.length && includeEditorAttrs
      ? { ...protectedAttrs, 'data-dom-wrappers': 'true' }
      : protectedAttrs,
    attrOpts
  );
  if (isVoidTag) return `<${tag}${attrs}>`;

  let inner = childrenHtml;
  for (let i = validWrappers.length - 1; i >= 0; i -= 1) {
    const w = validWrappers[i];
    const wTag = sanitizeTag(w.tag, 'div');
    const wAttrs = serializeSpecAttrs(
      w,
      i === validWrappers.length - 1 && includeEditorAttrs
        ? { 'data-dom-content': 'true' }
        : undefined,
      attrOpts
    );
    inner = `<${wTag}${wAttrs}>${inner}</${wTag}>`;
  }
  return `<${tag}${attrs}>${inner}</${tag}>`;
}

/** Lean fallback HTML serializer for `HtmlPlugin` & clipboard codecs (no static SSR/widget/decoration machinery). */
export function renderBasicNodeToHtml(
  node: Descendant,
  path: Path,
  includeEditorAttrs = false,
  plugins?: CompiledPlugins,
  sanitizeCustomHtml?: (html: string) => string,
  insideInline = false,
  schema?: CompiledSchema
): string {
  if (isTextNode(node)) {
    let out = escapeHtmlText(node.text);
    const style: Record<string, string | number | undefined> = {};
    for (const k of ['color', 'backgroundColor']) {
      if (isString(node[k])) style[k] = node[k];
    }
    let cls = '';
    const customAttrs: Record<string, string | undefined> = {};
    const leafSpecs = plugins?.getFacet(domLeafSpecFacet);
    if (leafSpecs?.length) {
      for (const fn of leafSpecs) {
        const s = fn(node, node, path);
        if (s.tags) {
          for (const t of s.tags) {
            const safe = sanitizeTag(isString(t) ? t : t.tag, 'span');
            if (!VOID_TAGS.has(safe)) {
              const a = isString(t) ? '' : serializeSpecAttrs(t);
              out = `<${safe}${a}>${out}</${safe}>`;
            }
          }
        }
        if (s.className) cls = joinCls(cls, s.className);
        if (s.style) Object.assign(style, s.style);
        if (s.attrs) Object.assign(customAttrs, s.attrs);
      }
    }
    for (const [key, tag] of LEAF_MARK_TAGS) {
      if (node[key] != null && node[key] !== false) {
        out = `<${tag}>${out}</${tag}>`;
      }
    }
    const sem: Record<string, string> = {};
    if (includeEditorAttrs && node.authored) {
      assignAuthoredAttrs(sem, node.authored, true);
    }
    const spanAttrs = serializeAttrs(
      Object.keys(customAttrs).length ? customAttrs : undefined,
      cls || undefined,
      Object.keys(style).length ? style : undefined,
      Object.keys(sem).length ? sem : undefined
    );
    return spanAttrs ? `<span${spanAttrs}>${out}</span>` : out;
  }

  const kitElFn = plugins?.getFacet(domElementSpecFacet).get(node.type);
  const baseSpec =
    kitElFn?.(node, path) ??
    defaultElementSpec(node, { includeEditorAttrs, insideInline, schema });
  const spec =
    plugins?.getFacet(injectFacet).length && schema
      ? applyInjectsToSpec(baseSpec, node, path, plugins, schema)
      : baseSpec;
  const fallbackTag =
    insideInline || schema?.isInline(node.type) ? 'span' : 'div';
  const tag = sanitizeTag(spec.tag, fallbackTag);
  const inline =
    INLINE_CONTENT_TAGS.has(tag) || schema?.isInline(node.type) === true;
  const childInline = insideInline || BLOCK_PHRASING_TAGS.has(tag) || inline;
  let childrenHtml = '';
  for (let i = 0; i < node.children.length; i += 1) {
    childrenHtml += renderBasicNodeToHtml(
      node.children[i],
      [...path, i],
      includeEditorAttrs,
      plugins,
      sanitizeCustomHtml,
      childInline,
      schema
    );
  }
  if (!includeEditorAttrs) {
    const customStatic = plugins?.getFacet(renderStaticFacet).get(node.type);
    if (customStatic) {
      const rendered = customStatic.render(
        node,
        childrenHtml,
        customStatic.options
      );
      if (isString(rendered)) {
        return sanitizeCustom(rendered, { sanitizeCustomHtml });
      }
    }
  }
  const prot: Record<string, string | undefined> = includeEditorAttrs
    ? {
        'data-align':
          isString(node.align) && VALID_ALIGNS.has(node.align)
            ? node.align
            : undefined,
        'data-editor-node': 'element',
        'data-node-type': node.type,
        ...(spec.void === true || schema?.isVoid(node.type) === true
          ? { contenteditable: 'false', 'data-editor-void': 'true' }
          : {}),
      }
    : {};
  if (includeEditorAttrs && node.authored) {
    assignAuthoredAttrs(prot as Record<string, string>, node.authored);
  }
  const attrs = serializeSpecAttrs(spec, prot);
  return VOID_TAGS.has(tag)
    ? `<${tag}${attrs}>`
    : `<${tag}${attrs}>${childrenHtml}</${tag}>`;
}
