'use client';

import * as React from 'react';
import { toast } from 'sonner';

import { TemplateEmbedFrame } from '@/components/template-embed-modal';
import type { PlaygroundPreviewData } from '@/lib/playground-preview-data';
import { TEMPLATE_DEMOS } from '@/lib/template-demos';
import { cn } from '@/lib/utils';

import {
  HOME_STAGE_BODY_HEIGHT,
  type HomeAppId,
  HomeAppMark,
  type HomeLocale,
  isHomeProApp,
} from './home-apps';
import { HomeBento } from './home-bento';
import { HomeDock } from './home-dock';
import { StageBar } from './home-stage-bar';
import { PRO_BRIDGES, ProBridgeBar, ProMobilePreview } from './home-stage-pro';
import { useHomeApp, useIsDesktop, useOpenedProApps } from './home-stage-state';
import { StageView } from './home-stage-views';

/**
 * The framed stage: a bento overview that any tile or dock icon swaps for one
 * live editor or one inline Pro app.
 */
export function HomeStage({
  locale = 'en',
  playgroundPreviewData,
}: {
  locale?: HomeLocale;
  playgroundPreviewData: PlaygroundPreviewData | null;
}) {
  const [app, selectApp] = useHomeApp();
  const isDesktop = useIsDesktop();
  const mountedProApps = useOpenedProApps();
  const frameRef = React.useRef<HTMLDivElement>(null);
  const bento = app === 'overview' || app === 'docs';
  const isPro = isHomeProApp(app);
  const bridge = PRO_BRIDGES[app];

  const open = (next: HomeAppId) => {
    if (next === app) return;

    toast.dismiss();
    selectApp(next);

    // Smoothly bring the stage frame under the sticky header on mobile only.
    if (window.matchMedia('(max-width: 767px)').matches) {
      const behavior = window.matchMedia('(prefers-reduced-motion: reduce)')
        .matches
        ? 'auto'
        : 'smooth';

      requestAnimationFrame(() => {
        if (next === 'overview') {
          window.scrollTo({ behavior, top: 0 });
        } else {
          frameRef.current?.scrollIntoView({ behavior, block: 'start' });
        }
      });
    }
  };

  return (
    <section
      className="container-wrapper flex-1 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:pb-8"
      data-slot="home-stage"
    >
      <div className="mx-auto w-full max-w-[1400px] md:px-3">
        <div
          ref={frameRef}
          className="scroll-mt-[calc(var(--header-height)+0.5rem)] overflow-clip rounded-2xl border bg-muted/50 shadow-xs dark:bg-muted/20"
          data-slot="home-starter-frame"
          data-starter={app}
          style={
            {
              '--home-stage-footer': bridge ? '2.25rem' : '0px',
            } as React.CSSProperties
          }
        >
          {app !== 'overview' && (
            <StageBar
              app={app}
              locale={locale}
              onBack={() => open('overview')}
            />
          )}
          <div className="relative" data-app={app} data-home-preview>
            {/* Keep the bento and live Docs editor mounted across tab switches
                so edits typed in Overview or Docs survive visiting other tabs. */}
            <div
              aria-hidden={!bento || undefined}
              className={
                bento
                  ? 'animate-in fade-in-0 motion-reduce:animate-none'
                  : 'hidden'
              }
            >
              <HomeBento
                expanded={app === 'docs'}
                locale={locale}
                onOpen={open}
              />
            </div>
            {!bento && !isPro && (
              <div
                key={app}
                className="animate-in fade-in-0 motion-reduce:animate-none"
                data-slot="home-starter-canvas"
              >
                <StageView
                  app={app}
                  playgroundPreviewData={playgroundPreviewData}
                />
              </div>
            )}
            {isPro && !isDesktop && (
              <div
                key={`pro-mobile-${app}`}
                className="animate-in fade-in-0 motion-reduce:animate-none"
                data-slot="home-stage-embed"
              >
                <ProMobilePreview app={app} locale={locale} />
              </div>
            )}
            {isDesktop && mountedProApps.length > 0 && (
              <div
                aria-hidden={!isPro || undefined}
                className={cn(
                  'overflow-hidden bg-background',
                  isPro
                    ? cn('relative', HOME_STAGE_BODY_HEIGHT)
                    : 'pointer-events-none invisible absolute inset-0 -z-10'
                )}
              >
                {mountedProApps.map((proId) => {
                  const template = TEMPLATE_DEMOS[proId];
                  const isActive = app === proId;

                  return (
                    <div
                      key={proId}
                      aria-hidden={!isActive || undefined}
                      className={cn(
                        'absolute inset-0 size-full transition-opacity duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none',
                        isActive
                          ? 'visible z-10 opacity-100'
                          : 'pointer-events-none invisible z-0 opacity-0'
                      )}
                      data-slot={
                        isActive
                          ? 'home-stage-embed'
                          : 'home-stage-embed-cached'
                      }
                    >
                      <TemplateEmbedFrame
                        className="size-full bg-background"
                        demoHref={template.demoHref}
                        embedOrigin={template.embedOrigin}
                        embedUrl={template.embedUrl}
                        icon={<HomeAppMark className="size-4" id={proId} />}
                        loadingLabel={
                          locale === 'cn'
                            ? `正在启动 ${template.name}`
                            : `Starting ${template.name}`
                        }
                        poster={{
                          dark: template.darkImage,
                          light: template.lightImage,
                        }}
                        settleDelayMs={template.embedSettleDelayMs}
                        title={template.name}
                      />
                    </div>
                  );
                })}
              </div>
            )}
          </div>
          {bridge && (
            <ProBridgeBar bridge={bridge} locale={locale} onOpen={open} />
          )}
        </div>

        <HomeDock active={app} locale={locale} onSelect={open} />
      </div>
    </section>
  );
}
