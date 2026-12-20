import {
  type Commit,
  compileHtmlToNodes,
  countWork,
  decodeHtmlEntities,
  definePlugin as _defineCorePlugin,
  type Descendant,
  type DocumentValue,
  type DOMElementSpecHint,
  type Editor,
  type ElementNode,
  escapeHtmlAttr,
  getNodeAtDoc,
  getPluginLineage,
  getPlainText,
  HtmlCodecPort,
  type HtmlCodecPortApi,
  isElementNode,
  isTextNode,
  LockPolicyPort,
  type NodeKey,
  type Path,
  pathCompare,
  pathEquals,
  type Point,
  sameValue,
  sanitizeUrl,
  type Selection as CoreSelection,
  SelectionApi,
  type TextNode,
  type Transaction,
} from '../../core';
import {
  BlockquotePlugin,
  ParagraphPlugin,
  HeadingPlugin,
  CodeBlockPlugin,
} from '../../features/basic';
import {
  changeLanes,
  changedListMarkers,
  countAll,
  createLanes,
  readAncestorEntries,
  type ListEntry,
  type ListFacts,
  type ListLanes,
} from '../../features/list/lib/listNumbering.internal';
import { transferList } from '../../features/list/lib/listTransfer';
import { parseHtml as _parseHtmlWithCodecs } from '../../html';
import { htmlInlineMarks } from '../../html/html-inline-style';
import {
  parseHtmlAttrs,
  RAW_SKIP_HTML_TAGS,
  scanHtmlTokens,
  VOID_HTML_TAGS,
} from '../../html/html-scan';
import {
  parseInlineCssDeclarations,
  isSafeStyleValue,
} from '../../interchange/css-safety';

export {
  BlockquotePlugin,
  BlockquotePlugin as BaseBlockquotePlugin,
  BoldPlugin,
  BoldPlugin as BaseBoldPlugin,
  CodeBlockPlugin,
  CodeBlockPlugin as BaseCodeBlockPlugin,
  CodePlugin,
  CodePlugin as BaseCodePlugin,
  HeadingPlugin,
  HeadingPlugin as BaseHeadingPlugin,
  HighlightPlugin,
  HighlightPlugin as BaseHighlightPlugin,
  HorizontalRulePlugin,
  HorizontalRulePlugin as BaseHorizontalRulePlugin,
  ItalicPlugin,
  ItalicPlugin as BaseItalicPlugin,
  type LinkElement,
  LinkPlugin,
  LinkPlugin as BaseLinkPlugin,
  ParagraphPlugin,
  ParagraphPlugin as BaseParagraphPlugin,
  StrikethroughPlugin,
  StrikethroughPlugin as BaseStrikethroughPlugin,
  UnderlinePlugin,
  UnderlinePlugin as BaseUnderlinePlugin,
} from '../../features/basic';

/** List style identifier such as disc, decimal, todo, or a custom marker name. */
export type ListType = 'decimal' | 'disc' | 'todo' | (string & {});
/** CSS line style applied to a paragraph border side. */
export type ParagraphBorderStyle =
  | 'dashed'
  | 'dotted'
  | 'double'
  | 'none'
  | 'solid';
/** Color, line style, and width settings for one side of a paragraph border. */
export interface ParagraphBorderSide {
  readonly color?: string;
  readonly style?: ParagraphBorderStyle;
  readonly width?: number;
}
/** Boolean toggle or detailed border configuration for a paragraph side. */
export type ParagraphBorderSideValue = ParagraphBorderSide | boolean;
/** Per-side border and padding specification for paragraph blocks. */
export interface ParagraphBorder extends ParagraphBorderSide {
  readonly between?: ParagraphBorderSideValue;
  readonly bottom?: ParagraphBorderSideValue;
  readonly left?: ParagraphBorderSideValue;
  readonly padding?: number;
  readonly right?: ParagraphBorderSideValue;
  readonly top?: ParagraphBorderSideValue;
  readonly [key: string]: unknown;
}
/** Resolved document bookmark target with its slug, href, node, path, and text. */
export interface BookmarkEntry {
  readonly href: string;
  readonly node: ElementNode;
  readonly path: Path;
  readonly root?: string;
  readonly slug: string;
  readonly text: string;
}
/** Adapter interface for lowlight syntax highlighting instances. */
export interface CodeHighlightLowlight {
  readonly listLanguages?: () => readonly string[];
  readonly highlight: (
    lang: string,
    code: string
  ) => { readonly children: readonly any[] };
  readonly registered: (lang: string) => boolean;
}
/** Plugin state holding the active lowlight highlighter and default language. */
export interface CodeHighlightPluginState {
  readonly defaultLanguage?: string | null;
  readonly lowlight: CodeHighlightLowlight | null;
}

const BOOKMARK_SLUG_RE = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
const INTERNAL_BOOKMARK_NAME_RE = /^bookmark_\d+$/i;

const stripBookmarkHash = (raw: string): string => {
  const trimmed = raw.trim();
  return trimmed.startsWith('#') ? trimmed.slice(1).trim() : trimmed;
};

/** Returns whether a value is a valid user-facing bookmark slug. */
export const isValidBookmarkSlug = (value: unknown): value is string =>
  typeof value === 'string' &&
  BOOKMARK_SLUG_RE.test(value) &&
  !INTERNAL_BOOKMARK_NAME_RE.test(value);

/** Sanitizes a raw string into a valid bookmark slug or undefined if empty. */
export const normalizeBookmarkSlug = (raw: string): string | undefined => {
  const cleaned = stripBookmarkHash(raw)
    .replaceAll(/[\s-]+/g, '_')
    .replaceAll(/[^A-Za-z0-9_]/g, '')
    .replaceAll(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (cleaned.length === 0) return undefined;
  const prefixed = /^[A-Za-z]/.test(cleaned) ? cleaned : `b_${cleaned}`;
  const candidate = INTERNAL_BOOKMARK_NAME_RE.test(prefixed)
    ? `b_${prefixed}`
    : prefixed;
  const truncated = candidate.slice(0, 40);
  return isValidBookmarkSlug(truncated) ? truncated : undefined;
};

const PARAGRAPH_BORDER_STYLES = ['solid', 'dashed', 'dotted'] as const;
const PARAGRAPH_BORDER_SIDES = ['top', 'bottom', 'left', 'right'] as const;
const PARAGRAPH_BORDER_KEYS = new Set([
  'between',
  'bottom',
  'color',
  'left',
  'padding',
  'right',
  'style',
  'top',
  'width',
]);
const DEFAULT_PARAGRAPH_BORDER_WIDTH = 1;
const DEFAULT_PARAGRAPH_BORDER_STYLE: ParagraphBorderStyle = 'solid';
const DEFAULT_PARAGRAPH_BORDER_COLOR = 'currentColor';
const MAX_PARAGRAPH_BORDER_WIDTH = 24;
const MAX_PARAGRAPH_BORDER_PADDING = 96;

const roundParagraphCssNumber = (value: number): number =>
  Math.round(value * 100) / 100;

const isParagraphBorderStyle = (
  value: unknown
): value is ParagraphBorderStyle =>
  typeof value === 'string' &&
  PARAGRAPH_BORDER_STYLES.some((style) => style === value);

const isValidParagraphBorderWidth = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isFinite(value) &&
  value > 0 &&
  value <= MAX_PARAGRAPH_BORDER_WIDTH;

const isValidParagraphBorderPadding = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isFinite(value) &&
  value >= 0 &&
  value <= MAX_PARAGRAPH_BORDER_PADDING;

/** Type guard checking whether a value is a valid paragraph border configuration. */
export const isParagraphBorder = (value: unknown): value is ParagraphBorder => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!PARAGRAPH_BORDER_KEYS.has(key)) return false;
  }
  let hasActiveSide = false;
  for (const side of [...PARAGRAPH_BORDER_SIDES, 'between'] as const) {
    const entry = record[side];
    if (entry !== undefined && typeof entry !== 'boolean') return false;
    if (entry === true) hasActiveSide = true;
  }
  if (!hasActiveSide) return false;
  if (
    record.width !== undefined &&
    !isValidParagraphBorderWidth(record.width)
  ) {
    return false;
  }
  if (record.style !== undefined && !isParagraphBorderStyle(record.style)) {
    return false;
  }
  if (
    record.color !== undefined &&
    (typeof record.color !== 'string' || !isSafeStyleValue(record.color))
  ) {
    return false;
  }
  if (
    record.padding !== undefined &&
    !isValidParagraphBorderPadding(record.padding)
  ) {
    return false;
  }
  return true;
};

/** Normalizes a paragraph border object, returning undefined when no side is active. */
export const normalizeParagraphBorder = (
  border: ParagraphBorder | null | undefined
): ParagraphBorder | undefined => {
  if (!border || typeof border !== 'object' || Array.isArray(border)) {
    return undefined;
  }
  const next: {
    between?: boolean;
    bottom?: boolean;
    color?: string;
    left?: boolean;
    padding?: number;
    right?: boolean;
    style?: ParagraphBorderStyle;
    top?: boolean;
    width?: number;
  } = {};
  if (border.top) next.top = true;
  if (border.bottom) next.bottom = true;
  if (border.left) next.left = true;
  if (border.right) next.right = true;
  if (border.between) next.between = true;
  if (!next.top && !next.bottom && !next.left && !next.right && !next.between) {
    return undefined;
  }
  if (isValidParagraphBorderWidth(border.width)) {
    next.width = roundParagraphCssNumber(border.width);
  }
  if (isParagraphBorderStyle(border.style)) {
    next.style = border.style;
  }
  if (typeof border.color === 'string') {
    const trimmed = border.color.trim();
    if (trimmed.length > 0 && isSafeStyleValue(trimmed)) {
      next.color = trimmed;
    }
  }
  if (isValidParagraphBorderPadding(border.padding)) {
    next.padding = roundParagraphCssNumber(border.padding);
  }
  return next;
};

/** Type guard checking whether a value is a non-empty paragraph shading color. */
export const isParagraphShading = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

function hasSameLeafMarksForMerge(a: TextNode, b: TextNode): boolean {
  const aKeys = Object.keys(a).filter(
    (k) => k !== 'text' && a[k] !== undefined
  );
  const bKeys = Object.keys(b).filter(
    (k) => k !== 'text' && b[k] !== undefined
  );
  if (aKeys.length !== bKeys.length) return false;
  for (const k of aKeys) {
    if (!Object.is(a[k], b[k])) return false;
  }
  return true;
}

function mergeAdjacentEqualMarkLeaves(
  tx: Transaction,
  parentPath: Path,
  root?: string
): void {
  if (parentPath.length === 0) return;
  const initial = getNodeAtDoc(tx.getValue(), parentPath, root);
  if (!initial || !isElementNode(initial) || initial.children.length <= 1) {
    return;
  }
  for (let i = initial.children.length - 1; i >= 1; i -= 1) {
    const live = getNodeAtDoc(tx.getValue(), parentPath, root);
    if (!live || !isElementNode(live) || i >= live.children.length) continue;
    const left = live.children[i - 1];
    const right = live.children[i];
    if (
      isTextNode(left) &&
      isTextNode(right) &&
      hasSameLeafMarksForMerge(left, right)
    ) {
      tx.joinNodes([...parentPath, i], root);
    }
  }
}

function collectBlockTextLeaves(
  node: Descendant,
  prefix: Path,
  out: Array<readonly [TextNode, Path]> = []
): Array<readonly [TextNode, Path]> {
  if (isTextNode(node)) {
    out.push([node, prefix]);
    return out;
  }
  if (isElementNode(node)) {
    for (let i = 0; i < node.children.length; i += 1) {
      collectBlockTextLeaves(node.children[i], [...prefix, i], out);
    }
  }
  return out;
}

function calcFlatOffsetInParent(
  doc: DocumentValue,
  parentPath: Path,
  point: Point,
  root?: string
): number {
  const parent = getNodeAtDoc(doc, parentPath, root);
  if (!parent || !isElementNode(parent)) return point.offset;
  let acc = 0;
  for (const [leaf, p] of collectBlockTextLeaves(parent, parentPath)) {
    if (pathEquals(p, point.path)) {
      return acc + Math.max(0, Math.min(point.offset, leaf.text.length));
    }
    acc += leaf.text.length;
  }
  return acc;
}

function resolveFlatOffsetInParent(
  doc: DocumentValue,
  parentPath: Path,
  flatOffset: number,
  edge: 'end' | 'start',
  root?: string
): Point | null {
  const parent = getNodeAtDoc(doc, parentPath, root);
  if (!parent || !isElementNode(parent)) return null;
  const leaves = collectBlockTextLeaves(parent, parentPath);
  if (leaves.length === 0) return null;
  let acc = 0;
  for (const [leaf, p] of leaves) {
    const nextAcc = acc + leaf.text.length;
    if (
      edge === 'start'
        ? flatOffset >= acc && flatOffset < nextAcc
        : flatOffset >= acc && flatOffset <= nextAcc
    ) {
      return { offset: flatOffset - acc, path: p };
    }
    acc = nextAcc;
  }
  const last = leaves.at(-1);
  return last ? { offset: last[0].text.length, path: last[1] } : null;
}

function applySelectionMarkValue(
  editor: Editor,
  key: string,
  value: unknown
): boolean {
  const sel = editor.read.selection();
  if (!sel || sel.kind !== 'text') return false;
  const { anchor, focus } = sel;
  const cmp = pathCompare(anchor.path, focus.path);
  if (cmp === 0 && anchor.offset === focus.offset) {
    const nextMarks: Record<string, unknown> = { ...editor.read.marks() };
    if (value === undefined) delete nextMarks[key];
    else nextMarks[key] = value;
    return (
      editor.tx((tx) => {
        tx.setStoredMarks(Object.keys(nextMarks).length > 0 ? nextMarks : null);
      }) !== null
    );
  }
  const backward = cmp > 0 || (cmp === 0 && anchor.offset > focus.offset);
  const start = backward ? focus : anchor;
  const end = backward ? anchor : focus;
  const leafEntries: Array<readonly [TextNode, Path]> = [];
  for (const [node, path] of editor.read.nodes({ root: sel.root })) {
    if (!isTextNode(node)) continue;
    if (pathCompare(path, start.path) < 0) continue;
    if (pathCompare(path, end.path) > 0) break;
    leafEntries.push([node, path]);
  }
  if (leafEntries.length === 0) return false;
  const patch = { [key]: value };
  const startParent = start.path.slice(0, -1);
  const endParent = end.path.slice(0, -1);
  return (
    editor.tx((tx) => {
      const startFlat = calcFlatOffsetInParent(
        tx.getValue(),
        startParent,
        start,
        sel.root
      );
      const endFlat = calcFlatOffsetInParent(
        tx.getValue(),
        endParent,
        end,
        sel.root
      );
      const touchedParents = new Map<string, Path>();
      let firstTarget: Path | null = null;
      let lastTarget: Path | null = null;
      let lastTargetLen = 0;

      for (let i = leafEntries.length - 1; i >= 0; i -= 1) {
        const [leaf, path] = leafEntries[i];
        const len = leaf.text.length;
        const from =
          pathCompare(path, start.path) === 0
            ? Math.max(0, Math.min(start.offset, len))
            : 0;
        const to =
          pathCompare(path, end.path) === 0
            ? Math.max(from, Math.min(end.offset, len))
            : len;
        if (from === to && len > 0) continue;
        if (to < len) tx.splitLeaf(path, to, sel.root);
        if (from > 0) tx.splitLeaf(path, from, sel.root);
        const target: Path =
          from > 0 ? [...path.slice(0, -1), (path.at(-1) ?? 0) + 1] : path;
        tx.setLeafMarks(target, patch, sel.root);
        const parent = target.slice(0, -1);
        touchedParents.set(parent.join(','), parent);
        if (lastTarget === null) {
          lastTarget = target;
          lastTargetLen = to - from;
        }
        firstTarget = target;
      }

      for (const parentPath of touchedParents.values()) {
        mergeAdjacentEqualMarkLeaves(tx, parentPath, sel.root);
      }

      if (firstTarget && lastTarget) {
        const nextStart = resolveFlatOffsetInParent(
          tx.getValue(),
          startParent,
          startFlat,
          'start',
          sel.root
        ) ?? { offset: 0, path: firstTarget };
        const nextEnd = resolveFlatOffsetInParent(
          tx.getValue(),
          endParent,
          endFlat,
          'end',
          sel.root
        ) ?? { offset: lastTargetLen, path: lastTarget };
        tx.setSelection({
          anchor: backward ? nextEnd : nextStart,
          focus: backward ? nextStart : nextEnd,
          kind: 'text',
          ...(sel.root !== undefined ? { root: sel.root } : {}),
        });
      }
    }) !== null
  );
}

const getSelectionRoot = (
  sel: CoreSelection | null | undefined
): string | undefined => {
  if (!sel) return undefined;
  return SelectionApi.root(sel);
};

type BlockStyleTarget = {
  at?: Path | { id: string };
  match?: (node: ElementNode, path: Path) => boolean;
};
function setBlockProps(
  editor: Editor,
  props:
    | Readonly<Record<string, unknown>>
    | ((block: ElementNode) => Readonly<Record<string, unknown>>),
  opts?: BlockStyleTarget
): boolean {
  const at = opts?.at;
  const byId = at && 'id' in at ? editor.read.nodes.byId(at.id) : undefined;
  if (at && 'id' in at && !byId) return false;
  const sel = editor.read.selection();
  const root = byId?.root ?? getSelectionRoot(sel);
  const target = byId?.path ?? (at && !('id' in at) ? at : (sel ?? [0]));
  const blocks = editor.read.nodes.blocks({ at: target, mode: 'lowest', root });
  return (
    editor.tx((tx) => {
      for (const [node, path] of blocks) {
        if (
          !writableFormatTarget(editor, tx.getValue(), path, root) ||
          (opts?.match && !opts.match(node, path))
        ) {
          continue;
        }
        tx.setNodeProps(
          path,
          typeof props === 'function' ? props(node) : props,
          root
        );
      }
    }) !== null
  );
}

const toggleMarkOnSelection = (editor: Editor, key: string): boolean => {
  const sel = editor.read.selection();
  const leaf =
    sel?.kind === 'text' ? editor.read.node(sel.anchor.path, sel.root) : null;
  return applySelectionMarkValue(
    editor,
    key,
    leaf && isTextNode(leaf) && leaf[key] ? undefined : true
  );
};

function collectBookmarkEntries(
  nodes: readonly Descendant[],
  root?: string,
  basePath: Path = [],
  out: BookmarkEntry[] = []
): BookmarkEntry[] {
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (!isElementNode(node)) continue;
    const path: Path = [...basePath, i];
    const slug = isValidBookmarkSlug(node.bookmark)
      ? node.bookmark
      : node.type === 'bookmark' && typeof (node.slug ?? node.id) === 'string'
        ? normalizeBookmarkSlug((node.slug ?? node.id) as string)
        : undefined;
    if (slug) {
      out.push({
        href: `#${slug}`,
        node,
        path,
        ...(root ? { root } : {}),
        slug,
        text: getPlainText([node]),
      });
    }
    collectBookmarkEntries(node.children, root, path, out);
  }
  return out;
}

function collectMatchingHashLinkPaths(
  nodes: readonly Descendant[],
  targetLower: string,
  basePath: Path = [],
  out: Path[] = []
): Path[] {
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (!isElementNode(node)) continue;
    const path: Path = [...basePath, i];
    if (
      typeof node.url === 'string' &&
      node.url.startsWith('#') &&
      node.url.slice(1).trim().toLowerCase() === targetLower
    ) {
      out.push(path);
    }
    collectMatchingHashLinkPaths(node.children, targetLower, path, out);
  }
  return out;
}

function findFirstTextPointInNode(
  node: Descendant,
  basePath: Path,
  root?: string
): {
  readonly offset: number;
  readonly path: Path;
  readonly root?: string;
} | null {
  if (isTextNode(node)) {
    return { offset: 0, path: basePath, ...(root ? { root } : {}) };
  }
  if (!isElementNode(node)) return null;
  for (let i = 0; i < node.children.length; i += 1) {
    const found = findFirstTextPointInNode(
      node.children[i],
      [...basePath, i],
      root
    );
    if (found) return found;
  }
  return null;
}

function extractBookmarkLocation(
  at: unknown
): { readonly path: Path; readonly root?: string } | null {
  if (!at) return null;
  if (Array.isArray(at) && at.every((n) => typeof n === 'number')) {
    return { path: at };
  }
  if (typeof at === 'object') {
    const rec = at as Record<string, unknown>;
    const root =
      typeof rec.root === 'string' && rec.root !== 'main'
        ? rec.root
        : undefined;
    if (
      Array.isArray(rec.path) &&
      rec.path.every((n) => typeof n === 'number')
    ) {
      return { path: rec.path, ...(root ? { root } : {}) };
    }
    if (rec.anchor && typeof rec.anchor === 'object') {
      const anchor = rec.anchor as Record<string, unknown>;
      if (
        Array.isArray(anchor.path) &&
        anchor.path.every((n) => typeof n === 'number')
      ) {
        const anchorRoot =
          typeof anchor.root === 'string' && anchor.root !== 'main'
            ? anchor.root
            : root;
        return {
          path: anchor.path,
          ...(anchorRoot ? { root: anchorRoot } : {}),
        };
      }
    }
    if (Array.isArray(rec.paths) && rec.paths.length > 0) {
      const first = rec.paths[0];
      if (Array.isArray(first) && first.every((n) => typeof n === 'number')) {
        return { path: first, ...(root ? { root } : {}) };
      }
    }
  }
  return null;
}

function resolveBookmarkTargetTypes(
  editor: Editor,
  options?: Record<string, unknown>
): ReadonlySet<string> {
  const entry = editor.kit.pluginsByKey.get('bookmark');
  const specRec = entry?.handle.spec as
    | {
        readonly inject?: { readonly targetPlugins?: readonly unknown[] };
        readonly targetPlugins?: readonly unknown[];
      }
    | undefined;
  const rawTargets =
    (options?.targetPlugins as readonly unknown[] | undefined) ??
    (entry?.options?.targetPlugins as readonly unknown[] | undefined) ??
    specRec?.targetPlugins ??
    specRec?.inject?.targetPlugins;
  const out = new Set<string>();
  if (Array.isArray(rawTargets) && rawTargets.length > 0) {
    for (const t of rawTargets) {
      if (typeof t === 'string') {
        out.add(t);
      } else if (t && typeof t === 'object') {
        const rec = t as Record<string, unknown>;
        const handleRec =
          rec.handle && typeof rec.handle === 'object'
            ? (rec.handle as Record<string, unknown>)
            : rec;
        const spec = handleRec.spec as Record<string, unknown> | undefined;
        const node = spec?.node as { readonly type?: string } | undefined;
        const typeName =
          typeof node?.type === 'string'
            ? node.type
            : typeof handleRec.key === 'string'
              ? handleRec.key
              : typeof rec.key === 'string'
                ? rec.key
                : undefined;
        if (typeName) out.add(typeName);
      }
    }
  }
  if (out.size === 0) {
    out.add('paragraph');
    out.add('heading');
  }
  if (out.has('paragraph')) out.add('p');
  else if (out.has('p')) out.add('paragraph');
  if (out.has('heading')) {
    for (const tag of ['h1', 'h2', 'h3', 'h4', 'h5', 'h6']) {
      out.add(tag);
    }
  }
  return out;
}

const lastBookmarkSelections = new WeakMap<object, unknown>();

function getBookmarkSelectionKey(editor: Editor): object {
  let cur: { readonly editor?: unknown; readonly getSession?: () => object } =
    editor as { readonly editor?: unknown; readonly getSession?: () => object };
  while (cur.editor && typeof cur.editor === 'object' && cur.editor !== cur) {
    cur = cur.editor;
  }
  return (
    (typeof cur.getSession === 'function' ? cur.getSession() : null) ?? cur
  );
}

function getEffectiveBookmarkSelection(
  editor: Editor,
  liveSel?: unknown
): unknown {
  const key = getBookmarkSelectionKey(editor);
  const current = liveSel !== undefined ? liveSel : editor.read.selection();
  if (current) {
    lastBookmarkSelections.set(key, current);
    return current;
  }
  const cached = lastBookmarkSelections.get(key);
  if (cached) return cached;
  const last = editor.lastCommit?.();
  const recovered = last?.selectionAfter ?? last?.selectionBefore ?? null;
  if (recovered) {
    lastBookmarkSelections.set(key, recovered);
    return recovered;
  }
  return null;
}

function resolveBookmarkBlock(
  editor: Editor,
  at: unknown,
  allowedTypes: ReadonlySet<string>
): {
  readonly node: ElementNode;
  readonly path: Path;
  readonly root?: string;
} | null {
  const target = at ?? getEffectiveBookmarkSelection(editor);
  const loc = extractBookmarkLocation(target);
  if (loc && loc.path.length > 0) {
    for (let len = loc.path.length; len >= 1; len -= 1) {
      const candidatePath = loc.path.slice(0, len);
      const node = editor.read.node(candidatePath, loc.root);
      if (
        node &&
        isElementNode(node) &&
        (allowedTypes.has(node.type) || isValidBookmarkSlug(node.bookmark))
      ) {
        return {
          node,
          path: candidatePath,
          ...(loc.root ? { root: loc.root } : {}),
        };
      }
    }
  }
  if (target) {
    const root = loc?.root;
    const blocks = editor.read.nodes.blocks({
      at: target,
      mode: 'lowest',
      ...(root ? { root } : {}),
    });
    for (const [node, path] of blocks) {
      if (
        isElementNode(node) &&
        (allowedTypes.has(node.type) || isValidBookmarkSlug(node.bookmark))
      ) {
        return { node, path, ...(root ? { root } : {}) };
      }
    }
  }
  return null;
}

const num = (v: unknown, fb = 0): number => (typeof v === 'number' ? v : fb);

function readSelectionMarkValue(editor: Editor, key: string): unknown {
  const sel = editor.read.selection();
  if (!sel || sel.kind !== 'text') return undefined;
  const stored = editor.read.marks();
  if (stored && Object.hasOwn(stored, key)) {
    return stored[key];
  }
  const leaf = editor.read.node(sel.anchor.path, sel.root);
  if (!leaf || !isTextNode(leaf)) return undefined;
  return (leaf as Record<string, unknown>)[key];
}

function readSelectionBlockValue<T = unknown>(
  editor: Editor,
  key: string
): T | undefined {
  const sel = editor.read.selection();
  const root = getSelectionRoot(sel);
  const blockPath =
    sel?.kind === 'text' && sel.anchor.path.length > 0
      ? sel.anchor.path.length > 1
        ? sel.anchor.path.slice(0, -1)
        : [sel.anchor.path[0]]
      : sel?.kind === 'node' && sel.paths.length > 0
        ? sel.paths[0]
        : [0];
  const block = editor.read.node(blockPath, root) as Record<
    string,
    unknown
  > | null;
  return block?.[key] as T | undefined;
}

const defineStyleMarkPlugin = <const TKey extends string>(
  key: TKey,
  format?: (v: unknown) => string | undefined
) => {
  const cap = key[0].toUpperCase() + key.slice(1);
  return _defineCorePlugin({
    commands: ({ editor }) =>
      ({
        clear: () => applySelectionMarkValue(editor, key, undefined),
        [`clear${cap}`]: () => applySelectionMarkValue(editor, key, undefined),
        set: (val: any) => applySelectionMarkValue(editor, key, val),
        [`set${cap}`]: (val: any) => applySelectionMarkValue(editor, key, val),
      }) as Record<`set${Capitalize<TKey>}`, (v: any) => boolean> &
        Record<`clear${Capitalize<TKey>}`, () => boolean> & {
          readonly clear: () => boolean;
          readonly set: (v: any) => boolean;
        },
    dom: {
      leaf: (marks) => {
        const raw = marks[key];
        const cssVal = format
          ? format(raw)
          : typeof raw === 'string' && raw
            ? raw
            : undefined;
        return cssVal
          ? {
              className: `editor-${key}`,
              style: { [key]: cssVal },
              tags: ['span'],
            }
          : {};
      },
    },
    inject: { nodeProps: { nodeKey: key, styleKey: key } },
    schema: {
      mark: { key, property: { kind: 'string', validate: isSafeStyleValue } },
    },
    key,
    read: ({ editor }) => ({
      isActive: () => Boolean(readSelectionMarkValue(editor, key)),
      value: () => readSelectionMarkValue(editor, key) as any,
    }),
  });
};

interface HighlightHastNode {
  readonly children?: readonly HighlightHastNode[];
  readonly properties?: Readonly<{ className?: string | readonly string[] }>;
  readonly type?: string;
  readonly value?: string;
}

interface CodeHighlightToken {
  readonly classes: readonly string[];
  readonly text: string;
}

interface CodeHighlightDecoration {
  readonly attributes: Readonly<{
    readonly className: string;
    readonly 'data-code-block-syntax': '';
  }>;
  readonly className: string;
  readonly key: string;
  readonly range: Readonly<{
    readonly anchor: Readonly<{ readonly offset: number; readonly path: Path }>;
    readonly focus: Readonly<{ readonly offset: number; readonly path: Path }>;
  }>;
}

interface CachedCodeBlockHighlight {
  readonly all: readonly CodeHighlightDecoration[];
  readonly text: string;
  readonly tokens: readonly CodeHighlightToken[];
  readonly shape: string;
  readonly byLeafPath: ReadonlyMap<string, readonly CodeHighlightDecoration[]>;
  readonly language: string | null;
  readonly lowlight: CodeHighlightLowlight;
  readonly pathKey: string;
}

const CODE_HIGHLIGHT_BLOCK_CACHE = new WeakMap<
  Editor,
  Map<string, CachedCodeBlockHighlight>
>();
const highlightObservers = new WeakMap<Editor, number>();

const isCodeBlockElementType = (type: string): boolean =>
  type === 'codeBlock' || type === 'code_block' || type === 'code-block';

const isCodeLineElementType = (type: string): boolean =>
  type === 'codeLine' || type === 'code_line' || type === 'code-line';

function parseHighlightHastNodes(
  nodes: readonly HighlightHastNode[],
  inheritedClasses: readonly string[] = [],
  out: CodeHighlightToken[] = []
): CodeHighlightToken[] {
  for (const node of nodes) {
    if (node.type === 'element') {
      const rawClass = node.properties?.className;
      const nextClasses = [
        ...inheritedClasses,
        ...(Array.isArray(rawClass)
          ? rawClass.map(String)
          : typeof rawClass === 'string'
            ? [rawClass]
            : []),
      ];
      if (Array.isArray(node.children)) {
        parseHighlightHastNodes(node.children, nextClasses, out);
      }
    } else if (node.type === 'text' && typeof node.value === 'string') {
      out.push({ classes: inheritedClasses, text: node.value });
    }
  }
  return out;
}

interface CodeLeafSpan {
  readonly end: number;
  readonly path: Path;
  readonly pathKey: string;
  readonly start: number;
}

function collectCodeBlockLeaves(
  block: ElementNode,
  blockPath: Path
): { readonly leaves: readonly CodeLeafSpan[]; readonly text: string } {
  const leaves: CodeLeafSpan[] = [];
  const parts: string[] = [];
  let offset = 0;

  const hasCodeLines = block.children.some(
    (child) => isElementNode(child) && isCodeLineElementType(child.type)
  );

  const walk = (node: Descendant, path: Path) => {
    if (isTextNode(node)) {
      const len = node.text.length;
      leaves.push({
        end: offset + len,
        path,
        pathKey: path.join(','),
        start: offset,
      });
      parts.push(node.text);
      offset += len;
      return;
    }
    if (isElementNode(node)) {
      for (let i = 0; i < node.children.length; i += 1) {
        walk(node.children[i], [...path, i]);
      }
    }
  };

  for (let i = 0; i < block.children.length; i += 1) {
    if (hasCodeLines && i > 0) {
      parts.push('\n');
      offset += 1;
    }
    walk(block.children[i], [...blockPath, i]);
  }

  return { leaves, text: parts.join('') };
}

function computeCodeBlockDecorations(
  editor: Editor,
  block: ElementNode,
  blockPath: Path,
  lowlight: CodeHighlightLowlight,
  language: string | null
): CachedCodeBlockHighlight {
  let editorCache = CODE_HIGHLIGHT_BLOCK_CACHE.get(editor);
  if (!editorCache) {
    editorCache = new Map();
    CODE_HIGHLIGHT_BLOCK_CACHE.set(editor, editorCache);
  }
  const pathKey = blockPath.join(',');
  const { leaves, text } = collectCodeBlockLeaves(block, blockPath);
  const shape = leaves.map((leaf) => leaf.end).join(',');
  const key = String(editor.key(block) ?? pathKey);
  const prev = editorCache.get(key) ?? editorCache.get(`path:${pathKey}`);
  const existing =
    prev?.language === language && prev.lowlight === lowlight
      ? prev
      : undefined;
  const reusable = existing?.text === text ? existing : undefined;
  if (reusable?.pathKey === pathKey && reusable.shape === shape) {
    return reusable;
  }
  let tokens: readonly CodeHighlightToken[] = reusable?.tokens ?? [];

  const all: CodeHighlightDecoration[] = [];
  const byLeafPath = new Map<string, CodeHighlightDecoration[]>();

  if (
    language &&
    language !== 'plaintext' &&
    text.length > 0 &&
    leaves.length > 0
  ) {
    if (!reusable) {
      try {
        const result = lowlight.highlight(language, text);
        if (Array.isArray(result?.children)) {
          tokens = parseHighlightHastNodes(result.children);
        }
      } catch (error) {
        const debug = editor.plugin({ key: 'debug' }).api;
        if (!lowlight.registered(language)) {
          debug.warn?.(
            `Language "${language}" is not registered. Falling back to plaintext`
          );
        } else {
          debug.warn?.(
            `Could not highlight with Highlight.js for language "${language}". Falling back to plaintext`,
            'CODE_HIGHLIGHT',
            error
          );
        }
      }
    }
    if (tokens.length > 0) {
      const attrsByClass = new Map<
        string,
        CodeHighlightDecoration['attributes']
      >();
      let cursor = 0;
      let leafIdx = 0;
      let tokenOrdinal = 0;
      for (const token of tokens) {
        const tokenStart = cursor;
        const tokenEnd = tokenStart + token.text.length;
        cursor = tokenEnd;
        if (tokenEnd <= tokenStart || token.classes.length === 0) continue;

        const className = token.classes.join(' ').trim();
        if (!className) continue;
        let attributes = attrsByClass.get(className);
        if (!attributes) {
          attributes = Object.freeze({
            className,
            'data-code-block-syntax': '' as const,
          });
          attrsByClass.set(className, attributes);
        }

        while (leafIdx < leaves.length && leaves[leafIdx].end <= tokenStart) {
          leafIdx += 1;
        }
        for (
          let li = leafIdx;
          li < leaves.length && leaves[li].start < tokenEnd;
          li += 1
        ) {
          const leaf = leaves[li];
          const sliceStart = Math.max(tokenStart, leaf.start);
          const sliceEnd = Math.min(tokenEnd, leaf.end);
          if (sliceEnd <= sliceStart) continue;
          const prior = existing?.all[tokenOrdinal];
          const start = sliceStart - leaf.start;
          const end = sliceEnd - leaf.start;
          const path = Object.freeze(leaf.path);
          const deco: CodeHighlightDecoration =
            prior &&
            prior.className === className &&
            prior.range.anchor.offset === start &&
            prior.range.focus.offset === end &&
            pathEquals(prior.range.anchor.path, path)
              ? prior
              : Object.freeze({
                  attributes,
                  className,
                  key: `${leaf.pathKey}:${tokenOrdinal}`,
                  range: Object.freeze({
                    anchor: Object.freeze({ offset: start, path }),
                    focus: Object.freeze({ offset: end, path }),
                  }),
                });
          tokenOrdinal += 1;
          all.push(deco);
          let bucket = byLeafPath.get(leaf.pathKey);
          if (!bucket) {
            bucket = [];
            byLeafPath.set(leaf.pathKey, bucket);
          }
          bucket.push(deco);
        }
      }
    }
  }

  const computed: CachedCodeBlockHighlight = {
    all: Object.freeze(all),
    tokens,
    text,
    shape,
    byLeafPath,
    language,
    lowlight,
    pathKey,
  };
  if (editorCache.size >= 512) {
    const oldest = editorCache.keys().next();
    if (!oldest.done) editorCache.delete(oldest.value);
  }
  editorCache.set(key, computed);
  editorCache.set(`path:${pathKey}`, computed);
  return computed;
}

const EMPTY_CODE_HIGHLIGHT_DECORATIONS: readonly CodeHighlightDecoration[] =
  Object.freeze([]);

/** Core plugin providing syntax highlighting decorations for code blocks. */
export const BaseCodeHighlightPlugin =
  /*#__PURE__*/
  _defineCorePlugin({
    decorate: {
      observe: ({
        editor,
        refresh,
      }: {
        readonly editor: Editor;
        readonly refresh: (opts?: unknown) => void;
      }) => {
        const inst = editor.plugin(BaseCodeHighlightPlugin);
        highlightObservers.set(
          editor,
          (highlightObservers.get(editor) ?? 0) + 1
        );
        const unsubscribe = inst.state.subscribe(() => {
          CODE_HIGHLIGHT_BLOCK_CACHE.delete(editor);
          const nodeKeys: NodeKey[] = [];
          const collectSubtreeKeys = (node: Descendant): void => {
            const key = editor.key(node);
            if (key !== null && key !== undefined) nodeKeys.push(key);
            if (isElementNode(node)) {
              for (const child of node.children) {
                collectSubtreeKeys(child);
              }
            }
          };
          const visit = (nodes: readonly Descendant[]): void => {
            for (const node of nodes) {
              if (!isElementNode(node)) continue;
              if (isCodeBlockElementType(node.type)) {
                collectSubtreeKeys(node);
              } else if (node.children.length > 0) {
                visit(node.children);
              }
            }
          };
          visit(editor.read.children());
          const docRoots = editor.read.value().roots;
          if (docRoots) {
            for (const rootNodes of Object.values(docRoots)) {
              if (Array.isArray(rootNodes)) visit(rootNodes);
            }
          }
          if (nodeKeys.length > 0) {
            refresh({ nodeKeys });
          }
        });
        return () => {
          unsubscribe();
          const left = (highlightObservers.get(editor) ?? 1) - 1;
          if (left === 0) CODE_HIGHLIGHT_BLOCK_CACHE.delete(editor);
          highlightObservers.set(editor, left);
        };
      },
      read: ({
        editor,
        entry: [node, path],
      }: {
        readonly editor: Editor;
        readonly entry: readonly [Descendant, Path];
      }): readonly CodeHighlightDecoration[] => {
        const inst = editor.plugin(BaseCodeHighlightPlugin);
        const st = inst.state.snapshot() as
          | Partial<CodeHighlightPluginState>
          | undefined;
        const opts = inst.options as
          | Partial<CodeHighlightPluginState>
          | undefined;
        const lowlight =
          st?.lowlight ??
          opts?.lowlight ??
          (
            opts as {
              readonly initialState?: Partial<CodeHighlightPluginState>;
            }
          )?.initialState?.lowlight ??
          null;
        if (!lowlight || typeof lowlight.highlight !== 'function') {
          return EMPTY_CODE_HIGHLIGHT_DECORATIONS;
        }
        const defaultLanguage =
          st?.defaultLanguage ?? opts?.defaultLanguage ?? null;

        if (isElementNode(node) && isCodeBlockElementType(node.type)) {
          const language =
            (typeof node.language === 'string' && node.language
              ? node.language
              : typeof node.lang === 'string' && node.lang
                ? node.lang
                : null) ?? defaultLanguage;
          return computeCodeBlockDecorations(
            editor,
            node,
            path,
            lowlight,
            language
          ).all;
        }

        if (!isTextNode(node) || path.length < 2) {
          return EMPTY_CODE_HIGHLIGHT_DECORATIONS;
        }

        for (let len = path.length - 1; len >= 1; len -= 1) {
          const ancPath = path.slice(0, len);
          const anc = editor.read.node(ancPath);
          if (!anc || !isElementNode(anc)) continue;
          if (isCodeBlockElementType(anc.type)) {
            const language =
              (typeof anc.language === 'string' && anc.language
                ? anc.language
                : typeof anc.lang === 'string' && anc.lang
                  ? anc.lang
                  : null) ?? defaultLanguage;
            const cached = computeCodeBlockDecorations(
              editor,
              anc,
              ancPath,
              lowlight,
              language
            );
            return (
              cached.byLeafPath.get(path.join(',')) ??
              EMPTY_CODE_HIGHLIGHT_DECORATIONS
            );
          }
          if (!isCodeLineElementType(anc.type)) break;
        }

        return EMPTY_CODE_HIGHLIGHT_DECORATIONS;
      },
    },
    dom: {
      leaf: (marks) =>
        typeof marks['code-highlight'] === 'string' && marks['code-highlight']
          ? {
              attrs: { 'data-code-highlight': marks['code-highlight'] },
              className: `hljs-${marks['code-highlight']}`,
              tags: ['span'],
            }
          : {},
    },
    dependencies: [CodeBlockPlugin],
    key: 'code-highlight',
    stateFields: (): CodeHighlightPluginState => ({
      defaultLanguage: null,
      lowlight: null,
    }),
  });

/** Core plugin managing named document bookmarks and anchor navigation. */
export const BaseBookmarkPlugin =
  /*#__PURE__*/
  _defineCorePlugin({
    activate: ({ editor }) => {
      const sel = (editor as Editor).read.selection();
      if (sel) {
        lastBookmarkSelections.set(
          getBookmarkSelectionKey(editor as Editor),
          sel
        );
      }
    },
    api: ({ editor, options }) => {
      const resolveRoot = (opts?: {
        readonly root?: string;
      }): string | undefined => {
        if (opts?.root) return opts.root;
        const sel = getEffectiveBookmarkSelection(editor) as
          | { readonly root?: unknown }
          | null
          | undefined;
        return sel && typeof sel.root === 'string' ? sel.root : undefined;
      };
      const list = (opts?: {
        readonly root?: string;
      }): readonly BookmarkEntry[] => {
        const root = resolveRoot(opts);
        return collectBookmarkEntries(
          root ? editor.read.children(root) : editor.read.value().children,
          root
        );
      };
      const find = (
        targetSlug: string,
        opts?: { readonly root?: string }
      ): BookmarkEntry | undefined => {
        const normalized = stripBookmarkHash(targetSlug).toLowerCase();
        if (!normalized) return undefined;
        return list(opts).find((e) => e.slug.toLowerCase() === normalized);
      };
      const current = (opts?: {
        readonly at?: unknown;
      }): BookmarkEntry | undefined => {
        const allowed = resolveBookmarkTargetTypes(editor, options);
        const target = resolveBookmarkBlock(editor, opts?.at, allowed);
        if (!target || !isValidBookmarkSlug(target.node.bookmark)) {
          return undefined;
        }
        return {
          href: `#${target.node.bookmark}`,
          node: target.node,
          path: target.path,
          ...(target.root ? { root: target.root } : {}),
          slug: target.node.bookmark,
          text: getPlainText([target.node]),
        };
      };
      const canSet = (opts?: { readonly at?: unknown }): boolean => {
        if (editor.read.view.isReadOnly() || editor.read.view.isViewing()) {
          return false;
        }
        const allowed = resolveBookmarkTargetTypes(editor, options);
        const block = resolveBookmarkBlock(editor, opts?.at, allowed);
        return !!block && !block.node.locked;
      };
      const jump = (
        targetSlug: string,
        opts?: { readonly root?: string }
      ): boolean => {
        const entry = find(targetSlug, opts);
        if (!entry) return false;
        if (!editor.read.view.isReadOnly() && !editor.read.view.isViewing()) {
          const startPt = findFirstTextPointInNode(
            entry.node,
            entry.path,
            entry.root
          );
          if (startPt) {
            editor.tx((tx) => {
              tx.setSelection({
                anchor: startPt,
                focus: startPt,
                kind: 'text',
                ...(entry.root ? { root: entry.root } : {}),
              });
            });
          }
        }
        const point = findFirstTextPointInNode(
          entry.node,
          entry.path,
          entry.root
        );
        if (point && editor.api.dom?.scrollIntoView) {
          editor.api.dom.focus?.();
          editor.api.dom.scrollIntoView(point, {
            block: 'start',
            scrollMode: 'always',
          });
          return true;
        }
        const domApi = (
          editor.api as {
            readonly dom?: {
              readonly resolveDOMNode?: (n: unknown) => unknown;
            };
          }
        )?.dom;
        const domNode = domApi?.resolveDOMNode?.(entry.node) as
          | { readonly scrollIntoView?: (o?: unknown) => void }
          | null
          | undefined;
        if (domNode && typeof domNode.scrollIntoView === 'function') {
          try {
            domNode.scrollIntoView({ behavior: 'smooth', block: 'center' });
          } catch {
            domNode.scrollIntoView();
          }
        }
        return true;
      };
      return {
        atSelection: (): BookmarkEntry | null => current() ?? null,
        canSet,
        current,
        find,
        jump,
        list,
        resolve: (slug: string): BookmarkEntry | null => find(slug) ?? null,
      };
    },
    dom: {
      element: (el) => {
        const slug = isValidBookmarkSlug(el.bookmark)
          ? el.bookmark
          : typeof el.slug === 'string'
            ? (normalizeBookmarkSlug(el.slug) ?? '')
            : '';
        return {
          attrs: { 'data-bookmark': slug, ...(slug ? { id: slug } : {}) },
          tag: 'span',
          void: true,
        };
      },
    },
    inject: {
      isBlock: true,
      nodeProps: {
        nodeKey: 'bookmark',
        transformProps: ({
          nodeValue,
          props,
        }: {
          readonly nodeValue?: unknown;
          readonly props?: Record<string, unknown>;
        }) =>
          isValidBookmarkSlug(nodeValue)
            ? { ...props, 'data-bookmark': nodeValue }
            : (props ?? {}),
      },
    },
    key: 'bookmark',
    node: { inline: true, type: 'bookmark', void: true },
    on: {
      commit: ({
        commit,
        editor,
      }: {
        readonly commit: Commit;
        readonly editor: Editor;
      }) => {
        const key = getBookmarkSelectionKey(editor);
        const liveSel =
          commit.selectionAfter ??
          editor.read.selection() ??
          commit.selectionBefore;
        if (liveSel) {
          lastBookmarkSelections.set(key, liveSel);
        }
        if (
          !commit.docChanged ||
          commit.meta.origin === 'bookmark:dedupe-split' ||
          commit.meta.origin === 'history:undo' ||
          commit.meta.origin === 'history:redo' ||
          commit.tags.includes('historic') ||
          commit.tags.includes('collaboration')
        ) {
          return;
        }
        const dupPaths: Array<{ readonly path: Path; readonly root?: string }> =
          [];
        for (const root of new Set(
          commit.steps.map((step) => ('root' in step ? step.root : undefined))
        )) {
          const seen = new Set<string>();
          for (const entry of collectBookmarkEntries(
            editor.read.children(root),
            root
          )) {
            const slug = entry.slug.toLowerCase();
            if (seen.has(slug)) dupPaths.push({ path: entry.path, root });
            seen.add(slug);
          }
        }
        if (dupPaths.length > 0) {
          editor.tx(
            (tx: Transaction) => {
              for (const item of dupPaths) {
                tx.setNodeProps(item.path, { bookmark: undefined }, item.root);
              }
            },
            { origin: 'bookmark:dedupe-split', save: false }
          );
        }
      },
    },
    read: ({ editor, options }) => {
      const resolveRoot = (opts?: {
        readonly root?: string;
      }): string | undefined => {
        if (opts?.root) return opts.root;
        const sel = getEffectiveBookmarkSelection(editor) as
          | { readonly root?: unknown }
          | null
          | undefined;
        return sel && typeof sel.root === 'string' ? sel.root : undefined;
      };
      const list = (opts?: {
        readonly root?: string;
      }): readonly BookmarkEntry[] => {
        const root = resolveRoot(opts);
        return collectBookmarkEntries(
          root ? editor.read.children(root) : editor.read.value().children,
          root
        );
      };
      const find = (
        targetSlug: string,
        opts?: { readonly root?: string }
      ): BookmarkEntry | undefined => {
        const normalized = stripBookmarkHash(targetSlug).toLowerCase();
        if (!normalized) return undefined;
        return list(opts).find((e) => e.slug.toLowerCase() === normalized);
      };
      const current = (opts?: {
        readonly at?: unknown;
      }): BookmarkEntry | undefined => {
        const allowed = resolveBookmarkTargetTypes(editor, options);
        const target = resolveBookmarkBlock(editor, opts?.at, allowed);
        if (!target || !isValidBookmarkSlug(target.node.bookmark)) {
          return undefined;
        }
        return {
          href: `#${target.node.bookmark}`,
          node: target.node,
          path: target.path,
          ...(target.root ? { root: target.root } : {}),
          slug: target.node.bookmark,
          text: getPlainText([target.node]),
        };
      };
      const canSet = (opts?: { readonly at?: unknown }): boolean => {
        if (editor.read.view.isReadOnly() || editor.read.view.isViewing()) {
          return false;
        }
        const allowed = resolveBookmarkTargetTypes(editor, options);
        const block = resolveBookmarkBlock(editor, opts?.at, allowed);
        return !!block && !block.node.locked;
      };
      return {
        atSelection: (): BookmarkEntry | null => current() ?? null,
        canSet,
        current,
        find,
        list,
        resolve: (slug: string): BookmarkEntry | null => find(slug) ?? null,
      };
    },
    targetPlugins: ['paragraph', 'heading'],
    update: (ctx) => {
      const editor = ctx.editor as Editor;
      const options = ctx.options as Record<string, unknown> | undefined;
      const tx = ctx.tx as Transaction;
      const resolveRoot = (opts?: {
        readonly root?: string;
      }): string | undefined => {
        if (opts?.root) return opts.root;
        const sel = getEffectiveBookmarkSelection(editor, tx.selection()) as
          | { readonly root?: unknown }
          | null
          | undefined;
        return sel && typeof sel.root === 'string' ? sel.root : undefined;
      };
      const rootChildren = (root?: string): readonly Descendant[] =>
        root ? tx.children(root) : tx.children();
      const resolveTxBlock = (at: unknown) => {
        const allowed = resolveBookmarkTargetTypes(editor, options);
        const loc = extractBookmarkLocation(
          at ?? getEffectiveBookmarkSelection(editor, tx.selection())
        );
        if (!loc || loc.path.length === 0) return null;
        for (let len = loc.path.length; len >= 1; len -= 1) {
          const candidatePath = loc.path.slice(0, len);
          const node = tx.nodes.get(candidatePath, loc.root)?.[0];
          if (
            node &&
            isElementNode(node) &&
            (allowed.has(node.type) || isValidBookmarkSlug(node.bookmark))
          ) {
            return {
              node,
              path: candidatePath,
              ...(loc.root ? { root: loc.root } : {}),
            };
          }
        }
        return null;
      };

      return {
        jump: (
          targetSlug: string,
          opts?: { readonly root?: string }
        ): boolean => {
          const lookup = stripBookmarkHash(targetSlug).toLowerCase();
          if (!lookup) return false;
          const root = resolveRoot(opts);
          const entry = collectBookmarkEntries(rootChildren(root), root).find(
            (item) => item.slug.toLowerCase() === lookup
          );
          if (!entry) return false;
          const startPt = findFirstTextPointInNode(
            entry.node,
            entry.path,
            root
          );
          if (!startPt) return false;
          tx.setSelection({
            anchor: startPt,
            focus: startPt,
            kind: 'text',
            ...(root ? { root } : {}),
          });
          return true;
        },
        remove: (targetArg?: string | { readonly at?: unknown }): boolean => {
          if (typeof targetArg === 'string') {
            const lookup = stripBookmarkHash(targetArg).toLowerCase();
            if (!lookup) return false;
            const root = resolveRoot();
            const entry = collectBookmarkEntries(rootChildren(root), root).find(
              (item) => item.slug.toLowerCase() === lookup
            );
            if (!entry) return false;
            tx.setNodeProps(entry.path, { bookmark: undefined }, root);
            return true;
          }
          const resolved = resolveTxBlock(targetArg?.at);
          if (!resolved || !isValidBookmarkSlug(resolved.node.bookmark)) {
            return false;
          }
          tx.setNodeProps(
            resolved.path,
            { bookmark: undefined },
            resolved.root
          );
          return true;
        },
        rename: (
          from: string,
          to: string,
          opts?: { readonly root?: string }
        ): boolean => {
          const fromLower = stripBookmarkHash(from).toLowerCase();
          const nextSlug = stripBookmarkHash(to);
          if (!fromLower || !isValidBookmarkSlug(nextSlug)) return false;
          const root = resolveRoot(opts);
          const children = rootChildren(root);
          const all = collectBookmarkEntries(children, root);
          const cur = all.find((item) => item.slug.toLowerCase() === fromLower);
          if (!cur) return false;
          const nextLower = nextSlug.toLowerCase();
          const collision = all.find(
            (item) =>
              item.slug.toLowerCase() === nextLower &&
              pathCompare(item.path, cur.path) !== 0
          );
          if (collision) return false;
          if (cur.slug === nextSlug) return true;
          tx.setNodeProps(cur.path, { bookmark: nextSlug }, root);
          const linkPaths = collectMatchingHashLinkPaths(children, fromLower);
          for (const linkPath of linkPaths) {
            tx.setNodeProps(linkPath, { url: `#${nextSlug}` }, root);
          }
          return true;
        },
        set: (slug: string, opts?: { readonly at?: unknown }): boolean => {
          const clean = stripBookmarkHash(slug);
          if (!isValidBookmarkSlug(clean)) return false;
          const resolved = resolveTxBlock(opts?.at);
          if (!resolved || resolved.node.locked) return false;
          const cleanLower = clean.toLowerCase();
          const existing = collectBookmarkEntries(
            rootChildren(resolved.root),
            resolved.root
          ).find((item) => item.slug.toLowerCase() === cleanLower);
          if (existing && pathCompare(existing.path, resolved.path) !== 0) {
            return false;
          }
          if (resolved.node.bookmark === clean) return true;
          tx.setNodeProps(resolved.path, { bookmark: clean }, resolved.root);
          return true;
        },
      };
    },
  });

/** Core plugin for text background color marks. */
export const BaseFontBackgroundColorPlugin =
  /*#__PURE__*/
  defineStyleMarkPlugin('backgroundColor');
/** Core plugin for text foreground color marks. */
export const BaseFontColorPlugin =
  /*#__PURE__*/
  defineStyleMarkPlugin('color');
/** Core plugin for text font family marks. */
export const BaseFontFamilyPlugin =
  /*#__PURE__*/
  defineStyleMarkPlugin('fontFamily');
/** Core plugin for text font size marks. */
export const BaseFontSizePlugin =
  /*#__PURE__*/
  defineStyleMarkPlugin('fontSize', (v) =>
    typeof v === 'number' ? `${v}px` : typeof v === 'string' ? v : undefined
  );

const CLEARABLE_BLOCK_FORMAT_KEYS = [
  'align',
  'backgroundColor',
  'borderBottom',
  'borderLeft',
  'borderRight',
  'borderTop',
  'firstLineIndent',
  'indentEnd',
  'indentStart',
  'lineHeight',
  'keepWithNext',
  'paragraphBorder',
  'paragraphShading',
  'shading',
  'spaceAfter',
  'spaceBefore',
  'textAlign',
] as const;

function isClearableTextMarkKey(key: string): boolean {
  return (
    key !== 'text' &&
    key !== 'comment' &&
    !key.startsWith('comment_') &&
    key !== 'suggestion' &&
    !key.startsWith('suggestion_') &&
    key !== 'authored' &&
    !key.startsWith('authored_')
  );
}

type FormatOptions = {
  readonly at?: {
    readonly anchor: Point;
    readonly focus: Point;
    readonly root?: string;
  };
};
type FormatValues = Readonly<Record<string, unknown>>;
type CapturedFormat = {
  readonly text: FormatValues;
  readonly block?: FormatValues;
};
type FormatTarget = {
  kind: string;
  type?: string;
  targets?: FormatTarget[];
  inner?: FormatTarget;
};
type FormatProperty = {
  key: string;
  placement: string;
  role?: string;
  target?: FormatTarget;
  exclusive?: ReadonlyArray<{ id: string }>;
  value?: { kind: string; values?: readonly unknown[]; required?: boolean };
};

function formatTargetMatches(
  target: FormatTarget | undefined,
  type: string,
  parent?: string
): boolean {
  switch (target?.kind) {
    case 'type': {
      return target.type === type;
    }
    case 'and': {
      return !!target.targets?.every((t) =>
        formatTargetMatches(t, type, parent)
      );
    }
    case 'or': {
      return !!target.targets?.some((t) =>
        formatTargetMatches(t, type, parent)
      );
    }
    case 'parent': {
      return !!parent && formatTargetMatches(target.inner, parent);
    }
    default: {
      return true;
    }
  }
}

function formattingPolicy(editor: Editor) {
  const properties = (editor.kit.schemaConfig?.properties ??
    []) as readonly FormatProperty[];
  const blockKeys = new Set<string>(CLEARABLE_BLOCK_FORMAT_KEYS);
  const vetoes: Array<(write: { kind: string; node: ElementNode }) => boolean> =
    [];
  for (const entry of editor.kit.pluginsOrdered) {
    for (const contribution of entry.handle.spec.contributions ?? []) {
      const { point, value } = contribution as {
        point?: { id: string };
        value?: unknown;
      };
      if (point?.id === 'formatting') {
        const keys = (value as { block?: readonly string[] })?.block;
        for (const key of keys ?? []) blockKeys.add(key);
      }
      if (point?.id === 'node.write.veto' && typeof value === 'function') {
        vetoes.push(value as (typeof vetoes)[number]);
      }
    }
  }
  const descriptor = (key: string, type: string, placement: string) =>
    properties.find(
      (p) =>
        p.placement === placement &&
        p.key === key &&
        formatTargetMatches(p.target, type)
    );
  const content = (key: string, type: string) =>
    isClearableTextMarkKey(key) &&
    descriptor(key, type, 'text')?.role !== 'metadata';
  const fits = (
    key: string,
    value: unknown,
    type: string,
    placement: string,
    leaf?: TextNode
  ) => {
    const property = descriptor(key, type, placement);
    if (!property) {
      return !properties.some(
        (p) => p.placement === placement && p.key === key
      );
    }
    if (
      leaf &&
      property.exclusive?.some((group) =>
        Object.keys(leaf).some(
          (k) =>
            k !== key &&
            descriptor(k, type, 'text')?.exclusive?.some(
              (g) => g.id === group.id
            )
        )
      )
    ) {
      return false;
    }
    const field = property.value;
    if (field?.kind === 'enum') return field.values?.includes(value);
    if (
      field?.kind === 'number' ||
      field?.kind === 'string' ||
      field?.kind === 'boolean'
    ) {
      return typeof value === field.kind;
    }
    return true;
  };
  return { blockKeys, content, fits, properties, vetoes };
}

function writableFormatTarget(
  editor: Editor,
  doc: DocumentValue,
  path: Path,
  root?: string
) {
  if (editor.getPort(LockPolicyPort)?.isPathLocked(path, root)) return false;
  for (let i = path.length; i > 0; i--) {
    const n = getNodeAtDoc(doc, path.slice(0, i), root);
    if (!n || !isElementNode(n)) continue;
    const def = editor.kit.schema.nodes.get(n.type);
    if (n.locked || def?.readOnly || (def?.void && !def.markableVoid)) {
      return false;
    }
  }
  return true;
}

function formatRange(sel: NonNullable<FormatOptions['at']>) {
  const cmp =
    pathCompare(sel.anchor.path, sel.focus.path) ||
    sel.anchor.offset - sel.focus.offset;
  return {
    start: cmp > 0 ? sel.focus : sel.anchor,
    end: cmp > 0 ? sel.anchor : sel.focus,
    root: SelectionApi.root({ ...sel, kind: 'text' }),
    backward: cmp > 0,
    collapsed: cmp === 0,
  };
}

function coversBlock(node: ElementNode, path: Path, start: Point, end: Point) {
  const leaves = collectBlockTextLeaves(node, path);
  const first = leaves[0];
  const last = node.children.some(
    (child) => isElementNode(child) && child.type === 'link'
  )
    ? (leaves.findLast(([n]) => n.text.length) ?? leaves.at(-1))
    : leaves.at(-1);
  if (!first || !last) return false;
  return (
    (pathCompare(start.path, first[1]) < 0 ||
      (pathEquals(start.path, first[1]) && start.offset === 0)) &&
    (pathCompare(end.path, last[1]) > 0 ||
      (pathEquals(end.path, last[1]) && end.offset >= last[0].text.length))
  );
}

function captureFormat(
  editor: Editor,
  opts?: FormatOptions
): CapturedFormat | undefined {
  const selection = editor.read.selection();
  const sel = opts?.at ?? (selection?.kind === 'text' ? selection : null);
  if (!sel) return undefined;
  const { start, end, root, collapsed } = formatRange(sel);
  if (collapsed) return undefined;
  const policy = formattingPolicy(editor);
  const blocks = editor.read.nodes.blocks({
    at: { kind: 'text', anchor: start, focus: end, root },
    mode: 'lowest',
    root,
  });
  for (const [block, path] of blocks) {
    const first = collectBlockTextLeaves(block, path).find(
      ([leaf, p]) =>
        leaf.text.length &&
        (pathCompare(p, start.path) > 0 ||
          (pathEquals(p, start.path) && start.offset < leaf.text.length)) &&
        (pathCompare(p, end.path) < 0 ||
          (pathEquals(p, end.path) && end.offset > 0))
    );
    if (!first) continue;
    const text = Object.fromEntries(
      Object.entries(first[0]).filter(([key]) =>
        policy.content(key, block.type)
      )
    );
    if (!coversBlock(block, path, start, end)) return { text };
    const settings: Record<string, unknown> = {};
    for (const key of policy.blockKeys) {
      if (block[key] !== undefined) settings[key] = block[key];
    }
    if (!block.listType && !block.listStyleType) {
      if (block.indent !== undefined) settings.indent = block.indent;
      if (block.type === 'heading' || block.type === 'paragraph') {
        settings.type = block.type;
        settings.level = block.level;
      }
    }
    return { text, block: settings };
  }
  return undefined;
}

function applyFormat(
  tx: Transaction,
  editor: Editor,
  format?: CapturedFormat,
  opts?: FormatOptions
): boolean {
  const selection = tx.selection();
  const sel = opts?.at ?? (selection?.kind === 'text' ? selection : null);
  const doc = tx.getValue();
  if (!sel) {
    if (selection?.kind !== 'node') return false;
    let changed = false;
    for (const path of selection.paths.toSorted((a, b) => pathCompare(b, a))) {
      const anchor = tx.points.start(path, selection.root);
      const focus = tx.points.end(path, selection.root);
      if (!anchor || !focus) continue;
      changed =
        applyFormatRange(
          tx,
          editor,
          { anchor, focus, root: selection.root },
          format,
          true
        ) || changed;
    }
    tx.setSelection(selection);
    return changed;
  }
  const { start, root, collapsed } = formatRange(sel);
  if (collapsed) {
    if (
      format ||
      selection?.kind !== 'text' ||
      !pathEquals(selection.anchor.path, start.path) ||
      selection.anchor.offset !== start.offset
    ) {
      return false;
    }
    const policy = formattingPolicy(editor);
    const block = getNodeAtDoc(doc, start.path.slice(0, -1), root);
    if (!block || !isElementNode(block)) return false;
    const keys = {
      ...getNodeAtDoc(doc, start.path, root),
      ...editor.read.marks(),
    };
    const overrides: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(keys)) {
      if (key !== 'text') {
        overrides[key] = policy.content(key, block.type) ? false : value;
      }
    }
    tx.setStoredMarks(overrides);
    return true;
  }
  return applyFormatRange(tx, editor, sel, format, false);
}

function applyFormatRange(
  tx: Transaction,
  editor: Editor,
  sel: NonNullable<FormatOptions['at']>,
  format: CapturedFormat | undefined,
  nodeSelection: boolean
) {
  const { start, end, root, backward } = formatRange(sel);
  const policy = formattingPolicy(editor);
  const doc = tx.getValue();
  const startParent = start.path.slice(0, -1);
  const endParent = end.path.slice(0, -1);
  const startFlat = calcFlatOffsetInParent(doc, startParent, start, root);
  const endFlat = calcFlatOffsetInParent(doc, endParent, end, root);
  let changed = false;
  const blocks = tx.nodes.blocks({
    at: { kind: 'text', anchor: start, focus: end, root },
    mode: 'all',
    root,
  });
  const parents = new Map<string, Path>();
  const leaves = new Map<string, readonly [TextNode, Path, string]>();
  for (const [block, path] of blocks) {
    if (!writableFormatTarget(editor, doc, path, root)) continue;
    let { type } = block;
    if (
      (!format ||
        (format.block &&
          block.children.every(
            (child) => !isElementNode(child) || tx.schema.isInline(child.type)
          ))) &&
      coversBlock(block, path, start, end)
    ) {
      const parent =
        path.length > 1
          ? getNodeAtDoc(doc, path.slice(0, -1), root)
          : undefined;
      const parentType = parent && isElementNode(parent) ? parent.type : 'root';
      const index = path.at(-1) ?? 0;
      const slot =
        parentType === 'root'
          ? tx.schema.rootConstraint?.prefix[index]
          : tx.schema.nodes.get(parentType)?.contentPrefix?.[index];
      const siblings =
        parent && isElementNode(parent) ? parent.children : tx.children(root);
      const previous = siblings[index - 1];
      const list = block.listType || block.listStyleType;
      const continuation =
        previous &&
        isElementNode(previous) &&
        previous.listType &&
        Number(previous.indent) < Number(block.indent);
      const patch: Record<string, unknown> = {};
      const next = format?.block?.type;
      if (
        !list &&
        !slot &&
        (type === 'paragraph' || type === 'heading') &&
        typeof next === 'string' &&
        tx.schema.canInsert(parentType, next) &&
        (type === next ||
          !policy.vetoes.some((veto) =>
            veto({ kind: 'retype', node: block })
          )) &&
        !policy.properties.some(
          (p) =>
            p.placement === 'element' &&
            p.value?.required &&
            formatTargetMatches(p.target, next, parentType) &&
            block[p.key] === undefined
        )
      ) {
        type = next;
        patch.type = next;
        patch.level = format?.block?.level;
      }
      for (const key of [...policy.blockKeys, 'indent']) {
        if (key === 'indent' && (list || continuation)) continue;
        if (slot && Object.hasOwn(slot.properties, key)) continue;
        const value = format?.block?.[key];
        const accepted = policy.fits(key, value, type, 'element')
          ? value
          : undefined;
        if (block[key] !== accepted) patch[key] = accepted;
      }
      if (Object.keys(patch).length) {
        tx.setNodeProps(path, patch, root);
        changed = true;
      }
    }
    for (const [leaf, p] of collectBlockTextLeaves(block, path)) {
      if (pathCompare(p, start.path) < 0 || pathCompare(p, end.path) > 0) {
        continue;
      }
      if (!writableFormatTarget(editor, doc, p.slice(0, -1), root)) continue;
      leaves.set(p.join(','), [leaf, p, type]);
    }
  }
  for (const [leaf, path, type] of [...leaves.values()].reverse()) {
    let from = pathEquals(path, start.path) ? start.offset : 0;
    let to = pathEquals(path, end.path) ? end.offset : leaf.text.length;
    if (from >= to && leaf.text.length) continue;
    const patch: Record<string, unknown> = {};
    for (const key of Object.keys(leaf)) {
      if (policy.content(key, type)) patch[key] = undefined;
    }
    for (const [key, value] of Object.entries(format?.text ?? {})) {
      if (
        policy.content(key, type) &&
        policy.fits(key, value, type, 'text', leaf)
      ) {
        patch[key] = value;
      }
    }
    if (!Object.keys(patch).length) continue;
    if (tx.schema.nodes.get(type)?.contentMax === 1) {
      from = 0;
      to = leaf.text.length;
    }
    if (to < leaf.text.length) tx.splitLeaf(path, to, root);
    if (from > 0) tx.splitLeaf(path, from, root);
    const parent = path.slice(0, -1);
    tx.setLeafMarks(
      from ? [...parent, (path.at(-1) ?? 0) + 1] : path,
      patch,
      root
    );
    parents.set(parent.join(','), parent);
  }
  for (const path of parents.values()) {
    mergeAdjacentEqualMarkLeaves(tx, path, root);
  }
  if (!changed && !parents.size) return false;
  if (!nodeSelection && !format) {
    const a =
      resolveFlatOffsetInParent(
        tx.getValue(),
        startParent,
        startFlat,
        'start',
        root
      ) ?? start;
    const b =
      resolveFlatOffsetInParent(
        tx.getValue(),
        endParent,
        endFlat,
        'end',
        root
      ) ?? end;
    tx.setSelection({
      kind: 'text',
      anchor: backward ? b : a,
      focus: backward ? a : b,
      root,
    });
    tx.setStoredMarks(null);
  }
  return true;
}

type CapitalizeWordState = 'apostrophe-after-word' | 'other' | 'word';

type FormattingCapitalizeMode =
  | 'capitalize'
  | 'lowercase'
  | 'none'
  | 'title'
  | 'uppercase';

const CAPITALIZE_WORD_CHAR_RE = /[\p{L}\p{N}]/u;

function stepCapitalizeWordState(
  char: string,
  state: CapitalizeWordState
): CapitalizeWordState {
  if (CAPITALIZE_WORD_CHAR_RE.test(char)) return 'word';
  if (char === "'" || char === '\u2019') {
    return state === 'word' ? 'apostrophe-after-word' : 'other';
  }
  return 'other';
}

function transformCapitalizationSlice(
  text: string,
  mode: FormattingCapitalizeMode,
  locales: Intl.LocalesArgument | undefined,
  initial: CapitalizeWordState
): Readonly<{ next: string; wordState: CapitalizeWordState }> {
  if (mode === 'none') return { next: text, wordState: initial };
  if (mode === 'lowercase') {
    return { next: text.toLocaleLowerCase(locales), wordState: initial };
  }
  if (mode === 'uppercase') {
    return { next: text.toLocaleUpperCase(locales), wordState: initial };
  }

  let state = initial;
  let next = '';
  for (const char of text) {
    if (CAPITALIZE_WORD_CHAR_RE.test(char)) {
      next +=
        state === 'other'
          ? char.toLocaleUpperCase(locales)
          : mode === 'title'
            ? char.toLocaleLowerCase(locales)
            : char;
    } else {
      next += char;
    }
    state = stepCapitalizeWordState(char, state);
  }
  return { next, wordState: state };
}

function collectCapitalizeEdits(
  block: ElementNode,
  blockPath: Path,
  params: Readonly<{
    blockSelection: boolean;
    isVoid: (type: string) => boolean;
    locales: Intl.LocalesArgument | undefined;
    mode: FormattingCapitalizeMode;
    rangeEnd: Point;
    rangeStart: Point;
  }>
): Array<{ end: number; next: string; path: Path; start: number }> {
  const { blockSelection, isVoid, locales, mode, rangeEnd, rangeStart } =
    params;
  const edits: Array<{ end: number; next: string; path: Path; start: number }> =
    [];
  let wordState: CapitalizeWordState = 'other';
  const advance = (slice: string) => {
    for (const char of slice) {
      wordState = stepCapitalizeWordState(char, wordState);
    }
  };
  const tracksWordStart = mode === 'title' || mode === 'capitalize';

  const visit = (children: readonly Descendant[], parentPath: Path) => {
    for (let i = 0; i < children.length; i += 1) {
      const child = children[i];
      const path: Path = [...parentPath, i];

      if (isElementNode(child)) {
        if (isVoid(child.type)) wordState = 'other';
        else visit(child.children, path);
        continue;
      }
      if (!isTextNode(child)) continue;

      if (!blockSelection) {
        if (pathCompare(path, rangeStart.path) < 0) {
          if (tracksWordStart) advance(child.text);
          continue;
        }
        if (pathCompare(path, rangeEnd.path) > 0) continue;
      }

      const start =
        !blockSelection && pathEquals(path, rangeStart.path)
          ? Math.max(0, Math.min(rangeStart.offset, child.text.length))
          : 0;
      const end =
        !blockSelection && pathEquals(path, rangeEnd.path)
          ? Math.max(0, Math.min(rangeEnd.offset, child.text.length))
          : child.text.length;

      if (!blockSelection && tracksWordStart && start > 0) {
        advance(child.text.slice(0, start));
      }
      if (start >= end) continue;

      const current = child.text.slice(start, end);
      const { next, wordState: nextState } = transformCapitalizationSlice(
        current,
        mode,
        locales,
        wordState
      );
      wordState = nextState;
      if (next !== current) {
        edits.push({ end, next, path, start });
      }
    }
  };

  visit(block.children, blockPath);
  return edits;
}

function capitalizeInTx(
  tx: Transaction,
  editor: Editor,
  mode: FormattingCapitalizeMode,
  options: Readonly<{
    at?: {
      readonly anchor: Point;
      readonly focus: Point;
      readonly root?: string;
    };
    locales?: Intl.LocalesArgument;
  }> = {}
): boolean {
  if (mode === 'none') return false;
  const rawSel = tx.selection() ?? editor.read.selection();
  const blockSelection = !options.at && rawSel?.kind === 'node';
  const target = options.at ?? (rawSel?.kind === 'text' ? rawSel : null);
  if (!blockSelection && !target) return false;

  const root = options.at?.root ?? rawSel?.root;
  const isVoid = (type: string) => tx.schema.isVoid(type);
  const dummyPoint: Point = { offset: 0, path: [0] };
  let rangeStart = dummyPoint;
  let rangeEnd = dummyPoint;
  let blocks: Array<readonly [ElementNode, Path]> = [];

  if (blockSelection && rawSel?.kind === 'node') {
    const selectedPaths = [...rawSel.paths].toSorted(pathCompare);
    for (const selectedPath of selectedPaths) {
      const node = getNodeAtDoc(tx.getValue(), selectedPath, root);
      if (node && isElementNode(node) && !isVoid(node.type)) {
        blocks.push([node, selectedPath]);
      }
    }
  } else if (target) {
    const cmp = pathCompare(target.anchor.path, target.focus.path);
    if (cmp === 0 && target.anchor.offset === target.focus.offset) {
      return false;
    }
    const backward =
      cmp > 0 || (cmp === 0 && target.anchor.offset > target.focus.offset);
    rangeStart = backward ? target.focus : target.anchor;
    rangeEnd = backward ? target.anchor : target.focus;
    const rawBlocks = editor.read.nodes.blocks({
      at: {
        anchor: rangeStart,
        focus: rangeEnd,
        kind: 'text',
        ...(root !== undefined ? { root } : {}),
      },
      mode: 'lowest',
      root,
    });
    blocks = rawBlocks.filter(
      (entry): entry is readonly [ElementNode, Path] =>
        isElementNode(entry[0]) && !isVoid(entry[0].type)
    );
  }

  if (blocks.length === 0) return false;

  const doc = tx.getValue();
  blocks = blocks.filter(([, path]) =>
    writableFormatTarget(editor, doc, path, root)
  );
  const edits = blocks.flatMap(([block, blockPath]) =>
    collectCapitalizeEdits(block, blockPath, {
      blockSelection,
      isVoid,
      locales: options.locales,
      mode,
      rangeEnd,
      rangeStart,
    })
  );
  if (edits.length === 0) return false;

  let anchorOffset = target?.anchor.offset ?? 0;
  let focusOffset = target?.focus.offset ?? 0;

  tx.history.newBatch();
  for (const { end, next, path, start } of edits) {
    // Insert at `end` (> 0) before deleting `[start, end)` so the leaf
    // never empties and keeps its exact marks and inline wrappers.
    tx.insertText(path, end, next, root);
    tx.deleteText(path, start, end - start, root);

    const delta = next.length - (end - start);
    if (delta === 0 || !target) continue;
    if (pathEquals(target.anchor.path, path) && anchorOffset >= end) {
      anchorOffset += delta;
    }
    if (pathEquals(target.focus.path, path) && focusOffset >= end) {
      focusOffset += delta;
    }
  }

  if (!options.at && !blockSelection && target) {
    tx.setSelection({
      anchor: { ...target.anchor, offset: anchorOffset },
      focus: { ...target.focus, offset: focusOffset },
      kind: 'text',
      ...(root !== undefined ? { root } : {}),
    });
  }

  return true;
}

/** Core plugin for clearing formatting and transforming text capitalization. */
export const BaseFormattingPlugin =
  /*#__PURE__*/
  _defineCorePlugin({
    key: 'formatting',
    read: ({ editor }) => ({
      capture: (opts?: FormatOptions) => captureFormat(editor, opts),
    }),
    shortcuts: {
      clear: {
        keys: 'mod+\\',
        handler: ({ editor }) =>
          editor.plugin({ key: 'formatting' }).update.clear(),
      },
    },
    update: ({ editor, tx }) => ({
      apply: (format: CapturedFormat | undefined, opts?: FormatOptions) =>
        !!format &&
        applyFormat(tx as Transaction, editor as Editor, format, opts),
      capitalize: (
        mode: FormattingCapitalizeMode,
        options?: Readonly<{
          at?: {
            readonly anchor: Point;
            readonly focus: Point;
            readonly root?: string;
          };
          locales?: Intl.LocalesArgument;
        }>
      ): boolean =>
        capitalizeInTx(tx as Transaction, editor as Editor, mode, options),
      clear: (opts?: FormatOptions): boolean =>
        applyFormat(tx as Transaction, editor as Editor, undefined, opts),
      clearFormatting: (): boolean =>
        applyFormat(tx as Transaction, editor as Editor),
    }),
  });

/** Horizontal alignment mode for a paragraph tab stop. */
export type ParagraphTabStopAlignment = 'center' | 'left' | 'right';
/** Tab stop alignment and horizontal pixel offset on a paragraph. */
export interface ParagraphTabStop {
  readonly alignment: ParagraphTabStopAlignment;
  readonly positionPx: number;
}

const PARAGRAPH_TAB_STOP_MERGE_PX = 2;
const PARAGRAPH_TAB_STOP_MAX = 64;

const isParagraphTabStopAlignment = (
  value: unknown
): value is ParagraphTabStopAlignment =>
  value === 'center' || value === 'left' || value === 'right';

const isParagraphTabStopPosition = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isFinite(value) &&
  value >= 0 &&
  value <= 10_000;

/**
 * Sorts stops by position, drops invalid entries, and merges stops within
 * 2px (the later input wins). Returns an empty array when nothing valid remains.
 */
export function normalizeParagraphTabStops(
  input: unknown
): readonly ParagraphTabStop[] {
  if (!Array.isArray(input)) return [];

  const valid: ParagraphTabStop[] = [];

  for (const entry of input) {
    if (typeof entry !== 'object' || entry === null) continue;
    const { alignment, positionPx } = entry as Record<string, unknown>;

    if (
      !isParagraphTabStopAlignment(alignment) ||
      !isParagraphTabStopPosition(positionPx)
    ) {
      continue;
    }
    valid.push({
      alignment,
      positionPx: Math.round(positionPx * 100) / 100,
    });
  }

  const ordered = valid
    .map((stop, index) => ({ index, stop }))
    .sort(
      (left, right) =>
        left.stop.positionPx - right.stop.positionPx || left.index - right.index
    );
  const merged: Array<{ index: number; stop: ParagraphTabStop }> = [];

  for (const item of ordered) {
    const previous = merged.at(-1);

    if (
      previous &&
      item.stop.positionPx - previous.stop.positionPx <
        PARAGRAPH_TAB_STOP_MERGE_PX
    ) {
      if (item.index > previous.index) merged[merged.length - 1] = item;
      continue;
    }
    merged.push(item);
  }

  return merged.slice(0, PARAGRAPH_TAB_STOP_MAX).map(({ stop }) => stop);
}

type BlockCorrection = {
  editor: Editor;
  node: Descendant;
  path: Path;
  tx: Transaction;
  root?: string;
};
type IndentCommandOptions = Readonly<{
  readonly at?: unknown;
  readonly mode?: 'all' | 'highest' | 'lowest';
  readonly root?: string;
}>;

type ParagraphIndentPatch = Readonly<{
  readonly firstLineIndent?: number | null;
  readonly indentEnd?: number | null;
  readonly indentStart?: number | null;
}>;

const isIndentListBlock = (block: ElementNode): boolean => {
  countWork('indent.listScan');
  return block.listType !== undefined || block.listStyleType !== undefined;
};

const resolveIndentOptions = (options: unknown) => {
  const rec =
    options && typeof options === 'object'
      ? (options as Record<string, unknown>)
      : undefined;
  const initialState =
    rec?.initialState && typeof rec.initialState === 'object'
      ? (rec.initialState as Record<string, unknown>)
      : undefined;
  const settings = { ...rec, ...initialState };
  const indentMax =
    typeof settings.indentMax === 'number' &&
    Number.isFinite(settings.indentMax)
      ? Math.max(0, Math.trunc(settings.indentMax))
      : Number.MAX_SAFE_INTEGER;
  const offset =
    typeof settings.offset === 'number' && settings.offset > 0
      ? settings.offset
      : 24;
  const unit = typeof settings.unit === 'string' ? settings.unit : 'px';
  return { indentMax, offset, unit };
};

const resolveIndentRoot = (
  opts: IndentCommandOptions | undefined,
  sel: CoreSelection | null
): string | undefined => {
  if (opts?.root !== undefined) return opts.root;
  const at = opts?.at;
  if (at && typeof at === 'object' && !Array.isArray(at) && 'root' in at) {
    const atRoot = (at as { readonly root?: unknown }).root;
    if (typeof atRoot === 'string') return atRoot;
  }
  return getSelectionRoot(sel);
};

const resolveIndentTargets = (
  tx: Transaction,
  opts?: IndentCommandOptions
): Readonly<{
  root: string | undefined;
  targets: ReadonlyArray<readonly [ElementNode, Path]>;
}> => {
  const sel = tx.selection();
  const root = resolveIndentRoot(opts, sel);
  const at = opts?.at ?? sel ?? undefined;
  if (at !== undefined) {
    const rawTargets = tx.nodes.blocks({
      at: at as any,
      mode: opts?.mode ?? 'lowest',
      ...(root !== undefined ? { root } : {}),
    });
    const targets = rawTargets.filter(
      (entry): entry is readonly [ElementNode, Path] => isElementNode(entry[0])
    );
    if (targets.length > 0 || opts?.at !== undefined) {
      return {
        root,
        targets: targets.map((entry) => {
          const [node, path] = entry;
          if (node.type === 'summary' && path.length > 1) {
            const parent = tx.nodes.get(path.slice(0, -1), root);
            if (
              parent &&
              isElementNode(parent[0]) &&
              parent[0].type === 'details'
            ) {
              return [parent[0], parent[1]] as const;
            }
          }
          return entry;
        }),
      };
    }
  }
  return { root, targets: [] };
};

const indentSiblings = (tx: Transaction, path: Path, root?: string) => {
  if (path.length === 1) return tx.children(root);
  const parent = tx.nodes.get(path.slice(0, -1), root)?.[0];
  return parent && isElementNode(parent) ? parent.children : [];
};
const listFamilyCache = new WeakMap<
  readonly Descendant[],
  readonly boolean[]
>();

const computeListFamilyFlags = (
  siblings: readonly Descendant[]
): readonly boolean[] => {
  const flags: boolean[] = new Array(siblings.length);
  const stack: Array<{ readonly depth: number; readonly isList: boolean }> = [];
  for (let i = 0; i < siblings.length; i += 1) {
    const sibling = siblings[i];
    if (!isElementNode(sibling)) {
      stack.length = 0;
      flags[i] = false;
      continue;
    }
    const depth = num(sibling.indent);
    while (stack.length > 0 && (stack.at(-1)?.depth ?? -1) >= depth) {
      stack.pop();
    }
    const isMember =
      isIndentListBlock(sibling) ||
      (depth > 1 && Boolean(stack.at(-1)?.isList));
    flags[i] = isMember;
    stack.push({ depth, isList: isMember });
  }
  return flags;
};

const inListFamily = (
  tx: Transaction,
  node: ElementNode,
  path: Path,
  root?: string
) => {
  if (isIndentListBlock(node)) return true;
  if (num(node.indent) <= 1) return false;
  const siblings = indentSiblings(tx, path, root);
  let flags = listFamilyCache.get(siblings);
  if (!flags) {
    flags = computeListFamilyFlags(siblings);
    listFamilyCache.set(siblings, flags);
  }
  const index = path.at(-1) ?? 0;
  return Boolean(flags[index]);
};
const lockedIndentTarget = (node: Descendant): boolean =>
  isElementNode(node) &&
  (node.locked === true || node.children.some(lockedIndentTarget));
const indentTargetTypes = (options: Record<string, unknown>) =>
  Array.isArray(options.targetPlugins)
    ? options.targetPlugins.map((t) => (typeof t === 'string' ? t : t.key))
    : ['paragraph'];
const indentSchemaTargets = (
  options: Record<string, unknown>,
  listOptions?: Record<string, unknown>
) => {
  if (options.targetPlugins || !listOptions) return indentTargetTypes(options);
  return listOptions.targetPlugins
    ? indentTargetTypes(listOptions)
    : ['paragraph', 'image'];
};
const listExitProps = {
  checked: undefined,
  indent: undefined,
  listId: undefined,
  listLevels: undefined,
  listRestart: undefined,
  listStart: undefined,
  listStyle: undefined,
  listStyleType: undefined,
  listType: undefined,
};
const siblingListStyle = (
  node: ElementNode,
  siblings: readonly Descendant[],
  at: number,
  depth: number
) => {
  for (let distance = 1; distance < siblings.length; distance++) {
    for (const i of [at - distance, at + distance]) {
      const sibling = siblings[i];
      if (
        sibling &&
        isElementNode(sibling) &&
        sibling.listType === node.listType &&
        sibling.listId === node.listId &&
        num(sibling.indent, 1) === depth
      ) {
        return sibling.listStyle;
      }
    }
  }
  return undefined;
};

const createIndentTxActions = (tx: Transaction, options: unknown) => {
  const settings = () =>
    resolveIndentOptions(typeof options === 'function' ? options() : options);
  const set = (level: number, opts?: IndentCommandOptions): boolean => {
    if (!Number.isSafeInteger(level)) return false;
    const { root, targets } = resolveIndentTargets(tx, opts);
    const indent =
      Math.min(settings().indentMax, Math.max(0, level)) || undefined;
    const pathsToUpdate: Path[] = [];
    for (const [block, path] of targets) {
      if (lockedIndentTarget(block) || inListFamily(tx, block, path, root)) {
        continue;
      }
      if (block.indent === indent && block.indentStart === undefined) continue;
      pathsToUpdate.push(path);
    }
    for (const path of pathsToUpdate) {
      tx.setNodeProps(path, { indent, indentStart: undefined }, root);
    }
    return pathsToUpdate.length > 0;
  };
  const clear = (opts?: IndentCommandOptions): boolean => {
    const { root, targets } = resolveIndentTargets(tx, opts);
    const updates: Array<readonly [Path, Record<string, undefined>]> = [];
    for (const [block, path] of targets) {
      if (lockedIndentTarget(block)) continue;
      const inList = inListFamily(tx, block, path, root);
      if (
        block.firstLineIndent === undefined &&
        (inList || block.indent === undefined) &&
        block.indentEnd === undefined &&
        block.indentStart === undefined
      ) {
        continue;
      }
      updates.push([
        path,
        {
          firstLineIndent: undefined,
          ...(inList ? {} : { indent: undefined }),
          indentEnd: undefined,
          indentStart: undefined,
        },
      ]);
    }
    for (const [path, patch] of updates) {
      tx.setNodeProps(path, patch, root);
    }
    return updates.length > 0;
  };
  const shift = (delta: 1 | -1, opts?: IndentCommandOptions): boolean => {
    const { root, targets } = resolveIndentTargets(tx, opts);
    const { indentMax, offset } = settings();
    const seen = new Set<string>();
    let changed = false;
    for (const [block, path] of targets) {
      if (seen.has(path.join(',')) || lockedIndentTarget(block)) continue;
      const listed = isIndentListBlock(block);
      const current =
        typeof block.indentStart === 'number'
          ? (delta === 1 ? Math.floor : Math.ceil)(block.indentStart / offset)
          : Math.max(listed ? 1 : 0, num(block.indent));
      if (!listed && current === 0 && delta < 0) continue;
      if (
        !listed &&
        delta > 0 &&
        current >= indentMax &&
        inListFamily(tx, block, path, root)
      ) {
        continue;
      }
      const family: Array<readonly [ElementNode, Path, number]> = [
        [block, path, current],
      ];
      const siblings = indentSiblings(tx, path, root);
      if (listed) {
        for (let i = (path.at(-1) ?? 0) + 1; i < siblings.length; i++) {
          countWork('list.siblingWalk');
          const child = siblings[i];
          if (!isElementNode(child) || num(child.indent) <= current) break;
          family.push([child, [...path.slice(0, -1), i], num(child.indent)]);
        }
      }
      for (const [, p] of family) seen.add(p.join(','));
      if (
        listed &&
        family.some(
          ([member, , level]) =>
            lockedIndentTarget(member) || (delta > 0 && level >= indentMax)
        )
      ) {
        continue;
      }
      for (const [member, p, level] of family) {
        const next = Math.max(
          0,
          delta === 1 ? Math.min(indentMax, level + 1) : level - 1
        );
        if (next === level && member.indentStart === undefined) continue;
        const patch: Record<string, unknown> =
          next === 0 && isIndentListBlock(member)
            ? listExitProps
            : { indent: next || undefined, indentStart: undefined };
        if (next && isIndentListBlock(member) && !member.listLevels) {
          patch.listStyle = siblingListStyle(
            member,
            siblings,
            p.at(-1) ?? 0,
            next
          );
        }
        tx.setNodeProps(p, patch, root);
        changed = true;
      }
    }
    return changed;
  };
  const increase = (opts?: IndentCommandOptions) => shift(1, opts);
  const decrease = (opts?: IndentCommandOptions) => shift(-1, opts);
  const setParagraphIndent = (
    patch: ParagraphIndentPatch,
    opts?: IndentCommandOptions
  ): boolean => {
    const { root, targets } = resolveIndentTargets(tx, opts);
    if (targets.length === 0) return false;
    let changed = false;

    for (const [block, path] of targets) {
      const inList = isIndentListBlock(block);
      const nextPatch: Record<string, unknown> = {};

      if (patch.indentStart !== undefined) {
        const isClear =
          patch.indentStart === null ||
          (typeof patch.indentStart === 'number' &&
            Number.isFinite(patch.indentStart) &&
            patch.indentStart <= 0);
        if (isClear) {
          nextPatch.indentStart = undefined;
          if (!inList) nextPatch.indent = undefined;
        } else if (
          !inList &&
          typeof patch.indentStart === 'number' &&
          Number.isFinite(patch.indentStart) &&
          patch.indentStart > 0
        ) {
          nextPatch.indentStart = patch.indentStart;
          nextPatch.indent = undefined;
        }
      }

      if (patch.indentEnd !== undefined) {
        const isClear =
          patch.indentEnd === null ||
          (typeof patch.indentEnd === 'number' &&
            Number.isFinite(patch.indentEnd) &&
            patch.indentEnd <= 0);
        if (isClear) {
          nextPatch.indentEnd = undefined;
        } else if (
          typeof patch.indentEnd === 'number' &&
          Number.isFinite(patch.indentEnd) &&
          patch.indentEnd > 0
        ) {
          nextPatch.indentEnd = patch.indentEnd;
        }
      }

      if (patch.firstLineIndent !== undefined) {
        if (patch.firstLineIndent === null || patch.firstLineIndent === 0) {
          nextPatch.firstLineIndent = undefined;
        } else if (
          !inList &&
          typeof patch.firstLineIndent === 'number' &&
          Number.isFinite(patch.firstLineIndent) &&
          patch.firstLineIndent !== 0
        ) {
          nextPatch.firstLineIndent = patch.firstLineIndent;
        }
      }

      if (Object.keys(nextPatch).length > 0) {
        tx.setNodeProps(path, nextPatch, root);
        changed = true;
      }
    }

    return changed;
  };

  const setTabStops = (
    stops: unknown,
    opts?: IndentCommandOptions
  ): boolean => {
    const { root, targets } = resolveIndentTargets(tx, opts);
    if (targets.length === 0) return false;
    const normalized = normalizeParagraphTabStops(stops);
    let changed = false;

    for (const [block, path] of targets) {
      const existing = normalizeParagraphTabStops(block.tabStops);
      const unchanged =
        existing.length === normalized.length &&
        existing.every(
          (stop, index) =>
            stop.alignment === normalized[index]?.alignment &&
            stop.positionPx === normalized[index]?.positionPx
        );
      if (
        unchanged &&
        (normalized.length > 0 || block.tabStops === undefined)
      ) {
        continue;
      }
      tx.setNodeProps(
        path,
        { tabStops: normalized.length > 0 ? normalized : undefined },
        root
      );
      changed = true;
    }

    return changed;
  };

  return {
    clear,
    decrease,
    increase,
    indent: increase,
    outdent: decrease,
    set,
    setParagraphIndent,
    setTabStops,
  };
};

/** Core plugin for block indentation and first-line indent properties. */
export const BaseIndentPlugin =
  /*#__PURE__*/
  _defineCorePlugin({
    commands: ({ editor, state }) => {
      const run =
        <TArgs extends readonly unknown[]>(
          pick: (
            actions: ReturnType<typeof createIndentTxActions>
          ) => (...args: TArgs) => boolean
        ) =>
        (...args: TArgs): boolean => {
          let ok = false;
          const committed = editor.tx((tx) => {
            ok = pick(createIndentTxActions(tx, state.snapshot()))(...args);
          });
          return committed !== null && ok;
        };

      return {
        clear: run((a) => a.clear),
        decrease: run((a) => a.decrease),
        increase: run((a) => a.increase),
        indent: run((a) => a.indent),
        outdent: run((a) => a.outdent),
        set: run((a) => a.set),
        setParagraphIndent: run((a) => a.setParagraphIndent),
        setTabStops: run((a) => a.setTabStops),
      };
    },
    inject: {
      nodeProps: {
        nodeKey: 'indent',
        styleKey: 'marginInlineStart',
        transformNodeValue: ({
          nodeValue,
          store,
        }: {
          nodeValue: number;
          store: { get: () => unknown };
        }) => {
          const { unit, offset } = resolveIndentOptions(store.get());
          return String(nodeValue * offset) + unit;
        },
      },
    },
    nodeProps: {
      transformProps: ({
        element,
        options,
      }: {
        readonly element?: ElementNode;
        readonly options?: Record<string, unknown>;
      }) => {
        if (!element) return undefined;
        const { offset, unit } = resolveIndentOptions(options);
        const indentLevel =
          typeof element.indent === 'number' && element.indent > 0
            ? element.indent
            : 0;
        const indentStart =
          typeof element.indentStart === 'number' &&
          Number.isFinite(element.indentStart)
            ? element.indentStart
            : undefined;
        const indentEnd =
          typeof element.indentEnd === 'number' &&
          Number.isFinite(element.indentEnd)
            ? element.indentEnd
            : undefined;
        const firstLineIndent =
          typeof element.firstLineIndent === 'number' &&
          Number.isFinite(element.firstLineIndent) &&
          element.firstLineIndent !== 0
            ? element.firstLineIndent
            : undefined;
        if (
          indentLevel === 0 &&
          indentStart === undefined &&
          indentEnd === undefined &&
          firstLineIndent === undefined
        ) {
          return undefined;
        }
        const startPx =
          indentStart !== undefined
            ? `${indentStart}${unit}`
            : indentLevel > 0
              ? `${indentLevel * offset}${unit}`
              : undefined;
        return {
          ...(indentLevel > 0 ? { 'data-indent': String(indentLevel) } : {}),
          style: {
            ...(startPx
              ? {
                  marginInlineStart: startPx,
                }
              : {}),
            ...(indentEnd !== undefined
              ? { marginInlineEnd: `${indentEnd}${unit}` }
              : {}),
            ...(firstLineIndent !== undefined &&
            !element.children.some(isElementNode)
              ? { textIndent: `${firstLineIndent}${unit}` }
              : {}),
          },
        };
      },
    },
    key: 'indent',
    activate: ({ editor }) => {
      const ed = editor as Editor;
      if (ed.kit.pluginsByKey.has('list')) return undefined;
      return activateListHtml(ed);
    },
    initialState: { indentMax: null, offset: 24, unit: 'px' },
    targetPlugins: ['paragraph'],
    schema: ({
      options,
      plugins,
    }: {
      options: Record<string, unknown>;
      plugins: {
        options: (key: string) => Record<string, unknown> | undefined;
      };
    }) => ({
      properties: {
        indent: {
          placement: 'element',
          target: {
            kind: 'types',
            types: indentSchemaTargets(options, plugins.options('list')),
          },
          value: {
            kind: 'number',
            validate: (v: number) => Number.isSafeInteger(v) && v > 0,
          },
        },
        indentStart: { kind: 'number' },
        indentEnd: { kind: 'number' },
        firstLineIndent: { kind: 'number' },
        tabStops: {
          kind: 'array',
          validate: (v: unknown[]) =>
            normalizeParagraphTabStops(v).length === v.length,
        },
      },
    }),
    corrections: [
      {
        correct: ({ editor, node, path, tx, root }: BlockCorrection) => {
          if (
            !isElementNode(node) ||
            typeof node.indent !== 'number' ||
            lockedIndentTarget(node)
          ) {
            return;
          }
          const { indentMax } = resolveIndentOptions(
            editor.kit.pluginsByKey.get('indent')?.options
          );
          if (
            node.indent <= indentMax ||
            !indentTargetTypes(
              editor.kit.pluginsByKey.get('indent')?.options ?? {}
            ).includes(node.type)
          ) {
            return;
          }
          const name = typeof root === 'string' ? root : undefined;
          if (!inListFamily(tx, node, path, name)) {
            tx.setNodeProps(path, { indent: indentMax || undefined }, name);
          }
        },
      },
    ],
    shortcuts: {
      Tab: ({ editor }: { editor: Editor }) => handleIndentKey(editor, false),
      'Shift+Tab': ({ editor }: { editor: Editor }) =>
        handleIndentKey(editor, true),
    },
    update: ({ store, tx }) =>
      createIndentTxActions(tx as Transaction, () =>
        (store as { get: () => unknown }).get()
      ),
  }).extend(() => ({
    commands: ({ around }) => [
      around('delete', ({ editor, input, next }) => {
        const sel = editor.read.selection();
        if (
          input?.direction === 'forward' ||
          sel?.kind !== 'text' ||
          sel.anchor.offset ||
          sel.focus.offset ||
          !pathEquals(sel.anchor.path, sel.focus.path)
        ) {
          return next();
        }
        const path = sel.anchor.path.slice(0, -1);
        const block = editor.read.node(path, sel.root);
        if (
          !block ||
          !isElementNode(block) ||
          isIndentListBlock(block) ||
          (!block.indent && !block.indentStart) ||
          !pathEquals(
            editor.read.points.start(path, sel.root)?.path ?? [],
            sel.anchor.path
          )
        ) {
          return next();
        }
        return editor.tx((tx) =>
          createIndentTxActions(
            tx,
            editor.kit.pluginsByKey.get('indent')?.options
          ).decrease()
        );
      }),
    ],
  }));

/** Core plugin for inline keyboard shortcut marks. */
export const BaseKbdPlugin =
  /*#__PURE__*/
  _defineCorePlugin({
    commands: ({ editor }) => ({
      toggle: () => toggleMarkOnSelection(editor, 'kbd'),
    }),
    dom: { leaf: (marks) => (marks.kbd ? { tags: ['kbd'] } : {}) },
    key: 'kbd',
    read: ({ editor }) => ({
      isActive: () => Boolean(readSelectionMarkValue(editor, 'kbd')),
    }),
  });

/** Core plugin for paragraph line height and before/after spacing. */
export const BaseLineHeightPlugin =
  /*#__PURE__*/
  _defineCorePlugin({
    commands: ({ editor }) => ({
      clear: (opts?: BlockStyleTarget) =>
        setBlockProps(editor, { lineHeight: undefined }, opts),
      clearSpacing: (opts?: BlockStyleTarget) =>
        setBlockProps(
          editor,
          {
            spaceAfter: undefined,
            spaceBefore: undefined,
          },
          opts
        ),
      set: (lineHeight: number | string | undefined, opts?: BlockStyleTarget) =>
        setBlockProps(editor, { lineHeight }, opts),
      setLineHeight: (lineHeight: number | string | undefined) =>
        setBlockProps(editor, { lineHeight }),
      setSpacing: (
        spacing: {
          readonly after?: number | null;
          readonly before?: number | null;
        },
        opts?: BlockStyleTarget
      ) =>
        setBlockProps(
          editor,
          {
            ...('after' in spacing
              ? {
                  spaceAfter:
                    typeof spacing.after === 'number' &&
                    Number.isFinite(spacing.after)
                      ? spacing.after
                      : undefined,
                }
              : {}),
            ...('before' in spacing
              ? {
                  spaceBefore:
                    typeof spacing.before === 'number' &&
                    Number.isFinite(spacing.before)
                      ? spacing.before
                      : undefined,
                }
              : {}),
          },
          opts
        ),
    }),
    schema: {
      properties: {
        lineHeight: { placement: 'element', value: { kind: 'number' } },
        spaceBefore: { kind: 'number' },
        spaceAfter: { kind: 'number' },
      },
    },
    targetPlugins: ['paragraph', 'heading'],
    inject: {
      isBlock: true,
      nodeProps: { nodeKey: 'lineHeight', styleKey: 'lineHeight' },
    },
    nodeProps: {
      transformProps: ({ element }: { readonly element?: ElementNode }) => {
        if (!element) return undefined;
        const style: Record<string, string> = {};
        if (
          typeof element.lineHeight === 'number' ||
          typeof element.lineHeight === 'string'
        ) {
          style.lineHeight = String(element.lineHeight);
        }
        if (
          typeof element.spaceBefore === 'number' &&
          Number.isFinite(element.spaceBefore)
        ) {
          style.marginTop = `${element.spaceBefore}px`;
        }
        if (
          typeof element.spaceAfter === 'number' &&
          Number.isFinite(element.spaceAfter)
        ) {
          style.marginBottom = `${element.spaceAfter}px`;
        }
        return Object.keys(style).length > 0 ? { style } : undefined;
      },
    },
    key: 'lineHeight',
    options: { defaultLineHeight: 1.5 },
    read: ({ editor }) => ({
      value: () =>
        readSelectionBlockValue<number | string>(editor, 'lineHeight'),
    }),
  });

type ResolvedListLevel = Readonly<{
  label?: string;
  restartAfter?: number;
  start?: number;
  style?: string;
}>;
type ResolvedListLevels = Readonly<Record<string, ResolvedListLevel>>;
interface ResolvedListMarker {
  readonly cssStyle: string;
  readonly label: string | undefined;
  readonly ordinal: number | undefined;
  readonly style: string;
  readonly type: 'bulleted' | 'numbered' | 'task';
}

const BULLET_ONLY_LIST_STYLES = new Set(['disc', 'circle', 'square']);
const NUMBERED_ONLY_LIST_STYLES = new Set([
  'decimal',
  'decimal-leading-zero',
  'lower-alpha',
  'lower-alpha-bracket-end',
  'lower-roman',
  'upper-alpha',
  'upper-alpha-bracket-end',
  'upper-roman',
]);
const LIST_LEVEL_PLACEHOLDER_RE = /%[1-9]\d*/;
const LIST_ROMAN_NUMERALS: ReadonlyArray<readonly [number, string]> = [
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

const isSafeListOrdinal = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v);

const isPlainListLevels = (v: unknown): v is ResolvedListLevels => {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  for (const [key, rule] of Object.entries(v as Record<string, unknown>)) {
    if (!/^[1-9]\d*$/.test(key)) return false;
    if (typeof rule !== 'object' || rule === null || Array.isArray(rule)) {
      return false;
    }
    const r = rule as Record<string, unknown>;
    if (r.label !== undefined && typeof r.label !== 'string') return false;
    if (
      r.restartAfter !== undefined &&
      (!isSafeListOrdinal(r.restartAfter) || r.restartAfter < 0)
    ) {
      return false;
    }
    if (r.start !== undefined && !isSafeListOrdinal(r.start)) return false;
    if (
      r.style !== undefined &&
      (typeof r.style !== 'string' || r.style.length === 0)
    ) {
      return false;
    }
  }
  return true;
};

const readListLevelsObj = (raw: unknown): ResolvedListLevels | undefined => {
  if (isPlainListLevels(raw)) return raw;
  if (Array.isArray(raw)) {
    const out: Record<string, ResolvedListLevel> = {};
    for (let i = 0; i < raw.length; i += 1) {
      const entry = raw[i];
      if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
        out[String(i + 1)] = entry as ResolvedListLevel;
      }
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }
  return undefined;
};

const isCompatibleListLevelStyle = (
  type: 'bulleted' | 'numbered' | 'task',
  style: string | undefined
): style is string => {
  if (!style) return false;
  if (type === 'numbered') return !BULLET_ONLY_LIST_STYLES.has(style);
  if (type === 'bulleted') return !NUMBERED_ONLY_LIST_STYLES.has(style);
  return false;
};

const isCompatibleListLevelLabel = (
  type: 'bulleted' | 'numbered' | 'task',
  label: string | undefined
): label is string => {
  if (typeof label !== 'string' || label.length === 0) return false;
  if (type === 'numbered') return LIST_LEVEL_PLACEHOLDER_RE.test(label);
  if (type === 'bulleted') return !LIST_LEVEL_PLACEHOLDER_RE.test(label);
  return false;
};

const formatAlphaListOrdinal = (ordinal: number): string => {
  if (!Number.isSafeInteger(ordinal) || ordinal <= 0) return String(ordinal);
  let remaining = ordinal;
  let result = '';
  while (remaining > 0) {
    remaining -= 1;
    result = String.fromCodePoint(97 + (remaining % 26)) + result;
    remaining = Math.floor(remaining / 26);
  }
  return result;
};

const formatRomanListOrdinal = (ordinal: number): string => {
  if (!Number.isSafeInteger(ordinal) || ordinal <= 0 || ordinal >= 4000) {
    return String(ordinal);
  }
  let remaining = ordinal;
  let result = '';
  for (const [value, numeral] of LIST_ROMAN_NUMERALS) {
    while (remaining >= value) {
      result += numeral;
      remaining -= value;
    }
  }
  return result;
};

const formatListOrdinalValue = (
  ordinal: number,
  style: string | undefined = 'decimal'
): string => {
  switch (style) {
    case 'decimal-leading-zero': {
      return ordinal >= 0 && ordinal < 10 ? `0${ordinal}` : String(ordinal);
    }
    case 'lower-alpha':
    case 'lower-alpha-bracket-end': {
      return formatAlphaListOrdinal(ordinal);
    }
    case 'upper-alpha':
    case 'upper-alpha-bracket-end': {
      return formatAlphaListOrdinal(ordinal).toUpperCase();
    }
    case 'lower-roman': {
      return formatRomanListOrdinal(ordinal);
    }
    case 'upper-roman': {
      return formatRomanListOrdinal(ordinal).toUpperCase();
    }
    default: {
      return String(ordinal);
    }
  }
};

const formatCssMarkerString = (label: string): string => {
  const withSpace = /\s$/.test(label) ? label : `${label} `;
  const escaped = withSpace.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
  return `"${escaped}"`;
};

const normalizeElementListKind = (
  el: ElementNode
): 'bulleted' | 'numbered' | 'task' | undefined => {
  const rawType =
    typeof el.listType === 'string'
      ? el.listType
      : typeof el.listStyleType === 'string'
        ? el.listStyleType
        : undefined;
  if (!rawType && el.type !== 'list') return undefined;
  if (
    rawType === 'task' ||
    rawType === 'todo' ||
    (!rawType && el.checked !== undefined)
  ) {
    return 'task';
  }
  if (
    rawType === 'numbered' ||
    rawType === 'decimal' ||
    rawType === 'decimal-leading-zero' ||
    rawType === 'lower-alpha' ||
    rawType === 'upper-alpha' ||
    rawType === 'lower-roman' ||
    rawType === 'upper-roman'
  ) {
    return 'numbered';
  }
  return 'bulleted';
};

const resolveExplicitListStyle = (el: ElementNode): string | undefined => {
  if (typeof el.listStyle === 'string' && el.listStyle.length > 0) {
    return el.listStyle;
  }
  if (
    typeof el.listStyleType === 'string' &&
    el.listStyleType.length > 0 &&
    el.listStyleType !== 'bulleted' &&
    el.listStyleType !== 'numbered' &&
    el.listStyleType !== 'task' &&
    el.listStyleType !== 'todo'
  ) {
    return el.listStyleType;
  }
  return undefined;
};

type DefaultListStyleScheme = Readonly<Record<string, readonly string[]>>;

const resolveDefaultListStyle = (
  kind: 'bulleted' | 'numbered' | 'task',
  depth: number,
  defaultLevelStyles?: DefaultListStyleScheme
): string => {
  const styles = defaultLevelStyles?.[kind];
  if (styles && styles.length > 0) {
    return styles[(Math.max(1, depth) - 1) % styles.length];
  }
  return kind === 'numbered' ? 'decimal' : 'disc';
};

const buildMarkerFromOrdinal = (
  el: ElementNode,
  kind: 'bulleted' | 'numbered' | 'task',
  ordinal: number | undefined,
  ancestors: ReadonlyMap<
    number,
    { readonly element: ElementNode; readonly ordinal: number }
  >,
  defaultLevelStyles?: DefaultListStyleScheme
): ResolvedListMarker => {
  if (kind === 'task') {
    return {
      cssStyle: 'none',
      label: undefined,
      ordinal: undefined,
      style:
        el.listStyle === 'no-strikethrough'
          ? 'no-strikethrough'
          : 'strikethrough',
      type: 'task',
    };
  }
  const depth =
    typeof el.indent === 'number' && el.indent > 0 ? Math.floor(el.indent) : 1;
  const levels = readListLevelsObj(el.listLevels);
  const levelRule = levels?.[String(depth)];
  const explicitStyle = resolveExplicitListStyle(el);
  const levelStyle = isCompatibleListLevelStyle(kind, levelRule?.style)
    ? levelRule.style
    : undefined;
  const defaultStyle = resolveDefaultListStyle(kind, depth, defaultLevelStyles);
  const style = explicitStyle ?? levelStyle ?? defaultStyle;

  if (kind === 'bulleted') {
    const customLabel =
      explicitStyle === undefined &&
      isCompatibleListLevelLabel('bulleted', levelRule?.label)
        ? levelRule.label
        : undefined;
    return {
      cssStyle:
        customLabel !== undefined ? formatCssMarkerString(customLabel) : style,
      label: customLabel,
      ordinal: undefined,
      style,
      type: 'bulleted',
    };
  }

  if (ordinal === undefined) {
    return {
      cssStyle: 'none',
      label: undefined,
      ordinal: undefined,
      style,
      type: 'numbered',
    };
  }

  const isOutlinePreset =
    explicitStyle === 'decimal-outline' ||
    el.listStyle === 'decimal-outline' ||
    el.listStyleType === 'decimal-outline';
  const effectiveStyle = isOutlinePreset ? 'decimal' : style;
  const template =
    levelRule?.label ??
    (isOutlinePreset && depth >= 2
      ? `${Array.from({ length: depth }, (_, i) => `%${i + 1}`).join('.')}.`
      : undefined);
  const hasCustomTemplate =
    isCompatibleListLevelLabel('numbered', template) &&
    template !== `%${depth}.`;
  const label = hasCustomTemplate
    ? template.replaceAll(/%([1-9]\d*)/g, (_m, rawDepth: string) => {
        const refDepth = Number(rawDepth);
        if (refDepth === depth) {
          return formatListOrdinalValue(ordinal, effectiveStyle);
        }
        const anc = refDepth < depth ? ancestors.get(refDepth) : undefined;
        const refOrdinal = anc?.ordinal ?? levels?.[rawDepth]?.start ?? 1;
        const ancExplicit = anc
          ? resolveExplicitListStyle(anc.element)
          : undefined;
        const rawRefStyle = levels?.[rawDepth]?.style;
        const refLevelStyle = isCompatibleListLevelStyle(
          'numbered',
          rawRefStyle
        )
          ? rawRefStyle
          : undefined;
        const refStyle =
          ancExplicit === 'decimal-outline'
            ? 'decimal'
            : (ancExplicit ??
              refLevelStyle ??
              resolveDefaultListStyle(
                'numbered',
                refDepth,
                defaultLevelStyles
              ));
        return formatListOrdinalValue(refOrdinal, refStyle);
      })
    : undefined;

  return {
    cssStyle:
      label !== undefined ? formatCssMarkerString(label) : effectiveStyle,
    label,
    ordinal,
    style: effectiveStyle,
    type: 'numbered',
  };
};

const isStruckListElement = (el: ElementNode): boolean => {
  const raw = (el as Readonly<Record<string, unknown>>).authored;
  if (
    Array.isArray(raw) &&
    raw.some(
      (mark) =>
        Boolean(mark) &&
        typeof mark === 'object' &&
        (mark as Readonly<Record<string, unknown>>).kind === 'delete'
    )
  ) {
    return true;
  }
  return false;
};

type RankedListNode = { element: ElementNode; rank: number };
type NumberedEntry = ListEntry<RankedListNode>;
type ListIndex = {
  entries: Map<ElementNode, NumberedEntry>;
  lanes: Map<string, ListLanes<RankedListNode>>;
  ranks: Map<Descendant, number>;
  flat: boolean;
  markers: Map<ElementNode, ResolvedListMarker>;
};
const listMarkerCache = new WeakMap<readonly Descendant[], ListIndex>();
const compareRank = (a: NumberedEntry, b: NumberedEntry) =>
  a.key.rank - b.key.rank;
const makeListEntry = (
  element: ElementNode,
  rank: number
): NumberedEntry | undefined => {
  const kind = normalizeElementListKind(element);
  if (!kind || isStruckListElement(element)) return undefined;
  return {
    key: { element, rank },
    ordinal: undefined,
    facts: {
      id: typeof element.listId === 'string' ? element.listId : '',
      level: Math.max(1, num(element.indent, 1)),
      levels: readListLevelsObj(element.listLevels),
      numbered: kind === 'numbered',
      restart: isSafeListOrdinal(element.listRestart)
        ? element.listRestart
        : undefined,
      start: isSafeListOrdinal(element.listStart)
        ? element.listStart
        : undefined,
      style: resolveExplicitListStyle(element),
    },
  };
};
const buildListIndex = (children: readonly Descendant[]): ListIndex => {
  countWork('list.full');
  const index: ListIndex = {
    entries: new Map(),
    lanes: new Map(),
    ranks: new Map(),
    flat: true,
    markers: new Map(),
  };
  const groups = new Map<string, NumberedEntry[]>();
  let rank = 0;
  const visit = (nodes: readonly Descendant[], nested: boolean) => {
    countWork('list.visited', nodes.length);
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      if (nested) index.flat = false;
      rank += 1;
      index.ranks.set(node, rank);
      const entry = makeListEntry(node, rank);
      if (entry) {
        index.entries.set(node, entry);
        const group = groups.get(entry.facts.id);
        if (group) group.push(entry);
        else groups.set(entry.facts.id, [entry]);
      }
      visit(node.children, true);
    }
  };
  visit(children, false);
  for (const [id, entries] of groups) {
    countAll(entries);
    index.lanes.set(id, createLanes(entries));
  }
  listMarkerCache.set(children, index);
  return index;
};

// A flat edit preserves the order of every sibling outside its replaced range.
// Allocate ranks in that gap and rebuild if two ranks can no longer be separated.
const advanceListIndex = (commit: Commit) => {
  const before = commit.before.children;
  const after = commit.after.children;
  const index = listMarkerCache.get(before);
  if (!index?.flat || before === after || listMarkerCache.has(after)) return;
  let from = Infinity;
  let to = 0;
  let delta = 0;
  for (const step of commit.steps) {
    if (step.kind === 'setSelection') continue;
    if (!('path' in step) || step.root) return;
    if (step.path.length === 0) {
      if (step.kind !== 'spliceChildren') return;
      from = Math.min(from, step.index);
      to = Math.max(to, step.index + step.removed.length - delta);
      delta += step.insert.length - step.removed.length;
    } else {
      from = Math.min(from, step.path[0]);
      to = Math.max(to, step.path[0] + 1 - delta);
      if (step.path.length === 1 && step.kind === 'splitNode') delta += 1;
      if (step.path.length === 1 && step.kind === 'joinNodes') return;
    }
  }
  if (
    !Number.isFinite(from) ||
    before.length + delta !== after.length ||
    to - from > 128
  ) {
    return;
  }
  const count = to + delta - from;
  const lower = index.ranks.get(before[from - 1]) ?? 0;
  const upper = index.ranks.get(before[to]) ?? lower + count + 1;
  const gap = (upper - lower) / (count + 1);
  if (
    lower + gap <= lower ||
    upper - gap >= upper ||
    after
      .slice(from, to + delta)
      .some((n) => !isElementNode(n) || n.children.some(isElementNode))
  ) {
    return;
  }
  const changes = new Map<
    string,
    { removed: Map<NumberedEntry, ListFacts>; placed: NumberedEntry[] }
  >();
  const group = (id: string) => {
    let change = changes.get(id);
    if (!change) {
      change = { removed: new Map(), placed: [] };
      changes.set(id, change);
    }
    return change;
  };
  const dirty = new Set<ElementNode>();
  listMarkerCache.delete(before);
  for (let i = from; i < to; i++) {
    const node = before[i];
    if (!isElementNode(node)) continue;
    index.ranks.delete(node);
    index.markers.delete(node);
    const entry = index.entries.get(node);
    if (entry) {
      group(entry.facts.id).removed.set(entry, entry.facts);
      index.entries.delete(node);
    }
  }
  for (let i = 0; i < count; i++) {
    const node = after[from + i];
    if (!isElementNode(node)) continue;
    const rank = lower + (i + 1) * gap;
    index.ranks.set(node, rank);
    const entry = makeListEntry(node, rank);
    if (entry) {
      group(entry.facts.id).placed.push(entry);
      index.entries.set(node, entry);
    }
  }
  for (const [id, { removed, placed }] of changes) {
    const lanes = changeLanes(
      index.lanes.get(id) ?? createLanes<RankedListNode>([]),
      removed,
      placed,
      compareRank,
      compareRank,
      (entry) => {
        index.markers.delete(entry.key.element);
        dirty.add(entry.key.element);
      }
    );
    if (lanes.size) index.lanes.set(id, lanes);
    else index.lanes.delete(id);
  }
  changedListMarkers.set(after, dirty);
  listMarkerCache.set(after, index);
};

const listMarkerSchemeCache = new WeakMap<
  object,
  DefaultListStyleScheme | undefined
>();

const readListMarker = (
  children: readonly Descendant[],
  node: ElementNode,
  defaultLevelStyles?: DefaultListStyleScheme
) => {
  const index = listMarkerCache.get(children) ?? buildListIndex(children);
  const normalizedScheme =
    defaultLevelStyles &&
    (defaultLevelStyles.bulleted?.length || defaultLevelStyles.numbered?.length)
      ? defaultLevelStyles
      : undefined;
  if (
    !listMarkerSchemeCache.has(index) ||
    listMarkerSchemeCache.get(index) !== normalizedScheme
  ) {
    index.markers.clear();
    listMarkerSchemeCache.set(index, normalizedScheme);
  }
  const cached = index.markers.get(node);
  if (cached) return cached;
  const kind = normalizeElementListKind(node);
  const entry = index.entries.get(node);
  if (!kind || (!entry && !index.ranks.has(node))) return undefined;
  const ancestors = new Map<
    number,
    { element: ElementNode; ordinal: number }
  >();
  if (
    entry &&
    (entry.facts.levels || entry.facts.style === 'decimal-outline')
  ) {
    const lanes = index.lanes.get(entry.facts.id);
    if (lanes) {
      for (const [level, parent] of readAncestorEntries(
        lanes,
        entry,
        compareRank
      )) {
        if (parent.ordinal !== undefined) {
          ancestors.set(level, {
            element: parent.key.element,
            ordinal: parent.ordinal,
          });
        }
      }
    }
  }
  const value = buildMarkerFromOrdinal(
    node,
    kind,
    entry?.ordinal,
    ancestors,
    normalizedScheme
  );
  index.markers.set(node, value);
  return value;
};
let parsedHtmlListIdSeq = 0;

type HtmlAstNode =
  | { readonly kind: 'text'; text: string }
  | {
      readonly attrs: Record<string, string>;
      children: HtmlAstNode[];
      readonly kind: 'element';
      readonly tag: string;
    };

const HTML_MARK_TAGS: Readonly<Record<string, string>> = {
  b: 'bold',
  code: 'code',
  em: 'italic',
  i: 'italic',
  mark: 'highlight',
  s: 'strikethrough',
  strong: 'bold',
  sub: 'subscript',
  sup: 'superscript',
  u: 'underline',
};

const parseHtmlToAst = (html: string): HtmlAstNode[] => {
  const root: HtmlAstNode & { kind: 'element' } = {
    attrs: {},
    children: [],
    kind: 'element',
    tag: '__root__',
  };
  const stack: Array<HtmlAstNode & { kind: 'element' }> = [root];

  scanHtmlTokens(html, {
    onTag: (tag, rawAttrs, isClose, isSelfClose) => {
      if (isClose) {
        for (let i = stack.length - 1; i >= 1; i -= 1) {
          if (stack[i].tag === tag) {
            stack.length = i;
            break;
          }
        }
        return;
      }
      if (
        (tag === 'p' && stack.at(-1)?.tag === 'p') ||
        (tag === 'li' && stack.at(-1)?.tag === 'li') ||
        ((tag === 'td' || tag === 'th') &&
          (stack.at(-1)?.tag === 'td' || stack.at(-1)?.tag === 'th')) ||
        (tag === 'tr' && stack.at(-1)?.tag === 'tr')
      ) {
        stack.pop();
      }
      const el: HtmlAstNode & { kind: 'element' } = {
        attrs: rawAttrs.length > 0 ? parseHtmlAttrs(rawAttrs) : {},
        children: [],
        kind: 'element',
        tag,
      };
      stack.at(-1)?.children.push(el);
      if (!isSelfClose && !VOID_HTML_TAGS.has(tag) && stack.length < 256) {
        stack.push(el);
      }
    },
    onText: (raw) => {
      const text = decodeHtmlEntities(raw);
      if (text.length === 0) return;
      stack.at(-1)?.children.push({ kind: 'text', text });
    },
    skipRawTags: AST_SKIP_RAW_TAGS,
    voidTags: VOID_HTML_TAGS,
  });

  return root.children;
};

const AST_SKIP_RAW_TAGS: ReadonlySet<string> = new Set(
  [...RAW_SKIP_HTML_TAGS].filter(
    (t) => !['iframe', 'math', 'noscript'].includes(t)
  )
);

const SAFE_HTML_LINK_TARGETS: ReadonlySet<string> = new Set([
  '_blank',
  '_parent',
  '_self',
  '_top',
]);

interface BaseHtmlCodecDescriptor {
  readonly __isMark?: boolean;
  readonly createsElement?: boolean;
  readonly prepareDocument?: unknown;
  readonly continuation?: (ctx: {
    block: ElementNode;
    preserve: (...keys: string[]) => void;
  }) => Record<string, unknown> | undefined;
  readonly __key?: string;
  readonly decode?: (ctx: Record<string, unknown>) => unknown;
  readonly deserialize?: (input: unknown, ctx?: unknown) => unknown;
  readonly match?:
    | ReadonlyArray<Record<string, unknown>>
    | Record<string, unknown>;
  readonly tag?: string;
}

const parseHtmlStyleDeclarations = (
  style: string | undefined
): Record<string, string> => {
  const map: Record<string, string> = {};
  if (!style) return map;
  for (const decl of style.split(';')) {
    const colon = decl.indexOf(':');
    if (colon <= 0) continue;
    const prop = decl.slice(0, colon).trim().toLowerCase();
    const val = decl.slice(colon + 1).trim();
    if (prop && val) map[prop] = val;
  }
  return map;
};

const parseCssPxNumber = (raw: string | undefined): number | undefined => {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  const pxMatch = /^(-?\d+(?:\.\d+)?)px$/i.exec(trimmed);
  if (pxMatch) {
    const n = Number(pxMatch[1]);
    return Number.isFinite(n) ? n : undefined;
  }
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
};

const parseCssWidthValue = (
  raw: string | undefined
): number | string | undefined => {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const px = parseCssPxNumber(trimmed);
  if (px !== undefined && px > 0) return px;
  if (/^\d+(?:\.\d+)?(?:%|em|rem|vw|vh)$/i.test(trimmed)) return trimmed;
  return undefined;
};

const parseSafePositiveNumber = (
  raw: string | undefined
): number | undefined => {
  if (!raw || !raw.trim()) return undefined;
  const n = Number(raw.trim());
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

const createSyntheticHtmlAstElement = (
  tag: string,
  attrs: Readonly<Record<string, string>>,
  styleMap: Readonly<Record<string, string>>
): Record<string, unknown> => {
  const styleProxy: Record<string, unknown> = {
    getPropertyValue: (prop: string) => styleMap[prop.toLowerCase()] ?? '',
  };
  for (const [k, v] of Object.entries(styleMap)) {
    styleProxy[k] = v;
    const camel = k.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
    styleProxy[camel] = v;
  }
  return {
    attributes: attrs,
    className: attrs.class ?? '',
    dataset: Object.fromEntries(
      Object.entries(attrs)
        .filter(([key]) => key.startsWith('data-'))
        .map(([key, v]) => [
          key
            .slice(5)
            .replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase()),
          v,
        ])
    ),
    getAttribute: (name: string) => {
      const lower = name.toLowerCase();
      return Object.hasOwn(attrs, lower) ? attrs[lower] : null;
    },
    hasAttribute: (name: string) => Object.hasOwn(attrs, name.toLowerCase()),
    nodeName: tag.toUpperCase(),
    style: styleProxy,
    tagName: tag.toUpperCase(),
  };
};

const matchesHtmlCodecRule = (
  rule: Record<string, unknown>,
  tag: string,
  attrs: Readonly<Record<string, string>>,
  styleMap: Readonly<Record<string, string>>
): boolean => {
  if (
    typeof rule.className === 'string' &&
    !attrs.class?.split(/\s+/).includes(rule.className)
  ) {
    return false;
  }
  if (typeof rule.tag === 'string' && rule.tag.toLowerCase() !== tag) {
    return false;
  }
  if (
    Array.isArray(rule.tags) &&
    !rule.tags.some((t) => typeof t === 'string' && t.toLowerCase() === tag)
  ) {
    return false;
  }
  if (
    Array.isArray(rule.nodeNames) &&
    !rule.nodeNames.some(
      (n) => typeof n === 'string' && n.toLowerCase() === tag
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
      const lower = attrKey.toLowerCase();
      const has = Object.hasOwn(attrs, lower);
      if (expected === true) {
        if (!has) return false;
      } else if (expected === false) {
        if (has) return false;
      } else if (typeof expected === 'string') {
        if (!has || attrs[lower] !== expected) return false;
      } else if (expected instanceof RegExp) {
        if (!has || !expected.test(attrs[lower])) return false;
      } else if (
        Array.isArray(expected) &&
        (!has || !expected.includes(attrs[lower]))
      ) {
        return false;
      }
    }
  }
  const styleRule = rule.styles ?? rule.style;
  if (styleRule && typeof styleRule === 'object' && !Array.isArray(styleRule)) {
    for (const [propKey, expected] of Object.entries(
      styleRule as Record<string, unknown>
    )) {
      const cssProp = propKey
        .replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)
        .toLowerCase();
      const val = styleMap[cssProp];
      if (expected === true) {
        if (!val) return false;
      } else if (expected === false) {
        if (val) return false;
      } else if (typeof expected === 'string') {
        if (val !== expected) return false;
      } else if (expected instanceof RegExp && (!val || !expected.test(val))) {
        return false;
      }
    }
  }
  if (Array.isArray(rule.classes) && rule.classes.length > 0) {
    const classSet = new Set((attrs.class ?? '').split(/\s+/).filter(Boolean));
    for (const cls of rule.classes) {
      if (typeof cls === 'string' && !classSet.has(cls)) return false;
    }
  }
  return true;
};

const matchesBaseHtmlCodec = (
  codec: BaseHtmlCodecDescriptor,
  tag: string,
  attrs: Readonly<Record<string, string>>,
  styleMap: Readonly<Record<string, string>>
): boolean => {
  if (Array.isArray(codec.match)) {
    return codec.match.some(
      (rule) =>
        Boolean(rule) &&
        typeof rule === 'object' &&
        matchesHtmlCodecRule(rule, tag, attrs, styleMap)
    );
  }
  if (codec.match && typeof codec.match === 'object') {
    return matchesHtmlCodecRule(
      codec.match as Record<string, unknown>,
      tag,
      attrs,
      styleMap
    );
  }
  if (typeof codec.tag === 'string') {
    return codec.tag.toLowerCase() === tag;
  }
  return false;
};

const sanitizeImageHtmlSrc = (raw: string | undefined): string | null => {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed) return null;
  return (
    sanitizeUrl(trimmed) ??
    (/^data:image\/(?:png|jpe?g|gif|webp|avif|bmp)(?:;[^,]*)?,/i.test(trimmed)
      ? trimmed
      : null)
  );
};

const findFirstAstElementByTag = (
  nodes: readonly HtmlAstNode[],
  tag: string
): (HtmlAstNode & { kind: 'element' }) | null => {
  for (const n of nodes) {
    if (n.kind !== 'element') continue;
    if (n.tag === tag) return n;
    const nested = findFirstAstElementByTag(n.children, tag);
    if (nested) return nested;
  }
  return null;
};

const collectAstElementsByTag = (
  nodes: readonly HtmlAstNode[],
  tag: string,
  out: Array<HtmlAstNode & { kind: 'element' }> = []
): Array<HtmlAstNode & { kind: 'element' }> => {
  for (const n of nodes) {
    if (n.kind !== 'element') continue;
    if (n.tag === tag) out.push(n);
    collectAstElementsByTag(n.children, tag, out);
  }
  return out;
};

const ensureTrailingCodeNewlines = (
  children: Descendant[],
  expectedTrailing: number
): Descendant[] => {
  if (expectedTrailing <= 0) return children;
  const fullText = children
    .map((c) => (isTextNode(c) ? c.text : getPlainText([c])))
    .join('');
  let actual = 0;
  for (let i = fullText.length - 1; i >= 0 && fullText[i] === '\n'; i -= 1) {
    actual += 1;
  }
  const missing = expectedTrailing - actual;
  if (missing <= 0) return children;
  const pad = '\n'.repeat(missing);
  const last = children.at(-1);
  if (last && isTextNode(last)) {
    const next = children.slice();
    next[next.length - 1] = { ...last, text: last.text + pad };
    return next;
  }
  return [...children, { text: pad }];
};

const isWhitespaceAst = (n: HtmlAstNode): boolean =>
  n.kind === 'text' && /^\s+$/.test(n.text);

const isTodoCheckboxAst = (n: HtmlAstNode): boolean => {
  if (n.kind !== 'element') return false;
  if (n.tag === 'button' && n.attrs.role === 'checkbox') return true;
  if (n.tag === 'input' && n.attrs.type === 'checkbox') return true;
  if (n.tag === 'div' || n.tag === 'span') {
    const nonWs = n.children.filter((c) => !isWhitespaceAst(c));
    return nonWs.length === 1 && isTodoCheckboxAst(nonWs[0]);
  }
  return false;
};

const parseSafeIntAttr = (raw: string | undefined): number | undefined => {
  if (raw === undefined || raw.trim() === '') return undefined;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : undefined;
};

type ListHtmlDiagnostic = {
  action: 'dropped' | 'replaced' | 'unwrapped';
  code: 'html-unsupported-content';
  kind: 'attribute' | 'element';
  message: string;
  severity: 'warning' | 'error';
  source: { kind: 'tree'; tag: string; attribute?: string };
};
const decodeListAwareHtml = (
  html: string,
  editor: Editor,
  parseOptions?: Record<string, unknown>,
  diagnostics: ListHtmlDiagnostic[] = []
): readonly Descendant[] => {
  const loss = (
    action: ListHtmlDiagnostic['action'],
    tag: string,
    message: string,
    attribute?: string
  ) => {
    diagnostics.push({
      action,
      code: 'html-unsupported-content',
      kind: attribute ? 'attribute' : 'element',
      message,
      severity:
        parseOptions?.lossPolicy === 'allow' ||
        (attribute && parseOptions?.lossPolicy !== 'reject')
          ? 'warning'
          : 'error',
      source: { kind: 'tree', tag, ...(attribute ? { attribute } : {}) },
    });
  };
  const listOptions = editor.kit.pluginsByKey.get('list')?.options ?? {};
  const listTargets = new Set(indentTargetTypes(listOptions));
  const indentOptions = editor.kit.pluginsByKey.get('indent')?.options ?? {};
  const continuationTargets = new Set(
    indentTargetTypes(indentOptions.targetPlugins ? indentOptions : listOptions)
  );
  if (!Array.isArray(listOptions.targetPlugins)) listTargets.add('image');

  const schemaNodes = editor.kit.schema.nodes;
  const useHeadingLevel = schemaNodes.has('heading') && !schemaNodes.has('h1');
  const useTableCell =
    (schemaNodes.has('tableCell') || schemaNodes.has('table')) &&
    !schemaNodes.has('td');
  const useTableRow =
    (schemaNodes.has('tableRow') || schemaNodes.has('table')) &&
    !schemaNodes.has('tr');
  const imageType = schemaNodes.has('img')
    ? 'img'
    : schemaNodes.has('image')
      ? 'image'
      : undefined;

  const adaptFallback = (nodes: readonly Descendant[]): Descendant[] =>
    nodes.flatMap<Descendant>((node) => {
      if (!isElementNode(node)) return node;
      if (node.type === 'img' && !imageType) return [];
      const children = adaptFallback(node.children);
      if (useHeadingLevel && /^h[1-6]$/.test(node.type)) {
        return {
          ...node,
          children,
          level: Number(node.type.slice(1)),
          type: 'heading',
        };
      }
      if (useTableCell && (node.type === 'td' || node.type === 'th')) {
        return {
          ...node,
          children,
          ...(node.type === 'th' ? { header: true } : {}),
          type: 'tableCell',
        };
      }
      if (useTableRow && node.type === 'tr') {
        return { ...node, children, type: 'tableRow' };
      }
      if (imageType === 'image' && node.type === 'img') {
        return { ...node, children, type: 'image' };
      }
      return children === node.children ? node : { ...node, children };
    });

  const htmlCodecs = editor.kit.codecs.get('html');
  const knownMarkKeys = new Set<string>(editor.kit.pluginsByKey.keys());
  const markCodecs: Array<readonly [string, BaseHtmlCodecDescriptor]> = [];
  const elementCodecs: Array<readonly [string, BaseHtmlCodecDescriptor]> = [];
  if (htmlCodecs) {
    for (const [k, raw] of htmlCodecs) {
      knownMarkKeys.add(k);
      if (!raw || typeof raw !== 'object') continue;
      const desc = raw as BaseHtmlCodecDescriptor;
      if (
        typeof desc.decode !== 'function' &&
        typeof desc.deserialize !== 'function'
      ) {
        continue;
      }
      if (desc.__isMark && !desc.createsElement) {
        markCodecs.push([desc.__key ?? k, desc]);
      } else {
        elementCodecs.push([desc.__key ?? k, desc]);
      }
    }
  }

  if (
    !html ||
    (!html.includes('<ul') &&
      !html.includes('<ol') &&
      !html.includes('<li') &&
      !html.includes('<table') &&
      !html.includes('data-editor-html-list-') &&
      !html.includes('data-editor-html-indent') &&
      !html.includes('data-editor-html-checked') &&
      !html.includes('data-editor-html-media-') &&
      !html.includes('data-editor-html-language') &&
      !html.includes('data-editor-html-code-trailing-newlines') &&
      !html.includes('data-indent') &&
      !html.includes('text-align') &&
      !html.includes('line-height') &&
      !html.includes('margin-') &&
      !html.includes('text-indent') &&
      !html.includes('editor-image') &&
      !html.includes('editor-media-embed') &&
      !html.includes('<colgroup') &&
      !html.includes('<figure'))
  ) {
    const editorPlugins = editor.kit.pluginsOrdered.map((entry) => {
      let pluginState: unknown;
      try {
        const pluginLookup = (
          editor as {
            readonly plugin?: (handle: unknown) => {
              readonly store?: { readonly get?: () => unknown };
            };
          }
        ).plugin;
        pluginState = pluginLookup?.(entry.handle)?.store?.get?.();
      } catch {
        pluginState = undefined;
      }
      return {
        handle: entry.handle,
        options: entry.options,
        ...(pluginState !== undefined ? { pluginState } : {}),
      };
    });
    const parsed = _parseHtmlWithCodecs(html, {
      ...parseOptions,
      plugins: editorPlugins,
    });
    if (parsed.ok) {
      return adaptFallback(parsed.document.children);
    }
    return adaptFallback(
      compileHtmlToNodes(html, { htmlCodecs, knownMarkKeys })
    );
  }

  const hasAlignPlugin =
    knownMarkKeys.has('textAlign') || knownMarkKeys.has('align');
  const hasLineHeightPlugin = knownMarkKeys.has('lineHeight');
  const hasIndentPlugin = knownMarkKeys.has('indent');
  const {
    offset: indentOffset,
    unit: indentUnit,
    indentMax,
  } = resolveIndentOptions(editor.kit.pluginsByKey.get('indent')?.options);
  const cssLength = (value?: string) => {
    const m = value?.trim().match(/^(-?\d*\.?\d+)(px|em|rem|pt|in|cm|mm)?$/i);
    if (!m) return 0;
    const px: Record<string, number> = {
      px: 1,
      em: 16,
      rem: 16,
      pt: 96 / 72,
      in: 96,
      cm: 96 / 2.54,
      mm: 96 / 25.4,
    };
    const amount =
      (Number(m[1]) * (px[m[2]?.toLowerCase() ?? 'px'] ?? 1)) /
      (px[indentUnit] ?? 1);
    return Number.isFinite(amount) ? amount : 0;
  };
  const validTextAligns = new Set([
    'center',
    'end',
    'justify',
    'left',
    'right',
    'start',
  ]);
  const extractBlockStyleProps = (
    el: HtmlAstNode & { kind: 'element' },
    includeIndent = true
  ): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    const styleMap = parseHtmlStyleDeclarations(el.attrs.style);
    if (hasAlignPlugin) {
      const rawAlign = styleMap['text-align']?.trim().toLowerCase();
      if (rawAlign && validTextAligns.has(rawAlign)) {
        out.textAlign = rawAlign;
      }
    }
    if (hasLineHeightPlugin) {
      const rawLh = styleMap['line-height']?.trim();
      if (rawLh && /^\d+(?:\.\d+)?$/.test(rawLh)) {
        const parsedLh = Number(rawLh);
        if (Number.isFinite(parsedLh) && parsedLh > 0) {
          out.lineHeight = parsedLh;
        }
      }
    }
    if (includeIndent && hasIndentPlugin) {
      const rtl = el.attrs.dir?.toLowerCase() === 'rtl';
      const margin =
        cssLength(styleMap['margin-inline-start']) ||
        cssLength(styleMap[rtl ? 'margin-right' : 'margin-left']);
      const end =
        cssLength(styleMap['margin-inline-end']) ||
        cssLength(styleMap[rtl ? 'margin-left' : 'margin-right']);
      const line = cssLength(styleMap['text-indent']);
      const start = Number(el.attrs['data-editor-html-indent-start']);
      const level =
        parseSafeIntAttr(
          el.attrs['data-editor-html-indent'] ?? el.attrs['data-indent']
        ) ?? Math.round(margin / indentOffset);
      if (Number.isFinite(start) && start > 0) out.indentStart = start;
      else if (Number.isSafeInteger(level) && level > 0 && indentMax > 0) {
        out.indent = Math.min(level, indentMax);
      }
      if (end > 0) out.indentEnd = end;
      if (line) out.firstLineIndent = line;
    }
    return out;
  };

  const ast = parseHtmlToAst(html);
  const preformatted = new WeakSet<HtmlAstNode>();
  const inheritStyles = (
    nodes: readonly HtmlAstNode[],
    dir?: string,
    pre = false
  ) => {
    for (const node of nodes) {
      if (node.kind === 'element') {
        if (dir && !node.attrs.dir) node.attrs.dir = dir;
        const space = parseHtmlStyleDeclarations(node.attrs.style)[
          'white-space'
        ];
        inheritStyles(
          node.children,
          node.attrs.dir,
          space ? space.startsWith('pre') : pre
        );
      } else if (pre) preformatted.add(node);
    }
  };
  inheritStyles(ast);
  const remappedListIds = new Map<string, string>();
  const resolveListId = (
    rawId: string | undefined,
    fallbackId: string
  ): string => {
    if (typeof rawId === 'string' && rawId.length > 0) {
      let mapped = remappedListIds.get(rawId);
      if (!mapped) {
        parsedHtmlListIdSeq += 1;
        mapped = `list_${parsedHtmlListIdSeq}`;
        remappedListIds.set(rawId, mapped);
      }
      return mapped;
    }
    return fallbackId;
  };

  const docs = /id=["']docs-internal-guid/i.test(html);
  const applyInlineStyleMarks = (
    base: Record<string, unknown>,
    style?: string,
    heading = 0
  ) =>
    htmlInlineMarks(
      base,
      'span',
      undefined,
      parseInlineCssDeclarations(style ?? '').styles,
      knownMarkKeys,
      { docs, heading, clipboard: true }
    ).marks;

  const decodeMatchedMarkCodecs = (
    n: HtmlAstNode & { kind: 'element' }
  ): Record<string, unknown> | null => {
    if (markCodecs.length === 0) return null;
    const styleMap = parseHtmlStyleDeclarations(n.attrs.style);
    let synthEl: Record<string, unknown> | null = null;
    let decodedMarks: Record<string, unknown> | null = null;
    for (const [markKey, codec] of markCodecs) {
      if (!matchesBaseHtmlCodec(codec, n.tag, n.attrs, styleMap)) continue;
      synthEl ??= createSyntheticHtmlAstElement(n.tag, n.attrs, styleMap);
      let decoded: unknown;
      try {
        decoded = codec.decode
          ? codec.decode({
              element: synthEl,
              html,
              tag: n.tag,
              preserve: () => undefined,
            })
          : codec.deserialize?.(synthEl, { html, tag: n.tag });
      } catch {
        decoded = undefined;
      }
      if (decoded !== undefined && decoded !== null && decoded !== false) {
        decodedMarks ??= {};
        decodedMarks[markKey] = decoded;
      }
    }
    return decodedMarks;
  };

  const matchesAnyMarkCodec = (
    n: HtmlAstNode & { kind: 'element' }
  ): boolean => {
    if (markCodecs.length === 0) return false;
    const styleMap = parseHtmlStyleDeclarations(n.attrs.style);
    return markCodecs.some(([, codec]) =>
      matchesBaseHtmlCodec(codec, n.tag, n.attrs, styleMap)
    );
  };

  const decodeInline = (
    nodes: readonly HtmlAstNode[],
    marks: Record<string, unknown>,
    inCodeBlock = false,
    heading = 0
  ): Descendant[] => {
    const out: Descendant[] = [];
    for (const n of nodes) {
      if (n.kind === 'text') {
        const text =
          inCodeBlock || preformatted.has(n)
            ? n.text
            : n.text.replace(/[ \t\r\n]+/g, ' ');
        if (text.length > 0) out.push({ ...marks, text });
        continue;
      }
      if (isTodoCheckboxAst(n)) continue;
      if (n.tag === 'iframe') continue;
      if (n.tag === 'br') {
        out.push({ ...marks, text: '\n' });
        continue;
      }
      const codecMarks = decodeMatchedMarkCodecs(n);
      if (codecMarks) {
        const nextMarks =
          n.tag === 'span'
            ? applyInlineStyleMarks({ ...marks, ...codecMarks }, n.attrs.style)
            : { ...marks, ...codecMarks };
        out.push(...decodeInline(n.children, nextMarks, inCodeBlock));
        continue;
      }
      if (n.tag === 'a') {
        const href = n.attrs.href ? sanitizeUrl(n.attrs.href) : null;
        const safeTarget =
          typeof n.attrs.target === 'string' &&
          SAFE_HTML_LINK_TARGETS.has(n.attrs.target)
            ? n.attrs.target
            : undefined;
        const inner = decodeInline(n.children, marks, inCodeBlock);
        out.push({
          children: inner.length > 0 ? inner : [{ text: '' }],
          ...(safeTarget ? { target: safeTarget } : {}),
          type: 'link',
          ...(href ? { url: href } : {}),
        });
        continue;
      }
      if (n.tag === 'code' && inCodeBlock) {
        out.push(...decodeInline(n.children, marks, true));
        continue;
      }
      if (Object.hasOwn(HTML_MARK_TAGS, n.tag)) {
        const m = HTML_MARK_TAGS[n.tag];
        const nextMarks =
          n.tag === 'b' &&
          n.attrs.style &&
          /font-weight\s*:\s*(?:normal|[1-4]\d\d)\b/i.test(n.attrs.style)
            ? marks
            : { ...marks, [m]: true as const };
        out.push(...decodeInline(n.children, nextMarks, inCodeBlock));
        continue;
      }
      if (n.tag === 'span') {
        const extra = applyInlineStyleMarks(marks, n.attrs.style, heading);
        out.push(...decodeInline(n.children, extra, inCodeBlock));
        continue;
      }
      if (n.tag === 'img') {
        if (!imageType) continue;
        const src = sanitizeImageHtmlSrc(n.attrs.src);
        if (src) {
          const widthNum = parseSafePositiveNumber(n.attrs.width);
          const heightNum = parseSafePositiveNumber(n.attrs.height);
          out.push({
            ...(n.attrs.alt ? { alt: n.attrs.alt } : {}),
            children: [{ text: '' }],
            ...(heightNum !== undefined ? { height: heightNum } : {}),
            type: imageType,
            url: src,
            ...(widthNum !== undefined ? { width: widthNum } : {}),
          });
        }
        continue;
      }
      out.push(...decodeInline(n.children, marks, inCodeBlock));
    }
    const merged: Descendant[] = [];
    for (const leaf of out) {
      const prev = merged.at(-1);
      if (
        prev &&
        isTextNode(prev) &&
        isTextNode(leaf) &&
        sameValue({ ...prev, text: '' }, { ...leaf, text: '' })
      ) {
        merged[merged.length - 1] = { ...prev, text: prev.text + leaf.text };
      } else merged.push(leaf);
    }
    return merged;
  };

  const extractListProps = (
    listEl: HtmlAstNode & { kind: 'element' },
    liEl: HtmlAstNode & { kind: 'element' },
    depth: number,
    isFirstInList: boolean,
    containerFallbackId: string
  ): Record<string, unknown> => {
    const rawListId =
      liEl.attrs['data-editor-html-list-id'] ||
      listEl.attrs['data-editor-html-list-id'] ||
      undefined;
    const listId = resolveListId(rawListId, containerFallbackId);
    const hasEditorMarkers =
      Object.hasOwn(listEl.attrs, 'data-editor-html-list-id') ||
      Object.hasOwn(liEl.attrs, 'data-editor-html-list-id') ||
      Object.hasOwn(liEl.attrs, 'data-editor-html-list-type') ||
      Object.hasOwn(liEl.attrs, 'data-editor-html-checked') ||
      Object.hasOwn(liEl.attrs, 'data-editor-html-indent');

    if (!knownMarkKeys.has('list')) return extractBlockStyleProps(liEl);
    const rawChecked =
      liEl.attrs['data-editor-html-checked'] ?? liEl.attrs['data-checked'];
    const checked =
      rawChecked === 'true' ? true : rawChecked === 'false' ? false : undefined;
    const rawListType = liEl.attrs['data-editor-html-list-type'];
    const listType: 'bulleted' | 'numbered' | 'task' =
      rawListType === 'bulleted' ||
      rawListType === 'numbered' ||
      rawListType === 'task'
        ? rawListType
        : checked !== undefined
          ? 'task'
          : listEl.tag === 'ol'
            ? 'numbered'
            : 'bulleted';
    const ariaLevel = !hasEditorMarkers
      ? parseSafeIntAttr(liEl.attrs['aria-level'])
      : undefined;
    const parsedIndent =
      ariaLevel !== undefined && ariaLevel > 0
        ? ariaLevel
        : (parseSafeIntAttr(liEl.attrs['data-editor-html-indent']) ??
          Number(extractBlockStyleProps(liEl).indent));
    const indent = parsedIndent > 0 ? parsedIndent : depth;
    const explicitStart = parseSafeIntAttr(
      liEl.attrs['data-editor-html-list-start']
    );
    const olStart =
      !rawListId && isFirstInList && listEl.tag === 'ol'
        ? parseSafeIntAttr(listEl.attrs.start)
        : undefined;
    const listStart = explicitStart ?? (olStart !== 1 ? olStart : undefined);
    const listRestart = parseSafeIntAttr(
      liEl.attrs['data-editor-html-list-restart']
    );
    const rawLevels =
      liEl.attrs['data-editor-html-list-levels'] ??
      (listEl.attrs['data-editor-html-list-id'] === rawListId
        ? listEl.attrs['data-editor-html-list-levels']
        : undefined);
    let listLevels: ResolvedListLevels | undefined;
    if (rawLevels) {
      try {
        const parsed = JSON.parse(rawLevels);
        if (isPlainListLevels(parsed)) listLevels = parsed;
      } catch {
        // Ignore invalid listLevels JSON
      }
    }
    const rawStyleAttr = liEl.attrs['data-editor-html-list-style'];
    const liStyleMap = parseHtmlStyleDeclarations(liEl.attrs.style);
    const cssListStyle =
      !hasEditorMarkers && !rawStyleAttr
        ? (
            liStyleMap['list-style-type'] ??
            parseHtmlStyleDeclarations(listEl.attrs.style)['list-style-type']
          )
            ?.trim()
            .toLowerCase()
        : undefined;
    const normalizedCssListStyle =
      cssListStyle &&
      cssListStyle !== 'none' &&
      !(listType === 'bulleted' && cssListStyle === 'disc') &&
      !(listType === 'numbered' && cssListStyle === 'decimal')
        ? cssListStyle
        : undefined;
    const listStyle =
      listType !== 'task'
        ? typeof rawStyleAttr === 'string' && rawStyleAttr.length > 0
          ? rawStyleAttr
          : normalizedCssListStyle
        : rawStyleAttr === 'no-strikethrough'
          ? rawStyleAttr
          : undefined;

    return {
      ...(checked !== undefined ? { checked } : {}),
      indent,
      listId,
      ...(listLevels !== undefined ? { listLevels } : {}),
      ...(listRestart !== undefined ? { listRestart } : {}),
      ...(listStart !== undefined ? { listStart } : {}),
      ...(listStyle !== undefined ? { listStyle } : {}),
      listType,
    };
  };

  const extractBlockListProps = (
    el: HtmlAstNode & { kind: 'element' }
  ): Record<string, unknown> | null => {
    const hasListMarkerAttr =
      Object.hasOwn(el.attrs, 'data-editor-html-list-type') ||
      Object.hasOwn(el.attrs, 'data-editor-html-checked') ||
      Object.hasOwn(el.attrs, 'data-editor-html-indent') ||
      Object.hasOwn(el.attrs, 'data-editor-html-list-id') ||
      Object.hasOwn(el.attrs, 'data-editor-html-list-style') ||
      Object.hasOwn(el.attrs, 'data-editor-html-list-start') ||
      Object.hasOwn(el.attrs, 'data-editor-html-list-restart') ||
      Object.hasOwn(el.attrs, 'data-editor-html-list-levels');
    if (!hasListMarkerAttr) return null;

    const rawChecked = el.attrs['data-editor-html-checked'];
    const checked =
      rawChecked === 'true' ? true : rawChecked === 'false' ? false : undefined;
    const rawListType = el.attrs['data-editor-html-list-type'];
    const listType: 'bulleted' | 'numbered' | 'task' | undefined =
      rawListType === 'bulleted' ||
      rawListType === 'numbered' ||
      rawListType === 'task'
        ? rawListType
        : checked !== undefined
          ? 'task'
          : undefined;
    const parsedIndent = parseSafeIntAttr(el.attrs['data-editor-html-indent']);
    const indent =
      parsedIndent !== undefined && parsedIndent > 0
        ? parsedIndent
        : listType !== undefined
          ? 1
          : undefined;
    const rawListId = el.attrs['data-editor-html-list-id'];
    let listId: string | undefined;
    if (typeof rawListId === 'string' && rawListId.length > 0) {
      parsedHtmlListIdSeq += 1;
      listId = resolveListId(rawListId, `list_${parsedHtmlListIdSeq}`);
    }
    const listStart = parseSafeIntAttr(el.attrs['data-editor-html-list-start']);
    const listRestart = parseSafeIntAttr(
      el.attrs['data-editor-html-list-restart']
    );
    const rawLevels = el.attrs['data-editor-html-list-levels'];
    let listLevels: ResolvedListLevels | undefined;
    if (rawLevels) {
      try {
        const parsed = JSON.parse(rawLevels);
        if (isPlainListLevels(parsed)) listLevels = parsed;
      } catch {
        // Ignore invalid listLevels JSON
      }
    }
    const rawStyleAttr = el.attrs['data-editor-html-list-style'];
    const listStyle =
      listType !== 'task' &&
      typeof rawStyleAttr === 'string' &&
      rawStyleAttr.length > 0
        ? rawStyleAttr
        : undefined;

    const out: Record<string, unknown> = {
      ...(checked !== undefined ? { checked } : {}),
      ...(indent !== undefined ? { indent } : {}),
      ...(listId !== undefined ? { listId } : {}),
      ...(listLevels !== undefined ? { listLevels } : {}),
      ...(listRestart !== undefined ? { listRestart } : {}),
      ...(listStart !== undefined ? { listStart } : {}),
      ...(listStyle !== undefined ? { listStyle } : {}),
      ...(listType !== undefined ? { listType } : {}),
    };
    return Object.keys(out).length > 0 ? out : null;
  };

  const decodeFigureBlock = (
    node: HtmlAstNode & { kind: 'element' }
  ): ElementNode | null => {
    const classSet = new Set(
      (node.attrs.class ?? '').split(/\s+/).filter(Boolean)
    );
    const figStyle = parseHtmlStyleDeclarations(node.attrs.style);
    const figWidth = parseCssWidthValue(figStyle.width);
    const captionEl = findFirstAstElementByTag(node.children, 'figcaption');
    const captionChildren = captionEl
      ? decodeInline(captionEl.children, {})
      : [];
    if (imageType && classSet.has('editor-image')) {
      const imgEl = findFirstAstElementByTag(node.children, 'img');
      const src = sanitizeImageHtmlSrc(imgEl?.attrs.src);
      if (src && imgEl) {
        const naturalWidth = parseSafePositiveNumber(imgEl.attrs.width);
        const naturalHeight = parseSafePositiveNumber(imgEl.attrs.height);
        return {
          ...(imgEl.attrs.alt ? { alt: imgEl.attrs.alt } : {}),
          children:
            captionChildren.length > 0 ? captionChildren : [{ text: '' }],
          ...(naturalHeight !== undefined ? { naturalHeight } : {}),
          ...(naturalWidth !== undefined ? { naturalWidth } : {}),
          type: imageType,
          url: src,
          ...(figWidth !== undefined ? { width: figWidth } : {}),
        };
      }
    }
    if (classSet.has('editor-media-embed')) {
      const iframeEl = findFirstAstElementByTag(node.children, 'iframe');
      const src = iframeEl?.attrs.src ? sanitizeUrl(iframeEl.attrs.src) : null;
      if (src) {
        const provider = node.attrs['data-editor-html-media-provider'];
        const rawSourceUrl = node.attrs['data-editor-html-media-source-url'];
        const sourceUrl = rawSourceUrl ? sanitizeUrl(rawSourceUrl) : null;
        return {
          children:
            captionChildren.length > 0 ? captionChildren : [{ text: '' }],
          ...(provider ? { provider } : {}),
          ...(sourceUrl ? { sourceUrl } : {}),
          type: 'mediaEmbed',
          url: src,
          ...(figWidth !== undefined ? { width: figWidth } : {}),
        };
      }
    }
    return null;
  };

  const findSingleListWrapper = (
    nodes: readonly HtmlAstNode[]
  ): (HtmlAstNode & { kind: 'element' }) | null => {
    const nonWs = nodes.filter((c) => !isWhitespaceAst(c));
    if (nonWs.length !== 1) return null;
    const only = nonWs[0];
    if (only.kind !== 'element') return null;
    if (only.tag === 'ul' || only.tag === 'ol') return only;
    if (only.tag === 'code') return findSingleListWrapper(only.children);
    return null;
  };

  const isBlockDecodedChild = (child: Descendant): child is ElementNode =>
    isElementNode(child) && child.type !== 'link' && child.type !== 'a';

  const splitInlineIntoBlocks = (
    children: readonly Descendant[],
    baseType = 'paragraph',
    firstBlockProps?: Record<string, unknown> | null,
    emitEmptyParagraph = false,
    preserveSpaces = false
  ): ElementNode[] => {
    const hasBlock = children.some(isBlockDecodedChild);
    if (!hasBlock) {
      if (children.length === 0 && !emitEmptyParagraph) return [];
      return [
        {
          ...firstBlockProps,
          children: children.length > 0 ? [...children] : [{ text: '' }],
          type: baseType,
        },
      ];
    }
    const blocks: ElementNode[] = [];
    let inlineRun: Descendant[] = [];
    let appliedFirstProps = false;
    const attachFirstProps = (el: ElementNode): ElementNode => {
      if (appliedFirstProps || !firstBlockProps) return el;
      appliedFirstProps = true;
      return { ...el, ...firstBlockProps };
    };
    const flushRun = () => {
      if (inlineRun.length === 0) return;
      const nonWs = inlineRun.some(
        (n) => !(isTextNode(n) && /^\s+$/.test(n.text))
      );
      if (nonWs || preserveSpaces) {
        blocks.push(
          attachFirstProps({
            children: inlineRun,
            type: blocks.length === 0 ? baseType : 'paragraph',
          })
        );
      }
      inlineRun = [];
    };
    for (const child of children) {
      if (isBlockDecodedChild(child)) {
        flushRun();
        blocks.push(attachFirstProps(child));
      } else {
        if (
          !preserveSpaces &&
          blocks.length &&
          !inlineRun.length &&
          isTextNode(child) &&
          !child.text.trim()
        ) {
          continue;
        }
        inlineRun.push(child);
      }
    }
    flushRun();
    return blocks;
  };

  const isInlineAstElement = (n: HtmlAstNode & { kind: 'element' }): boolean =>
    Object.hasOwn(HTML_MARK_TAGS, n.tag) ||
    ['ruby', 'rt', 'rp', 'slot', 'datalist', 'noscript', 'span'].includes(
      n.tag
    ) ||
    n.tag === 'a' ||
    n.tag === 'br' ||
    n.tag === 'img' ||
    matchesAnyMarkCodec(n);

  const hasBlockDescendant = (node: HtmlAstNode): boolean => {
    if (node.kind !== 'element') return false;
    for (const child of node.children) {
      if (child.kind !== 'element') continue;
      if (!isInlineAstElement(child)) return true;
      if (hasBlockDescendant(child)) return true;
    }
    return false;
  };

  const withMarks = (
    block: ElementNode,
    marks: Record<string, unknown>
  ): ElementNode =>
    Object.keys(marks).length
      ? {
          ...block,
          children: block.children.map((c) =>
            isTextNode(c) ? { ...marks, ...c } : withMarks(c, marks)
          ),
        }
      : block;
  const decodeListContainer = (
    listEl: HtmlAstNode & { kind: 'element' },
    depth: number,
    hostBase?: {
      readonly extra?: Record<string, unknown>;
      readonly inCodeBlock?: boolean;
      readonly type: string;
    },
    inheritedListId?: string
  ): ElementNode[] => {
    const out: ElementNode[] = [];
    let containerFallbackId = inheritedListId;
    if (!containerFallbackId) {
      parsedHtmlListIdSeq += 1;
      containerFallbackId = `list_${parsedHtmlListIdSeq}`;
    }
    let liIndex = 0;
    const listChildren: readonly HtmlAstNode[] = listEl.children.some(
      (c) => c.kind === 'element' && ['li', 'ul', 'ol'].includes(c.tag)
    )
      ? listEl.children
      : [{ ...listEl, tag: 'li' }];
    for (const child of listChildren) {
      if (child.kind !== 'element') continue;
      if (child.tag === 'ul' || child.tag === 'ol') {
        out.push(
          ...decodeListContainer(
            child,
            depth + 1,
            hostBase,
            containerFallbackId
          )
        );
        continue;
      }
      if (child.tag !== 'li') continue;
      const liEl = child;
      const lead = liEl.children.find(
        (c) => c.kind === 'element' || c.text.trim()
      );
      const control =
        lead?.kind === 'element' && lead.tag === 'label'
          ? lead.children[0]
          : lead;
      if (
        control?.kind === 'element' &&
        (control.attrs.type === 'checkbox' ||
          control.attrs.class?.split(' ').includes('checkbox'))
      ) {
        liEl.attrs['data-checked'] = String(
          Object.hasOwn(control.attrs, 'checked') ||
            Boolean(control.attrs.class?.includes('checkbox-on'))
        );
        if (lead?.kind === 'element' && lead.tag === 'label') {
          lead.children = lead.children.slice(1);
        } else liEl.children = liEl.children.filter((c) => c !== control);
        const first =
          lead?.kind === 'element' && lead.tag === 'label'
            ? lead.children[0]
            : liEl.children[0];
        if (first?.kind === 'text') first.text = first.text.trimStart();
      }
      const text =
        lead?.kind === 'element' && lead.tag === 'p' ? lead.children[0] : lead;
      if (
        listEl.tag === 'ul' &&
        text?.kind === 'text' &&
        /^\s*\[[ xX]\](?:\s+|$)/.test(text.text)
      ) {
        liEl.attrs['data-checked'] = String(/^\s*\[[xX]\]/.test(text.text));
        text.text = text.text.replace(/^\s*\[[ xX]\](?:\s+|$)/, '');
      }
      const isFirstInList = liIndex === 0;
      liIndex += 1;
      const listProps = extractListProps(
        listEl,
        liEl,
        depth,
        isFirstInList,
        containerFallbackId
      );
      const liStyleProps = extractBlockStyleProps(liEl, false);
      const liIndent =
        typeof listProps.indent === 'number' && listProps.indent > 0
          ? listProps.indent
          : depth;
      const nestedListId =
        typeof listProps.listId === 'string' && listProps.listId.length > 0
          ? listProps.listId
          : containerFallbackId;
      if (hostBase) {
        const inlineNodes: HtmlAstNode[] = [];
        const nestedLists: Array<HtmlAstNode & { kind: 'element' }> = [];
        for (const ch of liEl.children) {
          if (ch.kind === 'element' && (ch.tag === 'ul' || ch.tag === 'ol')) {
            nestedLists.push(ch);
          } else {
            inlineNodes.push(ch);
          }
        }
        const children = decodeInline(
          inlineNodes,
          {},
          hostBase.inCodeBlock === true,
          Number(hostBase.extra?.level) || 0
        );
        out.push({
          ...hostBase.extra,
          ...liStyleProps,
          ...listProps,
          children: children.length > 0 ? children : [{ text: '' }],
          type: hostBase.type,
        });
        for (const nested of nestedLists) {
          out.push(
            ...decodeListContainer(
              nested,
              liIndent + 1,
              undefined,
              nestedListId
            )
          );
        }
        continue;
      }

      const hasBlockChildren = liEl.children.some(
        (ch) =>
          ch.kind === 'element' &&
          ch.tag !== 'ul' &&
          ch.tag !== 'ol' &&
          (!isInlineAstElement(ch) || hasBlockDescendant(ch))
      );
      const entries: Array<
        | { readonly block: ElementNode; readonly kind: 'direct' }
        | { readonly blocks: readonly ElementNode[]; readonly kind: 'nested' }
      > = [];
      let inlineRun: HtmlAstNode[] = [];
      const flushLiInline = () => {
        if (inlineRun.length === 0) return;
        const ignorable = (n: HtmlAstNode | undefined) =>
          n && isWhitespaceAst(n) && !preformatted.has(n);
        while (inlineRun.length && ignorable(inlineRun.at(-1))) {
          inlineRun.pop();
        }
        if (inlineRun.length) {
          const first = inlineRun[0];
          if (first.kind === 'text' && !preformatted.has(first)) {
            first.text = first.text.trimStart();
          }
          const decoded = decodeInline(inlineRun, {});
          for (const blk of splitInlineIntoBlocks(decoded, 'paragraph')) {
            entries.push({ block: blk, kind: 'direct' });
          }
        }
        inlineRun = [];
      };

      for (const ch of liEl.children) {
        if (ch.kind === 'element' && (ch.tag === 'ul' || ch.tag === 'ol')) {
          flushLiInline();
          entries.push({
            blocks: decodeListContainer(
              ch,
              liIndent + 1,
              undefined,
              nestedListId
            ),
            kind: 'nested',
          });
          continue;
        }
        if (
          ch.kind === 'element' &&
          ch.tag === 'br' &&
          ch.attrs.class === 'Apple-interchange-newline'
        ) {
          continue;
        }
        if (
          !inlineRun.length &&
          hasBlockChildren &&
          ch.kind === 'element' &&
          ch.tag === 'br'
        ) {
          flushLiInline();
          entries.push({
            block: { children: [{ text: '' }], type: 'paragraph' },
            kind: 'direct',
          });
          continue;
        }
        if (
          ch.kind === 'element' &&
          (!isInlineAstElement(ch) || hasBlockDescendant(ch))
        ) {
          flushLiInline();
          const wrapped = findSingleListWrapper(ch.children);
          if (
            wrapped &&
            !schemaNodes.has(ch.tag) &&
            !['blockquote', 'pre', 'p'].includes(ch.tag)
          ) {
            entries.push({
              kind: 'nested',
              blocks: decodeListContainer(
                wrapped,
                liIndent + 1,
                undefined,
                nestedListId
              ),
            });
            continue;
          }
          const decoded = decodeBlocks([ch]);
          const marks = decodeMatchedMarkCodecs(ch);
          for (const d of decoded) {
            if (isElementNode(d)) {
              const block = editor.read.schema.isInline(d.type)
                ? {
                    type: 'paragraph',
                    children: [{ text: '' }, d, { text: '' }],
                  }
                : d;
              entries.push({
                block: marks ? withMarks(block, marks) : block,
                kind: 'direct',
              });
            }
          }
          continue;
        }
        inlineRun.push(ch);
      }
      flushLiInline();

      let emittedFirstDirect = false;
      const directCount = entries.filter((e) => e.kind === 'direct').length;
      if (directCount === 0) {
        out.push({
          ...liStyleProps,
          ...listProps,
          children: [{ text: '' }],
          type: 'paragraph',
        });
        emittedFirstDirect = true;
      }
      for (const entry of entries) {
        if (entry.kind === 'nested') {
          out.push(...entry.blocks);
          continue;
        }
        let block = withMarks(
          entry.block,
          applyInlineStyleMarks({}, liEl.attrs.style)
        );
        if (!emittedFirstDirect) {
          emittedFirstDirect = true;
          if (!listTargets.has(block.type)) {
            if (block.type === 'heading' && listTargets.has('paragraph')) {
              loss(
                'replaced',
                `h${num(block.level, 1)}`,
                'The list cannot hold a heading. Its text was preserved in a paragraph.'
              );
              block = { type: 'paragraph', children: block.children };
            } else {
              if (block.type !== 'details' || listEl.attrs.class !== 'toggle') {
                loss(
                  'unwrapped',
                  'li',
                  `The list cannot hold "${block.type}". Its content was unwrapped.`
                );
              }
              out.push(block);
              continue;
            }
          }
          const props = { ...listProps };
          if (!continuationTargets.has(block.type)) delete props.indent;
          out.push({ ...liStyleProps, ...block, ...props });
          continue;
        }
        const accepts = continuationTargets.has(block.type);
        if (!accepts) {
          for (const key of Object.keys(liStyleProps)) {
            loss('dropped', 'li', `Omitted "${key}" on "${block.type}".`, key);
          }
          out.push(block);
          continue;
        }
        if (!Number.isSafeInteger(liIndent + 1)) {
          loss(
            'dropped',
            'li',
            'List continuation indent exceeds the supported range.',
            'indent'
          );
          out.push(block);
          continue;
        }
        out.push({
          ...liStyleProps,
          ...block,
          indent: Math.max(liIndent + 1, num(block.indent)),
        });
      }
    }
    return out;
  };

  const decodeBlocks = (nodes: readonly HtmlAstNode[]): Descendant[] => {
    const out: Descendant[] = [];
    let inlineRun: HtmlAstNode[] = [];
    const flushInline = () => {
      if (inlineRun.length === 0) return;
      if (!inlineRun.every(isWhitespaceAst)) {
        const decoded = decodeInline(inlineRun, {});
        if (decoded.length > 0) {
          out.push({ children: decoded, type: 'paragraph' });
        }
      }
      inlineRun = [];
    };

    for (const node of nodes) {
      if (node.kind === 'text') {
        inlineRun.push(node);
        continue;
      }
      const { tag } = node;
      if (
        (Object.hasOwn(HTML_MARK_TAGS, tag) ||
          tag === 'span' ||
          tag === 'a' ||
          tag === 'br' ||
          matchesAnyMarkCodec(node)) &&
        !hasBlockDescendant(node)
      ) {
        inlineRun.push(node);
        continue;
      }
      flushInline();

      if (tag === 'colgroup' || tag === 'col') {
        continue;
      }

      const blockListProps =
        tag !== 'ul' && tag !== 'ol' && tag !== 'li'
          ? extractBlockListProps(node)
          : null;

      if (elementCodecs.length > 0) {
        const styleMap = parseHtmlStyleDeclarations(node.attrs.style);
        let synthEl: Record<string, unknown> | null = null;
        let handledByCodec = false;
        for (const [elType, codec] of elementCodecs) {
          if (!matchesBaseHtmlCodec(codec, tag, node.attrs, styleMap)) continue;
          synthEl ??= createSyntheticHtmlAstElement(tag, node.attrs, styleMap);
          let decoded: unknown;
          const claimed = new Set<string>();
          const preserve = (...keys: string[]) => {
            for (const key of keys) claimed.add(key);
          };
          try {
            decoded = codec.decode
              ? codec.decode({ element: synthEl, html, tag, preserve })
              : codec.deserialize?.(synthEl, { html, tag });
          } catch {
            decoded = undefined;
          }
          if (
            decoded &&
            typeof decoded === 'object' &&
            !Array.isArray(decoded)
          ) {
            const decodedRec = decoded as Record<string, unknown>;
            if (codec.createsElement) {
              const props = extractBlockStyleProps(node);
              if (props.indent) claimed.add('data-editor-html-indent');
              const blocks = decodeBlocks(node.children).filter(isElementNode);
              const first = blocks[0];
              const useFirst =
                !Array.isArray(decodedRec.children) &&
                first?.type === 'paragraph' &&
                !Object.keys(decodedRec).some((key) =>
                  Object.hasOwn(first, key)
                );
              const children = Array.isArray(decodedRec.children)
                ? decodedRec.children
                : useFirst
                  ? first.children
                  : [{ text: '' }];
              out.push({
                ...(useFirst ? first : {}),
                ...props,
                ...decodedRec,
                type: 'paragraph',
                children,
              });
              for (const block of blocks.slice(useFirst ? 1 : 0)) {
                const continuationClaims = new Set<string>();
                const extra = codec.continuation?.({
                  block,
                  preserve: (...keys) => {
                    for (const key of keys) continuationClaims.add(key);
                  },
                });
                if (extra && continuationTargets.has(block.type)) {
                  preserve(...continuationClaims);
                  out.push({ ...extra, ...block });
                } else out.push(block);
              }
              for (const key of Object.keys(node.attrs)) {
                if (key.startsWith('data-editor-html-') && !claimed.has(key)) {
                  loss(
                    'dropped',
                    tag,
                    `No HTML mapping represents attribute "${key}" on <${tag}>; it was omitted.`,
                    key
                  );
                }
              }
              handledByCodec = true;
              break;
            }
            const innerChildren = Array.isArray(decodedRec.children)
              ? (decodedRec.children as Descendant[])
              : hasBlockDescendant(node)
                ? decodeBlocks(node.children)
                : decodeInline(node.children, {});
            out.push({
              ...decodedRec,
              ...blockListProps,
              children:
                innerChildren.length > 0 ? innerChildren : [{ text: '' }],
              type:
                typeof decodedRec.type === 'string' &&
                decodedRec.type.length > 0
                  ? decodedRec.type
                  : elType,
            });
            handledByCodec = true;
            break;
          }
        }
        if (handledByCodec) continue;
      }

      if (tag === 'audio' && schemaNodes.has('audio')) {
        const url = sanitizeUrl(node.attrs.src ?? '');
        if (url) out.push({ type: 'audio', url, children: [{ text: '' }] });
        continue;
      }
      if (tag === 'details' && schemaNodes.has('details')) {
        const summary = node.children.find(
          (c) => c.kind === 'element' && c.tag === 'summary'
        );
        const title =
          summary?.kind === 'element' ? decodeInline(summary.children, {}) : [];
        out.push({
          type: 'details',
          children: [
            {
              type: 'summary',
              children: title.length ? title : [{ text: '' }],
            },
            ...decodeBlocks(node.children.filter((c) => c !== summary)),
          ],
        });
        continue;
      }
      if (tag === 'figure') {
        const decodedFigure = decodeFigureBlock(node);
        if (decodedFigure) {
          out.push({
            ...decodedFigure,
            ...blockListProps,
          });
          continue;
        }
      }

      if (tag === 'iframe') {
        const src = node.attrs.src ? sanitizeUrl(node.attrs.src) : null;
        if (src) {
          out.push({
            ...blockListProps,
            children: [{ text: '' }],
            type: 'mediaEmbed',
            url: src,
          });
        }
        continue;
      }

      if (tag === 'li') {
        const style = parseHtmlStyleDeclarations(node.attrs.style)[
          'list-style-type'
        ];
        out.push(
          ...decodeListContainer(
            {
              kind: 'element',
              attrs: {},
              children: [node],
              tag: NUMBERED_ONLY_LIST_STYLES.has(style) ? 'ol' : 'ul',
            },
            1
          )
        );
        continue;
      }
      if (tag === 'ul' || tag === 'ol') {
        const items = decodeListContainer(node, 1);
        const first = items[0];
        if (
          first?.listType === 'numbered' &&
          first.listStart &&
          node.attrs.start &&
          !node.attrs['data-editor-html-list-id']
        ) {
          const previous = out.findLast(
            (n): n is ElementNode =>
              isElementNode(n) &&
              n.listType === 'numbered' &&
              n.indent === first.indent
          );
          if (
            previous &&
            readListMarker(out, previous)?.ordinal === num(first.listStart) - 1
          ) {
            const id = first.listId;
            for (const [index, item] of items.entries()) {
              if (item.listId !== id) continue;
              const props: Record<string, unknown> = {
                ...item,
                listId: previous.listId,
              };
              if (index === 0) delete props.listStart;
              items[index] = {
                ...props,
                type: item.type,
                children: item.children,
              };
            }
          }
        }
        out.push(...items);
        continue;
      }
      if (tag === 'hr') {
        out.push({
          ...blockListProps,
          children: [{ text: '' }],
          type: 'horizontalRule',
        });
        continue;
      }
      if (tag === 'img') {
        if (!imageType) continue;
        const src = sanitizeImageHtmlSrc(node.attrs.src);
        if (src) {
          const widthNum = parseSafePositiveNumber(node.attrs.width);
          const heightNum = parseSafePositiveNumber(node.attrs.height);
          out.push({
            ...(node.attrs.alt ? { alt: node.attrs.alt } : {}),
            ...blockListProps,
            children: [{ text: '' }],
            ...(heightNum !== undefined ? { height: heightNum } : {}),
            type: imageType,
            url: src,
            ...(widthNum !== undefined ? { width: widthNum } : {}),
          });
        }
        continue;
      }
      if (/^h[1-6]$/.test(tag)) {
        const level = Number(tag[1]);
        const styleProps = extractBlockStyleProps(
          node,
          blockListProps?.indent === undefined
        );
        const hostBase = useHeadingLevel
          ? { extra: { ...styleProps, level }, type: 'heading' }
          : { extra: styleProps, type: tag };
        const wrappedList = findSingleListWrapper(node.children);
        if (wrappedList) {
          out.push(...decodeListContainer(wrappedList, 1, hostBase));
        } else {
          const children = decodeInline(
            node.children,
            {},
            false,
            useHeadingLevel ? level : -1
          );
          out.push(
            ...splitInlineIntoBlocks(
              children,
              hostBase.type,
              {
                ...hostBase.extra,
                ...blockListProps,
              },
              true
            )
          );
        }
        continue;
      }
      if (tag === 'pre') {
        const firstCodeChild = node.children.find(
          (c): c is HtmlAstNode & { kind: 'element' } =>
            c.kind === 'element' && c.tag === 'code'
        );
        const preListProps =
          blockListProps ??
          (firstCodeChild ? extractBlockListProps(firstCodeChild) : null);
        const language =
          typeof node.attrs['data-editor-html-language'] === 'string' &&
          node.attrs['data-editor-html-language'].length > 0
            ? node.attrs['data-editor-html-language']
            : undefined;
        const trailingNewlines = parseSafeIntAttr(
          node.attrs['data-editor-html-code-trailing-newlines']
        );
        const wrappedList = findSingleListWrapper(node.children);
        if (wrappedList) {
          out.push(
            ...decodeListContainer(wrappedList, 1, {
              ...(language ? { extra: { language } } : {}),
              inCodeBlock: true,
              type: 'codeBlock',
            })
          );
        } else {
          const rawChildren = decodeInline(node.children, {}, true);
          const children =
            trailingNewlines !== undefined && trailingNewlines > 0
              ? ensureTrailingCodeNewlines(rawChildren, trailingNewlines)
              : rawChildren;
          out.push({
            ...preListProps,
            children: children.length > 0 ? children : [{ text: '' }],
            ...(language ? { language } : {}),
            type: 'codeBlock',
          });
        }
        continue;
      }
      if (tag === 'blockquote') {
        const inner = decodeBlocks(node.children);
        out.push({
          ...blockListProps,
          children:
            inner.length > 0
              ? inner
              : [{ children: [{ text: '' }], type: 'paragraph' }],
          type: 'blockquote',
        });
        continue;
      }
      if (tag === 'table') {
        const tableStyle = parseHtmlStyleDeclarations(node.attrs.style);
        const marginLeft = parseCssPxNumber(tableStyle['margin-left']);
        const colEls = collectAstElementsByTag(
          node.children.filter(
            (c) =>
              c.kind === 'element' && (c.tag === 'colgroup' || c.tag === 'col')
          ),
          'col'
        );
        const parsedColWidths = colEls.map((col) => {
          const colStyle = parseHtmlStyleDeclarations(col.attrs.style);
          return (
            parseCssPxNumber(colStyle.width) ??
            parseSafePositiveNumber(col.attrs.width) ??
            0
          );
        });
        const hasColWidths = parsedColWidths.some((w) => w > 0);
        const rows = decodeBlocks(node.children);
        out.push({
          ...blockListProps,
          children: rows.length > 0 ? rows : [{ text: '' }],
          ...(hasColWidths ? { columnWidths: parsedColWidths } : {}),
          ...(marginLeft !== undefined ? { marginLeft } : {}),
          type: 'table',
        });
        continue;
      }
      if (tag === 'tbody' || tag === 'thead' || tag === 'tfoot') {
        out.push(...decodeBlocks(node.children));
        continue;
      }
      if (tag === 'tr') {
        const trStyle = parseHtmlStyleDeclarations(node.attrs.style);
        const rowHeight = parseCssPxNumber(trStyle.height);
        const cells = decodeBlocks(node.children);
        out.push({
          children: cells.length > 0 ? cells : [{ text: '' }],
          ...(rowHeight !== undefined && rowHeight > 0
            ? { height: rowHeight }
            : {}),
          type: useTableRow ? 'tableRow' : 'tr',
        });
        continue;
      }
      if (tag === 'td' || tag === 'th') {
        const cs = parseSafeIntAttr(node.attrs.colspan);
        const rs = parseSafeIntAttr(node.attrs.rowspan);
        const cellStyle = parseHtmlStyleDeclarations(node.attrs.style);
        const bgColor = cellStyle['background-color'];
        const cellChildren = decodeBlocks(node.children);
        out.push({
          ...(bgColor ? { backgroundColor: bgColor } : {}),
          ...(cs !== undefined && cs > 1
            ? { colSpan: Math.min(1000, cs) }
            : {}),
          ...(rs !== undefined && rs > 1
            ? { rowSpan: Math.min(1000, rs) }
            : {}),
          ...(useTableCell && tag === 'th' ? { header: true } : {}),
          children:
            cellChildren.length > 0
              ? cellChildren
              : [{ children: [{ text: '' }], type: 'paragraph' }],
          type: useTableCell ? 'tableCell' : tag,
        });
        continue;
      }
      if (
        tag === 'p' ||
        tag === 'div' ||
        tag === 'section' ||
        tag === 'article' ||
        tag === 'body' ||
        tag === 'html'
      ) {
        if (tag === 'p') {
          const wrappedList = findSingleListWrapper(node.children);
          if (wrappedList) {
            out.push(
              ...decodeListContainer(wrappedList, 1, { type: 'paragraph' })
            );
            continue;
          }
        }
        const hasBlockChild = node.children.some(
          (c) =>
            c.kind === 'element' &&
            ((!Object.hasOwn(HTML_MARK_TAGS, c.tag) &&
              c.tag !== 'span' &&
              c.tag !== 'a' &&
              c.tag !== 'br' &&
              c.tag !== 'img' &&
              !matchesAnyMarkCodec(c)) ||
              hasBlockDescendant(c))
        );
        if (hasBlockChild) {
          for (const key of Object.keys(node.attrs)) {
            if (key.startsWith('data-editor-html-') && !blockListProps) {
              loss(
                'dropped',
                tag,
                `No HTML mapping represents attribute "${key}" on <${tag}>; it was omitted.`,
                key
              );
            }
          }
          out.push(...decodeBlocks(node.children));
        } else {
          const blockStyleProps =
            tag === 'p' || tag === 'div'
              ? extractBlockStyleProps(
                  node,
                  blockListProps?.indent === undefined
                )
              : {};
          const mergedProps =
            Object.keys(blockStyleProps).length > 0 || blockListProps !== null
              ? { ...blockStyleProps, ...blockListProps }
              : null;
          const children = decodeInline(node.children, {});
          out.push(
            ...splitInlineIntoBlocks(
              children,
              'paragraph',
              mergedProps,
              tag === 'p' || blockListProps !== null,
              node.children.some((n) => preformatted.has(n))
            )
          );
        }
        continue;
      }
      out.push(...decodeBlocks(node.children));
    }
    flushInline();
    return out;
  };

  const decoded = decodeBlocks(ast);
  return decoded.length > 0
    ? decoded
    : [{ children: [{ text: '' }], type: 'paragraph' }];
};

const exitListOnBackwardDelete = (editor: Editor): boolean => {
  const sel = editor.read.selection();
  if (
    !sel ||
    sel.kind !== 'text' ||
    sel.anchor.offset !== 0 ||
    sel.focus.offset !== 0 ||
    !pathEquals(sel.anchor.path, sel.focus.path)
  ) {
    return false;
  }
  const { root } = sel;
  let blockPath: Path = sel.anchor.path.slice(0, -1);
  while (blockPath.length > 1) {
    const candidate = editor.read.node(blockPath, root);
    if (
      candidate &&
      isElementNode(candidate) &&
      !editor.read.schema.isInline(candidate.type)
    ) {
      break;
    }
    blockPath = blockPath.slice(0, -1);
  }
  if (blockPath.length === 0 && sel.anchor.path.length > 0) {
    blockPath = [sel.anchor.path[0]];
  }
  if (blockPath.length === 0) return false;
  const startPt = editor.read.points.start(blockPath, root);
  if (
    !startPt ||
    (!pathEquals(startPt.path, sel.anchor.path) &&
      (sel.anchor.path.length === blockPath.length + 1 ||
        editor.read.text.string({
          anchor: startPt,
          focus: sel.anchor,
          kind: 'text',
          root,
        }) !== ''))
  ) {
    return false;
  }
  const block = editor.read.node(blockPath, root);
  if (!block || !isElementNode(block) || !normalizeElementListKind(block)) {
    return false;
  }
  const siblings =
    blockPath.length > 1
      ? editor.read.node(blockPath.slice(0, -1), root)
      : null;
  const nodes = isElementNode(siblings)
    ? siblings.children
    : editor.read.children(root);
  for (let i = (blockPath.at(-1) ?? 0) + 1; i < nodes.length; i += 1) {
    const child = nodes[i];
    if (!isElementNode(child) || num(child.indent) <= num(block.indent)) break;
    if (lockedIndentTarget(child)) return true;
  }
  return editor
    .plugin(BaseIndentPlugin)
    .update.decrease({ at: blockPath, root });
};

const handleIndentKey = (editor: Editor, backwards: boolean) => {
  const sel = editor.read.selection();
  if (!sel || sel.kind !== 'text') return false;
  const root = getSelectionRoot(sel);
  const blocks = editor.read.nodes.blocks({ at: sel, mode: 'lowest', root });
  if (
    blocks.some(([node]) => isElementNode(node) && node.type === 'codeBlock')
  ) {
    return false;
  }
  const targets = indentTargetTypes(
    editor.kit.pluginsByKey.get('indent')?.options ?? {}
  );
  const quote = editor.kit.pluginsByKey.get('blockquote');
  const canLift =
    quote &&
    getPluginLineage(quote.handle) === getPluginLineage(BlockquotePlugin);
  const selected = blocks.filter(
    ([node]) =>
      isElementNode(node) &&
      (targets.includes(node.type) ||
        node.type === 'summary' ||
        isIndentListBlock(node))
  );
  if (!selected.length) return false;
  editor.tx((tx) => {
    const actions = createIndentTxActions(
      tx,
      editor.plugin(BaseIndentPlugin).store.get()
    );
    const lifted = new Map<string, Path>();
    const visited = new Set<string>();
    for (const [block, path] of selected) {
      if (!isElementNode(block) || visited.has(path.join(','))) continue;
      const listed = isIndentListBlock(block);
      const depth = Math.max(1, num(block.indent));
      const parentPath = path.slice(0, -1);
      const parent = parentPath.length
        ? tx.nodes.get(parentPath, root)?.[0]
        : undefined;
      const lift =
        backwards &&
        canLift &&
        parent &&
        isElementNode(parent) &&
        parent.type === 'blockquote' &&
        depth === 1;
      if (lift) lifted.set(parentPath.join(','), parentPath);
      if (backwards && listed && depth === 1 && !lift) continue;
      if (listed) {
        const siblings = indentSiblings(tx, path, root);
        for (let i = (path.at(-1) ?? 0) + 1; i < siblings.length; i++) {
          const child = siblings[i];
          if (!isElementNode(child) || num(child.indent) <= depth) break;
          visited.add([...parentPath, i].join(','));
        }
      }
      if (backwards) actions.decrease({ at: path, root });
      else actions.increase({ at: path, root });
    }
    for (const at of [...lifted.values()].reverse()) {
      tx.nodes.unwrap({ at, root });
    }
  });
  return true;
};
function activateListHtml(ed: Editor) {
  type SessionPortHost = {
    readonly getPort?: <T>(token: typeof HtmlCodecPort) => T | undefined;
    readonly replacePort?: <T>(token: typeof HtmlCodecPort, impl: T) => void;
    readonly unregisterPort?: <T>(
      token: typeof HtmlCodecPort,
      expectedImpl?: T
    ) => void;
  };
  const portHost = ed.getSession() as unknown as SessionPortHost;
  const preparedTypes = new Set<string>();
  for (const [key, codec] of ed.kit.codecs.get('html') ?? []) {
    if ((codec as BaseHtmlCodecDescriptor)?.prepareDocument) {
      preparedTypes.add(key);
    }
  }
  const usesRoots = ed.kit.pluginsOrdered.some(
    ({ handle }) => handle.spec.node?.contentRoots
  );
  const hasPreparedElement = (items: readonly Descendant[]): boolean =>
    items.some(
      (item) =>
        isElementNode(item) &&
        (preparedTypes.has(item.type) || hasPreparedElement(item.children))
    );
  const parsePrepared = (html: string, options?: Record<string, unknown>) => {
    if (!preparedTypes.size && !usesRoots) return undefined;
    const result = _parseHtmlWithCodecs(html, {
      ...options,
      plugins: ed.kit.pluginsOrdered,
    });
    return !result.ok ||
      result.document.roots ||
      hasPreparedElement(result.document.children)
      ? result
      : undefined;
  };
  const deserialize = (html = '') => {
    const source = typeof html === 'string' ? html : '';
    const result = parsePrepared(source);
    return result?.ok
      ? [...result.document.children]
      : [...decodeListAwareHtml(source, ed)];
  };
  const priorCodec = ed.getPort(HtmlCodecPort);
  let unregisterCodec: (() => void) | undefined;
  if (
    typeof portHost?.replacePort === 'function' &&
    typeof portHost?.unregisterPort === 'function'
  ) {
    const listHtmlCodec: HtmlCodecPortApi = {
      parse: deserialize,
      serialize: (nodes) => {
        const serialize = (items: readonly Descendant[]) =>
          priorCodec
            ? priorCodec.serialize(items)
            : ed.api.html.serialize({ children: items }).data;
        portHost.unregisterPort?.(HtmlCodecPort, listHtmlCodec);
        try {
          const { offset, unit } = resolveIndentOptions(
            ed.kit.pluginsByKey.get('indent')?.options
          );
          return nodes
            .map((node) => {
              const body = serialize([node]);
              if (!isElementNode(node)) return body;
              const attrs: string[] = [];
              const css: string[] = [];
              const attr = (name: string, value: unknown) => {
                if (
                  typeof value === 'number' ||
                  typeof value === 'boolean' ||
                  typeof value === 'string'
                ) {
                  attrs.push(
                    `data-editor-html-${name}="${escapeHtmlAttr(String(value))}"`
                  );
                }
              };
              const length = (key: string, value: unknown) => {
                if (
                  typeof value === 'number' &&
                  Number.isFinite(value) &&
                  /^[a-z%]+$/i.test(unit)
                ) {
                  css.push(`${key}: ${value}${unit}`);
                }
              };
              attr('indent', node.indent);
              attr('indent-start', node.indentStart);
              length(
                'margin-left',
                node.indentStart ??
                  (node.indent ? num(node.indent) * offset : undefined)
              );
              length('margin-right', node.indentEnd);
              length('text-indent', node.firstLineIndent);
              const marker = readListMarker(nodes, node);
              if (marker) {
                const tag = marker.type === 'numbered' ? 'ol' : 'ul';
                attr('list-type', marker.type);
                attr('list-id', node.listId ?? 'default');
                attr('list-start', node.listStart);
                attr('list-restart', node.listRestart);
                attr('checked', node.checked);
                attr('list-style', node.listStyle);
                if (node.listLevels) {
                  attr('list-levels', JSON.stringify(node.listLevels));
                }
                const start =
                  marker.ordinal === undefined
                    ? ''
                    : ` start="${marker.ordinal}"`;
                if (isSafeStyleValue(marker.cssStyle)) {
                  css.push(`list-style-type: ${marker.cssStyle}`);
                }
                return `<${tag}${start}><li ${attrs.join(
                  ' '
                )} style="${escapeHtmlAttr(css.join('; '))}">${body}</li></${
                  tag
                }>`;
              }
              if (css.length) {
                attrs.push(`style="${escapeHtmlAttr(css.join('; '))}"`);
              }
              return attrs.length
                ? body.replace(
                    /^<([a-z0-9]+)/i,
                    (_, tag: string) => `<${tag} ${attrs.join(' ')}`
                  )
                : body;
            })
            .join('');
        } finally {
          portHost.replacePort?.(HtmlCodecPort, listHtmlCodec);
        }
      },
    };
    portHost.replacePort(HtmlCodecPort, listHtmlCodec);
    unregisterCodec = () => {
      if (ed.getPort(HtmlCodecPort) === listHtmlCodec) {
        if (priorCodec) {
          portHost.replacePort?.(HtmlCodecPort, priorCodec);
        } else {
          portHost.unregisterPort?.(HtmlCodecPort, listHtmlCodec);
        }
      }
    };
  }
  const htmlApi = ed.api.html as unknown as Record<string, unknown>;
  if (htmlApi && typeof htmlApi === 'object') {
    (htmlApi as Record<symbol, unknown>)[
      Symbol.for('platejs.vnext.listAwareHtml')
    ] = true;
    const parse = (html = '', parseOptions?: Record<string, unknown>) => {
      const parsed = parsePrepared(html, parseOptions);
      if (parsed) {
        return parsed.ok ? { ...parsed, data: parsed.document } : parsed;
      }
      const diagnostics: ListHtmlDiagnostic[] = [];
      const document = {
        children: decodeListAwareHtml(html, ed, parseOptions, diagnostics),
      };
      return diagnostics.some((d) => d.severity === 'error')
        ? { ok: false, diagnostics }
        : { data: document, diagnostics, document, ok: true };
    };
    htmlApi.deserialize = deserialize;
    htmlApi.parse = parse;
    htmlApi.parseDocument = parse;
    htmlApi.parseSlice = (
      html = '',
      parseOptions?: Record<string, unknown>
    ) => {
      const parsed = parse(html, parseOptions);
      if (!parsed.ok || !parsed.document) return parsed;
      const slice = {
        content: parsed.document.children,
        ...('roots' in parsed.document ? { roots: parsed.document.roots } : {}),
        openEnd: 0,
        openStart: 0,
      };
      return { data: slice, diagnostics: parsed.diagnostics, ok: true, slice };
    };
  }
  return unregisterCodec;
}
type BlockRelease = {
  apply: (tx: Transaction) => boolean;
  block: ElementNode;
  container: readonly [ElementNode, Path];
  fit: readonly Descendant[];
};
type ReleaseBlock = (
  tx: Transaction,
  entry: readonly [ElementNode, Path],
  root?: string
) => BlockRelease | null;
function prepareListReleases(
  editor: Editor,
  tx: Transaction,
  targets: ReadonlyArray<readonly [ElementNode, Path]>,
  root?: string
) {
  const handlers: ReleaseBlock[] = [];
  for (const entry of editor.kit.pluginsOrdered) {
    for (const raw of (
      editor.plugin(entry.handle) as { contributions?: readonly unknown[] }
    ).contributions ?? []) {
      const handler = raw as { point?: { id: string }; value?: ReleaseBlock };
      if (handler.point?.id === 'block-release' && handler.value) {
        handlers.push(handler.value);
      }
    }
  }
  const releases: Array<BlockRelease & { depth: number; count: number }> = [];
  if (!handlers.length) return releases;
  const listTargets = indentTargetTypes(
    editor.kit.pluginsByKey.get('list')?.options ?? {}
  );
  const indentTargets = indentTargetTypes(
    editor.kit.pluginsByKey.get('indent')?.options ?? {}
  );
  const { indentMax } = resolveIndentOptions(
    editor.plugin(BaseIndentPlugin).store.get()
  );
  const byParent = new Map<string, BlockRelease[]>();
  for (const entry of [...targets].sort((a, b) => pathCompare(a[1], b[1]))) {
    for (const handler of handlers) {
      const release = handler(tx, entry, root);
      if (!release) continue;
      const {
        block,
        container: [container, path],
        fit,
      } = release;
      if (!listTargets.includes(block.type) || lockedIndentTarget(container)) {
        return null;
      }
      const ancestors = releases.filter(
        (r) =>
          r.container[1].length < path.length &&
          r.container[1].every((v, i) => v === path[i])
      );
      const depth = Math.max(
        1,
        num(block.indent),
        (ancestors.at(-1)?.depth ?? 0) + 1
      );
      if (
        depth > indentMax ||
        fit
          .slice(1)
          .some(
            (n) =>
              !isElementNode(n) ||
              (!indentTargets.includes(n.type) &&
                !listTargets.includes(n.type)) ||
              depth + Math.max(1, num(n.indent)) > indentMax
          )
      ) {
        return null;
      }
      for (const ancestor of ancestors) ancestor.count += fit.length - 1;
      const group = path.slice(0, -1).join(',');
      const entries = byParent.get(group) ?? [];
      entries.push(release);
      byParent.set(group, entries);
      releases.push({ ...release, depth, count: fit.length });
      break;
    }
  }
  for (const group of byParent.values()) {
    const parentPath = group[0].container[1].slice(0, -1);
    const parent = parentPath.length
      ? tx.nodes.get(parentPath, root)?.[0]
      : undefined;
    const children =
      parent && isElementNode(parent) ? parent.children : tx.children(root);
    const fits = group.flatMap((r) => r.fit);
    if (parent && isElementNode(parent)) {
      if (
        !editor.kit.schema.canPlace(fits, {
          parent: { ...parent, children: children.slice(group.length) },
        })
      ) {
        return null;
      }
    } else if (
      fits.some(
        (n) =>
          isElementNode(n) &&
          !editor.kit.schema.allowsElementType('root', n.type)
      ) ||
      children.length - group.length + fits.length >
        (editor.kit.schema.rootMax ?? Infinity)
    ) {
      return null;
    }
  }
  return releases.reverse();
}

function applyListReleases(
  tx: Transaction,
  releases: NonNullable<ReturnType<typeof prepareListReleases>>,
  listType: string,
  allocateBatchListId: () => string,
  root?: string
) {
  for (const release of releases) {
    const [, path] = release.container;
    if (!release.apply(tx)) {
      throw new Error('Failed to release list item');
    }
    tx.setNodeProps(
      path,
      {
        listType,
        listId: allocateBatchListId(),
        indent: release.depth,
        ...(listType === 'task' ? { checked: false } : {}),
      },
      root
    );
    const parent = path.slice(0, -1);
    const index = path.at(-1) ?? 0;
    for (let i = 1; i < release.count; i++) {
      const childPath = [...parent, index + i];
      const child = tx.nodes.get(childPath, root)?.[0];
      if (child && isElementNode(child)) {
        const original = release.fit[i];
        const depth =
          original && isElementNode(original) && original.type === child.type
            ? release.depth + Math.max(1, num(original.indent))
            : Math.max(release.depth + 1, num(child.indent));
        tx.setNodeProps(childPath, { indent: depth }, root);
      }
    }
  }
}
function listPrefixRule(
  listType: 'bulleted' | 'numbered' | 'task',
  pattern: RegExp,
  options?: Record<string, unknown>
): import('./index').BaseInputRule {
  return {
    ...options,
    target: 'insertText',
    trigger: [' ', '\u00A0'],
    resolve: (context) => {
      const entry = context.getBlockEntry();
      const prefix = context.getBlockStartText();
      if (
        !entry ||
        !pattern.test(prefix) ||
        !context.editor.read.selection() ||
        context.point.offset !== prefix.length
      ) {
        return undefined;
      }
      const selection = context.editor.read.selection();
      if (
        selection?.kind !== 'text' ||
        !pathEquals(selection.anchor.path, selection.focus.path) ||
        selection.anchor.offset !== selection.focus.offset
      ) {
        return undefined;
      }
      if (
        listType === 'numbered' &&
        !Number.isSafeInteger(Number.parseInt(prefix, 10))
      ) {
        return undefined;
      }
      return { entry, prefix, point: context.point };
    },
    apply: (
      { tx, editor, decline },
      {
        entry,
        prefix,
        point,
      }: { entry: readonly [ElementNode, Path]; prefix: string; point: Point }
    ) => {
      const root =
        tx.selection()?.root ?? point.root ?? editor.read.view.root();
      const [node, path] = entry;
      if (lockedIndentTarget(node)) {
        decline();
        return;
      }
      const releases = prepareListReleases(editor, tx, [entry], root);
      if (
        !releases ||
        (!releases.length &&
          !indentTargetTypes(
            editor.kit.pluginsByKey.get('list')?.options ?? {}
          ).includes(node.type))
      ) {
        decline();
        return;
      }
      const at = releases[0]?.container[1] ?? path;
      const siblings = indentSiblings(tx, at, root);
      const start =
        listType === 'numbered' ? Number.parseInt(prefix, 10) : undefined;
      const level =
        releases[0]?.depth ??
        Math.max(1, num(node.indent) + (node.listType ? 0 : 1));
      let { listId } = node;
      let levels = node.listLevels;
      let joined = !!node.listType;
      const index = at.at(-1) ?? 0;
      for (let i = index - 1; i >= 0 && !joined; i--) {
        const previous = siblings[i];
        if (!isElementNode(previous)) break;
        if (!previous.listType) {
          if (start === undefined || previous.children.some(isElementNode)) {
            break;
          }
          continue;
        }
        if (
          previous.listType !== listType ||
          num(previous.indent, 1) !== level
        ) {
          break;
        }
        if (
          i === index - 1 ||
          (start !== undefined &&
            readListMarker(editor.read.children(root), previous)?.ordinal ===
              start - 1)
        ) {
          ({ listId } = previous);
          levels = previous.listLevels;
          joined = true;
        }
        break;
      }
      if (!joined) listId = crypto.randomUUID();
      tx.deleteText(point.path, 0, prefix.length, root);
      applyListReleases(
        tx,
        releases,
        listType,
        () => (typeof listId === 'string' ? listId : crypto.randomUUID()),
        root
      );
      tx.setNodeProps(
        at,
        {
          listId,
          listType,
          indent: level,
          listLevels: levels,
          listStart: start,
          checked: listType === 'task' ? /^\[x/i.test(prefix) : undefined,
        },
        root
      );
      const caret = tx.points.start(at, root);
      if (caret) {
        tx.setSelection({
          kind: 'text',
          anchor: caret,
          focus: caret,
          ...(root ? { root } : {}),
        });
      }
    },
  };
}
/** Markdown input rule for bulleted items. */
export const BulletedListRules =
  /*#__PURE__*/
  Object.freeze({
    markdown: (options?: Record<string, unknown>) =>
      listPrefixRule(
        'bulleted',
        options?.variant === '*'
          ? /^\*$/
          : options?.variant === '-'
            ? /^-$/
            : /^[-*+]$/,
        options
      ),
  });
/** Markdown input rule for numbered items. */
export const OrderedListRules =
  /*#__PURE__*/
  Object.freeze({
    markdown: (options?: Record<string, unknown>) =>
      listPrefixRule('numbered', /^\d+\.$/, options),
  });
/** Markdown input rule for task items. */
export const TaskListRules =
  /*#__PURE__*/
  Object.freeze({
    markdown: (options?: Record<string, unknown>) =>
      listPrefixRule('task', /^\[[ xX]?\]$/, options),
  });

/** Manage list indentation, numbering, and task state on blocks. */
export const BaseListPlugin =
  /*#__PURE__*/
  _defineCorePlugin({
    dependencies: [BaseIndentPlugin, ParagraphPlugin],
    schema: {
      elements: { list: {} },
      properties: {
        listStart: { kind: 'number', validate: isSafeListOrdinal },
        listRestart: { kind: 'number', validate: isSafeListOrdinal },
      },
    },
    corrections: [
      {
        correct: ({ node, path, tx, root }: BlockCorrection) => {
          if (!isElementNode(node)) return;
          const kind = normalizeElementListKind(node);
          const patch: Record<string, unknown> = {};
          if (node.checked !== undefined && kind !== 'task') {
            patch.checked = undefined;
          }
          if (
            node.listStyle !== undefined &&
            (!kind ||
              (kind === 'task' && node.listStyle !== 'no-strikethrough'))
          ) {
            patch.listStyle = undefined;
          }
          if (
            node.listLevels !== undefined &&
            (!kind || kind === 'task' || !isPlainListLevels(node.listLevels))
          ) {
            patch.listLevels = undefined;
          }
          if (Object.keys(patch).length) {
            tx.setNodeProps(
              path,
              patch,
              typeof root === 'string' ? root : undefined
            );
          }
        },
      },
    ],
    activate: ({ editor }) => activateListHtml(editor as Editor),
    afterPublish: ({ commit }) => {
      const change = commit as Commit;
      if (change?.docChanged) advanceListIndex(change);
    },
    commands: ({ editor }) => {
      const normalizeListTypeArg = (
        rawType?: string
      ): 'bulleted' | 'numbered' | 'task' =>
        rawType === 'task' || rawType === 'todo'
          ? 'task'
          : rawType === 'numbered' || rawType === 'decimal'
            ? 'numbered'
            : 'bulleted';
      return {
        clear: () =>
          setBlockProps(editor, (block) =>
            block.listStyleType !== undefined ||
            block.listType !== undefined ||
            block.type === 'list'
              ? {
                  checked: undefined,
                  indent: undefined,
                  listId: undefined,
                  listLevels: undefined,
                  listRestart: undefined,
                  listStart: undefined,
                  listStyle: undefined,
                  listStyleType: undefined,
                  listType: undefined,
                  ...(block.type === 'list' ? { type: 'paragraph' } : {}),
                }
              : {}
          ),
        toggle: (opts?: {
          readonly type?: string;
          readonly at?: Path | CoreSelection;
        }) => {
          const listType = normalizeListTypeArg(opts?.type);
          let batchListId: string | undefined;
          const getBatchListId = (): string => {
            if (!batchListId) {
              const raw = globalThis.crypto?.randomUUID?.().replace(/-/g, '');
              batchListId = raw
                ? raw.slice(0, 10)
                : `l${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
            }
            return batchListId;
          };
          return setBlockProps(editor, (block) => {
            const curKind = normalizeElementListKind(block);
            if (curKind === listType) {
              return {
                checked: undefined,
                indent: undefined,
                listId: undefined,
                listLevels: undefined,
                listRestart: undefined,
                listStart: undefined,
                listStyle: undefined,
                listStyleType: undefined,
                listType: undefined,
                ...(block.type === 'list' ? { type: 'paragraph' } : {}),
              };
            }
            const existingListId =
              typeof block.listId === 'string' && block.listId.length > 0
                ? block.listId
                : getBatchListId();
            return {
              ...(listType === 'task'
                ? { checked: Boolean(block.checked) }
                : { checked: undefined }),
              indent:
                typeof block.indent === 'number' && block.indent > 0
                  ? block.indent
                  : 1,
              listId: existingListId,
              listType,
            };
          });
        },
        toggleList: (listType: ListType = 'disc') =>
          setBlockProps(editor, (block) =>
            block.type === 'list' && block.listType === listType
              ? {
                  checked: undefined,
                  listStyleType: undefined,
                  listType: undefined,
                  type: 'paragraph',
                }
              : {
                  indent: num(block.indent, 1),
                  listStyleType: listType,
                  listType,
                  type: 'list',
                }
          ),
        toggleTodo: () =>
          setBlockProps(editor, (block) => ({
            checked: !block.checked,
            listStyleType: 'todo',
            listType: 'todo',
            type: 'list',
          })),
      };
    },
    dom: {
      element: (el: ElementNode) => ({
        attrs: {
          ...(el.checked !== undefined
            ? { 'data-checked': String(Boolean(el.checked)) }
            : {}),
          'data-list-type':
            typeof el.listType === 'string' ? el.listType : 'disc',
        },
        tag: 'li',
      }),
    },
    key: 'list',

    read: ({ editor, store, state }) => {
      const computeMarkerForTarget = (
        at: unknown,
        root?: string
      ): ResolvedListMarker | undefined => {
        let targetEl: ElementNode | null = null;
        if (Array.isArray(at)) {
          const n = editor.read.node(at as Path, root);
          if (n && isElementNode(n)) targetEl = n;
        } else if (at && typeof at === 'object' && isElementNode(at)) {
          targetEl = at;
        }
        if (!targetEl) return undefined;
        const kind = normalizeElementListKind(targetEl);
        if (!kind) return undefined;

        const children = editor.read.children(root);
        if (!listMarkerCache.has(children)) {
          const commit = editor.read.lastCommit?.();
          if (commit?.after.children === children) advanceListIndex(commit);
        }
        const defaultLevelStyles = (
          (store ?? state) as
            | {
                get: () => { defaultLevelStyles?: DefaultListStyleScheme };
              }
            | undefined
        )?.get()?.defaultLevelStyles;
        return readListMarker(children, targetEl, defaultLevelStyles);
      };
      return {
        isActive: (opts?: { readonly type?: string }) => {
          const sel = editor.read.selection();
          const root = getSelectionRoot(sel);
          const blockPath =
            sel?.kind === 'text' && sel.anchor.path.length > 0
              ? sel.anchor.path.length > 1
                ? sel.anchor.path.slice(0, -1)
                : [sel.anchor.path[0]]
              : sel?.kind === 'node' && sel.paths.length > 0
                ? sel.paths[0]
                : [0];
          const block = editor.read.node(blockPath, root);
          if (!block || !isElementNode(block)) return false;
          const kind = normalizeElementListKind(block);
          if (!opts?.type) return Boolean(kind);
          const t = opts.type;
          if (t === 'task' || t === 'todo') return kind === 'task';
          if (t === 'bulleted' || t === 'disc') return kind === 'bulleted';
          if (t === 'numbered' || t === 'decimal') return kind === 'numbered';
          return (block.listStyleType ?? block.listType) === t;
        },
        marker: computeMarkerForTarget,
        ordinal: (at: unknown) => computeMarkerForTarget(at)?.ordinal,
      };
    },
    shortcuts: {
      Backspace: ({ editor }: { readonly editor: Editor }) =>
        exitListOnBackwardDelete(editor),
      'Mod+Enter': {
        keys: 'mod+enter',
        priority: 100,
        handler: ({ editor }: { readonly editor: Editor }) => {
          const sel = editor.read.selection();
          if (!sel || sel.kind !== 'text') return false;
          const { root } = sel;
          const blocks = editor.read.nodes.blocks({
            at: sel,
            mode: 'lowest',
            root,
          });
          const taskEntries = blocks.filter(
            (entry): entry is readonly [ElementNode, Path] =>
              isElementNode(entry[0]) &&
              normalizeElementListKind(entry[0]) === 'task'
          );
          if (taskEntries.length === 0) return false;
          const nextChecked = taskEntries.some(
            ([node]) => node.checked !== true
          );
          editor.tx((tx) => {
            for (const [, path] of taskEntries) {
              tx.setNodeProps(path, { checked: nextChecked }, root);
            }
          });
          return true;
        },
      },
      'Shift+Tab': ({ editor }: { editor: Editor }) =>
        handleIndentKey(editor, true),
      Tab: ({ editor }: { editor: Editor }) => handleIndentKey(editor, false),
    },
    update: (ctx) => {
      const tx = ctx.tx as import('../../core').Transaction;
      const isAncestorOrEqualPath = (ancestor: Path, target: Path): boolean => {
        if (ancestor.length > target.length) return false;
        for (let i = 0; i < ancestor.length; i += 1) {
          if (ancestor[i] !== target[i]) return false;
        }
        return true;
      };
      const isLowestBlockEl = (el: ElementNode): boolean => {
        if (tx.schema.isInline(el.type)) return false;
        if (tx.schema.isVoid(el.type)) return true;
        return !el.children.some(
          (child) => isElementNode(child) && !tx.schema.isInline(child.type)
        );
      };
      const collectLowestBlocksUnder = (
        node: Descendant,
        path: Path,
        out: Array<readonly [ElementNode, Path]>
      ): void => {
        if (!isElementNode(node) || tx.schema.isInline(node.type)) return;
        if (isLowestBlockEl(node)) {
          out.push([node, path]);
          return;
        }
        for (let i = 0; i < node.children.length; i += 1) {
          collectLowestBlocksUnder(node.children[i], [...path, i], out);
        }
      };
      const resolveListTargetBlocks = (
        atOrSel: unknown,
        root?: string
      ): Array<readonly [ElementNode, Path]> => {
        const out: Array<readonly [ElementNode, Path]> = [];
        const seen = new Set<string>();
        const pushUnique = (entry: readonly [ElementNode, Path]) => {
          const key = entry[1].join(',');
          if (seen.has(key)) return;
          seen.add(key);
          out.push(entry);
        };
        const collectFromPaths = (paths: readonly Path[]) => {
          const docVal = tx.getValue();
          for (const p of paths) {
            const node = getNodeAtDoc(docVal, p, root);
            if (!node) continue;
            const entries: Array<readonly [ElementNode, Path]> = [];
            collectLowestBlocksUnder(node, p, entries);
            for (const entry of entries) pushUnique(entry);
          }
        };
        if (Array.isArray(atOrSel)) {
          collectFromPaths([atOrSel as Path]);
          return out;
        }
        if (atOrSel && typeof atOrSel === 'object') {
          const selObj = atOrSel as CoreSelection;
          if (selObj.kind === 'node' && Array.isArray(selObj.paths)) {
            collectFromPaths(selObj.paths);
            return out;
          }
          if (selObj.kind === 'grid') {
            const gridPaths = (selObj as { readonly paths?: readonly Path[] })
              .paths;
            if (Array.isArray(gridPaths) && gridPaths.length > 0) {
              collectFromPaths(gridPaths);
              return out;
            }
            const minRow = Math.min(selObj.anchorCell[0], selObj.focusCell[0]);
            const maxRow = Math.max(selObj.anchorCell[0], selObj.focusCell[0]);
            const minCol = Math.min(selObj.anchorCell[1], selObj.focusCell[1]);
            const maxCol = Math.max(selObj.anchorCell[1], selObj.focusCell[1]);
            const rectPaths: Path[] = [];
            for (let r = minRow; r <= maxRow; r += 1) {
              for (let c = minCol; c <= maxCol; c += 1) {
                rectPaths.push([...selObj.tablePath, r, c]);
              }
            }
            collectFromPaths(rectPaths);
            return out;
          }
          if (selObj.kind === 'text' && selObj.anchor && selObj.focus) {
            const forward =
              pathCompare(selObj.anchor.path, selObj.focus.path) <= 0;
            const startPath = forward ? selObj.anchor.path : selObj.focus.path;
            const endPath = forward ? selObj.focus.path : selObj.anchor.path;
            const allLowest: Array<readonly [ElementNode, Path]> = [];
            const children = tx.children(root);
            for (let i = 0; i < children.length; i += 1) {
              collectLowestBlocksUnder(children[i], [i], allLowest);
            }
            for (const entry of allLowest) {
              const blockPath = entry[1];
              const afterStart =
                pathCompare(startPath, blockPath) <= 0 ||
                isAncestorOrEqualPath(blockPath, startPath);
              const beforeEnd =
                pathCompare(blockPath, endPath) <= 0 ||
                isAncestorOrEqualPath(blockPath, endPath);
              if (afterStart && beforeEnd) {
                pushUnique(entry);
              }
            }
            return out;
          }
        }
        const children = tx.children(root);
        for (let i = 0; i < children.length; i += 1) {
          const entries: Array<readonly [ElementNode, Path]> = [];
          collectLowestBlocksUnder(children[i], [i], entries);
          for (const entry of entries) pushUnique(entry);
        }
        return out;
      };
      const collectSameListTargets = (
        blocks: ReadonlyArray<readonly [Descendant, Path]>,
        root?: string
      ): Array<readonly [ElementNode, Path]> => {
        const targetIds = new Map<string, Set<string>>();
        const anonymousSeeds: Array<readonly [Path, string]> = [];
        const byPathKey = new Map<string, readonly [ElementNode, Path]>();
        for (const [node, path] of blocks) {
          if (!isElementNode(node)) continue;
          byPathKey.set(path.join(','), [node, path]);
          const kind = normalizeElementListKind(node);
          if (
            kind &&
            typeof node.listId === 'string' &&
            node.listId.length > 0
          ) {
            let set = targetIds.get(node.listId);
            if (!set) {
              set = new Set();
              targetIds.set(node.listId, set);
            }
            set.add(kind);
          } else if (kind) {
            anonymousSeeds.push([path, kind]);
          }
        }
        if (targetIds.size > 0) {
          const walk = (nodes: readonly Descendant[], prefix: Path): void => {
            for (let i = 0; i < nodes.length; i += 1) {
              const n = nodes[i];
              if (!isElementNode(n)) continue;
              const p = [...prefix, i];
              const kind = normalizeElementListKind(n);
              if (
                kind &&
                typeof n.listId === 'string' &&
                targetIds.get(n.listId)?.has(kind)
              ) {
                byPathKey.set(p.join(','), [n, p]);
              }
              if (n.children.length > 0) walk(n.children, p);
            }
          };
          walk(tx.children(root), []);
        }
        for (const [seedPath, seedKind] of anonymousSeeds) {
          const parentPath = seedPath.slice(0, -1);
          const seedIdx = seedPath.at(-1) ?? 0;
          const parent =
            parentPath.length === 0
              ? { children: tx.children(root) }
              : getNodeAtDoc(tx.getValue(), parentPath, root);
          const siblings =
            parent && 'children' in parent && Array.isArray(parent.children)
              ? (parent.children as readonly Descendant[])
              : [];
          const matchesAnon = (
            cand: Descendant | undefined
          ): cand is ElementNode =>
            Boolean(
              cand &&
              isElementNode(cand) &&
              normalizeElementListKind(cand) === seedKind &&
              !(typeof cand.listId === 'string' && cand.listId.length > 0)
            );
          for (let i = seedIdx - 1; i >= 0; i -= 1) {
            countWork('list.siblingWalk');
            const sib = siblings[i];
            if (!matchesAnon(sib)) break;
            const p = [...parentPath, i];
            byPathKey.set(p.join(','), [sib, p]);
          }
          for (let i = seedIdx + 1; i < siblings.length; i += 1) {
            countWork('list.siblingWalk');
            const sib = siblings[i];
            if (!matchesAnon(sib)) break;
            const p = [...parentPath, i];
            byPathKey.set(p.join(','), [sib, p]);
          }
        }
        return [...byPathKey.values()];
      };
      return {
        ordinal: (node: ElementNode) =>
          readListMarker(tx.children(), node)?.ordinal,
        clear: (options?: { at?: unknown }) => {
          const sel = tx.selection();
          const root = getSelectionRoot(sel);
          const blocks = resolveListTargetBlocks(options?.at ?? sel, root);
          for (const [node, path] of blocks) {
            if (lockedIndentTarget(node)) continue;
            const el = node;
            if (
              el.listStyleType !== undefined ||
              el.listType !== undefined ||
              el.type === 'list'
            ) {
              tx.setNodeProps(
                path,
                {
                  checked: undefined,
                  indent: undefined,
                  listId: undefined,
                  listLevels: undefined,
                  listRestart: undefined,
                  listStart: undefined,
                  listStyle: undefined,
                  listStyleType: undefined,
                  listType: undefined,
                  ...(el.type === 'list' ? { type: 'paragraph' } : {}),
                },
                root
              );
            }
          }
          return true;
        },
        continue: (opts?: { readonly at?: unknown }) => {
          const sel = tx.selection();
          const root = getSelectionRoot(sel);
          const blocks = resolveListTargetBlocks(
            opts?.at !== undefined ? opts.at : sel,
            root
          );
          let changed = false;
          for (const [node, path] of blocks) {
            if (!isElementNode(node)) continue;
            if (normalizeElementListKind(node) !== 'numbered') continue;
            const siblings = indentSiblings(tx, path, root);
            const idx = path.at(-1) ?? 0;
            for (let i = idx - 1; i >= 0; i--) {
              const prev = siblings[i];
              if (
                !isElementNode(prev) ||
                normalizeElementListKind(prev) !== 'numbered' ||
                prev.indent !== node.indent
              ) {
                continue;
              }
              if (prev.listId !== node.listId) {
                for (let j = idx; j < siblings.length; j++) {
                  const next = siblings[j];
                  if (
                    !isElementNode(next) ||
                    next.listId !== node.listId ||
                    !next.listType
                  ) {
                    break;
                  }
                  tx.setNodeProps(
                    [...path.slice(0, -1), j],
                    { listId: prev.listId },
                    root
                  );
                }
                changed = true;
              }
              break;
            }
            if (
              node.listRestart !== undefined ||
              node.listStart !== undefined
            ) {
              tx.setNodeProps(
                path,
                { listRestart: undefined, listStart: undefined },
                root
              );
              changed = true;
            }
          }
          return changed;
        },
        insert: (
          props?: {
            readonly checked?: boolean;
            readonly indent?: number;
            readonly type?: string;
            readonly [key: string]: unknown;
          },
          opts?: {
            readonly after?: Path;
            readonly at?: Path;
            readonly before?: Path;
            readonly replaceEmpty?: boolean;
            readonly root?: string;
            readonly select?: boolean;
          }
        ) => {
          const rawType = props?.type ?? 'bulleted';
          const listType =
            rawType === 'task' || rawType === 'todo'
              ? 'task'
              : rawType === 'numbered' || rawType === 'decimal'
                ? 'numbered'
                : 'bulleted';
          const newNode: ElementNode = {
            ...(listType === 'task'
              ? { checked: props?.checked ?? false }
              : {}),
            children: [{ text: '' }],
            indent: typeof props?.indent === 'number' ? props.indent : 1,
            listType,
            type: 'paragraph',
          };
          const root = opts?.root ?? getSelectionRoot(tx.selection());
          const path = tx.blocks.insert(newNode, {
            replaceEmpty: true,
            ...opts,
            root,
            reuse: false,
          });
          if (!Array.isArray(path)) return false;
          const siblings = indentSiblings(tx, path, root);
          const previous = siblings[(path.at(-1) ?? 0) - 1];
          const id =
            previous &&
            isElementNode(previous) &&
            previous.listType === listType
              ? previous.listId
              : crypto.randomUUID();
          if (id !== undefined) tx.setNodeProps(path, { listId: id }, root);
          return true;
        },
        restart: (opts?: {
          readonly at?: unknown;
          readonly start?: number;
        }) => {
          const sel = tx.selection();
          const root = getSelectionRoot(sel);
          const startVal = opts?.start ?? 1;
          const blocks = resolveListTargetBlocks(
            opts?.at !== undefined ? opts.at : sel,
            root
          );
          let changed = false;
          for (const [node, path] of blocks) {
            if (!isElementNode(node)) continue;
            if (normalizeElementListKind(node) !== 'numbered') continue;
            if (
              (ctx.editor as Editor).kit.pluginsOrdered.some(({ handle }) =>
                handle.spec.contributions?.some((raw) => {
                  const contribution = raw as {
                    point?: { id: string };
                    value?: (node: ElementNode) => boolean;
                  };
                  return (
                    contribution.point?.id === 'content.non-writable' &&
                    contribution.value?.(node)
                  );
                })
              )
            ) {
              return false;
            }
            if (node.listRestart !== startVal) {
              tx.setNodeProps(path, { listRestart: startVal }, root);
              changed = true;
            }
          }
          return changed;
        },
        set: (props?: {
          readonly checked?: boolean;
          readonly indent?: number;
          readonly levels?: unknown;
          readonly style?: string | null;
          readonly type?: string;
          readonly [key: string]: unknown;
        }) => {
          const sel = tx.selection();
          const root = getSelectionRoot(sel);
          const rawBlocks = resolveListTargetBlocks(props?.at ?? sel, root);
          const validLevels =
            props?.levels === null
              ? null
              : isPlainListLevels(props?.levels)
                ? props.levels
                : undefined;
          const applyLevels = validLevels !== undefined;
          const currentTargetsAreTask = rawBlocks.some(
            ([el]) =>
              isElementNode(el) && normalizeElementListKind(el) === 'task'
          );
          const targets =
            (!props?.at &&
              sel?.kind === 'text' &&
              pathEquals(sel.anchor.path, sel.focus.path) &&
              props?.style !== undefined) ||
            applyLevels ||
            props?.style === 'decimal-outline' ||
            ((props?.type === 'task' || currentTargetsAreTask) &&
              props?.style !== undefined)
              ? collectSameListTargets(rawBlocks, root)
              : rawBlocks;
          const defaultLevelStyles = (
            (ctx.store ?? ctx.state) as
              | {
                  get?: () => { defaultLevelStyles?: DefaultListStyleScheme };
                }
              | undefined
          )?.get?.()?.defaultLevelStyles;
          const freshListId = (): string => {
            const raw = globalThis.crypto?.randomUUID?.().replace(/-/g, '');
            return raw
              ? raw.slice(0, 10)
              : `l${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
          };
          const splitIds = new Map<string, string>();
          const anonRunIds = new Map<string, string>();
          if (applyLevels && validLevels !== null && props?.type !== 'task') {
            const targetPathKeys = new Set<string>();
            const namedTargetIds = new Set<string>();
            const anonByParent = new Map<
              string,
              Array<readonly [number, string]>
            >();
            for (const [block, path] of targets) {
              if (lockedIndentTarget(block)) continue;
              const targetType =
                (props?.type as 'bulleted' | 'numbered' | 'task' | undefined) ??
                normalizeElementListKind(block);
              if (targetType !== 'bulleted' && targetType !== 'numbered') {
                continue;
              }
              const pathKey = path.join(',');
              targetPathKeys.add(pathKey);
              if (typeof block.listId === 'string' && block.listId.length > 0) {
                namedTargetIds.add(block.listId);
              } else {
                const parentKey = path.slice(0, -1).join(',');
                const list = anonByParent.get(parentKey) ?? [];
                list.push([path.at(-1) ?? 0, pathKey]);
                anonByParent.set(parentKey, list);
              }
            }
            if (namedTargetIds.size > 0) {
              const checkSplit = (
                nodes: readonly Descendant[],
                prefix: Path
              ): void => {
                for (let i = 0; i < nodes.length; i += 1) {
                  const n = nodes[i];
                  if (!isElementNode(n)) continue;
                  const p = [...prefix, i];
                  if (
                    typeof n.listId === 'string' &&
                    namedTargetIds.has(n.listId) &&
                    !targetPathKeys.has(p.join(',')) &&
                    !splitIds.has(n.listId)
                  ) {
                    splitIds.set(n.listId, freshListId());
                  }
                  if (n.children.length > 0) checkSplit(n.children, p);
                }
              };
              checkSplit(tx.children(root), []);
            }
            for (const entries of anonByParent.values()) {
              entries.sort((a, b) => a[0] - b[0]);
              let runId = '';
              let prevIndex = -2;
              for (const [idx, pathKey] of entries) {
                if (idx !== prevIndex + 1) runId = freshListId();
                anonRunIds.set(pathKey, runId);
                prevIndex = idx;
              }
            }
          }
          let changed = false;
          for (const [el, path] of targets) {
            if (
              (props?.type !== undefined || props?.indent !== undefined) &&
              !tx.schema.property(el.type, 'indent')
            ) {
              continue;
            }
            if (lockedIndentTarget(el)) continue;
            const patch: Record<string, unknown> = {};
            const pathKey = path.join(',');
            const currentKind = normalizeElementListKind(el);
            const effectiveType =
              (props?.type as 'bulleted' | 'numbered' | 'task' | undefined) ??
              currentKind;
            if (effectiveType === 'bulleted' || effectiveType === 'numbered') {
              if (typeof el.listId === 'string' && splitIds.has(el.listId)) {
                patch.listId = splitIds.get(el.listId);
              } else if (anonRunIds.has(pathKey)) {
                patch.listId = anonRunIds.get(pathKey);
              }
            }
            if (props?.type !== undefined) {
              patch.listType = props.type;
              if (typeof el.indent !== 'number' || el.indent <= 0) {
                patch.indent = 1;
              }
            }
            if (applyLevels) {
              if (
                effectiveType === 'bulleted' ||
                effectiveType === 'numbered'
              ) {
                patch.listLevels = validLevels ?? undefined;
              } else if (el.listLevels !== undefined) {
                patch.listLevels = undefined;
              }
            } else if (
              el.listLevels !== undefined &&
              (effectiveType === 'task' ||
                (props?.type !== undefined &&
                  currentKind !== undefined &&
                  effectiveType !== currentKind))
            ) {
              patch.listLevels = undefined;
            }
            if (props?.indent !== undefined) {
              patch.indent = props.indent;
            }
            const nextDepth = Math.max(
              1,
              typeof (patch.indent ?? el.indent) === 'number' &&
                ((patch.indent ?? el.indent) as number) > 0
                ? Math.floor((patch.indent ?? el.indent) as number)
                : 1
            );
            const nextLevels =
              'listLevels' in patch
                ? readListLevelsObj(patch.listLevels)
                : readListLevelsObj(el.listLevels);
            const nextLevelRule = nextLevels?.[String(nextDepth)];
            if (props?.style !== undefined) {
              if (effectiveType === 'task') {
                patch.listStyle =
                  props.style === 'no-strikethrough'
                    ? 'no-strikethrough'
                    : undefined;
              } else if (props.style === null) {
                patch.listStyle = undefined;
                patch.listStyleType = undefined;
              } else {
                const inheritedStyle =
                  effectiveType &&
                  isCompatibleListLevelStyle(
                    effectiveType,
                    nextLevelRule?.style
                  )
                    ? nextLevelRule?.style
                    : effectiveType
                      ? resolveDefaultListStyle(
                          effectiveType,
                          nextDepth,
                          defaultLevelStyles
                        )
                      : undefined;
                const hasLevelLabel = Boolean(
                  effectiveType &&
                  isCompatibleListLevelLabel(
                    effectiveType,
                    nextLevelRule?.label
                  )
                );
                const matchesDefault =
                  ((effectiveType === 'numbered' &&
                    props.style === 'decimal') ||
                    (effectiveType === 'bulleted' && props.style === 'disc')) &&
                  inheritedStyle === props.style &&
                  !hasLevelLabel;
                patch.listStyle = matchesDefault ? undefined : props.style;
              }
            } else if (
              props?.type === 'task' &&
              el.listStyle !== undefined &&
              el.listStyle !== 'no-strikethrough'
            ) {
              patch.listStyle = undefined;
            }
            if (props?.checked !== undefined) {
              patch.checked = props.checked;
            } else if (props?.type === 'task' && el.checked === undefined) {
              patch.checked = false;
            } else if (
              props?.type !== undefined &&
              props.type !== 'task' &&
              el.checked !== undefined
            ) {
              patch.checked = undefined;
            }
            if (
              Object.entries(patch).some(
                ([key, value]) => !sameValue(el[key], value)
              )
            ) {
              changed = true;
              tx.setNodeProps(path, patch, root);
            }
          }
          return changed;
        },
        toggle: (opts?: {
          readonly type?: string;
          readonly at?: Path | CoreSelection;
        }) => {
          const sel = tx.selection();
          const root =
            opts?.at && 'kind' in opts.at
              ? (getSelectionRoot(opts.at) ??
                (ctx.editor as Editor).read.view.root())
              : (getSelectionRoot(sel) ??
                (ctx.editor as Editor).read.view.root());
          const rawType = opts?.type ?? 'bulleted';
          const listType =
            rawType === 'task' || rawType === 'todo'
              ? 'task'
              : rawType === 'numbered' || rawType === 'decimal'
                ? 'numbered'
                : 'bulleted';
          const blocks = resolveListTargetBlocks(opts?.at ?? sel, root);
          const ed = ctx.editor as Editor;
          const releases = prepareListReleases(ed, tx, blocks, root);
          if (!releases) return false;
          let batchListId: string | undefined;
          const allocateBatchListId = (): string => {
            if (!batchListId) {
              const raw = globalThis.crypto?.randomUUID?.().replace(/-/g, '');
              batchListId = raw
                ? raw.slice(0, 10)
                : `l${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
            }
            return batchListId;
          };
          if (!opts?.at && blocks.length === 1) {
            const [node, path] = blocks[0];
            const current = normalizeElementListKind(node);
            const heading = ed?.kit.pluginsByKey.get('heading');
            const realHeading =
              heading &&
              getPluginLineage(heading.handle) ===
                getPluginLineage(HeadingPlugin);
            if (
              current &&
              current !== listType &&
              !(realHeading && node.type === 'heading')
            ) {
              const siblings = indentSiblings(tx, path, root);
              const at = path.at(-1) ?? 0;
              for (const dir of [-1, 1]) {
                for (
                  let i = at + dir;
                  i >= 0 && i < siblings.length;
                  i += dir
                ) {
                  const sib = siblings[i];
                  if (
                    !isElementNode(sib) ||
                    normalizeElementListKind(sib) !== current ||
                    sib.listId !== node.listId ||
                    sib.indent !== node.indent ||
                    (realHeading && sib.type === 'heading')
                  ) {
                    break;
                  }
                  const boundary = dir === 1 ? sib : siblings[i + 1];
                  if (
                    isElementNode(boundary) &&
                    (boundary.listRestart !== undefined ||
                      boundary.listStart !== undefined)
                  ) {
                    break;
                  }
                  blocks.push([sib, [...path.slice(0, -1), i]]);
                }
              }
            }
          }
          let converted = false;
          for (const [node, path] of blocks) {
            if (!tx.schema.property(node.type, 'indent')) continue;
            if (
              releases.some((r) => isAncestorOrEqualPath(r.container[1], path))
            ) {
              continue;
            }
            const curKind = normalizeElementListKind(node);
            if (curKind === listType) {
              tx.setNodeProps(
                path,
                {
                  checked: undefined,
                  indent:
                    num(node.indent) > 1 ? num(node.indent) - 1 : undefined,
                  listId: undefined,
                  listLevels: undefined,
                  listRestart: undefined,
                  listStart: undefined,
                  listStyle: undefined,
                  listStyleType: undefined,
                  listType: undefined,
                },
                root
              );
            } else {
              let resolvedListId =
                typeof node.listId === 'string' && node.listId.length > 0
                  ? node.listId
                  : undefined;
              if (!resolvedListId) {
                const parentPath = path.slice(0, -1);
                const idx = path.at(-1) ?? 0;
                const parent =
                  parentPath.length === 0
                    ? { children: tx.children(root) }
                    : getNodeAtDoc(tx.getValue(), parentPath, root);
                const siblings =
                  parent &&
                  'children' in parent &&
                  Array.isArray(parent.children)
                    ? (parent.children as readonly Descendant[])
                    : [];
                for (const sibIdx of [idx - 1, idx + 1]) {
                  countWork('list.adopt');
                  const sib = siblings[sibIdx];
                  if (
                    sib &&
                    isElementNode(sib) &&
                    normalizeElementListKind(sib) === listType &&
                    typeof sib.listId === 'string' &&
                    sib.listId.length > 0
                  ) {
                    resolvedListId = sib.listId;
                    break;
                  }
                }
              }
              tx.setNodeProps(
                path,
                {
                  ...(listType === 'task'
                    ? { checked: Boolean(node.checked) }
                    : { checked: undefined }),
                  indent:
                    typeof node.indent === 'number' && node.indent > 0
                      ? node.indent + (curKind ? 0 : 1)
                      : 1,
                  listId: resolvedListId ?? allocateBatchListId(),
                  listType,
                },
                root
              );
            }
            converted = true;
          }
          applyListReleases(tx, releases, listType, allocateBatchListId, root);
          return converted || releases.length > 0;
        },
        upsert: (
          props?: {
            readonly checked?: boolean;
            readonly indent?: number;
            readonly listType?:
              | 'bulleted'
              | 'numbered'
              | 'task'
              | (string & {});
            readonly type?: 'bulleted' | 'numbered' | 'task' | (string & {});
            readonly [key: string]: unknown;
          },
          opts?: {
            readonly after?: Path;
            readonly at?: Path;
            readonly before?: Path;
            readonly replaceEmpty?: boolean;
            readonly root?: string;
            readonly select?: boolean;
          }
        ) => {
          const rawType = props?.type ?? props?.listType ?? 'bulleted';
          const listType =
            rawType === 'task' || rawType === 'todo'
              ? 'task'
              : rawType === 'numbered' || rawType === 'decimal'
                ? 'numbered'
                : 'bulleted';
          const newNode: ElementNode = {
            ...(listType === 'task'
              ? { checked: props?.checked ?? false }
              : {}),
            children: [{ text: '' }],
            indent:
              typeof props?.indent === 'number' && props.indent > 0
                ? props.indent
                : 1,
            listType,
            type: 'paragraph',
          };
          const currentBlock =
            !opts?.after && !opts?.before && !opts?.at
              ? tx.nodes.block()
              : undefined;
          const inserted = tx.blocks.insert(newNode, {
            ...(currentBlock ? { after: currentBlock[1] } : {}),
            replaceEmpty: true,
            ...opts,
          });
          return inserted !== false && inserted !== undefined;
        },
      };
    },
  }).extend(() => ({
    readMiddleware: ({ around }) => [
      around('transfer.nodes', ({ editor, input, next }) => {
        const keys = next() as NodeKey[];
        const result = new Set<NodeKey>();
        const root =
          input?.root ??
          editor.read.view.root() ??
          editor.read.selection()?.root;
        for (const key of keys) {
          result.add(String(key));
          const path = editor.read.nodes.path(key, root);
          if (!path) continue;
          const node = editor.read.node(path, root);
          if (!node || !isElementNode(node) || !node.listType) continue;
          const siblings = editor.read.nodes.children(path.slice(0, -1), root);
          for (
            let index = (path.at(-1) ?? 0) + 1;
            index < siblings.length;
            index++
          ) {
            const child = siblings[index];
            if (
              !isElementNode(child) ||
              num(child.indent) <= num(node.indent, 1)
            ) {
              break;
            }
            const childKey = editor.read.key(child, root);
            if (childKey) result.add(String(childKey));
          }
        }
        return [...result];
      }),
    ],
    commands: ({ around }) => [
      around(
        'transfer.copy',
        ({ editor, input, next }) =>
          transferList(editor, input, 'copy', next) ?? next()
      ),
      around(
        'transfer.move',
        ({ editor, input, next }) =>
          transferList(editor, input, 'move', next) ?? next()
      ),
      around('delete', ({ editor: cmdEditor, next, input }) => {
        if (input?.direction === 'forward') return next();
        if (exitListOnBackwardDelete(cmdEditor)) {
          return true;
        }
        return next();
      }),
      around('insertBreak', ({ editor: cmdEditor, next }) => {
        const selBefore = cmdEditor.read.selection();
        if (
          selBefore?.kind === 'text' &&
          selBefore.anchor.offset === 0 &&
          selBefore.focus.offset === 0 &&
          pathEquals(selBefore.anchor.path, selBefore.focus.path)
        ) {
          const node = cmdEditor.read.node(
            selBefore.anchor.path.slice(0, -1),
            selBefore.root
          );
          if (
            node &&
            isElementNode(node) &&
            normalizeElementListKind(node) &&
            getPlainText([node]) === ''
          ) {
            return cmdEditor.plugin(BaseIndentPlugin).update.decrease();
          }
        }
        return next();
      }),
    ],
  }));

/** Core plugin for pagination flow properties such as keep-with-next and page breaks. */
export const BasePageFlowPlugin =
  /*#__PURE__*/
  _defineCorePlugin({
    commands: ({ editor }) => {
      const setProp = (
        prop:
          | 'keepLinesTogether'
          | 'keepWithNext'
          | 'pageBreakAfter'
          | 'pageBreakBefore'
          | 'widowControl',
        value: boolean | null,
        opts?: {
          readonly at?: any;
          readonly mode?: 'all' | 'highest' | 'lowest';
        }
      ): boolean => {
        let changed = false;
        editor.tx((tx) => {
          const blocks = tx.nodes.blocks({
            ...(opts?.at !== undefined ? { at: opts.at } : {}),
            mode: opts?.mode ?? 'lowest',
          });
          for (const [, path] of blocks) {
            tx.setNodeProps(
              path,
              { [prop]: value === null ? undefined : value },
              tx.selection()?.root
            );
            changed = true;
          }
        });
        return changed;
      };
      return {
        clearPageFlow: (opts?: {
          readonly at?: any;
          readonly mode?: 'all' | 'highest' | 'lowest';
        }) => {
          let changed = false;
          editor.tx((tx) => {
            const blocks = tx.nodes.blocks({
              ...(opts?.at !== undefined ? { at: opts.at } : {}),
              mode: opts?.mode ?? 'lowest',
            });
            for (const [, path] of blocks) {
              tx.setNodeProps(
                path,
                {
                  keepLinesTogether: undefined,
                  keepWithNext: undefined,
                  pageBreakAfter: undefined,
                  pageBreakBefore: undefined,
                  widowControl: undefined,
                },
                tx.selection()?.root
              );
              changed = true;
            }
          });
          return changed;
        },
        setKeepLinesTogether: (
          keepLinesTogether: boolean | null,
          opts?: {
            readonly at?: any;
            readonly mode?: 'all' | 'highest' | 'lowest';
          }
        ) => setProp('keepLinesTogether', keepLinesTogether, opts),
        setKeepWithNext: (
          keepWithNext: boolean | null,
          opts?: {
            readonly at?: any;
            readonly mode?: 'all' | 'highest' | 'lowest';
          }
        ) => setProp('keepWithNext', keepWithNext, opts),
        setPageBreakAfter: (
          pageBreakAfter: boolean | null,
          opts?: {
            readonly at?: any;
            readonly mode?: 'all' | 'highest' | 'lowest';
          }
        ) => setProp('pageBreakAfter', pageBreakAfter, opts),
        setPageBreakBefore: (
          pageBreakBefore: boolean | null,
          opts?: {
            readonly at?: any;
            readonly mode?: 'all' | 'highest' | 'lowest';
          }
        ) => setProp('pageBreakBefore', pageBreakBefore, opts),
        setWidowControl: (
          widowControl: boolean | null,
          opts?: {
            readonly at?: any;
            readonly mode?: 'all' | 'highest' | 'lowest';
          }
        ) => setProp('widowControl', widowControl, opts),
      };
    },
    dom: {
      element: (el: ElementNode) => {
        const attrs: Record<string, string | undefined> = {};
        const style: Record<string, string> = {};
        if (el.keepLinesTogether !== undefined) {
          attrs['data-editor-keep-lines-together'] =
            typeof el.keepLinesTogether === 'boolean' ||
            typeof el.keepLinesTogether === 'number' ||
            typeof el.keepLinesTogether === 'string'
              ? String(el.keepLinesTogether)
              : String(Boolean(el.keepLinesTogether));
        }
        if (el.keepWithNext) {
          attrs['data-editor-keep-with-next'] = 'true';
          style.breakAfter = 'avoid';
        } else if (el.keepWithNext === false) {
          attrs['data-editor-keep-with-next'] = 'false';
        }
        if (el.pageBreakAfter) {
          attrs['data-page-break-after'] = 'true';
        }
        if (el.pageBreakBefore !== undefined) {
          attrs['data-editor-page-break-before'] =
            typeof el.pageBreakBefore === 'boolean' ||
            typeof el.pageBreakBefore === 'number' ||
            typeof el.pageBreakBefore === 'string'
              ? String(el.pageBreakBefore)
              : String(Boolean(el.pageBreakBefore));
        }
        if (el.widowControl !== undefined) {
          attrs['data-editor-widow-control'] =
            typeof el.widowControl === 'boolean' ||
            typeof el.widowControl === 'number' ||
            typeof el.widowControl === 'string'
              ? String(el.widowControl)
              : String(Boolean(el.widowControl));
        }
        return {
          ...(Object.keys(attrs).length > 0 ? { attrs } : {}),
          ...(Object.keys(style).length > 0 ? { style } : {}),
        } as DOMElementSpecHint;
      },
    },
    inject: {
      nodeProps: {
        transformProps: ({
          element,
          props,
        }: {
          readonly element?: ElementNode;
          readonly props?: { readonly style?: Record<string, unknown> };
        }) => {
          if (!element) return undefined;
          const out: Record<string, unknown> = {};
          if (element.keepLinesTogether !== undefined) {
            out['data-editor-keep-lines-together'] =
              typeof element.keepLinesTogether === 'boolean' ||
              typeof element.keepLinesTogether === 'number' ||
              typeof element.keepLinesTogether === 'string'
                ? String(element.keepLinesTogether)
                : String(Boolean(element.keepLinesTogether));
          }
          if (element.keepWithNext !== undefined) {
            out['data-editor-keep-with-next'] =
              typeof element.keepWithNext === 'boolean' ||
              typeof element.keepWithNext === 'number' ||
              typeof element.keepWithNext === 'string'
                ? String(element.keepWithNext)
                : String(Boolean(element.keepWithNext));
            if (element.keepWithNext === true) {
              out.style = {
                ...props?.style,
                breakAfter: 'avoid',
              };
            }
          }
          if (element.pageBreakAfter) {
            out['data-page-break-after'] = 'true';
          }
          if (element.pageBreakBefore !== undefined) {
            out['data-editor-page-break-before'] =
              typeof element.pageBreakBefore === 'boolean' ||
              typeof element.pageBreakBefore === 'number' ||
              typeof element.pageBreakBefore === 'string'
                ? String(element.pageBreakBefore)
                : String(Boolean(element.pageBreakBefore));
          }
          if (element.widowControl !== undefined) {
            out['data-editor-widow-control'] =
              typeof element.widowControl === 'boolean' ||
              typeof element.widowControl === 'number' ||
              typeof element.widowControl === 'string'
                ? String(element.widowControl)
                : String(Boolean(element.widowControl));
          }
          return Object.keys(out).length > 0 ? out : undefined;
        },
      },
    },
    key: 'pageFlow',
    schema: {
      properties: {
        keepLinesTogether: { kind: 'boolean' },
        keepWithNext: { kind: 'boolean' },
        pageBreakAfter: { kind: 'boolean' },
        pageBreakBefore: { kind: 'boolean' },
        widowControl: { kind: 'boolean' },
      },
    },
    options: {
      keepLinesTogether: false,
      keepWithNext: false,
      pageBreakAfter: false,
      pageBreakBefore: false,
      widowControl: false,
    },
    read: ({ editor }) => {
      const readBlock = () => {
        const sel = editor.read.selection();
        const blocks = editor.read.nodes.blocks({
          ...(sel ? { at: sel } : {}),
          mode: 'lowest',
        });
        return blocks[0]?.[0] as Record<string, unknown> | undefined;
      };
      return {
        flow: () => {
          const b = readBlock();
          return {
            ...(typeof b?.keepLinesTogether === 'boolean'
              ? { keepLinesTogether: b.keepLinesTogether }
              : {}),
            ...(typeof b?.keepWithNext === 'boolean'
              ? { keepWithNext: b.keepWithNext }
              : {}),
            ...(typeof b?.pageBreakBefore === 'boolean'
              ? { pageBreakBefore: b.pageBreakBefore }
              : {}),
            ...(typeof b?.widowControl === 'boolean'
              ? { widowControl: b.widowControl }
              : {}),
          };
        },
        keepLinesTogether: () => Boolean(readBlock()?.keepLinesTogether),
        keepWithNext: () => Boolean(readBlock()?.keepWithNext),
        pageBreakBefore: () => Boolean(readBlock()?.pageBreakBefore),
        widowControl: () => Boolean(readBlock()?.widowControl),
      };
    },
  });

/** Core plugin for setting and clearing paragraph border properties. */
export const BaseParagraphBorderPlugin =
  /*#__PURE__*/
  _defineCorePlugin({
    commands: ({ editor }) => ({
      clear: (opts?: BlockStyleTarget) =>
        setBlockProps(
          editor,
          {
            border: undefined,
            paragraphBorder: undefined,
          },
          opts
        ),
      clearBorder: () =>
        setBlockProps(editor, {
          border: undefined,
          paragraphBorder: undefined,
        }),
      set: (
        border: ParagraphBorder | null | undefined,
        opts?: BlockStyleTarget
      ) =>
        setBlockProps(
          editor,
          {
            paragraphBorder:
              border == null ? undefined : normalizeParagraphBorder(border),
          },
          opts
        ),
      setBorder: (border: ParagraphBorder) =>
        setBlockProps(editor, {
          paragraphBorder: normalizeParagraphBorder(border),
        }),
    }),
    inject: {
      nodeProps: {
        dependsOnPath: true,
        dependsOnSiblings: true,
        transformProps: ({
          editor,
          element,
          path,
        }: {
          readonly editor?: Editor;
          readonly element?: ElementNode;
          readonly path?: Path;
        }) => {
          if (!element) return undefined;
          const b = normalizeParagraphBorder(
            (element.paragraphBorder ?? element.border) as
              | ParagraphBorder
              | null
              | undefined
          );
          if (!b) return undefined;
          const width = roundParagraphCssNumber(
            b.width ?? DEFAULT_PARAGRAPH_BORDER_WIDTH
          );
          const borderStyle = b.style ?? DEFAULT_PARAGRAPH_BORDER_STYLE;
          const color = b.color?.trim() || DEFAULT_PARAGRAPH_BORDER_COLOR;
          const stroke = `${width}px ${borderStyle} ${color}`;
          const style: Record<string, string> = {};
          const matches = (offset: number) => {
            if (!editor || !path?.length) return false;
            const index = (path.at(-1) ?? 0) + offset;
            if (index < 0) return false;
            const other = editor.read.node([...path.slice(0, -1), index]);
            if (
              !other ||
              !isElementNode(other) ||
              other.type !== element.type ||
              (other.paragraphShading ?? other.shading) !==
                (element.paragraphShading ?? element.shading)
            ) {
              return false;
            }
            const border = normalizeParagraphBorder(
              (other.paragraphBorder ?? other.border) as
                | ParagraphBorder
                | undefined
            );
            return border && JSON.stringify(border) === JSON.stringify(b);
          };
          if (matches(-1)) {
            style.marginTop = '0px';
            if (b.between) style.borderTop = stroke;
          } else if (b.top) style.borderTop = stroke;
          if (matches(1)) style.marginBottom = '0px';
          else if (b.bottom) style.borderBottom = stroke;
          if (b.left) style.borderLeft = stroke;
          if (b.right) style.borderRight = stroke;
          if (b.padding !== undefined) {
            style.padding = `${roundParagraphCssNumber(b.padding)}px`;
          }
          return {
            'data-editor-paragraph-border': 'true',
            ...(b.between
              ? { 'data-editor-paragraph-border-between': 'true' }
              : {}),
            ...(Object.keys(style).length > 0 ? { style } : {}),
          };
        },
      },
    },
    key: 'paragraphBorder',
  });

/** Core plugin for setting and clearing paragraph background shading. */
export const BaseParagraphShadingPlugin =
  /*#__PURE__*/
  _defineCorePlugin({
    commands: ({ editor }) => ({
      clear: (opts?: BlockStyleTarget) =>
        setBlockProps(
          editor,
          {
            paragraphShading: undefined,
            shading: undefined,
          },
          opts
        ),
      clearShading: () =>
        setBlockProps(editor, {
          paragraphShading: undefined,
          shading: undefined,
        }),
      set: (shading: string | null | undefined) =>
        setBlockProps(editor, {
          paragraphShading: isParagraphShading(shading) ? shading : undefined,
        }),
      setShading: (shading: string) =>
        setBlockProps(editor, {
          paragraphShading: isParagraphShading(shading) ? shading : undefined,
        }),
    }),
    inject: {
      nodeProps: {
        transformProps: ({ element }: { readonly element?: ElementNode }) => {
          if (!element) return undefined;
          const shading = element.paragraphShading ?? element.shading;
          return isParagraphShading(shading)
            ? { style: { backgroundColor: shading } }
            : undefined;
        },
      },
    },
    key: 'paragraphShading',
  });

/** Core plugin for subscript and superscript text marks. */
export const BaseScriptPlugin =
  /*#__PURE__*/
  _defineCorePlugin({
    commands: ({ editor }) => ({
      clear: () => {
        applySelectionMarkValue(editor, 'script', undefined);
        applySelectionMarkValue(editor, 'subscript', undefined);
        return applySelectionMarkValue(editor, 'superscript', undefined);
      },
      set: (value?: 'sub' | 'sup' | (string & {})) => {
        if (value === 'sub') {
          applySelectionMarkValue(editor, 'superscript', undefined);
          applySelectionMarkValue(editor, 'subscript', undefined);
          return applySelectionMarkValue(editor, 'script', 'sub');
        }
        if (value === 'sup') {
          applySelectionMarkValue(editor, 'subscript', undefined);
          applySelectionMarkValue(editor, 'superscript', undefined);
          return applySelectionMarkValue(editor, 'script', 'sup');
        }
        return applySelectionMarkValue(editor, 'script', value);
      },
      toggle: (value?: 'sub' | 'sup' | (string & {})) => {
        const cur = readSelectionMarkValue(editor, 'script');
        const curSub = Boolean(readSelectionMarkValue(editor, 'subscript'));
        const curSup = Boolean(readSelectionMarkValue(editor, 'superscript'));
        if (value === 'sub') {
          const active = cur === 'sub' || curSub;
          applySelectionMarkValue(editor, 'superscript', undefined);
          applySelectionMarkValue(editor, 'subscript', undefined);
          return applySelectionMarkValue(
            editor,
            'script',
            active ? undefined : 'sub'
          );
        }
        if (value === 'sup') {
          const active = cur === 'sup' || curSup;
          applySelectionMarkValue(editor, 'subscript', undefined);
          applySelectionMarkValue(editor, 'superscript', undefined);
          return applySelectionMarkValue(
            editor,
            'script',
            active ? undefined : 'sup'
          );
        }
        return false;
      },
      toggleSubscript: () => toggleMarkOnSelection(editor, 'subscript'),
      toggleSuperscript: () => toggleMarkOnSelection(editor, 'superscript'),
    }),
    dom: {
      leaf: (marks) => {
        const tags: string[] = [];
        if (marks.subscript || marks.script === 'sub') tags.push('sub');
        if (marks.superscript || marks.script === 'sup') tags.push('sup');
        return tags.length > 0 ? { tags } : {};
      },
    },
    key: 'script',
    read: ({ editor }) => ({
      isActive: (value?: unknown) => {
        const cur = readSelectionMarkValue(editor, 'script');
        const curSub = Boolean(readSelectionMarkValue(editor, 'subscript'));
        const curSup = Boolean(readSelectionMarkValue(editor, 'superscript'));
        if (value === 'sub') return cur === 'sub' || curSub;
        if (value === 'sup') return cur === 'sup' || curSup;
        return Boolean(cur) || curSub || curSup;
      },
      value: () => {
        const cur = readSelectionMarkValue(editor, 'script');
        if (cur === 'sub' || cur === 'sup') return cur;
        if (readSelectionMarkValue(editor, 'subscript')) return 'sub';
        if (readSelectionMarkValue(editor, 'superscript')) return 'sup';
        return undefined;
      },
    }),
  });

/** Core plugin for block horizontal text alignment. */
export const BaseTextAlignPlugin =
  /*#__PURE__*/
  _defineCorePlugin({
    commands: ({ editor }) => ({
      clear: (opts?: BlockStyleTarget) =>
        setBlockProps(editor, { align: undefined, textAlign: undefined }, opts),
      set: (align: string | undefined, opts?: BlockStyleTarget) =>
        setBlockProps(editor, { textAlign: align }, opts),
      setAlign: (align: string | undefined) =>
        setBlockProps(editor, { textAlign: align }),
    }),
    schema: ({
      targetElementTypes,
    }: {
      targetElementTypes: readonly string[];
    }) => ({
      properties: {
        textAlign: {
          placement: 'element',
          target: {
            kind: 'types',
            types: targetElementTypes,
          },
          typeChange: 'preserve-if-allowed',
          value: {
            kind: 'enum',
            values: ['left', 'center', 'right', 'justify', 'start', 'end'],
          },
        },
      },
    }),
    targetPlugins: ['paragraph', 'heading'],
    inject: {
      isBlock: true,
      nodeProps: {
        nodeKey: 'textAlign',
        styleKey: 'textAlign',
        transformProps: ({ element }: { readonly element?: ElementNode }) => {
          if (!element) return undefined;
          const align =
            typeof element.textAlign === 'string'
              ? element.textAlign
              : typeof element.align === 'string'
                ? element.align
                : undefined;
          return align ? { style: { textAlign: align } } : undefined;
        },
      },
    },
    key: 'textAlign',
    options: { defaultAlign: 'left' },
    read: ({ editor }) => ({
      value: () =>
        readSelectionBlockValue<string>(editor, 'textAlign') ??
        readSelectionBlockValue<string>(editor, 'align'),
    }),
  });
