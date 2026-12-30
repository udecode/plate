'use no memo';

import { cn } from 'cn';
import {
  BanIcon,
  LightbulbIcon,
  MessageSquareTextIcon,
  StickyNoteIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import { CalloutPlugin } from 'platejs';
import { type EditorElementProps, EditorElement } from 'platejs/static';
import type * as React from 'react';

type CalloutStaticVariant = {
  className: string;
  icon: React.ReactNode;
};

const note: CalloutStaticVariant = {
  className:
    'border border-blue-200 bg-blue-50 dark:border-blue-800 dark:bg-blue-950/50',
  icon: (
    <StickyNoteIcon
      aria-hidden
      className="size-[1em] text-blue-600 dark:text-blue-400"
    />
  ),
};

const tip: CalloutStaticVariant = {
  className:
    'border border-green-200 bg-green-50 dark:border-green-800 dark:bg-green-950/50',
  icon: (
    <LightbulbIcon
      aria-hidden
      className="size-[1em] text-green-600 dark:text-green-400"
    />
  ),
};

const caution: CalloutStaticVariant = {
  className:
    'border border-red-200 bg-red-50 dark:border-red-800 dark:bg-red-950/50',
  icon: (
    <BanIcon
      aria-hidden
      className="size-[1em] text-red-600 dark:text-red-400"
    />
  ),
};

// Matches callout.tsx, including the `info`, `success` and `error` aliases.
const VARIANT_BY_NAME = new Map<string, CalloutStaticVariant>([
  ['note', note],
  ['info', note],
  ['tip', tip],
  ['success', tip],
  [
    'important',
    {
      className:
        'border border-violet-200 bg-violet-50 dark:border-violet-800 dark:bg-violet-950/50',
      icon: (
        <MessageSquareTextIcon
          aria-hidden
          className="size-[1em] text-violet-600 dark:text-violet-400"
        />
      ),
    },
  ],
  [
    'warning',
    {
      className:
        'border border-amber-200 bg-amber-50 dark:border-amber-800 dark:bg-amber-950/50',
      icon: (
        <TriangleAlertIcon
          aria-hidden
          className="size-[1em] text-amber-600 dark:text-amber-400"
        />
      ),
    },
  ],
  ['caution', caution],
  ['error', caution],
]);

export function CalloutElementStatic({
  children,
  ...props
}: EditorElementProps) {
  const { element } = props;
  const variantName =
    typeof element.variant === 'string' ? element.variant : undefined;
  const variant = variantName ? VARIANT_BY_NAME.get(variantName) : undefined;
  const backgroundColor =
    typeof element.backgroundColor === 'string'
      ? element.backgroundColor
      : undefined;
  const iconText = typeof element.icon === 'string' ? element.icon : undefined;
  const actions = Array.isArray(element.actions)
    ? (element.actions as ReadonlyArray<{ id: string; label: string }>)
    : undefined;

  return (
    <EditorElement
      {...props}
      className={cn(
        'my-2 rounded-md p-4 ps-3',
        variant ? variant.className : 'bg-muted'
      )}
      style={{
        backgroundColor,
      }}
    >
      <div className="group/callout-row flex w-full items-start gap-[0.625em]">
        <div
          className={cn(
            'mt-1 flex h-[1lh] w-[1.5em] shrink-0 items-center justify-center select-none',
            'group-has-[[data-slot=callout-body]>h1:first-child]/callout-row:mt-0 group-has-[[data-slot=callout-body]>h1:first-child]/callout-row:h-10',
            'group-has-[[data-slot=callout-body]>h2:first-child]/callout-row:mt-0 group-has-[[data-slot=callout-body]>h2:first-child]/callout-row:h-8',
            'group-has-[[data-slot=callout-body]>h3:first-child]/callout-row:mt-0 group-has-[[data-slot=callout-body]>h3:first-child]/callout-row:h-7',
            'group-has-[[data-slot=callout-body]>h4:first-child]/callout-row:mt-0 group-has-[[data-slot=callout-body]>h4:first-child]/callout-row:h-7',
            'group-has-[[data-slot=callout-body]>h5:first-child]/callout-row:mt-0',
            'group-has-[[data-slot=callout-body]>h6:first-child]/callout-row:mt-0'
          )}
          data-editor-prevent-deserialization
        >
          <span
            className="inline-flex items-center justify-center text-[1.125em] leading-none"
            style={{
              fontFamily:
                '"Apple Color Emoji", "Segoe UI Emoji", NotoColorEmoji, "Noto Color Emoji", "Segoe UI Symbol", "Android Emoji", EmojiSymbols',
            }}
          >
            {iconText || (variant ? variant.icon : '💡')}
          </span>
        </div>
        <div className="not-prose min-w-0 flex-1 pe-6">
          <div
            className="[&_h1:first-child]:mt-0! [&_h2:first-child]:mt-0! [&_h3:first-child]:mt-0! [&_h4:first-child]:mt-0! [&_h5:first-child]:mt-0! [&_h6:first-child]:mt-0! [&>*:first-child]:mt-0!"
            data-slot="callout-body"
          >
            {children}
          </div>
          {actions && actions.length > 0 && (
            <div
              className="mt-3 flex flex-wrap items-center gap-2"
              data-slot="callout-actions"
            >
              {actions.map((action) => (
                <span
                  key={action.id}
                  className="inline-flex h-7 items-center rounded-md border bg-background/80 px-2.5 text-xs font-medium text-foreground"
                  data-action-id={action.id}
                  data-slot="callout-action"
                >
                  {action.label}
                </span>
              ))}
            </div>
          )}
        </div>
      </div>
    </EditorElement>
  );
}

export const BaseCalloutKit = [
  CalloutPlugin.configure({
    component: CalloutElementStatic,
  }),
];
