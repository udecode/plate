import { cacheLife } from 'next/cache';
import { z } from 'zod';

import {
  getPlateCreatePreset,
  type PlateCreateConfig,
  readPlateCreateConfig,
} from '@/lib/plate-create';
import {
  DEFAULT_PLATE_CREATE_THEME,
  isDefaultPlateCreateThemeConfig,
  type PlateCreateTheme,
} from '@/lib/plate-create-theme-shared';

const SHADCN_URL = 'https://ui.shadcn.com';

const StyleTagValueSchema = z.string().regex(/^[^;{}<>]*$/);
const CssVarsSchema = z.record(
  z.string().regex(/^(?:--)?[a-z0-9-]+$/),
  StyleTagValueSchema
);

const InitSchema = z.object({
  cssVars: z.object({
    dark: CssVarsSchema,
    light: CssVarsSchema,
    theme: CssVarsSchema.optional(),
  }),
  registryDependencies: z.array(z.string()).default([]),
});

const FontItemSchema = z.object({
  font: z.object({
    dependency: z.string().regex(/^@fontsource(?:-variable)?\/[a-z0-9-]+$/),
    family: StyleTagValueSchema,
    variable: z.string().regex(/^--font-[a-z]+$/),
  }),
});

const AnswerSchema = z.object({ error: z.string().trim() });

export class ShadcnAnswerError extends Error {
  readonly retryAfterMs?: number;
  readonly status: number;

  constructor(
    url: string,
    status: number,
    answer: string | undefined,
    retryAfterMs?: number
  ) {
    super(`${url} answered ${status}${answer ? `: ${answer}` : ''}`);
    this.name = 'ShadcnAnswerError';
    this.retryAfterMs = retryAfterMs;
    this.status = status;
  }
}

export type { PlateCreateTheme } from '@/lib/plate-create-theme-shared';

export async function getCachedPlateCreateTheme(
  base: PlateCreateConfig['base'],
  preset: string
): Promise<PlateCreateTheme> {
  'use cache';
  cacheLife('days');

  const config = readPlateCreateConfig({ base, preset });

  if (isDefaultPlateCreateThemeConfig(config)) {
    return DEFAULT_PLATE_CREATE_THEME;
  }

  return fetchPlateCreateTheme(base, preset);
}

export async function fetchPlateCreateTheme(
  base: PlateCreateConfig['base'],
  preset: string
): Promise<PlateCreateTheme> {
  const config = readPlateCreateConfig({ base, preset });
  const normalizedPreset = getPlateCreatePreset(config);
  const init = InitSchema.parse(
    await fetchJson(
      `${SHADCN_URL}/init?${getInitParams(config, normalizedPreset)}`
    )
  );
  const fetchFont = async (name: string) =>
    FontItemSchema.parse(
      await fetchJson(
        `${SHADCN_URL}/r/styles/${config.base}-${config.style}/${name}.json`
      )
    ).font;
  const fontDeps = init.registryDependencies.filter((name) =>
    /^font-[a-z0-9-]+$/.test(name)
  );
  const needsMonoFetch = !fontDeps.includes('font-geist-mono');
  const fetchedFonts = await Promise.all(
    (needsMonoFetch ? [...fontDeps, 'font-geist-mono'] : fontDeps).map(
      fetchFont
    )
  );
  const fonts = fetchedFonts.slice(0, fontDeps.length);
  // shadcn's Next template loads Geist Mono as --font-mono, and only a mono
  // body font replaces it.
  const monoFont = fonts.some(({ variable }) => variable === '--font-mono')
    ? null
    : (fetchedFonts[fontDeps.length] ?? null);

  return { cssVars: init.cssVars, fonts, monoFont };
}

// The query shadcn's CLI sends for `create --preset`, without `track`, so a
// preview is not counted as an install.
function getInitParams(config: PlateCreateConfig, preset: string) {
  const params = new URLSearchParams({
    base: config.base,
    style: config.style,
    baseColor: config.baseColor,
    theme: config.theme,
    iconLibrary: config.iconLibrary,
    font: config.font,
    rtl: 'false',
    menuAccent: config.menuAccent,
    menuColor: config.menuColor,
    radius: config.radius,
  });

  if (config.chartColor && config.chartColor !== 'neutral') {
    params.set('chartColor', config.chartColor);
  }
  if (config.fontHeading !== 'inherit') {
    params.set('fontHeading', config.fontHeading);
  }

  params.set('preset', preset);

  return params;
}

function parseRetryAfterMs(header: string | null): number | undefined {
  if (!header) return undefined;

  const trimmed = header.trim();

  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed);

    return Number.isFinite(seconds) ? seconds * 1000 : undefined;
  }

  const timestamp = Date.parse(trimmed);

  return Number.isNaN(timestamp)
    ? undefined
    : Math.max(0, timestamp - Date.now());
}

const SHADCN_FETCH_TIMEOUT_MS = 4000;

async function fetchJson(url: string): Promise<unknown> {
  const response = await fetch(url, {
    next: { revalidate: 86_400 },
    signal: AbortSignal.timeout(SHADCN_FETCH_TIMEOUT_MS),
  });

  if (!response.ok) {
    const answer = AnswerSchema.safeParse(
      await response.json().catch(() => null)
    );

    throw new ShadcnAnswerError(
      url,
      response.status,
      answer.data?.error,
      parseRetryAfterMs(response.headers.get('retry-after'))
    );
  }

  return response.json();
}
