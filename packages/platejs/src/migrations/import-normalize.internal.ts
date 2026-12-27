import { isSafeObjectKey } from '../core/clone';
import { hasAsciiControl } from '../core/render-values';
import type { Descendant, ElementNode, TextNode } from '../core/types';
import {
  decideInterchangeUrl,
  isScriptCapableUrl,
  isScriptUrl,
  type InterchangeUrlRole,
} from '../interchange/url-policy';
import {
  IMPORT_META,
  acceptsIndent,
  element,
  dropProp,
  plainText,
  groupInlineRuns,
  isBlockElement,
  isElementNode,
  isInlineElement,
  isRecord,
  isTextNode,
  nonEmpty,
  diagnose,
  throwLimitExceeded,
  warnUnsafeKey,
} from './import-core.internal';
import type { ImportState, Fields } from './import-types.internal';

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

const DEFAULT_TEXT_ALIGN_TARGET_RE = /^(?:paragraph|heading)$/u;
const INDENT_PROP_RE = /^(?:checked|indent|listStart|listType)$/u;
const CSS_PROPERTY_RE = /^(?:backgroundColor|color|fontFamily|fontSize)$/u;
const SAFE_CSS_VALUE_RE = /^[a-z0-9#%,. '"()+/-]+$/iu;
const CSS_VAR_RE = /\bvar\s*\(/iu;
const DANGEROUS_CSS_RE =
  /(?:(?:url|image-set|image|src|cross-fade|attr|expression)\s*\(|[\\;{}]|\/\*)/iu;
const TEXT_ALIGN_RE = /^(?:center|end|justify|left|right|start)$/u;
const URL_PROP_KEY_RE = /^(?:href|poster|sourceUrl|src|url)$/u;

const acceptsTextAlign = (s: ImportState, elementType: string): boolean => {
  const schema = s.options?.schema;
  return schema && schema.nodes.size > 0
    ? Boolean(schema.property(elementType, 'textAlign'))
    : DEFAULT_TEXT_ALIGN_TARGET_RE.test(elementType);
};

const resolvePropPath = (
  basePath: string,
  key: string,
  keyMap?: Readonly<Record<string, string>>
): string => {
  const mapped = keyMap && Object.hasOwn(keyMap, key) ? keyMap[key] : key;
  if (!mapped) return basePath;
  return mapped.startsWith('$') ? mapped : `${basePath}.${mapped}`;
};

const validateImportUrl = (
  s: ImportState,
  role: InterchangeUrlRole,
  rawUrl: unknown,
  path: string,
  sourceType: string,
  required?: boolean
): string | null => {
  if (typeof rawUrl !== 'string') {
    if (required || rawUrl != null) dropProp(s, path, sourceType);
    return null;
  }
  const cacheKey = `${role}\0${rawUrl}`;
  const cached = s.urlCache.get(cacheKey);
  if (cached !== undefined) return cached;
  const decision = decideInterchangeUrl(role, rawUrl, s.options);
  if (decision.ok) {
    if (s.urlCache.size < 1024) s.urlCache.set(cacheKey, decision.url);
    return decision.url;
  }
  if (decision.reason === 'empty') {
    dropProp(s, path, sourceType);
    return null;
  }
  const isScript =
    role === 'navigation' ? isScriptCapableUrl(rawUrl) : isScriptUrl(rawUrl);
  diagnose(s, 'unsafe-url', path, sourceType, isScript ? 'lossless' : 'lossy');
  return null;
};

const urlRoleForProperty = (
  key: string,
  elementType: string
): InterchangeUrlRole => {
  if (key === 'poster') return 'image';
  if (key === 'src') {
    if (elementType === 'video' || elementType === 'audio') return 'media';
    if (elementType === 'mediaEmbed') return 'embed';
    if (elementType === 'file') return 'file';
    return 'image';
  }
  return Object.hasOwn(URL_ROLE_BY_TYPE, elementType)
    ? URL_ROLE_BY_TYPE[elementType]
    : 'navigation';
};

export const mintNodeId = (s: ImportState, preferred?: unknown): string => {
  const trimmed = nonEmpty(preferred);
  const canUsePreferred =
    trimmed !== undefined &&
    trimmed.length < 129 &&
    !hasAsciiControl(trimmed) &&
    isSafeObjectKey(trimmed);

  const nextAutoId = () => {
    const id = `n${s.nextId}`;
    s.nextId += 1;
    return id;
  };

  let candidate: string;
  if (canUsePreferred) {
    if (!s.usedIds.has(trimmed)) {
      candidate = trimmed;
    } else {
      let suffix = s.idCounters.get(trimmed) ?? 2;
      candidate = `${trimmed}-${suffix}`;
      while (s.usedIds.has(candidate)) {
        suffix += 1;
        candidate = `${trimmed}-${suffix}`;
      }
      s.idCounters.set(trimmed, suffix + 1);
    }
  } else {
    candidate = nextAutoId();
    while (s.usedIds.has(candidate)) candidate = nextAutoId();
  }
  s.usedIds.add(candidate);
  return candidate;
};

const sanitizeNestedValue = (
  s: ImportState,
  v: unknown,
  p: string,
  t: string,
  depth: number,
  elType = ''
): unknown => {
  if (!v || typeof v !== 'object') return v;
  if (depth > s.maxDepth) throwLimitExceeded(s, p, t);
  if (Array.isArray(v)) {
    return v.map((item, i) =>
      sanitizeNestedValue(s, item, `${p}[${i}]`, t, depth + 1, elType)
    );
  }
  const clean: Fields = {};
  for (const k of Object.keys(v)) {
    const child = (v as Fields)[k];
    if (!isSafeObjectKey(k)) {
      warnUnsafeKey(s, `${p}.${k}`, t, k);
    } else if (child === undefined) {
      continue;
    } else if (URL_PROP_KEY_RE.test(k) && typeof child === 'string') {
      const checked = validateImportUrl(
        s,
        urlRoleForProperty(k, elType),
        child,
        `${p}.${k}`,
        t
      );
      if (checked !== null) clean[k] = checked;
    } else {
      clean[k] = sanitizeNestedValue(
        s,
        child,
        `${p}.${k}`,
        t,
        depth + 1,
        elType
      );
    }
  }
  return clean;
};

const isSafeCss = (css: string) =>
  SAFE_CSS_VALUE_RE.test(css) &&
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
  keyMap: Readonly<Record<string, string>> | undefined,
  allowedMarks: readonly string[] | '_' | undefined,
  urlRole: InterchangeUrlRole | undefined,
  depth: number
): { props: Fields; validUrl: string | null | undefined } => {
  const props: Fields = isLeaf ? { text: raw.text } : {};
  const urlPath = resolvePropPath(p, 'url', keyMap);
  const validUrl = urlRole
    ? validateImportUrl(s, urlRole, raw.url, urlPath, t, true)
    : undefined;
  if (validUrl) props.url = validUrl;

  for (const k of Object.keys(raw)) {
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

    const pp = resolvePropPath(p, k, keyMap);
    if (!isSafeObjectKey(k)) {
      warnUnsafeKey(s, pp, t, k);
    } else if (
      isLeaf &&
      Array.isArray(allowedMarks) &&
      !allowedMarks.includes(k)
    ) {
      diagnose(s, 'schema-repair', pp, parentType);
    } else if (URL_PROP_KEY_RE.test(k)) {
      const checked = validateImportUrl(
        s,
        urlRoleForProperty(k, elType),
        v,
        pp,
        t
      );
      if (checked !== null) props[k] = checked;
    } else if (!isLeaf && INDENT_PROP_RE.test(k)) {
      if (acceptsIndent(s, elType)) props[k] = v;
      else dropProp(s, pp, t);
    } else if (CSS_PROPERTY_RE.test(k)) {
      const css = nonEmpty(v);
      if (css) {
        const dangerous = DANGEROUS_CSS_RE.test(css);
        if (!dangerous && isSafeCss(css)) props[k] = css;
        else {
          diagnose(
            s,
            'dropped-property',
            pp,
            t,
            dangerous ? 'lossless' : 'lossy'
          );
        }
      } else if (v != null && v !== '' && typeof v !== 'string') {
        dropProp(s, pp, t);
      }
    } else if (!isLeaf && k === 'textAlign') {
      if (v !== null && v !== '' && v !== 0) {
        const norm = typeof v === 'string' ? v.toLowerCase() : '';
        if (TEXT_ALIGN_RE.test(norm) && acceptsTextAlign(s, elType)) {
          props.textAlign = norm;
        } else {
          dropProp(s, pp, t);
        }
      }
    } else if (elType === 'heading' && k === 'level') {
      const lvl = Number(v);
      if (Number.isSafeInteger(lvl) && lvl >= 1 && lvl <= 6) {
        props.level = lvl;
      } else {
        dropProp(s, pp, t);
        props.level = Number.isFinite(lvl)
          ? Math.min(6, Math.max(1, Math.round(lvl)))
          : 1;
      }
    } else if (elType === 'paragraph' && k === 'level') {
      continue;
    } else {
      props[k] = sanitizeNestedValue(s, v, pp, t, depth + 1, elType);
    }
  }
  return { props, validUrl };
};

const hasSameTextMarks = (a: TextNode, b: TextNode): boolean => {
  let aCount = 0;
  for (const key in a) {
    if (!Object.hasOwn(a, key) || key === 'text') continue;
    aCount += 1;
    if (!Object.hasOwn(b, key) || !Object.is(a[key], b[key])) return false;
  }
  let bCount = 0;
  for (const key in b) {
    if (Object.hasOwn(b, key) && key !== 'text') bCount += 1;
  }
  return aCount === bCount;
};

export const normalizeInlineChildren = (
  s: ImportState,
  nodes: readonly Descendant[]
): Descendant[] => {
  const normalized: Descendant[] = [];
  let needsTrailingText = false;

  const appendText = (leaf: TextNode) => {
    const previous = normalized.at(-1);
    if (isTextNode(previous) && hasSameTextMarks(previous, leaf)) {
      normalized[normalized.length - 1] = {
        ...previous,
        text: previous.text + leaf.text,
      };
    } else {
      normalized.push(leaf);
    }
    needsTrailingText = false;
  };

  for (let index = 0; index < nodes.length; index += 1) {
    const child = nodes[index];
    if (isElementNode(child)) {
      if (isInlineElement(child, s)) {
        if (!isTextNode(normalized.at(-1))) normalized.push({ text: '' });
        if (child.type === 'link') {
          const mergedChildren: Descendant[] = [...child.children];
          while (index + 1 < nodes.length) {
            const next = nodes[index + 1];
            if (
              isElementNode(next) &&
              next.type === 'link' &&
              next.url === child.url &&
              next.target === child.target
            ) {
              mergedChildren.push(...next.children);
              index += 1;
            } else {
              break;
            }
          }
          normalized.push({
            ...child,
            children: normalizeInlineChildren(s, mergedChildren),
          });
        } else {
          const isVoidInline =
            Boolean(s.options?.schema?.isVoid(child.type)) ||
            VOID_ELEMENT_RE.test(child.type);
          const nextElement: ElementNode = {
            ...child,
            children: isVoidInline
              ? [{ text: '' }]
              : normalizeInlineChildren(s, child.children),
          };
          if (s.inlineNodes.has(child)) s.inlineNodes.add(nextElement);
          normalized.push(nextElement);
        }
        needsTrailingText = true;
      } else {
        const meta = (child as unknown as Record<PropertyKey, unknown>)[
          IMPORT_META
        ] as [string, string] | undefined;
        diagnose(
          s,
          'fallback-block',
          meta?.[0] ?? '$',
          meta?.[1] ?? child.type,
          'lossy',
          'Flattened block inside inline element'
        );
        const text = plainText([child], s);
        if (text) appendText({ text });
      }
    } else if (isTextNode(child)) appendText(child);
  }

  if (needsTrailingText) normalized.push({ text: '' });
  return normalized.length > 0 ? normalized : [{ text: '' }];
};

export const splitBlockAndInlineRuns = (
  s: ImportState,
  items: readonly Descendant[],
  blockType = 'paragraph',
  props?: Fields,
  preferredId?: unknown
): ElementNode[] =>
  groupInlineRuns(
    items,
    (item) => !isBlockElement(item, s),
    (inlineRun, emittedCount) => ({
      ...props,
      children: normalizeInlineChildren(s, inlineRun),
      id: mintNodeId(s, emittedCount > 0 ? undefined : preferredId),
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
  groupInlineRuns(
    nodes,
    (node) =>
      isRecord(node) &&
      (isTextNode(node) || (isElementNode(node) && isInlineElement(node, s))),
    (inlineRun) => element('paragraph', '$', 'paragraph', undefined, inlineRun)
  );
