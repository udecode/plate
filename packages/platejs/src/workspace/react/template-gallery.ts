import { useCallback, useMemo, useState } from 'react';

import {
  isWorkspaceDefaultTemplate,
  type WorkspaceDefaultTemplateSelection,
} from '../app/default-template';
import {
  filterWorkspaceTemplates,
  resolveWorkspaceTemplatePreview,
  resolveWorkspaceTemplateValue,
  type WorkspaceTemplateFilter,
  type WorkspaceTemplateItem,
  type WorkspaceTemplatePreview,
  type WorkspaceTemplateVariableContext,
} from '../app/template-gallery';
import type { WorkspaceValue as Value } from '../value-utils.internal';

type WorkspaceTemplateItemCategory<TItem extends WorkspaceTemplateItem> =
  NonNullable<TItem['category']>;

/** Catalog items, variable context, default-template selection, and preview sizing for `useWorkspaceTemplateGallery`. */
export type UseWorkspaceTemplateGalleryOptions<
  TItem extends WorkspaceTemplateItem = WorkspaceTemplateItem,
> = {
  compactPreviewBlocks?: number;
  defaultTemplate?: WorkspaceDefaultTemplateSelection | null;
  initialFilter?: WorkspaceTemplateFilter<WorkspaceTemplateItemCategory<TItem>>;
  items: readonly TItem[];
  variableContext?: WorkspaceTemplateVariableContext;
};

/** Search, category filtering, selection, mobile drill-down, and variable-resolved previews for a template gallery. */
export type UseWorkspaceTemplateGalleryResult<
  TItem extends WorkspaceTemplateItem = WorkspaceTemplateItem,
> = {
  clearSearch: () => void;
  countFor: (
    filter: WorkspaceTemplateFilter<WorkspaceTemplateItemCategory<TItem>>
  ) => number;
  filter: WorkspaceTemplateFilter<WorkspaceTemplateItemCategory<TItem>>;
  mobilePreview: boolean;
  preview: WorkspaceTemplatePreview | null;
  query: string;
  resolveCompactPreview: (item: Pick<TItem, 'value'>) => Value;
  search: string;
  searched: TItem[];
  selectTemplate: (
    key: string,
    options?: { openMobilePreview?: boolean }
  ) => void;
  selected: TItem | null;
  selectedIsDefault: boolean;
  selectedKey: string | null;
  setFilter: (
    filter: WorkspaceTemplateFilter<WorkspaceTemplateItemCategory<TItem>>
  ) => void;
  setMobilePreview: (open: boolean) => void;
  setSearch: (next: string) => void;
  showMobilePreview: boolean;
  visible: TItem[];
};

/**
 * Headless React controller for a workspace template gallery managing search,
 * source/category filters, per-filter counts, active selection fallback, mobile
 * preview drill-down, and variable-resolved previews.
 */
export const useWorkspaceTemplateGallery = <
  TItem extends WorkspaceTemplateItem,
>({
  compactPreviewBlocks = 5,
  defaultTemplate = null,
  initialFilter = 'all',
  items,
  variableContext,
}: UseWorkspaceTemplateGalleryOptions<TItem>): UseWorkspaceTemplateGalleryResult<TItem> => {
  const [search, setSearch] = useState('');
  const [filter, setFilter] =
    useState<WorkspaceTemplateFilter<WorkspaceTemplateItemCategory<TItem>>>(
      initialFilter
    );
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [mobilePreview, setMobilePreview] = useState(false);
  const [mountNow] = useState(() => new Date());

  const resolvedContext = useMemo<WorkspaceTemplateVariableContext>(
    () => ({
      ...variableContext,
      now: variableContext?.now ?? mountNow,
    }),
    [mountNow, variableContext]
  );

  const gallery = useMemo(
    () =>
      filterWorkspaceTemplates(items, {
        filter,
        query: search,
        selectedKey,
      }),
    [filter, items, search, selectedKey]
  );

  const preview = useMemo(
    () =>
      gallery.selected
        ? resolveWorkspaceTemplatePreview(gallery.selected, resolvedContext, {
            compactBlocks: compactPreviewBlocks,
          })
        : null,
    [compactPreviewBlocks, gallery.selected, resolvedContext]
  );

  const resolveCompactPreview = useCallback(
    (item: Pick<TItem, 'value'>): Value =>
      resolveWorkspaceTemplateValue(
        item.value.slice(0, compactPreviewBlocks),
        resolvedContext
      ),
    [compactPreviewBlocks, resolvedContext]
  );

  const selectTemplate = useCallback(
    (key: string, options?: { openMobilePreview?: boolean }) => {
      setSelectedKey(key);
      if (options?.openMobilePreview) {
        setMobilePreview(true);
      }
    },
    []
  );

  const clearSearch = useCallback(() => {
    setSearch('');
  }, []);

  const selectedIsDefault = gallery.selected
    ? isWorkspaceDefaultTemplate(
        defaultTemplate,
        gallery.selected.kind,
        gallery.selected.id
      )
    : false;

  return {
    clearSearch,
    countFor: gallery.countFor,
    filter,
    mobilePreview,
    preview,
    query: gallery.query,
    resolveCompactPreview,
    search,
    searched: gallery.searched,
    selectTemplate,
    selected: gallery.selected,
    selectedIsDefault,
    selectedKey,
    setFilter,
    setMobilePreview,
    setSearch,
    showMobilePreview: mobilePreview && gallery.selected !== null,
    visible: gallery.visible,
  };
};
