'use client';

import { cn } from 'cn';
import { CheckIcon } from 'lucide-react';
import {
  isTextNode,
  pathEquals,
  rangeEdges,
  rangeIsExpanded,
  selectionRoot,
  focusEditor,
  getEditableElement,
  nodesEntries,
  selectionGet,
} from 'platejs';
import {
  type Editor,
  FontFamilyPlugin,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  useModelEditor,
  useOptionalEditor,
  fontFamilyClear,
  fontFamilySet,
  fontFamilyValue,
} from 'platejs/react';
import * as React from 'react';

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import {
  ToolbarButton,
  ToolbarMenuGroup,
} from '@/registry/components/editor/toolbar';

const MAX_RECENT_FONTS = 5;
// A select-all over a long document reads at most this many text nodes.
const MAX_SCANNED_TEXTS = 64;

export type FontFamilyOption = Readonly<{
  fontFamily: string;
  label: string;
  value: string;
}>;

export const DEFAULT_FONT_FAMILIES: readonly FontFamilyOption[] = [
  {
    fontFamily: 'Arial, Helvetica, sans-serif',
    label: 'Arial',
    value: 'Arial, Helvetica, sans-serif',
  },
  {
    fontFamily: 'Georgia, Cambria, "Times New Roman", serif',
    label: 'Georgia',
    value: 'Georgia, Cambria, "Times New Roman", serif',
  },
  {
    fontFamily: '"Times New Roman", Times, serif',
    label: 'Times New Roman',
    value: '"Times New Roman", Times, serif',
  },
  {
    fontFamily: 'Garamond, Georgia, serif',
    label: 'Garamond',
    value: 'Garamond, Georgia, serif',
  },
  {
    fontFamily: 'Verdana, Geneva, sans-serif',
    label: 'Verdana',
    value: 'Verdana, Geneva, sans-serif',
  },
  {
    fontFamily: '"Trebuchet MS", Helvetica, sans-serif',
    label: 'Trebuchet MS',
    value: '"Trebuchet MS", Helvetica, sans-serif',
  },
  {
    fontFamily: '"Courier New", Courier, monospace',
    label: 'Courier New',
    value: '"Courier New", Courier, monospace',
  },
  {
    fontFamily: '"JetBrains Mono Variable", "Courier New", monospace',
    label: 'JetBrains Mono',
    value: '"JetBrains Mono Variable", "Courier New", monospace',
  },
];

function extractPrimaryFace(value: string): string {
  return (
    value
      .split(',')[0]
      ?.trim()
      .replaceAll(/^["']|["']$/g, '') ?? ''
  );
}

function normalizeFontKey(value: string): string {
  return value.trim().replaceAll(/\s+/g, ' ').toLowerCase();
}

function sameFontFamily(left: string, right: string): boolean {
  const a = normalizeFontKey(left);
  const b = normalizeFontKey(right);

  if (!a || !b) return false;
  if (a === b) return true;

  const primaryA = extractPrimaryFace(a);
  const primaryB = extractPrimaryFace(b);

  return Boolean(primaryA) && primaryA === primaryB;
}

function findMatchingOption(
  value: string,
  fonts: readonly FontFamilyOption[]
): FontFamilyOption | undefined {
  const trimmed = value.trim();

  if (!trimmed) return undefined;

  return (
    fonts.find(
      (option) => normalizeFontKey(option.value) === normalizeFontKey(trimmed)
    ) ?? fonts.find((option) => sameFontFamily(option.value, trimmed))
  );
}

function getFontFamilyLabel(
  value: string,
  fonts: readonly FontFamilyOption[],
  defaultLabel: string
): string {
  const trimmed = value.trim();

  if (!trimmed) return defaultLabel;

  const preset = findMatchingOption(trimmed, fonts);

  if (preset) return preset.label;

  return extractPrimaryFace(trimmed) || defaultLabel;
}

function normalizeRecentFonts(values: readonly string[]): string[] {
  const result: string[] = [];

  for (const raw of values) {
    const value = raw.trim();

    if (result.length >= MAX_RECENT_FONTS) break;
    if (value && !result.some((existing) => sameFontFamily(existing, value))) {
      result.push(value);
    }
  }

  return result;
}

type RecentFontStore = {
  fonts: readonly string[];
  listeners: Set<() => void>;
};

const EMPTY_RECENT_FONTS: readonly string[] = [];
const recentFontStoresByEditor = new WeakMap<Editor, RecentFontStore>();

function getRecentFontStore(editor: Editor): RecentFontStore {
  let store = recentFontStoresByEditor.get(editor);

  if (!store) {
    store = { fonts: EMPTY_RECENT_FONTS, listeners: new Set() };
    recentFontStoresByEditor.set(editor, store);
  }

  return store;
}

function recordRecentFont(editor: Editor, value: string) {
  const store = getRecentFontStore(editor);

  store.fonts = normalizeRecentFonts([value, ...store.fonts]);
  for (const listener of store.listeners) {
    listener();
  }
}

/** Recent fonts of a model editor, shared live by every font menu on it. */
function useRecentFonts(editor: Editor): readonly string[] {
  const subscribe = React.useCallback(
    (onStoreChange: () => void) => {
      const store = getRecentFontStore(editor);

      store.listeners.add(onStoreChange);

      return () => {
        store.listeners.delete(onStoreChange);
      };
    },
    [editor]
  );
  const getSnapshot = React.useCallback(
    () => recentFontStoresByEditor.get(editor)?.fonts ?? EMPTY_RECENT_FONTS,
    [editor]
  );

  return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function FontFamilyToolbarButton(props: {
  className?: string;
  defaultFontFamily?: string;
  defaultLabel?: string;
  fonts?: readonly FontFamilyOption[];
  onRecentFontsChange?: (fonts: string[]) => void;
  recentFonts?: readonly string[];
  tooltip?: string;
}) {
  const editor = useOptionalEditor();
  const defaultLabel = props.defaultLabel ?? 'Default';

  if (!editor) {
    return (
      <ToolbarButton
        aria-label={`Font: ${defaultLabel}`}
        className={cn(
          'min-w-0 w-auto max-w-[116px] gap-1 px-2 text-foreground [&>div]:min-w-0 [&_[data-icon]]:text-foreground/70',
          props.className
        )}
        disabled
        isDropdown
        tooltip={props.tooltip ?? 'Font'}
      >
        <span className="truncate">{defaultLabel}</span>
      </ToolbarButton>
    );
  }

  return <MountedFontFamilyToolbarButton {...props} />;
}

function MountedFontFamilyToolbarButton({
  className,
  defaultFontFamily,
  defaultLabel = 'Default',
  fonts = DEFAULT_FONT_FAMILIES,
  onRecentFontsChange,
  recentFonts,
  tooltip = 'Font',
}: React.ComponentProps<typeof FontFamilyToolbarButton>) {
  const editor = useEditor();
  const modelEditor = useModelEditor();
  const readOnly = useEditorReadOnly();
  const [open, setOpen] = React.useState(false);
  const sharedRecentFonts = useRecentFonts(modelEditor);
  const { installed } = editor.plugin(FontFamilyPlugin);
  const disabled = readOnly || !installed;

  const fontState = useEditorSelector(
    (current): { mixed: boolean; value: string } => {
      const plugin = current.plugin(FontFamilyPlugin);

      if (!plugin.installed) return { mixed: false, value: '' };

      const selection = selectionGet(current);

      if (!selection || !rangeIsExpanded(selection)) {
        return { mixed: false, value: fontFamilyValue(current)?.trim() ?? '' };
      }

      const [start, end] = rangeEdges(selection);
      const crossesTexts = !pathEquals(start.path, end.path);
      const seen: string[] = [];
      let scanned = 0;

      for (const [text, path] of nodesEntries(current, {
        at: selection,
        match: isTextNode,
        root: selectionRoot(selection),
      })) {
        if (scanned >= MAX_SCANNED_TEXTS) break;
        scanned += 1;

        if (
          crossesTexts &&
          ((pathEquals(path, start.path) &&
            start.offset === text.text.length) ||
            (pathEquals(path, end.path) && end.offset === 0))
        ) {
          continue;
        }
        if (text.text.length === 0) continue;

        const next =
          typeof text.fontFamily === 'string' ? text.fontFamily.trim() : '';

        if (
          !seen.some((existing) =>
            existing === '' && next === ''
              ? true
              : sameFontFamily(existing, next)
          )
        ) {
          seen.push(next);
          if (seen.length > 1) return { mixed: true, value: '' };
        }
      }

      return { mixed: false, value: seen[0] ?? '' };
    },
    {
      dependsOn: ['document', 'selection', 'marks'],
      equalityFn: (left, right) =>
        left.mixed === right.mixed && left.value === right.value,
    }
  );

  const normalizedRecentFonts = React.useMemo(
    () => normalizeRecentFonts(recentFonts ?? sharedRecentFonts),
    [recentFonts, sharedRecentFonts]
  );

  const recentFontOptions = React.useMemo(
    () =>
      normalizedRecentFonts.map(
        (recentFont) =>
          findMatchingOption(recentFont, fonts) ?? {
            fontFamily: recentFont,
            label: extractPrimaryFace(recentFont) || recentFont,
            value: recentFont,
          }
      ),
    [fonts, normalizedRecentFonts]
  );

  const activeLabel = fontState.mixed
    ? 'Mixed'
    : getFontFamilyLabel(fontState.value, fonts, defaultLabel);

  const applyFont = (value: string | null) => {
    if (
      editor.state.readOnly ||
      !editor.plugin(FontFamilyPlugin).installed ||
      !selectionGet(editor)
    ) {
      return;
    }
    if (value === null || value.trim() === '') {
      fontFamilyClear(editor);
      setOpen(false);
      return;
    }

    const next = value.trim();

    fontFamilySet(editor, next);

    recordRecentFont(modelEditor, next);
    onRecentFontsChange?.(
      normalizeRecentFonts([next, ...normalizedRecentFonts])
    );
    setOpen(false);
  };

  const isDefaultSelected = !fontState.mixed && fontState.value === '';

  return (
    <DropdownMenu modal={false} onOpenChange={setOpen} open={open}>
      <DropdownMenuTrigger>
        <ToolbarButton
          aria-label={`Font: ${activeLabel}`}
          className={cn(
            'min-w-0 w-auto max-w-[116px] gap-1 px-2 text-foreground [&>div]:min-w-0 [&_[data-icon]]:text-foreground/70',
            className
          )}
          disabled={disabled}
          isDropdown
          pressed={open}
          tooltip={tooltip}
        >
          <span className="truncate">{activeLabel}</span>
        </ToolbarButton>
      </DropdownMenuTrigger>

      <DropdownMenuContent
        align="start"
        className="ignore-click-outside/toolbar min-w-[188px]"
        data-editor-keep-selection-visible=""
        data-slot="font-family-menu"
        onFinalFocus={(event) => {
          event.preventDefault();
          if (!editor.state.readOnly && getEditableElement(editor)) {
            focusEditor(editor);
          }
        }}
      >
        <ToolbarMenuGroup>
          <DropdownMenuItem
            aria-current={isDefaultSelected ? 'true' : undefined}
            onSelect={() => applyFont(null)}
            style={
              defaultFontFamily ? { fontFamily: defaultFontFamily } : undefined
            }
          >
            <span className="flex-1 truncate">{defaultLabel}</span>
            {isDefaultSelected && <CheckIcon className="ms-auto size-4" />}
          </DropdownMenuItem>
        </ToolbarMenuGroup>

        {recentFontOptions.length > 0 && (
          <ToolbarMenuGroup label="Recent">
            {recentFontOptions.map((option) => {
              const selected =
                !fontState.mixed &&
                Boolean(fontState.value) &&
                sameFontFamily(fontState.value, option.value);

              return (
                <DropdownMenuItem
                  aria-current={selected ? 'true' : undefined}
                  key={`recent-${option.value}`}
                  onSelect={() => applyFont(option.value)}
                  style={{ fontFamily: option.fontFamily }}
                >
                  <span className="flex-1 truncate">{option.label}</span>
                  {selected && <CheckIcon className="ms-auto size-4" />}
                </DropdownMenuItem>
              );
            })}
          </ToolbarMenuGroup>
        )}

        <ToolbarMenuGroup label="Fonts">
          {fonts.map((option) => {
            const selected =
              !fontState.mixed &&
              Boolean(fontState.value) &&
              sameFontFamily(fontState.value, option.value);

            return (
              <DropdownMenuItem
                aria-current={selected ? 'true' : undefined}
                key={option.value}
                onSelect={() => applyFont(option.value)}
                style={{ fontFamily: option.fontFamily }}
              >
                <span className="flex-1 truncate">{option.label}</span>
                {selected && <CheckIcon className="ms-auto size-4" />}
              </DropdownMenuItem>
            );
          })}
        </ToolbarMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
