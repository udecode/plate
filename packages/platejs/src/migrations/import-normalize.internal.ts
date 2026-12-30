import type { ElementNode, TextNode } from '../core/types';
import {
  decideInterchangeUrl,
  isScriptCapableUrl,
  isScriptUrl,
  type InterchangeUrlRole,
} from '../interchange/url-policy';
import {
  type Descendant,
  hasAsciiControl,
  hasSameLeafMarks,
  isSafeObjectKey,
  isSchemaVoid,
  schemaHasElementProp,
} from './detached.internal';
import * as C from './import-core.internal';
import type { Fields, ImportState } from './import-types.internal';

export const VOID_ELEMENT_RE =
  /^(?:date|equation|footnoteReference|horizontalRule|inlineEquation|mention|toc)$/u;
export const URL_ROLE_BY_TYPE: Readonly<Record<string, InterchangeUrlRole>> = {
  audio: 'media',
  file: 'file',
  image: 'image',
  link: 'navigation',
  mediaEmbed: 'embed',
  video: 'media',
};

const DEFAULT_ALIGN_RE = /^(?:paragraph|heading)$/u;
const INDENT_PROP_RE = /^(?:checked|indent|listStart|listType)$/u;
const CSS_PROP_RE = /^(?:backgroundColor|color|fontFamily|fontSize)$/u;
const SAFE_CSS_RE = /^[a-z0-9#%,. '"()+/-]+$/iu;
const CSS_VAR_RE = /\bvar\s*\(/iu;
const BAD_CSS_RE =
  /(?:(?:url|image-set|image|src|cross-fade|attr|expression)\s*\(|[\\;{}]|\/\*)/iu;
const ALIGN_RE = /^(?:center|end|justify|left|right|start)$/u;
const URL_KEY_RE = /^(?:href|poster|sourceUrl|src|url)$/u;

const acceptsAlign = (s: ImportState, elType: string): boolean => {
  const schema = s.options?.schema;
  return schema && schema.nodes.size > 0
    ? schemaHasElementProp(schema, elType, 'textAlign')
    : DEFAULT_ALIGN_RE.test(elType);
};

const propPath = (
  base: string,
  key: string,
  km?: Readonly<Record<string, string>>
) => {
  const m = km && Object.hasOwn(km, key) ? km[key] : key;
  return !m ? base : m.startsWith('$') ? m : `${base}.${m}`;
};

const validateUrl = (
  s: ImportState,
  role: InterchangeUrlRole,
  rawUrl: unknown,
  path: string,
  t: string,
  req?: boolean
): string | null => {
  if (typeof rawUrl !== 'string') {
    if (req || rawUrl != null) C.dropProp(s, path, t);
    return null;
  }
  const key = `${role}\0${rawUrl}`;
  const cached = s.urlCache.get(key);
  if (cached !== undefined) return cached;
  const res = decideInterchangeUrl(role, rawUrl, s.options);
  if (res.ok) {
    if (s.urlCache.size < 1024) s.urlCache.set(key, res.url);
    return res.url;
  }
  if (res.reason === 'empty') {
    C.dropProp(s, path, t);
    return null;
  }
  const script =
    role === 'navigation' ? isScriptCapableUrl(rawUrl) : isScriptUrl(rawUrl);
  C.diagnose(s, 'unsafe-url', path, t, script ? 'lossless' : 'lossy');
  return null;
};

const urlRoleFor = (key: string, elType: string): InterchangeUrlRole =>
  key === 'poster'
    ? 'image'
    : key === 'src'
      ? elType === 'video' || elType === 'audio'
        ? 'media'
        : elType === 'mediaEmbed'
          ? 'embed'
          : elType === 'file'
            ? 'file'
            : 'image'
      : Object.hasOwn(URL_ROLE_BY_TYPE, elType)
        ? URL_ROLE_BY_TYPE[elType]
        : 'navigation';

export const mintNodeId = (s: ImportState, preferred?: unknown): string => {
  const trimmed = C.nonEmpty(preferred);
  let cand: string;
  if (
    trimmed !== undefined &&
    trimmed.length < 129 &&
    !hasAsciiControl(trimmed) &&
    isSafeObjectKey(trimmed)
  ) {
    if (!s.usedIds.has(trimmed)) cand = trimmed;
    else {
      let n = s.idCounters.get(trimmed) ?? 2;
      cand = `${trimmed}-${n}`;
      while (s.usedIds.has(cand)) {
        n += 1;
        cand = `${trimmed}-${n}`;
      }
      s.idCounters.set(trimmed, n + 1);
    }
  } else {
    do {
      cand = `n${s.nextId}`;
      s.nextId += 1;
    } while (s.usedIds.has(cand));
  }
  s.usedIds.add(cand);
  return cand;
};

const sanitizeNested = (
  s: ImportState,
  v: unknown,
  p: string,
  t: string,
  d: number,
  elType = ''
): unknown => {
  if (!v || typeof v !== 'object') return v;
  if (d > s.maxDepth) C.throwLimitExceeded(s, p, t);
  if (Array.isArray(v)) {
    return v.map((item, i) =>
      sanitizeNested(s, item, `${p}[${i}]`, t, d + 1, elType)
    );
  }
  const clean: Fields = {};
  for (const k in v as Fields) {
    if (!Object.hasOwn(v, k)) continue;
    const child = (v as Fields)[k];
    if (!isSafeObjectKey(k)) C.warnUnsafeKey(s, `${p}.${k}`, t, k);
    else if (child === undefined) continue;
    else if (URL_KEY_RE.test(k) && typeof child === 'string') {
      const ok = validateUrl(s, urlRoleFor(k, elType), child, `${p}.${k}`, t);
      if (ok !== null) clean[k] = ok;
    } else clean[k] = sanitizeNested(s, child, `${p}.${k}`, t, d + 1, elType);
  }
  return clean;
};

const isSafeCss = (css: string) =>
  SAFE_CSS_RE.test(css) &&
  !CSS_VAR_RE.test(css) &&
  css.split('"').length % 2 === 1 &&
  css.split("'").length % 2 === 1 &&
  css.split('(').length === css.split(')').length;

export const sanitizeNodeProps = (
  s: ImportState,
  raw: Fields,
  isLeaf: boolean,
  elType: string,
  parentType: string,
  p: string,
  t: string,
  km: Readonly<Record<string, string>> | undefined,
  allowedMarks: readonly string[] | '_' | undefined,
  urlRole: InterchangeUrlRole | undefined,
  d: number
): { props: Fields; validUrl: string | null | undefined } => {
  const props: Fields = isLeaf ? { text: raw.text } : {};
  const validUrl = urlRole
    ? validateUrl(s, urlRole, raw.url, propPath(p, 'url', km), t, true)
    : undefined;
  if (validUrl) props.url = validUrl;

  for (const k in raw) {
    if (!Object.hasOwn(raw, k)) continue;
    const v = raw[k];
    if (
      v === undefined ||
      (isLeaf
        ? k === 'text' || v === false
        : k === 'children' ||
          k === 'id' ||
          k === 'type' ||
          (urlRole && k === 'url'))
    ) {
      continue;
    }
    const pp = propPath(p, k, km);
    if (!isSafeObjectKey(k)) C.warnUnsafeKey(s, pp, t, k);
    else if (
      isLeaf &&
      Array.isArray(allowedMarks) &&
      !allowedMarks.includes(k)
    ) {
      C.diagnose(s, 'schema-repair', pp, parentType);
    } else if (URL_KEY_RE.test(k)) {
      const ok = validateUrl(s, urlRoleFor(k, elType), v, pp, t);
      if (ok !== null) props[k] = ok;
    } else if (!isLeaf && INDENT_PROP_RE.test(k)) {
      if (C.acceptsIndent(s, elType)) props[k] = v;
      else C.dropProp(s, pp, t);
    } else if (CSS_PROP_RE.test(k)) {
      const css = C.nonEmpty(v);
      if (css) {
        const bad = BAD_CSS_RE.test(css);
        if (!bad && isSafeCss(css)) props[k] = css;
        else {
          C.diagnose(s, 'dropped-property', pp, t, bad ? 'lossless' : 'lossy');
        }
      } else if (v != null && v !== '' && typeof v !== 'string') {
        C.dropProp(s, pp, t);
      }
    } else if (!isLeaf && k === 'textAlign') {
      if (v !== null && v !== '' && v !== 0) {
        const norm = typeof v === 'string' ? v.toLowerCase() : '';
        if (ALIGN_RE.test(norm) && acceptsAlign(s, elType)) {
          props.textAlign = norm;
        } else C.dropProp(s, pp, t);
      }
    } else if (elType === 'heading' && k === 'level') {
      const lvl = Number(v);
      if (Number.isSafeInteger(lvl) && lvl >= 1 && lvl <= 6) props.level = lvl;
      else {
        C.dropProp(s, pp, t);
        props.level = Number.isFinite(lvl)
          ? Math.min(6, Math.max(1, Math.round(lvl)))
          : 1;
      }
    } else if (elType === 'paragraph' && k === 'level') continue;
    else props[k] = sanitizeNested(s, v, pp, t, d + 1, elType);
  }
  return { props, validUrl };
};

export const normalizeInlineChildren = (
  s: ImportState,
  nodes: readonly Descendant[]
): Descendant[] => {
  const out: Descendant[] = [];
  let pad = false;
  const pushText = (leaf: TextNode) => {
    const prev = out.at(-1);
    if (C.isTextNode(prev) && hasSameLeafMarks(prev, leaf)) {
      out[out.length - 1] = { ...prev, text: prev.text + leaf.text };
    } else out.push(leaf);
    pad = false;
  };
  for (let i = 0; i < nodes.length; i += 1) {
    const child = nodes[i];
    if (C.isElementNode(child)) {
      if (C.isInlineElement(child, s)) {
        if (!C.isTextNode(out.at(-1))) out.push({ text: '' });
        if (child.type === 'link') {
          const kids: Descendant[] = [...child.children];
          while (i + 1 < nodes.length) {
            const next = nodes[i + 1];
            if (
              C.isElementNode(next) &&
              next.type === 'link' &&
              next.url === child.url &&
              next.target === child.target
            ) {
              kids.push(...next.children);
              i += 1;
            } else break;
          }
          out.push({ ...child, children: normalizeInlineChildren(s, kids) });
        } else {
          const isVoid =
            Boolean(
              s.options?.schema && isSchemaVoid(s.options.schema, child.type)
            ) || VOID_ELEMENT_RE.test(child.type);
          const nextEl: ElementNode = {
            ...child,
            children: isVoid
              ? [{ text: '' }]
              : normalizeInlineChildren(s, child.children),
          };
          if (s.inlineNodes.has(child)) s.inlineNodes.add(nextEl);
          out.push(nextEl);
        }
        pad = true;
      } else {
        const meta = (child as unknown as Record<PropertyKey, unknown>)[
          C.IMPORT_META
        ] as [string, string] | undefined;
        C.diagnose(
          s,
          'fallback-block',
          meta?.[0] ?? '$',
          meta?.[1] ?? child.type,
          'lossy',
          'Flattened block inside inline element'
        );
        const text = C.plainText([child], s);
        if (text) pushText({ text });
      }
    } else if (C.isTextNode(child)) pushText(child);
  }
  if (pad) out.push({ text: '' });
  return out.length ? out : [{ text: '' }];
};

export const splitBlockAndInlineRuns = (
  s: ImportState,
  items: readonly Descendant[],
  blockType = 'paragraph',
  props?: Fields,
  preferredId?: unknown
): ElementNode[] =>
  C.groupInlineRuns(
    items,
    (item) => !C.isBlockElement(item, s),
    (run, count) => ({
      ...props,
      children: normalizeInlineChildren(s, run),
      id: mintNodeId(s, count ? undefined : preferredId),
      type: blockType,
    })
  ) as ElementNode[];

export const paragraphNode = (
  s: ImportState,
  children: readonly Descendant[] = [{ text: '' }],
  preferredId?: unknown
): ElementNode => ({
  children,
  id: mintNodeId(s, preferredId),
  type: 'paragraph',
});

export const createEmptyTableCell = (s: ImportState): ElementNode => ({
  children: [paragraphNode(s)],
  id: mintNodeId(s),
  type: 'tableCell',
});

export const wrapBareRootInlineRuns = (
  s: ImportState,
  nodes: readonly Descendant[]
): Descendant[] =>
  C.groupInlineRuns(
    nodes,
    (n) =>
      C.isRecord(n) &&
      (C.isTextNode(n) || (C.isElementNode(n) && C.isInlineElement(n, s))),
    (run) => C.element('paragraph', '$', 'paragraph', undefined, run)
  );
