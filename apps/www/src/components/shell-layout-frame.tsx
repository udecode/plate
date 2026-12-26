'use client';

import { usePathname } from 'next/navigation';
import { useLayoutEffect } from 'react';

const CN_PREFIX_REGEX = /^\/cn(?=\/|$)/;

function isDesignerPathname(pathname: string | null) {
  const normalized = pathname?.replace(CN_PREFIX_REGEX, '') || '/';

  return normalized === '/create' || normalized.startsWith('/create/');
}

export function DesignerRouteSync({
  targetSlot = 'layout',
}: {
  targetSlot?: 'layout' | 'editor-layout';
}) {
  const pathname = usePathname();

  useLayoutEffect(() => {
    const el = document.querySelector<HTMLElement>(
      `[data-slot="${targetSlot}"]`
    );

    if (!el) return;

    if (isDesignerPathname(pathname)) {
      el.dataset.designerRoute = 'true';
    } else {
      delete el.dataset.designerRoute;
    }
  }, [pathname, targetSlot]);

  return null;
}
