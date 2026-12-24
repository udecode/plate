import {
  AuthoredPolicyPort,
  type CapabilitySlot,
  capabilityFacet,
  type CodecEntry,
  type CommitAdmission,
  type CommitDraft,
  componentFacet,
  contributionFacet,
  dataTransferFormatFacet,
  definePlugin,
  definePluginPoint,
  type Descendant,
  type DocumentValue,
  domElementSpecFacet,
  type Editor,
  type EditorLensPort,
  type ElementNode,
  escapeHtmlAttr,
  facet,
  getNodeAtDoc,
  getPlainText,
  getPluginStore,
  hasPlugin,
  HOOK_BEFORE_COMMIT,
  HOOK_PROJECT_READ,
  htmlRule,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  keymap,
  markdownRule,
  nodeSchema,
  override,
  type Path,
  type Plugin,
  type PluginDataTransferFormatDeclaration,
  type PluginHandle,
  type PluginNode,
  pluginOptions,
  pluginStoreFacet,
  type Point,
  provide,
  type Range,
  pathEquals,
  type ReadView,
  renderStaticFacet,
  ReplaceSlice,
  sliceExportFacet,
  slotFacet,
  type Transaction,
  transferVeto,
  rangeEdges,
  rangeIsCollapsed,
  selectionRoot,
  SyncPolicyPort,
  childrenGet,
  nodeGet,
  nodeKey,
  nodesInsert,
  pointsAfter,
  pointsEnd,
  pointsStart,
  selectionGet,
  sliceReplace,
  textDeleteAt,
  valueGet,
  nodesReplaceChildren,
  nodesSet,
} from '../../core';
import { EDITOR_INTERNALS } from '../../core/commit-pipeline';
import { defineBuiltinPlugin } from '../../core/plugin';
import { getEditorViewAuthored } from '../../core/scope';
import { wrapProjectedTransaction } from '../../core/scope-projection';
import { getTxDraft, TX_SURFACE_EDITOR } from '../../core/tx-internal';

/** Controls how footnote references and definitions derive their displayed label. */
export type FootnoteNumbering = 'document' | 'literal' | 'page';

/** Formatting style applied to derived sequential footnote ordinals. */
export type FootnoteNumberingFormat =
  | 'decimal'
  | 'lower-alpha'
  | 'lower-roman'
  | 'symbol'
  | 'upper-alpha'
  | 'upper-roman';

/** Configurable plugin store state for `BaseFootnotePlugin`. */
export type FootnotePluginState = {
  numbering: FootnoteNumbering;
  numberingFormat: FootnoteNumberingFormat;
};

/** Options for renumbering footnotes. */
export type RenumberFootnotesOptions = {
  allowSynced?: boolean;
  preserveNamed?: boolean;
  reorderDefinitions?: boolean;
};

const FOOTNOTE_SYMBOLS = ['*', '†', '‡', '§', '‖', '¶'] as const;

const ROMAN_NUMERALS: ReadonlyArray<readonly [number, string]> = [
  [1000, 'm'],
  [900, 'cm'],
  [500, 'd'],
  [400, 'cd'],
  [100, 'c'],
  [90, 'xc'],
  [50, 'l'],
  [40, 'xl'],
  [10, 'x'],
  [9, 'ix'],
  [5, 'v'],
  [4, 'iv'],
  [1, 'i'],
];

function formatAlphaOrdinal(ordinal: number): string {
  if (!Number.isSafeInteger(ordinal) || ordinal <= 0) return String(ordinal);
  let remaining = ordinal;
  let result = '';
  while (remaining > 0) {
    remaining -= 1;
    result = String.fromCharCode(97 + (remaining % 26)) + result;
    remaining = Math.floor(remaining / 26);
  }
  return result;
}

function formatRomanOrdinal(ordinal: number): string {
  if (!Number.isSafeInteger(ordinal) || ordinal <= 0 || ordinal >= 4000) {
    return String(ordinal);
  }
  let remaining = ordinal;
  let result = '';
  for (const [value, numeral] of ROMAN_NUMERALS) {
    while (remaining >= value) {
      result += numeral;
      remaining -= value;
    }
  }
  return result;
}

/** Format a 1-based footnote ordinal using the configured typographic format. */
export function formatFootnoteOrdinal(
  ordinal: number,
  format: FootnoteNumberingFormat
): string {
  if (!Number.isSafeInteger(ordinal) || ordinal <= 0) return String(ordinal);
  switch (format) {
    case 'lower-alpha': {
      return formatAlphaOrdinal(ordinal);
    }
    case 'upper-alpha': {
      return formatAlphaOrdinal(ordinal).toUpperCase();
    }
    case 'lower-roman': {
      return formatRomanOrdinal(ordinal);
    }
    case 'upper-roman': {
      return formatRomanOrdinal(ordinal).toUpperCase();
    }
    case 'symbol': {
      const idx = (ordinal - 1) % FOOTNOTE_SYMBOLS.length;
      const repeat = Math.floor((ordinal - 1) / FOOTNOTE_SYMBOLS.length) + 1;
      return FOOTNOTE_SYMBOLS[idx].repeat(repeat);
    }
    default: {
      return String(ordinal);
    }
  }
}

/** Configuration options for the inline footnote plugin. */
export interface BaseFootnotePluginOptions {
  readonly component?: unknown;
  readonly dataTransferFormats?: ReadonlyArray<
    Readonly<Record<string, unknown>>
  >;
  readonly initialState?: Partial<FootnotePluginState>;
  readonly numbering?: FootnoteNumbering;
  readonly numberingFormat?: FootnoteNumberingFormat;
  readonly render?: Readonly<
    { readonly readsDocument?: boolean } & Record<string, unknown>
  >;
  readonly slots?: Readonly<Record<string, unknown>>;
  readonly type?: string;
}

/** Anchor identifier linking a footnote reference to its definition. */
export type FootnoteAnchor = Readonly<{
  id: string;
  target?: string;
}>;

/** Input options for inserting a new footnote reference and definition. */
export type FootnoteInsertInput = Readonly<{
  focusDefinition?: boolean;
  ref?: string;
}>;

const footnoteProperties = {
  ref: { kind: 'string', validate: (value: string) => value.trim().length > 0 },
};
const defaultFootnoteOptions: BaseFootnotePluginOptions = {
  dataTransferFormats: undefined,
  numbering: undefined,
  numberingFormat: undefined,
  render: undefined,
  slots: undefined,
};

function extractFootnoteRef(node: ElementNode): string {
  if (typeof node.ref === 'string' && node.ref.length > 0) return node.ref;
  if (typeof node.footnoteId === 'string' && node.footnoteId.length > 0) {
    return node.footnoteId;
  }
  return '';
}

function collectFootnoteIndexFromNodes(
  nodes: readonly Descendant[],
  editor?: Editor,
  includeDeleted = false
): {
  used: Set<string>;
  readonly definitions: Array<readonly [FootnoteDefinitionElement, Path]>;
  readonly orderedRefs: string[];
  readonly references: Array<readonly [FootnoteElement, Path]>;
} {
  const definitions: Array<readonly [FootnoteDefinitionElement, Path]> = [];
  const references: Array<readonly [FootnoteElement, Path]> = [];
  const orderedRefs: string[] = [];
  const used = new Set<string>();
  const seenRefs = new Set<string>();
  const records =
    editor &&
    (EDITOR_INTERNALS.get(editor)?.getActiveTransaction?.()?.getValue()
      .records ??
      valueGet(editor).records);
  const verdicts = Object.values(records?.['authored-verdicts'] ?? {});

  const referenceType =
    (editor &&
      pluginOptions<{ readonly type?: string }>(editor, 'footnote')?.type) ??
    'footnoteReference';
  const walk = (list: readonly Descendant[], prefix: Path) => {
    for (let i = 0; i < list.length; i += 1) {
      const node = list[i];
      if (!isElementNode(node)) continue;
      const path = [...prefix, i];
      const key = extractFootnoteRef(node);
      if (key) used.add(key);
      if (
        !includeDeleted &&
        Array.isArray(node.authored) &&
        node.authored.some(
          (mark) =>
            mark.kind === 'delete' &&
            !verdicts.some(
              (v) => v.change === mark.change && v.verdict === 'reject'
            )
        )
      ) {
        walk(node.children, path);
        continue;
      }
      if (
        node.type === referenceType ||
        (referenceType === 'footnoteReference' && node.type === 'footnote')
      ) {
        references.push([node as FootnoteElement, path]);
        const ref = extractFootnoteRef(node);
        if (ref && !seenRefs.has(ref)) {
          seenRefs.add(ref);
          orderedRefs.push(ref);
        }
      } else if (
        node.type === 'footnoteDefinition' ||
        node.type === 'footnote_definition'
      ) {
        definitions.push([node as FootnoteDefinitionElement, path]);
      }
      walk(node.children, path);
    }
  };

  walk(nodes, []);
  for (const [def] of definitions) {
    const ref = extractFootnoteRef(def);
    if (ref && !seenRefs.has(ref)) {
      seenRefs.add(ref);
      orderedRefs.push(ref);
    }
  }

  return { definitions, orderedRefs, references, used };
}

function encodeFootnoteFragment(value: string): string {
  let encoded = '';
  for (const character of value) {
    const code = character.charCodeAt(0);
    encoded +=
      character.length === 1 && code >= 0xd8_00 && code <= 0xdf_ff
        ? [
            0xe0 | (code >> 12),
            0x80 | ((code >> 6) & 0x3f),
            0x80 | (code & 0x3f),
          ]
            .map((byte) => `%${byte.toString(16).toUpperCase()}`)
            .join('')
        : encodeURIComponent(character);
  }
  return encoded;
}

function collectFootnoteIndex(
  editor: Editor,
  root?: string
): {
  readonly definitions: Array<readonly [FootnoteDefinitionElement, Path]>;
  readonly orderedRefs: string[];
  readonly references: Array<readonly [FootnoteElement, Path]>;
} {
  return collectFootnoteIndexFromNodes(childrenGet(editor, root), editor);
}

function resolveDefinitionInsertIndex(
  nodes: readonly Descendant[],
  _ref: string
): number {
  const index = collectFootnoteIndexFromNodes(nodes);
  const topDefs = index.definitions.filter(([, path]) => path.length === 1);
  const lastDef = topDefs.at(-1);
  if (!lastDef) return nodes.length;
  return lastDef[1][0] + 1;
}

// GitHub & Plate HTML footnote codec (headless-safe via structural DOM types)

interface HtmlChildNodeLike {
  readonly childNodes?: ArrayLike<HtmlChildNodeLike>;
  readonly nextSibling: HtmlChildNodeLike | null;
  readonly nodeType: number;
  readonly previousSibling: HtmlChildNodeLike | null;
  remove: () => void;
  textContent: string | null;
}

interface HtmlElementLike extends HtmlChildNodeLike {
  append: (...nodes: HtmlChildNodeLike[]) => void;
  readonly children: ArrayLike<HtmlElementLike>;
  getAttribute: (name: string) => string | null;
  hasAttribute: (name: string) => boolean;
  id: string;
  readonly lastChild: HtmlChildNodeLike | null;
  matches: (selector: string) => boolean;
  querySelector: (selector: string) => HtmlElementLike | null;
  querySelectorAll: (selector: string) => ArrayLike<HtmlElementLike>;
  removeAttribute: (name: string) => void;
  replaceWith: (...nodes: HtmlChildNodeLike[]) => void;
  setAttribute: (name: string, value: string) => void;
  readonly tagName: string;
}

interface HtmlDocumentLike {
  readonly body: HtmlElementLike | null;
  createElement: (tagName: string) => HtmlElementLike;
  getElementById: (id: string) => HtmlElementLike | null;
  querySelectorAll: (selector: string) => ArrayLike<HtmlElementLike>;
}

function isNonBlankFootnoteRef(ref: string | null | undefined): ref is string {
  return typeof ref === 'string' && ref.trim().length > 0;
}

function getGithubFootnoteElement(
  doc: HtmlDocumentLike,
  href: string | null
): HtmlElementLike | null {
  if (!href) return null;
  const hash = href.indexOf('#');
  if (hash === -1) return null;
  const fragment = href.slice(hash + 1);
  if (!fragment.startsWith('fn-') && !fragment.startsWith('user-content-fn-')) {
    return null;
  }
  const fragments = [fragment];
  try {
    const decoded = decodeURIComponent(fragment);
    if (decoded !== fragment) fragments.push(decoded);
  } catch {
    // Malformed escape can still name an item by its literal id.
  }
  for (const id of fragments) {
    const target =
      doc.getElementById(id) ??
      doc.getElementById(
        id.startsWith('user-content-')
          ? id.slice('user-content-'.length)
          : `user-content-${id}`
      );
    if (target) return target;
  }
  return null;
}

function isWhitespaceOnlyHtmlNode(node: HtmlChildNodeLike): boolean {
  if (node.nodeType === 8) return true;
  if (node.nodeType === 3) {
    return /^[ \t\r\n\u00A0]*$/u.test(node.textContent ?? '');
  }
  if (node.nodeType === 1) {
    const el = node as HtmlElementLike;
    return (
      el.tagName === 'SPAN' &&
      el.children.length === 0 &&
      /^[ \t\r\n\u00A0]*$/u.test(el.textContent ?? '')
    );
  }
  return false;
}

function classifyTrailingBackref(
  next: HtmlChildNodeLike | null
): 'chain' | 'final' | false {
  let cursor = next;
  while (cursor) {
    if (isWhitespaceOnlyHtmlNode(cursor)) {
      cursor = cursor.nextSibling;
      continue;
    }
    if (
      cursor.nodeType === 1 &&
      (cursor as HtmlElementLike).matches('[data-footnote-backref]')
    ) {
      return 'chain';
    }
    return false;
  }
  return 'final';
}

function trimTrailingBackrefSpace(next: HtmlChildNodeLike | null): void {
  let cursor = next;
  while (cursor) {
    const following = cursor.nextSibling;
    if (cursor.nodeType !== 8 && isWhitespaceOnlyHtmlNode(cursor)) {
      cursor.remove();
    }
    cursor = following;
  }
}

function trimBackrefSeparator(node: HtmlChildNodeLike | null): void {
  let cursor = node;
  while (cursor && isWhitespaceOnlyHtmlNode(cursor)) {
    const previous = cursor.previousSibling;
    if (cursor.nodeType !== 8) cursor.remove();
    cursor = previous;
  }
  if (!cursor) return;

  const textNode =
    cursor.nodeType === 3
      ? cursor
      : cursor.nodeType === 1 &&
          (cursor as HtmlElementLike).tagName === 'SPAN' &&
          (cursor as HtmlElementLike).lastChild?.nodeType === 3
        ? (cursor as HtmlElementLike).lastChild
        : null;

  if (!textNode?.textContent) return;

  const trimmed = textNode.textContent.replace(/[ \t\u00A0]+$/u, '');
  if (trimmed.length === 0) {
    textNode.remove();
    if (cursor !== textNode && (cursor.childNodes?.length ?? 0) === 0) {
      cursor.remove();
    }
  } else {
    textNode.textContent = trimmed;
  }
}

function prepareGithubFootnoteHtmlDocument(doc: HtmlDocumentLike): void {
  const labels = new Map<HtmlElementLike, string>();
  for (const anchor of Array.from(
    doc.querySelectorAll('a[data-footnote-ref]')
  )) {
    const target = getGithubFootnoteElement(doc, anchor.getAttribute('href'));
    const label = anchor.textContent?.trim();
    if (target && label && !labels.has(target)) {
      labels.set(target, label);
    }
  }
  const used = new Set<string>();
  for (const section of Array.from(
    doc.querySelectorAll('section[data-footnotes]')
  )) {
    const definitions: HtmlElementLike[] = [];
    for (const list of Array.from(section.children).filter(
      (child) => child.tagName === 'OL'
    )) {
      Array.from(list.children).forEach((item, position) => {
        if (item.tagName !== 'LI') return;
        const label = labels.get(item) ?? `${position + 1}`;
        let ref = label;
        let suffix = 2;
        while (used.has(ref)) {
          ref = `${label}-${suffix}`;
          suffix += 1;
        }
        used.add(ref);
        const definition = doc.createElement('div');
        if (item.id) definition.id = item.id;
        definition.setAttribute('data-editor-html-footnote-definition', ref);
        if (item.childNodes) {
          definition.append(...Array.from(item.childNodes));
        }
        definitions.push(definition);
      });
    }
    section.replaceWith(...definitions);
  }
  for (const definition of Array.from(
    doc.querySelectorAll('div[data-editor-html-footnote-definition]')
  )) {
    if (
      definition.querySelector('[data-editor-footnote-body]') &&
      !definition.querySelector('[data-editor-html-footnote-chrome="label"]')
    ) {
      definition.removeAttribute('data-editor-html-footnote-definition');
    }
    for (const chrome of Array.from(
      definition.querySelectorAll(
        '[data-footnote-backref], [data-editor-html-footnote-chrome]'
      )
    )) {
      const isBackref = chrome.hasAttribute('data-footnote-backref');
      const previous = chrome.previousSibling;
      const next = chrome.nextSibling;
      chrome.remove();
      if (isBackref) {
        const trailing = classifyTrailingBackref(next);
        if (trailing) {
          trimBackrefSeparator(previous);
          if (trailing === 'final') {
            trimTrailingBackrefSpace(next);
          }
        }
      }
    }
  }
  for (const anchor of Array.from(
    doc.querySelectorAll('a[data-footnote-ref]')
  )) {
    const href = anchor.getAttribute('href');
    const fragment = href?.slice(href.indexOf('#') + 1);
    if (
      !href?.includes('#') ||
      (!fragment?.startsWith('fn-') &&
        !fragment?.startsWith('user-content-fn-'))
    ) {
      continue;
    }
    const target = getGithubFootnoteElement(doc, href);
    const ref =
      target?.getAttribute('data-editor-html-footnote-definition') ??
      anchor.textContent?.trim();
    if (isNonBlankFootnoteRef(ref)) {
      anchor.setAttribute('data-editor-html-footnote-ref', ref);
    }
  }
  for (const sup of Array.from(doc.querySelectorAll('sup'))) {
    const significant = Array.from(sup.childNodes ?? []).filter((child) =>
      child.nodeType === 3
        ? Boolean(child.textContent?.trim())
        : child.nodeType === 1 &&
          !(child as HtmlElementLike).hasAttribute('data-editor-spacer')
    );
    const anchor = significant[0];
    if (
      significant.length === 1 &&
      anchor?.nodeType === 1 &&
      (anchor as HtmlElementLike).matches('a[data-editor-html-footnote-ref]')
    ) {
      sup.replaceWith(anchor);
    }
  }
}

const HTML_BLOCK_TAGS = new Set([
  'ARTICLE',
  'ASIDE',
  'BLOCKQUOTE',
  'DIV',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'LI',
  'MAIN',
  'OL',
  'P',
  'PRE',
  'SECTION',
  'UL',
]);

function normalizeInlineChildren(nodes: Descendant[]): Descendant[] {
  const out: Descendant[] = [];
  for (const node of nodes) {
    if (isTextNode(node)) {
      const prev = out.at(-1);
      if (
        prev &&
        isTextNode(prev) &&
        Object.keys(prev).length === Object.keys(node).length &&
        Object.keys(prev).every(
          (k) =>
            k === 'text' ||
            (prev as Record<string, unknown>)[k] ===
              (node as Record<string, unknown>)[k]
        )
      ) {
        out[out.length - 1] = { ...prev, text: prev.text + node.text };
      } else {
        out.push(node);
      }
    } else {
      if (out.length === 0 || !isTextNode(out.at(-1))) {
        out.push({ text: '' });
      }
      out.push(node);
    }
  }
  if (out.length === 0 || !isTextNode(out.at(-1))) {
    out.push({ text: '' });
  }
  return out;
}

function decodeHtmlInlines(
  parent: HtmlElementLike,
  marks: Readonly<Record<string, unknown>>
): Descendant[] {
  const out: Descendant[] = [];
  const children = Array.from(parent.childNodes ?? []);
  for (const child of children) {
    if (child.nodeType === 3) {
      const raw = child.textContent ?? '';
      if (raw.length === 0) continue;
      if (/^[\r\n]+$/u.test(raw)) continue;
      out.push({ ...marks, text: raw.replace(/[\r\n]+/gu, ' ') });
    } else if (child.nodeType === 1) {
      const el = child as HtmlElementLike;
      const tag = el.tagName;
      if (
        tag === 'SPAN' &&
        (el.childNodes?.length ?? 0) === 1 &&
        el.textContent === '\u00A0' &&
        ((el.getAttribute('class') ?? '')
          .split(/\s+/u)
          .includes('Apple-converted-space') ||
          (el instanceof PureHtmlElement
            ? el.attrs.size === 0
            : !el.getAttribute('class') && !el.getAttribute('style')))
      ) {
        out.push({ ...marks, text: ' ' });
        continue;
      }
      if (tag === 'A' && el.hasAttribute('data-editor-html-footnote-ref')) {
        const ref = el.getAttribute('data-editor-html-footnote-ref');
        if (isNonBlankFootnoteRef(ref)) {
          out.push({
            children: [{ text: '' }],
            ref: ref.trim(),
            type: 'footnoteReference',
          });
        }
        continue;
      }
      if (tag === 'BR') {
        out.push({ ...marks, text: '\n' });
        continue;
      }
      if (tag === 'A') {
        const href = el.getAttribute('href');
        const linkChildren = decodeHtmlInlines(el, marks);
        if (href && /^https?:|^mailto:|^#/iu.test(href)) {
          out.push({
            children: normalizeInlineChildren(linkChildren),
            type: 'link',
            url: href,
          });
        } else {
          out.push(...linkChildren);
        }
        continue;
      }
      const nextMarks: Record<string, unknown> = { ...marks };
      if (tag === 'STRONG' || tag === 'B') nextMarks.bold = true;
      else if (tag === 'EM' || tag === 'I') nextMarks.italic = true;
      else if (tag === 'U') nextMarks.underline = true;
      else if (tag === 'S' || tag === 'DEL' || tag === 'STRIKE') {
        nextMarks.strikethrough = true;
      } else if (tag === 'CODE') nextMarks.code = true;
      else if (tag === 'SUP') nextMarks.superscript = true;
      else if (tag === 'SUB') nextMarks.subscript = true;
      out.push(...decodeHtmlInlines(el, nextMarks));
    }
  }
  return out;
}

function decodeHtmlBlocks(container: HtmlElementLike): Descendant[] {
  const blocks: Descendant[] = [];
  let inlineBuf: Descendant[] = [];

  const flushInlines = () => {
    const meaningful = inlineBuf.some((n) =>
      isTextNode(n) ? n.text.trim().length > 0 : true
    );
    if (meaningful) {
      blocks.push({
        children: normalizeInlineChildren(inlineBuf),
        type: 'paragraph',
      });
    }
    inlineBuf = [];
  };

  for (const child of Array.from(container.childNodes ?? [])) {
    if (child.nodeType === 3) {
      const raw = child.textContent ?? '';
      if (raw.trim().length > 0) {
        inlineBuf.push({ text: raw.replace(/[\r\n]+/gu, ' ') });
      }
      continue;
    }
    if (child.nodeType !== 1) continue;
    const el = child as HtmlElementLike;
    const tag = el.tagName;

    if (
      tag === 'DIV' &&
      el.hasAttribute('data-editor-html-footnote-definition')
    ) {
      flushInlines();
      const ref = el.getAttribute('data-editor-html-footnote-definition');
      if (isNonBlankFootnoteRef(ref)) {
        const innerBlocks = decodeHtmlBlocks(el);
        blocks.push({
          children:
            innerBlocks.length > 0
              ? innerBlocks
              : [{ children: [{ text: '' }], type: 'paragraph' }],
          ref: ref.trim(),
          type: 'footnoteDefinition',
        });
      }
      continue;
    }

    if (!HTML_BLOCK_TAGS.has(tag)) {
      const fake = { childNodes: [el] } as unknown as HtmlElementLike;
      inlineBuf.push(...decodeHtmlInlines(fake, {}));
      continue;
    }

    flushInlines();

    if (tag === 'P') {
      const inlines = decodeHtmlInlines(el, {});
      blocks.push({
        children: normalizeInlineChildren(inlines),
        type: 'paragraph',
      });
    } else if (/^H[1-6]$/u.test(tag)) {
      const inlines = decodeHtmlInlines(el, {});
      blocks.push({
        children: normalizeInlineChildren(inlines),
        level: Number(tag.slice(1)),
        type: 'heading',
      });
    } else if (tag === 'BLOCKQUOTE') {
      const inner = decodeHtmlBlocks(el);
      blocks.push({
        children:
          inner.length > 0
            ? inner
            : [{ children: [{ text: '' }], type: 'paragraph' }],
        type: 'blockquote',
      });
    } else if (tag === 'PRE') {
      blocks.push({
        children: [{ text: el.textContent ?? '' }],
        type: 'codeBlock',
      });
    } else {
      blocks.push(...decodeHtmlBlocks(el));
    }
  }

  flushInlines();
  return blocks;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/giu, '\u00A0')
    .replace(/&amp;/giu, '&')
    .replace(/&lt;/giu, '<')
    .replace(/&gt;/giu, '>')
    .replace(/&quot;/giu, '"')
    .replace(/&#39;|&apos;/giu, "'")
    .replace(/&#x([0-9a-f]+);/giu, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16))
    )
    .replace(/&#(\d+);/gu, (_, dec: string) =>
      String.fromCodePoint(Number.parseInt(dec, 10))
    );
}

const VOID_HTML_TAGS = new Set([
  'AREA',
  'BASE',
  'BR',
  'COL',
  'EMBED',
  'HR',
  'IMG',
  'INPUT',
  'LINK',
  'META',
  'PARAM',
  'SOURCE',
  'TRACK',
  'WBR',
]);

class PureHtmlNode implements HtmlChildNodeLike {
  readonly childNodes: PureHtmlNode[] = [];
  readonly nodeType: number;
  parent: PureHtmlElement | null = null;
  private _text: string | null = null;

  constructor(nodeType: number, text?: string) {
    this.nodeType = nodeType;
    if (text !== undefined) this._text = text;
  }

  get textContent(): string | null {
    return this._text;
  }

  set textContent(val: string | null) {
    this._text = val;
  }

  get nextSibling(): HtmlChildNodeLike | null {
    if (!this.parent) return null;
    const idx = this.parent.childNodes.indexOf(this);
    return idx !== -1 && idx + 1 < this.parent.childNodes.length
      ? this.parent.childNodes[idx + 1]
      : null;
  }

  get previousSibling(): HtmlChildNodeLike | null {
    if (!this.parent) return null;
    const idx = this.parent.childNodes.indexOf(this);
    return idx > 0 ? this.parent.childNodes[idx - 1] : null;
  }

  remove(): void {
    if (!this.parent) return;
    const idx = this.parent.childNodes.indexOf(this);
    if (idx !== -1) this.parent.childNodes.splice(idx, 1);
    this.parent = null;
  }
}

class PureHtmlElement extends PureHtmlNode implements HtmlElementLike {
  readonly attrs = new Map<string, string>();
  readonly tagName: string;

  constructor(tagName: string) {
    super(1);
    this.tagName = tagName.toUpperCase();
  }

  get children(): PureHtmlElement[] {
    return this.childNodes.filter(
      (n): n is PureHtmlElement => n instanceof PureHtmlElement
    );
  }

  get id(): string {
    return this.attrs.get('id') ?? '';
  }

  set id(val: string) {
    if (val) this.attrs.set('id', val);
    else this.attrs.delete('id');
  }

  get lastChild(): HtmlChildNodeLike | null {
    return this.childNodes.at(-1) ?? null;
  }

  override get textContent(): string {
    return this.childNodes.map((c) => c.textContent ?? '').join('');
  }

  override set textContent(val: string | null) {
    for (const c of this.childNodes) c.parent = null;
    this.childNodes.length = 0;
    if (val) {
      const t = new PureHtmlNode(3, val);
      t.parent = this;
      this.childNodes.push(t);
    }
  }

  append(...nodes: HtmlChildNodeLike[]): void {
    for (const raw of nodes) {
      const n = raw as PureHtmlNode;
      n.remove();
      n.parent = this;
      this.childNodes.push(n);
    }
  }

  getAttribute(name: string): string | null {
    const key = name.toLowerCase();
    return this.attrs.has(key) ? (this.attrs.get(key) ?? '') : null;
  }

  hasAttribute(name: string): boolean {
    return this.attrs.has(name.toLowerCase());
  }

  matches(selector: string): boolean {
    for (const part of selector.split(',')) {
      const s = part.trim();
      if (!s) continue;
      const m =
        /^([a-zA-Z0-9_-]*)(?:\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\])?$/u.exec(s);
      if (!m) continue;
      const [, tag, attr, val] = m;
      if (tag && this.tagName !== tag.toUpperCase()) continue;
      if (attr) {
        if (!this.hasAttribute(attr)) continue;
        if (val !== undefined && this.getAttribute(attr) !== val) continue;
      }
      return true;
    }
    return false;
  }

  querySelector(selector: string): HtmlElementLike | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  querySelectorAll(selector: string): HtmlElementLike[] {
    const out: HtmlElementLike[] = [];
    const walk = (el: PureHtmlElement) => {
      for (const child of el.childNodes) {
        if (child instanceof PureHtmlElement) {
          if (child.matches(selector)) out.push(child);
          walk(child);
        }
      }
    };
    walk(this);
    return out;
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name.toLowerCase());
  }

  replaceWith(...nodes: HtmlChildNodeLike[]): void {
    if (!this.parent) return;
    const { parent } = this;
    const idx = parent.childNodes.indexOf(this);
    if (idx === -1) return;
    const incoming = nodes.map((raw) => {
      const n = raw as PureHtmlNode;
      n.remove();
      n.parent = parent;
      return n;
    });
    parent.childNodes.splice(idx, 1, ...incoming);
    this.parent = null;
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name.toLowerCase(), value);
  }
}

function parsePureHtmlDocument(html: string): HtmlDocumentLike {
  const body = new PureHtmlElement('BODY');
  const stack: PureHtmlElement[] = [body];
  const tokenRe =
    /<!--[\s\S]*?-->|<\/([a-zA-Z][a-zA-Z0-9:-]*)\s*>|<([a-zA-Z][a-zA-Z0-9:-]*)((?:\s+[^<>'"=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>|([^<]+)/gu;
  const attrRe =
    /([^\s"'=<>`/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/gu;

  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(html)) !== null) {
    const cur = stack.at(-1);
    if (!cur) break;
    if (m[5] !== undefined) {
      const text = decodeHtmlEntities(m[5]);
      if (text.length > 0) {
        const node = new PureHtmlNode(3, text);
        node.parent = cur;
        cur.childNodes.push(node);
      }
    } else if (m[1] !== undefined) {
      const closeTag = m[1].toUpperCase();
      for (let i = stack.length - 1; i >= 1; i -= 1) {
        if (stack[i].tagName === closeTag) {
          stack.length = i;
          break;
        }
      }
    } else if (m[2] !== undefined) {
      const openTag = m[2].toUpperCase();
      if (openTag === 'HTML' || openTag === 'HEAD' || openTag === 'BODY') {
        continue;
      }
      const el = new PureHtmlElement(openTag);
      const rawAttrs = m[3] ?? '';
      attrRe.lastIndex = 0;
      let am: RegExpExecArray | null;
      while ((am = attrRe.exec(rawAttrs)) !== null) {
        const name = am[1].toLowerCase();
        const val = decodeHtmlEntities(am[2] ?? am[3] ?? am[4] ?? '');
        el.attrs.set(name, val);
      }
      el.parent = cur;
      cur.childNodes.push(el);
      if (!m[4] && !VOID_HTML_TAGS.has(openTag)) {
        stack.push(el);
      }
    }
  }

  return {
    body,
    createElement: (tagName: string) => new PureHtmlElement(tagName),
    getElementById: (id: string) => {
      if (!id) return null;
      const walk = (el: PureHtmlElement): HtmlElementLike | null => {
        for (const child of el.childNodes) {
          if (child instanceof PureHtmlElement) {
            if (child.id === id) return child;
            const hit = walk(child);
            if (hit) return hit;
          }
        }
        return null;
      };
      return walk(body);
    },
    querySelectorAll: (selector: string) => body.querySelectorAll(selector),
  };
}

function decodeGithubFootnoteHtmlToSlice(html: string): {
  readonly content: readonly Descendant[];
  readonly openEnd: number;
  readonly openStart: number;
} | null {
  const parsedDoc = parsePureHtmlDocument(html);
  if (!parsedDoc.body) return null;
  prepareGithubFootnoteHtmlDocument(parsedDoc);
  const content = decodeHtmlBlocks(parsedDoc.body);
  if (content.length === 0) return null;
  const hasFootnoteNode = (nodes: readonly Descendant[]): boolean =>
    nodes.some((n) => {
      if (!isElementNode(n)) return false;
      if (
        n.type === 'footnoteReference' ||
        n.type === 'footnoteDefinition' ||
        n.type === 'footnote' ||
        n.type === 'footnote_definition'
      ) {
        return true;
      }
      return hasFootnoteNode(n.children);
    });
  if (!hasFootnoteNode(content)) return null;
  return { content, openEnd: 0, openStart: 0 };
}

function isEmptyParagraphNode(node: Descendant): boolean {
  return (
    isElementNode(node) &&
    node.type === 'paragraph' &&
    getPlainText([node]) === ''
  );
}

function findEndMatterInsertIndex(nodes: readonly Descendant[]): number {
  let lastNonEmpty = nodes.length - 1;
  while (lastNonEmpty >= 0 && isEmptyParagraphNode(nodes[lastNonEmpty])) {
    lastNonEmpty -= 1;
  }
  return lastNonEmpty + 1;
}

function resolveFirstLeafPathFromNode(
  node: Descendant | null | undefined,
  basePath: Path
): Path {
  if (!isElementNode(node)) return basePath;
  let cur: ElementNode = node;
  const path = [...basePath];
  while (cur.children.length > 0) {
    const first = cur.children[0];
    path.push(0);
    if (!isElementNode(first)) return path;
    cur = first;
  }
  return path;
}

function nextFootnoteRef(used: ReadonlySet<string>) {
  let n = 1;
  while (used.has(String(n))) n += 1;
  return String(n);
}

function checkRef(ref: string) {
  if (!isNonBlankFootnoteRef(ref)) {
    throw new Error('Footnote ref must be a non-empty string');
  }
}

function footnoteActions(tx: Transaction, editor: Editor) {
  const resolveRoot = () => {
    const current = tx.selection();
    return selectionRoot(current) ?? editor.state.root;
  };
  const select = (path: Path, offset = 0) => {
    const point = {
      path,
      offset,
      ...(resolveRoot() ? { root: resolveRoot() } : {}),
    };
    tx.setSelection({
      kind: 'text',
      anchor: point,
      focus: point,
      ...(resolveRoot() ? { root: resolveRoot() } : {}),
    });
  };
  const createDefinition = ({
    ref,
    fragment,
    focus = true,
  }: {
    ref: string;
    fragment?: readonly Descendant[];
    focus?: boolean;
  }): Path => {
    checkRef(ref);
    const nodes = tx.children(resolveRoot());
    const existing = collectFootnoteIndexFromNodes(nodes).definitions.find(
      ([node]) => node.ref === ref
    );
    if (existing) {
      if (focus) select(resolveFirstLeafPathFromNode(...existing));
      return existing[1];
    }
    const at = resolveDefinitionInsertIndex(nodes, ref);
    const dissolve = (node: Descendant): Descendant[] => {
      if (!isElementNode(node)) return [node];
      const children = node.children.flatMap(dissolve);
      return node.type === 'footnoteDefinition'
        ? children
        : [{ ...node, children }];
    };
    const blocks = fragment?.flatMap(dissolve);
    const def = {
      type: 'footnoteDefinition',
      ref,
      children: blocks?.length
        ? blocks
        : [{ type: 'paragraph', children: [{ text: '' }] }],
    };
    nodesInsert(tx, [def], { at: [at], root: resolveRoot() });
    if (focus) select(resolveFirstLeafPathFromNode(def, [at]));
    return [at];
  };
  return {
    createDefinition,
    insert: (
      input?: FootnoteInsertInput,
      options?: { at?: Point | Path | Range; select?: boolean }
    ) => {
      if (editor.getPort(SyncPolicyPort)?.isReadOnly()) return false;
      const nodes = tx.children(resolveRoot());
      const index = collectFootnoteIndexFromNodes(nodes);
      const ref = input?.ref ?? nextFootnoteRef(index.used);
      checkRef(ref);
      const hasDef = index.definitions.some(([node]) => node.ref === ref);
      const at = options?.at;
      const selection = tx.selection();
      const range = at
        ? 'anchor' in at
          ? at
          : null
        : selection?.kind === 'text'
          ? selection
          : null;
      const point =
        at && !('anchor' in at)
          ? 'path' in at
            ? at
            : pointsStart(tx, at)
          : range
            ? rangeEdges(range)[0]
            : pointsEnd(tx, [nodes.length - 1]);
      if (!point) return false;
      const { path, offset, root = resolveRoot() } = point;
      const leaf = getNodeAtDoc(tx.getValue(), path, root);
      if (!isTextNode(leaf)) return false;
      let end = offset;
      let fragment: Descendant[] | undefined;
      if (!hasDef && range && !rangeIsCollapsed(range)) {
        const last = rangeEdges(range)[1];
        end = pathEquals(path, last.path) ? last.offset : leaf.text.length;
        fragment = [
          {
            type: 'paragraph',
            children: [{ ...leaf, text: leaf.text.slice(offset, end) }],
          },
        ];
      }
      if (end > offset) {
        textDeleteAt(tx, { offset, path }, end - offset, root);
      }
      nodesInsert(
        tx,
        { type: 'footnoteReference', ref, children: [{ text: '' }] },
        {
          at: { offset, path },
          ...(root !== undefined ? { root } : {}),
          ...(options?.select === false ? { select: false } : {}),
        }
      );
      createDefinition({ ref, fragment, focus: input?.focusDefinition });
      return true;
    },
    normalizeDuplicateDefinition: ({
      path,
      ref,
    }: {
      path: Path;
      ref?: string;
    }): string | false => {
      const index = collectFootnoteIndexFromNodes(tx.children(resolveRoot()));
      const item = index.definitions.find(([, p]) => pathEquals(path, p));
      if (
        !item ||
        index.definitions.find(([node]) => node.ref === item[0].ref) === item
      ) {
        return false;
      }
      const next = ref ?? nextFootnoteRef(index.used);
      if (!isNonBlankFootnoteRef(next) || index.used.has(next)) return false;
      nodesSet(tx, { ref: next }, { at: path });
      return next;
    },
    renumber: (options?: RenumberFootnotesOptions) => {
      const viewAuthored = getEditorViewAuthored(editor);
      const authoredPort = editor.getPort(AuthoredPolicyPort) as
        | {
            readonly getMode: () => 'editing' | 'suggesting';
            readonly getViewMode?: () => 'accepted' | 'proposed' | 'raw';
          }
        | undefined;
      const viewMode = authoredPort?.getViewMode?.() ?? 'raw';
      const authoredIntent = viewAuthored
        ? 'intent' in viewAuthored
          ? viewAuthored.intent
          : undefined
        : viewMode === 'raw' && authoredPort?.getMode() === 'suggesting'
          ? 'propose'
          : undefined;
      if (authoredIntent === 'propose') {
        return false;
      }
      const syncOpts = pluginOptions<{
        readonly room?: unknown;
        readonly transport?: unknown;
      }>(editor, 'sync');
      if (
        !options?.allowSynced &&
        syncOpts &&
        (syncOpts.transport || syncOpts.room)
      ) {
        return false;
      }
      const nodes = tx.children(resolveRoot());
      const { definitions, references, orderedRefs, used } =
        collectFootnoteIndexFromNodes(nodes, editor);
      const entries = [...references, ...definitions];
      const unfiltered = collectFootnoteIndexFromNodes(nodes, editor, true);
      const live = new Set(entries.map(([node]) => node));
      const pinned = new Set(
        [...used].filter((ref) => !orderedRefs.includes(ref))
      );
      for (const [node] of [
        ...unfiltered.references,
        ...unfiltered.definitions,
      ]) {
        if (!live.has(node)) pinned.add(extractFootnoteRef(node));
      }
      for (const [node, path] of entries) {
        const ref = extractFootnoteRef(node);
        if (
          (options?.preserveNamed && !/^\d+$/u.test(ref)) ||
          path.some(
            (_, i) => getNodeAtDoc(tx.getValue(), path.slice(0, i + 1))?.locked
          )
        ) {
          pinned.add(ref);
        }
      }
      const mapping = new Map<string, string>();
      let n = 1;
      for (const ref of orderedRefs) {
        if (pinned.has(ref)) continue;
        while (pinned.has(String(n))) n += 1;
        mapping.set(ref, String(n));
        n += 1;
      }
      let changed = false;
      for (const [node, path] of entries) {
        const old = extractFootnoteRef(node);
        const ref = mapping.get(old);
        if (ref && ref !== old) {
          nodesSet(tx, { ref }, { at: path });
          changed = true;
        }
      }
      if (options?.reorderDefinitions) {
        const nested = new Set(
          definitions.filter(([, p]) => p.length > 1).map(([d]) => d.ref)
        );
        const movable = definitions.filter(
          ([d, p]) =>
            p.length === 1 &&
            !nested.has(d.ref) &&
            !pinned.has(extractFootnoteRef(d))
        );
        const ordered = [...movable].sort(
          ([a], [b]) =>
            orderedRefs.indexOf(extractFootnoteRef(a)) -
            orderedRefs.indexOf(extractFootnoteRef(b))
        );
        const current = tx.children(resolveRoot());
        for (const [i, entry] of ordered.entries()) {
          if (entry === movable[i]) continue;
          const slot = movable[i][1][0];
          nodesReplaceChildren(tx, [], { at: [], count: 1, index: slot });
          nodesInsert(tx, [current[entry[1][0]]], { at: [slot] });
          changed = true;
        }
      }
      return changed;
    },
    selectReference: ({ ref, index = 0 }: { ref: string; index?: number }) => {
      const match = collectFootnoteIndexFromNodes(
        tx.children(resolveRoot())
      ).references.filter(([r]) => r.ref === ref)[index];
      if (!match) return false;
      const after = pointsAfter(tx, match[1]);
      if (!after) return false;
      select(after.path, after.offset);
      return true;
    },
    selectDefinition: ({ ref }: { ref: string }) => {
      const match = collectFootnoteIndexFromNodes(
        tx.children(resolveRoot())
      ).definitions.find(([d]) => d.ref === ref);
      if (!match) return false;
      select(resolveFirstLeafPathFromNode(...match));
      return true;
    },
  };
}

// Shared paged-footnote plugin points & cross-subpath host registry

/** Citation entry linking a paginated block to a footnote definition key. */
export type PagedFlowFootnoteCitation = Readonly<{
  definitionKey: string;
  id?: string;
  originTextOffset?: number;
}>;

/** Named flow marker emitted for paginated running headers or footers. */
export type PagedFlowMarker = Readonly<{
  kind: string;
  value: string;
}>;

/** Per-block pagination hint describing breaks, keep rules, and footnote citations. */
export type PagedFlowBlockHint = Readonly<{
  columnBreakBefore?: boolean;
  columnSpan?: 'all' | 'none';
  footnotes?: readonly PagedFlowFootnoteCitation[];
  keepLinesTogether?: boolean;
  keepWithNext?: boolean;
  layoutDependent?: boolean;
  markers?: readonly PagedFlowMarker[];
  pageBreakBefore?: boolean;
}>;

/** Snapshot of per-block pagination hints and known footnote definition keys. */
export type PagedFlowSnapshot = Readonly<{
  blocks: ReadonlyMap<string, PagedFlowBlockHint>;
  footnoteDefinitionKeys?: ReadonlySet<string>;
}>;

/** Index descriptor computing and comparing pagination flow snapshots. */
export type PagedFlowIndex<TSnapshot = PagedFlowSnapshot> = Readonly<{
  compute: (ctx: any, arg?: any) => TSnapshot;
  equals?: (prev: any, next: any) => boolean;
  name: string;
}>;

/** Measured footnote item scheduled for rendering on a paginated page. */
export type PagedFootnoteItem = Readonly<{
  height: number;
  id: string;
  originBlockKey: string;
}>;

/** Render context passed to a paginated page footnotes renderer. */
export type PagedFootnoteRenderContext = Readonly<{
  footnotes: readonly PagedFootnoteItem[];
  pageCount: number;
  pageIndex: number;
  rect: Readonly<{
    height: number;
    left: number;
    top: number;
    width: number;
  }>;
  sectionIndex: number;
  sectionPageIndex: number;
}>;

/** Callback rendering the projected footnotes area for one paginated page. */
export type PagedFootnoteRenderer = (
  props: PagedFootnoteRenderContext
) => unknown;

/** Projected lens editor and container element hosting a paged footnote definition. */
export type ProjectedFootnoteTarget<TEditor extends Editor = Editor> =
  Readonly<{
    containerEl: unknown;
    lensEditor: TEditor;
  }>;

/** Pending focus request waiting for a projected paged footnote to mount. */
export type PendingPagedFootnoteFocus = Readonly<{
  definitionKey: string;
  readOnly: boolean;
  ref: string;
}>;

type HostFootnoteRegistry = {
  active: boolean;
  ordinalListeners: Set<() => void>;
  ordinals: ReadonlyMap<string, number> | null;
  pendingFocus: PendingPagedFootnoteFocus | null;
  targets: Map<string, ProjectedFootnoteTarget>;
};

const HOST_FOOTNOTE_REGISTRY_SYM = Symbol.for(
  'platejs.vnext.pagedFootnotes.hostRegistry'
);
const LENS_FOOTNOTE_HOST_SYM = Symbol.for(
  'platejs.vnext.pagedFootnotes.lensHost'
);
const fallbackHostRegistries = new WeakMap<object, HostFootnoteRegistry>();
const fallbackLensToHost = new WeakMap<object, Editor>();

const readHostRegistrySlot = (
  target: object
): HostFootnoteRegistry | undefined =>
  (target as Record<symbol, HostFootnoteRegistry | undefined>)[
    HOST_FOOTNOTE_REGISTRY_SYM
  ] ?? fallbackHostRegistries.get(target);

const writeHostRegistrySlot = (
  target: object,
  entry: HostFootnoteRegistry
): void => {
  fallbackHostRegistries.set(target, entry);
  try {
    Object.defineProperty(target, HOST_FOOTNOTE_REGISTRY_SYM, {
      configurable: true,
      enumerable: false,
      value: entry,
      writable: true,
    });
  } catch {
    // Frozen or non-extensible target; WeakMap fallback remains active.
  }
};

const readLensHostSlot = (target: object): Editor | undefined =>
  (target as Record<symbol, Editor | undefined>)[LENS_FOOTNOTE_HOST_SYM] ??
  fallbackLensToHost.get(target);

const writeLensHostSlot = (target: object, host: Editor | undefined): void => {
  if (host === undefined) {
    fallbackLensToHost.delete(target);
  } else {
    fallbackLensToHost.set(target, host);
  }
  try {
    Object.defineProperty(target, LENS_FOOTNOTE_HOST_SYM, {
      configurable: true,
      enumerable: false,
      value: host,
      writable: true,
    });
  } catch {
    // Frozen or non-extensible target; WeakMap fallback remains active.
  }
};

/** Plugin extension point for contributing pagination flow hint indexes. */
export const paginationFlowSource =
  /*#__PURE__*/
  definePluginPoint<PagedFlowIndex>('pagination-flow-source');

/** Plugin extension point for contributing a paged footnotes renderer. */
export const paginationFootnotesRenderer =
  definePluginPoint<PagedFootnoteRenderer>('pagination-footnotes-renderer');

const EMPTY_PAGED_FLOW: PagedFlowSnapshot = Object.freeze({
  blocks: new Map<string, PagedFlowBlockHint>(),
});

const sameStringSet = (
  left: ReadonlySet<string> | undefined,
  right: ReadonlySet<string> | undefined
): boolean => {
  const leftSize = left?.size ?? 0;
  const rightSize = right?.size ?? 0;
  if (leftSize !== rightSize) return false;
  if (leftSize === 0 || !left || !right) return true;
  for (const key of left) {
    if (!right.has(key)) return false;
  }
  return true;
};

const samePagedFlowBlockHint = (
  left: PagedFlowBlockHint,
  right: PagedFlowBlockHint | undefined
): boolean => {
  if (left === right) return true;
  if (!right) return false;
  if (
    Boolean(left.layoutDependent) !== Boolean(right.layoutDependent) ||
    Boolean(left.pageBreakBefore) !== Boolean(right.pageBreakBefore) ||
    Boolean(left.keepWithNext) !== Boolean(right.keepWithNext) ||
    Boolean(left.keepLinesTogether) !== Boolean(right.keepLinesTogether) ||
    Boolean(left.columnBreakBefore) !== Boolean(right.columnBreakBefore) ||
    left.columnSpan !== right.columnSpan
  ) {
    return false;
  }
  const lf = left.footnotes;
  const rf = right.footnotes;
  if ((lf?.length ?? 0) !== (rf?.length ?? 0)) return false;
  if (lf && rf) {
    for (let i = 0; i < lf.length; i += 1) {
      if (
        lf[i].definitionKey !== rf[i].definitionKey ||
        lf[i].id !== rf[i].id ||
        lf[i].originTextOffset !== rf[i].originTextOffset
      ) {
        return false;
      }
    }
  }
  const lm = left.markers;
  const rm = right.markers;
  if ((lm?.length ?? 0) !== (rm?.length ?? 0)) return false;
  if (lm && rm) {
    for (let i = 0; i < lm.length; i += 1) {
      if (lm[i].kind !== rm[i].kind || lm[i].value !== rm[i].value) {
        return false;
      }
    }
  }
  return true;
};

const samePagedFlowSnapshot = (
  prev: PagedFlowSnapshot,
  next: PagedFlowSnapshot
): boolean => {
  if (prev === next) return true;
  if (
    !sameStringSet(prev.footnoteDefinitionKeys, next.footnoteDefinitionKeys)
  ) {
    return false;
  }
  if (prev.blocks.size !== next.blocks.size) return false;
  for (const [key, prevHint] of prev.blocks) {
    if (!samePagedFlowBlockHint(prevHint, next.blocks.get(key))) {
      return false;
    }
  }
  return true;
};

const mergePagedFlowHints = (
  existing: PagedFlowBlockHint,
  incoming: PagedFlowBlockHint
): PagedFlowBlockHint => {
  let { footnotes } = existing;
  if (incoming.footnotes && incoming.footnotes.length > 0) {
    if (!footnotes || footnotes.length === 0) {
      ({ footnotes } = incoming);
    } else {
      const seen = new Set(footnotes.map((entry) => entry.definitionKey));
      const merged = [...footnotes];
      for (const entry of incoming.footnotes) {
        if (!seen.has(entry.definitionKey)) {
          seen.add(entry.definitionKey);
          merged.push(entry);
        }
      }
      footnotes = Object.freeze(merged);
    }
  }
  const markers =
    existing.markers && incoming.markers
      ? Object.freeze([...existing.markers, ...incoming.markers])
      : (incoming.markers ?? existing.markers);
  const layoutDependent =
    existing.layoutDependent || incoming.layoutDependent ? true : undefined;
  const pageBreakBefore =
    existing.pageBreakBefore || incoming.pageBreakBefore ? true : undefined;
  const keepWithNext =
    existing.keepWithNext || incoming.keepWithNext ? true : undefined;
  const keepLinesTogether =
    existing.keepLinesTogether || incoming.keepLinesTogether ? true : undefined;
  const columnBreakBefore =
    existing.columnBreakBefore || incoming.columnBreakBefore ? true : undefined;
  const columnSpan = incoming.columnSpan ?? existing.columnSpan;

  return Object.freeze({
    ...(columnBreakBefore !== undefined ? { columnBreakBefore } : {}),
    ...(columnSpan !== undefined ? { columnSpan } : {}),
    ...(footnotes !== undefined ? { footnotes } : {}),
    ...(keepLinesTogether !== undefined ? { keepLinesTogether } : {}),
    ...(keepWithNext !== undefined ? { keepWithNext } : {}),
    ...(layoutDependent !== undefined ? { layoutDependent } : {}),
    ...(markers !== undefined ? { markers } : {}),
    ...(pageBreakBefore !== undefined ? { pageBreakBefore } : {}),
  });
};

type ComposedFlowTrie = {
  children: WeakMap<PagedFlowIndex, ComposedFlowTrie>;
  index?: PagedFlowIndex;
};

const COMPOSED_FLOW_TRIE: ComposedFlowTrie = { children: new WeakMap() };

const getComposedPaginationFlow = (
  sources: readonly PagedFlowIndex[]
): PagedFlowIndex => {
  let node = COMPOSED_FLOW_TRIE;
  for (const source of sources) {
    let next = node.children.get(source);
    if (!next) {
      next = { children: new WeakMap() };
      node.children.set(source, next);
    }
    node = next;
  }
  if (node.index) return node.index;

  const frozenSources = sources.slice();
  const composed: PagedFlowIndex = Object.freeze({
    compute: (ctx: any): PagedFlowSnapshot => {
      const blocks = new Map<string, PagedFlowBlockHint>();
      let footnoteDefinitionKeys: Set<string> | undefined;

      for (const source of frozenSources) {
        const snap: PagedFlowSnapshot | undefined =
          typeof ctx?.index === 'function'
            ? ctx.index(source)
            : source.compute(ctx);
        if (!snap) continue;
        if (
          snap.footnoteDefinitionKeys &&
          snap.footnoteDefinitionKeys.size > 0
        ) {
          footnoteDefinitionKeys ??= new Set<string>();
          for (const key of snap.footnoteDefinitionKeys) {
            footnoteDefinitionKeys.add(key);
          }
        }
        for (const [blockKey, hint] of snap.blocks) {
          const existing = blocks.get(blockKey);
          blocks.set(
            blockKey,
            existing ? mergePagedFlowHints(existing, hint) : hint
          );
        }
      }

      if (blocks.size === 0 && !footnoteDefinitionKeys) {
        return EMPTY_PAGED_FLOW;
      }

      return Object.freeze({
        blocks,
        ...(footnoteDefinitionKeys ? { footnoteDefinitionKeys } : {}),
      });
    },
    equals: samePagedFlowSnapshot,
    name: 'pagination.flow.composed',
  });

  node.index = composed;
  return composed;
};

const collectPluginContributionsByPointId = <T>(
  editor: Editor,
  pointId: string
): T[] => {
  const out: T[] = [];
  for (const item of facet(editor, contributionFacet)) {
    if (item.id === pointId && item.value !== undefined) {
      out.push(item.value as T);
    }
  }
  return out;
};

/** Resolves and composes all pagination flow sources contributed by installed plugins. */
export const resolveContributedPaginationFlow = (
  editor: Editor
): PagedFlowIndex | undefined => {
  const sources = collectPluginContributionsByPointId<PagedFlowIndex>(
    editor,
    'pagination-flow-source'
  );
  if (sources.length === 0) return undefined;
  if (sources.length === 1) return sources[0];
  return getComposedPaginationFlow(sources);
};

/** Resolves the active paged footnotes renderer contributed by installed plugins. */
export const resolveContributedFootnotesRenderer = (
  editor: Editor
): PagedFootnoteRenderer | undefined =>
  collectPluginContributionsByPointId<PagedFootnoteRenderer>(
    editor,
    'pagination-footnotes-renderer'
  ).at(-1);

const sameOrdinalMap = (
  left: ReadonlyMap<string, number> | null,
  right: ReadonlyMap<string, number> | null
): boolean => {
  if (left === right) return true;
  if (!left || !right || left.size !== right.size) return false;
  for (const [key, value] of left) {
    if (right.get(key) !== value) return false;
  }
  return true;
};

const unwrapModelEditor = (editor: Editor): Editor => {
  let cur = editor;
  const seen = new Set<Editor>();
  while (!seen.has(cur)) {
    seen.add(cur);
    const parent = EDITOR_INTERNALS.get(cur)?.parentEditor;
    if (parent && parent !== cur) {
      cur = parent;
      continue;
    }
    const propParent = (cur as unknown as { readonly editor?: unknown }).editor;
    if (
      typeof propParent === 'object' &&
      propParent !== null &&
      propParent !== cur
    ) {
      cur = propParent as Editor;
      continue;
    }
    break;
  }
  return cur;
};

const resolveHostRegistryKey = (editor: Editor): object => {
  const host = getPagedFootnoteHostEditor(editor);
  return unwrapModelEditor(host);
};

const getHostRegistry = (editor: Editor): HostFootnoteRegistry => {
  const key = resolveHostRegistryKey(editor);
  let entry = readHostRegistrySlot(key);
  if (!entry) {
    entry = {
      active: false,
      ordinalListeners: new Set(),
      ordinals: null,
      pendingFocus: null,
      targets: new Map(),
    };
    writeHostRegistrySlot(key, entry);
  }
  return entry;
};

/** Updates the host editor's map of paged footnote ordinals and notifies listeners. */
export const setPagedFootnoteOrdinals = (
  editor: Editor,
  next: ReadonlyMap<string, number> | null
): void => {
  const registry = getHostRegistry(editor);
  if (sameOrdinalMap(registry.ordinals, next)) return;
  registry.ordinals = next;
  for (const listener of registry.ordinalListeners) {
    listener();
  }
};

/** Reads the current paged footnote ordinal map for an editor. */
export const getPagedFootnoteOrdinals = (
  editor: Editor
): ReadonlyMap<string, number> | null =>
  readHostRegistrySlot(resolveHostRegistryKey(editor))?.ordinals ?? null;

/** Subscribes to changes in the host editor's paged footnote ordinals. */
export const subscribePagedFootnoteOrdinals = (
  editor: Editor,
  listener: () => void
): (() => void) => {
  const registry = getHostRegistry(editor);
  registry.ordinalListeners.add(listener);
  return () => {
    registry.ordinalListeners.delete(listener);
  };
};

/** Marks whether a paged footnote host is currently active for an editor. */
export const setPagedFootnoteHostActive = (
  editor: Editor,
  active: boolean
): void => {
  const registry = getHostRegistry(editor);
  registry.active = active;
  if (!active) {
    registry.pendingFocus = null;
    setPagedFootnoteOrdinals(editor, null);
  }
};

/** Reports whether a paged footnote host is active for an editor. */
export const isPagedFootnoteHostActive = (editor: Editor): boolean =>
  readHostRegistrySlot(resolveHostRegistryKey(editor))?.active ?? false;

/** Links a projected footnote lens editor to its parent host editor. */
export const registerPagedFootnoteHostLink = (
  lensEditor: Editor,
  hostEditor: Editor
): (() => void) => {
  writeLensHostSlot(lensEditor, hostEditor);
  return () => {
    if (readLensHostSlot(lensEditor) === hostEditor) {
      writeLensHostSlot(lensEditor, undefined);
    }
  };
};

/** Resolves the host editor associated with a projected footnote lens editor. */
export const getPagedFootnoteHostEditor = <TEditor extends Editor>(
  editor: TEditor
): TEditor => {
  const direct = readLensHostSlot(editor);
  if (direct) return direct as TEditor;
  const parent = (editor as unknown as { readonly editor?: Editor }).editor;
  if (parent && parent !== editor) {
    const linkedParent = readLensHostSlot(parent);
    if (linkedParent) return linkedParent as TEditor;
  }
  return editor;
};

/** Registers projected footnote definition targets on the host editor registry. */
export const registerProjectedFootnoteTargets = (
  hostEditor: Editor,
  lensEditor: Editor,
  definitionKeys: readonly string[],
  containerEl: unknown
): (() => void) => {
  const registry = getHostRegistry(hostEditor);
  const target: ProjectedFootnoteTarget = { containerEl, lensEditor };
  for (const key of definitionKeys) {
    registry.targets.set(key, target);
  }
  return () => {
    for (const key of definitionKeys) {
      if (registry.targets.get(key) === target) {
        registry.targets.delete(key);
      }
    }
  };
};

/** Looks up the projected lens target for a given footnote definition key. */
export const getProjectedFootnoteTarget = <TEditor extends Editor = Editor>(
  hostEditor: Editor,
  definitionKey: string
): ProjectedFootnoteTarget<TEditor> | undefined =>
  readHostRegistrySlot(resolveHostRegistryKey(hostEditor))?.targets.get(
    definitionKey
  ) as ProjectedFootnoteTarget<TEditor> | undefined;

/** Stores a pending focus request for a projected paged footnote definition. */
export const setPendingPagedFootnoteFocus = (
  hostEditor: Editor,
  pending: PendingPagedFootnoteFocus | null
): void => {
  getHostRegistry(hostEditor).pendingFocus = pending;
};

/** Returns a pending paged footnote focus request matching the given keys. */
export const getPendingPagedFootnoteFocus = (
  hostEditor: Editor,
  definitionKeys: ReadonlySet<string>
): PendingPagedFootnoteFocus | null => {
  const pending = readHostRegistrySlot(
    resolveHostRegistryKey(hostEditor)
  )?.pendingFocus;
  if (!pending || !definitionKeys.has(pending.definitionKey)) return null;
  return pending;
};

/** Clears a matching pending paged footnote focus request from the host registry. */
export const clearPendingPagedFootnoteFocus = (
  hostEditor: Editor,
  pending: PendingPagedFootnoteFocus
): void => {
  const registry = readHostRegistrySlot(resolveHostRegistryKey(hostEditor));
  if (registry?.pendingFocus === pending) {
    registry.pendingFocus = null;
  }
};

/** Model-only footnote citation emitted by `footnotePageFlowIndex` for pagination flow budgets. */
export type FootnotePageFlowCitation = Readonly<{
  definitionKey: string;
  id: string;
}>;

/** Model-only per-block footnote flow hint emitted by `footnotePageFlowIndex`. */
export type FootnotePageFlowBlockHint = Readonly<{
  footnotes: readonly FootnotePageFlowCitation[];
}>;

/** Snapshot produced by `footnotePageFlowIndex`, structurally compatible with `PagedFlowSnapshot`. */
export type FootnotePageFlowSnapshot = Readonly<{
  blocks: ReadonlyMap<string, FootnotePageFlowBlockHint>;
  footnoteDefinitionKeys: ReadonlySet<string>;
}>;

const EMPTY_FOOTNOTE_PAGE_FLOW: FootnotePageFlowSnapshot = Object.freeze({
  blocks: new Map<string, FootnotePageFlowBlockHint>(),
  footnoteDefinitionKeys: new Set<string>(),
});

const sameFootnotePageFlow = (
  prev: FootnotePageFlowSnapshot,
  next: FootnotePageFlowSnapshot
): boolean => {
  if (prev === next) return true;
  if (prev.footnoteDefinitionKeys.size !== next.footnoteDefinitionKeys.size) {
    return false;
  }
  for (const key of prev.footnoteDefinitionKeys) {
    if (!next.footnoteDefinitionKeys.has(key)) return false;
  }
  if (prev.blocks.size !== next.blocks.size) return false;
  for (const [blockKey, prevHint] of prev.blocks) {
    const nextHint = next.blocks.get(blockKey);
    if (!nextHint || prevHint.footnotes.length !== nextHint.footnotes.length) {
      return false;
    }
    for (let i = 0; i < prevHint.footnotes.length; i += 1) {
      if (
        prevHint.footnotes[i].definitionKey !==
        nextHint.footnotes[i].definitionKey
      ) {
        return false;
      }
    }
  }
  return true;
};

/**
 * Reactive flow index projecting top-level footnote citations and canonical
 * root `footnoteDefinition` keys into pagination's `PageFlowSource` contract
 * without mutating stored document nodes.
 */
export const footnotePageFlowIndex: PagedFlowIndex<FootnotePageFlowSnapshot> =
  Object.freeze({
    compute: (
      ctx:
        | Editor
        | {
            readonly children: () => readonly Descendant[];
            readonly key: (at: Path | Descendant) => string | null;
          }
    ): FootnotePageFlowSnapshot => {
      const readChildren =
        'children' in ctx && typeof ctx.children === 'function'
          ? () => ctx.children()
          : () => childrenGet(ctx as Editor);
      const readKey =
        'key' in ctx && typeof ctx.key === 'function'
          ? (at: Path | Descendant) => ctx.key(at)
          : (at: Path | Descendant) => nodeKey(ctx as Editor, at);
      const children = readChildren();
      const index = collectFootnoteIndexFromNodes(children);
      if (index.definitions.length === 0) return EMPTY_FOOTNOTE_PAGE_FLOW;

      const canonicalDefKeyByRef = new Map<string, string>();
      const footnoteDefinitionKeys = new Set<string>();

      for (const [defNode, defPath] of index.definitions) {
        if (defPath.length !== 1) continue;
        const ref = extractFootnoteRef(defNode);
        if (!ref || canonicalDefKeyByRef.has(ref)) continue;
        const rawDefKey = readKey(defNode);
        if (rawDefKey === null || rawDefKey === undefined) continue;
        const defKey = String(rawDefKey);
        if (!defKey) continue;
        canonicalDefKeyByRef.set(ref, defKey);
        footnoteDefinitionKeys.add(defKey);
      }

      if (footnoteDefinitionKeys.size === 0) return EMPTY_FOOTNOTE_PAGE_FLOW;

      const citationsByBlock = new Map<string, FootnotePageFlowCitation[]>();
      const seenByBlock = new Map<string, Set<string>>();

      for (const [refNode, refPath] of index.references) {
        const ref = extractFootnoteRef(refNode);
        if (!ref) continue;
        const defKey = canonicalDefKeyByRef.get(ref);
        if (!defKey) continue;
        const topIndex = refPath[0];
        const topNode = topIndex !== undefined ? children[topIndex] : undefined;
        if (!topNode) continue;
        const rawBlockKey = readKey(topNode);
        if (rawBlockKey === null || rawBlockKey === undefined) continue;
        const blockKey = String(rawBlockKey);
        if (!blockKey || blockKey === defKey) continue;

        let seen = seenByBlock.get(blockKey);
        if (!seen) {
          seen = new Set<string>();
          seenByBlock.set(blockKey, seen);
        }
        if (seen.has(defKey)) continue;
        seen.add(defKey);

        let list = citationsByBlock.get(blockKey);
        if (!list) {
          list = [];
          citationsByBlock.set(blockKey, list);
        }
        list.push(Object.freeze({ definitionKey: defKey, id: defKey }));
      }

      const blocks = new Map<string, FootnotePageFlowBlockHint>();
      for (const [blockKey, list] of citationsByBlock) {
        blocks.set(blockKey, Object.freeze({ footnotes: Object.freeze(list) }));
      }

      return Object.freeze({ blocks, footnoteDefinitionKeys });
    },
    equals: sameFootnotePageFlow,
    name: 'footnote.pageFlow',
  });

const containsDefinition = (node: Descendant): boolean =>
  isElementNode(node) &&
  (node.type === 'footnoteDefinition' ||
    node.children.some(containsDefinition));

function vetoNestedDefinition({
  edge,
  from,
  fromRoot,
  payload,
  side,
  target: [target, path],
}: {
  edge: string;
  from: Editor;
  fromRoot?: string;
  payload:
    | { kind: 'nodes'; nodes: readonly ElementNode[] }
    | { kind: 'text'; range: Range };
  side?: 'start' | 'end';
  target: readonly [ElementNode, Path];
}) {
  if (side && containsDefinition(target)) return true;
  if (
    !side &&
    path.length === 1 &&
    (edge !== 'inside' || payload.kind === 'text')
  ) {
    return false;
  }
  if (payload.kind === 'nodes') return payload.nodes.some(containsDefinition);
  const [start, end] = rangeEdges(payload.range);
  return (
    start.path[0] !== end.path[0] &&
    childrenGet(from, fromRoot)
      .slice(start.path[0] + 1, end.path[0] + 1)
      .some(containsDefinition)
  );
}

function resolveFootnoteState(editor: Editor): Partial<FootnotePluginState> {
  if (hasPlugin(editor, 'footnote')) {
    const storeState = getPluginStore<FootnotePluginState>(
      editor,
      'footnote'
    ).get();
    if (storeState) return storeState;
  }
  const opts = pluginOptions<BaseFootnotePluginOptions>(editor, 'footnote');
  return {
    numbering: opts?.initialState?.numbering ?? opts?.numbering,
    numberingFormat:
      opts?.initialState?.numberingFormat ?? opts?.numberingFormat,
  };
}

const resolveFootnoteTxEditor = (tx: Transaction): Editor | undefined =>
  (tx as unknown as Record<symbol, Editor | undefined>)[TX_SURFACE_EDITOR] ??
  (getTxDraft(tx)?.params.editor as Editor | undefined);

function runFootnoteTxOp<T>(
  target: Editor | Transaction,
  name: string,
  fn: (actions: ReturnType<typeof footnoteActions>) => T,
  fallback: T
): T {
  if (!('tx' in target)) {
    const editor = resolveFootnoteTxEditor(target);
    if (!editor) return fallback;
    return fn(footnoteActions(target, editor));
  }
  let result: T = fallback;
  const commit = target.tx(
    (tx) => {
      result = fn(footnoteActions(tx, target));
    },
    { origin: `footnote:${name}` }
  );
  if (
    commit === null &&
    EDITOR_INTERNALS.get(target)?.getLastRefusal?.() !== undefined
  ) {
    return fallback;
  }
  return result;
}

/** Lists footnote definition entries in `editor`, optionally filtered by `ref`. */
export const footnoteDefinitions = (
  editor: Editor,
  input?: Readonly<{ ref?: string }>
): Array<readonly [FootnoteDefinitionElement, Path]> => {
  const all = collectFootnoteIndex(editor).definitions;
  if (!input?.ref) return all;
  return all.filter(([def]) => extractFootnoteRef(def) === input.ref);
};

/** Returns the first matching footnote definition entry for `ref` in `editor`. */
export const footnoteDefinition = (
  editor: Editor,
  input: Readonly<{ ref: string }>
): readonly [FootnoteDefinitionElement, Path] | undefined =>
  footnoteDefinitions(editor, input)[0];

/** Lists inline footnote reference entries in `editor`, optionally filtered by `ref`. */
export const footnoteReferences = (
  editor: Editor,
  input?: Readonly<{ ref?: string }>
): Array<readonly [FootnoteElement, Path]> => {
  const all = collectFootnoteIndex(editor).references;
  if (!input?.ref) return all;
  return all.filter(([node]) => extractFootnoteRef(node) === input.ref);
};

/** Lists unique footnote reference identifiers that have definitions in `editor`. */
export const footnoteRefs = (editor: Editor): string[] => [
  ...new Set(footnoteDefinitions(editor).map(([d]) => extractFootnoteRef(d))),
];

/** Returns the next unused numeric footnote reference identifier for `editor`. */
export const footnoteNextRef = (editor: Editor): string => {
  const { used } = collectFootnoteIndexFromNodes(childrenGet(editor));
  let n = 1;
  while (used.has(String(n))) {
    n += 1;
  }
  return String(n);
};

/** Computes the formatted display label for a footnote `ref` in `editor`. */
export const footnoteLabel = (
  editor: Editor,
  input: Readonly<{ ref: string }>,
  stateOverride?: Partial<FootnotePluginState>
): string | undefined => {
  const { ref } = input;
  if (!ref || !collectFootnoteIndex(editor).orderedRefs.includes(ref)) {
    return undefined;
  }
  const st = stateOverride ?? resolveFootnoteState(editor);
  const numbering = st.numbering ?? 'literal';
  const numberingFormat = st.numberingFormat ?? 'decimal';
  if (numbering === 'literal') return ref;
  if (numbering === 'page') {
    const ordinals = getPagedFootnoteOrdinals(editor);
    if (ordinals !== null) {
      const canonicalDef = footnoteDefinitions(editor, { ref })[0];
      if (canonicalDef && canonicalDef[1].length === 1) {
        const defKey = nodeKey(editor, canonicalDef[1]);
        const pageOrdinal = defKey ? ordinals.get(defKey) : undefined;
        if (pageOrdinal !== undefined) {
          return formatFootnoteOrdinal(pageOrdinal, numberingFormat);
        }
      }
      return ref;
    }
  }
  const { orderedRefs } = collectFootnoteIndex(editor);
  const index = orderedRefs.indexOf(ref);
  if (index === -1) return undefined;
  return formatFootnoteOrdinal(index + 1, numberingFormat);
};

/** Computes deterministic DOM anchor ID and jump target for a footnote node at `path`. */
export const footnoteAnchor = (
  editor: Editor,
  input: Readonly<{ path: Path; root?: string }>
): FootnoteAnchor | undefined => {
  const { path, root } = input;
  const activeRoot = root ?? editor?.state.root;
  const node = nodeGet(editor, path, root);
  if (!isElementNode(node)) return undefined;
  const ref = extractFootnoteRef(node);
  if (!ref) return undefined;
  const isDef =
    node.type === 'footnote_definition' || node.type === 'footnoteDefinition';
  const index = collectFootnoteIndex(editor, root);
  const matchingDefs = index.definitions.filter(
    ([def]) => extractFootnoteRef(def) === ref
  );
  const matchingRefs = index.references.filter(
    ([item]) => extractFootnoteRef(item) === ref
  );
  const sameKind = isDef ? matchingDefs : matchingRefs;
  const foundIdx = sameKind.findIndex(([, p]) => pathEquals(p, path));
  if (foundIdx === -1) return undefined;
  const occurrence = foundIdx + 1;
  const encodedRoot =
    !activeRoot || activeRoot === 'main'
      ? undefined
      : encodeFootnoteFragment(activeRoot);
  const encodedRef = encodeFootnoteFragment(ref);
  const idPrefix =
    encodedRoot === undefined
      ? `${isDef ? 'fn' : 'fnref'}-${encodedRef}`
      : `${isDef ? 'fn' : 'fnref'}@${encodedRoot}@${encodedRef}`;
  const targetId =
    encodedRoot === undefined
      ? `${isDef ? 'fnref' : 'fn'}-${encodedRef}`
      : `${isDef ? 'fnref' : 'fn'}@${encodedRoot}@${encodedRef}`;
  const hasTarget = isDef
    ? occurrence === 1 && matchingRefs.length > 0
    : matchingDefs.length > 0;
  return {
    id: occurrence > 1 ? `${idPrefix}:${occurrence}` : idPrefix,
    ...(hasTarget ? { target: targetId } : {}),
  };
};

/** Returns whether the footnote definition at `path` duplicates an earlier definition with the same ref. */
export const footnoteIsDuplicateDefinition = (
  editor: Editor,
  input: Readonly<{ path: Path }>
): boolean => {
  const { path } = input;
  const node = nodeGet(editor, path);
  if (!isElementNode(node)) return false;
  const ref = extractFootnoteRef(node);
  if (!ref) return false;
  const matches = footnoteDefinitions(editor, { ref });
  if (matches.length <= 1) return false;
  return !pathEquals(matches[0][1], path);
};

/** Creates or selects a footnote definition block for `ref` in `target`. */
export const footnoteCreateDefinition = (
  target: Editor | Transaction,
  input: Readonly<{
    focus?: boolean;
    fragment?: readonly Descendant[];
    ref: string;
  }>
): Path | false =>
  runFootnoteTxOp<Path | false>(
    target,
    'createDefinition',
    (actions) => actions.createDefinition(input),
    false
  );

/** Inserts a footnote reference and accompanying definition in `target`. */
export const footnoteInsert = (
  target: Editor | Transaction,
  input?: FootnoteInsertInput,
  options?: Readonly<{ at?: Point | Path | Range; select?: boolean }>
): boolean =>
  runFootnoteTxOp(
    target,
    'insert',
    (actions) => actions.insert(input, options),
    false
  );

/** Assigns a unique ref to a duplicate footnote definition at `path` in `target`. */
export const footnoteNormalizeDuplicateDefinition = (
  target: Editor | Transaction,
  input: Readonly<{ path: Path; ref?: string }>
): string | false =>
  runFootnoteTxOp<string | false>(
    target,
    'normalizeDuplicateDefinition',
    (actions) => actions.normalizeDuplicateDefinition(input),
    false
  );

/** Sequentially renumbers footnote references and definitions in `target`. */
export const footnoteRenumber = (
  target: Editor | Transaction,
  options?: RenumberFootnotesOptions
): boolean =>
  runFootnoteTxOp(
    target,
    'renumber',
    (actions) => actions.renumber(options),
    false
  );

/** Moves selection into the footnote definition matching `ref` in `target`. */
export const footnoteSelectDefinition = (
  target: Editor | Transaction,
  input: Readonly<{ ref: string }>
): boolean =>
  runFootnoteTxOp(
    target,
    'selectDefinition',
    (actions) => actions.selectDefinition(input),
    false
  );

/** Moves selection immediately after the footnote reference matching `ref` in `target`. */
export const footnoteSelectReference = (
  target: Editor | Transaction,
  input: Readonly<{ index?: number; ref: string }>
): boolean =>
  runFootnoteTxOp(
    target,
    'selectReference',
    (actions) => actions.selectReference(input),
    false
  );

const defaultFootnoteTransferFormat: PluginDataTransferFormatDeclaration = {
  accept: ({ data }) =>
    typeof data === 'string' &&
    (data.includes('data-footnote-ref') ||
      data.includes('data-footnotes') ||
      data.includes('data-editor-html-footnote-')),
  decode: ({ data }) =>
    typeof data === 'string' ? decodeGithubFootnoteHtmlToSlice(data) : null,
  mimeType: 'text/html',
  priority: 70,
};

/** Headless plugin providing inline footnote references, numbering, and commands. */
export const BaseFootnotePlugin =
  defineBuiltinPlugin<BaseFootnotePluginOptions>({
    build: ({ options }) => {
      const refType = options.type ?? 'footnoteReference';
      const plugins: Plugin[] = [
        nodeSchema(
          {
            blockContent: false,
            inline: true,
            object: true,
            properties: footnoteProperties,
            type: refType,
            void: true,
          },
          'footnote'
        ),
        provide(pluginStoreFacet, {
          initialState: (): FootnotePluginState => ({
            numbering:
              options.initialState?.numbering ?? options.numbering ?? 'literal',
            numberingFormat:
              options.initialState?.numberingFormat ??
              options.numberingFormat ??
              'decimal',
          }),
          initialViewState: () => ({}),
          key: 'footnote',
        }),
        paginationFlowSource.of(footnotePageFlowIndex),
        transferVeto.of(vetoNestedDefinition),
        provide(domElementSpecFacet, {
          renderer: (el) => ({
            attrs: {
              'data-editor-html-footnote-ref': extractFootnoteRef(el),
              'data-footnote-id':
                typeof el.footnoteId === 'string'
                  ? el.footnoteId
                  : typeof el.ref === 'string'
                    ? el.ref
                    : undefined,
            },
            tag: 'sup',
            void: true,
          }),
          type: refType,
        }),
        htmlRule(refType, {
          decode: ({
            element,
            preserve,
          }: Readonly<{
            element: HtmlElementLike;
            preserve?: (...attrs: string[]) => void;
          }>) => {
            const ref = element.getAttribute('data-editor-html-footnote-ref');
            if (!isNonBlankFootnoteRef(ref)) return undefined;
            preserve?.('data-editor-html-footnote-ref');
            return { children: [{ text: '' }], ref: ref.trim() };
          },
          encode: ({
            content,
            node,
            preserve,
          }: Readonly<{
            content?: unknown;
            node: FootnoteElement;
            preserve?: (...keys: string[]) => void;
          }>) => {
            const ref = extractFootnoteRef(node);
            if (!ref) return null;
            preserve?.('ref');
            return {
              children: [
                {
                  attributes: {
                    'data-editor-html-footnote-ref': ref,
                  },
                  children:
                    content !== undefined
                      ? [content, { text: ref }]
                      : [{ text: ref }],
                  tag: 'a',
                },
              ],
              tag: 'sup',
            };
          },
          match: [
            { attributes: { 'data-editor-html-footnote-ref': true }, tag: 'a' },
          ],
          prepareDocument: ({
            document: doc,
          }: Readonly<{ document: HtmlDocumentLike }>) => {
            prepareGithubFootnoteHtmlDocument(doc);
          },
          priority: 10,
        } as unknown as CodecEntry),
        markdownRule('footnote', {
          encode: ({ node }: Readonly<{ node: FootnoteElement }>) => {
            const ref = extractFootnoteRef(node);
            return ref ? `[^${ref}]` : '';
          },
        } as unknown as CodecEntry),
        provide(dataTransferFormatFacet, defaultFootnoteTransferFormat),
        provide(renderStaticFacet, {
          options: options as Readonly<Record<string, unknown>>,
          render: (node) => {
            const id = isElementNode(node)
              ? typeof node.footnoteId === 'string'
                ? node.footnoteId
                : typeof node.ref === 'string'
                  ? node.ref
                  : ''
              : '';
            return `<sup data-footnote-id="${escapeHtmlAttr(id)}" data-editor-html-footnote-ref="${escapeHtmlAttr(id)}"></sup>`;
          },
          type: refType,
        }),
        keymap('footnote', {
          insert: {
            handler: ({ editor }: { readonly editor: Editor }): boolean =>
              footnoteInsert(editor, { focusDefinition: true }),
            keys: 'mod+alt+f',
          },
        }),
        provide(sliceExportFacet, ({ editor, input, next }) => {
          const base = next();
          const sel = (input as { selection?: import('../../core').Selection })
            .selection;
          if (sel?.kind !== 'text') return base;
          const [start, end] = rangeEdges(sel);
          const last = nodeGet(editor, [end.path[0]], sel.root);
          if (!isElementNode(last) || last.type !== 'footnoteDefinition') {
            return base;
          }
          if (
            start.path[0] === end.path[0] &&
            pathEquals(start.path, end.path) &&
            base.content.length === 1 &&
            isTextNode(base.content[0])
          ) {
            return {
              ...base,
              content: [{ type: 'paragraph', children: base.content }],
              openStart: 1,
              openEnd: 1,
            };
          }
          const edge = pointsEnd(editor, [end.path[0]], sel.root);
          if (
            edge &&
            pathEquals(edge.path, end.path) &&
            edge.offset === end.offset
          ) {
            const first = pointsStart(editor, [start.path[0]], sel.root);
            return {
              ...base,
              openEnd: 0,
              openStart:
                first &&
                pathEquals(first.path, start.path) &&
                first.offset === start.offset
                  ? 0
                  : base.openStart,
            };
          }
          return base;
        }),
        override(ReplaceSlice, ({ input, next, tx }) => {
          const slice = (
            input as {
              readonly slice?: {
                readonly content?: readonly Descendant[];
                readonly openEnd?: number;
                readonly openStart?: number;
              };
            }
          )?.slice;
          const content = slice?.content;
          if (!slice || !Array.isArray(content) || content.length === 0) {
            return next();
          }

          const defNodes: ElementNode[] = [];
          const split = (node: Descendant): Descendant[] => {
            if (!isElementNode(node)) return [node];
            if (
              node.type === 'footnoteDefinition' ||
              node.type === 'footnote_definition'
            ) {
              defNodes.push(node);
              return [];
            }
            const children = node.children.flatMap(split);
            if (!children.length && node.type === 'tableCell') {
              children.push({ type: 'paragraph', children: [{ text: '' }] });
            }
            return [{ ...node, children }];
          };
          const bodyNodes = content.flatMap(split);
          const cmdEditor = resolveFootnoteTxEditor(tx);
          const sel =
            tx.selection() ?? (cmdEditor ? selectionGet(cmdEditor) : null);
          if (
            !defNodes.length &&
            !(
              sel?.kind === 'node' &&
              sel.paths.length &&
              slice.openStart === 1 &&
              slice.openEnd === 1 &&
              sel.paths.every(
                (path) => nodeGet(tx, path, sel.root)?.type === 'tableCell'
              )
            )
          ) {
            return next();
          }
          const selRoot = input.root ?? sel?.root ?? cmdEditor?.state.root;
          const { used } = collectFootnoteIndexFromNodes(
            tx.children(selRoot),
            cmdEditor
          );
          const incoming = new Set(
            collectFootnoteIndexFromNodes(bodyNodes, cmdEditor).references.map(
              ([node]) => extractFootnoteRef(node)
            )
          );
          const remap = (
            nodes: readonly Descendant[],
            mapping: Map<string, string>
          ): Descendant[] =>
            nodes.map((node) => {
              if (!isElementNode(node)) return node;
              const ref =
                node.type === refType ||
                node.type === 'footnoteReference' ||
                node.type === 'footnoteDefinition'
                  ? mapping.get(extractFootnoteRef(node))
                  : undefined;
              return {
                ...node,
                ...(ref ? { ref } : {}),
                children: remap(node.children, mapping),
              };
            });
          const prepare = () => {
            const mapping = new Map<string, string>();
            for (const node of defNodes) {
              const ref = extractFootnoteRef(node);
              if (!incoming.has(ref) || mapping.has(ref)) continue;
              let nextRef = ref;
              if (used.has(ref)) {
                if (/^\d+$/u.test(ref)) nextRef = nextFootnoteRef(used);
                else {
                  let n = 2;
                  while (used.has(`${ref}-${n}`)) n += 1;
                  nextRef = `${ref}-${n}`;
                }
              }
              mapping.set(ref, nextRef);
              used.add(nextRef);
            }
            return {
              body: remap(bodyNodes, mapping),
              definitions: remap(defNodes, mapping),
            };
          };
          const isSinglePlainPara = Boolean(
            bodyNodes.length === 1 &&
            isElementNode(bodyNodes[0]) &&
            bodyNodes[0].type === 'paragraph' &&
            !bodyNodes[0].listStyleType &&
            !bodyNodes[0].align &&
            bodyNodes[0].indent === undefined
          );

          const beforeSteps = tx.steps.length;
          tx.tags.add('paste');
          const cells =
            sel?.kind === 'node' &&
            sel.paths.every((path) => {
              const node = nodeGet(tx, path, selRoot);
              return (
                isElementNode(node) &&
                (node.type === 'tableCell' || node.type === 'tableCellHeader')
              );
            })
              ? sel.paths
              : [];
          const toInsert: Descendant[] = [];
          if (cells.length) {
            for (const path of cells) {
              const { body, definitions } = prepare();
              const cell = getNodeAtDoc(tx.getValue(), path, selRoot);
              if (!isElementNode(cell)) continue;
              if (body.length) {
                nodesReplaceChildren(tx, [], {
                  at: path,
                  count: cell.children.length,
                  index: 0,
                  root: selRoot,
                });
                nodesInsert(tx, body, { at: [...path, 0], root: selRoot });
              }
              toInsert.push(...definitions);
            }
            const point = pointsEnd(tx, cells.at(-1), selRoot);
            if (point) {
              tx.setSelection({ kind: 'text', anchor: point, focus: point });
            }
          } else {
            const { body, definitions } = prepare();
            const table =
              body.length === 1 &&
              isElementNode(body[0]) &&
              body[0].type === 'table'
                ? body[0]
                : null;
            const cellPath =
              sel?.kind === 'text' ? sel.anchor.path.slice(0, -2) : [];
            const target = cellPath.length
              ? getNodeAtDoc(tx.getValue(), cellPath, selRoot)
              : null;
            if (
              table &&
              isElementNode(target) &&
              target.type === 'tableCell' &&
              table.children.every(isElementNode)
            ) {
              const tablePath = cellPath.slice(0, -2);
              const rowIndex = cellPath.at(-2) ?? 0;
              const colIndex = cellPath.at(-1) ?? 0;
              let last = cellPath;
              for (const [dy, row] of table.children.entries()) {
                const rowPath = [...tablePath, rowIndex + dy];
                const current = getNodeAtDoc(tx.getValue(), rowPath, selRoot);
                if (!isElementNode(current)) {
                  nodesInsert(tx, [row], {
                    at: [...tablePath, rowIndex + dy],
                    root: selRoot,
                  });
                  last = [...rowPath, row.children.length - 1];
                  continue;
                }
                const count = Math.min(
                  row.children.length,
                  current.children.length - colIndex
                );
                if (count > 0) {
                  nodesReplaceChildren(tx, [], {
                    at: rowPath,
                    count,
                    index: colIndex,
                    root: selRoot,
                  });
                }
                nodesInsert(tx, row.children, {
                  at: [...rowPath, colIndex],
                  root: selRoot,
                });
                last = [...rowPath, colIndex + row.children.length - 1];
              }
              if (pathEquals(last, cellPath)) {
                const point = pointsEnd(tx, last, selRoot);
                if (point) {
                  tx.setSelection({
                    kind: 'text',
                    anchor: point,
                    focus: point,
                  });
                }
              } else {
                tx.setSelection({
                  kind: 'grid',
                  tablePath,
                  anchorCell: [rowIndex, colIndex],
                  focusCell: [last.at(-2) ?? 0, last.at(-1) ?? 0],
                  anchorCellPath: cellPath,
                  focusCellPath: last,
                  ...(selRoot ? { root: selRoot } : {}),
                });
              }
            } else if (body.length) {
              sliceReplace(
                tx,
                {
                  content: body,
                  openEnd: isSinglePlainPara ? 1 : (slice.openEnd ?? 0),
                  openStart: isSinglePlainPara ? 1 : (slice.openStart ?? 0),
                },
                {
                  ...(input as unknown as Record<string, unknown>),
                  root: selRoot,
                }
              );
            }
            toInsert.push(...definitions);
          }
          if (toInsert.length) {
            const nodes = tx.children(selRoot);
            const index = findEndMatterInsertIndex(nodes);
            if (!cells.length && index === nodes.length) {
              sliceReplace(
                tx,
                { content: toInsert, openEnd: 0, openStart: 0 },
                { at: { kind: 'node', paths: [] }, root: selRoot }
              );
            } else {
              nodesInsert(tx, toInsert, { at: [index], root: selRoot });
            }
          }
          return tx.steps.length > beforeSteps;
        }),
      ];
      if (Array.isArray(options.dataTransferFormats)) {
        for (const fmt of options.dataTransferFormats) {
          if (fmt) {
            plugins.push(
              provide(
                dataTransferFormatFacet,
                fmt as unknown as PluginDataTransferFormatDeclaration
              )
            );
          }
        }
      }
      if (options.component != null) {
        plugins.push(
          provide(componentFacet, {
            component: options.component,
            pluginKey: 'footnote',
            type: refType,
          })
        );
      }
      if (options.slots && typeof options.slots === 'object') {
        for (const [name, component] of Object.entries(options.slots)) {
          if (component != null) {
            plugins.push(
              provide(slotFacet, { component, name, pluginKey: 'footnote' })
            );
          }
        }
      }
      return plugins;
    },
    key: 'footnote',
    options: defaultFootnoteOptions,
  });

/** Configuration options for the footnote definition block plugin. */
export interface BaseFootnoteDefinitionPluginOptions {
  readonly component?: unknown;
  readonly initialState?: Readonly<Record<string, unknown>>;
  readonly slots?: Readonly<Record<string, unknown>>;
}

const defaultFootnoteDefinitionOptions: BaseFootnoteDefinitionPluginOptions = {
  slots: undefined,
};

/** Headless plugin defining footnote definition blocks and HTML codecs. */
export const BaseFootnoteDefinitionPlugin =
  defineBuiltinPlugin<BaseFootnoteDefinitionPluginOptions>({
    build: ({ options }) => {
      const plugins: Plugin[] = [
        nodeSchema(
          {
            content: 'block+',
            contentMin: 1,
            defaultChild: 'paragraph',
            group: 'block',
            inline: false,
            properties: footnoteProperties,
            slice: { endMatter: true },
            type: 'footnoteDefinition',
          },
          'footnoteDefinition'
        ),
        provide(domElementSpecFacet, {
          renderer: (el) => ({
            attrs: {
              'data-editor-html-footnote-definition': extractFootnoteRef(el),
              'data-footnote-def':
                typeof el.footnoteId === 'string'
                  ? el.footnoteId
                  : typeof el.ref === 'string'
                    ? el.ref
                    : undefined,
            },
            tag: 'div',
          }),
          type: 'footnoteDefinition',
        }),
        htmlRule('footnoteDefinition', {
          decode: ({
            element,
            preserve,
          }: Readonly<{
            element: HtmlElementLike;
            preserve?: (...attrs: string[]) => void;
          }>) => {
            const ref = element.getAttribute(
              'data-editor-html-footnote-definition'
            );
            if (!isNonBlankFootnoteRef(ref)) return undefined;
            preserve?.('data-editor-html-footnote-definition');
            return { ref: ref.trim() };
          },
          encode: ({
            content,
            node,
            preserve,
          }: Readonly<{
            content?: unknown;
            node: FootnoteDefinitionElement;
            preserve?: (...keys: string[]) => void;
          }>) => {
            const ref = extractFootnoteRef(node);
            if (!ref) return null;
            preserve?.('ref');
            return {
              attributes: {
                'data-editor-html-footnote-definition': ref,
              },
              children: content !== undefined ? [content] : [],
              tag: 'div',
            };
          },
          match: [
            {
              attributes: { 'data-editor-html-footnote-definition': true },
              tag: 'div',
            },
          ],
          prepareDocument: ({
            document: doc,
          }: Readonly<{ document: HtmlDocumentLike }>) => {
            prepareGithubFootnoteHtmlDocument(doc);
          },
          priority: 70,
        } as unknown as CodecEntry),
        markdownRule('footnoteDefinition', {
          encode: ({ node }: Readonly<{ node: FootnoteDefinitionElement }>) => {
            const ref = extractFootnoteRef(node);
            if (!ref) return '';
            const text = getPlainText(node.children).trim();
            return text.length > 0 ? `[^${ref}]: ${text}` : `[^${ref}]:`;
          },
        } as unknown as CodecEntry),
        provide(renderStaticFacet, {
          options: options as Readonly<Record<string, unknown>>,
          render: (node, childrenHtml) => {
            const id = isElementNode(node)
              ? typeof node.footnoteId === 'string'
                ? node.footnoteId
                : typeof node.ref === 'string'
                  ? node.ref
                  : ''
              : '';
            return `<div data-footnote-def="${escapeHtmlAttr(id)}" data-editor-html-footnote-definition="${escapeHtmlAttr(id)}">${childrenHtml}</div>`;
          },
          type: 'footnoteDefinition',
        }),
      ];
      if (options.initialState !== undefined) {
        plugins.push(
          provide(pluginStoreFacet, {
            initialState: options.initialState,
            key: 'footnoteDefinition',
          })
        );
      }
      if (options.component != null) {
        plugins.push(
          provide(componentFacet, {
            component: options.component,
            pluginKey: 'footnoteDefinition',
            type: 'footnoteDefinition',
          })
        );
      }
      if (options.slots && typeof options.slots === 'object') {
        for (const [name, component] of Object.entries(options.slots)) {
          if (component != null) {
            plugins.push(
              provide(slotFacet, {
                component,
                name,
                pluginKey: 'footnoteDefinition',
              })
            );
          }
        }
      }
      return plugins;
    },
    key: 'footnoteDefinition',
    options: defaultFootnoteDefinitionOptions,
  });

/** Configuration options for creating a page-scoped footnotes editor lens. */
export type PageFootnotesLensOptions = Readonly<{
  name?: string;
  readOnly?: boolean;
  root?: string;
}>;

type PageFootnotesEditorLens = EditorLensPort & {
  readonly capability: CapabilitySlot<Record<string, never>>;
  readonly capabilityId: symbol;
  readonly checkWrite: (draft: CommitDraft) => CommitAdmission;
  readonly definition: Readonly<{
    blocks: Readonly<{
      select: (
        blocks: readonly Descendant[],
        ctx: Readonly<{ root: string }>
      ) => readonly number[];
    }>;
    name: string;
    readOnly: boolean;
  }>;
  readonly name: string;
  readonly plugin: PluginNode & PluginHandle;
  readonly project: (
    nodes: readonly Descendant[],
    root?: string
  ) => readonly Descendant[];
  readonly projectTransaction: typeof wrapProjectedTransaction;
  readonly projectValue: (value: DocumentValue) => DocumentValue;
  readonly readOnly: boolean;
};

let nextFootnoteLensUid = 1;

/** Creates a read or edit lens projecting footnote definitions for the given refs. */
export function createPageFootnotesLens(
  refs: readonly string[],
  options?: PageFootnotesLensOptions
): PageFootnotesEditorLens;
/** Creates a page footnotes lens projecting footnote definitions from document nodes. */
export function createPageFootnotesLens(
  nodes: readonly Descendant[]
): PageFootnotesEditorLens & {
  readonly getDefinition: (id: string) => Descendant | null;
  readonly listIds: () => string[];
};
export function createPageFootnotesLens(
  refsOrNodes: readonly string[] | readonly Descendant[],
  options?: PageFootnotesLensOptions
): PageFootnotesEditorLens & {
  readonly getDefinition: (id: string) => Descendant | null;
  readonly listIds: () => string[];
} {
  const isRefs = refsOrNodes.length === 0 || typeof refsOrNodes[0] === 'string';
  const refOrder: string[] = isRefs
    ? Array.from(new Set(refsOrNodes as readonly string[]))
    : [];
  const refSet = new Set<string>(refOrder);
  const definitions = new Map<string, Descendant>();

  if (!isRefs) {
    const walk = (list: readonly Descendant[]) => {
      for (const n of list) {
        if (!isElementNode(n)) continue;
        const id =
          typeof n.footnoteId === 'string'
            ? n.footnoteId
            : typeof n.ref === 'string'
              ? n.ref
              : null;
        if (
          (n.type === 'footnote_definition' ||
            n.type === 'footnoteDefinition') &&
          id !== null
        ) {
          definitions.set(id, n);
          if (!refSet.has(id)) {
            refSet.add(id);
            refOrder.push(id);
          }
        }
        walk(n.children);
      }
    };
    walk(refsOrNodes as readonly Descendant[]);
  }

  const targetRoot = options?.root ?? 'main';
  const lensName = options?.name ?? 'footnote:page';
  const isReadOnly = options?.readOnly === true;
  const uid = nextFootnoteLensUid;
  nextFootnoteLensUid += 1;

  const selectBlocks = (
    children: readonly Descendant[],
    ctx: Readonly<{ root: string }>
  ): readonly number[] => {
    if (refSet.size === 0 || ctx.root !== targetRoot) return [];
    const indexByRef = new Map<string, number>();
    for (let i = 0; i < children.length; i += 1) {
      const child = children[i];
      if (!isElementNode(child)) continue;
      const isDef =
        child.type === 'footnote_definition' ||
        child.type === 'footnoteDefinition';
      const ref =
        typeof child.ref === 'string'
          ? child.ref
          : typeof child.footnoteId === 'string'
            ? child.footnoteId
            : null;
      if (!isDef || !ref || !refSet.has(ref) || indexByRef.has(ref)) continue;
      indexByRef.set(ref, i);
    }
    const indices: number[] = [];
    for (const ref of refOrder) {
      const idx = indexByRef.get(ref);
      if (idx !== undefined) {
        indices.push(idx);
      }
    }
    return indices;
  };

  const projectNodes = (
    nodes: readonly Descendant[],
    root = 'main'
  ): readonly Descendant[] => {
    const indices = selectBlocks(nodes, { root });
    return indices.map((idx) => nodes[idx]);
  };

  const projectValue = (value: DocumentValue): DocumentValue => {
    const nextChildren = projectNodes(value.children, 'main');
    let nextRoots: Record<string, readonly Descendant[]> | undefined;
    if (value.roots) {
      nextRoots = Object.create(null) as Record<string, readonly Descendant[]>;
      for (const key of Object.keys(value.roots)) {
        if (!isSafeObjectKey(key) || !Object.hasOwn(value.roots, key)) continue;
        nextRoots[key] = projectNodes(value.roots[key], key);
      }
    }
    return {
      children: nextChildren,
      ...(nextRoots ? { roots: nextRoots } : {}),
      ...(value.records ? { records: value.records } : {}),
      ...(value.meta ? { meta: value.meta } : {}),
    };
  };

  const checkWrite = (draft: CommitDraft): CommitAdmission => {
    if (
      isReadOnly &&
      !draft.steps.every((step) => step.kind === 'setSelection')
    ) {
      return { allow: false, reason: `lens-read-only:${lensName}` };
    }
    return { allow: true };
  };

  const definition = Object.freeze({
    blocks: Object.freeze({ select: selectBlocks }),
    name: lensName,
    readOnly: isReadOnly,
  });

  const capability: CapabilitySlot<Record<string, never>> = {
    createSessionState: () => ({
      beforeCommit: isReadOnly ? checkWrite : undefined,
      projectRead: (view: ReadView): ReadView => {
        const projected = projectValue({
          children: view.children,
          meta: view.meta,
          records: view.records,
          roots: view.roots,
        });
        return {
          ...view,
          children: projected.children,
          meta: projected.meta ?? {},
          records: projected.records ?? {},
          roots: projected.roots ?? {},
        };
      },
      state: {},
    }),
    hookMask: HOOK_PROJECT_READ | (isReadOnly ? HOOK_BEFORE_COMMIT : 0),
    id: Symbol(`platejs.vnext.footnote.lens.${lensName}.${uid}`),
    priority: 25,
  };

  const plugin = definePlugin({
    build: () => [provide(capabilityFacet, capability)],
    key: `lens:${lensName}:${uid}`,
  });

  return {
    capability,
    capabilityId: capability.id,
    checkWrite,
    definition,
    getDefinition: (id: string) => definitions.get(id) ?? null,
    listIds: () => [...definitions.keys()],
    name: lensName,
    plugin,
    project: projectNodes,
    projectTransaction: wrapProjectedTransaction,
    projectValue,
    readOnly: isReadOnly,
  };
}

/** Inline void element node referencing a footnote definition by ref or ID. */
export type FootnoteElement = ElementNode & {
  readonly footnoteId?: string;
  readonly ref?: string;
  readonly type: 'footnote' | 'footnoteReference';
};

/** End-matter block element node holding the body of a footnote definition. */
export type FootnoteDefinitionElement = ElementNode & {
  readonly footnoteId?: string;
  readonly ref?: string;
  readonly type: 'footnote_definition' | 'footnoteDefinition';
};
