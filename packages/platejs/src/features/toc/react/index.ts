import React, {
  type HTMLAttributes,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useState,
  useSyncExternalStore,
} from 'react';

import {
  decorationFacet,
  type Descendant,
  type Editor,
  getPlainText,
  getPluginStore,
  hasPlugin,
  isElementNode,
  type NodeKey,
  type Path,
  type PluginHandle,
  pluginOptions,
  provide,
  type Range,
  selectionRoot,
  slotFacet,
  childrenGet,
  nodeKey as plateNodeKey,
  nodesGet,
  resolveDOMNode,
  revealEditorTarget,
  scrollEditorIntoView,
} from '../../../core';
import { detailsReveal } from '../../../features/details';
import {
  TocPlugin as CoreTocPlugin,
  type Heading,
  type HeadingLevel,
  tocFoldController,
  tocFoldSnapshot,
  tocHeadings,
  tocHoistController,
  tocHoistState,
  tocPageOfHeading,
  tocUnhoist,
} from '../../../features/toc';
import { outlineOwners } from '../../../features/toc/outline-owners';
import type {
  FoldController,
  FoldRegionInfo,
  FoldSnapshot,
  HoistState,
} from '../../../outline';
import type {
  LayoutIntrospector,
  PageBlockLocation,
} from '../../../pagination';
import { runtimeDecoratorOps } from '../../../react/plate-view-shared';
import {
  EditorRoot,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  useOptionalEditor,
} from '../../../react/primitives';
import { withReactExtensions } from '../../../react/react-facets';
import {
  navigationFeedbackFlashTarget,
  NavigationFeedbackPlugin,
} from '../../../subpaths/navigation/react/feedback';
import {
  usePaginationBlockLocation,
  usePaginationLayoutIntrospector,
  usePaginationLayoutSnapshot,
} from '../../../subpaths/pagination/react/pagination-layout.internal';

const NOOP_SUBSCRIBE = () => () => {};
const GET_NULL = () => null;
const EMPTY_DECORATIONS: readonly never[] = Object.freeze([]);

function clampHeadingLevel(raw: number): HeadingLevel {
  if (raw <= 1) return 1;
  if (raw === 2) return 2;
  if (raw === 3) return 3;
  if (raw === 4) return 4;
  if (raw === 5) return 5;
  return 6;
}

function headingLevelOfBlock(block: Descendant): number | null {
  if (!isElementNode(block)) return null;
  if (/^h[1-6]$/.test(block.type)) return Number(block.type.slice(1));
  if (block.type === 'heading') {
    const raw = Number((block as Readonly<Record<string, unknown>>).level);
    return Number.isFinite(raw) ? clampHeadingLevel(raw) : 1;
  }
  if (block.type === 'summary' || block.type === 'detailsSummary') {
    const raw = (block as Readonly<Record<string, unknown>>).level;
    if (
      typeof raw === 'number' &&
      Number.isFinite(raw) &&
      raw >= 1 &&
      raw <= 6
    ) {
      return clampHeadingLevel(raw);
    }
  }
  return null;
}

function collectTocHeadings(
  editor: Editor,
  blocks: readonly Descendant[],
  rootName?: string
): readonly Heading[] {
  const headings: Heading[] = [];
  const walk = (list: readonly Descendant[], prefix: Path) => {
    for (let i = 0; i < list.length; i += 1) {
      const node = list[i];
      if (!node || !isElementNode(node)) continue;
      const path: Path = [...prefix, i];
      const rawLevel = headingLevelOfBlock(node);
      if (rawLevel !== null) {
        const level = clampHeadingLevel(rawLevel);
        const idx = headings.length;
        const nodeKey = plateNodeKey(editor, path, rootName);
        const key = nodeKey !== null ? String(nodeKey) : `heading-${idx}`;
        headings.push({
          depth: level,
          id: `heading-${idx}`,
          key,
          level,
          path,
          title: getPlainText([node]),
          type: `h${level}`,
        });
      } else {
        walk(node.children, path);
      }
    }
  };
  walk(blocks, []);
  return headings;
}

function resolveHoistSectionBounds(
  editor: Editor,
  blocks: readonly Descendant[],
  targetId: string
): readonly [number, number] | null {
  let startIdx = -1;
  for (let i = 0; i < blocks.length; i += 1) {
    const blk = blocks[i];
    if (
      isElementNode(blk) &&
      typeof blk.id === 'string' &&
      blk.id === targetId
    ) {
      startIdx = i;
      break;
    }
    const key = plateNodeKey(editor, [i]);
    if (key !== null && String(key) === targetId) {
      startIdx = i;
      break;
    }
  }
  if (startIdx < 0) return null;
  const startLevel = headingLevelOfBlock(blocks[startIdx]);
  if (startLevel === null) {
    return [startIdx, startIdx];
  }
  let endIdx = blocks.length - 1;
  for (let i = startIdx + 1; i < blocks.length; i += 1) {
    const lvl = headingLevelOfBlock(blocks[i]);
    if (lvl !== null && lvl <= startLevel) {
      endIdx = i - 1;
      break;
    }
  }
  return [startIdx, endIdx];
}

/** Renderer for a collapsed heading section's block-replace placeholder widget. */
export type TocFoldPlaceholderRenderer = (
  region: FoldRegionInfo,
  controller: FoldController
) => ReactNode;

/** Options for `navigateToTocHeading`. */
export type TocNavigationOptions = Readonly<{
  behavior?: ScrollBehavior;
  flashAttributes?: Readonly<Record<string, unknown>> | null;
  scroll?: boolean;
  topOffset?: number;
}>;

type RootScopeLike = Readonly<{
  readonly children: () => readonly Descendant[];
  readonly name?: string;
}>;

/** Options for `useTocActiveHeading`. */
export type TocActiveHeadingOptions = Readonly<{
  editor?: Editor | RootScopeLike;
  enabled?: boolean;
  flashAttributes?: Readonly<Record<string, unknown>> | null;
  scrollContainer?: HTMLElement | RefObject<HTMLElement | null> | null;
  topOffset?: number;
}>;

/** Return value of `useTocActiveHeading`. */
export type TocActiveHeadingResult = Readonly<{
  activeKey: string | null;
  navigate: (key: NodeKey | string, options?: TocNavigationOptions) => boolean;
}>;

/** Props for the table-of-contents hoisted section lens view. */
export interface TocHoistLensViewProps extends HTMLAttributes<HTMLDivElement> {
  readonly editableRef?: RefObject<HTMLDivElement | null>;
}

/** Configuration options for the React table-of-contents plugin. */
export interface TocReactPluginConfigOptions {
  readonly enabled?: boolean;
  readonly initialState?: Readonly<{
    autoUnfoldOnSelection?: boolean;
    layoutIntrospector?: LayoutIntrospector | null;
    renderFoldPlaceholder?: TocFoldPlaceholderRenderer | null;
    readonly [key: string]: unknown;
  }>;
}

function TocFoldPlaceholderHost({
  controller,
  editor,
  region,
}: {
  readonly controller: FoldController;
  readonly editor: Editor;
  readonly region: FoldRegionInfo;
}): ReactNode {
  const tocStore = getPluginStore<
    Readonly<{
      readonly renderFoldPlaceholder?: TocFoldPlaceholderRenderer | null;
    }>
  >(editor, CoreTocPlugin);
  useSyncExternalStore(
    tocStore.subscribe,
    tocStore.snapshot,
    tocStore.snapshot
  );
  const installed = hasPlugin(editor, CoreTocPlugin);
  const fromState = installed
    ? (tocStore.get().renderFoldPlaceholder ?? null)
    : null;
  const fromOptions = installed
    ? (pluginOptions<{
        readonly initialState?: Readonly<{
          readonly renderFoldPlaceholder?: TocFoldPlaceholderRenderer | null;
        }>;
      }>(editor, CoreTocPlugin)?.initialState?.renderFoldPlaceholder ?? null)
    : null;
  const renderPlaceholder = fromState ?? fromOptions;
  return renderPlaceholder ? renderPlaceholder(region, controller) : null;
}

/** Renders a focused lens view when a document heading section is hoisted. */
export function TocHoistLensView({
  children,
  className: _className,
  editableRef: _editableRef,
}: TocHoistLensViewProps): ReactNode {
  const host = useEditor();
  const readOnly = useEditorReadOnly();
  const hoistState = useTocHoistState();
  if (!hoistState?.lens) return children;
  return React.createElement(
    EditorRoot,
    { editor: host, readOnly, nested: true, lens: hoistState.lens },
    React.createElement(SharedOutline, { host }, children)
  );
}

function SharedOutline({
  host,
  children,
}: {
  host: Editor;
  children?: ReactNode;
}) {
  outlineOwners.set(useEditor(), host);
  return children;
}

/** Typed plugin handle for the React table-of-contents plugin. */
export type TocReactPluginHandle = PluginHandle<TocReactPluginConfigOptions>;

/** React plugin for document outlines, heading folding, and section hoisting. */
export const TocPlugin: TocReactPluginHandle =
  /*#__PURE__*/
  withReactExtensions(CoreTocPlugin as unknown as TocReactPluginHandle, () => [
    provide(slotFacet, {
      component: runtimeDecoratorOps,
      name: 'runtimeDecorators',
      pluginKey: CoreTocPlugin.key,
    }),
    provide(decorationFacet, {
      decorate: {
        observe: ({
          editor,
          refresh,
        }: {
          readonly editor: Editor;
          readonly refresh: (opts?: unknown) => void;
        }) => {
          if (!hasPlugin(editor, 'toc')) return () => {};
          const foldCtrl = tocFoldController(editor);

          const unsubFold = foldCtrl.subscribe(() => {
            refresh({ nodeKeys: 'all' });
          });

          // Auto-unfold collapsed heading sections when Find activates a match inside them.
          let unsubFind: (() => void) | undefined;
          try {
            if (hasPlugin(editor, 'find')) {
              const findStore = getPluginStore<Record<string, unknown>>(
                editor,
                'find'
              );
              let lastMatchKey = '';
              const revealActiveFindMatch = () => {
                const match = findStore.get('activeMatch') as
                  | Readonly<{ id?: string; range?: Range }>
                  | null
                  | undefined;
                if (!match?.range) {
                  lastMatchKey = '';
                  return;
                }
                const nextKey = `${match.id ?? ''}:${match.range.anchor.path.join('.')}:${match.range.anchor.offset}:${match.range.focus.path.join('.')}:${match.range.focus.offset}`;
                if (nextKey === lastMatchKey) return;
                lastMatchKey = nextKey;
                const matchRoot = selectionRoot(match.range);
                if (matchRoot && matchRoot !== 'main') return;
                foldCtrl.revealRange(match.range);
                const hoistSnap = tocHoistController(editor).snapshot();
                if (hoistSnap.status === 'active' && hoistSnap.targetId) {
                  const bounds = resolveHoistSectionBounds(
                    editor,
                    childrenGet(editor),
                    hoistSnap.targetId
                  );
                  const idx = match.range.anchor.path[0];
                  if (
                    bounds &&
                    typeof idx === 'number' &&
                    (idx < bounds[0] || idx > bounds[1])
                  ) {
                    tocUnhoist(editor);
                  }
                }
              };
              revealActiveFindMatch();
              unsubFind = findStore.subscribe(revealActiveFindMatch);
            }
          } catch {
            // Find plugin not installed.
          }

          return () => {
            unsubFold();
            unsubFind?.();
          };
        },
        read: ({
          editor,
          entry,
        }: {
          readonly editor: Editor;
          readonly entry: readonly [Descendant, Path];
        }) => {
          if (entry[1].length !== 1) return EMPTY_DECORATIONS;

          if (!hasPlugin(editor, 'toc')) return EMPTY_DECORATIONS;
          const snap = tocFoldSnapshot(editor);
          if (!snap || snap.collapsedIntervals.length === 0) {
            return EMPTY_DECORATIONS;
          }
          const offset = outlineOwners.has(editor)
            ? (tocHoistState(editor).breadcrumbs.at(-1)?.path[0] ?? 0)
            : 0;
          const blockIdx = entry[1][0];
          const interval = snap.collapsedIntervals.find(
            (iv) => iv.startIndex === blockIdx + offset
          );
          if (!interval) return EMPTY_DECORATIONS;

          const foldCtrl = tocFoldController(editor);
          const hiding = snap.regions.findHidingRegions(interval.startIndex);
          let ownerRegionIdx = -1;
          for (const rIdx of hiding) {
            if (snap.regions.isCollapsed(rIdx)) {
              ownerRegionIdx = rIdx;
              break;
            }
          }
          const ownerStartIdx =
            ownerRegionIdx !== -1
              ? snap.regions.getStartIndex(ownerRegionIdx)
              : Math.max(0, interval.startIndex - 1);
          const regionInfo = foldCtrl.getRegionFor([ownerStartIdx]);

          return [
            {
              attributes: { 'data-editor-outline-fold': 'true' },
              block: true,
              copyPolicy: 'model' as const,
              from: [blockIdx],
              key: `toc-fold:${interval.startIndex}:${interval.endIndex}:${snap.version}`,
              kind: 'replace' as const,
              render: () =>
                regionInfo
                  ? React.createElement(TocFoldPlaceholderHost, {
                      controller: foldCtrl,
                      editor,
                      region: regionInfo,
                    })
                  : null,
              to: [interval.endIndex - offset],
            },
          ];
        },
        static: false,
      },
      pluginKey: CoreTocPlugin.key,
    }),
  ]);

function isFullEditor(target: Editor | RootScopeLike): target is Editor {
  return '~state' in target;
}

/** Scrolls to and focuses a target heading in the editor. */
export function navigateToTocHeading(
  editor: Editor | RootScopeLike,
  target: Heading | NodeKey | string,
  options?: TocNavigationOptions
): boolean {
  if (!isFullEditor(editor)) return false;
  const key =
    typeof target === 'object' && target !== null ? target.key : target;

  let revealed = false;
  if (hasPlugin(editor, 'toc')) {
    if (tocFoldController(editor).reveal(key)) {
      revealed = true;
    }
    const hoistSnap = tocHoistController(editor).snapshot();
    if (hoistSnap.status === 'active' && hoistSnap.targetId) {
      const targetEntry = nodesGet(editor, key);
      const bounds = resolveHoistSectionBounds(
        editor,
        childrenGet(editor),
        hoistSnap.targetId
      );
      if (
        targetEntry &&
        bounds &&
        (targetEntry[1][0] < bounds[0] || targetEntry[1][0] > bounds[1])
      ) {
        tocUnhoist(editor);
        revealed = true;
      }
    }
  }

  const entry = nodesGet(editor, key);
  if (!entry) return false;

  if (hasPlugin(editor, 'details') && detailsReveal(editor, entry[1])) {
    revealed = true;
  }

  if (revealEditorTarget(editor, entry[1], { scroll: false })) {
    revealed = true;
  }

  const performNavigate = () => {
    const liveEntry = nodesGet(editor, key);
    if (!liveEntry) return;
    if (options?.scroll !== false) {
      const requestedBehavior = options?.behavior ?? 'smooth';
      const prefersReducedMotion =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const behavior: ScrollBehavior =
        requestedBehavior === 'smooth' && prefersReducedMotion
          ? 'instant'
          : requestedBehavior;
      scrollEditorIntoView(editor, liveEntry[1], {
        behavior,
        block: 'start',
        scrollMargin: { top: options?.topOffset ?? 80 },
        scrollMode: 'always',
      });
    }
    if (
      options?.flashAttributes !== null &&
      hasPlugin(editor, NavigationFeedbackPlugin)
    ) {
      navigationFeedbackFlashTarget(editor, {
        ...(options?.flashAttributes !== undefined
          ? {
              attributes: options.flashAttributes,
            }
          : {}),
        key,
        path: liveEntry[1],
      });
    }
  };

  if (revealed && typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(performNavigate);
  } else {
    performNavigate();
  }
  return true;
}

/** Subscribes to the ordered list of headings in the editor or root scope. */
export function useTocHeadings(
  editor?: Editor | RootScopeLike
): readonly Heading[] {
  const contextEditor = useOptionalEditor();
  const rootScope = editor && !isFullEditor(editor) ? editor : null;
  const resolvedEditor =
    editor && isFullEditor(editor) ? editor : contextEditor;
  const selector = useCallback(
    (ed: Editor): readonly Heading[] => {
      const target = resolvedEditor ?? ed;
      const blocks = rootScope ? rootScope.children() : childrenGet(target);
      const all = collectTocHeadings(target, blocks, rootScope?.name);
      if (!hasPlugin(target, CoreTocPlugin) || rootScope) return all;
      const byKey = new Map(all.map((h) => [h.key, h]));
      const customHeadings = tocHeadings(target);
      return customHeadings.flatMap(
        (h: Pick<Heading, 'key' | 'level' | 'title'>) => {
          const heading = byKey.get(h.key);
          return heading ? [{ ...heading, ...h }] : [];
        }
      );
    },
    [resolvedEditor, rootScope]
  );

  return useEditorSelector(selector);
}

/** Tracks the currently active heading in the viewport and active outline state. */
export function useTocActiveHeading(
  headings?: ReadonlyArray<Pick<Heading, 'key'>>,
  options?: TocActiveHeadingOptions
): TocActiveHeadingResult {
  const contextEditor = useOptionalEditor();
  const resolvedEditor = options?.editor ?? contextEditor;
  const fallbackHeadings = useTocHeadings(resolvedEditor ?? undefined);
  const list = headings ?? fallbackHeadings;
  const [pinnedKey, setPinnedKey] = useState<string | null>(null);
  const [visibleKey, setVisibleKey] = useState<string | null>(null);
  const activeKey = pinnedKey ?? visibleKey ?? list[0]?.key ?? null;
  const container = options?.scrollContainer;
  const offset = options?.topOffset ?? 80;
  useEffect(() => {
    if (
      !resolvedEditor ||
      !isFullEditor(resolvedEditor) ||
      options?.enabled === false
    ) {
      return undefined;
    }
    const host =
      container && 'current' in container ? container.current : container;
    const measure = () => {
      const limit = (host?.getBoundingClientRect().top ?? 0) + offset;
      let active = null;
      for (const { key } of list) {
        const node = nodesGet(resolvedEditor, key)?.[0];
        const element = node && resolveDOMNode(resolvedEditor, node);
        if (!element || element.closest('[hidden]')) continue;
        const rect = element.getBoundingClientRect();
        if (!rect.height) continue;
        if (!active || rect.top <= limit) active = key;
        if (rect.top > limit) break;
      }
      setVisibleKey(active);
    };
    const reset = () => {
      setPinnedKey(null);
      measure();
    };
    measure();
    window.addEventListener('scroll', measure, true);
    window.addEventListener('resize', measure);
    window.addEventListener('wheel', reset, { capture: true, passive: true });
    window.addEventListener('touchmove', reset, {
      capture: true,
      passive: true,
    });
    return () => {
      window.removeEventListener('scroll', measure, true);
      window.removeEventListener('resize', measure);
      window.removeEventListener('wheel', reset, true);
      window.removeEventListener('touchmove', reset, true);
    };
  }, [resolvedEditor, options?.enabled, container, offset, list]);

  const navigate = useCallback(
    (key: NodeKey | string, navOptions?: TocNavigationOptions): boolean => {
      const nextKey = String(key);
      if (!resolvedEditor) return false;
      const accepted = navigateToTocHeading(resolvedEditor, key, {
        flashAttributes: options?.flashAttributes,
        topOffset: options?.topOffset,
        ...navOptions,
      });
      if (accepted) {
        setPinnedKey(nextKey);
      }
      return accepted;
    },
    [options?.flashAttributes, options?.topOffset, resolvedEditor]
  );

  return { activeKey, navigate };
}

/** Subscribes to the current heading fold state snapshot. */
export function useTocFoldSnapshot(): FoldSnapshot | null {
  const editor = useEditor();
  const installed = hasPlugin(editor, 'toc');

  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      installed
        ? tocFoldController(editor).subscribe(onStoreChange)
        : NOOP_SUBSCRIBE(),
    [editor, installed]
  );

  const getSnapshot = useCallback(
    (): FoldSnapshot | null =>
      installed ? tocFoldController(editor).snapshot() : null,
    [editor, installed]
  );

  return useSyncExternalStore(subscribe, getSnapshot, GET_NULL);
}

/** Resolves the paginated page location for a heading key. */
export function useTocHeadingPage(
  key: NodeKey | string | null | undefined,
  editableRef?: RefObject<HTMLElement | null>
): PageBlockLocation | null {
  const editor = useEditor();
  // Subscribe to pagination layout updates so TOC rows re-render when pages settle or shift.
  usePaginationLayoutSnapshot(editableRef);
  const introspector = usePaginationLayoutIntrospector(editableRef);
  const fromPagination = usePaginationBlockLocation(key, editableRef);
  if (!key) return null;
  if (hasPlugin(editor, 'toc')) {
    const resolved = introspector
      ? tocPageOfHeading(editor, key, introspector)
      : tocPageOfHeading(editor, key);
    if (resolved) return resolved;
  }
  if (fromPagination) return fromPagination;
  if (introspector) {
    const direct = introspector.getPageOfBlock(String(key));
    if (direct) return direct;
    const entry = nodesGet(editor, key);
    const topIdx = entry?.[1][0];
    if (topIdx !== undefined) {
      const topKey = plateNodeKey(editor, [topIdx]);
      if (topKey !== null) {
        return introspector.getPageOfBlock(String(topKey));
      }
    }
  }
  return null;
}

/** Subscribes to the active section hoist state. */
export function useTocHoistState(): HoistState | null {
  const editor = useEditor();
  const installed = hasPlugin(editor, 'toc');

  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      installed
        ? tocHoistController(editor).subscribe(onStoreChange)
        : NOOP_SUBSCRIBE(),
    [editor, installed]
  );

  const getSnapshot = useCallback(
    (): HoistState | null =>
      installed ? tocHoistController(editor).snapshot() : null,
    [editor, installed]
  );

  return useSyncExternalStore(subscribe, getSnapshot, GET_NULL);
}
