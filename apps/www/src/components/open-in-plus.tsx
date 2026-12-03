'use client';

import { ArrowRightIcon } from 'lucide-react';
import Link from 'next/link';

import { getLocalizedPath, useLocale } from '@/hooks/useLocale';
import { cn } from '@/lib/utils';

const i18n = {
  cn: {
    explore: '探索 Plate Pro',
    pricing: '定价',
    productionReady: '生产就绪的 AI 模板、自托管部署技能与企业安全模块。',
  },
  en: {
    explore: 'Explore Plate Pro',
    pricing: 'Pricing',
    productionReady:
      'Full-stack AI templates, self-host deploy skills, and server security modules.',
  },
};

export function OpenInPlus({ className }: { className?: string }) {
  const locale = useLocale();
  const content = i18n[locale];

  return (
    <div
      className={cn(
        'border-t border-border/60 pt-4 text-[13px] leading-relaxed text-muted-foreground',
        className
      )}
    >
      <p>{content.productionReady}</p>
      <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1">
        <Link
          className="inline-flex items-center gap-1 font-medium text-foreground/85 transition-colors hover:text-foreground"
          href={getLocalizedPath(locale, '/docs/pro')}
        >
          <span>{content.explore}</span>
          <ArrowRightIcon className="size-3.5 text-muted-foreground" />
        </Link>
        <span aria-hidden className="h-3 w-px bg-border" />
        <Link
          className="text-muted-foreground transition-colors hover:text-foreground"
          href={getLocalizedPath(locale, '/pricing')}
        >
          {content.pricing}
        </Link>
      </div>
    </div>
  );
}
