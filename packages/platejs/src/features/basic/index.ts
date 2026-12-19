import {
  AuthoredPolicyPort,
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
  type PluginInputRule,
  type Point,
  pluginNodeType,
  RangeApi,
  sanitizeUrl,
  type Selection,
  type Transaction,
} from '../../core';

const comparePoints = (a: Point, b: Point): -1 | 0 | 1 => {
  const cmp = pathCompare(a.path, b.path);
  return cmp !== 0
    ? cmp
    : a.offset < b.offset
      ? -1
      : a.offset > b.offset
        ? 1
        : 0;
};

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
    ...(shortcut
      ? {
          shortcuts: {
            toggle: {
              handler: ({ editor }: { readonly editor: Editor }) => {
                toggleMarkAt(editor, key);
                return true;
              },
              keys: shortcut,
            },
          },
        }
      : {}),
  });

const clampHeadingLevel = (raw: unknown): number => {
  const n = Number(raw);
  return Number.isFinite(n) ? Math.min(6, Math.max(1, Math.floor(n))) : 1;
};

interface BlockUpsertOptions {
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

const DRAFT_RELATIVE_RE = /^(?:#|\?(?!\/)|\/(?!\/)|\.\.?\/)/;
const DRAFT_SCHEME_RE = /^([a-z][a-z\d+.-]*):/iu;
const DRAFT_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;
const DRAFT_LOCALHOST_RE = /^localhost(?::\d+)?(?:[/?#].*)?$/iu;
const DRAFT_HOST_RE = /^(?:[a-z\d-]+\.)+[a-z]{2,}(?::\d+)?(?:[/?#].*)?$/iu;
const SCRIPT_SCHEME_RE = /^(?:javascript|vbscript|data):/iu;

function parseLinkDraftUrl(
  rawInput: string
):
  | Readonly<{ ok: true; url: string }>
  | Readonly<{ ok: false; reason: 'disallowed' | 'empty' | 'invalid' }> {
  const draft = rawInput.trim();
  if (!draft) return { ok: false, reason: 'empty' };
  if (draft.startsWith('//')) return { ok: false, reason: 'invalid' };
  if (SCRIPT_SCHEME_RE.test(draft)) return { ok: false, reason: 'disallowed' };

  let candidate = draft;
  if (DRAFT_RELATIVE_RE.test(draft)) {
    return { ok: true, url: draft };
  }
  const schemeMatch = DRAFT_SCHEME_RE.exec(draft);
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    if (
      scheme !== 'http' &&
      scheme !== 'https' &&
      scheme !== 'mailto' &&
      scheme !== 'tel'
    ) {
      return { ok: false, reason: 'disallowed' };
    }
  } else if (DRAFT_EMAIL_RE.test(draft)) {
    candidate = `mailto:${draft}`;
  } else if (DRAFT_LOCALHOST_RE.test(draft)) {
    candidate = `http://${draft}`;
  } else if (DRAFT_HOST_RE.test(draft)) {
    candidate = `https://${draft}`;
  } else {
    return { ok: false, reason: 'invalid' };
  }

  const sanitized = sanitizeUrl(candidate);
  if (!sanitized) return { ok: false, reason: 'invalid' };
  return { ok: true, url: sanitized };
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

function admitLinkUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.includes('\\') || hasLoneSurrogate(trimmed)) {
    return null;
  }
  if (DRAFT_RELATIVE_RE.test(trimmed)) return trimmed;
  return sanitizeUrl(trimmed);
}

/** Headless plugin providing paragraph block nodes and reset shortcuts. */
export const ParagraphPlugin =
  /*#__PURE__*/
  definePlugin({
    key: 'paragraph',
    node: { type: 'paragraph' },
    shortcuts: {
      toggle: {
        handler: ({ editor }: { readonly editor: Editor }) => {
          const sel = editor.read.selection();
          if (!sel || sel.kind !== 'text') return false;
          const { root } = sel;
          const blocks = editor.read.nodes.blocks({
            at: sel,
            mode: 'lowest',
            root,
          });
          if (blocks.length === 0) return false;
          return (
            editor.tx((tx) => {
              for (const [block, path] of blocks) {
                if (!isElementNode(block)) continue;
                if (block.type === 'summary') {
                  tx.setNodeProps(path, { level: undefined }, root);
                } else {
                  tx.setNodeProps(
                    path,
                    { level: undefined, type: 'paragraph' },
                    root
                  );
                }
              }
            }) !== null
          );
        },
        keys: ['mod+alt+digit0', 'mod+shift+digit0'],
      },
    },
    update: (ctx) => {
      const tx = ctx.tx as Transaction;
      return {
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

/** Headless plugin providing heading blocks, level commands, and shortcuts. */
export const HeadingPlugin =
  /*#__PURE__*/
  definePlugin({
    commands: ({ editor }) => ({
      setHeading: (path: Path, level: 1 | 2 | 3 | 4 | 5 | 6) => {
        editor.tx((tx) => {
          const cur = tx.nodes.get(path)?.[0];
          if (cur && isElementNode(cur) && cur.type === 'summary') {
            tx.setNodeProps(path, { level: clampHeadingLevel(level) });
          } else {
            tx.setNodeProps(path, {
              level: clampHeadingLevel(level),
              type: 'heading',
            });
          }
        });
      },
      toggle: (opts?: { readonly level?: number } | number) => {
        const rawLevel =
          typeof opts === 'number'
            ? opts
            : typeof opts?.level === 'number'
              ? opts.level
              : 1;
        const level = clampHeadingLevel(rawLevel || 1);
        editor.tx((tx) => {
          const sel = tx.selection();
          const root = sel?.root;
          const blocks =
            sel?.kind === 'text'
              ? tx.nodes.blocks({ at: sel, mode: 'lowest', root })
              : tx.nodes.blocks({ at: [0], mode: 'lowest', root });
          for (const [block, path] of blocks) {
            if (block.type === 'summary') {
              tx.setNodeProps(
                path,
                { level: block.level === level ? undefined : level },
                root
              );
            } else if (block.type === 'heading' && block.level === level) {
              tx.setNodeProps(
                path,
                { level: undefined, type: 'paragraph' },
                root
              );
            } else {
              tx.setNodeProps(path, { level, type: 'heading' }, root);
            }
          }
        });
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
    read: ({ editor }) => ({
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
      return {
        setLevel: (
          level: number,
          opts?: { readonly at?: Path; readonly root?: string }
        ): boolean => {
          const nextLevel = clampHeadingLevel(level);
          const sel = tx.selection();
          const root = opts?.root ?? sel?.root;
          if (Array.isArray(opts?.at) && opts.at.length > 0) {
            const cur = tx.nodes.get(opts.at, root)?.[0];
            if (cur && isElementNode(cur) && cur.type === 'summary') {
              tx.setNodeProps(opts.at, { level: nextLevel }, root);
            } else {
              tx.setNodeProps(
                opts.at,
                { level: nextLevel, type: 'heading' },
                root
              );
            }
            return true;
          }
          const resolveSelectedBlocks = (
            activeSel: Selection | null,
            targetRoot: string | undefined
          ): Array<readonly [ElementNode, Path]> => {
            if (!activeSel) return [];
            if (activeSel.kind === 'node') {
              const seen = new Set<string>();
              const collected: Array<readonly [ElementNode, Path]> = [];
              for (const p of activeSel.paths) {
                const nested = tx.nodes.blocks({
                  at: p,
                  mode: 'lowest',
                  root: targetRoot,
                });
                if (nested.length > 0) {
                  for (const entry of nested) {
                    const key = entry[1].join(',');
                    if (seen.has(key)) continue;
                    seen.add(key);
                    collected.push(entry);
                  }
                } else {
                  const direct = tx.nodes.get(p, targetRoot)?.[0];
                  if (direct && isElementNode(direct)) {
                    const key = p.join(',');
                    if (!seen.has(key)) {
                      seen.add(key);
                      collected.push([direct, p]);
                    }
                  }
                }
              }
              return collected;
            }
            return tx.nodes.blocks({
              at: activeSel,
              mode: 'lowest',
              root: targetRoot,
            });
          };
          const blocks = resolveSelectedBlocks(sel, root);
          if (blocks.length === 0) return false;
          let changed = false;
          for (const [block, path] of blocks) {
            if (isElementNode(block) && tx.schema.isVoid(block.type)) continue;
            if (isElementNode(block) && block.type === 'summary') {
              tx.setNodeProps(path, { level: nextLevel }, root);
            } else {
              tx.setNodeProps(
                path,
                { level: nextLevel, type: 'heading' },
                root
              );
            }
            changed = true;
          }
          return changed;
        },
        toggle: (opts?: { readonly level?: number } | number): boolean => {
          const rawLevel =
            typeof opts === 'number'
              ? opts
              : typeof opts?.level === 'number'
                ? opts.level
                : 1;
          const level = clampHeadingLevel(rawLevel || 1);
          const sel = tx.selection();
          const root = sel?.root;
          const blocks: Array<readonly [ElementNode, Path]> = !sel
            ? []
            : sel.kind === 'node'
              ? (() => {
                  const seen = new Set<string>();
                  const collected: Array<readonly [ElementNode, Path]> = [];
                  for (const p of sel.paths) {
                    const nested = tx.nodes.blocks({
                      at: p,
                      mode: 'lowest',
                      root,
                    });
                    if (nested.length > 0) {
                      for (const entry of nested) {
                        const key = entry[1].join(',');
                        if (seen.has(key)) continue;
                        seen.add(key);
                        collected.push(entry);
                      }
                    } else {
                      const direct = tx.nodes.get(p, root)?.[0];
                      if (direct && isElementNode(direct)) {
                        const key = p.join(',');
                        if (!seen.has(key)) {
                          seen.add(key);
                          collected.push([direct, p]);
                        }
                      }
                    }
                  }
                  return collected;
                })()
              : tx.nodes.blocks({ at: sel, mode: 'lowest', root });
          if (blocks.length === 0) return false;
          let changed = false;
          for (const [block, path] of blocks) {
            if (!isElementNode(block) || tx.schema.isVoid(block.type)) continue;
            if (block.type === 'summary') {
              tx.setNodeProps(
                path,
                { level: block.level === level ? undefined : level },
                root
              );
            } else if (block.type === 'heading' && block.level === level) {
              tx.setNodeProps(
                path,
                { level: undefined, type: 'paragraph' },
                root
              );
            } else {
              tx.setNodeProps(path, { level, type: 'heading' }, root);
            }
            changed = true;
          }
          return changed;
        },
        upsert: (
          props?: {
            readonly level?: number;
            readonly [key: string]: unknown;
          },
          opts?: BlockUpsertOptions
        ): boolean => {
          const level = clampHeadingLevel(props?.level ?? 1);
          const node: ElementNode = {
            ...props,
            children: Array.isArray(props?.children)
              ? (props.children as readonly Descendant[])
              : [{ text: '' }],
            level,
            type: 'heading',
          };
          return upsertBlockInTx(tx, node, opts);
        },
      };
    },
  });

const toggleBlockquoteInTx = (tx: Transaction): boolean => {
  const sel = tx.selection();
  if (!sel || sel.kind !== 'text') return false;
  const { root } = sel;
  const above = tx.nodes.above({
    at: sel.anchor.path,
    root,
    type: 'blockquote',
  });
  if (above) {
    const [quoteNode, quotePath] = above;
    const parentPath = quotePath.slice(0, -1);
    const idx = quotePath.at(-1) ?? 0;
    const hasBlockChildren =
      isElementNode(quoteNode) &&
      quoteNode.children.length > 0 &&
      quoteNode.children.some((c) => isElementNode(c));
    if (hasBlockChildren) {
      const extracted = quoteNode.children;
      tx.removeNodes(parentPath, idx, 1, root);
      tx.insertNodes(parentPath, idx, extracted, root);
      const pt = tx.points.start([...parentPath, idx], root);
      if (pt) tx.selection.set(pt);
    } else {
      tx.setNodeProps(quotePath, { type: 'paragraph' }, root);
    }
    return true;
  }
  const block = tx.nodes.block({ root });
  if (!block) return false;
  const [blockNode, blockPath] = block;
  const parentPath = blockPath.slice(0, -1);
  const idx = blockPath.at(-1) ?? 0;
  const quoteNode: ElementNode = {
    children: [blockNode],
    type: 'blockquote',
  };
  tx.removeNodes(parentPath, idx, 1, root);
  tx.insertNodes(parentPath, idx, [quoteNode], root);
  const pt = tx.points.start([...parentPath, idx, 0], root);
  if (pt) tx.selection.set(pt);
  return true;
};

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
export const BlockquotePlugin =
  /*#__PURE__*/
  definePlugin({
    activate: ({ editor }) => {
      normalizeBlockquotesInEditor(editor as Editor);
    },
    commands: ({ editor }) => ({
      toggle: () => {
        let applied = false;
        const committed = editor.tx((tx) => {
          applied = toggleBlockquoteInTx(tx);
        });
        return committed !== null && applied;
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
    key: 'blockquote',
    node: { content: 'block+', type: 'blockquote' },
    update: (ctx) => {
      const tx = ctx.tx as Transaction;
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
        toggle: (): boolean => toggleBlockquoteInTx(tx),
        upsert,
      };
    },
  });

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
    node: { type: 'codeBlock' },
    shortcuts: {
      Tab: ({ editor: scEditor }) => {
        const sel = scEditor.read.selection();
        if (!sel || sel.kind !== 'text') return false;
        const found = findEnclosingCodeBlockForTextSelection(scEditor, sel);
        if (!found) return false;
        scEditor.tx((tx) => {
          tx.text.insert(
            '  ',
            sel.root !== undefined ? { root: sel.root } : undefined
          );
        });
        return true;
      },
    },
    update: (ctx) => {
      const tx = ctx.tx as Transaction;
      return {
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
        toggle: (): boolean => {
          const sel = tx.selection();
          if (!sel || sel.kind !== 'text') return false;
          const { root } = sel;
          const above = tx.nodes.above({
            at: sel.anchor.path,
            root,
            type: 'codeBlock',
          });
          if (above) {
            tx.setNodeProps(
              above[1],
              { lang: undefined, language: undefined, type: 'paragraph' },
              root
            );
            return true;
          }
          const block = tx.nodes.block();
          if (!block) return false;
          tx.setNodeProps(block[1], { type: 'codeBlock' }, root);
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
            type: 'codeBlock',
          };
          return upsertBlockInTx(tx, node, opts);
        },
      };
    },
  });

/** Headless plugin providing code blocks with language metadata and codecs. */
export const CodeBlockPlugin =
  /*#__PURE__*/
  BaseCodeBlockPlugin.extend(() => ({
    commands: ({ around }) => [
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

const PASTE_BARE_URL_RE = /^\s*(https?:\/\/\S+|mailto:\S+)\s*$/i;

const LINK_PASTE_INPUT_RULE: PluginInputRule = {
  match: PASTE_BARE_URL_RE,
  ...{ on: 'paste' as const },
  run: (editor, match, point) => {
    if (editor.read.readOnly() || editor.read.view.isReadOnly()) {
      return false;
    }
    const rawUrl = match[1]?.trim();
    if (!rawUrl) return false;
    const safeUrl = sanitizeUrl(rawUrl);
    if (!safeUrl) return false;

    let applied = false;
    const outerSel = editor.read.selection();
    const explicitRoot =
      (point as Point & { readonly root?: string }).root ??
      (outerSel?.kind === 'text' ? outerSel.root : undefined);
    const lockPort = editor.getPort(LockPolicyPort);

    editor.tx(
      (tx) => {
        const txSel = tx.selection();
        let targetPoint = txSel?.kind === 'text' ? txSel.anchor : point;
        const targetRoot =
          explicitRoot ?? (txSel?.kind === 'text' ? txSel.root : undefined);
        const { path } = targetPoint;
        if (!Array.isArray(path) || path.length < 2) return;
        if (lockPort?.isPathLocked(path, targetRoot)) return;

        for (let len = path.length - 1; len >= 1; len -= 1) {
          const anc = tx.nodes.get(path.slice(0, len), targetRoot)?.[0];
          if (!isElementNode(anc)) continue;
          if (
            anc.type === 'codeBlock' ||
            anc.type === 'code_block' ||
            anc.type === 'code-block' ||
            anc.type === 'link' ||
            anc.type === 'a'
          ) {
            return;
          }
        }

        if (txSel?.kind === 'text' && !RangeApi.isCollapsed(txSel)) {
          const [start, end] = RangeApi.edges(txSel);
          if (!pathEquals(start.path, end.path)) return;
          if (end.offset > start.offset) {
            tx.deleteText(
              start.path,
              start.offset,
              end.offset - start.offset,
              targetRoot
            );
          }
          targetPoint = start;
        }
        const leafEntry = tx.nodes.get(targetPoint.path, targetRoot);
        if (!leafEntry || !isTextNode(leafEntry[0])) return;
        const leaf = leafEntry[0];
        const parentPath = targetPoint.path.slice(0, -1);
        const leafIdx = targetPoint.path.at(-1) ?? 0;
        const offset = Math.max(
          0,
          Math.min(targetPoint.offset, leaf.text.length)
        );
        const parentNode = tx.nodes.get(parentPath, targetRoot)?.[0];
        let textBeforeCaret = leaf.text.slice(0, offset);
        if (parentNode && isElementNode(parentNode) && leafIdx > 0) {
          let prefix = '';
          for (let i = 0; i < leafIdx; i += 1) {
            const sib = parentNode.children[i];
            if (sib) prefix += getPlainText([sib]);
          }
          textBeforeCaret = prefix + textBeforeCaret;
        }
        if (/\[[^\]\n]+\]\($/.test(textBeforeCaret)) {
          tx.insertText(targetPoint.path, offset, safeUrl, targetRoot);
          tx.setSelection({
            anchor: { offset: offset + safeUrl.length, path: targetPoint.path },
            focus: { offset: offset + safeUrl.length, path: targetPoint.path },
            kind: 'text',
            ...(targetRoot ? { root: targetRoot } : {}),
          });
          applied = true;
          return;
        }
        const marks: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(leaf)) {
          if (k !== 'text' && v !== undefined) marks[k] = v;
        }
        const afterText = leaf.text.slice(offset);
        const linkNode: LinkElement = {
          children: [{ ...marks, text: safeUrl }],
          type: 'link',
          url: safeUrl,
        };
        if (afterText.length > 0) {
          tx.deleteText(targetPoint.path, offset, afterText.length, targetRoot);
        }
        tx.insertNodes(
          parentPath,
          leafIdx + 1,
          [linkNode, { ...marks, text: afterText }],
          targetRoot
        );
        tx.setSelection({
          anchor: { offset: 0, path: [...parentPath, leafIdx + 2] },
          focus: { offset: 0, path: [...parentPath, leafIdx + 2] },
          kind: 'text',
          ...(targetRoot ? { root: targetRoot } : {}),
        });
        applied = true;
      },
      { merge: false, origin: 'paste', tags: ['paste'] }
    );

    return applied;
  },
};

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

/** Headless plugin providing inline hyperlinks, paste rules, and URL sanitization. */
export const LinkPlugin =
  /*#__PURE__*/
  definePlugin({
    __nodeType:
      /*#__PURE__*/
      pluginNodeType<LinkElement>(),
    api: () => ({
      getAttributes: (link: Readonly<Record<string, unknown>>) => {
        const href =
          typeof link.url === 'string'
            ? (admitLinkUrl(link.url) ?? undefined)
            : undefined;
        const target =
          typeof link.target === 'string' && link.target.length > 0
            ? link.target
            : undefined;
        return {
          ...(href ? { href } : {}),
          ...(target ? { rel: 'noopener noreferrer', target } : {}),
          ...(typeof link.title === 'string' ? { title: link.title } : {}),
        };
      },
      parseDraft: parseLinkDraftUrl,
    }),
    commands: ({ editor }) => ({
      setLinkUrl: (path: Path, url: string) => {
        const safe = admitLinkUrl(url);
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
          if (!isEmptyLinkNode(node)) return;
          if (
            tx.tags.has?.('historic') ||
            tx.tags.has?.('collaboration') ||
            tx.tags.has?.('sync:remote')
          ) {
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
    inputRules: [LINK_PASTE_INPUT_RULE],
    key: 'link',
    node: { inline: true, type: 'link' },
    update: (ctx) => {
      const tx = ctx.tx as Transaction;
      return {
        unwrap: (opts?: {
          readonly at?: Path | Point | Selection;
          readonly root?: string;
        }): boolean => {
          const sel = tx.selection();
          const atLoc = opts?.at;
          const locRoot =
            opts?.root ??
            (atLoc &&
            typeof atLoc === 'object' &&
            !Array.isArray(atLoc) &&
            'root' in atLoc &&
            typeof atLoc.root === 'string'
              ? atLoc.root
              : sel?.root);
          return Boolean(
            tx.nodes.unwrap({
              ...(atLoc !== undefined ? { at: atLoc } : {}),
              ...(locRoot !== undefined ? { root: locRoot } : {}),
              type: 'link',
            })
          );
        },
        upsert: (options: {
          readonly at?: Path | Point | Selection;
          readonly target?: string | null;
          readonly text?: string;
          readonly url: string;
        }): boolean => {
          const { at, target, text, url: rawUrl } = options;
          const hasTarget = 'target' in options;
          const normalizedTarget = target ?? undefined;
          const curSel = tx.selection();
          const targetLoc = at ?? curSel;
          if (!targetLoc) return false;
          const locRoot =
            typeof targetLoc === 'object' &&
            !Array.isArray(targetLoc) &&
            'root' in targetLoc &&
            typeof targetLoc.root === 'string'
              ? targetLoc.root
              : curSel?.root;

          const findExistingLink = (): readonly [ElementNode, Path] | null => {
            if (Array.isArray(targetLoc)) {
              const direct = tx.nodes.get(targetLoc, locRoot)?.[0];
              if (direct && isElementNode(direct) && direct.type === 'link') {
                return [direct, targetLoc];
              }
            }
            const probePath: Path | null = Array.isArray(targetLoc)
              ? targetLoc
              : 'path' in targetLoc && Array.isArray(targetLoc.path)
                ? targetLoc.path
                : 'anchor' in targetLoc && targetLoc.anchor
                  ? targetLoc.anchor.path
                  : null;
            if (!probePath) return null;
            for (let len = probePath.length; len >= 1; len -= 1) {
              const candidate = probePath.slice(0, len);
              const node = tx.nodes.get(candidate, locRoot)?.[0];
              if (node && isElementNode(node) && node.type === 'link') {
                return [node, candidate];
              }
            }
            return null;
          };

          const existing = findExistingLink();
          if (existing) {
            const [linkNode, linkPath] = existing;
            const nextUrl =
              rawUrl === linkNode.url ? linkNode.url : admitLinkUrl(rawUrl);
            if (!nextUrl) return false;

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
            return changed;
          }

          const safe = admitLinkUrl(rawUrl);
          if (!safe) return false;
          const nextText =
            text !== undefined && text.length > 0 ? text : undefined;

          const isExpandedTextRange =
            !Array.isArray(targetLoc) &&
            'anchor' in targetLoc &&
            'focus' in targetLoc &&
            targetLoc.anchor &&
            targetLoc.focus &&
            (!pathEquals(targetLoc.anchor.path, targetLoc.focus.path) ||
              targetLoc.anchor.offset !== targetLoc.focus.offset);

          if (isExpandedTextRange && at === undefined) {
            const wrapped = tx.nodes.wrap(
              {
                children: [],
                ...(normalizedTarget !== undefined
                  ? { target: normalizedTarget }
                  : {}),
                type: 'link',
                url: safe,
              },
              {
                replace: true,
                ...(locRoot !== undefined ? { root: locRoot } : {}),
                split: true,
              }
            );
            if (!wrapped) return false;
            if (nextText !== undefined) {
              const afterSel = tx.selection();
              const probePath =
                afterSel?.kind === 'text' ? afterSel.anchor.path : null;
              if (probePath) {
                for (let len = probePath.length; len >= 1; len -= 1) {
                  const candidate = probePath.slice(0, len);
                  const node = tx.nodes.get(candidate, locRoot)?.[0];
                  if (node && isElementNode(node) && node.type === 'link') {
                    if (getPlainText([node]) !== nextText) {
                      const firstLeaf = node.children.find(isTextNode);
                      const inheritedMarks: Record<string, unknown> = {};
                      if (firstLeaf) {
                        for (const [k, v] of Object.entries(firstLeaf)) {
                          if (k !== 'text' && v !== undefined) {
                            inheritedMarks[k] = v;
                          }
                        }
                      }
                      if (node.children.length > 0) {
                        tx.removeNodes(
                          candidate,
                          0,
                          node.children.length,
                          locRoot
                        );
                      }
                      tx.insertNodes(
                        candidate,
                        0,
                        [{ ...inheritedMarks, text: nextText }],
                        locRoot
                      );
                      const endPt: Point = {
                        offset: nextText.length,
                        path: [...candidate, 0],
                        ...(locRoot !== undefined ? { root: locRoot } : {}),
                      };
                      tx.setSelection({
                        anchor: endPt,
                        focus: endPt,
                        kind: 'text',
                        ...(locRoot !== undefined ? { root: locRoot } : {}),
                      });
                    }
                    break;
                  }
                }
              }
            }
            return true;
          }

          const insertPoint: Point | null =
            !Array.isArray(targetLoc) &&
            'path' in targetLoc &&
            'offset' in targetLoc
              ? targetLoc
              : !Array.isArray(targetLoc) &&
                  'anchor' in targetLoc &&
                  targetLoc.anchor
                ? targetLoc.anchor
                : null;
          if (!insertPoint || insertPoint.path.length < 2) return false;

          const leaf = tx.nodes.get(insertPoint.path, locRoot)?.[0];
          if (!leaf || !isTextNode(leaf)) return false;

          const inheritedMarks: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(leaf)) {
            if (k !== 'text' && v !== undefined) inheritedMarks[k] = v;
          }
          const linkElement: LinkElement = {
            children: [{ ...inheritedMarks, text: nextText ?? safe }],
            ...(normalizedTarget !== undefined
              ? { target: normalizedTarget }
              : {}),
            type: 'link',
            url: safe,
          };
          const parentPath = insertPoint.path.slice(0, -1);
          const leafIdx = insertPoint.path.at(-1) ?? 0;
          const afterLinkIdx = leafIdx + 2;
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
            offset: 0,
            path: [...parentPath, afterLinkIdx],
            ...(locRoot !== undefined ? { root: locRoot } : {}),
          };
          tx.setSelection({
            anchor: nextPt,
            focus: nextPt,
            kind: 'text',
            ...(locRoot !== undefined ? { root: locRoot } : {}),
          });
          return true;
        },
      };
    },
  });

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
/** Headless mark plugin toggling inline code formatting. */
export const CodePlugin =
  /*#__PURE__*/
  defineMarkPlugin('code', 'Mod+e');
/** Headless mark plugin toggling inline text highlight formatting. */
export const HighlightPlugin =
  /*#__PURE__*/
  defineMarkPlugin('highlight');
