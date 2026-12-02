'use client';

import {
  PaginationSurface,
  type PaginationRenderPageProps,
  usePageLayout as usePlitePageLayout,
  useTableRowPageBreak,
} from 'plitejs/pagination/react';
import React, {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useSyncExternalStore,
} from 'react';

import {
  type PageLayoutSnapshot,
  type PageSettings,
  type PageSettingsSource,
  pageSettingsCodec,
} from '..';
import { getViewPresentation, type RootKey } from '../../facade';
import {
  definePlugin,
  defineStateField,
  useEditableRef,
  useEditor,
  usePluginStore,
  useStateFieldValue,
  useViewStore,
  type WrapContentProps,
} from '../../react/core';

const DEFAULT_PAGE_GAP = 24;

const DEFAULT_PAGE_SETTINGS: PageSettings = Object.freeze({
  margins: 72,
  preset: 'letter',
});

/** Configurable defaults for `PaginationPlugin` via `.configure({ initialState })`. */
export type PaginationState = Readonly<{
  enabled: boolean;
  page: PageSettings;
  pageGap: number;
}>;

/** Per-view presentation overrides for `PaginationPlugin` (null falls back to `initialState`). */
export type PaginationViewState = {
  enabled: boolean | null;
  pageGap: number | null;
};

/** Props for `PaginationContent`, the `slots.wrapContent` wrapper of `PaginationPlugin`. */
export type PaginationContentProps = WrapContentProps &
  Readonly<{
    className?: string;
    /** Controlled override for paged vs pageless layout on this matched root (keeps `<Editable>` mounted). */
    enabled?: boolean;
    /** Select which top-level roots mount `<PaginationSurface>`. Defaults to `root === 'main'`. */
    matchRoot?: (root: RootKey) => boolean;
    page?: PageSettingsSource;
    renderFooter?: (props: PaginationRenderPageProps) => React.ReactNode;
    renderHeader?: (props: PaginationRenderPageProps) => React.ReactNode;
    renderPage?: (props: PaginationRenderPageProps) => React.ReactNode;
    style?: React.CSSProperties;
  }>;

/**
 * Canonical persisted page settings field (`preset`, `margins`), shared across
 * sync peers and tracked by undo/redo history. `null` falls back to
 * `PaginationPlugin`'s configured `initialState.page`.
 */
const paginationPageField = defineStateField<PageSettings | null>({
  collab: 'shared',
  history: 'push',
  initial: () => null,
  key: 'layout.page',
  persist: {
    decode: (value) =>
      value === null ? null : pageSettingsCodec.decode(value),
    encode: (value) =>
      value === null ? null : pageSettingsCodec.encode(value),
    version: 1,
  },
});

// Track mounted primary editable refs per Plate editor presentation as a stack
// so `usePageLayout()` works anywhere inside `<EditorRoot>` and falls back cleanly
// when a secondary primary editable unmounts.
type PrimaryRefEntry = {
  listeners: Set<() => void>;
  refs: Array<React.RefObject<HTMLElement | null>>;
};

const PRIMARY_EDITABLE_REFS = new WeakMap<object, PrimaryRefEntry>();
const EMPTY_REF: React.RefObject<HTMLElement | null> = { current: null };
const NOOP_SUBSCRIBE = () => () => {};

const getPrimaryRefEntry = (editor: object): PrimaryRefEntry => {
  let entry = PRIMARY_EDITABLE_REFS.get(editor);

  if (!entry) {
    entry = { listeners: new Set(), refs: [] };
    PRIMARY_EDITABLE_REFS.set(editor, entry);
  }

  return entry;
};

const getActivePrimaryRef = (
  editor: object
): React.RefObject<HTMLElement | null> => {
  const refs = PRIMARY_EDITABLE_REFS.get(editor)?.refs;

  return refs && refs.length > 0 ? (refs.at(-1) ?? EMPTY_REF) : EMPTY_REF;
};

const registerPrimaryEditableRef = (
  editor: object,
  ref: React.RefObject<HTMLElement | null>
): (() => void) => {
  const entry = getPrimaryRefEntry(editor);

  entry.refs = entry.refs.filter((existing) => existing !== ref);
  entry.refs.push(ref);
  entry.listeners.forEach((listener) => listener());

  return () => {
    const nextRefs = entry.refs.filter((existing) => existing !== ref);

    if (nextRefs.length !== entry.refs.length) {
      entry.refs = nextRefs;
      entry.listeners.forEach((listener) => listener());
    }
  };
};

const PaginationContentNestingContext = createContext(false);

/**
 * `slots.wrapContent` component for `PaginationPlugin`. Wraps matched top-level
 * `<EditorContent />` roots (default `'main'`) in a zero-remount
 * `PaginationSurface` and passes unmatched or nested roots straight through
 * untouched.
 */
export function PaginationContent({
  children,
  className,
  enabled: enabledOverride,
  matchRoot,
  page: pageOverride,
  renderFooter,
  renderHeader,
  renderPage,
  style,
}: PaginationContentProps) {
  const editor = useEditor();
  const editableRef = useEditableRef();
  const alreadyNested = useContext(PaginationContentNestingContext);

  const currentRoot: RootKey =
    editor.read((state) => state.view.root()) ?? 'main';
  const isPaginatedRoot =
    !alreadyNested &&
    (matchRoot ? matchRoot(currentRoot) : currentRoot === 'main');
  const presentation = getViewPresentation(editor);

  const defaultEnabled = usePluginStore(
    PaginationPlugin,
    (state) => state.enabled
  );
  const defaultPage = usePluginStore(PaginationPlugin, (state) => state.page);
  const defaultPageGap = usePluginStore(
    PaginationPlugin,
    (state) => state.pageGap
  );
  const viewEnabled = useViewStore(PaginationPlugin, (state) => state.enabled);
  const viewPageGap = useViewStore(PaginationPlugin, (state) => state.pageGap);
  const persistedPage = useStateFieldValue(paginationPageField);

  useLayoutEffect(() => {
    if (!isPaginatedRoot) return undefined;

    return registerPrimaryEditableRef(presentation, editableRef);
  }, [editableRef, isPaginatedRoot, presentation]);

  if (!isPaginatedRoot) {
    return <>{children}</>;
  }

  const enabled = enabledOverride ?? viewEnabled ?? defaultEnabled;
  const pageGap = viewPageGap ?? defaultPageGap;
  const effectivePage = pageOverride ?? persistedPage ?? defaultPage;

  return (
    <PaginationContentNestingContext value={true}>
      <PaginationSurface
        className={className}
        editableRef={editableRef}
        enabled={enabled}
        page={effectivePage}
        pageGap={pageGap}
        renderFooter={renderFooter}
        renderHeader={renderHeader}
        renderPage={renderPage}
        style={style}
      >
        {children}
      </PaginationSurface>
    </PaginationContentNestingContext>
  );
}

/**
 * Native-DOM live pagination plugin for standard `<EditorContent />`.
 * Keeps `<Editable>` mounted across Pageless <-> Paged toggles while
 * persisting page preset/margins in the shared `layout.page` state field.
 */
export const PaginationPlugin = definePlugin('pagination', {
  initialState: {
    enabled: true,
    page: DEFAULT_PAGE_SETTINGS,
    pageGap: DEFAULT_PAGE_GAP,
  } as PaginationState,
  initialViewState: (): PaginationViewState => ({
    enabled: null,
    pageGap: null,
  }),
  slots: {
    wrapContent: PaginationContent,
  },
  stateFields: [paginationPageField],
}).extend(({ store }) => ({
  activate: ({ afterPublish, editor }) => {
    afterPublish(() => {
      if (editor.read.getField(paginationPageField) !== null) return;
      const initialPage = pageSettingsCodec.decode(store.get('page'));

      editor.update({ history: 'skip' }, (tx) => {
        tx.setField(paginationPageField, initialPage);
      });
    });
  },
  api: ({ editor, viewStore }) => ({
    /** Return the current effective `PageSettings` (persisted state field or configured default). */
    getPage: (): PageSettings =>
      editor.read.getField(paginationPageField) ?? store.get('page'),
    /** Return the current effective page gap in CSS pixels for this view. */
    getPageGap: (): number => viewStore.get().pageGap ?? store.get('pageGap'),
    /** Return whether paged mode is currently enabled in this view. */
    isEnabled: (): boolean => viewStore.get().enabled ?? store.get('enabled'),
    /** Enable or disable paged mode in this view without remounting `<Editable>`. */
    setEnabled: (enabled: boolean) => {
      viewStore.set({ enabled });
    },
    /** Update persisted document `PageSettings` (validated via `pageSettingsCodec`). */
    setPage: (page: PageSettings) => {
      const validated = pageSettingsCodec.decode(page);

      editor.update((tx) => {
        tx.setField(paginationPageField, validated);
      });
    },
    /** Update the vertical inter-page gap in CSS pixels for this view. */
    setPageGap: (pageGap: number) => {
      if (!Number.isFinite(pageGap) || pageGap < 0) {
        throw new Error('Invalid page gap.');
      }
      viewStore.set({ pageGap });
    },
    /** Toggle paged mode in this view without remounting `<Editable>`. */
    toggle: () => {
      const current = viewStore.get().enabled ?? store.get('enabled');

      viewStore.set({ enabled: !current });
    },
  }),
}));

/**
 * Subscribe to the committed `PageLayoutSnapshot` for an explicit `editableRef`,
 * or for the primary mounted `<EditorContent />` of the enclosing `<EditorRoot>`
 * when omitted. Returns `null` when pagination is disabled or unmounted.
 */
export function usePageLayout(
  editableRef?: React.RefObject<HTMLElement | null>
): PageLayoutSnapshot | null {
  const editor = useEditor();
  const presentation = getViewPresentation(editor);

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (editableRef) return NOOP_SUBSCRIBE();
      const entry = getPrimaryRefEntry(presentation);

      entry.listeners.add(onStoreChange);

      return () => {
        entry.listeners.delete(onStoreChange);
      };
    },
    [editableRef, presentation]
  );

  const getSnapshot = useCallback(
    () => editableRef ?? getActivePrimaryRef(presentation),
    [editableRef, presentation]
  );

  const primaryRef = useSyncExternalStore(
    subscribe,
    getSnapshot,
    () => EMPTY_REF
  );

  return usePlitePageLayout(editableRef ?? primaryRef);
}

export { useTableRowPageBreak };
