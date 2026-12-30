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

export const PLATE_EDITOR_THEME_TOKENS = {
  dark: {
    'editor-insert': 'oklch(0.765 0.177 163.223)',
    'editor-suggestion-1': 'oklch(0.845 0.143 164.978)',
    'editor-suggestion-2': 'oklch(0.811 0.111 293.571)',
    'editor-suggestion-3': 'oklch(0.828 0.111 230.318)',
    'editor-suggestion-4': 'oklch(0.833 0.145 321.434)',
    'editor-suggestion-5': 'oklch(0.837 0.128 66.29)',
    'editor-suggestion-6': 'oklch(0.865 0.127 207.078)',
    'editor-suggestion-7': 'oklch(0.785 0.115 274.713)',
    'editor-suggestion-8': 'oklch(0.841 0.138 128.85)',
  },
  light: {
    'editor-insert': 'oklch(0.508 0.118 165.612)',
    'editor-suggestion-1': 'oklch(0.432 0.095 166.913)',
    'editor-suggestion-2': 'oklch(0.432 0.232 292.759)',
    'editor-suggestion-3': 'oklch(0.443 0.11 240.79)',
    'editor-suggestion-4': 'oklch(0.452 0.211 324.591)',
    'editor-suggestion-5': 'oklch(0.47 0.157 37.304)',
    'editor-suggestion-6': 'oklch(0.45 0.085 224.283)',
    'editor-suggestion-7': 'oklch(0.398 0.195 277.366)',
    'editor-suggestion-8': 'oklch(0.448 0.119 131.328)',
  },
  theme: {
    'color-editor-delete': 'var(--editor-delete, var(--destructive))',
    'color-editor-insert': 'var(--editor-insert)',
    'color-editor-primary': 'var(--editor-primary, var(--primary))',
    'color-editor-suggestion-1': 'var(--editor-suggestion-1)',
    'color-editor-suggestion-2': 'var(--editor-suggestion-2)',
    'color-editor-suggestion-3': 'var(--editor-suggestion-3)',
    'color-editor-suggestion-4': 'var(--editor-suggestion-4)',
    'color-editor-suggestion-5': 'var(--editor-suggestion-5)',
    'color-editor-suggestion-6': 'var(--editor-suggestion-6)',
    'color-editor-suggestion-7': 'var(--editor-suggestion-7)',
    'color-editor-suggestion-8': 'var(--editor-suggestion-8)',
  },
} as const;

const formatCssBlock = (
  selector: string,
  vars: Record<string, string>
): string => {
  const lines = Object.entries(vars).map(
    ([name, value]) =>
      `  ${name.startsWith('--') ? name : `--${name}`}: ${value};`
  );

  return `${selector} {\n${lines.join('\n')}\n}`;
};

export function formatPlateCreateThemeCss(theme: PlateCreateTheme): string {
  const lightVars: Record<string, string> = {
    ...theme.cssVars.light,
    ...PLATE_EDITOR_THEME_TOKENS.light,
  };
  const darkVars: Record<string, string> = {
    ...theme.cssVars.dark,
    ...PLATE_EDITOR_THEME_TOKENS.dark,
  };
  const themeVars: Record<string, string> = {
    ...theme.cssVars.theme,
    ...PLATE_EDITOR_THEME_TOKENS.theme,
  };

  return [
    formatCssBlock(':root', lightVars),
    formatCssBlock('.dark', darkVars),
    formatCssBlock('@theme inline', themeVars),
  ].join('\n\n');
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
