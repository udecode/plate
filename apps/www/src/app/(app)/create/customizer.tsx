'use client';

import {
  Dialog as SheetRoot,
  DialogClose as SheetClose,
  DialogContent as SheetContent,
  DialogTitle as SheetTitle,
  DialogTrigger as SheetTrigger,
} from '@ui-sdk/react/dialog';
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  LockIcon,
  LockOpenIcon,
  SlidersHorizontalIcon,
} from 'lucide-react';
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
import { GetCodeDialog } from './get-code-dialog';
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
  const vars = theme.cssVars.dark;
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
        className="size-4 rounded-full ring-1 ring-white/20"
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
      className="pointer-events-none flex size-4 shrink-0 items-center justify-center text-sm text-neutral-200 select-none *:[svg]:size-4"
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
        'absolute top-1/2 right-8 z-10 flex size-7 -translate-y-1/2 cursor-pointer items-center justify-center rounded-md opacity-0 transition-[color,background-color,opacity] outline-none group-focus-within/row:opacity-100 group-hover/row:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-white/40 data-[locked=true]:opacity-100 pointer-coarse:size-11 pointer-coarse:opacity-100',
        locked
          ? 'bg-white/14 text-white ring-1 ring-white/20'
          : 'text-neutral-400 hover:bg-white/10 hover:text-white'
      )}
      data-locked={locked}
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

function MobileCustomizeSheet({
  config,
  locked,
  more,
  onGetCode,
  onOpenPreset,
  onPick,
  onRandomize,
  onToggleLock,
  rows,
}: {
  config: PlateCreateConfig;
  locked: ReadonlySet<CreateLockField>;
  more: readonly PickerRow[];
  onGetCode: () => void;
  onOpenPreset: () => void;
  onPick: (patch: CreatePatch) => void;
  onRandomize: () => void;
  onToggleLock: (field: CreateLockField) => void;
  rows: readonly PickerRow[];
}) {
  const [drill, setDrill] = React.useState<string | null>(null);
  const allRows = React.useMemo(() => [...rows, ...more], [more, rows]);
  const activeRow =
    drill && drill !== 'more'
      ? (allRows.find((row) => row.name === drill) ?? null)
      : null;
  const fromMore = activeRow
    ? more.some((row) => row.name === activeRow.name)
    : false;

  if (activeRow) {
    return (
      <>
        <div className="flex items-center justify-between gap-2">
          <button
            className="inline-flex min-h-11 cursor-pointer items-center gap-1 rounded-md px-1 text-sm font-medium text-neutral-300 outline-none hover:text-white focus-visible:ring-2 focus-visible:ring-white/80"
            onClick={() => setDrill(fromMore ? 'more' : null)}
            type="button"
          >
            <ChevronLeftIcon aria-hidden="true" className="size-4" />
            <span>{fromMore ? 'More' : 'Customize'}</span>
          </button>
          <SheetTitle className="text-base font-semibold">
            {activeRow.label}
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
        <div
          className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto overscroll-contain"
          role="listbox"
        >
          {activeRow.groups.map((group, groupIndex) => (
            <React.Fragment key={group.label ?? groupIndex}>
              {groupIndex > 0 && (
                <div className="my-1 h-px shrink-0 bg-white/10" />
              )}
              {group.label && (
                <div className="px-2 pt-1.5 pb-1 text-xs font-medium text-neutral-400">
                  {group.label}
                </div>
              )}
              {group.choices.map((choice) => {
                const selected = group.value === choice.value;

                return (
                  <button
                    key={choice.value}
                    aria-selected={selected}
                    className={cn(
                      'flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-left text-sm font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-white/80 disabled:pointer-events-none disabled:opacity-40',
                      selected
                        ? 'bg-white/12 text-white'
                        : 'text-neutral-200 hover:bg-white/8 hover:text-white'
                    )}
                    disabled={choice.disabled}
                    onClick={() => {
                      onPick(group.patch(choice.value));
                      setDrill(fromMore ? 'more' : null);
                    }}
                    role="option"
                    type="button"
                  >
                    {choice.sample && (
                      <span
                        aria-hidden="true"
                        className="flex size-4 shrink-0 items-center justify-center text-neutral-200 *:[svg]:size-4"
                      >
                        {choice.sample}
                      </span>
                    )}
                    <span className="min-w-0 flex-1 truncate">
                      {choice.label}
                    </span>
                    {selected && (
                      <CheckIcon
                        aria-hidden="true"
                        className="size-4 shrink-0"
                      />
                    )}
                  </button>
                );
              })}
            </React.Fragment>
          ))}
        </div>
      </>
    );
  }

  if (drill === 'more') {
    return (
      <>
        <div className="flex items-center justify-between gap-2">
          <button
            className="inline-flex min-h-11 cursor-pointer items-center gap-1 rounded-md px-1 text-sm font-medium text-neutral-300 outline-none hover:text-white focus-visible:ring-2 focus-visible:ring-white/80"
            onClick={() => setDrill(null)}
            type="button"
          >
            <ChevronLeftIcon aria-hidden="true" className="size-4" />
            <span>Customize</span>
          </button>
          <SheetTitle className="text-base font-semibold">More</SheetTitle>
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
        <div className="flex flex-col gap-1.5">
          {more.map((row) => (
            <button
              key={row.name}
              className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-2 rounded-lg bg-white/[0.03] px-2.5 py-1.5 text-left ring-1 ring-white/10 transition-[background-color,box-shadow] outline-none hover:bg-white/[0.07] focus-visible:ring-2 focus-visible:ring-white/80"
              onClick={() => setDrill(row.name)}
              type="button"
            >
              <span className="text-sm font-medium text-neutral-100">
                {row.label}
              </span>
              <span className="flex min-w-0 items-center gap-1.5 text-xs text-neutral-400">
                <span className="truncate">{row.value}</span>
                <ChevronRightIcon
                  aria-hidden="true"
                  className="size-4 shrink-0"
                />
              </span>
            </button>
          ))}
          <button
            aria-pressed={config.rtl}
            className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-2 rounded-lg bg-white/[0.03] px-2.5 py-1.5 text-left ring-1 ring-white/10 transition-[background-color,box-shadow] outline-none hover:bg-white/[0.07] focus-visible:ring-2 focus-visible:ring-white/80"
            onClick={() => onPick({ rtl: !config.rtl })}
            type="button"
          >
            <span className="text-sm font-medium text-neutral-100">RTL</span>
            <span className="text-xs text-neutral-400">
              {config.rtl ? 'On' : 'Off'}
            </span>
          </button>
        </div>
      </>
    );
  }

  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <SheetTitle className="text-base font-semibold">Customize</SheetTitle>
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
      <div className="flex flex-col gap-1.5">
        {rows.map((row) => {
          const isLocked = row.lock ? locked.has(row.lock) : false;

          return (
            <div key={row.name} className="relative min-w-0">
              <button
                className="relative flex min-h-11 w-full min-w-0 cursor-pointer items-center gap-2 rounded-lg bg-white/[0.03] px-2.5 py-1.5 text-left ring-1 ring-white/10 transition-[background-color,box-shadow] outline-none hover:bg-white/[0.07] focus-visible:ring-2 focus-visible:ring-white/80 disabled:cursor-default disabled:opacity-50"
                disabled={
                  row.groups.flatMap((group) => group.choices).length < 2
                }
                onClick={() => setDrill(row.name)}
                type="button"
              >
                <span
                  className={cn(
                    'flex min-w-0 flex-1 flex-col',
                    row.lock && 'pe-12'
                  )}
                >
                  <span className="text-[11px] text-neutral-400">
                    {row.label}
                  </span>
                  <span className="truncate text-sm font-medium text-neutral-50">
                    {row.value}
                  </span>
                </span>
                <RowSample sample={row.sample} />
              </button>
              {row.lock && (
                <LockButton
                  label={row.label}
                  locked={isLocked}
                  onToggle={() => row.lock && onToggleLock(row.lock)}
                />
              )}
            </div>
          );
        })}
        <button
          className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-2 rounded-lg bg-white/[0.03] px-2.5 py-0 text-xs font-medium text-neutral-300 ring-1 ring-white/10 transition-[background-color,box-shadow] outline-none hover:bg-white/[0.07] hover:text-white focus-visible:ring-2 focus-visible:ring-white/80"
          onClick={() => setDrill('more')}
          type="button"
        >
          <span>More</span>
          <span className="flex min-w-0 items-center gap-1 font-normal text-neutral-400">
            <span className="truncate">Color, fonts, menu, RTL</span>
            <ChevronRightIcon
              aria-hidden="true"
              className="size-3.5 shrink-0"
            />
          </span>
        </button>
      </div>
      <div className="flex flex-col gap-2">
        <div className="grid grid-cols-2 gap-2">
          <Button
            className="h-11 border-0 bg-white/[0.04] text-neutral-200 shadow-none ring-1 ring-white/12 hover:bg-white/10 hover:text-white dark:hover:bg-white/10"
            onClick={onOpenPreset}
            type="button"
            variant="ghost"
          >
            Open Preset
          </Button>
          <Button
            className="h-11 border-0 bg-white/[0.04] text-neutral-200 shadow-none ring-1 ring-white/12 hover:bg-white/10 hover:text-white dark:hover:bg-white/10"
            onClick={onRandomize}
            type="button"
            variant="ghost"
          >
            Shuffle
          </Button>
        </div>
        <Button
          className="h-11 w-full bg-neutral-50 font-medium text-neutral-950 shadow-xs hover:bg-neutral-200"
          onClick={onGetCode}
          type="button"
        >
          Get Code
        </Button>
      </div>
    </>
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
