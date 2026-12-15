'use client';

import { cn } from 'cn';
import * as React from 'react';

import {
  SyncCanvasViewport,
  type SyncCanvasViewportProps,
} from './sync-status-indicator';

/** Shared touch-safe (>=36px on mobile, compact on desktop) header button classes. */
export const ARTIFACT_HEADER_BUTTON =
  'extend-touch-target h-9 gap-1.5 px-2 text-xs md:h-7 md:px-2';

export const ARTIFACT_HEADER_ICON_BUTTON =
  'extend-touch-target size-9 gap-1.5 px-0 text-xs md:size-7';

export const ARTIFACT_SEGMENT =
  'extend-touch-target inline-flex size-9 shrink-0 items-center justify-center gap-1.5 rounded-md px-0 text-xs font-medium text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 data-[state=on]:bg-background data-[state=on]:text-foreground data-[state=on]:shadow-xs md:h-6.5 md:w-auto md:px-1.5 @[520px]:w-auto @[520px]:px-2 md:@[520px]:px-2';

export const ARTIFACT_SEGMENT_GROUP =
  'inline-flex shrink-0 items-center gap-0.5 rounded-lg bg-muted p-0.5';

export const ARTIFACT_MENU_ITEM =
  'flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-start text-sm transition-colors outline-none hover:bg-muted focus-visible:bg-muted disabled:pointer-events-none disabled:opacity-50';

export const ARTIFACT_MENU_LABEL =
  'px-2 pt-1.5 pb-1 text-xs font-medium text-muted-foreground';

export const ARTIFACT_MENU_ICON = 'size-4 shrink-0 text-muted-foreground';

/** Shared canvas padding and document typography across artifact modalities. */
export const ARTIFACT_CANVAS_PADDING = 'px-4 py-5 sm:px-13 sm:py-7';

export const ARTIFACT_TYPOGRAPHY =
  'mx-auto min-h-full w-full max-w-5xl min-w-0 text-[15px] leading-7 outline-none [&>:first-child]:mt-0 [&>:first-child_h1]:mt-0 [&>:first-child_h2]:mt-0 [&>:first-child_h3]:mt-0 [&_h1]:mb-3 [&_h1]:text-2xl [&_h1]:font-semibold [&_h1]:tracking-tight [&_h2]:mt-6 [&_h2]:mb-3 [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:tracking-tight [&_h3]:mt-5 [&_h3]:mb-2 [&_h3]:text-base [&_h3]:font-semibold [&_p]:mb-3';

export type ArtifactMoreMenuRenderContext = Readonly<{
  close: () => void;
}>;

export type ArtifactMoreMenuItems =
  | React.ReactNode
  | ((ctx: ArtifactMoreMenuRenderContext) => React.ReactNode);

/**
 * Declarative host chrome provided by `AgentWorkspaceShell` to the active
 * modality pane so each modality composes into one header and inline mode
 * never renders a duplicate modality header.
 */
export type ArtifactHostChrome =
  | Readonly<{
      hideHeader: true;
      layout: 'inline';
    }>
  | Readonly<{
      hideHeader?: false;
      layout: 'split';
      renderMoreMenu: (extraItems?: ArtifactMoreMenuItems) => React.ReactNode;
      shareControl?: React.ReactNode;
      switcher: React.ReactNode;
    }>;

const ArtifactHostChromeContext =
  React.createContext<ArtifactHostChrome | null>(null);

export function ArtifactHostChromeProvider({
  children,
  value,
}: Readonly<{
  children: React.ReactNode;
  value: ArtifactHostChrome | null;
}>) {
  return (
    <ArtifactHostChromeContext value={value}>
      {children}
    </ArtifactHostChromeContext>
  );
}

export const useArtifactHostChrome = () =>
  React.useContext(ArtifactHostChromeContext);

export type ArtifactHeaderProps = Readonly<{
  actions?: React.ReactNode;
  className?: string;
  dataSlot?: string;
  left: React.ReactNode;
  right?: React.ReactNode;
  status?: React.ReactNode;
}>;

/**
 * Single-row declarative artifact header with container-query folding
 * (`@[520px]`, `@[600px]`, `@[700px]`) and touch-safe >=36px mobile targets.
 */
export function ArtifactHeader({
  actions,
  className,
  dataSlot = 'artifact-header',
  left,
  right,
  status,
}: ArtifactHeaderProps) {
  return (
    <header
      className={cn(
        'flex h-13 shrink-0 items-center gap-0.5 border-b px-1 md:h-11 md:gap-1 md:px-1.5 @[520px]:gap-2 @[520px]:px-3',
        className
      )}
      data-slot={dataSlot}
    >
      <div className="flex min-w-0 flex-1 items-center gap-0.5 md:min-w-[140px] md:gap-1 @[520px]:gap-1.5">
        {left}
      </div>
      <div className="ms-auto flex shrink-0 items-center gap-0.5 md:gap-1">
        {status ? (
          <div
            className="me-0.5 flex shrink-0 items-center md:me-0"
            data-slot="artifact-header-status"
          >
            {status}
          </div>
        ) : null}
        {actions}
        {right}
      </div>
    </header>
  );
}

export type ArtifactModalityShellProps = Readonly<{
  ariaLabel?: string;
  banner?: React.ReactNode;
  children?: React.ReactNode;
  className?: string;
  dataSlot: string;
  dataState?: string;
  dataTab?: string;
  headerActions?: React.ReactNode;
  headerLeftExtra?: React.ReactNode;
  headerSlot?: string;
  icon?: React.ReactNode;
  moreMenuItems?: ArtifactMoreMenuItems;
  ref?: React.Ref<HTMLElement>;
  standaloneBadge?: React.ReactNode;
  standaloneRight?: React.ReactNode;
  status?: React.ReactNode;
  syncCanvas?: SyncCanvasViewportProps;
  title: string;
}>;

/**
 * Shared modality frame for Docs, Sheets, Slides, Whiteboard, Design, and
 * Sandbox. Renders one declarative `ArtifactHeader` (merging host workspace
 * chrome in split mode, omitting the header inside inline cards, or rendering
 * a standalone title bar when mounted outside a workspace) and optionally
 * wraps `SyncCanvasViewport` for consistent gutters, loading, and sync recovery.
 */
export function ArtifactModalityShell({
  ariaLabel,
  banner,
  children,
  className,
  dataSlot,
  dataState,
  dataTab,
  headerActions,
  headerLeftExtra,
  headerSlot,
  icon,
  moreMenuItems,
  ref,
  standaloneBadge,
  standaloneRight,
  status,
  syncCanvas,
  title,
}: ArtifactModalityShellProps) {
  const hostChrome = useArtifactHostChrome();

  const header = hostChrome?.hideHeader ? null : hostChrome?.layout ===
    'split' ? (
    <ArtifactHeader
      actions={headerActions}
      dataSlot={headerSlot}
      left={
        <>
          {hostChrome.switcher}
          {headerLeftExtra}
        </>
      }
      right={
        <>
          {hostChrome.shareControl}
          {hostChrome.renderMoreMenu(moreMenuItems)}
        </>
      }
      status={status}
    />
  ) : (
    <ArtifactHeader
      actions={headerActions}
      dataSlot={headerSlot}
      left={
        <div className="flex min-w-0 items-center gap-2 px-1.5">
          {icon}
          <span className="truncate text-sm font-medium" title={title}>
            {title}
          </span>
          {standaloneBadge}
          {headerLeftExtra}
        </div>
      }
      right={standaloneRight}
      status={status}
    />
  );

  return (
    <section
      ref={ref}
      aria-label={ariaLabel ?? title}
      className={cn(
        '@container flex h-full min-h-0 min-w-0 flex-col bg-background',
        className
      )}
      data-slot={dataSlot}
      data-state={dataState}
      data-tab={dataTab}
    >
      {header}
      {banner}
      {syncCanvas ? <SyncCanvasViewport {...syncCanvas} /> : children}
    </section>
  );
}
