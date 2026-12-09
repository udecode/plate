'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

import { siteConfig } from '@/config/site';
import { cn } from '@/lib/utils';

export function SiteFooter() {
  const rawPathname = usePathname();
  const isCn =
    rawPathname === '/cn' || Boolean(rawPathname?.startsWith('/cn/'));
  const pathname = rawPathname?.replace(/^\/cn(?=\/|$)/, '') || '/';

  if (
    pathname === '/docs' ||
    pathname.startsWith('/docs/') ||
    pathname === '/create' ||
    pathname.startsWith('/create/')
  ) {
    return null;
  }

  return (
    <footer
      className={cn(
        pathname === '/' ? 'bg-muted' : 'dark:bg-transparent',
        '3xl:fixed:bg-transparent'
      )}
    >
      <div className="container-wrapper px-4 xl:px-6">
        <div className="flex min-h-(--footer-height) flex-wrap items-center justify-center gap-x-4 gap-y-1 py-3">
          <p className="px-1 text-center text-sm leading-loose text-muted-foreground">
            <span>From </span>
            <a
              className="font-medium underline underline-offset-4"
              href={siteConfig.links.twitter}
              rel="noreferrer"
              target="_blank"
            >
              {siteConfig.author}
            </a>
            <span>. Source on </span>
            <a
              className="font-medium underline underline-offset-4"
              href={siteConfig.links.github}
              rel="noreferrer"
              target="_blank"
            >
              GitHub
            </a>
            <span> · </span>
            <a
              className="font-medium underline underline-offset-4"
              href={siteConfig.links.discord}
              rel="noreferrer"
              target="_blank"
            >
              Discord
            </a>
            <span> · </span>
            <Link
              className="font-medium underline underline-offset-4"
              href={isCn ? '/cn/pricing' : '/pricing'}
            >
              {isCn ? '定价' : 'Pricing'}
            </Link>
            <span> · </span>
            <Link
              className="font-medium underline underline-offset-4"
              href={isCn ? '/cn/account' : '/account'}
            >
              {isCn ? '账户' : 'Account'}
            </Link>
            <span> · </span>
            <Link
              className="font-medium underline underline-offset-4"
              href="/docs/plite"
            >
              Plite
            </Link>
            <span> · </span>
            <Link
              className="font-medium underline underline-offset-4"
              href="/llms.txt"
              prefetch={false}
            >
              llms.txt
            </Link>
            <span> · </span>
            <Link
              className="font-medium underline underline-offset-4"
              href="/docs/license"
            >
              {isCn ? '许可证' : 'License'}
            </Link>
            <span> · </span>
            <Link
              className="font-medium underline underline-offset-4"
              href="/terms"
            >
              {isCn ? '条款' : 'Terms'}
            </Link>
            <span> · </span>
            <Link
              className="font-medium underline underline-offset-4"
              href="/privacy"
            >
              {isCn ? '隐私' : 'Privacy'}
            </Link>
            <span> · </span>
            <Link
              className="font-medium underline underline-offset-4"
              href="/security"
            >
              {isCn ? '安全' : 'Security'}
            </Link>
          </p>
        </div>
      </div>
    </footer>
  );
}
