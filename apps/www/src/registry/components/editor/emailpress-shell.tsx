'use no memo';

import { provide, slotFacet } from 'platejs';
import {
  type BentoCardStyle,
  isBentoCardStyle,
  sanitizeCssColor,
  sanitizeEmailUrl,
} from 'platejs/labs/emailpress';
import { type EditorElementProps, EditorElement } from 'platejs/static';
import type * as React from 'react';

import { cn } from '@/lib/utils';

import {
  BaseBentoCardPlugin,
  BaseCtaButtonPlugin,
  BaseEmailPressAudiencePlugin,
  BasePaywallPlugin,
} from './emailpress-plugin';

const SURFACE_CLASSES: Record<
  NonNullable<BentoCardStyle['surface']>,
  string
> = {
  accent:
    'border-blue-500/40 bg-blue-50/70 text-foreground dark:border-blue-400/40 dark:bg-blue-950/40',
  dark: 'border-slate-800 bg-slate-900 text-slate-50',
  default: 'border-border bg-background text-foreground',
  outline: 'border-border bg-transparent text-foreground',
  subtle: 'border-border/80 bg-muted/40 text-foreground',
};

const PADDING_CLASSES: Record<
  NonNullable<BentoCardStyle['padding']>,
  string
> = {
  lg: 'p-6',
  md: 'p-4',
  sm: 'p-3',
};

const RADIUS_CLASSES: Record<NonNullable<BentoCardStyle['radius']>, string> = {
  lg: 'rounded-xl',
  md: 'rounded-lg',
  none: 'rounded-none',
};

const BentoCardStaticWrapper = ({ element }: { readonly element: unknown }) => {
  const raw = (element as Record<string, unknown>).bentoCard;
  if (!isBentoCardStyle(raw)) return undefined;

  const surface = raw.surface ?? 'default';
  const padding = raw.padding ?? 'md';
  const radius = raw.radius ?? 'lg';
  const accent = sanitizeCssColor(raw.accentColor);

  return function BentoCardStaticChildren({
    children,
  }: {
    readonly children?: React.ReactNode;
  }) {
    return (
      <div
        className={cn(
          'h-full border',
          SURFACE_CLASSES[surface],
          PADDING_CLASSES[padding],
          RADIUS_CLASSES[radius]
        )}
        data-slot="bento-card"
        style={accent ? { borderColor: accent } : undefined}
      >
        {raw.badge ? (
          <div className="mb-2">
            <span
              className="inline-block rounded-full bg-foreground/10 px-2.5 py-0.5 text-[11px] font-semibold tracking-wider uppercase"
              style={
                accent
                  ? { backgroundColor: accent, color: '#ffffff' }
                  : undefined
              }
            >
              {raw.badge}
            </span>
          </div>
        ) : null}
        {children}
      </div>
    );
  };
};

export function PaywallElementStatic(
  props: EditorElementProps<typeof BasePaywallPlugin>
) {
  const { body, ctaLabel, ctaUrl, heading, minTier } = props.element;
  const safeHref = sanitizeEmailUrl(ctaUrl, {
    allowHttp: true,
    allowMailto: true,
  });

  return (
    <EditorElement {...props} className="my-5">
      <div
        className="rounded-xl border border-border bg-muted/40 px-6 py-5 text-center"
        data-slot="paywall-card"
      >
        <div className="mb-1 text-[11px] font-semibold tracking-widest text-muted-foreground uppercase">
          {minTier || 'paid'} tier paywall
        </div>
        <div className="text-base font-semibold text-foreground">
          {heading || 'Paid subscribers only'}
        </div>
        {body ? (
          <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">
            {body}
          </p>
        ) : null}
        {safeHref ? (
          <a
            className="mt-3 inline-flex items-center justify-center rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground no-underline"
            href={safeHref}
            rel="noopener noreferrer"
            target="_blank"
          >
            {ctaLabel || 'Upgrade subscription'}
          </a>
        ) : null}
      </div>
      {props.children}
    </EditorElement>
  );
}

export function CtaButtonElementStatic(
  props: EditorElementProps<typeof BaseCtaButtonPlugin>
) {
  const { align, backgroundColor, label, textColor, url, variant } =
    props.element;
  const safeHref = sanitizeEmailUrl(url, {
    allowHttp: true,
    allowMailto: true,
  });
  const alignClass =
    align === 'left'
      ? 'justify-start'
      : align === 'right'
        ? 'justify-end'
        : 'justify-center';
  const bg = sanitizeCssColor(backgroundColor);
  const fg = sanitizeCssColor(textColor);
  const isSecondary = variant === 'secondary' || variant === 'outline';

  return (
    <EditorElement {...props} className="my-4">
      <div className={cn('flex w-full', alignClass)} data-slot="cta-button">
        <a
          className={cn(
            'inline-flex items-center justify-center rounded-lg px-5 py-2.5 font-semibold text-sm no-underline',
            isSecondary
              ? 'border border-border bg-muted text-foreground'
              : 'bg-primary text-primary-foreground'
          )}
          href={safeHref ?? '#'}
          rel="noopener noreferrer"
          style={{
            ...(bg ? { backgroundColor: bg } : {}),
            ...(fg ? { color: fg } : {}),
          }}
          target="_blank"
        >
          {label || 'Continue reading'}
        </a>
      </div>
      {props.children}
    </EditorElement>
  );
}

/**
 * Server-safe static kit wiring `BaseBentoCardPlugin` via `wrapNodeChildren`
 * (preserving `ColumnElementStatic`'s outer flex-weight item), plus static
 * renderers for `paywall` and `ctaButton`.
 */
export const EmailPressStaticKit = [
  BaseEmailPressAudiencePlugin,
  BaseBentoCardPlugin,
  provide(slotFacet, {
    component: BentoCardStaticWrapper,
    name: 'wrapNodeChildren',
    pluginKey: BaseBentoCardPlugin.key,
  }),
  BasePaywallPlugin.configure({
    component: PaywallElementStatic,
  }),
  BaseCtaButtonPlugin.configure({
    component: CtaButtonElementStatic,
  }),
];
