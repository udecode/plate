'use client';

/* oxlint-disable react/iframe-missing-sandbox -- Next hydration reads document.cookie before app code; the preview renders trusted registry source and a scripts-only sandbox crashes hydration. */

import * as React from 'react';

import { useRailOverflow } from '@/hooks/use-rail-overflow';
import {
  getPlateCreatePreset,
  PLATE_CREATE_EDITORS,
  type PlateCreateConfig,
} from '@/lib/plate-create';
import type { PlateCreateTheme } from '@/lib/plate-create-theme-shared';
import { cn } from '@/lib/utils';

import type { CreateShortcutAction } from './create-actions';

const PREVIEW_REVEAL_FALLBACK_MS = 4000;

function postConfig(
  frame: HTMLIFrameElement | null,
  config: PlateCreateConfig
) {
  frame?.contentWindow?.postMessage(
    {
      base: config.base,
      editor: config.editor,
      preset: getPlateCreatePreset(config),
      rtl: config.rtl,
      type: 'plate-create-config',
    },
    window.location.origin
  );
}

/** Sits where the default editor card lands, then fades once it is on screen. */
function PreviewSkeleton({ hidden }: { hidden: boolean }) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        'pointer-events-none absolute inset-0 z-20 bg-background transition-[opacity,visibility] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none',
        hidden && 'invisible opacity-0'
      )}
      data-slot="create-preview-skeleton"
    >
      <div className="absolute inset-0 bg-muted/40 dark:bg-background" />
      <div className="absolute inset-x-4 top-[max(2rem,calc(50%-380px))] mx-auto flex h-[min(760px,calc(100%-4rem))] max-w-[59rem] flex-col overflow-hidden rounded-xl border bg-card sm:inset-x-6 md:inset-x-10">
        <div className="flex h-11 shrink-0 items-center gap-2 border-b px-3">
          <div className="h-5 w-14 rounded bg-foreground/8" />
          <div className="h-5 w-24 rounded bg-foreground/8 max-sm:hidden" />
          <div className="h-5 w-32 rounded bg-foreground/8 max-sm:hidden" />
          <div className="ms-auto h-5 w-28 rounded bg-foreground/8" />
        </div>
        <div className="flex flex-col px-5 pt-6 md:px-13">
          <div className="h-8 w-1/3 min-w-40 rounded-md bg-foreground/10" />
          <div className="mt-3.5 h-3.5 rounded bg-foreground/8" />
          <div className="mt-2.5 h-3.5 w-11/12 rounded bg-foreground/8 sm:hidden" />
          <div className="mt-2.5 h-3.5 rounded bg-foreground/8 sm:hidden" />
          <div className="mt-2.5 h-3.5 w-3/5 rounded bg-foreground/8" />
          <div className="mt-10.5 h-6 w-2/5 rounded-md bg-foreground/10" />
          <div className="mt-4 h-3.5 w-1/2 rounded bg-foreground/8" />
          <div className="mt-3.5 h-3.5 w-2/5 rounded bg-foreground/8" />
          <div className="mt-3.5 h-3.5 w-5/12 rounded bg-foreground/8" />
        </div>
      </div>
    </div>
  );
}

export function StarterStrip({
  editor,
  onSelect,
}: {
  editor: PlateCreateConfig['editor'];
  onSelect: (editor: PlateCreateConfig['editor']) => void;
}) {
  const stripRef = React.useRef<HTMLDivElement>(null);
  const overflow = useRailOverflow(stripRef);

  React.useEffect(() => {
    stripRef.current
      ?.querySelector<HTMLElement>('[data-active="true"]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [editor]);

  return (
    <div
      ref={stripRef}
      aria-label="Editor"
      className="relative z-20 no-scrollbar flex shrink-0 scroll-px-6 items-center gap-0.5 overflow-x-auto border-b bg-background p-1.5 data-[overflow=both]:mask-[linear-gradient(to_right,transparent,#000_1.5rem,#000_calc(100%-1.5rem),transparent)] data-[overflow=left]:mask-[linear-gradient(to_right,transparent,#000_1.5rem)] data-[overflow=right]:mask-[linear-gradient(to_right,#000_calc(100%-1.5rem),transparent)] md:hidden pointer-coarse:py-0.5"
      data-overflow={overflow}
      data-slot="starter-strip"
      role="group"
    >
      {PLATE_CREATE_EDITORS.map((item) => {
        const active = editor === item.name;

        return (
          <button
            key={item.name}
            aria-pressed={active}
            className="group flex h-8 shrink-0 grow cursor-pointer items-center justify-center rounded-md text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset pointer-coarse:min-h-11"
            data-active={active}
            onClick={() => onSelect(item.name)}
            type="button"
          >
            <span
              className={cn(
                // All six fit a 390px phone, and narrower ones scroll and fade.
                'inline-flex h-8 w-full items-center justify-center rounded-md px-2 transition-colors',
                active
                  ? 'bg-secondary text-foreground'
                  : 'text-muted-foreground group-hover:bg-muted group-hover:text-foreground'
              )}
            >
              {item.shortTitle}
            </span>
          </button>
        );
      })}
    </div>
  );
}

export function CreatePreviewFrame({
  config,
  onThemeChange,
  shortcutRef,
  src,
}: {
  config: PlateCreateConfig;
  onThemeChange: (theme: PlateCreateTheme) => void;
  shortcutRef: React.RefObject<((action: CreateShortcutAction) => void) | null>;
  src: string;
}) {
  const [ready, setReady] = React.useState(false);
  const frameRef = React.useRef<HTMLIFrameElement>(null);
  const revealTimer = React.useRef<number | undefined>(undefined);

  const onMessage = React.useEffectEvent((event: MessageEvent) => {
    if (event.source !== frameRef.current?.contentWindow) return;

    if (event.data?.type === 'plate-create-ready') {
      postConfig(frameRef.current, config);
    } else if (event.data?.type === 'plate-create-shown') {
      setReady(true);
    } else if (event.data?.type === 'plate-create-theme' && event.data.theme) {
      onThemeChange(event.data.theme as PlateCreateTheme);
    } else if (
      event.data?.type === 'plate-create-shortcut' &&
      typeof event.data.action === 'string'
    ) {
      shortcutRef.current?.(event.data.action as CreateShortcutAction);
    }
  });

  React.useEffect(() => {
    postConfig(frameRef.current, config);
  }, [config]);

  React.useEffect(() => {
    const listener = (event: MessageEvent) => onMessage(event);

    window.addEventListener('message', listener);

    return () => window.removeEventListener('message', listener);
  }, []);

  React.useEffect(() => () => window.clearTimeout(revealTimer.current), []);

  return (
    <div className="relative z-0 flex min-h-0 w-full flex-1 flex-col overflow-hidden">
      <PreviewSkeleton hidden={ready} />
      <iframe
        ref={frameRef}
        className="z-10 size-full flex-1 [body:has([data-slot=dropdown-menu-content])_&]:pointer-events-none"
        onLoad={() => {
          // A frame that never announces itself still shows its own error.
          window.clearTimeout(revealTimer.current);
          revealTimer.current = window.setTimeout(
            () => setReady(true),
            PREVIEW_REVEAL_FALLBACK_MS
          );
        }}
        src={src}
        title="Plate create preview"
      />
    </div>
  );
}
