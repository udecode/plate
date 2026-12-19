import {
  type CapabilitySlot,
  cloneValue,
  createPortToken,
  definePlugin,
  type Descendant,
  type Editor,
  type ElementNode,
  getPlainText,
  HOOK_INTERCEPT_TX,
  isEditorDryRun,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  pathCompare,
  pathEquals,
  pathIsAncestor,
  pathStartsWith,
  pluginNodeType,
  type Point,
  type Range,
  RangeApi,
  type Selection,
  SelectionApi,
  type StateStore,
  type TextSelection,
  type Transaction,
} from '../../core';

/** Heading level from 1 to 6 used by toggle heading summaries. */
export type DetailsHeadingLevel = 1 | 2 | 3 | 4 | 5 | 6;

/** Element node representing the summary header of a details block. */
export interface DetailsSummaryElement extends ElementNode {
  readonly id?: string;
  readonly level?: DetailsHeadingLevel;
  readonly type: 'summary';
}

/** Element node representing a collapsible details toggle container. */
export interface DetailsElement extends ElementNode {
  readonly id?: string;
  readonly open?: boolean;
  readonly type: 'details';
}

/** Configuration options for the details and summary plugins. */
export interface BaseDetailsPluginOptions {
  readonly component?: unknown;
  readonly [key: string]: unknown;
}

/** Per-view state tracking which details block keys are currently open. */
export type BaseDetailsViewState = {
  openKeys: Set<NodeKey | string>;
};

const defaultDetailsOptions: BaseDetailsPluginOptions = {};

const NON_TEXT_BLOCK_TYPES = new Set([
  'blockquote',
  'callout',
  'codeBlock',
  'code_block',
  'code-block',
  'column',
  'columnGroup',
  'column_group',
  'details',
  'summary',
  'table',
  'table-cell',
  'table-header',
  'table-row',
  'tableCell',
  'tableHeaderCell',
  'tableRow',
  'td',
  'th',
  'tr',
]);

const NON_WRAPPABLE_TYPES = new Set([
  'column',
  'summary',
  'table-cell',
  'table-header',
  'table-row',
  'tableCell',
  'tableHeaderCell',
  'tableRow',
  'td',
  'th',
  'tr',
]);

function normalizeRoot(root?: string | null): string | undefined {
  return root === undefined || root === null || root === 'main'
    ? undefined
    : root;
}

function isSummaryHeadingLevel(value: unknown): value is DetailsHeadingLevel {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= 6
  );
}

function readHeadingLevel(node: ElementNode): DetailsHeadingLevel | undefined {
  if (node.type === 'heading' && isSummaryHeadingLevel(node.level)) {
    return node.level;
  }
  const match = /^h([1-6])$/.exec(node.type);
  if (match) {
    const level = Number(match[1]);
    if (isSummaryHeadingLevel(level)) return level;
  }
  return undefined;
}

function isResettableHeading(node: ElementNode): boolean {
  return node.type === 'heading' || /^h[1-6]$/.test(node.type);
}

function isListElement(node: ElementNode): boolean {
  return (
    node.listType !== undefined ||
    node.listStyleType !== undefined ||
    node.type === 'list'
  );
}

function isCollapsedTextSelection(sel: Selection | null): sel is TextSelection {
  return (
    sel !== null &&
    sel.kind === 'text' &&
    pathEquals(sel.anchor.path, sel.focus.path) &&
    sel.anchor.offset === sel.focus.offset
  );
}

function getEdgePoint(
  node: Descendant | null | undefined,
  nodePath: Path,
  end: boolean,
  root?: string
): Point | null {
  if (!node) return null;
  let cur: Descendant = node;
  const path = [...nodePath];
  while (isElementNode(cur) && cur.children.length > 0) {
    const idx = end ? cur.children.length - 1 : 0;
    path.push(idx);
    cur = cur.children[idx];
  }
  if (!isTextNode(cur)) return null;
  return {
    offset: end ? cur.text.length : 0,
    path,
    ...(root ? { root } : {}),
  };
}

function isPointAtEdge(
  point: Point,
  node: Descendant,
  nodePath: Path,
  end: boolean
): boolean {
  const edge = getEdgePoint(node, nodePath, end);
  return (
    edge !== null &&
    pathEquals(point.path, edge.path) &&
    point.offset === edge.offset
  );
}

function getOpenKeysSet(
  store: StateStore<BaseDetailsViewState>
): Set<NodeKey | string> {
  const raw = store.get('openKeys');
  return raw instanceof Set ? raw : new Set<NodeKey | string>();
}

function hasOpenKey(
  openKeys: ReadonlySet<NodeKey | string>,
  key: NodeKey | string | null | undefined
): boolean {
  if (key === null || key === undefined) return false;
  if (openKeys.has(key)) return true;
  const keyStr = String(key);
  if (openKeys.has(keyStr)) return true;
  for (const existing of openKeys) {
    if (String(existing) === keyStr) return true;
  }
  return false;
}

function applyOpenKeys(
  store: StateStore<BaseDetailsViewState>,
  keys: Iterable<NodeKey | string>,
  open: boolean
): boolean {
  const list = [...keys];
  if (list.length === 0) return false;
  const current = getOpenKeysSet(store);
  let changed = false;
  for (const key of list) {
    if (hasOpenKey(current, key) !== open) {
      changed = true;
      break;
    }
  }
  if (!changed) return false;
  const next = new Set(current);
  for (const key of list) {
    if (open) {
      next.add(key);
      next.add(String(key));
    } else {
      const keyStr = String(key);
      next.delete(key);
      next.delete(keyStr);
      for (const existing of [...next]) {
        if (String(existing) === keyStr) next.delete(existing);
      }
    }
  }
  store.set('openKeys', next);
  return true;
}

function findNodeEntryByKey(
  editor: Editor,
  key: NodeKey | string,
  root?: string
): readonly [ElementNode, Path] | null {
  const targetStr = String(key);
  const walk = (
    nodes: readonly Descendant[],
    prefix: Path
  ): readonly [ElementNode, Path] | null => {
    for (let i = 0; i < nodes.length; i += 1) {
      const child = nodes[i];
      if (!isElementNode(child)) continue;
      const path = [...prefix, i];
      const childKey = editor.read.key(child, root);
      if (
        (childKey !== null &&
          childKey !== undefined &&
          String(childKey) === targetStr) ||
        (typeof child.id === 'string' && child.id === targetStr)
      ) {
        return [child, path];
      }
      if (child.children.length > 0) {
        const hit = walk(child.children, path);
        if (hit) return hit;
      }
    }
    return null;
  };
  return walk(editor.read.children(root), []);
}

function findDetailsAncestorsInRead(
  editor: Editor,
  path: Path,
  root?: string
): Array<readonly [ElementNode, Path, number]> {
  const results: Array<readonly [ElementNode, Path, number]> = [];
  for (let depth = 1; depth < path.length; depth += 1) {
    const ancestorPath = path.slice(0, depth);
    const node = editor.read.node(ancestorPath, root);
    if (node && isElementNode(node) && node.type === 'details') {
      results.push([node, ancestorPath, path[depth]]);
    }
  }
  return results;
}

function findLowestDetailsForPath(
  getNode: (path: Path) => Descendant | null | undefined,
  path: Path
): readonly [ElementNode, Path] | null {
  for (let depth = path.length; depth >= 1; depth -= 1) {
    const candidatePath = path.slice(0, depth);
    const node = getNode(candidatePath);
    if (node && isElementNode(node) && node.type === 'details') {
      return [node, candidatePath];
    }
  }
  return null;
}

function findLowestBlockPath(
  getNode: (path: Path) => Descendant | null | undefined,
  editor: Editor,
  pointPath: Path
): readonly [ElementNode, Path] | null {
  for (let depth = pointPath.length - 1; depth >= 1; depth -= 1) {
    const candidatePath = pointPath.slice(0, depth);
    const node = getNode(candidatePath);
    if (node && isElementNode(node) && !editor.kit.schema.isInline(node.type)) {
      return [node, candidatePath];
    }
  }
  return null;
}

function isFirstChildOfDetails(
  getNode: (path: Path) => Descendant | null | undefined,
  blockPath: Path
): readonly [ElementNode, Path] | null {
  if (blockPath.length < 2 || blockPath.at(-1) !== 0) return null;
  const parentPath = blockPath.slice(0, -1);
  const parent = getNode(parentPath);
  if (!parent || !isElementNode(parent) || parent.type !== 'details') {
    return null;
  }
  return [parent, parentPath];
}

function buildReleasedTitle(editor: Editor, title: ElementNode): ElementNode {
  const cloned = cloneValue(title) as Record<string, unknown>;
  const level =
    !isListElement(title) && isSummaryHeadingLevel(title.level)
      ? title.level
      : undefined;
  const headingInstalled = editor.kit.pluginsByKey.has('heading');
  if (level !== undefined && headingInstalled) {
    return {
      ...(cloned as ElementNode),
      level,
      type: 'heading',
    };
  }
  delete cloned.level;
  return {
    ...(cloned as ElementNode),
    type: 'paragraph',
  };
}

interface UnwrapResult {
  readonly bodyCount: number;
  readonly detailsIdx: number;
  readonly detailsNode: ElementNode;
  readonly parentPath: Path;
}

function unwrapDetailsInTx(
  tx: Transaction,
  editor: Editor,
  detailsPath: Path,
  root?: string,
  onUnwrapOpen?: (node: ElementNode) => void
): UnwrapResult | null {
  const normRoot = normalizeRoot(root);
  const entry = tx.nodes.get(detailsPath, normRoot);
  const detailsNode = entry?.[0];
  if (
    !detailsNode ||
    !isElementNode(detailsNode) ||
    detailsNode.type !== 'details'
  ) {
    return null;
  }
  const title = detailsNode.children[0];
  if (!title || !isElementNode(title)) return null;

  onUnwrapOpen?.(detailsNode);

  const releasedTitle =
    title.type === 'summary'
      ? buildReleasedTitle(editor, title)
      : cloneValue(title);
  const bodyChildren = detailsNode.children.slice(1).map((c) => cloneValue(c));
  const replacement: Descendant[] = [releasedTitle, ...bodyChildren];

  const prevSel = tx.selection();
  const parentPath = detailsPath.slice(0, -1);
  const detailsIdx = detailsPath.at(-1) ?? 0;
  const shift = replacement.length - 1;

  const remapPath = (p: Path): Path => {
    if (pathIsAncestor(detailsPath, p) && p.length > detailsPath.length) {
      const childIdx = p[detailsPath.length];
      return [
        ...parentPath,
        detailsIdx + childIdx,
        ...p.slice(detailsPath.length + 1),
      ];
    }
    if (pathEquals(detailsPath, p)) {
      return [...parentPath, detailsIdx];
    }
    if (
      shift !== 0 &&
      p.length > parentPath.length &&
      pathEquals(p.slice(0, parentPath.length), parentPath) &&
      p[parentPath.length] > detailsIdx
    ) {
      return [
        ...parentPath,
        p[parentPath.length] + shift,
        ...p.slice(parentPath.length + 1),
      ];
    }
    return p;
  };

  tx.removeNodes(parentPath, detailsIdx, 1, normRoot);
  tx.insertNodes(parentPath, detailsIdx, replacement, normRoot);

  if (prevSel && normalizeRoot(prevSel.root) === normRoot) {
    if (prevSel.kind === 'text') {
      tx.setSelection({
        anchor: {
          offset: prevSel.anchor.offset,
          path: remapPath(prevSel.anchor.path),
        },
        focus: {
          offset: prevSel.focus.offset,
          path: remapPath(prevSel.focus.path),
        },
        kind: 'text',
        ...(prevSel.root ? { root: prevSel.root } : {}),
      });
    } else if (prevSel.kind === 'node') {
      tx.setSelection({
        ...prevSel,
        ...(prevSel.anchorPath
          ? { anchorPath: remapPath(prevSel.anchorPath) }
          : {}),
        ...(prevSel.focusPath
          ? { focusPath: remapPath(prevSel.focusPath) }
          : {}),
        paths: prevSel.paths.map(remapPath),
      });
    }
  }

  return {
    bodyCount: bodyChildren.length,
    detailsIdx,
    detailsNode,
    parentPath,
  };
}

function collectTargetBlocks(
  tx: Transaction,
  editor: Editor,
  at: unknown,
  root?: string
): Array<readonly [ElementNode, Path]> {
  const normRoot = normalizeRoot(root);
  const getNode = (p: Path) => tx.nodes.get(p, normRoot)?.[0];

  if (Array.isArray(at)) {
    const node = getNode(at as Path);
    return node && isElementNode(node) ? [[node, at as Path]] : [];
  }

  const sel =
    at && typeof at === 'object' && ('kind' in at || 'anchor' in at)
      ? (at as Selection)
      : tx.selection();

  if (!sel) return [];

  if (sel.kind === 'node') {
    const out: Array<readonly [ElementNode, Path]> = [];
    const sorted = [...sel.paths].sort(pathCompare);
    for (const p of sorted) {
      const node = getNode(p);
      if (node && isElementNode(node)) out.push([node, p]);
    }
    return out;
  }

  if (sel.kind === 'text') {
    const raw = tx.nodes.blocks({ at: sel, mode: 'lowest', root: normRoot });
    if (raw.length > 0) {
      return raw.filter((e): e is readonly [ElementNode, Path] =>
        isElementNode(e[0])
      );
    }
    const fallback = findLowestBlockPath(getNode, editor, sel.anchor.path);
    return fallback ? [fallback] : [];
  }

  return [];
}

function resolveSiblingSpanForWrap(
  tx: Transaction,
  editor: Editor,
  at: unknown,
  root?: string
): Array<readonly [ElementNode, Path]> {
  const normRoot = normalizeRoot(root);
  const getNode = (p: Path) => tx.nodes.get(p, normRoot)?.[0];
  const raw = collectTargetBlocks(tx, editor, at, normRoot);
  if (raw.length === 0) return [];
  if (raw.length === 1) return raw;

  const firstPath = raw[0][1];
  const lastEntry = raw.at(-1);
  if (!lastEntry) return raw;
  const lastPath = lastEntry[1];
  let commonLen = 0;
  const maxCommon = Math.min(firstPath.length, lastPath.length) - 1;
  while (
    commonLen < maxCommon &&
    firstPath[commonLen] === lastPath[commonLen]
  ) {
    commonLen += 1;
  }
  const parentPath = firstPath.slice(0, commonLen);
  const startIdx = firstPath[commonLen];
  const endIdx = lastPath[commonLen];
  if (startIdx === undefined || endIdx === undefined) return [];
  const lo = Math.min(startIdx, endIdx);
  const hi = Math.max(startIdx, endIdx);

  const span: Array<readonly [ElementNode, Path]> = [];
  for (let idx = lo; idx <= hi; idx += 1) {
    const p = [...parentPath, idx];
    const node = getNode(p);
    if (!node || !isElementNode(node)) return [];
    span.push([node, p]);
  }
  return span;
}

function isTextBlockForSummary(editor: Editor, node: ElementNode): boolean {
  if (
    NON_TEXT_BLOCK_TYPES.has(node.type) ||
    editor.kit.schema.isVoid(node.type)
  ) {
    return false;
  }
  if (node.children.length === 0) return false;
  return node.children.every(
    (child) =>
      isTextNode(child) ||
      (isElementNode(child) && editor.kit.schema.isInline(child.type))
  );
}

/** Headless plugin defining the summary child node of a details block. */
export const BaseDetailsSummaryPlugin = definePlugin({
  __nodeType: pluginNodeType<DetailsSummaryElement>(),
  dom: { element: () => ({ tag: 'summary' }) },
  key: 'detailsSummary',
  node: { selectable: false, type: 'summary' },
  options: defaultDetailsOptions,
  renderStatic: (_node, childrenHtml) => `<summary>${childrenHtml}</summary>`,
});

const DETAILS_CAPABILITY_ID = Symbol.for('platejs.vnext.details');

interface DetailsInternalPortApi {
  readonly hasOtherFocusedView: (targetEditor: Editor) => boolean;
  readonly isOpenFor: (
    targetEditor: Editor | undefined,
    node: ElementNode,
    root?: string,
    keyOverride?: NodeKey | string | null
  ) => boolean | undefined;
  readonly noteFocused: (targetEditor: Editor) => void;
  readonly registerView: (
    targetEditor: Editor,
    handlers: {
      readonly isOpen: (
        node: ElementNode,
        root?: string,
        keyOverride?: NodeKey | string | null
      ) => boolean;
      readonly scheduleOpen: (path: Path, root?: string) => void;
    }
  ) => void;
  readonly scheduleOpenFrom: (
    sourceEditor: Editor,
    path: Path,
    root?: string
  ) => void;
  readonly setOpenChecker: (
    checker: (
      node: ElementNode,
      root?: string,
      keyOverride?: NodeKey | string | null
    ) => boolean,
    targetEditor?: Editor
  ) => void;
}

const DETAILS_INTERNAL_PORT =
  createPortToken<DetailsInternalPortApi>('details.internal');

function isChildViewEditor(ed: Editor): boolean {
  const parent = (ed as { readonly editor?: unknown }).editor;
  return Boolean(parent && parent !== ed);
}

function createDetailsCapability(): CapabilitySlot<Record<string, never>> {
  return {
    createSessionState: (host) => {
      const checkersByEditor = new WeakMap<
        Editor,
        (
          node: ElementNode,
          root?: string,
          keyOverride?: NodeKey | string | null
        ) => boolean
      >();
      const schedulersByEditor = new WeakMap<
        Editor,
        (path: Path, root?: string) => void
      >();
      const trackedSet = new WeakSet<Editor>();
      const trackedRefs: Array<WeakRef<Editor>> = [];
      let defaultChecker:
        | ((
            node: ElementNode,
            root?: string,
            keyOverride?: NodeKey | string | null
          ) => boolean)
        | null = null;
      let lastFocusedRef: WeakRef<Editor> | null = null;

      const collectLiveEditors = (): Editor[] => {
        const live: Editor[] = [];
        for (let i = trackedRefs.length - 1; i >= 0; i -= 1) {
          const ed = trackedRefs[i].deref();
          if (!ed) {
            trackedRefs.splice(i, 1);
            continue;
          }
          live.push(ed);
        }
        return live;
      };

      const trackEditor = (ed: Editor): void => {
        if (trackedSet.has(ed)) return;
        trackedSet.add(ed);
        trackedRefs.push(new WeakRef(ed));
      };

      const getActiveOpenChecker = ():
        | ((
            node: ElementNode,
            root?: string,
            keyOverride?: NodeKey | string | null
          ) => boolean)
        | null => {
        for (const ed of collectLiveEditors()) {
          if (isChildViewEditor(ed) && ed.read.view?.isFocused?.()) {
            const checker = checkersByEditor.get(ed);
            if (checker) return checker;
          }
        }
        return defaultChecker;
      };

      host.registerPort(DETAILS_INTERNAL_PORT, {
        hasOtherFocusedView: (targetEditor) =>
          collectLiveEditors().some(
            (ed) =>
              ed !== targetEditor &&
              isChildViewEditor(ed) &&
              Boolean(ed.read.view?.isFocused?.())
          ),
        isOpenFor: (targetEditor, node, root, keyOverride) => {
          const checker = targetEditor
            ? checkersByEditor.get(targetEditor)
            : undefined;
          return checker ? checker(node, root, keyOverride) : undefined;
        },
        noteFocused: (targetEditor) => {
          if (isChildViewEditor(targetEditor)) {
            lastFocusedRef = new WeakRef(targetEditor);
          }
        },
        registerView: (targetEditor, handlers) => {
          trackEditor(targetEditor);
          checkersByEditor.set(targetEditor, handlers.isOpen);
          schedulersByEditor.set(targetEditor, handlers.scheduleOpen);
          if (!defaultChecker || !isChildViewEditor(targetEditor)) {
            defaultChecker = handlers.isOpen;
          }
        },
        scheduleOpenFrom: (sourceEditor, path, root) => {
          if (isChildViewEditor(sourceEditor)) {
            schedulersByEditor.get(sourceEditor)?.(path, root);
            return;
          }
          schedulersByEditor.get(sourceEditor)?.(path, root);
          const childViews = collectLiveEditors().filter(isChildViewEditor);
          const focusedViews = childViews.filter((ed) =>
            Boolean(ed.read.view?.isFocused?.())
          );
          if (focusedViews.length > 0) {
            for (const ed of focusedViews) {
              schedulersByEditor.get(ed)?.(path, root);
            }
            return;
          }
          const lastFocused = lastFocusedRef?.deref();
          if (lastFocused && childViews.includes(lastFocused)) {
            schedulersByEditor.get(lastFocused)?.(path, root);
            return;
          }
          if (childViews.length === 1) {
            schedulersByEditor.get(childViews[0])?.(path, root);
          }
        },
        setOpenChecker: (checker, targetEditor) => {
          if (targetEditor) {
            trackEditor(targetEditor);
            checkersByEditor.set(targetEditor, checker);
            if (!defaultChecker || !isChildViewEditor(targetEditor)) {
              defaultChecker = checker;
            }
          } else {
            defaultChecker = checker;
          }
        },
      });

      return {
        interceptTx: (tx, next) => {
          const blocksApi = tx.blocks as unknown as {
            insert?: (
              nodes: Descendant | readonly Descendant[],
              opts?: Readonly<Record<string, unknown>>
            ) => unknown;
            reset?: (opts?: {
              readonly at?: unknown;
              readonly root?: string;
              readonly unset?: string | readonly string[];
            }) => boolean;
          };
          const origInsert = blocksApi?.insert;
          const origReset = blocksApi?.reset;
          if (typeof origInsert === 'function') {
            blocksApi.insert = (nodes, opts) => {
              const isOpenChecker = getActiveOpenChecker();
              if (isOpenChecker) {
                const sel = tx.selection();
                const root = normalizeRoot(
                  (typeof opts?.root === 'string' ? opts.root : undefined) ??
                    (sel?.kind === 'text' ? sel.root : undefined)
                );
                const getNode = (p: Path) => tx.nodes.get(p, root)?.[0];
                let refPath: Path | null = null;
                if (opts?.after !== undefined) {
                  if (Array.isArray(opts.after) && opts.after.length > 0) {
                    refPath = opts.after as Path;
                  } else if (typeof opts.after === 'string') {
                    const found = tx.nodes.get(opts.after, root);
                    if (found && found[1].length > 0) refPath = found[1];
                  }
                } else if (
                  opts?.before === undefined &&
                  opts?.at === undefined &&
                  sel?.kind === 'text' &&
                  sel.anchor.path.length > 0
                ) {
                  refPath = sel.anchor.path;
                }
                if (refPath) {
                  const hit = findLowestDetailsForPath(getNode, refPath);
                  if (
                    hit &&
                    refPath.length > hit[1].length &&
                    refPath[hit[1].length] === 0 &&
                    !isOpenChecker(hit[0], root, tx.key(hit[0]))
                  ) {
                    return origInsert(nodes, {
                      ...opts,
                      after: hit[1],
                      replaceEmpty: false,
                    });
                  }
                }
              }
              return origInsert(nodes, opts);
            };
          }
          if (typeof origReset === 'function') {
            blocksApi.reset = (opts) => {
              const sel = tx.selection();
              const rawAt = opts?.at;
              const rawAtRoot =
                rawAt &&
                typeof rawAt === 'object' &&
                !Array.isArray(rawAt) &&
                typeof (rawAt as { readonly root?: unknown }).root === 'string'
                  ? (rawAt as { readonly root: string }).root
                  : undefined;
              const root = normalizeRoot(opts?.root ?? rawAtRoot ?? sel?.root);
              const getNode = (p: Path) => tx.nodes.get(p, root)?.[0];

              const targetEntries: Array<readonly [ElementNode, Path]> = [];
              const seenPaths = new Set<string>();
              const pushEntry = (node: Descendant | undefined, p: Path) => {
                if (!node || !isElementNode(node)) return;
                const k = p.join(',');
                if (seenPaths.has(k)) return;
                seenPaths.add(k);
                targetEntries.push([node, p]);
              };

              if (
                rawAt &&
                typeof rawAt === 'object' &&
                !Array.isArray(rawAt) &&
                (rawAt as { readonly kind?: unknown }).kind === 'node' &&
                Array.isArray((rawAt as { readonly paths?: unknown }).paths)
              ) {
                for (const p of (rawAt as { readonly paths: readonly Path[] })
                  .paths) {
                  pushEntry(getNode(p), p);
                }
              } else if (Array.isArray(rawAt)) {
                pushEntry(getNode(rawAt as Path), rawAt as Path);
              } else if (rawAt === undefined && sel?.kind === 'text') {
                for (const entry of tx.nodes.blocks({
                  at: sel,
                  mode: 'lowest',
                  root,
                })) {
                  pushEntry(entry[0], entry[1]);
                }
              }

              const hasSummaryTarget = targetEntries.some(
                ([n]) => n.type === 'summary'
              );
              if (!hasSummaryTarget) {
                return origReset(opts);
              }

              const unsetKeys: string[] =
                opts?.unset === undefined
                  ? []
                  : Array.isArray(opts.unset)
                    ? opts.unset.filter(
                        (k): k is string => typeof k === 'string'
                      )
                    : typeof opts.unset === 'string'
                      ? [opts.unset]
                      : [];
              for (const [node, path] of targetEntries) {
                const patch: Record<string, unknown> = {};
                if (node.type !== 'summary' && node.type !== 'paragraph') {
                  patch.type = 'paragraph';
                }
                for (const k of unsetKeys) {
                  if (
                    k !== 'type' &&
                    k !== 'children' &&
                    Object.hasOwn(node, k)
                  ) {
                    patch[k] = undefined;
                  }
                }
                if (Object.keys(patch).length > 0) {
                  tx.setNodeProps(path, patch, root);
                }
              }
              return true;
            };
          }
          const txRec = tx as unknown as {
            plugin?: (handle: unknown) => Record<string, unknown> | undefined;
          };
          const origPlugin = txRec.plugin;
          if (typeof origPlugin === 'function') {
            const resolvePluginKey = (handle: unknown): string | undefined => {
              if (typeof handle === 'string') return handle;
              if (handle && typeof handle === 'object') {
                const rec = handle as Record<string, unknown>;
                if (typeof rec.key === 'string') return rec.key;
                const inner = rec.handle as Record<string, unknown> | undefined;
                if (typeof inner?.key === 'string') return inner.key;
              }
              return undefined;
            };
            const resolveListTargetTypes = (): ReadonlySet<string> | null => {
              const ed = collectLiveEditors()[0];
              const entry = ed?.kit.pluginsByKey.get('list');
              const rawTargets = entry?.options?.targetPlugins;
              if (!Array.isArray(rawTargets) || rawTargets.length === 0) {
                return null;
              }
              const allowed = new Set<string>();
              for (const target of rawTargets) {
                if (typeof target === 'string') {
                  allowed.add(target);
                } else if (target && typeof target === 'object') {
                  const rec = target as Record<string, unknown>;
                  const spec =
                    (rec.spec as Record<string, unknown> | undefined) ??
                    ((rec.handle as Record<string, unknown> | undefined)
                      ?.spec as Record<string, unknown> | undefined);
                  const nodeRec = spec?.node as
                    | Record<string, unknown>
                    | undefined;
                  const schemaRec = spec?.schema as
                    | { readonly element?: { readonly type?: unknown } }
                    | undefined;
                  const resolvedType =
                    (typeof nodeRec?.type === 'string'
                      ? nodeRec.type
                      : undefined) ??
                    (typeof schemaRec?.element?.type === 'string'
                      ? schemaRec.element.type
                      : undefined) ??
                    (typeof rec.key === 'string' ? rec.key : undefined);
                  if (resolvedType) allowed.add(resolvedType);
                }
              }
              return allowed.size > 0 ? allowed : null;
            };
            const collectTxTargetBlocks = (
              root: string | undefined
            ): Array<readonly [ElementNode, Path]> => {
              const sel = tx.selection();
              const getNode = (p: Path) => tx.nodes.get(p, root)?.[0];
              if (sel?.kind === 'node') {
                const out: Array<readonly [ElementNode, Path]> = [];
                for (const p of sel.paths) {
                  const n = getNode(p);
                  if (n && isElementNode(n)) out.push([n, p]);
                }
                return out;
              }
              return tx.nodes.blocks({ mode: 'lowest', root });
            };

            txRec.plugin = (handle: unknown) => {
              const api = origPlugin.call(tx, handle);
              const key = resolvePluginKey(handle);
              if (
                key === 'blockquote' &&
                api &&
                typeof api.toggle === 'function'
              ) {
                const origToggle = api.toggle as (
                  ...args: unknown[]
                ) => unknown;
                return {
                  ...api,
                  toggle: (...args: unknown[]) => {
                    const sel = tx.selection();
                    const root = normalizeRoot(sel?.root);
                    const getNode = (p: Path) => tx.nodes.get(p, root)?.[0];
                    const blocks = collectTxTargetBlocks(root);
                    if (
                      blocks.some(([, p]) =>
                        Boolean(isFirstChildOfDetails(getNode, p))
                      )
                    ) {
                      return false;
                    }
                    return origToggle.apply(api, args);
                  },
                };
              }
              if (key === 'list' && api && typeof api.set === 'function') {
                const origSet = api.set as (...args: unknown[]) => unknown;
                return {
                  ...api,
                  set: (...args: unknown[]) => {
                    const sel = tx.selection();
                    const root = normalizeRoot(sel?.root);
                    const getNode = (p: Path) => tx.nodes.get(p, root)?.[0];
                    const blocks = collectTxTargetBlocks(root);
                    const detailsPaths: Path[] = [];
                    for (const [, p] of blocks) {
                      const hit = isFirstChildOfDetails(getNode, p);
                      if (hit) detailsPaths.push(hit[1]);
                    }
                    if (detailsPaths.length > 0) {
                      const allowedTargets = resolveListTargetTypes();
                      if (allowedTargets) {
                        for (const detailsPath of detailsPaths) {
                          const detailsNode = getNode(detailsPath);
                          if (!detailsNode || !isElementNode(detailsNode)) {
                            continue;
                          }
                          for (const child of detailsNode.children.slice(1)) {
                            if (
                              isElementNode(child) &&
                              !allowedTargets.has(child.type)
                            ) {
                              return false;
                            }
                          }
                        }
                      }
                    }
                    return origSet.apply(api, args);
                  },
                };
              }
              return api;
            };
          }
          try {
            next();
          } finally {
            if (typeof origInsert === 'function') blocksApi.insert = origInsert;
            if (typeof origReset === 'function') blocksApi.reset = origReset;
            if (typeof origPlugin === 'function') txRec.plugin = origPlugin;
          }
        },
        state: {},
      };
    },
    hookMask: HOOK_INTERCEPT_TX,
    id: DETAILS_CAPABILITY_ID,
    priority: 15,
  };
}

/** Headless plugin providing collapsible details toggle blocks and state. */
export const BaseDetailsPlugin = definePlugin({
  __nodeType: pluginNodeType<DetailsElement>(),
  capabilities: [createDetailsCapability()],
  dependencies: [BaseDetailsSummaryPlugin],
  dom: { element: () => ({ tag: 'details' }) },
  initialViewState: (): BaseDetailsViewState => ({
    openKeys: new Set<NodeKey | string>(),
  }),
  key: 'details',
  node: { content: 'summary block*', type: 'details' },
  options: defaultDetailsOptions,
  renderStatic: (_node, childrenHtml) => `<details>${childrenHtml}</details>`,
  stateFields: (): BaseDetailsViewState => ({
    openKeys: new Set<NodeKey | string>(),
  }),
}).extend((extCtx) => {
  const { editor } = extCtx;
  const viewStore = (extCtx.viewStore ??
    extCtx.store) as StateStore<BaseDetailsViewState>;

  const pendingOpenPaths: Array<{
    readonly path: Path;
    readonly root?: string;
  }> = [];
  const unwrappedOpenNodes = new WeakSet<ElementNode>();

  const queueLocalOpenPath = (path: Path, root?: string) => {
    if (isEditorDryRun(editor)) return;
    pendingOpenPaths.push({ path: [...path], root: normalizeRoot(root) });
  };

  const scheduleOpenPath = (path: Path, root?: string) => {
    if (isEditorDryRun(editor)) return;
    const port = editor.getPort?.(DETAILS_INTERNAL_PORT);
    if (port) {
      port.scheduleOpenFrom(editor, path, root);
    } else {
      queueLocalOpenPath(path, root);
    }
  };

  const flushPendingOpenPaths = () => {
    if (pendingOpenPaths.length === 0) return;
    const queued = pendingOpenPaths.splice(0);
    const keys: Array<NodeKey | string> = [];
    for (const item of queued) {
      const node = editor.read.node(item.path, item.root);
      if (node && isElementNode(node) && node.type === 'details') {
        const key = editor.read.key(node, item.root);
        if (key) keys.push(key);
      }
    }
    if (keys.length > 0) {
      applyOpenKeys(viewStore, keys, true);
    }
  };

  const isDetailsNodeOpen = (
    node: ElementNode,
    root?: string,
    keyOverride?: NodeKey | string | null
  ): boolean => {
    const openKeys = getOpenKeysSet(viewStore);
    if (keyOverride && hasOpenKey(openKeys, keyOverride)) return true;
    const key = editor.read.key(node, root);
    if (hasOpenKey(openKeys, key)) return true;
    if (typeof node.id === 'string' && hasOpenKey(openKeys, node.id)) {
      return true;
    }
    return false;
  };

  const isDetailsNodeOpenFor = (
    targetEditor: Editor,
    node: ElementNode,
    root?: string,
    keyOverride?: NodeKey | string | null
  ): boolean => {
    if (targetEditor === editor) {
      return isDetailsNodeOpen(node, root, keyOverride);
    }
    const fromPort = targetEditor
      .getPort?.(DETAILS_INTERNAL_PORT)
      ?.isOpenFor(targetEditor, node, root, keyOverride);
    if (fromPort !== undefined) return fromPort;
    return isDetailsNodeOpen(node, root, keyOverride);
  };

  editor.getPort?.(DETAILS_INTERNAL_PORT)?.registerView(editor, {
    isOpen: isDetailsNodeOpen,
    scheduleOpen: queueLocalOpenPath,
  });

  let lastHandledCommit: unknown = null;
  const handleCommit = (payload?: unknown) => {
    flushPendingOpenPaths();
    if (editor.read.view?.isFocused?.()) {
      editor.getPort?.(DETAILS_INTERNAL_PORT)?.noteFocused(editor);
    }
    const commit =
      payload && typeof payload === 'object' && 'commit' in payload
        ? (
            payload as {
              readonly commit?: { readonly steps?: readonly unknown[] };
            }
          ).commit
        : (payload as { readonly steps?: readonly unknown[] } | undefined);
    if (commit && commit === lastHandledCommit) return;
    if (commit) lastHandledCommit = commit;
    const steps = commit?.steps;
    if (!Array.isArray(steps) || steps.length === 0) return;
    const restoredKeys: Array<NodeKey | string> = [];
    const scanRestored = (nodes: readonly Descendant[], stepRoot?: string) => {
      for (const n of nodes) {
        if (!isElementNode(n)) continue;
        if (n.type === 'details' && unwrappedOpenNodes.has(n)) {
          const key = editor.read.key(n, normalizeRoot(stepRoot));
          if (key !== null && key !== undefined) restoredKeys.push(key);
        }
        if (n.children.length > 0) scanRestored(n.children, stepRoot);
      }
    };
    for (const step of steps) {
      if (
        step &&
        typeof step === 'object' &&
        (step as { readonly kind?: unknown }).kind === 'spliceChildren' &&
        Array.isArray((step as { readonly insert?: unknown }).insert)
      ) {
        const s = step as {
          readonly insert: readonly Descendant[];
          readonly root?: string;
        };
        if (s.insert.length > 0) scanRestored(s.insert, s.root);
      }
    }
    if (restoredKeys.length > 0) {
      applyOpenKeys(viewStore, restoredKeys, true);
    }
  };

  if (isChildViewEditor(editor)) {
    editor.subscribe?.((commit) => handleCommit(commit));
  }

  const rememberIfOpen = (node: ElementNode, root?: string) => {
    if (isDetailsNodeOpen(node, root)) {
      unwrappedOpenNodes.add(node);
    }
  };

  const clampSelectionOutOfClosedDetails = (targetEditor: Editor) => {
    const sel = targetEditor.read.selection();
    if (!isCollapsedTextSelection(sel)) return;
    const selRoot = normalizeRoot(sel.root);
    const ancestors = findDetailsAncestorsInRead(
      targetEditor,
      sel.focus.path,
      selRoot
    );
    for (const [detailsNode, detailsPath, childIdx] of ancestors) {
      if (childIdx === 0) continue;
      if (!isDetailsNodeOpenFor(targetEditor, detailsNode, selRoot)) {
        const summary = detailsNode.children[0];
        const summaryEnd = getEdgePoint(
          summary,
          [...detailsPath, 0],
          true,
          selRoot
        );
        if (summaryEnd) {
          targetEditor.tx((tx) => {
            tx.setSelection({
              anchor: summaryEnd,
              focus: summaryEnd,
              kind: 'text',
              ...(selRoot ? { root: selRoot } : {}),
            });
          });
        }
        return;
      }
    }
  };

  const setOpen = (key: NodeKey | string, open: boolean): void => {
    if (isEditorDryRun(editor)) return;

    const sel = editor.read.selection();
    const selRoot = normalizeRoot(sel?.root);
    const entry =
      findNodeEntryByKey(editor, key, selRoot) ??
      (selRoot !== undefined
        ? findNodeEntryByKey(editor, key, undefined)
        : null);

    const otherViewFocused =
      !editor.read.view?.isFocused?.() &&
      Boolean(
        editor.getPort?.(DETAILS_INTERNAL_PORT)?.hasOtherFocusedView(editor)
      );

    if (
      !open &&
      !otherViewFocused &&
      !editor.read.view?.isReadOnly?.() &&
      entry &&
      entry[0].type === 'details'
    ) {
      const [detailsNode, detailsPath] = entry;
      const selectedPaths: readonly Path[] =
        sel?.kind === 'node'
          ? sel.paths
          : sel?.kind === 'text'
            ? [sel.anchor.path, sel.focus.path]
            : [];
      const isInBody = selectedPaths.some(
        (p) =>
          pathIsAncestor(detailsPath, p) &&
          p.length > detailsPath.length &&
          p[detailsPath.length] !== 0
      );
      if (isInBody) {
        const summaryEnd = getEdgePoint(
          detailsNode.children[0],
          [...detailsPath, 0],
          true,
          selRoot
        );
        if (summaryEnd) {
          editor.tx(
            (tx) => {
              tx.setSelection({
                anchor: summaryEnd,
                focus: summaryEnd,
                kind: 'text',
                ...(selRoot ? { root: selRoot } : {}),
              });
            },
            { origin: 'details:collapse', save: false }
          );
        }
      }
    }

    const keysToUpdate: Array<NodeKey | string> = [key];
    if (entry) {
      const resolvedKey = editor.read.key(entry[0], selRoot);
      if (resolvedKey !== null && resolvedKey !== undefined) {
        keysToUpdate.push(resolvedKey);
      }
    }
    applyOpenKeys(viewStore, keysToUpdate, open);
  };

  const reveal = (target: Path | Point | Range | NodeKey | string): boolean => {
    const selRoot = normalizeRoot(editor.read.view?.root?.());
    const paths: Array<{ readonly path: Path; readonly root?: string }> = [];

    if (typeof target === 'string') {
      const entry = findNodeEntryByKey(editor, target, selRoot);
      if (entry) paths.push({ path: entry[1], root: selRoot });
    } else if (Array.isArray(target)) {
      paths.push({ path: target as Path, root: selRoot });
    } else if (target && typeof target === 'object') {
      if ('anchor' in target && 'focus' in target) {
        const range = target;
        const r = normalizeRoot(SelectionApi.root(range) ?? selRoot);
        paths.push({ path: range.anchor.path, root: r });
        paths.push({ path: range.focus.path, root: r });
      } else if ('path' in target) {
        const pt = target;
        paths.push({ path: pt.path, root: normalizeRoot(pt.root ?? selRoot) });
      }
    }

    const closedKeys = new Set<NodeKey | string>();
    for (const item of paths) {
      const ancestors = findDetailsAncestorsInRead(
        editor,
        item.path,
        item.root
      );
      for (const [detailsNode, , childIdx] of ancestors) {
        if (childIdx === 0) continue;
        if (!isDetailsNodeOpen(detailsNode, item.root)) {
          const key = editor.read.key(detailsNode, item.root);
          if (key) closedKeys.add(key);
        }
      }
    }

    if (closedKeys.size === 0) return false;
    if (!isEditorDryRun(editor)) {
      applyOpenKeys(viewStore, closedKeys, true);
    }
    return true;
  };

  const unwrapDetails = (
    tx: Transaction,
    opts?: { readonly at?: unknown; readonly root?: string }
  ): boolean => {
    const sel = tx.selection();
    const root = normalizeRoot(opts?.root ?? sel?.root);
    const getNode = (p: Path) => tx.nodes.get(p, root)?.[0];
    const rawBlocks = collectTargetBlocks(tx, editor, opts?.at, root);
    if (rawBlocks.length === 0) return false;
    // Prefer innermost targeted blocks when an outer container and a descendant are both returned.
    const blocks = rawBlocks.filter(
      ([, p], idx) =>
        !rawBlocks.some(
          ([, other], otherIdx) =>
            otherIdx !== idx &&
            other.length > p.length &&
            pathIsAncestor(p, other)
        )
    );

    const byKey = new Map<string, Path>();
    for (const [, blockPath] of blocks) {
      const hit = findLowestDetailsForPath(getNode, blockPath);
      if (hit) {
        byKey.set(hit[1].join(','), hit[1]);
      }
    }
    if (byKey.size === 0) return false;

    const rawPaths = [...byKey.values()].sort(pathCompare);
    const filtered: Path[] = [];
    for (const p of rawPaths) {
      if (
        !rawPaths.some(
          (desc) => desc.length > p.length && pathIsAncestor(p, desc)
        )
      ) {
        filtered.push(p);
      }
    }

    let changed = false;
    for (let i = filtered.length - 1; i >= 0; i -= 1) {
      if (
        unwrapDetailsInTx(tx, editor, filtered[i], root, (node) =>
          rememberIfOpen(node, root)
        )
      ) {
        changed = true;
      }
    }
    return changed;
  };

  const wrapDetails = (
    tx: Transaction,
    opts?: { readonly at?: unknown; readonly root?: string }
  ): boolean => {
    const sel = tx.selection();
    const root = normalizeRoot(opts?.root ?? sel?.root);
    const blocks = resolveSiblingSpanForWrap(tx, editor, opts?.at, root);
    const first = blocks[0];
    if (!first) return false;

    const parentPath = first[1].slice(0, -1);
    if (parentPath.length > 0) {
      const parentEntry = tx.nodes.get(parentPath, root);
      if (
        parentEntry &&
        isElementNode(parentEntry[0]) &&
        !editor.read.schema.canInsert(parentEntry[0].type, 'details')
      ) {
        return false;
      }
    } else if (
      root === undefined &&
      !editor.read.schema.canInsert('root', 'details')
    ) {
      return false;
    }
    for (let i = 0; i < blocks.length; i += 1) {
      const [node, path] = blocks[i];
      if (NON_WRAPPABLE_TYPES.has(node.type)) return false;
      if (!pathEquals(path.slice(0, -1), parentPath)) return false;
      if (i > 0 && (path.at(-1) ?? 0) !== (blocks[i - 1][1].at(-1) ?? 0) + 1) {
        return false;
      }
    }

    const firstIdx = first[1].at(-1) ?? 0;
    const firstIsText = isTextBlockForSummary(editor, first[0]);
    const headingLevel = firstIsText ? readHeadingLevel(first[0]) : undefined;
    const summary: DetailsSummaryElement = firstIsText
      ? {
          children: cloneValue(first[0].children),
          ...(headingLevel !== undefined ? { level: headingLevel } : {}),
          type: 'summary',
        }
      : {
          children: [{ text: '' }],
          type: 'summary',
        };
    const body: Descendant[] = firstIsText
      ? blocks.length === 1
        ? [{ children: [{ text: '' }], type: 'paragraph' }]
        : blocks.slice(1).map(([node]) => cloneValue(node))
      : blocks.map(([node]) => cloneValue(node));

    const detailsNode: DetailsElement = {
      children: [summary, ...body],
      type: 'details',
    };

    const prevSel = tx.selection();
    tx.removeNodes(parentPath, firstIdx, blocks.length, root);
    tx.insertNodes(parentPath, firstIdx, [detailsNode], root);

    const detailsPath: Path = [...parentPath, firstIdx];
    const lastIdx = firstIdx + blocks.length - 1;

    if (
      firstIsText &&
      prevSel?.kind === 'text' &&
      normalizeRoot(prevSel.root) === root
    ) {
      const remapIntoDetails = (p: Path): Path => {
        if (
          p.length > parentPath.length &&
          pathEquals(p.slice(0, parentPath.length), parentPath)
        ) {
          const siblingIdx = p[parentPath.length];
          if (siblingIdx >= firstIdx && siblingIdx <= lastIdx) {
            return [
              ...detailsPath,
              siblingIdx - firstIdx,
              ...p.slice(parentPath.length + 1),
            ];
          }
        }
        return p;
      };
      tx.setSelection({
        anchor: {
          offset: prevSel.anchor.offset,
          path: remapIntoDetails(prevSel.anchor.path),
        },
        focus: {
          offset: prevSel.focus.offset,
          path: remapIntoDetails(prevSel.focus.path),
        },
        kind: 'text',
        ...(prevSel.root ? { root: prevSel.root } : {}),
      });
    } else {
      const startPt = tx.points.start([...detailsPath, 0], root);
      if (startPt) {
        tx.setSelection({
          anchor: startPt,
          focus: startPt,
          kind: 'text',
          ...(root ? { root } : {}),
        });
      }
    }

    scheduleOpenPath(detailsPath, root);
    return true;
  };

  const insertOrUpsertDetails = (
    tx: Transaction,
    mode: 'insert' | 'upsert',
    properties?: Readonly<Record<string, unknown>>,
    options?: Readonly<Record<string, unknown>>
  ): boolean => {
    const sel = tx.selection();
    const optRoot =
      typeof options?.root === 'string' ? options.root : sel?.root;
    const root = normalizeRoot(optRoot);
    const element: DetailsElement = {
      ...properties,
      children: [
        { children: [{ text: '' }], type: 'summary' },
        { children: [{ text: '' }], type: 'paragraph' },
      ],
      type: 'details',
    };

    let nestedAfter: Path | undefined;
    if (
      !options?.after &&
      !options?.before &&
      !options?.at &&
      sel?.kind === 'text' &&
      sel.anchor.path.length > 1
    ) {
      const getNode = (p: Path) => tx.nodes.get(p, root)?.[0];
      const lowestBlock = findLowestBlockPath(getNode, editor, sel.anchor.path);
      if (lowestBlock && lowestBlock[1].length > 1) {
        nestedAfter = lowestBlock[1];
      }
    }

    const inserted = tx.blocks.insert(element, {
      ...(nestedAfter ? { after: nestedAfter } : {}),
      ...(mode === 'upsert' ? { replaceEmpty: true } : {}),
      ...options,
      ...(root ? { root } : {}),
    });

    if (!inserted || !Array.isArray(inserted)) return false;

    const insertedPath = inserted as Path;
    scheduleOpenPath(insertedPath, root);

    if (options?.select) {
      const startPt = tx.points.start([...insertedPath, 0], root);
      if (startPt) {
        tx.setSelection({
          anchor: startPt,
          focus: startPt,
          kind: 'text',
          ...(root ? { root } : {}),
        });
      }
    }

    return true;
  };

  const toggleDetails = (
    tx: Transaction,
    opts?: { readonly at?: unknown; readonly root?: string }
  ): boolean => {
    const sel = tx.selection();
    const root = normalizeRoot(opts?.root ?? sel?.root);
    const getNode = (p: Path) => tx.nodes.get(p, root)?.[0];
    const blocks = collectTargetBlocks(tx, editor, opts?.at, root);
    if (blocks.length === 0) return false;

    const allInDetails = blocks.every(
      ([node, path]) =>
        node.type === 'details' ||
        findLowestDetailsForPath(getNode, path) !== null
    );

    return allInDetails ? unwrapDetails(tx, opts) : wrapDetails(tx, opts);
  };

  return {
    api: () => ({
      isOpen: (key: NodeKey | string): boolean =>
        hasOpenKey(getOpenKeysSet(viewStore), key),
      reveal,
      setOpen,
      toggleOpen: (key: NodeKey | string): boolean => {
        const willOpen = !hasOpenKey(getOpenKeysSet(viewStore), key);
        setOpen(key, willOpen);
        return willOpen;
      },
    }),
    commands: ({ around }) => [
      around('insertNodes', ({ editor: cmdEditor, input, next, tx }) => {
        const sel = tx ? tx.selection() : cmdEditor.read.selection();
        if (!isCollapsedTextSelection(sel)) return next();
        const selRoot = normalizeRoot(sel.root);
        const getNode = (p: Path) =>
          tx ? tx.nodes.get(p, selRoot)?.[0] : cmdEditor.read.node(p, selRoot);
        const detailsHit = findLowestDetailsForPath(getNode, sel.anchor.path);
        if (!detailsHit) return next();
        const [detailsNode, detailsPath] = detailsHit;
        if (
          sel.anchor.path[detailsPath.length] !== 0 ||
          isDetailsNodeOpenFor(
            cmdEditor,
            detailsNode,
            selRoot,
            tx ? tx.key(detailsNode) : undefined
          )
        ) {
          return next();
        }
        const rawNodes = Array.isArray(input)
          ? input
          : input && typeof input === 'object' && 'nodes' in input
            ? (input as { readonly nodes?: unknown }).nodes
            : input && typeof input === 'object' && 'node' in input
              ? [(input as { readonly node?: unknown }).node]
              : null;
        const nodes = Array.isArray(rawNodes) ? rawNodes : [];
        const hasBlock = nodes.some(
          (n) =>
            isElementNode(n as Descendant) &&
            !cmdEditor.kit.schema.isInline((n as ElementNode).type)
        );
        if (!hasBlock) return next();
        const parentPath = detailsPath.slice(0, -1);
        const afterIdx = (detailsPath.at(-1) ?? 0) + 1;
        const insertAfter = (activeTx: Transaction) => {
          activeTx.insertNodes(
            parentPath,
            afterIdx,
            nodes as readonly Descendant[],
            selRoot
          );
          const insertedPath = [...parentPath, afterIdx];
          const startPt = activeTx.points.start(insertedPath, selRoot);
          if (startPt) {
            activeTx.setSelection({
              anchor: startPt,
              focus: startPt,
              kind: 'text',
              ...(selRoot ? { root: selRoot } : {}),
            });
          }
          return true;
        };
        if (tx) return insertAfter(tx);
        return (
          cmdEditor.tx((innerTx) => {
            insertAfter(innerTx);
          }) !== null
        );
      }),
      around('blocks.insert', ({ editor: cmdEditor, input, next, tx }) => {
        const sel = tx ? tx.selection() : cmdEditor.read.selection();
        if (!isCollapsedTextSelection(sel)) return next();
        const selRoot = normalizeRoot(sel.root);
        const getNode = (p: Path) =>
          tx ? tx.nodes.get(p, selRoot)?.[0] : cmdEditor.read.node(p, selRoot);
        const detailsHit = findLowestDetailsForPath(getNode, sel.anchor.path);
        if (!detailsHit) return next();
        const [detailsNode, detailsPath] = detailsHit;
        if (
          sel.anchor.path[detailsPath.length] !== 0 ||
          isDetailsNodeOpenFor(
            cmdEditor,
            detailsNode,
            selRoot,
            tx ? tx.key(detailsNode) : undefined
          )
        ) {
          return next();
        }
        const opts =
          input && typeof input === 'object'
            ? (input as Record<string, unknown>)
            : undefined;
        if (opts && ('at' in opts || 'before' in opts || 'after' in opts)) {
          return next();
        }
        return next({
          ...opts,
          after: detailsPath,
          replaceEmpty: false,
        });
      }),
      around('insertBreak', ({ editor: cmdEditor, next }) => {
        const sel = cmdEditor.read.selection();
        if (!isCollapsedTextSelection(sel)) return next();

        const selRoot = normalizeRoot(sel.root);
        const getNode = (p: Path) => cmdEditor.read.node(p, selRoot);
        const detailsHit = findLowestDetailsForPath(getNode, sel.anchor.path);
        if (!detailsHit) return next();

        const [detailsNode, detailsPath] = detailsHit;
        const childIndex = sel.anchor.path[detailsPath.length];
        const parentPath = detailsPath.slice(0, -1);
        const detailsIdx = detailsPath.at(-1) ?? 0;

        const insertParagraphAfterDetails = () =>
          cmdEditor.tx((tx) => {
            tx.insertNodes(
              parentPath,
              detailsIdx + 1,
              [{ children: [{ text: '' }], type: 'paragraph' }],
              selRoot
            );
            const pt: Point = {
              offset: 0,
              path: [...parentPath, detailsIdx + 1, 0],
              ...(selRoot ? { root: selRoot } : {}),
            };
            tx.setSelection({
              anchor: pt,
              focus: pt,
              kind: 'text',
              ...(selRoot ? { root: selRoot } : {}),
            });
          });

        if (childIndex === 0) {
          const summary = detailsNode.children[0];
          const summaryPath = [...detailsPath, 0];
          if (!isDetailsNodeOpenFor(cmdEditor, detailsNode, selRoot)) {
            const nextSiblingPath = [...parentPath, detailsIdx + 1];
            const nextSibling = getNode(nextSiblingPath);
            const nextStart = getEdgePoint(
              nextSibling,
              nextSiblingPath,
              false,
              selRoot
            );
            if (nextStart) {
              return cmdEditor.tx((tx) => {
                tx.setSelection({
                  anchor: nextStart,
                  focus: nextStart,
                  kind: 'text',
                  ...(selRoot ? { root: selRoot } : {}),
                });
              });
            }
            return insertParagraphAfterDetails();
          }

          if (
            summary &&
            isElementNode(summary) &&
            isPointAtEdge(sel.anchor, summary, summaryPath, true)
          ) {
            const firstBody = detailsNode.children[1];
            const firstBodyPath = [...detailsPath, 1];
            const firstBodyStart = getEdgePoint(
              firstBody,
              firstBodyPath,
              false,
              selRoot
            );
            return cmdEditor.tx((tx) => {
              if (firstBodyStart) {
                tx.setSelection({
                  anchor: firstBodyStart,
                  focus: firstBodyStart,
                  kind: 'text',
                  ...(selRoot ? { root: selRoot } : {}),
                });
              } else {
                tx.insertNodes(
                  detailsPath,
                  1,
                  [{ children: [{ text: '' }], type: 'paragraph' }],
                  selRoot
                );
                const pt: Point = {
                  offset: 0,
                  path: [...detailsPath, 1, 0],
                  ...(selRoot ? { root: selRoot } : {}),
                };
                tx.setSelection({
                  anchor: pt,
                  focus: pt,
                  kind: 'text',
                  ...(selRoot ? { root: selRoot } : {}),
                });
              }
            });
          }

          return next();
        }

        const blockHit = findLowestBlockPath(
          getNode,
          cmdEditor,
          sel.anchor.path
        );
        if (
          blockHit &&
          blockHit[1].length === detailsPath.length + 1 &&
          childIndex === detailsNode.children.length - 1 &&
          childIndex > 0 &&
          getPlainText([blockHit[0]]) === '' &&
          isPointAtEdge(sel.anchor, blockHit[0], blockHit[1], true)
        ) {
          return insertParagraphAfterDetails();
        }

        return next();
      }),
      around('delete', ({ editor: cmdEditor, input, next }) => {
        const direction =
          input && typeof input === 'object' && 'direction' in input
            ? (input as { readonly direction?: string }).direction
            : undefined;
        const sel = cmdEditor.read.selection();

        if (
          sel &&
          sel.kind === 'text' &&
          !RangeApi.isCollapsed(sel) &&
          direction !== 'forward'
        ) {
          const selRoot = normalizeRoot(sel.root);
          const getNode = (p: Path) => cmdEditor.read.node(p, selRoot);
          const [startPt, endPt] = RangeApi.edges(sel);
          const blockHit = findLowestBlockPath(
            getNode,
            cmdEditor,
            startPt.path
          );
          const startDetailsHit = findLowestDetailsForPath(
            getNode,
            startPt.path
          );
          const inSummary = Boolean(
            startDetailsHit && startPt.path[startDetailsHit[1].length] === 0
          );
          if (
            !inSummary &&
            blockHit &&
            isPointAtEdge(startPt, blockHit[0], blockHit[1], false)
          ) {
            const [blockNode, blockPath] = blockHit;
            const blockParent = blockPath.slice(0, -1);
            const blockIdx = blockPath.at(-1) ?? 0;
            const nextSiblingPath = [...blockParent, blockIdx + 1];
            const nextSibling = getNode(nextSiblingPath);
            const coversFullBlock =
              (pathStartsWith(endPt.path, blockPath) &&
                isPointAtEdge(endPt, blockNode, blockPath, true)) ||
              (Boolean(nextSibling) &&
                isElementNode(nextSibling) &&
                pathStartsWith(endPt.path, nextSiblingPath) &&
                isPointAtEdge(endPt, nextSibling, nextSiblingPath, false));

            if (coversFullBlock && blockIdx > 0) {
              const prevSiblingPath = [...blockParent, blockIdx - 1];
              const prevSibling = getNode(prevSiblingPath);
              let closedMatch: readonly [ElementNode, Path] | null = null;
              if (
                prevSibling &&
                isElementNode(prevSibling) &&
                prevSibling.type === 'details' &&
                !isDetailsNodeOpenFor(cmdEditor, prevSibling, selRoot)
              ) {
                closedMatch = [prevSibling, prevSiblingPath];
              } else {
                const prevPoint = cmdEditor.read.points.before(
                  startPt,
                  selRoot
                );
                if (prevPoint) {
                  const prevAncestors = findDetailsAncestorsInRead(
                    cmdEditor,
                    prevPoint.path,
                    selRoot
                  );
                  for (const [ancNode, ancPath] of prevAncestors) {
                    if (
                      !isDetailsNodeOpenFor(cmdEditor, ancNode, selRoot) &&
                      (blockParent.length === 0 ||
                        pathIsAncestor(blockParent, ancPath))
                    ) {
                      closedMatch = [ancNode, ancPath];
                      break;
                    }
                  }
                }
              }
              if (closedMatch) {
                const [closedDetails, closedPath] = closedMatch;
                const summaryEnd = getEdgePoint(
                  closedDetails.children[0],
                  [...closedPath, 0],
                  true,
                  selRoot
                );
                if (summaryEnd) {
                  cmdEditor.tx((tx) => {
                    tx.removeNodes(blockParent, blockIdx, 1, selRoot);
                    tx.setSelection({
                      anchor: summaryEnd,
                      focus: summaryEnd,
                      kind: 'text',
                      ...(selRoot ? { root: selRoot } : {}),
                    });
                  });
                  return true;
                }
              }
            }
          }
        }

        if (isCollapsedTextSelection(sel)) {
          const selRoot = normalizeRoot(sel.root);
          const getNode = (p: Path) => cmdEditor.read.node(p, selRoot);
          const blockHit = findLowestBlockPath(
            getNode,
            cmdEditor,
            sel.anchor.path
          );
          const detailsHit = findLowestDetailsForPath(getNode, sel.anchor.path);
          const inSummary = Boolean(
            detailsHit && sel.anchor.path[detailsHit[1].length] === 0
          );

          if (
            direction === 'backward' &&
            !inSummary &&
            blockHit &&
            !isResettableHeading(blockHit[0]) &&
            !isListElement(blockHit[0]) &&
            isPointAtEdge(sel.anchor, blockHit[0], blockHit[1], false)
          ) {
            const [blockNode, blockPath] = blockHit;
            const prevPoint = cmdEditor.read.points.before(sel.anchor, selRoot);
            if (prevPoint) {
              const prevAncestors = findDetailsAncestorsInRead(
                cmdEditor,
                prevPoint.path,
                selRoot
              );
              const blockParent = blockPath.slice(0, -1);
              let closedMatch: readonly [ElementNode, Path] | null = null;
              for (const [ancNode, ancPath] of prevAncestors) {
                if (
                  !isDetailsNodeOpenFor(cmdEditor, ancNode, selRoot) &&
                  (blockParent.length === 0 ||
                    pathIsAncestor(blockParent, ancPath))
                ) {
                  closedMatch = [ancNode, ancPath];
                  break;
                }
              }
              if (closedMatch) {
                const [closedDetails, closedPath] = closedMatch;
                const summaryEnd = getEdgePoint(
                  closedDetails.children[0],
                  [...closedPath, 0],
                  true,
                  selRoot
                );
                if (summaryEnd) {
                  const isEmptyParagraph =
                    blockNode.type === 'paragraph' &&
                    getPlainText([blockNode]) === '';
                  cmdEditor.tx((tx) => {
                    if (isEmptyParagraph) {
                      tx.removeNodes(
                        blockPath.slice(0, -1),
                        blockPath.at(-1) ?? 0,
                        1,
                        selRoot
                      );
                    }
                    tx.setSelection({
                      anchor: summaryEnd,
                      focus: summaryEnd,
                      kind: 'text',
                      ...(selRoot ? { root: selRoot } : {}),
                    });
                  });
                  return true;
                }
              }
            }
          }

          if (detailsHit) {
            const [detailsNode, detailsPath] = detailsHit;
            const summaryNode = detailsNode.children[0];
            const summaryPath = [...detailsPath, 0];

            if (
              direction === 'backward' &&
              inSummary &&
              summaryNode &&
              isElementNode(summaryNode) &&
              isPointAtEdge(sel.anchor, summaryNode, summaryPath, false)
            ) {
              cmdEditor.tx((tx) => {
                unwrapDetailsInTx(tx, cmdEditor, detailsPath, selRoot, (node) =>
                  rememberIfOpen(node, selRoot)
                );
              });
              return true;
            }

            if (
              direction === 'backward' &&
              blockHit &&
              pathEquals(blockHit[1], [...detailsPath, 1]) &&
              isPointAtEdge(sel.anchor, blockHit[0], blockHit[1], false)
            ) {
              const summaryEnd = getEdgePoint(
                summaryNode,
                summaryPath,
                true,
                selRoot
              );
              if (summaryEnd) {
                cmdEditor.tx((tx) => {
                  tx.setSelection({
                    anchor: summaryEnd,
                    focus: summaryEnd,
                    kind: 'text',
                    ...(selRoot ? { root: selRoot } : {}),
                  });
                });
                return true;
              }
            }

            if (
              direction === 'forward' &&
              inSummary &&
              summaryNode &&
              isElementNode(summaryNode) &&
              !isDetailsNodeOpenFor(cmdEditor, detailsNode, selRoot) &&
              isPointAtEdge(sel.anchor, summaryNode, summaryPath, true)
            ) {
              const parentPath = detailsPath.slice(0, -1);
              const detailsIdx = detailsPath.at(-1) ?? 0;
              const nextSiblingPath = [...parentPath, detailsIdx + 1];
              const nextSibling = getNode(nextSiblingPath);
              const nextStart = getEdgePoint(
                nextSibling,
                nextSiblingPath,
                false,
                selRoot
              );
              if (nextStart) {
                cmdEditor.tx((tx) => {
                  tx.setSelection({
                    anchor: nextStart,
                    focus: nextStart,
                    kind: 'text',
                    ...(selRoot ? { root: selRoot } : {}),
                  });
                });
              }
              return true;
            }
          }
        }

        const result = next();
        if (result === false) return false;
        clampSelectionOutOfClosedDetails(cmdEditor);
        return result;
      }),
      around('deleteSlice', ({ editor: cmdEditor, next }) => {
        const result = next();
        if (result === false) return false;
        clampSelectionOutOfClosedDetails(cmdEditor);
        return result;
      }),
      around('blockquote.toggle', ({ editor: cmdEditor, next, tx }) => {
        const hasSummaryInSelection = (
          getNode: (p: Path) => Descendant | null | undefined,
          blocks: ReadonlyArray<readonly [ElementNode, Path]>
        ) =>
          blocks.some(([, blockPath]) =>
            Boolean(isFirstChildOfDetails(getNode, blockPath))
          );

        if (tx) {
          const sel = tx.selection();
          const root = normalizeRoot(sel?.root);
          const getNode = (p: Path) => tx.nodes.get(p, root)?.[0];
          const blocks = collectTargetBlocks(tx, cmdEditor, undefined, root);
          if (hasSummaryInSelection(getNode, blocks)) return false;
          return next();
        }

        const sel = cmdEditor.read.selection();
        const root = normalizeRoot(sel?.root);
        const getNode = (p: Path) => cmdEditor.read.node(p, root);
        if (sel?.kind === 'text') {
          const anchorBlock = findLowestBlockPath(
            getNode,
            cmdEditor,
            sel.anchor.path
          );
          const focusBlock = findLowestBlockPath(
            getNode,
            cmdEditor,
            sel.focus.path
          );
          if (
            (anchorBlock && isFirstChildOfDetails(getNode, anchorBlock[1])) ||
            (focusBlock && isFirstChildOfDetails(getNode, focusBlock[1]))
          ) {
            return false;
          }
        } else if (sel?.kind === 'node') {
          for (const p of sel.paths) {
            if (isFirstChildOfDetails(getNode, p)) return false;
          }
        }
        return next();
      }),
      around('list.set', ({ editor: cmdEditor, input, next, tx }) => {
        const resolveListTargetTypes = (): ReadonlySet<string> | null => {
          const entry = cmdEditor.kit.pluginsByKey.get('list');
          const rawTargets = entry?.options?.targetPlugins;
          if (!Array.isArray(rawTargets) || rawTargets.length === 0) {
            return null;
          }
          const allowed = new Set<string>();
          for (const target of rawTargets) {
            if (typeof target === 'string') {
              allowed.add(target);
            } else if (target && typeof target === 'object') {
              const rec = target as Record<string, unknown>;
              const spec =
                (rec.spec as Record<string, unknown> | undefined) ??
                ((rec.handle as Record<string, unknown> | undefined)?.spec as
                  | Record<string, unknown>
                  | undefined);
              const nodeRec = spec?.node as Record<string, unknown> | undefined;
              const schemaRec = spec?.schema as
                | { readonly element?: { readonly type?: unknown } }
                | undefined;
              const resolvedType =
                (typeof nodeRec?.type === 'string'
                  ? nodeRec.type
                  : undefined) ??
                (typeof schemaRec?.element?.type === 'string'
                  ? schemaRec.element.type
                  : undefined) ??
                (typeof rec.key === 'string' ? rec.key : undefined);
              if (resolvedType) allowed.add(resolvedType);
            }
          }
          return allowed.size > 0 ? allowed : null;
        };

        const runWithTx = (activeTx: Transaction, runNext: () => unknown) => {
          const sel = activeTx.selection();
          const root = normalizeRoot(sel?.root);
          const getNode = (p: Path) => activeTx.nodes.get(p, root)?.[0];
          const blocks = collectTargetBlocks(
            activeTx,
            cmdEditor,
            undefined,
            root
          );
          const detailsToUnwrap = new Map<string, Path>();
          for (const [, blockPath] of blocks) {
            const hit = isFirstChildOfDetails(getNode, blockPath);
            if (hit) {
              detailsToUnwrap.set(hit[1].join(','), hit[1]);
            }
          }
          if (detailsToUnwrap.size === 0) return runNext();

          const allowedTargets = resolveListTargetTypes();
          if (allowedTargets) {
            for (const detailsPath of detailsToUnwrap.values()) {
              const detailsNode = getNode(detailsPath);
              if (!detailsNode || !isElementNode(detailsNode)) continue;
              for (const child of detailsNode.children.slice(1)) {
                if (isElementNode(child) && !allowedTargets.has(child.type)) {
                  return false;
                }
              }
            }
          }

          const ordered = [...detailsToUnwrap.values()].sort(pathCompare);
          const unwrapped: UnwrapResult[] = [];
          for (let i = ordered.length - 1; i >= 0; i -= 1) {
            const res = unwrapDetailsInTx(
              activeTx,
              cmdEditor,
              ordered[i],
              root,
              (node) => rememberIfOpen(node, root)
            );
            if (res) unwrapped.push(res);
          }

          const result = runNext();
          if (result === false) return false;

          for (const info of unwrapped) {
            const titlePath = [...info.parentPath, info.detailsIdx];
            const titleNode = activeTx.nodes.get(titlePath, root)?.[0];
            const titleIndent =
              titleNode &&
              isElementNode(titleNode) &&
              typeof titleNode.indent === 'number' &&
              titleNode.indent > 0
                ? titleNode.indent
                : 1;
            for (let j = 0; j < info.bodyCount; j += 1) {
              const bodyPath = [...info.parentPath, info.detailsIdx + 1 + j];
              const bodyNode = activeTx.nodes.get(bodyPath, root)?.[0];
              if (!bodyNode || !isElementNode(bodyNode)) continue;
              const existingIndent =
                typeof bodyNode.indent === 'number' && bodyNode.indent > 0
                  ? bodyNode.indent
                  : 0;
              activeTx.setNodeProps(
                bodyPath,
                {
                  indent:
                    existingIndent > 0
                      ? existingIndent + titleIndent
                      : titleIndent + 1,
                },
                root
              );
            }
          }

          return result;
        };

        if (tx) {
          return runWithTx(tx, () => next());
        }

        const sel = cmdEditor.read.selection();
        const root = normalizeRoot(sel?.root);
        const getNode = (p: Path) => cmdEditor.read.node(p, root);
        const hasSummaryTarget =
          sel?.kind === 'text' &&
          (() => {
            const block = findLowestBlockPath(
              getNode,
              cmdEditor,
              sel.anchor.path
            );
            return Boolean(block && isFirstChildOfDetails(getNode, block[1]));
          })();
        if (!hasSummaryTarget) return next();

        let res: unknown = false;
        cmdEditor.tx((innerTx) => {
          res = runWithTx(innerTx, () => {
            const listPlugin = innerTx.plugin({ key: 'list' } as any) as
              | { readonly set?: (opts: unknown) => unknown }
              | undefined;
            return listPlugin?.set ? listPlugin.set(input) : false;
          });
        });
        return res;
      }),
      around('codeBlock.toggle', ({ editor: cmdEditor, next, tx }) => {
        const unwrapSummaryForCode = (
          activeTx: Transaction,
          invokeCodeToggle: () => unknown
        ) => {
          const sel = activeTx.selection();
          const root = normalizeRoot(sel?.root);
          const getNode = (p: Path) => activeTx.nodes.get(p, root)?.[0];
          const blocks = collectTargetBlocks(
            activeTx,
            cmdEditor,
            undefined,
            root
          );
          const detailsToUnwrap = new Map<string, Path>();
          for (const [, blockPath] of blocks) {
            const hit = isFirstChildOfDetails(getNode, blockPath);
            if (hit) {
              detailsToUnwrap.set(hit[1].join(','), hit[1]);
            }
          }
          if (detailsToUnwrap.size === 0) return invokeCodeToggle();

          const ordered = [...detailsToUnwrap.values()].sort(pathCompare);
          for (let i = ordered.length - 1; i >= 0; i -= 1) {
            unwrapDetailsInTx(activeTx, cmdEditor, ordered[i], root, (node) =>
              rememberIfOpen(node, root)
            );
          }
          return invokeCodeToggle();
        };

        if (tx) {
          return unwrapSummaryForCode(tx, () => next());
        }

        const sel = cmdEditor.read.selection();
        const root = normalizeRoot(sel?.root);
        const getNode = (p: Path) => cmdEditor.read.node(p, root);
        const block =
          sel?.kind === 'text'
            ? findLowestBlockPath(getNode, cmdEditor, sel.anchor.path)
            : null;
        if (!block || !isFirstChildOfDetails(getNode, block[1])) {
          return next();
        }

        let res = false;
        cmdEditor.tx((innerTx) => {
          res = Boolean(
            unwrapSummaryForCode(innerTx, () => {
              const codePlugin = innerTx.plugin({ key: 'codeBlock' } as any) as
                | { readonly toggle?: () => boolean }
                | undefined;
              return codePlugin?.toggle ? codePlugin.toggle() : false;
            })
          );
        });
        return res;
      }),
    ],
    corrections: [
      {
        correct: ({ editor: corrEditor, entry, root: corrRoot, tx }) => {
          const [node, path] = entry;
          if (!isElementNode(node) || node.type !== 'details') return;
          const root = normalizeRoot(
            typeof corrRoot === 'string' ? corrRoot : tx.selection()?.root
          );
          if (node.children.length === 0) return;

          const first = node.children[0];
          if (
            isElementNode(first) &&
            (first.type !== 'summary' || isListElement(first))
          ) {
            if (first.type !== 'summary' && !isListElement(first)) {
              const headingLvl = readHeadingLevel(first);
              if (headingLvl !== undefined) {
                tx.setNodeProps(
                  [...path, 0],
                  { level: headingLvl, type: 'summary' },
                  root
                );
                return;
              }
              if (first.type === 'paragraph') {
                tx.setNodeProps(
                  [...path, 0],
                  { level: undefined, type: 'summary' },
                  root
                );
                return;
              }
            }
            const info = unwrapDetailsInTx(tx, corrEditor, path, root, (n) =>
              rememberIfOpen(n, root)
            );
            if (info && isListElement(first)) {
              const titlePath = [...info.parentPath, info.detailsIdx];
              const titleNode = tx.nodes.get(titlePath, root)?.[0];
              const titleIndent =
                titleNode &&
                isElementNode(titleNode) &&
                typeof titleNode.indent === 'number' &&
                titleNode.indent > 0
                  ? titleNode.indent
                  : 1;
              for (let j = 0; j < info.bodyCount; j += 1) {
                const bodyPath = [...info.parentPath, info.detailsIdx + 1 + j];
                const bodyNode = tx.nodes.get(bodyPath, root)?.[0];
                if (!bodyNode || !isElementNode(bodyNode)) continue;
                const existingIndent =
                  typeof bodyNode.indent === 'number' && bodyNode.indent > 0
                    ? bodyNode.indent
                    : 0;
                tx.setNodeProps(
                  bodyPath,
                  {
                    indent:
                      existingIndent > 0
                        ? existingIndent + titleIndent
                        : titleIndent + 1,
                  },
                  root
                );
              }
            }
            return;
          }

          for (let i = 1; i < node.children.length; i += 1) {
            const child = node.children[i];
            if (isElementNode(child) && child.type === 'summary') {
              tx.setNodeProps(
                [...path, i],
                { level: undefined, type: 'paragraph' },
                root
              );
            }
          }
        },
      },
    ],
    on: {
      commit: (payload?: unknown) => {
        handleCommit(payload);
      },
    },
    shortcuts: {
      resetSummaryHeading: {
        handler: ({ editor: scEditor }: { readonly editor: Editor }) => {
          const sel = scEditor.read.selection();
          if (!sel || sel.kind !== 'text') return false;
          const selRoot = normalizeRoot(sel.root);
          const getNode = (p: Path) => scEditor.read.node(p, selRoot);
          const detailsHit = findLowestDetailsForPath(getNode, sel.anchor.path);
          if (!detailsHit || sel.anchor.path[detailsHit[1].length] !== 0) {
            return false;
          }
          const summaryPath = [...detailsHit[1], 0];
          const summary = detailsHit[0].children[0];
          if (
            !summary ||
            !isElementNode(summary) ||
            summary.type !== 'summary'
          ) {
            return false;
          }
          if (summary.level !== undefined) {
            scEditor.tx((tx) => {
              tx.setNodeProps(summaryPath, { level: undefined }, selRoot);
            });
          }
          return true;
        },
        keys: ['mod+alt+digit0', 'mod+shift+digit0'],
        priority: 20,
      },
    },
    update: ({ tx }) => ({
      insert: (
        properties?: Readonly<Record<string, unknown>>,
        options?: Readonly<Record<string, unknown>>
      ): boolean => insertOrUpsertDetails(tx, 'insert', properties, options),
      toggle: (opts?: {
        readonly at?: unknown;
        readonly root?: string;
      }): boolean => toggleDetails(tx, opts),
      unwrap: (opts?: {
        readonly at?: unknown;
        readonly root?: string;
      }): boolean => unwrapDetails(tx, opts),
      upsert: (
        properties?: Readonly<Record<string, unknown>>,
        options?: Readonly<Record<string, unknown>>
      ): boolean => insertOrUpsertDetails(tx, 'upsert', properties, options),
      wrap: (opts?: {
        readonly at?: unknown;
        readonly root?: string;
      }): boolean => wrapDetails(tx, opts),
    }),
  };
});

export {
  BaseDetailsPlugin as DetailsPlugin,
  BaseDetailsSummaryPlugin as DetailsSummaryPlugin,
};
