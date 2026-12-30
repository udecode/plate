'use client';

import { cn } from 'cn';
import { Minus, Plus } from 'lucide-react';
import {
  blockOf,
  chainAt,
  type ElementNode,
  ends,
  fontSizeClear,
  FontSizePlugin,
  fontSizeSet,
  fontSizeValue,
  hasPlugin,
  isCollapsed,
  type NodeKey,
  point,
  type Point,
  rangeOf,
  runsIn,
  selectionOf,
} from 'platejs';
import { focusEditor, resolveDOMNode } from 'platejs/dom';
import {
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  useOptionalEditor,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  FloatingPopover,
  FloatingPopoverContent,
  FloatingPopoverAnchor,
} from '@/registry/components/editor/floating-popover';
import {
  ToolbarButton,
  ToolbarInput,
} from '@/registry/components/editor/toolbar';
import { observeResize } from '@/registry/lib/resize-observer';

import {
  getOwnerWindow,
  useToolbarOverlayTrigger,
  useToolbarScrollDismiss,
} from './toolbar-overlay';

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? React.useLayoutEffect : React.useEffect;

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

const toDisplaySize = (value: string | number) =>
  String(toPixels(String(value)) ?? value);

function readBlockSizes(
  editor: ReturnType<typeof useEditor>,
  blockKeys: readonly NodeKey[]
) {
  const next = new Map<string, string>();

  for (const blockKey of blockKeys) {
    const hostDom = resolveDOMNode(editor, blockKey);
    const dom =
      hostDom && !hostDom.hasAttribute('data-node-type')
        ? (hostDom.querySelector<HTMLElement>('[data-node-type]') ?? hostDom)
        : hostDom;
    const fontSize = dom
      ? getOwnerWindow(dom)?.getComputedStyle(dom).fontSize
      : undefined;
    const size = fontSize ? toPixels(fontSize) : undefined;

    if (size !== undefined) next.set(blockKey, String(size));
  }

  return next;
}

function observeBlockTypography(
  editor: ReturnType<typeof useEditor>,
  blockKey: NodeKey,
  inputEl: HTMLElement | null,
  onChange: () => void
) {
  const firstDom = resolveDOMNode(editor, blockKey);
  const editorRoot = firstDom?.closest<HTMLElement>(
    '[data-editor="true"], [contenteditable="true"]'
  );
  const stopResize = observeResize(
    [
      inputEl,
      firstDom,
      editorRoot && editorRoot !== firstDom ? editorRoot : null,
    ],
    onChange
  );
  const mutationObserver =
    editorRoot && typeof MutationObserver !== 'undefined'
      ? new MutationObserver(onChange)
      : null;

  if (mutationObserver && editorRoot) {
    mutationObserver.observe(editorRoot, {
      attributeFilter: ['class', 'style'],
      attributes: true,
    });
  }

  return {
    attachedBlock: Boolean(firstDom),
    disconnect: () => {
      stopResize();
      mutationObserver?.disconnect();
    },
  };
}

function sameBlockSizes(
  prev: ReadonlyMap<string, string>,
  next: ReadonlyMap<string, string>
) {
  if (prev.size !== next.size) return false;

  for (const [blockKey, value] of next) {
    if (prev.get(blockKey) !== value) return false;
  }

  return true;
}

type FontSizeSources = Readonly<{
  blockKeys: readonly NodeKey[];
  /** Each block with its containers, outermost first: what its drawn size depends on. */
  chains: ReadonlyArray<readonly ElementNode[]>;
  mixed: boolean;
  sizes: readonly string[];
}>;

// Typing replaces a block and its containers, but only their children differ.
function sameOwnProps(left: ElementNode, right: ElementNode) {
  if (left === right) return true;

  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);

  keys.delete('children');

  return [...keys].every((key) => Object.is(left[key], right[key]));
}

function sameList<T>(
  left: readonly T[],
  right: readonly T[],
  same: (a: T, b: T) => boolean
) {
  return (
    left.length === right.length &&
    left.every((item, index) => same(item, right[index]))
  );
}

export function FontSizeToolbarButton() {
  const editor = useOptionalEditor();
  const fallbackListboxId = React.useId();

  if (!editor) {
    return (
      <div className="flex h-7 items-center gap-1 rounded-md bg-muted/60 p-0">
        <ToolbarButton aria-label="Decrease font size" disabled>
          <Minus />
        </ToolbarButton>
        <ToolbarInput
          aria-autocomplete="list"
          aria-controls={fallbackListboxId}
          aria-expanded={false}
          aria-haspopup="listbox"
          aria-label="Font size"
          className="h-full w-10 shrink-0 rounded-md border-none bg-transparent px-1 text-center"
          disabled
          readOnly
          role="combobox"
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
  const installed = hasPlugin(editor, FontSizePlugin);
  const disabled = readOnly || !installed;
  const { opening: beginInteraction } = useToolbarOverlayTrigger({
    'aria-haspopup': 'listbox',
    'aria-expanded': isFocused,
  });

  useToolbarScrollDismiss(isFocused, inputRef, () => {
    inputDirtyRef.current = false;
    inputRef.current?.blur();
  });

  // Inline sizes are read from the model. A text without one shows its
  // block's drawn size, which only the DOM knows, so blocks are measured below.
  const sources = useEditorSelector(
    (innerEditor): FontSizeSources | null => {
      const selection = selectionOf(innerEditor);
      const range = rangeOf(selection);

      if (!range) return null;

      const readChain = (at: Point) =>
        chainAt(innerEditor, at).map((entry) => entry.node);

      if (isCollapsed(range)) {
        const fontSize = hasPlugin(innerEditor, FontSizePlugin)
          ? fontSizeValue(innerEditor)
          : undefined;
        const entry = fontSize ? undefined : blockOf(innerEditor);

        return {
          blockKeys: entry ? [entry.key] : [],
          chains: entry ? [readChain(point(entry.start, entry.root))] : [],
          mixed: false,
          sizes: fontSize ? [toDisplaySize(fontSize)] : [],
        };
      }

      const blockKeys: NodeKey[] = [];
      const chains: Array<readonly ElementNode[]> = [];
      const sizes: string[] = [];
      let scanned = 0;

      for (const run of runsIn(innerEditor.doc, range)) {
        if (scanned >= MAX_SCANNED_TEXTS) break;
        scanned += 1;

        if (run.text.length === 0) continue;

        const fontSize =
          typeof run.marks.fontSize === 'string' ? run.marks.fontSize : '';

        if (fontSize) {
          const size = toDisplaySize(fontSize);

          if (!sizes.includes(size)) sizes.push(size);
          if (sizes.length > 1) {
            return { blockKeys: [], chains: [], mixed: true, sizes: [] };
          }

          continue;
        }

        const entry = blockOf(innerEditor, point(run.from, ends(range).root));

        if (entry && !blockKeys.includes(entry.key)) {
          blockKeys.push(entry.key);
          chains.push(readChain(point(entry.start, entry.root)));
        }
      }

      return { blockKeys, chains, mixed: false, sizes };
    },
    {
      dependsOn: ['document', 'selection'],
      // Typing must not measure the DOM again, so text changes compare equal.
      equalityFn: (left, right) =>
        left === right ||
        (left !== null &&
          right !== null &&
          left.mixed === right.mixed &&
          sameList(left.sizes, right.sizes, Object.is) &&
          sameList(left.blockKeys, right.blockKeys, Object.is) &&
          sameList(left.chains, right.chains, (a, b) =>
            sameList(a, b, sameOwnProps)
          )),
    }
  );

  const [blockSizes, setBlockSizes] = React.useState<
    ReadonlyMap<string, string>
  >(() => new Map());

  useIsomorphicLayoutEffect(() => {
    const blockKeys = sources?.blockKeys ?? [];
    const sync = () => {
      const next = readBlockSizes(editor, blockKeys);

      setBlockSizes((prev) => (sameBlockSizes(prev, next) ? prev : next));

      return next.size;
    };

    sync();

    if (blockKeys.length === 0) return undefined;

    let cancelled = false;
    const onLiveChange = () => {
      if (!cancelled) sync();
    };
    let observation = observeBlockTypography(
      editor,
      blockKeys[0],
      inputRef.current,
      onLiveChange
    );

    // Toolbar layout effects run before later-sibling <PlateView> portals update
    // replaced block tags (e.g. <p> -> <h2>), so re-read once the commit settles.
    queueMicrotask(() => {
      if (cancelled) return;
      sync();
      if (!observation.attachedBlock) {
        observation.disconnect();
        observation = observeBlockTypography(
          editor,
          blockKeys[0],
          inputRef.current,
          onLiveChange
        );
      }
    });

    return () => {
      cancelled = true;
      observation.disconnect();
    };
  }, [editor, sources]);

  const cursorFontSize = (() => {
    if (!sources) return DEFAULT_FONT_SIZE;
    if (sources.mixed) return '';

    const effective = new Set(sources.sizes);

    for (const blockKey of sources.blockKeys) {
      effective.add(blockSizes.get(blockKey) ?? DEFAULT_FONT_SIZE);
    }

    if (effective.size > 1) return '';

    return [...effective][0] ?? DEFAULT_FONT_SIZE;
  })();
  const hasInlineSize =
    !!sources && (sources.mixed || sources.sizes.length > 0);

  const [activeIndex, setActiveIndex] = React.useState(-1);
  const listboxId = React.useId();
  const displayValue = isFocused ? inputValue : cursorFontSize;
  const stepDisabled = disabled || toPixels(displayValue) === undefined;
  const presetCount = FONT_SIZES.length + 1;
  const activeOptionId =
    isFocused && activeIndex >= 0
      ? `${listboxId}-option-${activeIndex}`
      : undefined;

  const setFontSize = (size: number) => {
    inputDirtyRef.current = false;
    if (
      editor.readOnly ||
      !hasPlugin(editor, FontSizePlugin) ||
      !Number.isFinite(size) ||
      size < 1 ||
      size > 100 ||
      size === toPixels(cursorFontSize)
    ) {
      return;
    }
    fontSizeSet(editor, `${size}px`);
  };

  const handleInputChange = () => {
    if (inputDirtyRef.current) {
      setFontSize(toPixels(inputValue) ?? Number.NaN);
    }
  };

  const clearFontSize = () => {
    if (editor.readOnly) return;

    inputDirtyRef.current = false;
    setActiveIndex(-1);
    fontSizeClear(editor);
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
            <ToolbarInput
              ref={inputRef}
              disabled={disabled}
              aria-activedescendant={activeOptionId}
              aria-autocomplete="list"
              aria-controls={listboxId}
              aria-expanded={isFocused}
              aria-haspopup="listbox"
              aria-label="Font size"
              className={cn(
                'h-full w-10 shrink-0 rounded-md border-none bg-transparent px-1 text-center hover:bg-muted focus-visible:ring-transparent'
              )}
              placeholder="—"
              role="combobox"
              value={displayValue}
              onBlur={() => {
                setIsFocused(false);
                setActiveIndex(-1);
                handleInputChange();
              }}
              onChange={(e) => {
                inputDirtyRef.current = true;
                setActiveIndex(-1);
                setInputValue(e.target.value);
              }}
              onFocus={() => {
                beginInteraction();
                inputDirtyRef.current = false;
                setActiveIndex(-1);
                setIsFocused(true);
                setInputValue(cursorFontSize);
              }}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setActiveIndex((current) =>
                    current < 0 ? 0 : (current + 1) % presetCount
                  );
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setActiveIndex((current) =>
                    current <= 0 ? presetCount - 1 : current - 1
                  );
                } else if (e.key === 'Enter') {
                  e.preventDefault();
                  if (activeIndex === 0) {
                    clearFontSize();
                  } else if (activeIndex > 0) {
                    setFontSize(Number(FONT_SIZES[activeIndex - 1]));
                  } else {
                    handleInputChange();
                  }
                  setActiveIndex(-1);
                  setIsFocused(false);
                  inputRef.current?.blur();
                  focusEditor(editor);
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  inputDirtyRef.current = false;
                  setActiveIndex(-1);
                  setInputValue(cursorFontSize);
                  setIsFocused(false);
                  focusEditor(editor);
                }
              }}
              data-editor-keep-selection-visible="true"
              type="text"
            />
          }
        />
        <FloatingPopoverContent
          id={listboxId}
          aria-label="Font size presets"
          className="max-h-[min(16rem,var(--floating-popover-available-height,16rem))] w-auto min-w-16 gap-0 overflow-y-auto p-1"
          role="listbox"
          onInitialFocus={(e) => {
            e.preventDefault();
          }}
          onMouseDown={(e) => {
            e.preventDefault();
          }}
        >
          <Button
            id={`${listboxId}-option-0`}
            aria-selected={!!sources && !hasInlineSize}
            disabled={disabled}
            className="h-8 w-full data-[highlighted=true]:bg-accent"
            onClick={() => {
              clearFontSize();
              setIsFocused(false);
              inputRef.current?.blur();
              focusEditor(editor);
            }}
            data-highlighted={
              activeIndex === 0 ||
              (activeIndex < 0 && !!sources && !hasInlineSize)
            }
            role="option"
            size="sm"
            tabIndex={-1}
            type="button"
            variant="ghost"
          >
            Default
          </Button>
          {FONT_SIZES.map((size, index) => {
            const optionIndex = index + 1;
            const selected = hasInlineSize && size === displayValue;

            return (
              <Button
                id={`${listboxId}-option-${optionIndex}`}
                aria-selected={selected}
                disabled={disabled}
                key={size}
                className="h-8 w-full data-[highlighted=true]:bg-accent"
                onClick={() => {
                  setActiveIndex(-1);
                  setInputValue(size);
                  setIsFocused(false);
                  setFontSize(Number(size));
                  inputRef.current?.blur();
                  focusEditor(editor);
                }}
                data-highlighted={
                  activeIndex === optionIndex || (activeIndex < 0 && selected)
                }
                role="option"
                size="sm"
                tabIndex={-1}
                type="button"
                variant="ghost"
              >
                {size}
              </Button>
            );
          })}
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
