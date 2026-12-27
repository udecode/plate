import type React from 'react';
import { useCallback, useRef, useState } from 'react';

import {
  navigateWorkspaceTreeDom,
  syncWorkspaceTreeRovingTabIndex,
} from '../app/sidebar-tree';

/** Current title, permission flag, and commit callback configuring a sidebar inline-rename popover. */
export type UseWorkspaceInlineRenameOptions = {
  currentValue: string;
  enabled?: boolean;
  onCommit: (nextValue: string) => void;
};

/** Open state, draft text, focus-handoff token, and commit/cancel actions for a sidebar inline-rename popover. */
export type UseWorkspaceInlineRenameResult = {
  cancelRename: () => void;
  commitRename: (nextValue?: string) => void;
  consumePendingFocus: () => boolean;
  draft: string;
  handleOpenChange: (
    nextOpen: boolean,
    options?: { cancelled?: boolean }
  ) => void;
  open: boolean;
  openRename: () => void;
  setDraft: React.Dispatch<React.SetStateAction<string>>;
};

/**
 * Headless state machine for sidebar inline-rename popovers, coordinating
 * menu-to-popover focus handoff, Escape cancellation, and blur/Enter commit.
 */
export const useWorkspaceInlineRename = ({
  currentValue,
  enabled = true,
  onCommit,
}: UseWorkspaceInlineRenameOptions): UseWorkspaceInlineRenameResult => {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const pendingFocusRef = useRef(false);
  const cancelledRef = useRef(false);

  const openRename = useCallback(() => {
    if (!enabled) return;

    cancelledRef.current = false;
    pendingFocusRef.current = true;
    setDraft(currentValue);
    setOpen(true);
  }, [currentValue, enabled]);

  const commitRename = useCallback(
    (nextValue?: string) => {
      const value = nextValue ?? draft;

      if (!enabled || value === currentValue) return;

      onCommit(value);
    },
    [currentValue, draft, enabled, onCommit]
  );

  const cancelRename = useCallback(() => {
    cancelledRef.current = true;
    setOpen(false);
  }, []);

  const handleOpenChange = useCallback(
    (nextOpen: boolean, options?: { cancelled?: boolean }) => {
      if (options?.cancelled) {
        cancelledRef.current = true;
      }

      if (!nextOpen && !cancelledRef.current) {
        commitRename(draft);
      }

      cancelledRef.current = false;
      setOpen(nextOpen);
    },
    [commitRename, draft]
  );

  const consumePendingFocus = useCallback(() => {
    if (!pendingFocusRef.current) return false;

    pendingFocusRef.current = false;

    return true;
  }, []);

  return {
    cancelRename,
    commitRename,
    consumePendingFocus,
    draft,
    handleOpenChange,
    open,
    openRename,
    setDraft,
  };
};

/** Interaction, keyboard, roving-focus, and rename options configuring `useWorkspaceSidebarRow`. */
export type UseWorkspaceSidebarRowOptions = {
  active?: boolean;
  canExpand?: boolean;
  expanded?: boolean;
  href?: string;
  id?: string;
  interactive?: boolean;
  level?: number;
  onActivate?: () => void;
  onContextMenu?: () => void;
  onExpand?: (options?: { recursive?: boolean }) => void;
  onKeyDownExtra?: (event: React.KeyboardEvent<HTMLElement>) => boolean;
  onOpenInNewTab?: () => void;
  onPrefetch?: () => void;
  onRenameCommit?: (nextValue: string) => void;
  posInSet?: number;
  renameEnabled?: boolean;
  renameValue?: string;
  rovingTabIndex?: boolean;
  setSize?: number;
  tabIndex?: number;
};

/** Ready-to-spread DOM event/ARIA props and inline-rename state returned by `useWorkspaceSidebarRow`. */
export type UseWorkspaceSidebarRowResult = {
  expandButtonClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  handleMenuFinalFocus: () => null | undefined;
  handleRowKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void;
  linkProps: {
    'aria-current'?: 'page';
    'data-sidebar-item': '';
    'data-sidebar-level': number;
    onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void;
  };
  rename: UseWorkspaceInlineRenameResult;
  rowProps: React.HTMLAttributes<HTMLDivElement> & {
    'aria-level'?: number;
    'aria-posinset'?: number;
    'aria-setsize'?: number;
    'data-sidebar-item'?: '';
    'data-sidebar-level'?: number;
  };
};

/**
 * Headless row interaction controller for workspace sidebar items: coordinates
 * WAI-ARIA tree keyboard traversal, optional roving `tabIndex`, `Cmd/Ctrl+Click`
 * and middle-click new-tab opens, `Alt+Click` recursive expand triggers, prefetch,
 * and inline-rename focus handoff.
 */
export const useWorkspaceSidebarRow = ({
  active,
  canExpand = false,
  expanded = false,
  href,
  id,
  interactive = Boolean(id || href),
  level = 0,
  onActivate,
  onContextMenu,
  onExpand,
  onKeyDownExtra,
  onOpenInNewTab,
  onPrefetch,
  onRenameCommit,
  posInSet,
  renameEnabled = Boolean(id && onRenameCommit),
  renameValue = '',
  rovingTabIndex = false,
  setSize,
  tabIndex,
}: UseWorkspaceSidebarRowOptions): UseWorkspaceSidebarRowResult => {
  const rename = useWorkspaceInlineRename({
    currentValue: renameValue,
    enabled: renameEnabled,
    onCommit: (nextValue) => {
      onRenameCommit?.(nextValue);
    },
  });

  const handleRowClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (onOpenInNewTab && (event.metaKey || event.ctrlKey)) {
      // native-override: open the workspace item in a new tab on modifier-click
      event.preventDefault();
      onOpenInNewTab();

      return;
    }

    onActivate?.();
  };

  const handleRowAuxClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (onOpenInNewTab && event.button === 1) {
      // native-override: open the workspace item in a new tab on middle-click
      event.preventDefault();
      onOpenInNewTab();
    }
  };

  const handleRowFocus = (event: React.FocusEvent<HTMLDivElement>) => {
    if (rovingTabIndex && id) {
      syncWorkspaceTreeRovingTabIndex(event.currentTarget);
    }

    onPrefetch?.();
  };

  const handleRowKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.target !== event.currentTarget) return;

    if (
      navigateWorkspaceTreeDom(event.currentTarget, event, {
        canExpand,
        expanded,
        onCollapse: onExpand ? () => onExpand() : undefined,
        onContextMenu,
        onExpand: onExpand ? () => onExpand() : undefined,
        rovingTabIndex: rovingTabIndex && Boolean(id),
      })
    ) {
      return;
    }

    if (
      onOpenInNewTab &&
      event.key === 'Enter' &&
      (event.metaKey || event.ctrlKey) &&
      event.shiftKey
    ) {
      // native-override: open the focused workspace item in a new tab
      event.preventDefault();
      onOpenInNewTab();

      return;
    }

    if (!href && (event.key === 'Enter' || event.key === ' ')) {
      // native-override: activate non-link sidebar row via Enter or Space
      event.preventDefault();
      onActivate?.();

      return;
    }

    if (href && event.key === ' ') {
      // native-override: activate sidebar anchor link with Space like a tree item
      event.preventDefault();
      event.currentTarget.click();

      return;
    }

    onKeyDownExtra?.(event);
  };

  const expandButtonClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    onExpand?.({ recursive: event.altKey });
  };

  const handleMenuFinalFocus = () =>
    rename.consumePendingFocus() ? null : undefined;

  const isTreeItem = Boolean(id && !href && interactive);

  const rowProps: UseWorkspaceSidebarRowResult['rowProps'] =
    !href && interactive
      ? {
          'aria-current': active ? 'page' : undefined,
          'aria-expanded': canExpand ? Boolean(expanded) : undefined,
          'aria-level': isTreeItem ? level + 1 : undefined,
          'aria-posinset': isTreeItem ? posInSet : undefined,
          'aria-setsize': isTreeItem ? setSize : undefined,
          'data-sidebar-item': '',
          'data-sidebar-level': level,
          onAuxClick: handleRowAuxClick,
          onClick: handleRowClick,
          onFocus: handleRowFocus,
          onKeyDown: handleRowKeyDown,
          onPointerDown: onPrefetch,
          onPointerEnter: onPrefetch,
          role: id ? 'treeitem' : 'button',
          tabIndex: tabIndex ?? 0,
        }
      : {
          onClick: onActivate ? handleRowClick : undefined,
          onFocus: onPrefetch,
          onPointerDown: onPrefetch,
          onPointerEnter: onPrefetch,
        };

  return {
    expandButtonClick,
    handleMenuFinalFocus,
    handleRowKeyDown,
    linkProps: {
      'aria-current': active ? 'page' : undefined,
      'data-sidebar-item': '',
      'data-sidebar-level': level,
      onKeyDown: handleRowKeyDown,
    },
    rename,
    rowProps,
  };
};
