'use client';

import { useTheme } from 'next-themes';
import Image from 'next/image';
import type { CSSProperties } from 'react';

import {
  SPACE_MOBILE_SHOT,
  TEMPLATE_DEMOS,
  type TemplateAppId,
} from '@/lib/template-demos';
import { cn } from '@/lib/utils';
import { useMounted } from '@/registry/hooks/use-mounted';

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
  const { darkImage, height, lightImage, width } = phone
    ? SPACE_MOBILE_SHOT
    : { ...TEMPLATE_DEMOS[app], height: 760, width: 1200 };

  return (
    <>
      {(['light', 'dark'] as const).map((theme) => (
        <Image
          key={theme}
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
        />
      ))}
    </>
  );
}
