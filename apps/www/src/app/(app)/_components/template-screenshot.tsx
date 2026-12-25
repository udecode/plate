'use client';

import { useTheme } from 'next-themes';
import Image from 'next/image';
import * as React from 'react';
import type { CSSProperties } from 'react';

import {
  SPACE_MOBILE_SHOT,
  TEMPLATE_DEMOS,
  type TemplateAppId,
} from '@/lib/template-demos';
import { cn } from '@/lib/utils';
import { useMounted } from '@/registry/hooks/use-mounted';

type ShotTheme = 'dark' | 'light';

export function TemplateScreenshot({
  alt = '',
  app,
  className,
  sizes,
  style,
}: {
  app: TemplateAppId | 'iphone';
  alt?: string;
  className?: string;
  sizes?: string;
  style?: CSSProperties;
}) {
  const { resolvedTheme } = useTheme();
  const mounted = useMounted();
  const phone = app === 'iphone';
  const [loaded, setLoaded] = React.useState<Record<ShotTheme, boolean>>({
    dark: false,
    light: false,
  });
  const imgRefs = React.useRef<Record<ShotTheme, HTMLImageElement | null>>({
    dark: null,
    light: null,
  });
  const { darkImage, height, lightImage, width } = phone
    ? SPACE_MOBILE_SHOT
    : { ...TEMPLATE_DEMOS[app], height: 760, width: 1200 };

  React.useEffect(() => {
    const nextLight = Boolean(
      imgRefs.current.light?.complete && imgRefs.current.light.naturalWidth > 0
    );
    const nextDark = Boolean(
      imgRefs.current.dark?.complete && imgRefs.current.dark.naturalWidth > 0
    );
    if (!nextLight && !nextDark) return;
    setLoaded((prev) =>
      prev.light === (prev.light || nextLight) &&
      prev.dark === (prev.dark || nextDark)
        ? prev
        : { dark: prev.dark || nextDark, light: prev.light || nextLight }
    );
  }, [app]);

  const activeTheme: ShotTheme | null =
    mounted && (resolvedTheme === 'light' || resolvedTheme === 'dark')
      ? resolvedTheme
      : null;
  const activeLoaded = activeTheme
    ? loaded[activeTheme]
    : loaded.light || loaded.dark;

  return (
    <>
      {!activeLoaded && (
        <span
          aria-hidden="true"
          className={cn(
            'pointer-events-none absolute inset-0 flex flex-col justify-start bg-muted/60 animate-pulse motion-reduce:animate-none',
            phone ? 'gap-[5%] px-[12%] pt-[22%]' : 'gap-[6%] p-[8%]'
          )}
        >
          <span
            className={cn(
              'block rounded-sm bg-foreground/[0.08]',
              phone ? 'h-[6%] w-2/3' : 'h-[10%] w-1/3'
            )}
          />
          <span className="flex flex-col gap-1.5">
            <span className="block h-2 w-full rounded-sm bg-foreground/[0.06]" />
            <span className="block h-2 w-5/6 rounded-sm bg-foreground/[0.06]" />
            <span className="block h-2 w-2/3 rounded-sm bg-foreground/[0.06]" />
          </span>
        </span>
      )}
      {(['light', 'dark'] as const).map((theme) => (
        <Image
          key={theme}
          ref={(node) => {
            imgRefs.current[theme] = node;
          }}
          alt={alt}
          className={cn(
            'h-auto w-full',
            className,
            theme === 'light' ? 'dark:hidden' : 'hidden dark:block'
          )}
          decoding={phone ? 'sync' : 'async'}
          height={height}
          loading={mounted && resolvedTheme === theme ? 'eager' : 'lazy'}
          sizes={sizes}
          src={theme === 'light' ? lightImage : darkImage}
          style={style}
          width={width}
          onLoad={() =>
            setLoaded((prev) =>
              prev[theme] ? prev : { ...prev, [theme]: true }
            )
          }
        />
      ))}
    </>
  );
}
