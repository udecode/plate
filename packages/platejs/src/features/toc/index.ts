import {
  allBlocks,
  blockOf,
  caretInto,
  contributionFacet,
  decorationFacet,
  definePlugin,
  draw,
  domElementSpecFacet,
  type Editor,
  elementOf,
  type ElementNode,
  getPluginStore,
  hasPlugin,
  insertBlocks,
  isElementNode,
  type Json,
  type NodeKey,
  nodeSchema,
  pluginElementType,
  pluginOptions,
  pluginStoreFacet,
  point,
  type Point,
  provide,
  type Reader,
  replace,
  select,
  setProps,
  type Span,
  stateOf,
  textOf,
  type Transaction,
  type ViewScope,
} from '../../core';
import {
  buildFoldingRegions,
  clampHeadingLevel,
  createStatefulFoldController,
  createStatefulHoistController,
  extractOutline,
  type FoldAnchor,
  type FoldController,
  type FoldingRegions,
  type FoldInterval,
  type FoldRangeInput,
  type FoldRegionInfo,
  type FoldSnapshot,
  type FoldTarget,
  getHeadingLevel,
  type HeadingLevel,
  type HoistController,
  hoistSection,
  type HoistInvalidationReason,
  type HoistState,
  type OutlineBreadcrumb,
  type OutlineItem,
  resolveTargetBlockIndex,
  topLevelBlocks,
} from './controllers';
import { outlineOwners } from './outline-owners';

export {
  buildFoldingRegions,
  extractOutline,
  hoistSection,
  type FoldAnchor,
  type FoldController,
  type FoldingRegions,
  type FoldInterval,
  type FoldRangeInput,
  type FoldRegionInfo,
  type FoldSnapshot,
  type FoldTarget,
  type HeadingLevel,
  type HoistController,
  type HoistInvalidationReason,
  type HoistState,
  type OutlineBreadcrumb,
  type OutlineItem,
};

/** Resolved page placement coordinates for a heading block in paginated mode. */
export type TocPageBlockLocation = Readonly<{
  displayPageNumber: number | null;
  endDisplayPageNumber: number | null;
  endPageIndex: number;
  pageIndex: number;
  sectionIndex: number;
  sectionPageIndex: number;
}>;

/** Pagination layout introspector interface consumed by table of contents queries. */
export type TocLayoutIntrospector = Readonly<{
  converged: boolean;
  getDisplayPageNumber: (pageIndex: number) => number | null;
  getPageOfBlock: (key: string) => TocPageBlockLocation | null;
  getRunningMarker: (
    pageIndex: number,
    kind: string,
    policy?: 'first' | 'last'
  ) => string | null;
  iterations: number;
  pageCount: number;
}>;

/** Document heading entry extracted for table of contents navigation. */
export interface Heading {
  readonly depth: number;
  readonly id: string;
  readonly key: NodeKey;
  readonly level: HeadingLevel;
  readonly pageNumber?: number;
  readonly pos: number;
  readonly title: string;
  readonly type: string;
}

/** Compact heading entry returned by `readTocHeadings` and `tocHeadings`. */
export type TocHeading = {
  key: NodeKey;
  level: HeadingLevel;
  pageNumber?: number;
  title: string;
};

/** Void element node representing a table of contents block. */
export interface TocElement extends ElementNode {
  readonly type: 'toc';
}

/** Runtime state configuring outline auto-unfold and layout introspection. */
export type TocPluginState = Readonly<{
  autoUnfoldOnSelection: boolean;
  layoutIntrospector: TocLayoutIntrospector | null;
}>;

/** Configuration options for the table of contents plugin. */
export interface TocPluginOptions {
  readonly component?: unknown;
  readonly filterHeadings?: (
    headings: TocHeading[],
    editor: Editor
  ) => TocHeading[];
  readonly initialState?: Partial<TocPluginState>;
  readonly layoutIntrospector?: TocLayoutIntrospector | null;
  readonly readHeadingLevel?: (node: ElementNode) => number | undefined;
  readonly render?: Readonly<
    { readonly readsDocument?: boolean } & Record<string, unknown>
  >;
  readonly [key: string]: unknown;
}

const outlines =
  /*#__PURE__*/
  new WeakMap<
    object,
    Map<string, { fold: FoldController; hoist: HoistController }>
  >();

const isViewScope = (target: Editor | ViewScope): target is ViewScope =>
  'editor' in target;

const editorFromView = (target: Editor | ViewScope): Editor =>
  isViewScope(target) ? target.editor : target;

function resolveTocLayoutIntrospector(
  editor: Editor
): TocLayoutIntrospector | null {
  const live = getPluginStore(editor, 'toc').get() as Partial<TocPluginState>;
  if (
    live.layoutIntrospector !== undefined &&
    live.layoutIntrospector !== null
  ) {
    return live.layoutIntrospector;
  }
  const raw = pluginOptions<TocPluginOptions>(editor, 'toc');
  return (
    raw?.initialState?.layoutIntrospector ?? raw?.layoutIntrospector ?? null
  );
}

function outlineControllers(
  target: Editor | ViewScope,
  root = 'main'
): { fold: FoldController; hoist: HoistController } {
  const targetParent = outlineOwners.get(target);
  if (targetParent && targetParent !== target) {
    return outlineControllers(targetParent, root);
  }
  const editor = editorFromView(target);
  const parent = outlineOwners.get(editor);
  if (parent && parent !== editor) {
    return outlineControllers(parent, root);
  }
  const scopeKey: object = isViewScope(target) ? target : editor;
  let roots = outlines.get(scopeKey);
  if (!roots) {
    roots = new Map();
    outlines.set(scopeKey, roots);
  }
  let entry = roots.get(root);
  if (!entry) {
    entry = {
      fold: createStatefulFoldController(editor, root),
      hoist: createStatefulHoistController(editor, root),
    };
    roots.set(root, entry);
  }
  return entry;
}

function resolvePageForHeadingEntry(
  editor: Editor,
  key: NodeKey | string,
  introspector: TocLayoutIntrospector | null
): TocPageBlockLocation | null {
  if (!introspector) return null;
  const direct = introspector.getPageOfBlock(String(key));
  if (direct) return direct;
  const block = elementOf(editor, key as NodeKey);
  if (!block) return null;
  const top = topLevelBlocks(editor, block.root).find(
    (b) => block.at >= b.at && block.at <= b.end
  );
  return top ? introspector.getPageOfBlock(top.key) : null;
}

function isTx(target: Editor | Transaction): target is Transaction {
  return 'step' in target && 'start' in target;
}

function insertTocInTx(
  tx: Transaction,
  properties?: Readonly<Record<string, Json>>,
  options?: Readonly<{
    at?: number | Point;
    root?: string;
    select?: boolean;
  }>
): boolean {
  const root =
    options?.root && options.root !== 'main' ? options.root : undefined;
  const tocNode: TocElement = {
    ...properties,
    children: [],
    type: 'toc',
  };
  let insertedEnd: number | null = null;
  if (typeof options?.at === 'number') {
    const pos = Math.max(0, Math.min(tx.state.doc.size(root), options.at));
    replace(tx, pos, pos, root, [tocNode]);
    insertedEnd = pos + 1;
  } else if (options?.at && typeof options.at === 'object') {
    insertBlocks(tx, [tocNode], options.at);
    insertedEnd = options.at.pos + 1;
  } else {
    const current = blockOf(tx);
    if (
      current &&
      current.start === current.end &&
      !tx.state.schema.nodes[current.node.type]?.void
    ) {
      replace(tx, current.at, current.end + 1, current.root, [tocNode]);
      insertedEnd = current.at + 1;
    } else if (current) {
      insertBlocks(tx, [tocNode], current.key, 'after');
      insertedEnd = current.end + 2;
    } else {
      const size = tx.state.doc.size(root);
      replace(tx, size, size, root, [tocNode]);
      insertedEnd = size + 1;
    }
  }
  if (
    options?.select &&
    insertedEnd !== null &&
    !caretInto(tx, insertedEnd, root, 1)
  ) {
    replace(tx, insertedEnd, insertedEnd, root, [
      { children: [], type: 'paragraph' },
    ]);
    select(tx, point(insertedEnd + 1, root));
  }
  return true;
}

function upsertTocInTx(
  tx: Transaction,
  properties?: Readonly<Record<string, Json>>,
  options?: Readonly<{
    at?: number | Point;
    root?: string;
    select?: boolean;
  }>
): boolean {
  if (!options?.at) {
    const current = blockOf(tx);
    if (current && current.node.type === 'toc') {
      if (properties && Object.keys(properties).length > 0) {
        setProps(tx, current.key, properties);
      }
      if (options?.select) {
        caretInto(tx, current.end + 1, current.root, 1);
      }
      return true;
    }
  }
  return insertTocInTx(tx, properties, options);
}

function runTocTxOp(
  target: Editor | Transaction,
  op: (tx: Transaction) => boolean
): boolean {
  if (isTx(target)) return op(target);
  const res = target.updateResult((tx) => op(tx));
  return res.status !== 'refused' && res.value;
}

/** Returns the heading fold controller for `target`. */
export const tocFoldController = (target: Editor | ViewScope): FoldController =>
  outlineControllers(target).fold;

/** Returns the section hoist controller for `target`. */
export const tocHoistController = (
  target: Editor | ViewScope
): HoistController => outlineControllers(target).hoist;

/** Collapses all eligible heading fold regions on `target`. */
export const tocCollapseAll = (
  target: Editor | ViewScope,
  options?: Readonly<{ kind?: string; maxDepth?: number }>
): boolean => outlineControllers(target).fold.foldAll(options);

/** Expands all collapsed heading fold regions on `target`. */
export const tocExpandAll = (target: Editor | ViewScope): boolean =>
  outlineControllers(target).fold.unfoldAll();

/** Folds the heading region matching `targetNode` on `target`. */
export const tocFold = (
  target: Editor | ViewScope,
  targetNode: FoldTarget
): boolean => outlineControllers(target).fold.fold(targetNode);

/** Unfolds the heading region matching `targetNode` on `target`. */
export const tocUnfold = (
  target: Editor | ViewScope,
  targetNode: FoldTarget
): boolean => outlineControllers(target).fold.unfold(targetNode);

/** Unfolds all collapsed heading regions on `target`. */
export const tocUnfoldAll = (target: Editor | ViewScope): boolean =>
  outlineControllers(target).fold.unfoldAll();

/** Toggles the folded state of the heading region matching `targetNode` on `target`. */
export const tocToggleFold = (
  target: Editor | ViewScope,
  targetNode: FoldTarget
): boolean => outlineControllers(target).fold.toggle(targetNode);

/** Returns whether the heading region matching `targetNode` is folded on `target`. */
export const tocIsFolded = (
  target: Editor | ViewScope,
  targetNode: FoldTarget
): boolean => outlineControllers(target).fold.isCollapsed(targetNode);

/** Returns fold region metadata for `targetNode` on `target`. */
export const tocFoldRegion = (
  target: Editor | ViewScope,
  targetNode: FoldTarget
): FoldRegionInfo | null =>
  outlineControllers(target).fold.getRegionFor(targetNode);

/** Returns the current fold snapshot for `target`. */
export const tocFoldSnapshot = (
  target: Editor | ViewScope
): FoldSnapshot | null => outlineControllers(target).fold.snapshot();

/** Returns the current section hoist state for `target`. */
export const tocHoistState = (target: Editor | ViewScope): HoistState =>
  outlineControllers(target).hoist.snapshot();

/** Returns the currently hoisted heading target id on `target`, or `null`. */
export const tocGetHoistedId = (target: Editor | ViewScope): string | null =>
  outlineControllers(target).hoist.snapshot().targetId;

/** Hoists the heading section matching `targetNode` into a focused outline view on `target`. */
export const tocHoist = (
  target: Editor | ViewScope,
  targetNode: NodeKey | string
): boolean => {
  const { fold, hoist } = outlineControllers(target);
  if (!fold.getRegionFor(targetNode)) return false;
  fold.reveal(targetNode);
  fold.unfold(targetNode);
  return hoist.zoomTo(String(targetNode));
};

/** Exits section hoisting and returns to the root document outline on `target`. */
export const tocUnhoist = (target: Editor | ViewScope): void => {
  outlineControllers(target).hoist.zoomRoot();
};

/** Zooms out one level from the currently hoisted heading section on `target`. */
export const tocZoomOut = (target: Editor | ViewScope): boolean =>
  outlineControllers(target).hoist.zoomOut();

/** Resolves the paginated page location for a heading key on `editor`. */
export const tocPageOfHeading = (
  editor: Editor,
  key: NodeKey | string,
  introspector?: TocLayoutIntrospector | null
): TocPageBlockLocation | null => {
  const resolved =
    introspector === undefined
      ? resolveTocLayoutIntrospector(editor)
      : introspector;
  return resolvePageForHeadingEntry(editor, key, resolved);
};

/** Returns full outline heading entries with optional page numbers from `editor`. */
export const tocGetHeadings = (editor: Editor): readonly Heading[] => {
  const introspector = resolveTocLayoutIntrospector(editor);
  const headings: Heading[] = [];
  for (const block of allBlocks(editor)) {
    const level = getHeadingLevel(block.node);
    if (level === null) continue;
    const idx = headings.length;
    const pageNumber =
      resolvePageForHeadingEntry(editor, block.key, introspector)
        ?.displayPageNumber ?? undefined;
    headings.push({
      depth: level,
      id: `heading-${idx}`,
      key: block.key,
      level,
      ...(pageNumber !== undefined ? { pageNumber } : {}),
      pos: block.at,
      title: textOf(editor, block.key),
      type: `h${level}`,
    });
  }
  return headings;
};

/** Reads visible table-of-contents headings and optional page numbers from `editor`. */
export const tocHeadings = (
  editor: Editor,
  options?: Readonly<{ maxDepth?: number; root?: string }>
): TocHeading[] => {
  const headings = readTocHeadings(
    {
      editor,
      introspector: resolveTocLayoutIntrospector(editor),
      state: editor,
    },
    options
  );
  const filterHeadings = pluginOptions<TocPluginOptions>(
    editor,
    'toc'
  )?.filterHeadings;
  return typeof filterHeadings === 'function'
    ? filterHeadings(headings, editor)
    : headings;
};

/** Inserts a table-of-contents block in `target`. */
export const tocInsert = (
  target: Editor | Transaction,
  properties?: Readonly<Record<string, Json>>,
  options?: Readonly<{ at?: number | Point; root?: string; select?: boolean }>
): boolean =>
  runTocTxOp(target, (tx) => insertTocInTx(tx, properties, options));

/** Updates the active table-of-contents block or inserts one in `target`. */
export const tocUpsert = (
  target: Editor | Transaction,
  properties?: Readonly<Record<string, Json>>,
  options?: Readonly<{ at?: number | Point; root?: string; select?: boolean }>
): boolean =>
  runTocTxOp(target, (tx) => upsertTocInTx(tx, properties, options));

function revealTocTarget(editor: Editor, target: Span | FoldTarget): boolean {
  const changed = tocFoldController(editor).reveal(target);
  const hoisted = tocHoistState(editor).targetId;
  if (!hoisted) return changed;
  const region = tocFoldRegion(editor, hoisted);
  const blocks = topLevelBlocks(editor);
  const index =
    typeof target === 'object' && target !== null && 'anchor' in target
      ? resolveTargetBlockIndex(editor, blocks, target.anchor)
      : resolveTargetBlockIndex(editor, blocks, target);
  if (
    region &&
    index >= 0 &&
    (index < region.startIndex || index > region.endIndex)
  ) {
    tocUnhoist(editor);
    return true;
  }
  return changed;
}

const defaultTocOptions: TocPluginOptions = {
  filterHeadings: undefined,
  initialState: undefined,
  layoutIntrospector: undefined,
  readHeadingLevel: undefined,
  render: undefined,
};

interface TocFlashState {
  readonly attrs: Readonly<Record<string, string>>;
  readonly key: NodeKey;
  timer: ReturnType<typeof setTimeout> | null;
}

const TOC_FLASH = new WeakMap<Editor, TocFlashState>();

function clearTocFlash(editor: Editor, refresh: boolean): void {
  const active = TOC_FLASH.get(editor);
  if (!active) return;
  if (active.timer !== null) {
    clearTimeout(active.timer);
    active.timer = null;
  }
  TOC_FLASH.delete(editor);
  if (refresh) editor.refresh();
}

/** Temporarily highlights a navigated heading node with `data-nav-target="true"`. */
export function tocFlashHeading(
  editor: Editor,
  key: NodeKey,
  raw: Readonly<Record<string, unknown>> | null | undefined
): void {
  if (raw === null) return;
  const attrs: Record<string, string> = {
    'data-nav-target': 'true',
  };
  if (raw) {
    for (const [name, value] of Object.entries(raw)) {
      if (typeof value !== 'string') continue;
      attrs[name === 'className' ? 'class' : name] = value;
    }
  }
  clearTocFlash(editor, false);
  const next: TocFlashState = { attrs, key, timer: null };
  next.timer = setTimeout(() => {
    if (TOC_FLASH.get(editor) === next) clearTocFlash(editor, true);
  }, 1600);
  TOC_FLASH.set(editor, next);
  editor.refresh();
}

/** Headless plugin providing table of contents blocks, folding, and hoisting. */
export const TocPlugin = definePlugin<TocPluginOptions>({
  build: ({ options }) => [
    nodeSchema({ group: 'block', type: 'toc', void: true }),
    provide(domElementSpecFacet, {
      renderer: () =>
        draw({
          attrs: { 'data-toc': 'true' },
          children: [],
          tag: 'div',
        }),
      type: 'toc',
    }),
    provide(pluginStoreFacet, {
      initialState: (): TocPluginState => ({
        autoUnfoldOnSelection:
          options.initialState?.autoUnfoldOnSelection ?? true,
        layoutIntrospector:
          options.initialState?.layoutIntrospector ??
          options.layoutIntrospector ??
          null,
      }),
      key: 'toc',
    }),
    provide(contributionFacet, {
      id: 'pagination-flow-source',
      pluginKey: 'toc',
      value: {
        compute: (read: Reader) => {
          const blocks = new Map<string, { layoutDependent: true }>();
          const st = stateOf(read);
          for (const [key, , node] of st.doc.nodes({
            anchor: point(0),
            focus: point(st.doc.size()),
          })) {
            if (isElementNode(node) && node.type === 'toc') {
              blocks.set(key, { layoutDependent: true });
            }
          }
          return { blocks };
        },
        equals: (
          prev: { blocks: ReadonlyMap<string, unknown> },
          next: { blocks: ReadonlyMap<string, unknown> }
        ) =>
          prev.blocks.size === next.blocks.size &&
          [...prev.blocks.keys()].every((key) => next.blocks.has(key)),
        name: 'toc.pagination',
      },
    }),
    provide(contributionFacet, {
      id: 'dom.revealTarget',
      pluginKey: 'toc',
      value: revealTocTarget,
    }),
    provide(decorationFacet, {
      decorate: ({ editor, state }) => {
        const flash = TOC_FLASH.get(editor);
        if (!flash || !state.doc.node(flash.key)) return [];
        return [{ attrs: flash.attrs, kind: 'node', node: flash.key }];
      },
      pluginKey: 'toc',
    }),
  ],
  key: 'toc',
  options: defaultTocOptions,
});

/** Reads the heading titles, runtime keys and optional page numbers from a document view. */
export function readTocHeadings(
  input:
    | Editor
    | {
        editor: Editor;
        introspector?: TocLayoutIntrospector | null;
        state: Reader;
      },
  options?: Readonly<{ maxDepth?: number; root?: string }>
): TocHeading[] {
  const { editor, state, introspector } =
    'editor' in input && 'state' in input
      ? input
      : { editor: input, introspector: null, state: input as Reader };
  if (!hasPlugin(editor, 'heading')) return [];
  const headingType = pluginElementType(editor, 'heading') ?? 'heading';
  const customReadLevel = pluginOptions<TocPluginOptions>(
    editor,
    'toc'
  )?.readHeadingLevel;
  const readHeadingLevel = (node: ElementNode): number | undefined => {
    if (typeof customReadLevel === 'function') {
      return customReadLevel(node);
    }
    const normalized =
      node.type === headingType && node.type !== 'heading'
        ? { ...node, type: 'heading' }
        : node;
    return getHeadingLevel(normalized) ?? undefined;
  };
  const maxDepth = options?.maxDepth ?? 6;
  const targetRoot =
    options?.root && options.root !== 'main' ? options.root : undefined;
  const result: TocHeading[] = [];
  for (const block of allBlocks(state, targetRoot)) {
    const level = readHeadingLevel(block.node);
    if (!level || level > maxDepth) continue;
    const title = textOf(state, block.key).trim();
    if (!title) continue;
    const pageNumber = introspector?.getPageOfBlock(
      block.key
    )?.displayPageNumber;
    result.push({
      key: block.key,
      level: clampHeadingLevel(level),
      title,
      ...(pageNumber != null ? { pageNumber } : {}),
    });
  }
  return result;
}
