import { cn } from 'cn';
import { getLinkHref } from 'platejs';
import { type EditorElementProps, EditorElement } from 'platejs/static';
import * as React from 'react';

import {
  type SmartChipProviderId,
  isValidSmartChipAppearance,
  parseSmartChipUrl,
} from './smart-chip-engine';
import { BaseSmartChipPlugin } from './smart-chip-plugin';

const PROVIDER_BADGES: Readonly<
  Record<SmartChipProviderId, Readonly<{ className: string; label: string }>>
> = {
  github: {
    className: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
    label: 'GitHub',
  },
  hubspot: {
    className: 'bg-orange-500/15 text-orange-700 dark:text-orange-300',
    label: 'HubSpot',
  },
  linear: {
    className: 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300',
    label: 'Linear',
  },
  salesforce: {
    className: 'bg-sky-500/15 text-sky-700 dark:text-sky-300',
    label: 'Salesforce',
  },
};

export function SmartChipStaticElement(
  props: EditorElementProps<typeof BaseSmartChipPlugin>
) {
  const { element } = props;
  const appearance = isValidSmartChipAppearance(element.appearance)
    ? element.appearance
    : 'inline';
  const parsed = parseSmartChipUrl(element.url);
  const label = parsed?.fallbackLabel ?? element.url;
  const href = parsed
    ? getLinkHref(parsed.canonicalUrl, { allowedSchemes: ['https'] })
    : undefined;
  const badge = parsed ? PROVIDER_BADGES[parsed.provider] : undefined;
  const leaf = element.children[0] ?? { text: '' };
  const hasUnderline = leaf.underline === true;
  const hasStrikethrough = leaf.strikethrough === true;

  const attributes = {
    ...props.attributes,
    'data-editor-smart-chip-provider': parsed?.provider,
    'data-editor-smart-chip-url': element.url,
    'data-slot': 'smart-chip-static',
  };

  if (appearance !== 'inline') {
    return (
      <EditorElement
        {...props}
        as="span"
        attributes={attributes}
        className={cn(
          'my-1 align-top',
          appearance === 'embed' ? 'flex w-full' : 'inline-flex max-w-full'
        )}
      >
        {props.children}
        <span
          className={cn(
            'flex min-w-0 items-center justify-between gap-3 rounded-lg border border-border bg-card p-3 text-xs text-card-foreground',
            appearance === 'embed' ? 'w-full' : 'w-80 max-w-full'
          )}
          data-appearance={appearance}
          data-slot="smart-chip-card"
        >
          <span className="flex min-w-0 flex-col gap-1">
            {badge && (
              <span
                className={cn(
                  'w-fit rounded px-1.5 py-0.5 font-semibold',
                  badge.className
                )}
              >
                {badge.label}
              </span>
            )}
            <span className="truncate text-sm font-semibold">{label}</span>
          </span>
          {href && (
            <a
              className="shrink-0 font-medium text-foreground underline decoration-foreground/40 underline-offset-4 transition-colors hover:decoration-foreground"
              href={href}
              rel="noopener noreferrer"
              target="_blank"
            >
              Open
            </a>
          )}
        </span>
      </EditorElement>
    );
  }

  const badgeClassName = cn(
    'inline-flex items-center gap-1 rounded-md border border-border bg-muted/60 px-1.5 py-0.5 align-baseline font-medium text-xs leading-tight text-foreground no-underline',
    leaf.bold === true && 'font-bold',
    leaf.italic === true && 'italic',
    hasUnderline && hasStrikethrough
      ? '[text-decoration-line:underline_line-through]'
      : cn(hasUnderline && 'underline', hasStrikethrough && 'line-through')
  );

  return (
    <EditorElement
      {...props}
      as="span"
      attributes={attributes}
      className="inline-block align-baseline"
    >
      {props.children}
      {href ? (
        <a
          className={badgeClassName}
          href={href}
          rel="noopener noreferrer"
          target="_blank"
        >
          <span>{label}</span>
        </a>
      ) : (
        <span className={badgeClassName}>{label}</span>
      )}
    </EditorElement>
  );
}

export const SmartChipStaticKit = [
  BaseSmartChipPlugin.configure({
    component: SmartChipStaticElement,
  }),
] as const;
