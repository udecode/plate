'use client';

import { PilcrowIcon } from 'lucide-react';
import { NonPrintingPlugin, useNonPrinting } from 'platejs/non-printing/react';
import { useOptionalEditor } from 'platejs/react';
import * as React from 'react';

import { ToolbarButton } from '@/registry/components/editor/toolbar';
import { useShortcutProps } from '@/registry/hooks/use-shortcut-props';

const NON_PRINTING_CONTENT_CLASS = [
  '[&_[data-non-printing]]:before:pointer-events-none',
  '[&_[data-non-printing]]:before:select-none',
  '[&_[data-non-printing]]:before:font-sans',
  '[&_[data-non-printing]]:before:font-normal',
  '[&_[data-non-printing]]:before:not-italic',
  '[&_[data-non-printing]]:before:no-underline',
  '[&_[data-non-printing]]:before:text-sky-600/75',
  'dark:[&_[data-non-printing]]:before:text-sky-400/75',
  'print:[&_[data-non-printing]]:before:hidden',
  'print:[&_[data-editor-decoration-widget][data-non-printing]]:hidden',

  '[&_[data-non-printing=space]]:relative',
  '[&_[data-non-printing=space]]:before:absolute',
  '[&_[data-non-printing=space]]:before:inset-0',
  '[&_[data-non-printing=space]]:before:flex',
  '[&_[data-non-printing=space]]:before:items-center',
  '[&_[data-non-printing=space]]:before:justify-center',
  '[&_[data-non-printing=space]]:before:content-[attr(data-non-printing-glyph)]',

  '[&_[data-non-printing=nbsp]]:relative',
  '[&_[data-non-printing=nbsp]]:before:absolute',
  '[&_[data-non-printing=nbsp]]:before:inset-0',
  '[&_[data-non-printing=nbsp]]:before:flex',
  '[&_[data-non-printing=nbsp]]:before:items-center',
  '[&_[data-non-printing=nbsp]]:before:justify-center',
  '[&_[data-non-printing=nbsp]]:before:content-[attr(data-non-printing-glyph)]',

  '[&_[data-non-printing=tab]]:relative',
  '[&_[data-non-printing=tab]]:before:absolute',
  '[&_[data-non-printing=tab]]:before:inset-0',
  '[&_[data-non-printing=tab]]:before:flex',
  '[&_[data-non-printing=tab]]:before:items-center',
  '[&_[data-non-printing=tab]]:before:justify-center',
  '[&_[data-non-printing=tab]]:before:content-[attr(data-non-printing-glyph)]',

  '[&_[data-non-printing=soft-break]]:before:inline-block',
  '[&_[data-non-printing=soft-break]]:before:w-0',
  '[&_[data-non-printing=soft-break]]:before:overflow-visible',
  '[&_[data-non-printing=soft-break]]:before:whitespace-nowrap',
  '[&_[data-non-printing=soft-break]]:before:content-[attr(data-non-printing-glyph)]',

  '[&_[data-non-printing=paragraph]]:pointer-events-none',
  '[&_[data-non-printing=paragraph]]:inline-block',
  '[&_[data-non-printing=paragraph]]:w-0',
  '[&_[data-non-printing=paragraph]]:select-none',
  '[&_[data-non-printing=paragraph]]:overflow-visible',
  '[&_[data-non-printing=paragraph]]:before:whitespace-nowrap',
  '[&_[data-non-printing=paragraph]]:before:pl-0.5',
  '[&_[data-non-printing=paragraph]]:before:content-[attr(data-non-printing-glyph)]',

  '[&_[data-non-printing-label]]:pointer-events-none',
  '[&_[data-non-printing-label]]:relative',
  '[&_[data-non-printing-label]]:h-0',
  '[&_[data-non-printing-label]]:select-none',
  '[&_[data-non-printing-label]]:overflow-visible',
  '[&_[data-non-printing-label]]:before:absolute',
  '[&_[data-non-printing-label]]:before:inset-x-0',
  '[&_[data-non-printing-label]]:before:-top-2.5',
  '[&_[data-non-printing-label]]:before:flex',
  '[&_[data-non-printing-label]]:before:items-center',
  '[&_[data-non-printing-label]]:before:justify-center',
  '[&_[data-non-printing-label]]:before:border-t',
  '[&_[data-non-printing-label]]:before:border-dashed',
  '[&_[data-non-printing-label]]:before:border-sky-600/45',
  'dark:[&_[data-non-printing-label]]:before:border-sky-400/45',
  '[&_[data-non-printing-label]]:before:text-[10px]',
  '[&_[data-non-printing-label]]:before:leading-none',
  '[&_[data-non-printing-label]]:before:tracking-wide',
  '[&_[data-non-printing-label]]:before:content-[attr(data-non-printing-label)]',
].join(' ');

export const NonPrintingKit = [
  NonPrintingPlugin.configure({
    render: {
      contentAttributes: {
        className: NON_PRINTING_CONTENT_CLASS,
      },
    },
  }),
] as const;

export function NonPrintingToolbarButton(
  props: React.ComponentProps<typeof ToolbarButton>
) {
  const editor = useOptionalEditor();
  const { enabled, installed, toggle } = useNonPrinting();

  if (!editor || !installed) {
    return (
      <ToolbarButton
        aria-label="Show non-printing characters"
        data-slot="non-printing-toolbar-button"
        tooltip="Show non-printing characters"
        {...props}
        disabled
      >
        <PilcrowIcon />
      </ToolbarButton>
    );
  }

  return (
    <MountedNonPrintingToolbarButton
      {...props}
      enabled={enabled}
      onToggle={toggle}
      shortcutKeys={editor.plugin(NonPrintingPlugin).shortcuts.toggle?.keys}
    />
  );
}

function MountedNonPrintingToolbarButton({
  enabled,
  onClick,
  onToggle,
  shortcutKeys,
  ...props
}: React.ComponentProps<typeof ToolbarButton> & {
  enabled: boolean;
  onToggle: () => boolean;
  shortcutKeys: Parameters<typeof useShortcutProps>[1];
}) {
  const buttonProps = {
    'aria-label': 'Show non-printing characters',
    tooltip: enabled
      ? 'Hide non-printing characters'
      : 'Show non-printing characters',
    ...props,
  };
  const shortcutProps = useShortcutProps(buttonProps, shortcutKeys);

  return (
    <ToolbarButton
      {...buttonProps}
      {...shortcutProps}
      data-slot="non-printing-toolbar-button"
      pressed={enabled}
      onClick={(event) => {
        onClick?.(event);
        if (event.defaultPrevented) return;
        onToggle();
      }}
    >
      <PilcrowIcon />
    </ToolbarButton>
  );
}
