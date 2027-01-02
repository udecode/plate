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
          <p
            className={cn(
              'flex flex-wrap items-center justify-center gap-x-3 gap-y-1 px-1 text-center text-sm leading-relaxed text-balance',
              pathname === '/'
                ? 'text-foreground/70 dark:text-muted-foreground'
                : 'text-muted-foreground'
            )}
          >
            <span>
              {isCn ? '由 ' : 'From '}
              <a
                className="font-medium underline underline-offset-4"
                href={siteConfig.links.twitter}
                rel="noreferrer"
                target="_blank"
              >
                {siteConfig.author}
              </a>
              {isCn ? ' 构建，源码位于 ' : '. Source on '}
              <a
                className="font-medium underline underline-offset-4"
                href={siteConfig.links.github}
                rel="noreferrer"
                target="_blank"
              >
                GitHub
              </a>
            </span>
            <a
              className="font-medium underline underline-offset-4"
              href={siteConfig.links.discord}
              rel="noreferrer"
              target="_blank"
            >
              Discord
            </a>
            <Link
              className="font-medium underline underline-offset-4"
              href="/compare"
            >
              {isCn ? '对比' : 'Compare'}
            </Link>
            <Link
              className="font-medium underline underline-offset-4"
              href="/bench"
            >
              {isCn ? '基准测试' : 'Benchmarks'}
            </Link>
            <Link
              className="font-medium underline underline-offset-4"
              href={isCn ? '/cn/pricing' : '/pricing'}
            >
              {isCn ? '定价' : 'Pricing'}
            </Link>
            <Link
              className="font-medium underline underline-offset-4"
              href={isCn ? '/cn/account' : '/account'}
            >
              {isCn ? '账户' : 'Account'}
            </Link>
            <Link
              className="font-medium underline underline-offset-4"
              href="/llms.txt"
              prefetch={false}
            >
              llms.txt
            </Link>
            <Link
              className="font-medium underline underline-offset-4"
              href={isCn ? '/cn/docs/license' : '/docs/license'}
            >
              {isCn ? '许可证' : 'License'}
            </Link>
            <Link
              className="font-medium underline underline-offset-4"
              href="/terms"
            >
              {isCn ? '条款' : 'Terms'}
            </Link>
            <Link
              className="font-medium underline underline-offset-4"
              href="/privacy"
            >
              {isCn ? '隐私' : 'Privacy'}
            </Link>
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
