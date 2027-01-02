'use client';

import * as React from 'react';

import {
  getPlateCreatePreviewPath,
  type PlateCreateConfig,
  readPlateCreateConfig,
} from '@/lib/plate-create';
import { DEFAULT_PLATE_CREATE_THEME } from '@/lib/plate-create-theme-shared';

import type { CreateShortcutAction } from './create-actions';
import { CreatePreviewFrame, StarterStrip } from './create-preview-frame';
import { Customizer } from './customizer';
import { CliBar } from './get-code-dialog';
import { useCreateHistory } from './use-create-history';

const emptySubscribe = () => () => {};
const getServerSearch = () => '';
let initialCreateSearch: string | null = null;

function getInitialCreateSearch() {
  initialCreateSearch ??= window.location.search;

  return initialCreateSearch;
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
  const {
    canRedo,
    canUndo,
    config,
    endPreview,
    pick,
    preview,
    redo,
    shown,
    undo,
  } = useCreateHistory(initialConfig);
  const [theme, setTheme] = React.useState(DEFAULT_PLATE_CREATE_THEME);
  const shortcutRef = React.useRef<
    ((action: CreateShortcutAction) => void) | null
  >(null);
  const previewUrl = React.useMemo(
    () => getPlateCreatePreviewPath(initialConfig),
    [initialConfig]
  );

  return (
    <div className="relative z-10 flex min-h-0 flex-1 flex-col overflow-hidden section-soft [--customizer-width:--spacing(64)] [--gap:--spacing(4)] md:[--gap:--spacing(6)]">
      <div
        className="flex min-h-0 flex-1 flex-col gap-(--gap) p-(--gap) pt-[calc(var(--gap)*0.25)] md:flex-row-reverse"
        data-slot="designer"
      >
        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-[calc(var(--radius)*1.8)] bg-muted/50 ring-1 ring-border dark:bg-muted/25">
          <StarterStrip
            editor={config.editor}
            onSelect={(editor) => pick({ editor })}
          />
          <CreatePreviewFrame
            config={shown}
            onThemeChange={setTheme}
            shortcutRef={shortcutRef}
            src={previewUrl}
          />
          <CliBar
            className="relative z-20 hidden h-12 shrink-0 border-t bg-background/90 backdrop-blur-sm md:flex pointer-coarse:h-15"
            config={config}
          />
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
          theme={theme}
        />
      </div>
    </div>
  );
}
