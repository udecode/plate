'use no memo';

import { sanitizeCssColor, sanitizeEmailUrl } from 'platejs/labs/emailpress';
import { type EditorElementProps, EditorElement } from 'platejs/static';

import { cn } from '@/lib/utils';

import {
  BaseBentoCardPlugin,
  BaseCtaButtonPlugin,
  BaseEmailPressAudiencePlugin,
  BasePaywallPlugin,
} from './emailpress-plugin';

export function PaywallElementStatic(props: EditorElementProps) {
  const body =
    typeof props.element.body === 'string' ? props.element.body : undefined;
  const ctaLabel =
    typeof props.element.ctaLabel === 'string'
      ? props.element.ctaLabel
      : undefined;
  const ctaUrl =
    typeof props.element.ctaUrl === 'string' ? props.element.ctaUrl : undefined;
  const heading =
    typeof props.element.heading === 'string'
      ? props.element.heading
      : undefined;
  const minTier =
    typeof props.element.minTier === 'string'
      ? props.element.minTier
      : undefined;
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

export function CtaButtonElementStatic(props: EditorElementProps) {
  const align =
    typeof props.element.align === 'string' ? props.element.align : undefined;
  const backgroundColor =
    typeof props.element.backgroundColor === 'string'
      ? props.element.backgroundColor
      : undefined;
  const label =
    typeof props.element.label === 'string' ? props.element.label : undefined;
  const textColor =
    typeof props.element.textColor === 'string'
      ? props.element.textColor
      : undefined;
  const url =
    typeof props.element.url === 'string' ? props.element.url : undefined;
  const variant =
    typeof props.element.variant === 'string'
      ? props.element.variant
      : undefined;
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
  BasePaywallPlugin.configure({
    component: PaywallElementStatic,
  }),
  BaseCtaButtonPlugin.configure({
    component: CtaButtonElementStatic,
  }),
];
