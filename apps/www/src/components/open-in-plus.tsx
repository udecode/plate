'use client';

import { ArrowUpRightIcon } from 'lucide-react';

import { useLocale } from '@/hooks/useLocale';
import { cn } from '@/lib/utils';

import { siteConfig } from '../config/site';

const i18n = {
  cn: {
    getAccess: '了解 Plate Pro',
    productionReady: '生产就绪的 AI 模板与可复用编辑器组件。',
  },
  en: {
    getAccess: 'Explore Plate Pro',
    productionReady:
      'Production-ready AI templates and reusable editor blocks.',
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
      <a
        className="mt-2 inline-flex items-center gap-1 font-medium text-foreground/85 transition-colors hover:text-foreground"
        href={siteConfig.links.platePro}
        rel="noreferrer"
        target="_blank"
      >
        <span>{content.getAccess}</span>
        <ArrowUpRightIcon className="size-3.5 text-muted-foreground" />
      </a>
    </div>
  );
}
