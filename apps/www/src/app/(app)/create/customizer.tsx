'use client';

import {
  Dialog as SheetRoot,
  DialogClose as SheetClose,
  DialogContent as SheetContent,
  DialogTitle as SheetTitle,
  DialogTrigger as SheetTrigger,
} from '@ui-sdk/react/dialog';
import { LockIcon, LockOpenIcon, SlidersHorizontalIcon } from 'lucide-react';
import { useTheme } from 'next-themes';
import Link from 'next/link';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  getPlateCreateOptions,
  isPlateCreateBase,
  PLATE_CREATE_EDITORS,
  PLATE_CREATE_PRO_TEMPLATES,
  type PlateCreateConfig,
} from '@/lib/plate-create';
import {
  ensureExternalFontStylesheets,
  LOCAL_FONT_DEPENDENCIES,
  type PlateCreateTheme,
} from '@/lib/plate-create-theme-shared';
import { PLATE_REGISTRY_BASES } from '@/lib/plate-registry-styles';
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
  AccentSample,
  baseLabel,
  baseSamples,
  colorSamples,
  iconLibrarySamples,
  menuSample,
  radiusSample,
  styleSamples,
  toLabel,
} from './create-samples';
import { CliBar, GetCodeDialog } from './get-code-dialog';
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

export type CreatePatch = Partial<PlateCreateConfig>;

type PickerMenuGroup = {
  choices: ReadonlyArray<{
    disabled?: boolean;
    label: string;
    sample?: React.ReactNode;
    value: string;
  }>;
  label?: string;
  patch: (value: string) => CreatePatch;
  value: string;
};

type PickerRow = {
  groups: readonly PickerMenuGroup[];
  label: string;
  lock?: CreateLockField;
  name: string;
  previews: boolean;
  sample: React.ReactNode;
  value: string;
};

type OptionName = Exclude<
  keyof PlateCreateConfig,
  'base' | 'chartColor' | 'editor' | 'menuColor' | 'rtl'
>;

const optionLabels: Partial<Record<string, Record<string, string>>> = {
  iconLibrary: {
    hugeicons: 'HugeIcons',
    lucide: 'Lucide',
    phosphor: 'Phosphor Icons',
    remixicon: 'Remix Icon',
    tabler: 'Tabler Icons',
  },
  menuColor: {
    default: 'Default / Solid',
    'default-translucent': 'Default / Translucent',
    inverted: 'Inverted / Solid',
    'inverted-translucent': 'Inverted / Translucent',
  },
};

const getMenuColor = (inverted: boolean, translucent: boolean) =>
  `${inverted ? 'inverted' : 'default'}${translucent ? '-translucent' : ''}` as const;

function getPickerRows({
  config,
  siteDark,
  theme,
}: {
  config: PlateCreateConfig;
  siteDark: boolean;
  theme: PlateCreateTheme;
}) {
  const options = getPlateCreateOptions(config);
  const vars = siteDark ? theme.cssVars.dark : theme.cssVars.light;
  const bodyFont = theme.fonts.find(
    ({ variable }) => variable !== '--font-heading'
  );
  const headingFont =
    theme.fonts.find(({ variable }) => variable === '--font-heading') ??
    bodyFont;
  const inverted = config.menuColor.startsWith('inverted');
  const translucent = config.menuColor.endsWith('-translucent');
  const dot = (color: string | undefined) =>
    color && (
      <span
        className="size-4 rounded-full ring-1 ring-foreground/20"
        style={{ backgroundColor: color }}
      />
    );
  const fontSample = (
    font: { dependency: string; family: string } | undefined
  ) => (
    <span
      style={{
        fontFamily:
          font && !LOCAL_FONT_DEPENDENCIES.has(font.dependency)
            ? font.family
            : undefined,
      }}
    >
      Aa
    </span>
  );
  const option = (
    name: OptionName,
    label: string,
    sample: React.ReactNode,
    {
      choiceSamples,
      groups = [options[name]],
      lock,
    }: {
      choiceSamples?: Partial<Record<string, React.ReactNode>>;
      groups?: ReadonlyArray<readonly string[]>;
      lock?: CreateLockField;
    } = {}
  ): PickerRow => ({
    groups: groups.map((choices) => ({
      choices: choices.map((value) => ({
        disabled: name === 'menuAccent' && translucent && value === 'bold',
        label: optionLabels[name]?.[value] ?? toLabel(value),
        sample: choiceSamples?.[value],
        value,
      })),
      patch: (value) => ({ [name]: value }),
      value: config[name],
    })),
    label,
    lock,
    name,
    previews: true,
    sample,
    value:
      name === 'fontHeading' && config.fontHeading === 'inherit'
        ? toLabel(config.font)
        : (optionLabels[name]?.[config[name]] ?? toLabel(config[name])),
  });

  const primary: PickerRow[] = [
    {
      groups: [
        {
          choices: PLATE_REGISTRY_BASES.map((value) => ({
            label: baseLabel(value),
            sample: baseSamples[value],
            value,
          })),
          patch: (value) => (isPlateCreateBase(value) ? { base: value } : {}),
          value: config.base,
        },
      ],
      label: 'Base',
      name: 'base',
      previews: false,
      sample: baseSamples[config.base],
      value: baseLabel(config.base),
    },
    option('style', 'Style', styleSamples[config.style], {
      choiceSamples: styleSamples,
      lock: 'style',
    }),
    option(
      'theme',
      'Theme',
      dot(
        vars[config.theme === config.baseColor ? 'muted-foreground' : 'primary']
      ),
      {
        choiceSamples: colorSamples,
        groups: [
          options.theme.filter((value) => value === config.baseColor),
          options.theme.filter((value) => value !== config.baseColor),
        ],
        lock: 'theme',
      }
    ),
    option('radius', 'Radius', radiusSample, {
      groups: [
        options.radius.filter((value) => value === 'default'),
        options.radius.filter((value) => value !== 'default'),
      ],
      lock: 'radius',
    }),
    option('iconLibrary', 'Icons', iconLibrarySamples[config.iconLibrary], {
      choiceSamples: iconLibrarySamples,
      lock: 'iconLibrary',
    }),
  ];

  const more: PickerRow[] = [
    option('baseColor', 'Base Color', dot(vars['muted-foreground']), {
      choiceSamples: colorSamples,
    }),
    option('fontHeading', 'Heading', fontSample(headingFont)),
    option('font', 'Font', fontSample(bodyFont)),
    {
      groups: [
        {
          choices: [
            { label: 'Default', value: 'default' },
            { disabled: siteDark, label: 'Inverted', value: 'inverted' },
          ],
          label: 'Color',
          patch: (value) => ({
            menuColor: getMenuColor(value === 'inverted', translucent),
          }),
          value: inverted ? 'inverted' : 'default',
        },
        {
          choices: [
            { label: 'Solid', value: 'solid' },
            { label: 'Translucent', value: 'translucent' },
          ],
          label: 'Appearance',
          patch: (value) => ({
            menuColor: getMenuColor(inverted, value === 'translucent'),
          }),
          value: translucent ? 'translucent' : 'solid',
        },
      ],
      label: 'Menu',
      name: 'menuColor',
      previews: true,
      sample: menuSample,
      value: optionLabels.menuColor?.[config.menuColor] ?? config.menuColor,
    },
    option(
      'menuAccent',
      'Menu Accent',
      <AccentSample accent={config.menuAccent} />
    ),
  ];

  return { more, primary };
}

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

function RowSample({ sample }: { sample: React.ReactNode }) {
  return (
    <span
      aria-hidden="true"
      className="pointer-events-none flex size-4 shrink-0 items-center justify-center text-sm text-foreground select-none *:[svg]:size-4"
    >
      {sample}
    </span>
  );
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
        <div key={row.name} className="flex min-w-0 items-stretch gap-1">
          <Picker
            onOpenChange={(open) => {
              if (!open) onPreviewEnd();
            }}
          >
            <PickerTrigger
              className="flex min-w-0 flex-1 items-center gap-2"
              disabled={row.groups.flatMap((group) => group.choices).length < 2}
            >
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="text-xs text-muted-foreground">
                  {row.label}
                </span>
                <span className="truncate text-sm font-medium">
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
          {row.lock ? (
            <LockButton
              label={row.label}
              locked={locked.has(row.lock)}
              onToggle={() => row.lock && onToggleLock(row.lock)}
            />
          ) : (
            <span
              aria-hidden="true"
              className="w-7 shrink-0 pointer-coarse:w-11"
            />
          )}
        </div>
      ))}
      <Picker
        onOpenChange={(open) => {
          if (!open) onPreviewEnd();
        }}
      >
        <PickerTrigger className="flex h-8 items-center justify-between gap-2 py-0 text-xs font-medium text-muted-foreground hover:text-foreground data-open:text-foreground">
          More
          <span className="truncate font-normal">Color, fonts, menu, RTL</span>
        </PickerTrigger>
        <PickerContent align="start" side={isMobile ? 'top' : 'right'}>
          {more.map((row) => (
            <PickerSub key={row.name}>
              <PickerSubTrigger>
                <span className="shrink-0">{row.label}</span>
                <span className="ms-auto min-w-0 truncate text-xs text-muted-foreground">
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
            RTL
          </PickerCheckboxItem>
        </PickerContent>
      </Picker>
    </>
  );
}

function LockButton({
  label,
  locked,
  onToggle,
}: {
  label: string;
  locked: boolean;
  onToggle: () => void;
}) {
  const Icon = locked ? LockIcon : LockOpenIcon;

  return (
    <button
      aria-label={`Lock ${label}`}
      aria-pressed={locked}
      className={cn(
        'flex w-7 shrink-0 cursor-pointer items-center justify-center rounded-md transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:w-11',
        locked
          ? 'bg-secondary text-foreground ring-1 ring-foreground/20'
          : 'text-muted-foreground/70 hover:bg-muted hover:text-foreground'
      )}
      onClick={onToggle}
      title={locked ? `Unlock ${label}` : `Lock ${label}`}
      type="button"
    >
      <Icon aria-hidden="true" className="size-3.5" />
    </button>
  );
}

function ProBridge() {
  return (
    <div className="flex min-w-0 items-center gap-2 text-xs">
      <span className="rounded-sm bg-muted px-1.5 py-0.5 text-[10px]/none font-semibold tracking-wide text-muted-foreground uppercase ring-1 ring-border">
        Pro
      </span>
      {PLATE_CREATE_PRO_TEMPLATES.map((item) => (
        <a
          key={item.name}
          className="rounded-sm text-muted-foreground underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring"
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
        className="ms-auto rounded-sm text-muted-foreground/80 underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring"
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
    <div aria-label="Editor" className="grid grid-cols-2 gap-1" role="group">
      {PLATE_CREATE_EDITORS.map((item) => {
        const active = config.editor === item.name;

        return (
          <button
            key={item.name}
            aria-pressed={active}
            className={cn(
              'h-8 cursor-pointer truncate rounded-md px-2.5 text-start text-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
              active
                ? 'bg-secondary font-medium text-foreground ring-1 ring-foreground/20'
                : 'text-muted-foreground hover:bg-muted hover:text-foreground'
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

  React.useEffect(() => {
    const open = () => setGetCodeOpen(true);

    window.addEventListener('plate-create:open-get-code', open);

    return () => window.removeEventListener('plate-create:open-get-code', open);
  }, []);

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
      className="h-9 w-full"
      onClick={() => setGetCodeOpen(true)}
      type="button"
      variant="outline"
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
        className="isolate z-10 hidden max-h-full min-h-0 w-(--customizer-width) shrink-0 flex-col self-start overflow-hidden rounded-[calc(var(--radius)*1.8)] bg-card text-sm text-card-foreground shadow-sm ring-1 ring-border md:flex"
        data-slot="card"
      >
        <div
          className="no-scrollbar flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3"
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
          className="flex flex-col gap-2 border-t bg-muted/40 p-3"
          data-slot="card-footer"
        >
          <div className="grid grid-cols-2 gap-2">
            <Button
              onClick={() => actions.setPresetOpen(true)}
              size="sm"
              type="button"
              variant="outline"
            >
              Open Preset
            </Button>
            <Button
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
        className="flex shrink-0 flex-col gap-2 md:hidden"
        data-slot="mobile-dock"
      >
        <CliBar
          className="h-11 rounded-xl bg-card ring-1 ring-border"
          compact
          config={config}
        />
        <div className="grid grid-cols-2 gap-2">
          <SheetRoot
            open={sheetOpen}
            presentation="sheet"
            onOpenChange={setSheetOpen}
          >
            <SheetTrigger
              render={
                <Button
                  className="h-11 w-full"
                  type="button"
                  variant="outline"
                />
              }
            >
              <SlidersHorizontalIcon aria-hidden="true" />
              Customize
            </SheetTrigger>
            <SheetContent className="flex max-h-[85dvh] flex-col gap-3 overflow-y-auto overscroll-contain rounded-t-2xl bg-popover p-4 pb-[max(1rem,env(safe-area-inset-bottom))] text-popover-foreground shadow-lg ring-1 ring-border outline-none">
              <div className="flex items-center justify-between gap-2">
                <SheetTitle className="text-base font-semibold">
                  Customize
                </SheetTitle>
                <SheetClose
                  render={
                    <Button
                      className="pointer-coarse:min-h-11"
                      size="sm"
                      type="button"
                      variant="ghost"
                    />
                  }
                >
                  Done
                </SheetClose>
              </div>
              <div className="flex flex-col gap-1.5">{stackRows}</div>
              <div className="grid grid-cols-2 gap-2">
                <Button
                  className="h-11"
                  onClick={() => {
                    setSheetOpen(false);
                    actions.setPresetOpen(true);
                  }}
                  type="button"
                  variant="outline"
                >
                  Open Preset
                </Button>
                <Button
                  className="h-11"
                  onClick={actions.randomize}
                  type="button"
                  variant="outline"
                >
                  Shuffle
                </Button>
              </div>
            </SheetContent>
          </SheetRoot>
          {mobileGetCodeButton}
        </div>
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
