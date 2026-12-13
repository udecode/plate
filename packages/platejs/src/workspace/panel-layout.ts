/** Optional pixel widths for a workspace's left and right side panels (`0` or omitted means collapsed). */
export type WorkspacePanelLayout = {
  leftSize?: number;
  rightSize?: number;
};

/** Concrete pixel widths for both workspace side panels after normalizing omitted values to `0`. */
export type ResolvedWorkspacePanelLayout = {
  leftSize: number;
  rightSize: number;
};

/** Identifies which edge of the workspace shell a resizable side panel attaches to. */
export type WorkspacePanelSide = 'left' | 'right';

/** Desktop layout style controlling whether a right context panel docks, floats, or fills the viewport. */
export type WorkspacePanelLayoutMode = 'floating' | 'fullscreen' | 'sidebar';

/** Rendered surface mode for a workspace panel across desktop and mobile viewports. */
export type WorkspacePanelPresentation = 'docked' | 'hidden' | 'peek' | 'sheet';

/** Resolved visibility, surface mode, width, and backdrop flags for rendering a workspace panel or mobile sheet. */
export type WorkspaceSheetPresentation = {
  fullWidth: boolean;
  mode: WorkspacePanelPresentation;
  open: boolean;
  showBackdrop: boolean;
};

/** Optional inclusive pixel width limits enforced when resizing a workspace panel. */
export type WorkspacePanelBounds = {
  maxSize?: number;
  minSize?: number;
};

/** Drag geometry and clamping bounds used to compute the next panel width from pointer movement. */
export type ComputeWorkspacePanelResizeOptions = WorkspacePanelBounds & {
  deltaX: number;
  initialSize: number;
  side: WorkspacePanelSide;
};

/** Current panel widths paired with the active right-panel view identifier. */
export type WorkspaceRightPanelState<TType> = {
  layout: WorkspacePanelLayout;
  rightPanelType: TType;
};

/** Next panel layout and active view after opening, switching, or closing the right context panel. */
export type WorkspaceRightPanelTransition<TType> = {
  layout: ResolvedWorkspacePanelLayout;
  rightPanelType: TType;
  sizeChanged: boolean;
};

/** Fallback pixel width applied when reopening a collapsed left sidebar panel. */
export const DEFAULT_WORKSPACE_LEFT_PANEL_SIZE = 250;

/** Fallback pixel width applied when opening a collapsed right context panel. */
export const DEFAULT_WORKSPACE_RIGHT_PANEL_SIZE = 400;

/** Clamps a workspace panel width to optional `[minSize, maxSize]` bounds. */
export const clampWorkspacePanelSize = (
  size: number,
  bounds: WorkspacePanelBounds = {}
): number => {
  const min = bounds.minSize ?? 0;
  let next = size < min ? min : size;

  if (bounds.maxSize !== undefined && next > bounds.maxSize) {
    next = bounds.maxSize;
  }

  return next;
};

/** Computes the next clamped width during a left or right panel resize drag. */
export const computeWorkspacePanelResize = ({
  deltaX,
  initialSize,
  maxSize,
  minSize,
  side,
}: ComputeWorkspacePanelResizeOptions): number => {
  const raw = side === 'left' ? initialSize + deltaX : initialSize - deltaX;

  return clampWorkspacePanelSize(raw, { maxSize, minSize });
};

/** Toggles the workspace left panel between collapsed (`0`) and `openSize`. */
export const toggleWorkspaceLeftPanel = (
  layout: WorkspacePanelLayout,
  openSize = DEFAULT_WORKSPACE_LEFT_PANEL_SIZE
): ResolvedWorkspacePanelLayout => {
  const currentLeft = layout.leftSize ?? 0;

  return {
    leftSize: currentLeft <= 0 ? openSize : 0,
    rightSize: layout.rightSize ?? 0,
  };
};

/**
 * Toggles or switches the workspace right panel. Switching types while already
 * open keeps the existing width; toggling the active type closes it.
 */
export const toggleWorkspaceRightPanel = <TType>(
  state: WorkspaceRightPanelState<TType>,
  nextType: TType,
  openSize = DEFAULT_WORKSPACE_RIGHT_PANEL_SIZE
): WorkspaceRightPanelTransition<TType> => {
  const currentLeft = state.layout.leftSize ?? 0;
  const currentRight = state.layout.rightSize ?? 0;
  const isClosed = currentRight <= 0;
  const shouldUpdateSize = isClosed || state.rightPanelType === nextType;
  const nextRightSize = shouldUpdateSize
    ? isClosed
      ? openSize
      : 0
    : currentRight;

  return {
    layout: {
      leftSize: currentLeft,
      rightSize: nextRightSize,
    },
    rightPanelType: nextType,
    sizeChanged: shouldUpdateSize,
  };
};

/** Opens the workspace right panel for `nextType`, preserving width if already open. */
export const openWorkspaceRightPanel = <TType>(
  state: WorkspaceRightPanelState<TType>,
  nextType: TType,
  openSize = DEFAULT_WORKSPACE_RIGHT_PANEL_SIZE
): WorkspaceRightPanelTransition<TType> => {
  const currentLeft = state.layout.leftSize ?? 0;
  const currentRight = state.layout.rightSize ?? 0;
  const sizeChanged = currentRight <= 0;

  return {
    layout: {
      leftSize: currentLeft,
      rightSize: sizeChanged ? openSize : currentRight,
    },
    rightPanelType: nextType,
    sizeChanged,
  };
};

/** Closes the workspace right panel while keeping the left panel width intact. */
export const closeWorkspaceRightPanel = (
  layout: WorkspacePanelLayout
): ResolvedWorkspacePanelLayout => ({
  leftSize: layout.leftSize ?? 0,
  rightSize: 0,
});

/**
 * Determines whether a document-scoped right panel should close when navigating
 * away from `previousDocumentId`, preserving persistent panel types (such as AI).
 */
export const shouldCloseWorkspaceRightPanelOnDocumentChange = <TType>({
  currentDocumentId,
  persistentTypes = [],
  previousDocumentId,
  rightPanelType,
  rightSize,
}: {
  currentDocumentId: string | undefined;
  persistentTypes?: readonly TType[];
  previousDocumentId: string | undefined;
  rightPanelType: TType;
  rightSize: number;
}): boolean =>
  previousDocumentId !== undefined &&
  previousDocumentId !== currentDocumentId &&
  rightSize > 0 &&
  !persistentTypes.includes(rightPanelType);

/** Resolves desktop docked/hover-peek vs mobile drawer presentation for a left sidebar. */
export const resolveWorkspaceLeftPanelPresentation = ({
  isMobile,
  peeking,
  size,
}: {
  isMobile: boolean;
  peeking: boolean;
  size: number;
}): WorkspaceSheetPresentation => {
  if (isMobile) {
    const open = size > 0;

    return {
      fullWidth: false,
      mode: open ? 'sheet' : 'hidden',
      open,
      showBackdrop: open,
    };
  }

  if (size > 0) {
    return {
      fullWidth: false,
      mode: 'docked',
      open: true,
      showBackdrop: false,
    };
  }

  if (peeking) {
    return {
      fullWidth: false,
      mode: 'peek',
      open: true,
      showBackdrop: false,
    };
  }

  return {
    fullWidth: false,
    mode: 'hidden',
    open: false,
    showBackdrop: false,
  };
};

/**
 * Resolves desktop docked/floating/fullscreen vs mobile sheet presentation for
 * a right context panel. Mobile sidebar and fullscreen sheets open full-width
 * (`fullWidth: true`) so no narrow strip of the underlying page leaks beside them.
 */
export const resolveWorkspaceRightPanelPresentation = ({
  fullPage = false,
  hidden = false,
  isMobile,
  layoutMode = 'sidebar',
  size,
}: {
  fullPage?: boolean;
  hidden?: boolean;
  isMobile: boolean;
  layoutMode?: WorkspacePanelLayoutMode;
  size: number;
}): WorkspaceSheetPresentation => {
  if (hidden) {
    return {
      fullWidth: false,
      mode: 'hidden',
      open: false,
      showBackdrop: false,
    };
  }

  if (fullPage) {
    return {
      fullWidth: true,
      mode: 'docked',
      open: true,
      showBackdrop: false,
    };
  }

  if (size <= 0) {
    return {
      fullWidth: false,
      mode: 'hidden',
      open: false,
      showBackdrop: false,
    };
  }

  if (isMobile) {
    const isFloating = layoutMode === 'floating';

    return {
      fullWidth: !isFloating,
      mode: 'sheet',
      open: true,
      showBackdrop: isFloating,
    };
  }

  if (layoutMode === 'floating') {
    return {
      fullWidth: false,
      mode: 'sheet',
      open: true,
      showBackdrop: false,
    };
  }

  return {
    fullWidth: layoutMode === 'fullscreen',
    mode: 'docked',
    open: true,
    showBackdrop: false,
  };
};
