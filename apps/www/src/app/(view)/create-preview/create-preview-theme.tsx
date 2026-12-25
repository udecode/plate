'use client';

import {
  type PlateCreateConfig,
  readPlateCreateConfig,
} from '@/lib/plate-create';
import {
  LOCAL_FONT_DEPENDENCIES,
  type PlateCreateTheme,
  type PlateCreateThemeFont,
} from '@/lib/plate-create-theme-shared';
import type { PlateRegistryStyleName } from '@/lib/plate-registry-styles';

export type PreviewTheme = PlateCreateTheme & {
  preset: string;
  themeKey: string;
};

const STYLE_LOADERS: Partial<
  Record<PlateRegistryStyleName, () => Promise<unknown>>
> = {
  luma: () => import('./styles/luma.css'),
  lyra: () => import('./styles/lyra.css'),
  maia: () => import('./styles/maia.css'),
  mira: () => import('./styles/mira.css'),
  rhea: () => import('./styles/rhea.css'),
  sera: () => import('./styles/sera.css'),
  vega: () => import('./styles/vega.css'),
};

const loadedStyles = new Set<PlateRegistryStyleName>(['nova']);
export const themeCache = new Map<string, PlateCreateTheme>();
const themeRequests = new Map<string, Promise<PlateCreateTheme>>();

export function loadPreviewTheme(
  base: PlateCreateConfig['base'],
  preset: string,
  themeKey: string
) {
  const inFlight = themeRequests.get(themeKey);

  if (inFlight) return inFlight;

  const request = fetch(
    `/api/create/theme?${new URLSearchParams({ base, preset })}`
  )
    .then(async (response) => {
      if (!response.ok) throw new Error(`theme ${response.status}`);

      const loaded = (await response.json()) as PlateCreateTheme;
      themeCache.set(themeKey, loaded);

      return loaded;
    })
    .finally(() => {
      themeRequests.delete(themeKey);
    });

  themeRequests.set(themeKey, request);

  return request;
}

export function ensureStyleLoaded(style: PlateRegistryStyleName) {
  if (loadedStyles.has(style)) return;
  loadedStyles.add(style);
  void STYLE_LOADERS[style]?.();
}

const isLocalDefaultFont = (font: PlateCreateThemeFont) =>
  (font.dependency === '@fontsource-variable/inter' &&
    font.variable === '--font-sans') ||
  (font.dependency === '@fontsource-variable/geist-mono' &&
    font.variable === '--font-mono');

export const getExternalFontDependencies = ({
  fonts,
  monoFont,
}: PlateCreateTheme): string[] => {
  const deps = new Set<string>();

  for (const font of [...fonts, ...(monoFont ? [monoFont] : [])]) {
    if (
      !LOCAL_FONT_DEPENDENCIES.has(font.dependency) ||
      !isLocalDefaultFont(font)
    ) {
      deps.add(font.dependency);
    }
  }

  return [...deps];
};

const toDeclarations = (vars: Record<string, string>) =>
  Object.entries(vars)
    .map(
      ([name, value]) =>
        `${name.startsWith('--') ? name : `--${name}`}: ${value};`
    )
    .join(' ');

export const getThemeCss = ({ cssVars, fonts, monoFont }: PlateCreateTheme) =>
  [
    `:root { ${toDeclarations({
      ...cssVars.light,
      ...cssVars.theme,
      ...(monoFont && !isLocalDefaultFont(monoFont)
        ? { [monoFont.variable]: monoFont.family }
        : null),
      ...Object.fromEntries(
        fonts.flatMap((font) => {
          if (isLocalDefaultFont(font)) return [];
          // shadcn's install puts a mono or serif body font's utility class on
          // <html>, so the preview's font-sans text takes that font too.
          return font.variable === '--font-heading'
            ? [[font.variable, font.family]]
            : [
                [font.variable, font.family],
                ['--font-sans', font.family],
              ];
        })
      ),
    })} }`,
    `.dark { ${toDeclarations(cssVars.dark)} }`,
  ].join('\n');

export function applyMenuTargetStyle(
  element: Element,
  inverted: boolean,
  translucent: boolean
) {
  element.classList.toggle('dark', inverted);

  if (translucent && element.hasAttribute('data-menu-translucent')) {
    element.classList.add('cn-menu-translucent');
    element.removeAttribute('data-menu-translucent');
  } else if (
    !translucent &&
    element.classList.contains('cn-menu-translucent')
  ) {
    element.classList.remove('cn-menu-translucent');
    element.setAttribute('data-menu-translucent', '');
  }
}

export function readSearchConfig(search: string) {
  return readPlateCreateConfig(Object.fromEntries(new URLSearchParams(search)));
}

export function PreviewContentFallback() {
  return (
    <div
      aria-busy="true"
      className="flex min-h-screen flex-col bg-background p-4 sm:p-6"
    >
      <div className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-4">
        <div className="h-10 rounded-lg border bg-muted/40" />
        <div className="flex-1 rounded-xl border bg-card/80 p-6">
          <div className="h-7 w-2/5 rounded-md bg-muted/60" />
          <div className="mt-4 space-y-2.5">
            <div className="h-4 w-full rounded bg-muted/40" />
            <div className="h-4 w-5/6 rounded bg-muted/40" />
            <div className="h-4 w-3/4 rounded bg-muted/40" />
          </div>
        </div>
      </div>
    </div>
  );
}
