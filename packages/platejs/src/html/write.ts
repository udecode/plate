import * as C from '../core';
import { isObj, isString } from '../core/plugin-utils';
import { nodePlainText } from '../interchange/json-helpers';
import {
  decideHtmlAttribute,
  type HtmlUnsafeRemoval,
} from '../interchange/markup-policy';
import { resolveIndentOptions } from './engine/list';
import * as RS from './engine/spec';
import * as EW from './engine/write';
import {
  createMarkerReader,
  OWN,
  readPlacement,
  tableShapeOf,
  writeListItem,
} from './lists-tables';
import { decideSafeUrl, unsafeContentDiagnostic } from './policy';
import { createStateReader, type HtmlCodec, type HtmlCodecs } from './registry';
import type { HtmlLoss } from './rules';
import { encodeParagraphStyle, parseStyleDeclarations } from './style';
import type { HtmlDiagnostic } from './types';

type Path = readonly number[];

type Place = 'block' | 'code' | 'line';
type Content = Readonly<{ html: string; isFragile: boolean }>;

const CONTENT = Symbol('html.content');
class RootContent {
  readonly html: string;
  constructor(html: string) {
    this.html = html;
  }
}
const NO_LOOK: EW.HtmlLook = { attributes: {}, css: {} };
const MARK_TAGS = [...RS.LEAF_MARK_TAGS, ['kbd', 'kbd']] as const;
const STYLE_MARKS = [
  ['color', 'color'],
  ['backgroundColor', 'background-color'],
  ['fontSize', 'font-size'],
  ['fontFamily', 'font-family'],
] as const;
const SPACES = [
  ['spaceBefore', 'margin-top', 'space-before'],
  ['spaceAfter', 'margin-bottom', 'space-after'],
] as const;
const SILENT =
  /^(?:children|childRoots|id|text|type)$|^(?:authored|comment|suggestion)(?:_|$)/;
const PLAIN_TAG = /^(?:blockquote|details|hr|p|table)$/;
const OWN_NAME = /^data-(?:bookmark$|editor-(?:html-|keep-with-next$))/i;
const PAGE_NAME = /^data-(?:authored|slate|editor(?!-html-|-keep-with-next$))/i;

const isCode = ({ type }: C.ElementNode) => /^code[-_]?block$/i.test(type);
const isImage = ({ type }: C.ElementNode) => type === 'image' || type === 'img';
const isLink = ({ type }: C.ElementNode) => type === 'link' || type === 'a';
const levelOf = (v: unknown) =>
  typeof v === 'number' && v >= 1 && v <= 6 ? Math.floor(v) : 0;
const nonEmpty = (v: unknown) => (isString(v) && v ? v : undefined);
const hasNames = (r: object) => Object.keys(r).length > 0;

const contentIn = (g: unknown, c: string): string =>
  g === CONTENT
    ? c
    : g instanceof RootContent
      ? g.html
      : Array.isArray(g)
        ? g.map((p) => contentIn(p, c)).join('')
        : isObj(g)
          ? contentIn(g.children, c)
          : '';

const shapeOf = (node: C.ElementNode): EW.HtmlShape | null => {
  const { type } = node;
  if (isCode(node)) {
    const breaks = /\n*$/.exec(nodePlainText(node))?.[0].length;
    return {
      attributes: {
        [`${OWN}code-meta`]: nonEmpty(node.meta),
        [`${OWN}code-trailing-newlines`]: breaks ? String(breaks) : undefined,
        [`${OWN}language`]: nonEmpty(node.language) ?? nonEmpty(node.lang),
      },
      inner: (c) => `<code>${c}</code>`,
      says: ['lang', 'language', 'meta'],
      tag: 'pre',
    };
  }
  if (type === 'block-quote') return { tag: 'blockquote' };
  if (type === 'columnGroup') {
    return { attributes: { [`${OWN}column-group`]: '' }, tag: 'div' };
  }
  if (type === 'column') {
    const w =
      typeof node.width === 'number' &&
      Number.isFinite(node.width) &&
      node.width > 0 &&
      node.width !== 1
        ? String(node.width)
        : undefined;
    return {
      attributes: { [`${OWN}column`]: '', [`${OWN}column-width`]: w },
      says: ['width'],
      tag: 'div',
    };
  }
  if (type === 'details') return { tag: 'details' };
  if (type === 'summary') {
    const h = levelOf(node.level);
    return {
      inner: (c) => (h ? EW.writeElement(`h${h}`, {}, {}, c) : c),
      says: ['level'],
      tag: 'summary',
    };
  }
  if (type === 'heading') {
    return { says: ['level'], tag: `h${levelOf(node.level) || 1}` };
  }
  const table = tableShapeOf(node);
  if (table) return table;
  const { tag } = RS.defaultElementSpec(node);
  return tag === 'div' ? null : { tag };
};

const readLook = (
  node: C.ElementNode,
  known: ReadonlySet<string> | undefined
) => {
  const [attributes, css, says]: [
    Record<string, string>,
    Record<string, string>,
    Set<string>,
  ] = [{}, {}, new Set()];
  const knows = (k: string) => !known || known.has(k);
  if (knows('lineHeight')) {
    if (typeof node.lineHeight === 'number') {
      css['line-height'] = String(node.lineHeight);
      says.add('lineHeight');
    }
    for (const [key, name, attr] of SPACES) {
      if (typeof node[key] !== 'number') continue;
      css[name] = `${node[key]}px`;
      attributes[`${OWN}${attr}`] = String(node[key]);
      says.add(key);
    }
  }
  if (
    (knows('textAlign') || knows('align')) &&
    isString(node.textAlign) &&
    !RS.isUnsafeCssValue(node.textAlign)
  ) {
    css['text-align'] = node.textAlign;
    says.add('textAlign');
  }
  if (knows('pageFlow') && typeof node.keepWithNext === 'boolean') {
    attributes['data-editor-keep-with-next'] = String(node.keepWithNext);
    if (node.keepWithNext) css['break-after'] = 'avoid';
    says.add('keepWithNext');
  }
  if (knows('bookmark') && isString(node.bookmark)) {
    attributes['data-bookmark'] = node.bookmark;
    attributes.id = node.bookmark;
    says.add('bookmark');
  }
  const {
    between,
    css: look,
    stroke,
  } = encodeParagraphStyle(node, { has: knows });
  if (look['background-color']) says.add('paragraphShading');
  if (Object.keys(look).some((n) => n.startsWith('border-'))) {
    says.add('paragraphBorder');
  }
  if (between && stroke) {
    attributes[`${OWN}paragraph-border-between`] = 'true';
    attributes[`${OWN}paragraph-border-stroke`] = stroke;
    says.add('paragraphBorder');
  }
  return { attributes, css: { ...css, ...look }, says };
};

/** Serializes a Plate document to semantic HTML over `html/engine/write.ts`. */
export const writeHtml = (
  { children, roots }: C.DocumentJSON,
  {
    basePath = [],
    codecs,
    editor,
    includeEditorAttrs = false,
    isClipboard = false,
    lossPolicy,
    report,
    specOf,
  }: Readonly<{
    basePath?: Path;
    codecs: HtmlCodecs | null;
    editor?: C.Editor;
    includeEditorAttrs?: boolean;
    isClipboard?: boolean;
    lossPolicy: 'allow' | 'reject';
    report: (d: HtmlDiagnostic) => void;
    specOf?: (node: C.ElementNode, path: Path) => unknown;
  }>
): string => {
  const known = codecs?.known;
  const stateOf = createStateReader(editor);
  const indents = resolveIndentOptions(codecs?.options.get('indent'));
  const isSilent = isClipboard || includeEditorAttrs;
  const [active, visited] = [new Set<string>(), new Set<string>()];
  let [hasStrings, root, path] = [false, 'main', [...basePath]];
  let markerOf = createMarkerReader(children, codecs?.readMarker);

  const lose = (
    { action = 'dropped', kind, message, owner }: Omit<HtmlLoss, 'tag'>,
    property?: string,
    isContent = kind === 'element'
  ) =>
    report({
      action,
      code: 'html-unsupported-content',
      impact: 'lossy',
      kind,
      message,
      model: { path: [...path], root, ...(property && { property }) },
      owner,
      phase: 'serialize',
      severity: lossPolicy === 'reject' && isContent ? 'error' : 'warning',
    });
  const tellUnsafe = (removal: HtmlUnsafeRemoval) =>
    report(
      unsafeContentDiagnostic(
        removal,
        { model: { path: [...path], root } },
        lossPolicy
      )
    );
  const loseRest = (node: C.NodeJSON, says: ReadonlySet<string>) => {
    if (isSilent) return;
    for (const [k, v] of Object.entries(node)) {
      if (
        v === undefined ||
        v === null ||
        v === false ||
        v === '' ||
        says.has(k) ||
        SILENT.test(k)
      ) {
        continue;
      }
      const isMark = C.isTextNode(node);
      lose(
        {
          kind: 'attribute',
          message: isMark
            ? `No HTML encoder for mark "${k}".`
            : `No HTML encoder for property "${k}" of "${node.type}".`,
          owner: k,
        },
        k,
        isMark
      );
    }
  };
  const safeValue = (
    tag: string,
    name: string,
    value: string
  ): string | undefined => {
    const d = decideHtmlAttribute(tag, name, value, false, false);
    if (!d) return value;
    if ('value' in d) return d.value;
    tellUnsafe(d.removal);
    return d.safeStyle;
  };
  const stateFor = ({ pluginKey, pluginState }: HtmlCodec) =>
    stateOf(pluginKey) ?? pluginState;

  const lookOf = (
    tag: string,
    given: Readonly<Record<string, unknown>>
  ): EW.HtmlLook => {
    const { className, style } = given;
    const own = given.attributes ?? given.attrs;
    if (!own && !className && !style) return NO_LOOK;
    const byLower = new Map<
      string,
      { readonly name: string; readonly value: string | true }
    >();
    const classes: string[] = [];
    const cssParts: string[] = [];
    const ours: Array<[string, string | true]> = [];
    for (const [rawName, value] of Object.entries(isObj(own) ? own : {})) {
      const name = rawName.trim();
      if (
        !RS.SAFE_ATTR_NAME_RE.test(name) ||
        (value !== true &&
          typeof value !== 'string' &&
          typeof value !== 'number')
      ) {
        continue;
      }
      const lower = name.toLowerCase();
      const safe = safeValue(tag, name, value === true ? '' : String(value));
      if (safe === undefined) continue;
      if (OWN_NAME.test(name)) {
        ours.push([name, value === true || safe]);
        continue;
      }
      if (lower === 'class') {
        if (safe.trim()) classes.push(safe.trim());
        continue;
      }
      if (lower === 'style') {
        if (safe.trim() && !RS.isUnsafeStyleAttr(safe)) {
          cssParts.push(safe.trim().replace(/;+$/, ''));
        }
        continue;
      }
      if (/^(?:contenteditable|is|xmlns)$/i.test(lower)) continue;
      if (
        /^(?:cite|background|data)$/i.test(lower) &&
        !decideSafeUrl('navigation', safe).ok
      ) {
        continue;
      }
      byLower.set(lower, { name, value: value === true || safe });
    }
    if (isString(className) && className.trim()) classes.push(className.trim());
    if (isString(style)) {
      const safe = safeValue(tag, 'style', style);
      if (safe?.trim() && !RS.isUnsafeStyleAttr(safe)) {
        cssParts.push(safe.trim().replace(/;+$/, ''));
      }
    } else if (isObj(style)) {
      for (const [k, v] of Object.entries(style)) {
        if (typeof v !== 'string' && typeof v !== 'number') continue;
        const text = String(v).trim();
        if (!text) continue;
        if (RS.isUnsafeCssValue(text)) {
          tellUnsafe({
            action: 'removed',
            impact: 'lossy',
            kind: 'style',
            message: `Removed unsafe HTML attribute "style" from <${tag}>.`,
          });
          continue;
        }
        const prop = k.startsWith('--')
          ? k
          : k.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`);
        if (/^-?[a-z][a-z0-9-]*$/i.test(prop)) {
          cssParts.push(`${prop}: ${text}`);
        }
      }
    }
    for (const [name, value] of ours) {
      byLower.set(name.toLowerCase(), { name, value });
    }
    const attributes: Record<string, string | true> = classes.length
      ? { class: classes.join(' ') }
      : {};
    for (const { name, value } of byLower.values()) attributes[name] = value;
    return {
      attributes,
      css: cssParts.length ? parseStyleDeclarations(cssParts.join('; ')) : {},
    };
  };

  const writeSpec = (
    given: unknown,
    content: string,
    tagOfPatch?: string
  ): string => {
    if (given === CONTENT) return content;
    if (given instanceof RootContent) return given.html;
    if (typeof given === 'string' || typeof given === 'number') {
      return EW.writeText(String(given), true);
    }
    if (Array.isArray(given)) {
      return given.map((p) => writeSpec(p, content)).join('');
    }
    if (!isObj(given)) return '';
    const { children: kids, tag: name, text } = given;
    if (isString(text) && !isString(name)) return EW.writeText(text, true);
    const tag = (isString(name) && name ? name : tagOfPatch)?.toLowerCase();
    if (tag && !RS.SAFE_HTML_TAGS.has(tag)) {
      tellUnsafe({
        action: 'removed',
        impact: 'lossy',
        kind: 'element',
        message: `Removed unsafe HTML element <${tag}>.`,
      });
      return contentIn(kids, content);
    }
    const inner =
      kids === undefined && tagOfPatch ? content : writeSpec(kids, content);
    if (!tag) return inner;
    const { attributes, css } = lookOf(tag, given);
    return EW.writeElement(tag, attributes, css, inner);
  };

  const writeMarks = (leaf: C.TextNode, text: string): string => {
    if (Object.keys(leaf).length === 1) return text;
    const says = new Set<string>();
    let html = text;
    for (const codec of codecs?.marks ?? []) {
      const value = leaf[codec.key];
      if (value === undefined || value === false) continue;
      const given = codec.encode?.({
        content: CONTENT,
        leaf,
        mark: codec.key,
        node: leaf,
        pluginState: stateFor(codec),
        preserve: (...ks: string[]) => ks.forEach((k) => says.add(k)),
        value,
      });
      if (given) {
        html = writeSpec(given, html, 'span');
        says.add(codec.key);
      }
    }
    const css: Record<string, string> = {};
    for (const [k, prop] of STYLE_MARKS) {
      const v = leaf[k];
      if (
        v === undefined ||
        v === null ||
        v === false ||
        v === '' ||
        says.has(k) ||
        (known && !known.has(k) && !isClipboard)
      ) {
        continue;
      }
      const s =
        typeof v === 'number' ? `${v}px` : typeof v === 'string' ? v : '';
      if (s && !RS.isUnsafeCssValue(s)) {
        css[prop] = s;
        says.add(k);
      }
    }
    if (hasNames(css)) html = EW.writeElement('span', {}, css, html);
    for (const [k, tag] of MARK_TAGS) {
      if (!says.has(k) && leaf[k]) {
        html = EW.writeElement(tag, {}, {}, html);
        says.add(k);
      }
    }
    if (
      !says.has('script') &&
      (leaf.script === 'sub' || leaf.script === 'sup')
    ) {
      html = EW.writeElement(leaf.script, {}, {}, html);
      says.add('script');
    }
    loseRest(leaf, says);
    return html;
  };

  const textOf = ({ text }: C.TextNode) =>
    isClipboard ? text.replaceAll('\uFEFF', '') : text;
  const isInline = (n: C.NodeJSON) =>
    C.isTextNode(n) || isLink(n) || (codecs?.inlineTypes.has(n.type) ?? false);
  const shownIn = (n: C.NodeJSON): string =>
    C.isTextNode(n)
      ? textOf(n)
      : n.children.map(shownIn).join('') || (isLink(n) ? '' : '-');

  const writeNodes = (
    nodes: readonly C.NodeJSON[],
    place: Place,
    from = 0
  ): string => {
    let html = '';
    for (const [i, n] of nodes.entries()) {
      path.push(from + i);
      html += C.isTextNode(n)
        ? writeMarks(n, EW.writeText(textOf(n), place === 'code'))
        : writeNode(n, place);
      path.pop();
    }
    return html;
  };
  const writeLine = (nodes: readonly C.NodeJSON[], from: number): Content => {
    const line = nodes.map(shownIn).join('');
    if (nodes.length === 1 && C.isTextNode(nodes[0]) && !line) {
      path.push(from);
      const html =
        Object.keys(nodes[0]).length > 1 ? writeMarks(nodes[0], '<br>') : '';
      path.pop();
      return { html, isFragile: false };
    }
    const html = writeNodes(nodes, 'line', from);
    return {
      html: /[\r\n]$/.test(line) ? `${html}<br>` : html,
      isFragile: EW.isFragile(line),
    };
  };
  const wrapLoose = (line: Content) =>
    line.isFragile
      ? EW.writeElement('span', {}, { 'white-space': 'pre-wrap' }, line.html)
      : line.html;
  const writeContent = (
    nodes: readonly C.NodeJSON[],
    isRaw = false
  ): Content => {
    if (isRaw) return { html: writeNodes(nodes, 'code'), isFragile: false };
    if (nodes.every(isInline)) return writeLine(nodes, 0);
    let html = '';
    for (let from = 0; from < nodes.length;) {
      let to = from;
      while (to < nodes.length && isInline(nodes[to])) to += 1;
      if (to > from) {
        html += wrapLoose(writeLine(nodes.slice(from, to), from));
        from = to;
      } else {
        html += writeNodes([nodes[from]], 'block', from);
        from += 1;
      }
    }
    return { html, isFragile: false };
  };
  const writeRoot = (
    name: string,
    nodes: readonly C.NodeJSON[],
    start: Path = []
  ): string => {
    const outer = { markerOf, path, root };
    active.add(name);
    visited.add(name);
    markerOf = createMarkerReader(nodes, codecs?.readMarker);
    path = [...start];
    root = name;
    const html = wrapLoose(writeContent(nodes));
    ({ markerOf, path, root } = outer);
    active.delete(name);
    return html;
  };
  const writeSlot = (node: C.ElementNode, slot: string): RootContent | null => {
    const name =
      isObj(node.childRoots) && Object.hasOwn(node.childRoots, slot)
        ? node.childRoots[slot]
        : undefined;
    if (!isString(name)) return null;
    const nodes = roots && Object.hasOwn(roots, name) ? roots[name] : undefined;
    return new RootContent(
      nodes && !active.has(name) ? writeRoot(name, nodes) : ''
    );
  };

  let anchors: Set<string> | undefined;
  const findAnchors = (): ReadonlySet<string> => {
    if (anchors) return anchors;
    const found = new Set<string>();
    const visit = (nodes: readonly C.NodeJSON[]) => {
      for (const n of nodes) {
        if (!C.isElementNode(n)) continue;
        if (isLink(n) && isString(n.url) && n.url.startsWith('#')) {
          const name = n.url.slice(1);
          found.add(name);
          try {
            found.add(decodeURIComponent(name));
          } catch {
            /* ignore */
          }
        }
        visit(n.children);
      }
    };
    visit(children);
    for (const nodes of Object.values(roots ?? {})) {
      if (Array.isArray(nodes)) visit(nodes);
    }
    return (anchors = found);
  };
  const anchorOf = ({ id }: C.ElementNode) =>
    !isString(id) || !id || /^fill\.\d+$/.test(id)
      ? undefined
      : [`heading-${id}`, id].find((n) => findAnchors().has(n));

  const writeOwn = (
    node: C.ElementNode,
    place: Place,
    look: EW.HtmlLook,
    says: Set<string>
  ): string => {
    const codec = codecs?.elements.get(node.type);
    const marked =
      codec?.isInline &&
      codec.isVoid &&
      node.children.length === 1 &&
      C.isTextNode(node.children[0])
        ? node.children[0]
        : null;
    const { html: content, isFragile: needsSpaces } = marked
      ? { html: '', isFragile: false }
      : place === 'block' || isCode(node)
        ? writeContent(node.children, isCode(node))
        : { html: writeNodes(node.children, place), isFragile: false };
    const css = needsSpaces
      ? { ...look.css, 'white-space': 'pre-wrap' }
      : look.css;
    const full: EW.HtmlLook = { attributes: look.attributes, css };
    const dress = (html: string) => {
      const dressed =
        !hasNames(full.attributes) && !hasNames(css)
          ? html
          : EW.addToFirstTag(html, full);
      if (!marked) return dressed;
      path.push(0);
      const wrapped = writeMarks(marked, dressed);
      path.pop();
      return wrapped;
    };
    if (codec) {
      const claimed = new Set<string>();
      const given = codec.encode?.({
        childrenHtml: content,
        content: CONTENT,
        contentRoot: (s: string) => writeSlot(node, s),
        element: node,
        node,
        pluginState: stateFor(codec),
        preserve: (...ks: string[]) => ks.forEach((k) => claimed.add(k)),
        renderChildren: () => content,
        report: ({ action, kind, message }: Omit<HtmlLoss, 'owner' | 'tag'>) =>
          lose({ action, kind, message, owner: codec.key }),
      });
      if (given) {
        claimed.forEach((k) => says.add(k));
        return dress(writeSpec(given, content));
      }
      const html =
        given === null
          ? null
          : codec.serialize?.(node, { childrenHtml: content });
      if (html === null || isString(html)) {
        hasStrings ||= html !== null;
        Object.keys(node).forEach((k) => says.add(k));
        return html === null ? '' : dress(html);
      }
    }
    if (isLink(node)) {
      ['rel', 'target', 'url'].forEach((k) => says.add(k));
      const href =
        isString(node.url) && node.url
          ? safeValue('a', 'href', node.url)
          : undefined;
      return dress(
        href
          ? EW.writeElement(
              'a',
              { href, rel: nonEmpty(node.rel), target: nonEmpty(node.target) },
              {},
              content
            )
          : content
      );
    }
    if (isImage(node)) {
      ['alt', 'naturalHeight', 'naturalWidth', 'url', 'width'].forEach((k) =>
        says.add(k)
      );
      const alt = isString(node.alt) ? node.alt : undefined;
      const src =
        isString(node.url) && node.url
          ? safeValue('img', 'src', node.url)
          : undefined;
      const img = src
        ? EW.writeElement(
            'img',
            {
              alt,
              height:
                typeof node.naturalHeight === 'number'
                  ? String(node.naturalHeight)
                  : undefined,
              src,
              width:
                typeof node.naturalWidth === 'number'
                  ? String(node.naturalWidth)
                  : undefined,
            },
            {},
            ''
          )
        : EW.writeText(alt ?? '');
      if (!img) return content;
      if (
        !(content || isClipboard || known?.has('image')) ||
        place !== 'block'
      ) {
        return `${EW.addToFirstTag(img, full)}${content}`;
      }
      const size =
        typeof node.width === 'number' ? `${node.width}px` : node.width;
      return EW.writeElement(
        'figure',
        { class: 'editor-image', ...full.attributes },
        isString(size) && size !== '' && !RS.isUnsafeCssValue(size)
          ? { ...full.css, width: size }
          : full.css,
        `${img}<figcaption>${content}</figcaption>`
      );
    }
    const shape = shapeOf(node);
    if (!shape) {
      const spec = specOf?.(node, [...path]);
      let html: string;
      if (isObj(spec)) {
        html = writeSpec({ ...spec, children: CONTENT }, content);
      } else {
        if (!isSilent) {
          lose({
            action: 'replaced',
            kind: 'element',
            message: `No HTML encoder for "${node.type}".`,
            owner: node.type,
          });
        }
        html = EW.writeElement(
          place === 'block' ? 'div' : 'span',
          {},
          {},
          content
        );
      }
      Object.keys(node).forEach((k) => says.add(k));
      const dressed = dress(html);
      return includeEditorAttrs
        ? EW.addToFirstTag(dressed, {
            attributes: { 'data-node-type': node.type },
            css: {},
          })
        : dressed;
    }
    shape.says?.forEach((k) => says.add(k));
    const html = EW.writeElement(
      shape.tag,
      {
        ...shape.attributes,
        id: /^h[1-6]$/.test(shape.tag) ? anchorOf(node) : undefined,
        ...full.attributes,
      },
      { ...full.css, ...shape.css },
      shape.inner ? shape.inner(content) : content
    );
    return includeEditorAttrs && !PLAIN_TAG.test(shape.tag)
      ? EW.addToFirstTag(html, {
          attributes: { 'data-node-type': node.type },
          css: {},
        })
      : html;
  };

  const writeNode = (node: C.ElementNode, place: Place): string => {
    const says = new Set<string>();
    if (place !== 'block') {
      const html = writeOwn(node, place, NO_LOOK, says);
      loseRest(node, says);
      return html;
    }
    const marker = markerOf(node);
    const placed = readPlacement(node, marker, indents);
    const own = readLook(node, known);
    for (const k of [...placed.says, ...own.says]) says.add(k);
    const attributes: Record<string, string | true | undefined> = {
      ...own.attributes,
    };
    const css: Record<string, string> = { ...own.css };
    for (const codec of codecs?.properties ?? []) {
      if (node[codec.key] === undefined) continue;
      const given = codec.encode?.({
        node,
        pluginState: stateFor(codec),
        preserve: (...ks: string[]) => ks.forEach((k) => says.add(k)),
        value: node[codec.key],
      });
      if (!isObj(given)) continue;
      const p = lookOf('div', given);
      Object.assign(attributes, p.attributes);
      Object.assign(css, p.css);
      says.add(codec.key);
    }
    const html = writeOwn(
      node,
      place,
      marker
        ? { attributes, css }
        : {
            attributes: { ...placed.attributes, ...attributes },
            css: { ...placed.css, ...css },
          },
      says
    );
    loseRest(node, says);
    return marker && html ? writeListItem(marker, placed, html) : html;
  };

  const html = writeRoot('main', children, basePath);
  for (const name of Object.keys(roots ?? {})) {
    if (!visited.has(name)) {
      report({
        code: 'html-unsupported-root',
        impact: 'lossy',
        message: `Omitted root "${name}".`,
        root: name,
        severity: 'warning',
      });
    }
  }
  return hasStrings
    ? EW.dropAttributes(html, (name) => PAGE_NAME.test(name))
    : html;
};
