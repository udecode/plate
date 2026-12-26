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
  createImportedElement,
  dropProp,
  extractPlainText,
  groupInlineRuns,
  isBlockElement,
  isElementNode,
  isInlineElement,
  isRecord,
  isTextNode,
  readNonEmptyString,
  recordDiagnostic,
  throwLimitExceeded,
  warnUnsafeKey,
} from './import-core.internal';
import type { ImportState, UnknownRecord } from './import-types.internal';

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

const acceptsTextAlign = (state: ImportState, elementType: string): boolean => {
  const schema = state.options?.schema;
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
  state: ImportState,
  role: InterchangeUrlRole,
  rawUrl: unknown,
  path: string,
  sourceType: string,
  required?: boolean
): string | null => {
  if (typeof rawUrl !== 'string') {
    if (required || rawUrl != null) dropProp(state, path, sourceType);
    return null;
  }
  const cacheKey = `${role}\0${rawUrl}`;
  const cached = state.urlCache.get(cacheKey);
  if (cached !== undefined) return cached;
  const decision = decideInterchangeUrl(role, rawUrl, state.options);
  if (decision.ok) {
    if (state.urlCache.size < 1024) state.urlCache.set(cacheKey, decision.url);
    return decision.url;
  }
  if (decision.reason === 'empty') {
    dropProp(state, path, sourceType);
    return null;
  }
  const isScript =
    role === 'navigation' ? isScriptCapableUrl(rawUrl) : isScriptUrl(rawUrl);
  recordDiagnostic(
    state,
    'unsafe-url',
    path,
    sourceType,
    isScript ? 'lossless' : 'lossy'
  );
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

export const mintNodeId = (state: ImportState, preferred?: unknown): string => {
  const trimmed = readNonEmptyString(preferred);
  const canUsePreferred =
    trimmed !== undefined &&
    trimmed.length < 129 &&
    !hasAsciiControl(trimmed) &&
    isSafeObjectKey(trimmed);

  const nextAutoId = () => {
    const id = `n${state.nextId}`;
    state.nextId += 1;
    return id;
  };

  let candidate: string;
  if (canUsePreferred) {
    if (!state.usedIds.has(trimmed)) {
      candidate = trimmed;
    } else {
      let suffix = state.idCounters.get(trimmed) ?? 2;
      candidate = `${trimmed}-${suffix}`;
      while (state.usedIds.has(candidate)) {
        suffix += 1;
        candidate = `${trimmed}-${suffix}`;
      }
      state.idCounters.set(trimmed, suffix + 1);
    }
  } else {
    candidate = nextAutoId();
    while (state.usedIds.has(candidate)) candidate = nextAutoId();
  }
  state.usedIds.add(candidate);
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
  const clean: UnknownRecord = {};
  for (const k of Object.keys(v)) {
    const child = (v as UnknownRecord)[k];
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
  raw: UnknownRecord,
  isLeaf: boolean,
  elType: string,
  parentType: string,
  p: string,
  t: string,
  keyMap: Readonly<Record<string, string>> | undefined,
  allowedMarks: readonly string[] | '_' | undefined,
  urlRole: InterchangeUrlRole | undefined,
  depth: number
): { props: UnknownRecord; validUrl: string | null | undefined } => {
  const props: UnknownRecord = isLeaf ? { text: raw.text } : {};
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
      recordDiagnostic(s, 'schema-repair', pp, parentType);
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
      const css = readNonEmptyString(v);
      if (css) {
        const dangerous = DANGEROUS_CSS_RE.test(css);
        if (!dangerous && isSafeCss(css)) props[k] = css;
        else {
          recordDiagnostic(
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
  state: ImportState,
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
      if (isInlineElement(child, state)) {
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
            children: normalizeInlineChildren(state, mergedChildren),
          });
        } else {
          const isVoidInline =
            Boolean(state.options?.schema?.isVoid(child.type)) ||
            VOID_ELEMENT_RE.test(child.type);
          const nextElement: ElementNode = {
            ...child,
            children: isVoidInline
              ? [{ text: '' }]
              : normalizeInlineChildren(state, child.children),
          };
          if (state.inlineNodes.has(child)) state.inlineNodes.add(nextElement);
          normalized.push(nextElement);
        }
        needsTrailingText = true;
      } else {
        const meta = (child as unknown as Record<PropertyKey, unknown>)[
          IMPORT_META
        ] as [string, string] | undefined;
        recordDiagnostic(
          state,
          'fallback-block',
          meta?.[0] ?? '$',
          meta?.[1] ?? child.type,
          'lossy',
          'Flattened block inside inline element'
        );
        const text = extractPlainText([child], state);
        if (text) appendText({ text });
      }
    } else if (isTextNode(child)) {
      appendText(child);
    }
  }

  if (needsTrailingText) normalized.push({ text: '' });
  return normalized.length > 0 ? normalized : [{ text: '' }];
};

export const splitBlockAndInlineRuns = (
  state: ImportState,
  items: readonly Descendant[],
  blockType = 'paragraph',
  props?: UnknownRecord,
  preferredId?: unknown
): ElementNode[] =>
  groupInlineRuns(
    items,
    (item) => !isBlockElement(item, state),
    (inlineRun, emittedCount) => ({
      ...props,
      children: normalizeInlineChildren(state, inlineRun),
      id: mintNodeId(state, emittedCount > 0 ? undefined : preferredId),
      type: blockType,
    })
  ) as ElementNode[];

export const createParagraphElement = (
  state: ImportState,
  children: readonly Descendant[] = [{ text: '' }],
  preferredId?: unknown
): ElementNode => ({
  children,
  id: mintNodeId(state, preferredId),
  type: 'paragraph',
});

export const createEmptyTableCell = (state: ImportState): ElementNode => ({
  children: [createParagraphElement(state)],
  id: mintNodeId(state),
  type: 'tableCell',
});

export const wrapBareRootInlineRuns = (
  state: ImportState,
  nodes: readonly Descendant[]
): Descendant[] =>
  groupInlineRuns(
    nodes,
    (node) =>
      isRecord(node) &&
      (isTextNode(node) ||
        (isElementNode(node) && isInlineElement(node, state))),
    (inlineRun) =>
      createImportedElement('paragraph', '$', 'paragraph', undefined, inlineRun)
  );
