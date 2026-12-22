'use client';

import Link from 'next/link';
import React from 'react';

import { usePackageInfo } from '@/hooks/use-package-info';
import { toLinkHref } from '@/lib/withLocale';

export function PackageInfo({ children }: { children: React.ReactNode }) {
  const [packageInfo] = usePackageInfo();

  return (
    <div className="not-first:mt-12">
      <div>{children}</div>

      <nav
        aria-label="Package links"
        className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-muted-foreground"
      >
        {packageInfo?.gzip && <span>Size: {packageInfo.gzip}</span>}

        {packageInfo?.source && (
          <Link
            className="font-medium underline underline-offset-4 hover:text-foreground"
            href={toLinkHref(packageInfo.source)}
            target="_blank"
          >
            View source
          </Link>
        )}
        {packageInfo?.npm && (
          <Link
            className="font-medium underline underline-offset-4 hover:text-foreground"
            href={toLinkHref(packageInfo.npm)}
            target="_blank"
          >
            View on npm
          </Link>
        )}
        <Link
          className="font-medium underline underline-offset-4 hover:text-foreground"
          href="https://github.com/udecode/plate/issues/new/choose"
          target="_blank"
        >
          Report an issue
        </Link>
      </nav>
    </div>
  );
}
