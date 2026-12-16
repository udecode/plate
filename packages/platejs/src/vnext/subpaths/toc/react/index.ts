import React, {
  type HTMLAttributes,
  type ReactElement,
  type ReactNode,
  type RefObject,
  useCallback,
  useState,
  useSyncExternalStore,
} from 'react';

import type { Editor, NodeKey, RootScope } from '../../../core';
import {
  BaseTocPlugin,
  type Heading,
  type HeadingLevel,
} from '../../../features/toc';
import {
  extractOutline,
  type FoldController,
  type FoldRegionInfo,
  type FoldSnapshot,
  type HoistState,
} from '../../../outline';
import type {
  LayoutIntrospector,
  PageBlockLocation,
} from '../../../pagination';
import {
  type ReactPluginConfigOptions,
  type ReactPluginHandle,
  toReactPlugin,
  useEditor,
  useEditorSelector,
  useOptionalEditor,
} from '../../react';

const NOOP_SUBSCRIBE = () => () => {};
const GET_NULL = () => null;

function clampHeadingLevel(raw: number): HeadingLevel {
  if (raw <= 1) return 1;
  if (raw === 2) return 2;
  if (raw === 3) return 3;
  if (raw === 4) return 4;
  if (raw === 5) return 5;
  return 6;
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

export interface TocHoistLensViewProps extends HTMLAttributes<HTMLDivElement> {
  readonly editableRef?: RefObject<HTMLDivElement | null>;
}

export interface TocReactPluginConfigOptions extends ReactPluginConfigOptions {
  readonly initialState?: Readonly<{
    autoUnfoldOnSelection?: boolean;
    layoutIntrospector?: LayoutIntrospector | null;
    renderFoldPlaceholder?: TocFoldPlaceholderRenderer | null;
    readonly [key: string]: unknown;
  }>;
}

export type TocReactPluginHandle = Omit<
  ReactPluginHandle<typeof BaseTocPlugin>,
  'configure'
> & {
  readonly __nodeType?: (typeof BaseTocPlugin)['__nodeType'];
  readonly base: typeof BaseTocPlugin;
  readonly configure: (
    config: TocReactPluginConfigOptions
  ) => ReturnType<ReactPluginHandle<typeof BaseTocPlugin>['configure']>;
  readonly defaultOptions: (typeof BaseTocPlugin)['defaultOptions'];
  readonly extend: ReactPluginHandle<typeof BaseTocPlugin>['extend'];
  readonly key: (typeof BaseTocPlugin)['key'];
  readonly name: (typeof BaseTocPlugin)['key'];
  readonly of: (typeof BaseTocPlugin)['of'];
  readonly spec: (typeof BaseTocPlugin)['spec'];
};

export const TocPlugin: TocReactPluginHandle = toReactPlugin(BaseTocPlugin);

export function TocHoistLensView({
  children,
  className,
  editableRef: _editableRef,
  ...props
}: TocHoistLensViewProps): ReactElement {
  return React.createElement(
    'div',
    { ...props, className, 'data-toc-hoist-lens': 'true' },
    children
  );
}

function isFullEditor(target: Editor | RootScope): target is Editor {
  return 'read' in target;
}

export function navigateToTocHeading(
  editor: Editor | RootScope,
  target: Heading | NodeKey | string,
  options?: TocNavigationOptions
): boolean {
  if (!isFullEditor(editor)) return false;
  const key =
    typeof target === 'object' && target !== null ? target.key : target;
  const entry = editor.read.nodes.get(key);
  if (!entry) return false;
  if (
    options?.scroll !== false &&
    typeof editor.api.dom?.scrollIntoView === 'function'
  ) {
    editor.api.dom.scrollIntoView(entry[1], {
      behavior: options?.behavior ?? 'smooth',
      block: 'start',
      scrollMargin: { top: options?.topOffset ?? 80 },
      scrollMode: 'always',
    });
  }
  return true;
}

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
      return extractOutline(blocks).map((item, idx) => {
        const level = clampHeadingLevel(item.level);
        const nodeKey = target.read.key(item.path, rootScope?.name);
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
    },
    [resolvedEditor, rootScope]
  );

  return useEditorSelector(selector);
}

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

export function useTocHeadingPage(
  key: NodeKey | string | null | undefined,
  _editableRef?: RefObject<HTMLElement | null>
): PageBlockLocation | null {
  const editor = useEditor();
  if (!key) return null;
  const toc = editor.plugin(BaseTocPlugin);
  if (!toc.installed) return null;
  if (typeof toc.api.pageOfHeading === 'function') {
    return toc.api.pageOfHeading(key);
  }
  return null;
}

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
