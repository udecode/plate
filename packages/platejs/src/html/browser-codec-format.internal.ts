import {
  type Descendant,
  type ElementNode,
  isElementNode,
  isSafeObjectKey,
  type TextNode,
} from '../core';
import { isObj, isString } from '../core/plugin-utils';
import {
  isUnsafeCssValue,
  SAFE_ATTR_NAME_RE,
  SAFE_HTML_TAGS,
  sanitizeStyleString,
  VOID_TAGS,
} from '../core/render-spec';
import { escapeHtmlAttr, escapeHtmlText } from '../core/render-values';
import type { ResolvedCodecs } from './browser-codec-registry.internal';
import {
  A,
  CONTENT_SYM,
  NOOP,
  STYLE_MARKS,
} from './browser-codec-shared.internal';
import { serializeAttrs } from './core-html';
import { parseStyleDeclarations as parseCss } from './html-parse';
import { LEAF_MARK_TAGS } from './html-scan';
import {
  decideHtmlAttribute,
  type HtmlUnsafeRemoval,
  isResourceBearingCss,
} from './htmlSafety';
import { encodeParagraphStyle } from './paragraph-style';

export class RootHtml {
  readonly html: string;

  constructor(html: string) {
    this.html = html;
  }
}

export const fmtAttrs = (
  tag: string,
  raw?: Readonly<Record<string, unknown>>,
  opts?: {
    className?: string;
    onUnsafe?: (r: HtmlUnsafeRemoval) => void;
    style?: unknown;
    useCore?: boolean;
  }
) => {
  const attrs: Record<string, string> = {};
  const prot: Record<string, string> = {};
  const bools: string[] = [];
  const st: Record<string, string> = {};
  const addCss = (s: string) => {
    for (const [k, v] of Object.entries(parseCss(s))) {
      if (!isUnsafeCssValue(v)) st[k] = v;
    }
  };
  if (isObj(raw) && !Array.isArray(raw)) {
    for (const [k, v] of Object.entries(raw)) {
      if (
        v == null ||
        v === false ||
        !isSafeObjectKey(k) ||
        !SAFE_ATTR_NAME_RE.test(k)
      ) {
        continue;
      }
      const l = k.toLowerCase();
      const s = typeof v === 'string' || typeof v === 'number' ? String(v) : '';
      const d = decideHtmlAttribute(tag, k, s);
      if (d && 'removal' in d) {
        opts?.onUnsafe?.(d.removal);
        if (l === 'style' && d.safeStyle) addCss(d.safeStyle);
        continue;
      }
      if (v === true) {
        bools.push(k);
        continue;
      }
      const val = d && 'value' in d ? d.value : s;
      if (l === 'style') addCss(val);
      else if (
        opts?.useCore &&
        (l.startsWith(A) ||
          l === 'data-editor-keep-with-next' ||
          l === 'data-bookmark')
      ) {
        prot[k] = val;
      } else attrs[k] = val;
    }
  }
  if (isString(opts?.style) && opts.style) {
    if (isResourceBearingCss(opts.style)) {
      const d = decideHtmlAttribute(tag, 'style', opts.style);
      if (d && 'removal' in d) {
        opts?.onUnsafe?.(d.removal);
        if (d.safeStyle) addCss(d.safeStyle);
      }
    } else {
      const safe = sanitizeStyleString(opts.style);
      if (safe) addCss(safe);
    }
  } else if (isObj(opts?.style) && !Array.isArray(opts.style)) {
    for (const [k, v] of Object.entries(opts.style)) {
      if (
        (typeof v === 'string' || typeof v === 'number') &&
        v !== '' &&
        !isUnsafeCssValue(String(v))
      ) {
        st[k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)] = String(v);
      }
    }
  }
  const boolStr = bools.length
    ? bools
        .sort()
        .map((k) => ` ${k}`)
        .join('')
    : '';
  if (opts?.useCore) {
    return `${boolStr}${serializeAttrs(
      attrs,
      opts.className,
      Object.keys(st).length ? st : undefined,
      Object.keys(prot).length ? prot : undefined
    )}`;
  }
  if (opts?.className) attrs.class = opts.className;
  const css = Object.entries(st)
    .map(([k, v]) => `${k}: ${v}`)
    .join('; ');
  if (css) attrs.style = css;
  return `${boolStr}${Object.keys(attrs)
    .sort()
    .map((k) => ` ${k}="${escapeHtmlAttr(attrs[k])}"`)
    .join('')}`;
};

export const renderDesc = (
  desc: unknown,
  kids: string,
  opts?: {
    defaultTag?: string;
    extra?: Record<string, boolean | string | undefined>;
    onUnsafe?: (r: HtmlUnsafeRemoval) => void;
  }
): string => {
  if (desc == null || desc === false) return '';
  if (desc === CONTENT_SYM) return kids;
  if (desc instanceof RootHtml) return desc.html;
  if (typeof desc === 'string') return escapeHtmlText(desc);
  const sub = opts?.extra ? { ...opts, extra: undefined } : opts;
  if (Array.isArray(desc)) {
    return desc.map((x) => renderDesc(x, kids, sub)).join('');
  }
  if (!isObj(desc)) return '';
  if (isString(desc.text) && !isString(desc.tag)) {
    return escapeHtmlText(desc.text);
  }
  const tag = (
    isString(desc.tag) && desc.tag ? desc.tag : opts?.defaultTag
  )?.toLowerCase();
  if (!tag || !SAFE_HTML_TAGS.has(tag)) {
    return desc.children === CONTENT_SYM ? kids : '';
  }
  const rawA = desc.attributes ?? desc.attrs;
  const attrs = fmtAttrs(
    tag,
    { ...opts?.extra, ...(isObj(rawA) ? rawA : {}) },
    {
      className: isString(desc.className) ? desc.className : undefined,
      onUnsafe: opts?.onUnsafe,
      style: desc.style,
      useCore: true,
    }
  );
  return VOID_TAGS.has(tag)
    ? `<${tag}${attrs}>`
    : `<${tag}${attrs}>${desc.children === undefined ? (opts?.defaultTag ? kids : '') : renderDesc(desc.children, kids, sub)}</${tag}>`;
};

export const listItemAttrs = (node: ElementNode, k?: string | null) => {
  const entries: Array<readonly [string, unknown]> = [
    ['indent', node.indent],
    ['indent-start', node.indentStart],
    ...(k
      ? ([
          ['list-type', k],
          ['list-id', node.listId ?? 'default'],
          ['list-start', node.listStart],
          ['list-restart', node.listRestart],
          ['checked', node.checked],
          ['list-style', node.listStyle],
          [
            'list-levels',
            node.listLevels ? JSON.stringify(node.listLevels) : undefined,
          ],
        ] as const)
      : []),
  ];
  const prot: Record<string, string | undefined> = {};
  for (const [n, v] of entries) {
    if (
      typeof v === 'number' ||
      typeof v === 'boolean' ||
      typeof v === 'string'
    ) {
      prot[`${A}${n}`] = String(v);
    }
  }
  return prot;
};

export const stripMeta = (ns: readonly Descendant[]): Descendant[] =>
  ns.map((n) => {
    const c = Object.fromEntries(
      Object.entries(n).filter(
        ([k]) => !/^(?:comment|suggestion|authored)(?:_|$)/.test(k)
      )
    );
    return isElementNode(n)
      ? { ...c, children: stripMeta(n.children), type: n.type }
      : { ...c, text: n.text };
  });

export const stripHtmlAttrs = (html: string) =>
  !/data-|class="editor-/i.test(html)
    ? html
    : html.replace(
        /<([a-z][^>\s/]*(?:[^>"']|"[^"]*"|'[^']*')*)>/gi,
        (full, body: string) =>
          `<${body
            .replace(
              /\s+(?:data-(?:authored|slate|editor(?!-html-|-keep-with-next\b))[a-z0-9-]*)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s/>]+))?/gi,
              ''
            )
            .replace(/\s+class="editor-(?:heading|paragraph)"/g, '')}>`
      );

export const collectAnchorRefs = (
  nodes: readonly Descendant[]
): Set<string> => {
  const refs = new Set<string>();
  const scan = (list: readonly Descendant[]) => {
    for (const n of list) {
      if (!isElementNode(n)) continue;
      if (
        (n.type === 'link' || n.type === 'a') &&
        isString(n.url) &&
        n.url.startsWith('#') &&
        n.url.length > 1
      ) {
        const frag = n.url.slice(1);
        refs.add(frag);
        try {
          refs.add(decodeURIComponent(frag));
        } catch {
          /* ignore */
        }
      }
      scan(n.children);
    }
  };
  scan(nodes);
  return refs;
};

export const wrapLeafMarks = (
  node: TextNode,
  inner: string,
  clip: boolean,
  codecs: ResolvedCodecs | null,
  known: ReadonlySet<string> | undefined,
  onUnsafe: (r: HtmlUnsafeRemoval) => void,
  onUnmapped?: (key: string) => void
): string => {
  let out = inner;
  const rec = node as Record<string, unknown>;
  const done = new Set<string>();
  for (const mc of codecs?.all ?? []) {
    if (
      mc.kind !== 'm' ||
      !mc.encode ||
      rec[mc.propKey] === undefined ||
      rec[mc.propKey] === false
    ) {
      continue;
    }
    try {
      const enc = mc.encode({
        content: CONTENT_SYM,
        leaf: node,
        mark: mc.propKey,
        node: rec,
        pluginState: mc.pluginState,
        preserve: NOOP,
        value: rec[mc.propKey],
      });
      if (enc) {
        out = renderDesc(enc, out, { defaultTag: 'span', onUnsafe });
        done.add(mc.propKey);
      }
    } catch {
      /* ignore */
    }
  }
  const st = STYLE_MARKS.flatMap(([k, css]) => {
    if (done.has(k)) return [];
    const v = rec[k];
    const cv =
      k === 'fontSize' && typeof v === 'number'
        ? `${v}px`
        : isString(v)
          ? v
          : '';
    if (cv && (!known || known.has(k) || clip) && !isUnsafeCssValue(cv)) {
      done.add(k);
      return out.includes(`${css}:`) ? [] : [`${css}: ${cv}`];
    }
    return [];
  });
  if (st.length) {
    out = `<span style="${escapeHtmlAttr(st.join('; '))}">${out}</span>`;
  }
  for (const [k, t] of [...LEAF_MARK_TAGS, ['kbd', 'kbd']] as const) {
    if (!done.has(k) && rec[k]) {
      done.add(k);
      out = `<${t}>${out}</${t}>`;
    }
  }
  if (!done.has('script') && (node.script === 'sub' || node.script === 'sup')) {
    done.add('script');
    out = `<${node.script}>${out}</${node.script}>`;
  }
  if (onUnmapped) {
    for (const [k, v] of Object.entries(rec)) {
      if (
        k === 'text' ||
        v == null ||
        v === false ||
        done.has(k) ||
        /^(?:comment|suggestion|authored)(?:_|$)/.test(k)
      ) {
        continue;
      }
      onUnmapped(k);
    }
  }
  return out;
};

export const encodeTextLeaf = (
  node: TextNode,
  clip: boolean,
  pre: boolean,
  codecs: ResolvedCodecs | null,
  known: ReadonlySet<string> | undefined,
  onUnsafe: (r: HtmlUnsafeRemoval) => void,
  onUnmapped?: (key: string) => void
): string => {
  const txt = clip ? node.text.replaceAll('\uFEFF', '') : node.text;
  const escaped = pre
    ? escapeHtmlText(txt)
    : escapeHtmlText(txt).replaceAll(/\r\n?|\n/g, '<br>');
  return wrapLeafMarks(
    node,
    escaped,
    clip,
    codecs,
    known,
    onUnsafe,
    onUnmapped
  );
};

export const encodeBlockExtra = (
  node: ElementNode,
  known: ReadonlySet<string> | undefined,
  codecs: ResolvedCodecs | null
): Record<string, boolean | string | undefined> => {
  const rec = node as Record<string, unknown>;
  const extra: Record<string, boolean | string | undefined> = {};
  const bs: string[] = [];
  if (!known || known.has('lineHeight')) {
    if (typeof node.lineHeight === 'number') {
      bs.push(`line-height: ${node.lineHeight}`);
    }
    for (const [k, s, suf] of [
      ['spaceBefore', 'top', 'before'],
      ['spaceAfter', 'bottom', 'after'],
    ] as const) {
      if (typeof node[k] === 'number') {
        bs.push(`margin-${s}: ${node[k]}px`);
        extra[`${A}space-${suf}`] = String(node[k]);
      }
    }
  }
  if (
    (!known || known.has('textAlign')) &&
    isString(node.textAlign) &&
    !isUnsafeCssValue(node.textAlign)
  ) {
    bs.push(`text-align: ${node.textAlign}`);
  }
  if (known?.has('pageFlow') && typeof node.keepWithNext === 'boolean') {
    extra['data-editor-keep-with-next'] = String(node.keepWithNext);
    if (node.keepWithNext) bs.push('break-after: avoid');
  }
  if (known?.has('bookmark') && isString(node.bookmark)) {
    extra['data-bookmark'] = node.bookmark;
    extra.id = node.bookmark;
  }
  if (known) {
    const ps = encodeParagraphStyle(node, known);
    bs.push(...ps.declarations);
    if (ps.between) {
      extra[`${A}paragraph-border-between`] = 'true';
      extra[`${A}paragraph-border-stroke`] = ps.stroke;
    }
  }
  if (bs.length) extra.style = bs.join('; ');
  for (const pc of codecs?.all ?? []) {
    if (pc.kind !== 'p' || !pc.encode || rec[pc.propKey] === undefined) {
      continue;
    }
    try {
      const attrs = (
        pc.encode({
          node: rec,
          pluginState: pc.pluginState,
          preserve: NOOP,
          value: rec[pc.propKey],
        }) as { attributes?: Record<string, unknown> } | undefined
      )?.attributes;
      for (const [k, v] of Object.entries(attrs ?? {})) {
        if (k.toLowerCase() === 'style' && isString(v)) {
          const s = sanitizeStyleString(v);
          if (s) extra.style = extra.style ? `${extra.style}; ${s}` : s;
        } else if (typeof v === 'string' || typeof v === 'boolean') {
          extra[k] = v;
        }
      }
    } catch {
      /* ignore */
    }
  }
  return extra;
};
