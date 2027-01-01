import {
  dataTransferFormatFacet,
  defineFacet,
  definePlugin,
  draw,
  editorOf,
  injectFacet,
  isTextNode,
  type Json,
  type NodeJSON,
  provide,
  schemaFacet,
  type Slice,
} from '../core';
import { getOrInit, isObj, isString } from '../core/plugin-utils';
import { DEFAULT_TEXT_PARSE_LIMITS } from '../interchange/conversion-laws';
import {
  decideLinkInput,
  isSafeRasterDataImageUrl,
  schemeOf,
} from '../interchange/url-policy';
import { isPlainListLevels } from './engine/list';
import {
  elementView,
  createStyleReader,
  GRID,
  HEADING,
  isRawSpace,
  MARK_TAGS,
  type HtmlCodecLoss,
} from './engine/read';
import {
  isUnsafeStyleAttr,
  LEAF_MARK_TAGS,
  SAFE_HTML_TAGS,
} from './engine/spec';
import { htmlStyleCodec } from './engine/style';
import {
  attrName,
  type Border,
  tableLayout,
  SIDES,
  TABLE_LOOKS,
  type createWidthSolver,
} from './lists-tables';
import { htmlSlice } from './plugin-slice';
import { liveState, codecsFor, type HtmlCodecs } from './registry';

type Props = Record<string, Json>;
export type Enhance = {
  prepare(
    root: Element,
    source: string,
    data?: ReadonlyMap<string, string>
  ): boolean;
  widths: typeof createWidthSolver;
};
export const preparePaste =
  /*#__PURE__*/
  defineFacet<Enhance>('html.preparePaste');
const blocks =
  /^(?:body|div|section|article|address|header|footer|main|aside|figure|figcaption|nav|dl|dd|dt|caption|form|li|tr|td|th|summary|p|h[1-6]|pre|blockquote)$/;

const skip =
  /^(?:script|style|object|title|head|template|base|link|meta|embed|input|svg|annotation(?:-xml)?)$/;
const tags: Record<string, string> = {
  p: 'paragraph',
  li: 'paragraph',
  blockquote: 'blockquote',
  pre: 'codeBlock',
  hr: 'horizontalRule',
  img: 'image',
  a: 'link',
  table: 'table',
  tr: 'tableRow',
  td: 'tableCell',
  th: 'tableCell',
  details: 'details',
  summary: 'summary',
};
const empty = (): NodeJSON[] => [{ text: '' }];
const paragraph = (children: NodeJSON[]): NodeJSON => ({
  type: 'paragraph',
  children: children.length ? children : empty(),
});
const noop = () => {};
const integer = (s?: string | null) =>
  s && /^\d{1,7}$/.test(s) ? Number(s) : 0;
const headingLevel = (value: unknown) =>
  typeof value === 'number' && value >= 1 && value <= 6 ? Math.floor(value) : 0;
type List = {
  id: string;
  style?: string;
  levels: string | null;
  indent: number;
  listType: string;
  start: number;
};
type Link = { url: string; type: string; target?: string; rel?: string };
const own = 'data-editor-html-';

const web = ['http', 'https'];
function clipboardAttr(
  tag: string,
  key: string,
  value: string,
  upload = false
): string | undefined {
  const name = key.toLowerCase();
  if (
    /^(?:on.*|action|formaction|srcdoc|srcset|xlink:href|altimg|definitionurl)$/.test(
      name
    )
  ) {
    return undefined;
  }
  if (
    name === 'style' &&
    (/\\|\/\*|src\s*\(/i.test(value) || isUnsafeStyleAttr(value))
  ) {
    return undefined;
  }
  if (!/^(?:href|src|poster)$/.test(name)) return value;
  const url = value.trim();
  if (
    (tag === 'img' || name === 'poster') &&
    (isSafeRasterDataImageUrl(url) ||
      (upload && /^blob:(?:null|https?:\/\/[^\s/]+)\/[^\s]+$/i.test(url)))
  ) {
    return url;
  }
  if (tag === 'iframe' && !/^https?:\/\//i.test(url)) return undefined;
  if (
    decideLinkInput(
      url,
      name === 'href' ? [...web, 'mailto', 'tel', 'sms', 'ftp'] : web
    ).ok
  ) {
    return url;
  }
  return undefined;
}

export function readStream(
  root: Element,
  codecs: HtmlCodecs,
  source: string,
  roots: Record<string, NodeJSON[]>,
  state: (key: string) => unknown,
  keep = false,
  extra?: Omit<Enhance, 'prepare'>,
  report?: (
    el: Element,
    owner: string,
    kind: 'style' | 'attribute' | 'element',
    loss?: HtmlCodecLoss
  ) => void,
  check?: (
    el: Element,
    claimed: readonly string[],
    li: boolean,
    custom: boolean
  ) => void
) {
  const { schema, known } = codecs;

  const cssOf = createStyleReader();
  const output: NodeJSON[] = [];
  let serial = 0;
  let pending = false;
  const ids = new Map<string, string>();
  const fresh = (kind: string) => {
    serial += 1;
    return kind + serial;
  };
  const listId = (id?: string | null, parent?: List) =>
    id
      ? getOrInit(ids, id, () => fresh('list'))
      : (parent?.id ?? fresh('list'));
  let line: NodeJSON[] = [];
  let spaces = keep;
  let link: Link | undefined;
  const docs = /docs-internal-guid/i.test(source);
  const decodeStyle = htmlStyleCodec.reader(source, codecs, extra, report);
  let count = 0;
  const startsLine = () =>
    !line.length || (line.at(-1)?.text as string | undefined)?.endsWith('\n');
  const takeLine = () => {
    const result = line;
    line = [];
    pending = false;
    return result;
  };
  function flush() {
    const children = takeLine();
    if (children.length) output.push(paragraph(children));
  }
  function separate() {
    if (pending) {
      pending = false;
      append({ text: ' ' });
    }
  }
  function append(n: NodeJSON) {
    separate();
    let target = line;
    if (link) {
      const prev = line.at(-1);
      if (prev?.type === link.type && prev.url === link.url) {
        target = prev.children as NodeJSON[];
      } else {
        target = [];
        if (prev?.type) line.push({ text: '' });
        line.push({ ...link, children: target });
      }
    }
    const prev = target.at(-1);
    if (prev && isTextNode(n) && isTextNode(prev)) {
      const text =
        !spaces && prev.text.endsWith(' ') ? n.text.replace(/^ /, '') : n.text;
      if (!text) return;
      const keys = Object.keys(n);
      if (
        keys.length === Object.keys(prev).length &&
        keys.every((k) => k === 'text' || prev[k] === n[k])
      ) {
        target[target.length - 1] = { ...prev, text: prev.text + text };
      } else target.push({ ...n, text });
    } else {
      if (n.type && prev?.type) target.push({ text: '' });
      target.push(n);
    }
  }
  function visit(
    parent: Node,
    depth: number,
    outerMarks: Props,
    list?: List,
    pre = false,
    table?: ReturnType<typeof tableLayout>
  ) {
    const parentName = parent.nodeName.toLowerCase();
    const grid = GRID.test(parentName);
    for (let node = parent.firstChild; node; node = node.nextSibling) {
      count += 1;
      if (
        depth > DEFAULT_TEXT_PARSE_LIMITS.maxDepth ||
        count > DEFAULT_TEXT_PARSE_LIMITS.maxNodes
      ) {
        throw new RangeError('HTML limit');
      }
      if (node.nodeType === 3) {
        const raw = node.nodeValue ?? '';
        if (grid && !raw.trim()) continue;
        if (pre || spaces) append({ text: raw, ...outerMarks });
        else {
          let end = raw.length;
          while (end && /[\t\n\r ]/.test(raw[end - 1])) end -= 1;
          const trim = /[\n\r]/.test(raw.slice(end));
          let text = raw
            .slice(0, trim ? end : undefined)
            .replace(/[\t\n\r ]+/g, ' ');
          if (startsLine()) text = text.replace(/^ /, '');
          if (text) {
            append({
              text: report ? text : text.replaceAll('\u00A0', ' '),
              ...outerMarks,
            });
          }
          if (trim && !startsLine()) pending = true;
        }
        continue;
      }
      if (node.nodeType !== 1) continue;
      const el = node as Element;
      const tag = el.localName.toLowerCase();
      if (
        skip.test(tag) ||
        el.hasAttribute('data-editor-prevent-deserialization')
      ) {
        continue;
      }
      if (pre && tag !== 'br') {
        if ((tag === 'div' || tag === 'tr') && !startsLine()) {
          append({ text: '\n' });
        }
        visit(el, depth + 1, outerMarks, list, true);
        continue;
      }
      if (tag === 'br') {
        if (el.getAttribute('style')?.includes('page-break-')) continue;
        if (
          docs &&
          !line.length &&
          !/^(?:p|h[1-6]|li|td|th)$/.test(parentName)
        ) {
          output.push(paragraph(empty()));
          continue;
        }
        if (!spaces && !pre && blocks.test(parentName)) {
          let hasAfter = false;
          for (let s = el.nextSibling; s; s = s.nextSibling) {
            if (
              s.nodeType === 1 ||
              (s.nodeType === 3 && /[^\t\n\r ]/.test(s.nodeValue ?? ''))
            ) {
              hasAfter = true;
              break;
            }
          }
          if (!hasAfter) continue;
        }
        append({ text: '\n', ...outerMarks });
        continue;
      }
      const attr = (name: string) => el.getAttribute(name);
      const read = (name: string) => attr(own + name);
      if (tag === 'span' && !el.firstChild && read('empty') !== null) {
        append({ text: '', ...outerMarks });
        continue;
      }
      const level = HEADING.test(tag) ? Number(tag[1]) : 0;
      const css = cssOf(el);
      const cell = tag === 'th' || tag === 'td';
      const marks = { ...outerMarks };
      const set = (name: string, value: Json) => {
        if (schema && !schema.marks.has(name)) return;
        if (value === false || value === null) delete marks[name];
        else marks[name] = value;
      };
      const semantic = MARK_TAGS.get(tag);
      if (
        semantic &&
        !(docs && tag === 'b' && attr('id')?.startsWith('docs-internal-guid'))
      ) {
        set(semantic, true);
      }
      const family = css['font-family'] ?? '';
      if (attr('style')) {
        if (/^['"]?(?:consolas|courier new|monospace)\b/i.test(family)) {
          set('code', true);
        }
        if (/\bbold\b/i.test(family)) set('bold', true);
        const weight = css['font-weight'];
        if (weight) set('bold', /^(bold(er)?|[6-9]00)$/.test(weight));
        const font = css['font-style'];
        if (font) set('italic', /^(italic|oblique)$/.test(font));
        const dec = css['text-decoration'] ?? css['text-decoration-line'];
        if (dec) {
          set('underline', dec.includes('underline'));
          set('strikethrough', dec.includes('line-through'));
        }
      }
      let type: string | undefined = level
        ? 'heading'
        : Object.hasOwn(tags, tag)
          ? tags[tag]
          : undefined;
      const props: Props = {};
      let custom: boolean | null = false;
      const claimed: string[] = [];
      let creates = false;
      let continuation;

      const decoded: string[] = [];
      for (const { key, mark, rule, match, property, plugin } of codecs.readers(
        tag
      )) {
        if (
          (mark || property ? decoded.includes(key) : custom) ||
          !match.matches({ get: attr, css: () => css })
        ) {
          continue;
        }
        const beforeClaims = claimed.length;
        const value = rule.decode?.({
          decodeInline: (child: Element) => {
            const outer = { line, pending, link };
            const at = output.length;
            line = [];
            pending = false;
            link = undefined;
            visit(child, depth + 1, marks);
            const children =
              output.length === at
                ? line
                : output
                    .splice(at)
                    .flatMap((n) => n.children ?? [])
                    .concat(line);
            ({ line, pending, link } = outer);
            return children;
          },
          element: elementView(el),
          pluginState: state(plugin),
          tag,
          html: source,
          preserve: (...keys: string[]) => claimed.push(...keys),
          report: (loss: HtmlCodecLoss) => report?.(el, key, loss.kind, loss),
        });
        if (value == null) {
          claimed.length = beforeClaims;
          if (value === null && !mark && !property) {
            custom = null;
            break;
          }
          continue;
        }

        if (mark || property) decoded.push(key);
        if (property) {
          if (
            el.firstElementChild &&
            blocks.test(el.firstElementChild.localName) &&
            !match.tags
          ) {
            report?.(el, key, 'style');
          } else props[key] = value as Json;
        } else if (mark) {
          set(key, value as Json);
        } else {
          const { contentRoots, ...rest } = value as Props & {
            contentRoots?: Record<string, Element>;
          };
          Object.assign(props, rest);
          creates = !!rule.createsElement;
          ({ continuation } = rule);
          type = isString(props.type)
            ? props.type
            : creates
              ? 'paragraph'
              : key;
          if (contentRoots) {
            const children: Record<string, string> = {};
            for (const [slot, container] of Object.entries(contentRoots)) {
              const place = container.closest('*');
              if (!place) continue;
              flush();
              const at = output.length;
              visit(place, depth + 1, {});
              flush();
              const id = fresh('root');
              roots[id] = output.splice(at);
              children[slot] = id;
              if (place === el) place.replaceChildren();
              else place.remove();
            }
            props.childRoots = children;
          }
          custom = true;
        }
      }
      if (custom === null) continue;
      if (
        !custom &&
        tag === 'div' &&
        (attr('data-indent') || css['text-align'] || css['line-height'])
      ) {
        type = 'paragraph';
      }
      if (
        !custom &&
        tag === 'p' &&
        (/\bSourceCode\b/i.test(attr('class') ?? '') ||
          /consolas/i.test(family))
      ) {
        type = 'codeBlock';
      }
      if (table) {
        if (!table.visit(el, tag, css, props)) continue;
      } else if (cell) type = 'paragraph';
      else if (tag === 'tr') type = undefined;
      const spec = type ? schema?.nodes.get(type) : undefined;
      if (schema && !spec && type && type !== 'paragraph') {
        if (
          (tag !== 'a' || attr('href')) &&
          (tag !== 'table' || el.firstChild) &&
          !/^(img|iframe|video|audio)$/.test(tag)
        ) {
          report?.(el, type, 'element');
        }
        type = undefined;
      }
      const kind = read('list-type');
      const li = (tag === 'li' || !!kind) && (!schema || known.has('list'));
      check?.(el, claimed, li, custom);
      decodeStyle(
        el,
        cell ? undefined : type,
        css,
        props,
        cell
          ? (k, v) => {
              if (k !== 'backgroundColor') set(k, v);
            }
          : set,
        read
      );
      const bookmark = attr('data-bookmark');
      if (bookmark && known.has('bookmark')) props.bookmark = bookmark;
      if (type && el.hasAttributes()) {
        const units: Record<string, number> = {
          cm: 96 / 2.54,
          em: 16,
          in: 96,
          mm: 96 / 25.4,
          pt: 4 / 3,
          px: 1,
          rem: 16,
        };
        const px = (s = '') => {
          const m = /^(-?[\d.]+)(px|pt|in|cm|mm|r?em)?$/i.exec(s.trim());
          return m
            ? Number(m[1]) * (units[(m[2] ?? 'px').toLowerCase()] ?? 1)
            : 0;
        };
        const left = px(
          css['margin-inline-start'] ??
            (props.wrap === 'right' ? undefined : css['margin-left'])
        );
        if (type === 'table') {
          if (left > 0) props.marginLeft = left;
        } else if (known.has('indent') && !li) {
          const n =
            integer(read('indent') ?? attr('data-indent')) ||
            Math.round(left / codecs.indent.offset);
          const start = Number(read('indent-start'));
          if (start > 0) props.indentStart = start;
          else if (n > 0) props.indent = Math.min(n, codecs.indent.indentMax);
          const end = px(
            css['margin-inline-end'] ??
              (props.wrap === 'left' ? undefined : css['margin-right'])
          );
          if (end > 0) props.indentEnd = end;
          const first = px(css['text-indent']);
          if (first) props.firstLineIndent = first;
        }
      }
      const supplied = Array.isArray(props.children)
        ? props.children
        : undefined;
      if (custom && type && (supplied || spec?.void)) {
        const n = {
          ...props,
          type,
          children:
            spec?.inline && spec.void
              ? [{ text: '', ...marks }]
              : supplied?.length
                ? supplied
                : empty(),
        };
        if (spec?.inline) append(n);
        else {
          flush();
          output.push(n);
        }
        continue;
      }
      if (!custom && /^(img|iframe|video|audio)$/.test(tag)) {
        if (tag === 'iframe' && !attr('src') && known.has('mediaEmbed')) {
          visit(el, depth + 1, marks);
        }
        const alt = tag === 'img' && attr('alt');
        if (alt) append({ text: alt, ...marks });
        continue;
      }
      if (!custom && tag === 'a') {
        const href = attr('href');
        const outer = link;
        const schemes = (
          state('link') as { allowedSchemes?: string[] } | undefined
        )?.allowedSchemes;
        const scheme = href && schemeOf(href);
        if (scheme && schemes && !schemes.includes(scheme)) {
          report?.(el, 'link', 'attribute');
          type = undefined;
        }
        separate();
        if (type && href) {
          link = { type, url: href };
          for (const k of ['target', 'rel'] as const) {
            const value = attr(k);
            if (value) link[k] = value;
          }
        }
        visit(el, depth + 1, marks, list);
        link = outer;
        continue;
      }
      if (tag === 'ul' || tag === 'ol') {
        flush();
        const id = read('list-id');
        visit(el, depth + 1, marks, {
          style: css['list-style-type'],
          levels: read('list-levels'),
          id: listId(id, list),
          indent: (list?.indent ?? 0) + 1,
          listType: tag === 'ol' ? 'numbered' : 'bulleted',
          start: id ? 0 : integer(attr('start')),
        });
        flush();
        continue;
      }
      if (!custom && level) props.level = level;

      if (li) {
        const checkbox = el.querySelector('input[type="checkbox"]');
        const box = read('checked') ?? attr('data-checked');
        const checked =
          box !== null
            ? box === 'true'
            : checkbox?.closest('li') === el
              ? checkbox.hasAttribute('checked')
              : undefined;

        const id = read('list-id');
        props.indent =
          integer(read('indent') ?? attr('aria-level')) || list?.indent || 1;
        props.listType =
          checked !== undefined
            ? 'task'
            : (kind ?? list?.listType ?? 'bulleted');
        if (checked !== undefined) props.checked = checked;
        const start = read('list-start') ?? attr('value');
        if (start !== null) props.listStart = integer(start);
        else if (list?.start && list.start !== 1 && !id) {
          props.listStart = list.start;
        }
        if (list) list.start = 0;
        props.listId = listId(id, list);
        const style = css['list-style-type'] ?? list?.style;
        const marker =
          read('list-style') ??
          (!kind && !/^(disc|decimal|none)$/.test(style ?? '') && style);
        if (marker) props.listStyle = marker;
        const levels = read('list-levels') ?? list?.levels;
        if (levels) {
          try {
            const parsed: unknown = JSON.parse(levels);
            if (isPlainListLevels(parsed)) props.listLevels = parsed;
          } catch {
            report?.(el, 'listLevels', 'attribute');
          }
        }
        const restart = read('list-restart');
        if (restart) props.listRestart = integer(restart);
      }
      if (type === 'codeBlock') {
        const lang =
          read('language') ??
          /language-([^\s]+)/.exec(
            `${el.querySelector('code')?.getAttribute('class') ?? ''} ${attr('class')}`
          )?.[1];
        if (lang) props.language = lang;
        const meta = read('code-meta');
        if (meta) props.meta = meta;
      }
      const block = !spec?.inline && (type || blocks.test(tag));
      if (block) flush();
      const previous = spaces;
      spaces = isRawSpace(css, spaces || tag === 'code');
      const layout =
        type === 'table'
          ? tableLayout(props, read, extra?.widths())
          : undefined;
      const start = output.length;
      const pos = line.length;
      const code = type === 'codeBlock';
      const title =
        type === 'summary' &&
        el.firstChild === el.lastChild &&
        el.firstElementChild;
      const heading = title && HEADING.test(title.localName) && title;
      if (heading) props.level = Number(heading.localName[1]);
      visit(
        heading || el,
        depth + 1,
        code ? {} : marks,
        list,
        code,
        layout ?? (cell ? undefined : table)
      );
      layout?.finish();
      spaces = previous;
      if (!type) {
        if (block) flush();
        continue;
      }
      let children: NodeJSON[];
      if (spec?.inline) children = line.splice(pos);
      else if (
        /^(?:table(?:Row|Cell)?|blockquote|details)$/.test(type) ||
        (spec?.content && !/\b(?:inline|text)\b/.test(spec.content))
      ) {
        flush();
        children = output.splice(start);
        if (layout || type === 'tableRow') {
          const wanted = layout ? 'tableRow' : 'tableCell';
          children = children.filter((n) => {
            if (n.type === wanted) return true;
            if (layout) output.push(n);
            return false;
          });
          if (!children.length) continue;
        } else if (!children.length) children = [paragraph(empty())];
      } else if (output.length > start) {
        flush();
        if (li || creates) {
          const first = output[start];
          const decorated = { ...first, ...props };
          if (!first.listType && !schema?.invalid(schema, decorated).length) {
            output[start] = decorated;
          } else if (first.listType || creates) {
            output.splice(start, 0, { ...props, type, children: empty() });
          } else report?.(el, 'list', 'element');
          for (let i = start + 1; i < output.length; i++) {
            const later = output[i];
            const patch =
              continuation?.({
                block: later,
                element: elementView(el),
                preserve: noop,
              }) ??
              (li &&
                later.type === 'paragraph' &&
                !later.listType && { indent: Number(props.indent) + 1 });
            if (patch) output[i] = { ...later, ...patch };
          }
        }
        continue;
      } else {
        children = takeLine();
      }
      const n = {
        ...props,
        type,
        children: children.length ? children : empty(),
      };
      if (spec?.inline) append(n);
      else output.push(n);
    }
  }
  visit(root, 1, {});
  if (output.length) flush();
  return output.length ? output : line;
}
const escape = (s: string) =>
  s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
type Shape = {
  tag?: string;
  attributes?: Record<string, unknown>;
  children?: unknown;
  text?: string;
  style?: Record<string, string | number | undefined>;
};
type Attrs = Record<string, unknown>;
export const addStyle = (
  attrs: Attrs,
  style?: Record<string, string | number | undefined>
) => {
  if (!style) return;
  const css = draw({ tag: 'span', style }).attrs?.style;
  if (css) attrs.style = isString(attrs.style) ? `${attrs.style}; ${css}` : css;
};
export function writeStream(
  nodes: readonly NodeJSON[],
  codecs: HtmlCodecs,
  roots: Readonly<Record<string, readonly NodeJSON[]>> | undefined,
  state: (key: string) => unknown,
  attribute: (
    tag: string,
    k: string,
    raw: string,
    path: number[]
  ) => string | undefined,
  attributes: (
    node: Extract<NodeJSON, { type: string }>,
    preserve: (...keys: string[]) => void
  ) => Record<string, unknown>,
  raw?: (
    node: Extract<NodeJSON, { type: string }>,
    body: string
  ) => string | undefined,
  unmapped?: (
    key: string,
    path: number[],
    root: string,
    kind: 'mark' | 'element' | 'attribute'
  ) => void,
  visited = new Set<string>(),
  properties?: (
    node: Extract<NodeJSON, { type: string }>,
    says: readonly string[],
    custom: boolean,
    path: number[],
    root: string
  ) => void
) {
  let path: number[] = [];
  let root = 'main';
  const { writers } = codecs;
  const slot = Symbol('root');
  function tag(name: string, attr: Attrs, body?: string) {
    if (
      !SAFE_HTML_TAGS.has(name) &&
      !(
        name === 'iframe' &&
        attr.sandbox &&
        isString(attr.src) &&
        attribute(name, 'src', attr.src, path)
      )
    ) {
      return body ?? '';
    }
    let out = `<${name}`;
    for (const [k, v] of Object.entries(attr)) {
      if (
        !/^[a-z_][\w:.-]*$/i.test(k) ||
        /^(?:is|xmlns|contenteditable)$/i.test(k)
      ) {
        continue;
      }
      if (v !== true && !isString(v) && typeof v !== 'number') {
        continue;
      }
      const value = attribute(name, k, String(v), path);
      if (value !== undefined) {
        out += ` ${k}${v === true ? '' : `="${escape(value)}"`}`;
      }
    }
    return body == null || /^(br|col|hr|img|input|source|track|wbr)$/.test(name)
      ? `${out}>`
      : `${out}>${body}</${name}>`;
  }
  function shape(s: unknown, content: string, attrs?: Attrs): string {
    if (s === 0 || s === undefined) return content;
    if (Array.isArray(s)) return s.map((x) => shape(x, content)).join('');
    if (!isObj(s)) return '';
    const name = (s as { [slot]?: string })[slot];
    if (name && roots && Object.hasOwn(roots, name) && !visited.has(name)) {
      visited.add(name);
      const old = root;
      const prior = path;
      root = name;
      path = [];
      const html = group(roots[name]);
      path = prior;
      root = old;
      return html;
    }
    const part = s as Shape;
    if (isString(part.text)) return escape(part.text);
    const patch = { ...part.attributes, ...attrs };
    if (isString(attrs?.style) && isString(part.attributes?.style)) {
      patch.style = `${part.attributes.style}; ${attrs.style}`;
    }
    addStyle(patch, part.style);
    return tag(part.tag ?? 'span', patch, shape(part.children, content));
  }
  function marked(n: Extract<NodeJSON, { text: string }>, content: string) {
    let text = htmlStyleCodec.write(n, content, tag);
    for (const [key, value] of Object.entries(n)) {
      const codec = writers.get(key);
      if (codec?.rule.encode) {
        text = shape(
          codec.rule.encode({
            node: n,
            value,
            content: 0,
            pluginState: state(codec.plugin),
            preserve: noop,
          }),
          text
        );
      } else unmapped?.(key, path, root, 'mark');
    }
    for (const [key, name] of LEAF_MARK_TAGS) {
      if (n[key] && !writers.has(key)) text = tag(name, {}, text);
    }
    return text;
  }
  function encode(n: NodeJSON, pre: boolean, siblings: boolean): string {
    if (n.type === undefined) {
      let text = escape(n.text);
      if (pre) return text;
      text = text.replaceAll('\n', '<br>');
      if (!text && siblings) text = '<span data-editor-html-empty></span>';
      if (/ {2}|\t|^[ ]|[ ]$|\n$/m.test(n.text)) {
        text = tag('span', { style: 'white-space:pre-wrap' }, text);
      }
      return marked(n, text);
    }
    const { type } = n;
    const spec = codecs.schema?.nodes.get(type);
    const leaf =
      spec?.inline &&
      spec.void &&
      n.children.length === 1 &&
      isTextNode(n.children[0]) &&
      n.children[0];
    let body = leaf ? '' : group(n.children, type === 'codeBlock');
    const codec = writers.get(type);

    const says: string[] = [];
    const preserve = (...keys: string[]) => {
      says.push(...keys);
    };
    const attrs = attributes(n, preserve);
    for (const [key, value] of Object.entries(n)) {
      const p = writers.get(key);
      if (!p?.property) continue;
      const beforeClaims = says.length;
      const patch = p.rule.encode?.({
        node: n,
        value,
        pluginState: state(p.plugin),
        preserve,
      }) as Shape | undefined;
      if (patch && (patch.attributes || patch.style)) {
        Object.assign(attrs, patch.attributes);
        addStyle(attrs, patch.style);
        preserve(key);
      } else says.length = beforeClaims;
    }
    const custom = codec?.rule.encode?.({
      node: n,
      element: n,
      content: 0,
      preserve,
      pluginState: state(codec.plugin),
      contentRoot: (key: string) => {
        const id = n.childRoots?.[key];
        return isString(id) ? { [slot]: id } : null;
      },
    });
    const name =
      type === 'heading'
        ? `h${headingLevel(n.level) || 1}`
        : type === 'tableCell' && n.header
          ? 'th'
          : Object.keys(tags).find((k) => tags[k] === type);
    if (custom === null) {
      properties?.(n, [], true, path, root);
      return '';
    }
    if (!custom && codec?.rule.serialize && raw) return raw(n, body) ?? body;
    if (!name && !custom) {
      unmapped?.(type, path, root, 'element');
      return body;
    }
    properties?.(n, says, !!custom, path, root);
    if (custom) {
      const html = shape(custom, body, attrs);
      if (!leaf) return html;
      path.push(0);
      const wrapped = marked(leaf, html);
      path.pop();
      return wrapped;
    }

    if (type === 'link') {
      attrs.href = n.url;
      attrs.target = n.target;
      attrs.rel = n.rel;
    }

    if (type === 'codeBlock') {
      attrs[`${own}code-meta`] = n.meta;
      attrs[`${own}language`] = n.language;
      if (body.startsWith('\n')) body = tag('code', {}, body);
    }
    if (type === 'summary') {
      const level = headingLevel(n.level);
      if (level) body = tag(`h${level}`, {}, body);
    }
    if (type === 'tableCell') {
      attrs.colspan = n.colSpan;
      attrs.rowspan = n.rowSpan;
      const background = n.backgroundColor ?? n.background;
      const css: Record<string, string | undefined> = {
        backgroundColor: background as string | undefined,
        verticalAlign: n.verticalAlign as string | undefined,
      };
      const borders = n.borders as Record<string, Border> | undefined;
      if (borders) {
        for (const side of SIDES) {
          const border = borders[side];
          if (border) {
            css[`border-${side}`] =
              `${border.width ?? 1}px ${border.style ?? 'solid'} ${border.color ?? 'currentColor'}`;
          }
        }
      }
      addStyle(attrs, css);
    }
    if (type === 'tableRow' && typeof n.height === 'number') {
      addStyle(attrs, { height: `${n.height}px` });
    }
    if (type === 'table') {
      for (const key of TABLE_LOOKS) {
        const value = n[key];
        if (value) attrs[own + attrName(key)] = value === true ? 'true' : value;
      }
      body = `<tbody>${body}</tbody>`;
      const widths = n.columnWidths ?? n.colSizes;
      if (Array.isArray(widths)) {
        body = `<colgroup>${widths.map((w) => tag('col', { width: w })).join('')}</colgroup>${body}`;
      }
    }
    return tag(name ?? 'div', attrs, body);
  }
  function group(items: readonly NodeJSON[], pre = false) {
    let result = '';
    const stack: NodeJSON[] = [];
    const listTag = (n: NodeJSON | undefined) =>
      n?.listType === 'numbered' ? 'ol' : 'ul';
    function close(depth: number) {
      while (stack.length > depth) {
        result += `</li></${listTag(stack.pop())}>`;
      }
    }
    for (const [i, n] of items.entries()) {
      path.push(i);
      if (n.type && n.listType) {
        const marker = codecs.marker?.(items, n);
        const indent = Math.max(1, Number(n.indent) || 1);
        const depth = Math.min(stack.length + 1, indent);
        const prior = stack[depth - 1];
        const restart =
          prior &&
          (prior.listType !== n.listType ||
            prior.listId !== n.listId ||
            n.listStart ||
            n.listRestart);
        close(restart ? depth - 1 : depth);
        if (stack.length < depth) {
          result += tag(listTag(n), { start: marker?.ordinal ?? n.listStart });
          stack.push(n);
        } else result += '</li>';
        const attrs: Attrs = {};
        for (const key of [
          'indent',
          'listType',
          'listId',
          'listStyle',
          'listStart',
          'listRestart',
        ]) {
          attrs[own + attrName(key)] = n[key];
        }
        attrs[`${own}list-levels`] = JSON.stringify(n.listLevels);

        if (marker) {
          attrs.style = `margin-left: ${indent * codecs.indent.offset}${codecs.indent.unit}; list-style-type: ${marker.cssStyle}`;
        }
        result += tag('li', attrs);
        if (n.listType === 'task') {
          result += tag('input', {
            type: 'checkbox',
            disabled: true,
            checked: n.checked,
          });
        }
      } else close(0);
      result += encode(n, pre, items.length > 1);
      path.pop();
    }
    close(0);
    return result;
  }
  return group(nodes);
}

function decodeClipboard(
  parse: (source: string) => Element,
  source: string,
  state: import('../core').EditorState,
  data?: ReadonlyMap<string, string>
): Slice | null {
  const { maxBytes } = DEFAULT_TEXT_PARSE_LIMITS;
  if (
    source.length > maxBytes / 3 &&
    (source.length > maxBytes ||
      new TextEncoder().encode(source).length > maxBytes)
  ) {
    return null;
  }
  const roots: Record<string, NodeJSON[]> = {};
  const root = parse(source);
  const editor = editorOf(state);
  const { plugins } = editor;
  const codecs = codecsFor(plugins);
  const extra = plugins.getFacet(preparePaste)[0];
  const sanitize = () => {
    for (const form of root.querySelectorAll('form')) {
      const proto = Object.getPrototypeOf(form) as Element;
      proto.replaceWith.call(form, ...Reflect.get(proto, 'childNodes', form));
    }
    for (const el of root.querySelectorAll('*')) {
      const tag = el.localName;
      const math = el.namespaceURI?.endsWith('/MathML');
      if (
        tag !== 'input' &&
        skip.test(tag) &&
        !(math && tag === 'annotation')
      ) {
        el.remove();
        continue;
      }
      for (const name of el.getAttributeNames()) {
        const raw = el.getAttribute(name) ?? '';
        const next =
          math && /^(href|src)$/i.test(name)
            ? undefined
            : clipboardAttr(tag, name, raw, codecs.known.has('upload'));
        if (next === undefined) el.removeAttribute(name);
        else if (next !== raw) el.setAttribute(name, next);
      }
    }
  };
  const enhanced = extra?.prepare(root, source, data) ? extra : undefined;
  sanitize();
  if (codecs.all.size) {
    for (const fn of codecs.all.keys()) {
      fn({
        document: root.ownerDocument,
        has: (k) => codecs.known.has(k),
        report: noop,
      });
    }
    sanitize();
  }
  const nodes = readStream(
    root,
    codecs,
    source,
    roots,
    liveState(editor),
    false,
    enhanced
  );
  return htmlSlice(nodes, state, roots, plugins.getFacet(schemaFacet), source);
}
export const clipboardPlugin = (parse: (source: string) => Element) =>
  definePlugin({
    key: 'html',
    build: () => [
      provide(dataTransferFormatFacet, {
        type: 'text/html',
        encode: ({ value }, state) => {
          const editor = editorOf(state);
          const codecs = codecsFor(editor.plugins);
          return writeStream(
            value.children,
            codecs,
            value.roots,
            liveState(editor),
            (t, k, v) => clipboardAttr(t, k, v),
            (n) => {
              let spec: import('../core').DOMSpec = { tag: 'p' };
              for (const change of editor.plugins.getFacet(injectFacet)) {
                spec = change(n, spec);
              }
              const attrs: Attrs = { ...spec.attrs };
              htmlStyleCodec.attrs(n, attrs);
              attrs[`${own}indent-start`] = n.indentStart;
              return attrs;
            }
          );
        },
        decode(source, state, data): Slice | null {
          try {
            return decodeClipboard(parse, source, state, data);
          } catch (error) {
            if (process.env.NODE_ENV !== 'production') {
              console.warn('HTML paste failed', error);
            }
            return null;
          }
        },
      }),
    ],
  });
