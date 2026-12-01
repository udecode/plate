import { cn } from 'cn';
import {
  BanIcon,
  LightbulbIcon,
  MessageSquareTextIcon,
  StickyNoteIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import { BaseCalloutPlugin } from 'platejs/callout';
import { type EditorElementProps, EditorElement } from 'platejs/static';
import * as React from 'react';

type CalloutStaticVariant = {
  className: string;
  icon: React.ReactNode;
};

const note: CalloutStaticVariant = {
  className: 'border-s-4 border-s-blue-500 bg-blue-500/10',
  icon: (
    <StickyNoteIcon
      aria-hidden
      className="size-4.5 text-blue-600 dark:text-blue-400"
    />
  ),
};

const tip: CalloutStaticVariant = {
  className: 'border-s-4 border-s-green-500 bg-green-500/10',
  icon: (
    <LightbulbIcon
      aria-hidden
      className="size-4.5 text-green-600 dark:text-green-400"
    />
  ),
};

const caution: CalloutStaticVariant = {
  className: 'border-s-4 border-s-red-500 bg-red-500/10',
  icon: (
    <BanIcon aria-hidden className="size-4.5 text-red-600 dark:text-red-400" />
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
      className: 'border-s-4 border-s-violet-500 bg-violet-500/10',
      icon: (
        <MessageSquareTextIcon
          aria-hidden
          className="size-4.5 text-violet-600 dark:text-violet-400"
        />
      ),
    },
  ],
  [
    'warning',
    {
      className: 'border-s-4 border-s-amber-500 bg-amber-500/10',
      icon: (
        <TriangleAlertIcon
          aria-hidden
          className="size-4.5 text-amber-600 dark:text-amber-400"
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
}: EditorElementProps<typeof BaseCalloutPlugin>) {
  const { element } = props;
  const variant = element.variant
    ? VARIANT_BY_NAME.get(element.variant)
    : undefined;

  return (
    <EditorElement
      {...props}
      className={cn(
        'my-2 rounded-md p-4 ps-3',
        variant ? variant.className : 'bg-muted'
      )}
      style={{
        backgroundColor: element.backgroundColor,
      }}
    >
      <div className="flex w-full items-start gap-2.5">
        <div
          className="flex size-6 shrink-0 items-center justify-center text-[18px] leading-none select-none"
          style={{
            fontFamily:
              '"Apple Color Emoji", "Segoe UI Emoji", NotoColorEmoji, "Noto Color Emoji", "Segoe UI Symbol", "Android Emoji", EmojiSymbols',
          }}
          data-editor-prevent-deserialization
        >
          {element.icon ? (
            <span>{element.icon}</span>
          ) : variant ? (
            variant.icon
          ) : (
            <span>💡</span>
          )}
        </div>
        <div className="min-w-0 flex-1">
          {children}
          {element.actions && element.actions.length > 0 && (
            <div
              className="mt-3 flex flex-wrap items-center gap-2"
              data-slot="callout-actions"
            >
              {element.actions.map((action) => (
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
  BaseCalloutPlugin.configure({
    component: CalloutElementStatic,
  }),
];
