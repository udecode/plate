'use client';

import {
  ArrowRightIcon,
  ArrowUpRightIcon,
  LockIcon,
  LockOpenIcon,
} from 'lucide-react';
import Link from 'next/link';
import * as React from 'react';

import {
  getPlateCreateOptions,
  isPlateCreateBase,
  PLATE_CREATE_PRO_TEMPLATES,
  type PlateCreateConfig,
} from '@/lib/plate-create';
import {
  LOCAL_FONT_DEPENDENCIES,
  type PlateCreateTheme,
} from '@/lib/plate-create-theme-shared';
import { PLATE_REGISTRY_BASES } from '@/lib/plate-registry-styles';
import { cn } from '@/lib/utils';

import type { CreateLockField } from './create-actions';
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

export type CreatePatch = Partial<PlateCreateConfig>;

export type PickerMenuGroup = {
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

export type PickerRow = {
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

export function getPickerRows({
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

const PRO_LINK =
  'inline-flex items-center font-medium transition-colors outline-none hover:text-white focus-visible:ring-2 focus-visible:ring-white/80 motion-reduce:transition-none max-md:h-11 max-md:px-2.5';

/** Links the rail and the phone sheet to the live Pro templates. */
export function ProBridge() {
  return (
    <div
      className="flex min-w-0 items-center gap-x-1.5 gap-y-2 text-xs max-md:text-sm md:flex-wrap md:pt-1"
      data-slot="create-pro-bridge"
    >
      <span className="shrink-0 rounded-sm bg-white/10 px-1.5 py-1 text-[10px]/none font-semibold tracking-wide text-neutral-100 uppercase ring-1 ring-white/16">
        Pro
      </span>
      <span className="font-medium text-neutral-400 max-md:hidden">
        Templates
      </span>
      <Link
        className={cn(
          PRO_LINK,
          'group/pricing ms-auto h-6 shrink-0 gap-1 rounded-md px-2 text-neutral-50 hover:bg-white/10 max-md:order-last'
        )}
        href={PLATE_CREATE_PRO_TEMPLATES[0].pricingHref}
      >
        Pricing
        <ArrowRightIcon
          aria-hidden="true"
          className="size-3 text-neutral-400 transition-[color,transform] duration-150 group-hover/pricing:translate-x-0.5 group-hover/pricing:text-white motion-reduce:transition-none motion-reduce:group-hover/pricing:translate-x-0"
        />
      </Link>
      <div className="flex min-w-0 md:grid md:basis-full md:grid-cols-3 md:gap-1.5">
        {PLATE_CREATE_PRO_TEMPLATES.map((item) => (
          <a
            key={item.name}
            className={cn(
              PRO_LINK,
              'group/pro h-7 justify-center gap-1 rounded-lg text-neutral-300 hover:bg-white/[0.07] md:bg-white/[0.03] md:ring-1 md:ring-white/10'
            )}
            href={item.href}
            rel="noreferrer"
            target="_blank"
            title={item.description}
          >
            {item.title}
            <ArrowUpRightIcon
              aria-hidden="true"
              className="size-3 text-neutral-400 transition-colors group-hover/pro:text-neutral-200 max-md:hidden"
            />
            <span className="sr-only"> live demo (opens in new tab)</span>
          </a>
        ))}
      </div>
    </div>
  );
}

export function RowSample({ sample }: { sample: React.ReactNode }) {
  return (
    <span
      aria-hidden="true"
      className="pointer-events-none flex size-4 shrink-0 items-center justify-center text-sm text-neutral-200 select-none *:[svg]:size-4"
    >
      {sample}
    </span>
  );
}

export function LockButton({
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
        'absolute top-1/2 right-8 z-10 flex size-7 -translate-y-1/2 cursor-pointer items-center justify-center rounded-md opacity-0 transition-[color,background-color,opacity] outline-none group-focus-within/row:opacity-100 group-hover/row:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-white/80 data-[locked=true]:opacity-100 pointer-coarse:size-11 pointer-coarse:opacity-100',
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
