import React, {
  type HTMLAttributes,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
} from 'react';

import {
  allBlocks,
  contributionFacet,
  decorationFacet,
  type DecorationEntry,
  definePlugin,
  type Editor,
  elementOf,
  facet,
  getPluginStore,
  hasPlugin,
  type NodeKey,
  pluginOptions,
  point,
  type Point,
  provide,
  type Span,
  textOf,
  type ViewScope,
} from '../../../core';
import { selectionRoot } from '../../../core/tree-selection';
import { resolveDOMNode, scrollEditorIntoView } from '../../../dom';
import {
  TocPlugin as CoreTocPlugin,
  type FoldController,
  type FoldRegionInfo,
  type FoldSnapshot,
  type Heading,
  type HoistState,
  type TocLayoutIntrospector,
  type TocPageBlockLocation,
  tocFlashHeading,
  tocFoldController,
  tocFoldSnapshot,
  tocHeadings,
  tocHoistController,
  tocPageOfHeading,
  tocUnhoist,
} from '../../../features/toc';
import {
  getHeadingLevel,
  resolveTargetBlockIndex,
  topLevelBlocks,
} from '../../../features/toc/controllers';
import { outlineOwners } from '../../../features/toc/outline-owners';
import {
  ScopeContext,
  useEditor,
  useOptionalEditor,
  useScope,
} from '../../../react/context';
import { EditorRoot } from '../../../react/editor-root';
import { useEditorReadOnly, useEditorSelector } from '../../../react/selectors';

type Decoration =
  ReturnType<DecorationEntry['decorate']> extends Iterable<infer D> ? D : never;

const NOOP_SUBSCRIBE = () => () => {};
const GET_NULL = () => null;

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

/** Options for `useTocActiveHeading`. */
export type TocActiveHeadingOptions = Readonly<{
  editor?: Editor;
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
    layoutIntrospector?: TocLayoutIntrospector | null;
    renderFoldPlaceholder?: TocFoldPlaceholderRenderer | null;
    readonly [key: string]: unknown;
  }>;
}

/** Renders a focused lens view when a document heading section is hoisted. */
export function TocHoistLensView({
  children,
}: TocHoistLensViewProps): ReactNode {
  const hostScope = useScope();
  const host = hostScope.editor;
  const readOnly = useEditorReadOnly();
  const hoistState = useTocHoistState();
  if (!hoistState?.range) return children;
  return React.createElement(
    EditorRoot,
    { editor: host, nested: true, readOnly },
    React.createElement(SharedOutline, { host: hostScope }, children)
  );
}

function SharedOutline({
  children,
  host,
}: {
  children?: ReactNode;
  host: Editor | ViewScope;
}) {
  outlineOwners.set(useScope(), host);
  return children;
}

/** How often the options of a table of contents changed. A fold draws its placeholder again then. */
const placeholderVersions = new WeakMap<Editor, number>();
/** React plugin for document outlines, heading folding, and section hoisting. */
export const TocPlugin = definePlugin<TocReactPluginConfigOptions>({
  build: () => [
    provide(decorationFacet, {
      decorate: ({ editor, scope }) => {
        if (!hasPlugin(editor, 'toc')) return [];
        const snap = tocFoldSnapshot(scope ?? editor);
        if (!snap || snap.collapsedIntervals.length === 0) return [];
        const blocks = topLevelBlocks(editor);
        const decorations: Decoration[] = [];
        const placeholderVersion = placeholderVersions.get(editor) ?? 0;
        for (const interval of snap.collapsedIntervals) {
          const first = blocks[interval.startIndex];
          const last = blocks[interval.endIndex];
          if (!first || !last) continue;
          decorations.push({
            block: true,
            key: `toc-fold:${interval.startIndex}:${interval.endIndex}:${snap.version}:${placeholderVersion}`,
            kind: 'replace',
            range: {
              anchor: point(first.at, first.root),
              focus: point(last.end + 1, last.root, -1),
            },
          });
        }
        return decorations;
      },
      observe: ({ editor, refresh, scope }) => {
        if (!hasPlugin(editor, 'toc')) return NOOP_SUBSCRIBE();
        const view = scope ?? editor;
        const foldCtrl = tocFoldController(view);
        const tocStore = getPluginStore(editor, 'toc');
        const unsubFold = foldCtrl.subscribe(refresh);
        const unsubStore = tocStore.subscribe(() => {
          placeholderVersions.set(
            editor,
            (placeholderVersions.get(editor) ?? 0) + 1
          );
          refresh();
        });

        let unsubFind: (() => void) | undefined;
        if (hasPlugin(editor, 'find')) {
          const findStore = getPluginStore(editor, 'find');
          let lastMatchKey = '';
          const revealActiveFindMatch = () => {
            const match = findStore.get('activeMatch') as
              | Readonly<{ id?: string; range?: Span }>
              | null
              | undefined;
            if (!match?.range) {
              lastMatchKey = '';
              return;
            }
            const nextKey = `${match.id ?? ''}:${match.range.anchor.pos}:${match.range.focus.pos}`;
            if (nextKey === lastMatchKey) return;
            lastMatchKey = nextKey;
            const matchRoot = selectionRoot(match.range);
            if (matchRoot && matchRoot !== 'main') {
              return;
            }
            foldCtrl.revealRange(match.range);
            const hoistSnap = tocHoistController(view).snapshot();
            if (hoistSnap.status === 'active' && hoistSnap.range) {
              const { pos } = match.range.anchor;
              if (
                pos < hoistSnap.range.anchor.pos ||
                pos > hoistSnap.range.focus.pos
              ) {
                tocUnhoist(view);
              }
            }
          };
          revealActiveFindMatch();
          unsubFind = findStore.subscribe(revealActiveFindMatch);
        }

        return () => {
          unsubFold();
          unsubStore();
          unsubFind?.();
        };
      },
      pluginKey: CoreTocPlugin.key,
    }),
  ],
  key: CoreTocPlugin.key,
  requires: [CoreTocPlugin],
});

/** Scrolls to and focuses a target heading in the editor. */
export function navigateToTocHeading(
  view: Editor | ViewScope,
  target: Heading | NodeKey | string,
  options?: TocNavigationOptions
): boolean {
  const editor = 'editor' in view ? view.editor : view;
  const key = (
    typeof target === 'object' && target !== null ? target.key : target
  ) as NodeKey;

  let revealed = false;
  if (hasPlugin(editor, 'toc')) {
    if (tocFoldController(view).reveal(key)) revealed = true;
    const hoistSnap = tocHoistController(view).snapshot();
    if (hoistSnap.status === 'active' && hoistSnap.range) {
      const targetBlock = elementOf(editor, key);
      if (
        targetBlock &&
        (targetBlock.at < hoistSnap.range.anchor.pos ||
          targetBlock.at > hoistSnap.range.focus.pos)
      ) {
        tocUnhoist(view);
        revealed = true;
      }
    }
  }

  const block = elementOf(editor, key);
  if (!block) return false;

  for (const contrib of facet(editor, contributionFacet)) {
    if (
      contrib.id === 'dom.revealTarget' &&
      typeof contrib.value === 'function'
    ) {
      const fn = contrib.value as (
        ed: Editor | ViewScope,
        at: Point | NodeKey
      ) => boolean;
      if (fn(view, point(block.start, block.root))) revealed = true;
    }
  }

  const performNavigate = () => {
    const live = elementOf(editor, key);
    if (!live) return;
    if (options?.scroll !== false) {
      void scrollEditorIntoView(editor, point(live.start, live.root));
    }
    tocFlashHeading(editor, live.key, options?.flashAttributes);
  };

  if (revealed && typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(performNavigate);
  } else {
    performNavigate();
  }
  return true;
}

/** Subscribes to the ordered list of headings in the editor. */
export function useTocHeadings(
  editor?: Editor,
  root?: string
): readonly Heading[] {
  const contextEditor = useOptionalEditor();
  const resolvedEditor = editor ?? contextEditor;
  const targetRoot = root && root !== 'main' ? root : undefined;
  const selector = useCallback(
    (ed: Editor): readonly Heading[] => {
      const target = resolvedEditor ?? ed;
      const all: Heading[] = [];
      for (const block of allBlocks(target, targetRoot)) {
        const level = getHeadingLevel(block.node);
        if (level === null) continue;
        const idx = all.length;
        all.push({
          depth: level,
          id: `heading-${idx}`,
          key: block.key,
          level,
          pos: block.at,
          title: textOf(target, block.key),
          type: `h${level}`,
        });
      }
      if (!hasPlugin(target, CoreTocPlugin)) return all;
      const byKey = new Map(all.map((h) => [h.key, h]));
      return tocHeadings(
        target,
        targetRoot ? { root: targetRoot } : undefined
      ).flatMap((h) => {
        const heading = byKey.get(h.key);
        return heading ? [{ ...heading, ...h }] : [];
      });
    },
    [resolvedEditor, targetRoot]
  );

  return useEditorSelector(selector);
}

/** Tracks the currently active heading in the viewport and active outline state. */
export function useTocActiveHeading(
  headings?: ReadonlyArray<Pick<Heading, 'key'>>,
  options?: TocActiveHeadingOptions
): TocActiveHeadingResult {
  const contextScope = useContext(ScopeContext);
  const resolvedEditor = options?.editor ?? contextScope?.editor ?? null;
  const resolvedView: Editor | ViewScope | null =
    options?.editor ?? contextScope ?? null;
  const fallbackHeadings = useTocHeadings(resolvedEditor ?? undefined);
  const list = headings ?? fallbackHeadings;
  const [pinnedKey, setPinnedKey] = useState<string | null>(null);
  const [visibleKey, setVisibleKey] = useState<string | null>(null);
  const activeKey = pinnedKey ?? visibleKey ?? list[0]?.key ?? null;
  const container = options?.scrollContainer;
  const offset = options?.topOffset ?? 80;

  useEffect(() => {
    if (!resolvedEditor || options?.enabled === false) return undefined;
    const host =
      container && 'current' in container ? container.current : container;
    const measure = () => {
      const limit = (host?.getBoundingClientRect().top ?? 0) + offset;
      let active: string | null = null;
      for (const { key } of list) {
        const element = resolveDOMNode(resolvedEditor, key);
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
      if (!resolvedView) return false;
      const accepted = navigateToTocHeading(resolvedView, key, {
        flashAttributes: options?.flashAttributes,
        topOffset: options?.topOffset,
        ...navOptions,
      });
      if (accepted) setPinnedKey(nextKey);
      return accepted;
    },
    [options?.flashAttributes, options?.topOffset, resolvedView]
  );

  return { activeKey, navigate };
}

/** Subscribes to the current heading fold state snapshot. */
export function useTocFoldSnapshot(): FoldSnapshot | null {
  const scope = useScope();
  const installed = hasPlugin(scope.editor, 'toc');

  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      installed
        ? tocFoldController(scope).subscribe(onStoreChange)
        : NOOP_SUBSCRIBE(),
    [installed, scope]
  );

  const getSnapshot = useCallback(
    (): FoldSnapshot | null =>
      installed ? tocFoldController(scope).snapshot() : null,
    [installed, scope]
  );

  return useSyncExternalStore(subscribe, getSnapshot, GET_NULL);
}

/** Resolves the paginated page location for a heading key. */
export function useTocHeadingPage(
  key: NodeKey | string | null | undefined
): TocPageBlockLocation | null {
  const editor = useEditor();
  if (!key || !hasPlugin(editor, 'toc')) return null;
  return tocPageOfHeading(editor, key);
}

/** Subscribes to the active section hoist state. */
export function useTocHoistState(): HoistState | null {
  const scope = useScope();
  const installed = hasPlugin(scope.editor, 'toc');

  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      installed
        ? tocHoistController(scope).subscribe(onStoreChange)
        : NOOP_SUBSCRIBE(),
    [installed, scope]
  );

  const getSnapshot = useCallback(
    (): HoistState | null =>
      installed ? tocHoistController(scope).snapshot() : null,
    [installed, scope]
  );

  return useSyncExternalStore(subscribe, getSnapshot, GET_NULL);
}

export { pluginOptions, resolveTargetBlockIndex };
