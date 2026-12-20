import {
  type CompiledKit,
  type Descendant,
  type DOMLeafSpecHint,
  forEachInjectProp,
  type LeafDecorationSpan,
  type NodeKey,
  type Path,
  resolveSanitizedAttrs,
  sanitizeTag,
  type TextNode,
  VOID_TAGS,
} from '../core';
import { ATTR_NODE, ATTR_NODE_KEY } from './dom-tree';
import type { DOMSpec } from './types';

export const nativeMarks = [
  ['code', 'code'],
  ['bold', 'strong'],
  ['italic', 'em'],
  ['underline', 'u'],
  ['strikethrough', 's'],
  ['superscript', 'sup'],
  ['subscript', 'sub'],
  ['highlight', 'mark'],
] as const;

export function isPlainTextLeaf(leaf: TextNode, allowMarks = false) {
  for (const key in leaf) {
    if (key === 'text' || !Object.hasOwn(leaf, key)) continue;
    const v = leaf[key];
    if (
      v !== undefined &&
      v !== false &&
      !(allowMarks && v === true && nativeMarks.some(([mark]) => mark === key))
    ) {
      return false;
    }
  }
  return true;
}

type Attrs = Record<string, string | undefined>;
export function applyAttrs(
  el: HTMLElement,
  spec: DOMLeafSpecHint,
  protectedAttrs?: Attrs
) {
  if (!spec.attrs && !spec.style && !spec.className && !protectedAttrs) return;
  const resolved = resolveSanitizedAttrs(
    spec.attrs,
    spec.className,
    spec.style,
    protectedAttrs
  );
  if (resolved.className) el.className = resolved.className;
  if (resolved.style) el.setAttribute('style', resolved.style);
  for (const { name, value } of resolved.attrs.values()) {
    el.setAttribute(name, value);
  }
}

export function authoredAttrs(raw: unknown) {
  const result: Record<string, string> = {};
  const sets = {
    change: new Set<string>(),
    kind: new Set<string>(),
    groups: new Set<string>(),
    author: new Set<string>(),
  };
  let latest: { time: number; id: string; group: string } | undefined;
  const first = (...values: unknown[]) =>
    values.find((v) => typeof v === 'string') ?? '';
  for (const item of Array.isArray(raw) ? raw : [raw]) {
    if (!item || typeof item !== 'object' || item.kind === 'held') continue;
    const id = first(item.change, item.id);
    const group = first(item.groupId, item.id, item.change);
    const time =
      typeof item.at === 'number'
        ? item.at
        : typeof item.createdAt === 'number'
          ? item.createdAt
          : 0;
    if (
      !latest ||
      time > latest.time ||
      (time === latest.time && id > latest.id)
    ) {
      latest = { time, id, group };
    }
    sets.change.add(first(item.id, item.change));
    sets.kind.add(first(item.kind, item.type));
    sets.groups.add(group);
    sets.author.add(first(item.authorId, item.author));
  }
  sets.change.delete('');
  sets.kind.delete('');
  if (!sets.change.size && !sets.kind.size) return result;
  if (latest?.group) sets.groups.delete(latest.group);
  for (const [key, set] of Object.entries(sets)) {
    const values = [...set].filter(Boolean);
    if (key === 'groups' && latest?.group) values.unshift(latest.group);
    if (values.length) result[`data-editor-authored-${key}`] = values.join(' ');
  }
  return result;
}

const commentAttr = /^data-comment(?:-ids?|-active)?$/;
function decorate(
  doc: Document,
  text: string,
  spans: readonly LeafDecorationSpan[],
  ids: Set<string>
) {
  const frag = doc.createDocumentFragment();
  const cuts = new Set([0, text.length]);
  const ranges = spans
    .flatMap((span, order) => {
      const start = Math.max(0, Math.min(span.anchorOffset, span.focusOffset));
      const end = Math.min(
        text.length,
        Math.max(span.anchorOffset, span.focusOffset)
      );
      if (end <= start) return [];
      cuts.add(start);
      cuts.add(end);
      const comments =
        span.attrs?.['data-comment-id']?.split(/\s+/).filter(Boolean) ?? [];
      for (const id of comments) ids.add(id);
      return [{ start, end, span, comments, order }];
    })
    .sort((a, b) => a.start - b.start);
  let active: typeof ranges = [];
  let cursor = 0;
  let start = 0;
  for (const end of [...cuts].sort((a, b) => a - b)) {
    if (end <= start) continue;
    active = active.filter((r) => r.end > start);
    while (cursor < ranges.length && ranges[cursor].start <= start) {
      active.push(ranges[cursor]);
      cursor += 1;
    }
    active.sort((a, b) => a.order - b.order);
    const layers = new Map<
      string,
      { attrs: Attrs; semantic: Attrs; classes: string[] }
    >();
    for (const { span, comments } of active) {
      for (const id of comments.length ? comments : ['']) {
        let layer = layers.get(id);
        if (!layer) {
          layer = {
            attrs: {},
            semantic: { 'data-editor-decoration': 'true' },
            classes: [],
          };
          layers.set(id, layer);
          if (id) {
            Object.assign(layer.semantic, {
              'data-comment': 'true',
              'data-comment-id': id,
            });
          }
        }
        if (span.className) layer.classes.push(span.className);
        for (const [key, value] of Object.entries(span.attrs ?? {})) {
          if (value === undefined) continue;
          if (id && commentAttr.test(key)) {
            if (
              key === 'data-comment-active' &&
              (value === 'true' || value === '')
            ) {
              layer.semantic[key] = 'true';
            }
          } else if (
            commentAttr.test(key) ||
            /^data-(editor-(node$|inactive-selection$|authored-)|authored(-|$))/.test(
              key
            )
          ) {
            const prev = layer.semantic[key];
            layer.semantic[key] =
              !id &&
              prev &&
              /^data-(editor-authored-(kind|groups|author|change)|authored-changes)$/.test(
                key
              )
                ? [
                    ...new Set(`${prev} ${value}`.split(' ').filter(Boolean)),
                  ].join(' ')
                : value;
          } else layer.attrs[key] = value;
        }
      }
    }
    let chunk: Node = doc.createTextNode(text.slice(start, end));
    const wrap = (id: string) => {
      const layer = layers.get(id);
      if (!layer) return;
      const span = doc.createElement('span');
      applyAttrs(
        span,
        { attrs: layer.attrs, className: layer.classes.join(' ') },
        layer.semantic
      );
      span.append(chunk);
      chunk = span;
    };
    wrap('');
    for (const id of [...layers.keys()].reverse()) if (id) wrap(id);
    frag.append(chunk);
    start = end;
  }
  return frag;
}

export function createLeafDomNode(
  doc: Document,
  leaf: TextNode,
  path: Path,
  domSpec: DOMSpec | undefined,
  soleChild: boolean,
  kit?: CompiledKit,
  trailing = false,
  inline = false,
  resolveKey?: (node: Descendant) => NodeKey,
  editor?: unknown,
  readOnly = false
): HTMLElement {
  const nodeKey = resolveKey?.(leaf);
  const host = doc.createElement('span');
  host.setAttribute(ATTR_NODE, 'text');
  if (nodeKey != null) host.setAttribute(ATTR_NODE_KEY, String(nodeKey));
  const { text } = leaf;
  const extra = trailing && text.endsWith('\n');
  const spans = text && domSpec?.decorateTextLeaf?.(leaf, path);
  const decorated = Boolean(spans && spans.length);
  const ids = new Set<string>();
  const isString = text.length > 0 && !decorated;
  const setString = (el: HTMLElement) => {
    el.setAttribute('data-editor-string', 'true');
    if (extra) el.setAttribute('data-editor-length', String(text.length));
  };
  let inner: Node;
  if (!text) {
    const zw = doc.createElement('span');
    const block = soleChild && !inline;
    zw.setAttribute('data-editor-zero-width', block ? 'n' : 'z');
    zw.setAttribute('data-editor-length', '0');
    zw.append(block ? doc.createElement('br') : '\uFEFF');
    inner = zw;
  } else if (spans && spans.length) {
    inner = decorate(doc, text, spans, ids);
    if (extra) inner.appendChild(doc.createTextNode('\n'));
  } else inner = doc.createTextNode(extra ? `${text}\n` : text);
  const custom = domSpec?.leaf || kit?.domLeafSpecs.length;
  if (!custom && !kit?.injects.length && isPlainTextLeaf(leaf)) {
    if (isString) setString(host);
    host.append(inner);
    return host;
  }
  const semantic: Attrs = {};
  let authored = authoredAttrs(leaf.authored);
  const attrs: Attrs = {};
  const style: Record<string, string | number | undefined> = {};
  const classes: string[] = [];
  for (const kind of ['comment', 'suggestion']) {
    const names: string[] = [];
    for (const k of Object.keys(leaf)) {
      if (
        !leaf[k] ||
        !k.startsWith(`${kind}_`) ||
        (kind === 'comment' && leaf[k] !== true)
      ) {
        continue;
      }
      const id = k.slice(kind.length + 1).trim();
      if (id && !/\s/.test(id) && !(kind === 'comment' && ids.has(id))) {
        names.push(id);
      }
    }
    const attr = `data-${kind}`;
    if (
      names.length ||
      (leaf[kind] === true && !(kind === 'comment' && ids.size))
    ) {
      semantic[attr] = 'true';
    }
    if (names.length) semantic[`${attr}-id`] = names[0];
    if (names.length > 1) semantic[`${attr}-ids`] = names.join(' ');
  }
  for (const k of ['color', 'backgroundColor']) {
    if (typeof leaf[k] === 'string') style[k] = leaf[k];
  }
  const tags: HTMLElement[] = [];
  let textHost: DOMLeafSpecHint | undefined;
  let placement: string | undefined;
  const specs = kit?.domLeafSpecs ?? [];
  const override = domSpec?.leaf;
  for (const fn of override
    ? [override, ...specs.filter((f) => f !== override)]
    : specs) {
    const spec = (
      fn as (
        leaf: TextNode,
        text: TextNode,
        path: Path,
        readOnly: boolean
      ) => DOMLeafSpecHint
    )(leaf, leaf, path, readOnly) as DOMLeafSpecHint & {
      textKey?: string;
      textHost?: DOMLeafSpecHint;
      placement?: string;
    };
    textHost ??= spec.textHost;
    if (spec.placement === 'custom-leaf' || spec.placement === 'custom-text') {
      placement ??= spec.placement;
    }
    if (spec.textKey && !host.hasAttribute(ATTR_NODE_KEY)) {
      host.setAttribute(ATTR_NODE_KEY, String(spec.textKey));
    }
    const previous = tags.length;
    for (const t of spec.tags ?? []) {
      const tag = sanitizeTag(typeof t === 'string' ? t : t.tag, 'span');
      if (VOID_TAGS.has(tag)) continue;
      const existing = tags.find((v, i) => i < previous && v.localName === tag);
      const element = existing ?? doc.createElement(tag);
      if (typeof t !== 'string' && !element.attributes.length) {
        applyAttrs(element, t);
      }
      if (!existing) tags.push(element);
    }
    for (const [k, v] of Object.entries(spec.attrs ?? {})) {
      if (v === undefined || (ids.size && commentAttr.test(k.toLowerCase()))) {
        continue;
      }
      if (k.toLowerCase().startsWith('data-editor-authored-')) authored[k] = v;
      else attrs[k] = v;
    }
    if (spec.className) classes.push(spec.className);
    Object.assign(style, spec.style);
  }
  if (kit?.injects.length) {
    let replaced = false;
    forEachInjectProp(
      kit,
      leaf,
      path,
      false,
      readOnly,
      editor,
      () => ({
        ...attrs,
        ...(classes.length ? { className: classes.join(' ') } : {}),
        ...(Object.keys(style).length ? { style: { ...style } } : {}),
      }),
      (key, value) => {
        if (typeof value === 'function') placement ??= 'custom-leaf';
        else if (key === 'class' || key === 'className') {
          if (typeof value === 'string' && value) classes.push(value);
        } else if (key === 'style') {
          if (typeof value === 'string') {
            attrs.style = attrs.style ? `${attrs.style};${value}` : value;
          } else if (
            value &&
            typeof value === 'object' &&
            !Array.isArray(value)
          ) {
            for (const [k, v] of Object.entries(value)) {
              if (
                (typeof v === 'number' || typeof v === 'string') &&
                k !== '__proto__'
              ) {
                style[k] = v;
              }
            }
          }
        } else if (
          typeof value === 'string' ||
          typeof value === 'number' ||
          value === true
        ) {
          let v = String(value);
          if (/^data-editor-authored-/i.test(key)) {
            if (!replaced) authored = {};
            replaced = true;
            authored[key] = v;
          } else if (/^data-(comment|authored|suggestion)(-|$)/i.test(key)) {
            if (ids.size && /^data-comment(-|$)/i.test(key)) {
              if (!/^data-comment-ids?$/i.test(key)) return;
              v = v
                .split(/\s+/)
                .filter((id) => id && !ids.has(id))
                .join(' ');
              if (!v) return;
            }
            semantic[key] = v;
          } else attrs[key] = v;
        }
      }
    );
  }
  for (let i = nativeMarks.length - 1; i >= 0; i--) {
    const [mark, tag] = nativeMarks[i];
    if (leaf[mark] && !tags.some((el) => el.localName === tag)) {
      const el = doc.createElement(tag);
      if (tag === 'code') el.className = 'editor-code';
      tags.unshift(el);
    }
  }
  const managed = Boolean(custom || textHost || placement);
  if (placement) host.setAttribute('data-editor-dom-sync-reason', placement);
  else if (managed) host.setAttribute('data-editor-dom-sync', 'true');
  const hostAuthored =
    !placement &&
    authored['data-editor-authored-change'] &&
    (managed || !decorated);
  if (!hostAuthored) Object.assign(semantic, authored);
  applyAttrs(host, textHost ?? {}, hostAuthored ? authored : undefined);
  const hasProps =
    classes.length ||
    [attrs, style, semantic, authored].some((o) =>
      Object.values(o).some((v) => v !== undefined)
    );
  if (
    isString &&
    !placement &&
    !hasProps &&
    !tags.length &&
    !textHost?.attrs &&
    !textHost?.className &&
    !textHost?.style
  ) {
    setString(host);
    if (custom) host.setAttribute('data-editor-leaf', 'true');
    host.append(inner);
    return host;
  }
  if (isString) {
    const first = tags[0];
    if (first && /^(code|sub|sup|mark|kbd)$/.test(first.localName)) {
      setString(first);
    } else {
      const string = doc.createElement('span');
      setString(string);
      string.append(inner);
      inner = string;
    }
  }
  for (const tag of tags) {
    tag.append(inner);
    inner = tag;
  }
  if (hasProps || (custom && isString) || decorated) {
    const leafSpan = doc.createElement('span');
    applyAttrs(
      leafSpan,
      { attrs, className: classes.join(' '), style },
      { ...semantic, 'data-editor-leaf': 'true' }
    );
    if (decorated && !managed) {
      leafSpan.setAttribute(ATTR_NODE, 'text');
      if (nodeKey != null) {
        leafSpan.setAttribute(ATTR_NODE_KEY, String(nodeKey));
      }
      leafSpan.append(inner);
      return leafSpan;
    }
    leafSpan.append(inner);
    inner = leafSpan;
  } else if (!managed && inner.nodeType === 1 && tags.length) {
    const mark = inner as HTMLElement;
    mark.setAttribute(ATTR_NODE, 'text');
    if (nodeKey != null) mark.setAttribute(ATTR_NODE_KEY, String(nodeKey));
    return mark;
  }
  host.append(inner);
  return host;
}
