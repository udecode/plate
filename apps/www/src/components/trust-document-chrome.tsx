'use client';

import { ArrowUpIcon, PrinterIcon } from 'lucide-react';
import * as React from 'react';

import { Button } from '@/components/ui/button';

export type TrustSectionItem = {
  id: string;
  title: string;
};

function useActiveSection(ids: string[]) {
  const [activeId, setActiveId] = React.useState<string | null>(ids[0] ?? null);

  React.useEffect(() => {
    const syncFromHash = () => {
      const hashId = window.location.hash.replace(/^#/, '');
      if (hashId && ids.includes(hashId)) {
        setActiveId(hashId);
      }
    };

    syncFromHash();
    window.addEventListener('hashchange', syncFromHash);

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setActiveId(entry.target.id);
          }
        }
      },
      { rootMargin: '0% 0% -75% 0%' }
    );

    for (const id of ids) {
      const el = document.getElementById(id);
      if (el) observer.observe(el);
    }

    return () => {
      window.removeEventListener('hashchange', syncFromHash);
      observer.disconnect();
    };
  }, [ids]);

  return activeId;
}

const SCROLL_TO_TOP_THRESHOLD_PX = 400;

function scrollToTop() {
  const prefersReduced =
    typeof window !== 'undefined' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  window.scrollTo({
    behavior: prefersReduced ? 'auto' : 'smooth',
    top: 0,
  });
}

export function TrustDocumentRail({
  sections,
}: {
  sections: TrustSectionItem[];
}) {
  const ids = React.useMemo(
    () => sections.map((section) => section.id),
    [sections]
  );
  const activeId = useActiveSection(ids);
  const [showScrollToTop, setShowScrollToTop] = React.useState(false);

  React.useEffect(() => {
    let frame = 0;

    const update = () => {
      frame = 0;
      setShowScrollToTop(window.scrollY > SCROLL_TO_TOP_THRESHOLD_PX);
    };

    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(update);
    };

    update();
    window.addEventListener('scroll', schedule, { passive: true });

    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener('scroll', schedule);
    };
  }, []);

  return (
    <aside className="sticky top-(--header-height) z-30 no-scrollbar hidden h-[calc(100dvh-var(--header-height))] w-60 shrink-0 flex-col gap-5 overflow-y-auto overscroll-contain border-l border-border/50 px-5 pt-12 pb-8 xl:flex print:hidden">
      <nav aria-label="On this page" className="flex flex-col gap-4 text-sm">
        <div className="flex flex-col gap-2">
          <p className="font-mono text-xs font-medium tracking-[0.06em] text-muted-foreground uppercase">
            On this page
          </p>
          <div className="flex flex-col border-l border-border/60">
            {sections.map((section, index) => (
              <a
                key={section.id}
                className="-ml-px flex items-baseline gap-2 border-l-2 border-transparent py-1.5 pl-3 text-[0.8rem] leading-snug text-foreground/70 no-underline transition-colors hover:border-foreground/30 hover:text-foreground data-[active=true]:border-foreground data-[active=true]:font-medium data-[active=true]:text-foreground"
                data-active={section.id === activeId}
                href={`#${section.id}`}
              >
                <span className="shrink-0 font-mono text-xs tabular-nums">
                  {String(index + 1).padStart(2, '0')}
                </span>
                <span>{section.title}</span>
              </a>
            ))}
          </div>
        </div>

        {showScrollToTop ? (
          <div className="border-t border-border/60 pt-4 text-[13px] text-muted-foreground">
            <button
              className="extend-touch-target inline-flex w-fit cursor-pointer items-center gap-1.5 transition-colors hover:text-foreground pointer-coarse:after:-inset-y-3"
              type="button"
              onClick={scrollToTop}
            >
              <ArrowUpIcon className="size-3.5" />
              <span>Scroll to top</span>
            </button>
          </div>
        ) : null}
      </nav>
    </aside>
  );
}

export function TrustPrintButton() {
  return (
    <Button
      className="justify-start px-2 text-xs has-[>svg]:px-2 max-sm:h-10 pointer-coarse:h-10"
      size="sm"
      type="button"
      variant="ghost"
      onClick={() => {
        window.print();
      }}
    >
      <PrinterIcon aria-hidden className="size-3.5" />
      <span>Print / PDF</span>
    </Button>
  );
}
