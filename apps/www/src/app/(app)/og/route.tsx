import { ImageResponse } from 'next/og';
import * as React from 'react';

import { siteConfig } from '@/config/site';
import { verifyOgSignature } from '@/lib/og-signature';

export const maxDuration = 10;

const OG_CACHE_CONTROL = 'public, max-age=86400, s-maxage=31536000, immutable';
const INVALID_OG_CACHE_CONTROL = 'public, max-age=300, s-maxage=86400';
const ALLOWED_OG_QUERY_PARAMS = new Set(['description', 'sig', 'title']);

type OgFontAsset = {
  data: Buffer;
  name: string;
  style: 'normal';
  weight: 400 | 600;
};

let defaultOgImagePromise: Promise<ArrayBuffer> | null = null;
let fontAssetsPromise: Promise<OgFontAsset[]> | null = null;

function loadAssets(): Promise<OgFontAsset[]> {
  fontAssetsPromise ??= (async () => {
    const [
      { base64Font: normal },
      { base64Font: mono },
      { base64Font: semibold },
    ] = await Promise.all([
      import('./geist-regular-otf.json').then((mod) => mod.default || mod),
      import('./geistmono-regular-otf.json').then((mod) => mod.default || mod),
      import('./geist-semibold-otf.json').then((mod) => mod.default || mod),
    ]);

    return [
      {
        data: Buffer.from(normal, 'base64'),
        name: 'Geist',
        style: 'normal' as const,
        weight: 400 as const,
      },
      {
        data: Buffer.from(mono, 'base64'),
        name: 'Geist Mono',
        style: 'normal' as const,
        weight: 400 as const,
      },
      {
        data: Buffer.from(semibold, 'base64'),
        name: 'Geist',
        style: 'normal' as const,
        weight: 600 as const,
      },
    ];
  })().catch((error: unknown) => {
    fontAssetsPromise = null;
    throw error;
  });

  return fontAssetsPromise;
}

function normalizeText(value: string | null): string {
  return value ? value.trim().replaceAll(/\s+/g, ' ') : '';
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;

  const slice = text.slice(0, maxChars - 1);
  const lastSpace = slice.lastIndexOf(' ');
  const cutoff =
    lastSpace >= Math.floor(maxChars * 0.6) ? lastSpace : maxChars - 1;

  return `${slice.slice(0, cutoff).replace(/[\s,.;:-]+$/, '')}…`;
}

function getTitleTypography(length: number) {
  if (length <= 22) return { fontSize: 76, lineHeight: 1.1 };
  if (length <= 42) return { fontSize: 60, lineHeight: 1.12 };
  if (length <= 72) return { fontSize: 48, lineHeight: 1.15 };

  return { fontSize: 40, lineHeight: 1.18 };
}

function getDescriptionTypography(length: number) {
  if (length <= 90) return { fontSize: 36, lineHeight: 1.4 };
  if (length <= 150) return { fontSize: 32, lineHeight: 1.45 };

  return { fontSize: 28, lineHeight: 1.45 };
}

async function renderOgImage(title: string, description: string) {
  const titleTypography = getTitleTypography(title.length);
  const descriptionTypography = getDescriptionTypography(description.length);
  const fonts = await loadAssets();

  return new ImageResponse(
    <div
      style={{ fontFamily: 'Geist' }}
      tw="flex h-full w-full bg-black text-white"
    >
      <div tw="flex border absolute border-stone-700 border-dashed inset-y-0 left-16 w-[1px]" />
      <div tw="flex border absolute border-stone-700 border-dashed inset-y-0 right-16 w-[1px]" />
      <div tw="flex border absolute border-stone-700 inset-x-0 h-[1px] top-16" />
      <div tw="flex border absolute border-stone-700 inset-x-0 h-[1px] bottom-16" />
      <div tw="flex absolute flex-row bottom-24 right-24 text-white">
        <svg
          aria-hidden="true"
          fill="none"
          height={48}
          stroke="currentColor"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="2"
          viewBox="0 0 24 24"
          width={48}
          xmlns="http://www.w3.org/2000/svg"
        >
          <path d="M5 12h14" />
        </svg>
      </div>
      <div
        style={{ gap: 24 }}
        tw="flex flex-col absolute justify-center overflow-hidden left-32 top-24 bottom-24 w-[896px]"
      >
        <div
          style={{
            display: 'block',
            fontSize: titleTypography.fontSize,
            fontWeight: 600,
            letterSpacing: '-0.04em',
            lineClamp: 3,
            lineHeight: titleTypography.lineHeight,
            maxHeight: Math.ceil(
              titleTypography.fontSize * titleTypography.lineHeight * 3
            ),
            overflow: 'hidden',
            textWrap: title.length <= 42 ? 'balance' : 'wrap',
          }}
          tw="tracking-tight text-white"
        >
          {title}
        </div>
        {description ? (
          <div
            style={{
              display: 'block',
              fontSize: descriptionTypography.fontSize,
              fontWeight: 400,
              lineClamp: 4,
              lineHeight: descriptionTypography.lineHeight,
              maxHeight: Math.ceil(
                descriptionTypography.fontSize *
                  descriptionTypography.lineHeight *
                  4
              ),
              overflow: 'hidden',
            }}
            tw="text-stone-400"
          >
            {description}
          </div>
        ) : null}
      </div>
    </div>,
    {
      fonts,
      headers: {
        'Cache-Control': OG_CACHE_CONTROL,
      },
      height: 628,
      width: 1200,
    }
  );
}

function getDefaultOgImageBytes() {
  defaultOgImagePromise ??= renderOgImage(
    truncateText(siteConfig.name, 110),
    truncateText(siteConfig.description, 215)
  )
    .then((response) => response.arrayBuffer())
    .catch((error: unknown) => {
      defaultOgImagePromise = null;
      throw error;
    });

  return defaultOgImagePromise;
}

function invalidOgRedirect() {
  return new Response(null, {
    headers: {
      'Cache-Control': INVALID_OG_CACHE_CONTROL,
      Location: '/_og.png',
    },
    status: 308,
  });
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const hasUnexpectedParams = [...searchParams.keys()].some(
    (key) => !ALLOWED_OG_QUERY_PARAMS.has(key)
  );
  const hasDuplicateParams = [...ALLOWED_OG_QUERY_PARAMS].some(
    (key) => searchParams.getAll(key).length > 1
  );
  const hasCustomParams =
    searchParams.has('title') || searchParams.has('description');

  if (
    hasUnexpectedParams ||
    hasDuplicateParams ||
    (!hasCustomParams && searchParams.has('sig'))
  ) {
    return invalidOgRedirect();
  }

  const titleParam = searchParams.get('title') ?? '';
  const descriptionParam = searchParams.get('description') ?? '';
  const isProduction =
    process.env.VERCEL_ENV === 'production' ||
    process.env.NODE_ENV === 'production';

  if (
    hasCustomParams &&
    isProduction &&
    !verifyOgSignature(titleParam, descriptionParam, searchParams.get('sig'))
  ) {
    return invalidOgRedirect();
  }

  const rawTitle = hasCustomParams ? normalizeText(titleParam) : '';
  const rawDescription = hasCustomParams ? normalizeText(descriptionParam) : '';

  if (!rawTitle && !rawDescription) {
    const bytes = await getDefaultOgImageBytes();

    return new Response(bytes, {
      headers: {
        'Cache-Control': OG_CACHE_CONTROL,
        'Content-Type': 'image/png',
      },
      status: 200,
    });
  }

  const title = truncateText(rawTitle || siteConfig.name, 110);
  const description = rawDescription
    ? truncateText(rawDescription, 215)
    : rawTitle
      ? ''
      : truncateText(siteConfig.description, 215);

  return renderOgImage(title, description);
}
