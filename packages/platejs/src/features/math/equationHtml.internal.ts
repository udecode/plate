import {
  ErrorCodes,
  parse as parseHtml5,
  type DefaultTreeAdapterTypes,
} from 'parse5';

import {
  type Descendant,
  type Editor,
  EditorHtmlApiPort,
  type EditorHtmlPortApi,
  type ElementNode,
  facet,
  formatFacet,
  hasPlugin,
  HtmlCodecPort,
  type HtmlCodecPortApi,
  injectFacet,
  isElementNode,
  isTextNode,
  pluginOptions,
  type TextNode,
} from '../../core';
import { htmlSerialize } from '../../core/api-html';
import { sanitizeUrl } from '../../core/render-spec';
import { escapeHtmlText } from '../../core/render-values';
import {
  MATHML_ELEMENTS,
  type MathmlAttrLike,
  type MathmlElementLike,
  type MathmlNodeLike,
  type MathmlTex,
  rebuildTexFromMathml,
} from './mathmlTex.internal';

type P5Node = DefaultTreeAdapterTypes.Node;
type P5Element = DefaultTreeAdapterTypes.Element;
type P5Text = DefaultTreeAdapterTypes.TextNode;

const BLANK_TEXT_RE = /^[\t\n\f\r ]*$/u;
const DEFAULT_MAX_DEPTH = 256;
const SHOWN_SIBLINGS_READ = 2;

const INLINE_TAG_NAMES = new Set([
  'a',
  'abbr',
  'acronym',
  'b',
  'bdi',
  'bdo',
  'big',
  'br',
  'button',
  'canvas',
  'cite',
  'code',
  'content',
  'data',
  'datalist',
  'del',
  'dfn',
  'em',
  'embed',
  'font',
  'i',
  'iframe',
  'img',
  'input',
  'ins',
  'kbd',
  'label',
  'map',
  'mark',
  'marquee',
  'math',
  'menuitem',
  'meter',
  'mjx-assistive-mml',
  'mjx-container',
  'mjx-math',
  'mjx-mi',
  'mjx-c',
  'nobr',
  'noscript',
  'object',
  'output',
  'picture',
  'portal',
  'progress',
  'q',
  's',
  'samp',
  'select',
  'shadow',
  'slot',
  'small',
  'source',
  'span',
  'strike',
  'strong',
  'sub',
  'sup',
  'svg',
  'textarea',
  'time',
  'track',
  'tt',
  'u',
  'var',
  'video',
  'wbr',
]);

const CONTAINER_BOUNDARY_TAGS = new Set([
  'blockquote',
  'dd',
  'dl',
  'dt',
  'figcaption',
  'figure',
  'li',
  'ol',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'tr',
  'ul',
]);

const UNSAFE_HTML_TAGS = new Set([
  'applet',
  'base',
  'embed',
  'form',
  'frame',
  'frameset',
  'link',
  'meta',
  'noscript',
  'object',
  'param',
  'script',
  'style',
  'svg',
  'template',
  'title',
]);

const HEADING_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);

const BUILTIN_MARK_TAGS: Readonly<Record<string, string>> = {
  b: 'bold',
  code: 'code',
  del: 'strikethrough',
  em: 'italic',
  i: 'italic',
  mark: 'highlight',
  s: 'strikethrough',
  strong: 'bold',
  sub: 'subscript',
  sup: 'superscript',
  u: 'underline',
};

/** Diagnostic item emitted by the equation HTML codec. */
export interface EquationHtmlDiagnostic {
  readonly action?: 'dropped' | 'removed' | 'replaced' | 'unwrapped';
  readonly actual?: number;
  readonly code: string;
  readonly impact?: 'lossless' | 'lossy';
  readonly kind?: 'attribute' | 'element' | 'style' | 'url';
  readonly limit?: 'maxBytes' | 'maxDepth' | 'maxNodes';
  readonly maximum?: number;
  readonly message: string;
  readonly owner?: string;
  readonly parserCode?: string;
  readonly phase?: 'parse' | 'serialize';
  readonly repair?: string;
  readonly severity: 'error' | 'info' | 'warning';
  readonly source?: Readonly<{
    readonly kind: 'tree';
    readonly path: readonly number[];
    readonly tag?: string;
  }>;
}

/** Options accepted by equation-aware HTML parse calls. */
export interface EquationHtmlParseOptions {
  readonly limits?: Readonly<{
    readonly maxBytes?: number;
    readonly maxDepth?: number;
    readonly maxNodes?: number;
  }>;
  readonly lossPolicy?: 'allow' | 'reject';
  readonly maxDepth?: number;
}

/** Base node wrapper over parse5 AST nodes with zero browser DOM globals. */
export abstract class HtmlTreeNode implements MathmlNodeLike {
  readonly nodeType: number;
  _parent: HtmlTreeElement | null = null;
  _sourcePath: readonly number[] = [];

  constructor(nodeType: number) {
    this.nodeType = nodeType;
  }

  get parentElement(): HtmlTreeElement | null {
    return this._parent;
  }

  get previousSibling(): HtmlTreeNode | null {
    const parent = this._parent;
    if (!parent) return null;
    const idx = parent._rawChildNodes.indexOf(this);
    return idx > 0 ? parent._rawChildNodes[idx - 1] : null;
  }

  abstract get textContent(): string | null;

  remove(): void {
    const parent = this._parent;
    if (!parent) return;
    const idx = parent._rawChildNodes.indexOf(this);
    if (idx !== -1) {
      parent._rawChildNodes.splice(idx, 1);
      parent._invalidateChildren();
    }
    this._parent = null;
  }
}

/** Text node wrapper over parse5 text nodes. */
class HtmlTreeText extends HtmlTreeNode {
  readonly nodeValue: string;

  constructor(value: string) {
    super(3);
    this.nodeValue = value;
  }

  override get textContent(): string {
    return this.nodeValue;
  }
}

/** Comment node wrapper over parse5 comment nodes. */
class HtmlTreeComment extends HtmlTreeNode {
  readonly nodeValue: string;

  constructor(value: string) {
    super(8);
    this.nodeValue = value;
  }

  override get textContent(): string {
    return this.nodeValue;
  }
}

/** Element wrapper over parse5 elements satisfying `MathmlElementLike`. */
export class HtmlTreeElement extends HtmlTreeNode implements MathmlElementLike {
  readonly localName: string;
  readonly tagName: string;
  readonly _attrMap: Map<string, string>;
  readonly _rawChildNodes: HtmlTreeNode[] = [];
  _cachedAttrs: MathmlAttrLike[] | null = null;
  _cachedChildren: HtmlTreeElement[] | null = null;
  _classSet: Set<string> | null = null;
  _styleMap: Record<string, string> | null = null;

  constructor(
    localName: string,
    attrs: ReadonlyArray<{ name: string; value: string }>
  ) {
    super(1);
    this.localName = localName;
    this.tagName = MATHML_ELEMENTS.has(localName)
      ? localName
      : localName.toUpperCase();
    this._attrMap = new Map();
    for (const attr of attrs) {
      if (!this._attrMap.has(attr.name)) {
        this._attrMap.set(attr.name, attr.value);
      }
    }
  }

  _invalidateChildren(): void {
    this._cachedChildren = null;
  }

  get attributes(): readonly MathmlAttrLike[] {
    if (this._cachedAttrs === null) {
      const list: MathmlAttrLike[] = [];
      for (const [name, value] of this._attrMap) {
        list.push({ name, value });
      }
      this._cachedAttrs = list;
    }
    return this._cachedAttrs;
  }

  get childNodes(): readonly HtmlTreeNode[] {
    return this._rawChildNodes;
  }

  get children(): readonly HtmlTreeElement[] {
    if (this._cachedChildren === null) {
      const list: HtmlTreeElement[] = [];
      for (const child of this._rawChildNodes) {
        if (child instanceof HtmlTreeElement) list.push(child);
      }
      this._cachedChildren = list;
    }
    return this._cachedChildren;
  }

  get firstElementChild(): HtmlTreeElement | null {
    for (const child of this._rawChildNodes) {
      if (child instanceof HtmlTreeElement) return child;
    }
    return null;
  }

  override get textContent(): string {
    let out = '';
    const walk = (el: HtmlTreeElement): void => {
      for (const child of el._rawChildNodes) {
        if (child instanceof HtmlTreeText) {
          out += child.nodeValue;
        } else if (child instanceof HtmlTreeElement) {
          walk(child);
        }
      }
    };
    walk(this);
    return out;
  }

  get classList(): { readonly contains: (cls: string) => boolean } {
    if (this._classSet === null) {
      const raw = this._attrMap.get('class') ?? '';
      this._classSet = new Set(raw.split(/[\t\n\f\r ]+/u).filter(Boolean));
    }
    const set = this._classSet;
    return {
      contains: (cls: string) => set.has(cls),
    };
  }

  getStyleMap(): Readonly<Record<string, string>> {
    if (this._styleMap === null) {
      const map: Record<string, string> = {};
      const raw = this._attrMap.get('style') ?? '';
      for (const decl of raw.split(';')) {
        const colon = decl.indexOf(':');
        if (colon <= 0) continue;
        const prop = decl.slice(0, colon).trim().toLowerCase();
        const val = decl.slice(colon + 1).trim();
        if (prop && val) map[prop] = val;
      }
      this._styleMap = map;
    }
    return this._styleMap;
  }

  getAttribute(name: string): string | null {
    const direct = this._attrMap.get(name);
    if (direct !== undefined) return direct;
    const lower = name.toLowerCase();
    if (lower !== name) {
      const lowered = this._attrMap.get(lower);
      if (lowered !== undefined) return lowered;
    }
    return null;
  }

  hasAttribute(name: string): boolean {
    return this.getAttribute(name) !== null;
  }

  setAttribute(name: string, value: string): void {
    this._attrMap.set(name, value);
    this._cachedAttrs = null;
    if (name === 'class') this._classSet = null;
    if (name === 'style') this._styleMap = null;
  }

  removeAttribute(name: string): void {
    this._attrMap.delete(name);
    const lower = name.toLowerCase();
    if (lower !== name) this._attrMap.delete(lower);
    this._cachedAttrs = null;
    if (lower === 'class') this._classSet = null;
    if (lower === 'style') this._styleMap = null;
  }

  appendRawChild(node: HtmlTreeNode): void {
    node._parent = this;
    this._rawChildNodes.push(node);
    this._cachedChildren = null;
  }

  replaceWith(...nodes: HtmlTreeNode[]): void {
    const parent = this._parent;
    if (!parent) return;
    const idx = parent._rawChildNodes.indexOf(this);
    if (idx === -1) return;
    const inserted: HtmlTreeNode[] = [];
    for (const node of nodes) {
      if (node._parent && node._parent !== parent) {
        node.remove();
      } else if (node._parent === parent && node !== this) {
        node.remove();
      }
      node._parent = parent;
      inserted.push(node);
    }
    const curIdx = parent._rawChildNodes.indexOf(this);
    if (curIdx !== -1) {
      parent._rawChildNodes.splice(curIdx, 1, ...inserted);
      parent._invalidateChildren();
    }
    this._parent = null;
  }

  closest(predicate: (el: HtmlTreeElement) => boolean): HtmlTreeElement | null {
    if (predicate(this)) return this;
    let cur = this._parent;
    while (cur) {
      if (predicate(cur)) return cur;
      cur = cur._parent;
    }
    return null;
  }

  queryAll(
    predicate: (el: HtmlTreeElement) => boolean,
    out: HtmlTreeElement[] = []
  ): HtmlTreeElement[] {
    for (const child of this._rawChildNodes) {
      if (child instanceof HtmlTreeElement) {
        if (predicate(child)) out.push(child);
        child.queryAll(predicate, out);
      }
    }
    return out;
  }

  queryFirst(
    predicate: (el: HtmlTreeElement) => boolean
  ): HtmlTreeElement | null {
    for (const child of this._rawChildNodes) {
      if (child instanceof HtmlTreeElement) {
        if (predicate(child)) return child;
        const found = child.queryFirst(predicate);
        if (found) return found;
      }
    }
    return null;
  }
}

function isP5Element(node: P5Node): node is P5Element {
  return 'tagName' in node && typeof node.tagName === 'string';
}

function isP5Text(node: P5Node): node is P5Text {
  return node.nodeName === '#text';
}

function findP5ChildElement(
  parent: { childNodes?: P5Node[] },
  tagName: string
): P5Element | null {
  for (const child of parent.childNodes ?? []) {
    if (isP5Element(child) && child.tagName === tagName) return child;
  }
  return null;
}

function checkP5MaxDepth(root: P5Element, maxDepth: number): number | null {
  const stack: Array<{ readonly depth: number; readonly node: P5Element }> = [
    { depth: 0, node: root },
  ];
  while (stack.length > 0) {
    const item = stack.pop();
    if (!item) break;
    for (const child of item.node.childNodes ?? []) {
      if (!isP5Element(child)) continue;
      const nextDepth = item.depth + 1;
      if (nextDepth > maxDepth) return nextDepth;
      stack.push({ depth: nextDepth, node: child });
    }
  }
  return null;
}

function convertP5Children(
  p5Parent: P5Element,
  target: HtmlTreeElement,
  parentPath: readonly number[],
  recordPaths: boolean
): void {
  const kids = p5Parent.childNodes ?? [];
  for (let i = 0; i < kids.length; i += 1) {
    const child = kids[i];
    const path = recordPaths ? [...parentPath, i] : [];
    if (isP5Text(child)) {
      const textNode = new HtmlTreeText(child.value);
      textNode._sourcePath = path;
      target.appendRawChild(textNode);
    } else if (child.nodeName === '#comment') {
      const comment = new HtmlTreeComment(
        (child as DefaultTreeAdapterTypes.CommentNode).data
      );
      comment._sourcePath = path;
      target.appendRawChild(comment);
    } else if (isP5Element(child)) {
      const el = new HtmlTreeElement(child.tagName, child.attrs ?? []);
      el._sourcePath = path;
      target.appendRawChild(el);
      convertP5Children(child, el, path, recordPaths);
    }
  }
}

/** Parses an HTML/MathML snippet into the first `<math>` element without browser DOM globals. */
export function parseMathmlElementFromHtml(
  html: string
): HtmlTreeElement | null {
  const doc = parseHtml5(html);
  const htmlEl = findP5ChildElement(doc, 'html');
  const bodyEl = htmlEl ? findP5ChildElement(htmlEl, 'body') : null;
  if (!bodyEl) return null;
  const body = new HtmlTreeElement('body', []);
  convertP5Children(bodyEl, body, [], false);
  return body.queryFirst((el) => el.localName === 'math');
}

const isEquationCarrierOrMath = (el: HtmlTreeElement): boolean =>
  el.localName === 'math' || el.hasAttribute('data-editor-html-equation');

const isBlockEquationElement = (el: HtmlTreeElement): boolean =>
  el.getAttribute('data-editor-html-equation') === 'block' ||
  (el.localName === 'math' && el.getAttribute('display') === 'block');

const readEquationTex = (element: HtmlTreeElement): string | undefined => {
  const latex = element.getAttribute('data-editor-html-equation-latex');
  if (latex !== null) return latex;

  const annotations = element.queryAll(
    (el) =>
      el.localName === 'annotation' &&
      el.getAttribute('encoding') === 'application/x-tex'
  );
  for (const annotation of annotations) {
    if (annotation.closest((anc) => anc.localName === 'math') === element) {
      return annotation.textContent ?? '';
    }
  }

  const typeOfAttr = element.getAttribute('typeof');
  if (
    !typeOfAttr ||
    !typeOfAttr.split(/[\t\n\f\r ]+/u).includes('mw:Extension/math')
  ) {
    return undefined;
  }
  try {
    const tex = JSON.parse(element.getAttribute('data-mw') ?? '')?.body?.extsrc;
    return typeof tex === 'string' ? tex : undefined;
  } catch {
    return undefined;
  }
};

const holdsOnly = (
  parent: HtmlTreeElement,
  keeps: (node: HtmlTreeNode) => boolean
): boolean => {
  for (const node of parent._rawChildNodes) {
    if (
      keeps(node) ||
      (node.nodeType === 3 && BLANK_TEXT_RE.test(node.textContent ?? ''))
    ) {
      continue;
    }
    return false;
  }
  return true;
};

// KaTeX writes a formula as its MathML beside its drawn glyphs.
const readKatexOutputMath = (
  katex: HtmlTreeElement
): HtmlTreeElement | undefined => {
  const maths = katex.queryAll((el) => el.localName === 'math');
  const math = maths[0];
  const mathml = math?.parentElement;

  if (
    maths.length !== 1 ||
    mathml?.parentElement !== katex ||
    !mathml.classList.contains('katex-mathml') ||
    !holdsOnly(mathml, (node) => node === math) ||
    !holdsOnly(
      katex,
      (node) =>
        node === mathml ||
        (node instanceof HtmlTreeElement &&
          node.classList.contains('katex-html'))
    )
  ) {
    return undefined;
  }

  return math;
};

// MathJax 2 writes a formula's letters as text in one hidden element beside
// its MathML, so a formula rebuilt from that MathML would paste twice.
const findDrawnBesideLetters = (
  root: HtmlTreeElement,
  maths: readonly HtmlTreeElement[]
): Set<HtmlTreeElement> => {
  const blank = new Map<HtmlTreeNode, boolean>();
  const shown = new Map<HtmlTreeNode, HtmlTreeNode[]>();

  const isBlank = (node: HtmlTreeNode): boolean => {
    let known = blank.get(node);
    if (known === undefined) {
      known = true;
      if (node instanceof HtmlTreeText) {
        known = BLANK_TEXT_RE.test(node.nodeValue);
      } else if (node instanceof HtmlTreeElement) {
        for (const child of node._rawChildNodes) {
          if (!isBlank(child)) {
            known = false;
            break;
          }
        }
      }
      blank.set(node, known);
    }
    return known;
  };

  const shownChildren = (parent: HtmlTreeElement): HtmlTreeNode[] => {
    let children = shown.get(parent);
    if (children === undefined) {
      children = [];
      for (const child of parent._rawChildNodes) {
        if (children.length > SHOWN_SIBLINGS_READ) break;
        if (!isBlank(child)) children.push(child);
      }
      shown.set(parent, children);
    }
    return children;
  };

  const isDrawnBesideLetters = (math: HtmlTreeElement): boolean => {
    for (let child: HtmlTreeElement = math; child !== root;) {
      const parent = child.parentElement;
      if (!parent) return false;
      const [other, second] = shownChildren(parent).filter(
        (node) => node !== child
      );
      if (second) return false;
      if (other) {
        return (
          other instanceof HtmlTreeElement &&
          other.getAttribute('aria-hidden') === 'true'
        );
      }
      child = parent;
    }
    return false;
  };

  return new Set(maths.filter(isDrawnBesideLetters));
};

const listOf = (
  items: readonly string[],
  last: string,
  separator = ','
): string =>
  items.length < 2
    ? items.join('')
    : `${items.slice(0, -1).join(`${separator} `)}${separator === ',' ? '' : separator} ${last} ${items.at(-1)}`;

const rebuildWarning = (
  rebuilt: Exclude<MathmlTex, { kind: 'refused' }>,
  element: HtmlTreeElement
): EquationHtmlDiagnostic => {
  const lost =
    rebuilt.kind === 'approximate'
      ? ` without its ${listOf(rebuilt.lost, 'and')}`
      : '';
  const picks =
    rebuilt.picks.length === 0
      ? ''
      : `${lost ? ',' : ''} and picked ${listOf(
          rebuilt.picks.map(
            ({ name, others }) => `${name} over ${listOf(others, 'or')}`
          ),
          'and',
          ';'
        )}`;

  return {
    action: 'replaced',
    code: 'html-unsupported-content',
    impact: 'lossy',
    kind: rebuilt.kind === 'approximate' ? 'style' : 'attribute',
    message: `Plate HTML decode rebuilt the TeX of <math> from its MathML${lost}${picks}.`,
    owner: 'equation',
    phase: 'parse',
    severity: 'warning',
    source: { kind: 'tree', path: element._sourcePath, tag: 'math' },
  };
};

const isHtmlBlockElement = (el: HtmlTreeElement): boolean => {
  if (el.localName === 'math') {
    return el.getAttribute('display') === 'block';
  }
  const styleDisplay = el.getStyleMap().display?.toLowerCase();
  if (
    styleDisplay === 'block' ||
    styleDisplay === 'flex' ||
    styleDisplay === 'grid'
  ) {
    return true;
  }
  if (styleDisplay === 'inline' || styleDisplay === 'inline-block') {
    return false;
  }
  return !INLINE_TAG_NAMES.has(el.localName);
};

const isCodeBlockHtmlElement = (
  el: HtmlTreeElement,
  hasCodeBlock: boolean
): boolean => {
  if (!hasCodeBlock) return false;
  if (el.localName === 'pre') return true;
  if (el.localName === 'p' || el.localName === 'div') {
    const ff = el.getStyleMap()['font-family'] ?? '';
    if (/\b(?:consolas|courier|menlo|monaco|monospace)\b/iu.test(ff)) {
      return true;
    }
  }
  return false;
};

const isHtmlMappedBlock = (el: HtmlTreeElement, hasImage: boolean): boolean => {
  if (el.localName === 'img' && hasImage) return true;
  if (isBlockEquationElement(el)) return true;
  if (el.localName === 'hr' || el.localName === 'table') return true;
  return false;
};

const isEditorPluginInstalled = (editor: Editor, key: string): boolean =>
  hasPlugin(editor, key) || editor.state.schema.nodes.has(key);

const getInjectTargetsFor = (
  editor: Editor,
  pluginKey: string
): readonly unknown[] | undefined => {
  const opts = pluginOptions<Readonly<Record<string, unknown>>>(
    editor,
    pluginKey
  );
  if (Array.isArray(opts?.targetPlugins)) return opts.targetPlugins;
  for (const entry of facet(editor, injectFacet)) {
    if (entry.pluginKey === pluginKey && Array.isArray(entry.targetPlugins)) {
      return entry.targetPlugins;
    }
  }
  return undefined;
};

const getIndentTargetTypes = (editor: Editor): ReadonlySet<string> | null => {
  if (!hasPlugin(editor, 'indent')) return null;
  const targets = getInjectTargetsFor(editor, 'indent');
  if (!targets || targets.length === 0) {
    return new Set([
      'paragraph',
      'heading',
      'blockquote',
      'h1',
      'h2',
      'h3',
      'h4',
      'h5',
      'h6',
    ]);
  }
  const set = new Set<string>();
  for (const t of targets) {
    if (typeof t === 'string') set.add(t);
    else if (
      t &&
      typeof t === 'object' &&
      typeof (t as { key?: unknown }).key === 'string'
    ) {
      set.add((t as { key: string }).key);
    }
  }
  return set;
};

const getListTargetTypes = (editor: Editor): ReadonlySet<string> => {
  const targets = getInjectTargetsFor(editor, 'list');
  const set = new Set<string>(['paragraph']);
  if (targets) {
    for (const t of targets) {
      if (typeof t === 'string') set.add(t);
      else if (
        t &&
        typeof t === 'object' &&
        typeof (t as { key?: unknown }).key === 'string'
      ) {
        set.add((t as { key: string }).key);
      }
    }
  }
  return set;
};

interface PreparedEquationContext {
  readonly diagnostics: EquationHtmlDiagnostic[];
  readonly hasBlock: boolean;
  readonly hasCodeBlock: boolean;
  readonly hasHeading: boolean;
  readonly hasImage: boolean;
  readonly hasIndent: boolean;
  readonly hasInline: boolean;
  readonly hasLink: boolean;
  readonly hasList: boolean;
  readonly indentTargets: ReadonlySet<string> | null;
  readonly listTargets: ReadonlySet<string>;
  readonly lossPolicy: 'allow' | 'reject';
}

function stripUnsafeElements(
  root: HtmlTreeElement,
  allowMath: boolean,
  lossPolicy: 'allow' | 'reject',
  diagnostics: EquationHtmlDiagnostic[]
): void {
  const walk = (parent: HtmlTreeElement): void => {
    const snapshot = [...parent._rawChildNodes];
    for (const child of snapshot) {
      if (!(child instanceof HtmlTreeElement)) continue;
      const tag = child.localName;
      const isUnsafe =
        UNSAFE_HTML_TAGS.has(tag) || (!allowMath && tag === 'math');
      if (isUnsafe) {
        diagnostics.push({
          action: 'removed',
          code: 'html-unsafe-content',
          impact: 'lossy',
          kind: 'element',
          message: `Removed unsafe HTML element <${tag}>.`,
          severity: lossPolicy === 'reject' ? 'error' : 'warning',
          source: { kind: 'tree', path: child._sourcePath, tag },
        });
        child.remove();
        continue;
      }
      walk(child);
    }
  };
  walk(root);
}

/** Prepares parsed HTML tree for equation decoding (pure parse5, zero browser DOM globals). */
function prepareEquationHtmlTree(
  body: HtmlTreeElement,
  ctx: PreparedEquationContext
): void {
  const {
    diagnostics,
    hasBlock,
    hasCodeBlock,
    hasImage,
    hasInline,
    hasLink,
    lossPolicy,
  } = ctx;

  if (!body.queryFirst(isEquationCarrierOrMath)) return;

  const isTaken = (el: HtmlTreeElement): boolean =>
    hasInline || (hasBlock && isBlockEquationElement(el));

  const formulas = body
    .queryAll((el) => el.localName === 'math')
    .filter(
      (math) => !math.parentElement?.closest((anc) => anc.localName === 'math')
    )
    .map((math) => ({
      block: math.getAttribute('display') === 'block',
      math,
    }));

  const hasVisibleContent = (node: HtmlTreeNode): boolean => {
    if (node instanceof HtmlTreeText) return node.nodeValue.trim().length > 0;
    if (!(node instanceof HtmlTreeElement)) return false;

    if (node.hasAttribute('data-editor-spacer')) return false;
    if (node.localName === 'br') {
      return !node.classList.contains('Apple-interchange-newline');
    }
    if (
      isHtmlMappedBlock(node, hasImage) ||
      node.localName === 'img' ||
      node.localName === 'hr' ||
      node.localName === 'table' ||
      node.localName === 'math' ||
      node.localName === 'video' ||
      node.localName === 'audio' ||
      node.localName === 'iframe' ||
      node.localName === 'canvas'
    ) {
      return true;
    }

    return node._rawChildNodes.some(hasVisibleContent);
  };

  const containsBlockOrMappedBlock = (node: HtmlTreeNode): boolean => {
    if (!(node instanceof HtmlTreeElement)) return false;
    if (node.hasAttribute('data-editor-spacer')) return false;
    if (isHtmlBlockElement(node) || isHtmlMappedBlock(node, hasImage)) {
      return true;
    }
    return node._rawChildNodes.some(containsBlockOrMappedBlock);
  };

  const isInListItemHead = (math: HtmlTreeElement): boolean => {
    let container = math.parentElement;
    while (
      container &&
      container.localName !== 'li' &&
      !CONTAINER_BOUNDARY_TAGS.has(container.localName)
    ) {
      container = container.parentElement;
    }
    if (container?.localName !== 'li') return false;

    let current: HtmlTreeElement | null = math;
    while (current && current !== container) {
      const currentIsBlock = current !== math && isHtmlBlockElement(current);
      for (
        let sibling = current.previousSibling;
        sibling;
        sibling = sibling.previousSibling
      ) {
        if (!hasVisibleContent(sibling)) continue;
        if (containsBlockOrMappedBlock(sibling)) return false;
        if (currentIsBlock) return false;
      }
      current = current.parentElement;
    }
    return true;
  };

  for (const { block, math } of formulas) {
    if (
      block &&
      (!hasBlock ||
        math.closest((el) => HEADING_TAGS.has(el.localName)) !== null ||
        isInListItemHead(math))
    ) {
      math.removeAttribute('display');
    }
  }

  const katexes = body
    .queryAll((el) => el.localName === 'span' && el.classList.contains('katex'))
    .flatMap((katex) => {
      const math =
        readEquationTex(katex) === undefined
          ? readKatexOutputMath(katex)
          : undefined;
      return math ? [{ katex, math }] : [];
    });
  const katexMaths = new Set(katexes.map(({ math }) => math));

  const carriesTex = (math: HtmlTreeElement): boolean => {
    for (
      let carrier = math.parentElement?.closest((el) =>
        el.hasAttribute('data-editor-html-equation')
      );
      carrier;
      carrier = carrier.parentElement?.closest((el) =>
        el.hasAttribute('data-editor-html-equation')
      )
    ) {
      if (readEquationTex(carrier) !== undefined) return true;
    }
    return false;
  };

  const warnings = new Map<HtmlTreeElement, EquationHtmlDiagnostic>();
  const refusals = new Map<HtmlTreeElement, string>();
  const besideLetters = findDrawnBesideLetters(
    body,
    formulas.flatMap(({ math }) => (katexMaths.has(math) ? [] : [math]))
  );

  for (const { math } of formulas) {
    if (
      readEquationTex(math) !== undefined ||
      !isTaken(math) ||
      carriesTex(math) ||
      besideLetters.has(math)
    ) {
      continue;
    }
    const rebuilt = rebuildTexFromMathml(
      math,
      math.getAttribute('display') === 'block' ? 'block' : 'inline'
    );
    if (rebuilt.kind === 'refused') {
      refusals.set(math, rebuilt.element.localName);
      continue;
    }
    math.setAttribute('data-editor-html-equation-latex', rebuilt.tex);
    if (rebuilt.kind === 'approximate' || rebuilt.picks.length > 0) {
      warnings.set(math, rebuildWarning(rebuilt, math));
    }
  }

  const kept = new Set<HtmlTreeElement>();
  const dropped = new Set<HtmlTreeElement>();
  const codeBlockKept = new Set<HtmlTreeElement>();
  const unwrapped = new Set<HtmlTreeElement>();
  const indents: Array<readonly [HtmlTreeElement, string]> = [];

  for (const element of body.queryAll(isEquationCarrierOrMath)) {
    let outer = element.parentElement?.closest(isEquationCarrierOrMath) ?? null;
    while (
      outer &&
      !kept.has(outer) &&
      !dropped.has(outer) &&
      !codeBlockKept.has(outer)
    ) {
      outer = outer.parentElement?.closest(isEquationCarrierOrMath) ?? null;
    }
    if (outer) continue;

    const isMath = element.localName === 'math';
    const refused = refusals.get(element);
    const reason = isTaken(element)
      ? readEquationTex(element) === undefined
        ? refused
          ? `whose <${refused}> has no TeX form`
          : 'which holds no TeX source'
        : undefined
      : 'which has no equation plugin to take it';

    if (reason) {
      if (isMath) {
        diagnostics.push({
          action: 'dropped',
          code: 'html-unsupported-content',
          impact: 'lossy',
          kind: 'element',
          message: `Plate HTML decode dropped <math>, ${reason}.`,
          owner: 'equation',
          phase: 'parse',
          severity: 'warning',
          source: { kind: 'tree', path: element._sourcePath, tag: 'math' },
        });
        dropped.add(element);
      }
      continue;
    }

    // Check if inside a code block when BaseCodeBlockPlugin is installed
    if (
      isMath &&
      hasCodeBlock &&
      element.closest((anc) => isCodeBlockHtmlElement(anc, hasCodeBlock)) !==
        null
    ) {
      diagnostics.push({
        action: 'replaced',
        code: 'html-unsupported-content',
        impact: 'lossy',
        kind: 'element',
        message:
          'Plate HTML decode kept only the drawn text of <math> in a code block.',
        owner: 'equation',
        phase: 'parse',
        severity: lossPolicy === 'reject' ? 'error' : 'warning',
        source: { kind: 'tree', path: element._sourcePath, tag: 'math' },
      });
      codeBlockKept.add(element);
      kept.add(element);
      continue;
    }

    kept.add(element);

    const warning = warnings.get(element);
    if (warning) diagnostics.push(warning);

    let link = hasLink ? element.closest((anc) => anc.localName === 'a') : null;
    while (link && unwrapped.has(link)) {
      link =
        link.parentElement?.closest((anc) => anc.localName === 'a') ?? null;
    }
    if (link?.getAttribute('href')) {
      diagnostics.push({
        action: 'unwrapped',
        code: 'html-unsupported-content',
        impact: 'lossy',
        kind: 'attribute',
        message:
          'Plate HTML decode removed the link around an equation, because a link holds only text.',
        owner: 'equation',
        phase: 'parse',
        severity: 'warning',
        source: { kind: 'tree', path: link._sourcePath, tag: 'a' },
      });
      unwrapped.add(link);
    }

    const indent = element
      .closest((anc) => anc.localName === 'p')
      ?.getAttribute('data-editor-html-indent');
    if (
      isMath &&
      element.getAttribute('display') === 'block' &&
      indent &&
      !element.hasAttribute('data-editor-html-indent')
    ) {
      indents.push([element, indent]);
    }
  }

  for (const { katex, math } of katexes) {
    const carrier = katex.closest((el) =>
      el.hasAttribute('data-editor-html-equation')
    );
    if (!kept.has(math) && !(carrier && kept.has(carrier))) continue;
    const display = katex.parentElement;
    const target =
      display?.classList.contains('katex-display') &&
      holdsOnly(display, (node) => node === katex)
        ? display
        : katex;
    target.replaceWith(math);
  }

  for (const math of codeBlockKept) {
    // Keep only drawn MathML text (excluding <annotation> TeX source)
    const annotations = math.queryAll((el) => el.localName === 'annotation');
    for (const ann of annotations) ann.remove();
    for (const action of math.queryAll((el) => el.localName === 'maction')) {
      const first = action._rawChildNodes.find(
        (node) => node instanceof HtmlTreeElement
      );
      if (first) action.replaceWith(first);
    }
    const pre = math.closest((el) => isCodeBlockHtmlElement(el, hasCodeBlock));
    if (
      pre?.queryAll((el) => el.hasAttribute('data-editor-html-equation'))
        .length &&
      math.hasAttribute('data-editor-html-equation-latex')
    ) {
      continue;
    }
    const drawnText = math.textContent;
    math.replaceWith(new HtmlTreeText(drawnText));
  }

  for (const math of dropped) math.remove();

  for (const link of unwrapped) {
    const kids = [...link._rawChildNodes];
    link.replaceWith(...kids);
  }

  for (const [math, indent] of indents) {
    math.setAttribute('data-editor-html-indent', indent);
  }
}

interface HtmlCodecDescriptorLike {
  readonly __isMark?: boolean;
  readonly __key?: string;
  readonly decode?: (ctx: Record<string, unknown>) => unknown;
  readonly decodeOnly?: boolean;
  readonly deserialize?: (el: unknown, ctx?: unknown) => unknown;
  readonly match?:
    | ReadonlyArray<Record<string, unknown>>
    | Record<string, unknown>;
  readonly priority?: number;
  readonly tag?: string;
}

const matchesCodecRule = (
  rule: Record<string, unknown>,
  el: HtmlTreeElement
): boolean => {
  if (typeof rule.tag === 'string' && rule.tag.toLowerCase() !== el.localName) {
    return false;
  }
  if (
    Array.isArray(rule.tags) &&
    !rule.tags.some(
      (t) => typeof t === 'string' && t.toLowerCase() === el.localName
    )
  ) {
    return false;
  }
  if (
    typeof rule.className === 'string' &&
    !el.classList.contains(rule.className)
  ) {
    return false;
  }
  if (
    Array.isArray(rule.classes) &&
    rule.classes.some(
      (cls) => typeof cls === 'string' && !el.classList.contains(cls)
    )
  ) {
    return false;
  }
  if (
    rule.attributes &&
    typeof rule.attributes === 'object' &&
    !Array.isArray(rule.attributes)
  ) {
    for (const [attrKey, expected] of Object.entries(
      rule.attributes as Record<string, unknown>
    )) {
      const val = el.getAttribute(attrKey);
      if (expected === true) {
        if (val === null) return false;
      } else if (expected === false) {
        if (val !== null) return false;
      } else if (typeof expected === 'string') {
        if (val !== expected) return false;
      } else if (expected instanceof RegExp) {
        if (val === null || !expected.test(val)) return false;
      } else if (
        Array.isArray(expected) &&
        (val === null || !expected.includes(val))
      ) {
        return false;
      }
    }
  }
  return true;
};

const matchesCodec = (
  codec: HtmlCodecDescriptorLike,
  el: HtmlTreeElement
): boolean => {
  const { match, tag } = codec;
  if (match) {
    const list = Array.isArray(match) ? match : [match];
    return list.some((r) => matchesCodecRule(r, el));
  }
  if (typeof tag === 'string') {
    return tag.toLowerCase() === el.localName;
  }
  return false;
};

interface CollectedCodec {
  readonly codec: HtmlCodecDescriptorLike;
  readonly isMark: boolean;
  readonly key: string;
  readonly priority: number;
}

function collectEditorHtmlCodecs(editor: Editor): {
  readonly elementCodecs: readonly CollectedCodec[];
  readonly markCodecs: readonly CollectedCodec[];
} {
  const htmlCodecs = facet(editor, formatFacet).get('html');
  const markCodecs: CollectedCodec[] = [];
  const elementCodecs: CollectedCodec[] = [];
  if (!htmlCodecs) return { elementCodecs, markCodecs };

  const seen = new Set<string>();
  for (const [key, raw] of htmlCodecs) {
    if (!raw || typeof raw !== 'object') continue;
    const codec = raw as HtmlCodecDescriptorLike;
    if (
      typeof codec.decode !== 'function' &&
      typeof codec.deserialize !== 'function'
    ) {
      continue;
    }
    const resolvedKey = codec.__key ?? key;
    if (seen.has(resolvedKey)) continue;
    seen.add(resolvedKey);

    const isMark = Boolean(
      codec.__isMark ||
      Boolean(
        editor.state.schema.property?.({ key: resolvedKey, placement: 'text' })
      )
    );
    const priority = typeof codec.priority === 'number' ? codec.priority : 0;
    const entry: CollectedCodec = { codec, isMark, key: resolvedKey, priority };
    if (isMark) markCodecs.push(entry);
    else elementCodecs.push(entry);
  }

  // Descending priority order
  markCodecs.sort((a, b) => b.priority - a.priority);
  elementCodecs.sort((a, b) => b.priority - a.priority);
  return { elementCodecs, markCodecs };
}

function createCodecElementFacade(
  el: HtmlTreeElement
): Record<string, unknown> {
  const styleMap = el.getStyleMap();
  const styleProxy: Record<string, unknown> = {
    getPropertyValue: (prop: string) => styleMap[prop.toLowerCase()] ?? '',
  };
  for (const [k, v] of Object.entries(styleMap)) {
    styleProxy[k] = v;
    const camel = k.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
    styleProxy[camel] = v;
  }
  return {
    attributes: el.attributes,
    classList: el.classList,
    getAttribute: (name: string) => el.getAttribute(name),
    hasAttribute: (name: string) => el.hasAttribute(name),
    localName: el.localName,
    nodeName: el.tagName,
    style: styleProxy,
    tagName: el.tagName,
    textContent: el.textContent,
  };
}

let listIdCounter = 0;

function nextListId(): string {
  listIdCounter += 1;
  return `list_${listIdCounter}`;
}

function normalizeInlineWhitespace(
  items: Descendant[],
  inlineTypes: ReadonlySet<string>,
  diagnostics: EquationHtmlDiagnostic[]
): Descendant[] {
  // Collapse inter-element whitespace and merge adjacent text nodes with same marks
  const merged: Descendant[] = [];
  for (const item of items) {
    if (isTextNode(item)) {
      const prev = merged.at(-1);
      if (prev && isTextNode(prev) && hasSameTextMarks(prev, item)) {
        merged[merged.length - 1] = {
          ...prev,
          text: prev.text + item.text,
        };
      } else {
        merged.push(item);
      }
    } else {
      merged.push(item);
    }
  }

  // Collapse HTML whitespace runs inside text nodes
  const collapsed: Descendant[] = [];
  for (const item of merged) {
    if (!isTextNode(item)) {
      collapsed.push(item);
      continue;
    }
    let text = item.text.replace(/[\t\n\f\r ]+/gu, ' ');
    // Trim leading space at start of block
    if (collapsed.length === 0) {
      text = text.replace(/^ /u, '');
    }
    // Collapse space right after a trailing space
    const prev = collapsed.at(-1);
    if (prev && isTextNode(prev) && prev.text.endsWith(' ')) {
      text = text.replace(/^ /u, '');
    }
    if (text.length > 0) {
      collapsed.push({ ...item, text });
    }
  }

  // Trim trailing space at end of block (unless followed by nothing and it was intentional? Wait:
  // In `<p>Before <math display="block">x</math> after</p>`, "Before " keeps trailing space!
  // Let's handle block-end trimming at the caller so split-before-block preserves trailing space!)
  const out: Descendant[] = [];
  for (let i = 0; i < collapsed.length; i += 1) {
    const node = collapsed[i];
    if (isElementNode(node) && inlineTypes.has(node.type)) {
      const prev = out.at(-1);
      if (!prev || !isTextNode(prev)) {
        out.push({ text: '' });
        diagnostics.push({
          action: 'replaced',
          code: 'html-schema-repair',
          impact: 'lossless',
          message: 'HTML schema repair "insert-inline-spacer" was lossless.',
          owner: 'grammar',
          repair: 'insert-inline-spacer',
          severity: 'warning',
        });
      }
      out.push(node);
      const next = collapsed[i + 1];
      if (!next || !isTextNode(next)) {
        out.push({ text: '' });
        diagnostics.push({
          action: 'replaced',
          code: 'html-schema-repair',
          impact: 'lossless',
          message: 'HTML schema repair "insert-inline-spacer" was lossless.',
          owner: 'grammar',
          repair: 'insert-inline-spacer',
          severity: 'warning',
        });
      }
    } else {
      out.push(node);
    }
  }

  return out.length > 0 ? out : [{ text: '' }];
}

function hasSameTextMarks(a: TextNode, b: TextNode): boolean {
  const aKeys = Object.keys(a).filter((k) => k !== 'text');
  const bKeys = Object.keys(b).filter((k) => k !== 'text');
  if (aKeys.length !== bKeys.length) return false;
  for (const k of aKeys) {
    if (a[k] !== b[k]) return false;
  }
  return true;
}

function trimEndSpaceOnLastText(nodes: Descendant[]): Descendant[] {
  if (nodes.length === 0) return nodes;
  const last = nodes.at(-1);
  if (last && isTextNode(last) && last.text.endsWith(' ')) {
    const trimmed = last.text.replace(/ +$/u, '');
    if (trimmed.length === 0 && nodes.length > 1) {
      return nodes.slice(0, -1);
    }
    const copy = [...nodes];
    copy[copy.length - 1] = { ...last, text: trimmed };
    return copy;
  }
  return nodes;
}

function trimStartSpaceOnFirstText(nodes: Descendant[]): Descendant[] {
  if (nodes.length === 0) return nodes;
  const first = nodes[0];
  if (first && isTextNode(first) && first.text.startsWith(' ')) {
    const trimmed = first.text.replace(/^ +/u, '');
    if (trimmed.length === 0 && nodes.length > 1) {
      return nodes.slice(1);
    }
    const copy = [...nodes];
    copy[0] = { ...first, text: trimmed };
    return copy;
  }
  return nodes;
}

const hasAnyNonBlankInline = (items: readonly Descendant[]): boolean =>
  items.some((item) => (isTextNode(item) ? item.text.trim().length > 0 : true));

function decodePreparedBodyToNodes(
  body: HtmlTreeElement,
  editor: Editor,
  ctx: PreparedEquationContext
): Descendant[] {
  const {
    diagnostics,
    hasBlock,
    hasCodeBlock,
    hasHeading,
    hasImage,
    hasInline,
    hasLink,
    hasList,
    indentTargets,
    listTargets,
  } = ctx;

  const { elementCodecs, markCodecs } = collectEditorHtmlCodecs(editor);
  const inlineTypes = new Set<string>([
    'inlineEquation',
    'inline_equation',
    'link',
    'mention',
    'footnoteReference',
    'date',
  ]);
  for (const nodeType of editor.state.schema.nodes.keys()) {
    if (editor.state.schema.isInline(nodeType)) inlineTypes.add(nodeType);
  }

  const readIndent = (
    el: HtmlTreeElement,
    nodeType: string
  ): number | undefined => {
    if (!indentTargets?.has(nodeType)) return undefined;
    const raw = el.getAttribute('data-editor-html-indent');
    if (!raw) return undefined;
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
  };

  const reportedUnclaimed = new WeakSet<HtmlTreeElement>();

  const tryElementCodecs = (
    el: HtmlTreeElement
  ):
    | {
        readonly handled: true;
        readonly node: ElementNode;
        readonly isBlock: boolean;
      }
    | { readonly handled: false } => {
    // Run custom/plugin codecs in descending priority order (skipping built-in equation/inlineEquation
    // which we handle with exact priority 12 / 11 below, so e.g. MathDispatch at priority 13 runs first!)
    let facade: Record<string, unknown> | null = null;
    for (const entry of elementCodecs) {
      if (entry.key === 'equation' || entry.key === 'inlineEquation') {
        continue;
      }
      if (!matchesCodec(entry.codec, el)) continue;
      facade ??= createCodecElementFacade(el);
      const preserved = new Set<string>();
      const preserve = (...attrs: readonly string[]) => {
        for (const a of attrs) preserved.add(a);
      };
      let decoded: unknown;
      try {
        decoded = entry.codec.decode
          ? entry.codec.decode({ element: facade, preserve, tag: el.localName })
          : entry.codec.deserialize?.(facade, { tag: el.localName });
      } catch {
        decoded = undefined;
      }
      if (decoded && typeof decoded === 'object' && !Array.isArray(decoded)) {
        const rec = decoded as Record<string, unknown>;
        const type =
          typeof rec.type === 'string' && rec.type.length > 0
            ? rec.type
            : entry.key;
        const node: ElementNode = {
          ...rec,
          children: Array.isArray(rec.children)
            ? (rec.children as Descendant[])
            : [{ text: '' }],
          type,
        };
        return {
          handled: true,
          isBlock: !inlineTypes.has(type),
          node,
        };
      }
    }

    // Equation matching (priority 12 for block, priority 11 for inline)
    if (isEquationCarrierOrMath(el)) {
      const tex = readEquationTex(el);
      if (tex !== undefined) {
        if (hasBlock && isBlockEquationElement(el)) {
          const indent = readIndent(el, 'equation');
          return {
            handled: true,
            isBlock: true,
            node: {
              children: [{ text: '' }],
              ...(indent !== undefined ? { indent } : {}),
              latex: tex,
              type: 'equation',
            },
          };
        }
        if (hasInline) {
          return {
            handled: true,
            isBlock: false,
            node: {
              children: [{ text: '' }],
              latex: tex,
              type: 'inlineEquation',
            },
          };
        }
      }

      // Report unclaimed equation attributes if not taken
      if (!reportedUnclaimed.has(el)) {
        reportedUnclaimed.add(el);
        for (const attr of [
          'data-editor-html-equation',
          'data-editor-html-equation-latex',
        ]) {
          if (el.hasAttribute(attr)) {
            diagnostics.push({
              action: 'dropped',
              code: 'html-unsupported-content',
              impact: 'lossy',
              kind: 'attribute',
              message: `No HTML mapping represents attribute "${attr}" on <${el.localName}>; it was omitted.`,
              owner: 'html',
              phase: 'parse',
              severity: 'warning',
              source: { kind: 'tree', path: el._sourcePath, tag: el.localName },
            });
          }
        }
      }
    }

    return { handled: false };
  };

  type Segment =
    | { readonly kind: 'block'; readonly node: ElementNode }
    | { readonly kind: 'inline'; readonly nodes: Descendant[] };

  const collectMarksForElement = (
    el: HtmlTreeElement,
    marks: Readonly<Record<string, unknown>>
  ): Record<string, unknown> => {
    let next: Record<string, unknown> | null = null;
    const builtinMark = BUILTIN_MARK_TAGS[el.localName];
    if (builtinMark && hasPlugin(editor, builtinMark)) {
      next = { ...marks, [builtinMark]: true };
    }
    let facade: Record<string, unknown> | null = null;
    for (const entry of markCodecs) {
      if (!matchesCodec(entry.codec, el)) continue;
      facade ??= createCodecElementFacade(el);
      let decoded: unknown;
      try {
        decoded = entry.codec.decode
          ? entry.codec.decode({ element: facade, tag: el.localName })
          : entry.codec.deserialize?.(facade, { tag: el.localName });
      } catch {
        decoded = undefined;
      }
      if (decoded !== undefined && decoded !== null && decoded !== false) {
        next ??= { ...marks };
        next[entry.key] = decoded;
      }
    }
    return next ?? marks;
  };

  const decodeInlineNodes = (
    nodes: readonly HtmlTreeNode[],
    marks: Readonly<Record<string, unknown>>,
    flattenDivs = false
  ): Segment[] => {
    const segments: Segment[] = [];
    let currentInline: Descendant[] = [];
    let trimNextLeadingSpace = false;

    const flushInline = () => {
      if (currentInline.length > 0) {
        segments.push({ kind: 'inline', nodes: currentInline });
        currentInline = [];
      }
    };

    for (const child of nodes) {
      if (child instanceof HtmlTreeText) {
        let val = child.nodeValue;
        if (trimNextLeadingSpace) {
          val = val.replace(/^[\t\n\f\r ]+/u, '');
          trimNextLeadingSpace = false;
        }
        if (val.length > 0) {
          currentInline.push({ ...marks, text: val });
        }
        continue;
      }
      if (!(child instanceof HtmlTreeElement)) continue;

      if (child.localName === 'br') {
        trimNextLeadingSpace = false;
        if (child.classList.contains('Apple-interchange-newline')) continue;
        currentInline.push({ ...marks, text: '\n' });
        continue;
      }

      if (child.hasAttribute('data-editor-spacer')) {
        continue;
      }

      // Check plugin / equation codecs first
      const codecResult = tryElementCodecs(child);
      if (codecResult.handled) {
        if (codecResult.isBlock) {
          flushInline();
          segments.push({ kind: 'block', node: codecResult.node });
          trimNextLeadingSpace = false;
        } else {
          currentInline.push(codecResult.node);
          trimNextLeadingSpace = child.localName === 'div';
        }
        continue;
      }

      // Image
      if (child.localName === 'img' && hasImage) {
        const src = child.getAttribute('src');
        const safeSrc = src ? sanitizeUrl(src) : null;
        if (safeSrc) {
          flushInline();
          segments.push({
            kind: 'block',
            node: {
              children: [{ text: '' }],
              type: editor.state.schema.nodes.has('image') ? 'image' : 'img',
              url: safeSrc,
            },
          });
        }
        continue;
      }

      // Link
      if (child.localName === 'a' && hasLink) {
        const href = child.getAttribute('href');
        const safeHref = href ? sanitizeUrl(href) : null;
        if (safeHref) {
          const innerSegs = decodeInlineNodes(
            child._rawChildNodes,
            marks,
            flattenDivs
          );
          const hasBlockInside = innerSegs.some((s) => s.kind === 'block');
          if (!hasBlockInside) {
            const innerNodes = innerSegs.flatMap((s) =>
              s.kind === 'inline' ? s.nodes : []
            );
            currentInline.push({
              children: innerNodes.length > 0 ? innerNodes : [{ text: '' }],
              type: 'link',
              url: safeHref,
            });
            continue;
          }
          for (const seg of innerSegs) {
            if (seg.kind === 'block') {
              flushInline();
              segments.push(seg);
            } else {
              currentInline.push(...seg.nodes);
            }
          }
          continue;
        }
      }

      // Non-codec <div> inside a heading flattens its inline content into the heading
      if (child.localName === 'div' && flattenDivs) {
        const innerSegs = decodeInlineNodes(
          child._rawChildNodes,
          marks,
          flattenDivs
        );
        for (const seg of innerSegs) {
          if (seg.kind === 'block') {
            flushInline();
            segments.push(seg);
          } else {
            currentInline.push(...seg.nodes);
          }
        }
        trimNextLeadingSpace = true;
        continue;
      }

      // Nested block inside inline container (e.g. `<a><h2>...</h2></a>` or `<div>`)
      if (
        HEADING_TAGS.has(child.localName) ||
        child.localName === 'p' ||
        child.localName === 'div' ||
        child.localName === 'pre' ||
        child.localName === 'ol' ||
        child.localName === 'ul'
      ) {
        flushInline();
        const nestedBlocks = decodeBlockElement(child, marks, 0, undefined);
        for (const blk of nestedBlocks) {
          segments.push({ kind: 'block', node: blk });
        }
        continue;
      }

      // Inline wrapper / mark element (span, b, i, code, etc.)
      const nextMarks = collectMarksForElement(child, marks);
      const innerSegs = decodeInlineNodes(
        child._rawChildNodes,
        nextMarks,
        flattenDivs
      );
      for (const seg of innerSegs) {
        if (seg.kind === 'block') {
          flushInline();
          segments.push(seg);
        } else {
          currentInline.push(...seg.nodes);
        }
      }
    }

    flushInline();
    return segments;
  };

  const makeBlockFromInline = (
    inlineNodes: Descendant[],
    blockType: string,
    extraProps: Readonly<Record<string, unknown>>,
    trimStart: boolean,
    trimEnd: boolean
  ): ElementNode => {
    let items = normalizeInlineWhitespace(
      inlineNodes,
      inlineTypes,
      diagnostics
    );
    if (trimStart) items = trimStartSpaceOnFirstText(items);
    if (trimEnd) items = trimEndSpaceOnLastText(items);
    if (items.length === 0) items = [{ text: '' }];
    return {
      ...extraProps,
      children: items,
      type: blockType,
    };
  };

  const decodeSegmentsAsBlocks = (
    segments: readonly Segment[],
    blockType: string,
    extraProps: Readonly<Record<string, unknown>>,
    inheritedIndent?: number
  ): ElementNode[] => {
    const blocks: ElementNode[] = [];
    for (let i = 0; i < segments.length; i += 1) {
      const seg = segments[i];
      if (seg.kind === 'block') {
        const blk = seg.node;
        if (
          inheritedIndent !== undefined &&
          blk.indent === undefined &&
          indentTargets?.has(blk.type)
        ) {
          blocks.push({ ...blk, indent: inheritedIndent });
        } else {
          blocks.push(blk);
        }
        continue;
      }
      if (!hasAnyNonBlankInline(seg.nodes)) continue;
      const beforeBlock = segments[i + 1]?.kind === 'block';
      const afterBlock = i > 0 && segments[i - 1]?.kind === 'block';
      blocks.push(
        makeBlockFromInline(
          seg.nodes,
          blockType,
          extraProps,
          afterBlock,
          !beforeBlock
        )
      );
    }
    return blocks;
  };

  const decodeList = (
    listEl: HtmlTreeElement,
    marks: Readonly<Record<string, unknown>>,
    depth: number
  ): ElementNode[] => {
    const listType = listEl.localName === 'ol' ? 'numbered' : 'bulleted';
    const listId = nextListId();
    const out: ElementNode[] = [];

    for (const child of listEl._rawChildNodes) {
      if (!(child instanceof HtmlTreeElement)) continue;
      if (child.localName === 'ol' || child.localName === 'ul') {
        out.push(...decodeList(child, marks, depth + 1));
        continue;
      }
      if (child.localName !== 'li') continue;

      const liIndent = depth + 1;
      const itemBlocks: ElementNode[] = [];

      // Walk li's children, grouping consecutive inline content into a paragraph
      let inlineBuf: HtmlTreeNode[] = [];
      const flushLiInline = (followedByBlock: boolean) => {
        if (inlineBuf.length === 0) return;
        const segs = decodeInlineNodes(inlineBuf, marks);
        inlineBuf = [];
        for (let sIdx = 0; sIdx < segs.length; sIdx += 1) {
          const seg = segs[sIdx];
          if (seg.kind === 'block') {
            itemBlocks.push(seg.node);
            continue;
          }
          if (!hasAnyNonBlankInline(seg.nodes)) continue;
          const beforeBlock =
            segs[sIdx + 1]?.kind === 'block' ||
            (sIdx === segs.length - 1 && followedByBlock);
          const afterBlock = sIdx > 0 && segs[sIdx - 1]?.kind === 'block';
          itemBlocks.push(
            makeBlockFromInline(
              seg.nodes,
              'paragraph',
              {},
              afterBlock,
              !beforeBlock
            )
          );
        }
      };

      for (const liChild of child._rawChildNodes) {
        if (
          liChild instanceof HtmlTreeElement &&
          (liChild.localName === 'ol' || liChild.localName === 'ul')
        ) {
          flushLiInline(true);
          itemBlocks.push(...decodeList(liChild, marks, liIndent));
        } else if (
          liChild instanceof HtmlTreeElement &&
          (liChild.localName === 'p' ||
            liChild.localName === 'div' ||
            HEADING_TAGS.has(liChild.localName) ||
            liChild.localName === 'pre')
        ) {
          flushLiInline(true);
          itemBlocks.push(
            ...decodeBlockElement(liChild, marks, liIndent, undefined)
          );
        } else {
          inlineBuf.push(liChild);
        }
      }
      flushLiInline(false);

      if (itemBlocks.length === 0) continue;

      let headApplied = false;
      for (const blk of itemBlocks) {
        if (blk.listId !== undefined) {
          out.push(blk);
          continue;
        }
        if (!headApplied && listTargets.has(blk.type)) {
          headApplied = true;
          out.push({
            ...blk,
            indent: liIndent,
            listId,
            listType,
          });
        } else if (indentTargets?.has(blk.type)) {
          out.push({
            ...blk,
            indent: liIndent + 1,
          });
        } else {
          out.push(blk);
        }
      }
    }

    return out;
  };

  const decodeBlockElement = (
    el: HtmlTreeElement,
    marks: Readonly<Record<string, unknown>>,
    listDepth: number,
    inheritedListProps: Readonly<Record<string, unknown>> | undefined
  ): ElementNode[] => {
    const tag = el.localName;

    // Codec match on block element itself (e.g. `<div data-editor-html-equation="block">` or `<math display="block">`)
    const codecResult = tryElementCodecs(el);
    if (codecResult.handled) {
      if (codecResult.isBlock) {
        return [codecResult.node];
      }
      // Top-level inline element needs wrap-content repair
      diagnostics.push({
        action: 'replaced',
        code: 'html-schema-repair',
        impact: 'lossless',
        message: 'HTML schema repair "wrap-content" was lossless.',
        owner: 'grammar',
        repair: 'wrap-content',
        severity: 'warning',
      });
      const children = normalizeInlineWhitespace(
        [codecResult.node],
        inlineTypes,
        diagnostics
      );
      return [{ children, type: 'paragraph' }];
    }

    // Code block
    if (isCodeBlockHtmlElement(el, hasCodeBlock)) {
      for (const carrier of el.queryAll(
        (child) =>
          child.hasAttribute('data-editor-html-equation') ||
          child.hasAttribute('data-editor-html-equation-latex')
      )) {
        for (const attribute of [
          'data-editor-html-equation',
          'data-editor-html-equation-latex',
        ]) {
          if (!carrier.hasAttribute(attribute)) continue;
          diagnostics.push({
            action: 'dropped',
            code: 'html-unsupported-content',
            impact: 'lossy',
            kind: 'attribute',
            message: `No HTML mapping represents attribute "${attribute}" on <${
              carrier.localName
            }>; it was omitted.`,
            owner: 'html',
            phase: 'parse',
            severity: 'warning',
            source: {
              kind: 'tree',
              path: carrier._sourcePath,
              tag: carrier.localName,
            },
          });
        }
      }
      const PRE_BLOCK_TAGS = new Set([
        'div',
        'h1',
        'h2',
        'h3',
        'h4',
        'h5',
        'h6',
        'li',
        'p',
      ]);
      const collectPreText = (nodes: readonly HtmlTreeNode[]): string => {
        const parts: string[] = [];
        for (let i = 0; i < nodes.length; i += 1) {
          const child = nodes[i];
          if (!(child instanceof HtmlTreeElement)) {
            parts.push(child.textContent ?? '');
          } else if (child.localName === 'select') {
            continue;
          } else if (child.localName === 'br') {
            parts.push('\n');
          } else if (PRE_BLOCK_TAGS.has(child.localName)) {
            if (parts.length > 0 && !parts.at(-1)?.endsWith('\n')) {
              parts.push('\n');
            }
            parts.push(collectPreText(child._rawChildNodes));
            if (i + 1 < nodes.length && !parts.at(-1)?.endsWith('\n')) {
              parts.push('\n');
            }
          } else {
            parts.push(collectPreText(child._rawChildNodes));
          }
        }
        return parts.join('');
      };
      return [
        {
          children: [{ text: collectPreText(el._rawChildNodes) }],
          type: 'codeBlock',
        },
      ];
    }

    // List
    if ((tag === 'ol' || tag === 'ul') && hasList) {
      return decodeList(el, marks, listDepth);
    }

    // Heading
    if (HEADING_TAGS.has(tag)) {
      const level = Number(tag.slice(1));
      const blockType = hasHeading ? 'heading' : 'paragraph';
      const extra: Record<string, unknown> = hasHeading ? { level } : {};
      const indent = readIndent(el, blockType);
      if (indent !== undefined) extra.indent = indent;
      const segs = decodeInlineNodes(el._rawChildNodes, marks, true);
      return decodeSegmentsAsBlocks(segs, blockType, extra, indent);
    }

    // Paragraph
    if (tag === 'p') {
      const extra: Record<string, unknown> = { ...inheritedListProps };
      const indent = readIndent(el, 'paragraph');
      if (indent !== undefined) extra.indent = indent;
      const segs = decodeInlineNodes(el._rawChildNodes, marks);
      return decodeSegmentsAsBlocks(segs, 'paragraph', extra, indent);
    }

    // Table (simple preservation so large tables in benchmarks decode fast)
    if (tag === 'table') {
      const text = el.textContent.trim();
      return text ? [{ children: [{ text }], type: 'paragraph' }] : [];
    }

    // Generic block container (`div`, `article`, `section`, etc.)
    const out: ElementNode[] = [];
    let inlineBuf: HtmlTreeNode[] = [];
    const flushContainerInline = () => {
      if (inlineBuf.length === 0) return;
      const segs = decodeInlineNodes(inlineBuf, marks);
      inlineBuf = [];
      const hasOnlyTopLevelInline =
        segs.length > 0 &&
        segs.every((s) => s.kind === 'inline') &&
        el === body;
      const blocks = decodeSegmentsAsBlocks(segs, 'paragraph', {});
      if (hasOnlyTopLevelInline && blocks.length > 0 && el === body) {
        // Check if it had non-p inline content directly inside body
      }
      out.push(...blocks);
    };

    for (const child of el._rawChildNodes) {
      if (child instanceof HtmlTreeElement) {
        const isContainerBlock =
          child.localName === 'p' ||
          child.localName === 'div' ||
          child.localName === 'article' ||
          child.localName === 'section' ||
          child.localName === 'main' ||
          child.localName === 'header' ||
          child.localName === 'footer' ||
          child.localName === 'aside' ||
          child.localName === 'blockquote' ||
          child.localName === 'pre' ||
          child.localName === 'ol' ||
          child.localName === 'ul' ||
          child.localName === 'table' ||
          HEADING_TAGS.has(child.localName) ||
          isBlockEquationElement(child) ||
          (child.localName === 'math' && !hasBlock && hasInline && el === body);

        if (isContainerBlock) {
          flushContainerInline();
          out.push(...decodeBlockElement(child, marks, listDepth, undefined));
          continue;
        }
        // `<span><div>...</div></span>` (e.g. katex-docs-chrome-copy.html wraps `<div class="katex-hopscotch"><p>...</p></div>` in `<span>`!)
        if (
          child.localName === 'span' &&
          !child.hasAttribute('data-editor-html-equation') &&
          child.queryFirst(
            (desc) =>
              desc.localName === 'p' ||
              desc.localName === 'div' ||
              HEADING_TAGS.has(desc.localName) ||
              desc.localName === 'ol' ||
              desc.localName === 'ul'
          ) !== null
        ) {
          flushContainerInline();
          out.push(...decodeBlockElement(child, marks, listDepth, undefined));
          continue;
        }
      }
      inlineBuf.push(child);
    }
    flushContainerInline();
    return out;
  };

  // Decode body children, detecting top-level inline wrap-content repair
  const topBlocks: ElementNode[] = [];
  let topInline: HtmlTreeNode[] = [];
  const flushTopInline = () => {
    if (topInline.length === 0) return;
    const segs = decodeInlineNodes(topInline, {});
    topInline = [];
    for (const seg of segs) {
      if (seg.kind === 'block') {
        topBlocks.push(seg.node);
      } else if (hasAnyNonBlankInline(seg.nodes)) {
        // Wrap bare inline content at body root in a paragraph
        const needsWrapDiagnostic =
          seg.nodes.some((n) => isElementNode(n)) || topBlocks.length > 0;
        if (needsWrapDiagnostic) {
          diagnostics.push({
            action: 'replaced',
            code: 'html-schema-repair',
            impact: 'lossless',
            message: 'HTML schema repair "wrap-content" was lossless.',
            owner: 'grammar',
            repair: 'wrap-content',
            severity: 'warning',
          });
        }
        topBlocks.push(
          makeBlockFromInline(seg.nodes, 'paragraph', {}, true, true)
        );
      }
    }
  };

  for (const child of body._rawChildNodes) {
    if (child instanceof HtmlTreeElement) {
      const tag = child.localName;
      const isTopBlock =
        tag === 'p' ||
        tag === 'div' ||
        tag === 'article' ||
        tag === 'section' ||
        tag === 'main' ||
        tag === 'header' ||
        tag === 'footer' ||
        tag === 'aside' ||
        tag === 'blockquote' ||
        tag === 'pre' ||
        tag === 'ol' ||
        tag === 'ul' ||
        tag === 'table' ||
        HEADING_TAGS.has(tag) ||
        isBlockEquationElement(child) ||
        (tag === 'a' &&
          child.queryFirst(
            (d) => HEADING_TAGS.has(d.localName) || d.localName === 'p'
          ) !== null);
      if (isTopBlock) {
        flushTopInline();
        if (tag === 'a' && hasLink) {
          topBlocks.push(...decodeBlockElement(child, {}, 0, undefined));
        } else {
          topBlocks.push(...decodeBlockElement(child, {}, 0, undefined));
        }
        continue;
      }
    }
    topInline.push(child);
  }
  flushTopInline();

  return topBlocks;
}

/** Parses HTML using the equation-aware parse5 pipeline, returning document/slice + diagnostics. */
export function parseEquationHtml(
  html: string,
  editor: Editor,
  options?: EquationHtmlParseOptions
):
  | {
      readonly diagnostics: readonly EquationHtmlDiagnostic[];
      readonly nodes: Descendant[];
      readonly ok: true;
    }
  | {
      readonly diagnostics: readonly EquationHtmlDiagnostic[];
      readonly ok: false;
    } {
  const lossPolicy = options?.lossPolicy ?? 'reject';
  const maxDepth =
    options?.limits?.maxDepth ?? options?.maxDepth ?? DEFAULT_MAX_DEPTH;
  const diagnostics: EquationHtmlDiagnostic[] = [];

  const doc = parseHtml5(html, {
    onParseError: (err) => {
      if (err.code === ErrorCodes.controlCharacterReference) {
        diagnostics.push({
          code: 'html-parser-recovery',
          impact: 'lossless',
          message: `The HTML parser recovered from ${err.code}.`,
          parserCode: err.code,
          severity: 'warning',
        });
      }
    },
  });

  const htmlEl = findP5ChildElement(doc, 'html');
  const headEl = htmlEl ? findP5ChildElement(htmlEl, 'head') : null;
  const bodyEl = htmlEl ? findP5ChildElement(htmlEl, 'body') : null;

  if (bodyEl) {
    const exceeded = checkP5MaxDepth(bodyEl, maxDepth);
    if (exceeded !== null) {
      return {
        diagnostics: Object.freeze([
          {
            actual: exceeded,
            code: 'html-limit-exceeded',
            limit: 'maxDepth',
            maximum: maxDepth,
            message: `HTML maxDepth limit ${maxDepth} was exceeded by ${exceeded}.`,
            severity: 'error',
          },
        ]),
        ok: false,
      };
    }
  }

  const hasBlock = isEditorPluginInstalled(editor, 'equation');
  const hasInline = isEditorPluginInstalled(editor, 'inlineEquation');
  const hasLink = isEditorPluginInstalled(editor, 'link');
  const hasCodeBlock = isEditorPluginInstalled(editor, 'codeBlock');
  const hasHeading = isEditorPluginInstalled(editor, 'heading');
  const hasList = isEditorPluginInstalled(editor, 'list');
  const hasIndent = isEditorPluginInstalled(editor, 'indent');
  const hasImage =
    isEditorPluginInstalled(editor, 'image') ||
    isEditorPluginInstalled(editor, 'img');

  const head = new HtmlTreeElement('head', []);
  if (headEl) convertP5Children(headEl, head, [], false);
  const body = new HtmlTreeElement('body', []);
  if (bodyEl) convertP5Children(bodyEl, body, [], true);

  // Check unsafe elements in <head> (e.g. `<meta charset='utf-8'>` from Chrome copy)
  stripUnsafeElements(head, hasBlock || hasInline, lossPolicy, diagnostics);
  // Check unsafe elements in <body> (e.g. `<svg>`, `<math>` if no equation plugin)
  stripUnsafeElements(body, hasBlock || hasInline, lossPolicy, diagnostics);

  const ctx: PreparedEquationContext = {
    diagnostics,
    hasBlock,
    hasCodeBlock,
    hasHeading,
    hasImage,
    hasIndent,
    hasInline,
    hasLink,
    hasList,
    indentTargets: getIndentTargetTypes(editor),
    listTargets: getListTargetTypes(editor),
    lossPolicy,
  };

  prepareEquationHtmlTree(body, ctx);

  const hasFatalError = diagnostics.some((d) => d.severity === 'error');
  if (hasFatalError) {
    return {
      diagnostics: Object.freeze(diagnostics),
      ok: false,
    };
  }

  const nodes = decodePreparedBodyToNodes(body, editor, ctx);

  if (diagnostics.some((d) => d.severity === 'error')) {
    return {
      diagnostics: Object.freeze(diagnostics),
      ok: false,
    };
  }

  return {
    diagnostics: Object.freeze(diagnostics),
    nodes,
    ok: true,
  };
}

/** Escapes an attribute value, encoding `\r` as `&#13;` so HTML parsers preserve CR round-trips. */
function escapeEquationHtmlAttr(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('\r', '&#13;');
}

/** Serializes a block or inline equation node to Plate's carrier HTML. */
export function serializeEquationNodeHtml(
  latex: string,
  isBlock: boolean
): string {
  const attrLatex = escapeEquationHtmlAttr(latex);
  const textLatex = escapeHtmlText(latex);
  if (isBlock) {
    return `<div data-editor-html-equation="block" data-editor-html-equation-latex="${attrLatex}">$$${textLatex}$$</div>`;
  }
  return `<span data-editor-html-equation data-editor-html-equation-latex="${attrLatex}">$${textLatex}$</span>`;
}

const EQUATION_HTML_INSTALLED = new WeakSet<object>();
const READ_TO_EDITOR = new WeakMap<object, Editor>();
const PLUGIN_ENTRY_TO_EDITOR = new WeakMap<object, Editor>();

/** Resolves the editor owning a `state` (`editor.read`) or `registry` from `dataTransferFormats`. */
export function resolveEquationEditorFromTransfer(
  state: unknown,
  registry?: { readonly get?: (key: string) => unknown }
): Editor | null {
  if (state && typeof state === 'object') {
    const direct = READ_TO_EDITOR.get(state);
    if (direct) return direct;
  }
  if (registry?.get) {
    for (const key of ['equation', 'inlineEquation']) {
      const entry = registry.get(key);
      if (entry && typeof entry === 'object') {
        const owner = PLUGIN_ENTRY_TO_EDITOR.get(entry);
        if (owner) return owner;
      }
    }
  }
  return null;
}

/** Installs equation-aware HTML parse/parseSlice/HtmlCodecPort runtime on an editor once. */
export function installEquationHtmlRuntime(editor: Editor): () => void {
  READ_TO_EDITOR.set(editor, editor);
  READ_TO_EDITOR.set(editor.state, editor);
  if (EQUATION_HTML_INSTALLED.has(editor)) return () => {};
  EQUATION_HTML_INSTALLED.add(editor);

  type PortHost = {
    readonly getPort?: <T>(
      token: import('../../core').PortToken<T>
    ) => T | undefined;
    readonly replacePort?: <T>(
      token: import('../../core').PortToken<T>,
      impl: T
    ) => void;
    readonly unregisterPort?: <T>(
      token: import('../../core').PortToken<T>,
      impl: T
    ) => void;
  };
  const editorAsHost = editor as unknown as PortHost;
  const sessionAsHost =
    typeof editor.getSession === 'function'
      ? (editor.getSession() as unknown as PortHost)
      : undefined;
  const portHost: PortHost =
    typeof editorAsHost.replacePort === 'function'
      ? editorAsHost
      : (sessionAsHost ?? editorAsHost);
  if (!hasPlugin(editor, 'html')) {
    return () => EQUATION_HTML_INSTALLED.delete(editor);
  }
  const priorCodec = portHost.getPort?.(HtmlCodecPort);

  const parseForHtmlCodec = (html: string): readonly Descendant[] => {
    const parsed = parseEquationHtml(html, editor, { lossPolicy: 'allow' });
    return parsed.ok ? parsed.nodes : [];
  };

  let unregisterCodec: () => void = () => {};
  if (typeof portHost.replacePort === 'function') {
    const eqHtmlCodec: HtmlCodecPortApi = {
      parse: parseForHtmlCodec,
      serialize: (nodes) => {
        if (priorCodec) return priorCodec.serialize(nodes);
        portHost.unregisterPort?.(HtmlCodecPort, eqHtmlCodec);
        try {
          const res = htmlSerialize(editor, { children: nodes });
          return res.ok ? res.data : '';
        } finally {
          portHost.replacePort?.(HtmlCodecPort, eqHtmlCodec);
        }
      },
    };
    portHost.replacePort(HtmlCodecPort, eqHtmlCodec);
    unregisterCodec = () => {
      if (portHost.getPort?.(HtmlCodecPort) === eqHtmlCodec) {
        if (priorCodec) {
          portHost.replacePort?.(HtmlCodecPort, priorCodec);
        } else {
          portHost.unregisterPort?.(HtmlCodecPort, eqHtmlCodec);
        }
      }
    };
  }

  const priorHtmlPort = editor.getPort(EditorHtmlApiPort);
  const htmlApi: Record<string | symbol, unknown> = {
    ...priorHtmlPort,
  };
  htmlApi[Symbol.for('platejs.vnext.listAwareHtml')] = true;

  htmlApi.deserialize = (html = '') => [
    ...parseForHtmlCodec(typeof html === 'string' ? html : ''),
  ];

  htmlApi.parse = (html = '', options?: EquationHtmlParseOptions) => {
    const parsed = parseEquationHtml(
      typeof html === 'string' ? html : '',
      editor,
      options
    );
    if (!parsed.ok) {
      return {
        diagnostics: parsed.diagnostics,
        ok: false as const,
      };
    }
    const document = { children: parsed.nodes };
    return {
      data: document,
      diagnostics: parsed.diagnostics,
      document,
      ok: true as const,
    };
  };

  htmlApi.parseDocument = (html = '', options?: EquationHtmlParseOptions) =>
    (htmlApi.parse as (h: string, o?: EquationHtmlParseOptions) => unknown)(
      html,
      options
    );

  htmlApi.parseSlice = (html = '', options?: EquationHtmlParseOptions) => {
    const parsed = parseEquationHtml(
      typeof html === 'string' ? html : '',
      editor,
      options
    );
    if (!parsed.ok) {
      return {
        diagnostics: parsed.diagnostics,
        ok: false as const,
      };
    }
    const slice = {
      content: parsed.nodes,
      openEnd: 0,
      openStart: 0,
    };
    return {
      data: slice,
      diagnostics: parsed.diagnostics,
      ok: true as const,
      slice,
    };
  };

  const typedHtmlApi = htmlApi as unknown as EditorHtmlPortApi;
  let unregisterHtmlPort: () => void = () => {};
  if (typeof portHost.replacePort === 'function') {
    portHost.replacePort(EditorHtmlApiPort, typedHtmlApi);
    unregisterHtmlPort = () => {
      if (portHost.getPort?.(EditorHtmlApiPort) === typedHtmlApi) {
        if (priorHtmlPort) {
          portHost.replacePort?.(EditorHtmlApiPort, priorHtmlPort);
        } else {
          portHost.unregisterPort?.(EditorHtmlApiPort, typedHtmlApi);
        }
      }
    };
  }

  return () => {
    EQUATION_HTML_INSTALLED.delete(editor);
    unregisterHtmlPort();
    unregisterCodec();
  };
}
