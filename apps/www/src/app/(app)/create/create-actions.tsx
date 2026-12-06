'use client';

import { useTheme } from 'next-themes';
import * as React from 'react';
import { decodePreset, isPresetCode } from 'shadcn/preset';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { isEditableEventTarget } from '@/lib/is-editable-target';
import {
  getPlateCreateOptions,
  type PlateCreateConfig,
  PLATE_DEFAULT_CREATE_CONFIG,
} from '@/lib/plate-create';
import { cn } from '@/lib/utils';

import {
  Picker,
  PickerContent,
  PickerGroup,
  PickerItem,
  PickerSeparator,
  PickerShortcut,
  PickerTrigger,
} from './picker';

export const button =
  "inline-flex h-8 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-lg border bg-clip-padding px-2.5 text-sm font-medium whitespace-nowrap transition-[color,background-color,border-color,transform,opacity] outline-none select-none focus-visible:ring-2 focus-visible:ring-white/80 focus-visible:outline-none active:not-aria-[haspopup]:translate-y-px disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4";

export const outlineButton = cn(
  button,
  'touch-manipulation border-border bg-transparent! px-2! py-0! text-sm! transition-none hover:bg-muted! hover:text-foreground dark:border-input pointer-coarse:h-10!'
);

const PRESET_EXAMPLE = 'b2D0wqNxT';

const random = <T,>(values: readonly T[]) =>
  values[Math.floor(Math.random() * values.length)];

function shuffle(config: PlateCreateConfig) {
  const options = getPlateCreateOptions(config);
  const baseColor = random(options.baseColor);
  const style = random(options.style);
  const fitted = getPlateCreateOptions({ ...config, baseColor, style });

  return {
    baseColor,
    font: random(options.font),
    fontHeading: random(options.fontHeading),
    iconLibrary: random(options.iconLibrary),
    menuAccent: random(options.menuAccent),
    menuColor: random(options.menuColor),
    radius: random(fitted.radius),
    style,
    theme: random(fitted.theme),
  };
}

const PRESET_IN_TEXT = /(?:--preset[\s=]+["']?|[?&]preset=)([A-Za-z0-9]+)/i;

function readPresetInput(value: string) {
  const input = value.trim();
  const preset = PRESET_IN_TEXT.exec(input)?.[1] ?? input;

  return isPresetCode(preset) ? preset : null;
}

export type CreateShortcutAction =
  | 'open-preset'
  | 'randomize'
  | 'redo'
  | 'reset'
  | 'toggle-theme'
  | 'undo';

const APPLE_PLATFORM_REGEX = /Mac|iPhone|iPad|iPod/;
const emptySubscribe = () => () => {};

function useIsMac() {
  return React.useSyncExternalStore(
    emptySubscribe,
    () => APPLE_PLATFORM_REGEX.test(navigator.platform || navigator.userAgent),
    () => false
  );
}

export function useCreateActions({
  config,
  onPick,
  onRedo,
  onUndo,
  shortcutRef,
}: {
  config: PlateCreateConfig;
  onPick: (patch: Partial<PlateCreateConfig>) => void;
  onRedo: () => void;
  onUndo: () => void;
  shortcutRef: React.RefObject<((action: CreateShortcutAction) => void) | null>;
}) {
  const { resolvedTheme, setTheme } = useTheme();
  const [presetOpen, setPresetOpen] = React.useState(false);
  const [resetOpen, setResetOpen] = React.useState(false);
  const randomize = () => onPick(shuffle(config));
  const toggleTheme = () =>
    setTheme(resolvedTheme === 'dark' ? 'light' : 'dark');
  const reset = () => {
    onPick(PLATE_DEFAULT_CREATE_CONFIG);
    setResetOpen(false);
  };
  const runAction = React.useEffectEvent((action: CreateShortcutAction) => {
    if (action === 'open-preset') {
      setPresetOpen(true);
    } else if (action === 'randomize') {
      randomize();
    } else if (action === 'toggle-theme') {
      toggleTheme();
    } else if (action === 'undo') {
      onUndo();
    } else if (action === 'redo') {
      onRedo();
    } else if (action === 'reset') {
      if (resetOpen) reset();
      else setResetOpen(true);
    }
  });
  const onKeyDown = React.useEffectEvent((event: KeyboardEvent) => {
    if (isEditableEventTarget(event)) return;

    const key = event.key.toLowerCase();

    if ((event.metaKey || event.ctrlKey) && !event.altKey) {
      if ((key === 'z' && event.shiftKey) || (key === 'y' && event.ctrlKey)) {
        event.preventDefault();
        runAction('redo');
      } else if (key === 'z' && !event.shiftKey) {
        event.preventDefault();
        runAction('undo');
      }

      return;
    }

    if (event.metaKey || event.ctrlKey || event.altKey) return;

    if (key === 'o' && !event.shiftKey) {
      runAction('open-preset');
    } else if (key === 'r' && !event.shiftKey) {
      runAction('randomize');
    } else if (key === 'r') {
      runAction('reset');
    } else {
      return;
    }
    event.preventDefault();
  });

  React.useEffect(() => {
    const down = (event: KeyboardEvent) => onKeyDown(event);

    shortcutRef.current = (action) => runAction(action);
    document.addEventListener('keydown', down);

    return () => {
      shortcutRef.current = null;
      document.removeEventListener('keydown', down);
    };
  }, [shortcutRef]);

  return {
    openPreset: (preset: string) => onPick(decodePreset(preset) ?? {}),
    presetOpen,
    randomize,
    reset,
    resetOpen,
    setPresetOpen,
    setResetOpen,
    toggleTheme,
  };
}

export function CreateMenu({
  canRedo,
  canUndo,
  onOpenPreset,
  onRandomize,
  onRedo,
  onReset,
  onToggleTheme,
  onUndo,
}: {
  canRedo: boolean;
  canUndo: boolean;
  onOpenPreset: () => void;
  onRandomize: () => void;
  onRedo: () => void;
  onReset: () => void;
  onToggleTheme: () => void;
  onUndo: () => void;
}) {
  const isMac = useIsMac();

  return (
    <Picker>
      <PickerTrigger className="flex items-center justify-between gap-2 rounded-lg px-1.75">
        <span className="font-medium">Menu</span>
        <svg
          aria-hidden="true"
          className="size-5"
          fill="none"
          stroke="currentColor"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={2}
          viewBox="0 0 24 24"
        >
          <path d="M4 8.5H20M4 15.5H20" />
        </svg>
      </PickerTrigger>
      <PickerContent align="start" side="right">
        <PickerGroup>
          <PickerItem onSelect={onOpenPreset}>
            Open Preset... <PickerShortcut>O</PickerShortcut>
          </PickerItem>
          <PickerItem onSelect={onRandomize}>
            Shuffle <PickerShortcut>R</PickerShortcut>
          </PickerItem>
          <PickerItem onSelect={onToggleTheme}>
            Light/Dark <PickerShortcut>D</PickerShortcut>
          </PickerItem>
        </PickerGroup>
        <PickerSeparator />
        <PickerGroup>
          <PickerItem disabled={!canUndo} onSelect={onUndo}>
            Undo <PickerShortcut>{isMac ? '⌘Z' : 'Ctrl+Z'}</PickerShortcut>
          </PickerItem>
          <PickerItem disabled={!canRedo} onSelect={onRedo}>
            Redo{' '}
            <PickerShortcut>{isMac ? '⇧⌘Z' : 'Ctrl+Shift+Z'}</PickerShortcut>
          </PickerItem>
          <PickerSeparator />
          <PickerItem onSelect={onReset}>
            Reset <PickerShortcut>⇧R</PickerShortcut>
          </PickerItem>
        </PickerGroup>
      </PickerContent>
    </Picker>
  );
}

export function OpenPreset({
  className,
  label,
  onOpen,
  onOpenChange,
  open,
}: {
  className?: string;
  label: React.ReactNode;
  onOpen: (preset: string) => void;
  onOpenChange: (open: boolean) => void;
  open: boolean;
}) {
  const [input, setInput] = React.useState('');
  const preset = readPresetInput(input);
  const invalid = input.trim().length > 0 && preset === null;
  const extracted = preset !== null && preset !== input.trim();
  const changeOpen = (next: boolean) => {
    onOpenChange(next);
    if (!next) setInput('');
  };

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <button className={cn(outlineButton, className)} type="button">
          {label}
        </button>
      </DialogTrigger>
      <DialogContent>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!preset) return;
            onOpen(preset);
            changeOpen(false);
          }}
        >
          <DialogHeader>
            <DialogTitle>Open Preset</DialogTitle>
            <DialogDescription>
              Paste a preset code, a create command, or a /create link to load a
              saved configuration.
            </DialogDescription>
          </DialogHeader>
          <div className="py-4">
            <label className="sr-only" htmlFor="preset-code">
              Preset code
            </label>
            <Input
              aria-describedby="preset-code-hint"
              aria-invalid={invalid}
              autoCapitalize="none"
              autoCorrect="off"
              className="h-10 font-mono text-base md:h-8 md:text-sm"
              id="preset-code"
              onChange={(event) => setInput(event.target.value)}
              placeholder={`${PRESET_EXAMPLE} or --preset ${PRESET_EXAMPLE}`}
              spellCheck={false}
              value={input}
            />
            <p
              aria-live="polite"
              className={cn(
                'mt-2 min-h-4 text-xs',
                invalid ? 'text-destructive' : 'text-muted-foreground'
              )}
              id="preset-code-hint"
            >
              {invalid ? (
                'No preset code found. Codes look like b2D0wqNxT.'
              ) : extracted ? (
                <>
                  Found preset{' '}
                  <span className="font-mono text-foreground">{preset}</span>
                </>
              ) : (
                'Full commands and ?preset= links work too.'
              )}
            </p>
          </div>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            <Button disabled={!preset} type="submit">
              Open
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function ResetDialog({
  onOpenChange,
  onReset,
  open,
}: {
  onOpenChange: (open: boolean) => void;
  onReset: () => void;
  open: boolean;
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent size="sm">
        <AlertDialogHeader>
          <AlertDialogTitle>Reset to defaults?</AlertDialogTitle>
          <AlertDialogDescription>
            This will reset all customization options to their default values.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={onReset}>Reset</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
