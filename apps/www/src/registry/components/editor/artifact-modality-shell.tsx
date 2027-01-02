'use client';

import { cn } from 'cn';
import * as React from 'react';

import {
  SyncCanvasViewport,
  type SyncCanvasViewportProps,
} from './sync-status-indicator';

export {
  ARTIFACT_CANVAS_PADDING,
  ARTIFACT_HEADER_BUTTON,
  ARTIFACT_HEADER_ICON_BUTTON,
  ARTIFACT_MENU_ICON,
  ARTIFACT_MENU_ITEM,
  ARTIFACT_MENU_LABEL,
  ARTIFACT_MODALITY_PADDING,
  ARTIFACT_SEGMENT,
  ARTIFACT_SEGMENT_GROUP,
  ARTIFACT_SEGMENT_INACTIVE_TEXT,
  ARTIFACT_TYPOGRAPHY,
} from './artifact-chrome-tokens';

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
            className="me-0.5 hidden shrink-0 items-center md:me-0 @[460px]:flex"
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
  containDatabase?: boolean;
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
  containDatabase,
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
      data-database-contain={containDatabase ? '' : undefined}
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
