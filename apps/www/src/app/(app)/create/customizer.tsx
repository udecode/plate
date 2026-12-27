'use client';

import {
  Dialog as SheetRoot,
  DialogBackdrop as SheetBackdrop,
  DialogContent as SheetContent,
  DialogTrigger as SheetTrigger,
} from '@ui-sdk/react/dialog';
import { SlidersHorizontalIcon } from 'lucide-react';
import { useTheme } from 'next-themes';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  getPlateCreatePreset,
  PLATE_DEFAULT_CREATE_CONFIG,
  type PlateCreateConfig,
} from '@/lib/plate-create';
import {
  ensureExternalFontStylesheets,
  LOCAL_FONT_DEPENDENCIES,
  type PlateCreateTheme,
} from '@/lib/plate-create-theme-shared';
import { useIsMobile } from '@/registry/hooks/use-mobile';
import { useMounted } from '@/registry/hooks/use-mounted';

import {
  CreateMenu,
  type CreateLockField,
  type CreateShortcutAction,
  OpenPreset,
  ResetDialog,
  useCreateActions,
} from './create-actions';
import { type CreatePatch, getPickerRows, ProBridge } from './customizer-rows';
import { EditorGrid, StackRows } from './customizer-stack';
import { GetCodeDialog } from './get-code-dialog';
import { MobileCustomizeSheet } from './mobile-customize-sheet';

export type { CreatePatch } from './customizer-rows';

export function Customizer({
  canRedo,
  canUndo,
  config,
  onPick,
  onPreview,
  onPreviewEnd,
  onRedo,
  onUndo,
  shortcutRef,
  theme,
}: {
  canRedo: boolean;
  canUndo: boolean;
  config: PlateCreateConfig;
  onPick: (patch: CreatePatch) => void;
  onPreview: (patch: CreatePatch) => void;
  onPreviewEnd: () => void;
  onRedo: () => void;
  onUndo: () => void;
  shortcutRef: React.RefObject<((action: CreateShortcutAction) => void) | null>;
  theme: PlateCreateTheme;
}) {
  const isMobile = useIsMobile();
  const { resolvedTheme } = useTheme();
  const siteDark = useMounted() && resolvedTheme === 'dark';
  const { more, primary } = getPickerRows({ config, siteDark, theme });
  const canReset =
    config.base !== PLATE_DEFAULT_CREATE_CONFIG.base ||
    config.editor !== PLATE_DEFAULT_CREATE_CONFIG.editor ||
    config.rtl !== PLATE_DEFAULT_CREATE_CONFIG.rtl ||
    getPlateCreatePreset(config) !==
      getPlateCreatePreset(PLATE_DEFAULT_CREATE_CONFIG);
  const [locked, setLocked] = React.useState<ReadonlySet<CreateLockField>>(
    () => new Set()
  );
  const [getCodeOpen, setGetCodeOpen] = React.useState(false);
  const [sheetOpen, setSheetOpen] = React.useState(false);
  const actions = useCreateActions({
    config,
    locked,
    onPick,
    onRedo,
    onUndo,
    shortcutRef,
  });
  const externalFontDependencies = React.useMemo(
    () =>
      theme.fonts
        .filter((font) => !LOCAL_FONT_DEPENDENCIES.has(font.dependency))
        .map((font) => font.dependency),
    [theme]
  );

  React.useEffect(() => {
    ensureExternalFontStylesheets(externalFontDependencies);
  }, [externalFontDependencies]);

  const toggleLock = (field: CreateLockField) =>
    setLocked((current) => {
      const next = new Set(current);

      if (!next.delete(field)) next.add(field);

      return next;
    });
  const stackRows = (
    <StackRows
      config={config}
      isMobile={isMobile}
      locked={locked}
      more={more}
      onPick={onPick}
      onPreview={onPreview}
      onPreviewEnd={onPreviewEnd}
      onToggleLock={toggleLock}
      rows={primary}
    />
  );
  const desktopGetCodeButton = (
    <Button
      className="w-full"
      onClick={() => setGetCodeOpen(true)}
      type="button"
    >
      Get Code
    </Button>
  );
  const mobileGetCodeButton = (
    <Button
      className="h-11 w-full"
      onClick={() => setGetCodeOpen(true)}
      type="button"
    >
      Get Code
    </Button>
  );

  return (
    <>
      <aside
        aria-label="Customize editor"
        className="dark isolate z-10 hidden min-h-0 w-(--customizer-width) shrink-0 flex-col self-stretch overflow-hidden rounded-[calc(var(--radius)*1.8)] bg-card text-sm text-card-foreground shadow-sm ring-1 ring-border md:flex"
        data-slot="card"
      >
        <div
          className="no-scrollbar flex min-h-0 flex-1 scroll-fade-b flex-col gap-3 overflow-y-auto p-3"
          data-slot="card-content"
        >
          <section className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-xs font-medium text-muted-foreground">
                Editor
              </h2>
              <CreateMenu
                canRedo={canRedo}
                canUndo={canUndo}
                onOpenPreset={() => actions.setPresetOpen(true)}
                onRandomize={actions.randomize}
                onRedo={onRedo}
                onReset={() => actions.setResetOpen(true)}
                onToggleTheme={actions.toggleTheme}
                onUndo={onUndo}
              />
            </div>
            <EditorGrid config={config} onPick={onPick} />
            <ProBridge />
          </section>
          <div aria-hidden="true" className="-mx-3 h-px shrink-0 bg-border" />
          <section className="flex flex-col gap-1.5">
            <h2 className="text-xs font-medium text-muted-foreground">
              Stack &amp; Theme
            </h2>
            {stackRows}
          </section>
        </div>
        <div
          className="mt-auto flex flex-col gap-2 border-t bg-muted/30 p-3"
          data-slot="card-footer"
        >
          <div className="grid grid-cols-2 gap-2">
            <Button
              className="shadow-none"
              onClick={() => actions.setPresetOpen(true)}
              size="sm"
              type="button"
              variant="outline"
            >
              Open Preset
            </Button>
            <Button
              className="shadow-none"
              onClick={actions.randomize}
              size="sm"
              type="button"
              variant="outline"
            >
              Shuffle
            </Button>
          </div>
          {desktopGetCodeButton}
        </div>
      </aside>
      <div
        className="grid shrink-0 grid-cols-2 gap-2 pb-[max(0px,calc(env(safe-area-inset-bottom)-var(--gap)))] md:hidden"
        data-slot="mobile-dock"
      >
        <SheetRoot
          open={sheetOpen}
          presentation="sheet"
          onOpenChange={setSheetOpen}
        >
          <SheetTrigger
            render={
              <Button className="h-11 w-full" type="button" variant="outline" />
            }
          >
            <SlidersHorizontalIcon aria-hidden="true" />
            Customize
          </SheetTrigger>
          <SheetBackdrop className="bg-black/50" />
          <SheetContent className="dark flex max-h-[85dvh] flex-col gap-3 overflow-y-auto overscroll-contain rounded-t-2xl bg-card p-4 pb-[max(1rem,env(safe-area-inset-bottom))] text-card-foreground shadow-lg ring-1 ring-border outline-none">
            <MobileCustomizeSheet
              canReset={canReset}
              canUndo={canUndo}
              config={config}
              locked={locked}
              more={more}
              onGetCode={() => {
                setSheetOpen(false);
                setGetCodeOpen(true);
              }}
              onOpenPreset={() => {
                setSheetOpen(false);
                actions.setPresetOpen(true);
              }}
              onPick={onPick}
              onRandomize={actions.randomize}
              onReset={() => {
                setSheetOpen(false);
                actions.setResetOpen(true);
              }}
              onToggleLock={toggleLock}
              onUndo={onUndo}
              rows={primary}
            />
          </SheetContent>
        </SheetRoot>
        {mobileGetCodeButton}
      </div>
      <GetCodeDialog
        config={config}
        onOpenChange={setGetCodeOpen}
        onPick={onPick}
        open={getCodeOpen}
        theme={theme}
      />
      <OpenPreset
        onOpen={actions.openPreset}
        onOpenChange={actions.setPresetOpen}
        open={actions.presetOpen}
      />
      <ResetDialog
        onOpenChange={actions.setResetOpen}
        onReset={actions.reset}
        open={actions.resetOpen}
      />
    </>
  );
}
