import {
  getPlateCreatePreset,
  PLATE_DEFAULT_CREATE_CONFIG,
  type PlateCreateConfig,
} from '@/lib/plate-create';

export type PlateCreateThemeFont = {
  dependency: string;
  family: string;
  variable: string;
};

export type PlateCreateTheme = {
  cssVars: {
    dark: Record<string, string>;
    light: Record<string, string>;
    theme?: Record<string, string>;
  };
  fonts: PlateCreateThemeFont[];
  monoFont: PlateCreateThemeFont | null;
};

export const DEFAULT_PLATE_CREATE_PRESET = getPlateCreatePreset(
  PLATE_DEFAULT_CREATE_CONFIG
);

// Fonts already bundled via next/font/local in src/lib/fonts.ts.
export const LOCAL_FONT_DEPENDENCIES = new Set([
  '@fontsource-variable/geist-mono',
  '@fontsource-variable/inter',
]);

// Identical across ui-sdk, radix, and base for the default preset (`b0`).
export const DEFAULT_PLATE_CREATE_THEME: PlateCreateTheme = {
  cssVars: {
    dark: {
      accent: 'oklch(0.269 0 0)',
      'accent-foreground': 'oklch(0.985 0 0)',
      background: 'oklch(0.145 0 0)',
      border: 'oklch(1 0 0 / 10%)',
      card: 'oklch(0.205 0 0)',
      'card-foreground': 'oklch(0.985 0 0)',
      'chart-1': 'oklch(0.87 0 0)',
      'chart-2': 'oklch(0.556 0 0)',
      'chart-3': 'oklch(0.439 0 0)',
      'chart-4': 'oklch(0.371 0 0)',
      'chart-5': 'oklch(0.269 0 0)',
      destructive: 'oklch(0.704 0.191 22.216)',
      foreground: 'oklch(0.985 0 0)',
      input: 'oklch(1 0 0 / 15%)',
      muted: 'oklch(0.269 0 0)',
      'muted-foreground': 'oklch(0.708 0 0)',
      popover: 'oklch(0.205 0 0)',
      'popover-foreground': 'oklch(0.985 0 0)',
      primary: 'oklch(0.922 0 0)',
      'primary-foreground': 'oklch(0.205 0 0)',
      ring: 'oklch(0.556 0 0)',
      secondary: 'oklch(0.269 0 0)',
      'secondary-foreground': 'oklch(0.985 0 0)',
      sidebar: 'oklch(0.205 0 0)',
      'sidebar-accent': 'oklch(0.269 0 0)',
      'sidebar-accent-foreground': 'oklch(0.985 0 0)',
      'sidebar-border': 'oklch(1 0 0 / 10%)',
      'sidebar-foreground': 'oklch(0.985 0 0)',
      'sidebar-primary': 'oklch(0.488 0.243 264.376)',
      'sidebar-primary-foreground': 'oklch(0.985 0 0)',
      'sidebar-ring': 'oklch(0.556 0 0)',
    },
    light: {
      accent: 'oklch(0.97 0 0)',
      'accent-foreground': 'oklch(0.205 0 0)',
      background: 'oklch(1 0 0)',
      border: 'oklch(0.922 0 0)',
      card: 'oklch(1 0 0)',
      'card-foreground': 'oklch(0.145 0 0)',
      'chart-1': 'oklch(0.87 0 0)',
      'chart-2': 'oklch(0.556 0 0)',
      'chart-3': 'oklch(0.439 0 0)',
      'chart-4': 'oklch(0.371 0 0)',
      'chart-5': 'oklch(0.269 0 0)',
      destructive: 'oklch(0.577 0.245 27.325)',
      foreground: 'oklch(0.145 0 0)',
      input: 'oklch(0.922 0 0)',
      muted: 'oklch(0.97 0 0)',
      'muted-foreground': 'oklch(0.556 0 0)',
      popover: 'oklch(1 0 0)',
      'popover-foreground': 'oklch(0.145 0 0)',
      primary: 'oklch(0.205 0 0)',
      'primary-foreground': 'oklch(0.985 0 0)',
      radius: '0.625rem',
      ring: 'oklch(0.708 0 0)',
      secondary: 'oklch(0.97 0 0)',
      'secondary-foreground': 'oklch(0.205 0 0)',
      sidebar: 'oklch(0.985 0 0)',
      'sidebar-accent': 'oklch(0.97 0 0)',
      'sidebar-accent-foreground': 'oklch(0.205 0 0)',
      'sidebar-border': 'oklch(0.922 0 0)',
      'sidebar-foreground': 'oklch(0.145 0 0)',
      'sidebar-primary': 'oklch(0.205 0 0)',
      'sidebar-primary-foreground': 'oklch(0.985 0 0)',
      'sidebar-ring': 'oklch(0.708 0 0)',
    },
    theme: {
      '--font-heading': 'var(--font-sans)',
    },
  },
  fonts: [
    {
      dependency: '@fontsource-variable/inter',
      family: "'Inter Variable', sans-serif",
      variable: '--font-sans',
    },
  ],
  monoFont: {
    dependency: '@fontsource-variable/geist-mono',
    family: "'Geist Mono Variable', monospace",
    variable: '--font-mono',
  },
};

export function getPlateCreateThemeKey(config: PlateCreateConfig) {
  return [
    config.base,
    config.style,
    config.baseColor,
    config.theme,
    config.chartColor ?? 'neutral',
    config.font,
    config.fontHeading,
    config.menuAccent,
    config.menuColor,
    config.radius,
  ].join('|');
}

export function isDefaultPlateCreateThemeConfig(config: PlateCreateConfig) {
  return (
    config.style === PLATE_DEFAULT_CREATE_CONFIG.style &&
    config.baseColor === PLATE_DEFAULT_CREATE_CONFIG.baseColor &&
    config.theme === PLATE_DEFAULT_CREATE_CONFIG.theme &&
    (config.chartColor ?? 'neutral') ===
      (PLATE_DEFAULT_CREATE_CONFIG.chartColor ?? 'neutral') &&
    config.font === PLATE_DEFAULT_CREATE_CONFIG.font &&
    config.fontHeading === PLATE_DEFAULT_CREATE_CONFIG.fontHeading &&
    config.menuAccent === PLATE_DEFAULT_CREATE_CONFIG.menuAccent &&
    config.menuColor === PLATE_DEFAULT_CREATE_CONFIG.menuColor &&
    config.radius === PLATE_DEFAULT_CREATE_CONFIG.radius
  );
}

export function ensureExternalFontStylesheets(dependencies: readonly string[]) {
  if (typeof document === 'undefined') return;

  for (const dependency of dependencies) {
    if (
      document.head.querySelector(
        `link[data-plate-create-font="${dependency}"]`
      )
    ) {
      continue;
    }

    const link = document.createElement('link');

    link.dataset.plateCreateFont = dependency;
    link.href = `https://cdn.jsdelivr.net/npm/${dependency}/index.css`;
    link.rel = 'stylesheet';
    document.head.append(link);
  }
}
