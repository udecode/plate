import { ArrowRightIcon } from 'lucide-react';
import Link from 'next/link';
import * as React from 'react';

import { Button } from '@/components/ui/button';

export const HOME_HERO_COPY = {
  cn: {
    description: '所有能力层统一于一套开源、可自主托管的 SDK。',
    getStarted: '开始使用',
    prefix: '/cn',
    title: '构建属于你的编辑器',
  },
  en: {
    description: 'Every layer unified in one open-source, self-hosted SDK.',
    getStarted: 'Get Started',
    prefix: '',
    title: 'Build your own editor',
  },
} as const;

const ACTION =
  'h-9 rounded-lg px-3.5 text-xs shadow-none pointer-coarse:h-10 sm:pointer-coarse:px-4';

/** One-line header, one-line subheader, one clear primary action. */
export function HomeHero({ locale }: { locale: 'cn' | 'en' }) {
  const copy = HOME_HERO_COPY[locale];

  return (
    <section className="container-wrapper" data-slot="home-hero">
      <div className="mx-auto flex w-full max-w-[1400px] flex-col gap-3 px-2 pt-5 pb-4 sm:gap-4 sm:pt-7 sm:pb-5 md:px-4 lg:flex-row lg:items-center lg:justify-between lg:gap-8 lg:pt-8 lg:pb-6">
        <div className="flex min-w-0 flex-col gap-1.5">
          <h1 className="text-[1.75rem] leading-[1.1] font-semibold tracking-tight text-foreground sm:text-3xl xl:text-[2.125rem]">
            {copy.title}
          </h1>
          <p className="text-[13px] leading-5 tracking-tight text-pretty text-muted-foreground sm:text-[15px] sm:tracking-normal">
            {copy.description}
          </p>
        </div>

        <div className="flex shrink-0 items-center">
          <Button asChild className={ACTION} size="sm">
            <Link href={{ pathname: `${copy.prefix}/docs` }}>
              {copy.getStarted}
              <ArrowRightIcon className="size-3.5" />
            </Link>
          </Button>
        </div>
      </div>
    </section>
  );
}
