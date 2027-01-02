export type MobileLayoutLawId =
  | 'CALLOUT-COMMAND-NARROW-CLAMP'
  | 'DEMO-TOOLBAR-NARROW-FIT'
  | 'DESKTOP-HTML-EXPORT-CENTERING'
  | 'DESKTOP-PAGED-IDENTITY'
  | 'DOCS-PREVIEW-HEIGHT-FIT'
  | 'EFFECTIVE-ZOOM-DOM-PARSE'
  | 'INK-DOCK-MOBILE-BOUNDS'
  | 'KEYBOARD-MENU-MOBILE-FIT'
  | 'KEYBOARD-TOOLBAR-TOUCH-ISOLATION'
  | 'MOBILE-HTML-EXPORT-PADDING'
  | 'MOBILE-PAGED-FIT-OVERFLOW'
  | 'MOBILE-PAGED-ZOOM-MONOTONIC'
  | 'MOBILE-PAGELESS-NO-OVERFLOW'
  | 'MOBILE-TEST-CONTRACT-PARITY'
  | 'PAGED-SURFACE-FIT-REQUIRED'
  | 'PAPER-STATUS-BAR-EFFECTIVE-ZOOM'
  | 'PRINT-UNSCALED'
  | 'ROW-PEEK-BLUR-ON-OPEN'
  | 'SWITCH-TOUCH-TARGET-HALO'
  | 'UI-SDK-VISUAL-VIEWPORT-COORD-SPACE';

export type MobileLayoutViolation = Readonly<{
  caseId: string;
  detail: string;
  file?: string;
  fix: string;
  law: MobileLayoutLawId;
  line?: number;
}>;

export type ZoomLayoutInput = Readonly<{
  canvasWidth: number;
  contentHeight: number;
  isPaged: boolean;
  isPrint: boolean;
  pageWidth: number;
  rawZoom: number;
}>;

export type ZoomLayoutResult = Readonly<{
  effectiveZoom: number;
  fitZoom: number;
  isZoomed: boolean;
  scaledHeight: number;
  scaledWidth: number;
  unscaledWidth: number;
  userZoom: number;
}>;

export type PaperZoomModule = Readonly<{
  resolveEffectiveDomZoom?: (
    rawDomZoom: string | null | undefined,
    fallbackZoom: number
  ) => number;
  resolvePaperEditorZoomLayout: (input: ZoomLayoutInput) => ZoomLayoutResult;
}>;

export type UiSdkRect = Readonly<{
  height: number;
  width: number;
  x: number;
  y: number;
}>;

export type UiSdkPlacementResult = Readonly<{
  side: string;
  x: number;
  y: number;
}>;

export type UiSdkPositionModule = Readonly<{
  computePlacement: (
    anchor: UiSdkRect,
    size: Readonly<{ height: number; width: number }>,
    visible: UiSdkRect,
    placement: Readonly<{
      align: string;
      alignOffset: number;
      collisionPadding: number;
      flip?: boolean;
      inside: boolean;
      rtl: boolean;
      side: string;
      sideOffset: number;
    }>
  ) => UiSdkPlacementResult;
}>;

export const FIT_GUTTER_PX = 16;
export const DESKTOP_GUTTER_PX = 64;
export const INLINE_PREVIEW_MAX_HEIGHT_PX = 780;

export const INLINE_PREVIEW_HEIGHT_GUARDED_DEMOS = new Set([
  'apps/www/src/components/demo-hosts/pagination-host.tsx',
  'apps/www/src/registry/examples/agent-skills-tasks-demo.tsx',
  'apps/www/src/registry/examples/document-tabs-demo.tsx',
  'apps/www/src/registry/examples/docx-demo.tsx',
  'apps/www/src/registry/examples/pagination-demo.tsx',
]);

export const FULL_VIEWPORTS = [
  320, 360, 375, 390, 411, 430, 640, 768, 832, 1024, 1280, 1440,
] as const;
export const LIGHT_VIEWPORTS = [360, 390, 411, 1280] as const;
export const FULL_PAGE_WIDTHS = [794, 816, 1056, 1123] as const;
export const LIGHT_PAGE_WIDTHS = [794, 816, 1056] as const;
export const FULL_ZOOMS = [0.5, 0.75, 0.9, 1, 1.25, 1.5, 2] as const;
export const LIGHT_ZOOMS = [0.5, 1, 1.5, 2] as const;
export const PHONE_WIDTHS = [320, 360, 375, 390, 411] as const;

export const PURE_PAGINATION_WRAPPER_FILES = new Set([
  'private-apps/paper/src/components/editor/paper-pagination-content.tsx',
]);
