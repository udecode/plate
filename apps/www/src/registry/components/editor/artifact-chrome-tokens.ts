/**
 * Zero-dependency layout, menu, and header tokens shared by `AgentWorkspaceShell`,
 * `AgentWorkspaceChatPane`, `ArtifactHeader`, and all artifact modality panes.
 * Kept free of React, `platejs`, and sync imports so light host routes can import
 * workspace chrome without pulling editor runtimes into their initial bundle.
 */

/** Desktop split width token shared by the live chat rail and loading skeletons. */
export const AGENT_CHAT_SIDEBAR_WIDTH_CLASS =
  'md:w-[38%] md:max-w-[440px] md:min-w-[340px] md:shrink-0';

export function stagePaneClassForMode(
  panelMode: 'floating' | 'fullscreen' | 'sidebar'
) {
  const modeClass =
    panelMode === 'floating'
      ? 'min-h-0 w-full'
      : 'min-h-[460px] border-t md:min-h-0 md:border-s md:border-t-0';
  return panelMode === 'fullscreen'
    ? `flex min-w-0 flex-1 flex-col ${modeClass} hidden`
    : `flex min-w-0 flex-1 flex-col ${modeClass}`;
}

/** Touch-safe (>=36px on mobile, compact on desktop) header button classes. */
export const ARTIFACT_HEADER_BUTTON =
  'extend-touch-target h-9 gap-1.5 px-2 text-xs md:h-7 md:px-2';

export const ARTIFACT_HEADER_ICON_BUTTON =
  'extend-touch-target size-9 gap-1.5 px-0 text-xs md:size-7';

/** Touch-safe (>=36px mobile, 32px desktop) primary composer submit/stop button classes. */
export const AGENT_COMPOSER_SUBMIT_BUTTON =
  'extend-touch-target size-9 shrink-0 rounded-full md:size-8';

/** Touch-safe (>=36px mobile, 32px desktop) composer stop pill classes. */
export const AGENT_COMPOSER_STOP_PILL =
  'extend-touch-target h-9 shrink-0 gap-1 rounded-full px-3 text-xs md:h-8 md:px-2.5';

/** Touch-safe (>=36px mobile, 28px desktop) quick-prompt and starter chip classes. */
export const AGENT_COMPOSER_CHIP =
  'h-9 shrink-0 rounded-full px-3 text-xs md:h-7';

/** WCAG AA (>=4.5:1) inactive label ink on `bg-muted` / `bg-muted/50` segmented tracks. */
export const ARTIFACT_SEGMENT_INACTIVE_TEXT = 'text-foreground/75';

export const ARTIFACT_SEGMENT =
  'extend-touch-target inline-flex size-9 shrink-0 items-center justify-center gap-1.5 rounded-md px-0 text-xs font-medium text-foreground/75 transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 data-[state=on]:bg-background data-[state=on]:text-foreground data-[state=on]:shadow-xs md:h-6.5 md:w-auto md:px-1.5 @[520px]:w-auto @[520px]:px-2 md:@[520px]:px-2';

export const ARTIFACT_SEGMENT_GROUP =
  'inline-flex shrink-0 items-center gap-0.5 rounded-lg bg-muted p-0.5';

export const ARTIFACT_MENU_ITEM =
  'flex min-h-9 w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-start text-sm transition-colors outline-none hover:bg-muted focus-visible:bg-muted disabled:pointer-events-none disabled:opacity-50 md:min-h-0 pointer-coarse:min-h-9';

export const ARTIFACT_MENU_LABEL =
  'px-2 pt-1.5 pb-1 text-xs font-medium text-muted-foreground';

export const ARTIFACT_MENU_ICON = 'size-4 shrink-0 text-muted-foreground';

/** Symmetric document canvas padding reserving margin gutters for block comment badges. */
export const ARTIFACT_CANVAS_PADDING = 'px-4 py-5 sm:px-13 sm:py-7';

/** Shared canvas padding for non-document artifact modalities (Sheets, Slides, Whiteboard, Design). */
export const ARTIFACT_MODALITY_PADDING = 'px-4 py-5 sm:px-8 sm:py-7';

/** Shared document typography across artifact modalities. */
export const ARTIFACT_TYPOGRAPHY =
  'mx-auto min-h-full w-full max-w-5xl min-w-0 text-[15px] leading-7 outline-none [&>:first-child]:mt-0 [&>:first-child_h1]:mt-0 [&>:first-child_h2]:mt-0 [&>:first-child_h3]:mt-0 [&_h1]:mb-3 [&_h1]:text-2xl [&_h1]:font-semibold [&_h1]:tracking-tight [&_h2]:mt-6 [&_h2]:mb-3 [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:tracking-tight [&_h3]:mt-5 [&_h3]:mb-2 [&_h3]:text-base [&_h3]:font-semibold [&_p]:mb-3';
