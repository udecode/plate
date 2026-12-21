import type {
  CompiledKit,
  Descendant,
  DOMLeafSpecHint,
  NodeKey,
  Path,
  TextNode,
} from '../core';
import {
  injectProps,
  resolveSanitizedAttrs,
  sanitizeTag,
  VOID_TAGS,
} from '../core/render-spec';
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

export const canRenderPlainText = (spec?: DOMSpec, kit?: CompiledKit) =>
  !spec?.leaf &&
  !spec?.decorateTextLeaf &&
  !kit?.domLeafSpecs.length &&
  !kit?.injects.length;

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
  if (!raw) return result;
  const sets = [
    new Set<string>(),
    new Set<string>(),
    new Set<string>(),
    new Set<string>(),
  ];
  let latest: [number, string, string] | undefined;
  const str = (a: unknown, b?: unknown, c?: unknown) =>
    typeof a === 'string'
      ? a
      : typeof b === 'string'
        ? b
        : typeof c === 'string'
          ? c
          : '';
  for (const item of Array.isArray(raw) ? raw : [raw]) {
    if (!item || typeof item !== 'object' || item.kind === 'held') continue;
    const id = str(item.change, item.id);
    const group = str(item.groupId, item.id, item.change);
    const time =
      typeof item.at === 'number'
        ? item.at
        : typeof item.createdAt === 'number'
          ? item.createdAt
          : 0;
    if (!latest || time > latest[0] || (time === latest[0] && id > latest[1])) {
      latest = [time, id, group];
    }
    sets[0].add(str(item.id, item.change));
    sets[1].add(str(item.kind, item.type));
    sets[2].add(group);
    sets[3].add(str(item.authorId, item.author));
  }
  sets.forEach((s) => s.delete(''));
  if (!sets[0].size && !sets[1].size) return result;
  if (latest?.[2]) sets[2].delete(latest[2]);
  const keys = ['change', 'kind', 'groups', 'author'];
  for (let i = 0; i < 4; i += 1) {
    const values = [...sets[i]];
    if (i === 2 && latest?.[2]) values.unshift(latest[2]);
    if (values.length) {
      result[`data-editor-authored-${keys[i]}`] = values.join(' ');
    }
  }
  return result;
}

function textHostElement(el: HTMLElement, key?: NodeKey) {
  el.setAttribute(ATTR_NODE, 'text');
  if (key != null) el.setAttribute(ATTR_NODE_KEY, String(key));
  return el;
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
  const host = textHostElement(doc.createElement('span'), nodeKey);
  const { text } = leaf;
  const extra = trailing && text.endsWith('\n');
  const spans = text ? domSpec?.decorateTextLeaf?.(leaf, path) : undefined;
  const renderDecorated = domSpec?.renderDecoratedLeaf;
  const decorated = Boolean(spans && spans.length && renderDecorated);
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
  } else if (decorated && renderDecorated && spans) {
    inner = renderDecorated(doc, text, spans, ids);
    if (extra) inner.appendChild(doc.createTextNode('\n'));
  } else inner = doc.createTextNode(extra ? `${text}\n` : text);
  const override = domSpec?.leaf;
  const custom = override || kit?.domLeafSpecs.length;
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
    const prefix = `${kind}_`;
    const isComment = kind === 'comment';
    for (const k of Object.keys(leaf)) {
      if (
        !leaf[k] ||
        !k.startsWith(prefix) ||
        (isComment && leaf[k] !== true)
      ) {
        continue;
      }
      const id = k.slice(prefix.length).trim();
      if (id && !/\s/.test(id) && !(isComment && ids.has(id))) names.push(id);
    }
    const attr = `data-${kind}`;
    if (names.length || (leaf[kind] === true && !(isComment && ids.size))) {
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
      if (
        v === undefined ||
        (ids.size && /^data-comment(?:-ids?|-active)?$/.test(k.toLowerCase()))
      ) {
        continue;
      }
      if (k.toLowerCase().startsWith('data-editor-authored-')) authored[k] = v;
      else attrs[k] = v;
    }
    if (spec.className) classes.push(spec.className);
    Object.assign(style, spec.style);
  }
  let mergedClass = classes.join(' ');
  if (kit?.injects.length) {
    let replaced = false;
    const injected = injectProps(
      { attrs, className: mergedClass, style },
      leaf,
      path,
      kit,
      editor,
      readOnly,
      (key, value) => {
        if (typeof value === 'function') {
          placement ??= 'custom-leaf';
          return true;
        }
        let v = String(value);
        if (/^data-editor-authored-/i.test(key)) {
          if (!replaced) authored = {};
          replaced = true;
          authored[key] = v;
          return true;
        }
        if (/^data-(comment|authored|suggestion)(-|$)/i.test(key)) {
          if (ids.size && /^data-comment(-|$)/i.test(key)) {
            if (!/^data-comment-ids?$/i.test(key)) return true;
            v = v
              .split(/\s+/)
              .filter((id) => id && !ids.has(id))
              .join(' ');
            if (!v) return true;
          }
          semantic[key] = v;
          return true;
        }
        return false;
      }
    );
    if (injected.attrs) Object.assign(attrs, injected.attrs);
    if (injected.style) Object.assign(style, injected.style);
    mergedClass = injected.className ?? mergedClass;
  }
  for (let i = nativeMarks.length - 1; i >= 0; i--) {
    const [mark, tag] = nativeMarks[i];
    if (leaf[mark] && !tags.some((el) => el.localName === tag)) {
      const el = doc.createElement(tag);
      if (tag === 'code') el.className = 'editor-code';
      tags.unshift(el);
    }
  }
  const managed = custom || placement;
  if (placement) host.setAttribute('data-editor-dom-sync-reason', placement);
  else if (custom) host.setAttribute('data-editor-dom-sync', 'true');
  const hostAuthored =
    !placement &&
    authored['data-editor-authored-change'] &&
    (custom || !decorated);
  if (!hostAuthored) Object.assign(semantic, authored);
  applyAttrs(host, textHost ?? {}, hostAuthored ? authored : undefined);
  const hasProps =
    mergedClass.length > 0 ||
    [attrs, style, semantic, authored].some((o) =>
      Object.values(o).some((v) => v !== undefined)
    );
  if (
    (isString || (decorated && custom)) &&
    !placement &&
    !hasProps &&
    !tags.length &&
    !textHost?.attrs &&
    !textHost?.className &&
    !textHost?.style
  ) {
    if (isString) setString(host);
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
      { attrs, className: mergedClass, style },
      { ...semantic, 'data-editor-leaf': 'true' }
    );
    leafSpan.append(inner);
    if (decorated && !managed) return textHostElement(leafSpan, nodeKey);
    inner = leafSpan;
  } else if (!managed && tags.length) {
    return textHostElement(inner as HTMLElement, nodeKey);
  }
  host.append(inner);
  return host;
}
