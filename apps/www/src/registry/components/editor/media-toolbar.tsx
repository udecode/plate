'use client';

import { cn } from 'cn';
import {
  AlignLeftIcon,
  AlignRightIcon,
  CropIcon,
  Link,
  MinusIcon,
  PlusIcon,
  TextIcon,
  Trash2Icon,
} from 'lucide-react';
import { PLUGINS } from 'platejs';
import { useIsLocked } from 'platejs/lock/react';
import { DEFAULT_IMAGE_WRAP_MARGIN, type ImageWrapMode } from 'platejs/media';
import { ImagePlugin, type MediaPlugin } from 'platejs/media/react';
import {
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  useElement,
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

const IMAGE_WRAP_MODE_ITEMS: ReadonlyArray<{
  label: string;
  value: ImageWrapMode;
}> = [
  { label: 'Inline', value: 'inline' },
  { label: 'Wrap', value: 'wrap' },
  { label: 'Break', value: 'break' },
  { label: 'Behind', value: 'behind' },
  { label: 'In front', value: 'in-front' },
];

const MAX_WRAP_MARGIN = 64;
const WRAP_MARGIN_STEP = 4;

function MediaToolbarContent({
  cropping = false,
  hasCrop = false,
  onCropApply,
  onCropCancel,
  onCropReset,
  onCropStart,
  onPreview,
  plugin,
}: {
  cropping?: boolean;
  hasCrop?: boolean;
  onCropApply?: () => void;
  onCropCancel?: () => void;
  onCropReset?: () => void;
  onCropStart?: () => void;
  onPreview?: () => void;
  plugin: MediaPlugin;
}) {
  const editor = useEditor();
  const element = useElement(plugin);
  const path = usePath();
  const [editing, setEditing] = React.useState<'alt' | 'link' | null>(null);
  const [value, setValue] = React.useState('');
  const isImage = plugin.name === PLUGINS.image;
  const imageWrapMode: ImageWrapMode =
    isImage && 'wrapMode' in element && typeof element.wrapMode === 'string'
      ? element.wrapMode
      : 'inline';
  const imageWrapMargin =
    isImage && 'wrapMargin' in element && typeof element.wrapMargin === 'number'
      ? element.wrapMargin
      : DEFAULT_IMAGE_WRAP_MARGIN;
  const imageTextAlign =
    'textAlign' in element && typeof element.textAlign === 'string'
      ? element.textAlign
      : undefined;
  const wrapSide =
    imageTextAlign === 'right' || imageTextAlign === 'end' ? 'right' : 'left';
  const supportsTextAlign = useEditorSelector(
    (current) =>
      isImage &&
      current.read.schema.property({
        key: 'textAlign',
        placement: 'element',
        type: element.type,
      }) !== null
  );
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

  if (cropping && isImage) {
    return (
      <div className="flex items-center gap-1" data-slot="image-crop-toolbar">
        <Button
          size="sm"
          variant="default"
          onClick={onCropApply}
          onMouseDown={(event) => {
            // native-override: Keep the image selected while committing crop mode.
            event.preventDefault();
          }}
        >
          Apply
        </Button>

        <Button
          disabled={!hasCrop}
          size="sm"
          variant="ghost"
          onClick={onCropReset}
          onMouseDown={(event) => {
            // native-override: Keep the image selected while resetting crop bounds.
            event.preventDefault();
          }}
        >
          Reset crop
        </Button>

        <Button
          size="sm"
          variant="ghost"
          onClick={onCropCancel}
          onMouseDown={(event) => {
            // native-override: Keep the image selected while cancelling crop mode.
            event.preventDefault();
          }}
        >
          Cancel
        </Button>
      </div>
    );
  }

  if (editing) {
    return (
      <div className="flex w-[min(330px,calc(100vw-24px))] flex-col">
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
                // native-override: Commit inline URL or alt-text edit instead of submitting or inserting a newline.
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

  const setWrapMargin = (nextMargin: number) => {
    const clamped = Math.min(MAX_WRAP_MARGIN, Math.max(0, nextMargin));

    editor
      .plugin(ImagePlugin)
      .update.set({ wrapMargin: clamped }, { at: path });
  };

  return (
    <div className="flex flex-col">
      <div className="flex flex-wrap items-center gap-y-1">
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

        {isImage && onCropStart && (
          <Button
            aria-pressed={hasCrop}
            className={cn(hasCrop && 'bg-accent text-accent-foreground')}
            data-state={hasCrop ? 'on' : 'off'}
            size="sm"
            variant="ghost"
            onClick={onCropStart}
            onMouseDown={(event) => {
              // native-override: Keep the image selected when entering crop mode.
              event.preventDefault();
            }}
          >
            <CropIcon className="size-3.5" />
            Crop
          </Button>
        )}

        {onPreview && (
          <Button
            size="sm"
            variant="ghost"
            onClick={onPreview}
            onMouseDown={(event) => {
              // native-override: Keep the image selected while opening preview.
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
          aria-label="Delete"
          size="sm"
          variant="ghost"
          onClick={() => {
            editor.update.nodes.remove({ at: element });
            editor.api.dom.focus();
          }}
          onMouseDown={(event) => {
            // native-override: Keep the media block selected until removal runs on click.
            event.preventDefault();
          }}
        >
          <Trash2Icon />
        </Button>
      </div>

      {isImage && (
        <div
          className="mt-1 flex flex-wrap items-center gap-1 border-t border-border/60 pt-1"
          data-slot="image-layout-bar"
        >
          <div
            aria-label="Image text wrapping"
            className="flex items-center gap-0.5"
            role="group"
          >
            {IMAGE_WRAP_MODE_ITEMS.map((item) => {
              const active = imageWrapMode === item.value;

              return (
                <Button
                  key={item.value}
                  aria-pressed={active}
                  className={cn(active && 'bg-accent text-accent-foreground')}
                  data-state={active ? 'on' : 'off'}
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    editor.update((tx) => {
                      tx.history.isolate();
                      tx.plugin(ImagePlugin).set(
                        { wrapMode: item.value },
                        { at: path }
                      );
                    });
                  }}
                  onMouseDown={(event) => {
                    // native-override: Keep image node selection active when switching wrap mode.
                    event.preventDefault();
                  }}
                >
                  {item.label}
                </Button>
              );
            })}
          </div>

          {imageWrapMode === 'wrap' && supportsTextAlign && (
            <>
              <Separator orientation="vertical" className="mx-0.5 h-4" />
              <div
                aria-label="Image wrap side"
                className="flex items-center gap-0.5"
                role="group"
              >
                <Button
                  aria-label="Wrap left"
                  aria-pressed={wrapSide === 'left'}
                  className={cn(
                    wrapSide === 'left' && 'bg-accent text-accent-foreground'
                  )}
                  data-state={wrapSide === 'left' ? 'on' : 'off'}
                  size="icon-xs"
                  variant="ghost"
                  onClick={() => {
                    editor.update.nodes.set(
                      { textAlign: 'left' },
                      { at: path }
                    );
                  }}
                  onMouseDown={(event) => {
                    // native-override: Keep image selected while changing float side.
                    event.preventDefault();
                  }}
                >
                  <AlignLeftIcon />
                </Button>
                <Button
                  aria-label="Wrap right"
                  aria-pressed={wrapSide === 'right'}
                  className={cn(
                    wrapSide === 'right' && 'bg-accent text-accent-foreground'
                  )}
                  data-state={wrapSide === 'right' ? 'on' : 'off'}
                  size="icon-xs"
                  variant="ghost"
                  onClick={() => {
                    editor.update.nodes.set(
                      { textAlign: 'right' },
                      { at: path }
                    );
                  }}
                  onMouseDown={(event) => {
                    // native-override: Keep image selected while changing float side.
                    event.preventDefault();
                  }}
                >
                  <AlignRightIcon />
                </Button>
              </div>
            </>
          )}

          <Separator orientation="vertical" className="mx-0.5 h-4" />

          <div
            aria-label="Image wrap margin"
            className="flex items-center gap-0.5"
            role="group"
          >
            <Button
              aria-label="Decrease wrap margin"
              disabled={imageWrapMargin <= 0}
              size="icon-xs"
              variant="ghost"
              onClick={() => setWrapMargin(imageWrapMargin - WRAP_MARGIN_STEP)}
              onMouseDown={(event) => {
                // native-override: Keep image selected while adjusting wrap margin.
                event.preventDefault();
              }}
            >
              <MinusIcon />
            </Button>
            <span
              className="min-w-8 text-center text-xs text-muted-foreground tabular-nums"
              data-slot="image-wrap-margin"
            >
              {imageWrapMargin}px
            </span>
            <Button
              aria-label="Increase wrap margin"
              disabled={imageWrapMargin >= MAX_WRAP_MARGIN}
              size="icon-xs"
              variant="ghost"
              onClick={() => setWrapMargin(imageWrapMargin + WRAP_MARGIN_STEP)}
              onMouseDown={(event) => {
                // native-override: Keep image selected while adjusting wrap margin.
                event.preventDefault();
              }}
            >
              <PlusIcon />
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

export function MediaToolbar({
  children,
  cropping = false,
  disabled = false,
  hasCrop = false,
  onCropApply,
  onCropCancel,
  onCropReset,
  onCropStart,
  onPreview,
  placement = 'bottom',
  plugin,
  selected,
}: {
  children: React.ReactElement;
  cropping?: boolean;
  disabled?: boolean;
  hasCrop?: boolean;
  onCropApply?: () => void;
  onCropCancel?: () => void;
  onCropReset?: () => void;
  onCropStart?: () => void;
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
  // Hold the media bar open while focus sits inside its URL/alt-text inputs or
  // while crop handles are active so passive yields do not wipe an edit.
  const open =
    !readOnly &&
    selected &&
    !disabled &&
    !locked &&
    (cropping || barFocused || (isFocusedLast && !yielded));

  return (
    <FloatingPopover open={open} modal={false}>
      <FloatingPopoverAnchor element={children} />

      <FloatingPopoverContent
        ref={contentRef}
        align={placement === 'bottom' ? 'center' : 'end'}
        className="w-auto max-w-[calc(100vw-16px)] p-1 print:hidden"
        side={placement}
        onInitialFocus={(e) => {
          // native-override: Keep editor focus when the media toolbar opens.
          e.preventDefault();
        }}
      >
        {open ? (
          <MediaToolbarContent
            cropping={cropping}
            hasCrop={hasCrop}
            onCropApply={onCropApply}
            onCropCancel={onCropCancel}
            onCropReset={onCropReset}
            onCropStart={onCropStart}
            onPreview={onPreview}
            plugin={plugin}
          />
        ) : null}
      </FloatingPopoverContent>
    </FloatingPopover>
  );
}
