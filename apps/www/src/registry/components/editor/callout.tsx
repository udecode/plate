'use client';

import { cn } from 'cn';
import {
  BanIcon,
  CircleIcon,
  LightbulbIcon,
  MessageSquareTextIcon,
  PaletteIcon,
  RotateCcwIcon,
  StickyNoteIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import { CalloutPlugin } from 'platejs/callout/react';
import {
  type EditorElementProps,
  EditorElement,
  useEditor,
  useEditorReadOnly,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';

import { EmojiPicker } from './emoji-picker';
import {
  ColorDropdownMenuItems,
  DEFAULT_BACKGROUND_COLORS,
} from './font-color-toolbar-button';

const EMOJI_FONT_FAMILY =
  '"Apple Color Emoji", "Segoe UI Emoji", NotoColorEmoji, "Noto Color Emoji", "Segoe UI Symbol", "Android Emoji", EmojiSymbols';

type CalloutVariant = {
  className: string;
  icon: React.ReactNode;
  label: string;
  menuIcon: React.ReactNode;
  value: 'caution' | 'important' | 'note' | 'tip' | 'warning';
};

const CALLOUT_VARIANTS: readonly CalloutVariant[] = [
  {
    className: 'border-s-4 border-s-blue-500 bg-blue-500/10',
    icon: (
      <StickyNoteIcon
        aria-hidden
        className="size-4.5 text-blue-600 dark:text-blue-400"
      />
    ),
    label: 'Note',
    menuIcon: <StickyNoteIcon className="text-blue-600 dark:text-blue-400" />,
    value: 'note',
  },
  {
    className: 'border-s-4 border-s-green-500 bg-green-500/10',
    icon: (
      <LightbulbIcon
        aria-hidden
        className="size-4.5 text-green-600 dark:text-green-400"
      />
    ),
    label: 'Tip',
    menuIcon: <LightbulbIcon className="text-green-600 dark:text-green-400" />,
    value: 'tip',
  },
  {
    className: 'border-s-4 border-s-violet-500 bg-violet-500/10',
    icon: (
      <MessageSquareTextIcon
        aria-hidden
        className="size-4.5 text-violet-600 dark:text-violet-400"
      />
    ),
    label: 'Important',
    menuIcon: (
      <MessageSquareTextIcon className="text-violet-600 dark:text-violet-400" />
    ),
    value: 'important',
  },
  {
    className: 'border-s-4 border-s-amber-500 bg-amber-500/10',
    icon: (
      <TriangleAlertIcon
        aria-hidden
        className="size-4.5 text-amber-600 dark:text-amber-400"
      />
    ),
    label: 'Warning',
    menuIcon: (
      <TriangleAlertIcon className="text-amber-600 dark:text-amber-400" />
    ),
    value: 'warning',
  },
  {
    className: 'border-s-4 border-s-red-500 bg-red-500/10',
    icon: (
      <BanIcon
        aria-hidden
        className="size-4.5 text-red-600 dark:text-red-400"
      />
    ),
    label: 'Caution',
    menuIcon: <BanIcon className="text-red-600 dark:text-red-400" />,
    value: 'caution',
  },
];

// `info`, `success` and `error` are common aliases outside GFM alerts.
const VARIANT_BY_NAME = new Map<string, CalloutVariant>([
  ...CALLOUT_VARIANTS.map((variant) => [variant.value, variant] as const),
  ['info', CALLOUT_VARIANTS[0]],
  ['success', CALLOUT_VARIANTS[1]],
  ['error', CALLOUT_VARIANTS[4]],
]);

export function CalloutElement(
  props: EditorElementProps<typeof CalloutPlugin>
) {
  const { element } = props;
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const [open, setOpen] = React.useState(false);
  const picked = React.useRef(false);
  const variant = element.variant
    ? VARIANT_BY_NAME.get(element.variant)
    : undefined;

  return (
    <EditorElement
      {...props}
      className={cn(
        'group/callout relative my-2 rounded-md p-4 ps-3',
        variant ? variant.className : 'bg-muted'
      )}
      style={{
        backgroundColor: element.backgroundColor,
      }}
      attributes={{
        ...props.attributes,
        'data-editor-open-context-menu': true,
      }}
    >
      <div className="flex w-full items-start gap-2.5">
        <EmojiPicker
          onEmojiSelect={(icon) => {
            editor.update.nodes.set({ icon }, { at: element });
          }}
        >
          <Button
            aria-label="Choose callout icon"
            disabled={readOnly}
            variant="ghost"
            className="size-6 shrink-0 p-1 text-[18px] leading-none select-none hover:bg-muted-foreground/15 disabled:opacity-100"
            style={{ fontFamily: EMOJI_FONT_FAMILY }}
            contentEditable={false}
          >
            <span aria-hidden="true">
              {element.icon || (variant ? variant.icon : '💡')}
            </span>
          </Button>
        </EmojiPicker>
        <div className={cn('min-w-0 flex-1', !readOnly && 'pe-6')}>
          {props.children}
        </div>
      </div>

      {!readOnly && (
        <div
          className={cn(
            'absolute end-1.5 top-1.5 opacity-0 transition-opacity select-none group-focus-within/callout:opacity-100 group-hover/callout:opacity-100',
            open && 'opacity-100'
          )}
          contentEditable={false}
        >
          <DropdownMenu
            open={open}
            onOpenChange={(next) => {
              if (next) picked.current = false;
              setOpen(next);
            }}
            modal={false}
          >
            <DropdownMenuTrigger>
              <Button
                aria-label="Callout appearance"
                variant="ghost"
                className="size-6 p-1 text-muted-foreground hover:bg-muted-foreground/15 hover:text-foreground"
              >
                <PaletteIcon />
              </Button>
            </DropdownMenuTrigger>

            <DropdownMenuContent
              className="min-w-0"
              align="end"
              onFinalFocus={(event) => {
                if (!picked.current || !editor.read.selection()) return;

                event.preventDefault();
                editor.api.dom.focus();
              }}
            >
              <DropdownMenuRadioGroup
                value={variant?.value ?? 'default'}
                onValueChange={(value) => {
                  picked.current = true;
                  const next = CALLOUT_VARIANTS.find(
                    (item) => item.value === value
                  );

                  if (next) {
                    editor.update.nodes.set(
                      { variant: next.value },
                      { at: element }
                    );
                  } else {
                    editor.update.nodes.unset('variant', { at: element });
                  }
                }}
              >
                <DropdownMenuRadioItem
                  className="min-w-[160px]"
                  value="default"
                >
                  <CircleIcon />
                  Default
                </DropdownMenuRadioItem>
                {CALLOUT_VARIANTS.map((item) => (
                  <DropdownMenuRadioItem
                    key={item.value}
                    className="min-w-[160px]"
                    value={item.value}
                  >
                    {item.menuIcon}
                    {item.label}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>

              <DropdownMenuSeparator />
              <div className="px-2 py-1.5 text-xs font-semibold text-muted-foreground select-none">
                Background
              </div>
              <ColorDropdownMenuItems
                className="px-2 pb-1"
                color={element.backgroundColor}
                colors={DEFAULT_BACKGROUND_COLORS}
                label="Background"
                updateColor={(backgroundColor) => {
                  picked.current = true;
                  editor.update.nodes.set({ backgroundColor }, { at: element });
                  setOpen(false);
                }}
              />

              {(element.icon || element.backgroundColor) && (
                <DropdownMenuSeparator />
              )}
              {element.icon && (
                <DropdownMenuItem
                  onSelect={() => {
                    picked.current = true;
                    editor.update.nodes.unset('icon', { at: element });
                  }}
                >
                  <RotateCcwIcon />
                  Reset icon
                </DropdownMenuItem>
              )}
              {element.backgroundColor && (
                <DropdownMenuItem
                  onSelect={() => {
                    picked.current = true;
                    editor.update.nodes.unset('backgroundColor', {
                      at: element,
                    });
                  }}
                >
                  <RotateCcwIcon />
                  Reset background
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}
    </EditorElement>
  );
}

export const CalloutKit = [
  CalloutPlugin.configure({ component: CalloutElement }),
];
