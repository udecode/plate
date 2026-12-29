import {
  type Descendant,
  type DocumentValue,
  type Editor,
  type ElementNode,
  isElementNode,
  isTextNode,
  type Path,
  type TextNode,
} from '../core';
import { isObj, isString } from '../core/plugin-utils';
import {
  isUnsafeCssValue,
  resolveSanitizedAttrs,
  SAFE_ATTR_NAME_RE,
  SAFE_HTML_TAGS,
} from '../core/render-spec';
import {
  decideHtmlAttribute,
  type HtmlUnsafeRemoval,
} from '../interchange/markup-policy';
import {
  addToFirstTag,
  dropAttributes,
  type HtmlLook,
  type HtmlShape,
  isFragile,
  writeElement,
  writeText,
} from './engine/write';
import { parseStyleDeclarations } from './html-parse.rules.internal';
import { LEAF_MARK_TAGS } from './html-scan';
import { resolveIndentOptions } from './list-shared';
import { createMarkerReader, readPlacement, writeListItem } from './lists';
import { unsafeContentDiagnostic } from './policy';
import type { HtmlLoss } from './properties';
import { createStateReader, type HtmlCodec, type HtmlCodecs } from './registry';
import {
  isCode,
  isImage,
  isLink,
  readLook,
  shapeOf,
  STYLE_MARKS,
} from './shapes';
import type { HtmlDiagnostic } from './types';

/** Where a node stands: among blocks, in a line of text, or in code. */
type Place = 'block' | 'code' | 'line';
/** HTML, and whether its spaces need `white-space: pre-wrap` around it. */
type Content = Readonly<{ html: string; isFragile: boolean }>;
type SpecReader = (node: ElementNode, path: Path) => unknown;

/** Stands for the content of a node in what a plugin returns. */
const CONTENT = Symbol('html.content');
/** Content of another root, which a plugin places in its own HTML. */
class RootContent {
  readonly html: string;

  constructor(html: string) {
    this.html = html;
  }
}

const NO_LOOK: HtmlLook = { attributes: {}, css: {} };
const MARK_TAGS = [...LEAF_MARK_TAGS, ['kbd', 'kbd']] as const;
/** Properties that say nothing about the content, or that a projection has settled. */
const SILENT =
  /^(?:children|childRoots|id|text|type)$|^(?:authored|comment|suggestion)(?:_|$)/;
/** Tags whose name says the type already. */
const PLAIN_TAG = /^(?:blockquote|details|hr|p|table)$/;
/** Names that only Plate and its plugins may write. */
const OWN_NAME = /^data-(?:bookmark$|editor-(?:html-|keep-with-next$))/i;
/** Names that elements have on the page. HTML that leaves the editor never has them. */
const PAGE_NAME = /^data-(?:authored|slate|editor(?!-html-|-keep-with-next$))/i;

const hasNames = (record: object): boolean => Object.keys(record).length > 0;
const isNothing = (value: unknown): boolean =>
  value === undefined || value === null || value === false || value === '';
/** What a plugin placed of the document, without the text that is its own. */
const contentIn = (given: unknown, content: string): string => {
  if (given === CONTENT) return content;
  if (given instanceof RootContent) return given.html;
  if (Array.isArray(given)) {
    return given.map((part) => contentIn(part, content)).join('');
  }
  return isObj(given) ? contentIn(given.children, content) : '';
};

type HtmlWriteOptions = Readonly<{
  /** Where the content stands in its document. */
  basePath?: Path;
  codecs: HtmlCodecs | null;
  editor?: Editor;
  includeEditorAttrs?: boolean;
  /** Whether other apps read the HTML, so that it may say more than Plate reads. */
  isClipboard?: boolean;
  lossPolicy: 'allow' | 'reject';
  report: (diagnostic: HtmlDiagnostic) => void;
  /** Gives a type without a codec the tag that it has on the page. */
  specOf?: SpecReader;
}>;

/** Writes a document as HTML. */
export const writeHtml = (
  { children, roots }: DocumentValue,
  {
    basePath = [],
    codecs,
    editor,
    includeEditorAttrs = false,
    isClipboard = false,
    lossPolicy,
    report,
    specOf,
  }: HtmlWriteOptions
): string => {
  const known = codecs?.known;
  const stateOf = createStateReader(editor);
  const indents = resolveIndentOptions(codecs?.options.get('indent'));
  const isSilent = isClipboard || includeEditorAttrs;
  const active = new Set<string>();
  const visited = new Set<string>();
  let hasStrings = false;
  let root = 'main';
  let path: number[] = [...basePath];
  let markerOf = createMarkerReader(children, codecs?.readMarker);

  const lose = (
    { action = 'dropped', kind, message, owner }: Omit<HtmlLoss, 'tag'>,
    property?: string,
    isContent = kind === 'element'
  ): void => {
    const own = {
      action,
      code: 'html-unsupported-content',
      impact: 'lossy',
      kind,
      message,
      model: { path: [...path], root, ...(property && { property }) },
      owner,
      phase: 'serialize',
    } as const;
    report(
      lossPolicy === 'reject' && isContent
        ? { ...own, severity: 'error' }
        : { ...own, severity: 'warning' }
    );
  };
  const tellUnsafe = (removal: HtmlUnsafeRemoval): void =>
    report(
      unsafeContentDiagnostic(
        removal,
        { model: { path: [...path], root } },
        lossPolicy
      )
    );
  /** Reports the properties of a node that nothing wrote. A lost mark shows, so the loss policy decides about it. */
  const loseRest = (node: Descendant, says: ReadonlySet<string>): void => {
    if (isSilent) return;
    for (const [key, value] of Object.entries(node)) {
      if (isNothing(value) || says.has(key) || SILENT.test(key)) continue;
      const isMark = isTextNode(node);
      const message = isMark
        ? `No HTML encoder for mark "${key}".`
        : `No HTML encoder for property "${key}" of "${node.type}".`;
      lose({ kind: 'attribute', message, owner: key }, key, isMark);
    }
  };

  /** The value that an attribute may have, or nothing when it is not safe. */
  const safeValue = (
    tag: string,
    name: string,
    value: string
  ): string | undefined => {
    const decision = decideHtmlAttribute(tag, name, value, false, false);
    if (!decision) return value;
    if ('value' in decision) return decision.value;
    tellUnsafe(decision.removal);
    return decision.safeStyle;
  };
  const stateFor = ({ pluginKey, pluginState }: HtmlCodec): unknown =>
    stateOf(pluginKey) ?? pluginState;

  /** Reads the attributes and styles that a plugin asks for. */
  const lookOf = (
    tag: string,
    given: Readonly<Record<string, unknown>>
  ): HtmlLook => {
    const { className, style } = given;
    const own = given.attributes ?? given.attrs;
    if (!own && !className && !style) return NO_LOOK;
    const names: Record<string, string> = {};
    const ours: Record<string, string> = {};
    const flags = new Set<string>();
    for (const [name, value] of Object.entries(isObj(own) ? own : {})) {
      const isText = typeof value === 'string' || typeof value === 'number';
      if (!SAFE_ATTR_NAME_RE.test(name) || (value !== true && !isText)) {
        continue;
      }
      const safe = safeValue(tag, name, value === true ? '' : String(value));
      if (safe === undefined) continue;
      if (value === true) flags.add(name.toLowerCase());
      if (OWN_NAME.test(name)) ours[name] = safe;
      else names[name] = safe;
    }
    const css: Record<string, string> = {};
    if (isString(style)) {
      names.style = [names.style, safeValue(tag, 'style', style)]
        .filter(Boolean)
        .join('; ');
    } else if (isObj(style)) {
      for (const [name, value] of Object.entries(style)) {
        if (isNothing(value)) continue;
        if (isUnsafeCssValue(String(value))) {
          tellUnsafe({
            action: 'removed',
            impact: 'lossy',
            kind: 'style',
            message: `Removed unsafe HTML attribute "style" from <${tag}>.`,
          });
        } else css[name] = String(value);
      }
    }
    const safe = resolveSanitizedAttrs(
      names,
      isString(className) ? className : undefined,
      css,
      ours
    );
    const attributes: Record<string, string | true> = {};
    if (safe.className) attributes.class = safe.className;
    for (const [key, { name, value }] of safe.attrs) {
      attributes[name] = flags.has(key) || value;
    }
    return {
      attributes,
      css: safe.style ? parseStyleDeclarations(safe.style) : {},
    };
  };

  /** Writes what a plugin returns: text, a tag with content, or a list of these. */
  const writeSpec = (
    given: unknown,
    content: string,
    tagOfPatch?: string
  ): string => {
    if (given === CONTENT) return content;
    if (given instanceof RootContent) return given.html;
    if (typeof given === 'string' || typeof given === 'number') {
      return writeText(String(given), true);
    }
    if (Array.isArray(given)) {
      return given.map((part) => writeSpec(part, content)).join('');
    }
    if (!isObj(given)) return '';
    const { children: kids, tag: name, text } = given;
    if (isString(text) && !isString(name)) return writeText(text, true);
    const tag = (isString(name) && name ? name : tagOfPatch)?.toLowerCase();
    if (tag && !SAFE_HTML_TAGS.has(tag)) {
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
    return writeElement(tag, attributes, css, inner);
  };

  /** Puts the marks of a text around its HTML, or around the element that holds it. */
  const writeMarks = (leaf: TextNode, text: string): string => {
    if (Object.keys(leaf).length === 1) return text;
    const says = new Set<string>();
    let html = text;
    for (const codec of codecs?.marks ?? []) {
      const { key } = codec;
      const value = leaf[key];
      if (value === undefined || value === false) continue;
      const given = codec.encode?.({
        content: CONTENT,
        leaf,
        mark: key,
        node: leaf,
        pluginState: stateFor(codec),
        preserve: (...keys: string[]) => {
          for (const name of keys) says.add(name);
        },
        value,
      });
      if (!given) continue;
      html = writeSpec(given, html, 'span');
      says.add(key);
    }
    const css: Record<string, string> = {};
    for (const [key, name] of STYLE_MARKS) {
      const value = leaf[key];
      const isKnown = !known || known.has(key) || isClipboard;
      if (isNothing(value) || says.has(key) || !isKnown) continue;
      const style = typeof value === 'number' ? `${value}px` : String(value);
      if (isUnsafeCssValue(style)) continue;
      css[name] = style;
      says.add(key);
    }
    if (hasNames(css)) html = writeElement('span', {}, css, html);
    for (const [key, tag] of MARK_TAGS) {
      if (says.has(key) || !leaf[key]) continue;
      html = writeElement(tag, {}, {}, html);
      says.add(key);
    }
    const { script } = leaf;
    if (!says.has('script') && (script === 'sub' || script === 'sup')) {
      html = writeElement(script, {}, {}, html);
      says.add('script');
    }
    loseRest(leaf, says);
    return html;
  };

  const textOf = ({ text }: TextNode): string =>
    isClipboard ? text.replaceAll('\uFEFF', '') : text;
  const isInline = (node: Descendant): boolean =>
    isTextNode(node) ||
    isLink(node) ||
    (codecs?.inlineTypes.has(node.type) ?? false);
  /** The text that a line shows, with a sign for each element that shows no text. */
  const shownIn = (node: Descendant): string => {
    if (isTextNode(node)) return textOf(node);
    return node.children.map(shownIn).join('') || (isLink(node) ? '' : '-');
  };

  const writeNodes = (
    nodes: readonly Descendant[],
    place: Place,
    from = 0
  ): string => {
    let html = '';
    for (const [index, node] of nodes.entries()) {
      path.push(from + index);
      html += isTextNode(node)
        ? writeMarks(node, writeText(textOf(node), place === 'code'))
        : writeNode(node, place);
      path.pop();
    }
    return html;
  };
  const writeLine = (nodes: readonly Descendant[], from: number): Content => {
    const line = nodes.map(shownIn).join('');
    const [only] = nodes;
    if (nodes.length === 1 && isTextNode(only) && !line) {
      path.push(from);
      const isMarked = Object.keys(only).length > 1;
      const html = isMarked ? writeMarks(only, '<br>') : '';
      path.pop();
      return { html, isFragile: false };
    }
    const html = writeNodes(nodes, 'line', from);
    return {
      html: /[\r\n]$/.test(line) ? `${html}<br>` : html,
      isFragile: isFragile(line),
    };
  };
  const writeContent = (
    nodes: readonly Descendant[],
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
  /** Keeps the spaces of text that stands in no block. */
  const wrapLoose = (line: Content): string =>
    line.isFragile
      ? writeElement('span', {}, { 'white-space': 'pre-wrap' }, line.html)
      : line.html;

  const writeRoot = (
    name: string,
    nodes: readonly Descendant[],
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
  /** Writes the root that an element holds in one of its slots. */
  const writeSlot = (node: ElementNode, slot: string): RootContent | null => {
    const { childRoots } = node;
    const name =
      isObj(childRoots) && Object.hasOwn(childRoots, slot)
        ? childRoots[slot]
        : undefined;
    if (!isString(name)) return null;
    const nodes = roots && Object.hasOwn(roots, name) ? roots[name] : undefined;
    return new RootContent(
      nodes && !active.has(name) ? writeRoot(name, nodes) : ''
    );
  };

  let anchors: Set<string> | undefined;
  /** The fragments that links in the document point at. */
  const findAnchors = (): ReadonlySet<string> => {
    if (anchors) return anchors;
    const found = new Set<string>();
    const visit = (nodes: readonly Descendant[]): void => {
      for (const node of nodes) {
        if (!isElementNode(node)) continue;
        if (isLink(node) && isString(node.url) && node.url.startsWith('#')) {
          const name = node.url.slice(1);
          found.add(name);
          try {
            found.add(decodeURIComponent(name));
          } catch {
            found.add(name);
          }
        }
        visit(node.children);
      }
    };
    visit(children);
    for (const nodes of Object.values(roots ?? {})) visit(nodes);
    anchors = found;
    return found;
  };
  /** The `id` of a heading that a link points at. */
  const anchorOf = ({ id }: ElementNode): string | undefined => {
    if (!isString(id) || !id || /^fill\.\d+$/.test(id)) return undefined;
    return [`heading-${id}`, id].find((name) => findAnchors().has(name));
  };

  /** Writes a link, or only its text when the address is not one to open. */
  const writeLink = (node: ElementNode, content: string): string => {
    const { rel, target, url } = node;
    const href = isString(url) && url ? safeValue('a', 'href', url) : undefined;
    if (!href) return content;
    const attributes = {
      href,
      rel: isString(rel) && rel ? rel : undefined,
      target: isString(target) && target ? target : undefined,
    };
    return writeElement('a', attributes, {}, content);
  };
  /** Writes an image, or the text that stands for it when its address is not safe. */
  const writeImage = (
    node: ElementNode,
    content: string,
    place: Place,
    { attributes, css }: HtmlLook
  ): string => {
    const { alt, naturalHeight, naturalWidth, url, width } = node;
    const text = isString(alt) ? alt : undefined;
    const src = isString(url) && url ? safeValue('img', 'src', url) : undefined;
    const sizeOf = (size: unknown) =>
      typeof size === 'number' ? String(size) : undefined;
    const image = src
      ? writeElement(
          'img',
          {
            alt: text,
            height: sizeOf(naturalHeight),
            src,
            width: sizeOf(naturalWidth),
          },
          {},
          ''
        )
      : writeText(text ?? '');
    if (!image) return content;
    const isFigure = content || isClipboard || known?.has('image');
    if (!isFigure || place !== 'block') {
      return `${addToFirstTag(image, { attributes, css })}${content}`;
    }
    const size = typeof width === 'number' ? `${width}px` : width;
    const hasSize = isString(size) && size !== '' && !isUnsafeCssValue(size);
    return writeElement(
      'figure',
      { class: 'editor-image', ...attributes },
      hasSize ? { ...css, width: size } : css,
      `${image}<figcaption>${content}</figcaption>`
    );
  };

  /** Asks the codec of a type for its HTML. It may decline, or leave the element out. */
  const encode = (
    codec: HtmlCodec,
    node: ElementNode,
    content: string,
    says: Set<string>
  ): string | null | undefined => {
    const claimed = new Set<string>();
    const given = codec.encode?.({
      childrenHtml: content,
      content: CONTENT,
      contentRoot: (slot: string) => writeSlot(node, slot),
      element: node,
      node,
      pluginState: stateFor(codec),
      preserve: (...keys: string[]) => {
        for (const key of keys) claimed.add(key);
      },
      renderChildren: () => content,
      report: ({ action, kind, message }: Omit<HtmlLoss, 'owner' | 'tag'>) =>
        lose({ action, kind, message, owner: codec.key }),
    });
    if (given) {
      for (const key of claimed) says.add(key);
      return writeSpec(given, content);
    }
    const html =
      given === null
        ? null
        : codec.serialize?.(node, { childrenHtml: content });
    if (html !== null && !isString(html)) return undefined;
    hasStrings ||= html !== null;
    // A codec that writes a string, or nothing at all, does so for the whole element.
    for (const key of Object.keys(node)) says.add(key);
    return html;
  };

  /** Writes a type that no plugin and no tag stands for. */
  const writeUnknown = (
    node: ElementNode,
    content: string,
    place: Place
  ): string => {
    const spec = specOf?.(node, [...path]);
    if (isObj(spec)) return writeSpec({ ...spec, children: CONTENT }, content);
    const { type } = node;
    if (!isSilent) {
      const message = `No HTML encoder for "${type}".`;
      lose({ action: 'replaced', kind: 'element', message, owner: type });
    }
    return writeElement(place === 'block' ? 'div' : 'span', {}, {}, content);
  };

  /** Adds what plugins say about the properties of a block. */
  const patchLook = (
    node: ElementNode,
    look: HtmlLook,
    says: Set<string>
  ): HtmlLook => {
    let { attributes, css } = look;
    for (const codec of codecs?.properties ?? []) {
      const { key } = codec;
      if (node[key] === undefined) continue;
      const given = codec.encode?.({
        node,
        pluginState: stateFor(codec),
        preserve: (...keys: string[]) => {
          for (const name of keys) says.add(name);
        },
        value: node[key],
      });
      if (!isObj(given)) continue;
      const own = lookOf('div', given);
      attributes = { ...attributes, ...own.attributes };
      css = { ...css, ...own.css };
      says.add(key);
    }
    return { attributes, css };
  };

  /** Writes an element with its first tag as the properties around it want it. */
  const writeOwn = (
    node: ElementNode,
    place: Place,
    look: HtmlLook,
    says: Set<string>
  ): string => {
    const codec = codecs?.elements.get(node.type);
    const [only] = node.children;
    // The marks around a void element stand on the empty text in it.
    const marked =
      codec?.isInline &&
      codec.isVoid &&
      node.children.length === 1 &&
      isTextNode(only)
        ? only
        : null;
    const { html: content, isFragile: needsSpaces } = marked
      ? { html: '', isFragile: false }
      : place === 'block' || isCode(node)
        ? writeContent(node.children, isCode(node))
        : { html: writeNodes(node.children, place), isFragile: false };
    const css = needsSpaces
      ? { ...look.css, 'white-space': 'pre-wrap' }
      : look.css;
    const full: HtmlLook = { attributes: look.attributes, css };
    const isPlain = !hasNames(full.attributes) && !hasNames(css);
    const dress = (html: string): string => {
      const dressed = isPlain ? html : addToFirstTag(html, full);
      if (!marked) return dressed;
      path.push(0);
      const wrapped = writeMarks(marked, dressed);
      path.pop();
      return wrapped;
    };

    const own = codec && encode(codec, node, content, says);
    if (own === null) return '';
    if (own !== undefined) return dress(own);
    if (isLink(node)) {
      for (const key of ['rel', 'target', 'url']) says.add(key);
      return dress(writeLink(node, content));
    }
    if (isImage(node)) {
      for (const key of [
        'alt',
        'naturalHeight',
        'naturalWidth',
        'url',
        'width',
      ]) {
        says.add(key);
      }
      return writeImage(node, content, place, full);
    }
    const shape: HtmlShape | null = shapeOf(node);
    if (!shape) {
      const html = dress(writeUnknown(node, content, place));
      // An element that is lost as a whole does not repeat its properties.
      for (const key of Object.keys(node)) says.add(key);
      return includeEditorAttrs ? addType(html, node) : html;
    }
    for (const key of shape.says ?? []) says.add(key);
    const id = /^h[1-6]$/.test(shape.tag) ? anchorOf(node) : undefined;
    const html = writeElement(
      shape.tag,
      { ...shape.attributes, id, ...full.attributes },
      { ...full.css, ...shape.css },
      shape.inner ? shape.inner(content) : content
    );
    return includeEditorAttrs && !PLAIN_TAG.test(shape.tag)
      ? addType(html, node)
      : html;
  };
  const addType = (html: string, { type }: ElementNode): string =>
    addToFirstTag(html, { attributes: { 'data-node-type': type }, css: {} });

  const writeNode = (node: ElementNode, place: Place): string => {
    const says = new Set<string>();
    if (place !== 'block') {
      const html = writeOwn(node, place, NO_LOOK, says);
      loseRest(node, says);
      return html;
    }
    const marker = markerOf(node);
    const placed = readPlacement(node, marker, indents);
    const own = readLook(node, known);
    for (const key of [...placed.says, ...own.says]) says.add(key);
    const look = patchLook(node, own, says);
    const html = writeOwn(
      node,
      place,
      marker
        ? look
        : {
            attributes: { ...placed.attributes, ...look.attributes },
            css: { ...placed.css, ...look.css },
          },
      says
    );
    loseRest(node, says);
    return marker && html ? writeListItem(marker, placed, html) : html;
  };

  const html = writeRoot('main', children, basePath);
  for (const name of Object.keys(roots ?? {})) {
    if (visited.has(name)) continue;
    report({
      code: 'html-unsupported-root',
      impact: 'lossy',
      message: `Omitted root "${name}".`,
      root: name,
      severity: 'warning',
    });
  }
  return hasStrings
    ? dropAttributes(html, (name) => PAGE_NAME.test(name))
    : html;
};
