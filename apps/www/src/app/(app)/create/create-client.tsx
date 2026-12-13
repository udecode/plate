'use client';

/* oxlint-disable react/iframe-missing-sandbox -- Next hydration reads document.cookie before app code; the preview renders trusted registry source and a scripts-only sandbox crashes hydration. */

import * as React from 'react';

import {
  createPlateCreateConfig,
  getPlateCreatePath,
  getPlateCreatePreset,
  getPlateCreatePreviewPath,
  PLATE_CREATE_EDITORS,
  type PlateCreateConfig,
  readPlateCreateConfig,
} from '@/lib/plate-create';
import {
  DEFAULT_PLATE_CREATE_THEME,
  type PlateCreateTheme,
} from '@/lib/plate-create-theme-shared';
import { cn } from '@/lib/utils';

import type { CreateShortcutAction } from './create-actions';
import { type CreatePatch, Customizer } from './customizer';
import { CliBar } from './get-code-dialog';

const HOVER_SETTLE_MS = 50;
const MAX_HISTORY = 50;
const emptySubscribe = () => () => {};
const getServerSearch = () => '';
let initialCreateSearch: string | null = null;

function getInitialCreateSearch() {
  initialCreateSearch ??= window.location.search;

  return initialCreateSearch;
}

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

export function CreateClient({
  initialConfig,
}: {
  initialConfig: PlateCreateConfig;
}) {
  const initialSearch = React.useSyncExternalStore(
    emptySubscribe,
    getInitialCreateSearch,
    getServerSearch
  );

  React.useEffect(
    () => () => {
      initialCreateSearch = null;
    },
    []
  );

  const resolvedConfig = React.useMemo(
    () =>
      initialSearch
        ? readPlateCreateConfig(
            Object.fromEntries(new URLSearchParams(initialSearch))
          )
        : initialConfig,
    [initialConfig, initialSearch]
  );

  return (
    <CreateClientInner key={initialSearch} initialConfig={resolvedConfig} />
  );
}

function CreateClientInner({
  initialConfig,
}: {
  initialConfig: PlateCreateConfig;
}) {
  const [history, setHistory] = React.useState<{
    entries: PlateCreateConfig[];
    index: number;
  }>(() => ({ entries: [initialConfig], index: 0 }));
  const config = history.entries[history.index];
  const canUndo = history.index > 0;
  const canRedo = history.index < history.entries.length - 1;
  const [override, setOverride] = React.useState<CreatePatch | null>(null);
  const [pickedMenuAccent, setPickedMenuAccent] = React.useState(
    initialConfig.menuAccent
  );
  const previewUrl = React.useMemo(
    () => getPlateCreatePreviewPath(initialConfig),
    [initialConfig]
  );
  const [sampleTheme, setSampleTheme] = React.useState<PlateCreateTheme>(
    DEFAULT_PLATE_CREATE_THEME
  );
  const [previewReady, setPreviewReady] = React.useState(false);
  const [switcherFade, setSwitcherFade] = React.useState({
    end: false,
    start: false,
  });
  const frameRef = React.useRef<HTMLIFrameElement>(null);
  const switcherRef = React.useRef<HTMLDivElement>(null);
  const shortcutRef = React.useRef<
    ((action: CreateShortcutAction) => void) | null
  >(null);
  const previewTimer = React.useRef<number | undefined>(undefined);
  const shown = React.useMemo(
    () =>
      override
        ? createPlateCreateConfig({
            ...config,
            menuAccent: pickedMenuAccent,
            ...override,
          })
        : config,
    [config, override, pickedMenuAccent]
  );

  React.useEffect(() => {
    postConfig(frameRef.current, shown);

    const onMessage = (event: MessageEvent) => {
      if (event.source !== frameRef.current?.contentWindow) return;

      if (event.data?.type === 'plate-create-ready') {
        setPreviewReady(true);
        postConfig(frameRef.current, shown);
      } else if (
        event.data?.type === 'plate-create-theme' &&
        event.data.theme
      ) {
        setSampleTheme(event.data.theme as PlateCreateTheme);
      } else if (
        event.data?.type === 'plate-create-shortcut' &&
        typeof event.data.action === 'string'
      ) {
        shortcutRef.current?.(event.data.action as CreateShortcutAction);
      }
    };

    window.addEventListener('message', onMessage);

    return () => window.removeEventListener('message', onMessage);
  }, [shown]);

  function pick(patch: CreatePatch) {
    const next = createPlateCreateConfig({
      ...config,
      menuAccent: pickedMenuAccent,
      ...patch,
    });

    if (patch.menuAccent) setPickedMenuAccent(patch.menuAccent);
    setHistory((current) => {
      const prev = current.entries[current.index];

      if (JSON.stringify(prev) === JSON.stringify(next)) return current;

      const truncated = current.entries.slice(0, current.index + 1);
      const entries = [...truncated, next].slice(-MAX_HISTORY);

      return { entries, index: entries.length - 1 };
    });
    window.history.replaceState(null, '', getPlateCreatePath(next));
  }

  function undo() {
    if (history.index <= 0) return;

    const nextIndex = history.index - 1;
    const target = history.entries[nextIndex];

    setHistory((current) =>
      current.index > 0 ? { ...current, index: current.index - 1 } : current
    );
    setPickedMenuAccent(target.menuAccent);
    window.history.replaceState(null, '', getPlateCreatePath(target));
  }

  function redo() {
    if (history.index >= history.entries.length - 1) return;

    const nextIndex = history.index + 1;
    const target = history.entries[nextIndex];

    setHistory((current) =>
      current.index < current.entries.length - 1
        ? { ...current, index: current.index + 1 }
        : current
    );
    setPickedMenuAccent(target.menuAccent);
    window.history.replaceState(null, '', getPlateCreatePath(target));
  }

  function preview(patch: CreatePatch) {
    window.clearTimeout(previewTimer.current);
    previewTimer.current = window.setTimeout(() => {
      setOverride((current) =>
        JSON.stringify(current) === JSON.stringify(patch) ? current : patch
      );
    }, HOVER_SETTLE_MS);
  }

  function endPreview() {
    window.clearTimeout(previewTimer.current);
    setOverride(null);
  }

  const measureSwitcherFade = React.useCallback(() => {
    const el = switcherRef.current;

    if (!el) return;

    const max = el.scrollWidth - el.clientWidth;

    if (max <= 1) {
      setSwitcherFade((current) =>
        current.start || current.end ? { end: false, start: false } : current
      );

      return;
    }

    const offset = Math.abs(el.scrollLeft);
    const start = offset > 1;
    const end = max - offset > 1;

    setSwitcherFade((current) =>
      current.start === start && current.end === end ? current : { end, start }
    );
  }, []);

  React.useEffect(() => {
    const el = switcherRef.current;

    if (!el) return undefined;

    const observer = new ResizeObserver(measureSwitcherFade);

    observer.observe(el);
    el.addEventListener('scroll', measureSwitcherFade, { passive: true });
    measureSwitcherFade();

    return () => {
      observer.disconnect();
      el.removeEventListener('scroll', measureSwitcherFade);
    };
  }, [measureSwitcherFade]);

  React.useEffect(() => {
    switcherRef.current
      ?.querySelector<HTMLElement>('[data-active="true"]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    measureSwitcherFade();
  }, [config.editor, measureSwitcherFade]);

  const switcherMaskClass =
    switcherFade.start && switcherFade.end
      ? 'mask-[linear-gradient(to_right,transparent,#000_2rem,#000_calc(100%-3.5rem),transparent)]'
      : switcherFade.start
        ? 'mask-[linear-gradient(to_right,transparent,#000_2rem)]'
        : switcherFade.end
          ? 'mask-[linear-gradient(to_right,#000_calc(100%-3.5rem),transparent)]'
          : undefined;

  return (
    <div className="relative z-10 flex min-h-0 flex-1 flex-col overflow-hidden section-soft [--customizer-width:--spacing(64)] [--gap:--spacing(4)] md:[--gap:--spacing(6)]">
      <div
        className="flex min-h-0 flex-1 flex-col gap-(--gap) p-(--gap) pt-[calc(var(--gap)*0.25)] md:flex-row-reverse"
        data-slot="designer"
      >
        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-[calc(var(--radius)*1.8)] bg-background ring-1 ring-border">
          <CliBar
            className="relative z-20 hidden h-11 shrink-0 border-b bg-background md:flex"
            config={config}
          />
          <div
            ref={switcherRef}
            aria-label="Editor"
            className={cn(
              'no-scrollbar relative z-20 flex shrink-0 scroll-ps-4 scroll-pe-10 items-center gap-1 overflow-x-auto border-b bg-background p-1.5 md:hidden',
              switcherMaskClass
            )}
            data-slot="starter-strip"
            role="group"
          >
            {PLATE_CREATE_EDITORS.map((item) => {
              const active = config.editor === item.name;

              return (
                <button
                  key={item.name}
                  aria-pressed={active}
                  className={cn(
                    'h-8 shrink-0 cursor-pointer rounded-full px-3.5 text-sm transition-colors outline-none pointer-coarse:min-h-11 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset',
                    active
                      ? 'bg-secondary font-medium text-foreground ring-1 ring-foreground/20'
                      : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                  )}
                  data-active={active}
                  onClick={() => pick({ editor: item.name })}
                  type="button"
                >
                  {item.shortTitle}
                </button>
              );
            })}
          </div>
          <div className="relative z-0 flex min-h-0 w-full flex-1 flex-col overflow-hidden">
            <div className="absolute inset-0 bg-muted dark:bg-muted/30" />
            {!previewReady && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 z-10 flex justify-center bg-muted p-4 sm:p-8 dark:bg-background"
              >
                <div className="flex h-fit w-full max-w-3xl flex-col gap-4 rounded-xl border bg-card p-5">
                  <div className="h-8 rounded-md bg-muted" />
                  <div className="h-7 w-2/5 rounded-md bg-muted" />
                  <div className="flex flex-col gap-2.5">
                    <div className="h-4 rounded bg-muted" />
                    <div className="h-4 w-11/12 rounded bg-muted" />
                    <div className="h-4 w-4/5 rounded bg-muted" />
                    <div className="h-4 w-3/5 rounded bg-muted" />
                  </div>
                </div>
              </div>
            )}
            <iframe
              ref={frameRef}
              className="z-10 size-full flex-1 [body:has([data-slot=dropdown-menu-content])_&]:pointer-events-none"
              onLoad={() => setPreviewReady(true)}
              src={previewUrl}
              title="Plate create preview"
            />
          </div>
        </div>
        <Customizer
          canRedo={canRedo}
          canUndo={canUndo}
          config={config}
          onPick={pick}
          onPreview={preview}
          onPreviewEnd={endPreview}
          onRedo={redo}
          onUndo={undo}
          shortcutRef={shortcutRef}
          theme={sampleTheme}
        />
      </div>
    </div>
  );
}
