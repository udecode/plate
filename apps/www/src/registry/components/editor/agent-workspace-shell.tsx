'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  FileTextIcon,
  LayoutGridIcon,
  Maximize2Icon,
  MessageSquareTextIcon,
  MoreHorizontalIcon,
  PanelRightIcon,
  PictureInPicture2Icon,
  XIcon,
} from 'lucide-react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';

import type {
  AgentPanelMode,
  AgentWorkspaceActiveContext,
  AgentWorkspaceLayout,
} from './agent-workspace-types';

export type { AgentPanelMode } from './agent-workspace-types';

// Keep menu item classes local so AgentWorkspaceShell never imports
// artifact-modality-shell -> sync-status-indicator -> platejs/react into light host routes.
const WORKSPACE_MENU_ITEM =
  'flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-start text-sm transition-colors outline-none hover:bg-muted focus-visible:bg-muted disabled:pointer-events-none disabled:opacity-50';

const WORKSPACE_MENU_LABEL =
  'px-2 pt-1.5 pb-1 text-xs font-medium text-muted-foreground';

const WORKSPACE_PANE_SELECTOR =
  '[data-slot="agent-artifact-chat"], [data-slot="agent-artifact-pane"], [data-slot="agent-artifact-extra-pane"], [data-slot="agent-workspace-stage"]';

const WORKSPACE_FOCUSABLE_SELECTOR =
  'button, a[href], input, textarea, select, [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';

const WORKSPACE_LIST_SELECTOR =
  '[data-slot="agent-starter-prompts"], [data-slot="prompt-attachment-strip"], [data-slot="agent-workspace-messages"]';

function isVisibleWithin(element: HTMLElement, boundary: HTMLElement): boolean {
  if (!element.isConnected) return false;
  const win = element.ownerDocument.defaultView;
  let current: HTMLElement | null = element;

  while (current) {
    if (
      current.hasAttribute('hidden') ||
      current.hasAttribute('inert') ||
      current.getAttribute('aria-hidden') === 'true'
    ) {
      return false;
    }
    const style = win?.getComputedStyle?.(current);
    if (style?.display === 'none' || style?.visibility === 'hidden') {
      return false;
    }
    if (current === boundary) break;
    current = current.parentElement;
  }

  return true;
}

function isFocusableWithin(
  element: HTMLElement,
  boundary: HTMLElement
): boolean {
  if (
    !element.isConnected ||
    element.hasAttribute('disabled') ||
    element.getAttribute('aria-disabled') === 'true'
  ) {
    return false;
  }
  return isVisibleWithin(element, boundary);
}

function findPanePrimaryTarget(pane: HTMLElement): HTMLElement | null {
  const samePane = (el: HTMLElement) =>
    el.closest(WORKSPACE_PANE_SELECTOR) === pane && isFocusableWithin(el, pane);
  const selectors =
    pane.dataset.slot === 'agent-artifact-chat'
      ? [
          '[data-slot="agent-prompt-composer"] textarea, [data-slot="agent-prompt-composer"] [contenteditable="true"]',
          'textarea, [contenteditable="true"]',
          WORKSPACE_FOCUSABLE_SELECTOR,
        ]
      : [
          '[data-editor="true"][contenteditable="true"], textarea, [contenteditable="true"]',
          WORKSPACE_FOCUSABLE_SELECTOR,
        ];

  for (const selector of selectors) {
    for (const candidate of pane.querySelectorAll<HTMLElement>(selector)) {
      if (samePane(candidate)) return candidate;
    }
  }
  return null;
}

/**
 * Scopes `focusout` recovery to the originating workspace pane so disabling or
 * unmounting a control inside the side-chat pane keeps focus in the chat pane
 * instead of dropping to `document.body` or stealing focus to the artifact editor.
 */
export function installWorkspacePaneFocusRecovery(
  workspace: HTMLElement
): () => void {
  const doc = workspace.ownerDocument;
  const win = doc.defaultView;
  let pendingCancel: (() => void) | null = null;

  const schedule = (fn: () => void) => {
    pendingCancel?.();
    if (win && typeof win.requestAnimationFrame === 'function') {
      const id = win.requestAnimationFrame(() => {
        pendingCancel = null;
        fn();
      });
      pendingCancel = () => win.cancelAnimationFrame(id);
      return;
    }
    const id = setTimeout(() => {
      pendingCancel = null;
      fn();
    }, 0);
    pendingCancel = () => clearTimeout(id);
  };

  const onFocusOut = (event: FocusEvent) => {
    const lost = event.target;
    if (
      !lost ||
      !(lost instanceof (win?.HTMLElement ?? HTMLElement)) ||
      event.relatedTarget
    ) {
      return;
    }
    const pane = lost.closest<HTMLElement>(WORKSPACE_PANE_SELECTOR);
    if (!pane || !workspace.contains(pane)) return;

    const { tagName } = lost;
    const lostId = lost.id;
    const lostLabel = lost.getAttribute('aria-label');
    const lostTop = lost.getBoundingClientRect().top;
    const list = lost.closest<HTMLElement>(WORKSPACE_LIST_SELECTOR);
    const inMessages = Boolean(
      lost.closest('[data-slot="agent-workspace-messages"]')
    );

    schedule(() => {
      if (
        !workspace.isConnected ||
        !pane.isConnected ||
        !isVisibleWithin(pane, workspace)
      ) {
        return;
      }
      if (
        doc.activeElement &&
        doc.activeElement !== doc.body &&
        doc.activeElement !== doc.documentElement
      ) {
        return;
      }
      if (isFocusableWithin(lost, pane)) return;

      const samePane = (el: HTMLElement) =>
        el !== lost &&
        el.closest(WORKSPACE_PANE_SELECTOR) === pane &&
        isFocusableWithin(el, pane);

      const remounted = Array.from(
        pane.querySelectorAll<HTMLElement>(WORKSPACE_FOCUSABLE_SELECTOR)
      ).find(
        (el) =>
          samePane(el) &&
          el.tagName === tagName &&
          ((lostId && el.id === lostId) ||
            (lostLabel && el.getAttribute('aria-label') === lostLabel))
      );
      if (remounted) {
        remounted.focus({ preventScroll: true });
        return;
      }

      if (
        !lost.isConnected &&
        !inMessages &&
        list?.isConnected &&
        pane.contains(list)
      ) {
        let best: HTMLElement | undefined;
        let bestDistance = Number.POSITIVE_INFINITY;
        for (const el of list.querySelectorAll<HTMLElement>(
          WORKSPACE_FOCUSABLE_SELECTOR
        )) {
          if (!samePane(el) || el.tabIndex < 0) continue;
          const dist = Math.abs(el.getBoundingClientRect().top - lostTop);
          if (dist < bestDistance) {
            bestDistance = dist;
            best = el;
          }
        }
        if (best) {
          best.focus({ preventScroll: true });
          return;
        }
      }

      findPanePrimaryTarget(pane)?.focus({ preventScroll: true });
    });
  };

  workspace.addEventListener('focusout', onFocusOut);
  return () => {
    pendingCancel?.();
    workspace.removeEventListener('focusout', onFocusOut);
  };
}

/**
 * React 19 ref cleanup: removing an `<img>` leaves its network request running,
 * while React may also detach refs mid-commit without unmounting the node.
 * Defer to a microtask and clear `src` only if the image stays disconnected.
 */
export function cancelDetachedImage(image: HTMLImageElement | null) {
  if (!image) return undefined;
  return () => {
    if (image.complete) return;
    queueMicrotask(() => {
      if (!image.isConnected && !image.complete) image.removeAttribute('src');
    });
  };
}

/**
 * React 19 ref cleanup: removing a `<video>` leaves its media download open.
 * Defer to a microtask so same-commit ref reattachments are ignored, then clear
 * `src` and call `load()` to abort the pending download.
 */
export function cancelDetachedVideo(video: HTMLVideoElement | null) {
  if (!video) return undefined;
  return () => {
    queueMicrotask(() => {
      if (video.isConnected) return;
      video.removeAttribute('src');
      video.load();
    });
  };
}

/**
 * React 19 ref cleanup for an artifact preview container: aborts unfinished
 * `<img>` and `<video>` downloads inside the container once unmounted.
 */
export function cancelDetachedPreviewMedia(container: HTMLElement | null) {
  if (!container) return undefined;
  return () => {
    const images = Array.from(container.querySelectorAll('img')).filter(
      (image) => !image.complete
    );
    const videos = Array.from(container.querySelectorAll('video'));
    if (images.length === 0 && videos.length === 0) return;
    queueMicrotask(() => {
      for (const image of images) {
        if (!image.isConnected && !image.complete) image.removeAttribute('src');
      }
      for (const video of videos) {
        if (!video.isConnected) {
          video.removeAttribute('src');
          video.load();
        }
      }
    });
  };
}

const PANEL_MODES: ReadonlyArray<
  Readonly<{ icon: React.ReactNode; label: string; mode: AgentPanelMode }>
> = [
  {
    icon: (
      <PanelRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
    ),
    label: 'Sidebar',
    mode: 'sidebar',
  },
  {
    icon: (
      <PictureInPicture2Icon className="size-3.5 shrink-0 text-muted-foreground" />
    ),
    label: 'Floating',
    mode: 'floating',
  },
  {
    icon: <Maximize2Icon className="size-3.5 shrink-0 text-muted-foreground" />,
    label: 'Full screen',
    mode: 'fullscreen',
  },
];

export const CHAT_PANE_CLASS: Readonly<Record<AgentPanelMode, string>> = {
  floating:
    'fixed end-2 bottom-2 z-40 h-[min(600px,calc(100dvh-5rem))] w-[min(420px,calc(100vw-1rem))] rounded-2xl border bg-background shadow-xl sm:end-4 sm:bottom-4 sm:w-[min(420px,calc(100vw-2rem))]',
  fullscreen: 'min-h-0 w-full flex-1',
  sidebar: 'md:w-[38%] md:max-w-[440px] md:min-w-[340px] md:shrink-0',
};

export function stagePaneClassForMode(panelMode: AgentPanelMode) {
  return cn(
    'flex min-w-0 flex-1 flex-col',
    panelMode === 'floating'
      ? 'min-h-0 w-full'
      : 'min-h-[460px] border-t md:min-h-0 md:border-s md:border-t-0',
    panelMode === 'fullscreen' && 'hidden'
  );
}

export function AgentChatHeader({
  context,
  icon,
  mode,
  onClose,
  onModeChange,
  showThreadTitle = false,
  threadTitle,
}: Readonly<{
  context: AgentWorkspaceActiveContext;
  icon?: React.ReactNode;
  mode: AgentPanelMode;
  onClose?: () => void;
  onModeChange: (mode: AgentPanelMode) => void;
  showThreadTitle?: boolean;
  threadTitle?: string;
}>) {
  const [open, setOpen] = React.useState(false);

  return (
    <header
      className="flex h-11 shrink-0 items-center border-b bg-background/90 px-3"
      data-slot="agent-chat-header"
    >
      <div
        className={cn(
          'flex min-w-0 flex-1 items-center justify-between gap-2',
          mode === 'fullscreen' && 'mx-auto max-w-3xl'
        )}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {showThreadTitle && threadTitle ? (
            <span
              className="inline-flex min-w-0 items-center gap-1.5 text-xs font-medium text-foreground"
              data-slot="agent-chat-thread-title"
              title={threadTitle}
            >
              <MessageSquareTextIcon className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate">{threadTitle}</span>
            </span>
          ) : null}
          <span
            className={cn(
              'inline-flex min-w-0 shrink-0 items-center gap-1.5 rounded-md border bg-muted/40 px-2 py-0.5 text-xs font-medium text-foreground',
              mode === 'sidebar' && 'md:hidden'
            )}
            data-kind={context.kind ?? 'artifact'}
            data-slot="agent-context-chip"
            title={context.label}
          >
            {icon ? (
              <span className="grid size-3.5 shrink-0 place-items-center text-muted-foreground [&_svg]:size-3.5">
                {icon}
              </span>
            ) : context.kind === 'page' ? (
              <LayoutGridIcon className="size-3.5 shrink-0 text-muted-foreground" />
            ) : (
              <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" />
            )}
            <span className="max-w-[200px] truncate">{context.label}</span>
          </span>
        </div>
        <Popover onOpenChange={setOpen} open={open}>
          <PopoverTrigger asChild>
            <Button
              aria-label="AI panel options"
              className="extend-touch-target ms-auto shrink-0"
              data-slot="agent-chat-menu-trigger"
              size="icon-xs"
              type="button"
              variant="ghost"
            >
              <MoreHorizontalIcon />
            </Button>
          </PopoverTrigger>
          <PopoverContent
            align="end"
            className="w-44 p-1"
            data-slot="agent-chat-menu"
          >
            <div aria-label="AI panel" role="menu">
              <p className={WORKSPACE_MENU_LABEL}>Layout</p>
              {PANEL_MODES.map((item) => (
                <button
                  key={item.mode}
                  aria-checked={mode === item.mode}
                  className={WORKSPACE_MENU_ITEM}
                  data-slot="agent-chat-menu-item"
                  onClick={() => {
                    onModeChange(item.mode);
                    setOpen(false);
                  }}
                  role="menuitemradio"
                  type="button"
                >
                  {item.icon}
                  <span className="min-w-0 flex-1 truncate">{item.label}</span>
                  {mode === item.mode ? (
                    <CheckIcon className="size-3.5 shrink-0" />
                  ) : null}
                </button>
              ))}
              {onClose ? (
                <>
                  <div aria-hidden className="-mx-1 my-1 h-px bg-border" />
                  <button
                    className={WORKSPACE_MENU_ITEM}
                    data-slot="agent-chat-menu-close"
                    onClick={() => {
                      setOpen(false);
                      onClose();
                    }}
                    role="menuitem"
                    type="button"
                  >
                    <XIcon className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate">
                      Hide AI panel
                    </span>
                  </button>
                </>
              ) : null}
            </div>
          </PopoverContent>
        </Popover>
      </div>
    </header>
  );
}

/**
 * Thin layout shell docking a chat rail beside any stage (an artifact modality
 * pane or an application page) without mounting a hidden Docs editor.
 */
export function AgentWorkspaceShell({
  access,
  ariaLabel,
  chat,
  className,
  inlineHeader,
  layout = 'split',
  panelMode = 'sidebar',
  ref,
  stage,
  stageAriaLabel,
  stageSlot = 'agent-workspace-stage',
  streaming = false,
  tier,
}: Readonly<{
  access?: string;
  ariaLabel?: string;
  chat: React.ReactNode;
  className?: string;
  inlineHeader?: React.ReactNode;
  layout?: AgentWorkspaceLayout;
  panelMode?: AgentPanelMode;
  ref?: React.Ref<HTMLDivElement>;
  stage?: React.ReactNode;
  stageAriaLabel?: string;
  stageSlot?: string;
  streaming?: boolean;
  tier?: string;
}>) {
  const internalRef = React.useRef<HTMLDivElement | null>(null);
  const setRefs = React.useCallback(
    (node: HTMLDivElement | null) => {
      internalRef.current = node;
      if (typeof ref === 'function') ref(node);
      else if (ref) ref.current = node;
    },
    [ref]
  );

  React.useEffect(() => {
    const workspace = internalRef.current;
    if (!workspace) return undefined;
    return installWorkspacePaneFocusRecovery(workspace);
  }, []);

  return (
    <div
      ref={setRefs}
      aria-label={ariaLabel}
      className={cn(
        'flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden bg-background text-foreground',
        className
      )}
      data-access={access}
      data-layout={layout}
      data-panel-mode={panelMode}
      data-slot="agent-artifact-workspace"
      data-state={streaming ? 'streaming' : 'idle'}
      data-tier={tier}
    >
      {layout === 'inline' ? inlineHeader : null}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto md:flex-row md:overflow-hidden">
        <section
          aria-label="Agent chat"
          className={cn(
            'flex min-w-0 flex-col overflow-hidden bg-muted/25',
            layout === 'split' ? CHAT_PANE_CLASS[panelMode] : 'min-h-0 flex-1'
          )}
          data-slot="agent-artifact-chat"
        >
          {chat}
        </section>
        {layout === 'split' && stage ? (
          <div
            aria-label={stageAriaLabel}
            className={cn(stagePaneClassForMode(panelMode), 'overflow-hidden')}
            data-slot={stageSlot}
          >
            {stage}
          </div>
        ) : null}
      </div>
    </div>
  );
}
