'use client';

import { cn } from 'cn';
import { Minus, Plus } from 'lucide-react';
import { type Descendant, PathApi, RangeApi, TextApi } from 'platejs';
import {
  FontSizePlugin,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  useIsomorphicLayoutEffect,
  useOptionalEditor,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  FloatingPopover,
  FloatingPopoverContent,
  FloatingPopoverAnchor,
} from '@/registry/components/editor/floating-popover';
import { ToolbarButton } from '@/registry/components/editor/toolbar';

import {
  getOwnerWindow,
  useToolbarOverlayTrigger,
  useToolbarScrollDismiss,
} from './toolbar-overlay';

const DEFAULT_FONT_SIZE = '16';
// A select-all over a long document reads at most this many text nodes.
const MAX_SCANNED_TEXTS = 64;

const FONT_SIZES = [
  '8',
  '9',
  '10',
  '12',
  '14',
  '16',
  '18',
  '24',
  '30',
  '36',
  '48',
  '60',
  '72',
  '96',
] as const;

const toPixels = (value: string) => {
  const match = /^(\d+(?:\.\d+)?)(px|pt)?$/.exec(value.trim());

  if (!match) return undefined;

  const size = Number(match[1]);

  return Math.round((match[2] === 'pt' ? (size * 4) / 3 : size) * 10) / 10;
};

const toDisplaySize = (value: string) => String(toPixels(value) ?? value);

export function FontSizeToolbarButton() {
  const editor = useOptionalEditor();

  if (!editor) {
    return (
      <div className="flex h-7 items-center gap-1 rounded-md bg-muted/60 p-0">
        <ToolbarButton aria-label="Decrease font size" disabled>
          <Minus />
        </ToolbarButton>
        <Input
          aria-label="Font size"
          className="h-full w-10 shrink-0 border-none bg-transparent px-1 text-center"
          disabled
          readOnly
          type="text"
          value={DEFAULT_FONT_SIZE}
        />
        <ToolbarButton aria-label="Increase font size" disabled>
          <Plus />
        </ToolbarButton>
      </div>
    );
  }

  return <MountedFontSizeToolbarButton />;
}

function MountedFontSizeToolbarButton() {
  const [inputValue, setInputValue] = React.useState(DEFAULT_FONT_SIZE);
  const [isFocused, setIsFocused] = React.useState(false);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const inputDirtyRef = React.useRef(false);
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const { installed } = editor.plugin(FontSizePlugin);
  const disabled = readOnly || !installed;
  const { opening: beginInteraction } = useToolbarOverlayTrigger({
    'aria-haspopup': 'dialog',
    'aria-expanded': isFocused,
  });

  useToolbarScrollDismiss(isFocused, inputRef, () => {
    inputDirtyRef.current = false;
    inputRef.current?.blur();
  });

  // Inline sizes are read from the model. A text without one shows its
  // block's drawn size, which only the DOM knows, so blocks are measured below.
  const sources = useEditorSelector((innerEditor) => {
    const selection = innerEditor.read.selection();

    if (!selection) return null;

    const portal = innerEditor.plugin(FontSizePlugin);

    if (!RangeApi.isExpanded(selection)) {
      const fontSize = portal.installed ? portal.read.value() : undefined;
      const block = fontSize ? undefined : innerEditor.read.nodes.block()?.[0];

      return {
        blocks: block ? [block] : [],
        mixed: false,
        sizes: fontSize ? [toDisplaySize(fontSize)] : [],
      };
    }

    const [start, end] = RangeApi.edges(selection);
    const crossesTexts = !PathApi.equals(start.path, end.path);
    const blocks: Descendant[] = [];
    const sizes: string[] = [];
    let scanned = 0;

    for (const [text, path] of innerEditor.read.nodes.entries({
      match: TextApi.isText,
    })) {
      if (scanned >= MAX_SCANNED_TEXTS) break;
      scanned += 1;

      if (
        crossesTexts &&
        ((PathApi.equals(path, start.path) &&
          start.offset === text.text.length) ||
          (PathApi.equals(path, end.path) && end.offset === 0))
      ) {
        continue;
      }

      const fontSize = typeof text.fontSize === 'string' ? text.fontSize : '';

      if (fontSize) {
        const size = toDisplaySize(fontSize);

        if (!sizes.includes(size)) sizes.push(size);
        if (sizes.length > 1) return { blocks: [], mixed: true, sizes: [] };

        continue;
      }

      const block = innerEditor.read.nodes.block({ at: path })?.[0];

      if (block && !blocks.includes(block)) blocks.push(block);
    }

    return { blocks, mixed: false, sizes };
  });

  const [blockSizes, setBlockSizes] = React.useState<
    ReadonlyMap<object, string>
  >(() => new Map());

  useIsomorphicLayoutEffect(() => {
    const next = new Map<object, string>();

    for (const block of sources?.blocks ?? []) {
      const dom = editor.api.dom.resolveDOMNode(block);
      const fontSize = dom
        ? getOwnerWindow(dom)?.getComputedStyle(dom).fontSize
        : undefined;
      const size = fontSize ? toPixels(fontSize) : undefined;

      if (size !== undefined) next.set(block, String(size));
    }

    setBlockSizes((prev) => {
      if (prev.size === next.size) {
        let same = true;
        for (const [block, value] of next) {
          if (prev.get(block) !== value) {
            same = false;
            break;
          }
        }
        if (same) return prev;
      }

      return next;
    });
  }, [editor, sources]);

  const cursorFontSize = (() => {
    if (!sources) return DEFAULT_FONT_SIZE;
    if (sources.mixed) return '';

    const effective = new Set(sources.sizes);

    for (const block of sources.blocks) {
      effective.add(blockSizes.get(block) ?? DEFAULT_FONT_SIZE);
    }

    if (effective.size > 1) return '';

    return [...effective][0] ?? DEFAULT_FONT_SIZE;
  })();
  const hasInlineSize =
    !!sources && (sources.mixed || sources.sizes.length > 0);

  const displayValue = isFocused ? inputValue : cursorFontSize;
  const stepDisabled = disabled || toPixels(displayValue) === undefined;

  const setFontSize = (size: number) => {
    inputDirtyRef.current = false;
    if (
      editor.read.view.isReadOnly() ||
      !editor.plugin(FontSizePlugin).installed ||
      !Number.isFinite(size) ||
      size < 1 ||
      size > 100 ||
      size === toPixels(cursorFontSize)
    ) {
      return;
    }
    editor.plugin(FontSizePlugin).update.set(`${size}px`);
  };

  const handleInputChange = () => {
    if (inputDirtyRef.current) {
      setFontSize(toPixels(inputValue) ?? Number.NaN);
    }
  };

  return (
    <div className="flex h-7 items-center gap-1 rounded-md bg-muted/60 p-0">
      <ToolbarButton
        disabled={stepDisabled}
        aria-label="Decrease font size"
        onClick={() => {
          setFontSize((toPixels(displayValue) ?? Number.NaN) - 1);
        }}
      >
        <Minus />
      </ToolbarButton>

      <FloatingPopover open={isFocused} modal={false}>
        <FloatingPopoverAnchor
          element={
            <Input
              ref={inputRef}
              disabled={disabled}
              aria-label="Font size"
              className={cn(
                'h-full w-10 shrink-0 border-none bg-transparent px-1 text-center hover:bg-muted focus-visible:ring-transparent'
              )}
              placeholder="—"
              value={displayValue}
              onBlur={() => {
                setIsFocused(false);
                handleInputChange();
              }}
              onChange={(e) => {
                inputDirtyRef.current = true;
                setInputValue(e.target.value);
              }}
              onFocus={() => {
                beginInteraction();
                inputDirtyRef.current = false;
                setIsFocused(true);
                setInputValue(cursorFontSize);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleInputChange();
                  editor.api.dom.focus();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  inputDirtyRef.current = false;
                  setInputValue(cursorFontSize);
                  setIsFocused(false);
                  editor.api.dom.focus();
                }
              }}
              data-editor-keep-selection-visible="true"
              type="text"
            />
          }
        />
        <FloatingPopoverContent
          className="w-auto min-w-16 px-px py-1"
          onInitialFocus={(e) => {
            e.preventDefault();
          }}
        >
          <Button
            disabled={disabled}
            className="h-8 w-full data-[highlighted=true]:bg-accent"
            onClick={() => {
              inputDirtyRef.current = false;
              editor.plugin(FontSizePlugin).update.clear();
              editor.api.dom.focus();
            }}
            onMouseDown={(e) => {
              e.preventDefault();
            }}
            data-highlighted={!!sources && !hasInlineSize}
            size="sm"
            type="button"
            variant="ghost"
          >
            Default
          </Button>
          {FONT_SIZES.map((size) => (
            <Button
              disabled={disabled}
              key={size}
              className="h-8 w-full data-[highlighted=true]:bg-accent"
              onClick={() => {
                setFontSize(Number(size));
                editor.api.dom.focus();
              }}
              onMouseDown={(e) => {
                e.preventDefault();
              }}
              data-highlighted={hasInlineSize && size === displayValue}
              size="sm"
              type="button"
              variant="ghost"
            >
              {size}
            </Button>
          ))}
        </FloatingPopoverContent>
      </FloatingPopover>

      <ToolbarButton
        disabled={stepDisabled}
        aria-label="Increase font size"
        onClick={() => {
          setFontSize((toPixels(displayValue) ?? Number.NaN) + 1);
        }}
      >
        <Plus />
      </ToolbarButton>
    </div>
  );
}
