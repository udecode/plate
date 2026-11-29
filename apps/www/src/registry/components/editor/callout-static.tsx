import { cn } from 'cn';
import { BaseCalloutPlugin } from 'platejs/callout';
import { type EditorElementProps, EditorElement } from 'platejs/static';
import * as React from 'react';

export function CalloutElementStatic({
  children,
  ...props
}: EditorElementProps<typeof BaseCalloutPlugin>) {
  return (
    <EditorElement
      className={cn('my-1 flex rounded-sm bg-muted p-4 ps-3')}
      style={{
        backgroundColor: props.element.backgroundColor,
      }}
      {...props}
    >
      <div className="flex w-full gap-2 rounded-md">
        <div
          className="size-6 text-[18px] select-none"
          style={{
            fontFamily:
              '"Apple Color Emoji", "Segoe UI Emoji", NotoColorEmoji, "Noto Color Emoji", "Segoe UI Symbol", "Android Emoji", EmojiSymbols',
          }}
        >
          <span data-editor-prevent-deserialization>
            {props.element.icon || '💡'}
          </span>
        </div>
        <div className="w-full">{children}</div>
      </div>
    </EditorElement>
  );
}

export const BaseCalloutKit = [
  BaseCalloutPlugin.configure({
    component: CalloutElementStatic,
  }),
];
