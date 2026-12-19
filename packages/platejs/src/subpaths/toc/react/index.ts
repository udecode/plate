import React, {
  type HTMLAttributes,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import {
  type AnyPluginHandle,
  type CapabilitySlot,
  type CommitAdmission,
  type CommitDraft,
  definePlugin,
  type Descendant,
  type DocumentValue,
  type Editor,
  type EditorLensPort,
  getPlainText,
  HOOK_BEFORE_COMMIT,
  HOOK_PROJECT_READ,
  isElementNode,
  isSafeObjectKey,
  type NodeKey,
  type Path,
  type Range,
  type ReadView,
  type RootScope,
  SelectionApi,
} from '../../../core';
import { BaseDetailsPlugin } from '../../../features/details';
import {
  BaseTocPlugin,
  type Heading,
  type HeadingLevel,
} from '../../../features/toc';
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
import {
  useLayoutIntrospector,
  usePageLayout,
  usePageOfBlock,
} from '../../pagination/react';
import {
  createEditorView,
  EditorRoot,
  NavigationFeedbackPlugin,
  type ReactPluginConfigOptions,
  type ReactPluginHandle,
  toReactPlugin,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  useOptionalEditor,
} from '../../react';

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
        const nodeKey = editor.read.key(path, rootName);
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
    const key = editor.read.key([i]);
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

let nextHoistLensUid = 1;

function createTocHoistLens(
  editor: Editor,
  targetId: string,
  readOnly: boolean
): EditorLensPort & {
  readonly capabilityId?: symbol;
  readonly checkWrite: (draft: CommitDraft) => CommitAdmission;
  readonly plugin?: AnyPluginHandle;
  readonly projectValue: (value: DocumentValue) => DocumentValue;
} {
  const uid = nextHoistLensUid;
  nextHoistLensUid += 1;
  const lensName = `toc:hoist:${targetId}`;

  const projectChildren = (
    blocks: readonly Descendant[]
  ): readonly Descendant[] => {
    const bounds = resolveHoistSectionBounds(editor, blocks, targetId);
    if (!bounds) return [];
    return blocks.slice(bounds[0], bounds[1] + 1);
  };

  const projectValue = (value: DocumentValue): DocumentValue => {
    const nextChildren = projectChildren(value.children);
    let nextRoots: Record<string, readonly Descendant[]> | undefined;
    if (value.roots) {
      nextRoots = Object.create(null) as Record<string, readonly Descendant[]>;
      for (const key of Object.keys(value.roots)) {
        if (!isSafeObjectKey(key) || !Object.hasOwn(value.roots, key)) continue;
        nextRoots[key] = value.roots[key];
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
      readOnly &&
      !draft.steps.every((step) => step.kind === 'setSelection')
    ) {
      return { allow: false, reason: `lens-read-only:${lensName}` };
    }
    return { allow: true };
  };

  const capability: CapabilitySlot<Record<string, never>> = {
    createSessionState: () => ({
      beforeCommit: readOnly ? checkWrite : undefined,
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
    hookMask: HOOK_PROJECT_READ | (readOnly ? HOOK_BEFORE_COMMIT : 0),
    id: Symbol(`platejs.vnext.toc.hoist.${uid}`),
    priority: 25,
  };

  const plugin = definePlugin({
    capabilities: [capability],
    key: `lens:${lensName}:${uid}`,
  });

  return {
    capabilityId: capability.id,
    checkWrite,
    name: lensName,
    plugin,
    projectValue,
    readOnly,
  };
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

/** Options for `useTocActiveHeading`. */
export type TocActiveHeadingOptions = Readonly<{
  editor?: Editor | RootScope;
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
export interface TocReactPluginConfigOptions extends ReactPluginConfigOptions {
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
  const toc = editor.plugin(BaseTocPlugin);
  const fromState = toc.installed
    ? ((
        toc.state.get() as Readonly<{
          readonly renderFoldPlaceholder?: TocFoldPlaceholderRenderer | null;
        }>
      ).renderFoldPlaceholder ?? null)
    : null;
  const fromOptions = toc.installed
    ? ((
        toc.options as Readonly<{
          readonly initialState?: Readonly<{
            readonly renderFoldPlaceholder?: TocFoldPlaceholderRenderer | null;
          }>;
        }>
      ).initialState?.renderFoldPlaceholder ?? null)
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
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const hoistState = useTocHoistState();
  const targetId = hoistState?.status === 'active' ? hoistState.targetId : null;

  const surfaceEditor = useMemo(() => {
    if (!targetId) return null;
    const lens = createTocHoistLens(editor, targetId, readOnly);
    return createEditorView(editor, { lens, readOnly });
  }, [editor, readOnly, targetId]);

  const liveSurfaceRef = useRef<ReturnType<typeof createEditorView> | null>(
    null
  );
  useEffect(() => {
    if (!surfaceEditor) return undefined;
    liveSurfaceRef.current = surfaceEditor;
    return () => {
      if (liveSurfaceRef.current === surfaceEditor) {
        liveSurfaceRef.current = null;
      }
      queueMicrotask(() => {
        if (liveSurfaceRef.current !== surfaceEditor) {
          surfaceEditor.destroy();
        }
      });
    };
  }, [surfaceEditor]);

  if (!surfaceEditor) {
    return children ?? null;
  }

  return React.createElement(
    EditorRoot,
    {
      editor: surfaceEditor,
      readOnly,
    },
    children
  );
}

const ReactTocBase = BaseTocPlugin.extend({
  api: ({ editor }) => {
    const getHeadings = (): readonly Heading[] =>
      collectTocHeadings(editor, editor.read.children());
    return {
      getHeadings,
      headings: getHeadings,
    };
  },
  decorate: {
    observe: ({
      editor,
      refresh,
    }: {
      readonly editor: Editor;
      readonly refresh: (opts?: unknown) => void;
    }) => {
      const toc = editor.plugin(BaseTocPlugin);
      if (!toc.installed) return () => {};
      const foldCtrl = toc.api.foldController();
      const unsubFold = foldCtrl.subscribe(() => {
        refresh({ nodeKeys: 'all' });
      });

      // Auto-unfold collapsed heading sections when Find activates a match inside them.
      let unsubFind: (() => void) | undefined;
      try {
        const findEntry = editor.kit.pluginsByKey.get('find');
        const findPlugin = findEntry
          ? (editor.plugin(findEntry.handle) as {
              readonly installed?: boolean;
              readonly state?: {
                readonly get: (k: string) => unknown;
                readonly subscribe: (fn: () => void) => () => void;
              };
            })
          : null;
        if (findPlugin?.installed && findPlugin.state) {
          let lastMatchKey = '';
          const revealActiveFindMatch = () => {
            const match = findPlugin.state?.get('activeMatch') as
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
            const matchRoot = SelectionApi.root(match.range);
            if (matchRoot && matchRoot !== 'main') return;
            foldCtrl.revealRange(match.range);
            const hoistSnap = toc.api.hoistController().snapshot();
            if (hoistSnap.status === 'active' && hoistSnap.targetId) {
              const bounds = resolveHoistSectionBounds(
                editor,
                editor.read.children(),
                hoistSnap.targetId
              );
              const idx = match.range.anchor.path[0];
              if (
                bounds &&
                typeof idx === 'number' &&
                (idx < bounds[0] || idx > bounds[1])
              ) {
                toc.api.unhoist();
              }
            }
          };
          revealActiveFindMatch();
          unsubFind = findPlugin.state.subscribe(revealActiveFindMatch);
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
      const toc = editor.plugin(BaseTocPlugin);
      if (!toc.installed) return EMPTY_DECORATIONS;
      const snap = toc.api.foldSnapshot();
      if (!snap || snap.collapsedIntervals.length === 0) {
        return EMPTY_DECORATIONS;
      }
      const blockIdx = entry[1][0];
      const interval = snap.collapsedIntervals.find(
        (iv) => iv.startIndex === blockIdx
      );
      if (!interval) return EMPTY_DECORATIONS;

      const foldCtrl = toc.api.foldController();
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
          from: [interval.startIndex],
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
          to: [interval.endIndex],
        },
      ];
    },
    static: false,
  },
  slots: {
    wrapRoot: TocHoistLensView,
  },
  read: ({ editor }) => {
    const getHeadings = (): readonly Heading[] =>
      collectTocHeadings(editor, editor.read.children());
    return {
      getHeadings,
      headings: getHeadings,
    };
  },
});

/** Typed plugin handle for the React table-of-contents plugin. */
export type TocReactPluginHandle = Omit<
  ReactPluginHandle<typeof ReactTocBase>,
  'configure'
> & {
  readonly __nodeType?: (typeof ReactTocBase)['__nodeType'];
  readonly base: typeof ReactTocBase;
  readonly configure: (
    config: TocReactPluginConfigOptions
  ) => ReturnType<ReactPluginHandle<typeof ReactTocBase>['configure']>;
  readonly defaultOptions: (typeof ReactTocBase)['defaultOptions'];
  readonly extend: ReactPluginHandle<typeof ReactTocBase>['extend'];
  readonly key: (typeof ReactTocBase)['key'];
  readonly name: (typeof ReactTocBase)['key'];
  readonly of: (typeof ReactTocBase)['of'];
  readonly spec: (typeof ReactTocBase)['spec'];
};

/** React plugin for document outlines, heading folding, and section hoisting. */
export const TocPlugin: TocReactPluginHandle = toReactPlugin(ReactTocBase);

function isFullEditor(target: Editor | RootScope): target is Editor {
  return 'read' in target;
}

/** Scrolls to and focuses a target heading in the editor. */
export function navigateToTocHeading(
  editor: Editor | RootScope,
  target: Heading | NodeKey | string,
  options?: TocNavigationOptions
): boolean {
  if (!isFullEditor(editor)) return false;
  const key =
    typeof target === 'object' && target !== null ? target.key : target;

  let revealed = false;
  const toc = editor.plugin(BaseTocPlugin);
  if (toc.installed) {
    if (toc.api.foldController().reveal(key)) {
      revealed = true;
    }
    const hoistSnap = toc.api.hoistController().snapshot();
    if (hoistSnap.status === 'active' && hoistSnap.targetId) {
      const targetEntry = editor.read.nodes.get(key);
      const bounds = resolveHoistSectionBounds(
        editor,
        editor.read.children(),
        hoistSnap.targetId
      );
      if (
        targetEntry &&
        bounds &&
        (targetEntry[1][0] < bounds[0] || targetEntry[1][0] > bounds[1])
      ) {
        toc.api.unhoist();
        revealed = true;
      }
    }
  }

  const entry = editor.read.nodes.get(key);
  if (!entry) return false;

  const details = editor.plugin(BaseDetailsPlugin);
  if (details.installed && details.api.reveal(entry[1])) {
    revealed = true;
  }

  if (
    typeof editor.api.dom?.reveal === 'function' &&
    editor.api.dom.reveal(entry[1], { scroll: false })
  ) {
    revealed = true;
  }

  const performNavigate = () => {
    const liveEntry = editor.read.nodes.get(key);
    if (!liveEntry) return;
    if (
      options?.scroll !== false &&
      typeof editor.api.dom?.scrollIntoView === 'function'
    ) {
      const requestedBehavior = options?.behavior ?? 'smooth';
      const prefersReducedMotion =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const behavior: ScrollBehavior =
        requestedBehavior === 'smooth' && prefersReducedMotion
          ? 'instant'
          : requestedBehavior;
      editor.api.dom.scrollIntoView(liveEntry[1], {
        behavior,
        block: 'start',
        scrollMargin: { top: options?.topOffset ?? 80 },
        scrollMode: 'always',
      });
    }
    if (options?.flashAttributes !== null) {
      const nav = editor.plugin(NavigationFeedbackPlugin);
      if (nav.installed && typeof nav.api?.flashTarget === 'function') {
        nav.api.flashTarget({
          ...(options?.flashAttributes !== undefined
            ? {
                attributes: options.flashAttributes,
              }
            : {}),
          key,
          path: liveEntry[1],
        });
      }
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
  editor?: Editor | RootScope
): readonly Heading[] {
  const contextEditor = useOptionalEditor();
  const rootScope = editor && !isFullEditor(editor) ? editor : null;
  const resolvedEditor =
    editor && isFullEditor(editor) ? editor : contextEditor;
  const selector = useCallback(
    (ed: Editor): readonly Heading[] => {
      const target = resolvedEditor ?? ed;
      const blocks = rootScope ? rootScope.children() : target.read.children();
      return collectTocHeadings(target, blocks, rootScope?.name);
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
  const activeKey = pinnedKey ?? list[0]?.key ?? null;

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
  const toc = editor.plugin(BaseTocPlugin);
  const { installed } = toc;

  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      installed && typeof toc.api.foldController === 'function'
        ? toc.api.foldController().subscribe(onStoreChange)
        : NOOP_SUBSCRIBE(),
    [installed, toc]
  );

  const getSnapshot = useCallback(
    (): FoldSnapshot | null =>
      installed && typeof toc.api.foldController === 'function'
        ? toc.api.foldController().snapshot()
        : null,
    [installed, toc]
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
  usePageLayout(editableRef);
  const introspector = useLayoutIntrospector(editableRef);
  const fromPagination = usePageOfBlock(key, editableRef);
  if (!key) return null;
  const toc = editor.plugin(BaseTocPlugin);
  if (toc.installed && typeof toc.api.pageOfHeading === 'function') {
    const resolved = introspector
      ? toc.api.pageOfHeading(key, introspector)
      : toc.api.pageOfHeading(key);
    if (resolved) return resolved;
  }
  if (fromPagination) return fromPagination;
  if (introspector) {
    const direct = introspector.getPageOfBlock(String(key));
    if (direct) return direct;
    const entry = editor.read.nodes.get(key);
    const topIdx = entry?.[1][0];
    if (topIdx !== undefined) {
      const topKey = editor.read.key([topIdx]);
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
  const toc = editor.plugin(BaseTocPlugin);
  const { installed } = toc;

  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      installed && typeof toc.api.hoistController === 'function'
        ? toc.api.hoistController().subscribe(onStoreChange)
        : NOOP_SUBSCRIBE(),
    [installed, toc]
  );

  const getSnapshot = useCallback(
    (): HoistState | null =>
      installed && typeof toc.api.hoistController === 'function'
        ? toc.api.hoistController().snapshot()
        : null,
    [installed, toc]
  );

  return useSyncExternalStore(subscribe, getSnapshot, GET_NULL);
}
