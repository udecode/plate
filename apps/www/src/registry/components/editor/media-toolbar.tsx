'use client';

import { Link, TextIcon, Trash2Icon } from 'lucide-react';
import { PLUGINS } from 'platejs';
import { useIsLocked } from 'platejs/lock/react';
import { ImagePlugin, type MediaPlugin } from 'platejs/media/react';
import {
  useEditor,
  useElement,
  useEditorReadOnly,
  useFocusedLast,
  usePath,
} from 'platejs/react';
import * as React from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Separator } from '@/components/ui/separator';
import {
  FloatingPopover,
  FloatingPopoverAnchor,
  FloatingPopoverContent,
} from '@/registry/components/editor/floating-popover';
import {
  useFloatingToolbarYielded,
  useFocusWithin,
} from '@/registry/components/editor/toolbar-overlay';

import { CaptionButton } from './caption';

const LINK_PLACEHOLDERS: Record<string, string> = {
  [PLUGINS.audio]: 'Paste the audio link...',
  [PLUGINS.file]: 'Paste the file link...',
  [PLUGINS.image]: 'Paste the image link...',
  [PLUGINS.mediaEmbed]: 'Paste the embed link...',
  [PLUGINS.video]: 'Paste the video link...',
};

function MediaToolbarContent({
  onPreview,
  plugin,
}: {
  onPreview?: () => void;
  plugin: MediaPlugin;
}) {
  const editor = useEditor();
  const element = useElement(plugin);
  const path = usePath();
  const [editing, setEditing] = React.useState<'alt' | 'link' | null>(null);
  const [value, setValue] = React.useState('');
  const isImage = plugin.name === PLUGINS.image;
  const initialLink =
    'sourceUrl' in element && typeof element.sourceUrl === 'string'
      ? element.sourceUrl
      : element.url;
  const reset = () => {
    setValue('');
    setEditing(null);
    editor.api.dom.focus();
  };
  const save = () => {
    if (editing === 'alt') {
      editor
        .plugin(ImagePlugin)
        .update.set({ alt: value.trim() || undefined }, { at: path });
    } else if (
      value !== initialLink &&
      !editor.plugin(plugin).update.setUrl({ element, url: value })
    ) {
      toast.error('Invalid URL');

      return;
    }

    reset();
  };

  if (editing) {
    return (
      <div className="flex w-[330px] flex-col">
        <div className="flex items-center">
          <div className="flex items-center ps-2 pe-1 text-muted-foreground">
            {editing === 'alt' ? (
              <TextIcon className="size-4" />
            ) : (
              <Link className="size-4" />
            )}
          </div>

          <Input
            aria-label={editing === 'alt' ? 'Alt text' : 'Link'}
            className="h-7 border-none bg-transparent px-1.5 py-1 focus-visible:ring-transparent"
            value={value}
            placeholder={
              editing === 'alt'
                ? 'Describe the image...'
                : (LINK_PLACEHOLDERS[plugin.name] ?? 'Paste the link...')
            }
            onChange={(event) => {
              setValue(event.target.value);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                save();
              }
              if (event.key === 'Escape') reset();
            }}
            autoFocus
          />
        </div>
      </div>
    );
  }

  return (
    <div className="box-content flex items-center">
      <Button
        size="sm"
        variant="ghost"
        onClick={() => {
          setValue(initialLink);
          setEditing('link');
        }}
      >
        Edit link
      </Button>

      {isImage && (
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            setValue(
              'alt' in element && typeof element.alt === 'string'
                ? element.alt
                : ''
            );
            setEditing('alt');
          }}
        >
          Alt text
        </Button>
      )}

      {onPreview && (
        <Button
          size="sm"
          variant="ghost"
          onClick={onPreview}
          onMouseDown={(event) => {
            event.preventDefault();
          }}
        >
          Preview
        </Button>
      )}

      <CaptionButton size="sm" variant="ghost">
        Caption
      </CaptionButton>

      <Separator orientation="vertical" className="mx-1 h-6" />

      <Button
        size="sm"
        variant="ghost"
        onClick={() => {
          editor.update.nodes.remove({ at: element });
          editor.api.dom.focus();
        }}
        onMouseDown={(event) => {
          event.preventDefault();
        }}
      >
        <Trash2Icon />
      </Button>
    </div>
  );
}

export function MediaToolbar({
  children,
  disabled = false,
  onPreview,
  placement = 'bottom',
  plugin,
  selected,
}: {
  children: React.ReactElement;
  disabled?: boolean;
  onPreview?: () => void;
  plugin: MediaPlugin;
  /** `top` keeps the toolbar off the block below a short media node. */
  placement?: 'bottom' | 'top';
  selected: boolean;
}) {
  const editor = useEditor();
  const isFocusedLast = useFocusedLast();
  const readOnly = useEditorReadOnly();
  const path = usePath();
  const locked = useIsLocked(path);
  const { yielded } = useFloatingToolbarYielded('desktop');
  const contentRef = React.useRef<HTMLDivElement>(null);
  const barFocused = useFocusWithin(contentRef, {
    doc: editor.api.dom.editable()?.ownerDocument ?? null,
    enabled: selected && !readOnly && !disabled && !locked,
  });
  // Hold the media bar open while focus sits inside its URL/alt-text inputs so
  // passive yields (such as hovering a reference chip) do not wipe an edit.
  const open =
    !readOnly &&
    selected &&
    !disabled &&
    !locked &&
    (barFocused || (isFocusedLast && !yielded));

  return (
    <FloatingPopover open={open} modal={false}>
      <FloatingPopoverAnchor element={children} />

      <FloatingPopoverContent
        ref={contentRef}
        align={placement === 'bottom' ? 'center' : 'end'}
        className="w-auto p-1 print:hidden"
        side={placement}
        onInitialFocus={(e) => {
          e.preventDefault();
        }}
      >
        {open ? (
          <MediaToolbarContent onPreview={onPreview} plugin={plugin} />
        ) : null}
      </FloatingPopoverContent>
    </FloatingPopover>
  );
}
