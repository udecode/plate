'use client';

import { ArrowRightIcon } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

import { getLocalizedPath, useLocale } from '@/hooks/useLocale';
import { cn } from '@/lib/utils';

const i18n = {
  cn: {
    account: '管理 API 密钥',
    explore: '探索 Plate Pro',
    pricing: '定价',
    productionReady:
      '3 个 Web 应用模板、20 个自托管源码包和 4 个部署与升级技能。',
  },
  en: {
    account: 'Manage API keys',
    explore: 'Explore Plate Pro',
    pricing: 'Pricing',
    productionReady:
      '3 web app templates, 20 self-hosted source packs, and 4 deploy and upgrade skills.',
  },
};

export function OpenInPlus({ className }: { className?: string }) {
  const locale = useLocale();
  const content = i18n[locale];
  const pathname = usePathname() ?? '';
  const commercial = /^\/(?:cn\/)?docs\/(?:pro|business)(?:\/|$)/.test(
    pathname
  );

  return (
    <div
      className={cn(
        'border-t border-border/60 pt-4 text-[13px] leading-relaxed text-muted-foreground',
        className
      )}
    >
      {!commercial && <p className="mb-2">{content.productionReady}</p>}
      <div className="flex flex-col gap-1.5">
        <Link
          className="inline-flex w-fit items-center gap-1 font-medium text-foreground/85 transition-colors hover:text-foreground"
          href={getLocalizedPath(locale, commercial ? '/account' : '/docs/pro')}
        >
          <span>{commercial ? content.account : content.explore}</span>
          <ArrowRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
        </Link>
        <Link
          className="inline-flex w-fit items-center gap-1 text-muted-foreground transition-colors hover:text-foreground"
          href={getLocalizedPath(locale, '/pricing?from=docs')}
        >
          <span>{content.pricing}</span>
          <ArrowRightIcon className="size-3 shrink-0 opacity-70" />
        </Link>
      </div>
    </div>
  );
}
