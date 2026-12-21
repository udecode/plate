import {
  AuthoredPolicyPort,
  compileHtmlToNodes,
  decodeHtmlEntities,
  type Descendant,
  definePlugin,
  type Editor,
  type ElementNode,
  getNodeAtDoc,
  getPlainText,
  isElementNode,
  isTextNode,
  LockPolicyPort,
  mapPath,
  type Path,
  pathCompare,
  pathEquals,
  type Range,
  type TextNode,
  type Point,
  pluginNodeType,
  RangeApi,
  SelectionApi,
  type Selection,
  type Transaction,
} from '../../core';
import { comparePoints, hasSameLeafMarks } from '../../core/clone';
import { definePlugin as defineLeafPlugin } from '../../core/define-plugin';
import { inputStages } from '../../core/input-stages';
import { nodesBlocks } from '../../core/verbs/nodes';
import type { FeatureStage } from '../../dom/input/features';
import {
  handleCodeBlockPointerDown,
  resolveCodeBlockLineClickPoint,
} from './code-block-input';
import {
  type CodeHighlightLowlight,
  type CodeHighlightPluginState,
  createBaseCodeHighlightPlugin,
} from './code-highlight';
import {
  findInlineLinkEndExit,
  insertTextExitingInlineLink,
} from './link-input';
import { extractSingleUrlMatchingHtml, tryPasteSingleUrl } from './link-paste';

const nextSiblingPath = (p: Path, delta = 1): Path => [
  ...p.slice(0, -1),
  (p.at(-1) ?? 0) + delta,
];

const canSplitLeafAt = (leaf: Descendant | null, offset: number): boolean =>
  Boolean(leaf && isTextNode(leaf) && offset > 0 && offset < leaf.text.length);

function collectLeafPathsInBlockRange(
  getBlock: (index: number) => Descendant | null,
  startPath: Path,
  endPath: Path,
  excludeStart: boolean,
  excludeEnd: boolean
): Path[] {
  const firstBlock = startPath[0] ?? 0;
  const lastBlock = endPath[0] ?? firstBlock;
  const out: Path[] = [];
  const walk = (node: Descendant, p: Path) => {
    if (isTextNode(node)) {
      const cmpStart = pathCompare(p, startPath);
      const cmpEnd = pathCompare(p, endPath);
      if (
        cmpStart < 0 ||
        cmpEnd > 0 ||
        (excludeStart && cmpStart === 0) ||
        (excludeEnd && cmpEnd === 0)
      ) {
        return;
      }
      out.push(p);
      return;
    }
    if (isElementNode(node)) {
      for (let i = 0; i < node.children.length; i += 1) {
        walk(node.children[i], [...p, i]);
      }
    }
  };
  for (let bi = firstBlock; bi <= lastBlock; bi += 1) {
    const block = getBlock(bi);
    if (block) walk(block, [bi]);
  }
  return out;
}

const isTableCellType = (type: string): boolean =>
  type === 'td' ||
  type === 'th' ||
  type === 'tableCell' ||
  type === 'tableHeaderCell' ||
  type === 'tableHeader' ||
  type === 'table-cell' ||
  type === 'table-header';

const isTableRowType = (type: string): boolean =>
  type === 'tr' || type === 'tableRow' || type === 'table-row';

function resolveTableCellCoord(
  ed: Editor,
  path: Path,
  root?: string
): {
  readonly colIdx: number;
  readonly rowIdx: number;
  readonly table: ElementNode;
  readonly tablePath: Path;
} | null {
  for (let depth = path.length; depth >= 3; depth -= 1) {
    const cellPath = path.slice(0, depth);
    const cellNode = ed.read.node(cellPath, root);
    if (
      !cellNode ||
      !isElementNode(cellNode) ||
      !isTableCellType(cellNode.type)
    ) {
      continue;
    }
    const rowPath = cellPath.slice(0, -1);
    const rowNode = ed.read.node(rowPath, root);
    if (!rowNode || !isElementNode(rowNode) || !isTableRowType(rowNode.type)) {
      continue;
    }
    const tablePath = cellPath.slice(0, -2);
    const tableNode = ed.read.node(tablePath, root);
    if (tableNode && isElementNode(tableNode) && tableNode.type === 'table') {
      const colIdx = cellPath.at(-1);
      const rowIdx = cellPath.at(-2);
      if (colIdx !== undefined && rowIdx !== undefined) {
        return {
          colIdx,
          rowIdx,
          table: tableNode,
          tablePath,
        };
      }
    }
  }
  return null;
}

function resolveSelectedCellPaths(
  ed: Editor,
  sel: Selection
): {
  readonly paths: readonly Path[];
  readonly root: string | undefined;
} | null {
  if (sel.kind === 'grid') {
    const root = sel.root ?? undefined;
    if (
      'paths' in sel &&
      Array.isArray((sel as { readonly paths?: unknown }).paths) &&
      (sel as { readonly paths: readonly Path[] }).paths.length > 0
    ) {
      return {
        paths: (sel as { readonly paths: readonly Path[] }).paths,
        root,
      };
    }
    const minRow = Math.min(sel.anchorCell[0], sel.focusCell[0]);
    const maxRow = Math.max(sel.anchorCell[0], sel.focusCell[0]);
    const minCol = Math.min(sel.anchorCell[1], sel.focusCell[1]);
    const maxCol = Math.max(sel.anchorCell[1], sel.focusCell[1]);
    const derived: Path[] = [];
    for (let r = minRow; r <= maxRow; r += 1) {
      for (let c = minCol; c <= maxCol; c += 1) {
        const p: Path = [...sel.tablePath, r, c];
        if (ed.read.node(p, root)) derived.push(p);
      }
    }
    return derived.length > 0 ? { paths: derived, root } : null;
  }
  if (sel.kind === 'node' && sel.paths.length > 0) {
    const root = typeof sel.root === 'string' ? sel.root : undefined;
    const allCells = sel.paths.every((p) => {
      const node = ed.read.node(p, root);
      return Boolean(node && isElementNode(node) && isTableCellType(node.type));
    });
    if (allCells) {
      return { paths: sel.paths, root };
    }
  }
  if (sel.kind === 'text') {
    const root = typeof sel.root === 'string' ? sel.root : undefined;
    const anchorCell = resolveTableCellCoord(ed, sel.anchor.path, root);
    const focusCell = resolveTableCellCoord(ed, sel.focus.path, root);
    if (
      anchorCell &&
      focusCell &&
      pathEquals(anchorCell.tablePath, focusCell.tablePath) &&
      (anchorCell.rowIdx !== focusCell.rowIdx ||
        anchorCell.colIdx !== focusCell.colIdx)
    ) {
      const minRow = Math.min(anchorCell.rowIdx, focusCell.rowIdx);
      const maxRow = Math.max(anchorCell.rowIdx, focusCell.rowIdx);
      const minCol = Math.min(anchorCell.colIdx, focusCell.colIdx);
      const maxCol = Math.max(anchorCell.colIdx, focusCell.colIdx);
      const paths: Path[] = [];
      for (let r = minRow; r <= maxRow; r += 1) {
        const rowNode = anchorCell.table.children[r];
        if (
          !rowNode ||
          !isElementNode(rowNode) ||
          !isTableRowType(rowNode.type)
        ) {
          continue;
        }
        for (let c = minCol; c <= maxCol; c += 1) {
          const cellNode = rowNode.children[c];
          if (
            cellNode &&
            isElementNode(cellNode) &&
            isTableCellType(cellNode.type)
          ) {
            paths.push([...anchorCell.tablePath, r, c]);
          }
        }
      }
      if (paths.length > 0) {
        return { paths, root };
      }
    }
  }
  return null;
}

function collectTextLeavesInPaths(
  ed: Editor,
  paths: readonly Path[],
  root?: string
): Array<{
  readonly leaf: Extract<Descendant, { readonly text: string }>;
  readonly path: Path;
}> {
  const out: Array<{
    readonly leaf: Extract<Descendant, { readonly text: string }>;
    readonly path: Path;
  }> = [];
  const walk = (node: Descendant, p: Path) => {
    if (isTextNode(node)) {
      out.push({ leaf: node, path: p });
      return;
    }
    if (isElementNode(node)) {
      for (let i = 0; i < node.children.length; i += 1) {
        walk(node.children[i], [...p, i]);
      }
    }
  };
  for (const p of paths) {
    const node = ed.read.node(p, root);
    if (node) walk(node, p);
  }
  return out;
}

function toggleMarkAt(ed: Editor, mark: string): void {
  const sel = ed.read.selection();
  if (!sel) return;

  const cellSelection = resolveSelectedCellPaths(ed, sel);
  if (cellSelection) {
    const leaves = collectTextLeavesInPaths(
      ed,
      cellSelection.paths,
      cellSelection.root
    );
    if (leaves.length === 0) return;
    const nonEmpty = leaves.filter(({ leaf }) => leaf.text.length > 0);
    const allActive =
      nonEmpty.length > 0
        ? nonEmpty.every(({ leaf }) => Boolean(leaf[mark]))
        : leaves.every(({ leaf }) => Boolean(leaf[mark]));
    const nextVal = allActive ? undefined : true;
    ed.tx((tx) => {
      for (const { path } of leaves) {
        tx.setLeafMarks(path, { [mark]: nextVal }, cellSelection.root);
      }
    });
    return;
  }

  if (sel.kind !== 'text') return;

  const cmp = comparePoints(sel.anchor, sel.focus);
  const backward = cmp > 0;
  const start = backward ? sel.focus : sel.anchor;
  const end = backward ? sel.anchor : sel.focus;
  const rootField = sel.root !== undefined ? { root: sel.root } : {};
  const buildSel = (nextStart: Point, nextEnd: Point) => ({
    anchor: backward ? nextEnd : nextStart,
    focus: backward ? nextStart : nextEnd,
    kind: 'text' as const,
    ...rootField,
  });

  // Collapsed selection: toggle stored marks for upcoming typing while preserving sibling marks.
  if (cmp === 0) {
    const leaf = ed.read.node(start.path, sel.root);
    const curMarks = ed.read.marks();
    const leafMarks: Record<string, unknown> = {};
    if (leaf && isTextNode(leaf)) {
      for (const [k, v] of Object.entries(leaf)) {
        if (k !== 'text' && v !== undefined && v !== false) leafMarks[k] = v;
      }
    }
    const baseMarks: Record<string, unknown> =
      curMarks !== null ? { ...curMarks } : { ...leafMarks };
    const active = Boolean(
      Object.hasOwn(baseMarks, mark) ? baseMarks[mark] : leafMarks[mark]
    );
    if (active) {
      if (leafMarks[mark]) baseMarks[mark] = false;
      else delete baseMarks[mark];
    } else {
      baseMarks[mark] = true;
    }
    ed.tx((tx) => {
      tx.setStoredMarks(Object.keys(baseMarks).length > 0 ? baseMarks : null);
    });
    return;
  }

  // Same text leaf partial or full toggle: split leaf only (never block) and keep valid selection.
  if (pathEquals(start.path, end.path)) {
    const leaf = ed.read.node(start.path, sel.root);
    if (!leaf || !isTextNode(leaf)) return;
    const from = Math.max(0, Math.min(start.offset, leaf.text.length));
    const to = Math.max(from, Math.min(end.offset, leaf.text.length));
    const nextVal = leaf[mark] ? undefined : true;
    ed.tx((tx) => {
      if (to < leaf.text.length) tx.splitLeaf(start.path, to, sel.root);
      if (from > 0) tx.splitLeaf(start.path, from, sel.root);
      const targetPath = nextSiblingPath(start.path, from > 0 ? 1 : 0);
      tx.setLeafMarks(targetPath, { [mark]: nextVal }, sel.root);
      tx.setSelection(
        buildSel(
          { offset: 0, path: targetPath },
          { offset: to - from, path: targetPath }
        )
      );
    });
    return;
  }

  // Multi-leaf range: O(selected blocks) traversal, split partial boundary leaves, exclude zero-length boundary slices.
  const startLeaf = ed.read.node(start.path, sel.root);
  const endLeaf = ed.read.node(end.path, sel.root);
  const excludeStart = Boolean(
    startLeaf && isTextNode(startLeaf) && start.offset >= startLeaf.text.length
  );
  const excludeEnd = end.offset === 0;
  const leafPaths = collectLeafPathsInBlockRange(
    (bi) => ed.read.blockAt(bi, sel.root),
    start.path,
    end.path,
    excludeStart,
    excludeEnd
  );
  if (leafPaths.length === 0) return;
  const firstLeaf = ed.read.node(leafPaths[0], sel.root);
  if (!firstLeaf || !isTextNode(firstLeaf)) return;
  const nextVal = firstLeaf[mark] ? undefined : true;
  const splitEnd = canSplitLeafAt(endLeaf, end.offset);
  const splitStart = canSplitLeafAt(startLeaf, start.offset);

  ed.tx((tx) => {
    if (splitEnd) tx.splitLeaf(end.path, end.offset, sel.root);
    if (splitStart) tx.splitLeaf(start.path, start.offset, sel.root);
    const nextStartPath = splitStart ? nextSiblingPath(start.path) : start.path;
    const nextEndPath: Path = splitStart
      ? (mapPath(
          end.path,
          {
            kind: 'splitNode',
            path: start.path,
            position: start.offset,
            props: {},
            ...rootField,
          },
          sel.root
        ) ?? end.path)
      : end.path;
    const val = tx.getValue();
    const formattedLeafPaths = collectLeafPathsInBlockRange(
      (bi) => getNodeAtDoc(val, [bi], sel.root),
      nextStartPath,
      nextEndPath,
      excludeStart,
      excludeEnd
    );
    for (const lp of formattedLeafPaths) {
      tx.setLeafMarks(lp, { [mark]: nextVal }, sel.root);
    }
    let nextEndPoint: Point = { offset: end.offset, path: nextEndPath };
    if (excludeEnd && formattedLeafPaths.length > 0) {
      const lastFormattedPath = formattedLeafPaths.at(-1);
      if (lastFormattedPath) {
        const lastFormattedLeaf = getNodeAtDoc(
          tx.getValue(),
          lastFormattedPath,
          sel.root
        );
        if (lastFormattedLeaf && isTextNode(lastFormattedLeaf)) {
          nextEndPoint = {
            offset: lastFormattedLeaf.text.length,
            path: lastFormattedPath,
          };
        }
      }
    }
    tx.setSelection(
      buildSel(
        { offset: splitStart ? 0 : start.offset, path: nextStartPath },
        nextEndPoint
      )
    );
  });
}

function isMarkActive(ed: Editor, mark: string): boolean {
  const sel = ed.read.selection();
  if (!sel) return false;
  const cellSelection = resolveSelectedCellPaths(ed, sel);
  if (cellSelection) {
    const leaves = collectTextLeavesInPaths(
      ed,
      cellSelection.paths,
      cellSelection.root
    );
    const nonEmpty = leaves.filter(({ leaf }) => leaf.text.length > 0);
    return (
      nonEmpty.length > 0 && nonEmpty.every(({ leaf }) => Boolean(leaf[mark]))
    );
  }
  if (sel.kind !== 'text') return false;
  const curMarks = ed.read.marks();
  if (curMarks !== null && Object.hasOwn(curMarks, mark)) {
    return Boolean(curMarks[mark]);
  }
  const leaf = ed.read.node(sel.anchor.path, sel.root);
  return Boolean(leaf && isTextNode(leaf) && leaf[mark]);
}

const defineMarkPlugin = <const TKey extends string>(
  key: TKey,
  shortcut?: string
) =>
  definePlugin({
    commands: ({ editor }) => ({ toggle: () => toggleMarkAt(editor, key) }),
    key,
    read: ({ editor }) => ({ isActive: () => isMarkActive(editor, key) }),
    schema: { mark: { key } },
    ...(shortcut
      ? {
          shortcuts: {
            toggle: { keys: shortcut },
          },
        }
      : {}),
  });

const clampHeadingLevel = (raw: unknown): number => {
  const n = Number(raw);
  return Number.isFinite(n) ? Math.min(6, Math.max(1, Math.floor(n))) : 1;
};

interface BlockUpsertOptions {
  readonly reuse?: boolean;
  readonly after?: Path;
  readonly at?: Path;
  readonly before?: Path;
  readonly replaceEmpty?: boolean;
  readonly root?: string;
  readonly select?: boolean;
}

function upsertBlockInTx(
  tx: Transaction,
  node: ElementNode,
  opts?: BlockUpsertOptions
): boolean {
  const currentBlock =
    !opts?.after && !opts?.before && !opts?.at ? tx.nodes.block() : undefined;
  const inserted = tx.blocks.insert(node, {
    ...(currentBlock ? { after: currentBlock[1] } : {}),
    replaceEmpty: true,
    ...opts,
  });
  return inserted !== false && inserted !== undefined;
}

const DEFAULT_LINK_ALLOWED_SCHEMES: readonly string[] =
  /*#__PURE__*/
  Object.freeze(['http', 'https', 'mailto', 'tel']);

const LINK_NAVIGATION_FLOOR =
  /*#__PURE__*/
  new Set([
    'blob',
    'data',
    'filesystem',
    'javascript',
    'jscript',
    'livescript',
    'vbscript',
  ]);
const DRAFT_SCHEME_RE = /^([a-z][a-z\d+.-]*):/iu;
const DRAFT_HIERARCHICAL_RE = /^[a-z][a-z\d+.-]*:\/\//iu;
const DRAFT_RELATIVE_RE = /^(?:[#/?]|\.{1,2}\/)/u;
const DRAFT_WEB_WITHOUT_SLASHES_RE = /^https?:(?!\/\/)/iu;
const DRAFT_EMAIL_RE = /^[^\s#/:?@]+@[^\s#/:?@]+\.[^\s#/:?@]+$/u;
const DRAFT_LOCALHOST_RE = /^localhost(?::\d+)?(?:[#/?][^\t\n\r]*)?$/iu;
const DRAFT_HOST_RE =
  /^(?:(?:\d{1,3}\.){3}\d{1,3}|(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+(?:\p{L}{2,}|xn--[a-z\d-]+))(?::\d+)?(?:[#/?][^\t\n\r]*)?$/iu;
const LINK_INVISIBLE_FORMAT_RE = /[\p{Cf}\u180E\u2028\u2029]/u;

function hasAsciiControlChar(raw: string): boolean {
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function trimAsciiSpaces(raw: string): string {
  let start = 0;
  let end = raw.length;
  while (start < end && raw.charCodeAt(start) === 0x20) start += 1;
  while (end > start && raw.charCodeAt(end - 1) === 0x20) end -= 1;
  return raw.slice(start, end);
}

function isMalformedLinkUrl(raw: string): boolean {
  return (
    hasAsciiControlChar(raw) ||
    raw.includes('\\') ||
    raw.startsWith('//') ||
    LINK_INVISIBLE_FORMAT_RE.test(raw)
  );
}

function encodeSafeLinkUrlInput(raw: string): string | undefined {
  const trimmed = trimAsciiSpaces(raw);
  if (
    trimmed === '' ||
    trimmed !== trimmed.trim() ||
    isMalformedLinkUrl(trimmed)
  ) {
    return undefined;
  }
  try {
    return trimmed
      .split(/(%[\dA-Fa-f]{2})/)
      .map((part) =>
        /^%[\dA-Fa-f]{2}$/.test(part)
          ? part
          : encodeURI(part).replaceAll('%25', '%')
      )
      .join('');
  } catch (error) {
    if (error instanceof URIError) return undefined;
    throw error;
  }
}

function isScriptCapableLinkUrl(raw: string): boolean {
  let decoded = raw;
  for (let i = 0; i < 5; i += 1) {
    const next = decodeHtmlEntities(decoded);
    if (next === decoded) break;
    decoded = next;
  }
  let compact = '';
  for (const ch of decoded) {
    const code = ch.codePointAt(0) ?? 0;
    if (
      code <= 0x20 ||
      (code >= 0x7f && code <= 0x9f) ||
      /[\s\p{Cf}\u180E]/u.test(ch)
    ) {
      continue;
    }
    compact += ch;
  }
  const scheme = DRAFT_SCHEME_RE.exec(compact)?.[1]?.toLowerCase();
  return scheme !== undefined && LINK_NAVIGATION_FLOOR.has(scheme);
}

function decideNavigationLinkUrl(
  value: string,
  allowedSchemes: readonly string[]
):
  | Readonly<{ ok: true; url: string }>
  | Readonly<{ ok: false; reason: 'empty' | 'malformed' | 'scheme' }> {
  const url = trimAsciiSpaces(value);
  if (url === '') return { ok: false, reason: 'empty' };
  if (isMalformedLinkUrl(url) || url !== url.trim()) {
    return { ok: false, reason: 'malformed' };
  }
  if (isScriptCapableLinkUrl(url)) {
    return { ok: false, reason: 'scheme' };
  }
  const scheme = DRAFT_SCHEME_RE.exec(url)?.[1]?.toLowerCase();
  if (scheme === undefined) {
    if (/^[^/?#]*:/u.test(url) || /\s/u.test(url)) {
      return { ok: false, reason: 'malformed' };
    }
    return { ok: true, url };
  }
  if (
    LINK_NAVIGATION_FLOOR.has(scheme) ||
    !allowedSchemes.some((allowed) => allowed.toLowerCase() === scheme)
  ) {
    return { ok: false, reason: 'scheme' };
  }
  if (
    (scheme === 'http' || scheme === 'https') &&
    !DRAFT_HIERARCHICAL_RE.test(url)
  ) {
    return { ok: false, reason: 'malformed' };
  }
  try {
    const parsed = new URL(url);
    if (parsed.protocol.slice(0, -1).toLowerCase() !== scheme) {
      return { ok: false, reason: 'malformed' };
    }
    if (
      (scheme === 'http' || scheme === 'https') &&
      (!parsed.hostname || /\s/.test(url))
    ) {
      return { ok: false, reason: 'malformed' };
    }
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  return { ok: true, url };
}

function resolveLinkAllowedSchemes(
  stateOrStore: unknown,
  options?: unknown
): readonly string[] {
  const fromStore =
    stateOrStore &&
    typeof stateOrStore === 'object' &&
    typeof (stateOrStore as { readonly get?: unknown }).get === 'function'
      ? (stateOrStore as { readonly get: (key: string) => unknown }).get(
          'allowedSchemes'
        )
      : undefined;
  if (Array.isArray(fromStore)) {
    return fromStore.filter((s): s is string => typeof s === 'string');
  }
  const optRec =
    options && typeof options === 'object'
      ? (options as {
          readonly allowedSchemes?: unknown;
          readonly initialState?: { readonly allowedSchemes?: unknown };
        })
      : undefined;
  const fromOpts =
    optRec?.allowedSchemes ?? optRec?.initialState?.allowedSchemes;
  if (Array.isArray(fromOpts)) {
    return fromOpts.filter((s): s is string => typeof s === 'string');
  }
  return DEFAULT_LINK_ALLOWED_SCHEMES;
}

function parseLinkDraftUrl(
  rawInput: string,
  allowedSchemes: readonly string[] = DEFAULT_LINK_ALLOWED_SCHEMES
):
  | Readonly<{ ok: true; url: string }>
  | Readonly<{ ok: false; reason: 'disallowed' | 'empty' | 'invalid' }> {
  const draft = rawInput.trim();
  if (!draft) return { ok: false, reason: 'empty' };
  if (draft.startsWith('//') || DRAFT_WEB_WITHOUT_SLASHES_RE.test(draft)) {
    return { ok: false, reason: 'invalid' };
  }

  let candidate: string | undefined;
  if (DRAFT_RELATIVE_RE.test(draft) || DRAFT_HIERARCHICAL_RE.test(draft)) {
    candidate = draft;
  } else {
    const scheme = DRAFT_SCHEME_RE.exec(draft)?.[1]?.toLowerCase();
    if (
      scheme !== undefined &&
      (allowedSchemes.some((allowed) => allowed.toLowerCase() === scheme) ||
        DEFAULT_LINK_ALLOWED_SCHEMES.includes(scheme))
    ) {
      candidate = draft;
    } else if (isScriptCapableLinkUrl(draft)) {
      candidate = draft;
    } else if (DRAFT_EMAIL_RE.test(draft)) {
      candidate = `mailto:${draft}`;
    } else if (DRAFT_LOCALHOST_RE.test(draft)) {
      candidate = `http://${draft}`;
    } else if (DRAFT_HOST_RE.test(draft)) {
      candidate = `https://${draft}`;
    }
  }

  if (candidate === undefined) return { ok: false, reason: 'invalid' };

  const encoded = encodeSafeLinkUrlInput(candidate);
  if (encoded === undefined) return { ok: false, reason: 'invalid' };

  const decision = decideNavigationLinkUrl(encoded, allowedSchemes);
  if (decision.ok) return { ok: true, url: decision.url };
  return {
    ok: false,
    reason: decision.reason === 'scheme' ? 'disallowed' : 'invalid',
  };
}

function hasLoneSurrogate(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0xd8_00 && code <= 0xdb_ff) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0;
      if (next < 0xdc_00 || next > 0xdf_ff) return true;
      i += 1;
    } else if (code >= 0xdc_00 && code <= 0xdf_ff) {
      return true;
    }
  }
  return false;
}

function admitLinkUrl(
  rawUrl: string,
  allowedSchemes: readonly string[] = DEFAULT_LINK_ALLOWED_SCHEMES
): string | null {
  if (hasLoneSurrogate(rawUrl)) return null;
  const encoded = encodeSafeLinkUrlInput(rawUrl);
  if (encoded === undefined) return null;
  const decision = decideNavigationLinkUrl(encoded, allowedSchemes);
  return decision.ok ? decision.url : null;
}

/** Headless plugin providing paragraph block nodes and reset shortcuts. */
export const ParagraphPlugin =
  /*#__PURE__*/
  defineLeafPlugin({
    key: 'paragraph',
    node: { type: 'paragraph' },
    shortcuts: {
      toggle: {
        handler: ({ editor }) =>
          editor.plugin({ key: 'paragraph' }).update.toggle(),
        keys: ['Mod+Alt+digit0', 'Mod+Shift+digit0'],
      },
    },
    update: (ctx) => {
      const tx = ctx.tx as Transaction;
      return {
        toggle: () => {
          const root = tx.selection()?.root;
          const targets = selectedBlocks(tx).filter(
            ([block, path]) =>
              block.type === 'summary' || canRetype(tx, path, 'paragraph', root)
          );
          if (!targets.length) return false;
          for (const [block, path] of targets) {
            tx.setNodeProps(
              path,
              block.type === 'summary'
                ? { level: undefined }
                : { type: 'paragraph', level: undefined },
              root
            );
          }
          return true;
        },
        upsert: (
          props?: Readonly<Record<string, unknown>>,
          opts?: BlockUpsertOptions
        ): boolean => {
          const node: ElementNode = {
            ...props,
            children: Array.isArray(props?.children)
              ? (props.children as readonly Descendant[])
              : [{ text: '' }],
            type: 'paragraph',
          };
          return upsertBlockInTx(tx, node, opts);
        },
      };
    },
  });

type BlockEntry = readonly [ElementNode, Path];

function selectedBlocks(
  tx: Transaction,
  at?: Path,
  root = tx.selection()?.root
) {
  const sel = tx.selection();
  if (!at && !sel) return [];
  const targets = at ? [at] : sel?.kind === 'node' ? sel.paths : [sel];
  const entries = new Map<string, BlockEntry>();
  for (const target of targets) {
    for (const entry of nodesBlocks(tx, { at: target, mode: 'lowest', root })) {
      entries.set(entry[1].join(','), entry);
    }
  }
  return [...entries.values()].sort((a, b) => pathCompare(a[1], b[1]));
}

function blockRuns(blocks: BlockEntry[]) {
  const runs: BlockEntry[][] = [];
  for (const entry of blocks) {
    const previous = runs.at(-1)?.at(-1);
    if (previous && pathEquals(nextSiblingPath(previous[1]), entry[1])) {
      runs.at(-1)?.push(entry);
    } else runs.push([entry]);
  }
  return runs;
}

function canRetype(
  tx: Transaction,
  path: Path,
  type: string,
  root?: string,
  level?: number
) {
  const parent =
    path.length > 1
      ? getNodeAtDoc(tx.getValue(), path.slice(0, -1), root)
      : undefined;
  if (parent && isElementNode(parent)) {
    const prefix = tx.schema.nodes.get(parent.type)?.contentPrefix?.[
      path.at(-1) ?? 0
    ];
    if (prefix) return prefix.type === type;
    return tx.schema.canInsert(parent.type, type);
  }
  const slot =
    !root || root === 'main'
      ? tx.schema.rootConstraint?.prefix[path[0]]
      : undefined;
  if (slot) {
    return (
      slot.type === type &&
      (slot.properties.level === undefined || slot.properties.level === level)
    );
  }
  return tx.schema.canInsert('root', type, root);
}

/** Set or toggle a common heading level across the selected blocks. */
const BaseHeading =
  /*#__PURE__*/
  definePlugin({
    commands: ({ editor }) => ({
      setHeading: (path: Path, level: 1 | 2 | 3 | 4 | 5 | 6) => {
        editor.tx((tx) =>
          tx.plugin({ key: 'heading' }).setLevel(level, { at: path })
        );
      },
    }),
    dom: {
      element: (el) => ({
        tag: /^h[1-6]$/.test(el.type)
          ? el.type
          : `h${clampHeadingLevel(el.level)}`,
      }),
    },
    initialState: () => ({
      levels: [1, 2, 3, 4, 5, 6] as ReadonlyArray<1 | 2 | 3 | 4 | 5 | 6>,
    }),
    key: 'heading',
    node: { type: 'heading' },
    rules: { merge: { removeEmpty: true } },
    read: ({ editor }) => ({
      canSetLevel: (level: number) =>
        editor.can((tx) => tx.plugin({ key: 'heading' }).setLevel(level)),
      isActive: (opts?: { readonly level?: number }) => {
        const sel = editor.read.selection();
        if (!sel || sel.kind !== 'text') return false;
        const above = editor.read.nodes.above({
          at: sel.anchor.path,
          root: sel.root,
          type: 'heading',
        });
        if (above) {
          if (opts?.level !== undefined) {
            return above[0].level === opts.level;
          }
          return true;
        }
        const summaryAbove = editor.read.nodes.above({
          at: sel.anchor.path,
          root: sel.root,
          type: 'summary',
        });
        if (summaryAbove && typeof summaryAbove[0].level === 'number') {
          if (opts?.level !== undefined) {
            return summaryAbove[0].level === opts.level;
          }
          return true;
        }
        return false;
      },
      level: (node: unknown): number | undefined => {
        if (!node || typeof node !== 'object') return undefined;
        const el = node as {
          readonly level?: unknown;
          readonly type?: unknown;
        };
        if (typeof el.type !== 'string') return undefined;
        if (el.type === 'heading') {
          const raw = Number(el.level);
          return Number.isFinite(raw) && raw >= 1 && raw <= 6
            ? Math.floor(raw)
            : 1;
        }
        if (el.type === 'summary') {
          const raw = Number(el.level);
          return Number.isFinite(raw) && raw >= 1 && raw <= 6
            ? Math.floor(raw)
            : undefined;
        }
        const match = /^h([1-6])$/.exec(el.type);
        return match ? Number(match[1]) : undefined;
      },
    }),
    update: (ctx) => {
      const tx = ctx.tx as Transaction;
      const editor = ctx.editor as Editor;
      const instance = editor.plugin({ key: 'heading' });
      const { type } = instance.schema;
      const allowed = (level: number) =>
        instance.state.get('levels').includes(level);
      const change = (
        level: number,
        toggle: boolean,
        opts?: { at?: Path; root?: string }
      ) => {
        if (!allowed(level)) return false;
        const selection = tx.selection();
        const root =
          opts?.root ?? (selection ? SelectionApi.root(selection) : undefined);
        const targets = selectedBlocks(tx, opts?.at, root).filter(
          ([block]) => !tx.schema.isVoid(block.type)
        );
        const reset =
          toggle &&
          targets.every(
            ([block]) =>
              (block.type === type || block.type === 'summary') &&
              block.level === level
          );
        const nextType = reset ? 'paragraph' : type;
        const nextLevel = reset ? undefined : level;
        const editable = targets.filter(
          ([block, path]) =>
            block.type === 'summary' ||
            canRetype(tx, path, nextType, root, nextLevel)
        );
        if (
          !editable.length ||
          (!reset && editable.length !== targets.length)
        ) {
          return false;
        }
        for (const [block, path] of editable) {
          tx.setNodeProps(
            path,
            block.type === 'summary'
              ? { level: nextLevel }
              : { level: nextLevel, type: nextType },
            root
          );
        }
        return true;
      };
      type HeadingInsertProps = {
        readonly level?: number;
        readonly [key: string]: unknown;
      };
      const insert = (
        props?: HeadingInsertProps,
        opts?: BlockUpsertOptions
      ) => {
        const level = props?.level ?? 1;
        if (!allowed(level)) return false;
        return upsertBlockInTx(
          tx,
          {
            ...props,
            children: Array.isArray(props?.children)
              ? props.children
              : [{ text: '' }],
            level,
            type,
          },
          opts
        );
      };
      return {
        setLevel: (level: number, opts?: { at?: Path; root?: string }) =>
          change(level, false, opts),
        toggle: (opts?: { readonly level?: number } | number) =>
          change(typeof opts === 'number' ? opts : (opts?.level ?? 1), true),
        insert: (props?: HeadingInsertProps, opts?: BlockUpsertOptions) =>
          insert(props, {
            reuse: tx.nodes.block()?.[0].level !== (props?.level ?? 1),
            ...opts,
          }),
        upsert: insert,
      };
    },
  });

/** Edit heading levels and handle deletion at heading boundaries. */
export const HeadingPlugin =
  /*#__PURE__*/
  BaseHeading.extend(() => ({
    commands: ({ around }) => [
      around('insertBreak', ({ tx, next }) => {
        const before = tx.nodes.block();
        const result = next();
        if (before?.[0].type !== 'heading' || before[1].length !== 1) {
          return result;
        }
        const after = tx.nodes.block();
        const root = tx.selection()?.root;
        if (
          after?.[0].type === 'heading' &&
          pathEquals(after[1], nextSiblingPath(before[1])) &&
          !getPlainText(after[0].children) &&
          canRetype(tx, after[1], 'paragraph', root)
        ) {
          tx.setNodeProps(
            after[1],
            { type: 'paragraph', level: undefined },
            root
          );
        }
        return result;
      }),
      around('delete', ({ editor, tx, input, next }) => {
        const sel = tx.selection();
        if (
          input?.direction === 'forward' ||
          sel?.kind !== 'text' ||
          comparePoints(sel.anchor, sel.focus) ||
          sel.anchor.offset ||
          sel.anchor.path.at(-1)
        ) {
          return next();
        }
        const block = tx.nodes.block();
        if (!block) return next();
        const [node, path] = block;
        if (
          editor
            .getPort(AuthoredPolicyPort)
            ?.reviewOf?.(node)
            ?.marks?.some((mark) => mark.kind === 'join')
        ) {
          return next();
        }
        if (
          path.length === 1 &&
          path[0] > 0 &&
          tx.schema.rootConstraint?.prefix[path[0] - 1]?.type === 'heading'
        ) {
          const prev = tx.nodes.get([path[0] - 1], sel.root)?.[0];
          if (
            prev &&
            isElementNode(prev) &&
            !getPlainText(prev.children) &&
            tx.children(sel.root).length > (tx.schema.rootMin ?? 0)
          ) {
            tx.removeNodes([], path[0], 1, sel.root);
            tx.removeNodes([path[0] - 1], 0, prev.children.length, sel.root);
            tx.insertNodes([path[0] - 1], 0, node.children, sel.root);
            tx.selection.set(tx.points.start([path[0] - 1], sel.root));
            return true;
          }
        }
        if (
          node.type !== 'heading' ||
          !canRetype(tx, path, 'paragraph', sel.root)
        ) {
          return next();
        }
        tx.setNodeProps(
          path,
          { level: undefined, type: 'paragraph' },
          sel.root
        );
        return true;
      }),
    ],
  }));

function wrapQuote(tx: Transaction, opts?: { at?: Path; root?: string }) {
  const selection = tx.selection();
  const root =
    opts?.root ?? (selection ? SelectionApi.root(selection) : undefined);
  const blocks = selectedBlocks(tx, opts?.at, root).filter(
    ([, path]) => !tx.nodes.above({ at: path, type: 'blockquote', root })
  );
  if (
    !blocks.length ||
    blocks.some(
      ([block, path]) =>
        block.locked ||
        !canRetype(tx, path, 'blockquote', root) ||
        !tx.schema.canInsert('blockquote', block.type)
    )
  ) {
    return false;
  }
  for (const run of blockRuns(blocks).reverse()) {
    const path = run[0][1];
    const parent = path.slice(0, -1);
    const index = path.at(-1) ?? 0;
    tx.removeNodes(parent, index, run.length, root);
    tx.insertNodes(
      parent,
      index,
      [{ type: 'blockquote', children: run.map(([node]) => node) }],
      root
    );
    const pt = tx.points.start([...path, 0], root);
    if (pt) tx.selection.set(pt);
  }
  return true;
}

function liftQuote(tx: Transaction, editor: Editor) {
  const root = tx.selection()?.root;
  const authored = editor.getPort(AuthoredPolicyPort);
  const blocks = selectedBlocks(tx).filter(([block, path]) => {
    if (path.length < 2 || block.type === 'codeBlock') return false;
    const parent = tx.nodes.get(path.slice(0, -1), root)?.[0];
    return parent && isElementNode(parent) && parent.type === 'blockquote';
  });
  if (!blocks.length) return false;
  for (const run of blockRuns(blocks).reverse()) {
    const path = run[0][1];
    const quotePath = path.slice(0, -1);
    const parent = quotePath.slice(0, -1);
    const quote = tx.nodes.get(quotePath, root)?.[0];
    if (!quote || !isElementNode(quote)) return false;
    const index = quotePath.at(-1) ?? 0;
    const start = path.at(-1) ?? 0;
    if (authored) {
      let first = -1;
      let lines = 0;
      let selected = 0;
      for (const [i, child] of quote.children.entries()) {
        const marks = authored.reviewOf?.(child)?.marks;
        if (marks?.some((mark) => mark.kind === 'delete')) continue;
        if (first < 0 || !marks?.some((mark) => mark.kind === 'join')) {
          lines += 1;
        }
        if (first < 0) first = i;
        if (i >= start && i < start + run.length && lines === selected + 1) {
          selected = lines;
        }
      }
      if (first >= 0 && selected === lines) {
        if (
          !parent.length &&
          tx.schema.rootMax !== undefined &&
          tx.children(root).length - 1 + lines > tx.schema.rootMax
        ) {
          return false;
        }
        if (!tx.nodes.unwrap({ at: quotePath, root })) return false;
        const pending =
          tx.nodes.get(quotePath, root)?.[0]?.type === 'blockquote';
        const pt = tx.points.start(
          pending ? [...quotePath, first] : [...parent, index + first],
          root
        );
        if (pt) tx.selection.set(pt);
        continue;
      }
    }
    const before = quote.children.slice(0, start);
    const after = quote.children.slice(start + run.length);
    const replacement: Descendant[] = [];
    if (before.length) replacement.push({ ...quote, children: before });
    replacement.push(...run.map(([block]) => block));
    if (after.length) replacement.push({ ...quote, children: after });
    if (
      !parent.length &&
      tx.schema.rootMax !== undefined &&
      tx.children(root).length - 1 + replacement.length > tx.schema.rootMax
    ) {
      return false;
    }
    tx.removeNodes(parent, index, 1, root);
    tx.insertNodes(parent, index, replacement, root);
    const pt = tx.points.start(
      [...parent, index + (before.length ? 1 : 0)],
      root
    );
    if (pt) tx.selection.set(pt);
  }
  return true;
}

const normalizeBlockquoteChildren = (
  node: ElementNode,
  isInlineType: (type: string) => boolean
): readonly Descendant[] | null => {
  const isInlineChild = (c: Descendant): boolean =>
    isTextNode(c) || (isElementNode(c) && isInlineType(c.type));
  if (node.children.length === 0) {
    return [{ children: [{ text: '' }], type: 'paragraph' }];
  }
  if (!node.children.some(isInlineChild)) return null;
  const wrapped: Descendant[] = [];
  let inlineRun: Descendant[] = [];
  const flushRun = () => {
    if (inlineRun.length === 0) return;
    wrapped.push({ children: inlineRun, type: 'paragraph' });
    inlineRun = [];
  };
  for (const child of node.children) {
    if (isInlineChild(child)) {
      inlineRun.push(child);
    } else {
      flushRun();
      wrapped.push(child);
    }
  }
  flushRun();
  return wrapped;
};

const normalizeBlockquotesInEditor = (editor: Editor): void => {
  const isInlineType = (t: string) => editor.kit.schema.isInline(t);
  const targets: Array<{
    readonly count: number;
    readonly path: Path;
    readonly root?: string;
    readonly wrapped: readonly Descendant[];
  }> = [];
  const walk = (
    nodes: readonly Descendant[],
    prefix: Path,
    root?: string
  ): void => {
    for (let i = 0; i < nodes.length; i += 1) {
      const child = nodes[i];
      if (!isElementNode(child)) continue;
      const p = [...prefix, i];
      if (child.type === 'blockquote') {
        const wrapped = normalizeBlockquoteChildren(child, isInlineType);
        if (wrapped) {
          targets.push({
            count: child.children.length,
            path: p,
            ...(root !== undefined ? { root } : {}),
            wrapped,
          });
          continue;
        }
      }
      if (child.children.length > 0) {
        walk(child.children, p, root);
      }
    }
  };
  const docVal = editor.read.value();
  walk(docVal.children, []);
  if (docVal.roots) {
    for (const [rk, rv] of Object.entries(docVal.roots)) {
      if (Array.isArray(rv)) walk(rv, [], rk);
    }
  }
  if (targets.length === 0) return;
  editor.tx(
    (tx) => {
      for (let i = targets.length - 1; i >= 0; i -= 1) {
        const t = targets[i];
        if (t.count > 0) tx.removeNodes(t.path, 0, t.count, t.root);
        tx.insertNodes(t.path, 0, t.wrapped, t.root);
      }
    },
    { merge: false, origin: 'blockquote:normalize', save: false }
  );
};

/** Headless plugin providing blockquote container blocks and toggle commands. */
const QuotePlugin =
  /*#__PURE__*/
  definePlugin({
    activate: ({ editor }) => {
      normalizeBlockquotesInEditor(editor as Editor);
    },
    corrections: [
      {
        correct: ({
          editor,
          node,
          path,
          root,
          tx,
        }: {
          readonly editor: Editor;
          readonly node: Descendant;
          readonly path: Path;
          readonly root?: string;
          readonly tx: Transaction;
        }) => {
          if (!isElementNode(node) || node.type !== 'blockquote') return;
          const wrapped = normalizeBlockquoteChildren(node, (t) =>
            editor.kit.schema.isInline(t)
          );
          if (!wrapped) return;
          const sel = tx.selection();
          const normRoot = root ?? 'main';
          const selRoot =
            sel &&
            'root' in sel &&
            typeof sel.root === 'string' &&
            sel.root.length > 0
              ? sel.root
              : 'main';
          const selInside =
            sel?.kind === 'text' &&
            selRoot === normRoot &&
            ((sel.anchor.path.length >= path.length &&
              path.every((v, i) => sel.anchor.path[i] === v)) ||
              (sel.focus.path.length >= path.length &&
                path.every((v, i) => sel.focus.path[i] === v)));
          if (node.children.length > 0) {
            tx.removeNodes(path, 0, node.children.length, root);
          }
          tx.insertNodes(path, 0, wrapped, root);
          if (selInside) {
            const pt = tx.points.start([...path, 0], root);
            if (pt) tx.selection.set(pt);
          }
        },
      },
    ],
    dom: { element: () => ({ tag: 'blockquote' }) },
    dependencies: [ParagraphPlugin],
    key: 'blockquote',
    shortcuts: {
      untab: {
        keys: 'shift+tab',
        priority: -1,
        handler: ({ editor }) =>
          editor.plugin({ key: 'blockquote' }).update.untab(),
      },
    },
    node: { content: 'block+', type: 'blockquote' },
    update: (ctx) => {
      const tx = ctx.tx as Transaction;
      const editor = ctx.editor as Editor;
      const upsert = (
        props?: Readonly<Record<string, unknown>>,
        opts?: BlockUpsertOptions
      ): boolean => {
        const rawChildren = Array.isArray(props?.children)
          ? (props.children as readonly Descendant[])
          : null;
        const normalizedChildren: readonly Descendant[] =
          rawChildren && rawChildren.length > 0
            ? rawChildren.some((c) => isElementNode(c) && c.type !== 'link')
              ? rawChildren
              : [{ children: rawChildren, type: 'paragraph' }]
            : [{ children: [{ text: '' }], type: 'paragraph' }];
        const node: ElementNode = {
          ...props,
          children: normalizedChildren,
          type: 'blockquote',
        };
        return upsertBlockInTx(tx, node, opts);
      };
      return {
        insert: upsert,
        toggle: (): boolean => liftQuote(tx, editor) || wrapQuote(tx),
        wrap: (opts?: { at?: Path; root?: string }) => wrapQuote(tx, opts),
        untab: () => liftQuote(tx, editor),
        upsert,
      };
    },
  });

/** Wrap blocks in quotes and exit the quote on an empty line. */
export const BlockquotePlugin =
  /*#__PURE__*/
  QuotePlugin.extend(() => ({
    commands: ({ around }) => [
      around('insertBreak', ({ editor, tx, next }) => {
        const block = tx.nodes.block();
        if (
          !block ||
          getPlainText(block[0].children) ||
          !tx.nodes.above({
            at: block[1],
            type: 'blockquote',
            root: tx.selection()?.root,
          })
        ) {
          return next();
        }
        return liftQuote(tx, editor) || next();
      }),
      around('delete', ({ editor, tx, input, next }) => {
        const sel = tx.selection();
        if (
          input?.direction === 'forward' ||
          sel?.kind !== 'text' ||
          comparePoints(sel.anchor, sel.focus) ||
          sel.anchor.offset ||
          sel.anchor.path.at(-1)
        ) {
          return next();
        }
        return liftQuote(tx, editor) || next();
      }),
    ],
  }));

const isCodeBlockElement = (node: Descendant): node is ElementNode =>
  isElementNode(node) &&
  (node.type === 'codeBlock' ||
    node.type === 'code_block' ||
    node.type === 'code-block');

const findEnclosingCodeBlockForTextSelection = (
  editor: Editor,
  sel: {
    readonly anchor: Point;
    readonly focus: Point;
    readonly root?: string;
  }
): readonly [ElementNode, Path] | null => {
  const above = editor.read.nodes.above({
    at: sel.anchor.path,
    match: (node) => isCodeBlockElement(node),
    root: sel.root,
  });
  if (!above) return null;
  const [codeBlock, codeBlockPath] = above;
  if (
    sel.focus.path.length < codeBlockPath.length ||
    !codeBlockPath.every((v, i) => sel.focus.path[i] === v)
  ) {
    return null;
  }
  return [codeBlock, codeBlockPath];
};

const pointToCodeBlockOffset = (codeBlock: ElementNode, pt: Point): number => {
  const leafIdx = pt.path.at(-1) ?? 0;
  let offset = 0;
  for (let i = 0; i < leafIdx && i < codeBlock.children.length; i += 1) {
    const child = codeBlock.children[i];
    if (child) offset += getPlainText([child]).length;
  }
  return offset + pt.offset;
};

function indentCode(tx: Transaction, reverse = false) {
  const sel = tx.selection();
  if (sel?.kind !== 'text') return false;
  const { root, anchor, focus } = sel;
  const path = anchor.path.slice(0, -1);
  if (!pathEquals(path, focus.path.slice(0, -1))) return false;
  const block = tx.nodes.get(path, root)?.[0];
  if (!block || !isCodeBlockElement(block)) return false;
  const a = pointToCodeBlockOffset(block, anchor);
  const b = pointToCodeBlockOffset(block, focus);
  if (a === b && !reverse) {
    tx.text.insert('  ', { root });
    return true;
  }
  const text = getPlainText(block.children);
  const start = Math.min(a, b);
  const end = Math.max(a, b);
  const edits: number[] = [];
  let line = start ? text.lastIndexOf('\n', start - 1) + 1 : 0;
  do {
    edits.push(line);
    line = text.indexOf('\n', line) + 1;
  } while (line > 0 && line < end);
  let changed = false;
  for (const offset of edits.reverse()) {
    let remaining = offset;
    for (const [i, leaf] of block.children.entries()) {
      if (!isTextNode(leaf)) continue;
      if (
        remaining > leaf.text.length ||
        (remaining === leaf.text.length && i < block.children.length - 1)
      ) {
        remaining -= leaf.text.length;
        continue;
      }
      const target = [...path, i];
      if (reverse) {
        const count = leaf.text
          .slice(remaining)
          .match(/^(?: {1,2}|\t)/)?.[0].length;
        if (!count) break;
        tx.deleteText(target, remaining, count, root);
      } else tx.insertText(target, remaining, '  ', root);
      changed = true;
      break;
    }
  }
  return changed;
}

function toggleCode(tx: Transaction) {
  const sel = tx.selection();
  if (!sel) return false;
  const { root } = sel;
  const blocks = selectedBlocks(tx).filter(
    ([block]) => !tx.schema.isVoid(block.type)
  );
  if (!blocks.length) return false;
  const reset = blocks.every(([block]) => isCodeBlockElement(block));
  const type = reset ? 'paragraph' : 'codeBlock';
  if (
    blocks.some(
      ([node, path]) =>
        !canRetype(
          tx,
          node.type === 'summary' ? path.slice(0, -1) : path,
          type,
          root
        )
    )
  ) {
    return false;
  }
  const runs = blockRuns(blocks);
  const selected: Path[] = [];
  for (const run of runs.reverse()) {
    const [, path] = run[0];
    const parent = path.slice(0, -1);
    const index = path.at(-1) ?? 0;
    const text = run.map(([node]) => getPlainText(node.children)).join('\n');
    const lines = reset ? text.split('\n') : [text];
    if (run.length === 1 && lines.length === 1) {
      tx.setNodeProps(
        path,
        { type, level: undefined, language: undefined, lang: undefined },
        root
      );
    } else {
      tx.removeNodes(parent, index, run.length, root);
      tx.insertNodes(
        parent,
        index,
        lines.map((line) => ({ type, children: [{ text: line }] })),
        root
      );
      const delta = lines.length - run.length;
      for (let j = 0; j < selected.length; j++) {
        const other = selected[j];
        if (pathEquals(parent, other.slice(0, -1))) {
          selected[j] = nextSiblingPath(other, delta);
        }
      }
      if (sel.kind === 'text') {
        const mapPoint = (point: Point) => {
          const at = run.findIndex(([, p]) =>
            pathEquals(p, point.path.slice(0, -1))
          );
          if (at === -1) return point;
          const offset =
            pointToCodeBlockOffset(run[at][0], point) +
            run
              .slice(0, at)
              .reduce(
                (n, [node]) => n + getPlainText(node.children).length + 1,
                0
              );
          const parts = reset
            ? text.slice(0, offset).split('\n')
            : [text.slice(0, offset)];
          return {
            ...point,
            path: [...parent, index + parts.length - 1, 0],
            offset: parts.at(-1)?.length ?? 0,
          };
        };
        tx.setSelection({
          ...sel,
          anchor: mapPoint(sel.anchor),
          focus: mapPoint(sel.focus),
        });
      }
    }
    selected.unshift(...lines.map((_, i) => [...parent, index + i]));
  }
  if (sel.kind === 'node') tx.setSelection({ ...sel, paths: selected });
  return true;
}

const BaseCodeBlockPlugin =
  /*#__PURE__*/
  definePlugin({
    dom: {
      element: (el) => {
        const lang =
          typeof el.language === 'string' && el.language
            ? el.language
            : typeof el.lang === 'string' && el.lang
              ? el.lang
              : undefined;
        return {
          ...(lang ? { attrs: { 'data-lang': lang } } : {}),
          tag: 'pre',
        };
      },
    },
    initialState: () => ({
      lowlight: null as unknown,
    }),
    key: 'codeBlock',
    slots:
      /*#__PURE__*/
      inputStages<FeatureStage>(
        {
          feature: 'handleCodeBlockPointerDown',
          intent: handleCodeBlockPointerDown,
        },
        {
          feature: 'resolveCodeBlockLineClickPoint',
          intent: resolveCodeBlockLineClickPoint,
        }
      ),
    dependencies: [],
    node: {
      content: 'text*',
      type: 'codeBlock',
      marks: [],
      slice: { plainText: true, preserveContext: true },
    },
    shortcuts: {
      tab: {
        keys: 'tab',
        handler: ({ editor }) =>
          editor.plugin({ key: 'codeBlock' }).update.tab(),
      },
      untab: {
        keys: 'shift+tab',
        handler: ({ editor }) =>
          editor.plugin({ key: 'codeBlock' }).update.untab(),
      },
      selectAll: {
        keys: 'mod+a',
        handler: ({ editor }) =>
          editor.plugin({ key: 'codeBlock' }).update.selectAll(),
      },
    },
    update: (ctx) => {
      const tx = ctx.tx as Transaction;
      return {
        selectAll: () => {
          const sel = tx.selection();
          if (sel?.kind !== 'text') return false;
          const found = tx.nodes.above({
            at: sel.anchor.path,
            type: 'codeBlock',
            root: sel.root,
          });
          if (!found) return false;
          const anchor = tx.points.start(found[1], sel.root);
          const focus = tx.points.end(found[1], sel.root);
          if (
            !anchor ||
            !focus ||
            (!comparePoints(anchor, sel.anchor) &&
              !comparePoints(focus, sel.focus))
          ) {
            return false;
          }
          tx.setSelection({ ...sel, anchor, focus });
          return true;
        },
        tab: (opts?: { reverse?: boolean }) => indentCode(tx, opts?.reverse),
        untab: () => indentCode(tx, true),
        insert: (
          props?: Readonly<Record<string, unknown>>,
          opts?: BlockUpsertOptions
        ) => {
          const sel = tx.selection();
          const last =
            sel?.kind === 'text' &&
            comparePoints(sel.anchor, sel.focus) !== 0 &&
            !opts?.at &&
            !opts?.before &&
            !opts?.after
              ? selectedBlocks(tx).at(-1)?.[1]
              : undefined;
          const block = tx.nodes.block();
          return (
            tx.blocks.insert(
              { ...props, type: 'codeBlock', children: [{ text: '' }] },
              {
                select: true,
                replaceEmpty:
                  block?.[0].type === 'paragraph' && !last && !opts?.at,
                ...(last ? { after: last } : {}),
                ...opts,
              }
            ) !== false
          );
        },
        set: (
          patch: Readonly<Record<string, unknown>>,
          opts?: { readonly at?: Path; readonly root?: string }
        ): boolean => {
          if (!patch || typeof patch !== 'object') return false;
          const sel = tx.selection();
          const root = opts?.root ?? sel?.root;
          let targetPath: Path | null =
            Array.isArray(opts?.at) && opts.at.length > 0 ? opts.at : null;
          if (!targetPath) {
            const probe =
              sel?.kind === 'text'
                ? sel.anchor.path
                : sel?.kind === 'node' && sel.paths.length > 0
                  ? sel.paths[0]
                  : null;
            if (probe) {
              for (let len = probe.length; len >= 1; len -= 1) {
                const candidate = probe.slice(0, len);
                const node = tx.nodes.get(candidate, root)?.[0];
                if (
                  node &&
                  isElementNode(node) &&
                  (node.type === 'codeBlock' ||
                    node.type === 'code_block' ||
                    node.type === 'code-block')
                ) {
                  targetPath = candidate;
                  break;
                }
              }
            }
          }
          if (!targetPath) return false;
          tx.setNodeProps(targetPath, patch, root);
          return true;
        },
        toggle: () => toggleCode(tx),
        upsert: (
          props?: Readonly<Record<string, unknown>>,
          opts?: BlockUpsertOptions
        ): boolean => {
          const node: ElementNode = {
            ...props,
            children: Array.isArray(props?.children)
              ? (props.children as readonly Descendant[])
              : [{ text: '' }],
            type: 'codeBlock',
          };
          return upsertBlockInTx(tx, node, opts);
        },
      };
    },
  });

function codeSliceText(nodes: readonly Descendant[]): string {
  return nodes
    .map((node) =>
      isTextNode(node)
        ? node.text
        : node.children.some(
              (child) =>
                isElementNode(child) &&
                ['tableCell', 'tableRow', 'paragraph'].includes(child.type)
            )
          ? codeSliceText(node.children)
          : getPlainText(node.children)
    )
    .join(nodes.some(isElementNode) ? '\n' : '');
}

function codeTarget(editor: Editor, at?: Point) {
  const selection = editor.read.selection();
  const point =
    at ?? (selection?.kind === 'text' ? selection.anchor : undefined);
  if (!point) return undefined;
  const path = point.path.slice(0, -1);
  if (
    !at &&
    selection?.kind === 'text' &&
    !pathEquals(path, selection.focus.path.slice(0, -1))
  ) {
    return undefined;
  }
  const root = point.root ?? selection?.root;
  const node = editor.read.node(path, root);
  if (node && isElementNode(node)) return { node, path, root };
  return undefined;
}

/** Headless plugin providing code blocks with language metadata and codecs. */
export const CodeBlockPlugin =
  /*#__PURE__*/
  BaseCodeBlockPlugin.extend((context) => ({
    contributions: [
      {
        point: { id: 'input-rules.veto' },
        value: { element: context.schema.type },
      },
    ],
    commands: ({ around }) => [
      around('insertData', ({ editor, input, next }) => {
        const target = codeTarget(editor);
        if (!target || !input?.getData) return next();
        const { node, path, root } = target;
        const plain = input.getData('text/plain');
        const vscode = input.getData('vscode-editor-data');
        let language: string | undefined;
        if (node.type !== 'codeBlock') {
          if (
            !plain ||
            !vscode ||
            node.type !== 'paragraph' ||
            getPlainText(node.children) ||
            !editor.kit.schema.canInsert('root', 'codeBlock', root)
          ) {
            return next();
          }
          try {
            const data = JSON.parse(vscode);
            if (typeof data?.mode === 'string') language = data.mode;
          } catch {
            return next();
          }
          if (
            !language ||
            (language === 'markdown' && editor.kit.pluginsByKey.has('markdown'))
          ) {
            return next();
          }
        }
        const parsed = editor.api.dom.clipboard.readSlice(input);
        let text = plain;
        if (parsed.kind === 'slice') text = codeSliceText(parsed.slice.content);
        else if (parsed.kind === 'html' && (!plain || plain === parsed.html)) {
          text = codeSliceText(compileHtmlToNodes(parsed.html));
        }
        if (!text) return parsed.kind === 'slice' ? false : next();
        editor.tx((tx) => {
          tx.tags.add('paste');
          if (language) {
            tx.setNodeProps(path, { type: 'codeBlock', language }, root);
          }
          tx.text.insert(text.replaceAll(/\r\n?/g, '\n'));
        });
        return true;
      }),
      around('replaceSlice', ({ editor, tx, input, next }) => {
        if (input?.at && !Array.isArray(input.at.path)) return next();
        const target = codeTarget(editor, input?.at);
        if (
          !target ||
          !isCodeBlockElement(target.node) ||
          !input?.slice?.content
        ) {
          return next();
        }
        const text = codeSliceText(input.slice.content);
        if (!text) return false;
        const selection = tx.selection();
        if (input.at) tx.selection.set(input.at);
        tx.text.insert(text);
        if (input.select === false) tx.setSelection(selection);
        return true;
      }),
      around('delete', ({ tx, next, input }) => {
        if (input?.direction === 'forward') return next();
        const block = tx.nodes.block();
        if (
          !block ||
          !isCodeBlockElement(block[0]) ||
          getPlainText(block[0].children)
        ) {
          return next();
        }
        tx.setNodeProps(
          block[1],
          { type: 'paragraph', language: undefined, lang: undefined },
          tx.selection()?.root
        );
        return true;
      }),
      around('delete', ({ tx, next, input }) => {
        if (input?.direction !== 'forward') return next();
        const sel = tx.selection();
        if (
          sel?.kind !== 'text' ||
          comparePoints(sel.anchor, sel.focus) !== 0
        ) {
          return next();
        }
        const block = tx.nodes.block();
        if (
          !block ||
          comparePoints(tx.points.end(block[1], sel.root), sel.focus) !== 0
        ) {
          return next();
        }
        const nextPath = nextSiblingPath(block[1]);
        const sibling = tx.nodes.get(nextPath, sel.root)?.[0];
        if (!sibling || !isCodeBlockElement(sibling)) return next();
        const first = sibling.children[0];
        if (!first || !isTextNode(first)) return next();
        const split = first.text.indexOf('\n');
        if (split === -1) return next();
        tx.deleteText([...nextPath, 0], 0, split + 1, sel.root);
        tx.insertText(
          sel.focus.path,
          sel.focus.offset,
          first.text.slice(0, split),
          sel.root
        );
        tx.setSelection(sel);
        return true;
      }),
      around('insertBreak', ({ editor: cmdEditor, next }) => {
        const sel = cmdEditor.read.selection();
        if (!sel || sel.kind !== 'text') return next();
        const found = findEnclosingCodeBlockForTextSelection(cmdEditor, sel);
        if (!found) return next();
        const [codeBlock] = found;
        const code = getPlainText([codeBlock]);
        const cmp = comparePoints(sel.anchor, sel.focus);
        const start = cmp <= 0 ? sel.anchor : sel.focus;
        const end = cmp <= 0 ? sel.focus : sel.anchor;
        const startOffset = pointToCodeBlockOffset(codeBlock, start);
        const endOffset = pointToCodeBlockOffset(codeBlock, end);
        const lineStart =
          startOffset === 0 ? 0 : code.lastIndexOf('\n', startOffset - 1) + 1;
        const nextBreak = code.indexOf('\n', startOffset);
        const lineEnd = nextBreak === -1 ? code.length : nextBreak;
        const indentDepth = code.slice(lineStart, lineEnd).search(/\S|$/);
        const suffixIndent =
          code.slice(endOffset).match(/^[ \t]*/)?.[0].length ?? 0;
        const indent = ' '.repeat(Math.max(0, indentDepth - suffixIndent));
        const committed = cmdEditor.tx((tx) => {
          tx.text.insert(
            `\n${indent}`,
            sel.root !== undefined ? { root: sel.root } : undefined
          );
        });
        return committed !== null;
      }),
    ],
  }));

/** Inline element node representing a hyperlink with URL and target. */
export interface LinkElement extends ElementNode {
  readonly target?: string;
  readonly type: 'link';
  readonly url: string;
}

const hasAuthoredDeleteMark = (node: Descendant): boolean => {
  const marks = (node as { readonly authored?: unknown }).authored;
  if (
    Array.isArray(marks) &&
    marks.some(
      (m) =>
        Boolean(m && typeof m === 'object') &&
        (m as { readonly kind?: unknown }).kind === 'delete'
    )
  ) {
    return true;
  }
  if (isElementNode(node)) {
    return node.children.some(hasAuthoredDeleteMark);
  }
  return false;
};

const isEmptyLinkNode = (node: ElementNode): boolean =>
  node.children.every((child) => isTextNode(child) && child.text === '');

const isPathWithinPrefix = (path: Path, prefix: Path): boolean =>
  path.length >= prefix.length && prefix.every((seg, i) => path[i] === seg);

function editLinkRange(
  tx: Transaction,
  range: Range,
  root: string | undefined,
  options:
    | { url: string; target?: string; text?: string; select: boolean }
    | { split?: boolean }
) {
  const [start, end] = RangeApi.edges(range);
  const expanded = !RangeApi.isCollapsed(range);
  const blocks = tx.nodes.blocks({ at: { ...range, kind: 'text' }, root });
  const wrapping = 'url' in options;
  let changed = false;
  for (const [block, path] of blocks) {
    if (wrapping && !tx.schema.canInsert(block.type, 'link')) continue;
    const first = isPathWithinPrefix(start.path, path)
      ? start.path[path.length]
      : 0;
    const last = isPathWithinPrefix(end.path, path)
      ? end.path[path.length]
      : block.children.length - 1;
    const before: Descendant[] = [];
    const selected: TextNode[] = [];
    const after: Descendant[] = [];
    let touchedLink = false;
    let blocked = false;
    for (let i = first; i <= last; i++) {
      const child = block.children[i];
      const link = isElementNode(child) && child.type === 'link' ? child : null;
      if (!link && !isTextNode(child)) {
        blocked = true;
        break;
      }
      const prefix: TextNode[] = [];
      const suffix: TextNode[] = [];
      const leaves = link?.children ?? [child];
      const whole = !wrapping && link && (!options.split || !expanded);
      for (let j = 0; j < leaves.length; j++) {
        const leaf = leaves[j];
        if (!isTextNode(leaf)) {
          blocked = true;
          break;
        }
        const leafPath = link ? [...path, i, j] : [...path, i];
        const from = whole
          ? 0
          : pathEquals(leafPath, start.path)
            ? start.offset
            : pathCompare(leafPath, start.path) < 0
              ? leaf.text.length
              : 0;
        const to = whole
          ? leaf.text.length
          : pathEquals(leafPath, end.path)
            ? end.offset
            : pathCompare(leafPath, end.path) > 0
              ? 0
              : leaf.text.length;
        if (from) prefix.push({ ...leaf, text: leaf.text.slice(0, from) });
        if (to > from) {
          if (link) touchedLink = true;
          const part = leaf.text.slice(from, to);
          const previous = selected.at(-1);
          if (previous && hasSameLeafMarks(previous, leaf)) {
            selected[selected.length - 1] = {
              ...previous,
              text: previous.text + part,
            };
          } else selected.push({ ...leaf, text: part });
        }
        if (to < leaf.text.length) {
          suffix.push({ ...leaf, text: leaf.text.slice(to) });
        }
      }
      if (prefix.length) {
        before.push(...(link ? [{ ...link, children: prefix }] : prefix));
      }
      if (suffix.length) {
        if (link && prefix.length) {
          const { id: _id, ...rest } = link;
          after.push({ ...rest, children: suffix });
        } else after.push(...(link ? [{ ...link, children: suffix }] : suffix));
      }
    }
    if (blocked || !selected.length || (!wrapping && !touchedLink)) continue;
    const replacement: Descendant[] = [...before];
    if (wrapping) {
      const children =
        options.text && blocks.length === 1
          ? [{ ...selected[0], text: options.text }]
          : selected;
      replacement.push({
        type: 'link',
        url: options.url,
        ...(options.target ? { target: options.target } : {}),
        children,
      });
    } else replacement.push(...selected);
    replacement.push(...after);
    const nodes: Descendant[] = [];
    let linkIndex = first;
    for (const child of replacement) {
      const prev = nodes.at(-1) ?? block.children[first - 1];
      if (isElementNode(child)) {
        if (!isTextNode(prev)) nodes.push({ text: '' });
        if (wrapping && child === replacement[before.length]) {
          linkIndex = first + nodes.length;
        }
      }
      nodes.push(child);
    }
    if (isElementNode(nodes.at(-1)) && !isTextNode(block.children[last + 1])) {
      nodes.push({ text: '' });
    }
    tx.removeNodes(path, first, last - first + 1, root);
    tx.insertNodes(path, first, nodes, root);
    if (!wrapping) {
      for (
        let index = first + nodes.length;
        index >= Math.max(1, first);
        index--
      ) {
        const right = tx.nodes.get([...path, index], root)?.[0];
        const left = tx.nodes.get([...path, index - 1], root)?.[0];
        if (right && left && hasSameLeafMarks(left, right)) {
          tx.joinNodes([...path, index], root);
        }
      }
    }
    if (wrapping && options.select && blocks.length === 1) {
      const inserted = tx.ranges.get([...path, linkIndex], undefined, root);
      if (inserted) tx.setSelection({ ...inserted, kind: 'text', root });
    }
    changed = true;
  }
  return changed;
}

/** Headless plugin providing inline hyperlinks, paste rules, and URL sanitization. */
const BaseLinkPluginDef =
  /*#__PURE__*/
  definePlugin({
    __nodeType:
      /*#__PURE__*/
      pluginNodeType<LinkElement>(),
    api: ({ options, state }) => ({
      getAttributes: (link: Readonly<Record<string, unknown>>) => {
        const allowedSchemes = resolveLinkAllowedSchemes(state, options);
        const href =
          typeof link.url === 'string'
            ? (admitLinkUrl(link.url, allowedSchemes) ?? undefined)
            : undefined;
        const target =
          typeof link.target === 'string' && link.target.length > 0
            ? link.target
            : undefined;
        const attrs = state.get('defaultLinkAttributes');
        const defaults =
          attrs && typeof attrs === 'object'
            ? Object.fromEntries(
                Object.entries(attrs).filter(([key]) => key !== 'href')
              )
            : {};
        return {
          ...defaults,
          ...(href ? { href } : {}),
          ...(target ? { rel: 'noopener noreferrer', target } : {}),
          ...(typeof link.title === 'string' ? { title: link.title } : {}),
        };
      },
      parseDraft: (rawInput: string) =>
        parseLinkDraftUrl(rawInput, resolveLinkAllowedSchemes(state, options)),
    }),
    commands: ({ editor, options, state }) => ({
      setLinkUrl: (path: Path, url: string) => {
        const safe = admitLinkUrl(
          url,
          resolveLinkAllowedSchemes(state, options)
        );
        return (
          Boolean(safe) &&
          editor.tx((tx) => {
            tx.setNodeProps(path, { url: safe });
          }) !== null
        );
      },
    }),
    corrections: [
      {
        correct: ({
          editor,
          node,
          path,
          root,
          tx,
        }: {
          readonly editor: Editor;
          readonly node: Descendant;
          readonly path: Path;
          readonly root?: string;
          readonly tx: Transaction;
        }) => {
          if (!isElementNode(node) || node.type !== 'link') return;
          if (
            !isEmptyLinkNode(node) ||
            editor.plugin({ key: 'link' }).rules.normalize?.removeEmpty ===
              false
          ) {
            return;
          }
          if (tx.tags.has?.('historic') || tx.tags.has?.('collaboration')) {
            return;
          }
          const authoredPort = editor.getPort(AuthoredPolicyPort);
          const isSuggesting = authoredPort?.getMode() === 'suggesting';
          if (isSuggesting && hasAuthoredDeleteMark(node)) return;

          if (path.length < 2) return;
          const parentPath = path.slice(0, -1);
          const idx = path.at(-1);
          if (idx === undefined) return;
          const parentNode = tx.nodes.get(parentPath, root)?.[0];
          if (!parentNode || !isElementNode(parentNode)) return;

          const normRoot = root === 'main' ? undefined : root;
          const prevSel = tx.selection();
          const selNormRoot =
            prevSel?.root === 'main' ? undefined : prevSel?.root;
          const selInsideLink =
            prevSel?.kind === 'text' &&
            selNormRoot === normRoot &&
            (isPathWithinPrefix(prevSel.anchor.path, path) ||
              isPathWithinPrefix(prevSel.focus.path, path));

          let fallbackPoint: Point | null = null;
          if (selInsideLink) {
            const prevSib = idx > 0 ? parentNode.children[idx - 1] : undefined;
            const nextSib = parentNode.children[idx + 1];
            if (prevSib && isTextNode(prevSib)) {
              fallbackPoint = {
                offset: prevSib.text.length,
                path: [...parentPath, idx - 1],
                ...(normRoot !== undefined ? { root: normRoot } : {}),
              };
            } else if (nextSib && isTextNode(nextSib)) {
              fallbackPoint = {
                offset: 0,
                path: [...parentPath, idx],
                ...(normRoot !== undefined ? { root: normRoot } : {}),
              };
            }
          }

          tx.nodes.remove({
            at: path,
            ...(normRoot !== undefined ? { root: normRoot } : {}),
          });

          if (selInsideLink && fallbackPoint && tx.selection() === null) {
            tx.setSelection({
              anchor: fallbackPoint,
              focus: fallbackPoint,
              kind: 'text',
              ...(normRoot !== undefined ? { root: normRoot } : {}),
            });
          }
        },
      },
    ],
    dom: {
      element: (el) => {
        const safe = typeof el.url === 'string' ? admitLinkUrl(el.url) : null;
        return {
          attrs: {
            'data-semantic-link': 'true',
            ...(safe ? { href: safe } : {}),
          },
          tag: 'a',
        };
      },
    },
    initialState: () => ({
      allowedSchemes: DEFAULT_LINK_ALLOWED_SCHEMES,
    }),
    key: 'link',
    node: { inline: true, type: 'link' },
    slots:
      /*#__PURE__*/
      inputStages<FeatureStage>(
        { feature: 'findInlineLinkEndExit', intent: findInlineLinkEndExit },
        {
          feature: 'insertTextExitingInlineLink',
          intent: insertTextExitingInlineLink,
        },
        {
          feature: 'extractSingleUrlMatchingHtml',
          intent: extractSingleUrlMatchingHtml,
        },
        { feature: 'tryPasteSingleUrl', intent: tryPasteSingleUrl }
      ),
    update: (ctx) => {
      const tx = ctx.tx as Transaction;
      const allowedSchemes = resolveLinkAllowedSchemes(ctx.store, ctx.options);
      return {
        unwrap: (opts?: {
          readonly at?: Path | Point | Selection;
          readonly root?: string;
          readonly split?: boolean;
        }): boolean => {
          const at = opts?.at ?? tx.selection();
          if (!at) return false;
          const root =
            opts?.root ??
            ('root' in at ? at.root : undefined) ??
            tx.selection()?.root ??
            undefined;
          const range = tx.ranges.get(at, undefined, root);
          return (
            !!range && editLinkRange(tx, range, root, { split: opts?.split })
          );
        },
        upsert: (options: {
          readonly at?: Path | Point | Selection;
          readonly target?: string | null;
          readonly text?: string;
          readonly url: string;
        }): boolean | undefined => {
          const { at, target, text, url: rawUrl } = options;
          const hasTarget = 'target' in options;
          const normalizedTarget = target ?? undefined;
          const curSel = tx.selection();
          const targetLoc = at ?? curSel;
          if (!targetLoc) return undefined;
          const locRoot =
            typeof targetLoc === 'object' &&
            !Array.isArray(targetLoc) &&
            'root' in targetLoc &&
            typeof targetLoc.root === 'string'
              ? targetLoc.root
              : curSel?.root;

          const findLinkAncestor = (
            path: Path
          ): readonly [ElementNode, Path] | null => {
            for (let len = path.length; len >= 1; len -= 1) {
              const candidate = path.slice(0, len);
              const node = tx.nodes.get(candidate, locRoot)?.[0];
              if (node && isElementNode(node) && node.type === 'link') {
                return [node, candidate];
              }
            }
            return null;
          };

          const findExistingLink = (): readonly [ElementNode, Path] | null => {
            if (Array.isArray(targetLoc)) {
              const direct = tx.nodes.get(targetLoc, locRoot)?.[0];
              if (direct && isElementNode(direct) && direct.type === 'link') {
                return [direct, targetLoc];
              }
              return findLinkAncestor(targetLoc);
            }
            if ('path' in targetLoc && Array.isArray(targetLoc.path)) {
              return findLinkAncestor(targetLoc.path);
            }
            if ('anchor' in targetLoc && targetLoc.anchor) {
              const anchorLink = findLinkAncestor(targetLoc.anchor.path);
              if (!anchorLink) return null;
              if ('focus' in targetLoc && targetLoc.focus) {
                const focusLink = findLinkAncestor(targetLoc.focus.path);
                if (!focusLink || !pathEquals(anchorLink[1], focusLink[1])) {
                  return null;
                }
              }
              return anchorLink;
            }
            return null;
          };

          const existing = findExistingLink();
          if (existing) {
            const [linkNode, linkPath] = existing;
            const nextUrl =
              rawUrl === linkNode.url
                ? linkNode.url
                : admitLinkUrl(rawUrl, allowedSchemes);
            if (!nextUrl) return undefined;

            const patch: Record<string, unknown> = {};
            let changed = false;
            if (nextUrl !== linkNode.url) {
              patch.url = nextUrl;
              changed = true;
            }
            if (hasTarget && normalizedTarget !== linkNode.target) {
              patch.target = normalizedTarget;
              changed = true;
            }
            if (Object.keys(patch).length > 0) {
              tx.setNodeProps(linkPath, patch, locRoot);
            }

            if (text !== undefined) {
              const nextText = text.length === 0 ? nextUrl : text;
              const currentText = getPlainText([linkNode]);
              if (nextText !== currentText) {
                const firstLeaf = linkNode.children.find(isTextNode);
                const inheritedMarks: Record<string, unknown> = {};
                if (firstLeaf) {
                  for (const [k, v] of Object.entries(firstLeaf)) {
                    if (k !== 'text' && v !== undefined) inheritedMarks[k] = v;
                  }
                }
                const normSelRoot =
                  curSel?.root === 'main' ? undefined : curSel?.root;
                const normLocRoot = locRoot === 'main' ? undefined : locRoot;
                const isWithinLinkPath = (path: Path): boolean =>
                  path.length >= linkPath.length &&
                  linkPath.every((v, i) => path[i] === v);
                const selWasInsideLink =
                  curSel?.kind === 'text' &&
                  normSelRoot === normLocRoot &&
                  isWithinLinkPath(curSel.anchor.path) &&
                  isWithinLinkPath(curSel.focus.path);
                if (linkNode.children.length > 0) {
                  tx.removeNodes(
                    linkPath,
                    0,
                    linkNode.children.length,
                    locRoot
                  );
                }
                tx.insertNodes(
                  linkPath,
                  0,
                  [{ ...inheritedMarks, text: nextText }],
                  locRoot
                );
                changed = true;
                if (at === undefined || selWasInsideLink) {
                  const endPt: Point = {
                    offset: nextText.length,
                    path: [...linkPath, 0],
                    ...(locRoot !== undefined ? { root: locRoot } : {}),
                  };
                  tx.setSelection({
                    anchor: endPt,
                    focus: endPt,
                    kind: 'text',
                    ...(locRoot !== undefined ? { root: locRoot } : {}),
                  });
                }
              }
            }
            return changed || undefined;
          }

          const safe = admitLinkUrl(rawUrl, allowedSchemes);
          if (!safe) return undefined;
          const nextText =
            text !== undefined && text.length > 0 ? text : undefined;

          const range = tx.ranges.get(targetLoc, undefined, locRoot);
          if (!range) return undefined;
          if (!RangeApi.isCollapsed(range)) {
            return (
              editLinkRange(tx, range, locRoot, {
                url: safe,
                target: normalizedTarget,
                text: nextText,
                select: at === undefined,
              }) || undefined
            );
          }
          const insertPoint: Point = range.anchor;
          const parent = tx.nodes.get(
            insertPoint.path.slice(0, -1),
            locRoot
          )?.[0];
          if (
            !isElementNode(parent) ||
            !tx.schema.canInsert(parent.type, 'link')
          ) {
            return undefined;
          }

          const leaf = tx.nodes.get(insertPoint.path, locRoot)?.[0];
          if (!leaf || !isTextNode(leaf)) return undefined;

          const inheritedMarks: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(leaf)) {
            if (k !== 'text' && v !== undefined) inheritedMarks[k] = v;
          }
          const linkText = nextText ?? safe;
          const linkElement: LinkElement = {
            children: [{ ...inheritedMarks, text: linkText }],
            ...(normalizedTarget !== undefined
              ? { target: normalizedTarget }
              : {}),
            type: 'link',
            url: safe,
          };
          const parentPath = insertPoint.path.slice(0, -1);
          const leafIdx = insertPoint.path.at(-1) ?? 0;
          const linkIdx = leafIdx + 1;
          if (insertPoint.offset === 0) {
            tx.insertNodes(
              parentPath,
              leafIdx,
              [{ text: '' }, linkElement],
              locRoot
            );
          } else if (insertPoint.offset >= leaf.text.length) {
            tx.insertNodes(
              parentPath,
              leafIdx + 1,
              [linkElement, { text: '' }],
              locRoot
            );
          } else {
            tx.splitLeaf(insertPoint.path, insertPoint.offset, locRoot);
            tx.insertNodes(parentPath, leafIdx + 1, [linkElement], locRoot);
          }
          const nextPt: Point = {
            offset: linkText.length,
            path: [...parentPath, linkIdx, 0],
            ...(locRoot !== undefined ? { root: locRoot } : {}),
          };
          if (at === undefined) {
            tx.setSelection({
              anchor: nextPt,
              focus: nextPt,
              kind: 'text',
              ...(locRoot !== undefined ? { root: locRoot } : {}),
            });
          }
          return true;
        },
      };
    },
  });

/** Headless plugin providing inline hyperlinks, paste rules, and URL sanitization. */
export const LinkPlugin =
  /*#__PURE__*/
  BaseLinkPluginDef.extend(() => ({
    commands: ({ around }) => [
      around('insertText', ({ editor, input, tx, next }) => {
        const sel = tx.selection();
        if (
          !input?.text ||
          sel?.kind !== 'text' ||
          !RangeApi.isCollapsed(sel)
        ) {
          return next();
        }
        const caret = insertTextExitingInlineLink(tx, sel.focus, input.text, {
          editor,
          commitCollapsedSelection: (transaction, point) =>
            transaction.setSelection({ ...sel, anchor: point, focus: point }),
          isSchemaInline: editor.kit.schema.isInline,
          root: sel.root,
        });
        return caret ? true : next();
      }),
    ],
  }));

/** Headless plugin providing horizontal rule divider void blocks. */
export const HorizontalRulePlugin =
  /*#__PURE__*/
  definePlugin({
    dom: { element: () => ({ tag: 'hr', void: true }) },
    key: 'horizontalRule',
    node: { type: 'horizontalRule', void: true },
    update: (ctx) => {
      const tx = ctx.tx as Transaction;
      const editor = ctx.editor as Editor | undefined;
      return {
        upsert: (
          props?: Readonly<Record<string, unknown>>,
          opts?: BlockUpsertOptions
        ): boolean => {
          const node: ElementNode = {
            ...props,
            children: [{ text: '' }],
            type: 'horizontalRule',
          };
          const currentBlock =
            !opts?.after && !opts?.before && !opts?.at
              ? tx.nodes.block()
              : undefined;
          if (!tx.selection() && !opts?.at && !opts?.before && !opts?.after) {
            return false;
          }
          const defaultType = (
            editor?.kit.schemaConfig?.root as { default?: { type: string } }
          )?.default?.type;
          if (
            currentBlock &&
            (tx.schema.rootMax === 1 ||
              (defaultType &&
                tx.schema.getElementBehavior(defaultType).readOnly)) &&
            currentBlock[1].length === 1
          ) {
            if (getPlainText(currentBlock[0].children)) return false;
            tx.setNodeProps(
              currentBlock[1],
              { ...props, type: 'horizontalRule' },
              opts?.root
            );
            return true;
          }
          const inserted = tx.blocks.insert(node, {
            ...(currentBlock ? { after: currentBlock[1] } : {}),
            replaceEmpty: true,
            ...opts,
            select: false,
          });
          if (inserted === false || inserted === undefined) return false;
          if (
            !opts?.select ||
            !Array.isArray(inserted) ||
            inserted.length === 0
          ) {
            return true;
          }
          const hrPath = inserted as Path;
          const sel = tx.selection();
          const rawRoot =
            opts.root ??
            (sel && 'root' in sel && typeof sel.root === 'string'
              ? sel.root
              : undefined);
          const targetRoot =
            rawRoot === undefined || rawRoot === 'main' ? undefined : rawRoot;
          const nextPath = nextSiblingPath(hrPath);
          const nextEntry = tx.nodes.get(nextPath, targetRoot);
          const nextNode = nextEntry?.[0];
          const isEmptyReplaceableTextBlock = Boolean(
            nextNode &&
            isElementNode(nextNode) &&
            !nextNode.locked &&
            !tx.schema.isVoid(nextNode) &&
            !tx.schema.getElementBehavior(nextNode).readOnly &&
            !editor
              ?.getPort?.(LockPolicyPort)
              ?.isPathLocked(nextPath, targetRoot) &&
            nextNode.children.length > 0 &&
            nextNode.children.every(isTextNode) &&
            getPlainText(nextNode.children) === ''
          );
          if (!isEmptyReplaceableTextBlock) {
            const parentPath = hrPath.slice(0, -1);
            const nextIdx = (hrPath.at(-1) ?? 0) + 1;
            tx.insertNodes(
              parentPath,
              nextIdx,
              [{ children: [{ text: '' }], type: 'paragraph' }],
              targetRoot
            );
          }
          const pt: Point = {
            offset: 0,
            path: [...nextPath, 0],
            ...(targetRoot !== undefined ? { root: targetRoot } : {}),
          };
          tx.setSelection({
            anchor: pt,
            focus: pt,
            kind: 'text',
            ...(targetRoot !== undefined ? { root: targetRoot } : {}),
          });
          return true;
        },
      };
    },
  });

/** Headless mark plugin toggling bold inline text formatting. */
export const BoldPlugin =
  /*#__PURE__*/
  defineMarkPlugin('bold', 'Mod+b');
/** Headless mark plugin toggling italic inline text formatting. */
export const ItalicPlugin =
  /*#__PURE__*/
  defineMarkPlugin('italic', 'Mod+i');
/** Headless mark plugin toggling underline inline text formatting. */
export const UnderlinePlugin =
  /*#__PURE__*/
  defineMarkPlugin('underline', 'Mod+u');
/** Headless mark plugin toggling strikethrough inline text formatting. */
export const StrikethroughPlugin =
  /*#__PURE__*/
  defineMarkPlugin('strikethrough');
const BaseCodeMarkPlugin =
  /*#__PURE__*/
  defineMarkPlugin('code', 'Mod+e');
/** Headless mark plugin toggling inline code formatting. */
export const CodePlugin =
  /*#__PURE__*/
  BaseCodeMarkPlugin.extend((context) => ({
    contributions: [
      {
        point: { id: 'input-rules.veto' },
        value: { mark: context.schema.key },
      },
    ],
  }));
/** Headless mark plugin toggling inline text highlight formatting. */
export const HighlightPlugin =
  /*#__PURE__*/
  defineMarkPlugin('highlight');
/** Core plugin providing syntax highlighting decorations for code blocks. */
export const BaseCodeHighlightPlugin =
  /*#__PURE__*/
  createBaseCodeHighlightPlugin(CodeBlockPlugin);
export type { CodeHighlightLowlight, CodeHighlightPluginState };
