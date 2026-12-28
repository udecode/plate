import { ImageResponse } from 'next/og';
import * as React from 'react';

export const BOOK_DEMO_OG_ALT =
  'Live Book Studio: Edit all 61 chapters of Pride and Prejudice in one live paginated book.';
export const BOOK_DEMO_OG_SIZE = { height: 628, width: 1200 } as const;
export const BOOK_DEMO_OG_CONTENT_TYPE = 'image/png';

async function loadFonts() {
  const [
    { base64Font: normal },
    { base64Font: mono },
    { base64Font: semibold },
  ] = await Promise.all([
    import('@/app/(app)/og/geist-regular-otf.json').then(
      (mod) => mod.default || mod
    ),
    import('@/app/(app)/og/geistmono-regular-otf.json').then(
      (mod) => mod.default || mod
    ),
    import('@/app/(app)/og/geist-semibold-otf.json').then(
      (mod) => mod.default || mod
    ),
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
}

export async function renderBookDemoOgImage() {
  const fonts = await loadFonts();

  return new ImageResponse(
    <div
      style={{ fontFamily: 'Geist' }}
      tw="relative flex h-full w-full bg-black text-white"
    >
      <div tw="absolute inset-y-0 left-16 flex w-[1px] border border-dashed border-stone-800" />
      <div tw="absolute inset-y-0 right-16 flex w-[1px] border border-dashed border-stone-800" />
      <div tw="absolute inset-x-0 top-16 flex h-[1px] border border-stone-800" />
      <div tw="absolute inset-x-0 bottom-16 flex h-[1px] border border-stone-800" />

      <div tw="flex h-full w-full items-center justify-between px-28 py-24">
        <div style={{ gap: 20 }} tw="flex w-[610px] flex-col">
          <div
            style={{ fontFamily: 'Geist Mono', letterSpacing: '0.08em' }}
            tw="flex items-center text-[18px] text-stone-400 uppercase"
          >
            PLATE · LIVE BOOK STUDIO
          </div>
          <div
            style={{
              fontSize: 72,
              fontWeight: 600,
              letterSpacing: '-0.04em',
              lineHeight: 1.06,
            }}
            tw="flex text-white"
          >
            Live Book Studio
          </div>
          <div
            style={{
              fontSize: 30,
              fontWeight: 400,
              lineHeight: 1.38,
            }}
            tw="flex text-stone-400"
          >
            Edit all 61 chapters of Pride and Prejudice in one live paginated
            book.
          </div>
          <div
            style={{ fontFamily: 'Geist Mono', gap: 14 }}
            tw="mt-3 flex items-center text-[18px] text-stone-300"
          >
            <span tw="rounded-md border border-stone-700 bg-stone-900 px-3 py-1">
              121,497 words
            </span>
            <span tw="rounded-md border border-stone-700 bg-stone-900 px-3 py-1">
              3D page flip
            </span>
            <span tw="rounded-md border border-stone-700 bg-stone-900 px-3 py-1">
              MIT
            </span>
          </div>
        </div>

        <div tw="flex h-[340px] w-[350px] overflow-hidden rounded-2xl border border-stone-700 bg-stone-950 p-4 shadow-2xl">
          <div tw="flex h-full w-1/2 flex-col justify-between border-r border-stone-800 bg-stone-900/80 p-5">
            <div style={{ gap: 10 }} tw="flex flex-col">
              <div
                style={{ fontFamily: 'Geist Mono', letterSpacing: '0.12em' }}
                tw="flex text-[11px] text-stone-400"
              >
                CHAPTER I
              </div>
              <div tw="flex h-2 w-full rounded bg-stone-600/80" />
              <div tw="flex h-2 w-5/6 rounded bg-stone-700/80" />
              <div tw="flex h-2 w-full rounded bg-stone-700/80" />
              <div tw="flex h-2 w-4/5 rounded bg-stone-700/80" />
              <div tw="mt-2 flex h-2 w-full rounded bg-stone-700/60" />
              <div tw="flex h-2 w-11/12 rounded bg-stone-700/60" />
              <div tw="flex h-2 w-3/4 rounded bg-stone-700/60" />
            </div>
            <div
              style={{ fontFamily: 'Geist Mono' }}
              tw="flex text-[12px] text-stone-500"
            >
              p. 1
            </div>
          </div>

          <div tw="flex h-full w-1/2 flex-col justify-between bg-stone-900/50 p-5">
            <div style={{ gap: 10 }} tw="flex flex-col">
              <div
                style={{ fontFamily: 'Geist Mono', letterSpacing: '0.12em' }}
                tw="flex text-[11px] text-stone-500"
              >
                PRIDE & PREJUDICE
              </div>
              <div tw="flex h-2 w-full rounded bg-stone-700/80" />
              <div tw="flex h-2 w-11/12 rounded bg-stone-700/80" />
              <div tw="flex h-2 w-full rounded bg-stone-700/80" />
              <div tw="flex h-2 w-2/3 rounded bg-amber-300/70" />
              <div tw="mt-2 flex h-2 w-full rounded bg-stone-700/60" />
              <div tw="flex h-2 w-5/6 rounded bg-stone-700/60" />
              <div tw="flex h-2 w-4/5 rounded bg-stone-700/60" />
            </div>
            <div
              style={{ fontFamily: 'Geist Mono' }}
              tw="flex justify-end text-[12px] text-stone-500"
            >
              p. 2
            </div>
          </div>
        </div>
      </div>
    </div>,
    {
      fonts,
      ...BOOK_DEMO_OG_SIZE,
    }
  );
}
