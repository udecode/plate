'use client';

import {
  Dialog as SheetRoot,
  DialogContent as SheetContent,
  DialogTrigger as SheetTrigger,
} from '@ui-sdk/react/dialog';
import { SlidersHorizontalIcon } from 'lucide-react';
import { useTheme } from 'next-themes';
import Link from 'next/link';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  PLATE_CREATE_EDITORS,
  PLATE_CREATE_PRO_TEMPLATES,
  type PlateCreateConfig,
} from '@/lib/plate-create';
import {
  ensureExternalFontStylesheets,
  LOCAL_FONT_DEPENDENCIES,
  type PlateCreateTheme,
} from '@/lib/plate-create-theme-shared';
import { cn } from '@/lib/utils';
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
import {
  type CreatePatch,
  getPickerRows,
  LockButton,
  type PickerRow,
  RowSample,
} from './customizer-rows';
import { GetCodeDialog } from './get-code-dialog';
import { MobileCustomizeSheet } from './mobile-customize-sheet';
import {
  Picker,
  PickerCheckboxItem,
  PickerContent,
  PickerGroup,
  PickerLabel,
  PickerRadioGroup,
  PickerRadioItem,
  PickerSeparator,
  PickerSub,
  PickerSubContent,
  PickerSubTrigger,
  PickerTrigger,
} from './picker';

export type { CreatePatch } from './customizer-rows';

type PickerHandlers = {
  isMobile: boolean;
  onPick: (patch: CreatePatch) => void;
  onPreview: (patch: CreatePatch) => void;
  onPreviewEnd: () => void;
};

function ChoiceGroups({
  isMobile,
  onPick,
  onPreview,
  row,
}: Omit<PickerHandlers, 'onPreviewEnd'> & { row: PickerRow }) {
  return row.groups.map((group, groupIndex) => (
    <React.Fragment key={group.label ?? groupIndex}>
      {groupIndex > 0 && <PickerSeparator />}
      <PickerGroup>
        {group.label && <PickerLabel>{group.label}</PickerLabel>}
        <PickerRadioGroup
          value={group.value}
          onItemPreview={
            row.previews && !isMobile
              ? (value) => onPreview(group.patch(value))
              : undefined
          }
          onValueChange={(value) => onPick(group.patch(value))}
        >
          {group.choices.map((choice) => (
            <PickerRadioItem
              key={choice.value}
              closeOnSelect={isMobile}
              disabled={choice.disabled}
              label={choice.label}
              sample={choice.sample}
              value={choice.value}
            >
              {choice.label}
            </PickerRadioItem>
          ))}
        </PickerRadioGroup>
      </PickerGroup>
    </React.Fragment>
  ));
}

function StackRows({
  config,
  isMobile,
  locked,
  more,
  onPick,
  onPreview,
  onPreviewEnd,
  onToggleLock,
  rows,
}: PickerHandlers & {
  config: PlateCreateConfig;
  locked: ReadonlySet<CreateLockField>;
  more: readonly PickerRow[];
  onToggleLock: (field: CreateLockField) => void;
  rows: readonly PickerRow[];
}) {
  const handlers = { isMobile, onPick, onPreview };

  return (
    <>
      {rows.map((row) => (
        <div key={row.name} className="group/row relative min-w-0">
          <Picker
            onOpenChange={(open) => {
              if (!open) onPreviewEnd();
            }}
          >
            <PickerTrigger
              className="flex items-center gap-2"
              disabled={row.groups.flatMap((group) => group.choices).length < 2}
            >
              <span
                className={cn(
                  'flex min-w-0 flex-1 flex-col',
                  row.lock && 'pe-8 pointer-coarse:pe-12'
                )}
              >
                <span className="text-[11px]/4 text-neutral-400">
                  {row.label}
                </span>
                <span className="truncate text-sm font-medium text-neutral-50">
                  {row.value}
                </span>
              </span>
              <RowSample sample={row.sample} />
            </PickerTrigger>
            <PickerContent
              align="start"
              side={isMobile ? 'bottom' : 'right'}
              onMouseLeave={row.previews ? onPreviewEnd : undefined}
            >
              <ChoiceGroups row={row} {...handlers} />
            </PickerContent>
          </Picker>
          {row.lock && (
            <LockButton
              label={row.label}
              locked={locked.has(row.lock)}
              onToggle={() => row.lock && onToggleLock(row.lock)}
            />
          )}
        </div>
      ))}
      <Picker
        onOpenChange={(open) => {
          if (!open) onPreviewEnd();
        }}
      >
        <PickerTrigger className="flex h-9 items-center justify-between gap-2 py-0 text-xs font-medium text-neutral-300 hover:text-white data-open:text-white">
          More
          <span className="truncate font-normal text-neutral-500">
            Color, fonts, menu, RTL
          </span>
        </PickerTrigger>
        <PickerContent align="start" side={isMobile ? 'top' : 'right'}>
          {more.map((row) => (
            <PickerSub key={row.name}>
              <PickerSubTrigger>
                <span className="shrink-0">{row.label}</span>
                <span className="ms-auto min-w-0 truncate text-xs text-neutral-400">
                  {row.value}
                </span>
              </PickerSubTrigger>
              <PickerSubContent
                onMouseLeave={row.previews ? onPreviewEnd : undefined}
              >
                <ChoiceGroups row={row} {...handlers} />
              </PickerSubContent>
            </PickerSub>
          ))}
          <PickerSeparator />
          <PickerCheckboxItem
            checked={config.rtl}
            closeOnSelect={isMobile}
            onCheckedChange={(rtl) => onPick({ rtl })}
            value="rtl"
          >
            <span className="shrink-0">RTL</span>
            <span className="ms-auto text-xs text-neutral-400">
              {config.rtl ? 'On' : 'Off'}
            </span>
          </PickerCheckboxItem>
        </PickerContent>
      </Picker>
    </>
  );
}

function ProBridge() {
  return (
    <div className="flex min-w-0 items-center gap-2 text-xs">
      <span className="rounded-sm bg-white/8 px-1.5 py-0.5 text-[10px]/none font-semibold tracking-wide text-neutral-300 uppercase ring-1 ring-white/12">
        Pro
      </span>
      {PLATE_CREATE_PRO_TEMPLATES.map((item) => (
        <a
          key={item.name}
          className="rounded-sm text-neutral-400 underline-offset-4 outline-none hover:text-white hover:underline focus-visible:ring-2 focus-visible:ring-white/40"
          href={item.href}
          rel="noreferrer"
          target="_blank"
          title={item.description}
        >
          {item.title}
          <span className="sr-only"> live demo (opens in new tab)</span>
        </a>
      ))}
      <Link
        className="ms-auto rounded-sm text-neutral-500 underline-offset-4 outline-none hover:text-white hover:underline focus-visible:ring-2 focus-visible:ring-white/40"
        href={PLATE_CREATE_PRO_TEMPLATES[0].pricingHref}
      >
        Pricing
      </Link>
    </div>
  );
}

function EditorGrid({
  config,
  onPick,
}: {
  config: PlateCreateConfig;
  onPick: (patch: CreatePatch) => void;
}) {
  return (
    <div
      aria-label="Editor"
      className="grid grid-cols-2 gap-1 rounded-xl bg-white/[0.04] p-1 ring-1 ring-white/8"
      role="group"
    >
      {PLATE_CREATE_EDITORS.map((item) => {
        const active = config.editor === item.name;

        return (
          <button
            key={item.name}
            aria-pressed={active}
            className={cn(
              'h-8 cursor-pointer truncate rounded-lg px-2.5 text-start text-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-white/40',
              active
                ? 'bg-white/14 font-medium text-white shadow-xs ring-1 ring-white/16'
                : 'text-neutral-400 hover:bg-white/[0.06] hover:text-neutral-100'
            )}
            onClick={() => onPick({ editor: item.name })}
            title={item.description}
            type="button"
          >
            {item.shortTitle}
          </button>
        );
      })}
    </div>
  );
}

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
      className="h-9 w-full bg-neutral-50 font-medium text-neutral-950 shadow-xs hover:bg-neutral-200"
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
        className="dark isolate z-10 hidden h-full min-h-0 w-(--customizer-width) shrink-0 flex-col self-stretch overflow-hidden rounded-[calc(var(--radius)*1.8)] bg-neutral-950/95 text-sm text-neutral-100 shadow-sm ring-1 ring-white/12 md:flex dark:bg-card/95 dark:ring-white/14"
        data-slot="card"
      >
        <div
          className="no-scrollbar flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3"
          data-slot="card-content"
        >
          <section className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-xs font-medium text-neutral-400">Editor</h2>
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
          <div aria-hidden="true" className="-mx-3 h-px shrink-0 bg-white/10" />
          <section className="flex flex-col gap-1.5">
            <h2 className="text-xs font-medium text-neutral-400">
              Stack &amp; Theme
            </h2>
            {stackRows}
          </section>
        </div>
        <div
          className="mt-auto flex flex-col gap-2 border-t border-white/10 bg-white/[0.02] p-3"
          data-slot="card-footer"
        >
          <div className="grid grid-cols-2 gap-2">
            <Button
              className="border-0 bg-white/[0.04] text-neutral-200 shadow-none ring-1 ring-white/12 hover:bg-white/10 hover:text-white dark:hover:bg-white/10"
              onClick={() => actions.setPresetOpen(true)}
              size="sm"
              type="button"
              variant="ghost"
            >
              Open Preset
            </Button>
            <Button
              className="border-0 bg-white/[0.04] text-neutral-200 shadow-none ring-1 ring-white/12 hover:bg-white/10 hover:text-white dark:hover:bg-white/10"
              onClick={actions.randomize}
              size="sm"
              type="button"
              variant="ghost"
            >
              Shuffle
            </Button>
          </div>
          {desktopGetCodeButton}
        </div>
      </aside>
      <div
        className="grid shrink-0 grid-cols-2 gap-2 md:hidden"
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
          <SheetContent className="dark flex max-h-[85dvh] flex-col gap-3 overflow-y-auto overscroll-contain rounded-t-2xl bg-neutral-950 p-4 pb-[max(1rem,env(safe-area-inset-bottom))] text-neutral-100 shadow-lg ring-1 ring-white/15 outline-none">
            <MobileCustomizeSheet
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
              onToggleLock={toggleLock}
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
