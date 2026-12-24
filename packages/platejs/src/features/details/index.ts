import {
  type CapabilitySlot,
  cloneValue,
  createPortToken,
  definePlugin,
  type Descendant,
  DetailsPolicyPort,
  type Editor,
  type ElementNode,
  getPlainText,
  holdsViewCaret,
  getViewPlacementGeneration,
  keepViewBookmark,
  resolveParkedViewCaret,
  HOOK_INTERCEPT_TX,
  HOOK_ON_COMMIT,
  isEditorDryRun,
  isElementNode,
  isTextNode,
  ListCommandPort,
  LockPolicyPort,
  type NodeKey,
  type Path,
  pathCompare,
  pathEquals,
  pathIsAncestor,
  pathStartsWith,
  pluginNodeType,
  type Point,
  type Range,
  type Selection,
  type StateStore,
  type TextSelection,
  type Transaction,
  rangeEdges,
  rangeIsCollapsed,
  selectionRoot,
  blocksInsert,
  childrenGet,
  nodeGet,
  nodeKey,
  nodesBlocks,
  nodesGet,
  nodesSplit,
  pointsBefore,
  pointsStart,
  rootsGet,
  selectionGet,
  nodesInsert,
  nodesMove,
  nodesReplaceChildren,
  nodesSet,
  selectionSet,
} from '../../core';
import { EDITOR_INTERNALS } from '../../core/commit-pipeline';
import { getTxDraft, TX_SURFACE_EDITOR } from '../../core/tx-internal';
import {
  getActiveViewCaretActor,
  holdsDraftCaret,
} from '../../core/view-carets';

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

/** Options specifying the target location and root for details transforms. */
export interface DetailsTargetOptions {
  readonly at?: unknown;
  readonly root?: string;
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

function isPointObject(value: unknown): value is Point {
  return (
    typeof value === 'object' &&
    value !== null &&
    Array.isArray((value as { readonly path?: unknown }).path) &&
    typeof (value as { readonly offset?: unknown }).offset === 'number'
  );
}

function isSameExpandedTextSelection(
  at: unknown,
  sel: Selection | null
): boolean {
  if (
    !sel ||
    sel.kind !== 'text' ||
    rangeIsCollapsed(sel) ||
    typeof at !== 'object' ||
    at === null
  ) {
    return false;
  }
  const range = at as {
    readonly anchor?: unknown;
    readonly focus?: unknown;
    readonly root?: unknown;
  };
  if (!isPointObject(range.anchor) || !isPointObject(range.focus)) {
    return false;
  }
  if (
    range.root !== undefined &&
    (typeof range.root !== 'string' ||
      normalizeRoot(range.root) !== normalizeRoot(sel.root))
  ) {
    return false;
  }
  return (
    range.anchor.offset === sel.anchor.offset &&
    range.focus.offset === sel.focus.offset &&
    pathEquals(range.anchor.path, sel.anchor.path) &&
    pathEquals(range.focus.path, sel.focus.path)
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
      const childKey = nodeKey(editor, child, root);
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
  return walk(childrenGet(editor, root), []);
}

function findDetailsAncestorsInRead(
  editor: Editor,
  path: Path,
  root?: string,
  draft?: Transaction
): Array<readonly [ElementNode, Path, number]> {
  const results: Array<readonly [ElementNode, Path, number]> = [];
  for (let depth = 1; depth < path.length; depth += 1) {
    const ancestorPath = path.slice(0, depth);
    const node = draft
      ? nodesGet(draft, ancestorPath, root)?.[0]
      : nodeGet(editor, ancestorPath, root);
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

function buildReleasedTitle(
  editor: Editor,
  title: ElementNode,
  container?: ElementNode
): ElementNode {
  const cloned = cloneValue(title) as Record<string, unknown>;
  if (typeof container?.indent === 'number') cloned.indent = container.indent;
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
  const entry = nodesGet(tx, detailsPath, normRoot);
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
  const bodyCount = detailsNode.children.length - 1;

  const prevSel = tx.selection();
  const parentPath = detailsPath.slice(0, -1);
  const detailsIdx = detailsPath.at(-1) ?? 0;
  const shift = bodyCount;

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

  if (title.type === 'summary') {
    nodesSet(
      tx,
      { type: releasedTitle.type, level: releasedTitle.level },
      { at: [...detailsPath, 0], root: normRoot }
    );
  }
  for (let i = bodyCount; i >= 0; i -= 1) {
    nodesMove(tx, {
      at: [...detailsPath, i],
      to: [...parentPath, detailsIdx + 1],
      root: normRoot,
    });
  }
  nodesReplaceChildren(tx, [], {
    at: parentPath,
    count: 1,
    index: detailsIdx,
    root: normRoot,
  });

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
    bodyCount,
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
  const getNode = (p: Path) => nodesGet(tx, p, normRoot)?.[0];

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

  if (sel.kind === 'text' || ('anchor' in sel && 'focus' in sel)) {
    const raw = nodesBlocks(tx, { at: sel, mode: 'lowest', root: normRoot });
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
  const getNode = (p: Path) => nodesGet(tx, p, normRoot)?.[0];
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
    editor.kit.schema.isObject(node.type) ||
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
  dom: {
    element: () => ({
      attrs: { 'data-details-summary': 'true' },
      tag: 'div',
    }),
  },
  key: 'detailsSummary',
  node: { selectable: false, type: 'summary' },
  options: defaultDetailsOptions,
  renderStatic: (_node, childrenHtml) => `<summary>${childrenHtml}</summary>`,
});

const DETAILS_CAPABILITY_ID = Symbol.for('platejs.vnext.details');

type DetailsStore = StateStore<BaseDetailsViewState>;
interface DetailsInternalPortApi {
  readonly getTransaction: () => Transaction | undefined;
  readonly registerView: (view: Editor, store: DetailsStore) => void;
  readonly getView: (view: Editor) => DetailsStore;
  readonly getStore: (view: Editor) => DetailsStore;
  readonly open: (
    store: DetailsStore,
    keys: Iterable<NodeKey | string>
  ) => void;
  readonly cancel: (
    store: DetailsStore,
    keys: Iterable<NodeKey | string>
  ) => void;
  readonly pending: (store: DetailsStore, key: NodeKey | string) => boolean;
}

const DETAILS_INTERNAL_PORT =
  /*#__PURE__*/
  createPortToken<DetailsInternalPortApi>('details.internal');

function createFallbackDetailsStore(): DetailsStore {
  let state: BaseDetailsViewState = { openKeys: new Set<NodeKey | string>() };
  const listeners = new Set<() => void>();
  const get = ((key?: 'openKeys') =>
    key === 'openKeys' ? state.openKeys : state) as DetailsStore['get'];
  return {
    get,
    set: ((key: 'openKeys', value: Set<NodeKey | string>) => {
      if (key === 'openKeys') {
        state = { openKeys: value };
        for (const listener of listeners) listener();
      }
    }) as DetailsStore['set'],
    snapshot: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  } as DetailsStore;
}

function isChildViewEditor(ed: Editor): boolean {
  const parent = (ed as { readonly editor?: unknown }).editor;
  return Boolean(parent && parent !== ed);
}

function createDetailsCapability(): CapabilitySlot<Record<string, never>> {
  return {
    createSessionState: (host) => {
      const stores = new WeakMap<Editor, DetailsStore>();
      let activeTx: Transaction | undefined;
      const pending = new Map<DetailsStore, Set<NodeKey | string>>();
      const flush = () => {
        for (const [store, keys] of pending) applyOpenKeys(store, keys, true);
        pending.clear();
      };
      const getStore = (view: Editor): DetailsStore => {
        let store = stores.get(view);
        if (!store) {
          store = createFallbackDetailsStore();
          stores.set(view, store);
        }
        return store;
      };
      const getView = (source: Editor): DetailsStore => {
        const actor = getActiveViewCaretActor(source);
        const view = isChildViewEditor(actor) ? actor : source;
        return getStore(view);
      };
      const getActiveOpenChecker = () => {
        const editor = host.getEditor?.() as Editor | undefined;
        const store = editor && getView(editor);
        if (!store || !editor) return undefined;
        return (
          node: ElementNode,
          root?: string,
          override?: NodeKey | string | null
        ) => {
          const key = override ?? nodeKey(editor, node, root);
          const open = getOpenKeysSet(store);
          return (
            Boolean(key && pending.get(store)?.has(key)) ||
            hasOpenKey(open, key) ||
            (typeof node.id === 'string' && hasOpenKey(open, node.id))
          );
        };
      };
      host.registerPort(DetailsPolicyPort, {
        isOpen: (ed, key) => detailsIsOpen(ed, key),
      });
      host.registerPort(DETAILS_INTERNAL_PORT, {
        getTransaction: () => activeTx,
        registerView: (view, store) => {
          const prev = stores.get(view);
          if (prev && prev !== store) {
            const prevKeys = getOpenKeysSet(prev);
            if (prevKeys.size > 0) applyOpenKeys(store, prevKeys, true);
            const queued = pending.get(prev);
            if (queued) {
              pending.delete(prev);
              let nextQueued = pending.get(store);
              if (!nextQueued) pending.set(store, (nextQueued = new Set()));
              for (const k of queued) nextQueued.add(k);
            }
          }
          stores.set(view, store);
        },
        getStore,
        getView,
        open: (store, keys) => {
          if (host.isDryRun?.()) return;
          if (!activeTx) {
            applyOpenKeys(store, keys, true);
            return;
          }
          let queued = pending.get(store);
          if (!queued) pending.set(store, (queued = new Set()));
          for (const key of keys) queued.add(key);
        },
        cancel: (store, keys) => {
          for (const key of keys) pending.get(store)?.delete(key);
        },
        pending: (store, key) => pending.get(store)?.has(key) ?? false,
      });

      return {
        onCommit: flush,
        onAbort: () => pending.clear(),
        interceptTx: (tx, next) => {
          const blocksApi = tx.blocks as unknown as {
            duplicate: Transaction['blocks']['duplicate'];
            set: Transaction['blocks']['set'];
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
          const origSet = blocksApi.set;
          const nodesApi = tx.nodes as {
            insert: Transaction['nodes']['insert'];
          };
          const origNodeInsert = nodesApi.insert;
          nodesApi.insert = (
            nodes: Descendant | readonly Descendant[],
            opts?: { at?: unknown; root?: string }
          ) => {
            const sel = tx.selection();
            const list = Array.isArray(nodes) ? nodes : [nodes];
            const base = host.getEditor?.() as Editor | undefined;
            if (
              base &&
              opts?.at === undefined &&
              isCollapsedTextSelection(sel) &&
              list.some(
                (n) => isElementNode(n) && !base.state.schema.isInline(n.type)
              )
            ) {
              const root = normalizeRoot(opts?.root ?? sel.root);
              const path = sel.anchor.path.slice(0, -1);
              const section = isFirstChildOfDetails(
                (p) => nodesGet(tx, p, root)?.[0],
                path
              );
              if (
                section &&
                !isPointAtEdge(sel.anchor, section[0].children[0], path, true)
              ) {
                nodesSplit(tx, { at: sel.anchor, root });
                nodesSet(
                  tx,
                  { type: 'paragraph', level: undefined },
                  { at: [...section[1], 1], root }
                );
                nodesInsert(tx, list, { at: [...section[1], 1], root });
                return;
              }
            }
            origNodeInsert(nodes, opts);
          };
          blocksApi.set = (props, opts) => {
            if (props.type && props.type !== 'summary') {
              const sel = tx.selection();
              const root = normalizeRoot(opts?.root ?? sel?.root);
              const targets = nodesBlocks(tx, {
                at: opts?.at ?? sel,
                mode: 'lowest',
                root,
              });
              if (targets.some(([node]) => node.type === 'summary')) {
                return false;
              }
            }
            return origSet(props, opts);
          };
          const origDuplicate = blocksApi.duplicate;
          const origInsert = blocksApi?.insert;
          blocksApi.duplicate = (opts) => {
            const sel = tx.selection();
            const root = normalizeRoot(opts?.root ?? sel?.root);
            const editor = host.getEditor?.() as Editor | undefined;
            if (!editor || !origInsert) return origDuplicate(opts);
            const readNode = (path: Path) => nodesGet(tx, path, root)?.[0];
            const path =
              opts?.at === undefined && sel?.kind === 'text'
                ? findLowestBlockPath(readNode, editor, sel.anchor.path)?.[1]
                : Array.isArray(opts?.at)
                  ? opts.at
                  : typeof opts?.at === 'string'
                    ? nodesGet(tx, opts.at, root)?.[1]
                    : undefined;
            if (!path) return origDuplicate(opts);
            const hit = findLowestDetailsForPath(readNode, path);
            if (!hit || hit[1].length === path.length) {
              return origDuplicate(opts);
            }
            if (!isFirstChildOfDetails(readNode, path)) {
              return origDuplicate({ ...opts, at: path, root });
            }
            const title = hit[0].children[0];
            if (!isElementNode(title)) return false;
            const { id: _id, ...copy } = buildReleasedTitle(editor, title);
            const inside =
              opts?.at !== undefined ||
              getActiveOpenChecker()?.(hit[0], root, tx.key(hit[0]));
            const inserted = origInsert(copy, {
              after: inside ? path : hit[1],
              replaceEmpty: false,
              root,
              select: opts?.select ?? false,
            });
            return Array.isArray(inserted) ? inserted : false;
          };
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
                const getNode = (p: Path) => nodesGet(tx, p, root)?.[0];
                let refPath: Path | null = null;
                if (opts?.after !== undefined) {
                  if (Array.isArray(opts.after) && opts.after.length > 0) {
                    refPath = opts.after as Path;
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
              const getNode = (p: Path) => nodesGet(tx, p, root)?.[0];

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
                for (const entry of nodesBlocks(tx, {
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
                  nodesSet(tx, patch, { at: path, root });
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
              const ed = host.getEditor?.() as Editor | undefined;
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
              const getNode = (p: Path) => nodesGet(tx, p, root)?.[0];
              if (sel?.kind === 'node') {
                const out: Array<readonly [ElementNode, Path]> = [];
                for (const p of sel.paths) {
                  const n = getNode(p);
                  if (n && isElementNode(n)) out.push([n, p]);
                }
                return out;
              }
              return nodesBlocks(tx, { mode: 'lowest', root });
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
                    const getNode = (p: Path) => nodesGet(tx, p, root)?.[0];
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
                const origListSet = api.set as (...args: unknown[]) => unknown;
                return {
                  ...api,
                  set: (...args: unknown[]) => {
                    const sel = tx.selection();
                    const root = normalizeRoot(sel?.root);
                    const getNode = (p: Path) => nodesGet(tx, p, root)?.[0];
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
                    return origListSet.apply(api, args);
                  },
                };
              }
              return api;
            };
          }
          const previous = activeTx;
          activeTx = tx;
          try {
            next();
            if (
              !previous &&
              pending.size &&
              tx.steps.length === 0 &&
              !host.isDryRun?.()
            ) {
              flush();
            }
          } finally {
            activeTx = previous;
            blocksApi.duplicate = origDuplicate;
            blocksApi.set = origSet;
            nodesApi.insert = origNodeInsert;
            if (typeof origInsert === 'function') blocksApi.insert = origInsert;
            if (typeof origReset === 'function') blocksApi.reset = origReset;
            if (typeof origPlugin === 'function') txRec.plugin = origPlugin;
          }
        },
        state: {},
      };
    },
    hookMask: HOOK_INTERCEPT_TX | HOOK_ON_COMMIT,
    id: DETAILS_CAPABILITY_ID,
    priority: 15,
  };
}

function createDetailsRuntime(editor: Editor) {
  const unwrappedOpenNodes = new WeakSet<ElementNode>();
  const getPort = () => editor.getPort(DETAILS_INTERNAL_PORT);
  const localFallbackStore = createFallbackDetailsStore();
  const getOwnStore = (): DetailsStore =>
    getPort()?.getStore(editor) ?? localFallbackStore;

  const scheduleOpenPath = (path: Path, root?: string) => {
    const port = getPort();
    const tx = port?.getTransaction();
    const node = tx ? nodesGet(tx, path, root)?.[0] : undefined;
    const key = node ? tx?.key(node) : undefined;
    if (key) port?.open(port.getView(editor), [key]);
  };
  const isOpen = (key: NodeKey | string, store?: DetailsStore) => {
    const resolved = store ?? getOwnStore();
    return (
      Boolean(getPort()?.pending(resolved, key)) ||
      hasOpenKey(getOpenKeysSet(resolved), key)
    );
  };

  const isDetailsNodeOpen = (
    node: ElementNode,
    root?: string,
    keyOverride?: NodeKey | string | null,
    store?: DetailsStore
  ) => {
    const resolved = store ?? getOwnStore();
    const key = keyOverride ?? nodeKey(editor, node, root);
    return (
      Boolean(key && isOpen(key, resolved)) ||
      (typeof node.id === 'string' && isOpen(node.id, resolved))
    );
  };
  const isDetailsNodeOpenFor = (
    target: Editor,
    node: ElementNode,
    root?: string,
    key?: NodeKey | string | null
  ) =>
    isDetailsNodeOpen(
      node,
      root,
      key,
      getPort()?.getView(target) ?? getOwnStore()
    );

  let lastHandledCommit: unknown = null;
  const handleCommit = (payload?: unknown) => {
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
          const key = nodeKey(editor, n, normalizeRoot(stepRoot));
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
      applyOpenKeys(getOwnStore(), restoredKeys, true);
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

  const clampSelectionOutOfClosedDetails = (
    targetEditor: Editor,
    draft?: Transaction
  ) => {
    const sel = draft ? draft.selection() : selectionGet(targetEditor);
    if (!isCollapsedTextSelection(sel)) return;
    const selRoot = normalizeRoot(sel.root);
    const ancestors = findDetailsAncestorsInRead(
      targetEditor,
      sel.focus.path,
      selRoot,
      draft
    );
    for (const [detailsNode, detailsPath, childIdx] of ancestors) {
      if (childIdx === 0) continue;
      if (
        !isDetailsNodeOpenFor(
          targetEditor,
          detailsNode,
          selRoot,
          draft?.key(detailsNode)
        )
      ) {
        const summary = detailsNode.children[0];
        const summaryEnd = getEdgePoint(
          summary,
          [...detailsPath, 0],
          true,
          selRoot
        );
        if (summaryEnd) {
          const setCaret = (tx: Transaction) => {
            tx.setSelection({
              anchor: summaryEnd,
              focus: summaryEnd,
              kind: 'text',
              ...(selRoot ? { root: selRoot } : {}),
            });
          };
          if (draft) setCaret(draft);
          else targetEditor.tx(setCaret);
        }
        return;
      }
    }
  };

  const setOpen = (key: NodeKey | string, open: boolean): void => {
    if (open && isEditorDryRun(editor)) return;

    const port = getPort();
    const viewStore = getOwnStore();
    const draft = port?.getTransaction();
    const live = draft ? draft.selection() : selectionGet(editor);
    const ownsCaret =
      draft && live ? holdsDraftCaret(editor, live) : holdsViewCaret(editor);
    const sel = ownsCaret ? live : resolveParkedViewCaret(editor);
    const selRoot = normalizeRoot(sel && 'root' in sel ? sel.root : undefined);
    const entry = findNodeEntryByKey(editor, key, selRoot);

    if (
      !open &&
      !editor?.state.readOnly &&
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
        if (summaryEnd && !ownsCaret) {
          keepViewBookmark(
            editor,
            {
              anchor: summaryEnd,
              focus: summaryEnd,
              kind: 'text',
              ...(selRoot ? { root: selRoot } : {}),
            },
            getViewPlacementGeneration(editor)
          );
        } else if (summaryEnd) {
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
      const resolvedKey = nodeKey(editor, entry[0], selRoot);
      if (resolvedKey !== null && resolvedKey !== undefined) {
        keysToUpdate.push(resolvedKey);
      }
    }
    if (open && port) port.open(viewStore, keysToUpdate);
    else {
      port?.cancel(viewStore, keysToUpdate);
      applyOpenKeys(viewStore, keysToUpdate, open);
    }
  };

  const toggleOpen = (key: NodeKey | string): boolean => {
    const willOpen = !isOpen(key);
    setOpen(key, willOpen);
    return willOpen;
  };

  const reveal = (target: Path | Point | Range | NodeKey | string): boolean => {
    const port = getPort();
    const viewStore = getOwnStore();
    const selRoot = normalizeRoot(editor?.state.root);
    const paths: Array<{ readonly path: Path; readonly root?: string }> = [];

    if (typeof target === 'string') {
      const entry = findNodeEntryByKey(editor, target, selRoot);
      if (entry) paths.push({ path: entry[1], root: selRoot });
    } else if (Array.isArray(target)) {
      paths.push({ path: target as Path, root: selRoot });
    } else if (target && typeof target === 'object') {
      if ('anchor' in target && 'focus' in target) {
        const range = target;
        const r = normalizeRoot(selectionRoot(range) ?? selRoot);
        paths.push({ path: range.anchor.path, root: r });
        paths.push({ path: range.focus.path, root: r });
      } else if ('path' in target) {
        const pt = target;
        paths.push({ path: pt.path, root: normalizeRoot(pt.root ?? selRoot) });
      }
    }

    const base = (editor as Editor & { editor?: Editor }).editor ?? editor;
    const visited = new Set<string>();
    const draft = port?.getTransaction();
    const closedKeys = new Set<NodeKey | string>();
    for (const item of paths) {
      if (item.root && !visited.has(item.root)) {
        visited.add(item.root);
        const info = rootsGet(base).find((entry) => entry.root === item.root);
        for (const owner of info?.owners ?? []) {
          paths.push({ path: owner.path, root: normalizeRoot(owner.root) });
        }
      }
      const ancestors = findDetailsAncestorsInRead(
        base,
        item.path,
        item.root,
        draft
      );
      for (const [detailsNode, , childIdx] of ancestors) {
        if (childIdx === 0) continue;
        const key = draft
          ? draft.key(detailsNode)
          : nodeKey(base, detailsNode, item.root);
        if (key && !isDetailsNodeOpen(detailsNode, item.root, key)) {
          closedKeys.add(key);
        }
      }
    }

    if (closedKeys.size === 0) return false;
    if (!isEditorDryRun(editor)) {
      if (port) port.open(viewStore, closedKeys);
      else applyOpenKeys(viewStore, closedKeys, true);
    }
    return true;
  };

  const targetRoot = (tx: Transaction, opts?: DetailsTargetOptions) => {
    const at = opts?.at;
    if (at && typeof at === 'object') {
      if ('anchor' in at && 'focus' in at) {
        const range = at as Range;
        if ('root' in range.anchor !== 'root' in range.focus) {
          throw new Error('Cannot target multiple document roots');
        }
        const root = selectionRoot(range);
        if (root) return normalizeRoot(root);
      }
      if ('root' in at && typeof at.root === 'string') {
        return normalizeRoot(at.root);
      }
    }
    return normalizeRoot(
      opts?.root ?? editor.state.root ?? tx.selection()?.root
    );
  };

  const unwrapDetails = (
    tx: Transaction,
    opts?: DetailsTargetOptions
  ): boolean => {
    const root = targetRoot(tx, opts);
    const getNode = (p: Path) => nodesGet(tx, p, root)?.[0];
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
          (ancestor) =>
            ancestor.length < p.length && pathIsAncestor(ancestor, p)
        )
      ) {
        filtered.push(p);
      }
    }

    const locks = editor.getPort(LockPolicyPort);
    if (
      filtered.some((path) =>
        locks?.isPathLocked(path, root, { includeDescendants: true })
      )
    ) {
      return false;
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
    opts?: DetailsTargetOptions
  ): boolean => {
    const root = targetRoot(tx, opts);
    const blocks = resolveSiblingSpanForWrap(tx, editor, opts?.at, root);
    const first = blocks[0];
    if (!first) return false;

    const parentPath = first[1].slice(0, -1);
    if (parentPath.length > 0) {
      const parentEntry = nodesGet(tx, parentPath, root);
      if (
        parentEntry &&
        isElementNode(parentEntry[0]) &&
        !editor.state.schema.canInsert(parentEntry[0].type, 'details')
      ) {
        return false;
      }
    } else if (
      root === undefined &&
      !editor.state.schema.canInsert('root', 'details')
    ) {
      return false;
    }
    for (let i = 0; i < blocks.length; i += 1) {
      const [node, path] = blocks[i];
      if (
        editor
          .getPort(LockPolicyPort)
          ?.isPathLocked(path, root, { includeDescendants: true })
      ) {
        return false;
      }
      if (NON_WRAPPABLE_TYPES.has(node.type)) return false;
      if (!pathEquals(path.slice(0, -1), parentPath)) return false;
      if (i > 0 && (path.at(-1) ?? 0) !== (blocks[i - 1][1].at(-1) ?? 0) + 1) {
        return false;
      }
    }

    const firstIdx = first[1].at(-1) ?? 0;
    const firstIsText = isTextBlockForSummary(editor, first[0]);
    const installed = editor.kit.pluginsByKey.get('heading');
    const headingLevel =
      firstIsText && installed?.handle.spec.commands
        ? readHeadingLevel(first[0])
        : undefined;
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

    if (root && parentPath.length === 0) {
      const info = rootsGet(editor).find((entry) => entry.root === root);
      for (const owner of info?.owners ?? []) {
        const node = nodesGet(tx, owner.path, owner.root)?.[0];
        if (
          node &&
          isElementNode(node) &&
          editor.state.schema.findForbiddenContentRootType?.(
            node.type,
            owner.slot,
            [detailsNode]
          )
        ) {
          return false;
        }
      }
    }

    const prevSel = tx.selection();
    nodesReplaceChildren(tx, [], {
      at: parentPath,
      count: blocks.length,
      index: firstIdx,
      root,
    });
    nodesInsert(tx, [detailsNode], { at: [...parentPath, firstIdx], root });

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
      const startPt = pointsStart(tx, [...detailsPath, 0], root);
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
    const at = options?.after ?? options?.before ?? options?.at;
    const namedRoot =
      typeof at === 'string'
        ? Object.keys(tx.getValue().roots ?? {}).find((name) =>
            nodesGet(editor, at, name)
          )
        : undefined;
    const root = normalizeRoot(namedRoot ?? optRoot);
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
      const getNode = (p: Path) => nodesGet(tx, p, root)?.[0];
      const lowestBlock = findLowestBlockPath(getNode, editor, sel.anchor.path);
      if (lowestBlock && lowestBlock[1].length > 1) {
        nestedAfter = lowestBlock[1];
      }
    }

    const inserted = blocksInsert(tx, element, {
      ...(nestedAfter ? { after: nestedAfter } : {}),
      ...(mode === 'upsert' ? { replaceEmpty: true } : {}),
      ...options,
      ...(root ? { root } : {}),
    });

    if (!inserted || !Array.isArray(inserted)) return false;

    const insertedPath = inserted as Path;
    scheduleOpenPath(insertedPath, root);

    if (options?.select) {
      const startPt = pointsStart(tx, [...insertedPath, 0], root);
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
    opts?: DetailsTargetOptions
  ): boolean => {
    const root = targetRoot(tx, opts);
    const getNode = (p: Path) => nodesGet(tx, p, root)?.[0];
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
    clampSelectionOutOfClosedDetails,
    handleCommit,
    insertOrUpsertDetails,
    isDetailsNodeOpen,
    isDetailsNodeOpenFor,
    isOpen,
    rememberIfOpen,
    reveal,
    setOpen,
    toggleDetails,
    toggleOpen,
    unwrapDetails,
    wrapDetails,
  };
}

type DetailsRuntime = ReturnType<typeof createDetailsRuntime>;

const DETAILS_RUNTIMES =
  /*#__PURE__*/
  new WeakMap<Editor, DetailsRuntime>();

function getDetailsRuntime(editor: Editor): DetailsRuntime {
  let rt = DETAILS_RUNTIMES.get(editor);
  if (!rt) {
    rt = createDetailsRuntime(editor);
    DETAILS_RUNTIMES.set(editor, rt);
  }
  return rt;
}

const resolveDetailsTxEditor = (tx: Transaction): Editor | undefined =>
  (tx as unknown as Record<symbol, Editor | undefined>)[TX_SURFACE_EDITOR] ??
  (getTxDraft(tx)?.params.editor as Editor | undefined);

function runDetailsTxOp(
  target: Editor | Transaction,
  op: (rt: DetailsRuntime, tx: Transaction) => boolean
): boolean {
  if (!('tx' in target)) {
    const editor = resolveDetailsTxEditor(target);
    if (!editor) return false;
    return op(getDetailsRuntime(editor), target);
  }
  let result = false;
  const commit = target.tx((tx) => {
    result = op(getDetailsRuntime(target), tx);
  });
  if (
    commit === null &&
    EDITOR_INTERNALS.get(target)?.getLastRefusal?.() !== undefined
  ) {
    return false;
  }
  return result;
}

/** Returns whether the details block identified by `key` is currently open in `editor`. */
export const detailsIsOpen = (editor: Editor, key: NodeKey | string): boolean =>
  getDetailsRuntime(editor).isOpen(key);

/** Sets the open state of the details block identified by `key` in `editor`. */
export const detailsSetOpen = (
  editor: Editor,
  key: NodeKey | string,
  open: boolean
): void => {
  getDetailsRuntime(editor).setOpen(key, open);
};

/** Toggles the open state of the details block identified by `key` in `editor`. */
export const detailsToggleOpen = (
  editor: Editor,
  key: NodeKey | string
): boolean => getDetailsRuntime(editor).toggleOpen(key);

/** Opens all closed ancestor details blocks enclosing `target` in `editor`. */
export const detailsReveal = (
  editor: Editor,
  target: Path | Point | Range | NodeKey | string
): boolean => getDetailsRuntime(editor).reveal(target);

/** Inserts a new details block in `target`. */
export const detailsInsert = (
  target: Editor | Transaction,
  properties?: Readonly<Record<string, unknown>>,
  options?: Readonly<Record<string, unknown>>
): boolean =>
  runDetailsTxOp(target, (rt, tx) =>
    rt.insertOrUpsertDetails(tx, 'insert', properties, options)
  );

/** Inserts a details block, replacing an empty block when applicable, in `target`. */
export const detailsUpsert = (
  target: Editor | Transaction,
  properties?: Readonly<Record<string, unknown>>,
  options?: Readonly<Record<string, unknown>>
): boolean =>
  runDetailsTxOp(target, (rt, tx) =>
    rt.insertOrUpsertDetails(tx, 'upsert', properties, options)
  );

/** Toggles wrapping or unwrapping details blocks for the selection or target in `target`. */
export const detailsToggle = (
  target: Editor | Transaction,
  opts?: DetailsTargetOptions
): boolean => runDetailsTxOp(target, (rt, tx) => rt.toggleDetails(tx, opts));

/** Unwraps the targeted details blocks back into sibling blocks in `target`. */
export const detailsUnwrap = (
  target: Editor | Transaction,
  opts?: DetailsTargetOptions
): boolean => runDetailsTxOp(target, (rt, tx) => rt.unwrapDetails(tx, opts));

/** Wraps the targeted blocks in a new details block in `target`. */
export const detailsWrap = (
  target: Editor | Transaction,
  opts?: DetailsTargetOptions
): boolean => runDetailsTxOp(target, (rt, tx) => rt.wrapDetails(tx, opts));

/** Headless plugin providing collapsible details toggle blocks and state. */
export const BaseDetailsPlugin = definePlugin({
  __nodeType: pluginNodeType<DetailsElement>(),
  activate: ({ editor, store, viewStore }) => {
    const ed = editor as Editor;
    const resolvedStore = (viewStore ?? store) as DetailsStore;
    ed.getPort(DETAILS_INTERNAL_PORT)?.registerView(ed, resolvedStore);
    return undefined;
  },
  capabilities: [createDetailsCapability()],
  dependencies: [BaseDetailsSummaryPlugin],
  // Avoid native <details> inside contenteditable="true" where Chrome blocks cross-item selection (w3c/editing#538).
  dom: {
    element: (el) => ({
      attrs: {
        'data-details-element': 'true',
        'data-open': el.open === true ? 'true' : 'false',
      },
      tag: 'div',
    }),
  },
  initialViewState: (): BaseDetailsViewState => ({
    openKeys: new Set<NodeKey | string>(),
  }),
  key: 'details',
  node: {
    content: 'block*',
    contentPrefix: [{ properties: {}, type: 'summary' }],
    type: 'details',
  },
  options: defaultDetailsOptions,
  renderStatic: (_node, childrenHtml) => `<details>${childrenHtml}</details>`,
  stateFields: (): BaseDetailsViewState => ({
    openKeys: new Set<NodeKey | string>(),
  }),
}).extend((extCtx) => {
  const { editor } = extCtx;
  const viewStore = (extCtx.viewStore ??
    extCtx.store) as StateStore<BaseDetailsViewState>;

  editor.getPort(DETAILS_INTERNAL_PORT)?.registerView(editor, viewStore);
  const rt = getDetailsRuntime(editor);
  const {
    clampSelectionOutOfClosedDetails,
    handleCommit,
    insertOrUpsertDetails,
    isDetailsNodeOpenFor,
    isOpen,
    rememberIfOpen,
    reveal,
    setOpen,
    toggleDetails,
    toggleOpen,
    unwrapDetails,
    wrapDetails,
  } = rt;

  return {
    contributions: [
      {
        point: { id: 'block-release' },
        value: (
          tx: Transaction,
          [node, path]: readonly [ElementNode, Path],
          root = normalizeRoot(tx.selection()?.root)
        ) => {
          if (node.type !== 'summary' || path.at(-1) !== 0 || path.length < 2) {
            return null;
          }
          const parent = path.slice(0, -1);
          const container = nodesGet(tx, parent, root);
          if (
            !container ||
            !isElementNode(container[0]) ||
            container[0].type !== 'details'
          ) {
            return null;
          }
          const block = buildReleasedTitle(editor, node, container[0]);
          return {
            apply: (writer: Transaction) =>
              !!unwrapDetailsInTx(writer, editor, parent, root, (section) =>
                rememberIfOpen(section, root)
              ),
            block,
            container,
            fit: [block, ...container[0].children.slice(1)],
            key: tx.key(node),
          };
        },
      },
    ],
    api: () => ({
      isOpen: (key: NodeKey | string): boolean => isOpen(key),
      reveal,
      setOpen,
      toggleOpen,
    }),
    commands: ({ around }) => [
      around('replaceSlice', ({ editor: target, input, next }) => {
        const slice = input?.slice;
        const title = slice?.content?.[0];
        if (
          slice?.content?.length !== 1 ||
          !isElementNode(title) ||
          title.type !== 'summary'
        ) {
          return next();
        }
        return next({
          ...input,
          slice: {
            ...slice,
            content: [buildReleasedTitle(target, title)],
            openStart: 1,
            openEnd: 1,
          },
        });
      }),
      around('insertNodes', ({ editor: cmdEditor, input, next, tx }) => {
        const sel = tx ? tx.selection() : selectionGet(cmdEditor);
        if (!isCollapsedTextSelection(sel)) return next();
        const selRoot = normalizeRoot(sel.root);
        const getNode = (p: Path) =>
          tx ? nodesGet(tx, p, selRoot)?.[0] : nodeGet(cmdEditor, p, selRoot);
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
          nodesInsert(activeTx, nodes as readonly Descendant[], {
            at: [...parentPath, afterIdx],
            root: selRoot,
          });
          const insertedPath = [...parentPath, afterIdx];
          const startPt = pointsStart(activeTx, insertedPath, selRoot);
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
        const sel = tx ? tx.selection() : selectionGet(cmdEditor);
        if (!isCollapsedTextSelection(sel)) return next();
        const selRoot = normalizeRoot(sel.root);
        const getNode = (p: Path) =>
          tx ? nodesGet(tx, p, selRoot)?.[0] : nodeGet(cmdEditor, p, selRoot);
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
      around('insertBreak', ({ editor: cmdEditor, next, tx: draft }) => {
        const sel = draft ? draft.selection() : selectionGet(cmdEditor);
        if (!isCollapsedTextSelection(sel)) return next();

        const selRoot = normalizeRoot(sel.root);
        const getNode = (p: Path) =>
          draft
            ? nodesGet(draft, p, selRoot)?.[0]
            : nodeGet(cmdEditor, p, selRoot);
        const detailsHit = findLowestDetailsForPath(getNode, sel.anchor.path);
        if (!detailsHit) return next();

        const [detailsNode, detailsPath] = detailsHit;
        const childIndex = sel.anchor.path[detailsPath.length];
        const parentPath = detailsPath.slice(0, -1);
        const detailsIdx = detailsPath.at(-1) ?? 0;

        const insertParagraphAfterDetails = () =>
          cmdEditor.tx((tx) => {
            nodesInsert(tx, [{ children: [{ text: '' }], type: 'paragraph' }], {
              at: [...parentPath, detailsIdx + 1],
              root: selRoot,
            });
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
                nodesInsert(
                  tx,
                  [{ children: [{ text: '' }], type: 'paragraph' }],
                  { at: [...detailsPath, 1], root: selRoot }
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
      around('delete', ({ editor: cmdEditor, input, next, tx: draft }) => {
        const sel = draft ? draft.selection() : selectionGet(cmdEditor);
        const inputRec =
          input && typeof input === 'object'
            ? (input as {
                readonly at?: unknown;
                readonly direction?: string;
                readonly length?: unknown;
                readonly offset?: unknown;
              })
            : undefined;
        // DOM expanded-range deletes pass the active selection as `input.at`;
        // keep bypassing explicit positional targets while still guarding selection deletes.
        if (
          inputRec?.at !== undefined &&
          (inputRec.offset !== undefined ||
            inputRec.length !== undefined ||
            !isSameExpandedTextSelection(inputRec.at, sel))
        ) {
          return next();
        }
        const direction = inputRec?.direction;
        if (
          sel?.kind === 'node' &&
          sel.paths.length === 1 &&
          direction !== 'forward'
        ) {
          const root = normalizeRoot(sel.root);
          const path = sel.paths[0];
          const parent = path.slice(0, -1);
          const index = path.at(-1) ?? 0;
          const prevPath = [...parent, index - 1];
          const prev =
            index > 0 ? nodeGet(cmdEditor, prevPath, root) : undefined;
          if (
            prev &&
            isElementNode(prev) &&
            prev.type === 'details' &&
            !isDetailsNodeOpenFor(cmdEditor, prev, root)
          ) {
            const pt = getEdgePoint(
              prev.children[0],
              [...prevPath, 0],
              true,
              root
            );
            if (pt) {
              cmdEditor.tx((writer) => {
                nodesReplaceChildren(writer, [], {
                  at: parent,
                  count: 1,
                  index,
                  root,
                });
                selectionSet(writer, pt);
              });
              return true;
            }
          }
        }
        if (
          sel &&
          sel.kind === 'text' &&
          !rangeIsCollapsed(sel) &&
          direction !== 'forward'
        ) {
          const selRoot = normalizeRoot(sel.root);
          const getNode = (p: Path) => nodeGet(cmdEditor, p, selRoot);
          const [startPt, endPt] = rangeEdges(sel);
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
                const prevPoint = pointsBefore(cmdEditor, startPt, selRoot);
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
                    nodesReplaceChildren(tx, [], {
                      at: blockParent,
                      count: 1,
                      index: blockIdx,
                      root: selRoot,
                    });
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
          const getNode = (p: Path) => nodeGet(cmdEditor, p, selRoot);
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
            const prevPoint = pointsBefore(cmdEditor, sel.anchor, selRoot);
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
                      nodesReplaceChildren(tx, [], {
                        at: blockPath.slice(0, -1),
                        count: 1,
                        index: blockPath.at(-1) ?? 0,
                        root: selRoot,
                      });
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
        clampSelectionOutOfClosedDetails(cmdEditor, draft);
        return result;
      }),
      around('deleteSlice', ({ editor: cmdEditor, next, tx }) => {
        const result = next();
        if (result === false) return false;
        clampSelectionOutOfClosedDetails(cmdEditor, tx);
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
          const getNode = (p: Path) => nodesGet(tx, p, root)?.[0];
          const blocks = collectTargetBlocks(tx, cmdEditor, undefined, root);
          if (hasSummaryInSelection(getNode, blocks)) return false;
          return next();
        }

        const sel = selectionGet(cmdEditor);
        const root = normalizeRoot(sel?.root);
        const getNode = (p: Path) => nodeGet(cmdEditor, p, root);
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
          const getNode = (p: Path) => nodesGet(activeTx, p, root)?.[0];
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
            const titleNode = nodesGet(activeTx, titlePath, root)?.[0];
            const titleIndent =
              titleNode &&
              isElementNode(titleNode) &&
              typeof titleNode.indent === 'number' &&
              titleNode.indent > 0
                ? titleNode.indent
                : 1;
            for (let j = 0; j < info.bodyCount; j += 1) {
              const bodyPath = [...info.parentPath, info.detailsIdx + 1 + j];
              const bodyNode = nodesGet(activeTx, bodyPath, root)?.[0];
              if (!bodyNode || !isElementNode(bodyNode)) continue;
              const existingIndent =
                typeof bodyNode.indent === 'number' && bodyNode.indent > 0
                  ? bodyNode.indent
                  : 0;
              nodesSet(
                activeTx,
                {
                  indent:
                    existingIndent > 0
                      ? existingIndent + titleIndent
                      : titleIndent + 1,
                },
                { at: bodyPath, root }
              );
            }
          }

          return result;
        };

        if (tx) {
          return runWithTx(tx, () => next());
        }

        const sel = selectionGet(cmdEditor);
        const root = normalizeRoot(sel?.root);
        const getNode = (p: Path) => nodeGet(cmdEditor, p, root);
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
          res = runWithTx(
            innerTx,
            () =>
              cmdEditor.getPort(ListCommandPort)?.set(innerTx, input) ?? false
          );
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
          const getNode = (p: Path) => nodesGet(activeTx, p, root)?.[0];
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
          for (const path of detailsToUnwrap.values()) {
            if (
              blocks.some(
                ([, target]) =>
                  pathIsAncestor(path, target) && target[path.length] !== 0
              )
            ) {
              return false;
            }
            const parent =
              path.length > 1 ? getNode(path.slice(0, -1)) : undefined;
            const parentType =
              parent && isElementNode(parent) ? parent.type : 'root';
            if (!activeTx.schema.canInsert(parentType, 'codeBlock', root)) {
              return false;
            }
          }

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

        const sel = selectionGet(cmdEditor);
        const root = normalizeRoot(sel?.root);
        const getNode = (p: Path) => nodeGet(cmdEditor, p, root);
        const block =
          sel?.kind === 'text'
            ? findLowestBlockPath(getNode, cmdEditor, sel.anchor.path)
            : null;
        if (!block || !isFirstChildOfDetails(getNode, block[1])) {
          return next();
        }

        let res = false;
        cmdEditor.tx((innerTx) => {
          res = Boolean(unwrapSummaryForCode(innerTx, () => next()));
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
                nodesSet(
                  tx,
                  { level: headingLvl, type: 'summary' },
                  { at: [...path, 0], root }
                );
                return;
              }
              if (first.type === 'paragraph') {
                nodesSet(
                  tx,
                  { level: undefined, type: 'summary' },
                  { at: [...path, 0], root }
                );
                return;
              }
            }
            const info = unwrapDetailsInTx(tx, corrEditor, path, root, (n) =>
              rememberIfOpen(n, root)
            );
            if (info && isListElement(first)) {
              const titlePath = [...info.parentPath, info.detailsIdx];
              const titleNode = nodesGet(tx, titlePath, root)?.[0];
              const titleIndent =
                titleNode &&
                isElementNode(titleNode) &&
                typeof titleNode.indent === 'number' &&
                titleNode.indent > 0
                  ? titleNode.indent
                  : 1;
              for (let j = 0; j < info.bodyCount; j += 1) {
                const bodyPath = [...info.parentPath, info.detailsIdx + 1 + j];
                const bodyNode = nodesGet(tx, bodyPath, root)?.[0];
                if (!bodyNode || !isElementNode(bodyNode)) continue;
                const existingIndent =
                  typeof bodyNode.indent === 'number' && bodyNode.indent > 0
                    ? bodyNode.indent
                    : 0;
                nodesSet(
                  tx,
                  {
                    indent:
                      existingIndent > 0
                        ? existingIndent + titleIndent
                        : titleIndent + 1,
                  },
                  { at: bodyPath, root }
                );
              }
            }
            return;
          }

          for (let i = 1; i < node.children.length; i += 1) {
            const child = node.children[i];
            if (isElementNode(child) && child.type === 'summary') {
              nodesSet(
                tx,
                { level: undefined, type: 'paragraph' },
                { at: [...path, i], root }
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
          const sel = selectionGet(scEditor);
          if (!sel || sel.kind !== 'text') return false;
          const selRoot = normalizeRoot(sel.root);
          const getNode = (p: Path) => nodeGet(scEditor, p, selRoot);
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
              nodesSet(
                tx,
                { level: undefined },
                { at: summaryPath, root: selRoot }
              );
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
