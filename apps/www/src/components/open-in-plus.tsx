'use client';

import { ArrowUpRightIcon } from 'lucide-react';
import Link from 'next/link';

import { getLocalizedPath, useLocale } from '@/hooks/useLocale';
import { cn } from '@/lib/utils';

const i18n = {
  cn: {
    getAccess: '查看 Plate Pro 定价',
    productionReady: '生产就绪的 AI 模板、自托管部署技能与企业安全模块。',
  },
  en: {
    getAccess: 'Explore Plate Pro',
    productionReady:
      'Living AI blueprints, self-host deploy skills, and server security modules.',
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
      <Link
        className="mt-2 inline-flex items-center gap-1 font-medium text-foreground/85 transition-colors hover:text-foreground"
        href={getLocalizedPath(locale, '/pricing')}
      >
        <span>{content.getAccess}</span>
        <ArrowUpRightIcon className="size-3.5 text-muted-foreground" />
      </Link>
    </div>
  );
}
