import { getHtmlDocument, toTrustedHtml } from '#html-platform-source';

import {
  definePlugin,
  type Descendant,
  type DocumentValue,
  type Editor,
  EditorHtmlApiPort,
  type EditorHtmlPortApi,
  type ElementNode,
  formatFacet,
  isElementNode,
  isTextNode,
  lifecycleFacet,
  provide,
  type TextNode,
  valueGet,
} from '../core';
import { getRawSession } from '../core/commit-pipeline';
import { isUnsafeCssValue, sanitizeUrl } from '../core/render-spec';
import { escapeHtmlAttr, escapeHtmlText } from '../core/render-values';
import { editorHtmlTransfers } from '../core/transfer-formats';
import {
  assertOptionsObject,
  resolveLossPolicy,
  resolveTextParseLimits,
} from '../interchange/conversion-laws';
import { decideInterchangeUrl } from '../interchange/url-policy';
import { htmlInlineMarks } from './html-inline-style';
import { parseStyleDeclarations } from './html-parse';
import { words } from './html-scan';
import { getHtmlByteLength } from './htmlLimits.internal';
import { decideHtmlAttribute, HTML_UNSAFE_TAGS } from './htmlSafety';
import type {
  HtmlApi,
  HtmlDocumentParseResult,
  HtmlEditorParseOptions,
  HtmlEditorSerializeOptions,
  HtmlErrorDiagnostic,
  HtmlParseOptions,
  HtmlSerializeOptions,
  HtmlSerializeResult,
  HtmlSliceParseResult,
  HtmlWarningDiagnostic,
} from './types';

/** Single shared semantic block table driving both DOMParser decode and HTML serialization. */
export const SEMANTIC_BLOCK_RULES: ReadonlyArray<
  Readonly<{ tag: string; type: string; void?: true }>
> = [
  { tag: 'p', type: 'paragraph' },
  { tag: 'blockquote', type: 'blockquote' },
  { tag: 'pre', type: 'codeBlock' },
  { tag: 'hr', type: 'horizontalRule', void: true },
  { tag: 'details', type: 'details' },
  { tag: 'summary', type: 'summary' },
  { tag: 'table', type: 'table' },
  { tag: 'tr', type: 'tableRow' },
  { tag: 'td', type: 'tableCell' },
  { tag: 'th', type: 'tableCell' },
  { tag: 'img', type: 'image', void: true },
];

const MARK_TAG: Record<string, string> = {
  b: 'bold',
  code: 'code',
  del: 'strikethrough',
  em: 'italic',
  i: 'italic',
  kbd: 'kbd',
  s: 'strikethrough',
  strike: 'strikethrough',
  strong: 'bold',
  u: 'underline',
};
const MARK_ORDER = [
  ['bold', 'strong'],
  ['italic', 'em'],
  ['underline', 'u'],
  ['strikethrough', 's'],
  ['code', 'code'],
  ['kbd', 'kbd'],
] as const;
const STYLE_MARKS = [
  ['color', 'color'],
  ['backgroundColor', 'background-color'],
  ['fontSize', 'font-size'],
  ['fontFamily', 'font-family'],
] as const;
const BLOCK_BY_TAG =
  /*#__PURE__*/
  new Map(SEMANTIC_BLOCK_RULES.map((r) => [r.tag, r]));
const TAG_BY_TYPE =
  /*#__PURE__*/
  new Map(
    SEMANTIC_BLOCK_RULES.filter((r) => r.tag !== 'th').map((r) => [r.type, r])
  );
const SKIP_TAGS =
  /*#__PURE__*/
  words(
    'base embed iframe link meta noscript object script style svg template title'
  );
const LOSSLESS_TAGS =
  /*#__PURE__*/
  words('base link meta noscript script style template title');
const INLINE_TAGS =
  /*#__PURE__*/
  words('a b br code del em i kbd s span strike strong sub sup u');
const DEFAULT_KEYS =
  /*#__PURE__*/
  words(
    'backgroundColor bold code codeBlock color fontFamily fontSize heading horizontalRule image italic kbd lineHeight link list strikethrough table tableCell textAlign underline'
  );
const ALIGN_RE = /^(?:left|right|center|justify|start|end)$/;

const leaf = (text = ''): TextNode => ({ text });
const emptyPara = (): ElementNode => ({
  children: [leaf()],
  type: 'paragraph',
});
const nonEmpty = (c: Descendant[]): Descendant[] => (c.length ? c : [leaf()]);
const serStr = (nodes: readonly Descendant[]) => {
  const res = serializeBrowserHtml(nodes);
  return res.ok ? res.data : '';
};
const getParser = () => getHtmlDocument()?.defaultView?.DOMParser;

/** Parse HTML in browsers via native `DOMParser` using the shared semantic rule table. */
export function parseBrowserHtml(
  source: string,
  options?: HtmlParseOptions & {
    readonly knownKeys?: ReadonlySet<string>;
    readonly useHeadingLevel?: boolean;
  }
): HtmlDocumentParseResult {
  assertOptionsObject('HTML parse', options, true);
  const lossPolicy = resolveLossPolicy(options?.lossPolicy);
  const { maxBytes, maxDepth, maxNodes } = resolveTextParseLimits(
    'HTML',
    options?.limits
  );
  const actualBytes = getHtmlByteLength(source);
  if (actualBytes > maxBytes) {
    return {
      diagnostics: [
        {
          actual: actualBytes,
          code: 'html-limit-exceeded',
          limit: 'maxBytes',
          maximum: maxBytes,
          message: `HTML maxBytes (${actualBytes}) exceeds ${maxBytes}.`,
          severity: 'error',
        },
      ],
      ok: false,
    };
  }
  const Parser = getParser();
  if (!Parser) {
    return {
      diagnostics: [],
      document: { children: [{ children: [leaf(source)], type: 'paragraph' }] },
      ok: true,
    };
  }
  const doc = new Parser().parseFromString(
    toTrustedHtml(source, getHtmlDocument()?.defaultView),
    'text/html'
  );
  const root = doc.body ?? doc;
  if (!root) {
    return {
      diagnostics: [],
      document: { children: [emptyPara()] },
      ok: true,
    };
  }

  const knownKeys = options?.knownKeys ?? DEFAULT_KEYS;
  const useHeadingLevel = options?.useHeadingLevel ?? knownKeys.has('heading');
  const warnings: HtmlWarningDiagnostic[] = [];
  const errors: HtmlErrorDiagnostic[] = [];
  let nodeCount = 0;
  let limitHit: HtmlErrorDiagnostic | null = null;

  const recordUnsafe = (
    tag: string,
    r: {
      action: 'removed' | 'unwrapped';
      impact: 'lossless' | 'lossy';
      kind: 'attribute' | 'element' | 'style' | 'url';
      message: string;
    }
  ) => {
    const base = {
      ...r,
      code: 'html-unsafe-content' as const,
      source: { kind: 'tree' as const, path: [] as readonly number[], tag },
    };
    if (
      lossPolicy === 'reject' &&
      r.impact === 'lossy' &&
      r.action === 'removed'
    ) {
      errors.push({ ...base, severity: 'error' });
    } else warnings.push({ ...base, severity: 'warning' });
  };

  const check = (el: Element, tag: string, depth: number): boolean => {
    if (limitHit) return false;
    nodeCount += 1;
    if (depth > maxDepth || nodeCount > maxNodes) {
      const limit = depth > maxDepth ? 'maxDepth' : 'maxNodes';
      const actual = depth > maxDepth ? depth : nodeCount;
      const maximum = depth > maxDepth ? maxDepth : maxNodes;
      limitHit = {
        actual,
        code: 'html-limit-exceeded',
        limit,
        maximum,
        message: `HTML ${limit} (${actual}) exceeds ${maximum}.`,
        severity: 'error',
      };
      return false;
    }
    if (HTML_UNSAFE_TAGS.has(tag) || SKIP_TAGS.has(tag)) {
      recordUnsafe(tag, {
        action: 'removed',
        impact: LOSSLESS_TAGS.has(tag) ? 'lossless' : 'lossy',
        kind: 'element',
        message: `Removed unsafe HTML element <${tag}>.`,
      });
      return false;
    }
    for (const attr of Array.from(el.attributes)) {
      const d = decideHtmlAttribute(tag, attr.name, attr.value);
      if (d && 'removal' in d) recordUnsafe(tag, d.removal);
    }
    return true;
  };

  const blockStyle = (el: Element): Record<string, unknown> => {
    const raw = el.getAttribute('style');
    if (!raw) return {};
    const css = parseStyleDeclarations(raw);
    const props: Record<string, unknown> = {};
    const align = css['text-align']?.toLowerCase();
    if (align && ALIGN_RE.test(align) && knownKeys.has('textAlign')) {
      props.textAlign = align;
    }
    const lh = Number(css['line-height']);
    if (Number.isFinite(lh) && lh > 0 && knownKeys.has('lineHeight')) {
      props.lineHeight = lh;
    }
    return props;
  };

  const decodeInlineNodes = (
    nodes: Iterable<Node>,
    marks: Readonly<Record<string, unknown>>,
    depth: number,
    weight = 400,
    heading = 0
  ): Descendant[] => {
    const out: Descendant[] = [];
    for (const c of nodes) {
      if (limitHit) break;
      if (c.nodeType === 3) {
        if (c.nodeValue) out.push({ ...marks, text: c.nodeValue });
        continue;
      }
      if (c.nodeType !== 1) continue;
      const el = c as Element;
      const tag = el.localName;
      if (!check(el, tag, depth)) continue;
      if (tag === 'br') {
        out.push({ ...marks, text: '\n' });
        continue;
      }
      if (tag === 'a') {
        const href = sanitizeUrl(el.getAttribute('href') ?? '');
        const inner = decodeInlineNodes(
          el.childNodes,
          marks,
          depth + 1,
          weight,
          heading
        );
        if (href) {
          out.push({ children: nonEmpty(inner), type: 'link', url: href });
        } else out.push(...inner);
        continue;
      }
      if (tag === 'img') {
        const d = decideInterchangeUrl('image', el.getAttribute('src') ?? '');
        const alt = el.getAttribute('alt');
        if (!d.ok && alt) out.push({ ...marks, text: alt });
        continue;
      }
      const styled = htmlInlineMarks(
        marks,
        tag,
        MARK_TAG[tag],
        parseStyleDeclarations(el.getAttribute('style') ?? undefined),
        knownKeys,
        { heading, inherited: weight }
      );
      if (tag === 'sub' || tag === 'sup') styled.marks.script = tag;
      out.push(
        ...decodeInlineNodes(
          el.childNodes,
          styled.marks,
          depth + 1,
          styled.computed,
          heading
        )
      );
    }
    return out;
  };

  const decodeBlocks = (
    parent: Node,
    depth: number,
    listDepth = 1,
    parentListId?: string
  ): Descendant[] => {
    const out: Descendant[] = [];
    let inline: Node[] = [];
    const flush = () => {
      if (!inline.length) return;
      const kids = decodeInlineNodes(inline, {}, depth + 1);
      if (kids.some((n) => isElementNode(n) || n.text.trim())) {
        out.push({ children: nonEmpty(kids), type: 'paragraph' });
      }
      inline = [];
    };

    for (let c = parent.firstChild; c; c = c.nextSibling) {
      if (limitHit) break;
      if (c.nodeType === 3) {
        if ((c.nodeValue ?? '').trim() || inline.length) inline.push(c);
        continue;
      }
      if (c.nodeType !== 1) continue;
      const el = c as Element;
      const tag = el.localName;
      if (!check(el, tag, depth)) continue;
      if (INLINE_TAGS.has(tag)) {
        inline.push(el);
        continue;
      }
      flush();

      if (/^h[1-6]$/.test(tag)) {
        const level = Number(tag[1]);
        out.push({
          ...blockStyle(el),
          children: nonEmpty(
            decodeInlineNodes(el.childNodes, {}, depth + 1, 700, level)
          ),
          ...(useHeadingLevel ? { level, type: 'heading' } : { type: tag }),
        });
      } else if (tag === 'ul' || tag === 'ol') {
        const listId = parentListId ?? crypto.randomUUID();
        const ordered = tag === 'ol';
        const start = Number(el.getAttribute('start'));
        let first = true;
        for (let li = el.firstElementChild; li; li = li.nextElementSibling) {
          if (li.localName !== 'li') continue;
          const ind = Number(li.getAttribute('data-editor-html-indent'));
          const d = Number.isSafeInteger(ind) && ind > 0 ? ind : listDepth;
          const blocks = decodeBlocks(li, depth + 1, d + 1, listId);
          const [head, ...rest] = blocks;
          if (!head || !isElementNode(head) || head.listId) out.push(...blocks);
          else {
            out.push(
              {
                ...head,
                indent: d,
                listId,
                ...(first && ordered && Number.isSafeInteger(start) && start > 1
                  ? { listStart: start }
                  : {}),
                listType: ordered ? 'numbered' : 'bulleted',
              },
              ...rest
            );
          }
          first = false;
        }
      } else if (tag === 'pre') {
        const lang =
          el.getAttribute('data-editor-html-language') ??
          el
            .querySelector('code')
            ?.getAttribute('class')
            ?.match(/(?:^|\s)language-([^\s]+)/)?.[1] ??
          undefined;
        out.push({
          ...(lang ? { language: lang } : {}),
          children: [leaf(el.textContent ?? '')],
          type: 'codeBlock',
        });
      } else if (tag === 'img') {
        const d = decideInterchangeUrl('image', el.getAttribute('src') ?? '');
        const alt = el.getAttribute('alt');
        if (d.ok) {
          out.push({
            ...(alt ? { alt } : {}),
            children: [leaf()],
            type: 'image',
            url: d.url,
          });
        } else if (alt) out.push({ children: [leaf(alt)], type: 'paragraph' });
      } else if (tag === 'hr') {
        out.push({
          children: [leaf()],
          type: knownKeys.has('horizontalRule') ? 'horizontalRule' : 'hr',
        });
      } else if (tag === 'blockquote') {
        const inner = decodeBlocks(el, depth + 1, listDepth, parentListId);
        out.push({
          children: inner.length ? inner : [emptyPara()],
          type: 'blockquote',
        });
      } else if (tag === 'table') {
        const rows: ElementNode[] = [];
        for (const tr of el.querySelectorAll('tr')) {
          const cells: ElementNode[] = [];
          for (
            let cell = tr.firstElementChild;
            cell;
            cell = cell.nextElementSibling
          ) {
            if (cell.localName !== 'td' && cell.localName !== 'th') continue;
            const cs = Number(cell.getAttribute('colspan'));
            const rs = Number(cell.getAttribute('rowspan'));
            const body = decodeBlocks(cell, depth + 2, listDepth, parentListId);
            cells.push({
              children: body.length ? body : [emptyPara()],
              ...(cell.localName === 'th' ? { header: true } : {}),
              ...(Number.isInteger(cs) && cs > 1
                ? { colSpan: Math.min(1000, cs) }
                : {}),
              ...(Number.isInteger(rs) && rs > 1
                ? { rowSpan: Math.min(1000, rs) }
                : {}),
              type: 'tableCell',
            });
          }
          if (cells.length) rows.push({ children: cells, type: 'tableRow' });
        }
        if (rows.length) out.push({ children: rows, type: 'table' });
      } else if (tag === 'p') {
        const styled = htmlInlineMarks(
          {},
          tag,
          undefined,
          parseStyleDeclarations(el.getAttribute('style') ?? undefined),
          knownKeys,
          { heading: 0, inherited: 400 }
        );
        out.push({
          ...blockStyle(el),
          children: nonEmpty(
            decodeInlineNodes(
              el.childNodes,
              styled.marks,
              depth + 1,
              styled.computed
            )
          ),
          type: 'paragraph',
        });
      } else {
        const rule = BLOCK_BY_TAG.get(tag);
        if (rule) {
          out.push({
            ...blockStyle(el),
            children: rule.void
              ? [leaf()]
              : nonEmpty(decodeBlocks(el, depth + 1, listDepth, parentListId)),
            type: rule.type,
          });
        } else {
          out.push(...decodeBlocks(el, depth + 1, listDepth, parentListId));
        }
      }
    }
    flush();
    return out;
  };

  const children = decodeBlocks(root, 1);
  if (limitHit) return { diagnostics: [limitHit, ...warnings], ok: false };
  if (errors.length) {
    return {
      diagnostics: [errors[0], ...errors.slice(1), ...warnings],
      ok: false,
    };
  }
  return {
    diagnostics: warnings,
    document: { children: children.length ? children : [emptyPara()] },
    ok: true,
  };
}

/** Serialize Plate nodes to semantic HTML using the shared semantic rule table. */
export function serializeBrowserHtml(
  source: DocumentValue | readonly Descendant[],
  options?: HtmlSerializeOptions
): HtmlSerializeResult {
  assertOptionsObject('HTML serialize', options, true);
  resolveLossPolicy(options?.lossPolicy);
  const nodes = Array.isArray(source)
    ? (source as readonly Descendant[])
    : (source as DocumentValue).children;

  const render = (node: Descendant, pre = false): string => {
    if (isTextNode(node)) {
      let html = pre
        ? escapeHtmlText(node.text)
        : escapeHtmlText(node.text).replaceAll(/\r\n?|\n/g, '<br>');
      const rec = node as Record<string, unknown>;
      for (const [k, tag] of MARK_ORDER) {
        if (rec[k]) html = `<${tag}>${html}</${tag}>`;
      }
      if (node.script === 'sub' || node.script === 'sup') {
        html = `<${node.script}>${html}</${node.script}>`;
      }
      const styles = STYLE_MARKS.flatMap(([k, css]) =>
        typeof rec[k] === 'string' && !isUnsafeCssValue(rec[k])
          ? [`${css}: ${rec[k]}`]
          : []
      );
      return styles.length
        ? `<span style="${escapeHtmlAttr(styles.join('; '))}">${html}</span>`
        : html;
    }
    const { type } = node;
    const kids = (p = pre) => node.children.map((c) => render(c, p)).join('');
    if (type === 'link' || type === 'a') {
      const url = typeof node.url === 'string' ? sanitizeUrl(node.url) : null;
      return url ? `<a href="${escapeHtmlAttr(url)}">${kids()}</a>` : kids();
    }
    if (type === 'heading' || /^h[1-6]$/.test(type)) {
      const level =
        type === 'heading' &&
        typeof node.level === 'number' &&
        node.level >= 1 &&
        node.level <= 6
          ? Math.floor(node.level)
          : Number(type[1]) || 1;
      return `<h${level}>${kids()}</h${level}>`;
    }
    if (type === 'codeBlock') {
      const lang =
        typeof node.language === 'string' && node.language
          ? ` data-editor-html-language="${escapeHtmlAttr(node.language)}"`
          : '';
      return `<pre${lang}><code>${kids(true)}</code></pre>`;
    }
    if (type === 'image' || type === 'img') {
      const url = typeof node.url === 'string' ? sanitizeUrl(node.url) : null;
      return url
        ? `<img src="${escapeHtmlAttr(url)}"${typeof node.alt === 'string' ? ` alt="${escapeHtmlAttr(node.alt)}"` : ''}>`
        : '';
    }
    if (type === 'horizontalRule' || type === 'hr') return '<hr>';
    if (
      type === 'paragraph' &&
      (node.listType === 'bulleted' || node.listType === 'numbered')
    ) {
      const tag = node.listType === 'numbered' ? 'ol' : 'ul';
      const ind =
        typeof node.indent === 'number' && node.indent > 0
          ? ` data-editor-html-indent="${node.indent}"`
          : '';
      return `<${tag}><li${ind}>${kids()}</li></${tag}>`;
    }
    if (type === 'tableCell') {
      const tag = node.header === true ? 'th' : 'td';
      const cs =
        typeof node.colSpan === 'number' && node.colSpan > 1
          ? ` colspan="${node.colSpan}"`
          : '';
      const rs =
        typeof node.rowSpan === 'number' && node.rowSpan > 1
          ? ` rowspan="${node.rowSpan}"`
          : '';
      return `<${tag}${cs}${rs}>${kids()}</${tag}>`;
    }
    const tag = TAG_BY_TYPE.get(type)?.tag ?? 'div';
    const styles: string[] = [];
    if (typeof node.textAlign === 'string' && ALIGN_RE.test(node.textAlign)) {
      styles.push(`text-align: ${node.textAlign}`);
    }
    if (
      typeof node.lineHeight === 'number' &&
      Number.isFinite(node.lineHeight) &&
      node.lineHeight > 0
    ) {
      styles.push(`line-height: ${node.lineHeight}`);
    }
    return `<${tag}${styles.length ? ` style="${escapeHtmlAttr(styles.join('; '))}"` : ''}>${kids()}</${tag}>`;
  };
  return {
    data: nodes.map((n) => render(n)).join(''),
    diagnostics: [],
    ok: true,
  };
}

function createBrowserHtmlApi(editor: Editor): HtmlApi {
  const knownKeys = editor.state.plugins.pluginKeys;
  const useHeadingLevel =
    editor.state.schema.nodes.has('heading') &&
    !editor.state.schema.nodes.has('h1');
  const parse = (source: string, options?: HtmlEditorParseOptions) =>
    parseBrowserHtml(source, { ...options, knownKeys, useHeadingLevel });
  return {
    deserialize: (html) => {
      const res = parse(html, { lossPolicy: 'allow' });
      return res.ok ? [...res.document.children] : [emptyPara()];
    },
    parse,
    parseDocument: parse,
    parseSlice: (source, options): HtmlSliceParseResult => {
      const res = parse(source, options);
      return res.ok
        ? {
            diagnostics: res.diagnostics,
            ok: true,
            slice: { content: res.document.children, openEnd: 0, openStart: 0 },
          }
        : { diagnostics: res.diagnostics, ok: false };
    },
    serialize: (sourceOrOptions) => {
      const isDirect =
        sourceOrOptions != null &&
        (Array.isArray(sourceOrOptions) ||
          (typeof sourceOrOptions === 'object' &&
            'children' in sourceOrOptions));
      const opts = isDirect
        ? undefined
        : (sourceOrOptions as HtmlEditorSerializeOptions | undefined);
      const target = isDirect
        ? (sourceOrOptions as DocumentValue | readonly Descendant[])
        : (opts?.document ?? valueGet(editor));
      return serializeBrowserHtml(target, opts);
    },
  };
}

/** Lean browser-native `DOMParser` HTML plugin (~6.5 KiB gz increment over rich-base). */
export const BrowserHtmlPlugin =
  /*#__PURE__*/
  definePlugin({
    build: () => [
      provide(formatFacet, {
        codec: {
          deserialize: (input: unknown) => {
            if (typeof input !== 'string') return [];
            const res = parseBrowserHtml(input, { lossPolicy: 'allow' });
            return res.ok ? res.document.children : [];
          },
          serialize: (node: unknown) =>
            serStr(
              Array.isArray(node)
                ? (node as Descendant[])
                : [node as Descendant]
            ),
        },
        format: 'html',
        key: 'browserHtml',
      }),
      provide(lifecycleFacet, {
        key: 'browserHtml',
        mount: ({ editor }) => {
          const rawApi = createBrowserHtmlApi(editor);
          const api = Object.freeze(rawApi) as unknown as EditorHtmlPortApi;
          const ownsPort = !editor.getPort(EditorHtmlApiPort);
          if (ownsPort) {
            (
              getRawSession(editor) as
                | import('../core').InternalSession
                | undefined
            )?.replacePort(EditorHtmlApiPort, api);
          }
          const ownsTransfer = !editorHtmlTransfers.has(editor);
          if (ownsTransfer) {
            editorHtmlTransfers.set(editor, {
              decode: (html) => {
                const res = rawApi.parseSlice(html, { lossPolicy: 'allow' });
                return res.ok ? res.slice : null;
              },
              encode: serStr,
              parse: (html) => rawApi.deserialize(html),
              serialize: serStr,
            });
          }
          return () => {
            if (ownsTransfer) editorHtmlTransfers.delete(editor);
          };
        },
      }),
    ],
    key: 'browserHtml',
  });
