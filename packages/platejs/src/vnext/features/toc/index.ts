import {
  definePlugin,
  type ElementNode,
  type NodeKey,
  type Path,
  pluginNodeType,
} from '../../core';
import {
  buildFoldingRegions,
  extractOutline,
  type FoldController,
  type FoldRegionInfo,
  type FoldSnapshot,
  type FoldTarget,
  type HoistController,
  type HoistState,
} from '../../outline';

type TocPageBlockLocation = Readonly<{
  displayPageNumber: number | null;
  endDisplayPageNumber: number | null;
  endPageIndex: number;
  pageIndex: number;
  sectionIndex: number;
  sectionPageIndex: number;
}>;

type TocLayoutIntrospector = Readonly<{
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

export type HeadingLevel = 1 | 2 | 3 | 4 | 5 | 6;

export interface Heading {
  readonly depth: number;
  readonly id: string;
  readonly key: string;
  readonly level: HeadingLevel;
  readonly pageNumber?: number;
  readonly path: Path;
  readonly title: string;
  readonly type: string;
}

export interface TocElement extends ElementNode {
  readonly type: 'toc';
}

export interface BaseTocPluginOptions {
  readonly component?: unknown;
  readonly [key: string]: unknown;
}

export type BaseTocPluginState = Readonly<{
  autoUnfoldOnSelection: boolean;
  layoutIntrospector: TocLayoutIntrospector | null;
}>;

function clampHeadingLevel(raw: number): HeadingLevel {
  if (raw <= 1) return 1;
  if (raw === 2) return 2;
  if (raw === 3) return 3;
  if (raw === 4) return 4;
  if (raw === 5) return 5;
  return 6;
}

const EMPTY_FOLD_SNAPSHOT: FoldSnapshot = Object.freeze({
  collapsedIntervals: Object.freeze([]),
  regions: buildFoldingRegions([]),
  version: 0,
});

const ROOT_HOIST_STATE: HoistState = Object.freeze({
  breadcrumbs: Object.freeze([]),
  invalidationReason: null,
  lens: null,
  nearestValidAncestorId: null,
  status: 'root',
  targetId: null,
});

const NOOP_UNSUBSCRIBE = () => {};

function createNoopFoldController(): FoldController {
  return Object.freeze({
    deserialize: () => false,
    destroy: () => {},
    fold: () => false,
    foldAll: () => false,
    getRegionFor: () => null,
    getRegions: () => EMPTY_FOLD_SNAPSHOT.regions,
    isCollapsed: () => false,
    reveal: () => false,
    revealRange: () => false,
    root: 'main',
    serialize: () => [],
    snapshot: () => EMPTY_FOLD_SNAPSHOT,
    subscribe: () => NOOP_UNSUBSCRIBE,
    toggle: () => false,
    unfold: () => false,
    unfoldAll: () => false,
  });
}

function createNoopHoistController(): HoistController {
  return Object.freeze({
    destroy: () => {},
    fallbackToAncestor: () => false,
    snapshot: () => ROOT_HOIST_STATE,
    subscribe: () => NOOP_UNSUBSCRIBE,
    zoomOut: () => false,
    zoomRoot: () => {},
    zoomTo: () => false,
  });
}

const defaultTocOptions: BaseTocPluginOptions = {};

export const BaseTocPlugin = definePlugin({
  __nodeType: pluginNodeType<TocElement>(),
  api: ({ editor, state }) => {
    const foldCtrl = createNoopFoldController();
    const hoistCtrl = createNoopHoistController();

    const getHeadings = (): readonly Heading[] =>
      extractOutline(editor.read.children()).map((item, idx) => {
        const level = clampHeadingLevel(item.level);
        const nodeKey = editor.read.key(item.path);
        const key = nodeKey !== null ? String(nodeKey) : `heading-${idx}`;
        return {
          depth: level,
          id: `heading-${idx}`,
          key,
          level,
          path: item.path,
          title: item.text,
          type: `h${level}`,
        };
      });

    return {
      foldController: (): FoldController => foldCtrl,
      foldRegion: (target: FoldTarget): FoldRegionInfo | null =>
        foldCtrl.getRegionFor(target),
      foldSnapshot: (): FoldSnapshot | null => foldCtrl.snapshot(),
      getHeadings,
      headings: getHeadings,
      hoist: (target: NodeKey | string): boolean =>
        hoistCtrl.zoomTo(String(target)),
      hoistController: (): HoistController => hoistCtrl,
      pageOfHeading: (
        key: NodeKey | string,
        introspector?: TocLayoutIntrospector | null
      ): TocPageBlockLocation | null => {
        const resolved =
          introspector === undefined
            ? state.get('layoutIntrospector')
            : introspector;
        return resolved ? resolved.getPageOfBlock(String(key)) : null;
      },
      toggleFold: (target: FoldTarget): boolean => foldCtrl.toggle(target),
      unhoist: (): void => {
        hoistCtrl.zoomRoot();
      },
    };
  },
  commands: () => ({
    insert: (
      _properties?: Readonly<Record<string, unknown>>,
      _options?: Readonly<Record<string, unknown>>
    ): boolean => false,
    upsert: (
      _properties?: Readonly<Record<string, unknown>>,
      _options?: Readonly<Record<string, unknown>>
    ): boolean => false,
  }),
  key: 'toc',
  node: { type: 'toc', void: true },
  options: defaultTocOptions,
  stateFields: (): BaseTocPluginState => ({
    autoUnfoldOnSelection: true,
    layoutIntrospector: null,
  }),
});
