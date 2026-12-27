import type * as React from 'react';

import type { PlateCreateConfig } from '@/lib/plate-create';
import type {
  PlateRegistryBase,
  PlateRegistryStyleName,
} from '@/lib/plate-registry-styles';

const outline = {
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
} as const;

export const styleSamples: Record<PlateRegistryStyleName, React.ReactNode> = {
  luma: (
    <svg viewBox="0 0 24 24" {...outline} strokeLinejoin="round">
      <path d="M2 12C2 8.134 5.134 5 9 5H15C18.866 5 22 8.134 22 12C22 15.866 18.866 19 15 19H9C5.134 19 2 15.866 2 12Z" />
    </svg>
  ),
  lyra: (
    <svg viewBox="0 0 24 24" {...outline}>
      <path d="M7.84308 3.80211C9.8718 2.6007 10.8862 2 12 2C13.1138 2 14.1282 2.6007 16.1569 3.80211L16.8431 4.20846C18.8718 5.40987 19.8862 6.01057 20.4431 7C21 7.98943 21 9.19084 21 11.5937V12.4063C21 14.8092 21 16.0106 20.4431 17C19.8862 17.9894 18.8718 18.5901 16.8431 19.7915L16.1569 20.1979C14.1282 21.3993 13.1138 22 12 22C10.8862 22 9.8718 21.3993 7.84308 20.1979L7.15692 19.7915C5.1282 18.5901 4.11384 17.9894 3.55692 17C3 16.0106 3 14.8092 3 12.4063V11.5937C3 9.19084 3 7.98943 3.55692 7C4.11384 6.01057 5.1282 5.40987 7.15692 4.20846L7.84308 3.80211Z" />
    </svg>
  ),
  maia: (
    <svg viewBox="0 0 24 24" {...outline} strokeLinejoin="round">
      <circle cx="12" cy="12" r="10" />
    </svg>
  ),
  mira: (
    <svg viewBox="0 0 24 24" {...outline} strokeLinejoin="round">
      <path d="M5.92089 5.92089C8.15836 3.68342 9.2771 2.56468 10.5857 2.19562C11.5105 1.93479 12.4895 1.93479 13.4143 2.19562C14.7229 2.56468 15.8416 3.68342 18.0791 5.92089C20.3166 8.15836 21.4353 9.2771 21.8044 10.5857C22.0652 11.5105 22.0652 12.4895 21.8044 13.4143C21.4353 14.7229 20.3166 15.8416 18.0791 18.0791C15.8416 20.3166 14.7229 21.4353 13.4143 21.8044C12.4895 22.0652 11.5105 22.0652 10.5857 21.8044C9.2771 21.4353 8.15836 20.3166 5.92089 18.0791C3.68342 15.8416 2.56468 14.7229 2.19562 13.4143C1.93479 12.4895 1.93479 11.5105 2.19562 10.5857C2.56468 9.2771 3.68342 8.15836 5.92089 5.92089Z" />
    </svg>
  ),
  nova: (
    <svg viewBox="0 0 24 24" {...outline} strokeLinejoin="round">
      <path d="M2 12C2 9.19974 2 7.79961 2.54497 6.73005C3.02433 5.78924 3.78924 5.02433 4.73005 4.54497C5.79961 4 7.19974 4 10 4H14C16.8003 4 18.2004 4 19.27 4.54497C20.2108 5.02433 20.9757 5.78924 21.455 6.73005C22 7.79961 22 9.19974 22 12C22 14.8003 22 16.2004 21.455 17.27C20.9757 18.2108 20.2108 18.9757 19.27 19.455C18.2004 20 16.8003 20 14 20H10C7.19974 20 5.79961 20 4.73005 19.455C3.78924 18.9757 3.02433 18.2108 2.54497 17.27C2 16.2004 2 14.8003 2 12Z" />
    </svg>
  ),
  rhea: (
    <svg viewBox="0 0 24 24" {...outline} strokeLinejoin="round">
      <path d="M3 12C3 9.79086 4.79086 8 7 8H17C19.2091 8 21 9.79086 21 12C21 14.2091 19.2091 16 17 16H7C4.79086 16 3 14.2091 3 12Z" />
    </svg>
  ),
  sera: (
    <svg viewBox="0 0 24 24" {...outline}>
      <rect height="18" width="18" x="3" y="3" />
    </svg>
  ),
  vega: (
    <svg viewBox="0 0 24 24" {...outline}>
      <path d="M2.5 12C2.5 7.52166 2.5 5.28249 3.89124 3.89124C5.28249 2.5 7.52166 2.5 12 2.5C16.4783 2.5 18.7175 2.5 20.1088 3.89124C21.5 5.28249 21.5 7.52166 21.5 12C21.5 16.4783 21.5 18.7175 20.1088 20.1088C18.7175 21.5 16.4783 21.5 12 21.5C7.52166 21.5 5.28249 21.5 3.89124 20.1088C2.5 18.7175 2.5 16.4783 2.5 12Z" />
    </svg>
  ),
};

export const baseSamples: Record<PlateRegistryBase, React.ReactNode> = {
  base: (
    <svg fill="currentColor" viewBox="0 0 17 24">
      <path d="M9.5001 7.01537C9.2245 6.99837 9 7.22385 9 7.49999V23C13.4183 23 17 19.4183 17 15C17 10.7497 13.6854 7.27351 9.5001 7.01537Z" />
      <path d="M8 9.8V12V23C3.58172 23 0 19.0601 0 14.2V12V1C4.41828 1 8 4.93989 8 9.8Z" />
    </svg>
  ),
  radix: (
    <svg fill="currentColor" viewBox="0 0 24 24">
      <path d="M11.52 24a7.68 7.68 0 0 1-7.68-7.68 7.68 7.68 0 0 1 7.68-7.68V24Zm0-24v7.68H3.84V0h7.68Zm4.8 7.68a3.84 3.84 0 1 1 0-7.68 3.84 3.84 0 0 1 0 7.68Z" />
    </svg>
  ),
  'ui-sdk': (
    <svg fill="currentColor" viewBox="0 0 24 24">
      <path d="M3 1.5h5.5v11a3.5 3.5 0 0 0 7 0v-11H21v11a9 9 0 0 1-18 0v-11Z" />
    </svg>
  ),
};

const swatch = (color: string) => (
  <span
    className="size-3 rounded-full ring-1 ring-input"
    style={{ backgroundColor: color }}
  />
);

export const colorSamples = {
  amber: swatch('oklch(76.9% 0.188 70.08)'),
  blue: swatch('oklch(62.3% 0.214 259.815)'),
  cyan: swatch('oklch(71.5% 0.143 215.221)'),
  emerald: swatch('oklch(69.6% 0.17 162.48)'),
  fuchsia: swatch('oklch(66.7% 0.295 322.15)'),
  gray: swatch('oklch(55.1% 0.027 264.364)'),
  green: swatch('oklch(72.3% 0.219 149.579)'),
  indigo: swatch('oklch(58.5% 0.233 277.117)'),
  lime: swatch('oklch(76.8% 0.233 130.85)'),
  mauve: swatch('oklch(54.2% 0.034 322.5)'),
  mist: swatch('oklch(56% 0.021 213.5)'),
  neutral: swatch('oklch(55.6% 0 0)'),
  olive: swatch('oklch(58% 0.031 107.3)'),
  orange: swatch('oklch(70.5% 0.213 47.604)'),
  pink: swatch('oklch(65.6% 0.241 354.308)'),
  purple: swatch('oklch(62.7% 0.265 303.9)'),
  red: swatch('oklch(63.7% 0.237 25.331)'),
  rose: swatch('oklch(64.5% 0.246 16.439)'),
  sky: swatch('oklch(68.5% 0.169 237.323)'),
  stone: swatch('oklch(55.3% 0.013 58.071)'),
  taupe: swatch('oklch(54.7% 0.021 43.1)'),
  teal: swatch('oklch(70.4% 0.14 182.503)'),
  violet: swatch('oklch(60.6% 0.25 292.717)'),
  yellow: swatch('oklch(79.5% 0.184 86.047)'),
  zinc: swatch('oklch(55.2% 0.016 285.938)'),
} satisfies Record<PlateCreateConfig['theme'], React.ReactNode>;

export const iconLibrarySamples: Record<
  PlateCreateConfig['iconLibrary'],
  React.ReactNode
> = {
  hugeicons: (
    <svg
      viewBox="0 0 24 24"
      {...outline}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M2 9.5H22" />
      <path d="M20.5 9.5H3.5L4.23353 15.3682C4.59849 18.2879 4.78097 19.7477 5.77343 20.6239C6.76589 21.5 8.23708 21.5 11.1795 21.5H12.8205C15.7629 21.5 17.2341 21.5 18.2266 20.6239C19.219 19.7477 19.4015 18.2879 19.7665 15.3682L20.5 9.5Z" />
      <path d="M5 9C5 5.41015 8.13401 2.5 12 2.5C15.866 2.5 19 5.41015 19 9" />
    </svg>
  ),
  lucide: (
    <svg
      viewBox="0 0 24 24"
      {...outline}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M14 12a4 4 0 0 0-8 0 8 8 0 1 0 16 0 11.97 11.97 0 0 0-4-8.944" />
      <path d="M10 12a4 4 0 0 0 8 0 8 8 0 1 0-16 0 11.97 11.97 0 0 0 4.063 9" />
    </svg>
  ),
  phosphor: (
    <svg
      viewBox="0 0 32 32"
      {...outline}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M9 5h9v16H9zm9 16v9a9 9 0 0 1-9-9M9 5l9 16m0 0h1a8 8 0 0 0 0-16h-1" />
    </svg>
  ),
  remixicon: (
    <svg fill="currentColor" viewBox="0 0 24 24">
      <path d="M12 2C17.5228 2 22 6.47715 22 12C22 15.3137 19.3137 18 16 18C12.6863 18 10 15.3137 10 12C10 11.4477 9.55228 11 9 11C8.44772 11 8 11.4477 8 12C8 16.4183 11.5817 20 16 20C16.8708 20 17.7084 19.8588 18.4932 19.6016C16.7458 21.0956 14.4792 22 12 22C6.6689 22 2.3127 17.8283 2.0166 12.5713C2.23647 9.45772 4.83048 7 8 7C11.3137 7 14 9.68629 14 13C14 13.5523 14.4477 14 15 14C15.5523 14 16 13.5523 16 13C16 8.58172 12.4183 5 8 5C6.50513 5 5.1062 5.41032 3.90918 6.12402C5.72712 3.62515 8.67334 2 12 2Z" />
    </svg>
  ),
  tabler: (
    <svg fill="none" viewBox="0 0 32 32">
      <path
        d="M31.288 7.107A8.83 8.83 0 0 0 24.893.712a55.9 55.9 0 0 0-17.786 0A8.83 8.83 0 0 0 .712 7.107a55.9 55.9 0 0 0 0 17.786 8.83 8.83 0 0 0 6.395 6.395c5.895.95 11.89.95 17.786 0a8.83 8.83 0 0 0 6.395-6.395c.95-5.895.95-11.89 0-17.786"
        fill="currentColor"
      />
      <path
        className="fill-card"
        d="m17.884 9.076 1.5-2.488 6.97 6.977-2.492 1.494zm-7.96 3.127 7.814-.909 3.91 3.66-.974 7.287-9.582 2.159a3.06 3.06 0 0 1-2.17-.329l5.244-4.897c.91.407 2.003.142 2.587-.626.584-.77.488-1.818-.226-2.484s-1.84-.755-2.664-.21c-.823.543-1.107 1.562-.67 2.412l-5.245 4.89a2.53 2.53 0 0 1-.339-2.017z"
      />
    </svg>
  ),
};

export const radiusSample = (
  <svg
    className="rotate-90"
    viewBox="0 0 24 24"
    {...outline}
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M4 20v-5C4 8.925 8.925 4 15 4h5" />
  </svg>
);

export const menuSample = (
  <svg viewBox="0 0 24 24" {...outline} strokeLinecap="round">
    <path d="M4 5L16 5" />
    <path d="M4 12L20 12" />
    <path d="M4 19L12 19" />
  </svg>
);

export function AccentSample({
  accent,
}: {
  accent: PlateCreateConfig['menuAccent'];
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      {...outline}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {[
        'M19 12.1294L12.9388 18.207C11.1557 19.9949 10.2641 20.8889 9.16993 20.9877C8.98904 21.0041 8.80705 21.0041 8.62616 20.9877C7.53195 20.8889 6.64039 19.9949 4.85726 18.207L2.83687 16.1811C1.72104 15.0622 1.72104 13.2482 2.83687 12.1294M19 12.1294L10.9184 4.02587M19 12.1294H2.83687M10.9184 4.02587L2.83687 12.1294M10.9184 4.02587L8.89805 2',
        'M22 20C22 21.1046 21.1046 22 20 22C18.8954 22 18 21.1046 18 20C18 18.8954 20 17 20 17C20 17 22 18.8954 22 20Z',
      ].map((d) => (
        <path
          key={d}
          className="fill-muted-foreground/30 data-[accent=bold]:fill-foreground"
          d={d}
          data-accent={accent}
        />
      ))}
    </svg>
  );
}

const wordLabels: Record<string, string> = {
  dm: 'DM',
  eb: 'EB',
  ibm: 'IBM',
  jetbrains: 'JetBrains',
};

export const toLabel = (value: string) =>
  value === 'inherit'
    ? 'Same as body'
    : value
        .split('-')
        .map(
          (word) => wordLabels[word] ?? word[0].toUpperCase() + word.slice(1)
        )
        .join(' ');

export const baseLabel = (base: PlateRegistryBase) =>
  base === 'ui-sdk' ? 'UI SDK' : base === 'base' ? 'Base UI' : 'Radix';
